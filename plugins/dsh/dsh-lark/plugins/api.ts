/**
 * 管理台 HTTP API 分发器（SRP：只处理路由解析、参数校验与响应编排，便于单测）。
 */
import type { BotUpsertInput, ConfigStorePort } from './config/store.ts'
import { toMaskedBot } from './config/store.ts'
import type { LoggerPort } from './logger.ts'
import type {
  AgentBotLike,
  BotRuntimeStatus,
  LogLevel,
  MaskedLarkBotConfig,
} from './types.ts'

export const ROUTE_PREFIX = '/lark'
export const API_PREFIX = `${ROUTE_PREFIX}/api`

export interface ApiDispatchDeps {
  version: string
  store: ConfigStorePort
  logger: LoggerPort
  getAgentBot: () => AgentBotLike | undefined
  isProviderRegistered: () => boolean
  listRuntimeStatuses: () => BotRuntimeStatus[]
  getRuntimeStatus: (botId: string) => BotRuntimeStatus
  syncRuntime: () => Promise<void>
  reconnectBot: (botId: string) => Promise<boolean>
}

export interface ApiResponse {
  status: number
  body: Record<string, unknown>
}

export interface BotWithStatus extends MaskedLarkBotConfig {
  runtime: BotRuntimeStatus
}

function parseLogLevel(raw: string | null): LogLevel | undefined {
  if (raw === 'info' || raw === 'warn' || raw === 'error') return raw
  return undefined
}

function attachStatuses(store: ConfigStorePort, deps: ApiDispatchDeps): BotWithStatus[] {
  return store.listMaskedBots().map((bot) => ({
    ...bot,
    runtime: deps.getRuntimeStatus(bot.id),
  }))
}

export async function dispatchApi(
  deps: ApiDispatchDeps,
  method: string,
  pathname: string,
  searchParams: URLSearchParams,
  body: Record<string, unknown>,
): Promise<ApiResponse> {
  const normalizedPath = pathname.length > 1 && pathname.endsWith('/') ? pathname.replace(/\/+$/, '') : pathname

  if (method === 'GET' && normalizedPath === `${API_PREFIX}/health`) {
    const statuses = deps.listRuntimeStatuses()
    const connectedCount = statuses.filter((s) => s.state === 'connected').length
    const agentBot = deps.getAgentBot()
    return {
      status: 200,
      body: {
        ok: true,
        name: 'dsh-lark',
        version: deps.version,
        configPath: deps.store.configPath(),
        agentBotReady: agentBot !== undefined,
        providerRegistered: deps.isProviderRegistered(),
        botCount: statuses.length,
        connectedCount,
        bots: attachStatuses(deps.store, deps),
      },
    }
  }

  if (method === 'GET' && normalizedPath === `${API_PREFIX}/agents`) {
    const agentBot = deps.getAgentBot()
    if (!agentBot) {
      return {
        status: 200,
        body: { ok: true, agentBotReady: false, agents: [] },
      }
    }
    return {
      status: 200,
      body: { ok: true, agentBotReady: true, agents: agentBot.listAgents() },
    }
  }

  if (method === 'GET' && normalizedPath === `${API_PREFIX}/bots`) {
    return {
      status: 200,
      body: { ok: true, bots: attachStatuses(deps.store, deps) },
    }
  }

  if (method === 'POST' && normalizedPath === `${API_PREFIX}/bots`) {
    try {
      const saved = deps.store.upsertBot(body as unknown as BotUpsertInput)
      await deps.syncRuntime()
      deps.logger.info('config', `已保存机器人配置「${saved.name}」(${saved.appId}) enabled=${saved.enabled}`)
      return {
        status: 200,
        body: {
          ok: true,
          bot: {
            ...toMaskedBot(saved),
            runtime: deps.getRuntimeStatus(saved.id),
          },
        },
      }
    } catch (err) {
      return {
        status: 400,
        body: { ok: false, error: err instanceof Error ? err.message : String(err) },
      }
    }
  }

  if (method === 'GET' && normalizedPath === `${API_PREFIX}/logs`) {
    const limitRaw = Number(searchParams.get('limit') ?? '100')
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 100
    const level = parseLogLevel(searchParams.get('level'))
    return {
      status: 200,
      body: { ok: true, logs: deps.logger.list(limit, level) },
    }
  }

  const botMatch = normalizedPath.startsWith(`${API_PREFIX}/bots/`)
    ? normalizedPath.slice(`${API_PREFIX}/bots/`.length).match(/^([^/]+)(?:\/(reconnect))?$/)
    : null
  if (botMatch) {
    const botId = decodeURIComponent(botMatch[1] ?? '')
    const action = botMatch[2]

    if (method === 'DELETE' && !action) {
      const removed = deps.store.deleteBot(botId)
      if (!removed) {
        return { status: 404, body: { ok: false, error: `找不到机器人 ${botId}` } }
      }
      await deps.syncRuntime()
      deps.logger.info('config', `已删除机器人 id=${botId}`)
      return { status: 200, body: { ok: true } }
    }

    if (method === 'POST' && action === 'reconnect') {
      const ok = await deps.reconnectBot(botId)
      if (!ok) {
        return { status: 404, body: { ok: false, error: `找不到机器人 ${botId}` } }
      }
      deps.logger.info('runtime', `已触发重连机器人 id=${botId}`)
      return {
        status: 200,
        body: { ok: true, runtime: deps.getRuntimeStatus(botId) },
      }
    }
  }

  return { status: 404, body: { ok: false, error: 'not found' } }
}
