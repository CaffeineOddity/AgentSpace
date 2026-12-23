/** 隔离验收：新进程用临时 HOME、随机回环端点和假 Provider。绝不加载正式 profile 或安装任何包。 */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
type Any = Record<string, any>;
export async function launch(spec: Any) {
  const { root, cwd, install, lib, plugins = [] } = spec
  const req = createRequire(join(install, 'package.json'))
  const load = async (name: string) => import(req.resolve(`@deepseek-ai/${name}`))
  // 不靠 Node 的 bare package 搜索，避免从包外拾取真实依赖或配置。
  const cordis: Any = await import('@deepseek-ai/cordis')
  const Context: Any = cordis.Context ?? cordis.default
  const { default: Loader } = await load('cordis-plugin-loader')
  const { default: Timer } = await load('cordis-plugin-timer')
  const { default: Llm, LlmAdapter } = await load('dsh-llm')
  const { default: Sessions } = await load('dsh-session-store')
  const { default: SessionData } = await load('dsh-session-data-persisted')
  const { default: Projections } = await load('dsh-session-projection')
  const { default: SystemPrompt } = await load('dsh-system-prompt')
  const { default: Tools } = await load('dsh-tools')
  const Native = await load('dsh-tool-registry-native')
  const { default: AgentRegistry } = await load('dsh-agent')
  const { default: Loop } = await load('dsh-agent-loop')
  const { default: Default } = await load('dsh-agent-default-model')
  const { default: Approval } = await load('dsh-user-approval')
  const { default: Presets } = await load('dsh-permission-presets')
  const { default: Roster } = await load('dsh-agent-preset-registry')
  const { default: Preset } = await load('dsh-agent-preset')
  const { default: Jsonl } = await load('dsh-session-persistence-jsonl')
  const { default: StorageJson } = await load('dsh-storage-json')
  const { default: StorageDomain } = await load('dsh-storage-domain')
  const { default: Storage } = await load('dsh-storage')
  const { default: Workspace } = await load('dsh-workspace')
  const { default: WebServer } = await load('dsh-host-webserver')
  const { default: Typert } = await load('dsh-typert-registry')
  const { default: Commands } = await load('dsh-commands')
  const token = randomBytes(32).toString('hex')
  const ctx = new (Context as new () => Any)()
  ctx.baseUrl = new URL('../../../', import.meta.url).href
  ctx.provide('dshHomePath', (...segments: string[]) => join(root, 'home', ...segments))
  ctx.provide('dshPath', (...segments: string[]) => join(root, 'home', ...segments))
  ctx.provide('cmdlineArgs', [] as never)
  ctx.provide('launchEnvironment', {} as never)
  const diagnostics: unknown[] = []
  ctx.logger.exporter({ levels: { default: 2 }, export: ({ type, name, args, ts }: Any) => { diagnostics.push({ type, name, args: args.map((a: Any) => a instanceof Error ? { message: a.message, stack: a.stack } : a), ts }) } })
  const signals: Any[] = []
  const calls: Any[] = []
  const behaviors: string[] = []
  let hold: ((() => void) | undefined)
  class Fake extends LlmAdapter {
    constructor() { super() }
    async listModels(provider: string) {
      if (provider === 'offline') throw new Error('synthetic temporary unavailable catalog')
      return provider === 'fixture' ? ['alpha', 'beta'].map(id => ({ provider, id, name: id })) : []
    }
    async *stream(options: Any) {
      const behavior = behaviors.shift() ?? 'ok'
      const current = (ctx.agents.list() as Any[])[0]
      calls.push({ model: options.model, messageCount: options.messages.length, tools: options.tools.map((v: Any) => v.name), promptText: JSON.stringify(options.messages), permission: current === undefined ? null : ctx.permissionPresets.current(current.session) })
      signals.push({ behavior, signal: options.signal })
      if (behavior === 'wait') await new Promise<void>(resolve => { hold = resolve })
      if (behavior === 'quota') { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA', message: 'synthetic limit' } } }; return }
      if (behavior === 'cancel-api') {
        await fetch(`${ctx.webServer.getOrigin()}/cron/api/runs/__no_such_run__`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } })
      }
      yield { type: 'block-start', blockType: 'text', index: 0 }
      yield { type: 'text-delta', index: 0, text: behavior === 'quota' ? 'ignored' : 'synchronized fixture result' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'synchronized fixture result' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  const spawned = async (p: Any, config: Any, label: string = '') => { if (!p) throw new Error('fixture service module has no default export: ' + label); const fiber = await ctx.plugin(p, config); await ctx.loader.await(); return fiber }
  await spawned(Loader, {})
  // 仅用本任务在临时 HOME 的配置；模块从实际安装或临时解包入口导入。
  ctx.provide('shell', { sandboxMode: 'workspace-write' } as never)
  ctx.provide('workspaceRegistry', { archivedSessionIds: [], create: async () => ({ attachSession: async () => {} }) } as never)
  for (const p of [[Timer, {}, 'Timer'], [Sessions, {}, 'Sessions'], [SessionData, {}, 'SessionData'], [Projections, {}, 'Projections'], [SystemPrompt, {}, 'SystemPrompt'], [Tools, {}, 'Tools'], [Native, {}, 'Native'], [AgentRegistry, {}, 'AgentRegistry'], [Llm, {}, 'Llm'], [Loop, {}, 'Loop'], [Approval, {}, 'Approval'], [Commands, {}, 'Commands'], [Presets, {}, 'Presets'], [Roster, { default: 'standard' }, 'Roster'], [WebServer, { host: '127.0.0.1', port: 0 }, 'WebServer'], [Default, { provider: 'fixture', model: 'alpha' }, 'Default']]) await spawned(p[0] as Any, p[1], p[2] as string)
  ctx.llm.registerConfigurableProviders([{ provider: 'fixture', displayName: 'Fixture', settingsNs: 'fixture', settingsPath: [] }, { provider: 'offline', displayName: 'Offline fixture', settingsNs: 'offline', settingsPath: [] }])
  ;(ctx.llm as Any).registerAdapter(['fixture', 'offline'], new Fake())
  const peer = { id: 'fixture-peer', principal: { kind: 'owner' }, signal: new AbortController().signal }
  ;(ctx as Any).on('webserver/authorize', (r: Any): Any => r.headers.authorization === `Bearer ${token}` ? { kind: 'allow', peer } : { kind: 'deny', status: 401 })
  await spawned(Preset, { id: 'standard', plugins: [] })
  for (const name of [...lib, ...plugins]) { const m = await import(pathToFileURL(name).href); await spawned(m, {}) }
  await ctx.loader.await()
  const origin = ctx.webServer.getOrigin()
  process.send!({ ready: true, origin })
  const hasAgent = (id: string) => ctx.agents.get(id) !== undefined
  const running = async (body: string) => JSON.parse(await (await fetch(origin + body, { headers: { authorization: `Bearer ${token}` } })).text())
  const doCall = async (method: string, args: Any) => {
    if (method === 'request') { const headers: Record<string, string> = {}; if (args.token !== null) headers.authorization = `Bearer ${args.token ?? token}`; if (args.body !== undefined) headers['content-type'] = 'application/json'; const res = await fetch(origin + args.path, { method: args.httpMethod ?? 'GET', headers, body: args.body === undefined ? undefined : JSON.stringify(args.body) }); return { status: res.status, type: res.headers.get('content-type'), text: await res.text() } }
    if (method === 'warn') return diagnostics
    if (method === 'agent') return (await ctx.agents.list()).map((a: Any) => a.id)
    if (method === 'calls') return calls
    if (method === 'behavior') { behaviors.push(...args.values); return behaviors.length }
    if (method === 'signal') return signals.at(-1)?.signal.aborted ?? null
    if (method === 'hold' && args.release) { const resolve = hold; hold = undefined; resolve?.(); return true }
    if (method === 'network') return (await fetch('https://network.invalid/cron-fixture/no-outbound', { signal: AbortSignal.timeout(1) }).catch(e => String(e)))
    if (method === 'fixtureTool') {
      const entry = ctx.tools.get('cron_job') as Any
      if (!entry) throw new Error('cron_job tool is not registered')
      const exec = { agent: { session: { header: { cwd } } }, signal: args.signal }
      if (args.args.action === 'list') return await entry.execute({ action: 'list' }, exec)
      const prompt = args.args.prompt ?? 'fixture task'
      const body = { cwd, cron: args.args.cron ?? '0 0 1 1 *', prompt, ...args.args.body }
      return await entry.execute({ action: 'add', prompt, ...Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'prompt' && k !== 'cwd')) }, exec)
    }
    if (method === 'http') return await (await fetch(origin + args.path, { method: args.httpMethod ?? 'GET', headers: { authorization: `Bearer ${token}`, ...(args.body === undefined ? {} : { 'content-type': 'application/json' }) }, body: args.body === undefined ? undefined : JSON.stringify(args.body) })).json()
    if (method === 'archive') { const id = (await running('/cron/api/jobs')).jobs[0].sessionId; await ctx.workspaceRegistry.archiveSession(id, { stopActivity: true }); return true }
    if (method === 'stop') { await ctx.fiber.dispose(); return true }
    throw new Error('unknown fixture op: ' + method)
  }
  process.on('message', async (msg: { id: string; method: string; args: Any }) => {
    try { const value = await doCall(msg.method, msg.args); process.send!({ id: msg.id, value: value ?? null }) } catch (error) { process.send!({ id: msg.id, error: String(error), stack: error instanceof Error ? error.stack : undefined }) }
  })
}
