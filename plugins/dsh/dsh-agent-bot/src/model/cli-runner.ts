/**
 * 外部 CLI 运行引擎适配器（specs/19：支持 agy cli / grok cli）。
 *
 * 设计模式与 OOP 原则：
 * - 策略模式（Strategy）：CliBackendStrategy 封装 agy / grok 各自的可执行文件解析、参数构造与输出解析；
 * - 工厂模式（Factory）：createCliStrategy(mode) 按引擎创建策略；
 * - 适配器模式（Adapter）：CliAgentAdapter 将无状态 CLI 子进程适配为统一的 AgentLike（含标准事件流）；
 * - 仓储模式（Repository）：CliSessionStore 将外部会话 ID 持久化到 {configDir}/cli-sessions.json；
 * - 依赖倒置（DIP）：CliProcessExecutor 可注入，便于单测不依赖本机真实二进制与网络。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  configDirPath,
  normalizeProjectPathKey,
  type AgentModelConfig,
  type AgyProjectSessionBinding,
  type PermissionMode,
} from './config.js'
import { renderPromptVariables } from './prompts.js'
import type { AgentLike, AgentSessionLike } from './runtime.js'

export type CliRunAgentMode = 'agy' | 'grok'

export interface CliTurnRequest {
  sessionId: string
  externalId?: string
  cwd: string
  userText: string
  systemPrompt: string
  permissionMode: PermissionMode
  model?: AgentModelConfig
  /** Antigravity `--project` 参数（尚无 externalId 时使用）。 */
  agyProject?: string
  /** Antigravity `--continue` 开关（尚无 externalId 时续接该项目/目录最近已有会话）。 */
  agyContinueLatest?: boolean
  /** 附加工作区目录（`--add-dir`）。 */
  addDirs?: string[]
}

export interface CliTurnParsed {
  text: string
  externalId?: string
}

/** 单一 CLI 引擎的命令构造与输出解析策略（OCP：扩展新 CLI 只需新增策略类）。 */
export interface CliBackendStrategy {
  readonly mode: CliRunAgentMode
  resolveBinary(): string
  buildArgs(req: CliTurnRequest): string[]
  parseOutput(stdout: string, fallbackSessionId: string): CliTurnParsed
}

/** 子进程执行抽象（DIP：生产用 spawnCliProcess，单测可注入假实现）。 */
export interface CliExecRequest {
  bin: string
  args: string[]
  cwd: string
  signal?: AbortSignal
}

export interface CliExecResult {
  stdout: string
  stderr: string
  exitCode: number | null
}

export interface CliProcessExecutor {
  execute(req: CliExecRequest): Promise<CliExecResult>
}

interface CliSessionRecord {
  runner: CliRunAgentMode
  externalId: string
  updatedAt: number
}

/** 持久化外部 CLI 会话映射的仓储：{configDir}/cli-sessions.json。 */
export class CliSessionStore {
  private cache: Record<string, CliSessionRecord> | null = null
  private cacheDir: string | null = null

  private filePath(): string {
    return join(configDirPath(), 'cli-sessions.json')
  }

  private loadAll(): Record<string, CliSessionRecord> {
    const dir = configDirPath()
    if (this.cache !== null && this.cacheDir === dir) return this.cache
    const file = this.filePath()
    if (!existsSync(file)) {
      this.cache = {}
      this.cacheDir = dir
      return this.cache
    }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        this.cache = parsed as Record<string, CliSessionRecord>
      } else {
        this.cache = {}
      }
    } catch {
      this.cache = {}
    }
    this.cacheDir = dir
    return this.cache
  }

  get(sessionId: string, runner: CliRunAgentMode): string | undefined {
    const rec = this.loadAll()[sessionId]
    if (rec === undefined || rec.runner !== runner) return undefined
    return rec.externalId !== '' ? rec.externalId : undefined
  }

  has(sessionId: string): boolean {
    const all = this.loadAll()
    if (all[sessionId] !== undefined) return true
    const prefix = `${sessionId}::`
    return Object.keys(all).some((key) => key.startsWith(prefix))
  }

  set(sessionId: string, runner: CliRunAgentMode, externalId: string): void {
    const trimmed = externalId.trim()
    if (trimmed === '') return
    const all = { ...this.loadAll(), [sessionId]: { runner, externalId: trimmed, updatedAt: Date.now() } }
    const dir = configDirPath()
    mkdirSync(dir, { recursive: true })
    const file = this.filePath()
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8')
    renameSync(tmp, file)
    this.cache = all
    this.cacheDir = dir
  }

  resetCache(): void {
    this.cache = null
    this.cacheDir = null
  }
}

