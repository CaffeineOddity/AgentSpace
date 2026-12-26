/**
 * Spec 20 专项单测：DSH 工作区列表、项目级技能软链（含 .agents/skills）与 .gemini 全局落点。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyGlobalSkillGroupsAt, applySkillGroupsToDir } from './agents.js'
import { loadConfig, resetConfigCache, saveConfig, saveSkillsMap } from './config.js'
import { listDshWorkspaces } from './workspaces.js'
import { handleRpc, type AgentBotRpcHost } from '../viewmodel/rpc.js'

let configDir: string
let prevEnv: string | undefined

beforeEach(() => {
  prevEnv = process.env.AGENT_BOT_CONFIG_DIR
  configDir = mkdtempSync(join(tmpdir(), 'agentbot-workspaces-'))
  process.env.AGENT_BOT_CONFIG_DIR = configDir
  resetConfigCache()
})

afterEach(() => {
  resetConfigCache()
  if (prevEnv === undefined) delete process.env.AGENT_BOT_CONFIG_DIR
  else process.env.AGENT_BOT_CONFIG_DIR = prevEnv
  rmSync(configDir, { recursive: true, force: true })
})

function seedSkills(): { gitDir: string; designDir: string } {
  const skillRoot = join(configDir, 'skills')
  const gitDir = join(skillRoot, 'git-skill')
  const designDir = join(skillRoot, 'ui', 'design-skill')
  mkdirSync(gitDir, { recursive: true })
  mkdirSync(designDir, { recursive: true })
  writeFileSync(join(gitDir, 'SKILL.md'), '# Git\n', 'utf8')
  writeFileSync(join(designDir, 'SKILL.md'), '# Design\n', 'utf8')
  saveSkillsMap({
    roots: [skillRoot],
    scanned_at: 1,
    skills: [
      { id: 'git-skill', name: 'Git', path: gitDir, description: '' },
      { id: 'ui/design-skill', name: 'Design', path: designDir, description: '' },
    ],
  })
  const base = loadConfig()
  saveConfig({
    ...base,
    skill_roots: [skillRoot],
    skill_groups: {
      rd: { id: 'rd', name: '研发', skill_ids: ['git-skill'] },
      design: { id: 'design', name: '设计', skill_ids: ['ui/design-skill'] },
    },
  })
  return { gitDir, designDir }
}

describe('Spec 20: .gemini 全局落点与 .agents 项目级落点', () => {
  it('applyGlobalSkillGroupsAt 支持 .gemini 软链至 ~/.gemini/config/skills', () => {
    const { gitDir } = seedSkills()
    const fakeHome = join(configDir, 'fake-home')
    applyGlobalSkillGroupsAt('.gemini', 'global', ['rd'], fakeHome)
    const link = join(fakeHome, '.gemini', 'config', 'skills', 'git-skill')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readlinkSync(link)).toBe(gitDir)
  })

  it('applySkillGroupsToDir 支持向工作区软链 .agents/skills，收敛托管软链且不改 agents.json', () => {
    const { gitDir, designDir } = seedSkills()
    const fakeHome = join(configDir, 'fake-home')
    const projDir = join(configDir, 'my-project')
    mkdirSync(projDir, { recursive: true })

    // 预置一个非托管文件，验证不会被删除
    const agentsSkillsDir = join(projDir, '.agents', 'skills')
    mkdirSync(agentsSkillsDir, { recursive: true })
    const foreign = join(agentsSkillsDir, 'manual-keep')
    writeFileSync(foreign, 'keep', 'utf8')

    const r1 = applySkillGroupsToDir(projDir, '.agents', 'workspace', ['rd'], fakeHome)
    expect(r1.destDir).toBe(agentsSkillsDir)
    expect(r1.linked).toEqual(['git-skill'])
    expect(lstatSync(join(agentsSkillsDir, 'git-skill')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(agentsSkillsDir, 'git-skill'))).toBe(gitDir)
    expect(existsSync(foreign)).toBe(true)

    // 再次应用换为 design 组：旧托管软链 git-skill 被清理，非托管 manual-keep 保留
    const r2 = applySkillGroupsToDir(projDir, '.agents', 'workspace', ['design'], fakeHome)
    expect(r2.linked).toEqual(['design-skill'])
    expect(existsSync(join(agentsSkillsDir, 'git-skill'))).toBe(false)
    expect(lstatSync(join(agentsSkillsDir, 'design-skill')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(join(agentsSkillsDir, 'design-skill'))).toBe(designDir)
    expect(existsSync(foreign)).toBe(true)
    expect(loadConfig().agents).toEqual([])

    // 校验错误分支
    expect(() => applySkillGroupsToDir(join(configDir, 'missing'), '.agents', 'workspace', ['rd'], fakeHome)).toThrow(
      /工作区目录不存在/,
    )
    expect(() => applySkillGroupsToDir(projDir, 'dsh', 'global', ['rd'], fakeHome)).toThrow(/应用全局/)
  })
})

describe('Spec 20: listDshWorkspaces 与 RPC', () => {
  it('列出 DSH workspaceRegistry 全部工作区与已安装技能；缺 registry 时 available=false', async () => {
    seedSkills()
    const fakeHome = join(configDir, 'fake-home')
    const projA = join(configDir, 'proj-a')
    const missingB = join(configDir, 'missing-b')
    mkdirSync(projA, { recursive: true })
    applySkillGroupsToDir(projA, '.agents', 'workspace', ['rd'], fakeHome)

    const empty = await listDshWorkspaces(undefined, fakeHome)
    expect(empty).toEqual({ available: false, workspaces: [] })

    const listed = await listDshWorkspaces(
      {
        list: () => [
          {
            id: 'ws-a',
            title: '项目 A',
            path: projA,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-02T00:00:00.000Z',
            sessionIds: ['s1', 's2'],
            status: async () => 'ok',
            attachSession: async () => undefined,
          },
          {
            id: 'ws-b',
            title: '已删除目录',
            path: missingB,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            sessionIds: [],
            status: async () => 'missing-dir',
            attachSession: async () => undefined,
          },
        ],
      },
      fakeHome,
    )
    expect(listed.available).toBe(true)
    expect(listed.workspaces).toHaveLength(2)
    expect(listed.workspaces[0]).toMatchObject({
      id: 'ws-a',
      title: '项目 A',
      path: projA,
      status: 'ok',
      sessionCount: 2,
      installedSkills: { '.agents': ['git-skill'] },
    })
    expect(listed.workspaces[1]).toMatchObject({
      id: 'ws-b',
      status: 'missing-dir',
      installedSkills: {},
    })

    // RPC 端到端验证 listWorkspaces + applyWorkspaceSkillGroups
    const host: AgentBotRpcHost = {
      listProviders: () => [],
      localAsk: async () => ({ messages: [] }),
      listWorkspaces: async () => listed,
    }
    const rList = await handleRpc(host, 'listWorkspaces', {})
    expect(rList.ok).toBe(true)
    const val = rList.value as { available: boolean; workspaces: unknown[]; skill_apply: Record<string, unknown> }
    expect(val.available).toBe(true)
    expect(val.workspaces).toHaveLength(2)
    expect(val.skill_apply['.agents']).toEqual({ workspace: '{workspace}/.agents/skills' })
    expect(val.skill_apply['.gemini']).toEqual({ global: '~/.gemini/config/skills' })

    const rApply = await handleRpc(host, 'applyWorkspaceSkillGroups', {
      path: projA,
      tool: '.agents',
      slot: 'workspace',
      groupIds: ['design'],
    })
    expect(rApply.ok).toBe(true)
    expect(lstatSync(join(projA, '.agents', 'skills', 'design-skill')).isSymbolicLink()).toBe(true)
  })
})
