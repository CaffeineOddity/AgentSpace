import { useEffect, useState } from 'react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@ui/components/ui/card'
import { rpc, type Status } from '../api'

type LogKind = 'all' | 'boot' | 'ask' | 'scan' | 'deliver' | 'patrol'

type PersistedLogEntry = {
  ts: number
  kind: Exclude<LogKind, 'all'>
  line: string
}

const KINDS: { key: LogKind; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'boot', label: '启动 (boot)' },
  { key: 'ask', label: '对话 (ask)' },
  { key: 'scan', label: '扫描 (scan)' },
  { key: 'deliver', label: '投递 (deliver)' },
  { key: 'patrol', label: '巡检 (patrol)' },
]

export function LogPage() {
  const [status, setStatus] = useState<Status>({})
  const [kind, setKind] = useState<LogKind>('all')
  const [logs, setLogs] = useState<PersistedLogEntry[]>([])

  async function load(selectedKind: LogKind) {
    const [sr, lr] = await Promise.all([
      rpc<Status>('status'),
      rpc<{ logs: PersistedLogEntry[] }>('listLogs', { kind: selectedKind === 'all' ? '' : selectedKind, limit: 200 }),
    ])
    if (sr.ok && sr.value) setStatus(sr.value)
    if (lr.ok && lr.value) setLogs(lr.value.logs || [])
  }

  useEffect(() => {
    void load(kind)
    const id = setInterval(() => void load(kind), 5000)
    return () => clearInterval(id)
  }, [kind])

  return (
    <div className="grid w-full gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">持久化日志</h1>
          <p className="mt-1 text-sm text-muted-foreground">落盘至 {'{configDir}/logs/agent-bot.jsonl'}（重启不丢失，超 2 MiB 自动轮转）。</p>
        </div>
        <Button variant="outline" onClick={() => void load(kind)}>刷新</Button>
      </div>

      <Card>
        <CardContent className="grid gap-2 pt-6 text-sm">
          <p><span className="text-muted-foreground">配置目录 </span><span className="font-mono">{status.configDir || '—'}</span></p>
          <p><span className="text-muted-foreground">在线 Provider </span>{(status.providers ?? []).map((p) => p.label || p.id).join('、') || '无'}</p>
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <Button
            key={k.key}
            size="sm"
            variant={kind === k.key ? 'default' : 'outline'}
            onClick={() => setKind(k.key)}
          >
            {k.label}
          </Button>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">最近 {logs.length} 条记录（倒序）</CardTitle>
        </CardHeader>
        <CardContent>
          {logs.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无匹配日志。</p>
          ) : (
            <div className="max-h-[32rem] divide-y overflow-auto rounded-md border font-mono text-xs">
              {logs.map((entry, idx) => (
                <div key={`${entry.ts}-${idx}`} className="flex flex-wrap items-baseline gap-2 px-3 py-2">
                  <span className="shrink-0 text-muted-foreground">{new Date(entry.ts).toLocaleString()}</span>
                  <Badge variant="secondary" className="shrink-0">{entry.kind}</Badge>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">{entry.line}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