/** 从 JSON 文本（含前置噪声行场景）中提取最末一个合法 JSON 对象。 */
function parseJsonEnvelope(stdout: string): Record<string, unknown> | null {
  const trimmed = stdout.trim()
  if (trimmed === '') return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // 某些 CLI 在 stdout 前面可能输出状态日志，回退按行逆序查找 JSON 对象
  }
  const lines = trimmed.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim()
    if (!line.startsWith('{') || !line.endsWith('}')) continue
    try {
      const parsed = JSON.parse(line) as unknown
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // 继续向上找
    }
  }
  return null
}

function pickFirstString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
  }
  return undefined
}

/** Google Antigravity CLI（`agy`）策略。 */
export class AgyCliStrategy implements CliBackendStrategy {
  readonly mode: CliRunAgentMode = 'agy'

  resolveBinary(): string {
    const fromEnv = process.env.AGENT_BOT_AGY_BIN?.trim()
    if (fromEnv) return fromEnv
    const localBin = join(homedir(), '.local', 'bin', 'agy')
    if (existsSync(localBin)) return localBin
    return 'agy'
  }

  buildArgs(req: CliTurnRequest): string[] {
    const isResumingExisting = Boolean(req.externalId) || req.agyContinueLatest === true
    const prompt =
      !isResumingExisting && req.systemPrompt.trim() !== ''
        ? `[System Instructions]\n${req.systemPrompt.trim()}\n\n[User Message]\n${req.userText}`
        : req.userText

    const args = ['--print', prompt, '--output-format', 'json']
    if (req.externalId) {
      args.push('--conversation', req.externalId)
    } else {
      const project = req.agyProject?.trim() ?? ''
      if (project !== '') {
        args.push('--project', project)
      }
      if (req.agyContinueLatest === true) {
        args.push('--continue')
      }
    }
    if (req.addDirs && req.addDirs.length > 0) {
      const seen = new Set<string>()
      for (const dir of req.addDirs) {
        const trimmed = dir.trim()
        if (trimmed === '' || trimmed === req.cwd || seen.has(trimmed)) continue
        seen.add(trimmed)
        args.push('--add-dir', trimmed)
      }
    }
    if (req.permissionMode === 'danger-full-access') {
      args.push('--dangerously-skip-permissions')
    } else if (req.permissionMode === 'workspace-write') {
      args.push('--mode', 'accept-edits')
    } else if (req.permissionMode === 'read-only') {
      args.push('--mode', 'plan')
    }
    if (req.model?.model) {
      args.push('--model', req.model.model)
    }
    return args
  }

  parseOutput(stdout: string, fallbackSessionId: string): CliTurnParsed {
    const env = parseJsonEnvelope(stdout)
    if (env === null) {
      return { text: stdout.trim(), externalId: fallbackSessionId || undefined }
    }
    const text =
      pickFirstString(env, ['response', 'result', 'text', 'output', 'message']) ??
      ''
    const externalId =
      pickFirstString(env, ['conversation_id', 'conversationId', 'session_id', 'sessionId']) ??
      (fallbackSessionId || undefined)
    return { text, externalId }
  }
}

/** xAI Grok CLI（`grok`）策略。 */
export class GrokCliStrategy implements CliBackendStrategy {
  readonly mode: CliRunAgentMode = 'grok'

