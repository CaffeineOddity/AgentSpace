/**
 * API Key 责任链解析器（Chain of Responsibility 模式）。
 * 仅从官方合规来源按优先级解析：显式传入 → 插件配置 → 进程环境变量 → 用户指定 .env 文件。
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import type { AgyPluginConfig, ResolvedApiKey } from '../types.ts'

export interface KeyResolveContext {
  config: AgyPluginConfig
  explicitApiKey?: string
  env?: NodeJS.ProcessEnv
}

export interface ApiKeyResolverHandler {
  resolve(ctx: KeyResolveContext): ResolvedApiKey | null
}

function expandHome(filePath: string): string {
  if (filePath === '~') return homedir()
  if (filePath.startsWith('~/')) return `${homedir()}/${filePath.slice(2)}`
  return filePath
}

export function parseDotEnv(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const cleaned = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed
    const eq = cleaned.indexOf('=')
    if (eq <= 0) continue
    const key = cleaned.slice(0, eq).trim()
    let val = cleaned.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (key !== '' && val !== '') out[key] = val
  }
  return out
}

class ExplicitKeyHandler implements ApiKeyResolverHandler {
  resolve(ctx: KeyResolveContext): ResolvedApiKey | null {
    const key = ctx.explicitApiKey?.trim() ?? ''
    if (key === '') return null
    return { key, source: 'explicit', detail: '本次传入参数' }
  }
}

class SavedConfigKeyHandler implements ApiKeyResolverHandler {
  resolve(ctx: KeyResolveContext): ResolvedApiKey | null {
    const key = ctx.config.apiKey.trim()
    if (key === '') return null
    return { key, source: 'config', detail: 'dsh-agy 配置文件' }
  }
}

class ProcessEnvKeyHandler implements ApiKeyResolverHandler {
  resolve(ctx: KeyResolveContext): ResolvedApiKey | null {
    const env = ctx.env ?? process.env
    const candidates = Array.from(new Set([ctx.config.apiKeyEnv, 'GEMINI_API_KEY', 'GOOGLE_API_KEY']))
    for (const name of candidates) {
      const val = env[name]?.trim()
      if (val) {
        return { key: val, source: 'env', detail: `env:${name}` }
      }
    }
    return null
  }
}

class DotEnvFileKeyHandler implements ApiKeyResolverHandler {
  resolve(ctx: KeyResolveContext): ResolvedApiKey | null {
    const rawPath = ctx.config.envFilePath.trim()
    if (rawPath === '') return null
    const filePath = expandHome(rawPath)
    if (!existsSync(filePath)) return null
    const parsed = parseDotEnv(readFileSync(filePath, 'utf8'))
    const candidates = Array.from(new Set([ctx.config.apiKeyEnv, 'GEMINI_API_KEY', 'GOOGLE_API_KEY']))
    for (const name of candidates) {
      const val = parsed[name]?.trim()
      if (val) {
        return { key: val, source: 'env-file', detail: `${rawPath} (${name})` }
      }
    }
    return null
  }
}

export class ApiKeyResolverChain {
  private readonly handlers: readonly ApiKeyResolverHandler[]

  constructor(handlers?: readonly ApiKeyResolverHandler[]) {
    this.handlers = handlers ?? [
      new ExplicitKeyHandler(),
      new SavedConfigKeyHandler(),
      new ProcessEnvKeyHandler(),
      new DotEnvFileKeyHandler(),
    ]
  }

  resolve(ctx: KeyResolveContext): ResolvedApiKey | null {
    for (const handler of this.handlers) {
      const found = handler.resolve(ctx)
      if (found) return found
    }
    return null
  }
}
