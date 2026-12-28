# dsh-agy 规格说明书

## 背景与目标

`dsh-agy` 是 DeepSeek Harness (DSH) 的 Antigravity / Google Gemini 模型供给插件，用于通过官方 Gemini API Key（Google AI Studio / BYOK / `GEMINI_API_KEY`）将 Gemini / Antigravity 模型系列接入 DSH Harness 的 `llm-pi-ai` 适配层，并提供 `/agy refresh` 斜杠命令、CLI 工具与 Web 管理台，一键刷新 API Key 与最新可用模型清单到 DSH 配置中。

## 架构与设计原则

遵循单一职责（SRP）、开闭原则（OCP）、依赖倒置（DIP）、接口隔离（ISP）与组合复用（CRP）：

```mermaid
flowchart LR
  Cmd["/agy refresh 命令 / CLI / Web UI"] --> Facade["AgyRefreshService (Facade)"]
  Facade --> KeyResolver["ApiKeyResolver (Chain of Responsibility)"]
  Facade --> Discovery["GeminiModelDiscovery (Adapter / Strategy)"]
  Discovery -->|"GET /v1beta/models"| Gemini["Google Gemini API"]
  Facade --> CredWriter["CredentialsYamlWriter (Repository)"]
  CredWriter -->|"原子写 refs.GEMINI_API_KEY"| Cred["~/.dsh/.credentials.yaml"]
  Facade --> PatchWriter["CordisPatchWriter (Repository)"]
  PatchWriter -->|"合并 providers.<id>"| Patch["~/.dsh/profiles/web/cordis.patch.yml"]
  Facade --> Registry["PiAiLiveRegistrar (Adapter)"]
  Registry -->|"register / replace 热更新"| PiAi["DSH llm-pi-ai (ctx.piAiProviders)"]
```

- **凭证解析链（Chain of Responsibility）**：`plugins/sync/key-resolver.ts` 按明确优先级解析官方 API Key：
  1. 本次显式传入的 Key（CLI `--key` 或 API 参数）；
  2. 插件配置保存的 Key（`~/.dsh/storages/agy/config.json`，`0600` 权限）；
  3. 当前进程环境变量（`config.apiKeyEnv` → `GEMINI_API_KEY` → `GOOGLE_API_KEY`）；
  4. 可选用户指定的 `.env` 文件（`config.envFilePath`）。
  绝不读取或绕过 Antigravity 客户端私有登录态或未公开接口。
- **模型发现适配器（Adapter）**：`plugins/sync/model-discovery.ts` 调用官方 Gemini API `GET {baseURL}/models`（使用 `x-goog-api-key` 请求头，避免把密钥暴露在 URL Query 或日志中），自动分页拉取全量模型，按 `supportedGenerationMethods`（含 `generateContent`）及配置的白名单/排除规则过滤，并归一化为 DSH `PiAiModelProfile`。
- **配置仓储（Repository）**：
  - `plugins/config/store.ts`：原子读写 `~/.dsh/storages/agy/config.json`（支持 `DSH_AGY_CONFIG_DIR` 覆盖），对 UI 返回脱敏配置（不暴露明文 API Key）。
  - `plugins/sync/credentials-writer.ts`：参考 `dsh-grokbot` 原子写入 `~/.dsh/.credentials.yaml` 的 `refs.<apiKeyEnv>`（`0600` 权限，保留其他所有字段与注释风格）。
  - `plugins/sync/patch-writer.ts`：使用 `yaml` 解析并无损更新 `~/.dsh/profiles/web/cordis.patch.yml` 的 `llm-pi-ai.config.providers.<providerId>`（保留已有 `xai` / `deepseek` 及其他插件条目）。
- **运行期热注册（Adapter）**：`plugins/sync/live-registrar.ts` 软依赖 `ctx.inject(['piAiProviders'], ...)`，启动与每次 `/agy refresh` 时直接调用 `register()` / `replace()`，使新模型无需重启 `dsh web` 即可立即生效。
- **刷新门面（Facade）**：`plugins/sync/refresh-service.ts` 编排 Key 解析 → 模型拉取 → `.credentials.yaml` 写入 → `cordis.patch.yml` 合并 → 本地缓存保存 → `piAiProviders` 热刷新全流程；所有错误信息与日志统一经脱敏处理（绝不泄露 `AIza...` 等密钥）。

## 斜杠命令 `/agy`

通过软依赖 `ctx.inject(['commands'], ...)` 注册全局命令 `/agy`：

