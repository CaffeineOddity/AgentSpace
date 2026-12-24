/**
 * 传输层抽象接口（DIP 依赖倒置）：业务层与测试只依赖本接口，不直接耦合 @larksuiteoapi/node-sdk。
 */
import type { BotRuntimeStatus, LarkBotConfig, LarkRawMessageEvent } from '../types.ts'

export interface LarkMessageSenderPort {
  sendMessage(chatId: string, msgType: 'text' | 'interactive' | 'image', content: string): Promise<void>
  addReaction(messageId: string, emojiType: string): Promise<void>
  uploadImage(sourceUrl: string): Promise<string>
}

export interface LarkBotTransport extends LarkMessageSenderPort {
  readonly botId: string
  readonly appId: string
  start(onMessage: (event: LarkRawMessageEvent) => Promise<void>): Promise<void>
  stop(): Promise<void>
  getStatus(): BotRuntimeStatus
}

export interface LarkTransportFactory {
  create(bot: LarkBotConfig): LarkBotTransport
}
