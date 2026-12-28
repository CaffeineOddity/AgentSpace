import { useCallback, useEffect, useState } from 'react'
import { ExternalLink, Play, RefreshCw, Square } from 'lucide-react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/components/ui/card'
import { Input } from '@ui/components/ui/input'
import { agyApi, type AgyHubStatusPayload } from '../api'

const HUB_STATE_BADGE: Record<
  AgyHubStatusPayload['state'],
  { label: string; variant: 'success' | 'secondary' | 'destructive' | 'outline' }
> = {
  running: { label: '运行中', variant: 'success' },
  starting: { label: '启动中…', variant: 'outline' },
  stopped: { label: '未启动', variant: 'secondary' },
  error: { label: '异常', variant: 'destructive' },
}

export function HubPage() {
  const [hub, setHub] = useState<AgyHubStatusPayload | null>(null)
  const [port, setPort] = useState('4400')
  const [cwd, setCwd] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showLogs, setShowLogs] = useState(false)
  const [frameKey, setFrameKey] = useState(0)

  const load = useCallback(async () => {
    try {
      const res = await agyApi.getHubStatus()
      setHub(res.hub)
      setPort(String(res.hub.port || 4400))
      if (res.hub.cwd) setCwd((prev) => (prev === '' ? res.hub.cwd : prev))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const handleStart = async () => {
    setBusy(true)
    setError('')
    try {
      const parsedPort = Number(port.trim() || '4400')
      const res = await agyApi.startHub({
        port: Number.isFinite(parsedPort) ? parsedPort : 4400,
        cwd: cwd.trim() || undefined,
      })
      setHub(res.hub)
      setFrameKey((k) => k + 1)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      await load()
    } finally {
      setBusy(false)
    }
  }

  const handleStop = async () => {
    setBusy(true)
    setError('')
    try {
      const res = await agyApi.stopHub()
      setHub(res.hub)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const stateMeta = hub ? HUB_STATE_BADGE[hub.state] : { label: '加载中…', variant: 'secondary' as const }
  const isRunning = hub?.state === 'running' && hub.url !== ''

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">Agy Hub</h1>
            <Badge variant={stateMeta.variant}>{stateMeta.label}</Badge>
            {hub?.external ? <Badge variant="outline">外部已运行</Badge> : null}
          </div>
          <p className="text-sm text-muted-foreground">
            按需启动本机 <code>agy --hub</code> Web UI 并直接嵌入管理台，实时查看所有项目会话与待审批操作。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            刷新状态
          </Button>
          {isRunning ? (
            <>
              <Button variant="outline" size="sm" onClick={() => setFrameKey((k) => k + 1)}>
                重载画布
              </Button>
              <Button asChild variant="outline" size="sm">
                <a href={hub.url} target="_blank" rel="noreferrer">
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  新窗口打开
                </a>
              </Button>
              {!hub.external ? (
                <Button variant="destructive" size="sm" onClick={() => void handleStop()} disabled={busy}>
                  <Square className="h-4 w-4" aria-hidden="true" />
                  停止 Hub
                </Button>
              ) : null}
            </>
          ) : (
            <Button size="sm" onClick={() => void handleStart()} disabled={busy}>
              <Play className="h-4 w-4" aria-hidden="true" />
              {busy ? '启动中…' : '启动 Agy Hub'}
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 pt-4">
          <div className="grid w-32 gap-1">
            <label htmlFor="hub-port" className="text-xs font-medium text-muted-foreground">监听端口</label>
            <Input
              id="hub-port"
              type="number"
              min={1024}
              max={65535}
              value={port}
              disabled={busy || isRunning}
              onChange={(e) => setPort(e.target.value)}
            />
          </div>
          <div className="grid min-w-[16rem] flex-1 gap-1">
            <label htmlFor="hub-cwd" className="text-xs font-medium text-muted-foreground">启动目录（可选，留空用家目录）</label>
            <Input
              id="hub-cwd"
              className="font-mono text-xs"
              value={cwd}
              disabled={busy || isRunning}
              onChange={(e) => setCwd(e.target.value)}
              placeholder="例如 /Users/me/projects"
            />
          </div>
          <Button variant="ghost" size="sm" onClick={() => setShowLogs((v) => !v)}>
            {showLogs ? '隐藏日志' : `查看日志 (${hub?.recentLogs.length ?? 0})`}
          </Button>
        </CardContent>
      </Card>

      {error || hub?.lastError ? (
        <Card>
          <CardContent className="pt-4 text-sm text-destructive">{error || hub?.lastError}</CardContent>
        </Card>
      ) : null}

      {isRunning && !hub.embeddable ? (
        <Card className="border-amber-500/40 bg-amber-500/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-2 pt-4 text-sm">
            <span>{hub.embedWarning}</span>
            <Button asChild size="sm" variant="outline">
              <a href={hub.url} target="_blank" rel="noreferrer">
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                新窗口打开 Agy Hub
              </a>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {isRunning ? (
        <Card className="overflow-hidden">
          <iframe
            key={frameKey}
            title="Antigravity Hub"
            src={hub.url}
            className="h-[calc(100vh-17rem)] min-h-[540px] w-full border-0 bg-background"
          />
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">尚未启动 Agy Hub</CardTitle>
            <CardDescription>
              点击「启动 Agy Hub」会在本机按需拉起 <code>agy --hub --hub-port {port || '4400'}</code>，自动读取带鉴权 token 的本地地址并嵌入此页面；插件卸载时自动停止子进程。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={() => void handleStart()} disabled={busy}>
              <Play className="h-4 w-4" aria-hidden="true" />
              {busy ? '正在启动…' : '立即启动 Agy Hub'}
            </Button>
          </CardContent>
        </Card>
      )}

      {showLogs ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Agy Hub 最近输出</CardTitle>
          </CardHeader>
          <CardContent>
            <pre className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
              {hub && hub.recentLogs.length > 0 ? hub.recentLogs.join('\n') : '（暂无日志）'}
            </pre>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
