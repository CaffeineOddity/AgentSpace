/**
 * 刷新门面服务（Facade 模式）：编排 Key 解析、模型拉取、凭证落盘、cordis.patch.yml 合并与热注册。
 */
import {
  defaultCordisPatchPath,
  defaultCredentialsPath,
  type AgyConfigStorePort,
} from '../config/store.ts'
import { safeErrorMessage } from '../security.ts'
import type { RefreshOptions, RefreshResult } from '../types.ts'
import { FileCredentialsYamlWriter, type CredentialsWriterPort } from './credentials-writer.ts'
import { ApiKeyResolverChain } from './key-resolver.ts'
import type { LiveRegistrarPort } from './live-registrar.ts'
import { GeminiModelDiscovery, type ModelDiscoveryPort } from './model-discovery.ts'
import { buildProviderProfile, FileCordisPatchWriter, type CordisPatchWriterPort } from './patch-writer.ts'

export interface RefreshServiceDeps {
  store: AgyConfigStorePort
  keyResolver?: ApiKeyResolverChain
  discovery?: ModelDiscoveryPort
  credentialsWriter?: CredentialsWriterPort
  patchWriter?: CordisPatchWriterPort
  liveRegistrar?: LiveRegistrarPort
  env?: NodeJS.ProcessEnv
  now?: () => Date
}

export class AgyRefreshService {
  private readonly store: AgyConfigStorePort
  private readonly keyResolver: ApiKeyResolverChain
  private readonly discovery: ModelDiscoveryPort
  private readonly credentialsWriter: CredentialsWriterPort
  private readonly patchWriter: CordisPatchWriterPort
  private readonly liveRegistrar?: LiveRegistrarPort
  private readonly env?: NodeJS.ProcessEnv
  private readonly now: () => Date

  constructor(deps: RefreshServiceDeps) {
    this.store = deps.store
    this.keyResolver = deps.keyResolver ?? new ApiKeyResolverChain()
    this.discovery = deps.discovery ?? new GeminiModelDiscovery()
    this.credentialsWriter = deps.credentialsWriter ?? new FileCredentialsYamlWriter()
    this.patchWriter = deps.patchWriter ?? new FileCordisPatchWriter()
    this.liveRegistrar = deps.liveRegistrar
    this.env = deps.env
    this.now = deps.now ?? (() => new Date())
  }

  /** 启动时把已有缓存模型热注册进 piAiProviders，避免冷启动必须手动刷新。 */
  hydrateLiveProvider(): boolean {
    if (!this.liveRegistrar?.isAvailable()) return false
    const cfg = this.store.load()
    if (cfg.models.length === 0) return false
    const profile = buildProviderProfile(cfg, cfg.models)
    return this.liveRegistrar.sync(cfg.providerId, profile)
  }

  /** 检测当前能否解析到官方 API Key（不返回明文）。 */
  inspectKeyAvailability(): { available: boolean; source: string; detail: string } {
    const cfg = this.store.load()
    const resolved = this.keyResolver.resolve({ config: cfg, env: this.env })
    if (!resolved) {
      return { available: false, source: '', detail: '未检测到 GEMINI_API_KEY' }
    }
    return { available: true, source: resolved.source, detail: resolved.detail }
  }

  async refresh(options: RefreshOptions = {}): Promise<RefreshResult> {
    const cfg = this.store.load()
    const credentialsPath = options.credentialsPath || defaultCredentialsPath()
    const cordisPatchPath = options.cordisPatchPath || defaultCordisPatchPath()
    const refreshedAt = this.now().toISOString()

    const fail = (error: string, keySource = ''): RefreshResult => {
      const safeErr = safeErrorMessage(error)
      if (!options.dryRun) {
        try {
          this.store.recordSyncResult({ lastError: safeErr, lastKeySource: keySource || cfg.lastKeySource })
        } catch {
          // 忽略记录状态失败
        }
      }
      return {
        ok: false,
        providerId: cfg.providerId,
        displayName: cfg.displayName,
        api: cfg.api,
        baseURL: cfg.baseURL,
        apiKeyEnv: cfg.apiKeyEnv,
        keySource,
        credentialsWritten: false,
        credentialsPath,
        cordisPatchWritten: false,
        cordisPatchPath,
        liveUpdated: false,
        modelCount: 0,
        models: [],
        refreshedAt,
        error: safeErr,
      }
    }

    const resolvedKey = this.keyResolver.resolve({
      config: cfg,
      explicitApiKey: options.explicitApiKey,
      env: this.env,
    })
    if (!resolvedKey) {
      return fail(
        `未找到官方 Gemini API Key。请在 http://127.0.0.1:3080/agy 配置，或设置环境变量 ${cfg.apiKeyEnv}（可在 https://aistudio.google.com/app/api-keys 获取）。`,
      )
    }

    let models
    try {
      models = await this.discovery.discover({
        baseURL: cfg.baseURL,
        apiKey: resolvedKey.key,
        filter: {
          includePrefixes: cfg.includePrefixes,
          excludeKeywords: cfg.excludeKeywords,
        },
      })
    } catch (err) {
      return fail(safeErrorMessage(err), resolvedKey.detail)
    }

    if (models.length === 0) {
      return fail('Gemini API 返回的模型列表经当前过滤规则筛选后为空，请检查 includePrefixes / excludeKeywords 配置。', resolvedKey.detail)
    }

    const profile = buildProviderProfile(cfg, models)
    let credentialsWritten = false
    let cordisPatchWritten = false
    let liveUpdated = false

    if (!options.dryRun) {
      try {
        if (cfg.syncCredentials) {
          credentialsWritten = this.credentialsWriter.upsertRef(credentialsPath, cfg.apiKeyEnv, resolvedKey.key)
        }
        if (cfg.syncCordisPatch) {
          cordisPatchWritten = this.patchWriter.upsertProvider(cordisPatchPath, cfg.providerId, profile)
        }
      } catch (err) {
        return fail(`写入 DSH 配置文件失败: ${safeErrorMessage(err)}`, resolvedKey.detail)
      }

      this.store.recordSyncResult({
        models,
        lastRefreshedAt: refreshedAt,
        lastKeySource: resolvedKey.detail,
        lastError: '',
      })

      try {
        if (this.liveRegistrar?.isAvailable()) {
          liveUpdated = this.liveRegistrar.sync(cfg.providerId, profile)
        }
      } catch (err) {
        return fail(`配置已写入磁盘，但运行期热更新 piAiProviders 失败（重启 dsh web 可生效）: ${safeErrorMessage(err)}`, resolvedKey.detail)
      }
    }

    return {
      ok: true,
      providerId: cfg.providerId,
      displayName: cfg.displayName,
      api: cfg.api,
      baseURL: cfg.baseURL,
      apiKeyEnv: cfg.apiKeyEnv,
      keySource: resolvedKey.detail,
      credentialsWritten,
      credentialsPath,
      cordisPatchWritten,
      cordisPatchPath,
      liveUpdated,
      modelCount: models.length,
      models,
      refreshedAt,
    }
  }
}
