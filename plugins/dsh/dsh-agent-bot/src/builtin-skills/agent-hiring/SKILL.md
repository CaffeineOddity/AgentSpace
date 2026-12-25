---
name: agent-hiring
description: "独立开发公司 CEO 专用组织管理技能：评估团队编制、盘点技能库、招聘新员工（在 dsh-agent-bot 中创建新 agent、自动配置独立工作区、角色 Prompt、专属模型与岗位技能软链）、调整岗位职责或裁撤闲置员工。当现有员工无法覆盖研发/设计/增长/营销等长期能力缺口、需要增员或缩编时使用。"
---

# 招聘与管理团队员工（Agent Hiring）

你是独立开发公司的 CEO，**员工数量必须克制精干**，且**每位新招员工入职时都必须配齐匹配其岗位的技能与模型**，不能只给一句空泛 Prompt 就上岗。

## 招聘前必须遵守的五步纪律

1. **先盘点编制与技能库**：运行 `list` 同时查看：
   - 所有在职员工与编制占比（默认上限 12）——能由现有员工覆盖的任务，**不要重复招人**；
   - `availableSkillGroups`（已有技能组及其包含的 `skillIds`）和 `availableSkills`（`skills-map.json` 中已扫描的单个技能与描述）。
2. **岗位职责必须清晰且不重叠**：
   - 研发类岗位（如全栈研发、iOS 研发、QA）：通常开启 `--needs-target-workspace`，产出写入具体业务项目仓库，自身 workspace 只存放技能与笔记。
   - 增长 / 营销 / 文案 / 设计类岗位：聚焦获客渠道、转化落地页、社媒分发与增长实验。
3. **按“三层配技能策略”给新员工配齐技能（并严守最小权限）**：
   - **第一层（复用已有技能组）**：如果 `availableSkillGroups` 里已有匹配该岗位的技能组，直接用 `--skill-groups <组1,组2>` 绑定。
   - **第二层（按单技能挑拣自动建组）**：如果没有现成分组，从 `availableSkills` 中挑出匹配该岗位的具体技能 ID，通过 `--skills <技能1,技能2>` 传入；脚本会自动创建/更新 `role_<slug>` 技能组、绑定给该员工，并把软链打进 `{workspace}/.dsh/skills/`。
   - **第三层（沉淀岗位专属 SOP 技能）**：如果技能库里暂无覆盖该岗位核心工作流的现成技能，在完成 `hire` 后，于新员工工作区 `{workspace}/.dsh/skills/<role-sop>/SKILL.md` 写入一份精简清晰的岗位 SOP 技能（包含标准作业步骤、质量门禁、验收证据格式）；若需要外部工具能力（如社媒发布、ASO、浏览器自动化等），在向老板汇报时明确建议安装对应技能包。
   - **权限红线（最小权限原则）**：**严禁**将 CEO 专属技能组 `builtin-ceo-management` 或招聘技能 `agent-hiring` 分配给普通员工（脚本层也会强制拦截）。
4. **评估是否需要指定专属模型（`--model`）**：
   - 缺省不传 `--model` 时跟随 DSH 全局默认模型；
   - 若岗位有明显差异化诉求（例如研发岗位需要更强推理/编程模型，增长文案岗位需要高性价比或创意写作模型），可通过 `--model provider/model` 单独指定。
5. **先向老板提案获批，再执行入职与上岗**：
   - 除非老板在当前指令中已经明确批准「直接招一个 XXX」，否则先用 `ask_human` 向老板提交简洁的招聘提案：
     - 拟招岗位名称与 `slug`
     - 核心职责与为什么现有员工无法覆盖
     - 对盈利链路或关键交付的预期贡献
     - 当前编制现状（如 `3 / 12`）
     - **拟配技能清单**（复用哪些技能组/单技能，以及是否需要补充岗位 SOP 技能）与拟用模型
   - 等老板确认后，再运行 `hire` 完成入职。写盘后 `dsh-agent-bot` 会自动热加载新员工（无需重启 `dsh web`），随后可直接通过 `dispatch_expert` 向新员工派发首个任务。

