/**
 * Antigravity CLI（`agy`）实时运行态监控器。
 * 聚合三路信号：
 * 1. `agy server status`（共享本地服务状态与活跃回合数）；
 * 2. 本机运行中的 `agy` 进程 + `lsof -d cwd`（识别项目目录、模式与命令行参数）；
 * 3. `dsh-agent-bot` 写入的 `agy-active.json`（识别通过 agent-bot 发起的活跃回合与所属智能体）。
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type {
  AgentBotActiveAgyEntry,
  AgyActiveProjectSummary,
  AgyCliStatusMonitorPort,
  AgyCliStatusSnapshot,
  AgyOverallState,
  AgyProcessInfo,
  AgyProcessMode,
  AgyServerStatusInfo,
  CommandRunnerPort,
  CommandRunResult,
} from './types.ts'

const NON_INTERACTIVE_SUBCOMMANDS = new Set([
  'acp',
  'agent',
  'agents',
  'changelog',
  'conversations',
  'help',
  'install',
  'login',
  'logout',
  'mcp',
  'mic-serve',
  'models',
  'plugin',
  'plugins',
  'remote-control',
  'update',
  'usage',
])

/** 解析本机 `agy` 可执行文件路径。 */
export function resolveAgyBinary(): string {
  const fromEnv = process.env.DSH_AGY_BIN?.trim() ?? ''
  if (fromEnv !== '') return fromEnv
  const localBin = join(homedir(), '.local', 'bin', 'agy')
  if (existsSync(localBin)) return localBin
  return 'agy'
}

/** 默认 `dsh-agent-bot` 活跃 agy 回合状态文件路径。 */
export function defaultAgentBotActiveFilePath(): string {
  const dir = process.env.AGENT_BOT_CONFIG_DIR?.trim()
  const base = dir && dir !== '' ? dir : join(homedir(), '.dsh', 'storages', 'agentbot')
  return join(base, 'agy-active.json')
}

/** 默认命令执行器（node:child_process.execFile，不经 shell，带超时）。 */
export const defaultCommandRunner: CommandRunnerPort = {
  run(bin: string, args: string[], timeoutMs: number): Promise<CommandRunResult> {
    return new Promise((resolvePromise) => {
      execFile(
        bin,
        args,
        { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env: process.env },
        (err, stdout, stderr) => {
          if (err === null) {
            resolvePromise({ stdout, stderr, exitCode: 0 })
            return
          }
          const code = typeof err.code === 'number' ? err.code : null
          resolvePromise({
            stdout: stdout ?? '',
            stderr: stderr || err.message,
            exitCode: code,
          })
        },
      )
    })
  },
}

/** 解析 `agy server status` 输出。 */
export function parseServerStatus(result: CommandRunResult): AgyServerStatusInfo {
  const raw = (result.stdout || result.stderr).trim()
  if (result.exitCode === null && raw === '') {
    return { state: 'unavailable', activeTurns: 0, raw: '' }
  }
  if (/ENOENT|not found/i.test(raw) && result.exitCode !== 0) {
    return { state: 'unavailable', activeTurns: 0, raw }
  }
  const statusMatch = raw.match(/status\s*:\s*([a-z0-9_-]+)/i)
  const rawStatus = statusMatch?.[1]?.toLowerCase() ?? ''
  let state: AgyServerStatusInfo['state'] = 'inactive'
  if (rawStatus === 'running' || rawStatus === 'active' || rawStatus === 'ok' || rawStatus === 'online') {
    state = 'running'
  } else if (rawStatus === 'inactive' || rawStatus === 'stopped' || rawStatus === 'not running') {
    state = 'inactive'
  } else if (result.exitCode !== 0) {
    state = 'unavailable'
  }

  let activeTurns = 0
  const turnsAfter = raw.match(/active\s+turns?\s*[:=]\s*(\d+)/i)
  const turnsBefore = raw.match(/(\d+)\s+active\s+turns?/i)
  const rawTurns = turnsAfter?.[1] ?? turnsBefore?.[1]
  if (rawTurns !== undefined) {
    const parsed = Number.parseInt(rawTurns, 10)
    if (Number.isFinite(parsed) && parsed >= 0) activeTurns = parsed
  }
  return { state, activeTurns, raw }
}

