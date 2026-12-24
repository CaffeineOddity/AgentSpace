import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/components/ui/card'
import { larkApi, type BotConnectionState, type HealthPayload } from '../api'
import { PLUGIN_ROUTE } from '../prefs'

function stateBadge(state: BotConnectionState) {
  switch (state) {
    case 'connected':
      return <Badge variant="success">已连接</Badge>
    case 'connecting':
      return <Badge variant="warning">连接中</Badge>
    case 'reconnecting':
      return <Badge variant="warning">重连中</Badge>
    case 'failed':
      return <Badge variant="destructive">连接失败</Badge>
    default:
      return <Badge variant="secondary">已停止</Badge>
  }
}

export function OverviewPage() {
  const [health, setHealth] = useState<HealthPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await larkApi.getHealth()
      setHealth(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">飞书 / Lark 通道概览</h1>
          <p className="text-sm text-muted-foreground">通过官方长连接桥接飞书消息与 agent-bot 智能体中枢。</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          刷新状态
        </Button>
      </div>

      {error && (
        <Card>
          <CardContent className="pt-4 text-sm text-destructive">{error}</CardContent>
        </Card>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>智能体中枢</CardDescription>
            <CardTitle className="text-lg">
              {health?.agentBotReady ? <Badge variant="success">在线</Badge> : <Badge variant="destructive">未就绪</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Provider 注册：{health?.providerRegistered ? '已注册 (feishu)' : '未注册'}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>长连接状态</CardDescription>
            <CardTitle className="text-lg">
              {health ? `${health.connectedCount} / ${health.botCount}` : '-'}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">已连接 / 已配置机器人数量</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>插件版本</CardDescription>
            <CardTitle className="text-lg">{health ? `v${health.version}` : '-'}</CardTitle>
          </CardHeader>
          <CardContent className="truncate text-xs text-muted-foreground" title={health?.configPath}>
            {health?.configPath || '读取中…'}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">机器人连接状态</CardTitle>
            <CardDescription>无需公网域名，由本机 DSH Web 主动建立飞书 WSS 长连接。</CardDescription>
          </div>
          <Button asChild size="sm">
            <a href={`${PLUGIN_ROUTE}/bots`}>管理机器人</a>
          </Button>
        </CardHeader>
        <CardContent>
          {!health || health.bots.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              还没有配置任何飞书机器人。前往「机器人」页填写 App ID / App Secret 并绑定一个 agent-bot 智能体。
            </p>
          ) : (
            <div className="grid gap-2">
              {health.bots.map((bot) => (
                <div key={bot.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-medium">
                      <span>{bot.name}</span>
                      {stateBadge(bot.runtime.state)}
                      <Badge variant="outline">{bot.domain === 'lark' ? 'Lark' : '飞书'}</Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      App ID: {bot.appId} · Agent: {bot.agentId || '未绑定'}
                      {bot.runtime.botOpenId ? ` · OpenID: ${bot.runtime.botOpenId}` : ''}
                    </p>
                    {bot.runtime.lastError && (
                      <p className="mt-1 text-xs text-destructive">最近错误：{bot.runtime.lastError}</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">飞书开放平台接入清单</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-1.5 text-sm text-muted-foreground">
          <p>1. 创建企业自建应用并开启「机器人」能力，复制 App ID 与 App Secret。</p>
          <p>2. 权限管理开通：im:message、im:message.p2p_msg:readonly、im:message.group_at_msg:readonly、im:message:send_as_bot、im:message.reactions:write_only、im:resource。</p>
          <p>3. 在「事件与回调 → 订阅方式」选择「使用长连接接收事件」，并订阅 im.message.receive_v1。</p>
          <p>4. 发布应用版本后，在「机器人」页保存配置并绑定智能体即可生效。</p>
        </CardContent>
      </Card>
    </div>
  )
}
