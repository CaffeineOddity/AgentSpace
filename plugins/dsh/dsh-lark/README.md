# dsh-lark

[English](./README.en.md) | 中文

DeepSeek Harness (DSH) 的飞书 / Lark 通道 Provider 插件：通过飞书官方 WebSocket 长连接实现 **Lark ↔ `dsh-agent-bot` ↔ DSH Harness** 双向通信，无需公网域名或内网穿透。

规格与边界（唯一事实来源）：[docs/specs/overview.md](./docs/specs/overview.md)。

## 架构

```mermaid
flowchart LR
  Feishu["飞书 / Lark 开放平台"] <-->|"WSS 长连接 + Open API"| Plugin["dsh-lark 插件"]
  Plugin <-->|"同进程 registerProvider / ask / deliver"| Bot["@oddity/dsh-agent-bot"]
  Bot <--> DSH["DSH Harness Agent 会话"]
```

## 核心能力

- **零公网依赖接入**：基于 `@larksuiteoapi/node-sdk` 的 `WSClient` 主动建立出站长连接，支持国内飞书（`feishu`）与海外 Lark（`lark`），单进程可同时托管多个飞书机器人。
- **无缝对接 `dsh-agent-bot`**：软依赖注册 `feishu` Provider，支持 `ask` 入站、异步 `deliver` 推回（含直答、多专家协作收口、问卷与审批提醒）、`conversationKey` 同群任务板共享及 `listGroupAgents` 群成员投影。
- **富文本卡片出站**：Markdown 自动渲染为飞书交互式卡片（支持代码块/表格/`@` 成员与超长内容安全分片），支持图片上传发送与 Reaction 表情回执。
- **内置管理台**：访问 `http://127.0.0.1:3080/lark` 配置 App 凭证、绑定智能体下拉、管理群白名单、查看长连接状态与运行日志。

## 飞书开放平台准备

1. 在飞书开放平台创建企业自建应用，开启「机器人」能力，获取 **App ID** 与 **App Secret**。
2. 权限管理开通以下常用权限：
   - `im:message`、`im:message.p2p_msg:readonly`、`im:message.group_at_msg:readonly`
   - `im:message:send_as_bot`、`im:message.reactions:write_only`、`im:resource`
3. 事件与回调 → 订阅方式选择 **「使用长连接接收事件」**，添加事件 `im.message.receive_v1`。
4. 发布应用版本后，将机器人拉入目标群或直接私聊。

## 安装与使用

在 `plugins/dsh` 目录下：

```bash
# 确保已安装 dsh-agent-bot
./run.sh dsh-agent-bot -d

# 安装并启用 dsh-lark
cd dsh-lark && pnpm install && pnpm run build
cd .. && ./run.sh dsh-lark -d
```

打开 `http://127.0.0.1:3080/lark`，在「机器人」页新增飞书应用凭证并绑定一个 `agent-bot` 智能体，启用后即可在飞书单聊或群里 `@机器人` 开始对话。

## 开发

```bash
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
```

配置默认保存在 `~/.dsh/storages/lark/config.json`（可用环境变量 `DSH_LARK_CONFIG_DIR` 覆盖）。