/** 轻量拆分命令行 token（支持单/双引号，避免误切带空格路径）。 */
export function tokenizeCommand(command: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!
    if (quote !== null) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current !== '') {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current !== '') tokens.push(current)
  return tokens
}

function readFlagValue(tokens: readonly string[], names: readonly string[]): string | undefined {
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    for (const name of names) {
      if (tok === name) {
        const next = tokens[i + 1]
        if (next !== undefined && !next.startsWith('-')) return next
      } else if (tok.startsWith(`${name}=`)) {
        const val = tok.slice(name.length + 1)
        if (val !== '') return val
      }
    }
  }
  return undefined
}

function hasFlag(tokens: readonly string[], names: readonly string[]): boolean {
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    for (const name of names) {
      if (tok === name || tok.startsWith(`${name}=`)) return true
    }
  }
  return false
}

function hasControllingTty(tty: string): boolean {
  const t = tty.trim()
  return t !== '' && t !== '?' && t !== '??'
}

function classifyAgyMode(tokens: readonly string[], tty: string): AgyProcessMode {
  if (hasFlag(tokens, ['--hub'])) return 'hub'
  if (hasFlag(tokens, ['--print', '-p', '--prompt'])) return 'print'
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    if (tok.startsWith('-')) {
      // agy 后台 language server / daemon 常见带 --server* / --language-server 等参数
      if (/^--(?:language-)?server(?:=|-|$)/i.test(tok)) return 'server'
      continue
    }
    if (tok === 'server') return 'server'
    if (tok === 'agentview') return 'tui'
    if (NON_INTERACTIVE_SUBCOMMANDS.has(tok)) return 'other'
    break
  }
  // 没有控制终端（tty=??）的裸后台 agy 进程不是交互式终端 TUI，归类为后台 server 驻留
  return hasControllingTty(tty) ? 'tui' : 'server'
}

function isSuspendedProcessState(processState: string): boolean {
  const head = processState.trim().charAt(0).toUpperCase()
  return head === 'T' || head === 'Z'
}

/** 从 `--print` / `-p` / `--prompt` 命令行中提取人类可读的任务内容摘要。 */
export function extractPrintTaskSummary(command: string): string | undefined {
  const tokens = tokenizeCommand(command)
  let startIdx = -1
  let inlineVal = ''
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    if (tok === '--print' || tok === '-p' || tok === '--prompt') {
      startIdx = i + 1
      break
    }
    if (tok.startsWith('--print=')) {
      inlineVal = tok.slice('--print='.length)
      break
    }
    if (tok.startsWith('--prompt=')) {
      inlineVal = tok.slice('--prompt='.length)
      break
    }
  }
  let raw = inlineVal
  if (raw === '' && startIdx >= 0) {
    const parts: string[] = []
    for (let i = startIdx; i < tokens.length; i += 1) {
      const tok = tokens[i]!
      if (tok.startsWith('--') || tok === '-r' || tok === '-p') break
      parts.push(tok)
    }
    raw = parts.join(' ')
  }
  if (raw === '') return undefined
  // 清理 ps 转义的 \012 换行与多余空白，并截去 agent-bot 附加的任务板尾部提示
  const cleaned = raw
    .replace(/\\012/g, ' ')
    .replace(/\s+/g, ' ')
    .split('——本群任务板')[0]!
    .trim()
  if (cleaned === '') return undefined
  return cleaned.length > 160 ? `${cleaned.slice(0, 160)}…` : cleaned
}

/** 解析 `ps -eo pid=,stat=,tty=,etime=,command=` 中属于 `agy` 的进程行（忽略 `agy server status` 探测自身）。 */
export function parseAgyProcessesFromPs(stdout: string): AgyProcessInfo[] {
  const out: AgyProcessInfo[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    const m = line.match(/^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.+)$/)
    if (m === null) continue
    const pid = Number.parseInt(m[1]!, 10)
    const processState = m[2]!
    const tty = m[3]!
    const elapsed = m[4]!
    const command = m[5]!.trim()
    if (!Number.isFinite(pid) || pid <= 0 || command === '') continue
    const tokens = tokenizeCommand(command)
    const bin = tokens[0] ?? ''
    if (basename(bin) !== 'agy') continue
    // 跳过 `agy server status` 探针本身
    if (tokens.includes('server') && tokens.includes('status')) continue
    const mode = classifyAgyMode(tokens, tty)
    const suspended = isSuspendedProcessState(processState)
    const projectFlag = readFlagValue(tokens, ['--project'])
    const conversationId = readFlagValue(tokens, ['--conversation', '--resume', '-r'])
    const taskSummary = mode === 'print' ? extractPrintTaskSummary(command) : undefined
    out.push({
      pid,
      mode,
      processState,
      tty,
      suspended,
      cwd: '',
      projectName: projectFlag ?? '',
      ...(projectFlag !== undefined ? { projectFlag } : {}),
      ...(conversationId !== undefined ? { conversationId } : {}),
      ...(taskSummary !== undefined ? { taskSummary } : {}),
      elapsed,
      command,
    })
  }
  return out
}

