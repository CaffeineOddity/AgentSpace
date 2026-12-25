# 19. 运行引擎切换（`run-agent`: `dsh` | `agy` | `grok`）

## 背景与目标

`dsh-agent-bot` 原本仅通过 DSH 宿主内置 `agents` 运行时执行智能体会话。为了在同一套多通道（飞书 / 网页对话 / 定时任务 / 协作看板）与配置管理体系下，灵活复用用户本机已登录的 **Antigravity CLI（`agy`）** 与 **Grok CLI（`grok`）** 订阅配额与工具链，本规格新增 `run-agent` 运行引擎切换能力：

- 支持三种引擎：`dsh`（默认，DSH 原生运行时）、`agy`（Google Antigravity CLI headless 模式）、`grok`（xAI Grok CLI headless 模式）。
- 支持**两级配置 + 级联回退**：
  1. **全局默认**：`config.json` 中 `run_agent?: 'dsh' | 'agy' | 'grok'`（缺省 `'dsh'`），可在 `/agent-bot/settings` 统一控制。
  2. **单 Agent 覆盖**：`agents.json` 中 `AgentConfig.run_agent?: 'dsh' | 'agy' | 'grok'`（缺省继承全局设置），可在 `/agent-bot/agents` 与 `manage-agents.mjs` 按岗位单独指定（例如 CEO 保留 `dsh` 以使用原生看板工具，研发/增长员工走 `agy` 或 `grok`）。

## 架构与设计模式

严格遵循 **SOLID 原则** 与经典设计模式，避免在 `service.ts` / `ask.ts` / `relay.ts` 中散落 `if/else` 分支：

1. **策略模式（Strategy）**：`CliBackendStrategy` 抽象各 CLI 的可执行文件解析、命令行参数构造与 JSON 输出解析；分别由 `AgyCliStrategy` 和 `GrokCliStrategy` 实现，满足开闭原则（OCP，未来新增 `claude` / `codex` CLI 无需改动调用链）。
2. **适配器模式（Adapter）**：`CliAgentAdapter` 将外部 CLI 的一次性 headless 进程调用适配为 `dsh-agent-bot` 统一的 `AgentLike` 接口（`session.seq` / `snapshotEvents()` / `followup()` / `whenIdle()` / `status`），产出标准 `turn/start` + `assistant/message` 事件流，复用现有全部入站队列、会话续接、异步 `deliver` 与 `proactiveAsk` 链路。
3. **工厂模式（Factory）**：`createCliStrategy(mode)` 按 `RunAgentMode` 创建对应 CLI 策略；`createAgentRuntime` 根据解析后的 `runAgent` 路由至 DSH 原生运行时或 `CliAgentRuntime`。
4. **仓储模式（Repository）**：`CliSessionStore` 将 `{ sessionId → { runner, externalId, turnedOnce } }` 原子落盘至 `{configDir}/cli-sessions.json`，实现进程重启后的外部会话续接（`agy --conversation <id>` / `grok -r <id>`）。

## CLI 映射约定

### `agy`（Google Antigravity CLI）
- 可执行文件查找顺序：`env:AGENT_BOT_AGY_BIN` → `~/.local/bin/agy` → `PATH` 中的 `agy`。
- 命令构造：
  - `agy --print <prompt> --output-format json`
  - 工作目录：`spawn(..., { cwd })`
  - 会话续接：若已有 `externalId`，追加 `--conversation <externalId>`
  - 权限映射：`danger-full-access` → `--dangerously-skip-permissions`；`workspace-write` → `--mode accept-edits`；`read-only` → `--mode plan`
  - 模型覆盖：若该 Agent 配置了 `model.model`，追加 `--model <model>`
  - 系统提示词：首轮尚无 `externalId` 且存在非空已渲染 `promptText` 时，以清晰分隔块前置注入首轮 prompt（续接轮不重复注入）。
- 输出解析：解析 JSON 中的 `response` / `result` / `text` 与 `conversation_id` / `conversationId` / `session_id`；非 JSON 时降级为原始标准输出文本。

### `grok`（xAI Grok CLI）
- 可执行文件查找顺序：`env:AGENT_BOT_GROK_BIN` → `~/.grok/bin/grok` → `PATH` 中的 `grok`。
- 命令构造：
  - `grok -p <prompt> --output-format json --cwd <cwd>`
  - 会话续接：首轮传 `-s <sessionId>`；后续轮传 `-r <externalId>`
  - 系统提示词：若存在非空已渲染 `promptText`，传 `--rules <promptText>`
  - 权限映射：`danger-full-access` → `--permission-mode bypassPermissions --always-approve`；`workspace-write` → `--permission-mode acceptEdits`；`read-only` → `--permission-mode plan`
  - 模型覆盖：若该 Agent 配置了 `model.model`，追加 `-m <model>`
- 输出解析：解析 JSON 中的 `text` / `response` / `result` 与 `sessionId` / `session_id`；非 JSON 时降级为原始标准输出文本。

## 兼容性与错误处理

- 向后兼容：`config.json` 与 `agents.json` 缺省不写 `run_agent`（行为与 `'dsh'` 完全一致），不破坏已有单测与存量配置。
- 错误隔离：CLI 找不到可执行文件、非零退出码或超时失败时，单轮 `whenIdle()` 显式 reject 并带可读错误（含 stderr 尾部），同时自动复位会话队列状态，不导致后续轮次永久卡死；插件 `disposeAll()` 时终止在途子进程。
- 已知边界：DSH 原生看板工具（`open_task` / `dispatch_expert` 等）依赖 DSH 进程内 `agentCtx` 注入；以 `agy` / `grok` 运行的智能体定位为单 Agent 执行/问答/编码专家（仍可通过 `agent-hiring` 等工作区技能和完整本地 CLI 工具干活）。

## 验收标准

1. `parseRunAgent` / `resolveRunAgent` 正确校验与级联回退（单 Agent 优先 → 全局默认 → `'dsh'`）。
2. `AgyCliStrategy` 与 `GrokCliStrategy` 分别生成符合真实 CLI 规范的参数与解析 JSON 响应（含多行日志前置 JSON 与纯文本降级）。
3. `CliAgentAdapter` 接入 `createAgentRuntime` 与 `createAgentBotService` 后，可完成首轮创建 + 二轮续接（带上 `externalId`）、失败恢复与 `disposeAll()` 清理。
4. 管理台 `/agent-bot/settings`（全局运行引擎）、`/agent-bot/agents`（单 Agent 运行引擎覆盖 + 卡片徽标）及 `manage-agents.mjs`（`--run-agent dsh|agy|grok|default`）全部可用且构建打包通过。
