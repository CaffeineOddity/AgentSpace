# `opportunity-radar` 规范说明

本文件为 `opportunity-radar` 技能的唯一事实来源，描述当前需求目标、数据结构、CLI 契约、外部采集适配器、Phase 1/Phase 2 统一指标接口、商业评分模型及验收标准。

## 1. 背景与目标

- **目标**：为独立开发团队提供可复用、可维护、确定性可编码的「小而美工具机会雷达」，用于持续发现、评估、排序可在 1–2 周内交付 MVP 且具备清晰变现路径的轻量工具需求。
- **双阶段数据策略**：
  - **Phase 1（零成本代理模式）**：使用免费公开接口采集搜索补全热度、SERP 竞品结构、社区痛点与商店竞品特征，输出 `dataPhase: "phase1-proxy"`，所有 Phase 2 精确字段保持 `null`。
  - **Phase 2（精确 SEO API 预留模式）**：预留统一 `ExactSeoMetricsProvider` 抽象接口（支持 DataForSEO / Ahrefs / Semrush / Google Ads），当凭证就绪并注入精确指标时，自动切换为 `dataPhase: "phase2-verified"` 并按融合公式计算。
- **诚实数据原则**：严禁估算或编造任何未采集到的指标，严禁绕过验证码、反爬挑战或访问控制。上游触发限流、验证码或 403/429 时，必须显式记录 `status: "blocked"` 及具体原因。

## 2. 搜索词表契约（`config/keywords.json`）

- 文件路径：`config/keywords.json`，结构为 JSON 数组 `KeywordEntry[]`。
- 词条结构：
  - `id`: `string`，唯一标识，严格匹配 `/^[a-z0-9]+(-[a-z0-9]+)*$/`。
  - `query`: `string`，去首尾空格后非空。
  - `kind`: `"pattern" | "seed"`（`pattern` 用于扩词发现，`seed` 用于直接机会评估）。
  - `intent`: `"convert" | "how-to" | "alternative" | "pain-point" | "store-gap"`。
  - `channels`: 非空无重复数组，元素取自 `"google" | "reddit" | "hn" | "chrome-store" | "app-store"`。
  - `tags`: 字符串数组（非空字符串，去重）。
  - `enabled`: `boolean`（停用词条时置为 `false`，禁止物理删除以保留历史可追溯性）。
  - `note`: `string`（选品与变现逻辑说明）。
- 初始词表内置 **28 条**（`pattern` 12 条、`seed` 16 条），覆盖五大意图与五大渠道，全部通过运行时 Schema 校验（见 `scripts/lib/schema.mjs`）。
- 写回约定：词表增改使用临时文件 + `rename` 原子写盘（见 `scripts/lib/keywords-store.mjs`）。

## 3. CLI 接口契约（`scripts/cli.mjs`）

所有子命令参数显式传递，校验失败或业务异常时输出清晰中文错误信息并以非零状态码退出。

| 子命令 | 用法与参数 | 行为 |
|---|---|---|
| `keywords list` | `node scripts/cli.mjs keywords list [--config <path>] [--channel <ch>] [--intent <in>] [--kind <k>] [--all]` | 默认仅列出 `enabled: true` 词条；传入 `--all` 时改由独立分支列出全量词条。支持按渠道、意图、类型过滤。 |
| `keywords add` | `node scripts/cli.mjs keywords add [--config <path>] --id <id> --query "<q>" --kind <pattern\|seed> --intent <in> --channels <a,b> [--tags <t1,t2>] [--note "<n>"]` | 校验 Schema 与 `id`/`query` 唯一性后追加写入词表；冲突时抛出 `KeywordConflictError`。 |
| `keywords enable` | `node scripts/cli.mjs keywords enable [--config <path>] --id <id>` | 将目标词条 `enabled` 设为 `true`；不存在时抛出 `KeywordNotFoundError`。 |
| `keywords disable` | `node scripts/cli.mjs keywords disable [--config <path>] --id <id>` | 将目标词条 `enabled` 设为 `false`（软停用，不物理删除）。 |
| `expand` | `node scripts/cli.mjs expand [--config <path>] (--id <pattern-id> \| --query "<q>") [--out <dir>]` | 对 `pattern` 词执行 Google Suggest 原词直查 + 12 字母后缀抽样 + 7 组商业修饰词展开，去重后按修饰词得分排序，输出候选 `seed` 建议列表。 |
| `evaluate` | `node scripts/cli.mjs evaluate --query "<q>" --intent <in> --channels <a,b> [--tags <t1,t2>] [--note "<n>"] [--serp-file <path>] [--out <dir>]` | 针对单个查询词采集 Phase 1 数据源（或结合外部 SERP JSON 文件），计算四维评分与 Go/Watch/Drop 决策，打印摘要并可选写入 JSON + Markdown 报告。 |
| `scan` | `node scripts/cli.mjs scan [--config <path>] [--channel <ch>] [--intent <in>] [--kind <seed\|pattern>] [--limit <n>] [--out <dir>]` | 按过滤条件从词表读取启用词条批量执行扫描（`seed` 走完整评估，`pattern` 走扩词发现），输出统一 JSON 与 Markdown 商业简报。 |

