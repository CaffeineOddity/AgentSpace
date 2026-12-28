# cli-runtime

`dsh-agy` 的 Antigravity CLI 运行态监控与内置 `agy --hub` 进程管理模块。

- 规格正文：[specs/cli-runtime.md](./specs/cli-runtime.md)
- 对外接口：
  - `AgyCliStatusMonitor`（`status-monitor.ts`）：采集 `agy server status`、本机 `agy` 进程及项目目录（`cwd`）、`dsh-agent-bot` 活跃 `agy` 回合，输出统一运行态快照。
  - `AgyHubManager`（`hub-manager.ts`）：受控启停 `agy --hub --hub-port <port>`，解析带鉴权片段的本地 Web UI URL，探测 `iframe` 嵌入兼容性，并在插件卸载时回收子进程。
  - `types.ts`：对外数据结构与可注入端口接口（供 `plugins/api.ts`、`plugins/web.ts` 与单测使用）。
