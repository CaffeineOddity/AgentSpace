import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent } from '@ui/components/ui/card'
import { agyApi, type SyncedModelInfo } from '../api'

export function ModelsPage() {
  const [models, setModels] = useState<SyncedModelInfo[]>([])
  const [providerId, setProviderId] = useState('')
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await agyApi.getModels()
      setModels(res.models)
      setProviderId(res.providerId)
      setLastRefreshedAt(res.lastRefreshedAt)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const handleRefresh = async () => {
    setRefreshing(true)
    setError('')
    try {
      await agyApi.refresh()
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
          <h1 className="text-2xl font-semibold tracking-tight">已同步模型清单</h1>
          <p className="text-sm text-muted-foreground">
            Provider: {providerId || '-'} · 共 {models.length} 个模型
            {lastRefreshedAt ? ` · 上次刷新：${new Date(lastRefreshedAt).toLocaleString('zh-CN')}` : ''}
          </p>
        </div>
        <Button size="sm" onClick={() => void handleRefresh()} disabled={refreshing || loading}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {refreshing ? '刷新中…' : '刷新模型'}
        </Button>
      </div>

      {error && (
        <Card>
          <CardContent className="pt-4 text-sm text-destructive">{error}</CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-0">
          {models.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              暂无已同步模型。点击右上角「刷新模型」或在 DSH 聊天框执行 /agy refresh。
            </p>
          ) : (
            <div className="divide-y">
              {models.map((m) => (
                <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                      <span className="font-mono">{m.id}</span>
                      <Badge variant="outline">{m.name}</Badge>
                    </div>
                    {m.description && <p className="mt-1 text-xs text-muted-foreground">{m.description}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                    <span>Ctx {Math.round(m.contextWindow / 1024)}K</span>
                    <span>Out {Math.round(m.maxTokens / 1024)}K</span>
                    <Badge variant="secondary">{m.input.join('+')}</Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
