import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { FileAgyConfigStore } from '../config/store.ts'
import type { PiAiProviderProfileLike, PiAiProvidersLike } from '../types.ts'
import { PiAiLiveRegistrar } from './live-registrar.ts'
import type { ModelDiscoveryPort } from './model-discovery.ts'
import { AgyRefreshService } from './refresh-service.ts'

test('AgyRefreshService writes credentials, merges cordis patch, persists cache, and hot-updates piAiProviders', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-refresh-'))
  try {
    const store = new FileAgyConfigStore(join(dir, 'agy'))
    const credPath = join(dir, '.credentials.yaml')
    const patchPath = join(dir, 'cordis.patch.yml')

    const events: string[] = []
    const fakePiAi: PiAiProvidersLike = {
      register(provider: string, profile: PiAiProviderProfileLike) {
        events.push(`register:${provider}:${profile.models?.length ?? 0}`)
        const fn = () => {
          events.push(`dispose:${provider}`)
        }
        fn.replace = (next: PiAiProviderProfileLike) => {
          events.push(`replace:${provider}:${next.models?.length ?? 0}`)
        }
        return fn
      },
    }

    const registrar = new PiAiLiveRegistrar()
    registrar.attach(fakePiAi)

    const discovery: ModelDiscoveryPort = {
      async discover() {
        return [
          { id: 'gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1048576, maxTokens: 65536, input: ['text', 'image'] },
          { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', contextWindow: 1048576, maxTokens: 65536, input: ['text', 'image'] },
        ]
      },
    }

    const service = new AgyRefreshService({
      store,
      discovery,
      liveRegistrar: registrar,
      env: { GEMINI_API_KEY: 'AIzaLiveKeyForTest1234567890' },
      now: () => new Date('2026-12-24T12:00:00.000Z'),
    })

    // 第一次刷新：register
    const r1 = await service.refresh({ credentialsPath: credPath, cordisPatchPath: patchPath })
    assert.equal(r1.ok, true)
    assert.equal(r1.modelCount, 2)
    assert.equal(r1.credentialsWritten, true)
    assert.equal(r1.cordisPatchWritten, true)
    assert.equal(r1.liveUpdated, true)
    assert.match(readFileSync(credPath, 'utf8'), /GEMINI_API_KEY: AIzaLiveKeyForTest1234567890/)
    assert.match(readFileSync(patchPath, 'utf8'), /gemini-4-neon/)
    assert.deepEqual(events, ['register:agy:2'])

    // 第二次刷新：同 providerId 走 replace
    const r2 = await service.refresh({ credentialsPath: credPath, cordisPatchPath: patchPath })
    assert.equal(r2.ok, true)
    assert.deepEqual(events, ['register:agy:2', 'replace:agy:2'])

    // 切换 providerId 后刷新：先 dispose 旧的再 register 新的
    store.updateConfig({ providerId: 'google' })
    const r3 = await service.refresh({ credentialsPath: credPath, cordisPatchPath: patchPath })
    assert.equal(r3.ok, true)
    assert.deepEqual(events, ['register:agy:2', 'replace:agy:2', 'dispose:agy', 'register:google:2'])

    // dryRun 不落盘不热更新
    const r4 = await service.refresh({ dryRun: true, credentialsPath: credPath, cordisPatchPath: patchPath })
    assert.equal(r4.ok, true)
    assert.equal(r4.credentialsWritten, false)
    assert.equal(r4.cordisPatchWritten, false)
    assert.equal(r4.liveUpdated, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('AgyRefreshService returns friendly error when no key is available', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-nokey-'))
  try {
    const store = new FileAgyConfigStore(dir)
    const service = new AgyRefreshService({ store, env: {} })
    const res = await service.refresh()
    assert.equal(res.ok, false)
    assert.match(res.error ?? '', /未找到官方 Gemini API Key/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
