/**
 * /grok 斜杠命令处理模块（SRP：解析子命令并复用 grok-sync 逻辑，输出严格脱敏摘要）。
 */
import {
  defaultCredentialsPath,
  defaultGrokAuthPath,
  redactSecrets,
  syncGrokToken,
  type SyncOptions,
  type SyncResult,
} from './sync/grok-sync.ts'

export interface SlashCommandResult {
  kind: 'success' | 'error'
  text: string
}

export interface GrokCommandDeps {
  syncOptions?: SyncOptions
  sync?: (options?: SyncOptions) => Promise<SyncResult>
  isAgentBotReady?: () => boolean
}

function formatRemaining(seconds: number | null): string {
  if (seconds === null) return '未知'
  const mins = Math.floor(seconds / 60)
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60)
    const remMins = mins % 60
    return `${hrs} 小时 ${remMins} 分钟`
  }
  return `${mins} 分钟`
}

export async function handleGrokCommand(deps: GrokCommandDeps, rawInput: string): Promise<SlashCommandResult> {
  const trimmed = rawInput.trim()
  const parts = trimmed === '' ? [] : trimmed.split(/\s+/)
  const sub = (parts[0] ?? 'status').toLowerCase()

  if (sub === 'refresh' || sub === 'sync') {
    const runSync = deps.sync ?? syncGrokToken
    const res = await runSync(deps.syncOptions)
    if (!res.ok) {
      return {
        kind: 'error',
        text: `刷新 Grok token 失败：${redactSecrets(res.error ?? '未知错误')}`,
      }
    }
    const lines = [
      `✅ Grok (xAI) token 已同步（${res.refreshed ? '已触发 OAuth 刷新并回写' : 'token 仍在有效期内，直接同步'}）`,
      `- 剩余有效期：${formatRemaining(res.remainingSeconds)}`,
      `- 过期时间：${res.expiresAt ?? '未知'}`,
      `- DSH 凭证：${res.credentialsPath}`,
    ]
    return { kind: 'success', text: lines.join('\n') }
  }

  if (sub === 'status' || sub === 'help') {
    const authPath = deps.syncOptions?.grokAuthPath || defaultGrokAuthPath()
    const credPath = deps.syncOptions?.credentialsPath || defaultCredentialsPath()
    const lines = [
      '用法：/grok refresh ｜ /grok sync ｜ /grok status',
      '',
      `Grok CLI 凭证：${authPath}`,
      `DSH 凭证目标：${credPath}（refs.XAI_API_KEY）`,
      `agent-bot 中枢：${deps.isAgentBotReady?.() ? '在线' : '未就绪'}`,
    ]
    return { kind: 'success', text: lines.join('\n') }
  }

  return {
    kind: 'error',
    text: `未知子命令 "${sub}"。用法：/grok refresh ｜ /grok sync ｜ /grok status`,
  }
}
