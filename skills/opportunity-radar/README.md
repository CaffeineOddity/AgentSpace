# opportunity-radar

面向独立开发团队的通用机会雷达技能：维护可扩展搜索词表，通过零成本公开数据源（Google Suggest、DuckDuckGo SERP、Hacker News Algolia、Reddit、Apple App Store）采集需求与竞品信号，结合确定性商业评分模型输出 `Go` / `Watch` / `Drop` 商业简报，并预留 Phase 2 精确 SEO API（DataForSEO / Ahrefs / Semrush / Google Ads）统一接口。

## 定位与边界

- **适用范围**：独立开发选品调研、长尾工具词扩词发现、单点工具需求评估与周期性批量扫描。
- **零外部依赖**：基于 Node.js v22+ 原生 ESM（`.mjs`）实现，无需 `npm install`。
- **数据诚实边界**：Phase 1 仅输出零成本代理指标（Phase 2 精确字段保持 `null`）；遇到上游限流或风控时显式记录 `blocked` / `unavailable`，绝不绕过验证码或伪造数据。
- **详细规范**：见 [specs/opportunity-radar.md](./specs/opportunity-radar.md)（唯一事实来源）。

## 目录结构

- `specs/opportunity-radar.md`：需求背景、词表 Schema、CLI 契约、采集适配器与评分模型规范。
- `SKILL.md`：面向 Agent 的精炼执行指引。
- `config/keywords.json`：初始 28 条搜索词表（支持团队持续增改与启停）。
- `scripts/cli.mjs`：CLI 主入口。
- `scripts/lib/`：词表存储、运行时校验、规则常量、外部数据源适配器、Phase 1/2 指标 Provider、纯函数评分引擎与报告生成器。
- `scripts/test/opportunity-radar.test.mjs`：集成测试、黄金算例与实网 smoke 测试。

## 快速用法

在技能目录下执行（或使用 `scripts/cli.mjs` 绝对路径）：

```bash
# 1. 查看启用的词表（支持 --channel / --intent / --kind / --all）
node scripts/cli.mjs keywords list --intent convert

# 2. 新增词条 / 启停词条（软停用，不物理删除）
node scripts/cli.mjs keywords add \
  --id seed-pdf-table-to-csv \
  --query "pdf table to csv offline" \
  --kind seed \
  --intent convert \
  --channels google,reddit \
  --tags pdf,csv,privacy,client-side-feasible \
  --note "离线表格提取刚需"
node scripts/cli.mjs keywords disable --id seed-pdf-table-to-csv
node scripts/cli.mjs keywords enable --id seed-pdf-table-to-csv

# 3. 对模式词做 Google Suggest 扩词发现
node scripts/cli.mjs expand --id pat-convert-to-csv

# 4. 对单个工具词做深度评估并输出报告
node scripts/cli.mjs evaluate \
  --query "bank statement pdf to csv" \
  --intent convert \
  --channels google,reddit \
  --tags pdf,finance,web,b2b,credit-pack,client-side-feasible \
  --out /tmp/opportunity-radar-out

# 5. 按词表批量扫描并生成 JSON + Markdown 简报
node scripts/cli.mjs scan --kind seed --limit 3 --out /tmp/opportunity-radar-out

# 6. 运行自动化测试（含 Schema 校验、黄金算例与实网 smoke）
node --test scripts/test/opportunity-radar.test.mjs
```
