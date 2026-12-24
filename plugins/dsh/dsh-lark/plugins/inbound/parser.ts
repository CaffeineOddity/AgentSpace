/**
 * 入站消息解析与准入过滤管道（纯函数，无 IO 副作用）。
 */
import type { LarkBotConfig, LarkMention, LarkRawMessageEvent } from '../types.ts'

export interface ParsedInboundMessage {
  eventId: string
  messageId: string
  chatId: string
  chatType: 'p2p' | 'group'
  messageType: string
  sender: string
  senderOpenId: string
  text: string
  context: string
}

export type InboundDecision =
  | { kind: 'accept'; message: ParsedInboundMessage }
  | { kind: 'ignore'; reason: string }
  | { kind: 'unsupported'; chatId: string; messageId: string; messageType: string }

function extractPostText(parsed: Record<string, unknown>): string {
  const parts: string[] = []
  const body = (parsed.zh_cn ?? parsed.en_us ?? parsed) as Record<string, unknown>
  if (typeof body.title === 'string' && body.title.trim() !== '') {
    parts.push(body.title.trim())
  }
  const rows = body.content
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (!Array.isArray(row)) continue
      const lineParts: string[] = []
      for (const node of row) {
        if (typeof node !== 'object' || node === null) continue
        const item = node as Record<string, unknown>
        if (item.tag === 'text' && typeof item.text === 'string') {
          lineParts.push(item.text)
        } else if (item.tag === 'a' && typeof item.text === 'string') {
          lineParts.push(item.text)
        } else if (item.tag === 'at' && typeof item.user_name === 'string') {
          lineParts.push(`@${item.user_name}`)
        }
      }
      const line = lineParts.join('').trim()
      if (line !== '') parts.push(line)
    }
  }
  return parts.join('\n').trim()
}

export function extractRawText(messageType: string, content: string): { ok: true; text: string } | { ok: false } {
  if (messageType !== 'text' && messageType !== 'post') {
    return { ok: false }
  }
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>
    if (messageType === 'text') {
      const text = typeof parsed.text === 'string' ? parsed.text : ''
      return { ok: true, text }
    }
    return { ok: true, text: extractPostText(parsed) }
  } catch {
    return { ok: true, text: '' }
  }
}

export function stripMentions(text: string, mentions: readonly LarkMention[] | undefined): string {
  let cleaned = text
  if (mentions) {
    for (const m of mentions) {
      if (m.key) {
        cleaned = cleaned.split(m.key).join('')
      }
    }
  }
  return cleaned.replace(/@_user_\d+/g, '').replace(/\s+/g, ' ').trim()
}

export function isBotMentioned(mentions: readonly LarkMention[] | undefined, botOpenId: string): boolean {
  if (!mentions || mentions.length === 0) return false
  if (botOpenId.trim() === '') {
    // 尚未拿到 botOpenId 时的兜底：仅在存在显式 mention 时放行
    return mentions.length > 0
  }
  return mentions.some((m) => m.id?.open_id === botOpenId)
}

export function resolveSenderId(
  event: LarkRawMessageEvent,
  mode: LarkBotConfig['senderIdMode'],
): { sender: string; senderOpenId: string } {
  const sid = event.sender?.sender_id
  const openId = sid?.open_id?.trim() ?? ''
  const unionId = sid?.union_id?.trim() ?? ''
  const userId = sid?.user_id?.trim() ?? ''
  const sender = mode === 'union_id' ? (unionId || openId || userId) : (openId || unionId || userId)
  return { sender, senderOpenId: openId }
}

/**
 * 评估一条飞书入站消息：过滤机器人自发消息、校验单聊/群聊准入与 @ 条件、提取 agent-bot context。
 */
export function evaluateInboundEvent(
  event: LarkRawMessageEvent,
  bot: LarkBotConfig,
  botOpenId: string,
): InboundDecision {
  const senderType = event.sender?.sender_type ?? ''
  if (senderType !== 'user') {
    return { kind: 'ignore', reason: `ignore sender_type=${senderType || 'unknown'}` }
  }

  const msg = event.message
  const chatId = msg?.chat_id?.trim() ?? ''
  const messageId = msg?.message_id?.trim() ?? ''
  const chatTypeRaw = msg?.chat_type?.trim() ?? ''
  const messageType = msg?.message_type?.trim() ?? ''
  if (chatId === '' || messageId === '') {
    return { kind: 'ignore', reason: 'missing chat_id or message_id' }
  }

  if (chatTypeRaw !== 'p2p' && chatTypeRaw !== 'group') {
    return { kind: 'ignore', reason: `unsupported chat_type=${chatTypeRaw}` }
  }

  if (chatTypeRaw === 'p2p' && !bot.allowP2p) {
    return { kind: 'ignore', reason: 'p2p disabled' }
  }

  if (chatTypeRaw === 'group') {
    if (bot.allowedChatIds.length > 0 && !bot.allowedChatIds.includes(chatId)) {
      return { kind: 'ignore', reason: `chat ${chatId} not in allowlist` }
    }
    if (bot.requireMentionInGroup && !isBotMentioned(msg?.mentions, botOpenId)) {
      return { kind: 'ignore', reason: 'group message did not mention self' }
    }
  }

  const extracted = extractRawText(messageType, msg?.content ?? '')
  if (!extracted.ok) {
    return { kind: 'unsupported', chatId, messageId, messageType }
  }

  const text = stripMentions(extracted.text, msg?.mentions)
  if (text === '') {
    return { kind: 'ignore', reason: 'empty text after stripping mentions' }
  }

  const { sender, senderOpenId } = resolveSenderId(event, bot.senderIdMode)
  if (sender === '') {
    return { kind: 'ignore', reason: 'missing sender id' }
  }

  return {
    kind: 'accept',
    message: {
      eventId: event.event_id?.trim() ?? '',
      messageId,
      chatId,
      chatType: chatTypeRaw,
      messageType,
      sender,
      senderOpenId,
      text,
      context: `用户[${sender}]: ${text}`,
    },
  }
}
