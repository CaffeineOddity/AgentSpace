---
name: opportunity-radar
description: 面向独立开发团队的商业机会雷达技能，用于维护搜索词表、基于零成本公开数据源扩词与评估小而美工具需求，并输出 Go/Watch/Drop 商业简报。触发词：机会雷达、找小而美工具、搜索词表、需求挖掘、选品调研、opportunity-radar、/opportunity-radar。
---

# opportunity-radar

定位、CLI 参数与评分公式唯一事实来源见 [specs/opportunity-radar.md](./specs/opportunity-radar.md) 与 [README.md](./README.md)。执行时一律使用本技能目录下 `scripts/cli.mjs` 的绝对路径（`<skill-dir>/scripts/cli.mjs`）。

## 执行工作流

按用户诉求选择对应路径执行：

1. **维护搜索词表（查看 / 新增 / 启停）**
   - 查看词表：`node <skill-dir>/scripts/cli.mjs keywords list [--channel ...] [--intent ...] [--kind ...] [--all]`
   - 新增词条：`node <skill-dir>/scripts/cli.mjs keywords add --id <kebab-id> --query "<q>" --kind <pattern|seed> --intent <convert|how-to|alternative|pain-point|store-gap> --channels <google,reddit,hn,chrome-store,app-store> [--tags ...] [--note "..."]`
   - 软启停：`node <skill-dir>/scripts/cli.mjs keywords disable --id <id>` 或 `enable --id <id>`（保留历史追溯，不物理删除）。

2. **宽网扩词发现（`pattern` 模式词）**
   - 运行：`node <skill-dir>/scripts/cli.mjs expand --id <pattern-id>`（或 `--query "<模式词>"`）。
   - 从输出的候选长尾词中挑选高商业修饰词分条目，引导用户确认后调用 `keywords add` 以 `kind: "seed"` 入库。

3. **单点需求深度评估（`seed` 种子词）**
   - 运行：`node <skill-dir>/scripts/cli.mjs evaluate --query "<q>" --intent <intent> --channels <channels> [--tags <tags>] [--out <dir>]`。
   - 若 SERP 采集被上游限流返回 `blocked`，可用 Agent 自身的 web search 采集 Top 10 保存为 SERP JSON，再通过 `--serp-file <path>` 重新评分，绝不伪造数据。

4. **批量选品扫描与商业简报输出**
   - 运行：`node <skill-dir>/scripts/cli.mjs scan [--channel ...] [--intent ...] [--kind seed|pattern] [--limit <n>] --out <dir>`。
   - 默认把报告写入当前工作区外的用户指定目录或临时输出目录，不要污染技能仓库目录。

## 输出与汇报要求

向用户汇报时，必须基于 CLI 真实生成的 JSON / Markdown 报告呈现以下 4 项事实：
1. **外部数据源健康度**：明确列出每个数据源的 `ok / blocked / unavailable / skipped / error` 状态及原因。
2. **机会分档排序**：按 `Go` → `Watch` → `Drop` 与总分降序给出结论，说明四维得分及是否触发 Hard Veto。
3. **关键证据摘录**：提炼 Suggest 补全广度、SERP 格局（巨头/论坛/独立站分布）、竞品弱点信号与社区/商店证据。
4. **下一步商业动作**：对 `Go` 词给出 10 分钟人工复核与 1 周 MVP 切入建议；对因竞争过卷落入 `Watch` 的词建议叠加反摩擦修饰词二次扩词。

## 红线约束

- Phase 1 代理模式下所有 Phase 2 精确字段（搜索量、KD、CPC）保持 `null`，汇报中明确标注 `phase1-proxy`，禁止口头估算搜索量。
- 严禁绕过任何验证码或访问控制；遇 `blocked` 如实向用户报告。
