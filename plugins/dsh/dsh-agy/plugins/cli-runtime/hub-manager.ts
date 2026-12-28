/**
 * 托管 `agy --hub` Web UI 子进程管理器（OOP 适配外部进程生命周期）。
 * 按需启停、捕获带鉴权片段的本地 URL、探测跨端口 iframe 嵌入头并在卸载时回收子进程。
 */
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { resolveAgyBinary } from './status-monitor.ts'
import type {
  AgyHubManagerPort,
  AgyHubStartInput,
  AgyHubState,
  AgyHubStatus,
  HubProbePort,
  HubProbeResult,
  HubSpawnerPort,
  ManagedHubProcessLike,
} from './types.ts'

export const DEFAULT_HUB_PORT = 4400
export const MIN_HUB_PORT = 1024
export const MAX_HUB_PORT = 65535
const MAX_LOG_LINES = 80
const URL_PATTERN = /https?:\/\/(?:localhost|127\.0\.0\.1):\d+[^\s"'<>)]*/i

/** 校验并归一化 Hub 监听端口。 */
export function parseHubPort(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_HUB_PORT
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : Number.NaN
  if (!Number.isInteger(n) || n < MIN_HUB_PORT || n > MAX_HUB_PORT) {
    throw new Error(`无效的 Hub 端口：须为 ${MIN_HUB_PORT}-${MAX_HUB_PORT} 之间的整数`)
  }
  return n
}

/** 从 `agy --hub` 日志输出中提取本地 Web UI URL（保留 `#t=<token>` 片段）。 */
export function extractHubUrl(chunk: string): string | null {
  // 去掉 ANSI 颜色转义序列再匹配
  const clean = chunk.replace(/\u001b\[[0-9;]*m/g, '')
  const match = clean.match(URL_PATTERN)
  if (match === null) return null
  return match[0].replace(/[.,;]+$/, '')
}

/** 根据响应头评估是否允许在 http://127.0.0.1:3080 的 iframe 中直接嵌入。 */
export function evaluateEmbedHeaders(
  xFrameOptions: string,
  contentSecurityPolicy: string,
): { embeddable: boolean; warning: string } {
  const xfo = xFrameOptions.trim().toUpperCase()
  if (xfo === 'DENY' || xfo === 'SAMEORIGIN') {
    return {
      embeddable: false,
      warning: `agy --hub 返回了 X-Frame-Options: ${xfo}，浏览器会拦截跨端口 iframe 嵌入，请点击右上角「新窗口打开」。`,
    }
  }
  const csp = contentSecurityPolicy.trim()
  const faMatch = csp.match(/frame-ancestors\s+([^;]+)/i)
  if (faMatch !== null) {
    const policy = faMatch[1]!.trim().toLowerCase()
    if (!policy.includes('*') && !policy.includes('127.0.0.1:3080') && !policy.includes('localhost:3080')) {
      return {
        embeddable: false,
        warning: `agy --hub 返回了 CSP frame-ancestors (${faMatch[1]!.trim()})，浏览器会拦截跨端口 iframe 嵌入，请点击右上角「新窗口打开」。`,
      }
    }
  }
  return { embeddable: true, warning: '' }
}

/** 默认子进程启动器（node:child_process.spawn）。 */
export const defaultHubSpawner: HubSpawnerPort = {
  spawn(bin: string, args: string[], cwd: string): ManagedHubProcessLike {
    const child = spawn(bin, args, {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return {
      get pid() {
        return child.pid
      },
      onStdout(listener) {
        child.stdout?.on('data', (buf: Buffer) => listener(buf.toString('utf8')))
      },
      onStderr(listener) {
        child.stderr?.on('data', (buf: Buffer) => listener(buf.toString('utf8')))
      },
      onExit(listener) {
        child.on('exit', (code, signal) => listener(code, signal))
      },
      onError(listener) {
        child.on('error', listener)
      },
      kill(signal) {
        child.kill(signal)
      },
    }
  },
}

/** 默认本地 HTTP 探测器（fetch HEAD/GET 检查可达性与嵌入响应头）。 */
export const defaultHubProbe: HubProbePort = {
  async probe(url: string, timeoutMs: number): Promise<HubProbeResult> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: controller.signal })
      return {
        reachable: true,
        xFrameOptions: res.headers.get('x-frame-options') ?? '',
        contentSecurityPolicy: res.headers.get('content-security-policy') ?? '',
      }
    } catch {
      return { reachable: false, xFrameOptions: '', contentSecurityPolicy: '' }
    } finally {
      clearTimeout(timer)
    }
  },
}

