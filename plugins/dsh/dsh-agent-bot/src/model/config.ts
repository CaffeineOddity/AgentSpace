/**
 * 智能体中枢配置读写与热更新。
 *
 * 目录：`env:AGENT_BOT_CONFIG_DIR`，缺省 `~/.dsh/storages/agentbot`。
 * `config.json`（skill_roots / skill_apply / 超时）与 `skill-groups.json` /
 * `prompts.json` / `agents.json` / `skills-map.json` 同目录，不套 `config/`。
 * 本插件只认这一目录。缺文件给内存默认值、不落盘
 * （见 docs/specs/04-config-model.md）。
 */
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs'
import type { FSWatcher } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

/** 待决问卷最长等待默认值（天）。 */
export const DEFAULT_PENDING_QUESTIONNAIRE_MAX_DAYS = 7

/** 待决问卷最长等待下限（天）。 */
export const MIN_PENDING_QUESTIONNAIRE_MAX_DAYS = 1

/** 待决问卷最长等待上限（天）。 */
export const MAX_PENDING_QUESTIONNAIRE_MAX_DAYS = 365

/** 一天的毫秒数。 */
export const DAY_MS = 86_400_000

/** 巡检兜底间隔默认分钟。 */
export const DEFAULT_PATROL_INTERVAL_MINUTES = 3

/** 巡检兜底间隔上限分钟。 */
export const MAX_PATROL_INTERVAL_MINUTES = 60

/** 专家清单来源默认值：true=中枢全集（路线 b），false=群快照（Provider 投影）。 */
export const DEFAULT_USE_HUB_EXPERTS = true

/** 空闲超时默认值（分钟）。 */
export const DEFAULT_SESSION_TIMEOUT_MINUTES = 30

/** 会话权限预设。对齐 DSH permission/preset。 */
export type PermissionMode = 'danger-full-access' | 'workspace-write' | 'read-only'

/** 合法权限预设。 */
export const PERMISSION_MODES: readonly PermissionMode[] = [
  'danger-full-access',
  'workspace-write',
  'read-only',
]

/** 权限默认值：完全访问。 */
export const DEFAULT_PERMISSION_MODE: PermissionMode = 'danger-full-access'

/** prompt 注入位置：系统提示词或接到用户对话后。 */
export type PromptPlacement = 'system' | 'user'

/** 合法注入位置。 */
export const PROMPT_PLACEMENTS: readonly PromptPlacement[] = ['system', 'user']

/** 注入位置默认值：系统提示词。 */
export const DEFAULT_PROMPT_PLACEMENT: PromptPlacement = 'system'

/** 磁盘并发模式：serial=该专家所有来源进同一 FIFO；concurrent=不同 target 的 write 可并行。 */
export type Concurrency = 'serial' | 'concurrent'

/** 合法并发模式。 */
export const CONCURRENCIES: readonly Concurrency[] = ['serial', 'concurrent']

/** 并发默认值：串行。 */
export const DEFAULT_CONCURRENCY: Concurrency = 'serial'

/** 运行引擎：dsh=DSH 原生运行时（默认）；agy=Antigravity CLI；grok=Grok CLI。 */
export type RunAgentMode = 'dsh' | 'agy' | 'grok'

/** 合法运行引擎列表。 */
export const RUN_AGENT_MODES: readonly RunAgentMode[] = ['dsh', 'agy', 'grok']

/** 默认运行引擎：dsh。 */
export const DEFAULT_RUN_AGENT: RunAgentMode = 'dsh'

/** 存储根：~/.dsh/storages/agentbot。 */
export const STORAGE_ROOT = join(homedir(), '.dsh', 'storages', 'agentbot')

/** 技能分组。 */
export interface SkillGroupConfig {
  id: string
  name: string
  skill_ids: string[]
}

/** Prompt 预设。 */
export interface PromptConfig {
  system_prompt: string
  tools: string[]
}

