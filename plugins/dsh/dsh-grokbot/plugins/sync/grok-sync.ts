
// Grok(xAI) token 同步：移植自 ~/.dsh/storages/scripts/sync-grok-token.py，纯 Node 标准库实现。
//
// 1. 读 Grok CLI 凭证 ~/.grok/auth.json（第一条 entry 的 key = access token，refresh_token）
// 2. 本地解析 JWT exp
// 3. 剩余 > 30 分钟：直接同步
// 4. 剩余 <= 30 分钟：用 refresh_token 调 https://auth.x.ai/oauth2/token 刷新，
//    并把新 token 原子写回 ~/.grok/auth.json（0600）
// 5. 原子写入 ~/.dsh/.credentials.yaml 的 refs.XAI_API_KEY（临时文件 0600 + rename）
//
// 安全：任何返回值、日志、错误信息都不包含 token / refresh_token 明文。

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const XAI_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'
export const XAI_TOKEN_URL = 'https://auth.x.ai/oauth2/token'
export const REFRESH_THRESHOLD_SECONDS = 30 * 60

export interface SyncOptions {
  grokAuthPath?: string
  credentialsPath?: string
  now?: () => number
  fetchImpl?: typeof fetch
}

export interface SyncResult {
  ok: boolean
  synced: boolean
  refreshed: boolean
  remainingSeconds: number | null
  expiresAt: string | null
  credentialsPath: string
  error?: string
}

export function defaultGrokAuthPath(): string {
  return process.env.DSH_GROKBOT_GROK_AUTH_PATH || join(homedir(), '.grok', 'auth.json')
}

export function defaultCredentialsPath(): string {
  if (process.env.DSH_GROKBOT_CREDENTIALS_PATH) return process.env.DSH_GROKBOT_CREDENTIALS_PATH
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, '.credentials.yaml')
}

/** 兜底脱敏：去掉 JWT / 长随机串。 */
export function redactSecrets(text: string): string {
  return text
    .replace(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, '<REDACTED>')
    .replace(/\b(xai-|sk-)[A-Za-z0-9_-]{8,}/g, '<REDACTED>')
    .replace(/[A-Za-z0-9_-]{40,}/g, '<REDACTED>')
}

function safeError(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code
    return code ? err.name + ' (' + code + ')' : err.name + ': ' + redactSecrets(err.message)
  }
  return 'unknown error'
}

interface GrokAuth {
  data: Record<string, unknown>
  entryKey: string
  entry: Record<string, unknown>
  accessToken: string
  refreshToken: string | null
}

function readGrokAuth(path: string): GrokAuth {
  if (!existsSync(path)) throw new Error('Grok CLI 凭证不存在: ' + path + '（请先运行 grok CLI 登录）')
  let data: unknown
  try {
    data = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new Error('Grok CLI 凭证不是合法 JSON: ' + path)
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('Grok CLI 凭证格式不符: ' + path)
  }
  const record = data as Record<string, unknown>
  const entryKey = Object.keys(record)[0]
  const entry = entryKey === undefined ? undefined : record[entryKey]
  if (entryKey === undefined || typeof entry !== 'object' || entry === null) {
    throw new Error('Grok CLI 凭证中没有登录条目: ' + path)
  }
  const e = entry as Record<string, unknown>
  if (typeof e.key !== 'string' || e.key === '') throw new Error('Grok CLI 凭证缺少 access token: ' + path)
  const refreshToken = typeof e.refresh_token === 'string' && e.refresh_token !== '' ? e.refresh_token : null
  return { data: record, entryKey, entry: e, accessToken: e.key, refreshToken }
}

/** 本地解析 JWT exp（秒）。 */
export function decodeJwtExp(token: string): number {
  const parts = token.split('.')
  if (parts.length < 2 || !parts[1]) throw new Error('access token 不是 JWT')
  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    throw new Error('无法解析 access token 的 JWT payload')
  }
  const exp = (payload as { exp?: unknown }).exp
  if (typeof exp !== 'number' || !Number.isFinite(exp)) throw new Error('access token 的 JWT 缺少 exp')
  return Math.floor(exp)
}

async function refreshAccessToken(
  refreshToken: string,
  fetchImpl: typeof fetch,
): Promise<{ accessToken: string; refreshToken: string | null }> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: XAI_CLIENT_ID,
    refresh_token: refreshToken,
  })
  let resp: Response
  try {
    resp = await fetchImpl(XAI_TOKEN_URL, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15000),
    })
  } catch (err) {
    throw new Error('刷新请求失败: ' + safeError(err))
  }
  if (!resp.ok) throw new Error('刷新失败: HTTP ' + resp.status + '（refresh_token 可能已失效，请运行 grok CLI 重新登录）')
  let json: unknown
  try {
    json = await resp.json()
  } catch {
    throw new Error('刷新响应不是合法 JSON')
  }
  const obj = (json ?? {}) as Record<string, unknown>
  if (typeof obj.access_token !== 'string' || obj.access_token === '') throw new Error('刷新响应缺少 access_token')
  return {
    accessToken: obj.access_token,
    refreshToken: typeof obj.refresh_token === 'string' && obj.refresh_token !== '' ? obj.refresh_token : null,
  }
}

