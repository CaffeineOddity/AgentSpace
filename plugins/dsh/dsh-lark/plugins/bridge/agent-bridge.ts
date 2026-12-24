/**
 * Lark ↔ agent-bot 桥接门面（Facade 模式 + LoD 迪米特法则）。
 * 统一处理入站事件派发、异步 deliver 投递、listGroupAgents 投影、conversationKey 隔离与异常降级。
 */
import { randomUUID } from 'node:crypto'
import type { ConfigStorePort } from '../config/store.ts'
import { EventDeduplicator } from '../inbound/dedup.ts'
import { evaluateInboundEvent } from '../inbound/parser.ts'
import type { LoggerPort } from '../logger.ts'
import { OutboundMessageRenderer, type LarkOutboundInstruction } from '../outbound/renderer.ts'
import type { LarkMessageSenderPort } from '../transport/types.ts'
import {
  PROVIDER_ID,
  PROVIDER_LABEL,
  type AgentBotLike,
  type AgentChannelProviderRegistration,
  type AgentDeliverRequest,
  type AgentGroupMemberInfo,
  type AgentOutboundMessage,
  type LarkBotConfig,
  type LarkRawMessageEvent,
} from '../types.ts'

export interface BridgeDeps {
  store: ConfigStorePort
  logger: LoggerPort
  getAgentBot: () => AgentBotLike | undefined
  getSenderByAppId: (appId: string) => LarkMessageSenderPort | undefined
  renderer?: OutboundMessageRenderer
  dedup?: EventDeduplicator
}

