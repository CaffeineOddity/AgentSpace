# dsh-grokbot 设计与验收

## 目标

- CEO-Atom / Grok Bot 能从 Shell 驱动 agent-bot 的已有 agent，并拿到结构化完整结果。
- 内置可移植的 Grok token 同步与 xAI 模型配置模板。
- 只走 Path A（DSH Web + agent-bot），不做 headless 兜底。

## 接口

| 路径 | 方法 | 结果 |
|------|------|------|
| /grokbot/health | GET | 插件、agent-bot 就绪状态与 agent 列表 |
| /grokbot/sync | POST | 脱敏的同步结果 |
| /grokbot/ask | POST | 展平 pending 后的本轮结果 |

### 斜杠命令 `/grok`

- 通过软依赖 `commands` 服务注册 `/grok`：
  - `/grok refresh` / `/grok sync`：同步（必要时刷新）Grok OAuth token 到 `~/.dsh/.credentials.yaml` 的 `refs.XAI_API_KEY`，输出脱敏结果。
  - `/grok` / `/grok status`：查看凭证路径与中枢状态。

### agent 可见性

- agent-bot 清单里 `workspace` 不存在（或为空、不是目录）的 agent 视为不可用：`/grokbot/health` 的 `agents` 不返回它，`/grokbot/ask` 也不选择它。
- 选择顺序：显式 `agentId`（或 `agent`）> 配置的 `defaultAgentId` > 第一个可用 agent。显式或默认指向不可用 agent 时直接报错（显式 404、默认 503），**不再**回退到“第一个 agent”或“第一个 workspace 存在的 agent”。
- 没有可用 agent 时，health 返回空 `agents` 和 `defaultAgentId: null`。
- 只读过滤，不删除、不改写 agent-bot 的配置；workspace 恢复存在后该 agent 自动重新可用。

## 验收

- pnpm typecheck / pnpm build / pnpm test 通过。
- ./run.sh dsh-grokbot -d 后重启 dsh web，health 返回 agentBotReady: true、providerRegistered: true。
- workspace 不存在的 agent 不出现在 health.agents 中；指定它 ask 返回 404；默认指向它返回 503。
- sync 返回 ok: true 且输出不含 token。
- 对话框 `/grok refresh` 执行 token 同步并返回脱敏摘要；错误路径同样脱敏。
- ask "请只回复 OK" 返回 ok: true 且 text 含 OK。
- DSH Web 停止时 CLI 返回 "DSH Web 未运行" 的 JSON，退出码 3。

## 边界

- 不新建 agent；不修改 agent-bot。
- 不在任何输出中暴露密钥。
- 超时不会取消后台仍在执行的那一轮。