  resolveBinary(): string {
    const fromEnv = process.env.AGENT_BOT_GROK_BIN?.trim()
    if (fromEnv) return fromEnv
    const grokBin = join(homedir(), '.grok', 'bin', 'grok')
    if (existsSync(grokBin)) return grokBin
    return 'grok'
  }

  buildArgs(req: CliTurnRequest): string[] {
    const args = ['-p', req.userText, '--output-format', 'json', '--cwd', req.cwd]
    if (req.externalId) {
      args.push('-r', req.externalId)
    } else {
      args.push('-s', req.sessionId)
    }
    if (req.systemPrompt.trim() !== '') {
      args.push('--rules', req.systemPrompt.trim())
    }
    if (req.permissionMode === 'danger-full-access') {
      args.push('--permission-mode', 'bypassPermissions', '--always-approve')
    } else if (req.permissionMode === 'workspace-write') {
      args.push('--permission-mode', 'acceptEdits')
    } else if (req.permissionMode === 'read-only') {
      args.push('--permission-mode', 'plan')
    }
    if (req.model?.model) {
      args.push('-m', req.model.model)
    }
    return args
  }

  parseOutput(stdout: string, fallbackSessionId: string): CliTurnParsed {
    const env = parseJsonEnvelope(stdout)
    if (env === null) {
      return { text: stdout.trim(), externalId: fallbackSessionId || undefined }
    }
    const text =
      pickFirstString(env, ['text', 'response', 'result', 'output', 'message']) ??
      ''
    const externalId =
      pickFirstString(env, ['sessionId', 'session_id', 'conversation_id', 'conversationId']) ??
      (fallbackSessionId || undefined)
    return { text, externalId }
  }
}

/** 策略工厂（Factory Pattern）。 */
export function createCliStrategy(mode: CliRunAgentMode): CliBackendStrategy {
  return mode === 'agy' ? new AgyCliStrategy() : new GrokCliStrategy()
}

/** 默认子进程执行器（node:child_process.spawn）。 */
export const spawnCliProcess: CliProcessExecutor = {
  execute(req: CliExecRequest): Promise<CliExecResult> {
    return new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(req.bin, req.args, {
        cwd: req.cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      const onAbort = () => {
        try {
          child.kill('SIGTERM')
        } catch {
          // 忽略已退出进程
        }
      }
      if (req.signal) {
        if (req.signal.aborted) {
          onAbort()
        } else {
          req.signal.addEventListener('abort', onAbort, { once: true })
        }
      }
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.on('error', (err) => {
        req.signal?.removeEventListener('abort', onAbort)
        rejectPromise(err)
      })
      child.on('close', (code) => {
        req.signal?.removeEventListener('abort', onAbort)
        resolvePromise({ stdout, stderr, exitCode: code })
      })
    })
  },
}

/** 从 followup(input) 的 DSH 消息结构中抽出纯文本。 */
function extractFollowupText(input: unknown): string {
  if (typeof input === 'string') return input
  if (typeof input !== 'object' || input === null) return ''
  const rec = input as { content?: unknown; text?: unknown }
  if (typeof rec.text === 'string') return rec.text
  if (!Array.isArray(rec.content)) return ''
  const parts: string[] = []
  for (const block of rec.content) {
    if (typeof block !== 'object' || block === null) continue
    const b = block as { type?: unknown; text?: unknown }
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n')
}

interface ActiveAgyTurnRecord {
  sessionId: string
  agentName: string
  cwd: string
  projectName: string
  conversationId?: string
  startedAt: number
  pid: number
}

/** 原子读写 {configDir}/agy-active.json，供 dsh-agy 管理台展示正在执行的 agy 回合。 */
function mutateActiveAgyTurns(
  updater: (current: Record<string, ActiveAgyTurnRecord>) => Record<string, ActiveAgyTurnRecord>,
): void {
  try {
    const dir = configDirPath()
    const file = join(dir, 'agy-active.json')
    let current: Record<string, ActiveAgyTurnRecord> = {}
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          current = parsed as Record<string, ActiveAgyTurnRecord>
        }
      } catch {
        current = {}
      }
    }
    const next = updater(current)
    mkdirSync(dir, { recursive: true })
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
    renameSync(tmp, file)
  } catch {
    // 活跃态观测文件写入失败不影响主对话执行
  }
}

