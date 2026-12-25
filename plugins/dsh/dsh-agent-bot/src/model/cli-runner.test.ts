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
  parseRunAgent,
  resetConfigCache,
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
