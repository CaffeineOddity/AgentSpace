#!/usr/bin/env node
// dsh-agy CLI：无需打开浏览器即可刷新或查看 Antigravity / Gemini 模型与 Key 同步状态。
// 用法：
//   node bin/dsh-agy.mjs status
//   node bin/dsh-agy.mjs refresh [--key <GEMINI_API_KEY>] [--dry-run]
//   node bin/dsh-agy.mjs print-patch

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = dirname(HERE)
const DIST_STORE = join(ROOT, 'dist', 'config', 'store.js')

if (!existsSync(DIST_STORE)) {
  console.error(JSON.stringify({ ok: false, error: '尚未构建 dsh-agy，请先执行 pnpm run build' }, null, 2))
  process.exit(1)
}

const [{ FileAgyConfigStore }, { AgyRefreshService }, { buildProviderProfile, renderProviderPatchYaml }] = await Promise.all([
  import(pathToFileURL(join(ROOT, 'dist', 'config', 'store.js')).href),
  import(pathToFileURL(join(ROOT, 'dist', 'sync', 'refresh-service.js')).href),
  import(pathToFileURL(join(ROOT, 'dist', 'sync', 'patch-writer.js')).href),
])

function usage() {
  console.log(`用法:
  dsh-agy status
  dsh-agy refresh [--key <GEMINI_API_KEY>] [--dry-run]
  dsh-agy print-patch`)
}

const argv = process.argv.slice(2)
const cmd = argv[0]

if (!cmd || cmd === '-h' || cmd === '--help') {
  usage()
  process.exit(0)
}

const store = new FileAgyConfigStore()
const service = new AgyRefreshService({ store })

if (cmd === 'status') {
  const cfg = store.loadMasked()
  const keyInfo = service.inspectKeyAvailability()
  console.log(JSON.stringify({ ok: true, keyAvailable: keyInfo.available, keySource: keyInfo.detail, config: cfg }, null, 2))
  process.exit(0)
}

if (cmd === 'print-patch') {
  const cfg = store.load()
  const profile = buildProviderProfile(cfg, cfg.models)
  process.stdout.write(renderProviderPatchYaml(cfg.providerId, profile))
  process.exit(0)
}

if (cmd === 'refresh') {
  let explicitApiKey
  let dryRun = false
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--key') {
      explicitApiKey = argv[i + 1]
      i += 1
    } else if (arg === '--dry-run') {
      dryRun = true
    } else {
      console.error(JSON.stringify({ ok: false, error: `未知参数: ${arg}` }, null, 2))
      process.exit(2)
    }
  }
  const result = await service.refresh({ explicitApiKey, dryRun })
  console.log(JSON.stringify(result, null, 2))
  process.exit(result.ok ? 0 : 1)
}

console.error(JSON.stringify({ ok: false, error: `未知命令: ${cmd}` }, null, 2))
process.exit(2)