## 4. 外部采集适配器与数据源状态约定

每个外部数据源返回统一健康状态结构 `SourceHealth`：

- `source`: `"google-suggest" | "serp" | "hn" | "reddit" | "app-store" | "chrome-store" | "seo-api"`
- `status`: `"ok" | "blocked" | "unavailable" | "skipped" | "error"`
- `httpStatus`: `number | null`
- `reason`: `string`（成功时为空字符串或简述，受阻/异常时记录具体原因）
- `fetchedAt`: ISO-8601 字符串

各适配器规范（实现位于 `scripts/lib/providers/`）：

1. **Google Suggest（`google-suggest.mjs`）**
   - 端点：`https://suggestqueries.google.com/complete/search?client=firefox&q=<encoded>`。
   - 能力：原词直查（最多 10 条）、12 字母抽样展开（`a, b, c, f, h, i, m, n, o, p, s, w`）、7 修饰词组合展开（`online`, `batch`, `without watermark`, `no signup`, `offline`, `chrome extension`, `mac`）。
   - 带显式超时、礼貌节流间隔及有限次告警重试；最终失败显式返回错误状态或抛 `UpstreamFetchError`。
2. **SERP 竞品采集与分析（`serp.mjs`）**
   - `DuckDuckGoSerpProvider`：访问 `https://html.duckduckgo.com/html/?q=<encoded>`，过滤广告位，提取自然结果 Top 10 `{ rank, url, domain, title, snippet }`。遇 `202`/`403`/`429` 或验证码/反爬拦截页时显式返回 `status: "blocked"` 与空列表。
   - `FileSerpProvider`：从外部提供的 SERP JSON 文件读取 Top 10 并做运行时 Schema 校验（便于 Agent 结合 web search 补充）。
   - 纯函数分类与提取：6 桶互斥域名分类器（`store_listing` / `ugc_forum` / `big_tech` / `vertical_incumbent` / `content_media` / `indie_or_niche_tool`）、4 类竞品弱点信号提取器（`paywall_or_watermark_friction` / `privacy_upload_friction` / `outdated_or_low_rated_competitor` / `multi_step_bloat`）、6 种 SERP 蓝海格局判定（`giant_monopoly` / `forum_gap` / `tutorial_to_tool_gap` / `weak_indie_gap` / `incumbent_friction_gap` / `mixed_competitive`）。
3. **社区痛点采集（`community.mjs`）**
   - `HnAlgoliaProvider`：调用 `https://hn.algolia.com/api/v1/search` 拉取近 90 天相关 story，统计帖子数、互动总分 `sum(points + num_comments * 2)` 与付费抱怨词命中条数。
   - `RedditSearchProvider`：带规范 User-Agent 调用 `https://www.reddit.com/search.json`；若遇 403/429/风控页面或非 JSON，显式返回 `status: "blocked"` 与原因，绝不伪造数据。
4. **商店竞品采集（`store.mjs`）**
   - `AppStoreProvider`：调用 Apple iTunes Search API（`https://itunes.apple.com/search?entity=software&limit=10&term=<encoded>`），提取有效软件竞品数、低分（`< 4.0`）与久未更新（`> 365` 天）竞品统计。
   - `ChromeStoreSerpAggregator`：Chrome Web Store 无官方免鉴权开放 JSON 搜索接口，显式标注 `chrome-store` 直连状态为 `unavailable`（说明原因），并在存在 SERP 结果时仅聚合 SERP 中的 `store_listing` 命中项，绝不编造评分或安装量。

## 5. Phase 1 / Phase 2 统一指标 Provider 接口（`metrics-provider.mjs`）

定义统一抽象接口（基类 `BaseMetricsProvider`），通过依赖注入供评估流程调用：

