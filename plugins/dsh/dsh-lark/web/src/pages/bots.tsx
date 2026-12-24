import { useCallback, useEffect, useState } from 'react'
import { Plus, RefreshCw, RotateCw, Trash2 } from 'lucide-react'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@ui/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@ui/components/ui/dialog'
import { Input } from '@ui/components/ui/input'
import { Label } from '@ui/components/ui/label'
import { NativeSelect } from '@ui/components/ui/native-select'
import { Switch } from '@ui/components/ui/switch'
import { Textarea } from '@ui/components/ui/textarea'
import {
  larkApi,
  type AgentOption,
  type BotConnectionState,
  type BotItem,
  type LarkAckMode,
  type LarkDomain,
  type LarkSenderIdMode,
} from '../api'

interface BotFormState {
  id?: string
  name: string
  enabled: boolean
  domain: LarkDomain
  appId: string
  appSecret: string
  hasSecret: boolean
  agentId: string
  allowP2p: boolean
  requireMentionInGroup: boolean
  allowedChatIdsText: string
  ackMode: LarkAckMode
  senderIdMode: LarkSenderIdMode
}

function emptyForm(defaultAgentId = ''): BotFormState {
  return {
    name: '',
    enabled: true,
    domain: 'feishu',
    appId: '',
    appSecret: '',
    hasSecret: false,
    agentId: defaultAgentId,
    allowP2p: true,
    requireMentionInGroup: true,
    allowedChatIdsText: '',
    ackMode: 'reaction',
    senderIdMode: 'open_id',
  }
}

function formFromBot(bot: BotItem): BotFormState {
  return {
    id: bot.id,
    name: bot.name,
    enabled: bot.enabled,
    domain: bot.domain,
    appId: bot.appId,
    appSecret: '',
    hasSecret: bot.hasSecret,
    agentId: bot.agentId,
    allowP2p: bot.allowP2p,
    requireMentionInGroup: bot.requireMentionInGroup,
    allowedChatIdsText: bot.allowedChatIds.join('\n'),
    ackMode: bot.ackMode,
    senderIdMode: bot.senderIdMode,
  }
}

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

