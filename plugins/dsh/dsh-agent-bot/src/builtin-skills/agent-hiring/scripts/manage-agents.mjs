#!/usr/bin/env node
/**
 * 独立开发公司 CEO 招聘与管理团队员工 CLI（零第三方依赖，纯 Node.js >= 22）。
 * 直接按 dsh-agent-bot 分文件规范读写 AGENT_BOT_CONFIG_DIR（缺省 ~/.dsh/storages/agentbot），
 * 原子落盘后自动触发 dsh-agent-bot 的 watchConfig 热重载，新员工立即可用。
 */
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const SLUG_RE = /^[a-z][a-z0-9_-]*$/
const MANAGED_LINKS_FILE = '.agent-bot-managed.json'
const PERMISSION_MODES = new Set(['danger-full-access', 'workspace-write', 'read-only'])
const CONCURRENCIES = new Set(['serial', 'concurrent'])
const RUN_AGENT_MODES = new Set(['dsh', 'agy', 'grok'])
const CEO_ONLY_SKILL_IDS = new Set(['agent-hiring'])
const CEO_ONLY_GROUP_IDS = new Set(['builtin-ceo-management'])

function configDir() {
  const fromEnv = process.env.AGENT_BOT_CONFIG_DIR?.trim()
  return fromEnv || join(homedir(), '.dsh', 'storages', 'agentbot')
}

function maxAgentsLimit() {
  const raw = Number(process.env.AGENT_BOT_MAX_AGENTS ?? '12')
  return Number.isInteger(raw) && raw >= 2 ? raw : 12
}

function expandHome(p) {
  if (p === '~') return homedir()
  if (p.startsWith('~/')) return join(homedir(), p.slice(2))
  return p
}

