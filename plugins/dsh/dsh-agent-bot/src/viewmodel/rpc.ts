/**
 * 配置站 RPC：POST /agent-bot-rpc，信封 { endpoint, payload }。
 * 把 View 意图转成 Model 调用；不操作 DOM、不 readFile 静态页。
 * 不要用 connection.rpc.handle。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  applyGlobalSkillGroups,
  applySkillGroups,
  clearSession,
  deleteAgent,
  listAgents,
  saveAgent,
  type AgentWrite,
} from '../model/agents.js'
import {
  configDirPath,
  copySkillApply,
  DEFAULT_RUN_AGENT,
  loadConfig,
  loadSkillsMap,
  normalizeProjectPathKey,
  parseAgentModel,
  parseAgySessionBinding,
  parsePatrolIntervalMinutes,
  parsePendingQuestionnaireMaxDays,
  parsePermissionMode,
  parsePromptPlacement,
  parseRunAgent,
  saveConfig,
  type AgyProjectSessionBinding,
  type PromptConfig,
  type SkillGroupConfig,
} from '../model/config.js'
import { appendPersistedLog, readPersistedLogs, type LogKind } from '../model/log-store.js'
import { listPrompts, savePrompts, type PromptListItem } from '../model/prompts.js'
import { pickNativeDirectory, runNativeCommand } from '../model/pick-directory.js'
import { listDirectories, listSkillGroups, listSkills, saveSkillGroups, saveSkillRoots, scanSkills } from '../model/skills.js'
import { applyWorkspaceSkillGroups, type ListWorkspacesResult } from '../model/workspaces.js'
import { listBindings, unbindSession } from '../model/teamwork/binding.js'
import { listTasksIn, moveTask, readTask } from '../model/teamwork/task-board.js'
import type {
  AgentChannelProviderInfo,
  AgentOutboundMessage,
  AgentProactiveAskRequest,
  AgentProactiveAskResponse,
  LlmModelCatalog,
} from '../types.js'

/** RPC 应答信封。 */
export interface AgentBotRpcResponse {
  ok: boolean
  value?: unknown
  error?: string
}

/** RPC 需要的运行时门面（providers 来自 agentBot 服务）。 */
export interface AgentBotRpcHost {
  listProviders(): AgentChannelProviderInfo[]
  /** 本地对话页 / agent 命令共用：解析 rawInput 调本地 ask，展平 pending。 */
  localAsk(rawInput: string, sessionKey?: string): Promise<{ messages: AgentOutboundMessage[]; error?: string }>
  /** 取走该网页对话待发的异步消息（问卷 / 进度 / 提醒）。缺省视为无。 */
  drainLocalInbox?(sessionKey: string): AgentOutboundMessage[]
  /** 列出宿主当前可用 LLM provider/model 清单。 */
  listModels?(): Promise<LlmModelCatalog>
  /** 手动触发巡检复核（看板一键重试/复核）。 */
  reconcileAll?(): Promise<void>
  /** 主动触发一轮任务（管理台测试 / 定时联动）。 */
  proactiveAsk?(req: AgentProactiveAskRequest): Promise<AgentProactiveAskResponse>
  /** 打开系统选文件夹；未注入则走本机 osascript/zenity。测试注入假实现。 */
  pickDirectory?(): Promise<string | null>
  /** 列出当前 DSH 宿主登记的工作区清单（供 /agent-bot/workspace 使用）。 */
  listWorkspaces?(): Promise<ListWorkspacesResult>
}

const LOG_LIMIT = 200
const bootLog: string[] = []
const askLog: string[] = []
const scanLog: string[] = []

/** 追加配置站日志尾并同步持久化到 logs/agent-bot.jsonl。 */
export function appendLog(kind: LogKind, line: string): void {
  const bucket = kind === 'boot' ? bootLog : kind === 'ask' ? askLog : scanLog
  bucket.push(line)
  if (bucket.length > LOG_LIMIT) bucket.splice(0, bucket.length - LOG_LIMIT)
  appendPersistedLog(kind, line)
}

/** 测试用：清空日志尾。 */
export function resetLogs(): void {
  bootLog.length = 0
  askLog.length = 0
  scanLog.length = 0
}

