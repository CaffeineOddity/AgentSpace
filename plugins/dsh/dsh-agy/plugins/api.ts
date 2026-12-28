/**
 * 管理台 HTTP API 分发器（/agy/api/*）。
 */
import type {
  AgyCliStatusMonitorPort,
  AgyHubManagerPort,
} from './cli-runtime/index.ts'
import {
  defaultCordisPatchPath,
  defaultCredentialsPath,
  type AgyConfigStorePort,
} from './config/store.ts'
import type { LiveRegistrarPort } from './sync/live-registrar.ts'
import { buildProviderProfile, renderProviderPatchYaml } from './sync/patch-writer.ts'
import type { AgyRefreshService } from './sync/refresh-service.ts'
import type { AgyConfigPatchInput } from './types.ts'

export const ROUTE_PREFIX = '/agy'
export const API_PREFIX = `${ROUTE_PREFIX}/api`

export interface AgyApiDeps {
  version: string
  store: AgyConfigStorePort
  refreshService: AgyRefreshService
  liveRegistrar: LiveRegistrarPort
  isCommandRegistered: () => boolean
  cliMonitor?: AgyCliStatusMonitorPort
  hubManager?: AgyHubManagerPort
}

export interface ApiResponse {
  status: number
  body: Record<string, unknown>
}

export async function dispatchAgyApi(
  deps: AgyApiDeps,
  method: string,
  pathname: string,
  body: Record<string, unknown>,
): Promise<ApiResponse> {
  const path = pathname.length > 1 && pathname.endsWith('/') ? pathname.replace(/\/+$/, '') : pathname

  if (method === 'GET' && path === `${API_PREFIX}/health`) {
    const cfg = deps.store.loadMasked()
    const keyInfo = deps.refreshService.inspectKeyAvailability()
    return {
      status: 200,
      body: {
        ok: true,
        name: 'dsh-agy',
        version: deps.version,
        providerId: cfg.providerId,
        displayName: cfg.displayName,
        keyAvailable: keyInfo.available,
        keySource: keyInfo.detail,
        piAiAvailable: deps.liveRegistrar.isAvailable(),
        liveRegistered: deps.liveRegistrar.isRegistered(),
        commandRegistered: deps.isCommandRegistered(),
        modelCount: cfg.models.length,
        lastRefreshedAt: cfg.lastRefreshedAt,
        lastError: cfg.lastError,
        configPath: deps.store.configPath(),
        credentialsPath: defaultCredentialsPath(),
        cordisPatchPath: defaultCordisPatchPath(),
      },
    }
  }

  if (method === 'GET' && path === `${API_PREFIX}/config`) {
    const cfg = deps.store.loadMasked()
    const keyInfo = deps.refreshService.inspectKeyAvailability()
    return {
      status: 200,
      body: {
        ok: true,
        config: cfg,
        keyAvailable: keyInfo.available,
        keySource: keyInfo.detail,
        paths: {
          configPath: deps.store.configPath(),
          credentialsPath: defaultCredentialsPath(),
          cordisPatchPath: defaultCordisPatchPath(),
        },
      },
    }
  }

  if (method === 'POST' && path === `${API_PREFIX}/config`) {
    try {
      const updated = deps.store.updateConfig(body as unknown as AgyConfigPatchInput)
      if (updated.models.length > 0 && deps.liveRegistrar.isAvailable()) {
        deps.liveRegistrar.sync(updated.providerId, buildProviderProfile(updated, updated.models))
      }
      return {
        status: 200,
        body: {
          ok: true,
          config: deps.store.loadMasked(),
        },
      }
    } catch (err) {
      return {
        status: 400,
        body: { ok: false, error: err instanceof Error ? err.message : String(err) },
      }
    }
  }

  if (method === 'POST' && path === `${API_PREFIX}/refresh`) {
    const explicitApiKey = typeof body.apiKey === 'string' && body.apiKey.trim() !== '' ? body.apiKey.trim() : undefined
    const dryRun = body.dryRun === true
    const result = await deps.refreshService.refresh({ explicitApiKey, dryRun })
    return {
      status: result.ok ? 200 : 400,
      body: { ...result },
    }
  }

  if (method === 'GET' && path === `${API_PREFIX}/models`) {
    const cfg = deps.store.loadMasked()
    return {
      status: 200,
      body: {
        ok: true,
        providerId: cfg.providerId,
        displayName: cfg.displayName,
        models: cfg.models,
        lastRefreshedAt: cfg.lastRefreshedAt,
      },
    }
  }

  if (method === 'GET' && path === `${API_PREFIX}/patch-preview`) {
    const cfg = deps.store.load()
    const profile = buildProviderProfile(cfg, cfg.models)
    return {
      status: 200,
      body: {
        ok: true,
        yaml: renderProviderPatchYaml(cfg.providerId, profile),
      },
    }
  }

  if (method === 'GET' && path === `${API_PREFIX}/cli-status`) {
    if (deps.cliMonitor === undefined) {
      return { status: 503, body: { ok: false, error: 'cliMonitor 未挂载' } }
    }
    const [status, hub] = await Promise.all([
      deps.cliMonitor.inspect(),
      deps.hubManager !== undefined ? deps.hubManager.getStatus() : Promise.resolve(null),
    ])
    return {
      status: 200,
      body: {
        ok: true,
        ...status,
        hub,
      },
    }
  }

  if (method === 'GET' && path === `${API_PREFIX}/hub/status`) {
    if (deps.hubManager === undefined) {
      return { status: 503, body: { ok: false, error: 'hubManager 未挂载' } }
    }
    const hub = await deps.hubManager.getStatus()
    return {
      status: 200,
      body: { ok: true, hub },
    }
  }

  if (method === 'POST' && path === `${API_PREFIX}/hub/start`) {
    if (deps.hubManager === undefined) {
      return { status: 503, body: { ok: false, error: 'hubManager 未挂载' } }
    }
    try {
      const rawPort = body.port
      const port = typeof rawPort === 'number'
        ? rawPort
        : typeof rawPort === 'string' && rawPort.trim() !== ''
          ? Number(rawPort.trim())
          : undefined
      const cwd = typeof body.cwd === 'string' ? body.cwd : undefined
      const conversationId = typeof body.conversationId === 'string' ? body.conversationId : undefined
      const hub = await deps.hubManager.start({ port, cwd, conversationId })
      return {
        status: hub.state === 'error' ? 500 : 200,
        body: { ok: hub.state !== 'error', hub, ...(hub.lastError ? { error: hub.lastError } : {}) },
      }
    } catch (err) {
      return {
        status: 400,
        body: { ok: false, error: err instanceof Error ? err.message : String(err) },
      }
    }
  }

  if (method === 'POST' && path === `${API_PREFIX}/hub/stop`) {
    if (deps.hubManager === undefined) {
      return { status: 503, body: { ok: false, error: 'hubManager 未挂载' } }
    }
    const hub = await deps.hubManager.stop()
    return {
      status: 200,
      body: { ok: true, hub },
    }
  }

  return { status: 404, body: { ok: false, error: 'not found' } }
}
