# agy CLI 实时运行态监控与嵌入式 Agy Hub

## 背景与目标

`dsh-agy` 原先仅覆盖 Gemini API Key 与模型列表刷新。为了在 `http://127.0.0.1:3080/agy` 中直接观测本机 Antigravity CLI（`agy`）当前是**空闲**还是**正在操作哪个项目**，并直接在管理台内使用 `agy --hub` Web UI，本规格在 `plugins/cli-runtime/` 独立目录中新增两项能力：

1. **实时运行态监控（`AgyCliStatusMonitor`）**：聚合 `agy server status`、本机运行中的 `agy` 进程（含 `cwd` 与参数解析）以及 `dsh-agent-bot` 活跃回合记录，给出清晰的整体状态（`busy` / `interactive` / `idle`）与项目明细。
2. **受控 `agy --hub` 管理与页面嵌入（`AgyHubManager`）**：支持在 `/agy/hub` 启动、停止、重启 `agy --hub --hub-port <port>`，自动捕获本地访问 URL 并在页内以 `<iframe>` 嵌入（若上游响应头限制跨端口嵌入则明确提示并保留「新窗口打开」入口），插件卸载时自动终止托管子进程。

## 数据结构与接口设计

### 运行态快照（`AgyCliStatusSnapshot`）

- `overallState`: `'busy' | 'interactive' | 'idle'`
  - `busy`：`agy server` 存在活跃回合，或存在**未挂起**的 `print` 模式 `agy` 进程，或存在 `dsh-agent-bot` 活跃 `agy` 回合；
  - `interactive`：无上述忙态，但存在**未挂起**的交互式 TUI `agy` 进程；
  - `idle`：其余情况（仅有后台 `agy server`、`agy --hub` 驻留，或仅剩已暂停 `T` / 僵尸 `Z` 进程时均视为空闲）。
- `binary`: 解析到的 `agy` 可执行文件路径（查找顺序：`env:DSH_AGY_BIN` → `~/.local/bin/agy` → `PATH` 中 `agy`）。
- `server`: `{ state: 'running' | 'inactive' | 'unavailable', activeTurns: number, raw: string }`。
- `processes`: 本机 `agy` 进程列表，每项包含 `pid`、`mode`（`'print' | 'tui' | 'hub' | 'server' | 'other'`）、`processState`（`ps` `stat` 状态码，如 `S`/`R`/`T`/`Z`）、`tty`（控制终端，如 `ttys001` 或 `??`）、`suspended`（`T` 暂停或 `Z` 僵尸时为 `true`）、`cwd`、`projectName`、`projectFlag?`、`conversationId?`、`taskSummary?`（`--print` 命令行提取的任务内容摘要）、`elapsed`、`command`。无控制终端（`tty` 为 `??`/`?`）且非 `--print`/`--hub` 的后台驻留进程（如 `agy --print` 派生出的 language server）归类为 `server`，不误判为交互式 `tui`。
- `agentBotActive`: 从 `${AGENT_BOT_CONFIG_DIR || ~/.dsh/storages/agentbot}/agy-active.json` 读取并校验 PID 仍存活的活跃回合列表，每项包含 `sessionId`、`agentName`、`cwd`、`projectName`、`conversationId?`、`startedAt`、`pid`。
- `activeProjects`: 按项目目录去重汇总的活跃项目摘要（`path`、`name`、`state: 'busy' | 'interactive'`、`sources: string[]`、`conversationIds: string[]`、`taskSummaries: string[]`、`pids: number[]`）；已暂停（`T`）、僵尸（`Z`）及后台驻留 `server`/`hub` 进程不计入活跃项目。
- `checkedAt`: ISO-8601 时间戳。

### Agy Hub 状态（`AgyHubStatus`）

