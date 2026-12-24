/**
 * 事件幂等去重器（SRP：防止飞书事件重推导致 agent 重复执行）。
 */
export class EventDeduplicator {
  private readonly seen = new Map<string, number>()
  private readonly ttlMs: number
  private readonly maxSize: number

  constructor(ttlMs = 10 * 60 * 1000, maxSize = 5000) {
    this.ttlMs = Math.max(1000, ttlMs)
    this.maxSize = Math.max(100, maxSize)
  }

  /**
   * 尝试登记事件标识；返回 true 表示首次见到（可继续处理），false 表示重复事件应忽略。
   */
  markIfNew(keys: readonly (string | undefined)[], now = Date.now()): boolean {
    this.prune(now)
    const validKeys = keys.map((k) => k?.trim() ?? '').filter((k) => k !== '')
    if (validKeys.length === 0) return true

    for (const key of validKeys) {
      const expiresAt = this.seen.get(key)
      if (expiresAt !== undefined && expiresAt > now) {
        return false
      }
    }

    const expiresAt = now + this.ttlMs
    for (const key of validKeys) {
      this.seen.set(key, expiresAt)
    }

    while (this.seen.size > this.maxSize) {
      const oldest = this.seen.keys().next().value
      if (oldest === undefined) break
      this.seen.delete(oldest)
    }
    return true
  }

  private prune(now: number): void {
    for (const [key, expiresAt] of this.seen) {
      if (expiresAt <= now) this.seen.delete(key)
    }
  }
}
