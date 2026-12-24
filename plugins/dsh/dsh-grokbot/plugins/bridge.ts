
// dsh-grokbot HTTP Bridge 处理逻辑（与 HTTP 传输解耦，便于单测）。
// 路由：GET /grokbot/health、POST /grokbot/sync、POST /grokbot/ask

import { randomUUID } from 'node:crypto'
import { computeSessionKey, listAgentBotAgents, selectAgent, type AgentInfo } from './agents.ts'
import { redactSecrets, syncGrokToken, type SyncOptions, type SyncResult } from './sync/grok-sync.ts'

export const PLUGIN_NAME = '@oddity/dsh-grokbot'
export const PROVIDER_ID = 'grokbot'
export const ROUTE_PREFIX = '/grokbot'

export interface OutboundMessage {
  kind: string
  text: string
  url?: string
}

export interface AgentBotLike {
  listAgents(): Array<{ id: string; name: string; slug?: string; description?: string; workspace: string }>
  listProviders(): Array<{ id: string; label: string }>
  ask(req: {
    agentId: string
    context: string
    meta: { traceId: string; providerId: string; sessionParts: Record<string, string>; sender: string }
  }): Promise<{ messages: OutboundMessage[]; pending: Promise<OutboundMessage[]> | null }>
}

export interface BridgeConfig {
  version: string
  defaultAgentId?: string
  syncBeforeAsk: boolean
  askTimeoutMs: number
  syncOptions?: SyncOptions
}

export interface BridgeDeps {
  getAgentBot: () => AgentBotLike | undefined
  config: BridgeConfig
  sync?: (options?: SyncOptions) => Promise<SyncResult>
  listAgents?: () => AgentInfo[]
}

export interface BridgeResponse {
  status: number
  body: Record<string, unknown>
}

class TimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) return promise
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError('timeout')), ms)
    promise.then(
      (v) => { clearTimeout(timer); resolve(v) },
      (e) => { clearTimeout(timer); reject(e) },
    )
  })
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined
}

function bool(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v
  if (v === 'true') return true
  if (v === 'false') return false
  return undefined
}

function errText(err: unknown): string {
  return redactSecrets(err instanceof Error ? err.message : String(err))
}

export function healthPayload(deps: BridgeDeps): Record<string, unknown> {
  const bot = deps.getAgentBot()
  // 只暴露 workspace 存在的 agent：不存在的不出现在列表里，也不会成为默认 agent。
  const agents = (deps.listAgents ?? listAgentBotAgents)().filter((a) => a.workspaceExists)
  const selected = selectAgent(agents, undefined, deps.config.defaultAgentId)
  let providers: string[] = []
  if (bot) {
    try { providers = bot.listProviders().map((p) => p.id) } catch { providers = [] }
  }
  return {
    ok: true,
    plugin: PLUGIN_NAME,
    version: deps.config.version,
    agentBotReady: bot !== undefined,
    providerRegistered: providers.includes(PROVIDER_ID),
    defaultAgentId: selected.agent?.id ?? null,
    defaultAgentName: selected.agent?.name ?? null,
    agents: agents.map((a) => ({
      id: a.id,
      name: a.name,
      slug: a.slug ?? null,
      workspace: a.workspace,
      workspaceExists: a.workspaceExists,
    })),
  }
}

export async function syncPayload(deps: BridgeDeps): Promise<Record<string, unknown>> {
  const sync = deps.sync ?? syncGrokToken
  try {
    return { ...(await sync(deps.config.syncOptions)) }
  } catch (err) {
    return { ok: false, synced: false, refreshed: false, remainingSeconds: null, expiresAt: null, error: errText(err) }
  }
}

