import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent } from '@ui/components/ui/card'
import { NativeSelect } from '@ui/components/ui/native-select'
import { larkApi, type LogEntry, type LogLevel } from '../api'

function levelBadge(level: LogLevel) {
  if (level === 'error') return <Badge variant="destructive">ERROR</Badge>
  if (level === 'warn') return <Badge variant="warning">WARN</Badge>
  return <Badge variant="secondary">INFO</Badge>
}

export function LogsPage() {
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [level, setLevel] = useState<'' | LogLevel>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await larkApi.listLogs(level || undefined, 200)
      setLogs(res.logs)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [level])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">运行日志</h1>
          <p className="text-sm text-muted-foreground">查看最近 300 条长连接状态、消息入站与异步投递日志（已脱敏）。</p>
        </div>
        <div className="flex items-center gap-2">
          <NativeSelect
            aria-label="过滤日志级别"
            value={level}
            onChange={(e) => setLevel(e.target.value as '' | LogLevel)}
            className="w-32"
          >
            <option value="">全部级别</option>
            <option value="info">INFO</option>
            <option value="warn">WARN</option>
            <option value="error">ERROR</option>
          </NativeSelect>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            刷新
          </Button>
        </div>
      </div>

      {error && (
        <Card>
          <CardContent className="pt-4 text-sm text-destructive">{error}</CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-0">
          {logs.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">暂无日志记录。</p>
          ) : (
            <div className="divide-y font-mono text-xs">
              {logs.map((entry) => (
                <div key={entry.id} className="flex flex-wrap items-start gap-2 px-4 py-2.5">
                  <span className="shrink-0 text-muted-foreground">
                    {new Date(entry.ts).toLocaleTimeString('zh-CN', { hour12: false })}
                  </span>
                  {levelBadge(entry.level)}
                  <span className="shrink-0 font-semibold text-foreground">[{entry.scope}]</span>
                  <span className="min-w-0 flex-1 break-all text-foreground">{entry.message}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