export function BotsPage() {
  const [bots, setBots] = useState<BotItem[]>([])
  const [agents, setAgents] = useState<AgentOption[]>([])
  const [agentBotReady, setAgentBotReady] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [dialogOpen, setDialogOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [form, setForm] = useState<BotFormState>(emptyForm())

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [botsRes, agentsRes] = await Promise.all([larkApi.listBots(), larkApi.listAgents()])
      setBots(botsRes.bots)
      setAgents(agentsRes.agents)
      setAgentBotReady(agentsRes.agentBotReady)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const openCreate = () => {
    setForm(emptyForm(agents[0]?.id ?? ''))
    setFormError('')
    setDialogOpen(true)
  }

  const openEdit = (bot: BotItem) => {
    setForm(formFromBot(bot))
    setFormError('')
    setDialogOpen(true)
  }

  const handleSave = async () => {
    setSaving(true)
    setFormError('')
    try {
      const allowedChatIds = form.allowedChatIdsText
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      await larkApi.saveBot({
        id: form.id,
        name: form.name.trim() || form.appId.trim(),
        enabled: form.enabled,
        domain: form.domain,
        appId: form.appId.trim(),
        appSecret: form.appSecret.trim() || undefined,
        agentId: form.agentId,
        allowP2p: form.allowP2p,
        requireMentionInGroup: form.requireMentionInGroup,
        allowedChatIds,
        ackMode: form.ackMode,
        senderIdMode: form.senderIdMode,
      })
      setDialogOpen(false)
      await load()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (bot: BotItem) => {
    if (!confirm(`确定删除机器人「${bot.name}」吗？删除后将立即断开其长连接。`)) return
    try {
      await larkApi.deleteBot(bot.id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleReconnect = async (bot: BotItem) => {
    try {
      await larkApi.reconnectBot(bot.id)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const agentName = (agentId: string) => {
    if (!agentId) return '未绑定'
    const found = agents.find((a) => a.id === agentId)
    return found ? `${found.name} (${found.id})` : agentId
  }

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">飞书机器人管理</h1>
          <p className="text-sm text-muted-foreground">配置飞书应用凭证、绑定智能体及群准入规则，保存后自动热生效。</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            刷新
          </Button>
          <Button size="sm" onClick={openCreate}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            新增机器人
          </Button>
        </div>
      </div>

      {!agentBotReady && (
        <Card>
          <CardContent className="pt-4 text-sm text-amber-600 dark:text-amber-400">
            未检测到 dsh-agent-bot 中枢，智能体列表为空。请先安装并启动 @oddity/dsh-agent-bot。
          </CardContent>
        </Card>
      )}

      {error && (
        <Card>
          <CardContent className="pt-4 text-sm text-destructive">{error}</CardContent>
        </Card>
      )}

      {bots.length === 0 ? (
        <Card>
          <CardContent className="pt-6 text-center text-sm text-muted-foreground">
            暂无已配置的机器人，点击右上角「新增机器人」开始接入。
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {bots.map((bot) => (
            <Card key={bot.id}>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-base">{bot.name}</CardTitle>
                    {stateBadge(bot.runtime.state)}
                    <Badge variant="outline">{bot.domain === 'lark' ? 'Lark' : '飞书'}</Badge>
                    {!bot.enabled && <Badge variant="secondary">已禁用</Badge>}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => void handleReconnect(bot)}>
                      <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                      重连
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => openEdit(bot)}>
                      编辑
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void handleDelete(bot)}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      删除
                    </Button>
                  </div>
                </div>
                <CardDescription>
                  App ID: {bot.appId} · Secret: {bot.appSecretMasked || '未设置'} · 绑定智能体：{agentName(bot.agentId)}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-1 text-xs text-muted-foreground">
                <p>
                  单聊：{bot.allowP2p ? '允许' : '禁止'} · 群聊必须 @：{bot.requireMentionInGroup ? '是' : '否'} · 群白名单：
                  {bot.allowedChatIds.length === 0 ? '全部群' : bot.allowedChatIds.join(', ')}
                </p>
                <p>
                  回执方式：{bot.ackMode} · Sender ID：{bot.senderIdMode}
                  {bot.runtime.botOpenId ? ` · Bot OpenID: ${bot.runtime.botOpenId}` : ''}
                </p>
                {bot.runtime.lastError && <p className="text-destructive">错误：{bot.runtime.lastError}</p>}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{form.id ? '编辑飞书机器人' : '新增飞书机器人'}</DialogTitle>
            <DialogDescription>保存后将立即同步长连接状态；App Secret 仅保存在本机配置文件。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            {formError && <p className="text-sm text-destructive">{formError}</p>}

            <div className="grid gap-1.5">
              <Label htmlFor="bot-name">机器人名称</Label>
              <Input
                id="bot-name"
                placeholder="例如：研发助手"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="bot-domain">平台区域</Label>
                <NativeSelect
                  id="bot-domain"
                  value={form.domain}
                  onChange={(e) => setForm((f) => ({ ...f, domain: e.target.value as LarkDomain }))}
                >
                  <option value="feishu">飞书（国内）</option>
                  <option value="lark">Lark（国际）</option>
                </NativeSelect>
              </div>
              <div className="flex items-center justify-between rounded-md border px-3">
                <Label htmlFor="bot-enabled">启用长连接</Label>
                <Switch
                  id="bot-enabled"
                  checked={form.enabled}
                  onCheckedChange={(checked) => setForm((f) => ({ ...f, enabled: checked }))}
                />
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="bot-appid">App ID</Label>
              <Input
                id="bot-appid"
                placeholder="cli_xxxxxxxxxxxx"
                value={form.appId}
                onChange={(e) => setForm((f) => ({ ...f, appId: e.target.value }))}
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="bot-secret">
                App Secret {form.hasSecret ? '（留空表示保留原密钥）' : ''}
              </Label>
              <Input
                id="bot-secret"
                type="password"
                placeholder={form.hasSecret ? '已配置，如需修改请输入新 Secret' : '请输入 App Secret'}
                value={form.appSecret}
                onChange={(e) => setForm((f) => ({ ...f, appSecret: e.target.value }))}
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="bot-agent">绑定智能体（agent-bot）</Label>
              <NativeSelect
                id="bot-agent"
                value={form.agentId}
                onChange={(e) => setForm((f) => ({ ...f, agentId: e.target.value }))}
              >
                <option value="">暂不绑定</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.id})
                  </option>
                ))}
              </NativeSelect>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center justify-between rounded-md border px-3 py-2">
                <Label htmlFor="bot-p2p">允许单聊</Label>
                <Switch
                  id="bot-p2p"
                  checked={form.allowP2p}
                  onCheckedChange={(checked) => setForm((f) => ({ ...f, allowP2p: checked }))}
                />
              </div>
              <div className="flex items-center justify-between rounded-md border px-3 py-2">
                <Label htmlFor="bot-mention">群聊必须 @</Label>
                <Switch
                  id="bot-mention"
                  checked={form.requireMentionInGroup}
                  onCheckedChange={(checked) => setForm((f) => ({ ...f, requireMentionInGroup: checked }))}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="bot-ack">入站回执方式</Label>
                <NativeSelect
                  id="bot-ack"
                  value={form.ackMode}
                  onChange={(e) => setForm((f) => ({ ...f, ackMode: e.target.value as LarkAckMode }))}
                >
                  <option value="reaction">表情回应（推荐）</option>
                  <option value="text">文字回执</option>
                  <option value="none">不发回执</option>
                </NativeSelect>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="bot-sender">Sender ID 模式</Label>
                <NativeSelect
                  id="bot-sender"
                  value={form.senderIdMode}
                  onChange={(e) => setForm((f) => ({ ...f, senderIdMode: e.target.value as LarkSenderIdMode }))}
                >
                  <option value="open_id">open_id（默认）</option>
                  <option value="union_id">union_id（多 App 共享）</option>
                </NativeSelect>
              </div>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="bot-chats">群白名单（每行一个 chat_id，留空表示不限群）</Label>
              <Textarea
                id="bot-chats"
                rows={3}
                placeholder="oc_xxxxxxxxxxxxxxxx"
                value={form.allowedChatIdsText}
                onChange={(e) => setForm((f) => ({ ...f, allowedChatIdsText: e.target.value }))}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>
                取消
              </Button>
              <Button onClick={() => void handleSave()} disabled={saving}>
                {saving ? '保存中…' : '保存配置'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
