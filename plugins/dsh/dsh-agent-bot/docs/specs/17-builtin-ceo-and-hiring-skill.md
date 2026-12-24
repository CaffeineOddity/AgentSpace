# 17. 内置默认 CEO 大脑与招聘员工技能

## 背景与目标

在新机器安装 `@oddity/dsh-agent-bot` 后，希望开箱即有一个默认的团队大脑 **CEO Agent**，并天然配备 **「招聘与管理员工（`agent-hiring`）」** 技能：

1. **控制员工数量与招聘决策**：评估现有员工编制与能力缺口，避免盲目扩编；确需新岗位时向老板提案并在获批后创建新 agent。
2. **推进任务、派发与验收（不亲自下场）**：不亲自写业务代码或成品推广文案；通过任务看板把研发派给研发类 agent、把增长/营销派给营销类 agent，员工完成后验收并汇报给老板。
3. **专注盈利链路**：围绕独立开发产品的定位、获客、转化与收费闭环做商业决策与持续复盘。
4. **老板个人待办追踪**：把需要老板亲自拍板/跟进的个人待办统一记录与追踪在 iPhone / Mac 苹果提醒事项（Apple Reminders）中。

## 设计与约束

### 1. 随包分发的内置技能 `builtin-skills/agent-hiring`

技能源文件存放在包内 `src/builtin-skills/agent-hiring/`，构建时同步复制到 `dist/builtin-skills/agent-hiring/`，随 tarball 一起分发到任何机器：

- `SKILL.md`：定义招聘评估原则（编制上限、复用优先、三层配技能策略、最小权限红线、模型选型、先经老板审批再入职）、`manage-agents.mjs` 命令行用法。
- `scripts/manage-agents.mjs`：零第三方依赖纯 Node.js（≥22）ESM 脚本，按 `env:AGENT_BOT_CONFIG_DIR`（缺省 `~/.dsh/storages/agentbot`）安全操作 `agents.json`、`prompts.json`、`skill-groups.json`、`skills-map.json`、`config.json`：
  - `list`：输出当前全员清单、编制占比（默认上限 `12`，可用 `AGENT_BOT_MAX_AGENTS` 覆盖）、`availableSkillGroups`（含 `skillIds` 与 `ceoOnly`）、`availableSkills`（来自 `skills-map.json` 的全部技能 id/name/description 与 `ceoOnly`）、工作区、专属模型与最近活跃时间。
  - `hire`：校验编制上限、名称/slug 唯一性、自动生成/创建独占工作区（缺省 `{configDir}/workspaces/<slug或id>`），支持 `--skill-groups` 复用已有技能组与 `--skills` 从 `skills-map.json` 挑选单技能自动创建 `role_<slug>` 技能组、支持 `--model provider/model`、可选写入独立 Prompt 预设，强制拦截把 `builtin-ceo-management` / `agent-hiring` 分配给普通员工，原子写盘并按 `skill_apply.dsh.workspace` 自动打好技能软链。
  - `update`：修改指定员工的职责描述、Prompt、专属模型、`--skill-groups` 或 `--skills` 并重打软链。
  - `retire`：下线并删除指定非内置员工（不允许直接删掉当前默认 CEO 自身，防止误删大脑）。

### 2. 启动自初始化（幂等、可移植、不覆盖用户修改）

新增独立高内聚模块 `src/model/builtin-ceo.ts`（`ensureBuiltinCeo()`），在 Host 入口 `src/index.ts` `apply()` 启动时执行一次（不在 `loadConfig()` 内隐式落盘，避免干扰空配置语义与单测）：

1. **同步内置技能到稳定目录**：将随包分发的 `builtin-skills/` 同步复制到 `{configDir}/builtin-skills/`（避免 tarball 升级导致软链指向失效的旧 store 路径）。
2. **注册内置技能根并合并扫描**：把 `{configDir}/builtin-skills` 追加到 `config.skill_roots`（若尚未包含），合并扫描写入 `skills-map.json`，不覆盖用户原有技能根与扫描产物。
3. **确保默认管理技能组**：确保 `skill_groups['builtin-ceo-management']` 存在且包含 `agent-hiring`（保留用户往该组追加的其它技能）。
4. **确保默认 CEO Prompt**：若 `prompts['builtin-ceo']` 不存在则写入内置 CEO 角色提示词；若已存在则保留用户的自定义修改。
5. **确保默认 CEO Agent（首次引导）**：
   - 若尚未引导过（`!config.builtin_ceo_bootstrapped`）且尚无 `id === 'ceo'` 的 agent：
     - 创建默认 `CEO` agent（`id: 'ceo'`、`name: 'CEO'`、`slug: 'ceo'`、`workspace: {configDir}/workspaces/ceo`、`prompt: 'builtin-ceo'`、`skill_groups: ['builtin-ceo-management']`、`prompt_append_skills: true`、`reuse_session: true`、`session_timeout_minutes: 60`）。
     - 自动创建 `{configDir}/workspaces/ceo`（并在空白时写入初始经营档案模板 `README.md`）。
     - 自动对其 `workspace` 执行 `dsh/workspace` 技能软链，使 CEO 首次对话即可原生态加载 `agent-hiring` 技能。
     - 将 `config.default_agent_id` 设为 `'ceo'`（若未设置），并标记 `config.builtin_ceo_bootstrapped = true`。
   - 若用户之后主动删除了 `ceo`，后续重启不再强行重建（尊重用户选择）。
   - 若 `ceo` 仍在，重启时补齐缺失的 `builtin-skills` 同步与软链，保证换机/升级后链路始终可用。

### 3. `default_agent_id` 与 Service 契约

- `config.json` 新增可选字段 `default_agent_id?: string` 与 `builtin_ceo_bootstrapped?: boolean`（缺省时不序列化，完全兼容旧数据）。
- `AgentBotService`（[src/types.ts](../../src/types.ts)）新增可选只读方法 `getDefaultAgent(): AgentSummary | undefined`：优先返回 `default_agent_id` 对应 agent，否则回退 `id === 'ceo'`，再否则返回列表第一个 agent。
- 通道（如 `dsh-lark`）若机器人未显式绑定 `agentId` 时可回退到 `agentBot.getDefaultAgent()`，实现新电脑装完插件零绑定即可直接和 CEO 对话。

## 验收标准

- 新建空 `AGENT_BOT_CONFIG_DIR` 运行 `ensureBuiltinCeo()` 后：
  - `{configDir}/builtin-skills/agent-hiring/SKILL.md` 与 `scripts/manage-agents.mjs` 存在；
  - `skills-map.json` 包含 `agent-hiring`；
  - `skill_groups['builtin-ceo-management']` 包含 `agent-hiring`；
  - `prompts['builtin-ceo']` 存在且包含三项核心职责与苹果提醒事项约定；
  - `agents.json` 包含 `id='ceo'`、注册 `/agent_ceo`，且 `{ceo_workspace}/.dsh/skills/agent-hiring` 软链有效；
  - `default_agent_id === 'ceo'`，`service.getDefaultAgent()?.id === 'ceo'`。
- 再次调用 `ensureBuiltinCeo()` 幂等，不覆盖用户修改过的 `builtin-ceo` Prompt 或 CEO 名称/配置；用户删掉 CEO 后再次引导不强行复活。
- 通过 `node manage-agents.mjs list / hire / update / retire` 实测可正确创建带独立工作区、Prompt 与软链的新员工，并强制校验编制上限与工作区唯一性。
- `pnpm build` 生成的 `dist/builtin-skills/agent-hiring/` 完整可打包随 tarball 分发。
