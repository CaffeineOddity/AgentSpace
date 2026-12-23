// Host-owned Agent 句柄只租给当前轮次。执行或取消后释放，避免占用公共会话。
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { installModelSelection } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-workspace'

export class CronAgents {
  private readonly handles = new Map<SessionId, AgentHandle>()
  private readonly pending = new Map<SessionId, Promise<void>>()

  constructor(private readonly ctx: Context) {}

  private async setup(agentCtx: Context, agent: Agent): Promise<void> {
    installModelSelection(agentCtx)
    await this.ctx.agentPresets.mount(agentCtx, this.ctx.agentPresets.presetForSession(agent.session) ?? 'standard')
    agentCtx.systemPrompt.section({
      name: 'cron-loop:job', order: 1,
      text: '你是一次定时任务（cron-loop）的执行会话。按用户消息里的任务说明完成工作，产出尽量精炼的结论。',
    })
  }

  /** 已有公共 Agent 不重新占位，也不把他人的句柄当成 cron-loop 所有。 */
  async acquire(sessionId: SessionId, cwd: string): Promise<AgentHandle> {
    const live = this.ctx.agents.get(sessionId)
    if (live !== undefined) {
      const owned = this.handles.get(sessionId)
      if (owned?.agent === live) return { agent: live, dispose: () => this.release(sessionId, owned) }
      // Web 先打开的会话由它自己的 handle 持有；本轮的模型/权限写入会话后即可执行，不能销毁他人句柄。
      return { agent: live, dispose: async () => {} }
    }
    if (this.pending.has(sessionId)) throw new Error(`cron-scheduler: session ${sessionId} is already being acquired`)
    let done!: () => void
    const pending = new Promise<void>(resolve => { done = resolve })
    this.pending.set(sessionId, pending)
    try {
      const stored = await this.ctx.get('sessionPersistence')?.stat(sessionId)
      const handle = stored === undefined
        ? await this.ctx.agents.create({ sessionId, meta: { cwd }, setup: (agentCtx, agent) => this.setup(agentCtx, agent) })
        : await this.ctx.agents.resume({ resumeSessionId: sessionId, setup: (agentCtx, agent) => this.setup(agentCtx, agent) })
      this.handles.set(sessionId, handle)
      return { agent: handle.agent, dispose: () => this.release(sessionId, handle) }
    } finally {
      if (this.pending.get(sessionId) === pending) this.pending.delete(sessionId)
      done()
    }
  }

  private async release(sessionId: SessionId, owned: AgentHandle): Promise<void> {
    if (this.handles.get(sessionId) === owned) this.handles.delete(sessionId)
    await owned.dispose()
  }
}

/** 宿主可能只改默认模型配置，不自动迁移内存选择；每次开始时显式固定模型。 */
export function configureAgent(
  agent: Agent, host: Context, selection: Pick<AgentOptions, 'provider' | 'model'> | undefined,
  defaults: Pick<AgentDefaultModelConfig, 'currentSelection'>,
): void {
  assert.notEqual(agent.ctx, host, 'configureAgent requires the Agent scope and Host service')
  const selected = selection ?? defaults.currentSelection()
  const current = agent.model.current()
  if ((selected.provider && selected.model) && (current?.provider !== selected.provider || current?.model !== selected.model)) {
    agent.model.select({ provider: selected.provider!, model: selected.model! })
  }
}

/** 创建会话后显式加入项目；恢复的会话不修改分组。 */
export async function registerSessionWorkspace(ctx: Context, session: Session, cwd: string): Promise<void> {
  const workspace = await ctx.workspaceRegistry.create(cwd)
  await workspace.attachSession(session.id)
}
