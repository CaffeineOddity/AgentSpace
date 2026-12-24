/**
 * 多机器人运行时管理器（SRP：管理多台 LarkBotTransport 的启停、配置热同步、重连与状态投影）。
 */
import type { ConfigStorePort } from '../config/store.ts'
import type { LoggerPort } from '../logger.ts'
import type { BotRuntimeStatus, LarkBotConfig, LarkRawMessageEvent } from '../types.ts'
import type { LarkBotTransport, LarkTransportFactory } from './types.ts'

export type InboundEventHandler = (bot: LarkBotConfig, event: LarkRawMessageEvent, botOpenId: string) => Promise<void>

interface ActiveEntry {
  fingerprint: string
  transport: LarkBotTransport
}

function connectionFingerprint(bot: LarkBotConfig): string {
  return JSON.stringify([bot.enabled, bot.domain, bot.appId, bot.appSecret])
}

export class BotRuntimeManager {
  private readonly store: ConfigStorePort
  private readonly factory: LarkTransportFactory
  private readonly logger: LoggerPort
  private readonly onInbound: InboundEventHandler
  private readonly active = new Map<string, ActiveEntry>()

  constructor(
    store: ConfigStorePort,
    factory: LarkTransportFactory,
    logger: LoggerPort,
    onInbound: InboundEventHandler,
  ) {
    this.store = store
    this.factory = factory
    this.logger = logger
    this.onInbound = onInbound
  }

  /** 将当前活跃连接与配置文件对齐（增、删、启停、凭据变更自动重建）。 */
  async syncFromStore(): Promise<void> {
    const bots = this.store.listBots()
    const desiredIds = new Set(bots.map((b) => b.id))

    // 1. 停止已删除或已禁用的机器人
    for (const [id, entry] of [...this.active.entries()]) {
      const next = bots.find((b) => b.id === id)
      if (!desiredIds.has(id) || !next || !next.enabled) {
        this.active.delete(id)
        await entry.transport.stop()
        this.logger.info('runtime', `已停止机器人连接 id=${id} appId=${entry.transport.appId}`)
      }
    }

    // 2. 启动新增或凭据变更的机器人
    for (const bot of bots) {
      if (!bot.enabled) continue
      const fp = connectionFingerprint(bot)
      const current = this.active.get(bot.id)
      if (current && current.fingerprint === fp) continue
      if (current) {
        this.active.delete(bot.id)
        await current.transport.stop()
      }
      await this.startBot(bot, fp)
    }
  }

  async reconnect(botId: string): Promise<boolean> {
    const bot = this.store.getBotById(botId)
    if (!bot) return false
    const existing = this.active.get(botId)
    if (existing) {
      this.active.delete(botId)
      await existing.transport.stop()
    }
    if (!bot.enabled) return true
    await this.startBot(bot, connectionFingerprint(bot))
    return true
  }

  async stopAll(): Promise<void> {
    const entries = [...this.active.values()]
    this.active.clear()
    await Promise.allSettled(entries.map((e) => e.transport.stop()))
  }

  getTransportByAppId(appId: string): LarkBotTransport | undefined {
    for (const entry of this.active.values()) {
      if (entry.transport.appId === appId) return entry.transport
    }
    return undefined
  }

  getStatus(botId: string): BotRuntimeStatus {
    const active = this.active.get(botId)
    if (active) return active.transport.getStatus()
    const bot = this.store.getBotById(botId)
    return {
      botId,
      appId: bot?.appId ?? '',
      state: 'stopped',
      botOpenId: '',
      botName: bot?.name ?? '',
      reconnectAttempts: 0,
      lastError: '',
      lastEventAt: null,
    }
  }

  listStatuses(): BotRuntimeStatus[] {
    return this.store.listBots().map((bot) => this.getStatus(bot.id))
  }

  private async startBot(bot: LarkBotConfig, fingerprint: string): Promise<void> {
    const transport = this.factory.create(bot)
    this.active.set(bot.id, { fingerprint, transport })
    this.logger.info('runtime', `启动机器人「${bot.name}」(${bot.appId}, domain=${bot.domain})`)
    await transport.start(async (event) => {
      // 每次入站按最新配置读取 agentId / allowlist / ackMode，使编辑这些字段无需重连长连接
      const latest = this.store.getBotById(bot.id)
      if (!latest || !latest.enabled) return
      const status = transport.getStatus()
      await this.onInbound(latest, event, status.botOpenId)
    })
  }
}
