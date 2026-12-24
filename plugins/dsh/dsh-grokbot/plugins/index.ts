
// dsh-grokbot：把 HTTP Bridge 挂到 DSH Web 服务（dsh web 默认只监听 127.0.0.1:3080），
// 并以通道 Provider "grokbot" 注册到 agent-bot，经 agentBot.ask 驱动已有 agent。
//
// 安全：
// - 只接受来自回环地址的连接；
// - POST 必须带请求头 x-dsh-grokbot: 1（浏览器跨站无法附带自定义头而不触发预检，防 CSRF）；
// - 路由声明 auth: 'anonymous'，因为 DSH 0.3 默认要求浏览器会话；上面两条保证仅本机脚本可调用。

import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import '@deepseek-ai/dsh-host-webserver'
import { dispatch, PROVIDER_ID, ROUTE_PREFIX, type AgentBotLike, type BridgeConfig } from './bridge.ts'
import { handleGrokCommand } from './commands.ts'

export const name = 'dsh-grokbot'
export const inject = ['webServer']

interface CommandRuntimeLike {
  register(def: {
    name: string
    description: string
    input?: { hint: string }
    handler: (inv: { rawInput: string }) => Promise<{ kind: 'success' | 'error'; text?: string }>
  }): () => void
}

export interface GrokbotConfig {
  defaultAgentId?: string
  syncBeforeAsk?: boolean
  askTimeoutMs?: number
  grokAuthPath?: string
  credentialsPath?: string
}

interface AgentBotHolder {
  service?: AgentBotLike
}

function readVersion(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version?: string }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function envBool(v: string | undefined): boolean | undefined {
  if (v === undefined || v === '') return undefined
  return v === '1' || v.toLowerCase() === 'true'
}

function resolveConfig(config: GrokbotConfig): BridgeConfig {
  const envTimeout = Number(process.env.DSH_GROKBOT_ASK_TIMEOUT_MS)
  return {
    version: readVersion(),
    defaultAgentId: process.env.DSH_GROKBOT_DEFAULT_AGENT || config.defaultAgentId || '',
    syncBeforeAsk: envBool(process.env.DSH_GROKBOT_SYNC_BEFORE_ASK) ?? config.syncBeforeAsk ?? false,
    askTimeoutMs: Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : (config.askTimeoutMs ?? 600000),
    syncOptions: {
      grokAuthPath: config.grokAuthPath || undefined,
      credentialsPath: config.credentialsPath || undefined,
    },
  }
}

function isLoopback(address: string | undefined): boolean {
  if (!address) return false
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.')
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body, null, 2) + '\n')
}

function readBody(req: IncomingMessage, limit = 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

export function apply(ctx: Context, config: GrokbotConfig = {}): void {
  const web = ctx.webServer
  if (typeof web?.register !== 'function') throw new Error('webServer.register 不可用，dsh-grokbot 无法挂 Bridge')

  const holder: AgentBotHolder = {}
  // 软依赖 agentBot：不写进 inject，agent-bot 未加载时插件仍可提供 /health 与 /sync。
  ctx.inject(['agentBot'], (c) => {
    const bot = (c as unknown as { agentBot: AgentBotLike & { registerProvider(reg: { id: string; label: string }): () => void } }).agentBot
    holder.service = bot
    const dispose = bot.registerProvider({ id: PROVIDER_ID, label: 'Grok Bot' })
    c.effect(() => () => {
      dispose()
      if (holder.service === bot) holder.service = undefined
    })
  })

  const bridgeConfig = resolveConfig(config)
  const deps = { getAgentBot: () => holder.service, config: bridgeConfig }

  // 软依赖 commands 服务，注册 /grok 斜杠命令（/grok refresh | sync | status）。
  ctx.inject(['commands'], (c) => {
    const commands = (c as unknown as { commands: CommandRuntimeLike }).commands
    const disposeCmd = commands.register({
      name: 'grok',
      description: '刷新并同步 Grok (xAI) token 到 DSH 凭证（/grok refresh ｜ sync ｜ status）',
      input: { hint: 'refresh | sync | status' },
      handler: (inv) =>
        handleGrokCommand(
          {
            syncOptions: bridgeConfig.syncOptions,
            isAgentBotReady: () => holder.service !== undefined,
          },
          inv.rawInput,
        ),
    })
    c.effect(() => () => disposeCmd())
  })

  const disposeRoute = web.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'anonymous',
    handler: async (req, res) => {
      if (!isLoopback(req.socket.remoteAddress)) {
        sendJson(res, 403, { ok: false, error: 'forbidden: loopback only' })
        return
      }
      const method = req.method ?? 'GET'
      if (method === 'POST' && req.headers['x-dsh-grokbot'] !== '1') {
        sendJson(res, 403, { ok: false, error: 'forbidden: missing header x-dsh-grokbot: 1' })
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      let body: Record<string, unknown> = {}
      if (method === 'POST') {
        try {
          const raw = await readBody(req)
          if (raw.trim() !== '') {
            const parsed: unknown = JSON.parse(raw)
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body must be a JSON object')
            body = parsed as Record<string, unknown>
          }
        } catch (err) {
          sendJson(res, 400, { ok: false, error: 'invalid JSON body: ' + (err instanceof Error ? err.message : String(err)) })
          return
        }
      }
      try {
        const out = await dispatch(deps, method, pathname, body)
        sendJson(res, out.status, out.body)
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
    },
  })

  ctx.effect(() => () => {
    if (typeof disposeRoute === 'function') disposeRoute()
  })
}
