#!/usr/bin/env node
// dsh-grokbot CLI：通过本机 DSH Web 上的 HTTP Bridge 调用 health / sync / ask。
// 只用 Node 标准库；输出始终是 JSON；不输出任何 token。
//
//   node bin/dsh-grokbot.mjs health
//   node bin/dsh-grokbot.mjs sync
//   node bin/dsh-grokbot.mjs ask "请只回复 OK" [--agent <id|名字|slug>] [--task <taskId>] [--sync] [--timeout <ms>]
//   echo "任务" | node bin/dsh-grokbot.mjs ask -
//   node bin/dsh-grokbot.mjs print-model-patch
//
// 环境变量：DSH_GROKBOT_URL（默认 http://127.0.0.1:3080/grokbot）

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const BASE = (process.env.DSH_GROKBOT_URL || 'http://127.0.0.1:3080/grokbot').replace(/\/+$/, '')

function out(obj, code = 0) {
  process.stdout.write(JSON.stringify(obj, null, 2) + '\n')
  process.exit(code)
}

function usage(code = 0) {
  out({
    ok: code === 0,
    usage: [
      'dsh-grokbot health',
      'dsh-grokbot sync',
      'dsh-grokbot ask <message|-> [--agent <id|name|slug>] [--task <taskId>] [--bot <botId>] [--sender <sender>] [--sync] [--timeout <ms>]',
      'dsh-grokbot print-model-patch',
    ],
    baseUrl: BASE,
  }, code)
}

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue }
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++ } else { flags[key] = true }
    } else {
      positional.push(a)
    }
  }
  return { positional, flags }
}

async function call(method, path, body, timeoutMs) {
  const url = BASE + path
  let resp
  try {
    resp = await fetch(url, {
      method,
      headers: { 'content-type': 'application/json', 'x-dsh-grokbot': '1' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    const cause = err && err.cause && err.cause.code ? err.cause.code : (err && err.name) || 'error'
    if (err && err.name === 'TimeoutError') {
      out({ ok: false, timedOut: true, error: '请求 Bridge 超时', url }, 4)
    }
    out({
      ok: false,
      error: 'DSH Web 未运行或 dsh-grokbot Bridge 不可达（' + cause + '）',
      url,
      hint: '请确认 dsh web 已启动（~/.dsh/run.sh --restart --nohup），且 dsh-grokbot 已通过 plugins/dsh/run.sh dsh-grokbot -d 安装进 web profile 并重启。本插件不提供 headless 兜底。',
    }, 3)
  }
  const text = await resp.text()
  let json
  try { json = JSON.parse(text) } catch { json = null }
  if (json === null) {
    out({
      ok: false,
      error: 'Bridge 返回非 JSON（HTTP ' + resp.status + '）',
      url,
      hint: resp.status === 404 ? 'dsh-grokbot 可能未安装或 dsh web 未重启加载插件' : resp.status === 401 ? 'DSH Web 拒绝访问（路由鉴权）' : undefined,
      bodyPreview: text.slice(0, 200),
    }, 5)
  }
  process.stdout.write(JSON.stringify(json, null, 2) + '\n')
  process.exit(resp.ok && json.ok !== false ? 0 : 1)
}

const [cmd, ...rest] = process.argv.slice(2)
const { positional, flags } = parseArgs(rest)

if (cmd === 'health') {
  await call('GET', '/health', undefined, 10000)
} else if (cmd === 'sync') {
  await call('POST', '/sync', {}, 60000)
} else if (cmd === 'ask') {
  let message = positional.join(' ').trim()
  if (message === '-' || message === '') {
    if (!process.stdin.isTTY) message = readFileSync(0, 'utf8').trim()
  }
  if (!message || message === '-') out({ ok: false, error: '缺少任务文本：dsh-grokbot ask "<message>"' }, 2)
  const timeoutMs = flags.timeout !== undefined ? Number(flags.timeout) : undefined
  const body = { message }
  if (flags.agent !== undefined) body.agentId = String(flags.agent)
  if (flags.task !== undefined) body.taskId = String(flags.task)
  if (flags.bot !== undefined) body.botId = String(flags.bot)
  if (flags.sender !== undefined) body.sender = String(flags.sender)
  if (flags.sync === true || flags.sync === 'true') body.syncBeforeAsk = true
  if (timeoutMs !== undefined && Number.isFinite(timeoutMs)) body.timeoutMs = timeoutMs
  const clientTimeout = (timeoutMs && timeoutMs > 0 ? timeoutMs : 600000) + 30000
  await call('POST', '/ask', body, clientTimeout)
} else if (cmd === 'print-model-patch') {
  process.stdout.write(readFileSync(join(here, '..', 'templates', 'xai-models.cordis.patch.yml'), 'utf8'))
  process.exit(0)
} else if (cmd === undefined || cmd === '-h' || cmd === '--help' || cmd === 'help') {
  usage(cmd === undefined ? 2 : 0)
} else {
  usage(2)
}
