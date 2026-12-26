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
  - 工作目录与项目自动识别（零配置）：
    - 默认 `spawn(..., { cwd: agent.workspace })`；当本次调用带入已存在的 `targetWorkspace`（如 `/agent_<slug>`、`agent_ask`、`dispatch_expert` 自动传递的调用方项目目录）且与 `agent.workspace` 不同时，**无需任何手动配置**，子进程 `cwd` 自动切至 `targetWorkspace`，并通过 `--add-dir <agent.workspace>` 保留技能仓目录可读，`agy` 会按 `cwd` 自动归属对应项目。
    - 外部会话缓存键：切换至目标项目目录时，按 `{sessionId}::{规范化目标目录}` 在 `cli-sessions.json` 分项目独立存储 `externalId`，确保不同项目自动维护各自独立的 `agy` 会话且互不串台。
  - 可选高级覆盖（`agy_project_sessions` / `agy_session`，不填即可用）：
    1. **全局项目目录映射**：`config.json` 可选字段 `agy_project_sessions: Record<string, AgyProjectSessionBinding>`，键为项目绝对路径（支持 `~` 展开并去尾斜杠），条目为 `{ project?, conversation_id?, continue_latest? }`。匹配顺序：以目标项目目录（`targetWorkspace || agent.workspace`）先精确匹配，未命中则按最长祖先路径前缀匹配。
    2. **单 Agent 固定绑定**：`agents.json` 可选字段 `AgentConfig.agy_session?: AgyProjectSessionBinding`。当调用带 `targetWorkspace` 时，先按 `targetWorkspace` 查全局项目映射，未命中再回退单 Agent `agy_session`；未带 `targetWorkspace` 时，优先单 Agent `agy_session`，再按字段回退匹配 `agent.workspace` 的全局项目映射。
    3. **参数生成优先级**：
       - **精确会话优先**：若覆盖配置了 `conversation_id`，或 `cli-sessions.json` 已记录当前项目槽的 `externalId`（显式配置优先于历史缓存，方便换绑），追加 `--conversation <id>`，**不再**传 `--continue` 或 `--project`（`agy` 自动继承该会话所属项目）。
       - **首轮默认新开独立会话**：尚无 `externalId` 时，若配置了 `project` 则追加 `--project <project>`；**默认不传 `--continue`**（避免与用户终端正在交互的同一会话冲突），仅当显式配置 `continue_latest: true` 时才追加 `--continue` 续接该项目/目录最近一条已有会话。首轮完成后将 JSON 返回的 `conversation_id` 写入 `cli-sessions.json`，次轮起自动切为 `--conversation <id>` 精准续接。
  - 权限映射：`danger-full-access` → `--dangerously-skip-permissions`；`workspace-write` → `--mode accept-edits`；`read-only` → `--mode plan`
  - 模型覆盖：若该 Agent 配置了 `model.model`，追加 `--model <model>`
  - 系统提示词：仅在**新建会话**（无 `externalId` 且未传 `--continue`）且存在非空已渲染 `promptText` 时，以清晰分隔块前置注入首轮 prompt；续接已有会话时不重复注入。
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
2. `parseAgySessionBinding` / `resolveAgyProjectSession` 正确完成路径归一化、精确与最长祖先前缀匹配，以及全局映射与单 Agent 绑定的级联解析。
3. `AgyCliStrategy` 与 `GrokCliStrategy` 分别生成符合真实 CLI 规范的参数（含 `agy` 的 `--project`、`--continue`、`--conversation`、`--add-dir` 与首轮提示词规则）与解析 JSON 响应（含多行日志前置 JSON 与纯文本降级）。
4. `CliAgentAdapter` 接入 `createAgentRuntime` 与 `createAgentBotService` 后，可完成首轮创建或按项目续接已有会话（显式 `conversation_id` 或 `--project ... --continue` → 自动记忆 `externalId` → 次轮 `--conversation`）、失败恢复与 `disposeAll()` 清理。
5. 管理台 `/agent-bot/settings`（全局运行引擎 + `agy` 项目会话映射）、`/agent-bot/agents`（单 Agent 运行引擎覆盖、固定 `agy` 项目/会话绑定与卡片徽标）及 `manage-agents.mjs`（`--run-agent`、`--agy-project`、`--agy-conversation`、`--agy-continue`）全部可用且构建打包通过。