/** 会话槽：sessionKey → { sessionId, lastAskAt, promptFingerprint? }。 */
export interface SessionSlot {
  sessionId: string
  lastAskAt: number
  /** 本轮注入文本；缺省表示旧槽，续接时视为与当前一致。 */
  promptFingerprint?: string
}

/** 一个工具的落点槽：槽名 → 路径模板。 */
export type SkillApplySlots = Record<string, string>

/** 按工具名组织的软链落点。 */
export type SkillApplyConfig = Record<string, SkillApplySlots>

/** 缺省落点：dsh / openclaw / claudecode 各 global + workspace；.agents 仅项目级；.gemini 仅全局。 */
export const DEFAULT_SKILL_APPLY: SkillApplyConfig = {
  dsh: { global: '~/.dsh/skills', workspace: '{workspace}/.dsh/skills' },
  openclaw: { global: '~/.openclaw/skills', workspace: '{workspace}/.openclaw/skills' },
  claudecode: { global: '~/.claude/skills', workspace: '{workspace}/.claude/skills' },
  '.agents': { workspace: '{workspace}/.agents/skills' },
  '.gemini': { global: '~/.gemini/config/skills' },
}

const LEGACY_DEFAULT_SKILL_APPLY: SkillApplyConfig = {
  dsh: { global: '~/.dsh/skills', workspace: '{workspace}/.dsh/skills' },
  openclaw: { global: '~/.openclaw/skills', workspace: '{workspace}/.openclaw/skills' },
  claudecode: { global: '~/.claude/skills', workspace: '{workspace}/.claude/skills' },
}

/** 判定磁盘旧配置是否原封不动保存了旧版三项默认 skill_apply，便于无感补齐新增内置落点。 */
function isExactLegacyDefaultSkillApply(apply: SkillApplyConfig): boolean {
  const keys = Object.keys(apply)
  const legacyKeys = Object.keys(LEGACY_DEFAULT_SKILL_APPLY)
  if (keys.length !== legacyKeys.length) return false
  for (const tool of legacyKeys) {
    const curSlots = apply[tool]
    const legSlots = LEGACY_DEFAULT_SKILL_APPLY[tool]
    if (curSlots === undefined || legSlots === undefined) return false
    const curSlotKeys = Object.keys(curSlots)
    const legSlotKeys = Object.keys(legSlots)
    if (curSlotKeys.length !== legSlotKeys.length) return false
    for (const slot of legSlotKeys) {
      if (curSlots[slot] !== legSlots[slot]) return false
    }
  }
  return true
}

/** 单 Agent 专属模型（缺省跟随 DSH 全局默认模型）。 */
export interface AgentModelConfig {
  provider: string
  model: string
}

/** Antigravity CLI（`agy`）项目会话可选覆盖绑定（见 docs/specs/19-run-agent-backends.md）。 */
export interface AgyProjectSessionBinding {
  /** Antigravity CLI `--project` 参数（项目名或项目 ID）。 */
  project?: string
  /** 显式指定的已有 Antigravity conversation ID。 */
  conversation_id?: string
  /** 未指定 conversation_id 且尚未记录外部会话时，是否传 `--continue` 续接最近会话（缺省 false，默认新开独立会话）。 */
  continue_latest?: boolean
}

/** 一个智能体。 */
export interface AgentConfig {
  id: string
  name: string
  /** 英文命令别名：非空时注册 /agent_<slug> 斜杠命令。须匹配 ^[a-z][a-z0-9_-]*$。 */
  slug?: string
  description: string
  workspace: string
  prompt: string
  prompt_placement: PromptPlacement
  skill_groups: string[]
  prompt_append_skills: boolean
  reuse_session: boolean
  session_by_sender: boolean
  permission_mode: PermissionMode
  session_timeout_minutes: number
  /** 磁盘并发：serial 该专家所有来源同一 FIFO；concurrent 不同 target 的 write 可并行。 */
  concurrency: Concurrency
  /** true：被 dispatch_expert / 直连 / 直 @ 时必须带已存在的绝对路径 target_workspace。会话 cwd 仍是 workspace。 */
  needs_target_workspace: boolean
  /** 可选专属模型；省略则跟随 DSH 全局默认模型。 */
  model?: AgentModelConfig
  /** 可选单 Agent 运行引擎覆盖（dsh | agy | grok）；省略则继承全局 run_agent（默认 dsh）。 */
  run_agent?: RunAgentMode
  /** 可选单 Agent 固定绑定的 Antigravity 项目/已有会话。 */
  agy_session?: AgyProjectSessionBinding
  sessions: Record<string, SessionSlot>
}

