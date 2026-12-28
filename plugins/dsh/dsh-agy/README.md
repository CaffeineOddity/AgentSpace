# dsh-agy

[English](./README.en.md) | 中文

DeepSeek Harness (DSH) 的 Antigravity / Google Gemini 模型供给插件：通过官方 Gemini API Key（Google AI Studio / BYOK / `GEMINI_API_KEY`）自动拉取可用模型，提供 `/agy refresh` 斜杠命令、CLI 与管理台，一键刷新 Key 与模型清单到 DSH 配置并热更新 `llm-pi-ai`。

规格与边界（唯一事实来源）：
- 总览：[docs/specs/overview.md](./docs/specs/overview.md)
- `agy` CLI 实时运行态与嵌入式 Agy Hub：[plugins/cli-runtime/README.md](./plugins/cli-runtime/README.md)

## 架构

```mermaid
flowchart LR
  Trigger["/agy refresh 命令 / CLI / Web UI (:3080/agy)"] --> Svc["dsh-agy 刷新服务"]
  Svc -->|"GET /v1beta/models (x-goog-api-key)"| Gemini["Google Gemini API"]
  Svc -->|"原子写 refs.GEMINI_API_KEY"| Cred["~/.dsh/.credentials.yaml"]
  Svc -->|"合并 llm-pi-ai providers.agy"| Patch["~/.dsh/profiles/web/cordis.patch.yml"]
  Svc -->|"热更新 register / replace"| PiAi["DSH llm-pi-ai (ctx.piAiProviders)"]
```

## 核心能力

- **`/agy refresh` 斜杠命令**：在任意 DSH 对话框直接输入 `/agy refresh`，同步 API Key 并拉取最新 Gemini / Antigravity 可用模型列表；支持 `/agy status` 与 `/agy models`。
- **热更新 + 持久化双保障**：运行期直接通过 `ctx.piAiProviders` 热注册/替换模型（无需重启即可选用），同时原子写入 `~/.dsh/.credentials.yaml`（`0600`）与无损合并 `~/.dsh/profiles/web/cordis.patch.yml`。
- **多源 Key 解析与严格脱敏**：支持管理台保存、`GEMINI_API_KEY` / `GOOGLE_API_KEY` 环境变量与自定义 `.env` 文件；日志、接口与错误消息均自动脱敏。
- **管理台与 CLI**：访问 `http://127.0.0.1:3080/agy` 可视化配置 Key 与过滤规则，或在终端运行 `node bin/dsh-agy.mjs refresh`。

## 安装与使用

在 `plugins/dsh` 目录下：

```bash
cd dsh-agy && pnpm install && pnpm run build
cd .. && ./run.sh dsh-agy -d
```

### 方式一：环境变量 + `/agy refresh`

```bash
export GEMINI_API_KEY="AIza..."   # 从 https://aistudio.google.com/app/api-keys 获取
```

在 DSH 聊天框执行 `/agy refresh`，或终端运行：

```bash
node dsh-agy/bin/dsh-agy.mjs refresh
```

### 方式二：Web 管理台

打开 `http://127.0.0.1:3080/agy` → 进入「配置」页填入官方 Gemini API Key（或配置 `.env` 路径）→ 点击「保存并立即刷新模型」。

## 开发

```bash
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
```

配置默认保存在 `~/.dsh/storages/agy/config.json`（可用 `DSH_AGY_CONFIG_DIR` 覆盖）。