export interface AgyHubManagerDeps {
  resolveBinary: () => string
  spawner: HubSpawnerPort
  probe: HubProbePort
  defaultCwd: () => string
  startTimeoutMs: number
  now: () => Date
}

/** 托管 `agy --hub` 实例管理器。 */
export class AgyHubManager implements AgyHubManagerPort {
  private readonly deps: AgyHubManagerDeps
  private child: ManagedHubProcessLike | null = null
  private state: AgyHubState = 'stopped'
  private port: number = DEFAULT_HUB_PORT
  private url = ''
  private cwd = ''
  private conversationId = ''
  private external = false
  private embeddable = true
  private embedWarning = ''
  private startedAt: string | null = null
  private lastError = ''
  private recentLogs: string[] = []
  private urlWaiters: Array<() => void> = []

  constructor(deps: AgyHubManagerDeps) {
    this.deps = deps
  }

  private pushLogs(chunk: string): void {
    const lines = chunk.split(/\r?\n/)
    for (const raw of lines) {
      const line = raw.replace(/\u001b\[[0-9;]*m/g, '').trim()
      if (line === '') continue
      this.recentLogs.push(line)
      if (this.recentLogs.length > MAX_LOG_LINES) {
        this.recentLogs.splice(0, this.recentLogs.length - MAX_LOG_LINES)
      }
    }
    const found = extractHubUrl(chunk)
    if (found !== null && this.url === '') {
      this.url = found
      this.state = 'running'
      this.notifyWaiters()
    }
  }

  private notifyWaiters(): void {
    const list = this.urlWaiters
    this.urlWaiters = []
    for (const fn of list) fn()
  }

  private snapshot(): AgyHubStatus {
    return {
      state: this.state,
      port: this.port,
      url: this.url,
      pid: this.child?.pid ?? null,
      cwd: this.cwd,
      conversationId: this.conversationId,
      external: this.external,
      embeddable: this.embeddable,
      embedWarning: this.embedWarning,
      startedAt: this.startedAt,
      lastError: this.lastError,
      recentLogs: [...this.recentLogs],
    }
  }

  private async refreshEmbedProbe(baseUrl: string): Promise<boolean> {
    const origin = baseUrl.split('#')[0] ?? baseUrl
    const probed = await this.deps.probe.probe(origin, 1500)
    if (!probed.reachable) return false
    const evalRes = evaluateEmbedHeaders(probed.xFrameOptions, probed.contentSecurityPolicy)
    this.embeddable = evalRes.embeddable
    this.embedWarning = evalRes.warning
    return true
  }

  async getStatus(): Promise<AgyHubStatus> {
    if (this.child === null && this.state !== 'starting') {
      const probeUrl = `http://127.0.0.1:${String(this.port)}/`
      const reachable = await this.refreshEmbedProbe(probeUrl)
      if (reachable) {
        this.state = 'running'
        this.external = true
        if (this.url === '') this.url = probeUrl
      } else if (this.external) {
        this.state = 'stopped'
        this.external = false
        this.url = ''
        this.embeddable = true
        this.embedWarning = ''
      }
    } else if (this.child !== null && this.url !== '') {
      await this.refreshEmbedProbe(this.url)
    }
    return this.snapshot()
  }

  async start(input: AgyHubStartInput): Promise<AgyHubStatus> {
    const nextPort = parseHubPort(input.port)
    const rawCwd = typeof input.cwd === 'string' ? input.cwd.trim() : ''
    const targetCwd = rawCwd !== '' ? resolve(rawCwd) : this.deps.defaultCwd()
    const targetConversationId = typeof input.conversationId === 'string' ? input.conversationId.trim() : ''
    if (!existsSync(targetCwd) || !statSync(targetCwd).isDirectory()) {
      throw new Error(`Hub 启动目录不存在或不是目录: ${targetCwd}`)
    }

    if (
      this.child !== null &&
      this.port === nextPort &&
      (this.state === 'running' || this.state === 'starting')
    ) {
      if (targetConversationId !== '') this.conversationId = targetConversationId
      return this.getStatus()
    }
    if (this.child !== null) {
      await this.stop()
    }

    this.port = nextPort
    this.cwd = targetCwd
    this.conversationId = targetConversationId
    this.lastError = ''
    this.embeddable = true
    this.embedWarning = ''

    // 若该端口已有外部启动的 agy --hub，直接复用而不重复占端口
    const probeUrl = `http://127.0.0.1:${String(nextPort)}/`
    if (await this.refreshEmbedProbe(probeUrl)) {
      this.state = 'running'
      this.external = true
      this.url = probeUrl
      this.startedAt = this.deps.now().toISOString()
      return this.snapshot()
    }

    this.external = false
    this.url = ''
    this.recentLogs = []
    this.state = 'starting'
    this.startedAt = this.deps.now().toISOString()

    const bin = this.deps.resolveBinary()
    // 注意：agy CLI 明确禁止 --conversation 与 --hub 同时使用，只传 --hub --hub-port
    const args = ['--hub', '--hub-port', String(nextPort)]
    const proc = this.deps.spawner.spawn(bin, args, targetCwd)
    this.child = proc

    proc.onStdout((chunk) => this.pushLogs(chunk))
    proc.onStderr((chunk) => this.pushLogs(chunk))
    proc.onError((err) => {
      if (this.child !== proc) return
      this.child = null
      this.state = 'error'
      this.lastError = `启动 agy --hub 失败: ${err.message}`
      this.notifyWaiters()
    })
    proc.onExit((code, signal) => {
      if (this.child !== proc) return
      this.child = null
      if (this.state !== 'stopped') {
        this.state = code === 0 ? 'stopped' : 'error'
        if (code !== 0) {
          const tail = this.recentLogs.slice(-3).join(' | ')
          this.lastError = `agy --hub 异常退出 (code=${String(code)}, signal=${String(signal)})${tail ? `: ${tail}` : ''}`
        }
      }
      this.notifyWaiters()
    })

    // 等待 URL 输出、进程提前失败或超时兜底探测端口
    await new Promise<void>((resolveWait) => {
      if (this.url !== '' || this.state === 'error' || this.state === 'stopped') {
        resolveWait()
        return
      }
      const timer = setTimeout(() => {
        this.urlWaiters = this.urlWaiters.filter((fn) => fn !== done)
        resolveWait()
      }, this.deps.startTimeoutMs)
      const done = (): void => {
        clearTimeout(timer)
        resolveWait()
      }
      this.urlWaiters.push(done)
    })

    if (this.child !== null && this.url === '') {
      if (await this.refreshEmbedProbe(probeUrl)) {
        this.url = probeUrl
        this.state = 'running'
      }
    } else if (this.child !== null && this.url !== '') {
      await this.refreshEmbedProbe(this.url)
    }

    return this.snapshot()
  }

  async stop(): Promise<AgyHubStatus> {
    const proc = this.child
    this.child = null
    this.state = 'stopped'
    this.external = false
    this.url = ''
    this.conversationId = ''
    this.embeddable = true
    this.embedWarning = ''
    this.lastError = ''
    this.notifyWaiters()
    if (proc !== null) {
      try {
        proc.kill('SIGTERM')
      } catch {
        // 进程已退出则忽略
      }
    }
    return this.snapshot()
  }

  dispose(): void {
    const proc = this.child
    this.child = null
    this.state = 'stopped'
    this.url = ''
    this.notifyWaiters()
    if (proc !== null) {
      try {
        proc.kill('SIGTERM')
      } catch {
        // 进程已退出则忽略
      }
    }
  }
}

/** 使用本机默认依赖构建 Agy Hub 管理器。 */
export function createDefaultAgyHubManager(): AgyHubManager {
  return new AgyHubManager({
    resolveBinary: resolveAgyBinary,
    spawner: defaultHubSpawner,
    probe: defaultHubProbe,
    defaultCwd: () => homedir(),
    startTimeoutMs: 6000,
    now: () => new Date(),
  })
}
