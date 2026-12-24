/**
 * 有界环形内存日志器（SRP：只负责记录与脱敏查询）。
 */
import type { LogEntry, LogLevel } from './types.ts'

export interface LoggerPort {
  info(scope: string, message: string): void
  warn(scope: string, message: string): void
  error(scope: string, message: string): void
  list(limit?: number, level?: LogLevel): LogEntry[]
}

const SECRET_PATTERNS: RegExp[] = [
  /(app_?secret\s*[:=]\s*["']?)[^\s"',}]+/gi,
  /(Bearer\s+)[A-Za-z0-9._-]{12,}/gi,
  /\bt-[A-Za-z0-9_-]{16,}\b/g,
]

export function sanitizeLogMessage(raw: string): string {
  let out = raw
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, prefix?: string) => (prefix ? `${prefix}***` : '***'))
  }
  return out
}

export class RingLogger implements LoggerPort {
  private readonly entries: LogEntry[] = []
  private readonly maxEntries: number
  private nextId = 1

  constructor(maxEntries = 300) {
    this.maxEntries = Math.max(20, maxEntries)
  }

  info(scope: string, message: string): void {
    this.push('info', scope, message)
  }

  warn(scope: string, message: string): void {
    this.push('warn', scope, message)
  }

  error(scope: string, message: string): void {
    this.push('error', scope, message)
  }

  list(limit = 100, level?: LogLevel): LogEntry[] {
    const filtered = level ? this.entries.filter((e) => e.level === level) : this.entries
    const safeLimit = Math.max(1, Math.min(limit, this.maxEntries))
    return filtered.slice(-safeLimit).reverse()
  }

  private push(level: LogLevel, scope: string, message: string): void {
    const entry: LogEntry = {
      id: this.nextId++,
      ts: Date.now(),
      level,
      scope,
      message: sanitizeLogMessage(message),
    }
    this.entries.push(entry)
    while (this.entries.length > this.maxEntries) {
      this.entries.shift()
    }
  }
}
