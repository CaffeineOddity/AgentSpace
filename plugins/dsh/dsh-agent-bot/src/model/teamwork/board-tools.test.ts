/**
 * 看板工具单测：卡片组装 / 目标校验 / 工具注册面。
 * 工具本体多依赖 DSH scoped ctx，这里主要测纯函数面。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resetConfigCache } from '../config.js'
import { createAgent as createAgentConfig, saveAgent, touchSession, type AgentWrite } from '../agents.js'
import { buildExpertCards, hubMembers, resolveTargetWorkspace, runningExpertIds, type ExpertCard } from './board-tools.js'
import { buildRelay, getWriteFence, resetWriteFence, resolveFenceDir, taskSlotKey } from './relay.js'
import { registerBoardTools } from './board-tools.js'
import { readTask, writeTask, type TaskBoard } from './task-board.js'
import { getAgent } from '../agents.js'
import { bindSession, resetBindingsCache } from './binding.js'
import { advanceWriteQueue } from './fence.js'
import type { AgentLike, EnsureAgentInput } from '../runtime.js'

let dir: string
let prevEnv: string | undefined
let bobId = ''
let aliceId = ''

const wsOf = (n: string) => join(dir, n)

function mkAgent(name: string, over: Partial<AgentWrite> = {}): string {
  const skill = join(dir, 'skills')
  mkdirSync(skill, { recursive: true })
  writeFileSync(
    join(dir, 'skill-groups.json'),
    JSON.stringify({ designers: { id: 'designers', name: '设计组', skill_ids: ['designer'] } }),
  )
  writeFileSync(
    join(dir, 'skills-map.json'),
    JSON.stringify({
      roots: [],
      scanned_at: Date.now(),
      skills: [{ id: 'designer', name: 'designer', path: join(skill, 'design.md'), description: '擅长界面设计' }],
    }),
  )
  const wrote = saveAgent({
    id: '',
    name,
    description: name === 'Bob' ? 'Bob 描述' : '',
    workspace: wsOf(name),
    prompt: '',
    prompt_placement: 'system',
    skill_groups: name === 'Bob' ? ['designers'] : [],
    prompt_append_skills: true,
    reuse_session: true,
    session_by_sender: false,
    permission_mode: 'danger-full-access',
    session_timeout_minutes: 30,
    concurrency: 'serial',
    needs_target_workspace: name === 'Alice',
    ...over,
  })
  return wrote.agent.id
}

beforeEach(() => {
  prevEnv = process.env.AGENT_BOT_CONFIG_DIR
  dir = mkdtempSync(join(tmpdir(), 'board-tools-test-'))
  process.env.AGENT_BOT_CONFIG_DIR = dir
  resetConfigCache()
  resetBindingsCache()
  resetWriteFence()
  bobId = mkAgent('Bob')
  aliceId = mkAgent('Alice', { needs_target_workspace: true })
})

afterEach(() => {
  resetConfigCache()
  resetBindingsCache()
  resetWriteFence()
  if (prevEnv === undefined) delete process.env.AGENT_BOT_CONFIG_DIR
  else process.env.AGENT_BOT_CONFIG_DIR = prevEnv
  rmSync(dir, { recursive: true, force: true })
})

const members = () => [
  { agentId: bobId, name: 'Bob', description: 'Bob 描述' },
  { agentId: aliceId, name: 'Alice', description: '' },
]

describe('buildExpertCards', () => {
  it('按 agents.json + skills-map 补齐卡片；未落盘成员丢弃', () => {
    const cards = buildExpertCards([...members(), { agentId: 'ghost', name: '幽灵', description: '' }])
    expect(cards.length).toBe(2)
    const bob = cards.find((c) => c.agentId === bobId) as ExpertCard
    expect(bob.description).toBe('Bob 描述')
    expect(bob.needs_target_workspace).toBeUndefined()
    expect(bob.skills?.[0].name).toBe('design.md')
    const alice = cards.find((c) => c.agentId === aliceId) as ExpertCard
    expect(alice.needs_target_workspace).toBe(true)
    expect(alice.workspaceCandidates?.some((w) => w.workspace === wsOf('Bob'))).toBe(true)
  })
})

describe('open_task：把当前会话写进该单任务槽', () => {
  it('捡起 running 单后，任务槽指向当前会话（后续入站/叫醒命中同一条）', async () => {
    const tools: Array<{ name: string; execute: (a: unknown, e: unknown) => Promise<unknown> }> = []
    const ctx = {
      get: (n: string) =>
        n === 'tools' ? { register: (d: { name: string; execute: (a: unknown, e: unknown) => Promise<unknown> }) => { tools.push(d); return () => undefined } } : undefined,
      effect: () => undefined,
    }
    registerBoardTools(ctx as never, {
      conversationKeyFor: (_p, parts) => parts.group_id ?? 'local',
      agentIdentity: () => ({ agentId: bobId, agentName: 'Bob' }),
      ensureAgent: async () => ({}) as never,
      agents: () => undefined,
    })
    const openTask = tools.find((t) => t.name === 'open_task')
    if (openTask === undefined) throw new Error('open_task 未注册')
    const t: TaskBoard = {
      taskId: 'task_ot',
      taskLead: bobId,
      leadName: 'Bob',
      sender: 'alice',
      providerId: 'demo',
      sessionParts: { bot_id: 'r1', group_id: 'g1' },
      originContext: 'c',
      access: 'write',
      createdAt: 1,
      deadlineAt: 2,
      groupSnapshot: [],
      assignees: [],
      body: '',
    }
    writeTask('running', t)

    await openTask.execute({ taskId: 'task_ot' }, { agent: { id: 'sess-1' } })
    expect(getAgent(bobId)?.sessions[taskSlotKey('task_ot', bobId)]?.sessionId).toBe('sess-1')
  })
})

describe('taskSlotKey（任务槽 key 不含 sender）', () => {
  it('同一单同一 agent 一条槽；不同单/不同 agent 各自一条', () => {
    expect(taskSlotKey('task_1', 'a1')).toBe('task:task_1:a1')
    expect(taskSlotKey('task_1', 'a2')).not.toBe(taskSlotKey('task_1', 'a1'))
    expect(taskSlotKey('task_2', 'a1')).not.toBe(taskSlotKey('task_1', 'a1'))
  })
})

describe('hubMembers（路线 b：中枢全集来源）', () => {
  it('列出 agents.json 全集，不经群快照；可被 buildExpertCards 补齐技能', () => {
    const hub = hubMembers()
    const ids = hub.map((m) => m.agentId).sort()
    expect(ids).toEqual([bobId, aliceId].sort())
    expect(hub.find((m) => m.agentId === bobId)?.name).toBe('Bob')
    // 与群快照无关：全集里也有 Bob（即使没人把它放进群）
    const cards = buildExpertCards(hub)
    expect(cards.find((c) => c.agentId === bobId)?.skills?.[0].name).toBe('design.md')
  })
})

describe('runningExpertIds（运行中标记按 live 会话判，不按历史槽）', () => {
  it('只有历史槽、没有 live 会话 → 不算运行中', () => {
    touchSession(bobId, 'demo_b1_g1', 'sess-bob', 1, '')
    const agents = () => ({ get: () => undefined })
    expect(runningExpertIds([{ agentId: bobId, name: 'Bob', description: '' }], agents)).toEqual([])
  })
  it('会话 live 且 running → 算运行中；idle 不算', () => {
    touchSession(bobId, 'demo_b1_g1', 'sess-bob', 1, '')
    const members = [{ agentId: bobId, name: 'Bob', description: '' }]
    const running = () => ({ get: (id: string) => (id === 'sess-bob' ? { status: 'running' } : undefined) })
    const idle = () => ({ get: (id: string) => (id === 'sess-bob' ? { status: 'idle' } : undefined) })
    expect(runningExpertIds(members, running)).toEqual([bobId])
    expect(runningExpertIds(members, idle)).toEqual([])
  })
})

describe('resolveTargetWorkspace', () => {
  const aliceCfg = async () => {
    // 已在 beforeEach 落盘 Alice（needstarget），直接取最新副本
    const cfg = await import('../agents.js').then((m) => m.getAgent(aliceId as string))
    if (cfg === undefined) throw new Error('alice 未落盘')
    return cfg
  }
  it('needs_target_workspace=true 必填绝对路径 + 存在', async () => {
    const cfg = await aliceCfg()
    expect(resolveTargetWorkspace(cfg, undefined).ok).toBe(false)
    const proj = join(dir, 'proj')
    mkdirSync(proj, { recursive: true })
    const r = resolveTargetWorkspace(cfg, proj)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.path).toBe(proj)
  })
  it('needs_target_workspace=false 不强制 target', async () => {
    const cfg = await aliceCfg()
    const r = resolveTargetWorkspace({ ...cfg, needs_target_workspace: false }, '')
    expect(r.ok).toBe(true)
  })
})

describe('dispatch_expert：一次派发只用一个 sessionId（回归）', () => {
  /** 注册看板工具：lead 会话固定 sess-lead（Alice），专家是 Bob。收集 ensureAgent 入参与 live 会话。 */
  function registerDispatchTools() {
    const tools: Array<{ name: string; execute: (a: unknown, e: unknown) => Promise<unknown> }> = []
    const live = new Map<string, unknown>()
    const ensured: string[] = []
    const ctx = {
      get: (n: string) =>
        n === 'tools'
          ? {
              register: (d: { name: string; execute: (a: unknown, e: unknown) => Promise<unknown> }) => {
                tools.push(d)
                return () => undefined
              },
            }
          : undefined,
      effect: () => undefined,
    }
    const host = {
      ensureAgent: async (input: EnsureAgentInput): Promise<AgentLike> => {
        ensured.push(input.sessionId)
        const agent: AgentLike = {
          session: { seq: 0, snapshotEvents: () => [] },
          followup: () => undefined,
          whenIdle: async () => undefined,
        }
        live.set(input.sessionId, agent)
        return agent
      },
      agents: () => ({ get: (id: string) => live.get(id) }),
    }
    registerBoardTools(ctx as never, {
      conversationKeyFor: (_p, parts) => parts.group_id ?? 'local',
      agentIdentity: (sid) => (sid === 'sess-lead' ? { agentId: aliceId, agentName: 'Alice' } : undefined),
      ensureAgent: host.ensureAgent,
      agents: host.agents,
    })
    const dispatch = tools.find((t) => t.name === 'dispatch_expert')
    if (dispatch === undefined) throw new Error('dispatch_expert 未注册')
    return { dispatch, tools, live, ensured, host }
  }

  function dispatchTask(over: Partial<TaskBoard> = {}): TaskBoard {
    return {
      taskId: 'task_dispatch_1',
      taskLead: aliceId,
      leadName: 'Alice',
      leadSessionId: 'sess-lead',
      sender: 'boss',
      providerId: 'demo',
      sessionParts: { bot_id: 'r1', group_id: 'g1' },
      originContext: 'c',
      access: 'write',
      createdAt: 1,
      deadlineAt: 2,
      groupSnapshot: members(),
      assignees: [],
      body: '',
      ...over,
    }
  }

  it('直接启动：assignee.sessionId === 协作槽 === 传给 ensureAgent 的 sessionId', async () => {
    const { dispatch, ensured } = registerDispatchTools()
    const taskId = 'task_dispatch_1'
    writeTask('running', dispatchTask())
    bindSession('sess-lead', taskId)
    const out = (await dispatch.execute(
      { expert_id: bobId, instruction: '做 X', access: 'read' },
      { agent: { id: 'sess-lead' } },
    )) as { kind: string; sessionId: string }
    const assigned = readTask('running', taskId)?.assignees[0]?.sessionId
    expect(out.kind).toBe('running')
    expect(assigned).toBeTruthy()
    expect(out.sessionId).toBe(assigned)
    expect(ensured).toEqual([assigned]) // 旧实现 ensureAgent 拿到的是第二次 resolve 的新 uuid → 这里对不上
    expect(getAgent(bobId)?.sessions[taskSlotKey(taskId, bobId)]?.sessionId).toBe(assigned)
  })

  it('排队 wake：锁释放后用 assignee 记下的 sessionId 启动（不重新生成）', async () => {
    const proj = join(dir, 'proj-queue')
    mkdirSync(proj, { recursive: true })
    const { dispatch, live, ensured, host } = registerDispatchTools()
    live.set('sess-holder', {}) // 占着目标锁的活会话
    const taskId = 'task_dispatch_queue'
    writeTask('running', dispatchTask({ taskId, target: proj }))
    bindSession('sess-lead', taskId)
    const fenceDir = resolveFenceDir(proj, proj, wsOf('Bob'))
    const fence = getWriteFence(host.agents)
    fence.begin(fenceDir, 'sess-holder')

    const out = (await dispatch.execute(
      { expert_id: bobId, instruction: '做 X', access: 'write' },
      { agent: { id: 'sess-lead' } },
    )) as { kind: string; sessionId: string }
    expect(out.kind).toBe('waiting')
    expect(ensured).toEqual([]) // 排队时不启动
    const waiting = readTask('running', taskId)
    expect(waiting?.assignees[0]?.status).toBe('waiting')
    expect(waiting?.assignees[0]?.sessionId).toBe(out.sessionId)
    expect(getAgent(bobId)?.sessions[taskSlotKey(taskId, bobId)]?.sessionId).toBe(out.sessionId)

    fence.release(fenceDir, 'sess-holder')
    // patrol.releaseAndAdvance → advanceWriteQueue：用 assignee 记下的 sessionId 启动，不再 resolve 新 id
    await advanceWriteQueue(taskId, fenceDir, buildRelay(host))
    expect(ensured).toEqual([out.sessionId])
    const started = readTask('running', taskId)
    expect(started?.assignees[0]?.status).toBe('running')
    expect(started?.assignees[0]?.sessionId).toBe(out.sessionId)
    expect(getAgent(bobId)?.sessions[taskSlotKey(taskId, bobId)]?.sessionId).toBe(out.sessionId)
  })

  it('update_task(clear_pending) 后 interrupt 的那一路不再卡在 need_decision', async () => {
    const { tools, ensured } = registerDispatchTools()
    const updateTask = tools.find((t) => t.name === 'update_task')
    if (updateTask === undefined) throw new Error('update_task 未注册')
    const taskId = 'task_clear_pending'
    writeTask('running', dispatchTask({
      taskId,
      assignees: [{
        expertId: bobId,
        expertName: 'Bob',
        dispatchedBy: aliceId,
        dispatchedByName: 'Alice',
        sessionId: 'sess-gone',
        access: 'read',
        status: 'need_decision',
        wake: true,
      }],
      pendingHuman: {
        questions: ['专家会话没了，怎么处理这一路？继续 / 重开 / 取消'],
        askedBy: aliceId,
        askedAt: 7,
        toHuman: true,
        kind: 'interrupt',
        interruptedExpertId: bobId,
      },
    }))
    bindSession('sess-lead', taskId)
    await updateTask.execute({ clear_pending: true }, { agent: { id: 'sess-lead' } })
    const after = readTask('running', taskId)
    expect(after?.pendingHuman).toBeUndefined()
    expect(after?.assignees[0]?.status).toBe('idle') // 旧实现清完仍是 need_decision → 永远收不了口
    expect(ensured).toEqual([]) // 清待决不重启、不叫醒
  })
})
