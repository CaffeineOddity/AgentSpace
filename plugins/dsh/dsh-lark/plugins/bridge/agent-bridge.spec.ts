import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { API_PREFIX, dispatchApi } from '../api.ts'
import { FileLarkConfigStore } from '../config/store.ts'
import { RingLogger, sanitizeLogMessage } from '../logger.ts'
import { BotRuntimeManager } from '../transport/manager.ts'
import type { LarkBotTransport, LarkTransportFactory } from '../transport/types.ts'
import type { AgentAskRequest, AgentBotLike, LarkBotConfig, LarkRawMessageEvent } from '../types.ts'
import { FALLBACK_TEXT, LarkAgentBridge } from './agent-bridge.ts'

class FakeTransport implements LarkBotTransport {
  readonly botId: string
  readonly appId: string
  readonly sent: Array<{ chatId: string; msgType: string; content: string }> = []
  readonly reactions: Array<{ messageId: string; emojiType: string }> = []
  started = 0
  stopped = 0
  uploadShouldFail = false
  private handler?: (event: LarkRawMessageEvent) => Promise<void>

  constructor(bot: LarkBotConfig) {
    this.botId = bot.id
    this.appId = bot.appId
  }

  async start(onMessage: (event: LarkRawMessageEvent) => Promise<void>): Promise<void> {
    this.started += 1
    this.handler = onMessage
  }

  async stop(): Promise<void> {
    this.stopped += 1
  }

  async emit(event: LarkRawMessageEvent): Promise<void> {
    if (this.handler) await this.handler(event)
  }

  getStatus() {
    return {
      botId: this.botId,
      appId: this.appId,
      state: this.started > this.stopped ? ('connected' as const) : ('stopped' as const),
      botOpenId: `ou_bot_${this.appId}`,
      botName: this.appId,
      reconnectAttempts: 0,
      lastError: '',
      lastEventAt: null,
    }
  }

  async sendMessage(chatId: string, msgType: 'text' | 'interactive' | 'image', content: string): Promise<void> {
    this.sent.push({ chatId, msgType, content })
  }

  async addReaction(messageId: string, emojiType: string): Promise<void> {
    this.reactions.push({ messageId, emojiType })
  }

  async uploadImage(sourceUrl: string): Promise<string> {
    if (this.uploadShouldFail) throw new Error('upload boom')
    return `img_key_${sourceUrl}`
  }
}

