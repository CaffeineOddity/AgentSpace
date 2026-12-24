/**
 * Gemini 模型发现适配器（Adapter + Strategy 模式）。
 * 调用官方公开接口 GET {baseURL}/models（通过 x-goog-api-key 请求头传参，避免 URL 泄露密钥），
 * 自动分页并过滤为 DSH llm-pi-ai 可用的聊天模型清单。
 */
import { safeErrorMessage } from '../security.ts'
import type { SyncedModelInfo } from '../types.ts'

export interface ModelFilterRule {
  includePrefixes: readonly string[]
  excludeKeywords: readonly string[]
}

export interface ModelDiscoveryPort {
  discover(input: {
    baseURL: string
    apiKey: string
    filter: ModelFilterRule
  }): Promise<SyncedModelInfo[]>
}

interface RawGeminiModel {
  name?: string
  displayName?: string
  description?: string
  inputTokenLimit?: number
  outputTokenLimit?: number
  supportedGenerationMethods?: string[]
}

interface RawGeminiModelsResponse {
  models?: RawGeminiModel[]
  nextPageToken?: string
}

export function normalizeGeminiModelId(rawName: string): string {
  const trimmed = rawName.trim()
  return trimmed.startsWith('models/') ? trimmed.slice('models/'.length) : trimmed
}

export function matchesModelFilter(id: string, methods: readonly string[], filter: ModelFilterRule): boolean {
  if (!methods.includes('generateContent')) return false
  const lower = id.toLowerCase()
  if (filter.includePrefixes.length > 0) {
    const hitPrefix = filter.includePrefixes.some((prefix) => lower.startsWith(prefix.toLowerCase()))
    if (!hitPrefix) return false
  }
  for (const kw of filter.excludeKeywords) {
    if (kw !== '' && lower.includes(kw.toLowerCase())) return false
  }
  return true
}

export function toSyncedModel(raw: RawGeminiModel): SyncedModelInfo | null {
  const id = normalizeGeminiModelId(raw.name ?? '')
  if (id === '') return null
  const contextWindow = typeof raw.inputTokenLimit === 'number' && Number.isInteger(raw.inputTokenLimit) && raw.inputTokenLimit > 0
    ? raw.inputTokenLimit
    : 1048576
  const maxTokens = typeof raw.outputTokenLimit === 'number' && Number.isInteger(raw.outputTokenLimit) && raw.outputTokenLimit > 0
    ? raw.outputTokenLimit
    : 65536
  return {
    id,
    name: raw.displayName?.trim() || id,
    description: raw.description?.trim() || undefined,
    contextWindow,
    maxTokens,
    input: ['text', 'image'],
  }
}

export class GeminiModelDiscovery implements ModelDiscoveryPort {
  private readonly fetchImpl: typeof fetch
  private readonly maxPages: number

  constructor(fetchImpl: typeof fetch = fetch, maxPages = 10) {
    this.fetchImpl = fetchImpl
    this.maxPages = maxPages
  }

  async discover(input: {
    baseURL: string
    apiKey: string
    filter: ModelFilterRule
  }): Promise<SyncedModelInfo[]> {
    const base = input.baseURL.replace(/\/+$/, '')
    const collected = new Map<string, SyncedModelInfo>()
    let pageToken: string | undefined

    for (let page = 0; page < this.maxPages; page += 1) {
      const url = new URL(`${base}/models`)
      url.searchParams.set('pageSize', '200')
      if (pageToken) url.searchParams.set('pageToken', pageToken)

      let resp: Response
      try {
        resp = await this.fetchImpl(url.toString(), {
          method: 'GET',
          headers: {
            accept: 'application/json',
            'x-goog-api-key': input.apiKey,
          },
          signal: AbortSignal.timeout(15000),
        })
      } catch (err) {
        throw new Error(`拉取 Gemini 模型列表失败: ${safeErrorMessage(err)}`)
      }

      if (!resp.ok) {
        throw new Error(`拉取 Gemini 模型列表失败: HTTP ${resp.status}（请确认 GEMINI_API_KEY 有效且网络可达）`)
      }

      let data: RawGeminiModelsResponse
      try {
        data = (await resp.json()) as RawGeminiModelsResponse
      } catch {
        throw new Error('Gemini 模型列表接口返回了非法 JSON')
      }

      for (const raw of data.models ?? []) {
        const id = normalizeGeminiModelId(raw.name ?? '')
        if (!id) continue
        const methods = Array.isArray(raw.supportedGenerationMethods) ? raw.supportedGenerationMethods : []
        if (!matchesModelFilter(id, methods, input.filter)) continue
        const normalized = toSyncedModel(raw)
        if (normalized && !collected.has(normalized.id)) {
          collected.set(normalized.id, normalized)
        }
      }

      pageToken = typeof data.nextPageToken === 'string' && data.nextPageToken.trim() !== ''
        ? data.nextPageToken.trim()
        : undefined
      if (!pageToken) break
    }

    return [...collected.values()].sort((a, b) => a.id.localeCompare(b.id))
  }
}
