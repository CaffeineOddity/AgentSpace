# dsh-lark 规格说明书

## 背景与目标

`dsh-lark` 是 DeepSeek Harness (DSH) 的飞书 / Lark 通道 Provider 插件，负责在 **Lark（飞书） ↔ `@oddity/dsh-agent-bot`（智能体中枢） ↔ DSH Harness** 之间建立可靠、低延迟的双向通信。

本插件只负责飞书侧的协议接入、入站过滤、出站渲染与机器人配置管理；不管理 DSH 会话、不拼接 `sessionKey`、不拼装 prompt/skills，严格遵循 `dsh-agent-bot` 通道契约（见 `../../dsh-agent-bot/docs/specs/02-provider-contract.md` 与 `12-leader-experts-teamwork.md`）。

## 架构与设计原则

插件与 `dsh-agent-bot` 运行在同一个 DSH / Cordis 进程，按单一职责（SRP）、依赖倒置（DIP）、开闭原则（OCP）、接口隔离（ISP）与组合复用（CRP）组织模块：

```mermaid
flowchart LR
  Lark["飞书 / Lark 开放平台"] <-->|"WSS 长连接 / Open API"| Transport["transport/ (Adapter)"]
  Transport --> Inbound["inbound/ (去重 + 解析过滤)"]
  Inbound --> Bridge["bridge/ (Facade)"]
  Bridge <-->|"ctx.inject / ctx.get('agentBot')"| Hub["dsh-agent-bot"]
  Bridge --> Outbound["outbound/ (Strategy 渲染 + 发送)"]
  Outbound --> Transport
  Web["web.ts + React 管理台"] --> Config["config/ (Repository)"]
  Config --> Transport
  Config --> Bridge
```

- **传输适配器（Adapter）**：`plugins/transport/` 抽象 `LarkTransport` 与 `LarkApiClient` 接口，由 `@larksuiteoapi/node-sdk` 的 `WSClient` + `Client` 实现。业务层与单测不直接耦合 SDK 具体类。
- **出站渲染策略（Strategy）**：`plugins/outbound/renderer.ts` 将 `AgentOutboundMessage`（`markdown` / `text` / `image` / `link`）按策略转换为飞书发送载荷，并自动处理 `<at>` 与超长消息安全分片。
- **桥接门面（Facade）**：`plugins/bridge/agent-bridge.ts` 统一封装入站 `ask`、异步 `deliver`、群专家发现 `listGroupAgents`、任务板对话隔离 `conversationKey` 及降级文案。
- **配置仓储（Repository）**：`plugins/config/store.ts` 原子读写 `~/.dsh/storages/lark/config.json`（可用 `DSH_LARK_CONFIG_DIR` 覆盖），对 UI 返回脱敏凭证（`appSecret` 只返回是否已配置与掩码）。

## 与 agent-bot 契约

- **软依赖接入**：不将 `agentBot` 写入顶层 `inject`（仅 `inject = ['webServer']`）。在 `apply` 中用 `ctx.inject(['agentBot'], cb)` 登记 provider，并在 `c.effect` 卸载时调用返回 disposer；中枢热重载后自动重注册。
- **Provider 元数据**：
  - `id`: `'feishu'`
  - `label`: `'飞书 / Lark'`
  - `conversationKey(parts)`: 返回 `parts.chat_id`（不含 `app_id`，保证同群多机器人共享任务板）。
  - `listGroupAgents(parts)`: 扫描已启用的机器人配置，返回群白名单包含 `parts.chat_id`（或允许全部群）且已绑定 `agentId` 的成员投影。
  - `deliver({ sessionParts, messages })`: 按 `sessionParts.app_id` 找到对应机器人客户端，向 `sessionParts.chat_id` 按序逐条发送 `messages`。
- **入站参数**：
  - `agentId`: 当前机器人绑定的 `agentId`（未绑定则直接向飞书回复「当前机器人尚未绑定智能体，请前往 DSH 管理台配置」并停止）。
  - `context`: `用户[<senderName 或 senderId>]: <清理 @bot 占位符后的文本>`。
  - `meta.providerId`: `'feishu'`。
  - `meta.sessionParts`: `{ app_id, chat_id }`（严禁携带 `sender`、`webhook`、`toid`）。
  - `meta.sender`: 若配置 `senderIdMode = 'union_id'` 且事件提供 `union_id` 则取 `union_id`，否则取 `open_id`。
  - `meta.traceId`: 每条消息唯一 UUID。

## 入站行为约定

1. **事件去重**：按 `event_id` 与 `message_id` 做带 TTL（默认 10 分钟、上限 5000 条）的内存去重，防止飞书重试触发重复执行。
2. **防回环与类型过滤**：忽略非用户消息（`sender_type !== 'user'`）；v1 解析 `text` 与 `post` 富文本消息中的文本，其它未支持类型返回清晰提示并忽略。
3. **群聊与单聊规则**：
   - `p2p`（单聊）：受机器人 `allowP2p` 开关控制；关闭则忽略。
   - `group`（群聊）：若配置了 `allowedChatIds`（非空），只响应白名单内的 `chat_id`；且默认要求 `@` 当前机器人自身（比对启动时拉取的 bot `open_id`；`requireMentionInGroup = false` 时放行全部群消息）。
