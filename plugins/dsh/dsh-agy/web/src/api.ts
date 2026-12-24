import { PLUGIN_ROUTE } from './prefs'

export type AgyWireProtocol = 'google-generative-ai' | 'google-interactions'

export interface SyncedModelInfo {
  id: string
  name: string
  description?: string
  contextWindow: number
  maxTokens: number
  input: Array<'text' | 'image'>
}

export interface MaskedAgyConfig {
  version: 1
  providerId: string
  displayName: string
  api: AgyWireProtocol
  baseURL: string
  apiKeyEnv: string
  hasSavedApiKey: boolean
  apiKeyMasked: string
  envFilePath: string
  includePrefixes: string[]
  excludeKeywords: string[]
  syncCredentials: boolean
  syncCordisPatch: boolean
  models: SyncedModelInfo[]
  lastRefreshedAt: string | null
  lastKeySource: string
  lastError: string
}

export interface AgyHealthPayload {
  ok: true
  name: string
  version: string
  providerId: string
  displayName: string
  keyAvailable: boolean
  keySource: string
  piAiAvailable: boolean
  liveRegistered: boolean
  commandRegistered: boolean
  modelCount: number
  lastRefreshedAt: string | null
  lastError: string
  configPath: string
  credentialsPath: string
  cordisPatchPath: string
}

export interface AgyConfigPayload {
  ok: true
  config: MaskedAgyConfig
  keyAvailable: boolean
  keySource: string
  paths: {
    configPath: string
    credentialsPath: string
    cordisPatchPath: string
  }
}

export interface AgyRefreshPayload {
  ok: boolean
  providerId: string
  displayName: string
  keySource: string
  credentialsWritten: boolean
  credentialsPath: string
  cordisPatchWritten: boolean
  cordisPatchPath: string
  liveUpdated: boolean
  modelCount: number
  models: SyncedModelInfo[]
  refreshedAt: string
  error?: string
}

export interface AgyConfigPatch {
  providerId?: string
  displayName?: string
  api?: AgyWireProtocol
  baseURL?: string
  apiKeyEnv?: string
  apiKey?: string
  clearApiKey?: boolean
  envFilePath?: string
  includePrefixes?: string[]
  excludeKeywords?: string[]
  syncCredentials?: boolean
  syncCordisPatch?: boolean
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

export const agyApi = {
  getHealth: () => requestJson<AgyHealthPayload>('/health'),
  getConfig: () => requestJson<AgyConfigPayload>('/config'),
  saveConfig: (patch: AgyConfigPatch) =>
    requestJson<{ ok: true; config: MaskedAgyConfig }>('/config', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),
  refresh: (input?: { apiKey?: string; dryRun?: boolean }) =>
    requestJson<AgyRefreshPayload>('/refresh', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),
  getModels: () =>
    requestJson<{ ok: true; providerId: string; displayName: string; models: SyncedModelInfo[]; lastRefreshedAt: string | null }>('/models'),
  getPatchPreview: () => requestJson<{ ok: true; yaml: string }>('/patch-preview'),
}
