# dsh-grokbot

让 CEO-Atom / Grok Bot 通过本机 HTTP Bridge 指挥 DSH（DeepSeek Harness）里 agent-bot 的 agent 执行任务，并可靠拿到结构化、完整的结果；同时内置 Grok (xAI) token 同步与模型配置模板。

只走 **Path A**：DSH Web + agent-bot。DSH Web 没启动时 CLI 直接返回结构化错误，不做 headless 兜底。

## 架构

~~~mermaid
flowchart LR
  Caller["CEO-Atom / Grok Bot（Shell）"] -->|CLI| CLI["bin/dsh-grokbot.mjs"]
  CLI -->|"HTTP 127.0.0.1:3080/grokbot/*"| Bridge["dsh-grokbot Bridge（挂在 DSH webServer 上）"]
  Bridge -->|"registerProvider('grokbot') + ask()"| Bot["agent-bot 中枢"]
  Bot --> DSH["DSH agent 会话"]
  Bridge -->|"POST /sync"| Sync["src: plugins/sync/grok-sync.ts"]
  Sync -->|"读 / 刷新"| Grok["~/.grok/auth.json"]
  Sync -->|"原子写 refs.XAI_API_KEY"| Cred["~/.dsh/.credentials.yaml"]
~~~

## Bridge 地址

- Base URL：http://127.0.0.1:3080/grokbot（DSH Web 默认端口 3080，只监听 127.0.0.1；可用 DSH_WEB_PORT 改端口，CLI 用 DSH_GROKBOT_URL 覆盖 base URL）。
- 选择挂在 DSH 自带 webServer 上而不是另开端口：与 dsh-cron-loop（/cron）、dsh-agent-bot（/agent-bot）一致，无需管理额外端口和进程生命周期。
- 访问控制：
  - DSH 0.3 的路由默认要求浏览器会话，本插件路由声明 auth: anonymous，便于本机脚本调用；
  - 只接受来自回环地址的连接；
  - POST 必须带请求头 x-dsh-grokbot: 1，阻止浏览器跨站简单请求（CSRF）。

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | /grokbot/health | { ok, plugin, version, agentBotReady, providerRegistered, defaultAgentId, defaultAgentName, agents: [{ id, name, slug, workspace, workspaceExists }] } |
| POST | /grokbot/sync | 同步 / 必要时刷新 Grok token，返回 { ok, synced, refreshed, remainingSeconds, expiresAt, credentialsPath, error? }，绝不含 token |
| POST | /grokbot/ask | 见下 |

### POST /grokbot/ask

请求体：

~~~json
{ "message": "请只回复 OK", "agentId": "xiyao", "taskId": "DK-5", "botId": "ceo-atom", "sender": "ceo-atom", "syncBeforeAsk": false, "timeoutMs": 600000 }
~~~

- message 或 prompt 必填。
- agentId 可选，支持 id / 名字 / slug；不填时用配置 defaultAgentId（或环境变量 DSH_GROKBOT_DEFAULT_AGENT），再不行取第一个 workspace 存在的 agent。不会新建 agent。
- taskId / groupId / sessionId → sessionParts.group_id（默认 default）；botId → sessionParts.bot_id（默认 grokbot）；providerId 固定 grokbot。
- 同一 (agent, bot_id, group_id) 会复用 agent-bot 的会话槽（取决于该 agent 的 reuse_session 配置），可用于多轮。
- 在进程内 await pending，把本轮结果展平后一次返回：

~~~json
{ "ok": true, "traceId": "...", "agentId": "...", "agentName": "...", "sessionKey": "grokbot_...", "botId": "...", "groupId": "...", "messages": [{ "kind": "markdown", "text": "OK" }], "text": "OK", "empty": false, "durationMs": 1234, "timedOut": false }
~~~

- 超时返回 HTTP 504、timedOut: true；该轮仍在后台继续。
- syncBeforeAsk 为 true（或配置 / 环境变量 DSH_GROKBOT_SYNC_BEFORE_ASK）时先同步 token，失败则返回 502 不派发。

## 斜杠命令

在任意 DSH 对话框输入：

- `/grok refresh`（或 `/grok sync`）：同步并在临期时自动刷新 `~/.grok/auth.json` token 到 `~/.dsh/.credentials.yaml`（`refs.XAI_API_KEY`）。
- `/grok status`（或 `/grok`）：查看凭证路径与 `agent-bot` 就绪状态。

## CLI

~~~bash
cd plugins/dsh/dsh-grokbot
node bin/dsh-grokbot.mjs health
node bin/dsh-grokbot.mjs sync
node bin/dsh-grokbot.mjs ask "请只回复 OK" --agent xiyao --task demo-1
echo "较长的任务描述" | node bin/dsh-grokbot.mjs ask - --agent xiyao --sync --timeout 900000
node bin/dsh-grokbot.mjs print-model-patch
~~~

退出码：0 成功；1 Bridge 返回失败；2 参数错误；3 DSH Web 未运行 / Bridge 不可达；4 客户端超时；5 返回非 JSON。

## Grok token 同步（内置，可移植）

plugins/sync/grok-sync.ts 用 TypeScript 完整移植了 ~/.dsh/storages/scripts/sync-grok-token.py，不依赖该脚本：

1. 读 ~/.grok/auth.json（可用 grokAuthPath 配置或 DSH_GROKBOT_GROK_AUTH_PATH 覆盖），取第一条 entry 的 key 与 refresh_token。
2. 本地 base64url 解析 JWT exp。
3. 剩余 > 30 分钟：直接同步。
4. 剩余 ≤ 30 分钟：POST https://auth.x.ai/oauth2/token（grant_type=refresh_token + 同一 client_id）刷新，并把新 access token（及轮换后的 refresh_token）原子写回 ~/.grok/auth.json（0600）。
5. 原子更新 ~/.dsh/.credentials.yaml 的 refs.XAI_API_KEY（同目录临时文件 0600 + rename），保留其它字段。

与原脚本的差异：原脚本非原子覆写 credentials、不回写 ~/.grok/auth.json；本实现两者都做了加固。

安全：返回值、日志、错误信息都不包含 token / refresh_token；错误信息还会兜底脱敏长随机串。

## 新机器接入

1. 安装 DSH（@deepseek-ai/dsh）与 dsh-agent-bot，并在 Grok CLI 登录（生成 ~/.grok/auth.json）。
2. 配置 Grok 模型：运行 node bin/dsh-grokbot.mjs print-model-patch，把输出合并进 ~/.dsh/profiles/web/cordis.patch.yml。模板内容：

~~~yaml
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      xai:
        displayName: Grok
        apiKeyEnv: XAI_API_KEY
        models:
          - id: grok-4.7
            name: grok-4.7
          - id: grok-4.6
            name: Grok 4.6
          - id: grok-build-0.1
            name: Grok Build 0.1
~~~

   如果已有 - id: llm-pi-ai 条目，只合并 providers.xai，不要重复同 id 条目。模板见 templates/xai-models.cordis.patch.yml。
3. 安装插件：在 plugins/dsh 目录执行 ./run.sh dsh-grokbot -d，然后重启 dsh web（~/.dsh/run.sh --restart --nohup）。
4. 同步 token：node bin/dsh-grokbot.mjs sync。
5. 验证：node bin/dsh-grokbot.mjs health，然后 node bin/dsh-grokbot.mjs ask "请只回复 OK"。

## 开发

~~~bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
~~~

设计见 docs/specs/overview.md。