/** 同目录临时文件（0600）+ rename 原子写。 */
export function atomicWriteFile(path: string, content: string, mode = 0o600): void {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, '.' + basename(path) + '.' + process.pid + '.' + randomUUID() + '.tmp')
  try {
    writeFileSync(tmp, content, { mode, encoding: 'utf8' })
    chmodSync(tmp, mode)
    renameSync(tmp, path)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

function yamlScalar(value: string): string {
  return /^[A-Za-z0-9._~+/=-]+$/.test(value) ? value : JSON.stringify(value)
}

/** 在 credentials YAML 文本中替换或插入 refs.XAI_API_KEY，保留其它内容与换行风格。 */
export function upsertXaiApiKey(content: string, token: string): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const lines = content.split(/\r?\n/)
  const newValue = yamlScalar(token)
  const refsIdx = lines.findIndex((l) => /^refs:\s*(#.*)?$/.test(l))

  if (refsIdx >= 0) {
    let end = lines.length
    for (let i = refsIdx + 1; i < lines.length; i++) {
      const l = lines[i]!
      if (l.trim() !== '' && !/^\s/.test(l)) { end = i; break }
    }
    for (let i = refsIdx + 1; i < end; i++) {
      const m = /^(\s+)XAI_API_KEY:\s*(.*)$/.exec(lines[i]!)
      if (m) {
        lines[i] = m[1] + 'XAI_API_KEY: ' + newValue
        return lines.join(eol)
      }
    }
    let insertAt = refsIdx + 1
    let indent = '  '
    for (let i = refsIdx + 1; i < end; i++) {
      if (lines[i]!.trim() === '') continue
      insertAt = i + 1
      const m = /^(\s+)/.exec(lines[i]!)
      if (m) indent = m[1]!
    }
    lines.splice(insertAt, 0, indent + 'XAI_API_KEY: ' + newValue)
    return lines.join(eol)
  }

  const block = ['refs:', '  XAI_API_KEY: ' + newValue]
  const recordsIdx = lines.findIndex((l) => /^records:\s*(#.*)?$/.test(l))
  if (recordsIdx >= 0) {
    lines.splice(recordsIdx, 0, ...block)
    return lines.join(eol)
  }
  const trailing = content === '' || content.endsWith('\n')
  const base = content === '' ? [] : lines.slice(0, trailing ? lines.length - 1 : lines.length)
  return [...base, ...block].join(eol) + eol
}

export async function syncGrokToken(options: SyncOptions = {}): Promise<SyncResult> {
  const grokAuthPath = options.grokAuthPath || defaultGrokAuthPath()
  const credentialsPath = options.credentialsPath || defaultCredentialsPath()
  const now = options.now ?? (() => Math.floor(Date.now() / 1000))
  const fetchImpl = options.fetchImpl ?? fetch
  const fail = (error: string, extra: Partial<SyncResult> = {}): SyncResult => ({
    ok: false, synced: false, refreshed: false, remainingSeconds: null, expiresAt: null, credentialsPath, ...extra, error,
  })

  let auth: GrokAuth
  try {
    auth = readGrokAuth(grokAuthPath)
  } catch (err) {
    return fail(err instanceof Error ? err.message : '读取 Grok CLI 凭证失败')
  }

  let accessToken = auth.accessToken
  let exp: number
  try {
    exp = decodeJwtExp(accessToken)
  } catch (err) {
    return fail(err instanceof Error ? err.message : '解析 JWT 失败')
  }

  let refreshed = false
  if (exp - now() <= REFRESH_THRESHOLD_SECONDS) {
    if (!auth.refreshToken) return fail('access token 即将过期且缺少 refresh_token，请运行 grok CLI 重新登录')
    let next: { accessToken: string; refreshToken: string | null }
    try {
      next = await refreshAccessToken(auth.refreshToken, fetchImpl)
    } catch (err) {
      return fail(err instanceof Error ? err.message : '刷新失败')
    }
    try {
      exp = decodeJwtExp(next.accessToken)
    } catch (err) {
      return fail(err instanceof Error ? err.message : '解析刷新后 JWT 失败')
    }
    accessToken = next.accessToken
    refreshed = true
    try {
      const entry: Record<string, unknown> = { ...auth.entry, key: next.accessToken }
      if (next.refreshToken) entry.refresh_token = next.refreshToken
      entry.expires_at = new Date(exp * 1000).toISOString()
      const data = { ...auth.data, [auth.entryKey]: entry }
      atomicWriteFile(grokAuthPath, JSON.stringify(data, null, 2) + '\n', 0o600)
    } catch (err) {
      return fail('写回 Grok CLI 凭证失败: ' + safeError(err), { refreshed })
    }
  }

  try {
    const current = existsSync(credentialsPath) ? readFileSync(credentialsPath, 'utf8') : ''
    const updated = upsertXaiApiKey(current, accessToken)
    if (updated !== current || !existsSync(credentialsPath)) {
      atomicWriteFile(credentialsPath, updated, 0o600)
    } else {
      chmodSync(credentialsPath, 0o600)
    }
  } catch (err) {
    return fail('写入 DSH 凭证失败: ' + safeError(err), { refreshed })
  }

  return {
    ok: true,
    synced: true,
    refreshed,
    remainingSeconds: Math.max(exp - now(), 0),
    expiresAt: new Date(exp * 1000).toISOString(),
    credentialsPath,
  }
}
