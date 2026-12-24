/**
 * 插件配置仓储（Repository 模式）：原子读写 ~/.dsh/storages/agy/config.json 并提供脱敏视图。
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { atomicWriteFile, maskApiKey } from '../security.ts'
import {
  DEFAULT_API_KEY_ENV,
  DEFAULT_API_PROTOCOL,
  DEFAULT_BASE_URL,
  DEFAULT_DISPLAY_NAME,
  DEFAULT_EXCLUDE_KEYWORDS,
  DEFAULT_INCLUDE_PREFIXES,
  DEFAULT_PROVIDER_ID,
  type AgyConfigPatchInput,
  type AgyPluginConfig,
  type AgyWireProtocol,
  type MaskedAgyPluginConfig,
  type SyncedModelInfo,
} from '../types.ts'

export interface AgyConfigStorePort {
  configPath(): string
  load(): AgyPluginConfig
  loadMasked(): MaskedAgyPluginConfig
  updateConfig(patch: AgyConfigPatchInput): AgyPluginConfig
  recordSyncResult(input: {
    models?: SyncedModelInfo[]
    lastRefreshedAt?: string | null
    lastKeySource?: string
    lastError?: string
  }): AgyPluginConfig
}

const PROVIDER_ID_RE = /^[a-z][a-z0-9-]{0,47}$/
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/

export function defaultAgyConfigDir(): string {
  const override = process.env.DSH_AGY_CONFIG_DIR?.trim()
  if (override) return override
  return join(homedir(), '.dsh', 'storages', 'agy')
}

export function defaultDshHome(): string {
  return process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
}

export function defaultCredentialsPath(): string {
  return process.env.DSH_AGY_CREDENTIALS_PATH?.trim() || join(defaultDshHome(), '.credentials.yaml')
}

export function defaultCordisPatchPath(): string {
  return process.env.DSH_AGY_CORDIS_PATCH_PATH?.trim() || join(defaultDshHome(), 'profiles', 'web', 'cordis.patch.yml')
}

export function defaultConfig(): AgyPluginConfig {
  return {
    version: 1,
    providerId: DEFAULT_PROVIDER_ID,
    displayName: DEFAULT_DISPLAY_NAME,
    api: DEFAULT_API_PROTOCOL,
    baseURL: DEFAULT_BASE_URL,
    apiKeyEnv: DEFAULT_API_KEY_ENV,
    apiKey: '',
    envFilePath: '',
    includePrefixes: [...DEFAULT_INCLUDE_PREFIXES],
    excludeKeywords: [...DEFAULT_EXCLUDE_KEYWORDS],
    syncCredentials: true,
    syncCordisPatch: true,
    models: [],
    lastRefreshedAt: null,
    lastKeySource: '',
    lastError: '',
  }
}

export function toMaskedConfig(cfg: AgyPluginConfig): MaskedAgyPluginConfig {
  const { apiKey, ...rest } = cfg
  return {
    ...rest,
    hasSavedApiKey: apiKey.trim() !== '',
    apiKeyMasked: maskApiKey(apiKey),
  }
}

function normalizeStringArray(raw: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [...fallback]
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim().toLowerCase()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function normalizeProtocol(raw: unknown): AgyWireProtocol {
  return raw === 'google-interactions' ? 'google-interactions' : 'google-generative-ai'
}

function normalizeModel(raw: unknown): SyncedModelInfo | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const id = typeof r.id === 'string' ? r.id.trim() : ''
  if (id === '') return null
  const name = typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : id
  const contextWindow = typeof r.contextWindow === 'number' && Number.isInteger(r.contextWindow) && r.contextWindow > 0
    ? r.contextWindow
    : 1048576
  const maxTokens = typeof r.maxTokens === 'number' && Number.isInteger(r.maxTokens) && r.maxTokens > 0
    ? r.maxTokens
    : 65536
  const input: Array<'text' | 'image'> = Array.isArray(r.input)
    ? r.input.filter((m): m is 'text' | 'image' => m === 'text' || m === 'image')
    : ['text', 'image']
  return {
    id,
    name,
    description: typeof r.description === 'string' && r.description.trim() !== '' ? r.description.trim() : undefined,
    contextWindow,
    maxTokens,
    input: input.length > 0 ? input : ['text'],
  }
}

function normalizeConfig(raw: unknown): AgyPluginConfig {
  const base = defaultConfig()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return base
  const r = raw as Record<string, unknown>
  const providerId = typeof r.providerId === 'string' && PROVIDER_ID_RE.test(r.providerId.trim())
    ? r.providerId.trim()
    : base.providerId
  const apiKeyEnv = typeof r.apiKeyEnv === 'string' && ENV_NAME_RE.test(r.apiKeyEnv.trim())
    ? r.apiKeyEnv.trim()
    : base.apiKeyEnv
  const models: SyncedModelInfo[] = []
  if (Array.isArray(r.models)) {
    for (const item of r.models) {
      const m = normalizeModel(item)
      if (m) models.push(m)
    }
  }
  return {
    version: 1,
    providerId,
    displayName: typeof r.displayName === 'string' && r.displayName.trim() !== '' ? r.displayName.trim() : base.displayName,
    api: normalizeProtocol(r.api),
    baseURL: typeof r.baseURL === 'string' && r.baseURL.trim() !== '' ? r.baseURL.trim().replace(/\/+$/, '') : base.baseURL,
    apiKeyEnv,
    apiKey: typeof r.apiKey === 'string' ? r.apiKey.trim() : '',
    envFilePath: typeof r.envFilePath === 'string' ? r.envFilePath.trim() : '',
    includePrefixes: normalizeStringArray(r.includePrefixes, base.includePrefixes),
    excludeKeywords: normalizeStringArray(r.excludeKeywords, base.excludeKeywords),
    syncCredentials: typeof r.syncCredentials === 'boolean' ? r.syncCredentials : base.syncCredentials,
    syncCordisPatch: typeof r.syncCordisPatch === 'boolean' ? r.syncCordisPatch : base.syncCordisPatch,
    models,
    lastRefreshedAt: typeof r.lastRefreshedAt === 'string' ? r.lastRefreshedAt : null,
    lastKeySource: typeof r.lastKeySource === 'string' ? r.lastKeySource : '',
    lastError: typeof r.lastError === 'string' ? r.lastError : '',
  }
}

export class FileAgyConfigStore implements AgyConfigStorePort {
  private readonly filePath: string

  constructor(configDir = defaultAgyConfigDir()) {
    this.filePath = join(configDir, 'config.json')
  }

  configPath(): string {
    return this.filePath
  }

  load(): AgyPluginConfig {
    if (!existsSync(this.filePath)) return defaultConfig()
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      return normalizeConfig(JSON.parse(raw))
    } catch {
      return defaultConfig()
    }
  }

  loadMasked(): MaskedAgyPluginConfig {
    return toMaskedConfig(this.load())
  }

  updateConfig(patch: AgyConfigPatchInput): AgyPluginConfig {
    const cur = this.load()

    const nextProviderId = patch.providerId !== undefined ? patch.providerId.trim() : cur.providerId
    if (!PROVIDER_ID_RE.test(nextProviderId)) {
      throw new Error('Provider ID 须以小写字母开头，仅含小写字母、数字和连字符（如 agy、google）')
    }

    const nextApiKeyEnv = patch.apiKeyEnv !== undefined ? patch.apiKeyEnv.trim() : cur.apiKeyEnv
    if (!ENV_NAME_RE.test(nextApiKeyEnv)) {
      throw new Error('apiKeyEnv 须为合法环境变量名（如 GEMINI_API_KEY）')
    }

    const nextBaseUrl = patch.baseURL !== undefined ? patch.baseURL.trim().replace(/\/+$/, '') : cur.baseURL
    if (!nextBaseUrl.startsWith('http://') && !nextBaseUrl.startsWith('https://')) {
      throw new Error('baseURL 必须以 http:// 或 https:// 开头')
    }

    let nextApiKey = cur.apiKey
    if (patch.clearApiKey) nextApiKey = ''
    else if (typeof patch.apiKey === 'string' && patch.apiKey.trim() !== '') nextApiKey = patch.apiKey.trim()

    const next: AgyPluginConfig = {
      ...cur,
      providerId: nextProviderId,
      displayName: patch.displayName !== undefined && patch.displayName.trim() !== '' ? patch.displayName.trim() : cur.displayName,
      api: patch.api !== undefined ? normalizeProtocol(patch.api) : cur.api,
      baseURL: nextBaseUrl,
      apiKeyEnv: nextApiKeyEnv,
      apiKey: nextApiKey,
      envFilePath: patch.envFilePath !== undefined ? patch.envFilePath.trim() : cur.envFilePath,
      includePrefixes: patch.includePrefixes !== undefined
        ? normalizeStringArray(patch.includePrefixes, [])
        : cur.includePrefixes,
      excludeKeywords: patch.excludeKeywords !== undefined
        ? normalizeStringArray(patch.excludeKeywords, [])
        : cur.excludeKeywords,
      syncCredentials: patch.syncCredentials ?? cur.syncCredentials,
      syncCordisPatch: patch.syncCordisPatch ?? cur.syncCordisPatch,
    }

    this.save(next)
    return next
  }

  recordSyncResult(input: {
    models?: SyncedModelInfo[]
    lastRefreshedAt?: string | null
    lastKeySource?: string
    lastError?: string
  }): AgyPluginConfig {
    const cur = this.load()
    const next: AgyPluginConfig = {
      ...cur,
      models: input.models ?? cur.models,
      lastRefreshedAt: input.lastRefreshedAt !== undefined ? input.lastRefreshedAt : cur.lastRefreshedAt,
      lastKeySource: input.lastKeySource !== undefined ? input.lastKeySource : cur.lastKeySource,
      lastError: input.lastError !== undefined ? input.lastError : cur.lastError,
    }
    this.save(next)
    return next
  }

  private save(cfg: AgyPluginConfig): void {
    atomicWriteFile(this.filePath, JSON.stringify(cfg, null, 2) + '\n', 0o600)
  }
}
