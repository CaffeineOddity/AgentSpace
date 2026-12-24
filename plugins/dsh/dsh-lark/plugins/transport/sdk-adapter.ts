/**
 * 飞书官方 SDK 适配器（Adapter + Factory 模式）。
 * 封装 @larksuiteoapi/node-sdk 的 WSClient（出站长连接收事件）与 Client（Open API 发消息）。
 */
import { createReadStream, existsSync, type ReadStream } from 'node:fs'
import * as Lark from '@larksuiteoapi/node-sdk'
import type { LoggerPort } from '../logger.ts'
import type { BotConnectionState, BotRuntimeStatus, LarkBotConfig, LarkRawMessageEvent } from '../types.ts'
import type { LarkBotTransport, LarkTransportFactory } from './types.ts'

function resolveSdkDomain(domain: LarkBotConfig['domain']): Lark.Domain {
  return domain === 'lark' ? Lark.Domain.Lark : Lark.Domain.Feishu
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  try {
    return JSON.stringify(err)
  } catch {
    return String(err)
  }
}

export class LarkSdkBotClient implements LarkBotTransport {
  readonly botId: string
  readonly appId: string

  private readonly config: LarkBotConfig
  private readonly logger: LoggerPort
  private readonly apiClient: Lark.Client
  private wsClient: Lark.WSClient | null = null
  private state: BotConnectionState = 'stopped'
  private botOpenId = ''
  private botName = ''
  private lastError = ''
  private lastEventAt: number | null = null
  private stopped = true

  constructor(config: LarkBotConfig, logger: LoggerPort) {
    this.config = config
    this.botId = config.id
    this.appId = config.appId
    this.logger = logger
    this.apiClient = new Lark.Client({
      appId: config.appId,
      appSecret: config.appSecret,
      domain: resolveSdkDomain(config.domain),
      loggerLevel: Lark.LoggerLevel.warn,
    })
  }

