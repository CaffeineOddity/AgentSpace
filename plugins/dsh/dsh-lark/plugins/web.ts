/**
 * dsh-lark Cordis 插件入口（Composition Root 组合根）。
 * - 软依赖 agentBot：通过 ctx.inject(['agentBot']) 注册 feishu Provider，不写入顶层 inject。
 * - 管理飞书 WSClient 多机器人长连接生命周期，并在 /lark 与 /lark/api 提供管理台。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import '@deepseek-ai/dsh-host-webserver'
import { API_PREFIX, dispatchApi, ROUTE_PREFIX } from './api.ts'
import { LarkAgentBridge } from './bridge/agent-bridge.ts'
import { FileLarkConfigStore } from './config/store.ts'
import { RingLogger } from './logger.ts'
import { BotRuntimeManager } from './transport/manager.ts'
import { LarkSdkTransportFactory } from './transport/sdk-adapter.ts'
import type { AgentBotLike } from './types.ts'

export const name = 'dsh-lark'
export const inject = ['webServer']

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE_PATH = join(HERE, 'assets', 'index.html')

export interface DshLarkPluginOptions {
  configDir?: string
}

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(HERE, '..', 'package.json'), 'utf8')) as { version?: string }
    return pkg.version ?? '0.0.1'
  } catch {
    return '0.0.1'
  }
}

function isLoopback(address: string | undefined): boolean {
  if (!address) return false
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.')
}

function send(res: ServerResponse, status: number, type: string, body: string, extra?: Record<string, string>): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-cache', ...extra })
  res.end(body)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body))
}

function readJsonBody(req: IncomingMessage, limit = 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (raw === '') {
        resolve({})
        return
      }
      try {
        const parsed: unknown = JSON.parse(raw)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          reject(new Error('JSON body 必须为对象'))
          return
        }
        resolve(parsed as Record<string, unknown>)
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function servePage(res: ServerResponse): void {
  try {
    send(res, 200, 'text/html; charset=utf-8', readFileSync(PAGE_PATH, 'utf8'))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    send(res, 500, 'text/plain; charset=utf-8', `页面还没构建（${message}）。请在插件目录执行 pnpm run build，然后刷新。\n`)
  }
}

export function apply(ctx: Context, options: DshLarkPluginOptions = {}): void {
  const web = ctx.webServer
  if (typeof web?.register !== 'function') {
    throw new Error('webServer.register 不可用，dsh-lark 无法挂管理页面')
  }

  const version = readVersion()
  const logger = new RingLogger(300)
  const store = new FileLarkConfigStore(options.configDir)
  const factory = new LarkSdkTransportFactory(logger)

  let registeredProvider = false
  const getAgentBot = (): AgentBotLike | undefined => {
    const getter = (ctx as unknown as { get?: (key: string) => unknown }).get
    if (typeof getter !== 'function') return undefined
    return getter.call(ctx, 'agentBot') as AgentBotLike | undefined
  }

  let runtimeManager!: BotRuntimeManager
  const bridge = new LarkAgentBridge({
    store,
    logger,
    getAgentBot,
    getSenderByAppId: (appId) => runtimeManager.getTransportByAppId(appId),
  })

  runtimeManager = new BotRuntimeManager(store, factory, logger, async (bot, event, botOpenId) => {
    await bridge.handleInbound(bot, event, botOpenId)
  })

  // 软依赖注册到 dsh-agent-bot：中枢热重载时回调自动重跑，重新注册
  ctx.inject(['agentBot'], (c) => {
    const bot = (c as unknown as { agentBot: AgentBotLike }).agentBot
    const disposeProvider = bot.registerProvider(bridge.createProviderRegistration())
    registeredProvider = true
    logger.info('boot', '已向 dsh-agent-bot 注册飞书通道 Provider (feishu)')
    c.effect(() => () => {
      disposeProvider()
      registeredProvider = false
      logger.info('boot', '已从 dsh-agent-bot 注销飞书通道 Provider')
    })
  })

  const disposeApi = web.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: async (req, res) => {
      if (!isLoopback(req.socket.remoteAddress)) {
        sendJson(res, 403, { ok: false, error: 'forbidden: loopback only' })
        return
      }
      const method = (req.method ?? 'GET').toUpperCase()
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      let body: Record<string, unknown> = {}
      if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
        try {
          body = await readJsonBody(req)
        } catch (err) {
          sendJson(res, 400, { ok: false, error: `无效的 JSON 请求体: ${err instanceof Error ? err.message : String(err)}` })
          return
        }
      }
      try {
        const out = await dispatchApi(
          {
            version,
            store,
            logger,
            getAgentBot,
            isProviderRegistered: () => registeredProvider,
            listRuntimeStatuses: () => runtimeManager.listStatuses(),
            getRuntimeStatus: (botId) => runtimeManager.getStatus(botId),
            syncRuntime: () => runtimeManager.syncFromStore(),
            reconnectBot: (botId) => runtimeManager.reconnect(botId),
          },
          method,
          url.pathname,
          url.searchParams,
          body,
        )
        sendJson(res, out.status, out.body)
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    },
  })

  const disposePage = web.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler(req, res) {
      if ((req.method ?? 'GET') !== 'GET') {
        send(res, 405, 'text/plain; charset=utf-8', 'method not allowed', { allow: 'GET' })
        return
      }
      servePage(res)
    },
  })

  logger.info('boot', `dsh-lark v${version} 启动完成，配置路径: ${store.configPath()}`)
  void runtimeManager.syncFromStore().catch((err) => {
    logger.error('boot', `初始化飞书连接失败: ${err instanceof Error ? err.message : String(err)}`)
  })

  ctx.effect(() => () => {
    if (typeof disposeApi === 'function') disposeApi()
    if (typeof disposePage === 'function') disposePage()
    void runtimeManager.stopAll()
  })
}