export interface CliAgentAdapterOptions {
  sessionId: string
  agentName?: string
  cwd: string
  /** 可选目标项目目录；命中 agy 项目绑定时优先切至此目录并把 cwd 挂为 --add-dir。 */
  targetWorkspace?: string
  /** 可选 Antigravity 项目已有会话绑定。 */
  agySession?: AgyProjectSessionBinding
  permissionMode: PermissionMode
  promptText: string
  variables: Record<string, string>
  model?: AgentModelConfig
  strategy: CliBackendStrategy
  executor: CliProcessExecutor
  store: CliSessionStore
  onIdle?: (sessionId: string) => void
}

/**
 * 适配器模式（Adapter Pattern）：将外部无状态 CLI 适配为标准 AgentLike。
 * 保持与 DSH 原生会话一致的事件格式（turn/start + assistant/message）与串行队列语义。
 */
export class CliAgentAdapter implements AgentLike {
  readonly session: AgentSessionLike
  private events: Array<{ seq: number; type: string; data?: unknown }> = []
  private _seq = 0
  private _status: 'idle' | 'running' = 'idle'
  private tail: Promise<void> = Promise.resolve()
  private currentTurn: Promise<void> = Promise.resolve()
  private activeAbort: AbortController | null = null
  private disposed = false
  private promptText: string
  private variables: Record<string, string>
  private permissionMode: PermissionMode
  private model?: AgentModelConfig
  private targetWorkspace?: string
  private agySession?: AgyProjectSessionBinding

  constructor(private readonly opts: CliAgentAdapterOptions) {
    this.promptText = opts.promptText
    this.variables = { ...opts.variables }
    this.permissionMode = opts.permissionMode
    this.model = opts.model
    this.targetWorkspace = opts.targetWorkspace
    this.agySession = opts.agySession !== undefined ? { ...opts.agySession } : undefined
    const self = this
    this.session = {
      get seq() {
        return self._seq
      },
      snapshotEvents() {
        return [...self.events]
      },
      append(type: string, data: Record<string, unknown>) {
        self.pushEvent(type, data)
      },
    }
  }

  get status(): 'idle' | 'running' {
    return this._status
  }

  updateContext(next: {
    promptText: string
    variables: Record<string, string>
    permissionMode: PermissionMode
    model?: AgentModelConfig
    targetWorkspace?: string
    agySession?: AgyProjectSessionBinding
  }): void {
    this.promptText = next.promptText
    this.variables = { ...next.variables }
    this.permissionMode = next.permissionMode
    this.model = next.model
    this.targetWorkspace = next.targetWorkspace
    this.agySession = next.agySession !== undefined ? { ...next.agySession } : undefined
  }

  private pushEvent(type: string, data?: unknown): void {
    this._seq += 1
    this.events.push({ seq: this._seq, type, data })
  }

