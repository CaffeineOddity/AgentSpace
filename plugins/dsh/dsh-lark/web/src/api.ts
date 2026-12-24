import { PLUGIN_ROUTE } from './prefs'

export type LarkDomain = 'feishu' | 'lark'
export type LarkAckMode = 'reaction' | 'text' | 'none'
export type LarkSenderIdMode = 'open_id' | 'union_id'
export type BotConnectionState = 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'failed'
export type LogLevel = 'info' | 'warn' | 'error'

export interface BotRuntimeStatus {
  botId: string
  appId: string
  state: BotConnectionState
  botOpenId: string
  botName: string
  reconnectAttempts: number
  lastError: string
  lastEventAt: number | null
}

export interface BotItem {
  id: string
  name: string
  enabled: boolean
  domain: LarkDomain
  appId: string
  hasSecret: boolean
  appSecretMasked: string
  agentId: string
  allowP2p: boolean
  requireMentionInGroup: boolean
  allowedChatIds: string[]
  ackMode: LarkAckMode
  senderIdMode: LarkSenderIdMode
  runtime: BotRuntimeStatus
}

export interface BotSavePayload {
  id?: string
  name: string
  enabled: boolean
  domain: LarkDomain
  appId: string
  appSecret?: string
  agentId: string
  allowP2p: boolean
  requireMentionInGroup: boolean
  allowedChatIds: string[]
  ackMode: LarkAckMode
  senderIdMode: LarkSenderIdMode
}

export interface AgentOption {
  id: string
  name: string
  slug?: string
  description: string
  workspace: string
}

export interface HealthPayload {
  ok: boolean
  name: string
  version: string
  configPath: string
  agentBotReady: boolean
  providerRegistered: boolean
  botCount: number
  connectedCount: number
  bots: BotItem[]
}

export interface LogEntry {
  id: number
  ts: number
  level: LogLevel
  scope: string
  message: string
}

const API_BASE = `${PLUGIN_ROUTE}/api`

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  })
  const data = (await res.json()) as { ok?: boolean; error?: string } & T
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `请求失败（HTTP ${res.status}）`)
  }
  return data
}

export const larkApi = {
  getHealth: () => requestJson<HealthPayload>('/health'),
  listAgents: () => requestJson<{ ok: true; agentBotReady: boolean; agents: AgentOption[] }>('/agents'),
  listBots: () => requestJson<{ ok: true; bots: BotItem[] }>('/bots'),
  saveBot: (payload: BotSavePayload) =>
    requestJson<{ ok: true; bot: BotItem }>('/bots', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteBot: (id: string) =>
    requestJson<{ ok: true }>(`/bots/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  reconnectBot: (id: string) =>
    requestJson<{ ok: true; runtime: BotRuntimeStatus }>(`/bots/${encodeURIComponent(id)}/reconnect`, {
      method: 'POST',
      body: '{}',
    }),
  listLogs: (level?: LogLevel, limit = 150) => {
    const qs = new URLSearchParams({ limit: String(limit) })
    if (level) qs.set('level', level)
    return requestJson<{ ok: true; logs: LogEntry[] }>(`/logs?${qs.toString()}`)
  },
}