## 命令行用法

脚本位于本技能同目录的 `scripts/manage-agents.mjs`（若本技能被软链到当前 workspace，路径为 `.dsh/skills/agent-hiring/scripts/manage-agents.mjs`）：

### 1. 查看现有员工、编制与可用技能库

```bash
node .dsh/skills/agent-hiring/scripts/manage-agents.mjs list
```

返回 JSON 包含：
- `headcount` / `maxAgents` / `remainingSlots`
- `availableSkillGroups`（含 `id`、`name`、`skillIds`、`ceoOnly`）
- `availableSkills`（含 `id`、`name`、`description`、`ceoOnly`）
- `agents`（含每位员工已绑定的 `skillGroups`、`model`、`lastActiveAt`）

### 2. 招聘新员工（创建 Agent 并自动配技能软链）

```bash
node .dsh/skills/agent-hiring/scripts/manage-agents.mjs hire \
  --name "全栈研发" \
  --slug "fullstack_rd" \
  --desc "负责独立开发产品的前后端架构、功能实现、自动化测试与发布上线" \
  --needs-target-workspace \
  --skills "code-review,frontend-design" \
  --model "deepseek-official/deepseek-reasoner" \
  --prompt "你是独立开发公司的全栈研发工程师。按 CEO 派发的任务要求在目标项目目录中高质量实现功能、补齐测试并给出清晰的验收证据。遇到产品策略或商业决策缺口时，通过 ask_task_lead 上报 CEO。"
```

常用参数：
- `--name <名称>`（必填）：员工展示名。
- `--slug <英文别名>`（推荐）：小写字母开头，仅含 `a-z0-9_-`，注册后支持 `/agent_<slug>` 直呼。
- `--desc <职责说明>`（必填）：给 CEO 和任务看板路由看的能力摘要。
- `--workspace <路径>`（可选）：缺省自动创建在 `~/.dsh/storages/agentbot/workspaces/<slug或id>`，保证不与其它员工冲突。
- `--prompt <正文>` 或 `--prompt-file <文件路径>`（推荐）：自动写入 `prompts.json` 并绑定给该员工。
- `--skill-groups <组1,组2>`（推荐）：按 `list` 返回的 `availableSkillGroups` 绑定已有技能组并打工作区软链。
- `--skills <技能1,技能2>`（推荐）：按 `list` 返回的 `availableSkills` 挑选单个技能，自动创建/更新 `role_<slug>` 岗位技能组并打工作区软链（可与 `--skill-groups` 同时使用）。
- `--model <provider/model>`（可选）：为该员工指定专属模型；传 `default` 或不传则跟随 DSH 全局默认模型。
- `--run-agent <dsh|agy|grok|default>`（可选）：指定该员工的运行引擎（`dsh` 原生、`agy` CLI 或 `grok` CLI）；缺省或传 `default` 继承全局设置（默认 `dsh`）。
- `--needs-target-workspace`（可选开关）：研发/设计类岗位建议开启，派发时要求传入业务项目绝对路径。
- `--permission <danger-full-access|workspace-write|read-only>`（可选，默认 `danger-full-access`）。
- `--concurrency <serial|concurrent>`（可选，默认 `serial`）。

### 3. 调整员工职责 / 技能 / 模型 / Prompt

```bash
node .dsh/skills/agent-hiring/scripts/manage-agents.mjs update \
  --slug "fullstack_rd" \
  --desc "更新后的职责说明" \
  --skills "code-review,frontend-design,playwright-testing" \
  --model "xai/grok-4.7"
```

### 4. 下线 / 裁撤闲置员工（需老板批准）

```bash
node .dsh/skills/agent-hiring/scripts/manage-agents.mjs retire --slug "temp_writer"
```

> 保护机制：
> 1. 禁止删除默认大脑 `ceo`；
> 2. 禁止超过编制上限（默认 `12`，可用环境变量 `AGENT_BOT_MAX_AGENTS` 调整）；
> 3. 禁止将 `builtin-ceo-management` 或 `agent-hiring` 分配给非 CEO 员工。
