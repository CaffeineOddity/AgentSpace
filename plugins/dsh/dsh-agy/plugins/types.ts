/**
 * dsh-agy 领域类型与 DSH 宿主服务 duck-type 契约（ISP 接口隔离）。
 */

export const DEFAULT_PROVIDER_ID = 'agy'
export const DEFAULT_DISPLAY_NAME = 'Antigravity (Gemini)'
export const DEFAULT_API_PROTOCOL = 'google-generative-ai'
export const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'
export const DEFAULT_API_KEY_ENV = 'GEMINI_API_KEY'

export const DEFAULT_INCLUDE_PREFIXES = ['gemini-'] as const
export const DEFAULT_EXCLUDE_KEYWORDS = [
  'embedding',
  'aqa',
  'imagen',
  'veo',
  'tts',
  'audio',
  'live',
  'robotics',
  'learnlm',
  'vision',
] as const

export type AgyWireProtocol = 'google-generative-ai' | 'google-interactions'

export interface SyncedModelInfo {
  id: string
  name: string
  description?: string
  contextWindow: number
  maxTokens: number
  input: Array<'text' | 'image'>
}

export interface AgyPluginConfig {
  version: 1
  providerId: string
  displayName: string
  api: AgyWireProtocol
  baseURL: string
  apiKeyEnv: string
  /** 保存在本机 0600 配置文件中的官方 Gemini API Key（可选，留空则回退环境变量 / .env）。 */
  apiKey: string
  /** 可选 .env 文件路径。 */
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

export interface MaskedAgyPluginConfig extends Omit<AgyPluginConfig, 'apiKey'> {
  hasSavedApiKey: boolean
  apiKeyMasked: string
}

export interface AgyConfigPatchInput {
  providerId?: string
  displayName?: string
  api?: AgyWireProtocol
  baseURL?: string
  apiKeyEnv?: string
  /** 传 undefined 或留空字符串表示保留已保存密钥；传 clearApiKey=true 可显式清空。 */
  apiKey?: string
  clearApiKey?: boolean
  envFilePath?: string
  includePrefixes?: string[]
  excludeKeywords?: string[]
  syncCredentials?: boolean
  syncCordisPatch?: boolean
}

export type KeySourceKind = 'explicit' | 'config' | 'env' | 'env-file'

export interface ResolvedApiKey {
  key: string
  source: KeySourceKind
  detail: string
}

export interface RefreshOptions {
  explicitApiKey?: string
  dryRun?: boolean
  credentialsPath?: string
  cordisPatchPath?: string
}

export interface RefreshResult {
  ok: boolean
  providerId: string
  displayName: string
  api: AgyWireProtocol
  baseURL: string
  apiKeyEnv: string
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

/** DSH llm-pi-ai 运行期热注册接口（duck-type @deepseek-ai/dsh-llm-pi-ai）。 */
export interface PiAiModelProfileLike {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
  input?: Array<'text' | 'image'>
}

export interface PiAiProviderProfileLike {
  displayName?: string
  apiKeyEnv?: string
  api?: string
  baseURL?: string
  models?: PiAiModelProfileLike[]
}

export interface PiAiProviderRegistrationLike {
  (): void
  replace(profile: PiAiProviderProfileLike): void
}

export interface PiAiProvidersLike {
  register(provider: string, profile: PiAiProviderProfileLike): PiAiProviderRegistrationLike
}
