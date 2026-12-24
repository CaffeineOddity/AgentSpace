import { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/components/ui/card'
import { agyApi, type AgyHealthPayload } from '../api'
import { PLUGIN_ROUTE } from '../prefs'

export function OverviewPage() {
  const [health, setHealth] = useState<AgyHealthPayload | null>(null)
  const [yamlPreview, setYamlPreview] = useState('')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [h, preview] = await Promise.all([agyApi.getHealth(), agyApi.getPatchPreview()])
      setHealth(h)
      setYamlPreview(preview.yaml)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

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
