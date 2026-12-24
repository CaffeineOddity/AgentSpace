# dsh-lark

English | [中文](./README.md)

Feishu / Lark channel provider plugin for DeepSeek Harness (DSH): enables bidirectional **Lark ↔ `dsh-agent-bot` ↔ DSH Harness** communication over Feishu's official WebSocket long connection, with no public domain or tunnel required.

Specification (single source of truth): [docs/specs/overview.md](./docs/specs/overview.md).

## Architecture

```mermaid
flowchart LR
  Feishu["Feishu / Lark Open Platform"] <-->|"WSS Long Connection + Open API"| Plugin["dsh-lark Plugin"]
  Plugin <-->|"In-process registerProvider / ask / deliver"| Bot["@oddity/dsh-agent-bot"]
  Bot <--> DSH["DSH Harness Agent Sessions"]
```

## Capabilities

- **Zero public-endpoint setup**: Uses `@larksuiteoapi/node-sdk` `WSClient` outbound WebSocket connections, supporting both `feishu` (CN) and `lark` (Global) with multi-bot management in one process.
- **Native `dsh-agent-bot` integration**: Soft-depends on `agentBot` to register the `feishu` provider with `ask`, async `deliver`, `conversationKey` (shared group task board), and `listGroupAgents`.
- **Rich card outbound**: Renders Markdown into Feishu interactive cards with `<at>` mentions, automatic safe chunking, image upload, and reaction acknowledgements.
- **Built-in management UI**: Manage bot credentials, bind `agent-bot` agents, configure group allowlists, and inspect live connection status and logs at `http://127.0.0.1:3080/lark`.

## Installation & Usage

From `plugins/dsh`:

```bash
./run.sh dsh-agent-bot -d
cd dsh-lark && pnpm install && pnpm run build
cd .. && ./run.sh dsh-lark -d
```

Open `http://127.0.0.1:3080/lark`, add your Lark App ID / App Secret, bind an agent from `dsh-agent-bot`, and enable the bot.

## Development

```bash
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
```

Configuration defaults to `~/.dsh/storages/lark/config.json` (override with `DSH_LARK_CONFIG_DIR`).
