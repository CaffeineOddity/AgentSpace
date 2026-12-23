import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarizeOwnedInterval, summarizeOwnedOutcome, SerialWork, waitIdleOrTimeout } from './agent-run.ts'

const msg = (seq: number, text: string) => ({ seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
const end = (seq: number, kind: string, extra = {}) => ({ seq, type: 'turn/end', data: { reason: { kind, ...extra } } })
const start = (seq: number) => ({ seq, type: 'turn/start' })

test('only turn completions in the owned interval are accepted', () => {
  const events = [msg(0, 'old'), start(1), msg(2, 'thinking'), end(3, 'completed'), start(4), msg(5, 'new'), end(6, 'completed')]
  assert.equal(summarizeOwnedInterval(events, 1), 'new')
  assert.equal(summarizeOwnedOutcome(events, 1).abnormal, null)
  const cancelled = summarizeOwnedOutcome([...events, end(7, 'aborted')], 4)
  assert.equal(cancelled.text, 'new')
  assert.equal(cancelled.abnormal, 'aborted')
  assert.equal(summarizeOwnedOutcome([...events, end(7, 'blocked')], 1).abnormal, 'blocked')
  assert.equal(summarizeOwnedOutcome([...events, end(7, 'max-tokens')], 1).abnormal, null)
  const error = summarizeOwnedOutcome([...events, end(7, 'error', { error: { code: 'QUOTA', message: 'exhausted' } })], 1)
  assert.equal(error.failure?.code, 'QUOTA')
  assert.equal(error.failure?.message, 'exhausted')
  assert.equal(error.abnormal, 'error')
})

test('a new turn without output does not inherit the prior result', () => {
  assert.equal(summarizeOwnedOutcome([start(1), msg(2, 'first'), end(3, 'completed'), start(4), end(5, 'completed')], 4).text, '')
})

test('the timeout never converts a pending callback into idle', async () => {
  const unresolved = new Promise<void>(() => {})
  assert.equal(await waitIdleOrTimeout(unresolved, 5), 'timeout')
  let idle = false
  await waitIdleOrTimeout(Promise.resolve().then(() => { idle = true }), 0)
  assert.equal(idle, true)
})

test('serial work keeps running after a visible failure', async () => {
  const q = new SerialWork()
  const seen: string[] = []
  const errors: string[] = []
  q.run(async () => { seen.push('a-start'); throw new Error('expected for test') }, e => { errors.push(String(e)) })
  q.run(async () => { seen.push('b') }, e => { errors.push(String(e)) })
  await q.drain()
  assert.deepEqual(seen, ['a-start', 'b'])
  assert.deepEqual(errors, ['Error: expected for test'])
})