/** 内存中的完整配置（由多个 JSON 合成）。 */
export interface AgentBotFileConfig {
  skill_roots: string[]
  skill_groups: Record<string, SkillGroupConfig>
  prompts: Record<string, PromptConfig>
  agents: AgentConfig[]
  skill_apply: SkillApplyConfig
  /** 待决问卷最长等待（天）。默认 7，范围 1–365。 */
  pending_questionnaire_max_days: number
  /** 巡检兜底间隔（分钟）。默认 3，范围 1–60。专家做完不等这一拍。 */
  patrol_interval_minutes: number
  /** 专家清单来源：true=中枢全集（路线 b）；false=群快照（Provider listGroupAgents）。 */
  use_hub_experts: boolean
  /** 全局默认运行引擎（dsh | agy | grok）；缺省视为 dsh，不写盘兼容旧配置。 */
  run_agent?: RunAgentMode
  /** 全局 Antigravity（`agy`）项目目录 → 已有会话绑定映射；空时不写盘兼容旧配置。 */
  agy_project_sessions?: Record<string, AgyProjectSessionBinding>
  /** 默认团队大脑 agent id（如内置 ceo）。缺省不写盘。 */
  default_agent_id?: string
  /** 是否已完成首次内置 CEO 引导（防止用户主动删除后被强行重建）。 */
  builtin_ceo_bootstrapped?: boolean
}

/** 扫描产物 skills-map.json；不进 config.json。 */
export interface SkillsMapFile {
  roots: string[]
  scanned_at: number
  skills: SkillsMapEntry[]
}

/** skills-map 里一条技能。 */
export interface SkillsMapEntry {
  id: string
  name: string
  path: string
  description: string
}

let cache: AgentBotFileConfig | null = null
let cacheDir: string | null = null
let watcher: FSWatcher | null = null
let watcherStart = 0

/** 配置目录：显式 env → 缺省 ~/.dsh/storages/agentbot。 */
export function configDirPath(): string {
  const fromEnv = process.env.AGENT_BOT_CONFIG_DIR
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  return STORAGE_ROOT
}

/** config.json 绝对路径。 */
export function configFilePath(): string {
  return join(configDirPath(), 'config.json')
}

/** skill-groups.json 绝对路径。 */
export function skillGroupsFilePath(): string {
  return join(configDirPath(), 'skill-groups.json')
}

/** prompts.json 绝对路径。 */
export function promptsFilePath(): string {
  return join(configDirPath(), 'prompts.json')
}

/** agents.json 绝对路径。 */
export function agentsFilePath(): string {
  return join(configDirPath(), 'agents.json')
}

/** skills-map.json 绝对路径（与 config.json 同目录）。 */
export function skillsMapFilePath(): string {
  return join(configDirPath(), 'skills-map.json')
}

/** 任务看板根目录：jobs/{todo|running|done}/task_{id}.md（见 docs/specs/12）。 */
export function jobsRootPath(): string {
  return join(configDirPath(), 'jobs')
}

function defaultConfig(): AgentBotFileConfig {
  return {
    skill_roots: [],
    skill_groups: {},
    prompts: {},
    agents: [],
    skill_apply: defaultSkillApply(),
    pending_questionnaire_max_days: DEFAULT_PENDING_QUESTIONNAIRE_MAX_DAYS,
    patrol_interval_minutes: DEFAULT_PATROL_INTERVAL_MINUTES,
    use_hub_experts: DEFAULT_USE_HUB_EXPERTS,
  }
}

