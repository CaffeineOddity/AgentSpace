/**
 * DSH 工作区列表投影与项目级技能读取/应用（Model，见 docs/specs/20-workspace-tab.md）。
 * 只依赖 config / agents / runtime 最小接口，不直接 import @deepseek-ai/dsh-workspace。
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import {
  applySkillGroupsToDir,
  resolveApplyTemplate,
  resolveWorkspacePath,
  type ApplyWorkspaceSkillsResult,
} from './agents.js'
import { loadConfig, type SkillApplyConfig } from './config.js'
import type { WorkspaceRegistryLike } from './runtime.js'

/** 配置站 Workspace Tab 展示的单条 DSH 工作区投影。 */
export interface DshWorkspaceItem {
  id: string
  title: string
  path: string
  status: 'ok' | 'missing-dir'
  sessionCount: number
  createdAt: string
  updatedAt: string
  /** 若该目录同时也是某个 agent-bot 智能体的 workspace，展示其名称方便区分。 */
  agentName?: string
  /** 各项目级工具落点下当前已存在的技能目录/软链名（按工具名索引）。 */
  installedSkills: Record<string, string[]>
}

export interface ListWorkspacesResult {
  available: boolean
  workspaces: DshWorkspaceItem[]
}

/** 读取某个技能目录下一层非隐藏技能条目名（忽略 .agent-bot-managed.json 等点文件）。 */
function readSkillEntriesInDir(destDir: string): string[] {
  if (!existsSync(destDir)) return []
  try {
    const entries = readdirSync(destDir, { withFileTypes: true })
    const names: string[] = []
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.isDirectory() || entry.isSymbolicLink() || entry.name.endsWith('.md')) {
        names.push(entry.name)
      }
    }
    return names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  } catch {
    return []
  }
}

/** 扫描一个工作区在各项目级工具槽中已安装的技能名。 */
export function readWorkspaceInstalledSkills(
  workspacePath: string,
  skillApply: SkillApplyConfig,
  home: string,
): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [tool, slots] of Object.entries(skillApply)) {
    const slotNames = Object.keys(slots).filter((slot) => slot !== 'global' && slots[slot] !== '')
    if (slotNames.length === 0) continue
    const chosenSlot = slotNames.includes('workspace') ? 'workspace' : slotNames.sort()[0]!
    const template = slots[chosenSlot]
    if (template === undefined || template === '') continue
    const destDir = resolveApplyTemplate(template, workspacePath, home)
    const names = readSkillEntriesInDir(destDir)
    if (names.length > 0) out[tool] = names
  }
  return out
}

/**
 * 列出当前 DSH 宿主 `workspaceRegistry` 中登记的所有工作区及已安装的项目级技能。
 * 宿主未提供 `workspaceRegistry.list` 时返回 `available: false`。
 */
export async function listDshWorkspaces(
  registry: WorkspaceRegistryLike | undefined,
  home: string,
): Promise<ListWorkspacesResult> {
  if (registry === undefined || typeof registry.list !== 'function') {
    return { available: false, workspaces: [] }
  }
  const cfg = loadConfig()
  const agentByPath = new Map<string, string>()
  for (const agent of cfg.agents) {
    if (agent.workspace.trim() === '') continue
    try {
      agentByPath.set(resolveWorkspacePath(agent.workspace), agent.name)
    } catch {
      // 忽略非法路径
    }
  }

  const rawList = registry.list()
  const workspaces: DshWorkspaceItem[] = []
  for (const ws of rawList) {
    const path = typeof ws.path === 'string' ? ws.path.trim() : ''
    if (path === '') continue
    const id = typeof ws.id === 'string' && ws.id !== '' ? ws.id : path
    const title = typeof ws.title === 'string' && ws.title.trim() !== '' ? ws.title.trim() : (basename(path) || path)
    let status: 'ok' | 'missing-dir'
    if (typeof ws.status === 'function') {
      status = await ws.status()
    } else {
      try {
        status = existsSync(path) && statSync(path).isDirectory() ? 'ok' : 'missing-dir'
      } catch {
        status = 'missing-dir'
      }
    }
    const normalizedPath = resolveWorkspacePath(path)
    const agentName = agentByPath.get(normalizedPath)
    const installedSkills = status === 'ok'
      ? readWorkspaceInstalledSkills(normalizedPath, cfg.skill_apply, home)
      : {}
    workspaces.push({
      id,
      title,
      path,
      status,
      sessionCount: Array.isArray(ws.sessionIds) ? ws.sessionIds.length : 0,
      createdAt: typeof ws.createdAt === 'string' ? ws.createdAt : '',
      updatedAt: typeof ws.updatedAt === 'string' ? ws.updatedAt : '',
      ...(agentName !== undefined ? { agentName } : {}),
      installedSkills,
    })
  }
  return { available: true, workspaces }
}

/** 给指定 DSH 工作区应用项目级技能组（使用当前系统家目录）。 */
export function applyWorkspaceSkillGroups(
  workspacePath: string,
  tool: string,
  slot: string,
  groupIds: string[],
): ApplyWorkspaceSkillsResult {
  return applySkillGroupsToDir(workspacePath, tool, slot, groupIds, homedir())
}
