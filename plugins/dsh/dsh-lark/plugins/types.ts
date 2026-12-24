/**
 * dsh-lark 领域模型与 dsh-agent-bot duck-type 契约。
 * 按 ISP（接口隔离）原则仅声明本插件使用的中枢能力，不 npm 依赖 @oddity/dsh-agent-bot。
 */

export const PROVIDER_ID = 'feishu'
export const PROVIDER_LABEL = '飞书 / Lark'

/** agent-bot 入站元数据（duck-type dsh-agent-bot/src/types.ts）。 */
export interface AgentAskMeta {
  traceId: string
  providerId: string
  sessionParts: Record<string, string>
  sender: string
}

export interface AgentAskRequest {
  agentId: string
  context: string
  meta: AgentAskMeta
}

export interface AgentOutboundMessage {
  kind: 'text' | 'markdown' | 'image' | 'link'
  text: string
  url: string
  atUserIds: string[]
  atAll: boolean
}

export interface AgentAskResponse {
  messages: AgentOutboundMessage[]
  pending: Promise<AgentOutboundMessage[]> | null
}

export interface AgentSummary {
  id: string
  name: string
  slug?: string
  description: string
  workspace: string
}

export interface AgentGroupMemberInfo {
  agentId: string
  name: string
  description: string
}

export interface AgentDeliverRequest {
  sessionParts: Record<string, string>
  messages: AgentOutboundMessage[]
}

export interface AgentChannelProviderRegistration {
  id: string
  label: string
  listGroupAgents?(sessionParts: Record<string, string>): AgentGroupMemberInfo[]
  conversationKey?(sessionParts: Record<string, string>): string
  deliver?(req: AgentDeliverRequest): Promise<void>
}

export interface AgentBotLike {
  listAgents(): AgentSummary[]
  getAgent?(id: string): AgentSummary | undefined
  getDefaultAgent?(): AgentSummary | undefined
  registerProvider(reg: AgentChannelProviderRegistration): () => void
  ask(req: AgentAskRequest): Promise<AgentAskResponse>
}

export type LarkDomain = 'feishu' | 'lark'
export type LarkAckMode = 'reaction' | 'text' | 'none'
export type LarkSenderIdMode = 'open_id' | 'union_id'

/** 单台飞书 / Lark 机器人配置。 */
export interface LarkBotConfig {
  id: string
  name: string
  enabled: boolean
  domain: LarkDomain
  appId: string
  appSecret: string
  agentId: string
  allowP2p: boolean
  requireMentionInGroup: boolean
  allowedChatIds: string[]
  ackMode: LarkAckMode
  senderIdMode: LarkSenderIdMode
}

/** 落盘配置根对象。 */
export interface LarkPluginConfig {
  version: 1
  bots: LarkBotConfig[]
}

/** 管理台返回的脱敏机器人视图（不含明文 appSecret）。 */
export interface MaskedLarkBotConfig extends Omit<LarkBotConfig, 'appSecret'> {
  hasSecret: boolean
  appSecretMasked: string
}

export type BotConnectionState = 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'failed'

export interface BotRuntimeStatus {
  botId: string
  appId: string
  state: BotConnectionState
  botOpenId: string
  botName: string
  reconnectAttempts: number
  lastError: string
  lastEventAt: number | null
}

/** 飞书 im.message.receive_v1 事件最小投影。 */
export interface LarkMention {
  key?: string
  id?: {
    open_id?: string
    union_id?: string
    user_id?: string
  }
  name?: string
}

export interface LarkRawMessageEvent {
  event_id?: string
  sender?: {
    sender_id?: {
      open_id?: string
      union_id?: string
      user_id?: string
    }
    sender_type?: string
  }
  message?: {
    message_id?: string
    chat_id?: string
    chat_type?: string
    message_type?: string
    content?: string
    mentions?: LarkMention[]
  }
}

export type LogLevel = 'info' | 'warn' | 'error'

export interface LogEntry {
  id: number
  ts: number
  level: LogLevel
  scope: string
  message: string
}
