/**
 * cordis.patch.yml 仓储（Repository 模式）：
 * 使用 yaml AST/文档接口无损合并 llm-pi-ai.config.providers.<providerId>，保留其它插件条目与其它 provider（如 xai）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { parse, stringify } from 'yaml'
import { atomicWriteFile } from '../security.ts'
import type { AgyPluginConfig, PiAiProviderProfileLike, SyncedModelInfo } from '../types.ts'

export interface CordisPatchWriterPort {
  upsertProvider(patchPath: string, providerId: string, profile: PiAiProviderProfileLike): boolean
}

export function buildProviderProfile(
  config: Pick<AgyPluginConfig, 'displayName' | 'api' | 'baseURL' | 'apiKeyEnv'>,
  models: readonly SyncedModelInfo[],
): PiAiProviderProfileLike {
  return {
    displayName: config.displayName,
    apiKeyEnv: config.apiKeyEnv,
    api: config.api,
    baseURL: config.baseURL,
    models: models.map((m) => ({
      id: m.id,
      name: m.name,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      input: [...m.input],
    })),
  }
}

export function renderProviderPatchYaml(providerId: string, profile: PiAiProviderProfileLike): string {
  const snippet = [
    {
      id: 'llm-pi-ai',
      name: '@deepseek-ai/dsh-llm-pi-ai',
      config: {
        providers: {
          [providerId]: profile,
        },
      },
    },
  ]
  return stringify(snippet, { lineWidth: 0 })
}

/**
 * 将 llm-pi-ai.config.providers[providerId] 无损合并进已有 cordis.patch.yml 内容。
 */
export function mergeCordisPatchYaml(content: string, providerId: string, profile: PiAiProviderProfileLike): string {
  let entries: unknown[] = []
  const trimmed = content.trim()
  if (trimmed !== '') {
    const parsed: unknown = parse(content)
    if (!Array.isArray(parsed)) {
      throw new Error('cordis.patch.yml 顶层必须是 YAML 数组')
    }
    entries = [...parsed]
  }

  let foundIdx = -1
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
      const id = (entry as { id?: unknown }).id
      if (id === 'llm-pi-ai') {
        foundIdx = i
        break
      }
    }
  }

  if (foundIdx >= 0) {
    const existing = { ...(entries[foundIdx] as Record<string, unknown>) }
    const existingConfig =
      typeof existing.config === 'object' && existing.config !== null && !Array.isArray(existing.config)
        ? { ...(existing.config as Record<string, unknown>) }
        : {}
    const existingProviders =
      typeof existingConfig.providers === 'object' && existingConfig.providers !== null && !Array.isArray(existingConfig.providers)
        ? { ...(existingConfig.providers as Record<string, unknown>) }
        : {}
    existingProviders[providerId] = profile
    existingConfig.providers = existingProviders
    if (typeof existing.name !== 'string' || existing.name === '') {
      existing.name = '@deepseek-ai/dsh-llm-pi-ai'
    }
    existing.config = existingConfig
    entries[foundIdx] = existing
  } else {
    entries.push({
      id: 'llm-pi-ai',
      name: '@deepseek-ai/dsh-llm-pi-ai',
      config: {
        providers: {
          [providerId]: profile,
        },
      },
    })
  }

  return stringify(entries, { lineWidth: 0 })
}

export class FileCordisPatchWriter implements CordisPatchWriterPort {
  upsertProvider(patchPath: string, providerId: string, profile: PiAiProviderProfileLike): boolean {
    const current = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
    const next = mergeCordisPatchYaml(current, providerId, profile)
    if (next === current && existsSync(patchPath)) return false
    atomicWriteFile(patchPath, next, 0o644)
    return true
  }
}