function makeTempStore(): { dir: string; store: FileLarkConfigStore; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lark-bridge-'))
  return {
    dir,
    store: new FileLarkConfigStore(dir),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('LarkAgentBridge routes inbound ask, handles reaction ack, deliver, conversationKey and listGroupAgents', async () => {
  const { store, cleanup } = makeTempStore()
  try {
    const logger = new RingLogger()
    const bot1 = store.upsertBot({
      name: '研发',
      appId: 'cli_1',
      appSecret: 'sec_111111',
      agentId: 'a1',
      allowedChatIds: ['oc_team'],
      ackMode: 'reaction',
    })
    store.upsertBot({
      name: '设计',
      appId: 'cli_2',
      appSecret: 'sec_222222',
      agentId: 'a2',
      allowedChatIds: ['oc_team'],
    })

    const transports = new Map<string, FakeTransport>()
    const factory: LarkTransportFactory = {
      create: (b) => {
        const t = new FakeTransport(b)
        transports.set(b.appId, t)
        return t
      },
    }

    const asks: AgentAskRequest[] = []
    const fakeHub: AgentBotLike = {
      listAgents: () => [
        { id: 'a1', name: '研发专家', description: '写代码', workspace: '/tmp/a1' },
        { id: 'a2', name: '设计专家', description: '画图', workspace: '/tmp/a2' },
      ],
      registerProvider: () => () => undefined,
      async ask(req) {
        asks.push(req)
        return {
          messages: [{ kind: 'text', text: '已接，正在处理（agent「研发专家」）', url: '', atUserIds: [], atAll: false }],
          pending: null,
        }
      },
    }

    let manager!: BotRuntimeManager
    const bridge = new LarkAgentBridge({
      store,
      logger,
      getAgentBot: () => fakeHub,
      getSenderByAppId: (appId) => manager.getTransportByAppId(appId),
    })
    manager = new BotRuntimeManager(store, factory, logger, (b, ev, openId) => bridge.handleInbound(b, ev, openId))
    await manager.syncFromStore()

    const t1 = transports.get('cli_1')!
    assert.equal(t1.started, 1)

    // 1. 验证 conversationKey 与 listGroupAgents
    assert.equal(bridge.conversationKey({ app_id: 'cli_1', chat_id: 'oc_team' }), 'oc_team')
    const members = bridge.listGroupAgents({ app_id: 'cli_1', chat_id: 'oc_team' })
    assert.deepEqual(
      members.map((m) => m.agentId),
      ['a1', 'a2'],
    )

    // 2. 群内 @ 机器人触发入站 ask
    await t1.emit({
      event_id: 'evt_1',
      sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice' } },
      message: {
        message_id: 'om_1',
        chat_id: 'oc_team',
        chat_type: 'group',
        message_type: 'text',
        content: '{"text":"@_user_1 帮我分析一下架构"}',
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_cli_1' } }],
      },
    })

    assert.equal(asks.length, 1)
    assert.equal(asks[0]?.agentId, 'a1')
    assert.equal(asks[0]?.meta.providerId, 'feishu')
    assert.deepEqual(asks[0]?.meta.sessionParts, { app_id: 'cli_1', chat_id: 'oc_team' })
    assert.equal(asks[0]?.meta.sender, 'ou_alice')
    assert.equal(t1.reactions.length, 1)
    assert.equal(t1.reactions[0]?.emojiType, 'OnIt')
    // ackMode=reaction 不重复发文字回执
    assert.equal(t1.sent.length, 0)

    // 3. 重复事件被幂等去重拦截
    await t1.emit({
      event_id: 'evt_1',
      sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice' } },
      message: {
        message_id: 'om_1',
        chat_id: 'oc_team',
        chat_type: 'group',
        message_type: 'text',
        content: '{"text":"@_user_1 帮我分析一下架构"}',
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_cli_1' } }],
      },
    })
    assert.equal(asks.length, 1)

    // 4. 异步 deliver 推送 markdown 卡片 + 图片
    await bridge.deliver({
      sessionParts: { provider_id: 'feishu', app_id: 'cli_1', chat_id: 'oc_team' },
      messages: [
        { kind: 'markdown', text: '分析完成', url: '', atUserIds: ['ou_alice'], atAll: false },
        { kind: 'image', text: '架构图', url: '/tmp/arch.png', atUserIds: [], atAll: false },
      ],
    })
    assert.equal(t1.sent.length, 2)
    assert.equal(t1.sent[0]?.msgType, 'interactive')
    assert.equal(t1.sent[1]?.msgType, 'image')
    assert.match(t1.sent[1]?.content ?? '', /img_key_\/tmp\/arch\.png/)

    // 5. 图片上传失败降级为文本
    t1.uploadShouldFail = true
    await bridge.deliver({
      sessionParts: { app_id: 'cli_1', chat_id: 'oc_team' },
      messages: [{ kind: 'image', text: '失败图', url: '/tmp/missing.png', atUserIds: [], atAll: false }],
    })
    assert.equal(t1.sent[2]?.msgType, 'text')
    assert.match(t1.sent[2]?.content ?? '', /missing\.png/)

    // 6. 仅改 agentId 不应重启 WSClient；改 appSecret 才重启
    store.upsertBot({ id: bot1.id, appId: 'cli_1', agentId: 'a2' })
    await manager.syncFromStore()
    assert.equal(t1.stopped, 0)

    store.upsertBot({ id: bot1.id, appId: 'cli_1', appSecret: 'sec_new_999' })
    await manager.syncFromStore()
    assert.equal(t1.stopped, 1)
    assert.equal(transports.get('cli_1')?.started, 1)

    await manager.stopAll()
  } finally {
    cleanup()
  }
})

test('LarkAgentBridge degrades gracefully when hub is offline or bot is unbound', async () => {
  const { store, cleanup } = makeTempStore()
  try {
    const logger = new RingLogger()
    const unbound = store.upsertBot({ name: '未绑', appId: 'cli_unbound', appSecret: 'sec_u1', agentId: '' })
    const bound = store.upsertBot({ name: '已绑', appId: 'cli_bound', appSecret: 'sec_b1', agentId: 'a1' })
    const tUnbound = new FakeTransport(unbound)
    const tBound = new FakeTransport(bound)

    const bridge = new LarkAgentBridge({
      store,
      logger,
      getAgentBot: () => undefined,
      getSenderByAppId: (appId) => (appId === 'cli_unbound' ? tUnbound : tBound),
    })

    const p2p = (id: string): LarkRawMessageEvent => ({
      event_id: id,
      sender: { sender_type: 'user', sender_id: { open_id: 'ou_u' } },
      message: { message_id: `m_${id}`, chat_id: 'oc_1', chat_type: 'p2p', message_type: 'text', content: '{"text":"hello"}' },
    })

    await bridge.handleInbound(unbound, p2p('1'), 'ou_bot')
    assert.match(tUnbound.sent[0]?.content ?? '', new RegExp(FALLBACK_TEXT.agentUnbound.slice(0, 8)))

    await bridge.handleInbound(bound, p2p('2'), 'ou_bot')
    assert.match(tBound.sent[0]?.content ?? '', new RegExp(FALLBACK_TEXT.hubUnavailable.slice(0, 8)))

    // 未绑定 agentId 但中枢提供默认大脑（CEO）时自动路由到默认大脑
    const asked: string[] = []
    const tDefault = new FakeTransport(unbound)
    const bridgeWithDefault = new LarkAgentBridge({
      store,
      logger,
      getAgentBot: () => ({
        listAgents: () => [{ id: 'ceo', name: 'CEO', description: '', workspace: '/tmp/ceo' }],
        getDefaultAgent: () => ({ id: 'ceo', name: 'CEO', description: '', workspace: '/tmp/ceo' }),
        registerProvider: () => () => undefined,
        ask: async (req) => {
          asked.push(req.agentId)
          return { messages: [], pending: null }
        },
      }),
      getSenderByAppId: () => tDefault,
    })
    await bridgeWithDefault.handleInbound(unbound, p2p('3'), 'ou_bot')
    assert.deepEqual(asked, ['ceo'])
  } finally {
    cleanup()
  }
})

test('dispatchApi serves health, agents, bots CRUD, reconnect, logs and sanitizes secrets', async () => {
  const { store, cleanup } = makeTempStore()
  try {
    const logger = new RingLogger()
    logger.info('test', 'leak app_secret=my_top_secret Bearer abcdefghijklmnop')
    assert.equal(sanitizeLogMessage('app_secret=12345'), 'app_secret=***')

    let synced = 0
    const deps = {
      version: '0.0.1',
      store,
      logger,
      getAgentBot: () => ({
        listAgents: () => [{ id: 'a1', name: '助手', description: '', workspace: '/tmp/a1' }],
        registerProvider: () => () => undefined,
        ask: async () => ({ messages: [], pending: null }),
      }),
      isProviderRegistered: () => true,
      listRuntimeStatuses: () =>
        store.listBots().map((b) => ({
          botId: b.id,
          appId: b.appId,
          state: 'connected' as const,
          botOpenId: 'ou_x',
          botName: b.name,
          reconnectAttempts: 0,
          lastError: '',
          lastEventAt: null,
        })),
      getRuntimeStatus: (botId: string) => ({
        botId,
        appId: store.getBotById(botId)?.appId ?? '',
        state: 'connected' as const,
        botOpenId: 'ou_x',
        botName: 'bot',
        reconnectAttempts: 0,
        lastError: '',
        lastEventAt: null,
      }),
      syncRuntime: async () => {
        synced += 1
      },
      reconnectBot: async (id: string) => Boolean(store.getBotById(id)),
    }

    const created = await dispatchApi(deps, 'POST', `${API_PREFIX}/bots`, new URLSearchParams(), {
      name: '飞书测试',
      appId: 'cli_test',
      appSecret: 'super_secret_val',
      agentId: 'a1',
    })
    assert.equal(created.status, 200)
    assert.equal(synced, 1)
    const botId = (created.body.bot as { id: string }).id

    const health = await dispatchApi(deps, 'GET', `${API_PREFIX}/health`, new URLSearchParams(), {})
    assert.equal(health.status, 200)
    assert.equal(health.body.agentBotReady, true)
    assert.equal(health.body.providerRegistered, true)
    assert.equal(health.body.botCount, 1)

    const agentsRes = await dispatchApi(deps, 'GET', `${API_PREFIX}/agents`, new URLSearchParams(), {})
    assert.equal((agentsRes.body.agents as unknown[]).length, 1)

    const reconnectRes = await dispatchApi(deps, 'POST', `${API_PREFIX}/bots/${botId}/reconnect`, new URLSearchParams(), {})
    assert.equal(reconnectRes.status, 200)

    const logsRes = await dispatchApi(deps, 'GET', `${API_PREFIX}/logs`, new URLSearchParams('level=info'), {})
    const allLogs = JSON.stringify(logsRes.body.logs)
    assert.equal(allLogs.includes('my_top_secret'), false)

    const delRes = await dispatchApi(deps, 'DELETE', `${API_PREFIX}/bots/${botId}`, new URLSearchParams(), {})
    assert.equal(delRes.status, 200)
    assert.equal(synced, 2)
  } finally {
    cleanup()
  }
})