function defaultSkillsMap(): SkillsMapFile {
  return { roots: [], scanned_at: 0, skills: [] }
}

/** 测试用：清掉内存缓存，使下次 load 重新读盘 / 换目录。 */
export function resetConfigCache(): void {
  cache = null
  cacheDir = null
}

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new Error(`loadConfig: 解析失败 ${path}: ${(err as Error).message}`)
  }
}

function writeJsonFile(path: string, data: unknown): void {
  writeFileSync(path, JSON.stringify(data, null, 2), 'utf8')
}

function asObject(raw: unknown, path: string): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`loadConfig: ${path} 须为对象`)
  }
  return raw as Record<string, unknown>
}

/** 读取配置；文件不存在则返回默认值（不落盘）。分文件优先，否则回退旧 config.json 嵌套字段。 */
export function loadConfig(): AgentBotFileConfig {
  const dir = configDirPath()
  if (cache !== null && cacheDir === dir) return cache
  const corePath = configFilePath()
  const groupsPath = skillGroupsFilePath()
  const promptsPath = promptsFilePath()
  const agentsPath = agentsFilePath()
  const hasAny =
    existsSync(corePath) || existsSync(groupsPath) || existsSync(promptsPath) || existsSync(agentsPath)
  if (!hasAny) {
    cache = defaultConfig()
    cacheDir = dir
    return cache
  }
  const core = existsSync(corePath) ? asObject(readJsonFile(corePath), corePath) : {}
  cache = normalize({
    skill_roots: core.skill_roots,
    skill_apply: core.skill_apply,
    pending_questionnaire_max_days: core.pending_questionnaire_max_days,
    patrol_interval_minutes: core.patrol_interval_minutes,
    use_hub_experts: core.use_hub_experts,
    run_agent: core.run_agent,
    agy_project_sessions: core.agy_project_sessions,
    default_agent_id: core.default_agent_id,
    builtin_ceo_bootstrapped: core.builtin_ceo_bootstrapped,
    skill_groups: existsSync(groupsPath) ? readJsonFile(groupsPath) : core.skill_groups,
    prompts: existsSync(promptsPath) ? readJsonFile(promptsPath) : core.prompts,
    agents: existsSync(agentsPath) ? readJsonFile(agentsPath) : core.agents,
  })
  cacheDir = dir
  return cache
}

/** 保存配置并更新缓存。config.json 只写核心字段；分组 / prompts / agents 各写独立文件。 */
export function saveConfig(data: AgentBotFileConfig): void {
  const dir = configDirPath()
  const normalized = normalize(data)
  mkdirSync(dir, { recursive: true })
  writeJsonFile(configFilePath(), {
    skill_roots: normalized.skill_roots,
    skill_apply: normalized.skill_apply,
    pending_questionnaire_max_days: normalized.pending_questionnaire_max_days,
    patrol_interval_minutes: normalized.patrol_interval_minutes,
    use_hub_experts: normalized.use_hub_experts,
    ...(normalized.run_agent !== undefined ? { run_agent: normalized.run_agent } : {}),
    ...(normalized.agy_project_sessions !== undefined
      ? { agy_project_sessions: normalized.agy_project_sessions }
      : {}),
    ...(normalized.default_agent_id !== undefined ? { default_agent_id: normalized.default_agent_id } : {}),
    ...(normalized.builtin_ceo_bootstrapped === true ? { builtin_ceo_bootstrapped: true } : {}),
  })
  writeJsonFile(skillGroupsFilePath(), normalized.skill_groups)
  writeJsonFile(promptsFilePath(), normalized.prompts)
  writeJsonFile(agentsFilePath(), normalized.agents)
  cache = normalized
  cacheDir = dir
}

/** 读取扫描产物；缺文件给空 map，不落盘。 */
export function loadSkillsMap(): SkillsMapFile {
  const path = skillsMapFilePath()
  if (!existsSync(path)) return defaultSkillsMap()
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new Error(`loadSkillsMap: 解析失败 ${path}: ${(err as Error).message}`)
  }
  return normalizeSkillsMap(parsed)
}

