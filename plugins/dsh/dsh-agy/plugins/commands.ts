/**
 * /agy 斜杠命令处理模块（SRP：命令解析与用户可读摘要格式化）。
 */
import type { AgyConfigStorePort } from './config/store.ts'
import type { LiveRegistrarPort } from './sync/live-registrar.ts'
import type { AgyRefreshService } from './sync/refresh-service.ts'

export interface SlashCommandResult {
  kind: 'success' | 'error'
  text: string
}

export interface AgyCommandDeps {
  store: AgyConfigStorePort
  refreshService: AgyRefreshService
  liveRegistrar: LiveRegistrarPort
}

function formatModelLine(m: { id: string; name: string; contextWindow: number; maxTokens: number }): string {
  const ctxK = Math.round(m.contextWindow / 1024)
  const outK = Math.round(m.maxTokens / 1024)
  return `- ${m.id}（${m.name} | ctx ${ctxK}K / out ${outK}K）`
}

export async function handleAgyCommand(deps: AgyCommandDeps, rawInput: string): Promise<SlashCommandResult> {
  const trimmed = rawInput.trim()
  const parts = trimmed === '' ? [] : trimmed.split(/\s+/)
  const sub = (parts[0] ?? 'status').toLowerCase()

  if (sub === 'refresh' || sub === 'sync') {
    const res = await deps.refreshService.refresh()
    if (!res.ok) {
      return {
        kind: 'error',
        text: `刷新 Antigravity / Gemini 模型失败：${res.error ?? '未知错误'}`,
      }
    }
    const preview = res.models.slice(0, 12).map(formatModelLine)
    const more = res.models.length > 12 ? `\n… 其余 ${res.models.length - 12} 个模型可运行 /agy models 查看` : ''
    const lines = [
      `✅ 已刷新 ${res.modelCount} 个模型（Provider: ${res.providerId} / ${res.displayName}）`,
      `- Key 来源：${res.keySource}`,
      `- 凭证文件：${res.credentialsPath}（${res.credentialsWritten ? '已更新' : '无需变更'}）`,
      `- Profile 配置：${res.cordisPatchPath}（${res.cordisPatchWritten ? '已更新' : '无需变更'}）`,
      `- 运行期热更新：${res.liveUpdated ? '已立即生效（无需重启）' : '未挂载 piAiProviders，请重启 dsh web 生效'}`,
      '',
      ...preview,
    ]
    return { kind: 'success', text: lines.join('\n') + more }
  }

  if (sub === 'models' || sub === 'list' || sub === 'ls') {
    const cfg = deps.store.load()
    if (cfg.models.length === 0) {
      return {
        kind: 'success',
        text: '当前尚未同步任何模型。请先运行 `/agy refresh` 或前往 http://127.0.0.1:3080/agy 完成配置并刷新。',
      }
    }
    return {
      kind: 'success',
      text: [
        `Provider: ${cfg.providerId}（${cfg.displayName}），共 ${cfg.models.length} 个模型：`,
        ...cfg.models.map(formatModelLine),
      ].join('\n'),
    }
  }

  if (sub === 'status' || sub === 'help') {
    const cfg = deps.store.load()
    const keyInfo = deps.refreshService.inspectKeyAvailability()
    const lines = [
      '用法：/agy refresh ｜ /agy status ｜ /agy models',
      '',
      `Provider：${cfg.providerId}（${cfg.displayName}，协议 ${cfg.api}）`,
      `API Key：${keyInfo.available ? `可用（${keyInfo.detail}）` : '未配置'}`,
      `热注册状态：${deps.liveRegistrar.isRegistered() ? '已热注册' : deps.liveRegistrar.isAvailable() ? '待刷新' : '未挂载 piAiProviders'}`,
      `已同步模型：${cfg.models.length} 个`,
      `上次刷新：${cfg.lastRefreshedAt ?? '从未刷新'}`,
      `管理台：http://127.0.0.1:3080/agy`,
    ]
    if (cfg.lastError) lines.push(`最近错误：${cfg.lastError}`)
    return { kind: 'success', text: lines.join('\n') }
  }

  return {
    kind: 'error',
    text: `未知子命令 "${sub}"。用法：/agy refresh ｜ /agy status ｜ /agy models`,
  }
}
