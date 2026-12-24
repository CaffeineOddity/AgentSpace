import assert from 'node:assert/strict'
import test from 'node:test'
import { handleGrokCommand } from './commands.ts'

test('/grok refresh and /grok sync invoke syncGrokToken and format summary without secrets', async () => {
  const res = await handleGrokCommand(
    {
      sync: async () => ({
        ok: true,
        synced: true,
        refreshed: true,
        remainingSeconds: 7200,
        expiresAt: '2026-12-25T00:00:00.000Z',
        credentialsPath: '/tmp/.credentials.yaml',
      }),
    },
    'refresh',
  )
  assert.equal(res.kind, 'success')
  assert.match(res.text, /已触发 OAuth 刷新并回写/)
  assert.match(res.text, /2 小时 0 分钟/)
  assert.match(res.text, /\/tmp\/\.credentials\.yaml/)

  const syncAlias = await handleGrokCommand(
    {
      sync: async () => ({
        ok: true,
        synced: true,
        refreshed: false,
        remainingSeconds: 1800,
        expiresAt: '2026-12-25T00:00:00.000Z',
        credentialsPath: '/tmp/.credentials.yaml',
      }),
    },
    'sync',
  )
  assert.equal(syncAlias.kind, 'success')
  assert.match(syncAlias.text, /直接同步/)
})

test('/grok refresh redacts secrets on failure and handles status / unknown subcommands', async () => {
  const failed = await handleGrokCommand(
    {
      sync: async () => ({
        ok: false,
        synced: false,
        refreshed: false,
        remainingSeconds: null,
        expiresAt: null,
        credentialsPath: '/tmp/.credentials.yaml',
        error: 'failed with xai-secretTokenValue1234567890',
      }),
    },
    'refresh',
  )
  assert.equal(failed.kind, 'error')
  assert.equal(failed.text.includes('xai-secretTokenValue'), false)
  assert.match(failed.text, /<REDACTED>/)

  const status = await handleGrokCommand({ isAgentBotReady: () => true }, '')
  assert.equal(status.kind, 'success')
  assert.match(status.text, /agent-bot 中枢：在线/)

  const unknown = await handleGrokCommand({}, 'unknown')
  assert.equal(unknown.kind, 'error')
  assert.match(unknown.text, /未知子命令/)
})
