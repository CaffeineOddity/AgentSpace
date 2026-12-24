/**
 * 安全辅助工具（SRP：密钥脱敏 + 0600 原子落盘）。
 */
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export function redactSecrets(text: string): string {
  return text
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '<REDACTED>')
    .replace(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '<REDACTED>')
    .replace(/([?&]key=)[^&\s]+/gi, '$1<REDACTED>')
    .replace(/(x-goog-api-key\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1<REDACTED>')
    .replace(/(GEMINI_API_KEY\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1<REDACTED>')
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim()
  if (trimmed === '') return ''
  if (trimmed.length <= 8) return '********'
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`
}

export function safeErrorMessage(err: unknown): string {
  if (err instanceof Error) return redactSecrets(err.message)
  return redactSecrets(String(err))
}

/** 同目录临时文件（0600）+ rename 原子写入，防止崩溃产生半成品配置。 */
export function atomicWriteFile(filePath: string, content: string, mode = 0o600): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.${basename(filePath)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', mode })
    chmodSync(tmp, mode)
    renameSync(tmp, filePath)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}
