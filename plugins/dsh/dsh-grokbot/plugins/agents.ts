
// agent-bot agent 清单读取与选择（只读 ~/.dsh/storages/agentbot/agents.json）。

import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface AgentInfo {
  id: string
  name: string
  slug?: string
  workspace: string
  workspaceExists: boolean
  permissionMode?: string
  sessionBySender: boolean
}

export function agentBotConfigDir(): string {
  return process.env.AGENT_BOT_CONFIG_DIR || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'storages', 'agentbot')
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export function listAgentBotAgents(dir = agentBotConfigDir()): AgentInfo[] {
  const file = join(dir, 'agents.json')
  if (!existsSync(file)) return []
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  const list: unknown = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { agents?: unknown }).agents))
      ? (raw as { agents: unknown[] }).agents
      : (raw && typeof raw === 'object') ? Object.values(raw as Record<string, unknown>) : []
  const out: AgentInfo[] = []
  for (const item of list as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    if (typeof a.id !== 'string') continue
    const workspace = typeof a.workspace === 'string' ? a.workspace : ''
    out.push({
      id: a.id,
      name: typeof a.name === 'string' ? a.name : a.id,
      slug: typeof a.slug === 'string' && a.slug !== '' ? a.slug : undefined,
      workspace,
      workspaceExists: workspace !== '' && isDir(workspace),
      permissionMode: typeof a.permission_mode === 'string' ? a.permission_mode : undefined,
      sessionBySender: a.session_by_sender === true,
    })
  }
  return out
}

export function findAgent(agents: AgentInfo[], key: string): AgentInfo | undefined {
  const k = key.trim()
  if (k === '') return undefined
  return agents.find((a) => a.id === k)
    ?? agents.find((a) => a.name === k)
    ?? agents.find((a) => a.slug === k)
    ?? agents.find((a) => a.slug !== undefined && a.slug.toLowerCase() === k.toLowerCase())
    ?? agents.find((a) => a.name.toLowerCase() === k.toLowerCase())
}

/**
 * 选择目标 agent：显式 agentId > 配置的 defaultAgentId > 第一个 workspace 存在的 agent。
 * 不可用（workspace 不存在）的 agent 不会被选中：显式或默认指向它时直接报错，不再回退。
 */
export function selectAgent(
  agents: AgentInfo[],
  requested: string | undefined,
  defaultAgentId: string | undefined,
): { agent?: AgentInfo; error?: string } {
  if (requested !== undefined && requested.trim() !== '') {
    const found = findAgent(agents, requested)
    if (!found) return { error: '找不到 agent: ' + requested }
    if (!found.workspaceExists) return { error: 'agent 的 workspace 不存在: ' + found.name + ' (' + found.workspace + ')' }
    return { agent: found }
  }
  if (defaultAgentId !== undefined && defaultAgentId.trim() !== '') {
    const found = findAgent(agents, defaultAgentId)
    if (found) {
      if (!found.workspaceExists) return { error: '默认 agent 的 workspace 不存在: ' + found.name + ' (' + found.workspace + ')' }
      return { agent: found }
    }
  }
  const usable = agents.find((a) => a.workspaceExists)
  if (usable) return { agent: usable }
  return { error: '没有可用的 agent（workspace 不存在）' }
}

/** 复刻 agent-bot 的 sessionKey 编码：providerId_按 key 字母序的各值（session_by_sender 时含 sender）。 */
export function computeSessionKey(
  providerId: string,
  sessionParts: Record<string, string>,
  sender: string,
  sessionBySender: boolean,
): string {
  const parts: Record<string, string> = { ...sessionParts }
  if (sessionBySender) parts.sender = sender
  const values = Object.keys(parts).sort().map((k) => parts[k]!)
  return [providerId, ...values].join('_')
}
