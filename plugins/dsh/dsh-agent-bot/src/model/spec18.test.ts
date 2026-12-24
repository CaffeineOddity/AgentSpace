/**
 * Spec 18 专项单测：
 * 1. 按 Agent 独立配置模型（config / agents / runtime ensureAgent 优先级 / manage-agents CLI）
 * 2. 任务看板 RPC（listTasks / cancelTask / reconcileTask）+ 持久化日志（log-store + listLogs）+ default_agent_id 设置
 * 3. listModels 模型目录与 proactiveAsk 主动唤醒（默认大脑路由 + deliverTo 通道推送）
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { saveAgent, getAgent } from './agents.js'
import { ensureBuiltinCeo, BUILTIN_CEO_ID } from './builtin-ceo.js'
import { parseAgentModel, resetConfigCache, saveConfig, loadConfig } from './config.js'
import { appendPersistedLog, clearPersistedLogs, logFilePath, readPersistedLogs } from './log-store.js'
import { createAgentRuntime, type AgentLike, type AgentsService, type HostServices } from './runtime.js'
import { bindSession, listBindings, resetBindingsCache } from './teamwork/binding.js'
import { createTask, readTask } from './teamwork/task-board.js'
import { appendLog, handleRpc, resetLogs, type AgentBotRpcHost } from '../viewmodel/rpc.js'
import { createAgentBotService } from '../viewmodel/service.js'
import type { AgentOutboundMessage } from '../types.js'

const origEnv = process.env.AGENT_BOT_CONFIG_DIR
let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-bot-spec18-'))
  process.env.AGENT_BOT_CONFIG_DIR = dir
  resetConfigCache()
  resetBindingsCache()
  resetLogs()
  clearPersistedLogs()
})

afterEach(() => {
  if (origEnv === undefined) delete process.env.AGENT_BOT_CONFIG_DIR
  else process.env.AGENT_BOT_CONFIG_DIR = origEnv
  resetConfigCache()
  resetBindingsCache()
  rmSync(dir, { recursive: true, force: true })
})

describe('Spec 18-1: per-agent model selection', () => {
  it('parseAgentModel 校验 provider/model 非空并裁剪空白', () => {
    expect(parseAgentModel({ provider: ' xai ', model: ' grok-4.7 ' })).toEqual({ provider: 'xai', model: 'grok-4.7' })
    expect(parseAgentModel({ provider: '', model: 'grok-4.7' })).toBeUndefined()
    expect(parseAgentModel({ provider: 'xai', model: '' })).toBeUndefined()
    expect(parseAgentModel(undefined)).toBeUndefined()
  })

  it('saveAgent 持久化 model 且允许清空恢复跟随全局默认', () => {
    const ws = join(dir, 'ws-dev')
    mkdirSync(ws, { recursive: true })
    const { agent } = saveAgent({
      id: '',
      name: '研发专家',
      slug: 'dev',
      description: '写代码',
      workspace: ws,
      prompt: '',
      prompt_placement: 'system',
      skill_groups: [],
      prompt_append_skills: true,
      reuse_session: true,
      session_by_sender: false,
      permission_mode: 'danger-full-access',
      session_timeout_minutes: 30,
      concurrency: 'serial',
      needs_target_workspace: false,
      model: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
    })
    expect(agent.model).toEqual({ provider: 'deepseek-official', model: 'deepseek-reasoner' })
    resetConfigCache()
    expect(getAgent(agent.id)?.model).toEqual({ provider: 'deepseek-official', model: 'deepseek-reasoner' })

    // 清空模型 -> 恢复跟随全局默认
    saveAgent({
      ...agent,
      slug: agent.slug ?? '',
      model: undefined,
    })
    resetConfigCache()
    expect(getAgent(agent.id)?.model).toBeUndefined()
  })

  it('ensureAgent 优先使用单 Agent model 覆盖 agentDefaultModel', async () => {
    const pickedModels: Array<{ provider: string; model: string }> = []
    const agents: AgentsService = {
      get: () => undefined,
      async create(options) {
        if (options.agentOptions && typeof options.agentOptions.provider === 'string' && typeof options.agentOptions.model === 'string') {
          pickedModels.push({ provider: options.agentOptions.provider, model: options.agentOptions.model })
        }
        const fakeCtx = {
          get: () => undefined,
          provide: () => undefined,
          effect: () => undefined,
        } as unknown as Context
        if (options.setup) await options.setup(fakeCtx)
        const agent: AgentLike = {
          session: { seq: 0, snapshotEvents: () => [], append: () => undefined },
          followup: () => undefined,
          whenIdle: async () => undefined,
        }
        return { agent, async dispose() { return } }
      },
      async resume() { throw new Error('unexpected resume') },
    }
    const host: HostServices = {
      agents: () => agents,
      agentDefaultModel: () => ({ currentSelection: () => ({ provider: 'global-p', model: 'global-m' }) }),
      agentPresets: () => ({ async mount() { return } }),
      sessionPersistence: () => ({ async list() { return [] } }),
      sessions: () => undefined,
      workspaceRegistry: () => undefined,
    }
    const runtime = createAgentRuntime(host)
    // 1) 带专属模型：优先采用专属模型
    await runtime.ensureAgent({
      sessionId: 's-custom',
      cwd: dir,
      agentId: 'a1',
      agentName: '研发专家',
      permissionMode: 'danger-full-access',
      variables: {},
      model: { provider: 'xai', model: 'grok-4.7' },
    })
    // 2) 不带专属模型：回退全局默认
    await runtime.ensureAgent({
      sessionId: 's-default',
      cwd: dir,
      agentId: 'a2',
      agentName: '默认专家',
      permissionMode: 'danger-full-access',
      variables: {},
    })
    expect(pickedModels).toEqual([
      { provider: 'xai', model: 'grok-4.7' },
      { provider: 'global-p', model: 'global-m' },
    ])
  })

  it('manage-agents.mjs 支持 --model provider/model 与 default 恢复', () => {
    const script = resolve(process.cwd(), 'src/builtin-skills/agent-hiring/scripts/manage-agents.mjs')
    const out1 = execFileSync(process.execPath, [
      script, 'hire', '--name', '增长专家', '--slug', 'growth', '--model', 'xai/grok-4.7',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })
    const hired = JSON.parse(out1) as { ok: boolean; agent: { id: string; model?: { provider: string; model: string } } }
    expect(hired.ok).toBe(true)
    expect(hired.agent.model).toEqual({ provider: 'xai', model: 'grok-4.7' })

    const out2 = execFileSync(process.execPath, [
      script, 'update', '--id', hired.agent.id, '--model', 'default',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })
    const updated = JSON.parse(out2) as { ok: boolean; agent: { model?: { provider: string; model: string } } }
    expect(updated.ok).toBe(true)
    expect(updated.agent.model).toBeUndefined()
  })

  it('manage-agents.mjs 支持 list 展示技能库、--skills 自动建岗位组打软链及拦截 CEO 专属技能', () => {
    ensureBuiltinCeo()
    // 准备两个额外技能并写入 skills-map.json
    const skillA = join(dir, 'extra-skills', 'code-review')
    const skillB = join(dir, 'extra-skills', 'seo-growth')
    mkdirSync(skillA, { recursive: true })
    mkdirSync(skillB, { recursive: true })
    writeFileSync(join(skillA, 'SKILL.md'), '---\nname: code-review\ndescription: 代码审查\n---\n', 'utf8')
    writeFileSync(join(skillB, 'SKILL.md'), '---\nname: seo-growth\ndescription: 增长与SEO\n---\n', 'utf8')
    const skillsMapPath = join(dir, 'skills-map.json')
    writeFileSync(
      skillsMapPath,
      JSON.stringify({
        roots: [join(dir, 'extra-skills')],
        scanned_at: Date.now(),
        skills: [
          { id: 'agent-hiring', name: 'agent-hiring', path: join(dir, 'builtin-skills', 'agent-hiring'), description: '招聘' },
          { id: 'code-review', name: 'code-review', path: skillA, description: '代码审查' },
          { id: 'seo-growth', name: 'seo-growth', path: skillB, description: '增长与SEO' },
        ],
      }, null, 2),
      'utf8',
    )

    const script = resolve(process.cwd(), 'src/builtin-skills/agent-hiring/scripts/manage-agents.mjs')
    const listOut = JSON.parse(execFileSync(process.execPath, [script, 'list'], {
      env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir },
      encoding: 'utf8',
    })) as {
      availableSkills: Array<{ id: string; ceoOnly: boolean }>
      availableSkillGroups: Array<{ id: string; skillIds: string[]; ceoOnly: boolean }>
    }
    expect(listOut.availableSkills.find((s) => s.id === 'code-review')?.ceoOnly).toBe(false)
    expect(listOut.availableSkills.find((s) => s.id === 'agent-hiring')?.ceoOnly).toBe(true)
    expect(listOut.availableSkillGroups.find((g) => g.id === 'builtin-ceo-management')?.ceoOnly).toBe(true)

    // 1) 最小权限：禁止给普通员工分配 agent-hiring 或 builtin-ceo-management
    expect(() => execFileSync(process.execPath, [
      script, 'hire', '--name', '违规员工', '--slug', 'bad_emp', '--skills', 'agent-hiring',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, stdio: 'pipe' })).toThrow()
    expect(() => execFileSync(process.execPath, [
      script, 'hire', '--name', '违规员工2', '--slug', 'bad_emp2', '--skill-groups', 'builtin-ceo-management',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, stdio: 'pipe' })).toThrow()

    // 2) 正常按 --skills 招聘：自动创建 role_rd_dev 技能组并打工作区软链
    const hireOut = JSON.parse(execFileSync(process.execPath, [
      script, 'hire', '--name', '全栈研发', '--slug', 'rd_dev', '--skills', 'code-review',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })) as {
      ok: boolean
      agent: { id: string; workspace: string; skillGroups: string[] }
      roleSkillGroup: { id: string; skill_ids: string[] }
      linkedSkills: string[]
    }
    expect(hireOut.ok).toBe(true)
    expect(hireOut.roleSkillGroup.id).toBe('role_rd_dev')
    expect(hireOut.agent.skillGroups).toContain('role_rd_dev')
    expect(hireOut.linkedSkills).toEqual(['code-review'])
    expect(lstatSync(join(hireOut.agent.workspace, '.dsh', 'skills', 'code-review')).isSymbolicLink()).toBe(true)

    // 3) update --skills 替换并刷新软链
    const updOut = JSON.parse(execFileSync(process.execPath, [
      script, 'update', '--slug', 'rd_dev', '--skills', 'code-review,seo-growth',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })) as {
      ok: boolean
      linkedSkills: string[]
    }
    expect(updOut.ok).toBe(true)
    expect(updOut.linkedSkills.sort()).toEqual(['code-review', 'seo-growth'])
    expect(lstatSync(join(hireOut.agent.workspace, '.dsh', 'skills', 'seo-growth')).isSymbolicLink()).toBe(true)
  })
})

describe('Spec 18-2: persisted JSONL logs, task board RPC & default_agent_id settings', () => {
  it('appendLog 持久化到 logs/agent-bot.jsonl，清空内存后 listLogs 仍可按分类查询', async () => {
    appendLog('boot', 'plugin started')
    appendLog('ask', 'ask ceo -> 1 条')
    appendLog('patrol', 'patrol tick ok')
    appendPersistedLog('deliver', 'delivered to lark')
    expect(existsSync(logFilePath())).toBe(true)

    // 模拟重启清空内存日志尾
    resetLogs()
    expect(readPersistedLogs({ kind: 'patrol' })).toHaveLength(1)

    const host: AgentBotRpcHost = {
      listProviders: () => [],
      localAsk: async () => ({ messages: [] }),
    }
    const all = await handleRpc(host, 'listLogs', { limit: 50 })
    expect(all.ok).toBe(true)
    const entries = (all.value as { logs: Array<{ kind: string; line: string }> }).logs
    expect(entries.length).toBe(4)
    expect(entries[0]!.kind).toBe('deliver')

    const filtered = await handleRpc(host, 'listLogs', { kind: 'ask', limit: 50 })
    expect((filtered.value as { logs: Array<{ kind: string }> }).logs).toHaveLength(1)
  })

  it('listTasks / cancelTask / reconcileTask 管理看板任务并解绑会话', async () => {
    const task = createTask({
      taskLead: 'ceo',
      leadName: '独立开发公司 CEO',
      sender: 'boss',
      providerId: 'lark:bot1',
      sessionParts: { chat_id: 'oc_1' },
      originContext: '开发 MVP 并上线收费',
      access: 'write',
      groupSnapshot: [],
      body: '## 进度\n初始化完成',
    })
    bindSession('sess-ceo-1', task.taskId)

    let reconciled = 0
    const host: AgentBotRpcHost = {
      listProviders: () => [],
      localAsk: async () => ({ messages: [] }),
      reconcileAll: async () => { reconciled += 1 },
    }

    const listed1 = await handleRpc(host, 'listTasks', {})
    expect(listed1.ok).toBe(true)
    expect((listed1.value as { running: Array<{ taskId: string }> }).running.map((t) => t.taskId)).toEqual([task.taskId])

    const rec = await handleRpc(host, 'reconcileTask', { taskId: task.taskId })
    expect(rec.ok).toBe(true)
    expect(reconciled).toBe(1)

    const cancelled = await handleRpc(host, 'cancelTask', { taskId: task.taskId })
    expect(cancelled.ok).toBe(true)
    expect(readTask('running', task.taskId)).toBeUndefined()
    expect(readTask('cancel', task.taskId)?.taskId).toBe(task.taskId)
    expect(listBindings().filter((b) => b.taskId === task.taskId)).toHaveLength(0)
  })

  it('settings / saveSettings 读写 default_agent_id 并拒绝未知 agent', async () => {
    ensureBuiltinCeo()
    const host: AgentBotRpcHost = {
      listProviders: () => [],
      localAsk: async () => ({ messages: [] }),
    }
    const s1 = await handleRpc(host, 'settings', {})
    expect((s1.value as { default_agent_id: string }).default_agent_id).toBe(BUILTIN_CEO_ID)

    const bad = await handleRpc(host, 'saveSettings', { default_agent_id: 'non-existent' })
    expect(bad.ok).toBe(false)

    const clear = await handleRpc(host, 'saveSettings', { default_agent_id: '' })
    expect(clear.ok).toBe(true)
    expect(loadConfig().default_agent_id).toBeUndefined()

    const restore = await handleRpc(host, 'saveSettings', { default_agent_id: BUILTIN_CEO_ID })
    expect(restore.ok).toBe(true)
    expect(loadConfig().default_agent_id).toBe(BUILTIN_CEO_ID)
  })
})

describe('Spec 18-3: listModels catalog & proactiveAsk', () => {
  function fakeProactiveHost(replyText: string): HostServices {
    const live = new Map<string, AgentLike>()
    const agents: AgentsService = {
      get: (id) => live.get(id),
      async create(options) {
        const events = [
          { seq: 0, type: 'turn/start' },
          { seq: 1, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: replyText }] } } },
        ]
        const agent: AgentLike = {
          session: { seq: 0, snapshotEvents: () => events, append: () => undefined },
          followup: () => undefined,
          whenIdle: async () => undefined,
        }
        live.set(String(options.sessionId), agent)
        return { agent, async dispose() { return } }
      },
      async resume() { throw new Error('unexpected resume') },
    }
    return {
      agents: () => agents,
      agentDefaultModel: () => ({ currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }) }),
      agentPresets: () => ({ async mount() { return } }),
      sessionPersistence: () => ({ async list() { return [] } }),
      sessions: () => undefined,
      workspaceRegistry: () => undefined,
      llm: () => ({
        listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
        listConfigurableProviders: () => [{ provider: 'xai', displayName: 'xAI Grok' }],
        async listModels(id: string) {
          if (id === 'deepseek-official') return [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }]
          if (id === 'xai') return [{ id: 'grok-4.7', name: 'Grok 4.7' }]
          return []
        },
      }),
    }
  }

  it('listModels 汇总宿主 LLM 目录与默认模型', async () => {
    const svc = createAgentBotService(fakeProactiveHost('ok'))
    const catalog = await svc.listModels()
    expect(catalog.defaultModel).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expect(catalog.providers).toHaveLength(2)
    expect(catalog.providers.find((p) => p.id === 'xai')?.models[0]?.id).toBe('grok-4.7')
  })

  it('proactiveAsk 支持默认大脑路由与 deliverTo 主动推送到通道', async () => {
    ensureBuiltinCeo()
    const svc = createAgentBotService(fakeProactiveHost('今日盈利复盘：已完成付费转化链路检查。'))
    const delivered: Array<{ sessionParts: Record<string, string>; messages: AgentOutboundMessage[] }> = []
    svc.registerProvider({
      id: 'lark:ceo-bot',
      label: '飞书 CEO 机器人',
      async deliver(req) {
        delivered.push({ sessionParts: req.sessionParts, messages: req.messages })
      },
    })

    const res = await svc.proactiveAsk({
      agentId: 'default',
      prompt: '做一份今日独立开发盈利简报',
      sessionKey: 'cron-daily-brief',
      deliverTo: {
        providerId: 'lark:ceo-bot',
        sessionParts: { chat_id: 'oc_boss_group' },
      },
    })
    expect(res.ok).toBe(true)
    expect(res.agentId).toBe(BUILTIN_CEO_ID)
    expect(res.text).toContain('今日盈利复盘')
    expect(res.delivered).toBe(true)
    expect(delivered).toHaveLength(1)
    expect(delivered[0]!.sessionParts).toEqual({ chat_id: 'oc_boss_group' })
    expect(delivered[0]!.messages[0]!.text).toContain('今日盈利复盘')
  })
})