  async start(onMessage: (event: LarkRawMessageEvent) => Promise<void>): Promise<void> {
    if (!this.stopped) return
    this.stopped = false
    this.state = 'connecting'
    this.lastError = ''

    // 异步拉取机器人自身 open_id（用于群聊精准识别 @自己），失败不阻断长连接启动
    void this.fetchBotInfo()

    const ws = new Lark.WSClient({
      appId: this.config.appId,
      appSecret: this.config.appSecret,
      domain: resolveSdkDomain(this.config.domain),
      autoReconnect: true,
      handshakeTimeoutMs: 15000,
      loggerLevel: Lark.LoggerLevel.warn,
      onReady: () => {
        if (this.stopped) return
        this.state = 'connected'
        this.lastError = ''
        this.logger.info('transport', `机器人「${this.config.name}」(${this.appId}) 长连接已就绪`)
      },
      onReconnecting: () => {
        if (this.stopped) return
        this.state = 'reconnecting'
        this.logger.warn('transport', `机器人「${this.config.name}」(${this.appId}) 长连接断开，正在重连`)
      },
      onReconnected: () => {
        if (this.stopped) return
        this.state = 'connected'
        this.lastError = ''
        this.logger.info('transport', `机器人「${this.config.name}」(${this.appId}) 长连接已恢复`)
      },
      onError: (err: Error) => {
        if (this.stopped) return
        this.state = 'failed'
        this.lastError = formatError(err)
        this.logger.error('transport', `机器人「${this.config.name}」(${this.appId}) 长连接失败: ${this.lastError}`)
      },
    })
    this.wsClient = ws

    const dispatcher = new Lark.EventDispatcher({}).register({
      'im.message.receive_v1': async (data: unknown) => {
        if (this.stopped) return
        this.lastEventAt = Date.now()
        try {
          await onMessage(data as LarkRawMessageEvent)
        } catch (err) {
          this.logger.error('inbound', `处理入站消息异常(${this.appId}): ${formatError(err)}`)
        }
      },
    })

    try {
      await ws.start({ eventDispatcher: dispatcher })
    } catch (err) {
      if (this.stopped) return
      this.state = 'failed'
      this.lastError = formatError(err)
      this.logger.error('transport', `启动长连接失败(${this.appId}): ${this.lastError}`)
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.state = 'stopped'
    const ws = this.wsClient
    this.wsClient = null
    if (ws) {
      try {
        ws.close({ force: true })
      } catch (err) {
        this.logger.warn('transport', `关闭长连接异常(${this.appId}): ${formatError(err)}`)
      }
    }
  }

  getStatus(): BotRuntimeStatus {
    let state = this.state
    let reconnectAttempts = 0
    if (this.wsClient && !this.stopped) {
      try {
        const snap = this.wsClient.getConnectionStatus()
        reconnectAttempts = snap.reconnectAttempts
        if (snap.state === 'connected') state = 'connected'
        else if (snap.state === 'reconnecting') state = 'reconnecting'
        else if (snap.state === 'failed') state = 'failed'
        else if (snap.state === 'connecting') state = 'connecting'
      } catch {
        // 保留回调维护的状态
      }
    }
    return {
      botId: this.botId,
      appId: this.appId,
      state,
      botOpenId: this.botOpenId,
      botName: this.botName || this.config.name,
      reconnectAttempts,
      lastError: this.lastError,
      lastEventAt: this.lastEventAt,
    }
  }

  async sendMessage(chatId: string, msgType: 'text' | 'interactive' | 'image', content: string): Promise<void> {
    const res = await this.apiClient.im.v1.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chatId,
        msg_type: msgType,
        content,
      },
    })
    if (res && typeof res.code === 'number' && res.code !== 0) {
      throw new Error(`飞书发送失败 code=${res.code} msg=${res.msg ?? ''}`)
    }
  }

  async addReaction(messageId: string, emojiType: string): Promise<void> {
    try {
      await this.apiClient.im.v1.messageReaction.create({
        path: { message_id: messageId },
        data: {
          reaction_type: {
            emoji_type: emojiType,
          },
        },
      })
    } catch (err) {
      // Reaction 属于非关键体验增强，失败记日志不中断主流程
      this.logger.warn('outbound', `添加表情回应失败(${messageId}): ${formatError(err)}`)
    }
  }

  async uploadImage(sourceUrl: string): Promise<string> {
    let imagePayload: Buffer | ReadStream
    if (sourceUrl.startsWith('http://') || sourceUrl.startsWith('https://')) {
      const resp = await fetch(sourceUrl)
      if (!resp.ok) throw new Error(`下载图片失败 HTTP ${resp.status}`)
      imagePayload = Buffer.from(await resp.arrayBuffer())
    } else {
      if (!existsSync(sourceUrl)) {
        throw new Error(`本地图片不存在: ${sourceUrl}`)
      }
      imagePayload = createReadStream(sourceUrl)
    }

    const res = await this.apiClient.im.v1.image.create({
      data: {
        image_type: 'message',
        image: imagePayload,
      },
    })
    const imageKey = (res as { image_key?: string; data?: { image_key?: string } } | undefined)?.image_key
      ?? (res as { data?: { image_key?: string } } | undefined)?.data?.image_key
    if (!imageKey) {
      throw new Error('飞书图片上传未返回 image_key')
    }
    return imageKey
  }

  private async fetchBotInfo(): Promise<void> {
    try {
      const res = await this.apiClient.request<{
        code?: number
        bot?: { open_id?: string; app_name?: string }
      }>({
        method: 'GET',
        url: '/open-apis/bot/v3/info',
      })
      if (res?.bot?.open_id) {
        this.botOpenId = res.bot.open_id
      }
      if (res?.bot?.app_name) {
        this.botName = res.bot.app_name
      }
      if (this.botOpenId) {
        this.logger.info('transport', `已识别机器人身份「${this.botName || this.config.name}」open_id=${this.botOpenId}`)
      }
    } catch (err) {
      this.logger.warn('transport', `拉取机器人身份失败(${this.appId})，群聊 @ 校验将退化为 mention 非空校验: ${formatError(err)}`)
    }
  }
}

export class LarkSdkTransportFactory implements LarkTransportFactory {
  private readonly logger: LoggerPort

  constructor(logger: LoggerPort) {
    this.logger = logger
  }

  create(bot: LarkBotConfig): LarkBotTransport {
    return new LarkSdkBotClient(bot, this.logger)
  }
}
