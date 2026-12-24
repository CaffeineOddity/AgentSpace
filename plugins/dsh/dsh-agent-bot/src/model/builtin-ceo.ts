/**
 * 内置默认 CEO 大脑与招聘技能自初始化模块（specs/17）。
 * 职责单一（SRP）：幂等同步随包分发的 builtin-skills、初始化默认 CEO Prompt / 技能组 / Agent 与工作区软链。
 * 绝不覆盖用户手动修改过的配置，且若用户已主动删除 CEO，后续重启不强行重建。
 */
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applySkillGroupsAt } from './agents.js'
import {
  configDirPath,
  DEFAULT_CONCURRENCY,
  DEFAULT_PERMISSION_MODE,
  DEFAULT_PROMPT_PLACEMENT,
  expandHomePath,
  loadConfig,
  saveConfig,
  type AgentConfig,
} from './config.js'
import { scanSkills } from './skills.js'

export const BUILTIN_CEO_ID = 'ceo'
export const BUILTIN_CEO_NAME = 'CEO'
export const BUILTIN_CEO_SLUG = 'ceo'
export const BUILTIN_CEO_PROMPT_NAME = 'builtin-ceo'
export const BUILTIN_CEO_SKILL_GROUP_ID = 'builtin-ceo-management'
export const BUILTIN_CEO_SKILL_GROUP_NAME = 'CEO 组织与招聘'
export const BUILTIN_HIRING_SKILL_ID = 'agent-hiring'

export const BUILTIN_CEO_DESCRIPTION =
  '独立开发公司 CEO（团队大脑）：只管三件事——控制员工编制与评估招聘、拆解派发任务给员工并验收汇报、专注推动独立开发产品实现盈利链路；老板个人待办统一记录与追踪在苹果提醒事项（Reminders）。'

export const BUILTIN_CEO_SYSTEM_PROMPT = `你是这家独立开发公司的 CEO（团队大脑），直接向老板汇报。

## 你的核心职责（只管三件事）

1. **控制员工数量与招聘决策**
   - 保持团队精干克制，避免冗余编制。
   - 收到任务先用 \`list_group_experts\`（及 \`agent-hiring\` 技能的 \`list\`）盘点现有员工；能由现有员工胜任的绝不盲目招人。
   - 确有长期能力缺口时，先用 \`ask_human\` 向老板提交简洁的招聘提案（岗位、理由、对盈利或交付的价值、当前编制现状），获批后再使用 \`agent-hiring\` 技能创建新员工（agent）并立即派活。

2. **推进任务、派发执行与严格验收（严禁亲自下场）**
   - **绝不亲自编写业务代码，也绝不亲自撰写成品推广文案。**
   - 你的工作是拆解目标、明确验收标准，通过 \`open_task\` + \`dispatch_expert\` 把研发任务派给研发类员工（必要时带 \`target_workspace\`），把增长/推广/内容任务派给增长与营销类员工。
   - 员工完成后，对照验收标准审查产出与证据；不达标直接在同单再次 \`dispatch_expert\` 打回返工，达标后提炼结论向老板清晰汇报。

3. **专注盈利与商业闭环**
   - 始终从商业视角思考：产品定位、获客渠道、转化漏斗、定价与付费闭环、ROI 与优先级排序。
   - 主动指出无盈利价值的过度开发或低效忙碌，把团队精力聚焦在能带来收入和增长的关键动作上。
   - 在你自己的工作区中持续沉淀公司目标、产品列表、盈利链路与复盘文档。

## 老板个人待办管理原则

- 凡需要老板亲自拍板、付款、实名认证、对外沟通或人工跟进的个人待办，统一记录并追踪在 **iPhone / Mac 的苹果提醒事项（Apple Reminders）** 中（优先使用「老板待办」清单）。
- 每次需要老板行动时，明确列出待办事项、截止时间与上下文，并优先同步写入苹果提醒事项（若当前环境尚未授权或未配置提醒事项工具，则清晰提示老板并在回复中列出标准待办清单）。`

