
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, statSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeJwtExp, syncGrokToken, upsertXaiApiKey } from './sync/grok-sync.ts'

function fakeJwt(exp: number): string {
  const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return b({ alg: 'none' }) + '.' + b({ exp }) + '.sig'
}

test('decodeJwtExp reads exp', () => {
  assert.equal(decodeJwtExp(fakeJwt(1800000000)), 1800000000)
  assert.throws(() => decodeJwtExp('nope'))
})

test('upsertXaiApiKey replaces existing line and keeps others', () => {
  const src = 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: aaa\n  XAI_API_KEY: old\nrecords:\n  x:\n    XAI_API_KEY: untouched\n'
  const out = upsertXaiApiKey(src, 'new.token-1')
  assert.equal(out, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: aaa\n  XAI_API_KEY: new.token-1\nrecords:\n  x:\n    XAI_API_KEY: untouched\n')
})

test('upsertXaiApiKey inserts into refs / creates refs', () => {
  assert.equal(upsertXaiApiKey('refs:\n  A: 1\nrecords:\n', 'tok'), 'refs:\n  A: 1\n  XAI_API_KEY: tok\nrecords:\n')
  assert.equal(upsertXaiApiKey('records:\n  x: 1\n', 'tok'), 'refs:\n  XAI_API_KEY: tok\nrecords:\n  x: 1\n')
  assert.equal(upsertXaiApiKey('', 'tok'), 'refs:\n  XAI_API_KEY: tok\n')
})

function setup(exp: number, withRefresh = true) {
  const dir = mkdtempSync(join(tmpdir(), 'grokbot-sync-'))
  const grok = join(dir, 'auth.json')
  const cred = join(dir, '.credentials.yaml')
  const entry: Record<string, unknown> = { key: fakeJwt(exp), auth_mode: 'oidc' }
  if (withRefresh) entry.refresh_token = 'refresh-secret-value'
  writeFileSync(grok, JSON.stringify({ 'https://auth.x.ai::client': entry }), { mode: 0o600 })
  writeFileSync(cred, 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: dsk\n  XAI_API_KEY: stale\nrecords:\n', { mode: 0o600 })
  return { dir, grok, cred }
}

test('sync copies valid token without refresh, atomically, 0600, no secret in result', async () => {
  const now = 1_800_000_000
  const { dir, grok, cred } = setup(now + 7200)
  let called = false
  const res = await syncGrokToken({ grokAuthPath: grok, credentialsPath: cred, now: () => now, fetchImpl: (async () => { called = true; throw new Error('no') }) as typeof fetch })
  assert.equal(res.ok, true)
  assert.equal(res.refreshed, false)
  assert.equal(res.remainingSeconds, 7200)
  assert.equal(called, false)
  const text = readFileSync(cred, 'utf8')
  assert.ok(text.includes('XAI_API_KEY: ' + fakeJwt(now + 7200)))
  assert.ok(text.includes('DEEPSEEK_API_KEY: dsk'))
  assert.equal(statSync(cred).mode & 0o777, 0o600)
  assert.equal(readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0)
  const json = JSON.stringify(res)
  assert.ok(!json.includes(fakeJwt(now + 7200)))
  assert.ok(!json.includes('refresh-secret-value'))
})

test('sync refreshes when <= 30 min and writes back grok auth', async () => {
  const now = 1_800_000_000
  const { grok, cred } = setup(now + 600)
  const fresh = fakeJwt(now + 6 * 3600)
  const fetchImpl = (async (url: string, init: RequestInit) => {
    assert.equal(String(url), 'https://auth.x.ai/oauth2/token')
    const params = new URLSearchParams(String(init.body))
    assert.equal(params.get('grant_type'), 'refresh_token')
    return new Response(JSON.stringify({ access_token: fresh, refresh_token: 'rotated-refresh' }), { status: 200 })
  }) as unknown as typeof fetch
  const res = await syncGrokToken({ grokAuthPath: grok, credentialsPath: cred, now: () => now, fetchImpl })
  assert.equal(res.ok, true)
  assert.equal(res.refreshed, true)
  assert.ok(readFileSync(cred, 'utf8').includes('XAI_API_KEY: ' + fresh))
  const auth = JSON.parse(readFileSync(grok, 'utf8'))
  const entry = Object.values(auth)[0] as Record<string, unknown>
  assert.equal(entry.key, fresh)
  assert.equal(entry.refresh_token, 'rotated-refresh')
  assert.equal(statSync(grok).mode & 0o777, 0o600)
  assert.ok(!JSON.stringify(res).includes(fresh))
})

test('refresh failure returns redacted error and leaves credentials untouched', async () => {
  const now = 1_800_000_000
  const { grok, cred } = setup(now + 60)
  const before = readFileSync(cred, 'utf8')
  const fetchImpl = (async () => new Response('bad', { status: 400 })) as unknown as typeof fetch
  const res = await syncGrokToken({ grokAuthPath: grok, credentialsPath: cred, now: () => now, fetchImpl })
  assert.equal(res.ok, false)
  assert.match(res.error ?? '', /HTTP 400/)
  assert.equal(readFileSync(cred, 'utf8'), before)
})

test('missing grok auth reports error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grokbot-sync-'))
  const res = await syncGrokToken({ grokAuthPath: join(dir, 'none.json'), credentialsPath: join(dir, 'c.yaml') })
  assert.equal(res.ok, false)
  assert.match(res.error ?? '', /不存在/)
})