/** 覆盖写入 skills-map.json（扫描产物，不进 config.json）。 */
export function saveSkillsMap(data: SkillsMapFile): void {
  const dir = configDirPath()
  mkdirSync(dir, { recursive: true })
  writeFileSync(skillsMapFilePath(), JSON.stringify(normalizeSkillsMap(data), null, 2), 'utf8')
}

/**
 * 解析待决问卷最长等待（天）。
 * 接受有限正整数或整数字符串；范围 1–365。非法返回 null。
 */
export function parsePendingQuestionnaireMaxDays(raw: unknown): number | null {
  const n = parsePositiveInt(raw)
  if (n === null || n < MIN_PENDING_QUESTIONNAIRE_MAX_DAYS || n > MAX_PENDING_QUESTIONNAIRE_MAX_DAYS) return null
  return n
}

/** 问卷发出时刻 + 配置天数。 */
export function questionnaireDeadlineAt(askedAt: number, days: number): number {
  return askedAt + days * DAY_MS
}

/** 巡检兜底间隔（分钟）：整数 1–60；非法返回 null。 */
export function parsePatrolIntervalMinutes(raw: unknown): number | null {
  const n = parsePositiveInt(raw)
  if (n === null || n < 1 || n > MAX_PATROL_INTERVAL_MINUTES) return null
  return n
}

function parsePositiveInt(raw: unknown): number | null {
  let n: number
  if (typeof raw === 'number') n = raw
  else if (typeof raw === 'string' && raw.trim() !== '') n = Number(raw.trim())
  else return null
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) return null
  return n
}

/** 把路径里开头的 `~` 展开为 home；非 ~ 开头原样返回。 */
export function expandHomePath(p: string): string {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

/** 合法并发保留；缺字段或非法回退串行。 */
export function parseConcurrency(raw: unknown): Concurrency {
  if (raw === 'concurrent') return 'concurrent'
  return DEFAULT_CONCURRENCY
}

/** 专家清单来源：布尔；缺省/非法回退 true（中枢全集）。 */
export function parseUseHubExperts(raw: unknown): boolean {
  if (typeof raw !== 'boolean') return DEFAULT_USE_HUB_EXPERTS
  return raw
}

/** 将运行时结构规范化到 AgentBotFileConfig（补默认值、忽略无关字段）。 */
export function normalize(raw: unknown): AgentBotFileConfig {
  const d = defaultConfig()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return d
  const o = raw as Record<string, unknown>
  const runAgent = parseRunAgent(o.run_agent)
  const agyProjectSessions = normalizeAgyProjectSessions(o.agy_project_sessions)
  const defaultAgentId = typeof o.default_agent_id === 'string' && o.default_agent_id.trim() !== ''
    ? o.default_agent_id.trim()
    : undefined
  const bootstrapped = o.builtin_ceo_bootstrapped === true
  return {
    skill_roots: stringArray(o.skill_roots),
    skill_groups: normalizeSkillGroups(o.skill_groups),
    prompts: normalizePrompts(o.prompts),
    agents: normalizeAgents(o.agents),
    skill_apply: normalizeSkillApply(o.skill_apply),
    pending_questionnaire_max_days:
      parsePendingQuestionnaireMaxDays(o.pending_questionnaire_max_days) ?? d.pending_questionnaire_max_days,
    patrol_interval_minutes: parsePatrolIntervalMinutes(o.patrol_interval_minutes) ?? d.patrol_interval_minutes,
    use_hub_experts: parseUseHubExperts(o.use_hub_experts),
    ...(runAgent !== undefined ? { run_agent: runAgent } : {}),
    ...(agyProjectSessions !== undefined ? { agy_project_sessions: agyProjectSessions } : {}),
    ...(defaultAgentId !== undefined ? { default_agent_id: defaultAgentId } : {}),
    ...(bootstrapped ? { builtin_ceo_bootstrapped: true } : {}),
  }
}

function normalizeSkillGroups(raw: unknown): Record<string, SkillGroupConfig> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, SkillGroupConfig> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const o = value as Record<string, unknown>
    const id = typeof o.id === 'string' && o.id !== '' ? o.id : key
    if (id === '') continue
    out[id] = {
      id,
      name: typeof o.name === 'string' ? o.name : id,
      skill_ids: stringArray(o.skill_ids),
    }
  }
  return out
}

