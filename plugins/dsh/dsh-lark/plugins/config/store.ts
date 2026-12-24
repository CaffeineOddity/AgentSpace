/**
 * 配置仓储（Repository 模式）：负责 ~/.dsh/storages/lark/config.json 的校验、原子落盘与脱敏投影。
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type {
  LarkAckMode,
  LarkBotConfig,
  LarkDomain,
  LarkPluginConfig,
  LarkSenderIdMode,
  MaskedLarkBotConfig,
} from '../types.ts'

export interface BotUpsertInput {
  id?: string
  name?: string
  enabled?: boolean
  domain?: LarkDomain
  appId: string
  /** 编辑时留空表示沿用旧密钥；新建时必填。 */
  appSecret?: string
  agentId?: string
  allowP2p?: boolean
  requireMentionInGroup?: boolean
  allowedChatIds?: string[]
  ackMode?: LarkAckMode
  senderIdMode?: LarkSenderIdMode
}

export interface ConfigStorePort {
  configPath(): string
  load(): LarkPluginConfig
  listBots(): LarkBotConfig[]
  listMaskedBots(): MaskedLarkBotConfig[]
  getBotById(id: string): LarkBotConfig | undefined
  getBotByAppId(appId: string): LarkBotConfig | undefined
  upsertBot(input: BotUpsertInput): LarkBotConfig
  deleteBot(id: string): boolean
}

export function defaultConfigDir(): string {
  const override = process.env.DSH_LARK_CONFIG_DIR?.trim()
  if (override) return override
  return join(homedir(), '.dsh', 'storages', 'lark')
}

export function maskSecret(secret: string): string {
  const trimmed = secret.trim()
  if (trimmed === '') return ''
  if (trimmed.length <= 6) return '******'
  return `${trimmed.slice(0, 3)}***${trimmed.slice(-3)}`
}

export function toMaskedBot(bot: LarkBotConfig): MaskedLarkBotConfig {
  const { appSecret, ...rest } = bot
  return {
    ...rest,
    hasSecret: appSecret.trim() !== '',
    appSecretMasked: maskSecret(appSecret),
  }
}

function normalizeChatIds(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function normalizeDomain(value: unknown): LarkDomain {
  return value === 'lark' ? 'lark' : 'feishu'
}

function normalizeAckMode(value: unknown): LarkAckMode {
  if (value === 'text' || value === 'none' || value === 'reaction') return value
  return 'reaction'
}

function normalizeSenderIdMode(value: unknown): LarkSenderIdMode {
  return value === 'union_id' ? 'union_id' : 'open_id'
}

function normalizeBot(raw: unknown): LarkBotConfig | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const appId = typeof r.appId === 'string' ? r.appId.trim() : ''
  if (appId === '') return null
  const id = typeof r.id === 'string' && r.id.trim() !== '' ? r.id.trim() : randomUUID()
  const name = typeof r.name === 'string' && r.name.trim() !== '' ? r.name.trim() : appId
  return {
    id,
    name,
    enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
    domain: normalizeDomain(r.domain),
    appId,
    appSecret: typeof r.appSecret === 'string' ? r.appSecret.trim() : '',
    agentId: typeof r.agentId === 'string' ? r.agentId.trim() : '',
    allowP2p: typeof r.allowP2p === 'boolean' ? r.allowP2p : true,
    requireMentionInGroup: typeof r.requireMentionInGroup === 'boolean' ? r.requireMentionInGroup : true,
    allowedChatIds: normalizeChatIds(r.allowedChatIds),
    ackMode: normalizeAckMode(r.ackMode),
    senderIdMode: normalizeSenderIdMode(r.senderIdMode),
  }
}

function emptyConfig(): LarkPluginConfig {
  return { version: 1, bots: [] }
}

export class FileLarkConfigStore implements ConfigStorePort {
  private readonly filePath: string

  constructor(configDir = defaultConfigDir()) {
    this.filePath = join(configDir, 'config.json')
  }

  configPath(): string {
    return this.filePath
  }

  load(): LarkPluginConfig {
    if (!existsSync(this.filePath)) return emptyConfig()
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as { bots?: unknown[] }
      const bots: LarkBotConfig[] = []
      if (Array.isArray(parsed?.bots)) {
        for (const item of parsed.bots) {
          const normalized = normalizeBot(item)
          if (normalized) bots.push(normalized)
        }
      }
      return { version: 1, bots }
    } catch {
      return emptyConfig()
    }
  }

  listBots(): LarkBotConfig[] {
    return this.load().bots
  }

  listMaskedBots(): MaskedLarkBotConfig[] {
    return this.listBots().map(toMaskedBot)
  }

  getBotById(id: string): LarkBotConfig | undefined {
    return this.listBots().find((b) => b.id === id)
  }

  getBotByAppId(appId: string): LarkBotConfig | undefined {
    return this.listBots().find((b) => b.appId === appId)
  }

  upsertBot(input: BotUpsertInput): LarkBotConfig {
    const appId = typeof input.appId === 'string' ? input.appId.trim() : ''
    if (appId === '') {
      throw new Error('App ID 不能为空')
    }

    const current = this.load()
    const targetId = input.id?.trim() ?? ''
    const existingIndex = targetId ? current.bots.findIndex((b) => b.id === targetId) : -1
    const existing = existingIndex >= 0 ? current.bots[existingIndex] : undefined

    const duplicateApp = current.bots.find((b) => b.appId === appId && b.id !== existing?.id)
    if (duplicateApp) {
      throw new Error(`App ID ${appId} 已被机器人「${duplicateApp.name}」使用`)
    }

    const nextSecret = (input.appSecret ?? '').trim() || existing?.appSecret || ''
    if (nextSecret === '') {
      throw new Error('App Secret 不能为空')
    }

    const nextBot: LarkBotConfig = {
      id: existing?.id ?? (targetId || randomUUID()),
      name: (input.name ?? '').trim() || existing?.name || appId,
      enabled: input.enabled ?? existing?.enabled ?? true,
      domain: input.domain ? normalizeDomain(input.domain) : (existing?.domain ?? 'feishu'),
      appId,
      appSecret: nextSecret,
      agentId: input.agentId !== undefined ? input.agentId.trim() : (existing?.agentId ?? ''),
      allowP2p: input.allowP2p ?? existing?.allowP2p ?? true,
      requireMentionInGroup: input.requireMentionInGroup ?? existing?.requireMentionInGroup ?? true,
      allowedChatIds: input.allowedChatIds !== undefined ? normalizeChatIds(input.allowedChatIds) : (existing?.allowedChatIds ?? []),
      ackMode: input.ackMode ? normalizeAckMode(input.ackMode) : (existing?.ackMode ?? 'reaction'),
      senderIdMode: input.senderIdMode ? normalizeSenderIdMode(input.senderIdMode) : (existing?.senderIdMode ?? 'open_id'),
    }

    const nextBots = [...current.bots]
    if (existingIndex >= 0) nextBots[existingIndex] = nextBot
    else nextBots.push(nextBot)

    this.save({ version: 1, bots: nextBots })
    return nextBot
  }

  deleteBot(id: string): boolean {
    const current = this.load()
    const nextBots = current.bots.filter((b) => b.id !== id)
    if (nextBots.length === current.bots.length) return false
    this.save({ version: 1, bots: nextBots })
    return true
  }

  private save(config: LarkPluginConfig): void {
    const dir = dirname(this.filePath)
    mkdirSync(dir, { recursive: true })
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
    renameSync(tmp, this.filePath)
  }
}
