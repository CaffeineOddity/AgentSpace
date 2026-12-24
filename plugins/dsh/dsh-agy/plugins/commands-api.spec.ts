import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { API_PREFIX, dispatchAgyApi } from './api.ts'
import { handleAgyCommand } from './commands.ts'
import { FileAgyConfigStore } from './config/store.ts'
import { PiAiLiveRegistrar } from './sync/live-registrar.ts'
import type { ModelDiscoveryPort } from './sync/model-discovery.ts'
import { AgyRefreshService } from './sync/refresh-service.ts'

test('/agy commands and /agy/api routes handle refresh, status, models, config save & clear', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-cmd-'))
  const prevCred = process.env.DSH_AGY_CREDENTIALS_PATH
  const prevPatch = process.env.DSH_AGY_CORDIS_PATCH_PATH
  process.env.DSH_AGY_CREDENTIALS_PATH = join(dir, '.credentials.yaml')
  process.env.DSH_AGY_CORDIS_PATCH_PATH = join(dir, 'cordis.patch.yml')

  try {
    const store = new FileAgyConfigStore(join(dir, 'agy'))
    const registrar = new PiAiLiveRegistrar()
    const discovery: ModelDiscoveryPort = {
      async discover() {
        return [
          { id: 'gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1048576, maxTokens: 65536, input: ['text', 'image'] },
        ]
      },
    }
    const refreshService = new AgyRefreshService({
      store,
      discovery,
      liveRegistrar: registrar,
      env: {},
    })

    const apiDeps = {
      version: '0.0.1',
      store,
      refreshService,
      liveRegistrar: registrar,
      isCommandRegistered: () => true,
    }

    // 1. 保存配置（含 API Key）
    const saveRes = await dispatchAgyApi(apiDeps, 'POST', `${API_PREFIX}/config`, {
      providerId: 'agy',
      displayName: 'Antigravity',
      apiKey: 'AIzaSavedTestKey1234567890',
    })
    assert.equal(saveRes.status, 200)
    const masked = saveRes.body.config as { hasSavedApiKey: boolean; apiKeyMasked: string }
    assert.equal(masked.hasSavedApiKey, true)
    assert.equal(masked.apiKeyMasked, 'AIza***7890')
    assert.equal(JSON.stringify(saveRes.body).includes('AIzaSavedTestKey'), false)

    // 2. 通过 /agy refresh 命令刷新
    const refreshCmd = await handleAgyCommand({ store, refreshService, liveRegistrar: registrar }, 'refresh')
    assert.equal(refreshCmd.kind, 'success')
    assert.match(refreshCmd.text, /已刷新 1 个模型/)
    assert.match(refreshCmd.text, /gemini-4-neon/)

    // 3. /agy models 与 /agy status
    const modelsCmd = await handleAgyCommand({ store, refreshService, liveRegistrar: registrar }, 'models')
    assert.equal(modelsCmd.kind, 'success')
    assert.match(modelsCmd.text, /gemini-4-neon/)

    const statusCmd = await handleAgyCommand({ store, refreshService, liveRegistrar: registrar }, '')
    assert.equal(statusCmd.kind, 'success')
    assert.match(statusCmd.text, /已同步模型：1 个/)

    const unknownCmd = await handleAgyCommand({ store, refreshService, liveRegistrar: registrar }, 'foobar')
    assert.equal(unknownCmd.kind, 'error')

    // 4. API health / models / patch-preview / clearApiKey
    const health = await dispatchAgyApi(apiDeps, 'GET', `${API_PREFIX}/health`, {})
    assert.equal(health.status, 200)
    assert.equal(health.body.modelCount, 1)
    assert.equal(health.body.keyAvailable, true)

    const preview = await dispatchAgyApi(apiDeps, 'GET', `${API_PREFIX}/patch-preview`, {})
    assert.equal(preview.status, 200)
    assert.match(String(preview.body.yaml), /gemini-4-neon/)

    const cleared = await dispatchAgyApi(apiDeps, 'POST', `${API_PREFIX}/config`, { clearApiKey: true })
    assert.equal(cleared.status, 200)
    assert.equal((cleared.body.config as { hasSavedApiKey: boolean }).hasSavedApiKey, false)
  } finally {
    if (prevCred === undefined) delete process.env.DSH_AGY_CREDENTIALS_PATH
    else process.env.DSH_AGY_CREDENTIALS_PATH = prevCred
    if (prevPatch === undefined) delete process.env.DSH_AGY_CORDIS_PATCH_PATH
    else process.env.DSH_AGY_CORDIS_PATCH_PATH = prevPatch
    rmSync(dir, { recursive: true, force: true })
  }
})
