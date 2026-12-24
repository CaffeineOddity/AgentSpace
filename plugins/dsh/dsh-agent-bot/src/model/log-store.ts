/**
 * 持久化运行日志仓储（Repository 模式，specs/18）。
 * 落盘路径：{configDir}/logs/agent-bot.jsonl，超过 2 MiB 自动轮转为 agent-bot.jsonl.1。
 * 写盘失败静默降级不中断主链路。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { configDirPath } from './config.js'

export type LogKind = 'boot' | 'ask' | 'scan' | 'deliver' | 'patrol'

export interface PersistedLogEntry {
  ts: number
  kind: LogKind
  line: string
}

const MAX_LOG_FILE_BYTES = 2 * 1024 * 1024

export function logFilePath(): string {
  return join(configDirPath(), 'logs', 'agent-bot.jsonl')
}

function rotateIfNeeded(file: string): void {
  if (!existsSync(file)) return
  try {
    const st = statSync(file)
    if (st.size < MAX_LOG_FILE_BYTES) return
    const backup = `${file}.1`
    rmSync(backup, { force: true })
    renameSync(file, backup)
  } catch {
    // 轮转失败不阻断写入
  }
}

export function appendPersistedLog(kind: LogKind, line: string, ts = Date.now()): void {
  try {
    const file = logFilePath()
    mkdirSync(join(configDirPath(), 'logs'), { recursive: true })
    rotateIfNeeded(file)
    const record: PersistedLogEntry = { ts, kind, line }
    appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
  } catch {
    // 磁盘不可写时不打断主流程
  }
}

export function readPersistedLogs(options: { kind?: LogKind; limit?: number } = {}): PersistedLogEntry[] {
  const file = logFilePath()
  if (!existsSync(file)) return []
  const limit = Math.max(1, Math.min(options.limit ?? 200, 1000))
  try {
    const raw = readFileSync(file, 'utf8')
    const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== '')
    const parsed: PersistedLogEntry[] = []
    for (let i = lines.length - 1; i >= 0 && parsed.length < limit; i -= 1) {
      try {
        const entry = JSON.parse(lines[i]!) as Partial<PersistedLogEntry>
        if (typeof entry.ts !== 'number' || typeof entry.kind !== 'string' || typeof entry.line !== 'string') continue
        if (options.kind !== undefined && entry.kind !== options.kind) continue
        parsed.push({ ts: entry.ts, kind: entry.kind as LogKind, line: entry.line })
      } catch {
        // 忽略损坏行
      }
    }
    return parsed
  } catch {
    return []
  }
}

export function clearPersistedLogs(): void {
  try {
    const file = logFilePath()
    rmSync(file, { force: true })
    rmSync(`${file}.1`, { force: true })
  } catch {
    // 忽略
  }
}
