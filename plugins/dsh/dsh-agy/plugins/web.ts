/**
 * dsh-agy Cordis 插件入口（Composition Root 组合根）。
 * - 软依赖 commands 注册 `/agy`（支持 `/agy refresh`、`/agy status`、`/agy models`）。
 * - 软依赖 piAiProviders 实现运行期热注册/热替换模型清单，无需重启 dsh web。
 * - 在 /agy 与 /agy/api 提供本机管理台与刷新接口。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import '@deepseek-ai/dsh-host-webserver'
import { API_PREFIX, dispatchAgyApi, ROUTE_PREFIX } from './api.ts'
import { createDefaultAgyCliStatusMonitor, createDefaultAgyHubManager } from './cli-runtime/index.ts'
import { handleAgyCommand } from './commands.ts'
import { FileAgyConfigStore } from './config/store.ts'
import { PiAiLiveRegistrar } from './sync/live-registrar.ts'
import { AgyRefreshService } from './sync/refresh-service.ts'
import type { PiAiProvidersLike } from './types.ts'

export const name = 'dsh-agy'
export const inject = ['webServer']

const HERE = dirname(fileURLToPath(import.meta.url))
const PAGE_PATH = join(HERE, 'assets', 'index.html')

export interface DshAgyPluginOptions {
  configDir?: string
}

interface CommandRuntimeLike {
  register(def: {
    name: string
    description: string
    input?: { hint: string }
    handler: (inv: { rawInput: string }) => Promise<{ kind: 'success' | 'error'; text?: string }>
  }): () => void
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

export function apply(ctx: Context, options: DshAgyPluginOptions = {}): void {
  const web = ctx.webServer
  if (typeof web?.register !== 'function') {
    throw new Error('webServer.register 不可用，dsh-agy 无法挂管理页面')
  }

  const version = readVersion()
  const store = new FileAgyConfigStore(options.configDir)
  const liveRegistrar = new PiAiLiveRegistrar()
  const refreshService = new AgyRefreshService({ store, liveRegistrar })
  const cliMonitor = createDefaultAgyCliStatusMonitor()
  const hubManager = createDefaultAgyHubManager()
  let commandRegistered = false

  // 软依赖 llm-pi-ai 的 piAiProviders 服务，支持运行期热注册与热更新模型列表
  ctx.inject(['piAiProviders'], (c) => {
    const providers = (c as unknown as { piAiProviders: PiAiProvidersLike }).piAiProviders
    const detach = liveRegistrar.attach(providers)
    try {
      refreshService.hydrateLiveProvider()
    } catch {
      // 缓存模型格式异常时不阻断插件启动，等待用户 /agy refresh 重建
    }
    c.effect(() => () => detach())
  })

  // 软依赖 commands 服务，注册 /agy 斜杠命令
  ctx.inject(['commands'], (c) => {
    const commands = (c as unknown as { commands: CommandRuntimeLike }).commands
    const disposeCmd = commands.register({
      name: 'agy',
      description: '刷新并查看 Antigravity / Gemini 模型与 API Key（/agy refresh ｜ status ｜ models）',
      input: { hint: 'refresh | status | models' },
      handler: (inv) => handleAgyCommand({ store, refreshService, liveRegistrar }, inv.rawInput),
    })
    commandRegistered = true
    c.effect(() => () => {
      disposeCmd()
      commandRegistered = false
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
        const out = await dispatchAgyApi(
          {
            version,
            store,
            refreshService,
            liveRegistrar,
            isCommandRegistered: () => commandRegistered,
            cliMonitor,
            hubManager,
          },
          method,
          url.pathname,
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

  ctx.effect(() => () => {
    if (typeof disposeApi === 'function') disposeApi()
    if (typeof disposePage === 'function') disposePage()
    hubManager.dispose()
    liveRegistrar.dispose()
  })
}
