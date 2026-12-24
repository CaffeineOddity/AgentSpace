import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parse } from 'yaml'
import { defaultConfig } from '../config/store.ts'
import { maskApiKey, redactSecrets } from '../security.ts'
import { upsertCredentialRefYaml } from './credentials-writer.ts'
import { ApiKeyResolverChain, parseDotEnv } from './key-resolver.ts'
import { GeminiModelDiscovery } from './model-discovery.ts'
import { buildProviderProfile, mergeCordisPatchYaml } from './patch-writer.ts'

test('redactSecrets and maskApiKey hide Gemini keys and query params', () => {
  const key = 'AIzaSyTestSecretKey1234567890'
  assert.equal(redactSecrets(`failed with ${key} and ?key=${key}`), 'failed with <REDACTED> and ?key=<REDACTED>')
  assert.equal(maskApiKey(key), 'AIza***7890')
})

test('ApiKeyResolverChain resolves by priority: explicit > config > env > env-file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-env-'))
  try {
    const envFile = join(dir, '.env')
    writeFileSync(envFile, 'export GEMINI_API_KEY="AIzaFromDotEnv1234567890"\n', 'utf8')
    assert.deepEqual(parseDotEnv('GEMINI_API_KEY="abc"\n# comment\nexport FOO=bar'), { GEMINI_API_KEY: 'abc', FOO: 'bar' })

    const chain = new ApiKeyResolverChain()
    const baseCfg = { ...defaultConfig(), envFilePath: envFile }

    // 1. explicit 优先
    const r1 = chain.resolve({
      config: { ...baseCfg, apiKey: 'AIzaFromConfig1234567890' },
      explicitApiKey: 'AIzaExplicit1234567890',
      env: { GEMINI_API_KEY: 'AIzaFromEnv1234567890' },
    })
    assert.equal(r1?.source, 'explicit')

    // 2. config 其次
    const r2 = chain.resolve({
      config: { ...baseCfg, apiKey: 'AIzaFromConfig1234567890' },
      env: { GEMINI_API_KEY: 'AIzaFromEnv1234567890' },
    })
    assert.equal(r2?.source, 'config')

    // 3. env 再次
    const r3 = chain.resolve({
      config: baseCfg,
      env: { GEMINI_API_KEY: 'AIzaFromEnv1234567890' },
    })
    assert.equal(r3?.source, 'env')

    // 4. .env 文件兜底
    const r4 = chain.resolve({
      config: baseCfg,
      env: {},
    })
    assert.equal(r4?.source, 'env-file')
    assert.equal(r4?.key, 'AIzaFromDotEnv1234567890')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('GeminiModelDiscovery paginates, sends header key, and filters chat models', async () => {
  const seenHeaders: string[] = []
  const seenUrls: string[] = []
  let call = 0
  const fakeFetch: typeof fetch = async (input, init) => {
    seenUrls.push(String(input))
    const headers = new Headers(init?.headers)
    seenHeaders.push(headers.get('x-goog-api-key') ?? '')
    call += 1
    if (call === 1) {
      return new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-4-neon',
              displayName: 'Gemini 4 Neon',
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
              supportedGenerationMethods: ['generateContent', 'countTokens'],
            },
            {
              name: 'models/gemini-embedding-001',
              displayName: 'Embedding',
              supportedGenerationMethods: ['embedContent'],
            },
            {
              name: 'models/gemini-2.5-flash-tts',
              displayName: 'TTS',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
          nextPageToken: 'page-2',
        }),
        { status: 200 },
      )
    }
    return new Response(
      JSON.stringify({
        models: [
          {
            name: 'models/gemini-4-hydrogen',
            displayName: 'Gemini 4 Hydrogen',
            inputTokenLimit: 1048576,
            outputTokenLimit: 65536,
            supportedGenerationMethods: ['generateContent'],
          },
        ],
      }),
      { status: 200 },
    )
  }

  const discovery = new GeminiModelDiscovery(fakeFetch)
  const models = await discovery.discover({
    baseURL: 'https://generativelanguage.googleapis.com/v1beta',
    apiKey: 'AIzaSecretHeaderKey1234567890',
    filter: { includePrefixes: ['gemini-'], excludeKeywords: ['embedding', 'tts'] },
  })

  assert.equal(call, 2)
  assert.equal(seenUrls.every((u) => !u.includes('AIzaSecret')), true)
  assert.deepEqual(seenHeaders, ['AIzaSecretHeaderKey1234567890', 'AIzaSecretHeaderKey1234567890'])
  assert.deepEqual(
    models.map((m) => m.id),
    ['gemini-4-hydrogen', 'gemini-4-neon'],
  )
})

test('upsertCredentialRefYaml inserts and updates GEMINI_API_KEY without touching XAI_API_KEY', () => {
  const original = 'refs:\n  XAI_API_KEY: xai_keep_me\nrecords: {}\n'
  const inserted = upsertCredentialRefYaml(original, 'GEMINI_API_KEY', 'AIzaFirstKey1234567890')
  assert.match(inserted, /XAI_API_KEY: xai_keep_me/)
  assert.match(inserted, /GEMINI_API_KEY: AIzaFirstKey1234567890/)

  const updated = upsertCredentialRefYaml(inserted, 'GEMINI_API_KEY', 'AIzaSecondKey1234567890')
  assert.match(updated, /XAI_API_KEY: xai_keep_me/)
  assert.match(updated, /GEMINI_API_KEY: AIzaSecondKey1234567890/)
  assert.equal(updated.includes('AIzaFirstKey'), false)
})

test('mergeCordisPatchYaml merges providers.agy while preserving xai and other patch entries', () => {
  const existing = `
- id: ui-conversation
  name: "@deepseek-ai/dsh-client-ui-conversation"
  config:
    busyEnter: queue
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      xai:
        displayName: Grok
        apiKeyEnv: XAI_API_KEY
        models:
          - id: grok-4.7
            name: grok-4.7
`
  const profile = buildProviderProfile(defaultConfig(), [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1048576, maxTokens: 65536, input: ['text', 'image'] },
  ])
  const merged = mergeCordisPatchYaml(existing, 'agy', profile)
  const parsed = parse(merged) as Array<{ id: string; config?: { providers?: Record<string, unknown> } }>
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0]?.id, 'ui-conversation')
  const providers = parsed[1]?.config?.providers ?? {}
  assert.ok('xai' in providers)
  assert.ok('agy' in providers)
})
