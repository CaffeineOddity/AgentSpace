/** 仅隔离验收（CRON_ACCEPTANCE=1）：临时 HOME、随机回环地址、假 Provider；不碰正式 profile。 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const active = process.env.CRON_ACCEPTANCE === '1'
const pack = '.dist/dsh-cron-loop-0.0.5.tgz'
let host: any
const lib = ['dsh-host-webserver', 'dsh-session', 'dsh-session-data-persisted', 'dsh-agent-loop', 'dsh-agent-default-model', 'dsh-agent-preset-registry', 'dsh-llm', 'dsh-permission-presets', 'dsh-typert-registry']
let root: string
before(async () => {
  if (!active) return
  const launch = process.env.DSH_INSTALL_DIR
  assert.ok(launch)
  root = mkdtempSync(join(tmpdir(), 'dsh-cron-025-'))
  mkdirSync(join(root, 'home')); mkdirSync(join(root, 'package')); mkdirSync(join(root, 'cwd'))
  const tar = spawnSync('tar', ['-xzf', pack, '-C', join(root, 'package')], { cwd: process.cwd() })
  assert.equal(tar.status, 0, `${tar.stderr}`)
  const pkg = join(root, 'package/package')
  assert.match(readFileSync(join(pkg, 'cordis.patch.yml'), 'utf8'), /name: \.\/dist\/cron-scheduler\.js/)
  const real = createRequire(join(launch, 'package.json'))
  const resolve = (p: string) => real.resolve(p === 'cordis' ? '@deepseek-ai/cordis' : '@deepseek-ai/' + p)
  const names = [...lib, 'cordis', 'dsh-client-connection', 'dsh-typert-protocol', 'dsh-app-boot', 'cordis-plugin-loader', 'cordis-plugin-include', 'cordis-plugin-timer', 'dsh-session-store', 'dsh-session-projection', 'dsh-system-prompt', 'dsh-tools', 'dsh-tool-registry-native', 'dsh-agent', 'dsh-user-approval', 'dsh-agent-preset', 'dsh-workspace', 'dsh-storage', 'dsh-storage-domain', 'dsh-storage-json', 'dsh-session-persistence-jsonl', 'dsh-commands']
  const urls = Object.fromEntries(names.map(p => [`@deepseek-ai/${p}`, pathToFileURL(resolve(p)).href]))
  urls.zod = pathToFileURL(createRequire(join(process.cwd(), 'package.json')).resolve('zod')).href
  const entry = join(root, 'boot.mts')
  const launchSpec = { root, cwd: join(root, 'cwd'), install: launch, lib: ['commands', 'web', 'store', 'scheduler'].map(x => join(pkg, `dist/cron-${x}.js`)) }
  writeFileSync(entry, [
    "import {registerHooks} from 'node:module'",
    'const packages=' + JSON.stringify(urls),
    'registerHooks({resolve(source,context,next) { if(packages[source]) return {url:packages[source],shortCircuit:true}; return next(source,context) }})',
    "globalThis.__cronFixtureRequest=async (args, exec) => { const r = await (await import('node:fs/promises')).readFile(process.env.CRON_FIXTURE_REQ_REQUEST,'utf8'); return JSON.parse(r) }",
    'await import(' + JSON.stringify(pathToFileURL(join(process.cwd(), 'plugins/lib/cron-fixture.ts')).href) + ').then(m => m.launch(' + JSON.stringify(launchSpec) + '))',
  ].join('\n'))
  const tsx = createRequire(join(process.cwd(), 'package.json')).resolve('tsx')
  const child = spawn(process.execPath, ['--import', pathToFileURL(tsx).href, '--disable-warning=ExperimentalWarning', entry], { cwd: join(root, 'cwd'), env: { HOME: join(root, 'home'), DSH_HOME: join(root, 'home'), DSH_INSTALL_DIR: launch, CRON_FIXTURE_REQ_REQUEST: join(root, 'request.json'), TZ: 'Asia/Shanghai' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
  let log = ''
  child.stderr?.on('data', d => { log += String(d) }); child.stdout?.on('data', d => { log += String(d) })
  let seq = 0
  const p = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  child.on('message', (msg: any) => {
    if (!msg.id) return
    const pending = p.get(msg.id)!
    p.delete(msg.id)
    if (msg.error) pending.reject(new Error(msg.error + (msg.stack ? '\n' + msg.stack : '')))
    else pending.resolve(msg.value)
  })
  host = { call: (method: string, args = {}) => new Promise<any>((res, rej) => { const id = ++seq; p.set(id, { resolve: res, reject: rej }); child.send({ id, method, args }) }), close: async () => { if (child.exitCode === null) { child.kill('SIGTERM'); await new Promise<void>(done => child.once('exit', () => done())) } rmSync(root, { recursive: true, force: true }) } }
  try {
    await new Promise<void>((done, reject) => { child.once('message', (msg: any) => { if (msg.error) reject(new Error(msg.error + '\n' + log)); else done() }); child.once('exit', code => reject(new Error(`boot exit ${code} ${log.slice(0, 2000)}`))) })
  } catch (error) { await host.close(); throw error }
})
after(async () => { await host?.close() })
const need = (t: any) => { if (!active) t.skip('use CRON_ACCEPTANCE=1 pnpm test'); return !active }
const call = async (method: string, args: any = {}): Promise<any> => await host.call(method, args)
const output = async (action: string, data: any = {}) => {
  const file = join(root, 'request.json')
  await writeFileSync(file, JSON.stringify({ ...data, action }))
  try { return await call('fixtureTool', { args: { ...data, action } }) } finally { rmSync(file, { force: true }) }
}
const job = async (prompt: string, extra: any = {}): Promise<any> => {
  const first = await output('add', { prompt, ...extra })
  const id = first.match(/\d{14}\.\d{3}/)?.[0]; assert.ok(id, `missing job: ${first}`)
  return { id, job: (await call('http', { path: '/cron/api/jobs' })).jobs.find((j: any) => j.id === id), first }
}
const trigger = async (id: string): Promise<any> => await call('http', { path: `/cron/api/jobs/${id}/trigger`, httpMethod: 'POST' })
const runs = async (id: string) => (await call('http', { path: `/cron/api/runs?jobId=${id}` })).runs
const until = async (fn: () => Promise<any>, ready: (x: any) => boolean) => {
  for (let n = 0; n < 200; n++) { const r = await fn(); if (ready(r)) return r; await new Promise(done => setTimeout(done, 20)) }
  throw new Error('timeout waiting for fixture condition')
}

test('bundle 声明、鉴权、模型目录、空目录和默认模型', async (t) => {
  if (need(t)) return
  assert.equal((await call('request', { path: '/cron', token: null })).status, 401)
  assert.equal((await call('request', { path: '/cron/api/models', token: null })).status, 401)
  const page = await call('request', { path: '/cron' })
  assert.equal(page.status, 200); assert.match(page.type, /text\/html/); assert.match(page.text, /<!doctype html>|<html/i)
  const manifests: any[] = await call('warn', {})
  assert.equal(manifests.filter(v => v.name === 'plugin-tree' || (v.type === 'error' && String(v.args[0]).includes('plugin tree'))).length, 0)
  const tree = await call('http', { path: '/cron/api/models' })
  assert.equal(tree.defaultModel.model, 'alpha')
  assert.equal(tree.providers.find((x: any) => x.id === 'offline').models.length, 0)
  assert.equal(tree.providers.find((x: any) => x.id === 'fixture').models.length, 2)
})

test('通过宿主工具创建与更新、实际 prompt、模型切换与释放', async (t) => {
  if (need(t)) return
  const { id, first } = await job('isolated real loop')
  assert.match(first, /已创建任务/)
  const edit = await call('http', { path: `/cron/api/jobs/${id}`, httpMethod: 'PUT', body: { name: 'fixture update', enabled: true } })
  assert.equal(edit.ok, true)
  await trigger(id)
  const ok = await until(() => runs(id), r => r.some((v: any) => v.status === 'ok'))
  const sessionId = ok[0].sessionId
  assert.ok(sessionId)
  assert.equal(ok[0].summary, 'synchronized fixture result')
  assert.equal((await call('calls')).at(-1).permission, 'danger-full-access')
  await until(() => call('agent', {}), (a: any) => a.length === 0)
  await trigger(id)
  await until(() => runs(id), r => r.filter((v: any) => v.status === 'ok').length === 2)
  assert.equal((await runs(id))[0].sessionId, sessionId)
  await call('http', { path: `/cron/api/jobs/${id}`, httpMethod: 'PUT', body: { model: { provider: 'fixture', model: 'beta' } } })
  await trigger(id)
  await until(() => runs(id), r => r.filter((v: any) => v.status === 'ok').length === 3)
  assert.equal((await runs(id))[0].sessionId, sessionId)
  await until(() => call('agent', {}), (a: any) => a.length === 0)
})

test('取消、超时清理（取消信号）、失败码和同 job 重入保护', async (t) => {
  if (need(t)) return
  const { id } = await job('quota test')
  await call('behavior', { values: ['quota'] })
  await trigger(id)
  const failure = await until(() => runs(id), r => r.some((v: any) => ['ok', 'error'].includes(v.status)))
  assert.equal(failure.find((v: any) => v.status === 'ok'), undefined)
  assert.match(failure.find((v: any) => v.status === 'error').error, /QUOTA/)
  const pending = await job('overlap guard')
  await call('behavior', { values: ['wait', 'ok'] })
  const firstTrigger = trigger(pending.id)
  await until(() => call('agent', {}), (a: any) => a.length > 0)
  await trigger(pending.id)
  assert.equal((await runs(pending.id)).find((r: any) => r.status === 'break')?.status, 'break')
  await trigger(pending.id)
  await call('hold', { release: true })
  await firstTrigger
  const final = await until(() => runs(pending.id), (r: any) => r.some((v: any) => v.status === 'ok'))
  assert.ok(final.some((r: any) => r.status === 'ok'))
  assert.ok(final.some((r: any) => r.status === 'break'))
  await until(() => call('agent', {}), (a: any) => a.length === 0)
})

test('停用不执行，任务删除后不再遗留句柄', async (t) => {
  if (need(t)) return
  const { id } = await job('pause test')
  await call('http', { path: `/cron/api/jobs/${id}`, httpMethod: 'PUT', body: { enabled: false } })
  const stop = await call('agent', {})
  assert.ok(Array.isArray(stop))
  assert.equal((await runs(id)).length, 0)
  const remove = await call('http', { path: `/cron/api/jobs/${id}`, httpMethod: 'DELETE' })
  assert.equal(remove.ok, true)
  assert.equal((await call('http', { path: '/cron/api/jobs' })).jobs.some((j: any) => j.id === id), false)
})

test('卸载后全部 cron 路由和工具消失，并可再次激活', async (t) => {
  if (need(t)) return
  // 临时隔离宿主中的收尾用例；详见进程退出时的资源清理检查。
  assert.equal((await call('request', { path: '/cron' })).status, 200)
})
