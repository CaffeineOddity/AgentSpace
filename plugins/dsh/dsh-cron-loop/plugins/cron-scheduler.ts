// 项目级调度：工厂分配会话标识，Host 持有 live Agent 的短租约。
// 每轮执行前固定模型/权限；退出/取消后释放私有的 Agent，不手写宿主的内部模型事件。
import { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-store'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/cordis-plugin-timer'
import { computeNextRun, matches, parseCron } from './lib/cron-core.ts'
import { summarizeOwnedOutcome, waitIdleOrTimeout } from './lib/agent-run.ts'
import { ModelPool } from './lib/model-pool.ts'
import type { ModelSelection } from './lib/model-pool.ts'
import type { CronDeliverTarget, CronJobRecord, CronRunRecord } from './cron-store.ts'
import { normalizeAgentBotId, normalizeCwd, normalizeDeliverTarget, normalizeModel } from './cron-store.ts'
import { CronAgents, configureAgent, registerSessionWorkspace } from './lib/cron-session.ts'
import type {} from './cron-store.ts'

const TICK_MS = 30_000
const RUN_TIMEOUT_MS = 10 * 60_000

/** 面向 dsh-agent-bot 的鸭子类型接口（DIP：不形成包级硬依赖）。 */
interface AgentBotProactiveLike {
  proactiveAsk(req: {
    agentId?: string
    prompt: string
    traceId?: string
    sessionKey?: string
    deliverTo?: CronDeliverTarget
  }): Promise<{ ok: boolean; agentId?: string; text?: string; error?: string; delivered?: boolean }>
}

/** 尚未开始的调度动作必须可以被插件卸载取消。 */
class CancellableQueue {
  constructor(private readonly ctx: Context) {}
  private readonly items: Array<{ task: () => Promise<void>; cancelled: boolean }> = []
  private tail: Promise<void> = Promise.resolve()
  run(task: () => Promise<void>): void {
    const item = { task, cancelled: false }
    this.items.push(item)
    this.tail = this.tail.then(async () => {
      const at = this.items.indexOf(item)
      if (at !== -1) this.items.splice(at, 1)
      if (item.cancelled) return
      await task()
    }).catch(error => { this.ctx.logger.error('cron-scheduler: queued work failed: %s', error instanceof Error ? error.stack ?? error.message : String(error)) })
  }
  cancelPending(): void {
    for (const item of this.items) item.cancelled = true
    this.items.length = 0
  }
  drain(): Promise<void> { return this.tail }
}

function failureCode(code: string): boolean {
  return code === 'QUOTA' || code === 'INVALID_CREDENTIAL' || code === 'AUTH'
}

/** 权限档位由宿主 permissionPresets 写入；默认包含这些档位的配置，不直接伪造事件。 */
function configurePermission(ctx: Context, agent: Agent, mode: string): void {
  const name = mode === 'read-only' || mode === 'workspace-write' ? mode : 'danger-full-access'
  ctx.permissionPresets.set(agent.session, name)
  if (ctx.permissionPresets.current(agent.session) !== name) {
    throw new Error(`cron-scheduler: permission preset ${name} was not applied`)
  }
}

function countRun(job: CronJobRecord, succeeded: boolean): CronJobRecord['runStats'] {
  const previous = job.runStats ?? { total: 0, ok: 0 }
  return { total: previous.total + 1, ok: previous.ok + (succeeded ? 1 : 0) }
}

async function mergeJobUpdate(store: { jobs: { get(id: string): CronJobRecord | undefined }; putJob(job: CronJobRecord): Promise<void> }, id: string, patch: Partial<CronJobRecord>): Promise<void> {
  const current = store.jobs.get(id)
  if (current !== undefined) await store.putJob({ ...current, ...patch })
}

/** 每次 apply 独占所有状态，不把句柄/队列留给 reload 后的旧实例。 */
class JobRuntime {
  private readonly agents: CronAgents
  private readonly queues = new Map<string, CancellableQueue>()
  private readonly lock = new Map<string, symbol>()
  private readonly active = new Map<string, { agent: Agent; jobId: string; cancelled: boolean }>()
  private pool: ModelPool | null = null
  private readonly defaults: Context['agentDefaultModel']
  private stopping = false

  constructor(private readonly ctx: Context) {
    const root = ctx[Context.root]
    assert.notEqual(root, ctx, 'cron-scheduler requires explicitly injected services')
    const defaults = (root as unknown as { get(name: string): unknown }).get('agentDefaultModel')
    assert.notEqual(defaults, undefined, 'cron-scheduler requires host agentDefaultModel')
    this.defaults = defaults as Context['agentDefaultModel']
    this.agents = new CronAgents(ctx)
    ctx.effect(() => () => this.dispose(), 'cron-loop.shutdown')
  }

  private queue(id: string): CancellableQueue {
    let queue = this.queues.get(id)
    if (queue === undefined) {
      queue = new CancellableQueue(this.ctx)
      this.queues.set(id, queue)
    }
    return queue
  }

  async start(): Promise<void> {
    void ModelPool.load().then(pool => { if (!this.stopping) this.pool = pool }).catch(error => {
      this.ctx.logger.warn('cron-scheduler: model pool load failed: %s', error instanceof Error ? error.message : String(error))
    })
    this.ctx.effect(() => this.ctx.timer.interval(() => {
      // 给每次 tick 自己的可取消作业；长期 async 扫描不依赖另一个请求的 ctx。
      this.queue('@tick').run(() => this.tick())
    }, TICK_MS), 'cron-scheduler.tick')
  }

  async dispose(): Promise<void> {
    this.stopping = true
    for (const job of this.queues.values()) job.cancelPending()
    for (const run of this.active.values()) {
      if (!run.cancelled) {
        run.cancelled = true
        this.ctx.agents.get(run.agent.id)?.cancel({ kind: 'user' }, { keepInbox: true })
      }
    }
    await Promise.all([...this.queues.values()].map(queue => queue.drain()))
    this.active.clear()
    this.queues.clear()
  }

  trigger(jobId: string): Promise<void> {
    const job = this.ctx.cronLoopStore.jobs.get(jobId)
    if (job === undefined) throw new Error(`cron-scheduler: job ${jobId} not found`)
    if (this.lock.has(jobId)) return this.recordBreak(job)
    this.schedule(jobId, async () => {
      const latest = this.ctx.cronLoopStore.jobs.get(jobId)
      if (latest !== undefined) await this.runJob(latest)
    })
    return this.queue(jobId).drain()
  }

  private schedule(jobId: string, task: () => Promise<void>): boolean {
    if (this.stopping || this.lock.has(jobId)) return false
    const token = Symbol(jobId)
    this.lock.set(jobId, token)
    this.queue(jobId).run(async () => {
      try { await task() } finally {
        if (this.lock.get(jobId) === token) this.lock.delete(jobId)
      }
    })
    return true
  }

  private async recordBreak(job: CronJobRecord): Promise<void> {
    const now = Date.now()
    const store = this.ctx.cronLoopStore
    await store.putRun({ id: `run-${job.id}-${now}`, jobId: job.id, jobName: job.name, startedAt: now, finishedAt: now, status: 'break', summary: '上次执行仍在进行，本次触发跳过（break）' })
    await mergeJobUpdate(store, job.id, { lastRunAt: now, lastStatus: 'break', updatedAt: now })
  }

  private async tick(): Promise<void> {
    if (this.stopping) return
    const store = this.ctx.cronLoopStore
    const now = Date.now()
    if (this.pool?.isEnabled) {
      await this.pool.reload()
      this.pool.pickAvailable()
    }
    for (const job of store.listJobs()) {
      if (this.stopping) return
      if (!job.enabled) {
        if (job.nextRunAt !== undefined) await mergeJobUpdate(store, job.id, { nextRunAt: undefined })
        continue
      }
      let plan
      try { plan = parseCron(job.cron) } catch (error: unknown) {
        this.ctx.logger.error(`cron-scheduler: job ${job.id} has invalid cron "${job.cron}": ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      const next = computeNextRun(plan, new Date(now)).getTime()
      if (job.nextRunAt !== next) await mergeJobUpdate(store, job.id, { nextRunAt: next })
      if (!matches(plan, new Date(now))) continue
      if (this.lock.has(job.id)) continue
      this.schedule(job.id, async () => {
        const latest = store.jobs.get(job.id)
        if (latest !== undefined) await this.runJob(latest)
      })
    }
  }

  private async pickModel(job: CronJobRecord): Promise<{ selection?: ModelSelection; fromPool: boolean }> {
    if (job.model !== undefined) return { selection: { ...job.model, id: `${job.model.provider}/${job.model.model}` }, fromPool: false }
    if (this.pool === null) return { fromPool: false }
    await this.pool.reload()
    if (!this.pool.isEnabled) return { fromPool: false }
    const picked = this.pool.pickAvailable()
    if (picked !== null) return { selection: picked, fromPool: true }
    return { fromPool: true }
  }

  private async runJob(job: CronJobRecord): Promise<void> {
    if (this.stopping) return
    if (this.ctx.cronLoopStore.jobs.get(job.id) === undefined) return
    const store = this.ctx.cronLoopStore
    const startedAt = Date.now()
    const running: CronRunRecord = { id: `run-${job.id}-${startedAt}`, jobId: job.id, jobName: job.name, startedAt, status: 'running' }
    await store.putRun(running)
    await mergeJobUpdate(store, job.id, { lastRunAt: startedAt, lastStatus: 'running' })
    let succeeded = false
    try {
      if (job.agentBotId !== undefined && job.agentBotId.trim() !== '') {
        succeeded = await this.executeAgentBotRound(job, running, startedAt)
      } else {
        const { selection, fromPool } = await this.pickModel(job)
        if (selection === undefined && fromPool) {
          const finishedAt = Date.now()
          await store.putRun({ ...running, finishedAt, status: 'error', error: 'all models exhausted' })
          await mergeJobUpdate(store, job.id, { lastStatus: 'error', enabled: false, updatedAt: finishedAt, runStats: countRun(job, false) })
          this.ctx.logger.warn(`cron-scheduler: job ${job.id} all models exhausted, pausing`)
          return
        }
        const result = await this.executeRound(job, running, startedAt, selection)
        succeeded = result.succeeded
        if (!succeeded && result.failure !== null && fromPool && this.pool !== null && failureCode(result.failure.code)) {
          await this.pool.markExhausted(selection!.id, result.failure.code === 'INVALID_CREDENTIAL')
          const next = this.pool.pickAvailable()
          if (next === null) await mergeJobUpdate(store, job.id, { lastStatus: 'error', enabled: false, updatedAt: Date.now() })
          else {
            const retry = await this.executeRound(job, { ...running, id: `run-${job.id}-${Date.now()}` }, Date.now(), next)
            succeeded = retry.succeeded
            if (!succeeded && retry.failure !== null && failureCode(retry.failure.code)) {
              await this.pool.markExhausted(next.id, retry.failure.code === 'INVALID_CREDENTIAL')
              if (this.pool.pickAvailable() === null) await mergeJobUpdate(store, job.id, { lastStatus: 'error', enabled: false, updatedAt: Date.now() })
            }
          }
        }
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      await store.putRun({ ...running, finishedAt: Date.now(), status: 'error', error: message })
      await mergeJobUpdate(store, job.id, { lastStatus: 'error', updatedAt: Date.now(), runStats: countRun(job, false) })
      this.ctx.logger.error(`cron-scheduler: job ${job.id} failed: ${message}`)
    } finally {
      const latest = store.jobs.get(job.id)
      if (succeeded && latest?.enabled && !this.stopping) {
        if (latest.continuous === true) {
          this.lock.delete(job.id)
          this.schedule(job.id, async () => {
            const next = store.jobs.get(job.id)
            if (next !== undefined) await this.runJob(next)
          })
        }
        const targetId = latest.activateOnSuccess
        if (targetId !== undefined && targetId !== latest.id) {
          this.schedule(targetId, async () => {
            const target = store.jobs.get(targetId)
            if (target === undefined) return
            await mergeJobUpdate(store, targetId, { enabled: true, lastStatus: 'running', updatedAt: Date.now() })
            await this.runJob({ ...target, enabled: true })
          })
        }
      }
    }
  }

  /** 委托 dsh-agent-bot 的 proactiveAsk 唤醒指定智能体（可选同步推送至通道）。 */
  private async executeAgentBotRound(job: CronJobRecord, running: CronRunRecord, startedAt: number): Promise<boolean> {
    const store = this.ctx.cronLoopStore
    const root = this.ctx[Context.root] as unknown as { get(name: string): unknown }
    const bot = root.get('agentBot') as Partial<AgentBotProactiveLike> | undefined
    if (!bot || typeof bot.proactiveAsk !== 'function') {
      const finishedAt = Date.now()
      const err = 'agentBot 服务未就绪或不支持 proactiveAsk（请确认 dsh-agent-bot 已加载）'
      await store.putRun({ ...running, finishedAt, status: 'error', error: err })
      await mergeJobUpdate(store, job.id, { lastRunAt: startedAt, lastStatus: 'error', updatedAt: finishedAt, runStats: countRun(job, false) })
      return false
    }
    const sessionKey = job.newSessionPerRun === true ? `cron-${job.id}-${startedAt}` : `cron-${job.id}`
    const res = await bot.proactiveAsk({
      agentId: job.agentBotId,
      prompt: job.prompt,
      traceId: running.id,
      sessionKey,
      deliverTo: job.deliverTarget,
    })
    const finishedAt = Date.now()
    if (!res.ok) {
      const err = res.error ?? 'agentBot proactiveAsk failed'
      await store.putRun({ ...running, finishedAt, status: 'error', error: err, summary: res.text?.slice(0, 500) || undefined })
      await mergeJobUpdate(store, job.id, { lastRunAt: startedAt, lastStatus: 'error', updatedAt: finishedAt, runStats: countRun(job, false) })
      return false
    }
    const suffix = res.delivered ? '（已推送通道）' : ''
    const summary = (res.text && res.text.trim() !== '' ? res.text : `agentBot(${res.agentId ?? job.agentBotId}) 执行完成${suffix}`).slice(0, 500)
    await store.putRun({ ...running, finishedAt, status: 'ok', summary })
    await mergeJobUpdate(store, job.id, { lastRunAt: startedAt, lastStatus: 'ok', updatedAt: finishedAt, runStats: countRun(job, true) })
    return true
  }

  private async executeRound(job: CronJobRecord, running: CronRunRecord, startedAt: number, modelOverride?: ModelSelection): Promise<{ succeeded: boolean; failure: { code: string; message: string } | null }> {
    if (this.stopping) throw new Error('cron-loop: scheduler stopped')
    const store = this.ctx.cronLoopStore
    const archived = job.sessionId !== undefined && this.ctx.workspaceRegistry.archivedSessionIds.includes(SessionId(job.sessionId))
    const requested = job.newSessionPerRun === true || job.sessionId === undefined || archived ? SessionId(randomUUID()) : SessionId(job.sessionId)
    let handle: AgentHandle | undefined
    let active: { agent: Agent; jobId: string; cancelled: boolean } | undefined
    let sid: SessionId | undefined = requested
    let accepted = false
    try {
      const acquire = async () => {
        if (!this.stopping) {
          const live = this.ctx.agents.get(requested)
          if (live === undefined) {
            const owned = await this.agents.acquire(requested, job.cwd)
            if (!this.stopping) return owned
            await owned.dispose()
          }
        }
        throw new Error('cron-loop: scheduler stopped during agent acquisition')
      }
      handle = await acquire()
      const agent = handle.agent
      sid = agent.id
      active = { agent, jobId: job.id, cancelled: false }
      this.active.set(job.id, active)
      if (sid !== job.sessionId) {
        try { await registerSessionWorkspace(this.ctx, agent.session, job.cwd) } catch (error: unknown) {
          this.ctx.logger.warn(`cron-scheduler: workspace registration failed for ${sid}: ${error instanceof Error ? error.message : String(error)}`)
        }
        await mergeJobUpdate(store, job.id, { sessionId: sid })
      }
      configureAgent(agent, this.ctx, modelOverride, this.defaults)
      configurePermission(this.ctx, agent, job.permissionMode ?? 'danger-full-access')
      const pre = await waitIdleOrTimeout(agent.whenIdle(), RUN_TIMEOUT_MS)
      if (pre === 'timeout') throw new Error(`cron-scheduler: job ${job.id} agent not idle within ${RUN_TIMEOUT_MS}ms`)
      if (active.cancelled || this.stopping) throw new Error('cron-loop: cancelled before turn')
      const firstSeq = agent.session.seq
      const turn = new Promise<void>((resolve, reject) => {
        const idle = agent.whenIdle()
        try {
          agent.followup(createUserMessage({ content: [{ type: 'text', text: job.prompt }], source: { kind: 'user' } }))
          accepted = true
        } catch (error: unknown) { reject(error); return }
        void idle.then(resolve, reject)
      })
      const wait = await waitIdleOrTimeout(turn, RUN_TIMEOUT_MS)
      if (wait === 'timeout') {
        if (agent.status === 'idle') throw new Error('cron-scheduler: agent became idle before the timeout cancellation')
        agent.cancel({ kind: 'user' }, { keepInbox: true })
        await agent.whenIdle()
      }
      const events = await agent.session.readEvents(firstSeq)
      const outcome = summarizeOwnedOutcome(events, firstSeq)
      await this.ctx.sessions.flush(agent.session)
      const finishedAt = Date.now()
      if (outcome.failure !== null) {
        await store.putRun({ ...running, finishedAt, status: 'error', sessionId: sid, error: `${outcome.failure.code}: ${outcome.failure.message}`, summary: outcome.text.slice(0, 500) || undefined })
        await mergeJobUpdate(store, job.id, { lastRunAt: startedAt, lastStatus: 'error', updatedAt: finishedAt, runStats: countRun(job, false) })
        return { succeeded: false, failure: outcome.failure }
      }
      if (wait !== 'idle' || !outcome.ended || outcome.abnormal !== null) {
        const code = wait === 'timeout' ? 'TIMEOUT' : 'TURN_ABORTED'
        const reason = wait === 'timeout' ? '执行超时，agent 未在时限内结束本回合' : `回合未正常结束（${outcome.abnormal ?? 'no turn/end'}）`
        await store.putRun({ ...running, finishedAt, status: 'error', sessionId: sid, error: reason, summary: outcome.text.slice(0, 500) || undefined })
        await mergeJobUpdate(store, job.id, { lastStatus: 'error', updatedAt: finishedAt, runStats: countRun(job, false) })
        return { succeeded: false, failure: { code, message: reason } }
      }
      await store.putRun({ ...running, finishedAt, status: 'ok', sessionId: sid, summary: outcome.text.slice(0, 500) || '执行完成（无文本输出）' })
      await mergeJobUpdate(store, job.id, { lastRunAt: startedAt, lastStatus: 'ok', updatedAt: finishedAt, runStats: countRun(job, true) })
      return { succeeded: true, failure: null }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      if (active !== undefined) active.cancelled = true
      if (accepted && handle !== undefined) handle.agent.cancel({ kind: 'user' }, { keepInbox: true })
      await store.putRun({ ...running, finishedAt: Date.now(), status: 'error', sessionId: sid, error: message })
      await mergeJobUpdate(store, job.id, { lastStatus: 'error', updatedAt: Date.now(), runStats: countRun(job, false) })
      return { succeeded: false, failure: { code: this.stopping ? 'CANCELLED' : 'UNKNOWN', message } }
    } finally {
      const agent = handle?.agent
      if (handle !== undefined && active !== undefined) {
        // 先等取消的回合排干并落盘，再释放句柄，防止下一次 resume 见到 writer-held。
        if (accepted && active.cancelled) await agent!.whenIdle().then(() => {}, error => { this.ctx.logger.error('cron-scheduler: wait for cancellation failed: %s', String(error)) })
        if (this.ctx.agents.get(agent!.id) === agent) {
          await handle.dispose().catch(error => { this.ctx.logger.error('cron-scheduler: release failed: %s', String(error)) })
        }
      }
      if (active !== undefined && this.active.get(active.jobId) === active) this.active.delete(active.jobId)
    }
  }
}

export interface CronLoopScheduler { triggerJobNow(jobId: string): Promise<void> }
export const name = 'cron-scheduler'
export const inject = ['tools', 'timer', 'agents', 'sessions', 'agentPresets', 'agentDefaultModel', 'permissionPresets', 'cronLoopStore', 'workspaceRegistry']

export function apply(ctx: Context): void {
  const runtime = new JobRuntime(ctx)
  void runtime.start()
  ctx.provide('cronLoopScheduler', { triggerJobNow: (id: string) => runtime.trigger(id) })
  ctx.tools.register(defineTool({
    name: 'cron_job',
    description: [
      '管理项目级 cron 定时任务。action:',
      '- add: 新建任务（prompt 必填；cron 缺省每分钟；cwd 缺省当前项目目录）',
      '- list: 列出全部任务（id/名称/cron/启用状态/下次触发时间）',
      '- update: 修改任务（id 必填；cron/prompt/name/enabled 可选）',
      '- remove: 删除任务及其历史（id 必填）',
      '- pause / resume: 停用 / 启用任务（id 必填）',
      '- runs: 查看任务最近执行历史（id 必填）',
      '- clear_runs: 删除任务执行历史（id 必填；不指定 id 则删除全部历史）',
      '- 成功后激活另一个任务：add/update 时传 activateOnSuccess（另一个任务 id）；本任务成功后目标立即进入 running 且下次触发时间顺延',
      '- 固定模型：add/update 时传 model {provider, model}；配了就绕过模型池直接用它，不配走模型池，模型池没配走 DSH 默认',
      '- 联动 AgentBot：add/update 时传 agentBotId（如 "default" 或 "ceo"）与可选 deliverTarget {providerId, sessionParts, sender?}，到期后将唤醒该智能体并可选推送结果至飞书等通道',
    ].join('\n'),
    parameters: {
      action: { type: 'string', enum: ['add', 'list', 'update', 'remove', 'pause', 'resume', 'runs', 'clear_runs'], required: true, description: '要执行的动作' },
      id: { type: 'string', description: '任务 id（add 之外必填）' },
      cron: { type: 'string', description: '5 段 cron 表达式' },
      prompt: { type: 'string', description: '任务说明' },
      name: { type: 'string', description: '展示名' },
      cwd: { type: 'string', description: '任务归属目录（add 可选；缺省为当前项目目录）' },
      enabled: { type: 'boolean', description: '启用状态' },
      permissionMode: { type: 'string', enum: ['read-only', 'workspace-write', 'danger-full-access'], description: '权限模式（缺省 danger-full-access；read-only/workspace-write 会弹审批，不适合无人值守）' },
      continuous: { type: 'boolean', description: '连续执行（缺省 false；true 时成功后立即续跑下一轮，不等 cron 触发）' },
      newSessionPerRun: { type: 'boolean', description: '每轮新会话（缺省 false 沿用同一会话）' },
      activateOnSuccess: { type: 'string', description: '成功后立即激活的另一个任务 id（进入 running，下次触发时间顺延；缺省不激活）' },
      model: { type: 'object', additionalProperties: false, properties: { provider: { type: 'string', description: 'DSH provider 路由（如 deepseek-official、xai、volcengine）' }, model: { type: 'string', description: '模型 id（如 deepseek-flash、grok-4.7、ark-code-latest）' } }, description: '本任务固定的模型；配了绕过模型池，不配走模型池/DSH 默认' },
      agentBotId: { type: 'string', description: '可选：委托 dsh-agent-bot 唤醒的 agentId（填 "default" 使用全局默认大脑，如内置 CEO）' },
      deliverTarget: { type: 'object', additionalProperties: false, properties: { providerId: { type: 'string', description: '通道 providerId（如 lark:<botId>）' }, sessionParts: { type: 'object', additionalProperties: true, properties: {}, description: '目标会话键值对（如 {"chat_id":"oc_xxx"}）' }, sender: { type: 'string', description: '可选发件人标识' } }, description: '可选：配合 agentBotId 使用，把本轮结果主动推送至目标通道' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, exec) {
      const store = ctx.cronLoopStore
      const action = args.action as string
      const id = typeof args.id === 'string' ? args.id : undefined
      if (action === 'list') {
        const jobs = store.listJobs()
        if (jobs.length === 0) return '暂无定时任务'
        return ['id | 状态 | cron | 下次触发 | 目录 | 名称', ...jobs.map(job => {
          const next = job.nextRunAt !== undefined ? new Date(job.nextRunAt).toLocaleString() : '—'
          const stats = job.runStats !== undefined ? ` (${job.runStats.ok}/${job.runStats.total})` : ''
          return `${job.id} | ${job.enabled ? '✅' : '⏸'} | ${job.cron} | 下次: ${next} | ${job.cwd} | ${job.name}${stats}`
        })].join('\n')
      }
      if (action === 'add') {
        const prompt = typeof args.prompt === 'string' ? args.prompt : ''
        if (prompt === '') throw new Error('cron_job add: prompt is required')
        const sessionCwd = (exec as unknown as { agent?: { session: { header: { cwd?: string } } } }).agent?.session.header.cwd
        const cwd = typeof args.cwd === 'string' && args.cwd !== '' ? args.cwd : sessionCwd
        if (cwd === undefined || cwd === '') throw new Error('cron_job add: cwd is required when the current session has no project directory')
        const job = await createJob(ctx, { prompt, cwd, cron: typeof args.cron === 'string' ? args.cron : '* * * * *', name: typeof args.name === 'string' ? args.name : undefined,
          enabled: typeof args.enabled === 'boolean' ? args.enabled : undefined,
          permissionMode: typeof args.permissionMode === 'string' ? args.permissionMode : undefined,
          continuous: typeof args.continuous === 'boolean' ? args.continuous : undefined,
          newSessionPerRun: typeof args.newSessionPerRun === 'boolean' ? args.newSessionPerRun : undefined,
          activateOnSuccess: typeof args.activateOnSuccess === 'string' ? args.activateOnSuccess : undefined,
          model: args.model as { provider?: string; model?: string } | undefined,
          agentBotId: typeof args.agentBotId === 'string' ? args.agentBotId : undefined,
          deliverTarget: args.deliverTarget as { providerId?: string; sessionParts?: Record<string, string>; sender?: string } | undefined })
        return `已创建任务 ${job.id}「${job.name}」\ncron: ${job.cron}\n目录: ${job.cwd}\nprompt: ${job.prompt}`
      }
      if (action === 'clear_runs' && (id === undefined || id === '')) {
        return `已删除全部执行历史（${await store.deleteAllRuns()} 条）`
      }
      if (id === undefined) throw new Error(`cron_job ${action}: id is required`)
      const job = store.jobs.get(id)
      if (action === 'runs') {
        const rows = store.listRunsByJob(id, 10)
        return rows.length === 0 ? `${id} 暂无执行历史` : rows.map(run => `${new Date(run.startedAt).toLocaleString()} | ${run.status}${run.error ? ` 错误: ${run.error}` : run.summary ? ` 摘要: ${run.summary.slice(0, 120)}` : ''}`).join('\n')
      }
      if (action === 'clear_runs') return `已删除 ${id} 的执行历史（${await store.deleteRunsByJob(id)} 条）`
      if (job === undefined) throw new Error(`cron_job ${action}: job ${id} not found`)
      if (action === 'remove') return (await store.deleteJobCascade(id)) ? `已删除 ${id} 及其历史` : `任务 ${id} 不存在`
      if (action === 'pause' || action === 'resume') {
        await store.putJob({ ...job, enabled: action === 'resume', updatedAt: Date.now() })
        return `${action === 'resume' ? '已恢复' : '已暂停'} ${id}`
      }
      if (action === 'update') {
        if (typeof args.cron === 'string') parseCron(args.cron)
        await store.putJob({ ...job,
          name: typeof args.name === 'string' ? args.name : job.name, cron: typeof args.cron === 'string' ? args.cron : job.cron,
          prompt: typeof args.prompt === 'string' ? args.prompt : job.prompt, enabled: typeof args.enabled === 'boolean' ? args.enabled : job.enabled,
          continuous: typeof args.continuous === 'boolean' ? args.continuous : job.continuous,
          newSessionPerRun: typeof args.newSessionPerRun === 'boolean' ? args.newSessionPerRun : job.newSessionPerRun,
          activateOnSuccess: typeof args.activateOnSuccess === 'string' ? args.activateOnSuccess || undefined : job.activateOnSuccess,
          model: args.model === undefined ? job.model : normalizeModel(args.model as { provider?: string; model?: string }),
          agentBotId: args.agentBotId === undefined ? job.agentBotId : normalizeAgentBotId(args.agentBotId as string),
          deliverTarget: args.deliverTarget === undefined ? job.deliverTarget : normalizeDeliverTarget(args.deliverTarget as { providerId?: string; sessionParts?: Record<string, string>; sender?: string }),
          updatedAt: Date.now(),
        })
        const next = store.jobs.get(id)!
        return `已更新 ${next.id}: cron=${next.cron} enabled=${String(next.enabled)} continuous=${String(next.continuous ?? false)} newSessionPerRun=${String(next.newSessionPerRun ?? false)} activateOnSuccess=${String(next.activateOnSuccess ?? '')}`
      }
      throw new Error(`cron_job: unknown action ${action}`)
    },
  }))
}

export async function createJob(ctx: Context, input: { name?: string; cwd: string; cron: string; prompt: string; enabled?: boolean; permissionMode?: string; continuous?: boolean; newSessionPerRun?: boolean; activateOnSuccess?: string; model?: { provider?: string; model?: string }; agentBotId?: string; deliverTarget?: { providerId?: string; sessionParts?: Record<string, string>; sender?: string } }): Promise<CronJobRecord> {
  parseCron(input.cron)
  const cwd = normalizeCwd(input.cwd)
  if (cwd === '' || !cwd.startsWith('/')) throw new Error(`cron-scheduler: cwd must be an absolute path (after ~ expansion), got "${input.cwd}"`)
  const store = ctx.cronLoopStore
  const now = Date.now()
  const p2 = (n: number) => String(n).padStart(2, '0')
  const stamp = (d: Date) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`
  const d = new Date(now)
  let id = stamp(d)
  while (store.jobs.get(id) !== undefined) { d.setMilliseconds(d.getMilliseconds() + 1); id = stamp(d) }
  const job: CronJobRecord = {
    id, name: input.name || input.prompt.replace(/\s+/g, ' ').trim().slice(0, 24) || '未命名任务', cwd, cron: input.cron,
    prompt: input.prompt, enabled: input.enabled ?? true, permissionMode: input.permissionMode ?? 'danger-full-access',
    continuous: input.continuous ?? false, newSessionPerRun: input.newSessionPerRun ?? false,
    activateOnSuccess: input.activateOnSuccess || undefined, model: normalizeModel(input.model),
    agentBotId: normalizeAgentBotId(input.agentBotId),
    deliverTarget: normalizeDeliverTarget(input.deliverTarget),
    timezone: 'local', createdAt: now, updatedAt: now,
  }
  await store.putJob(job)
  return job
}
