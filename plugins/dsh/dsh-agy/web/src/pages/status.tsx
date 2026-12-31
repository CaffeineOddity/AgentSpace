import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, Monitor, RefreshCw } from 'lucide-react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/components/ui/card'
import { agyApi, type AgyCliStatusPayload } from '../api'
import { PLUGIN_ROUTE } from '../prefs'

const STATE_LABEL: Record<
  AgyCliStatusPayload['overallState'],
  { text: string; variant: 'success' | 'secondary' | 'outline' }
> = {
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

function buildHubOpenHref(conversationId: string, cwd: string): string {
  const params = new URLSearchParams()
  if (conversationId.trim() !== '') params.set('conversation', conversationId.trim())
  if (cwd.trim() !== '') params.set('cwd', cwd.trim())
  params.set('autoStart', '1')
  return `${PLUGIN_ROUTE}/hub?${params.toString()}`
}

export function StatusPage() {
  const [cliStatus, setCliStatus] = useState<AgyCliStatusPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copiedId, setCopiedId] = useState('')

  const copyCliCommand = useCallback(async (conversationId: string, cwd: string) => {
    const cmd = cwd.trim() !== ''
      ? `cd ${JSON.stringify(cwd)} && agy --conversation ${conversationId}`
      : `agy --conversation ${conversationId}`
    try {
      await navigator.clipboard.writeText(cmd)
      setCopiedId(conversationId)
      setTimeout(() => {
        setCopiedId((prev) => (prev === conversationId ? '' : prev))
      }, 2000)
    } catch {
      // 剪贴板不可用时忽略
    }
  }, [])

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const status = await agyApi.getCliStatus()
      setCliStatus(status)
      setError('')
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(false)
  }, [load])

  useEffect(() => {
    const id = setInterval(() => {
      void load(true)
    }, 5000)
    return () => clearInterval(id)
  }, [load])

  const stateMeta = cliStatus ? STATE_LABEL[cliStatus.overallState] : null
  const processByPid = new Map((cliStatus?.processes ?? []).map((p) => [p.pid, p]))
  const attachedPids = new Set((cliStatus?.activeProjects ?? []).flatMap((proj) => proj.pids))
  const otherProcesses = (cliStatus?.processes ?? []).filter((p) => !attachedPids.has(p.pid))

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">实时状态</h1>
            {stateMeta ? (
              <Badge variant={stateMeta.variant}>{stateMeta.text}</Badge>
            ) : (
              <Badge variant="secondary">检测中…</Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            每 5 秒自动刷新，查看 agy CLI 当前是否空闲或正在操作哪个项目。
            {cliStatus ? `（上次检测：${new Date(cliStatus.checkedAt).toLocaleTimeString('zh-CN')}）` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load(false)} disabled={loading}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {loading ? '刷新中…' : '立即刷新'}
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={`${PLUGIN_ROUTE}/hub`}>
              <Monitor className="h-4 w-4" aria-hidden="true" />
              打开 Agy Hub
            </a>
          </Button>
        </div>
      </div>

      {error ? (
        <Card>
          <CardContent className="pt-4 text-sm text-destructive">{error}</CardContent>
        </Card>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>当前状态</CardDescription>
            <CardTitle className="text-lg">
              {stateMeta ? <Badge variant={stateMeta.variant}>{stateMeta.text}</Badge> : '—'}
            </CardTitle>
          </CardHeader>
          <CardContent className="truncate font-mono text-xs text-muted-foreground" title={cliStatus?.binary}>
            CLI：{cliStatus?.binary || '—'}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>共享 Server</CardDescription>
            <CardTitle className="text-lg">
              {cliStatus
                ? cliStatus.server.state === 'running'
                  ? '运行中'
                  : cliStatus.server.state === 'inactive'
                    ? '未启动'
                    : '不可用'
                : '—'}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            活跃回合：{cliStatus ? `${cliStatus.server.activeTurns} 个` : '—'}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Agy Hub</CardDescription>
            <CardTitle className="text-lg">
              {cliStatus?.hub?.state === 'running' ? (
                <Badge variant="success">运行中 :{cliStatus.hub.port}</Badge>
              ) : (
                <Badge variant="secondary">未启动</Badge>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {cliStatus?.hub?.state === 'running' && cliStatus.hub.url ? (
              <a className="inline-flex items-center gap-1 underline" href={cliStatus.hub.url} target="_blank" rel="noreferrer">
                新窗口打开 Hub
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : (
              <a className="underline" href={`${PLUGIN_ROUTE}/hub`}>前往 Agy Hub 启动</a>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            项目与进程（活跃项目 {cliStatus?.activeProjects.length ?? 0} · 本机进程 {cliStatus?.processes.length ?? 0}）
          </CardTitle>
          <CardDescription>
            合并展示 agent-bot 活跃回合与本机 agy 进程；后台驻留 Server / Hub 与暂停进程单独归档在下方。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {cliStatus && cliStatus.activeProjects.length > 0 ? (
            cliStatus.activeProjects.map((proj) => {
              const projProcs = proj.pids
                .map((pid) => processByPid.get(pid))
                .filter((p): p is NonNullable<typeof p> => p !== undefined)
              return (
                <div
                  key={`${proj.path}-${proj.name}`}
                  className="grid gap-2 rounded-md border bg-muted/30 px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="text-sm">{proj.name}</b>
                      <Badge variant={proj.state === 'busy' ? 'success' : 'outline'}>
                        {proj.state === 'busy' ? '执行中' : '交互中'}
                      </Badge>
                      {proj.sources.map((src) => (
                        <Badge key={src} variant="secondary" className="text-xs">{src}</Badge>
                      ))}
                    </div>
                  </div>
                  {proj.path ? (
                    <p className="break-all font-mono text-xs text-muted-foreground">{proj.path}</p>
                  ) : null}
                  {proj.taskSummaries.length > 0 ? (
                    <div className="grid gap-1">
                      {proj.taskSummaries.map((summary) => (
                        <p key={summary} className="rounded bg-background/80 px-2.5 py-1.5 text-xs text-foreground">
                          执行内容：{summary}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  {proj.conversationIds.length > 0 ? (
                    <div className="grid gap-1.5">
                      {proj.conversationIds.map((convId) => (
                        <div key={convId} className="flex flex-wrap items-center justify-between gap-2 rounded border bg-background/70 px-2.5 py-1.5">
                          <span className="break-all font-mono text-xs text-muted-foreground">会话：{convId}</span>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs"
                              onClick={() => void copyCliCommand(convId, proj.path)}
                            >
                              {copiedId === convId ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                              {copiedId === convId ? '已复制' : '复制命令'}
                            </Button>
                            <Button asChild size="sm" variant="outline" className="h-7 px-2.5 text-xs">
                              <a href={buildHubOpenHref(convId, proj.path)}>
                                <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                                在 Agy Hub 打开
                              </a>
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {projProcs.length > 0 ? (
                    <div className="grid gap-1 border-t pt-2 font-mono text-xs">
                      {projProcs.map((proc) => (
                        <div key={proc.pid} className="grid gap-1">
                          <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                            <Badge variant="outline" className="font-mono text-[11px]">PID {proc.pid}</Badge>
                            <span className="font-sans text-foreground">{MODE_LABEL[proc.mode] || proc.mode}</span>
                            <span>时长 {proc.elapsed}</span>
                            {proc.tty && proc.tty !== '??' ? <span>tty:{proc.tty}</span> : null}
                          </div>
                          <details className="text-[11px] text-muted-foreground/80">
                            <summary className="cursor-pointer select-none font-sans">查看完整命令</summary>
                            <p className="mt-1 break-all">{proc.command}</p>
                          </details>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })
          ) : (
            <p className="rounded-md bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
              当前空闲：没有检测到正在操作项目的 agy CLI 会话。
            </p>
          )}

          {otherProcesses.length > 0 ? (
            <div className="grid gap-2 border-t pt-3">
              <div className="text-xs font-medium text-muted-foreground">
                后台驻留 / 异常进程（{otherProcesses.length}）
              </div>
              {otherProcesses.map((proc) => (
                <div key={proc.pid} className="grid gap-1 rounded-md border bg-muted/20 px-3 py-2 font-mono text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="font-mono text-[11px]">PID {proc.pid}</Badge>
                      {proc.suspended ? (
                        <Badge variant="destructive" className="font-sans text-[11px]">
                          {proc.processState.startsWith('Z') ? `僵尸 (${proc.processState})` : `已暂停 (${proc.processState})`}
                        </Badge>
                      ) : null}
                      <span className="font-sans font-medium">{MODE_LABEL[proc.mode] || proc.mode}</span>
                      <span className="text-muted-foreground">时长 {proc.elapsed}</span>
                      {proc.conversationId ? <span className="text-muted-foreground">conv:{proc.conversationId}</span> : null}
                    </div>
                    {proc.conversationId ? (
                      <Button asChild size="sm" variant="outline" className="h-7 px-2.5 font-sans text-xs">
                        <a href={buildHubOpenHref(proc.conversationId, proc.cwd)}>
                          <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                          在 Agy Hub 打开
                        </a>
                      </Button>
                    ) : null}
                  </div>
                  {proc.suspended ? (
                    <p className="font-sans text-[11px] text-destructive">
                      该进程处于系统暂停/僵尸态，未实际执行任务（不计入活跃项目）。
                    </p>
                  ) : null}
                  {proc.taskSummary ? (
                    <p className="font-sans text-xs text-foreground">任务：{proc.taskSummary}</p>
                  ) : null}
                  {proc.cwd ? <p className="break-all text-muted-foreground">cwd: {proc.cwd}</p> : null}
                  <details className="text-[11px] text-muted-foreground/80">
                    <summary className="cursor-pointer select-none font-sans">查看完整命令</summary>
                    <p className="mt-1 break-all">{proc.command}</p>
                  </details>
                </div>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}