function readJson(filePath, fallback) {
  if (!existsSync(filePath)) return fallback
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = join(dirname(filePath), `.${basename(filePath)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
    renameSync(tmp, filePath)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

function loadState(dir) {
  const core = readJson(join(dir, 'config.json'), {})
  const agents = readJson(join(dir, 'agents.json'), Array.isArray(core.agents) ? core.agents : [])
  const prompts = readJson(join(dir, 'prompts.json'), core.prompts && typeof core.prompts === 'object' ? core.prompts : {})
  const skillGroups = readJson(
    join(dir, 'skill-groups.json'),
    core.skill_groups && typeof core.skill_groups === 'object' ? core.skill_groups : {},
  )
  const skillsMap = readJson(join(dir, 'skills-map.json'), { roots: [], scanned_at: 0, skills: [] })
  const skillApply = core.skill_apply && typeof core.skill_apply === 'object'
    ? core.skill_apply
    : { dsh: { global: '~/.dsh/skills', workspace: '{workspace}/.dsh/skills' } }
  return { core, agents, prompts, skillGroups, skillsMap, skillApply }
}

function flattenSkillName(skillId) {
  const parts = String(skillId).split('/').filter(Boolean)
  return parts[parts.length - 1] || ''
}

function applyWorkspaceSkills(workspace, groupIds, skillGroups, skillsMap, skillApply) {
  if (!Array.isArray(groupIds) || groupIds.length === 0) return []
  const template = skillApply?.dsh?.workspace || '{workspace}/.dsh/skills'
  const destDir = resolve(expandHome(template.replaceAll('{workspace}', workspace)))
  const byId = new Map((skillsMap.skills || []).map((s) => [s.id, s]))

  const wanted = []
  const seenLink = new Set()
  for (const gid of groupIds) {
    const g = skillGroups[gid]
    if (!g || !Array.isArray(g.skill_ids)) continue
    for (const sid of g.skill_ids) {
      const entry = byId.get(sid)
      if (!entry || !entry.path) continue
      const linkName = flattenSkillName(sid)
      if (!linkName || seenLink.has(linkName)) continue
      seenLink.add(linkName)
      wanted.push({ name: linkName, target: entry.path })
    }
  }

  mkdirSync(destDir, { recursive: true })
  const managedFile = join(destDir, MANAGED_LINKS_FILE)
  const prevManaged = readJson(managedFile, [])
  if (Array.isArray(prevManaged)) {
    for (const name of prevManaged) {
      const target = join(destDir, String(name))
      try {
        if (lstatSync(target).isSymbolicLink()) unlinkSync(target)
      } catch {
        // 已不存在则忽略
      }
    }
  }

  const created = []
  for (const link of wanted) {
    const dest = join(destDir, link.name)
    if (existsSync(dest)) continue
    symlinkSync(link.target, dest, 'dir')
    created.push(link.name)
  }
  atomicWriteJson(managedFile, created)
  return created
}

function parseFlags(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true
    } else {
      flags[key] = next
      i += 1
    }
  }
  return flags
}

function splitCsv(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return []
  return Array.from(new Set(raw.split(',').map((s) => s.trim()).filter(Boolean)))
}

function lastActiveAt(agent) {
  const slots = Object.values(agent.sessions || {})
  let latest = 0
  for (const s of slots) {
    if (typeof s?.lastAskAt === 'number' && s.lastAskAt > latest) latest = s.lastAskAt
  }
  return latest > 0 ? new Date(latest).toISOString() : null
}

function output(obj, exitCode = 0) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n')
  process.exit(exitCode)
}

function fail(error, exitCode = 1) {
  output({ ok: false, error }, exitCode)
}

function parseModelFlag(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === 'default') return null
  const slash = trimmed.indexOf('/')
  if (slash <= 0 || slash === trimmed.length - 1) {
    fail(`--model 格式须为 provider/model（例如 xai/grok-4.7 或 agy/gemini-4-neon），收到: ${trimmed}`)
  }
  return { provider: trimmed.slice(0, slash).trim(), model: trimmed.slice(slash + 1).trim() }
}

function parseRunAgentFlag(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === '' || trimmed === 'default' || trimmed === 'inherit') return null
  if (!RUN_AGENT_MODES.has(trimmed)) {
    fail(`--run-agent 无效: "${raw}"（仅支持 dsh | agy | grok | default）`)
  }
  return trimmed
}

function parseAgySessionPatch(flags, base) {
  const hasProject = flags['agy-project'] !== undefined
  const hasConv = flags['agy-conversation'] !== undefined
  const hasContinue = flags['agy-continue'] !== undefined
  if (!hasProject && !hasConv && !hasContinue) return undefined

  const next = base ? { ...base } : {}
  if (hasProject) {
    const v = typeof flags['agy-project'] === 'string' ? flags['agy-project'].trim() : ''
    if (v === '' || v === 'default' || v === 'none') delete next.project
    else next.project = v
  }
  if (hasConv) {
    const v = typeof flags['agy-conversation'] === 'string' ? flags['agy-conversation'].trim() : ''
    if (v === '' || v === 'default' || v === 'none') delete next.conversation_id
    else next.conversation_id = v
  }
  if (hasContinue) {
    const raw = flags['agy-continue']
    if (raw === true || raw === 'true') next.continue_latest = true
    else if (raw === false || raw === 'false') next.continue_latest = false
    else fail(`--agy-continue 无效: "${String(raw)}"（仅支持 true | false）`)
  }
  if (!next.project && !next.conversation_id && next.continue_latest !== true) {
    return null
  }
  return next
}

function cmdList(dir) {
  const { core, agents, skillGroups, skillsMap } = loadState(dir)
  const limit = maxAgentsLimit()
  output({
    ok: true,
    configDir: dir,
    defaultAgentId: core.default_agent_id || null,
    headcount: agents.length,
    maxAgents: limit,
    remainingSlots: Math.max(0, limit - agents.length),
    availableSkillGroups: Object.values(skillGroups).map((g) => ({
      id: g.id,
      name: g.name,
      skillIds: Array.isArray(g.skill_ids) ? g.skill_ids : [],
      skillCount: Array.isArray(g.skill_ids) ? g.skill_ids.length : 0,
      ceoOnly: CEO_ONLY_GROUP_IDS.has(g.id),
    })),
    availableSkills: (skillsMap.skills || []).map((s) => ({
      id: s.id,
      name: s.name || s.id,
      description: s.description || '',
      ceoOnly: CEO_ONLY_SKILL_IDS.has(s.id),
    })),
    agents: agents.map((a) => ({
      id: a.id,
      name: a.name,
      slug: a.slug || null,
      description: a.description || '',
      workspace: a.workspace,
      prompt: a.prompt || '',
      skillGroups: a.skill_groups || [],
      needsTargetWorkspace: Boolean(a.needs_target_workspace),
      permissionMode: a.permission_mode || 'danger-full-access',
      concurrency: a.concurrency || 'serial',
      model: a.model ? `${a.model.provider}/${a.model.model}` : null,
      runAgent: a.run_agent || null,
      agySession: a.agy_session || null,
      lastActiveAt: lastActiveAt(a),
    })),
  })
}

/**
 * 解析并校验员工技能分配（支持已有技能组 --skill-groups 与单技能 --skills 自动建组）。
 * 强制最小权限：非 CEO 员工禁止绑定 builtin-ceo-management 或 agent-hiring。
 */
function resolveRoleSkills(state, folderName, agentName, flags, isCeo, existingGroups = []) {
  const hasGroupsFlag = typeof flags['skill-groups'] === 'string'
  const hasSkillsFlag = typeof flags.skills === 'string'

  const baseGroups = hasGroupsFlag ? splitCsv(flags['skill-groups']) : [...existingGroups]
  if (!isCeo) {
    const forbiddenGroup = baseGroups.find((g) => CEO_ONLY_GROUP_IDS.has(g))
    if (forbiddenGroup) {
      fail(`最小权限限制：禁止把 CEO 专属技能组 "${forbiddenGroup}" 分配给普通员工`)
    }
  }
  const validGroups = baseGroups.filter((g) => Boolean(state.skillGroups[g]))
  const droppedSkillGroups = baseGroups.filter((g) => !state.skillGroups[g])

  const roleGroupId = `role_${folderName}`
  let roleSkillGroup = null
  let droppedSkills = []
  let skillGroupsDirty = false

  if (hasSkillsFlag) {
    const requestedSkills = splitCsv(flags.skills)
    if (!isCeo) {
      const forbiddenSkill = requestedSkills.find((s) => CEO_ONLY_SKILL_IDS.has(s))
      if (forbiddenSkill) {
        fail(`最小权限限制：禁止把 CEO 专属技能 "${forbiddenSkill}" 分配给普通员工`)
      }
    }
    const knownSkillIds = new Set((state.skillsMap.skills || []).map((s) => s.id))
    const validSkills = requestedSkills.filter((s) => knownSkillIds.has(s))
    droppedSkills = requestedSkills.filter((s) => !knownSkillIds.has(s))

    if (validSkills.length > 0) {
      state.skillGroups[roleGroupId] = {
        id: roleGroupId,
        name: `${agentName} 专属技能`,
        skill_ids: validSkills,
      }
      skillGroupsDirty = true
      roleSkillGroup = state.skillGroups[roleGroupId]
      if (!validGroups.includes(roleGroupId)) validGroups.push(roleGroupId)
    } else if (requestedSkills.length === 0 && state.skillGroups[roleGroupId]) {
      // 显式传空 --skills "" 时解除岗位专属技能组绑定
      const idx = validGroups.indexOf(roleGroupId)
      if (idx >= 0) validGroups.splice(idx, 1)
    }
  }

  return {
    validGroups,
    roleSkillGroup,
    droppedSkillGroups,
    droppedSkills,
    skillGroupsDirty,
  }
}

function cmdHire(dir, flags) {
  const state = loadState(dir)
  const limit = maxAgentsLimit()
  if (state.agents.length >= limit) {
    fail(`已达员工编制上限（${state.agents.length}/${limit}），请先评估是否复用或裁撤闲置员工，或向老板申请提高 AGENT_BOT_MAX_AGENTS`)
  }

  const name = typeof flags.name === 'string' ? flags.name.trim() : ''
  if (!name) fail('缺少必填参数 --name')

  const slug = typeof flags.slug === 'string' ? flags.slug.trim() : ''
  if (slug && !SLUG_RE.test(slug)) {
    fail(`--slug 格式非法: "${slug}"（须小写字母开头，仅含 a-z0-9_-）`)
  }
  if (slug && state.agents.some((a) => a.slug === slug)) {
    fail(`--slug "${slug}" 已被其它员工占用`)
  }

  const description = typeof flags.desc === 'string' ? flags.desc.trim() : ''
  const id = randomUUID()
  const folderName = slug || id.slice(0, 8)
  const rawWorkspace = typeof flags.workspace === 'string' && flags.workspace.trim() !== ''
    ? flags.workspace.trim()
    : join(dir, 'workspaces', folderName)
  const workspace = resolve(expandHome(rawWorkspace))

  for (const existing of state.agents) {
    if (existing.workspace && resolve(expandHome(existing.workspace)) === workspace) {
      fail(`workspace 已被员工「${existing.name}」(${existing.id}) 占用: ${workspace}`)
    }
  }

  const permissionMode = typeof flags.permission === 'string' ? flags.permission.trim() : 'danger-full-access'
  if (!PERMISSION_MODES.has(permissionMode)) {
    fail(`--permission 无效: ${permissionMode}`)
  }

  const concurrency = typeof flags.concurrency === 'string' ? flags.concurrency.trim() : 'serial'
  if (!CONCURRENCIES.has(concurrency)) {
    fail(`--concurrency 无效: ${concurrency}`)
  }

  const timeout = flags.timeout !== undefined ? Number(flags.timeout) : 30
  if (!Number.isInteger(timeout) || timeout < 0) fail('--timeout 须为 >= 0 的整数')

  let promptText = typeof flags.prompt === 'string' ? flags.prompt.trim() : ''
  if (!promptText && typeof flags['prompt-file'] === 'string' && flags['prompt-file'].trim() !== '') {
    const pf = resolve(expandHome(flags['prompt-file'].trim()))
    if (!existsSync(pf)) fail(`prompt 文件不存在: ${pf}`)
    promptText = readFileSync(pf, 'utf8').trim()
  }

  let promptName = typeof flags['prompt-name'] === 'string' ? flags['prompt-name'].trim() : ''
  if (promptText) {
    promptName = promptName || `role_${folderName}`
    state.prompts[promptName] = { system_prompt: promptText, tools: [] }
    atomicWriteJson(join(dir, 'prompts.json'), state.prompts)
  } else if (promptName && !state.prompts[promptName]) {
    fail(`未知 prompt 预设: ${promptName}`)
  }

  const skillResolution = resolveRoleSkills(state, folderName, name, flags, false, [])
  if (skillResolution.skillGroupsDirty) {
    atomicWriteJson(join(dir, 'skill-groups.json'), state.skillGroups)
  }

  mkdirSync(workspace, { recursive: true })
  const linkedSkills = applyWorkspaceSkills(
    workspace,
    skillResolution.validGroups,
    state.skillGroups,
    state.skillsMap,
    state.skillApply,
  )

  const parsedModel = parseModelFlag(flags.model)
  const parsedRunAgent = parseRunAgentFlag(flags['run-agent'])
  const parsedAgySession = parseAgySessionPatch(flags, undefined)

  const agent = {
    id,
    name,
    ...(slug ? { slug } : {}),
    description,
    workspace,
    prompt: promptName,
    prompt_placement: 'system',
    skill_groups: skillResolution.validGroups,
    prompt_append_skills: true,
    reuse_session: true,
    session_by_sender: Boolean(flags['session-by-sender']),
    permission_mode: permissionMode,
    session_timeout_minutes: timeout,
    concurrency,
    needs_target_workspace: Boolean(flags['needs-target-workspace']),
    ...(parsedModel ? { model: parsedModel } : {}),
    ...(parsedRunAgent ? { run_agent: parsedRunAgent } : {}),
    ...(parsedAgySession ? { agy_session: parsedAgySession } : {}),
    sessions: {},
  }

  const nextAgents = [...state.agents, agent]
  atomicWriteJson(join(dir, 'agents.json'), nextAgents)

  output({
    ok: true,
    action: 'hire',
    headcount: nextAgents.length,
    maxAgents: limit,
    agent: {
      id: agent.id,
      name: agent.name,
      slug: agent.slug || null,
      description: agent.description,
      workspace: agent.workspace,
      prompt: agent.prompt,
      skillGroups: agent.skill_groups,
      needsTargetWorkspace: agent.needs_target_workspace,
      ...(agent.model ? { model: agent.model } : {}),
      ...(agent.run_agent ? { runAgent: agent.run_agent } : {}),
      ...(agent.agy_session ? { agySession: agent.agy_session } : {}),
    },
    roleSkillGroup: skillResolution.roleSkillGroup,
    linkedSkills,
    droppedSkillGroups: skillResolution.droppedSkillGroups,
    droppedSkills: skillResolution.droppedSkills,
  })
}

function findAgentIndex(agents, flags) {
  const id = typeof flags.id === 'string' ? flags.id.trim() : ''
  const slug = typeof flags.slug === 'string' ? flags.slug.trim() : ''
  if (!id && !slug) fail('请指定 --id 或 --slug')
  const idx = agents.findIndex((a) => (id && a.id === id) || (slug && a.slug === slug))
  if (idx < 0) fail(`找不到指定员工（id=${id || '-'}, slug=${slug || '-'}）`)
  return idx
}

function cmdUpdate(dir, flags) {
  const state = loadState(dir)
  const idx = findAgentIndex(state.agents, flags)
  const current = { ...state.agents[idx] }

  if (typeof flags.name === 'string' && flags.name.trim() !== '') current.name = flags.name.trim()
  if (typeof flags.desc === 'string') current.description = flags.desc.trim()
  if (typeof flags.permission === 'string') {
    if (!PERMISSION_MODES.has(flags.permission.trim())) fail(`--permission 无效: ${flags.permission}`)
    current.permission_mode = flags.permission.trim()
  }
  if (typeof flags.concurrency === 'string') {
    if (!CONCURRENCIES.has(flags.concurrency.trim())) fail(`--concurrency 无效: ${flags.concurrency}`)
    current.concurrency = flags.concurrency.trim()
  }
  if (flags['needs-target-workspace'] === true) current.needs_target_workspace = true
  if (flags['needs-target-workspace'] === 'false') current.needs_target_workspace = false
  const parsedModel = parseModelFlag(flags.model)
  if (parsedModel === null) delete current.model
  else if (parsedModel) current.model = parsedModel
  const parsedRunAgent = parseRunAgentFlag(flags['run-agent'])
  if (parsedRunAgent === null) delete current.run_agent
  else if (parsedRunAgent) current.run_agent = parsedRunAgent
  const parsedAgySession = parseAgySessionPatch(flags, current.agy_session)
  if (parsedAgySession === null) delete current.agy_session
  else if (parsedAgySession) current.agy_session = parsedAgySession

  let promptText = typeof flags.prompt === 'string' ? flags.prompt.trim() : ''
  if (!promptText && typeof flags['prompt-file'] === 'string' && flags['prompt-file'].trim() !== '') {
    const pf = resolve(expandHome(flags['prompt-file'].trim()))
    if (!existsSync(pf)) fail(`prompt 文件不存在: ${pf}`)
    promptText = readFileSync(pf, 'utf8').trim()
  }
  if (promptText) {
    const pName = current.prompt || `role_${current.slug || current.id.slice(0, 8)}`
    state.prompts[pName] = { system_prompt: promptText, tools: [] }
    current.prompt = pName
    atomicWriteJson(join(dir, 'prompts.json'), state.prompts)
  }

  let linkedSkills = []
  let roleSkillGroup = null
  let droppedSkillGroups = []
  let droppedSkills = []
  if (typeof flags['skill-groups'] === 'string' || typeof flags.skills === 'string') {
    const folderName = current.slug || current.id.slice(0, 8)
    const isCeo = current.id === 'ceo' || current.id === state.core.default_agent_id
    const skillResolution = resolveRoleSkills(
      state,
      folderName,
      current.name,
      flags,
      isCeo,
      Array.isArray(current.skill_groups) ? current.skill_groups : [],
    )
    if (skillResolution.skillGroupsDirty) {
      atomicWriteJson(join(dir, 'skill-groups.json'), state.skillGroups)
    }
    current.skill_groups = skillResolution.validGroups
    roleSkillGroup = skillResolution.roleSkillGroup
    droppedSkillGroups = skillResolution.droppedSkillGroups
    droppedSkills = skillResolution.droppedSkills
    linkedSkills = applyWorkspaceSkills(
      current.workspace,
      current.skill_groups,
      state.skillGroups,
      state.skillsMap,
      state.skillApply,
    )
  }

  state.agents[idx] = current
  atomicWriteJson(join(dir, 'agents.json'), state.agents)
  output({
    ok: true,
    action: 'update',
    agent: {
      id: current.id,
      name: current.name,
      slug: current.slug || null,
      description: current.description,
      workspace: current.workspace,
      prompt: current.prompt,
      skillGroups: current.skill_groups,
      ...(current.model ? { model: current.model } : {}),
      ...(current.run_agent ? { runAgent: current.run_agent } : {}),
      ...(current.agy_session ? { agySession: current.agy_session } : {}),
    },
    roleSkillGroup,
    linkedSkills,
    droppedSkillGroups,
    droppedSkills,
  })
}

function cmdRetire(dir, flags) {
  const state = loadState(dir)
  const idx = findAgentIndex(state.agents, flags)
  const target = state.agents[idx]
  if (target.id === 'ceo' || target.id === state.core.default_agent_id) {
    fail(`拒绝删除默认团队大脑「${target.name}」(${target.id})`)
  }
  const nextAgents = state.agents.filter((_, i) => i !== idx)
  atomicWriteJson(join(dir, 'agents.json'), nextAgents)
  output({
    ok: true,
    action: 'retire',
    retired: { id: target.id, name: target.name, slug: target.slug || null },
    headcount: nextAgents.length,
    maxAgents: maxAgentsLimit(),
  })
}

const [subcmd, ...rest] = process.argv.slice(2)
const dir = configDir()
const flags = parseFlags(rest)

switch (subcmd) {
  case 'list':
    cmdList(dir)
    break
  case 'hire':
    cmdHire(dir, flags)
    break
  case 'update':
    cmdUpdate(dir, flags)
    break
  case 'retire':
    cmdRetire(dir, flags)
    break
  default:
    fail('用法: manage-agents.mjs <list|hire|update|retire> [options]', 2)
}