4. **回执与异步推送**：
   - 收到有效消息后，可选给原消息添加飞书表情回应（默认 `OnIt`）。
   - 若中枢不可用（`ctx.get('agentBot') === undefined`），回复固定文案「智能体中枢不可用，请联系管理员」。
   - 因为本插件注册了 `deliver`，`agentBot.ask()` 进入异步推送模式，立即返回回执；插件仅在 `ackMode === 'text'` 时发送文本回执，在 `ackMode === 'reaction'`（默认）时不重复发文字回执，避免刷屏。
   - 若 `ask()` 抛错，向飞书回复固定文案「处理失败，请稍后重试」，详细错误与 `traceId` 写入插件运行日志。

## 出站渲染约定

每条 `AgentOutboundMessage` 按顺序独立发送，不合并：

| `kind` | 飞书发送形态 | 说明 |
|---|---|---|
| `markdown` | 交互式卡片（`interactive`，Schema 2.0 `markdown` 元素） | 支持代码块、标题、列表、表格；若含 `atUserIds` / `atAll`，在正文首部拼接 `<at id=xxx></at>` / `<at id=all></at>`；超长文本自动按安全长度分片成多张卡片 |
| `text` | 文本消息（`text`） | 附带 `<at user_id="xxx"></at>` / `<at user_id="all"></at>` |
| `image` | 图片消息（`image`） | 若 `url` 为本地绝对路径，先调用飞书 `im.v1.image.create` 上传获取 `image_key` 后发送；若为 `http(s)` URL，下载后上传或降级发链接卡片 |
| `link` | 交互式卡片（`interactive`） | 展示链接标题与可点击 Markdown 链接（支持 `@`） |

## 配置数据模型

配置文件默认路径：`~/.dsh/storages/lark/config.json`（环境变量 `DSH_LARK_CONFIG_DIR` 可覆盖）。缺文件时返回内存默认值、不主动落盘。

```ts
interface LarkBotConfig {
  id: string                  // 内部唯一标识（UUID）
  name: string                // 展示名称
  enabled: boolean            // 是否启动长连接
  domain: 'feishu' | 'lark'   // 国内飞书或国际 Lark
  appId: string               // 飞书应用 App ID
  appSecret: string           // 飞书应用 App Secret（API 返回脱敏）
  agentId: string             // 绑定的 agent-bot 智能体 ID
  allowP2p: boolean           // 是否响应单聊（默认 true）
  requireMentionInGroup: boolean // 群聊是否必须 @ 机器人（默认 true）
  allowedChatIds: string[]    // 群白名单，空数组表示不限群
  ackMode: 'reaction' | 'text' | 'none' // 回执方式（默认 reaction）
  senderIdMode: 'open_id' | 'union_id'  // sender 标识模式（默认 open_id）
}
```

## 管理台路由与 API

页面路由：`GET /lark`（侧边栏 + 主窗口，复用仓库根 `ui/` 组件，包含「概览」「机器人」「日志」三页）。

API 前缀：`/lark/api`（仅接受回环请求，写操作校验 JSON Content-Type）：

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/lark/api/health` | 插件版本、中枢在线状态、provider 注册状态、各机器人连接态汇总 |
| `GET` | `/lark/api/agents` | 代理查询 `agentBot.listAgents()`，供机器人绑定下拉框使用 |
| `GET` | `/lark/api/bots` | 列出所有机器人配置（`appSecret` 脱敏）及实时运行态 |
| `POST` | `/lark/api/bots` | 新增或更新机器人配置并自动热重载对应长连接 |
| `DELETE` | `/lark/api/bots/:id` | 停止并删除指定机器人配置 |
| `POST` | `/lark/api/bots/:id/reconnect` | 手动重连指定机器人的长连接 |
| `GET` | `/lark/api/logs` | 读取最近内存运行日志（支持按级别过滤） |

## 验收标准

- `pnpm run typecheck`、`pnpm run test`、`pnpm run build` 全部通过。
- `dsh-agent-bot` 保留通道注册的 `conversationKey`，同 `chat_id` 不同 `app_id` 共享任务板单测通过。
- 单测覆盖：配置持久化与脱敏、事件去重、群聊/单聊过滤与 `@bot` 解析、Markdown/Text/Link/Image 渲染与长文本分片、入站 `ask` / 异步 `deliver` / 中枢不可用降级 / 未绑定 agent 拦截、Web API CRUD。
- 页面在 `http://127.0.0.1:3080/lark` 正常渲染，支持配置飞书 App 并绑定 agent-bot 智能体。

## 已知边界与不做项

- v1 只通过 `@larksuiteoapi/node-sdk` 的 `WSClient` 长连接接入，不实现公网 HTTP Webhook 回调服务器。
- v1 不下载入站图片/文件附件（收到非文本消息回复提示）；后续版本扩展。
- v1 不实现飞书卡片交互回调（如按钮审批 `approval/asked`）；审批提醒通过 `deliver` 文本/卡片下发。
- 不直接 npm 依赖 `@oddity/dsh-agent-bot`，通过 `plugins/types.ts` duck-type 契约交互。
