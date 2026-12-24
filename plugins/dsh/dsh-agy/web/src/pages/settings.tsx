import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Save } from 'lucide-react'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/components/ui/card'
import { Input } from '@ui/components/ui/input'
import { Label } from '@ui/components/ui/label'
import { NativeSelect } from '@ui/components/ui/native-select'
import { Switch } from '@ui/components/ui/switch'
import { agyApi, type AgyWireProtocol } from '../api'

interface FormState {
  providerId: string
  displayName: string
  api: AgyWireProtocol
  baseURL: string
  apiKeyEnv: string
  apiKey: string
  hasSavedApiKey: boolean
  apiKeyMasked: string
  envFilePath: string
  includePrefixesText: string
  excludeKeywordsText: string
  syncCredentials: boolean
  syncCordisPatch: boolean
}

const INITIAL: FormState = {
  providerId: 'agy',
  displayName: 'Antigravity (Gemini)',
  api: 'google-generative-ai',
  baseURL: 'https://generativelanguage.googleapis.com/v1beta',
  apiKeyEnv: 'GEMINI_API_KEY',
  apiKey: '',
  hasSavedApiKey: false,
  apiKeyMasked: '',
  envFilePath: '',
  includePrefixesText: 'gemini-',
  excludeKeywordsText: 'embedding, aqa, imagen, veo, tts, audio, live, robotics, learnlm, vision',
  syncCredentials: true,
  syncCordisPatch: true,
}

function splitCsv(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function SettingsPage() {
  const [form, setForm] = useState<FormState>(INITIAL)
  const [keySource, setKeySource] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await agyApi.getConfig()
      const c = res.config
      setKeySource(res.keySource)
      setForm({
        providerId: c.providerId,
        displayName: c.displayName,
        api: c.api,
        baseURL: c.baseURL,
        apiKeyEnv: c.apiKeyEnv,
        apiKey: '',
        hasSavedApiKey: c.hasSavedApiKey,
        apiKeyMasked: c.apiKeyMasked,
        envFilePath: c.envFilePath,
        includePrefixesText: c.includePrefixes.join(', '),
        excludeKeywordsText: c.excludeKeywords.join(', '),
        syncCredentials: c.syncCredentials,
        syncCordisPatch: c.syncCordisPatch,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const save = async (andRefresh: boolean) => {
    setSaving(true)
    setNotice('')
    setError('')
    try {
      await agyApi.saveConfig({
        providerId: form.providerId.trim(),
        displayName: form.displayName.trim(),
        api: form.api,
        baseURL: form.baseURL.trim(),
        apiKeyEnv: form.apiKeyEnv.trim(),
        apiKey: form.apiKey.trim() || undefined,
        envFilePath: form.envFilePath.trim(),
        includePrefixes: splitCsv(form.includePrefixesText),
        excludeKeywords: splitCsv(form.excludeKeywordsText),
        syncCredentials: form.syncCredentials,
        syncCordisPatch: form.syncCordisPatch,
      })
      if (andRefresh) {
        const res = await agyApi.refresh()
        setNotice(`配置已保存，并成功刷新 ${res.modelCount} 个模型（热更新：${res.liveUpdated ? '已立即生效' : '需重启 dsh web'}）。`)
      } else {
        setNotice('配置已保存。')
      }
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const clearSavedKey = async () => {
    setSaving(true)
    setNotice('')
    setError('')
    try {
      await agyApi.saveConfig({ clearApiKey: true })
      setNotice('已清除插件内保存的 API Key（刷新时将回退到环境变量或 .env）。')
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">配置</h1>
        <p className="text-sm text-muted-foreground">
          配置官方 Gemini API Key 来源（可在 Google AI Studio 获取）及 DSH Provider 路由参数。
        </p>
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
        <CardHeader>
          <CardTitle className="text-base">官方 API Key 来源</CardTitle>
          <CardDescription>
            当前解析来源：{keySource || '未检测到'}。优先使用下方保存的 Key，其次读取进程环境变量，最后读取指定 .env 文件。
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="agy-key">
              Gemini API Key {form.hasSavedApiKey ? `（已保存：${form.apiKeyMasked}，留空保持不变）` : '（可选，留空则读环境变量）'}
            </Label>
            <div className="flex gap-2">
              <Input
                id="agy-key"
                type="password"
                placeholder={form.hasSavedApiKey ? '如需替换请输入新 Key' : 'AIza...'}
                value={form.apiKey}
                onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
              />
              {form.hasSavedApiKey && (
                <Button variant="outline" onClick={() => void clearSavedKey()} disabled={saving}>
                  清除
                </Button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="agy-env-name">DSH 凭证键名（apiKeyEnv）</Label>
              <Input
                id="agy-env-name"
                value={form.apiKeyEnv}
                onChange={(e) => setForm((f) => ({ ...f, apiKeyEnv: e.target.value }))}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="agy-env-file">可选 .env 文件路径</Label>
              <Input
                id="agy-env-file"
                placeholder="例如 ~/.env"
                value={form.envFilePath}
                onChange={(e) => setForm((f) => ({ ...f, envFilePath: e.target.value }))}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">DSH Provider 与模型过滤</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="agy-provider-id">Provider 路由 ID</Label>
              <Input
                id="agy-provider-id"
                value={form.providerId}
                onChange={(e) => setForm((f) => ({ ...f, providerId: e.target.value }))}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="agy-display-name">展示名称</Label>
              <Input
                id="agy-display-name"
                value={form.displayName}
                onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="agy-protocol">协议（pi-ai api）</Label>
              <NativeSelect
                id="agy-protocol"
                value={form.api}
                onChange={(e) => setForm((f) => ({ ...f, api: e.target.value as AgyWireProtocol }))}
              >
                <option value="google-generative-ai">google-generative-ai（标准 Gemini API）</option>
                <option value="google-interactions">google-interactions（Interactions API）</option>
              </NativeSelect>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="agy-base-url">API Base URL</Label>
              <Input
                id="agy-base-url"
                value={form.baseURL}
                onChange={(e) => setForm((f) => ({ ...f, baseURL: e.target.value }))}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="agy-include">包含前缀（逗号分隔，留空不限制）</Label>
            <Input
              id="agy-include"
              value={form.includePrefixesText}
              onChange={(e) => setForm((f) => ({ ...f, includePrefixesText: e.target.value }))}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="agy-exclude">排除关键词（逗号分隔）</Label>
            <Input
              id="agy-exclude"
              value={form.excludeKeywordsText}
              onChange={(e) => setForm((f) => ({ ...f, excludeKeywordsText: e.target.value }))}
            />
          </div>

          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="flex items-center justify-between rounded-md border px-3 py-2">
              <Label htmlFor="agy-sync-cred">同步写入 .credentials.yaml</Label>
              <Switch
                id="agy-sync-cred"
                checked={form.syncCredentials}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, syncCredentials: checked }))}
              />
            </div>
            <div className="flex items-center justify-between rounded-md border px-3 py-2">
              <Label htmlFor="agy-sync-patch">同步写入 cordis.patch.yml</Label>
              <Switch
                id="agy-sync-patch"
                checked={form.syncCordisPatch}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, syncCordisPatch: checked }))}
              />
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => void save(false)} disabled={saving}>
              <Save className="h-4 w-4" aria-hidden="true" />
              仅保存配置
            </Button>
            <Button onClick={() => void save(true)} disabled={saving}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              保存并立即刷新模型
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