| 命令 | 行为 |
|---|---|
| `/agy` 或 `/agy status` | 展示当前 Provider 路由、Key 来源与脱敏状态、上次刷新时间、模型数量与配置文件路径 |
| `/agy refresh` | 立即执行完整刷新：同步 Key 到 `~/.dsh/.credentials.yaml`，拉取最新模型，更新 `cordis.patch.yml` 并热更新 `piAiProviders` |
| `/agy models` | 列出当前已同步的所有模型 ID、展示名与上下文/输出窗口 |

## 管理台与 HTTP API

- 页面路由：`GET /agy`（`http://127.0.0.1:3080/agy`），复用仓库根 `ui/` 组件，包含「概览」「实时状态（`/agy/status`）」「Agy Hub（`/agy/hub`）」「配置」「模型清单」五页。
- API 前缀：`/agy/api`（仅允许回环连接）：

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/agy/api/health` | 插件版本、Key 配置态、Provider 热注册状态、上次刷新状态与模型数 |
| `GET` | `/agy/api/config` | 返回脱敏配置、各路径与上次同步结果 |
| `POST` | `/agy/api/config` | 保存配置（编辑时 `apiKey` 留空保留旧密钥） |
| `POST` | `/agy/api/refresh` | 触发一次刷新（可选传入 `{ apiKey?, dryRun? }`） |
| `GET` | `/agy/api/models` | 返回当前已同步模型清单 |
| `GET` | `/agy/api/cli-status` | 返回 `agy` CLI 实时运行态、活跃项目列表与 Hub 摘要（见 `plugins/cli-runtime/specs/cli-runtime.md`） |
| `GET` | `/agy/api/hub/status` | 返回托管 `agy --hub` 状态与本地嵌入 URL |
| `POST` | `/agy/api/hub/start` | 启动托管 `agy --hub --hub-port <port>` |
| `POST` | `/agy/api/hub/stop` | 停止托管 `agy --hub` |

## CLI 工具

提供 `bin/dsh-agy.mjs`（退出码 `0` 成功，`1` 刷新失败，`2` 参数错误）：

```bash
node bin/dsh-agy.mjs status
node bin/dsh-agy.mjs refresh [--key <GEMINI_API_KEY>] [--provider agy] [--no-patch]
node bin/dsh-agy.mjs print-patch
```

## 默认模型过滤与配置模型

```ts
interface AgyPluginConfig {
  version: 1
  providerId: string        // 默认 'agy'（也可选 'google' / 'google-ai-ultra'）
  displayName: string       // 默认 'Antigravity (Gemini)'
  api: 'google-generative-ai' | 'google-interactions' // 默认 'google-generative-ai'
  baseURL: string           // 默认 'https://generativelanguage.googleapis.com/v1beta'
  apiKeyEnv: string         // 默认 'GEMINI_API_KEY'
  apiKey: string            // 可选保存在本机 0600 文件中的官方 API Key
  envFilePath: string       // 可选 .env 路径
  includePrefixes: string[] // 默认 ['gemini-']
  excludeKeywords: string[] // 默认 ['embedding', 'aqa', 'imagen', 'veo', 'tts', 'audio', 'live', 'robotics']
  syncCredentials: boolean  // 默认 true：写入 ~/.dsh/.credentials.yaml
  syncCordisPatch: boolean  // 默认 true：写入 ~/.dsh/profiles/web/cordis.patch.yml
  models: SyncedModelInfo[] // 最近同步落盘的模型缓存
  lastRefreshedAt: string | null
  lastError: string
}
```

## 验收标准

- `pnpm run typecheck`、`pnpm run test`、`pnpm run build` 全部通过。
- 单测覆盖：Key 解析链优先级与 `.env` 解析、密钥脱敏、Gemini `/v1beta/models` 分页发现与模型过滤、`~/.dsh/.credentials.yaml` 原子 upsert、`cordis.patch.yml` 无损合并（保留 `xai`/`deepseek` 等已有 provider）、`AgyRefreshService` 端到端刷新与热注册、`/agy` 命令分发、`/agy/api` 全路由。
- 页面在 `http://127.0.0.1:3080/agy` 正常渲染，并支持配置 Key 与一键刷新。

## 已知边界与不做项

- 只使用官方 Gemini API Key（Google AI Studio / BYOK / `GEMINI_API_KEY`）与公开 `GET /v1beta/models` 接口；不读取或逆向 Antigravity 客户端私有认证态。
- 写入 `cordis.patch.yml` 后若未挂载 `piAiProviders` 热注册服务，需重启 `dsh web` 生效；若已挂载 `piAiProviders` 则即时生效。
