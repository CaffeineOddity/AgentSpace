import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, Monitor, RefreshCw } from 'lucide-react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/components/ui/card'
import { agyApi, type AgyCliStatusPayload, type AgyHealthPayload } from '../api'
import { PLUGIN_ROUTE } from '../prefs'

const STATE_LABEL: Record<AgyCliStatusPayload['overallState'], { text: string; variant: 'success' | 'secondary' | 'outline' }> = {
  busy: { text: '正在操作项目', variant: 'success' },
  interactive: { text: '终端打开中', variant: 'outline' },
  idle: { text: '空闲', variant: 'secondary' },
}

const MODE_LABEL: Record<string, string> = {
  print: '后台执行 (--print)',
  tui: '终端 TUI',
  hub: 'Agy Hub',
  server: '共享 Server',
  other: '子命令',
}

export function OverviewPage() {
  const [health, setHealth] = useState<AgyHealthPayload | null>(null)
  const [cliStatus, setCliStatus] = useState<AgyCliStatusPayload | null>(null)
  const [yamlPreview, setYamlPreview] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const loadCliStatus = useCallback(async () => {
    try {
      const status = await agyApi.getCliStatus()
      setCliStatus(status)
    } catch {
      // 轮询失败时保留上次数据，避免闪烁
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [h, preview, cli] = await Promise.all([
        agyApi.getHealth(),
        agyApi.getPatchPreview(),
        agyApi.getCliStatus().catch(() => null),
      ])
      setHealth(h)
      setYamlPreview(preview.yaml)
      if (cli !== null) setCliStatus(cli)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const id = setInterval(() => {
      void loadCliStatus()
    }, 5000)
    return () => clearInterval(id)
  }, [loadCliStatus])

  const handleRefreshNow = async () => {
    setRefreshing(true)
    setNotice('')
    setError('')
    try {
      const res = await agyApi.refresh()
      setNotice(
        `已刷新 ${res.modelCount} 个模型（Key 来源：${res.keySource}，热更新：${res.liveUpdated ? '已立即生效' : '需重启 dsh web'}）`,
      )
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Antigravity / Gemini 模型供给</h1>
          <p className="text-sm text-muted-foreground">同步官方 Gemini API Key 与可用模型清单到 DSH Harness，支持对话内运行 /agy refresh。</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            重新加载
          </Button>
          <Button size="sm" onClick={() => void handleRefreshNow()} disabled={refreshing}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {refreshing ? '刷新中…' : '立即刷新模型与 Key'}
          </Button>
        </div>
      </div>

      {notice && (
        <Card>
          <CardContent className="pt-4 text-sm text-emerald-700 dark:text-emerald-400">{notice}</CardContent>
        </Card>
      )}
      {error && (
        <Card>
          <CardContent className="pt-4 text-sm text-destructive">{error}</CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">agy CLI 实时运行态</CardTitle>
              {cliStatus ? (
                <Badge variant={STATE_LABEL[cliStatus.overallState].variant}>
                  {STATE_LABEL[cliStatus.overallState].text}
                </Badge>
              ) : (
                <Badge variant="secondary">检测中…</Badge>
              )}
              {cliStatus?.hub?.state === 'running' ? (
                <Badge variant="outline" className="font-mono text-xs">Hub :{cliStatus.hub.port}</Badge>
              ) : null}
            </div>
            <CardDescription>
              每 5 秒自动刷新 · 共享服务：{cliStatus ? (cliStatus.server.state === 'running' ? `运行中（活跃回合 ${cliStatus.server.activeTurns}）` : cliStatus.server.state === 'inactive' ? '未启动' : '不可用') : '—'}
              {cliStatus ? ` · 更新于 ${new Date(cliStatus.checkedAt).toLocaleTimeString('zh-CN')}` : ''}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void loadCliStatus()}>
              刷新运行态
            </Button>
            <Button asChild size="sm" variant="outline">
              <a href={`${PLUGIN_ROUTE}/hub`}>
                <Monitor className="h-4 w-4" aria-hidden="true" />
                打开 Agy Hub
              </a>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="grid gap-3">
          {cliStatus && cliStatus.activeProjects.length > 0 ? (
            <div className="grid gap-2">
              {cliStatus.activeProjects.map((proj) => (
                <div key={`${proj.path}-${proj.name}`} className="flex flex-wrap items-start justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="text-sm">{proj.name}</b>
                      <Badge variant={proj.state === 'busy' ? 'success' : 'outline'}>
                        {proj.state === 'busy' ? '执行中' : '交互中'}
                      </Badge>
                      {proj.sources.map((src) => (
                        <Badge key={src} variant="secondary" className="text-xs">{src}</Badge>
                      ))}
                    </div>
                    {proj.path ? (
                      <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{proj.path}</p>
                    ) : null}
                    {proj.conversationIds.length > 0 ? (
                      <p className="mt-1 font-mono text-xs text-muted-foreground">
                        会话：{proj.conversationIds.join('、')}
                      </p>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="rounded-md bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
              当前空闲：没有检测到正在操作项目的 agy CLI 会话。
            </p>
          )}

          {cliStatus && cliStatus.processes.length > 0 ? (
            <div className="grid gap-1.5 border-t pt-2.5">
              <p className="text-xs font-medium text-muted-foreground">本机 agy 进程（{cliStatus.processes.length}）</p>
              <div className="grid gap-1">
                {cliStatus.processes.map((proc) => (
                  <div key={proc.pid} className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
                    <Badge variant="outline" className="font-mono text-[11px]">PID {proc.pid}</Badge>
                    <span>{MODE_LABEL[proc.mode] || proc.mode}</span>
                    <span>· {proc.elapsed}</span>
                    {proc.cwd ? <span className="truncate">· {proc.cwd}</span> : null}
                    {proc.conversationId ? <span>· conv:{proc.conversationId.slice(0, 8)}</span> : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {cliStatus?.hub?.state === 'running' && cliStatus.hub.url ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-xs text-muted-foreground">
              <span className="font-mono">Agy Hub 运行中：{cliStatus.hub.url.split('#')[0]}</span>
              <a className="inline-flex items-center gap-1 underline" href={cliStatus.hub.url} target="_blank" rel="noreferrer">
                新窗口打开
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>API Key 状态</CardDescription>
            <CardTitle className="text-lg">
              {health?.keyAvailable ? <Badge variant="success">已就绪</Badge> : <Badge variant="destructive">未配置</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="truncate text-xs text-muted-foreground" title={health?.keySource}>
            {health?.keySource || '请前往配置页填写或设置 GEMINI_API_KEY'}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>已同步模型</CardDescription>
            <CardTitle className="text-lg">{health ? `${health.modelCount} 个` : '-'}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Provider：{health?.providerId || '-'} · 热注册：{health?.liveRegistered ? '已生效' : health?.piAiAvailable ? '待刷新' : '未挂载'}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>斜杠命令</CardDescription>
            <CardTitle className="text-lg">
              {health?.commandRegistered ? <Badge variant="success">/agy 已注册</Badge> : <Badge variant="secondary">未注册</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            上次刷新：{health?.lastRefreshedAt ? new Date(health.lastRefreshedAt).toLocaleString('zh-CN') : '从未刷新'}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">DSH 同步目标路径</CardTitle>
            <CardDescription>刷新时会原子更新以下文件，并自动通过 piAiProviders 热更新模型列表。</CardDescription>
          </div>
          <Button asChild variant="outline" size="sm">
            <a href={`${PLUGIN_ROUTE}/settings`}>编辑配置</a>
          </Button>
        </CardHeader>
        <CardContent className="grid gap-1.5 font-mono text-xs text-muted-foreground">
          <p>插件配置：{health?.configPath || '-'}</p>
          <p>DSH 凭证：{health?.credentialsPath || '-'}</p>
          <p>Profile 补丁：{health?.cordisPatchPath || '-'}</p>
          {health?.lastError && <p className="font-sans text-destructive">最近错误：{health.lastError}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">当前 Provider Patch 预览</CardTitle>
          <CardDescription>合并进 cordis.patch.yml 的 llm-pi-ai 路由片段（不含明文密钥）。</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">{yamlPreview || '# 暂无模型，请先执行刷新'}</pre>
        </CardContent>
      </Card>
    </div>
  )
}
