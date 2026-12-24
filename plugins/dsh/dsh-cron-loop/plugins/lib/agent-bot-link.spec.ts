import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeAgentBotId, normalizeDeliverTarget } from '../cron-store.ts'

test('normalizeAgentBotId 裁剪空白并把空串转为 undefined', () => {
  assert.equal(normalizeAgentBotId(' ceo '), 'ceo')
  assert.equal(normalizeAgentBotId('default'), 'default')
  assert.equal(normalizeAgentBotId('   '), undefined)
  assert.equal(normalizeAgentBotId(undefined), undefined)
})

test('normalizeDeliverTarget 仅在 providerId 与非空 sessionParts 齐全时返回对象', () => {
  assert.deepEqual(
    normalizeDeliverTarget({
      providerId: ' lark:bot1 ',
      sessionParts: { chat_id: ' oc_123 ', empty: '  ' },
      sender: ' cron ',
    }),
    {
      providerId: 'lark:bot1',
      sessionParts: { chat_id: 'oc_123' },
      sender: 'cron',
    },
  )
  assert.equal(normalizeDeliverTarget({ providerId: '', sessionParts: { chat_id: 'oc_1' } }), undefined)
  assert.equal(normalizeDeliverTarget({ providerId: 'lark:bot1', sessionParts: {} }), undefined)
  assert.equal(normalizeDeliverTarget(undefined), undefined)
})
