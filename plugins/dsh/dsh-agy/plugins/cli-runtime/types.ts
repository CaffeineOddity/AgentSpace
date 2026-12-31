/**
 * agy CLI 运行态监控与 Agy Hub 管理器的领域类型与可注入端口（DIP / ISP）。
 */

export type AgyOverallState = 'busy' | 'interactive' | 'idle'

export type AgyServerState = 'running' | 'inactive' | 'unavailable'

export type AgyProcessMode = 'print' | 'tui' | 'hub' | 'server' | 'other'

export interface AgyServerStatusInfo {
  state: AgyServerState
  activeTurns: number
  raw: string
}

export interface AgyProcessInfo {
  pid: number
  mode: AgyProcessMode
  processState: string
  tty: string
  suspended: boolean
  cwd: string
  projectName: string
  projectFlag?: string
  conversationId?: string
  taskSummary?: string
  elapsed: string
  command: string
}

export interface AgentBotActiveAgyEntry {
  sessionId: string
  agentName: string
  cwd: string
  projectName: string
  conversationId?: string
  startedAt: number
  pid: number
}

export interface AgyActiveProjectSummary {
  path: string
  name: string
  state: 'busy' | 'interactive'
  sources: string[]
  conversationIds: string[]
  taskSummaries: string[]
  pids: number[]
}

export interface AgyCliStatusSnapshot {
  overallState: AgyOverallState
  binary: string
  server: AgyServerStatusInfo
  processes: AgyProcessInfo[]
  agentBotActive: AgentBotActiveAgyEntry[]
  activeProjects: AgyActiveProjectSummary[]
  checkedAt: string
}

export type AgyHubState = 'stopped' | 'starting' | 'running' | 'error'

export interface AgyHubStatus {
  state: AgyHubState
  port: number
  url: string
  pid: number | null
  cwd: string
  conversationId: string
  external: boolean
  embeddable: boolean
  embedWarning: string
  startedAt: string | null
  lastError: string
  recentLogs: string[]
}

export interface AgyHubStartInput {
  port?: number
  cwd?: string
  conversationId?: string
}

export interface CommandRunResult {
  stdout: string
  stderr: string
  exitCode: number | null
}

/** 外部命令执行端口（用于解耦 agy / ps / lsof，便于单测注入假实现）。 */
export interface CommandRunnerPort {
  run(bin: string, args: string[], timeoutMs: number): Promise<CommandRunResult>
}

/** 托管子进程最小面（解耦 node:child_process.ChildProcess）。 */
export interface ManagedHubProcessLike {
  readonly pid: number | undefined
  onStdout(listener: (chunk: string) => void): void
  onStderr(listener: (chunk: string) => void): void
  onExit(listener: (code: number | null, signal: string | null) => void): void
  onError(listener: (err: Error) => void): void
  kill(signal: NodeJS.Signals): void
}

/** Hub 子进程构造端口。 */
export interface HubSpawnerPort {
  spawn(bin: string, args: string[], cwd: string): ManagedHubProcessLike
}

/** Hub 探测端口（检查本机端口是否已响应以及响应头是否允许 iframe 嵌入）。 */
export interface HubProbeResult {
  reachable: boolean
  xFrameOptions: string
  contentSecurityPolicy: string
}

export interface HubProbePort {
  probe(url: string, timeoutMs: number): Promise<HubProbeResult>
}

export interface AgyCliStatusMonitorPort {
  inspect(): Promise<AgyCliStatusSnapshot>
}

export interface AgyHubManagerPort {
  getStatus(): Promise<AgyHubStatus>
  start(input: AgyHubStartInput): Promise<AgyHubStatus>
  stop(): Promise<AgyHubStatus>
  dispose(): void
}
