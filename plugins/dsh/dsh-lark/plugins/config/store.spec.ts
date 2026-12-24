import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { FileLarkConfigStore, maskSecret } from './store.ts'

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lark-store-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('FileLarkConfigStore returns empty default when config file does not exist', () => {
  withTempDir((dir) => {
    const store = new FileLarkConfigStore(dir)
    assert.deepEqual(store.load(), { version: 1, bots: [] })
    assert.deepEqual(store.listMaskedBots(), [])
  })
})

test('FileLarkConfigStore upserts, preserves secret on edit, masks secret, and deletes', () => {
  withTempDir((dir) => {
    const store = new FileLarkConfigStore(dir)
    const created = store.upsertBot({
      name: '研发助手',
      appId: 'cli_a123456',
      appSecret: 'secret_987654321',
      agentId: 'a1',
      allowedChatIds: ['oc_1', ' oc_1 ', 'oc_2'],
    })

    assert.equal(created.appId, 'cli_a123456')
    assert.deepEqual(created.allowedChatIds, ['oc_1', 'oc_2'])
    assert.equal(created.ackMode, 'reaction')
    assert.equal(created.domain, 'feishu')

    // 编辑时不传 appSecret 应保留原密钥
    const updated = store.upsertBot({
      id: created.id,
      name: '架构助手',
      appId: 'cli_a123456',
      agentId: 'a2',
    })
    assert.equal(updated.appSecret, 'secret_987654321')
    assert.equal(updated.name, '架构助手')
    assert.equal(updated.agentId, 'a2')

    // 脱敏投影绝不暴露明文 appSecret
    const masked = store.listMaskedBots()
    assert.equal(masked.length, 1)
    assert.equal(masked[0]?.hasSecret, true)
    assert.equal(masked[0]?.appSecretMasked, maskSecret('secret_987654321'))
    assert.equal('appSecret' in (masked[0] as unknown as Record<string, unknown>), false)

    // 不允许重复 appId
    assert.throws(() => {
      store.upsertBot({ appId: 'cli_a123456', appSecret: 'another_secret' })
    }, /已被机器人/)

    assert.equal(store.deleteBot(created.id), true)
    assert.equal(store.deleteBot(created.id), false)
    assert.equal(store.listBots().length, 0)
  })
})
