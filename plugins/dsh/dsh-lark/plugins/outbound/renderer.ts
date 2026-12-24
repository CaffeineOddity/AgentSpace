/**
 * 出站消息渲染器（Strategy 模式 + OCP 开闭原则）。
 * 按 AgentOutboundMessage.kind 分派具体渲染策略，自动处理 @ 成员与超长文本分片。
 */
import type { AgentOutboundMessage } from '../types.ts'

export type LarkOutboundInstruction =
  | { kind: 'message'; msgType: 'text' | 'interactive'; content: string }
  | { kind: 'image'; sourceUrl: string; fallbackCaption?: string }

export interface OutboundRenderStrategy {
  render(message: AgentOutboundMessage): LarkOutboundInstruction[]
}

const MAX_CARD_MARKDOWN_CHARS = 12000
const MAX_TEXT_CHARS = 3500

export function splitSafeChunks(text: string, maxChars: number): string[] {
  const normalized = text.trim()
  if (normalized === '') return []
  if (normalized.length <= maxChars) return [normalized]

  const chunks: string[] = []
  let rest = normalized
  while (rest.length > maxChars) {
    let splitAt = rest.lastIndexOf('\n\n', maxChars)
    if (splitAt < Math.floor(maxChars * 0.4)) {
      splitAt = rest.lastIndexOf('\n', maxChars)
    }
    if (splitAt < Math.floor(maxChars * 0.4)) {
      splitAt = maxChars
    }
    chunks.push(rest.slice(0, splitAt).trimEnd())
    rest = rest.slice(splitAt).trimStart()
  }
  if (rest !== '') chunks.push(rest)
  return chunks
}

function cardAtPrefix(atAll: boolean, atUserIds: readonly string[]): string {
  if (atAll) return '<at id=all></at>\n'
  const valid = atUserIds.map((u) => u.trim()).filter((u) => u !== '')
  if (valid.length === 0) return ''
  return `${valid.map((id) => `<at id=${id}></at>`).join(' ')}\n`
}

function textAtPrefix(atAll: boolean, atUserIds: readonly string[]): string {
  if (atAll) return '<at user_id="all">所有人</at> '
  const valid = atUserIds.map((u) => u.trim()).filter((u) => u !== '')
  if (valid.length === 0) return ''
  return `${valid.map((id) => `<at user_id="${id}"></at>`).join(' ')} `
}

function buildInteractiveMarkdownCard(markdown: string): string {
  return JSON.stringify({
    schema: '2.0',
    config: {
      wide_screen_mode: true,
    },
    body: {
      elements: [
        {
          tag: 'markdown',
          content: markdown,
        },
      ],
    },
  })
}

class MarkdownRenderStrategy implements OutboundRenderStrategy {
  render(message: AgentOutboundMessage): LarkOutboundInstruction[] {
    const body = message.text.trim()
    if (body === '') return []
    const prefix = cardAtPrefix(message.atAll, message.atUserIds)
    const chunks = splitSafeChunks(body, MAX_CARD_MARKDOWN_CHARS)
    return chunks.map((chunk, idx) => ({
      kind: 'message',
      msgType: 'interactive',
      content: buildInteractiveMarkdownCard(idx === 0 ? `${prefix}${chunk}` : chunk),
    }))
  }
}

class TextRenderStrategy implements OutboundRenderStrategy {
  render(message: AgentOutboundMessage): LarkOutboundInstruction[] {
    const body = message.text.trim()
    if (body === '') return []
    const prefix = textAtPrefix(message.atAll, message.atUserIds)
    const chunks = splitSafeChunks(body, MAX_TEXT_CHARS)
    return chunks.map((chunk, idx) => ({
      kind: 'message',
      msgType: 'text',
      content: JSON.stringify({ text: idx === 0 ? `${prefix}${chunk}` : chunk }),
    }))
  }
}

class LinkRenderStrategy implements OutboundRenderStrategy {
  render(message: AgentOutboundMessage): LarkOutboundInstruction[] {
    const href = message.url.trim()
    const label = message.text.trim() || href
    if (href === '' && label === '') return []
    const prefix = cardAtPrefix(message.atAll, message.atUserIds)
    const md = href ? `${prefix}[${label}](${href})` : `${prefix}${label}`
    return [
      {
        kind: 'message',
        msgType: 'interactive',
        content: buildInteractiveMarkdownCard(md),
      },
    ]
  }
}

class ImageRenderStrategy implements OutboundRenderStrategy {
  render(message: AgentOutboundMessage): LarkOutboundInstruction[] {
    const url = message.url.trim()
    if (url === '') return []
    return [{ kind: 'image', sourceUrl: url, fallbackCaption: message.text.trim() || undefined }]
  }
}

export class OutboundMessageRenderer {
  private readonly strategies: ReadonlyMap<AgentOutboundMessage['kind'], OutboundRenderStrategy>

  constructor(customStrategies?: Partial<Record<AgentOutboundMessage['kind'], OutboundRenderStrategy>>) {
    const map = new Map<AgentOutboundMessage['kind'], OutboundRenderStrategy>([
      ['markdown', new MarkdownRenderStrategy()],
      ['text', new TextRenderStrategy()],
      ['link', new LinkRenderStrategy()],
      ['image', new ImageRenderStrategy()],
    ])
    if (customStrategies) {
      for (const [kind, strategy] of Object.entries(customStrategies)) {
        if (strategy) map.set(kind as AgentOutboundMessage['kind'], strategy)
      }
    }
    this.strategies = map
  }

  render(message: AgentOutboundMessage): LarkOutboundInstruction[] {
    const strategy = this.strategies.get(message.kind)
    if (!strategy) return []
    return strategy.render(message)
  }

  renderPlainText(text: string): LarkOutboundInstruction {
    return {
      kind: 'message',
      msgType: 'text',
      content: JSON.stringify({ text }),
    }
  }
}
