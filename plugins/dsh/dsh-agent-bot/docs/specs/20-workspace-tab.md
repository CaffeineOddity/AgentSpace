# 20. Workspace Tab（工作区项目级技能管理）

## 背景与目标

`dsh-agent-bot` 原先只支持给「智能体自己的 `workspace`」和「本机 `global` 全局目录」软链技能，无法直接面向用户在 DSH 中打开的各个项目工作区统一管理项目级技能。本规格新增独立页 `/agent-bot/workspace`：

- 列出当前 DSH 宿主 `workspaceRegistry` 中登记的全部工作区（顺序与 DSH 侧边栏一致）。
- 支持给任意存在目录的工作区应用技能组，把技能软链至所选工具的项目级落点目录（包含新增的 `.agents` → `{workspace}/.agents/skills`）。
- 同步在 `skill_apply` 内置缺省中补齐：
  - `.agents`: `{ workspace: "{workspace}/.agents/skills" }`
  - `.gemini`: `{ global: "~/.gemini/config/skills" }`（供 `/agent-bot#groups`「应用全局」使用）

## 数据与接口设计

### `skill_apply` 默认落点（`src/model/config.ts`）

```json
{
  "dsh": { "global": "~/.dsh/skills", "workspace": "{workspace}/.dsh/skills" },
  "openclaw": { "global": "~/.openclaw/skills", "workspace": "{workspace}/.openclaw/skills" },
  "claudecode": { "global": "~/.claude/skills", "workspace": "{workspace}/.claude/skills" },
  ".agents": { "workspace": "{workspace}/.agents/skills" },
  ".gemini": { "global": "~/.gemini/config/skills" }
}
```

兼容存量配置：若磁盘 `config.json` 中 `skill_apply` 与旧版内置三项（`dsh` / `openclaw` / `claudecode` 默认模板）完全一致，规范化时自动补齐 `.agents` 与 `.gemini`；显式 `{}` 或用户自定义条目保持原样不被覆盖。

### RPC 端点（`POST /agent-bot-rpc`）

- `listWorkspaces`（无必填 payload）：
  - 返回 `{ available: boolean, workspaces: DshWorkspaceItem[], skill_apply: SkillApplyConfig, skill_groups: Record<string, SkillGroupConfig> }`。
  - `DshWorkspaceItem` 字段：`id`、`title`、`path`、`status`（`'ok' | 'missing-dir'`）、`sessionCount`、`createdAt`、`updatedAt`、`agentName?`、`installedSkills: Record<string, string[]>`（各非 `global` 工具落点目录当前已存在的技能名列表）。
- `applyWorkspaceSkillGroups`（payload `{ path, tool, slot, groupIds }`）：
  - `path` 须为已存在的目录绝对路径；`slot` 不得为 `global`；`groupIds` 过滤未知组后不得为空。
  - 复用 `applySkillGroupsToDir` 软链逻辑（单层末段名、末段冲突显式报错、通过 `.agent-bot-managed.json` 仅清理本插件托管软链、不动非托管路径与其他工具目录），不修改 `agents.json`。
  - 返回 `{ applied: true, destDir, linked, groupIds }`。

## 页面与路由

- 路由：`GET /agent-bot/workspace`（白名单 `workspace.html`，侧栏新增「Workspace」入口）。
- 列表展示每个工作区的标题、状态（正常 / 目录缺失）、会话数、路径、关联 Agent 标签（如有）及各工具目录当前已安装的技能标签。
- 点「添加技能」打开弹窗：
  - radio 选择项目级工具落点（排序优先 `dsh` / `openclaw` / `claudecode` / `.agents`，其余按名排），下方实时展示解析后的绝对落点路径（如 `/abs/proj/.agents/skills`）。
  - 多选技能组，确认后调用 `applyWorkspaceSkillGroups` 并刷新列表。

## 验收标准

1. 默认配置与存量默认三项配置均包含 `.agents.workspace = "{workspace}/.agents/skills"` 与 `.gemini.global = "~/.gemini/config/skills"`；显式 `{}` 与自定义配置不受影响。
2. `applyGlobalSkillGroupsAt('.gemini', 'global', ...)` 正确将技能软链至 `~/.gemini/config/skills/<skill>`。
3. `applyWorkspaceSkillGroups` 支持向任意 DSH 工作区软链技能至 `.agents/skills` 及其他项目级落点，并在重复应用时仅收敛本插件托管软链。
4. `listWorkspaces` 正确投影 `workspaceRegistry.list()` 并展示各工具目录当前技能；无 `workspaceRegistry` 时返回 `available: false` 与空列表。
5. `GET /agent-bot/workspace` 白名单、`WorkspacePage` UI 与 `/agent-bot#groups`「应用全局」`.gemini` 选项均可构建通过并正常工作。

## 已知边界与不做项

- 不在本页创建、重命名或删除 DSH 工作区（由 DSH 自身管理）。
- 不修改 `agents.json` 中的 `skill_groups` 字段（即使某工作区恰好是某 Agent 的 workspace，两者保持解耦）。