/** 解析 `lsof -a -d cwd -Fn -p <pids>` 输出，返回 `pid -> cwd`。 */
export function parseLsofCwdOutput(stdout: string): Map<number, string> {
  const result = new Map<number, string>()
  let currentPid: number | null = null
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    if (line.startsWith('p')) {
      const parsed = Number.parseInt(line.slice(1), 10)
      currentPid = Number.isFinite(parsed) && parsed > 0 ? parsed : null
    } else if (line.startsWith('n') && currentPid !== null) {
      const dir = line.slice(1).trim()
      if (dir !== '') result.set(currentPid, dir)
    }
  }
  return result
}

/** 检查进程 PID 是否仍存活。 */
export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM 说明进程存在只是无权限发信号
    return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === 'EPERM'
  }
}

/** 读取 `dsh-agent-bot` 写入的 `agy-active.json`，并剔除已退出 PID 的残留条目。 */
export function readAgentBotActiveEntries(
  filePath: string,
  isPidAlive: (pid: number) => boolean,
): AgentBotActiveAgyEntry[] {
  if (!existsSync(filePath)) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return []
  const out: AgentBotActiveAgyEntry[] = []
  for (const [sessionId, raw] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
    const o = raw as Record<string, unknown>
    const pid = typeof o.pid === 'number' && Number.isInteger(o.pid) ? o.pid : 0
    if (pid > 0 && !isPidAlive(pid)) continue
    const cwd = typeof o.cwd === 'string' ? o.cwd.trim() : ''
    const agentName = typeof o.agentName === 'string' && o.agentName.trim() !== '' ? o.agentName.trim() : 'agent-bot'
    const projectName =
      typeof o.projectName === 'string' && o.projectName.trim() !== ''
        ? o.projectName.trim()
        : (cwd !== '' ? basename(cwd) || cwd : '')
    const conversationId = typeof o.conversationId === 'string' && o.conversationId.trim() !== ''
      ? o.conversationId.trim()
      : undefined
    const startedAt = typeof o.startedAt === 'number' && Number.isFinite(o.startedAt) ? o.startedAt : 0
    out.push({
      sessionId,
      agentName,
      cwd,
      projectName,
      ...(conversationId !== undefined ? { conversationId } : {}),
      startedAt,
      pid,
    })
  }
  return out.sort((a, b) => b.startedAt - a.startedAt)
}

