# dsh-agy

English | [中文](./README.md)

Antigravity / Google Gemini model provider plugin for DeepSeek Harness (DSH): syncs your official Gemini API Key (`GEMINI_API_KEY` / AI Studio BYOK) and discovers available models via `/agy refresh`, CLI, or web console (`http://127.0.0.1:3080/agy`), persisting to DSH config and hot-updating `llm-pi-ai`.

Specification (single source of truth): [docs/specs/overview.md](./docs/specs/overview.md).

## Capabilities

- **`/agy refresh` slash command**: Refresh API key and model catalog from any DSH chat session (`/agy status`, `/agy refresh`, `/agy models`).
- **Hot-reload + durable config**: Dynamically registers/replaces routes through `ctx.piAiProviders` while atomically updating `~/.dsh/.credentials.yaml` (`0600`) and merging `~/.dsh/profiles/web/cordis.patch.yml`.
- **Web console & CLI**: Configure credentials and model filters at `http://127.0.0.1:3080/agy` or run `node bin/dsh-agy.mjs refresh`.

## Installation & Usage

From `plugins/dsh`:

```bash
cd dsh-agy && pnpm install && pnpm run build
cd .. && ./run.sh dsh-agy -d
```

Set `GEMINI_API_KEY` (or configure it at `http://127.0.0.1:3080/agy`) and run `/agy refresh` in DSH.

## Development

```bash
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
```