function normalizePrompts(raw: unknown): Record<string, PromptConfig> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, PromptConfig> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === '') continue
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const o = value as Record<string, unknown>
    out[key] = {
      system_prompt: typeof o.system_prompt === 'string' ? o.system_prompt : '',
      tools: stringArray(o.tools),
    }
  }
  return out
}

function normalizeAgents(raw: unknown): AgentConfig[] {
  if (!Array.isArray(raw)) return []
  const out: AgentConfig[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const o = item as Record<string, unknown>
    const id = typeof o.id === 'string' ? o.id : ''
    if (id === '') continue
    const model = parseAgentModel(o.model)
    const runAgent = parseRunAgent(o.run_agent)
    const agySession = parseAgySessionBinding(o.agy_session)
    out.push({
      id,
      name: typeof o.name === 'string' ? o.name : '',
      slug: typeof o.slug === 'string' && o.slug !== '' ? o.slug : undefined,
      description: typeof o.description === 'string' ? o.description : '',
      workspace: typeof o.workspace === 'string' ? o.workspace : '',
      prompt: typeof o.prompt === 'string' ? o.prompt : '',
      prompt_placement: parsePromptPlacement(o.prompt_placement),
      skill_groups: stringArray(o.skill_groups),
      prompt_append_skills: o.prompt_append_skills === false ? false : true,
      reuse_session: o.reuse_session === false ? false : true,
      session_by_sender: o.session_by_sender === true,
      permission_mode: parsePermissionMode(o.permission_mode),
      session_timeout_minutes: parseSessionTimeoutMinutes(o.session_timeout_minutes),
      concurrency: parseConcurrency(o.concurrency),
      needs_target_workspace: o.needs_target_workspace === true,
      ...(model !== undefined ? { model } : {}),
      ...(runAgent !== undefined ? { run_agent: runAgent } : {}),
      ...(agySession !== undefined ? { agy_session: agySession } : {}),
      sessions: normalizeSessions(o.sessions),
    })
  }
  return out
}

/** 解析运行引擎配置（dsh | agy | grok）；空串或非法值返回 undefined（表示继承/默认）。 */
export function parseRunAgent(raw: unknown): RunAgentMode | undefined {
  if (typeof raw !== 'string') return undefined
  const v = raw.trim().toLowerCase()
  if (v === 'dsh' || v === 'agy' || v === 'grok') return v
  return undefined
}

/** 计算生效的运行引擎：单 Agent 覆盖 → 全局配置 → 默认 dsh。 */
export function resolveRunAgent(agentRunAgent?: RunAgentMode, globalRunAgent?: RunAgentMode): RunAgentMode {
  return agentRunAgent ?? globalRunAgent ?? DEFAULT_RUN_AGENT
}

/** 归一化项目目录键（展开 `~` 并解析为规范绝对路径，空串返回空串）。 */
export function normalizeProjectPathKey(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  return resolve(expandHomePath(trimmed))
}

/** 解析单条 Antigravity 项目会话绑定；全空或无效返回 undefined。 */
export function parseAgySessionBinding(raw: unknown): AgyProjectSessionBinding | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const project = typeof o.project === 'string' ? o.project.trim() : ''
  const conversationId = typeof o.conversation_id === 'string' ? o.conversation_id.trim() : ''
  const continueLatest = typeof o.continue_latest === 'boolean' ? o.continue_latest : undefined
  if (project === '' && conversationId === '' && continueLatest !== true) return undefined
  const out: AgyProjectSessionBinding = {}
  if (project !== '') out.project = project
  if (conversationId !== '') out.conversation_id = conversationId
  if (continueLatest !== undefined) out.continue_latest = continueLatest
  return out
}

