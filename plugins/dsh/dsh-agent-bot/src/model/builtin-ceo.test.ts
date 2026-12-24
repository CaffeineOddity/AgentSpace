/**
 * 内置默认 CEO 大脑与 agent-hiring 技能自初始化及 CLI 端到端单测（specs/17）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deleteAgent } from './agents.js'
import {
  BUILTIN_CEO_ID,
  BUILTIN_CEO_PROMPT_NAME,
  BUILTIN_CEO_SKILL_GROUP_ID,
  BUILTIN_HIRING_SKILL_ID,
  ensureBuiltinCeo,
} from './builtin-ceo.js'
import { loadConfig, loadSkillsMap, resetConfigCache, saveConfig } from './config.js'
import { createAgentBotService, emptyHostServices } from '../viewmodel/service.js'

let configDir: string
let fakeHome: string
let prevEnv: string | undefined

beforeEach(() => {
  prevEnv = process.env.AGENT_BOT_CONFIG_DIR
  configDir = mkdtempSync(join(tmpdir(), 'agentbot-builtin-ceo-'))
  fakeHome = mkdtempSync(join(tmpdir(), 'agentbot-fake-home-'))
  process.env.AGENT_BOT_CONFIG_DIR = configDir
  resetConfigCache()
})

afterEach(() => {
  resetConfigCache()
  if (prevEnv === undefined) delete process.env.AGENT_BOT_CONFIG_DIR
  else process.env.AGENT_BOT_CONFIG_DIR = prevEnv
  rmSync(configDir, { recursive: true, force: true })
  rmSync(fakeHome, { recursive: true, force: true })
})

describe('ensureBuiltinCeo', () => {
  it('空目录首次引导：同步 agent-hiring 技能、建 CEO Prompt/技能组/Agent、打工作区软链并设默认大脑', () => {
    const res = ensureBuiltinCeo({ homeDir: fakeHome })
    expect(res.createdCeo).toBe(true)
    expect(res.linkedCeoSkills).toBe(true)
    expect(res.defaultAgentId).toBe(BUILTIN_CEO_ID)

    const cfg = loadConfig()
    expect(cfg.default_agent_id).toBe(BUILTIN_CEO_ID)
    expect(cfg.builtin_ceo_bootstrapped).toBe(true)
    expect(cfg.prompts[BUILTIN_CEO_PROMPT_NAME]?.system_prompt).toContain('苹果提醒事项')
    expect(cfg.skill_groups[BUILTIN_CEO_SKILL_GROUP_ID]?.skill_ids).toContain(BUILTIN_HIRING_SKILL_ID)

    const ceo = cfg.agents.find((a) => a.id === BUILTIN_CEO_ID)
    expect(ceo).toBeDefined()
    expect(ceo?.slug).toBe('ceo')
    expect(ceo?.prompt).toBe(BUILTIN_CEO_PROMPT_NAME)
    expect(ceo?.skill_groups).toContain(BUILTIN_CEO_SKILL_GROUP_ID)
    expect(existsSync(join(ceo!.workspace, 'README.md'))).toBe(true)

    const linkedSkill = join(ceo!.workspace, '.dsh', 'skills', BUILTIN_HIRING_SKILL_ID)
    expect(lstatSync(linkedSkill).isSymbolicLink()).toBe(true)
    expect(existsSync(join(linkedSkill, 'SKILL.md'))).toBe(true)
    expect(existsSync(join(linkedSkill, 'scripts', 'manage-agents.mjs'))).toBe(true)

    const skillsMap = loadSkillsMap()
    expect(skillsMap.skills.some((s) => s.id === BUILTIN_HIRING_SKILL_ID)).toBe(true)

    const svc = createAgentBotService(emptyHostServices())
    expect(svc.getDefaultAgent()?.id).toBe(BUILTIN_CEO_ID)
  })

  it('幂等且不覆盖用户修改；用户主动删除 CEO 后再次引导不强行复活', () => {
    ensureBuiltinCeo({ homeDir: fakeHome })
    const custom = loadConfig()
    custom.prompts[BUILTIN_CEO_PROMPT_NAME] = { system_prompt: '我的自定义 CEO 提示词', tools: [] }
    saveConfig(custom)

    const second = ensureBuiltinCeo({ homeDir: fakeHome })
    expect(second.createdCeo).toBe(false)
    expect(loadConfig().prompts[BUILTIN_CEO_PROMPT_NAME]?.system_prompt).toBe('我的自定义 CEO 提示词')

    deleteAgent(BUILTIN_CEO_ID)
    expect(loadConfig().agents.some((a) => a.id === BUILTIN_CEO_ID)).toBe(false)

    const third = ensureBuiltinCeo({ homeDir: fakeHome })
    expect(third.createdCeo).toBe(false)
    expect(loadConfig().agents.some((a) => a.id === BUILTIN_CEO_ID)).toBe(false)
  })
})

describe('agent-hiring CLI (manage-agents.mjs)', () => {
  it('支持 list / hire / update / retire，自动建工作区、写 prompt、打软链并阻止删除 CEO 与超编制', () => {
    const boot = ensureBuiltinCeo({ homeDir: fakeHome })
    const script = join(boot.syncedSkillsDir!, BUILTIN_HIRING_SKILL_ID, 'scripts', 'manage-agents.mjs')
    const runCli = (args: string[], extraEnv: Record<string, string> = {}) => {
      const out = execFileSync(process.execPath, [script, ...args], {
        env: { ...process.env, AGENT_BOT_CONFIG_DIR: configDir, ...extraEnv },
        encoding: 'utf8',
      })
      return JSON.parse(out) as Record<string, unknown>
    }

    // 准备一个普通研发技能及技能组（CEO 专属技能组不允许下放给普通员工）
    const rdSkillDir = join(configDir, 'custom-skills', 'rd-testing')
    mkdirSync(rdSkillDir, { recursive: true })
    writeFileSync(join(rdSkillDir, 'SKILL.md'), '---\nname: rd-testing\ndescription: 自动化测试\n---\n', 'utf8')
    const skillsMapPath = join(configDir, 'skills-map.json')
    const prevMap = JSON.parse(readFileSync(skillsMapPath, 'utf8')) as { roots: string[]; scanned_at: number; skills: unknown[] }
    writeFileSync(skillsMapPath, JSON.stringify({
      ...prevMap,
      skills: [...prevMap.skills, { id: 'rd-testing', name: 'rd-testing', path: rdSkillDir, description: '自动化测试' }],
    }, null, 2), 'utf8')
    const groupsPath = join(configDir, 'skill-groups.json')
    const prevGroups = JSON.parse(readFileSync(groupsPath, 'utf8')) as Record<string, unknown>
    writeFileSync(groupsPath, JSON.stringify({
      ...prevGroups,
      'rd-pack': { id: 'rd-pack', name: '研发工具箱', skill_ids: ['rd-testing'] },
    }, null, 2), 'utf8')

    // 1. list
    const listed = runCli(['list'])
    expect(listed.ok).toBe(true)
    expect(listed.headcount).toBe(1)

    // 2. hire 新研发员工（绑定普通技能组 rd-pack）
    const hired = runCli([
      'hire',
      '--name', '全栈研发',
      '--slug', 'fullstack_rd',
      '--desc', '负责前后端开发与发布',
      '--needs-target-workspace',
      '--skill-groups', 'rd-pack',
      '--prompt', '你是全栈研发工程师',
    ])
    expect(hired.ok).toBe(true)
    expect(hired.headcount).toBe(2)
    const hiredAgent = hired.agent as { id: string; workspace: string; prompt: string; slug: string }
    expect(hiredAgent.slug).toBe('fullstack_rd')
    expect(existsSync(hiredAgent.workspace)).toBe(true)
    expect(existsSync(join(hiredAgent.workspace, '.dsh', 'skills', 'rd-testing', 'SKILL.md'))).toBe(true)

    resetConfigCache()
    const afterHire = loadConfig()
    expect(afterHire.prompts[hiredAgent.prompt]?.system_prompt).toBe('你是全栈研发工程师')
    expect(afterHire.agents.some((a) => a.slug === 'fullstack_rd' && a.needs_target_workspace)).toBe(true)

    // 3. 编制上限保护（设 AGENT_BOT_MAX_AGENTS=2 时拒绝继续招人）
    expect(() =>
      runCli(['hire', '--name', '多余员工', '--slug', 'extra_one'], { AGENT_BOT_MAX_AGENTS: '2' }),
    ).toThrow()

    // 4. update 员工职责
    const updated = runCli(['update', '--slug', 'fullstack_rd', '--desc', '负责独立产品全栈开发与测试'])
    expect(updated.ok).toBe(true)
    resetConfigCache()
    expect(loadConfig().agents.find((a) => a.slug === 'fullstack_rd')?.description).toBe('负责独立产品全栈开发与测试')

    // 5. 拒绝 retire 默认 CEO
    expect(() => runCli(['retire', '--id', BUILTIN_CEO_ID])).toThrow()

    // 6. retire 普通员工成功
    const retired = runCli(['retire', '--slug', 'fullstack_rd'])
    expect(retired.ok).toBe(true)
    expect(retired.headcount).toBe(1)
    expect(readFileSync(join(configDir, 'agents.json'), 'utf8')).not.toContain('fullstack_rd')
  })
})