  followup(input: unknown): void {
    const userText = extractFollowupText(input)
    const runTurn = async (): Promise<void> => {
      if (this.disposed) throw new Error(`agent-bot: ${this.opts.strategy.mode} CLI 会话已释放`)
      this._status = 'running'
      this.pushEvent('turn/start', { runner: this.opts.strategy.mode })
      const controller = new AbortController()
      this.activeAbort = controller
      try {
        const renderedPrompt =
          this.promptText.trim() !== ''
            ? renderPromptVariables(this.promptText, this.variables)
            : ''
        const isAgy = this.opts.strategy.mode === 'agy'
        const targetWs = this.targetWorkspace?.trim() ?? ''
        const normalizedTarget = targetWs !== '' ? normalizeProjectPathKey(targetWs) : ''
        const normalizedCwd = normalizeProjectPathKey(this.opts.cwd)
        const useTargetCwd =
          isAgy &&
          normalizedTarget !== '' &&
          normalizedTarget !== normalizedCwd &&
          existsSync(normalizedTarget)
        const execCwd = useTargetCwd ? normalizedTarget : this.opts.cwd
        const addDirs = useTargetCwd ? [this.opts.cwd] : undefined
        const storeKey = useTargetCwd ? `${this.opts.sessionId}::${normalizedTarget}` : this.opts.sessionId

        const storedExternalId = this.opts.store.get(storeKey, this.opts.strategy.mode)
        const configuredConversationId = isAgy ? this.agySession?.conversation_id : undefined
        const effectiveExternalId = configuredConversationId ?? storedExternalId
        const agyProject = isAgy && !effectiveExternalId ? this.agySession?.project : undefined
        const agyContinueLatest =
          isAgy && !effectiveExternalId && this.agySession?.continue_latest === true

        const bin = this.opts.strategy.resolveBinary()
        const args = this.opts.strategy.buildArgs({
          sessionId: this.opts.sessionId,
          externalId: effectiveExternalId,
          cwd: execCwd,
          userText,
          systemPrompt: renderedPrompt,
          permissionMode: this.permissionMode,
          model: this.model,
          agyProject,
          agyContinueLatest,
          addDirs,
        })
        if (isAgy) {
          const activeEntry: ActiveAgyTurnRecord = {
            sessionId: this.opts.sessionId,
            agentName: this.opts.agentName?.trim() || 'agent-bot',
            cwd: execCwd,
            projectName: agyProject?.trim() || basename(execCwd) || execCwd,
            ...(effectiveExternalId ? { conversationId: effectiveExternalId } : {}),
            startedAt: Date.now(),
            pid: process.pid,
          }
          mutateActiveAgyTurns((cur) => ({ ...cur, [this.opts.sessionId]: activeEntry }))
        }
        const res = await this.opts.executor.execute({
          bin,
          args,
          cwd: execCwd,
          signal: controller.signal,
        })
        if (res.exitCode !== 0) {
          const detail = (res.stderr || res.stdout).trim().slice(-400)
          throw new Error(
            `agent-bot: ${this.opts.strategy.mode} CLI 执行失败 (exit=${String(res.exitCode)})${detail ? `: ${detail}` : ''}`,
          )
        }
        const parsed = this.opts.strategy.parseOutput(
          res.stdout,
          effectiveExternalId ?? (this.opts.strategy.mode === 'grok' ? this.opts.sessionId : ''),
        )
        if (parsed.externalId) {
          this.opts.store.set(storeKey, this.opts.strategy.mode, parsed.externalId)
        }
        if (parsed.text !== '') {
          this.pushEvent('assistant/message', {
            message: { content: [{ type: 'text', text: parsed.text }] },
          })
        }
      } finally {
        if (this.opts.strategy.mode === 'agy') {
          mutateActiveAgyTurns((cur) => {
            const copy = { ...cur }
            delete copy[this.opts.sessionId]
            return copy
          })
        }
        if (this.activeAbort === controller) this.activeAbort = null
        this._status = 'idle'
        this.opts.onIdle?.(this.opts.sessionId)
      }
    }

    const turnPromise = this.tail.then(runTurn)
    this.currentTurn = turnPromise
    // 吞掉 tail 上的错误，避免单轮失败导致后续队列永久处于 rejected 状态
    this.tail = turnPromise.catch(() => undefined)
  }

  whenIdle(): Promise<void> {
    const active = this.currentTurn
    return active.finally(() => {
      if (this.currentTurn === active) {
        this.currentTurn = Promise.resolve()
      }
    })
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.activeAbort?.abort()
    this.activeAbort = null
    await this.tail.catch(() => undefined)
  }
}