- **`FreeProxyMetricsProvider`（Phase 1）**：组合 Suggest、SERP、HN、Reddit、Store 适配器，输出 `dataPhase: "phase1-proxy"`、`phase1Demand`、`serpAnalysis`、`storeSummary`、`sources`，并将 `phase2Seo` 全部指标字段置为 `null`。
- **`ExactSeoMetricsProvider`（Phase 2 预留）**：支持 `dataforseo` / `ahrefs` / `semrush` / `google-ads` 配置检查（读取对应环境变量）。在未配置凭证时显式抛出 `ProviderNotConfiguredError`（注明所需环境变量）；在凭证齐备或测试注入精确数据时输出 `Phase2SeoMetrics`。

## 6. 商业可行性评分模型（`scoring.mjs`）

评分引擎为纯函数 `scoreOpportunity(input)`，不修改入参或全局状态，全部规则常量集中定义在 `scripts/lib/constants.mjs`：

- **四维权重**：`demandStrength`（25%）+ `competitionWeakness`（30%）+ `monetizationClarity`（25%）+ `mvpFeasibility`（20%），四舍五入得 `totalScore`（0–100）。
- **Phase 1 代理公式与 Phase 2 融合权重**：
  - `demandStrength`：Phase 1 结合 Google Suggest 原词/字母展开/修饰词 + 社区与商店验证（无 Google 渠道时按非 Google 满分归一化）；Phase 2 存在 `monthlySearchVolume` 时按 `volumeScore(65%) + trendScore(15%) + demandP1(20%)` 融合。
  - `competitionWeakness`：Phase 1 含 Google 渠道时以 50 起评，按 Top 3 / Rank 4–10 巨头扣分与论坛/媒体/独立站/弱点信号加分；无 Google 渠道时按商店弱竞品占比或纯社区早期信号评估；Phase 2 存在 `keywordDifficulty` 时按 `(100 - KD)(60%) + compP1(40%)` 融合。
  - `monetizationClarity`：Phase 1 按意图基础分（0–30）+ 商业场景词（0–20）+ 付费反摩擦词（0–20）+ 变现模式清晰度（0–20）+ 社区付费证据（0–10）+ 泛免费惩罚（-15）；Phase 2 存在 `cpcUsd` 时按 `marketMonetScore(45%) + monetP1(55%)` 融合。
  - `mvpFeasibility`：70 起评，按轻量标签加分（上限 +30）与重型风险词扣分（Phase 1/2 共用）。
- **5 条一票否决（Hard Veto，优先于总分分档）**：
  - `VETO_NO_TOOL_FORM`
  - `VETO_GIANT_LOCKDOWN`
  - `VETO_UNFEASIBLE_MVP`
  - `VETO_ZERO_DEMAND`
  - `VETO_NO_MONETIZATION`
- **分档规则**：
  - 触发任意 Veto → `Drop`。
  - 未触发 Veto：`totalScore >= 72 && 四维均 >= 50` → `Go`；`totalScore < 52` → `Drop`；其余 → `Watch`。

## 7. 验收标准

1. `config/keywords.json` 28 条初始词表 100% 通过运行时 Schema 校验；CLI `keywords list/add/enable/disable` 在临时副本上端到端验证通过且不破坏正式词表。
2. `scoreOpportunity` 精确通过 3 组黄金算例（样例 A = `Go` 92 分、样例 B = `Watch` 55 分、样例 C = `VETO_NO_TOOL_FORM` → `Drop`）以及 Phase 2 融合分支断言。
3. `ExactSeoMetricsProvider` 在未配置环境变量时显式抛 `ProviderNotConfiguredError`。
4. 真实联网执行 `node --test scripts/test/opportunity-radar.test.mjs`、`expand`、`evaluate` 与 `scan --kind seed --limit 3` 全部跑通，报告清晰标注每个外部数据源的真实状态（含受限来源的 `blocked`/`unavailable` 原因）。

## 8. 已知边界与不做项

- 本阶段不集成付费 SEO API 密钥、不自动绕过任何验证码或登录墙、不自动爬取 Chrome Web Store 渲染页。
- Reddit 未认证 JSON 接口在部分网络环境下返回 HTTP 403/429，此时系统仅如实记录 `status: "blocked"`，不尝试伪造浏览器会话或绕过风控。
- Phase 1 代理指标用于快速筛选与排序，所有 `Go` 候选词仍建议人工 10 分钟复核 SERP 与竞品定价后再立项。
