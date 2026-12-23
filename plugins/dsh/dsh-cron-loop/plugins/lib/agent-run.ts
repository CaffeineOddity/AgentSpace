// ruliu agent 回合的纯决策逻辑的本地复用：idle→idle 收口 + 最终文本提取。
// 来源参考 ruliu-dsh-plugin/plugins/lib/agent-run.ts（避免跨项目依赖，按需内联最小子集）。

/** 一条会话事件的最小投影（只读 type/seq；data 按 type 收窄）。 */
export interface RunEvent {
  seq: number
  type: string
  data?: unknown
}
/** 拥有区间的结束方式：等到 idle，或安全阀超时。 */
export type IdleWaitResult = 'idle' | 'timeout'

/** 从 assistant/message 的 data 抽出非空 text 块拼接。 */
function assistantText(data: unknown): string {
  if (data === null || typeof data !== 'object') return ''
  const message = (data as { message?: { content?: unknown } }).message
  if (message === undefined || !Array.isArray(message.content)) return ''
  const parts: string[] = []
  for (const block of message.content) {
    if (block === null || typeof block !== 'object') continue
    const row = block as { type?: unknown; text?: unknown }
    if (row.type !== 'text' || typeof row.text !== 'string' || row.text === '') continue
    parts.push(row.text)
  }
  return parts.join('')
}

/**
 * 汇总一段自有运行区间的最终 assistant 文本：从 firstSeq 起遇到 turn/start
 * 才开始记账，空文本的 tool-call assistant 不覆盖已有答案。
 * 只有 completed / max-tokens 算正常结束；取消、报错不得写成 ok。
 */
export function summarizeOwnedInterval(events: readonly RunEvent[], firstSeq: number): string {
  let outcome = summarizeOwnedOutcome(events, firstSeq)
  return outcome.text
}

export interface OwnedOutcome {
  text: string
  ended: boolean
  turned: boolean
  failure: { code: string; message: string } | null
  abnormal: string | null
}

export function summarizeOwnedOutcome(events: readonly RunEvent[], firstSeq: number): OwnedOutcome {
  let started = false
  let text = ''
  let ended = false
  let turned = false
  let failure: OwnedOutcome['failure'] = null
  let abnormal: string | null = null
  for (const event of events) {
    if (event.seq < firstSeq) continue
    if (event.type === 'turn/start') {
      started = true
      turned = true
      ended = false
    } else if (!started) continue
    if (event.type === 'turn/end') {
      ended = true
      const reason = (event.data as { reason?: { kind?: string; error?: { code?: string; message?: string } } } | undefined)?.reason
      if (reason?.kind === 'completed' || reason?.kind === 'max-tokens') continue
      if (reason?.kind === 'error') {
        failure = { code: reason.error?.code ?? 'UNKNOWN', message: reason.error?.message ?? '' }
      }
      abnormal = reason?.kind ?? 'turn/end'
    } else if (started && event.type === 'assistant/message') {
      const joined = assistantText(event.data)
      if (joined !== '') text = joined
    }
  }
  return { text, ended, turned, failure, abnormal }
}

/** Promise queue for detached work whose owner is a short-lived timer/HTTP request. */
export class SerialWork {
  private tail: Promise<void> = Promise.resolve()
  run(task: () => Promise<void>, onError: (error: unknown) => void): void {
    this.tail = this.tail.then(task).catch(onError)
  }
  drain(): Promise<void> {
    return this.tail
  }
}

/**
 * 竞速 whenIdle 与超时。timeoutMs<=0 表示只等 idle。
 */
export async function waitIdleOrTimeout(whenIdle: Promise<void>, timeoutMs: number): Promise<IdleWaitResult> {
  if (timeoutMs <= 0) {
    await whenIdle
    return 'idle'
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<IdleWaitResult>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs)
    })
    const idle = whenIdle.then((): IdleWaitResult => 'idle')
    return await Promise.race([idle, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