/** 规范化全局 agy 项目会话映射表；为空时返回 undefined（不污染旧 config.json）。 */
export function normalizeAgyProjectSessions(
  raw: unknown,
): Record<string, AgyProjectSessionBinding> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const out: Record<string, AgyProjectSessionBinding> = {}
  for (const [rawKey, val] of Object.entries(raw as Record<string, unknown>)) {
    const key = normalizeProjectPathKey(rawKey)
    if (key === '') continue
    const binding = parseAgySessionBinding(val)
    if (binding === undefined) continue
    out[key] = binding
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** 按项目目录查找全局 agy 绑定：先精确匹配，未命中时取最长祖先目录前缀。 */
export function matchAgyProjectSession(
  projectDir: string,
  bindings: Record<string, AgyProjectSessionBinding> | undefined,
): AgyProjectSessionBinding | undefined {
  if (bindings === undefined) return undefined
  const normalized = normalizeProjectPathKey(projectDir)
  if (normalized === '') return undefined
  let bestKey = ''
  let bestBinding: AgyProjectSessionBinding | undefined
  for (const [rawKey, binding] of Object.entries(bindings)) {
    const key = normalizeProjectPathKey(rawKey)
    if (key === '') continue
    if (normalized === key) return { ...binding }
    const prefix = key === '/' ? '/' : `${key}/`
    if (normalized.startsWith(prefix) && key.length > bestKey.length) {
      bestKey = key
      bestBinding = binding
    }
  }
  return bestBinding !== undefined ? { ...bestBinding } : undefined
}

/**
 * 解析本次调用生效的 Antigravity 项目会话绑定。
 * - 有显式目标项目（targetWorkspace）：先按 targetWorkspace 查全局映射，命中即返回；
 * - 未命中或无显式目标项目：以单 Agent 绑定优先，缺省字段回退匹配 agentWorkspace 的全局映射。
 */
export function resolveAgyProjectSession(
  targetWorkspace: string,
  agentWorkspace: string,
  agentBinding: AgyProjectSessionBinding | undefined,
  globalBindings: Record<string, AgyProjectSessionBinding> | undefined,
): AgyProjectSessionBinding | undefined {
  const trimmedTarget = targetWorkspace.trim()
  if (trimmedTarget !== '') {
    const fromTarget = matchAgyProjectSession(trimmedTarget, globalBindings)
    if (fromTarget !== undefined) return fromTarget
  }
  const fromWorkspace = matchAgyProjectSession(agentWorkspace, globalBindings)
  if (agentBinding === undefined && fromWorkspace === undefined) return undefined
  if (agentBinding === undefined) return fromWorkspace
  if (fromWorkspace === undefined) return { ...agentBinding }
  return {
    ...fromWorkspace,
    ...agentBinding,
  }
}

/** 合法权限保留；缺字段或非法回退完全访问。 */
export function parsePermissionMode(raw: unknown): PermissionMode {
  if (raw === 'danger-full-access' || raw === 'workspace-write' || raw === 'read-only') return raw
  return DEFAULT_PERMISSION_MODE
}

/** 解析单 Agent 专属模型（provider + model 均非空才生效；否则返回 undefined 跟随全局默认）。 */
export function parseAgentModel(raw: unknown): AgentModelConfig | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const provider = typeof o.provider === 'string' ? o.provider.trim() : ''
  const model = typeof o.model === 'string' ? o.model.trim() : ''
  if (provider === '' || model === '') return undefined
  return { provider, model }
}

/** 合法注入位置保留；缺字段或非法回退系统提示词。 */
export function parsePromptPlacement(raw: unknown): PromptPlacement {
  if (raw === 'system' || raw === 'user') return raw
  return DEFAULT_PROMPT_PLACEMENT
}

