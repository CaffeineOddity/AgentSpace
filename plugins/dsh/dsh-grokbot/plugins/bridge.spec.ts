
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askPayload, dispatch, healthPayload, type AgentBotLike, type BridgeDeps } from './bridge.ts'
import type { AgentInfo } from './agents.ts'
import { computeSessionKey, selectAgent } from './agents.ts'

const agents: AgentInfo[] = [
  { id: 'a1', name: '设计师', slug: 'designer', workspace: '/missing', workspaceExists: false, sessionBySender: true },
  { id: 'a2', name: '庄夕瑶', slug: 'xiyao', workspace: '/ok', workspaceExists: true, sessionBySender: false },
]

function deps(bot: AgentBotLike | undefined, extra: Partial<BridgeDeps> = {}): BridgeDeps {
  return {
    getAgentBot: () => bot,
    config: { version: '0.0.1', defaultAgentId: '', syncBeforeAsk: false, askTimeoutMs: 1000 },
    listAgents: () => agents,
    sync: async () => ({ ok: true, synced: true, refreshed: false, remainingSeconds: 100, expiresAt: 'x', credentialsPath: '/c' }),
    ...extra,
  }
}

test('selectAgent falls back to first agent with existing workspace', () => {
  assert.equal(selectAgent(agents, undefined, '').agent?.id, 'a2')
  assert.equal(selectAgent(agents, 'xiyao', '').agent?.id, 'a2')
  assert.equal(selectAgent(agents, 'DESIGNER', '').agent?.id, 'a1')
  assert.ok(selectAgent(agents, 'nope', '').error)
})

test('sessionKey encoding matches agent-bot', () => {
  assert.equal(computeSessionKey('grokbot', { bot_id: 'b', group_id: 't1' }, 's', false), 'grokbot_b_t1')
  assert.equal(computeSessionKey('grokbot', { bot_id: 'b', group_id: 't1' }, 's', true), 'grokbot_b_t1_s')
})

test('health reports agents and readiness', () => {
  const h = healthPayload(deps({ listAgents: () => [], listProviders: () => [{ id: 'grokbot', label: 'Grok Bot' }], ask: async () => ({ messages: [], pending: null }) }))
  assert.equal(h.ok, true)
  assert.equal(h.agentBotReady, true)
  assert.equal(h.providerRegistered, true)
  assert.equal(h.defaultAgentId, 'a2')
})

test('ask flattens pending and returns structured result', async () => {
  let seen: unknown
  const bot: AgentBotLike = {
    listAgents: () => [],
    listProviders: () => [],
    ask: async (req) => {
      seen = req
      return { messages: [], pending: Promise.resolve([{ kind: 'markdown', text: 'OK' }]) }
    },
  }
  const r = await askPayload(deps(bot), { message: '请只回复 OK', taskId: 'T9' })
  assert.equal(r.status, 200)
  assert.equal(r.body.ok, true)
  assert.equal(r.body.text, 'OK')
  assert.equal(r.body.agentId, 'a2')
  assert.equal(r.body.sessionKey, 'grokbot_grokbot_T9')
  const req = seen as { context: string; meta: { providerId: string; sessionParts: Record<string, string> } }
  assert.equal(req.context, '用户[grokbot]: 请只回复 OK')
  assert.equal(req.meta.providerId, 'grokbot')
  assert.deepEqual(req.meta.sessionParts, { bot_id: 'grokbot', group_id: 'T9' })
})

test('ask times out cleanly', async () => {
  const bot: AgentBotLike = { listAgents: () => [], listProviders: () => [], ask: () => new Promise(() => {}) }
  const r = await askPayload(deps(bot), { prompt: 'hi', timeoutMs: 30 })
  assert.equal(r.status, 504)
  assert.equal(r.body.timedOut, true)
})

test('ask validates input and agent-bot availability', async () => {
  assert.equal((await askPayload(deps(undefined), { message: 'x' })).status, 503)
  const bot: AgentBotLike = { listAgents: () => [], listProviders: () => [], ask: async () => ({ messages: [], pending: null }) }
  assert.equal((await askPayload(deps(bot), {})).status, 400)
  assert.equal((await askPayload(deps(bot), { message: 'x', agentId: 'zzz' })).status, 404)
})

test('syncBeforeAsk failure stops ask', async () => {
  let asked = false
  const bot: AgentBotLike = { listAgents: () => [], listProviders: () => [], ask: async () => { asked = true; return { messages: [], pending: null } } }
  const d = deps(bot, { sync: async () => ({ ok: false, synced: false, refreshed: false, remainingSeconds: null, expiresAt: null, credentialsPath: '/c', error: 'boom' }) })
  const r = await askPayload(d, { message: 'x', syncBeforeAsk: true })
  assert.equal(r.status, 502)
  assert.equal(asked, false)
})

test('dispatch routing and methods', async () => {
  const d = deps(undefined)
  assert.equal((await dispatch(d, 'GET', '/grokbot/health', {})).status, 200)
  assert.equal((await dispatch(d, 'POST', '/grokbot/health', {})).status, 405)
  assert.equal((await dispatch(d, 'GET', '/grokbot/sync', {})).status, 405)
  assert.equal((await dispatch(d, 'POST', '/grokbot/sync/', {})).status, 200)
  assert.equal((await dispatch(d, 'GET', '/grokbot/nope', {})).status, 404)
})