export const FALLBACK_TEXT = {
  hubUnavailable: '智能体中枢不可用，请联系管理员。',
  agentUnbound: '当前机器人尚未绑定智能体，请前往 DSH 管理台（/lark）完成绑定。',
  unsupportedMessage: '暂仅支持文本与富文本消息，其它类型消息请以文字描述。',
  emptyReply: '本轮没有生成内容。',
  askFailed: '处理失败，请稍后重试。',
  askTimeout: '处理超时，请稍后重试。',
} as const

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class LarkAgentBridge {
  private readonly store: ConfigStorePort
  private readonly logger: LoggerPort
  private readonly getAgentBot: () => AgentBotLike | undefined
  private readonly getSenderByAppId: (appId: string) => LarkMessageSenderPort | undefined
  private readonly renderer: OutboundMessageRenderer
  private readonly dedup: EventDeduplicator

  constructor(deps: BridgeDeps) {
    this.store = deps.store
    this.logger = deps.logger
    this.getAgentBot = deps.getAgentBot
    this.getSenderByAppId = deps.getSenderByAppId
    this.renderer = deps.renderer ?? new OutboundMessageRenderer()
    this.dedup = deps.dedup ?? new EventDeduplicator()
  }

  /** 生成向 agent-bot registerProvider 提交的契约对象。 */
  createProviderRegistration(): AgentChannelProviderRegistration {
    return {
      id: PROVIDER_ID,
      label: PROVIDER_LABEL,
      conversationKey: (sessionParts) => this.conversationKey(sessionParts),
      listGroupAgents: (sessionParts) => this.listGroupAgents(sessionParts),
      deliver: (req) => this.deliver(req),
    }
  }

  /** 同群（chat_id）共享一块任务板，不带 app_id。 */
  conversationKey(sessionParts: Record<string, string>): string {
    return (sessionParts.chat_id ?? '').trim()
  }

  /** 扫描本插件配置，投影该群内已启用且绑定 agentId 的成员列表。 */
  listGroupAgents(sessionParts: Record<string, string>): AgentGroupMemberInfo[] {
    const chatId = (sessionParts.chat_id ?? '').trim()
    if (chatId === '') return []
    const agentBot = this.getAgentBot()
    const agentMap = new Map((agentBot?.listAgents() ?? []).map((a) => [a.id, a]))

    const seenAgents = new Set<string>()
    const out: AgentGroupMemberInfo[] = []
    for (const bot of this.store.listBots()) {
      if (!bot.enabled || bot.agentId === '') continue
      if (bot.allowedChatIds.length > 0 && !bot.allowedChatIds.includes(chatId)) continue
      if (seenAgents.has(bot.agentId)) continue
      seenAgents.add(bot.agentId)
      const summary = agentMap.get(bot.agentId)
      out.push({
        agentId: bot.agentId,
        name: summary?.name || bot.name,
        description: summary?.description || '',
      })
    }
    return out
  }

  /** 接收来自 agent-bot 的异步投递（直答推回、协作收口、问卷、审批提醒）。 */
  async deliver(req: AgentDeliverRequest): Promise<void> {
    const appId = (req.sessionParts.app_id ?? '').trim()
    const chatId = (req.sessionParts.chat_id ?? '').trim()
    if (appId === '' || chatId === '') {
      throw new Error(`dsh-lark deliver 缺少路由坐标: app_id=${appId} chat_id=${chatId}`)
    }
    const sender = this.getSenderByAppId(appId)
    if (!sender) {
      throw new Error(`dsh-lark deliver 找不到活跃机器人连接: app_id=${appId}`)
    }
    await this.sendOutboundMessages(sender, chatId, req.messages)
    this.logger.info('deliver', `已异步投递 ${req.messages.length} 条消息到 chat=${chatId} (app=${appId})`)
  }

  /** 处理一条飞书入站消息事件。 */
  async handleInbound(bot: LarkBotConfig, event: LarkRawMessageEvent, botOpenId: string): Promise<void> {
    const dedupOk = this.dedup.markIfNew([event.event_id, event.message?.message_id])
    if (!dedupOk) {
      this.logger.info('inbound', `忽略重复事件 message_id=${event.message?.message_id ?? ''}`)
      return
    }

    const decision = evaluateInboundEvent(event, bot, botOpenId)
    if (decision.kind === 'ignore') return

    const senderClient = this.getSenderByAppId(bot.appId)
    if (!senderClient) {
      this.logger.warn('inbound', `找不到发送客户端 appId=${bot.appId}`)
      return
    }

    if (decision.kind === 'unsupported') {
      await this.safeSendText(senderClient, decision.chatId, FALLBACK_TEXT.unsupportedMessage)
      return
    }

    const msg = decision.message
    const traceId = randomUUID()
    this.logger.info(
      'inbound',
      `[${traceId}] 收到 ${msg.chatType} 消息 app=${bot.appId} chat=${msg.chatId} sender=${msg.sender} len=${msg.text.length}`,
    )

    if (bot.ackMode === 'reaction') {
      await senderClient.addReaction(msg.messageId, 'OnIt')
    }

    const agentBot = this.getAgentBot()
    const targetAgentId = bot.agentId.trim() || agentBot?.getDefaultAgent?.()?.id || ''
    if (targetAgentId === '') {
      await this.safeSendText(senderClient, msg.chatId, FALLBACK_TEXT.agentUnbound)
      return
    }

    if (!agentBot) {
      this.logger.error('bridge', `[${traceId}] agentBot 中枢不可用`)
      await this.safeSendText(senderClient, msg.chatId, FALLBACK_TEXT.hubUnavailable)
      return
    }

    try {
      const response = await agentBot.ask({
        agentId: targetAgentId,
        context: msg.context,
        meta: {
          traceId,
          providerId: PROVIDER_ID,
          sessionParts: {
            app_id: bot.appId,
            chat_id: msg.chatId,
          },
          sender: msg.sender,
        },
      })

      // 注册了 deliver 后，agent-bot 立即返回回执消息且 pending=null；
      // ackMode=reaction/none 时不重复发出文字回执，仅在 ackMode=text 或同步模式（pending!=null / 非回执）时发送。
      const isAsyncAck = response.pending === null
        && response.messages.length === 1
        && response.messages[0]?.kind === 'text'
        && response.messages[0].text.startsWith('已接，正在处理')

      if (response.messages.length > 0) {
        if (!isAsyncAck || bot.ackMode === 'text') {
          await this.sendOutboundMessages(senderClient, msg.chatId, response.messages)
        }
      } else if (response.pending === null) {
        await this.safeSendText(senderClient, msg.chatId, FALLBACK_TEXT.emptyReply)
      }

      if (response.pending !== null) {
        try {
          const rest = await response.pending
          if (rest.length > 0) {
            await this.sendOutboundMessages(senderClient, msg.chatId, rest)
          } else {
            await this.safeSendText(senderClient, msg.chatId, FALLBACK_TEXT.emptyReply)
          }
        } catch (pendingErr) {
          this.logger.error('bridge', `[${traceId}] pending 超时或失败: ${errMsg(pendingErr)}`)
          await this.safeSendText(senderClient, msg.chatId, FALLBACK_TEXT.askTimeout)
        }
      }
    } catch (err) {
      this.logger.error('bridge', `[${traceId}] ask 调用失败: ${errMsg(err)}`)
      await this.safeSendText(senderClient, msg.chatId, FALLBACK_TEXT.askFailed)
    }
  }

  private async sendOutboundMessages(
    sender: LarkMessageSenderPort,
    chatId: string,
    messages: readonly AgentOutboundMessage[],
  ): Promise<void> {
    for (const msg of messages) {
      const instructions = this.renderer.render(msg)
      for (const inst of instructions) {
        await this.executeInstruction(sender, chatId, inst)
      }
    }
  }

  private async executeInstruction(
    sender: LarkMessageSenderPort,
    chatId: string,
    inst: LarkOutboundInstruction,
  ): Promise<void> {
    if (inst.kind === 'message') {
      await sender.sendMessage(chatId, inst.msgType, inst.content)
      return
    }
    try {
      const imageKey = await sender.uploadImage(inst.sourceUrl)
      await sender.sendMessage(chatId, 'image', JSON.stringify({ image_key: imageKey }))
    } catch (err) {
      this.logger.warn('outbound', `图片发送失败(${inst.sourceUrl})，降级为文本链接: ${errMsg(err)}`)
      const fallback = inst.fallbackCaption ? `${inst.fallbackCaption}\n${inst.sourceUrl}` : inst.sourceUrl
      await this.safeSendText(sender, chatId, fallback)
    }
  }

  private async safeSendText(sender: LarkMessageSenderPort, chatId: string, text: string): Promise<void> {
    try {
      const inst = this.renderer.renderPlainText(text)
      if (inst.kind === 'message') {
        await sender.sendMessage(chatId, inst.msgType, inst.content)
      }
    } catch (err) {
      this.logger.error('outbound', `回发消息失败 chat=${chatId}: ${errMsg(err)}`)
    }
  }
}
