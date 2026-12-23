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

## 验收

- pnpm typecheck / pnpm build / pnpm test 通过。
- ./run.sh dsh-grokbot -d 后重启 dsh web，health 返回 agentBotReady: true、providerRegistered: true。
- sync 返回 ok: true 且输出不含 token。
- ask "请只回复 OK" 返回 ok: true 且 text 含 OK。
- DSH Web 停止时 CLI 返回 "DSH Web 未运行" 的 JSON，退出码 3。

## 边界

- 不新建 agent；不修改 agent-bot。
- 不在任何输出中暴露密钥。
- 超时不会取消后台仍在执行的那一轮。