function logTail(lines: string[]): string {
  return lines.join('\n')
}

function asRecord(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return {}
  return payload as Record<string, unknown>
}

function asString(raw: unknown): string {
  return typeof raw === 'string' ? raw : ''
}

function asBool(raw: unknown, whenMissing: boolean): boolean {
  if (raw === true) return true
  if (raw === false) return false
  return whenMissing
}

function asStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') out.push(item)
  }
  return out
}

function statusValue(host: AgentBotRpcHost): Record<string, unknown> {
  return {
    configDir: configDirPath(),
    providers: host.listProviders(),
    bootLogTail: logTail(bootLog),
    askLogTail: logTail(askLog),
    scanLogTail: logTail(scanLog),
  }
}

function listValue(host: AgentBotRpcHost): Record<string, unknown> {
  const cfg = loadConfig()
  const map = loadSkillsMap()
  return {
    skill_roots: cfg.skill_roots,
    skills: listSkills(),
    skill_groups: listSkillGroups(),
    skill_apply: copySkillApply(cfg.skill_apply),
    scanned_at: map.scanned_at,
    status: statusValue(host),
  }
}

function parseGroups(raw: unknown): Record<string, SkillGroupConfig> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('agent-bot: groups 须为对象')
  }
  const out: Record<string, SkillGroupConfig> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`agent-bot: 技能组 ${key} 格式错误`)
    }
    const o = value as Record<string, unknown>
    const id = asString(o.id) !== '' ? asString(o.id) : key
    out[id] = { id, name: asString(o.name), skill_ids: asStringArray(o.skill_ids) }
  }
  return out
}

function parsePrompts(raw: unknown): Record<string, PromptConfig> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('agent-bot: prompts 须为对象')
  }
  const out: Record<string, PromptConfig> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new Error(`agent-bot: 预设 ${key} 格式错误`)
    }
    const o = value as Record<string, unknown>
    out[key] = { system_prompt: asString(o.system_prompt), tools: asStringArray(o.tools) }
  }
  return out
}

function parseAgentWrite(payload: Record<string, unknown>): AgentWrite {
  const timeoutRaw = payload.session_timeout_minutes
  let timeout: number
  if (typeof timeoutRaw === 'number') timeout = timeoutRaw
  else if (typeof timeoutRaw === 'string' && timeoutRaw.trim() !== '') timeout = Number(timeoutRaw.trim())
  else timeout = Number.NaN
  return {
    id: asString(payload.id),
    name: asString(payload.name),
    slug: asString(payload.slug),
    description: asString(payload.description),
    workspace: asString(payload.workspace),
    prompt: asString(payload.prompt),
    prompt_placement: parsePromptPlacement(payload.prompt_placement),
    skill_groups: asStringArray(payload.skill_groups),
    prompt_append_skills: asBool(payload.prompt_append_skills, true),
    reuse_session: asBool(payload.reuse_session, true),
    session_by_sender: asBool(payload.session_by_sender, false),
    permission_mode: parsePermissionMode(payload.permission_mode),
    session_timeout_minutes: timeout,
    concurrency: payload.concurrency === 'concurrent' ? 'concurrent' : 'serial',
    needs_target_workspace: asBool(payload.needs_target_workspace, false),
    model: parseAgentModel(payload.model),
    run_agent: parseRunAgent(payload.run_agent),
    agy_session: parseAgySessionBinding(payload.agy_session),
  }
}

