import assert from 'node:assert/strict'
import test from 'node:test'
import type { LarkBotConfig, LarkRawMessageEvent } from '../types.ts'
import { EventDeduplicator } from './dedup.ts'
import { evaluateInboundEvent } from './parser.ts'

const baseBot: LarkBotConfig = {
  id: 'b1',
  name: '助手',
  enabled: true,
  domain: 'feishu',
  appId: 'cli_bot1',
  appSecret: 'sec_123456',
  agentId: 'a1',
  allowP2p: true,
  requireMentionInGroup: true,
  allowedChatIds: ['oc_allowed'],
  ackMode: 'reaction',
  senderIdMode: 'open_id',
}

test('EventDeduplicator blocks duplicates within TTL and accepts after expiry', () => {
  const dedup = new EventDeduplicator(2000, 100)
  assert.equal(dedup.markIfNew(['evt_1', 'om_1'], 1000), true)
  assert.equal(dedup.markIfNew(['evt_1'], 1500), false)
  assert.equal(dedup.markIfNew(['evt_2', 'om_1'], 1500), false)
  assert.equal(dedup.markIfNew(['evt_1', 'om_1'], 3500), true)
})

test('evaluateInboundEvent handles p2p, group allowlist, @self mention, and post text', () => {
  // 忽略机器人自己发出的消息
  const appEvent: LarkRawMessageEvent = {
    sender: { sender_type: 'app', sender_id: { open_id: 'ou_bot' } },
    message: { message_id: 'm0', chat_id: 'oc_allowed', chat_type: 'p2p', message_type: 'text', content: '{"text":"hi"}' },
  }
  assert.equal(evaluateInboundEvent(appEvent, baseBot, 'ou_bot').kind, 'ignore')

  // 单聊正常通过
  const p2pEvent: LarkRawMessageEvent = {
    event_id: 'e1',
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice', union_id: 'on_alice' } },
    message: { message_id: 'm1', chat_id: 'oc_p2p', chat_type: 'p2p', message_type: 'text', content: '{"text":"你好"}' },
  }
  const p2pDecision = evaluateInboundEvent(p2pEvent, baseBot, 'ou_bot')
  assert.equal(p2pDecision.kind, 'accept')
  if (p2pDecision.kind === 'accept') {
    assert.equal(p2pDecision.message.sender, 'ou_alice')
    assert.equal(p2pDecision.message.context, '用户[ou_alice]: 你好')
  }

  // union_id 模式
  const unionDecision = evaluateInboundEvent(p2pEvent, { ...baseBot, senderIdMode: 'union_id' }, 'ou_bot')
  assert.equal(unionDecision.kind, 'accept')
  if (unionDecision.kind === 'accept') {
    assert.equal(unionDecision.message.sender, 'on_alice')
  }

  // 群聊不在白名单被忽略
  const otherGroup: LarkRawMessageEvent = {
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice' } },
    message: {
      message_id: 'm2',
      chat_id: 'oc_other',
      chat_type: 'group',
      message_type: 'text',
      content: '{"text":"@_user_1 帮我查一下"}',
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: '助手' }],
    },
  }
  assert.equal(evaluateInboundEvent(otherGroup, baseBot, 'ou_bot').kind, 'ignore')

  // 群聊 @ 别人被忽略
  const mentionOther: LarkRawMessageEvent = {
    ...otherGroup,
    message: {
      ...otherGroup.message,
      chat_id: 'oc_allowed',
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_someone_else' }, name: '别人' }],
    },
  }
  assert.equal(evaluateInboundEvent(mentionOther, baseBot, 'ou_bot').kind, 'ignore')

  // 群聊 @ 自己正常通过并剥离 @_user_1
  const mentionSelf: LarkRawMessageEvent = {
    ...otherGroup,
    message: { ...otherGroup.message, chat_id: 'oc_allowed' },
  }
  const groupDecision = evaluateInboundEvent(mentionSelf, baseBot, 'ou_bot')
  assert.equal(groupDecision.kind, 'accept')
  if (groupDecision.kind === 'accept') {
    assert.equal(groupDecision.message.text, '帮我查一下')
    assert.equal(groupDecision.message.context, '用户[ou_alice]: 帮我查一下')
  }

  // post 富文本解析
  const postEvent: LarkRawMessageEvent = {
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice' } },
    message: {
      message_id: 'm3',
      chat_id: 'oc_p2p',
      chat_type: 'p2p',
      message_type: 'post',
      content: JSON.stringify({
        zh_cn: {
          title: '需求标题',
          content: [[{ tag: 'text', text: '第一行内容' }], [{ tag: 'a', text: '参考链接' }]],
        },
      }),
    },
  }
  const postDecision = evaluateInboundEvent(postEvent, baseBot, 'ou_bot')
  assert.equal(postDecision.kind, 'accept')
  if (postDecision.kind === 'accept') {
    assert.equal(postDecision.message.text, '需求标题 第一行内容 参考链接')
  }

  // 不支持的消息类型
  const imgEvent: LarkRawMessageEvent = {
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice' } },
    message: { message_id: 'm4', chat_id: 'oc_p2p', chat_type: 'p2p', message_type: 'image', content: '{}' },
  }
  assert.equal(evaluateInboundEvent(imgEvent, baseBot, 'ou_bot').kind, 'unsupported')
})