export async function askPayload(deps: BridgeDeps, input: Record<string, unknown>): Promise<BridgeResponse> {
  const started = Date.now()
  const traceId = randomUUID()
  const base = { traceId, messages: [] as OutboundMessage[], text: '' }
  const message = str(input.message) ?? str(input.prompt)
  if (!message) {
    return { status: 400, body: { ok: false, ...base, durationMs: Date.now() - started, error: '缺少 message / prompt' } }
  }
  const bot = deps.getAgentBot()
  if (!bot) {
    return { status: 503, body: { ok: false, ...base, durationMs: Date.now() - started, error: 'agent-bot 服务不可用（dsh-agent-bot 未加载）' } }
  }

  const agents = (deps.listAgents ?? listAgentBotAgents)()
  const requested = str(input.agentId) ?? str(input.agent)
  const picked = selectAgent(agents, requested, deps.config.defaultAgentId)
  if (!picked.agent) {
    return { status: requested ? 404 : 503, body: { ok: false, ...base, durationMs: Date.now() - started, error: picked.error } }
  }
  const agent = picked.agent

  let sync: SyncResult | undefined
  const wantSync = bool(input.syncBeforeAsk) ?? deps.config.syncBeforeAsk
  if (wantSync) {
    sync = (await syncPayload(deps)) as unknown as SyncResult
    if (!sync.ok) {
      return {
        status: 502,
        body: { ok: false, ...base, agentId: agent.id, sync, durationMs: Date.now() - started, error: '同步 Grok token 失败: ' + (sync.error ?? '') },
      }
    }
  }

  const botId = str(input.botId) ?? 'grokbot'
  const groupId = str(input.taskId) ?? str(input.groupId) ?? str(input.sessionId) ?? 'default'
  const sender = str(input.sender) ?? 'grokbot'
  const sessionParts = { bot_id: botId, group_id: groupId }
  const sessionKey = computeSessionKey(PROVIDER_ID, sessionParts, sender, agent.sessionBySender)
  const timeoutRaw = typeof input.timeoutMs === 'number' ? input.timeoutMs : Number(input.timeoutMs)
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : deps.config.askTimeoutMs
  const context = /^用户\[[^\]]*\]: /.test(message) ? message : '用户[' + sender + ']: ' + message

  const meta = { agentId: agent.id, agentName: agent.name, sessionKey, botId, groupId, ...(sync ? { sync } : {}) }
  try {
    const round = bot.ask({ agentId: agent.id, context, meta: { traceId, providerId: PROVIDER_ID, sessionParts, sender } })
    const result = await withTimeout(round, timeoutMs)
    const messages: OutboundMessage[] = [...(result.messages ?? [])]
    let pendingTimedOut = false
    if (result.pending) {
      const remaining = timeoutMs - (Date.now() - started)
      try {
        messages.push(...(await withTimeout(result.pending, Math.max(remaining, 1))))
      } catch (err) {
        if (err instanceof TimeoutError) pendingTimedOut = true
        else throw err
      }
    }
    const text = messages.map((m) => m.text).filter((t) => typeof t === 'string' && t !== '').join('\n\n')
    if (pendingTimedOut) {
      return {
        status: 504,
        body: { ok: false, ...base, ...meta, messages, text, durationMs: Date.now() - started, timedOut: true, error: '等待补发结果超时（' + timeoutMs + 'ms）' },
      }
    }
    return {
      status: 200,
      body: {
        ok: true,
        ...base,
        ...meta,
        messages,
        text,
        empty: text === '',
        durationMs: Date.now() - started,
        timedOut: false,
      },
    }
  } catch (err) {
    if (err instanceof TimeoutError) {
      return {
        status: 504,
        body: {
          ok: false, ...base, ...meta, durationMs: Date.now() - started, timedOut: true,
          error: 'agent 在 ' + timeoutMs + 'ms 内未完成本轮；该轮仍在后台继续，可用相同 taskId 稍后续问',
        },
      }
    }
    return { status: 500, body: { ok: false, ...base, ...meta, durationMs: Date.now() - started, error: errText(err) } }
  }
}

/** 按路径与方法分发；pathname 为完整路径。 */
export async function dispatch(deps: BridgeDeps, method: string, pathname: string, body: Record<string, unknown>): Promise<BridgeResponse> {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (path === ROUTE_PREFIX + '/health') {
    if (method !== 'GET') return { status: 405, body: { ok: false, error: 'method not allowed, use GET' } }
    return { status: 200, body: healthPayload(deps) }
  }
  if (path === ROUTE_PREFIX + '/sync') {
    if (method !== 'POST') return { status: 405, body: { ok: false, error: 'method not allowed, use POST' } }
    const payload = await syncPayload(deps)
    return { status: payload.ok ? 200 : 500, body: payload }
  }
  if (path === ROUTE_PREFIX + '/ask') {
    if (method !== 'POST') return { status: 405, body: { ok: false, error: 'method not allowed, use POST' } }
    return askPayload(deps, body)
  }
  return { status: 404, body: { ok: false, error: 'not found: ' + path } }
}
