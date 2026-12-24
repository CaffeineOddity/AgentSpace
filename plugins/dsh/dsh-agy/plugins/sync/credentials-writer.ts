/**
 * DSH 凭证文件仓储（Repository 模式）：原子写入 ~/.dsh/.credentials.yaml 的 refs.<ENV_NAME>。
 * 遵循 dsh-grokbot 约定：保留文件原有其它字段、注释与换行风格，文件权限 0600。
 */
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { atomicWriteFile } from '../security.ts'

export interface CredentialsWriterPort {
  upsertRef(credentialsPath: string, envName: string, secretValue: string): boolean
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function yamlScalar(value: string): string {
  return /^[A-Za-z0-9._~+/=-]+$/.test(value) ? value : JSON.stringify(value)
}

export function upsertCredentialRefYaml(content: string, envName: string, secretValue: string): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.split(/\r?\n/)
  const newValue = yamlScalar(secretValue)
  const keyPattern = new RegExp(`^(\\s+)${escapeRegExp(envName)}:\\s*(.*)$`)
  const refsIdx = lines.findIndex((l) => /^refs:\s*(#.*)?$/.test(l))

  if (refsIdx >= 0) {
    let end = lines.length
    for (let i = refsIdx + 1; i < lines.length; i += 1) {
      const line = lines[i]!
      if (line.trim() !== '' && !/^\s/.test(line)) {
        end = i
        break
      }
    }
    for (let i = refsIdx + 1; i < end; i += 1) {
      const m = keyPattern.exec(lines[i]!)
      if (m) {
        lines[i] = `${m[1]}${envName}: ${newValue}`
        return lines.join(eol)
      }
    }
    let insertAt = refsIdx + 1
    let indent = '  '
    for (let i = refsIdx + 1; i < end; i += 1) {
      if (lines[i]!.trim() === '') continue
      insertAt = i + 1
      const m = /^(\s+)/.exec(lines[i]!)
      if (m) indent = m[1]!
    }
    lines.splice(insertAt, 0, `${indent}${envName}: ${newValue}`)
    return lines.join(eol)
  }

  const block = ['refs:', `  ${envName}: ${newValue}`]
  const recordsIdx = lines.findIndex((l) => /^records:\s*(#.*)?$/.test(l))
  if (recordsIdx >= 0) {
    lines.splice(recordsIdx, 0, ...block)
    return lines.join(eol)
  }
  const trailing = content === '' || content.endsWith('\n')
  const base = content === '' ? [] : lines.slice(0, trailing ? lines.length - 1 : lines.length)
  return [...base, ...block].join(eol) + eol
}

export class FileCredentialsYamlWriter implements CredentialsWriterPort {
  upsertRef(credentialsPath: string, envName: string, secretValue: string): boolean {
    const current = existsSync(credentialsPath) ? readFileSync(credentialsPath, 'utf8') : ''
    const updated = upsertCredentialRefYaml(current, envName, secretValue)
    if (updated !== current || !existsSync(credentialsPath)) {
      atomicWriteFile(credentialsPath, updated, 0o600)
      return true
    }
    chmodSync(credentialsPath, 0o600)
    return false
  }
}