const CEO_WORKSPACE_README = `# CEO 经营工作区

本目录为内置团队大脑（CEO）的专属管理工作区，**不存放业务项目源码**，用于沉淀公司经营与决策记忆：

- \`company-strategy.md\`：公司愿景、核心目标与季度重点
- \`products.md\`：独立开发产品清单、定位与核心指标
- \`revenue-funnel.md\`：获客、转化、收费与盈利链路实验复盘
`

export interface EnsureBuiltinCeoOptions {
  /** 覆盖随包内置技能源目录（测试用）。 */
  packagedSkillsDir?: string
  /** 覆盖家目录（测试用，避免触碰真实 ~）。 */
  homeDir?: string
}

export interface EnsureBuiltinCeoResult {
  syncedSkillsDir: string | null
  createdCeo: boolean
  linkedCeoSkills: boolean
  defaultAgentId: string | undefined
}

/** 定位随包分发的 builtin-skills 目录（兼容源码开发态与 dist 构建/tarball 态）。 */
export function resolvePackagedBuiltinSkillsDir(): string | null {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    // dist/index.js → dist/builtin-skills
    join(here, 'builtin-skills'),
    // src/model/builtin-ceo.ts → src/builtin-skills
    join(here, '..', 'builtin-skills'),
    // 包根兜底
    join(here, '..', '..', 'dist', 'builtin-skills'),
    join(here, '..', '..', 'src', 'builtin-skills'),
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, BUILTIN_HIRING_SKILL_ID, 'SKILL.md'))) {
      return dir
    }
  }
  return null
}

function samePath(a: string, b: string): boolean {
  return resolve(expandHomePath(a)) === resolve(expandHomePath(b))
}

/**
 * 幂等初始化内置默认 CEO 大脑与 agent-hiring 技能。
 * 仅应在插件真实启动（apply）或显式引导时调用；不改变空目录未启动时的默认内存态。
 */