function parseSessionTimeoutMinutes(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0) {
    return DEFAULT_SESSION_TIMEOUT_MINUTES
  }
  return raw
}

function normalizeSessions(raw: unknown): Record<string, SessionSlot> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, SessionSlot> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === '') continue
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const o = value as Record<string, unknown>
    const sessionId = typeof o.sessionId === 'string' ? o.sessionId : ''
    const lastAskAt = typeof o.lastAskAt === 'number' && Number.isFinite(o.lastAskAt) ? o.lastAskAt : 0
    if (sessionId === '') continue
    const slot: SessionSlot = { sessionId, lastAskAt }
    if (typeof o.promptFingerprint === 'string') slot.promptFingerprint = o.promptFingerprint
    out[key] = slot
  }
  return out
}

/** 深拷贝落点表。 */
export function copySkillApply(raw: SkillApplyConfig): SkillApplyConfig {
  const out: SkillApplyConfig = {}
  for (const [tool, slots] of Object.entries(raw)) {
    out[tool] = { ...slots }
  }
  return out
}

/** 内置缺省落点的拷贝。 */
export function defaultSkillApply(): SkillApplyConfig {
  return copySkillApply(DEFAULT_SKILL_APPLY)
}

/**
 * 规范化 skill_apply。缺字段 / 非法用内置缺省。
 * 显式 `{}` 表示无落点；工具值为 `{}` 表示该工具无槽。空路径丢掉。
 */
export function normalizeSkillApply(raw: unknown): SkillApplyConfig {
  if (raw === undefined) return defaultSkillApply()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return defaultSkillApply()
  const out: SkillApplyConfig = {}
  for (const [toolRaw, slotsRaw] of Object.entries(raw as Record<string, unknown>)) {
    const tool = toolRaw.trim()
    if (tool === '') continue
    if (typeof slotsRaw !== 'object' || slotsRaw === null || Array.isArray(slotsRaw)) continue
    const slots: SkillApplySlots = {}
    for (const [slotRaw, pathRaw] of Object.entries(slotsRaw as Record<string, unknown>)) {
      const slot = slotRaw.trim()
      if (slot === '') continue
      if (typeof pathRaw !== 'string') continue
      const path = pathRaw.trim()
      if (path === '') continue
      slots[slot] = path
    }
    out[tool] = slots
  }
  if (isExactLegacyDefaultSkillApply(out)) {
    return defaultSkillApply()
  }
  return out
}

function stringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item !== '') out.push(item)
  }
  return out
}

function normalizeSkillsMap(raw: unknown): SkillsMapFile {
  const d = defaultSkillsMap()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return d
  const o = raw as Record<string, unknown>
  const skillsRaw = Array.isArray(o.skills) ? o.skills : []
  const skills: SkillsMapEntry[] = []
  for (const item of skillsRaw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const s = item as Record<string, unknown>
    const id = typeof s.id === 'string' ? s.id : ''
    const path = typeof s.path === 'string' ? s.path : ''
    if (id === '' || path === '') continue
    skills.push({
      id,
      name: typeof s.name === 'string' && s.name !== '' ? s.name : id,
      path,
      description: typeof s.description === 'string' ? s.description : '',
    })
  }
  return {
    roots: stringArray(o.roots),
    scanned_at: typeof o.scanned_at === 'number' && Number.isFinite(o.scanned_at) ? o.scanned_at : d.scanned_at,
    skills,
  }
}

/** 启动对配置文件的监听，文件变化时刷新缓存。返回取消函数。 */
export function watchConfig(onChange: () => void): () => void {
  if (watcher !== null) return () => undefined
  const dir = configDirPath()
  mkdirSync(dir, { recursive: true })
  watcherStart = Date.now()
  watcher = watch(dir, { persistent: false }, () => {
    if (Date.now() - watcherStart < 200) return
    cache = null
    cacheDir = null
    loadConfig()
    onChange()
  })
  return () => {
    watcher?.close()
    watcher = null
  }
}