- `state`: `'stopped' | 'starting' | 'running' | 'error'`
- `port`: 当前或目标监听端口（默认 `4400`，范围 `1024–65535`）
- `url`: 捕获到的本地访问地址（如 `http://127.0.0.1:4400/#t=...`；未就绪为空字符串）
- `pid`: 托管子进程 PID（未运行或外部进程为 `null`）
- `cwd`: 启动目录
- `conversationId`: 从「实时状态」跳转时携带的聚焦会话 ID（仅作页面定位提示与命令复制，不传给 `agy --hub`）
- `external`: 是否检测到端口已被外部进程占用而非本插件托管
- `embeddable`: 探测根路径响应头后是否允许跨端口 `iframe` 嵌入（`X-Frame-Options` 为 `DENY`/`SAMEORIGIN` 或 `CSP frame-ancestors` 限制时为 `false`）
- `embedWarning`: 无法嵌入时的可读说明
- `startedAt`: 启动时间 ISO 字符串或 `null`
- `lastError`: 最近错误说明
- `recentLogs`: 最近日志行（有界上限 80 行）

## HTTP API（仅限回环 `/agy/api/*`）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/agy/api/cli-status` | 返回当前 `AgyCliStatusSnapshot` 与 `hub` 简要状态 |
| `GET` | `/agy/api/hub/status` | 返回当前 `AgyHubStatus` |
| `POST` | `/agy/api/hub/start` | 启动或切换托管 `agy --hub`，可选 `{ port?: number, cwd?: string, conversationId?: string }` |
| `POST` | `/agy/api/hub/stop` | 停止托管 `agy --hub` 子进程 |

## 行为约定

- 所有外部命令执行（`agy server status`、`ps`、`lsof`）与子进程启动均通过可注入接口解耦，便于单测离线验证。
- `dsh-agent-bot` 的 `CliAgentAdapter` 在执行 `agy` 回合前原子写入 `{configDir}/agy-active.json`，结束（含失败/中止）时在 `finally` 中移除该条记录；`dsh-agy` 读取时通过 `process.kill(pid, 0)` 过滤已退出进程的残留条目。
- `AgyHubManager` 仅在收到 `POST /agy/api/hub/start` 时按需拉起 `agy --hub --hub-port <port>`（不随插件启动强行占端口；**禁止**传入 `--conversation`，因 `agy` CLI 规定 `--conversation` 与 `--hub` 互斥）；若目标端口已有运行中的 Hub（托管或外部）则直接复用并更新聚焦会话提示；插件卸载时 `dispose()` 立即发送 `SIGTERM` 清理子进程。
- 不剥离、不代理绕过 `agy --hub` 的任何响应安全头；若 `embeddable === false`，前端清晰提示并由用户点击「新窗口打开」。

## 验收标准

1. `AgyCliStatusMonitor` 在不同组合（忙态 `--print` / `agent-bot` 活跃 / `server activeTurns > 0` / 仅 TUI 交互 / 完全空闲）下均输出准确 `overallState` 与 `activeProjects`。
2. `AgyHubManager` 能正确解析 `agy --hub` 输出 URL、检测 `X-Frame-Options` / `CSP frame-ancestors` 嵌入性、处理重复启动/端口非法/子进程异常退出与 `dispose()` 清理。
3. `/agy/api/cli-status`、`/agy/api/hub/status`、`/agy/api/hub/start`、`/agy/api/hub/stop` 全路由通过单测。
4. 管理台新增 `/agy/status` 独立侧栏页（「实时状态」）自动轮询展示 `agy` CLI 运行态，并将活跃项目与对应进程合并在同一卡片内展示（后台驻留与异常进程紧凑归档在卡片底部，不展示在 `/agy` 概览页），并对每个会话 ID 提供「在 Agy Hub 打开」深链（`/agy/hub?conversation=<id>&cwd=<path>&autoStart=1`）与「复制命令」；`/agy/hub` 支持按深链自动启动并在页内嵌入 `agy --hub`。
5. `dsh-agy` 的 `typecheck`、`test`、`build` 与 `dsh-agent-bot` 相关测试全部通过。

## 已知边界与不做项

- `lsof -d cwd` 在受限沙箱环境下可能无权限读取其他进程目录，此时降级为空 `cwd` 并保留命令行参数信息，不导致整次状态查询失败。
- 不通过反向代理篡改 `agy --hub` 的 `X-Frame-Options` / `CSP` 响应头。