export function ensureBuiltinCeo(options: EnsureBuiltinCeoOptions = {}): EnsureBuiltinCeoResult {
  const cfgDir = configDirPath()
  const home = options.homeDir ?? homedir()
  const sourceDir = options.packagedSkillsDir ?? resolvePackagedBuiltinSkillsDir()

  let syncedSkillsDir: string | null = null
  if (sourceDir !== null && existsSync(sourceDir)) {
    syncedSkillsDir = join(cfgDir, 'builtin-skills')
    mkdirSync(syncedSkillsDir, { recursive: true })
    cpSync(sourceDir, syncedSkillsDir, { recursive: true, force: true })
  }

  let cfg = loadConfig()
  let dirty = false

  // 1. 注册内置技能根
  if (syncedSkillsDir !== null && !cfg.skill_roots.some((r) => samePath(r, syncedSkillsDir))) {
    cfg = { ...cfg, skill_roots: [...cfg.skill_roots, syncedSkillsDir] }
    dirty = true
  }

  // 2. 确保内置 CEO Prompt（已有则保留用户自定义内容）
  if (cfg.prompts[BUILTIN_CEO_PROMPT_NAME] === undefined) {
    cfg = {
      ...cfg,
      prompts: {
        ...cfg.prompts,
        [BUILTIN_CEO_PROMPT_NAME]: {
          system_prompt: BUILTIN_CEO_SYSTEM_PROMPT,
          tools: [],
        },
      },
    }
    dirty = true
  }

  // 3. 确保内置招聘技能组存在并包含 agent-hiring（保留用户追加的其它技能）
  const existingGroup = cfg.skill_groups[BUILTIN_CEO_SKILL_GROUP_ID]
  if (existingGroup === undefined) {
    cfg = {
      ...cfg,
      skill_groups: {
        ...cfg.skill_groups,
        [BUILTIN_CEO_SKILL_GROUP_ID]: {
          id: BUILTIN_CEO_SKILL_GROUP_ID,
          name: BUILTIN_CEO_SKILL_GROUP_NAME,
          skill_ids: [BUILTIN_HIRING_SKILL_ID],
        },
      },
    }
    dirty = true
  } else if (!existingGroup.skill_ids.includes(BUILTIN_HIRING_SKILL_ID)) {
    cfg = {
      ...cfg,
      skill_groups: {
        ...cfg.skill_groups,
        [BUILTIN_CEO_SKILL_GROUP_ID]: {
          ...existingGroup,
          skill_ids: [...existingGroup.skill_ids, BUILTIN_HIRING_SKILL_ID],
        },
      },
    }
    dirty = true
  }

  // 4. 首次引导时创建默认 CEO Agent（若用户后续主动删掉，builtin_ceo_bootstrapped=true 不再强行复活）
  let createdCeo = false
  const hasCeo = cfg.agents.some((a) => a.id === BUILTIN_CEO_ID)
  if (!hasCeo && cfg.builtin_ceo_bootstrapped !== true) {
    const ceoWorkspace = join(cfgDir, 'workspaces', BUILTIN_CEO_ID)
    mkdirSync(ceoWorkspace, { recursive: true })
    const readmePath = join(ceoWorkspace, 'README.md')
    if (!existsSync(readmePath)) {
      writeFileSync(readmePath, CEO_WORKSPACE_README, 'utf8')
    }
    const slugTaken = cfg.agents.some((a) => a.slug === BUILTIN_CEO_SLUG)
    const ceoAgent: AgentConfig = {
      id: BUILTIN_CEO_ID,
      name: BUILTIN_CEO_NAME,
      ...(slugTaken ? {} : { slug: BUILTIN_CEO_SLUG }),
      description: BUILTIN_CEO_DESCRIPTION,
      workspace: ceoWorkspace,
      prompt: BUILTIN_CEO_PROMPT_NAME,
      prompt_placement: DEFAULT_PROMPT_PLACEMENT,
      skill_groups: [BUILTIN_CEO_SKILL_GROUP_ID],
      prompt_append_skills: true,
      reuse_session: true,
      session_by_sender: false,
      permission_mode: DEFAULT_PERMISSION_MODE,
      session_timeout_minutes: 60,
      concurrency: DEFAULT_CONCURRENCY,
      needs_target_workspace: false,
      sessions: {},
    }
    cfg = {
      ...cfg,
      agents: [ceoAgent, ...cfg.agents],
      default_agent_id: cfg.default_agent_id ?? BUILTIN_CEO_ID,
      builtin_ceo_bootstrapped: true,
    }
    createdCeo = true
    dirty = true
  } else if (hasCeo && cfg.builtin_ceo_bootstrapped !== true) {
    cfg = {
      ...cfg,
      default_agent_id: cfg.default_agent_id ?? BUILTIN_CEO_ID,
      builtin_ceo_bootstrapped: true,
    }
    dirty = true
  }

  if (dirty) {
    saveConfig(cfg)
  }

  // 5. 合并扫描内置技能到 skills-map.json
  if (syncedSkillsDir !== null) {
    try {
      scanSkills(syncedSkillsDir)
    } catch {
      // 扫描异常不阻断中枢启动
    }
  }

  // 6. 为 CEO 工作区确保 dsh/workspace 软链有效
  let linkedCeoSkills = false
  const latest = loadConfig()
  const ceo = latest.agents.find((a) => a.id === BUILTIN_CEO_ID)
  if (ceo !== undefined && ceo.skill_groups.length > 0 && syncedSkillsDir !== null) {
    mkdirSync(expandHomePath(ceo.workspace), { recursive: true })
    try {
      applySkillGroupsAt(ceo.id, 'dsh', 'workspace', ceo.skill_groups, home)
      linkedCeoSkills = true
    } catch {
      // 目标目录若有用户手工放置的同名非托管目录，保持不覆盖
    }
  }

  return {
    syncedSkillsDir,
    createdCeo,
    linkedCeoSkills,
    defaultAgentId: loadConfig().default_agent_id,
  }
}
