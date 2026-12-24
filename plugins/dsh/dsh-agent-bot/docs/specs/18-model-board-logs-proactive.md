# 18. 按 Agent 选模型、任务看板、持久化日志与主动唤醒

## 背景与目标

围绕「默认 CEO 大脑 + 多员工协作团队 + 飞书通道 + 自主盈利推进」场景，补齐 `dsh-agent-bot` 最关键的三项功能缺口：

1. **按 Agent 独立配置模型**：允许不同岗位（CEO / 全栈研发 / 增长营销）各自指定 DSH 中可用的 `provider + model`，缺省仍跟随 DSH 全局默认模型。
2. **任务看板可视化 + 持久化运行日志 + 默认大脑设置 UI**：
   - 新增 `/agent-bot/tasks` 页面查看 `running` / `done` / `cancel` 任务、员工状态、待决问卷，并支持一键取消任务、一键立即复核/重试投递；
   - 运行日志落盘为 `{configDir}/logs/agent-bot.jsonl`（带自动轮转），重启 `dsh web` 不丢历史；
   - 全局设置页新增 `default_agent_id` 下拉选择。
3. **`proactiveAsk` 主动唤醒与 `dsh-cron-loop` 原生联动**：
   - 中枢暴露 `proactiveAsk()`，支持外部定时任务或管理台主动拉起指定 agent（缺省用默认大脑）并将结果经指定通道（如 `feishu`）推送给老板；
   - `dsh-cron-loop` 支持可选绑定 `agentBotId` 与 `deliverTarget`，到期直接走 `agentBot.proactiveAsk()`。

## 设计约定

### 1. 按 Agent 独立模型

- `AgentConfig` 与 `AgentWrite` 新增可选字段：
  ```ts
  model?: { provider: string; model: string }
  ```
- `EnsureAgentInput` 新增可选字段 `model?: { provider: string; model: string }`。
- `runtime.ts` 创建/恢复会话时模型优先级：`input.model`（`provider` 与 `model` 均非空）> `host.agentDefaultModel()?.currentSelection()`。
- 通道 `ask`、中继派发（`relay.ts`）、巡检叫醒（`liveness.ts`）均把目标 `AgentConfig.model` 透传给 `ensureAgent`。
- 新增 RPC 端点 `listModels`：通过 `ctx.get('llm')` 列出所有 provider 与模型清单，供 Agents 编辑页下拉选择。
- 招聘脚本 `manage-agents.mjs` 支持 `--model provider/model` 参数。

### 2. 任务看板与持久化日志

- 新增独立模块 `src/model/log-store.ts`（Repository 模式）：
  - `appendPersistedLog(kind, line)`：同时写入内存环形缓冲并追加写入 `{configDir}/logs/agent-bot.jsonl`；文件大于 2 MiB 时轮转为 `agent-bot.jsonl.1`。
  - `readPersistedLogs({ kind?, limit? })`：读取最近 N 条持久化日志（支持按 `boot / ask / scan / deliver / patrol` 筛选）。
- 新增 RPC 端点：
  - `listTasks`：返回 `{ running, done, cancel }` 三组任务清单（按 `createdAt` 降序）。
  - `cancelTask({ taskId })`：将 `running/` 下的任务移到 `cancel/`，并解绑关联会话。
  - `reconcileTask({ taskId })`：立即触发巡检器对该任务复核（补上报 / 重试失败投递）。
  - `listLogs({ kind?, limit? })`：读取持久化日志列表。
  - `proactiveAsk({ agentId?, prompt, deliverTo? })`：在管理台手动测试主动唤醒。
- 前端配置站新增：
  - `/agent-bot/tasks`（「任务看板」页面，支持按状态切换、查看任务详情与正文、一键取消、一键复核/重试）；
  - `/agent-bot/log` 升级为可筛选、带时间戳的持久化日志视图；
  - `/agent-bot/settings` 增加「默认团队大脑（`default_agent_id`）」下拉框。

### 3. 主动唤醒 `proactiveAsk` 与 `dsh-cron-loop` 联动

- `AgentBotService` 新增：
  ```ts
  proactiveAsk(req: AgentProactiveAskRequest): Promise<AgentProactiveAskResponse>
  ```
  - 若 `req.agentId` 省略或为 `'default'`，自动解析 `getDefaultAgent()`；找不到则显式抛错。
  - 若提供 `req.deliverTo`（`{ providerId, sessionParts, sender? }`），直接复用 `ask()` 的 `providerId + sessionParts` 路由（注册了 `deliver` 的通道如 `feishu` 会自动异步推送结果到指定群/私聊）；
  - 若省略 `req.deliverTo`，走内置 `local` 通道（`sessionParts: { session: req.sessionKey ?? 'proactive' }`）并展平返回本轮回复文本。
- `dsh-cron-loop` 的 `CronJobRecord` 新增可选字段：
  - `agentBotId?: string`（填具体 agentId 或 `'default'`）
  - `deliverTarget?: { providerId: string; sessionParts: Record<string, string>; sender?: string }`
  - 当 `job.agentBotId` 非空时，`cron-scheduler` 软依赖 `ctx.get('agentBot')` 直接调用 `proactiveAsk()`，无需自己维护独立会话，并把结果写入 `CronRunRecord`。

## 验收标准

- Agent 配置专属 `model` 后，新建会话的 `agentOptions` 使用该专属 `{ provider, model }`；未配置时回退全局默认模型。
- 持久化日志写入 `{configDir}/logs/agent-bot.jsonl`，清空内存缓存后仍可经 `listLogs` 读回。
- `listTasks` / `cancelTask` / `reconcileTask` RPC 全链路单测通过。
- `proactiveAsk` 支持默认大脑解析、本地同步返回与向已注册通道（`deliverTo`）推送；`dsh-cron-loop` 绑定 `agentBotId` 时成功调度 `proactiveAsk`。
- `dsh-agent-bot` 与 `dsh-cron-loop` 全部测试、构建与打包通过。