/** 校验并规范化 saveSettings 传入的 agy_project_sessions。 */
function parseSettingsAgyProjectSessions(
  raw: unknown,
): Record<string, AgyProjectSessionBinding> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('bad-request: agy_project_sessions 须为对象')
  }
  const out: Record<string, AgyProjectSessionBinding> = {}
  for (const [rawKey, val] of Object.entries(raw as Record<string, unknown>)) {
    const key = normalizeProjectPathKey(rawKey)
    if (key === '') throw new Error('bad-request: agy_project_sessions 存在空项目路径')
    const binding = parseAgySessionBinding(val)
    if (binding === undefined) {
      throw new Error(
        `bad-request: agy_project_sessions["${rawKey}"] 至少须指定 project、conversation_id 或 continue_latest=true`,
      )
    }
    out[key] = binding
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 处理一个 RPC 端点。抛错转成 { ok:false, error }。
 * 不启 webServer；单测直接调本函数。
 */
export async function handleRpc(
  host: AgentBotRpcHost,
  endpoint: string,
  payload: unknown,
): Promise<AgentBotRpcResponse> {
  try {
    switch (endpoint) {
      case 'list':
        return { ok: true, value: listValue(host) }
      case 'saveSkillRoots': {
        saveSkillRoots(asStringArray(asRecord(payload).skill_roots))
        return { ok: true, value: { skill_roots: loadConfig().skill_roots } }
      }
      case 'listDirectories': {
        return { ok: true, value: listDirectories(asString(asRecord(payload).path)) }
      }
      case 'pickDirectory': {
        const pick = host.pickDirectory
        const path = pick === undefined ? await pickNativeDirectory(runNativeCommand, process.platform) : await pick()
        return { ok: true, value: { path } }
      }
      case 'scanSkills': {
        const map = scanSkills(asString(asRecord(payload).root))
        appendLog('scan', `扫描完成 ${map.skills.length} 个技能、${map.groupCount} 个分组（${map.roots.length} 个目录）`)
        return { ok: true, value: map }
      }
      case 'saveSkillGroups': {
        const result = saveSkillGroups(parseGroups(asRecord(payload).groups))
        return { ok: true, value: result }
      }
      case 'applyGlobalSkillGroups': {
        const p = asRecord(payload)
        applyGlobalSkillGroups(asString(p.tool), asString(p.slot), asStringArray(p.groupIds))
        return { ok: true, value: { applied: true } }
      }
      case 'listPrompts': {
        const items: PromptListItem[] = listPrompts(asString(asRecord(payload).query))
        return { ok: true, value: items }
      }
      case 'savePrompts': {
        savePrompts(parsePrompts(asRecord(payload).prompts))
        return { ok: true, value: { saved: true } }
      }
      case 'listAgents':
        return { ok: true, value: listAgents() }
      case 'listModels': {
        const catalog = host.listModels ? await host.listModels() : { defaultModel: null, providers: [] }
        return { ok: true, value: catalog }
      }
      case 'listTasks': {
        const sortDesc = <T extends { createdAt: number }>(list: T[]) => [...list].sort((a, b) => b.createdAt - a.createdAt)
        return {
          ok: true,
          value: {
            running: sortDesc(listTasksIn('running')),
            done: sortDesc(listTasksIn('done')),
            cancel: sortDesc(listTasksIn('cancel')),
          },
        }
      }
      case 'cancelTask': {
        const taskId = asString(asRecord(payload).taskId).trim()
        if (taskId === '') return { ok: false, error: 'bad-request: taskId 必填' }
        const existing = readTask('running', taskId)
        if (existing === undefined) return { ok: false, error: `任务不在 running/ 中: ${taskId}` }
        moveTask('running', 'cancel', taskId)
        for (const b of listBindings()) {
          if (b.taskId === taskId) unbindSession(b.sessionId)
        }
        appendLog('patrol', `人工取消任务 ${taskId}（已移至 cancel/ 并解绑会话）`)
        return { ok: true, value: { cancelled: true, taskId } }
      }
      case 'reconcileTask': {
        const taskId = asString(asRecord(payload).taskId).trim()
        if (host.reconcileAll) await host.reconcileAll()
        appendLog('patrol', `手动触发任务复核${taskId ? ` (${taskId})` : ''}`)
        return { ok: true, value: { reconciled: true, taskId } }
      }
      case 'listLogs': {
        const p = asRecord(payload)
        const rawKind = asString(p.kind).trim()
        const kind = rawKind === 'boot' || rawKind === 'ask' || rawKind === 'scan' || rawKind === 'deliver' || rawKind === 'patrol'
          ? rawKind
          : undefined
        const rawLimit = Number(p.limit)
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 200
        return { ok: true, value: { logs: readPersistedLogs({ kind, limit }) } }
      }
      case 'proactiveAsk': {
        if (!host.proactiveAsk) return { ok: false, error: 'proactiveAsk 服务不可用' }
        const p = asRecord(payload)
        const prompt = asString(p.prompt).trim()
        if (prompt === '') return { ok: false, error: 'bad-request: prompt 必填' }
        const deliverRaw = p.deliverTo
        let deliverTo: AgentProactiveAskRequest['deliverTo']
        if (typeof deliverRaw === 'object' && deliverRaw !== null && !Array.isArray(deliverRaw)) {
          const d = deliverRaw as Record<string, unknown>
          const providerId = asString(d.providerId).trim()
          const rawParts = asRecord(d.sessionParts)
          const sessionParts: Record<string, string> = {}
          for (const [k, v] of Object.entries(rawParts)) {
            if (typeof v === 'string' && v.trim() !== '') sessionParts[k] = v.trim()
          }
          if (providerId !== '' && Object.keys(sessionParts).length > 0) {
            deliverTo = { providerId, sessionParts, sender: asString(d.sender).trim() || undefined }
          }
        }
        const res = await host.proactiveAsk({
          agentId: asString(p.agentId).trim() || undefined,
          prompt,
          sessionKey: asString(p.sessionKey).trim() || undefined,
          deliverTo,
        })
        return { ok: true, value: res }
      }
      case 'ask': {
        // 本地对话页入口：用内置 local provider 调 ask（localAsk 解析 + 展平 pending）。
        const p = asRecord(payload)
        const agentId = asString(p.agentId)
        const context = asString(p.context)
        if (agentId === '') return { ok: false, error: 'bad-request: agentId 必填' }
        if (context === '') return { ok: false, error: 'bad-request: context 必填' }
        const sessionKey = asString(p.sessionKey)
        const r = await host.localAsk(`${agentId} ${context}`, sessionKey !== '' ? sessionKey : 'local')
        if (r.error) { appendLog('ask', `ask ${agentId} 失败: ${r.error}`); return { ok: false, error: r.error } }
        appendLog('ask', `ask ${agentId} -> ${r.messages.length} 条`)
        return { ok: true, value: { messages: r.messages } }
      }
      case 'inbox': {
        const sessionKey = asString(asRecord(payload).sessionKey)
        return { ok: true, value: { messages: host.drainLocalInbox?.(sessionKey) ?? [] } }
      }
      case 'saveAgent': {
        const result = saveAgent(parseAgentWrite(asRecord(payload)))
        return { ok: true, value: result }
      }
      case 'deleteAgent': {
        deleteAgent(asString(asRecord(payload).id))
        return { ok: true, value: { deleted: true } }
      }
      case 'applySkillGroups': {
        const p = asRecord(payload)
        applySkillGroups(asString(p.id), asString(p.tool), asString(p.slot), asStringArray(p.groupIds))
        return { ok: true, value: { applied: true } }
      }
      case 'listWorkspaces': {
        const cfg = loadConfig()
        const listed = host.listWorkspaces
          ? await host.listWorkspaces()
          : { available: false, workspaces: [] }
        return {
          ok: true,
          value: {
            available: listed.available,
            workspaces: listed.workspaces,
            skill_apply: copySkillApply(cfg.skill_apply),
            skill_groups: listSkillGroups(),
          },
        }
      }
      case 'applyWorkspaceSkillGroups': {
        const p = asRecord(payload)
        const result = applyWorkspaceSkillGroups(
          asString(p.path),
          asString(p.tool),
          asString(p.slot),
          asStringArray(p.groupIds),
        )
        return { ok: true, value: { applied: true, ...result } }
      }
      case 'clearSession': {
        const p = asRecord(payload)
        clearSession(asString(p.id), asString(p.sessionKey))
        return { ok: true, value: { cleared: true } }
      }
      case 'settings': {
        const cfg = loadConfig()
        return {
          ok: true,
          value: {
            pending_questionnaire_max_days: cfg.pending_questionnaire_max_days,
            patrol_interval_minutes: cfg.patrol_interval_minutes,
            use_hub_experts: cfg.use_hub_experts,
            run_agent: cfg.run_agent ?? DEFAULT_RUN_AGENT,
            agy_project_sessions: cfg.agy_project_sessions ?? {},
            default_agent_id: cfg.default_agent_id ?? '',
            configDir: configDirPath(),
            providers: host.listProviders(),
          },
        }
      }
      case 'saveSettings': {
        const p = asRecord(payload)
        const cfg = loadConfig()
        const days = p.pending_questionnaire_max_days === undefined
          ? cfg.pending_questionnaire_max_days
          : parsePendingQuestionnaireMaxDays(p.pending_questionnaire_max_days)
        if (days === null) {
          return { ok: false, error: 'bad-request: pending_questionnaire_max_days 须为 1–365 的整数' }
        }
        const patrolMinutes = p.patrol_interval_minutes === undefined
          ? cfg.patrol_interval_minutes
          : parsePatrolIntervalMinutes(p.patrol_interval_minutes)
        if (patrolMinutes === null) {
          return { ok: false, error: 'bad-request: patrol_interval_minutes 须为 1–60 的整数' }
        }
        const hubRaw = p.use_hub_experts
        const hub = hubRaw === undefined ? cfg.use_hub_experts : (hubRaw === true || hubRaw === 'true')
        let runAgent = cfg.run_agent
        if (p.run_agent !== undefined) {
          const rawRunAgent = asString(p.run_agent).trim()
          if (rawRunAgent === '' || rawRunAgent === DEFAULT_RUN_AGENT) {
            runAgent = undefined
          } else {
            const parsed = parseRunAgent(rawRunAgent)
            if (parsed === undefined) {
              return { ok: false, error: `bad-request: run_agent 须为 dsh | agy | grok，收到 ${rawRunAgent}` }
            }
            runAgent = parsed
          }
        }
        let agyProjectSessions = cfg.agy_project_sessions
        if (p.agy_project_sessions !== undefined) {
          agyProjectSessions = parseSettingsAgyProjectSessions(p.agy_project_sessions)
        }
        let defaultAgentId = cfg.default_agent_id
        if (p.default_agent_id !== undefined) {
          const nextDefault = asString(p.default_agent_id).trim()
          if (nextDefault === '') {
            defaultAgentId = undefined
          } else if (cfg.agents.some((a) => a.id === nextDefault)) {
            defaultAgentId = nextDefault
          } else {
            return { ok: false, error: `bad-request: 未知默认 agent ${nextDefault}` }
          }
        }
        saveConfig({
          ...cfg,
          pending_questionnaire_max_days: days,
          patrol_interval_minutes: patrolMinutes,
          use_hub_experts: hub,
          run_agent: runAgent,
          agy_project_sessions: agyProjectSessions,
          default_agent_id: defaultAgentId,
        })
        return {
          ok: true,
          value: {
            saved: true,
            pending_questionnaire_max_days: days,
            patrol_interval_minutes: patrolMinutes,
            run_agent: runAgent ?? DEFAULT_RUN_AGENT,
            agy_project_sessions: agyProjectSessions ?? {},
            default_agent_id: defaultAgentId ?? '',
          },
        }
      }
      case 'status':
        return { ok: true, value: statusValue(host) }
      default:
        return { ok: false, error: `unknown endpoint: ${endpoint}` }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1024 * 1024) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined)
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      } catch {
        resolve(undefined)
      }
    })
    req.on('error', reject)
  })
}

/** 注册 POST /agent-bot-rpc。webServer 不可用时返回 null。 */
export function registerRpcRoute(ctx: Context, host: AgentBotRpcHost): (() => void) | null {
  const web = ctx.webServer
  if (!web || typeof web.register !== 'function') return null
  return web.register({
    kind: 'exact',
    path: '/agent-bot-rpc',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if ((req.method ?? 'GET') !== 'POST') {
        res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: 'method not allowed' }))
        return
      }
      let body: Record<string, unknown> | undefined
      try {
        body = await readJsonBody(req)
      } catch (error) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }))
        return
      }
      const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : ''
      const result = await handleRpc(host, endpoint, body?.payload ?? {})
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(result))
    },
  })
}