/** 按项目目录聚合活跃项目清单，并计算整体运行态。 */
export function summarizeCliStatus(
  server: AgyServerStatusInfo,
  processes: readonly AgyProcessInfo[],
  agentBotActive: readonly AgentBotActiveAgyEntry[],
): { overallState: AgyOverallState; activeProjects: AgyActiveProjectSummary[] } {
  const byKey = new Map<string, AgyActiveProjectSummary>()

  const upsert = (
    path: string,
    name: string,
    state: 'busy' | 'interactive',
    source: string,
    conversationId: string | undefined,
    taskSummary: string | undefined,
    pid: number | undefined,
  ): void => {
    const key = path !== '' ? path : (name !== '' ? `project:${name}` : 'unknown')
    const displayName = name !== '' ? name : (path !== '' ? basename(path) || path : '未知项目')
    const existing = byKey.get(key)
    if (existing === undefined) {
      byKey.set(key, {
        path,
        name: displayName,
        state,
        sources: [source],
        conversationIds: conversationId !== undefined ? [conversationId] : [],
        taskSummaries: taskSummary !== undefined ? [taskSummary] : [],
        pids: pid !== undefined && pid > 0 ? [pid] : [],
      })
      return
    }
    if (state === 'busy') existing.state = 'busy'
    if (!existing.sources.includes(source)) existing.sources.push(source)
    if (conversationId !== undefined && !existing.conversationIds.includes(conversationId)) {
      existing.conversationIds.push(conversationId)
    }
    if (taskSummary !== undefined && !existing.taskSummaries.includes(taskSummary)) {
      existing.taskSummaries.push(taskSummary)
    }
    if (pid !== undefined && pid > 0 && !existing.pids.includes(pid)) {
      existing.pids.push(pid)
    }
  }

  for (const entry of agentBotActive) {
    upsert(entry.cwd, entry.projectName, 'busy', `agent-bot (${entry.agentName})`, entry.conversationId, undefined, entry.pid)
  }
  for (const proc of processes) {
    if (proc.suspended) continue
    if (proc.mode === 'print') {
      upsert(proc.cwd, proc.projectName, 'busy', 'agy --print', proc.conversationId, proc.taskSummary, proc.pid)
    } else if (proc.mode === 'tui') {
      upsert(proc.cwd, proc.projectName, 'interactive', 'agy 终端 TUI', proc.conversationId, undefined, proc.pid)
    }
  }

  const activeProjects = [...byKey.values()].sort((a, b) => {
    if (a.state !== b.state) return a.state === 'busy' ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  const hasBusy =
    server.activeTurns > 0 ||
    agentBotActive.length > 0 ||
    processes.some((p) => !p.suspended && p.mode === 'print')
  const hasInteractive = processes.some((p) => !p.suspended && p.mode === 'tui')
  const overallState: AgyOverallState = hasBusy ? 'busy' : hasInteractive ? 'interactive' : 'idle'

  return { overallState, activeProjects }
}

export interface AgyCliStatusMonitorDeps {
  runner: CommandRunnerPort
  resolveBinary: () => string
  agentBotActiveFilePath: () => string
  isPidAlive: (pid: number) => boolean
  now: () => Date
}

/** Antigravity CLI 实时运行态采集器（OOP 适配外部系统）。 */
export class AgyCliStatusMonitor implements AgyCliStatusMonitorPort {
  private readonly deps: AgyCliStatusMonitorDeps

  constructor(deps: AgyCliStatusMonitorDeps) {
    this.deps = deps
  }

  async inspect(): Promise<AgyCliStatusSnapshot> {
    const binary = this.deps.resolveBinary()
    const [serverRes, psRes] = await Promise.all([
      this.deps.runner.run(binary, ['server', 'status'], 3000),
      this.deps.runner.run('ps', ['-eo', 'pid=,stat=,tty=,etime=,command='], 3000),
    ])

    const server = parseServerStatus(serverRes)
    const processes = psRes.exitCode === 0 ? parseAgyProcessesFromPs(psRes.stdout) : []

    if (processes.length > 0) {
      const pidArg = processes.map((p) => String(p.pid)).join(',')
      const lsofRes = await this.deps.runner.run('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pidArg], 3000)
      if (lsofRes.exitCode === 0 && lsofRes.stdout.trim() !== '') {
        const cwdMap = parseLsofCwdOutput(lsofRes.stdout)
        for (const proc of processes) {
          const cwd = cwdMap.get(proc.pid)
          if (cwd !== undefined && cwd !== '') {
            proc.cwd = cwd
            if (proc.projectName === '') {
              proc.projectName = basename(cwd) || cwd
            }
          }
        }
      }
    }

    const agentBotActive = readAgentBotActiveEntries(
      this.deps.agentBotActiveFilePath(),
      this.deps.isPidAlive,
    )
    const { overallState, activeProjects } = summarizeCliStatus(server, processes, agentBotActive)

    return {
      overallState,
      binary,
      server,
      processes,
      agentBotActive,
      activeProjects,
      checkedAt: this.deps.now().toISOString(),
    }
  }
}

/** 使用本机默认依赖构建监控器实例。 */
export function createDefaultAgyCliStatusMonitor(): AgyCliStatusMonitor {
  return new AgyCliStatusMonitor({
    runner: defaultCommandRunner,
    resolveBinary: resolveAgyBinary,
    agentBotActiveFilePath: defaultAgentBotActiveFilePath,
    isPidAlive: defaultIsPidAlive,
    now: () => new Date(),
  })
}
