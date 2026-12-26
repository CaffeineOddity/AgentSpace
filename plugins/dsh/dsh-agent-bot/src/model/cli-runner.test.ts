/**
 * Spec 19 专项单测：run-agent 多引擎（dsh | agy | grok）
 * 覆盖策略参数构造、JSON/纯文本解析、跨轮会话续接、失败恢复、配置级联、RPC 与招聘 CLI。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { saveAgent, getAgent } from './agents.js'
import {
  AgyCliStrategy,
  GrokCliStrategy,
  type CliExecRequest,
  type CliProcessExecutor,
} from './cli-runner.js'
import {
  DEFAULT_RUN_AGENT,
  loadConfig,
  matchAgyProjectSession,
  parseAgySessionBinding,
  parseRunAgent,
  resetConfigCache,
  resolveAgyProjectSession,
  resolveRunAgent,
  saveConfig,
} from './config.js'
import { resetBindingsCache } from './teamwork/binding.js'
import { resetInboundCache } from './teamwork/inbound.js'
import { handleRpc, type AgentBotRpcHost } from '../viewmodel/rpc.js'
import { createAgentBotService, emptyHostServices } from '../viewmodel/service.js'

const origEnv = process.env.AGENT_BOT_CONFIG_DIR
let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-bot-run-agent-'))
  process.env.AGENT_BOT_CONFIG_DIR = dir
  resetConfigCache()
  resetBindingsCache()
  resetInboundCache()
})

afterEach(() => {
  if (origEnv === undefined) delete process.env.AGENT_BOT_CONFIG_DIR
  else process.env.AGENT_BOT_CONFIG_DIR = origEnv
  resetConfigCache()
  resetBindingsCache()
  resetInboundCache()
  rmSync(dir, { recursive: true, force: true })
})

describe('Spec 19-1: run_agent config & cascading resolution', () => {
  it('parseRunAgent 校验合法引擎并把非法或空值归一为 undefined', () => {
    expect(parseRunAgent('dsh')).toBe('dsh')
    expect(parseRunAgent(' AGY ')).toBe('agy')
    expect(parseRunAgent('grok')).toBe('grok')
    expect(parseRunAgent('')).toBeUndefined()
    expect(parseRunAgent('unknown')).toBeUndefined()
    expect(parseRunAgent(undefined)).toBeUndefined()
  })

  it('resolveRunAgent 按「单 Agent → 全局 → 默认 dsh」级联生效', () => {
    expect(resolveRunAgent(undefined, undefined)).toBe(DEFAULT_RUN_AGENT)
    expect(resolveRunAgent(undefined, 'agy')).toBe('agy')
    expect(resolveRunAgent('grok', 'agy')).toBe('grok')
    expect(resolveRunAgent('dsh', 'grok')).toBe('dsh')
  })

  it('RPC settings / saveSettings 读写全局 run_agent 并拒绝非法值', async () => {
    const host: AgentBotRpcHost = {
      listProviders: () => [],
      localAsk: async () => ({ messages: [] }),
    }
    const init = await handleRpc(host, 'settings', {})
    expect((init.value as { run_agent: string }).run_agent).toBe('dsh')

    const bad = await handleRpc(host, 'saveSettings', { run_agent: 'claude' })
    expect(bad.ok).toBe(false)

    const setAgy = await handleRpc(host, 'saveSettings', { run_agent: 'agy' })
    expect(setAgy.ok).toBe(true)
    expect((setAgy.value as { run_agent: string }).run_agent).toBe('agy')
    resetConfigCache()
    expect(loadConfig().run_agent).toBe('agy')

    const resetDsh = await handleRpc(host, 'saveSettings', { run_agent: 'dsh' })
    expect(resetDsh.ok).toBe(true)
    resetConfigCache()
    expect(loadConfig().run_agent).toBeUndefined()
  })
})

describe('Spec 19-2: AgyCliStrategy & GrokCliStrategy', () => {
  it('AgyCliStrategy 正确构造首轮/续接参数并解析 JSON 与纯文本输出', () => {
    const strategy = new AgyCliStrategy()
    const firstArgs = strategy.buildArgs({
      sessionId: 's1',
      cwd: '/tmp/ws',
      userText: '帮我写个计划',
      systemPrompt: '你是独立开发 CEO',
      permissionMode: 'danger-full-access',
      model: { provider: 'agy', model: 'gemini-4-neon' },
    })
    expect(firstArgs[0]).toBe('--print')
    expect(firstArgs[1]).toContain('[System Instructions]\n你是独立开发 CEO')
    expect(firstArgs[1]).toContain('[User Message]\n帮我写个计划')
    expect(firstArgs).toContain('--output-format')
    expect(firstArgs).toContain('json')
    expect(firstArgs).toContain('--dangerously-skip-permissions')
    expect(firstArgs).toContain('--model')
    expect(firstArgs).toContain('gemini-4-neon')
    expect(firstArgs).not.toContain('--conversation')

    const secondArgs = strategy.buildArgs({
      sessionId: 's1',
      externalId: 'conv-uuid-999',
      cwd: '/tmp/ws',
      userText: '继续第二步',
      systemPrompt: '你是独立开发 CEO',
      permissionMode: 'workspace-write',
    })
    expect(secondArgs[1]).toBe('继续第二步')
    expect(secondArgs).toContain('--conversation')
    expect(secondArgs).toContain('conv-uuid-999')
    expect(secondArgs).toContain('--mode')
    expect(secondArgs).toContain('accept-edits')

    const parsedNoisy = strategy.parseOutput(
      'Starting embedded server...\n{"conversation_id":"conv-uuid-999","status":"SUCCESS","response":"计划已就绪"}',
      '',
    )
    expect(parsedNoisy).toEqual({ text: '计划已就绪', externalId: 'conv-uuid-999' })

    const parsedPlain = strategy.parseOutput('纯文本输出', 'fallback-id')
    expect(parsedPlain).toEqual({ text: '纯文本输出', externalId: 'fallback-id' })
  })

  it('GrokCliStrategy 正确构造首轮/续接参数并映射权限与模型', () => {
    const strategy = new GrokCliStrategy()
    const firstArgs = strategy.buildArgs({
      sessionId: 'sess-g1',
      cwd: '/tmp/ws',
      userText: '检查代码',
      systemPrompt: '严谨的架构师',
      permissionMode: 'danger-full-access',
      model: { provider: 'xai', model: 'grok-4.7' },
    })
    expect(firstArgs).toEqual([
      '-p', '检查代码',
      '--output-format', 'json',
      '--cwd', '/tmp/ws',
      '-s', 'sess-g1',
      '--rules', '严谨的架构师',
      '--permission-mode', 'bypassPermissions',
      '--always-approve',
      '-m', 'grok-4.7',
    ])

    const secondArgs = strategy.buildArgs({
      sessionId: 'sess-g1',
      externalId: 'grok-ext-42',
      cwd: '/tmp/ws',
      userText: '修掉那个 bug',
      systemPrompt: '',
      permissionMode: 'read-only',
    })
    expect(secondArgs).toContain('-r')
    expect(secondArgs).toContain('grok-ext-42')
    expect(secondArgs).toContain('--permission-mode')
    expect(secondArgs).toContain('plan')

    const parsed = strategy.parseOutput('{"sessionId":"grok-ext-42","text":"已修复"}', 'sess-g1')
    expect(parsed).toEqual({ text: '已修复', externalId: 'grok-ext-42' })
  })
})

describe('Spec 19-3: CliAgentAdapter end-to-end via AgentBotService', () => {
  it('走 agy cli 时无需宿主 DSH agents 服务，支持多轮续接与错误后自动恢复', async () => {
    const ws = join(dir, 'ws-agy')
    mkdirSync(ws, { recursive: true })
    saveConfig({
      ...loadConfig(),
      prompts: {
        ceo_p: { system_prompt: '你是 CEO，负责 {{sender}} 的项目', tools: [] },
      },
    })
    const { agent } = saveAgent({
      id: '',
      name: 'AGY 研发',
      slug: 'agy_rd',
      description: '走 agy cli',
      workspace: ws,
      prompt: 'ceo_p',
      prompt_placement: 'system',
      skill_groups: [],
      prompt_append_skills: false,
      reuse_session: true,
      session_by_sender: false,
      permission_mode: 'danger-full-access',
      session_timeout_minutes: 30,
      concurrency: 'serial',
      needs_target_workspace: false,
      run_agent: 'agy',
    })
    expect(getAgent(agent.id)?.run_agent).toBe('agy')

    const calls: CliExecRequest[] = []
    let turnIndex = 0
    const executor: CliProcessExecutor = {
      async execute(req) {
        calls.push(req)
        turnIndex += 1
        if (turnIndex === 1) {
          return {
            exitCode: 0,
            stderr: '',
            stdout: JSON.stringify({ conversation_id: 'agy-conv-101', response: '第一轮完成' }),
          }
        }
        if (turnIndex === 2) {
          return { exitCode: 1, stderr: 'quota exceeded', stdout: '' }
        }
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({ conversation_id: 'agy-conv-101', response: '第三轮恢复成功' }),
        }
      },
    }

    const svc = createAgentBotService({
      ...emptyHostServices(),
      cliExecutor: executor,
    })
    svc.registerProvider({ id: 'demo', label: '测试通道' })

    // 第 1 轮：无 externalId，注入已渲染系统提示词
    const r1 = await svc.ask({
      agentId: agent.id,
      context: '用户[boss]: 启动项目',
      meta: { traceId: 't1', providerId: 'demo', sessionParts: { chat_id: 'c1' }, sender: 'boss' },
    })
    expect(r1.messages[0]?.text).toBe('第一轮完成')
    expect(calls[0]!.args[1]).toContain('你是 CEO，负责 boss 的项目')
    expect(existsSync(join(dir, 'cli-sessions.json'))).toBe(true)

    // 第 2 轮：CLI 返回非零错误 → 抛出可读错误
    await expect(
      svc.ask({
        agentId: agent.id,
        context: '用户[boss]: 触发失败',
        meta: { traceId: 't2', providerId: 'demo', sessionParts: { chat_id: 'c1' }, sender: 'boss' },
      }),
    ).rejects.toThrow(/agy CLI 执行失败.*quota exceeded/)
    expect(calls[1]!.args).toContain('--conversation')
    expect(calls[1]!.args).toContain('agy-conv-101')

    // 第 3 轮：失败后自动恢复，仍续接同一会话
    const r3 = await svc.ask({
      agentId: agent.id,
      context: '用户[boss]: 重试一下',
      meta: { traceId: 't3', providerId: 'demo', sessionParts: { chat_id: 'c1' }, sender: 'boss' },
    })
    expect(r3.messages[0]?.text).toBe('第三轮恢复成功')
    expect(calls[2]!.args).toContain('--conversation')
    expect(calls[2]!.args).toContain('agy-conv-101')
  })

  it('单 Agent 未覆写时继承全局 run_agent=grok', async () => {
    const ws = join(dir, 'ws-grok')
    mkdirSync(ws, { recursive: true })
    saveConfig({ ...loadConfig(), run_agent: 'grok' })
    const { agent } = saveAgent({
      id: '',
      name: '增长专家',
      slug: 'growth_g',
      description: '继承全局 grok',
      workspace: ws,
      prompt: '',
      prompt_placement: 'system',
      skill_groups: [],
      prompt_append_skills: false,
      reuse_session: true,
      session_by_sender: false,
      permission_mode: 'workspace-write',
      session_timeout_minutes: 30,
      concurrency: 'serial',
      needs_target_workspace: false,
    })

    const calls: CliExecRequest[] = []
    const svc = createAgentBotService({
      ...emptyHostServices(),
      cliExecutor: {
        async execute(req) {
          calls.push(req)
          return { exitCode: 0, stderr: '', stdout: JSON.stringify({ sessionId: 'grok-s-88', text: 'Grok 方案已输出' }) }
        },
      },
    })
    const res = await svc.proactiveAsk({ agentId: agent.id, prompt: '生成今日增长实验' })
    expect(res.ok).toBe(true)
    expect(res.text).toBe('Grok 方案已输出')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args).toContain('--permission-mode')
    expect(calls[0]!.args).toContain('acceptEdits')
    expect(readFileSync(join(dir, 'cli-sessions.json'), 'utf8')).toContain('grok-s-88')
  })

  it('manage-agents.mjs 支持 --run-agent agy|grok|dsh|default', () => {
    const script = resolve(process.cwd(), 'src/builtin-skills/agent-hiring/scripts/manage-agents.mjs')
    const hired = JSON.parse(execFileSync(process.execPath, [
      script, 'hire', '--name', 'CLI 研发', '--slug', 'cli_dev', '--run-agent', 'agy',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })) as {
      ok: boolean
      agent: { id: string; runAgent?: string }
    }
    expect(hired.ok).toBe(true)
    expect(hired.agent.runAgent).toBe('agy')

    const updated = JSON.parse(execFileSync(process.execPath, [
      script, 'update', '--id', hired.agent.id, '--run-agent', 'default',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })) as {
      ok: boolean
      agent: { runAgent?: string }
    }
    expect(updated.ok).toBe(true)
    expect(updated.agent.runAgent).toBeUndefined()
  })
})

describe('Spec 19-4: agy 按项目续接已有会话（项目映射 + 单 Agent 绑定）', () => {
  it('parseAgySessionBinding / matchAgyProjectSession / resolveAgyProjectSession 正确归一化与级联解析', () => {
    expect(parseAgySessionBinding({})).toBeUndefined()
    expect(parseAgySessionBinding({ continue_latest: false })).toBeUndefined()
    expect(parseAgySessionBinding({ project: ' AppA ' })).toEqual({ project: 'AppA' })
    expect(parseAgySessionBinding({ conversation_id: ' conv-1 ', continue_latest: false })).toEqual({
      conversation_id: 'conv-1',
      continue_latest: false,
    })

    const map = {
      '/tmp/proj/': { project: 'root-proj', continue_latest: true },
      '/tmp/proj/apps/web': { project: 'web-proj', conversation_id: 'conv-web' },
    }
    expect(matchAgyProjectSession('/tmp/proj', map)).toEqual({ project: 'root-proj', continue_latest: true })
    expect(matchAgyProjectSession('/tmp/proj/packages/core', map)).toEqual({
      project: 'root-proj',
      continue_latest: true,
    })
    expect(matchAgyProjectSession('/tmp/proj/apps/web/src', map)).toEqual({
      project: 'web-proj',
      conversation_id: 'conv-web',
    })

    // 带显式 targetWorkspace 时优先命中目标项目的全局映射，不混入单 Agent 的其他项目会话
    expect(
      resolveAgyProjectSession('/tmp/proj/apps/web', '/tmp/ws', { project: 'agent-proj', conversation_id: 'conv-agent' }, map),
    ).toEqual({ project: 'web-proj', conversation_id: 'conv-web' })

    // 未带 targetWorkspace 时单 Agent 绑定优先并可回退 workspace 全局映射
    expect(
      resolveAgyProjectSession('', '/tmp/proj', { conversation_id: 'conv-override' }, map),
    ).toEqual({ project: 'root-proj', continue_latest: true, conversation_id: 'conv-override' })
  })

  it('AgyCliStrategy 支持 --project / --continue / --conversation / --add-dir 与续接不重复注入系统提示词', () => {
    const strategy = new AgyCliStrategy()
    // 首轮续接已有项目最近会话（--project + --continue，不包装系统提示词）
    const contArgs = strategy.buildArgs({
      sessionId: 's1',
      cwd: '/tmp/proj-a',
      userText: '继续排查构建问题',
      systemPrompt: '你是研发专家',
      permissionMode: 'danger-full-access',
      agyProject: 'proj-a',
      agyContinueLatest: true,
      addDirs: ['/tmp/agent-ws', '/tmp/proj-a', '/tmp/agent-ws'],
    })
    expect(contArgs[0]).toBe('--print')
    expect(contArgs[1]).toBe('继续排查构建问题')
    expect(contArgs).toContain('--project')
    expect(contArgs).toContain('proj-a')
    expect(contArgs).toContain('--continue')
    expect(contArgs).not.toContain('--conversation')
    expect(contArgs.filter((a) => a === '--add-dir')).toHaveLength(1)
    expect(contArgs).toContain('/tmp/agent-ws')

    // 指定 project 但显式不续接已有会话（continue_latest=false → 新建会话，注入系统提示词）
    const freshInProj = strategy.buildArgs({
      sessionId: 's2',
      cwd: '/tmp/proj-a',
      userText: '从零设计模块',
      systemPrompt: '你是架构师',
      permissionMode: 'workspace-write',
      agyProject: 'proj-a',
      agyContinueLatest: false,
    })
    expect(freshInProj[1]).toContain('[System Instructions]\n你是架构师')
    expect(freshInProj).toContain('--project')
    expect(freshInProj).not.toContain('--continue')

    // 已有 conversation_id：仅传 --conversation，不再传 --project / --continue
    const exactArgs = strategy.buildArgs({
      sessionId: 's3',
      externalId: 'conv-exact-77',
      cwd: '/tmp/proj-a',
      userText: '补充测试',
      systemPrompt: '你是研发专家',
      permissionMode: 'read-only',
      agyProject: 'proj-a',
      agyContinueLatest: true,
    })
    expect(exactArgs[1]).toBe('补充测试')
    expect(exactArgs).toContain('--conversation')
    expect(exactArgs).toContain('conv-exact-77')
    expect(exactArgs).not.toContain('--project')
    expect(exactArgs).not.toContain('--continue')
  })

  it('RPC settings / saveSettings 读写并校验 agy_project_sessions', async () => {
    const host: AgentBotRpcHost = {
      listProviders: () => [],
      localAsk: async () => ({ messages: [] }),
    }
    const bad = await handleRpc(host, 'saveSettings', {
      agy_project_sessions: { '/tmp/empty': { continue_latest: false } },
    })
    expect(bad.ok).toBe(false)

    const saved = await handleRpc(host, 'saveSettings', {
      agy_project_sessions: {
        '/tmp/app-a/': { project: 'app-a', continue_latest: true },
        '/tmp/app-b': { conversation_id: 'conv-b-001' },
      },
    })
    expect(saved.ok).toBe(true)
    resetConfigCache()
    expect(loadConfig().agy_project_sessions).toEqual({
      '/tmp/app-a': { project: 'app-a', continue_latest: true },
      '/tmp/app-b': { conversation_id: 'conv-b-001' },
    })

    const cleared = await handleRpc(host, 'saveSettings', { agy_project_sessions: {} })
    expect(cleared.ok).toBe(true)
    resetConfigCache()
    expect(loadConfig().agy_project_sessions).toBeUndefined()
  })

  it('端到端按目标项目切到对应 agy 已有会话（显式 conversation_id 与首轮 --project --continue → 次轮 --conversation）', async () => {
    const ws = join(dir, 'ws-expert')
    const projA = join(dir, 'proj-a')
    const projB = join(dir, 'proj-b')
    mkdirSync(ws, { recursive: true })
    mkdirSync(projA, { recursive: true })
    mkdirSync(projB, { recursive: true })

    saveConfig({
      ...loadConfig(),
      agy_project_sessions: {
        [projA]: { project: 'Antigravity-A', conversation_id: 'conv-existing-a' },
        [projB]: { project: 'Antigravity-B', continue_latest: true },
      },
    })

    const { agent } = saveAgent({
      id: '',
      name: '跨项目研发',
      slug: 'multi_proj_rd',
      description: '按项目续接 agy 会话',
      workspace: ws,
      prompt: '',
      prompt_placement: 'system',
      skill_groups: [],
      prompt_append_skills: false,
      reuse_session: true,
      session_by_sender: false,
      permission_mode: 'danger-full-access',
      session_timeout_minutes: 30,
      concurrency: 'serial',
      needs_target_workspace: true,
      run_agent: 'agy',
    })

    const calls: CliExecRequest[] = []
    const svc = createAgentBotService({
      ...emptyHostServices(),
      cliExecutor: {
        async execute(req) {
          calls.push(req)
          if (req.cwd === projA) {
            return { exitCode: 0, stderr: '', stdout: JSON.stringify({ conversation_id: 'conv-existing-a', response: '已接续项目 A 会话' }) }
          }
          return { exitCode: 0, stderr: '', stdout: JSON.stringify({ conversation_id: 'conv-latest-b', response: '已接续项目 B 最近会话' }) }
        },
      },
    })
    svc.registerProvider({ id: 'demo', label: '测试通道' })

    // 项目 A：配置了 conversation_id，首轮即直接 --conversation，cwd 切到 projA 并 --add-dir ws
    const rA = await svc.ask({
      agentId: agent.id,
      context: '检查项目 A 接口',
      targetWorkspace: projA,
      meta: { traceId: 'ta1', providerId: 'demo', sessionParts: { chat_id: 'c1' }, sender: 'boss' },
    })
    expect(rA.messages[0]?.text).toBe('已接续项目 A 会话')
    expect(calls[0]!.cwd).toBe(projA)
    expect(calls[0]!.args).toContain('--conversation')
    expect(calls[0]!.args).toContain('conv-existing-a')
    expect(calls[0]!.args).toContain('--add-dir')
    expect(calls[0]!.args).toContain(ws)

    // 项目 B 第 1 轮：无 conversation_id → --project Antigravity-B --continue，并记住返回的 conv-latest-b
    const rB1 = await svc.ask({
      agentId: agent.id,
      context: '检查项目 B 接口',
      targetWorkspace: projB,
      meta: { traceId: 'tb1', providerId: 'demo', sessionParts: { chat_id: 'c1' }, sender: 'boss' },
    })
    expect(rB1.messages[0]?.text).toBe('已接续项目 B 最近会话')
    expect(calls[1]!.cwd).toBe(projB)
    expect(calls[1]!.args).toContain('--project')
    expect(calls[1]!.args).toContain('Antigravity-B')
    expect(calls[1]!.args).toContain('--continue')
    expect(calls[1]!.args).toContain('--add-dir')
    expect(calls[1]!.args).toContain(ws)

    // 项目 B 第 2 轮：自动切为精确 --conversation conv-latest-b，不再带 --continue / --project
    await svc.ask({
      agentId: agent.id,
      context: '继续修掉项目 B 的报错',
      targetWorkspace: projB,
      meta: { traceId: 'tb2', providerId: 'demo', sessionParts: { chat_id: 'c1' }, sender: 'boss' },
    })
    expect(calls[2]!.cwd).toBe(projB)
    expect(calls[2]!.args).toContain('--conversation')
    expect(calls[2]!.args).toContain('conv-latest-b')
    expect(calls[2]!.args).not.toContain('--continue')
    expect(calls[2]!.args).not.toContain('--project')
  })

  it('零配置自动按项目目录识别并各自新开独立 agy 会话（不填映射、默认不传 --continue）', async () => {
    const ws = join(dir, 'ws-auto')
    const projA = join(dir, 'auto-proj-a')
    const projB = join(dir, 'auto-proj-b')
    mkdirSync(ws, { recursive: true })
    mkdirSync(projA, { recursive: true })
    mkdirSync(projB, { recursive: true })

    const { agent } = saveAgent({
      id: '',
      name: '自动分项目研发',
      slug: 'auto_proj_rd',
      description: '零配置自动按项目隔离 agy 会话',
      workspace: ws,
      prompt: '',
      prompt_placement: 'system',
      skill_groups: [],
      prompt_append_skills: false,
      reuse_session: true,
      session_by_sender: false,
      permission_mode: 'danger-full-access',
      session_timeout_minutes: 30,
      concurrency: 'serial',
      needs_target_workspace: false,
      run_agent: 'agy',
    })

    const calls: CliExecRequest[] = []
    const svc = createAgentBotService({
      ...emptyHostServices(),
      cliExecutor: {
        async execute(req) {
          calls.push(req)
          if (req.cwd === projA) {
            return { exitCode: 0, stderr: '', stdout: JSON.stringify({ conversation_id: 'auto-conv-a', response: '项目 A 独立会话' }) }
          }
          return { exitCode: 0, stderr: '', stdout: JSON.stringify({ conversation_id: 'auto-conv-b', response: '项目 B 独立会话' }) }
        },
      },
    })
    svc.registerProvider({ id: 'demo', label: '测试通道' })

    // 同一通道会话先后切到 projA、projB，再切回 projA：零配置自动切 cwd 并隔离 conversation_id
    await svc.ask({
      agentId: agent.id,
      context: '分析项目 A',
      targetWorkspace: projA,
      meta: { traceId: 'z1', providerId: 'demo', sessionParts: { chat_id: 'same-chat' }, sender: 'boss' },
    })
    await svc.ask({
      agentId: agent.id,
      context: '分析项目 B',
      targetWorkspace: projB,
      meta: { traceId: 'z2', providerId: 'demo', sessionParts: { chat_id: 'same-chat' }, sender: 'boss' },
    })
    await svc.ask({
      agentId: agent.id,
      context: '继续项目 A',
      targetWorkspace: projA,
      meta: { traceId: 'z3', providerId: 'demo', sessionParts: { chat_id: 'same-chat' }, sender: 'boss' },
    })

    // 第 1 轮 projA：自动切 cwd=projA + --add-dir ws，新开独立会话（不传 --continue / --conversation）
    expect(calls[0]!.cwd).toBe(projA)
    expect(calls[0]!.args).toContain('--add-dir')
    expect(calls[0]!.args).toContain(ws)
    expect(calls[0]!.args).not.toContain('--continue')
    expect(calls[0]!.args).not.toContain('--conversation')

    // 第 2 轮 projB：自动切 cwd=projB，新开另一条独立会话（不复用 projA 的 auto-conv-a）
    expect(calls[1]!.cwd).toBe(projB)
    expect(calls[1]!.args).not.toContain('--conversation')
    expect(calls[1]!.args).not.toContain('auto-conv-a')

    // 第 3 轮回到 projA：自动续接 auto-conv-a
    expect(calls[2]!.cwd).toBe(projA)
    expect(calls[2]!.args).toContain('--conversation')
    expect(calls[2]!.args).toContain('auto-conv-a')
  })

  it('manage-agents.mjs 支持 --agy-project / --agy-conversation / --agy-continue', () => {
    const script = resolve(process.cwd(), 'src/builtin-skills/agent-hiring/scripts/manage-agents.mjs')
    const hired = JSON.parse(execFileSync(process.execPath, [
      script, 'hire', '--name', 'AGY 项目助手', '--slug', 'agy_proj_bot',
      '--run-agent', 'agy', '--agy-project', 'AgentSpace', '--agy-continue', 'true',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })) as {
      ok: boolean
      agent: { id: string; agySession?: { project?: string; continue_latest?: boolean; conversation_id?: string } }
    }
    expect(hired.ok).toBe(true)
    expect(hired.agent.agySession).toEqual({ project: 'AgentSpace', continue_latest: true })

    const updated = JSON.parse(execFileSync(process.execPath, [
      script, 'update', '--id', hired.agent.id, '--agy-conversation', 'conv-fixed-9',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })) as {
      ok: boolean
      agent: { agySession?: { project?: string; continue_latest?: boolean; conversation_id?: string } }
    }
    expect(updated.agent.agySession).toEqual({
      project: 'AgentSpace',
      continue_latest: true,
      conversation_id: 'conv-fixed-9',
    })

    const cleared = JSON.parse(execFileSync(process.execPath, [
      script, 'update', '--id', hired.agent.id,
      '--agy-project', 'default', '--agy-conversation', 'default', '--agy-continue', 'false',
    ], { env: { ...process.env, AGENT_BOT_CONFIG_DIR: dir }, encoding: 'utf8' })) as {
      ok: boolean
      agent: { agySession?: unknown }
    }
    expect(cleared.agent.agySession).toBeUndefined()
  })
})
