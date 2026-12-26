import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@ui/components/ui/card'
import { Checkbox } from '@ui/components/ui/checkbox'
import { Input } from '@ui/components/ui/input'
import { Label } from '@ui/components/ui/label'
import { NativeSelect } from '@ui/components/ui/native-select'
import { Switch } from '@ui/components/ui/switch'
import { rpc } from '../api'
import { pickDirectory } from '../directory'

/** 标签固定列宽、右对齐，输入框和说明落在同一列。 */
function SettingRow({ label, htmlFor, hint, children, wide = false }: {
  label: string
  htmlFor?: string
  hint?: string
  children: ReactNode
  wide?: boolean
}) {
  return (
    <div className="grid items-center gap-x-3 gap-y-1 sm:grid-cols-[9rem_14rem_minmax(0,1fr)]">
      <Label htmlFor={htmlFor} className="sm:text-right">{label}</Label>
      <div className={wide ? 'min-w-0 sm:col-span-2' : 'min-w-0'}>{children}</div>
      {!wide && hint ? <p className="text-sm leading-relaxed text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

type AgySessionBinding = {
  project?: string
  conversation_id?: string
  continue_latest?: boolean
}

type AgyProjectRow = {
  path: string
  project: string
  conversationId: string
  continueLatest: boolean
}

type Settings = {
  pending_questionnaire_max_days?: number
  patrol_interval_minutes?: number
  use_hub_experts?: boolean
  run_agent?: 'dsh' | 'agy' | 'grok'
  agy_project_sessions?: Record<string, AgySessionBinding>
  default_agent_id?: string
  configDir?: string
  providers?: { id: string; label?: string }[]
}

type AgentOption = { id: string; name: string }

export function SettingsPage() {
  const [data, setData] = useState<Settings>({})
  const [agents, setAgents] = useState<AgentOption[]>([])
  const [days, setDays] = useState('7')
  const [patrol, setPatrol] = useState('3')
  const [hub, setHub] = useState(true)
  const [runAgent, setRunAgent] = useState<'dsh' | 'agy' | 'grok'>('dsh')
  const [agyRows, setAgyRows] = useState<AgyProjectRow[]>([])
  const [defaultAgentId, setDefaultAgentId] = useState('')
  const [saving, setSaving] = useState(false)

  async function load() {
    const [r, la] = await Promise.all([
      rpc<Settings>('settings'),
      rpc<AgentOption[] | { agents: AgentOption[] }>('listAgents'),
    ])
    if (!r.ok || !r.value) {
      toast.error(r.error || '加载失败')
      return
    }
    setData(r.value)
    setDays(String(r.value.pending_questionnaire_max_days ?? 7))
    setPatrol(String(r.value.patrol_interval_minutes ?? 3))
    setHub(r.value.use_hub_experts !== false)
    setRunAgent(r.value.run_agent === 'agy' || r.value.run_agent === 'grok' ? r.value.run_agent : 'dsh')
    const rawMap = r.value.agy_project_sessions ?? {}
    setAgyRows(
      Object.entries(rawMap).map(([path, b]) => ({
        path,
        project: b.project ?? '',
        conversationId: b.conversation_id ?? '',
        continueLatest: b.continue_latest === true,
      })),
    )
    setDefaultAgentId(r.value.default_agent_id ?? '')
    if (la.ok && la.value) {
      setAgents(Array.isArray(la.value) ? la.value : la.value.agents || [])
    }
  }

  useEffect(() => { void load() }, [])

  function updateAgyRow(index: number, patch: Partial<AgyProjectRow>) {
    setAgyRows((rows) => rows.map((row, idx) => (idx === index ? { ...row, ...patch } : row)))
  }

  function addAgyRow() {
    setAgyRows((rows) => [...rows, { path: '', project: '', conversationId: '', continueLatest: false }])
  }

  function removeAgyRow(index: number) {
    setAgyRows((rows) => rows.filter((_, idx) => idx !== index))
  }

  async function save() {
    const agyProjectSessions: Record<string, AgySessionBinding> = {}
    for (const row of agyRows) {
      const p = row.path.trim()
      const project = row.project.trim()
      const conv = row.conversationId.trim()
      if (!p && !project && !conv) continue
      if (!p) {
        toast.error('agy 项目会话映射中存在未填写的项目目录')
        return
      }
      if (!project && !conv && !row.continueLatest) {
        toast.error(`项目 ${p} 至少需要填写 agy 项目名、已有会话 ID 或勾选续接最近会话`)
        return
      }
      agyProjectSessions[p] = {
        ...(project ? { project } : {}),
        ...(conv ? { conversation_id: conv } : {}),
        continue_latest: row.continueLatest,
      }
    }
    setSaving(true)
    const r = await rpc('saveSettings', {
      pending_questionnaire_max_days: days.trim(),
      patrol_interval_minutes: patrol.trim(),
      use_hub_experts: hub,
      run_agent: runAgent,
      agy_project_sessions: agyProjectSessions,
      default_agent_id: defaultAgentId,
    })
    setSaving(false)
    if (r.ok) {
      toast.success('已保存')
      void load()
    } else toast.error(r.error || '保存失败')
  }

  const providers = data.providers ?? []
  return (
    <div className="grid w-full gap-6">
      <div>
        <h1 className="text-xl font-semibold">全局设置</h1>
        <p className="mt-1 text-sm text-muted-foreground">问卷寿命、巡检间隔和专家清单。通道 token 不在这里配。</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>运行环境</CardTitle>
          <CardDescription>只读。缺省 ~/.dsh/storages/agentbot，可用 AGENT_BOT_CONFIG_DIR 覆盖。</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <SettingRow label="配置目录" wide>
            <p className="break-all rounded-md bg-muted px-3 py-2 font-mono text-sm tabular-nums">{data.configDir || '—'}</p>
          </SettingRow>
          <SettingRow label="在线 Provider" wide>
            <p className="text-sm">{providers.length === 0 ? '无' : providers.map((p) => (p.label || p.id) + ' (' + p.id + ')').join('、')}</p>
          </SettingRow>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>巡检与问卷</CardTitle>
          <CardDescription>标签右对齐，数字用等宽，两行输入框落在同一列。</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <SettingRow label="待决问卷最长等待" htmlFor="st-pending-days" hint="天，1–365，默认 7。到点先提醒一次，再一个周期仍未答则关单。">
            <Input id="st-pending-days" className="w-full tabular-nums" type="number" min={1} max={365} step={1} value={days} onChange={(e) => setDays(e.target.value)} />
          </SettingRow>
          <SettingRow label="巡检间隔" htmlFor="st-patrol" hint="分钟，1–60，默认 3。只兜问卷到期、会话没了和投递失败。">
            <Input id="st-patrol" className="w-full tabular-nums" type="number" min={1} max={60} step={1} value={patrol} onChange={(e) => setPatrol(e.target.value)} />
          </SettingRow>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>运行引擎（run-agent）</CardTitle>
          <CardDescription>控制未单独覆写的智能体默认走哪个执行后端；也可在「Agents」页按岗位分别覆写。</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <SettingRow label="默认运行引擎" htmlFor="st-run-agent" hint="默认 dsh（支持完整协作看板工具）；agy / grok 走本机已登录 CLI 的 headless 模式。">
            <NativeSelect
              id="st-run-agent"
              value={runAgent}
              onChange={(e) => setRunAgent((e.target.value === 'agy' || e.target.value === 'grok' ? e.target.value : 'dsh'))}
            >
              <option value="dsh">DSH 原生运行时（默认）</option>
              <option value="agy">Antigravity CLI（agy cli）</option>
              <option value="grok">Grok CLI（grok cli）</option>
            </NativeSelect>
          </SettingRow>
          <div className="grid gap-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium">Antigravity（agy）项目会话覆盖（可选）</p>
                <p className="text-xs text-muted-foreground">默认无需填写：<code>agy</code> 会自动按目标项目目录识别并在该项目下新开独立会话续接。仅在需指定多目录 <code>--project</code>、固定 <code>conversation_id</code>（如 <code>/fork</code> 会话）或显式开启 <code>--continue</code> 时配置。</p>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={addAgyRow}>添加项目覆盖</Button>
            </div>
            {agyRows.length === 0 ? (
              <p className="text-xs text-muted-foreground">当前使用零配置自动模式：按项目目录自动识别并维护各自独立的 agy 会话。</p>
            ) : (
              <div className="grid gap-2">
                {agyRows.map((row, idx) => (
                  <div key={idx} className="grid gap-2 rounded-md bg-muted/40 p-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        className="min-w-[14rem] flex-1 font-mono text-xs"
                        value={row.path}
                        onChange={(e) => updateAgyRow(idx, { path: e.target.value })}
                        placeholder="项目绝对路径，如 /Users/me/projects/app-a"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void pickDirectory({ title: '选择项目目录', startPath: row.path, onPick: (p) => updateAgyRow(idx, { path: p }) })}
                      >
                        选目录
                      </Button>
                      <Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => removeAgyRow(idx)}>
                        移除
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        className="min-w-[10rem] flex-1 font-mono text-xs"
                        value={row.project}
                        onChange={(e) => updateAgyRow(idx, { project: e.target.value })}
                        placeholder="agy --project 名称或 ID（可选）"
                      />
                      <Input
                        className="min-w-[12rem] flex-1 font-mono text-xs"
                        value={row.conversationId}
                        onChange={(e) => updateAgyRow(idx, { conversationId: e.target.value })}
                        placeholder="已有 conversation_id（可选，填则优先直连）"
                      />
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Checkbox checked={row.continueLatest} onCheckedChange={(v) => updateAgyRow(idx, { continueLatest: v === true })} />
                        首次 --continue 续接最近会话
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>默认团队大脑</CardTitle>
          <CardDescription>当飞书等通道未绑定专属智能体，或定时任务/主动唤醒未指定 agentId 时，自动路由至此智能体。</CardDescription>
        </CardHeader>
        <CardContent>
          <SettingRow label="默认大脑" htmlFor="st-default-agent" hint="首次启动会自动引导内置 CEO；也可切换为任意自定义智能体。">
            <NativeSelect id="st-default-agent" value={defaultAgentId} onChange={(e) => setDefaultAgentId(e.target.value)}>
              <option value="">（不指定）</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>{a.name} ({a.id})</option>
              ))}
            </NativeSelect>
          </SettingRow>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>专家清单</CardTitle>
          <CardDescription>默认开启。开：中枢全集，不依赖群快照。关：本群 Provider listGroupAgents。</CardDescription>
        </CardHeader>
        <CardContent>
          <SettingRow label="专家清单" hint="开：中枢全集。关：只看本群快照。">
            <Switch checked={hub} onCheckedChange={setHub} aria-label="使用中枢全集" />
          </SettingRow>
        </CardContent>
        <CardFooter className="justify-end border-t pt-6">
          <Button onClick={() => void save()} disabled={saving}>{saving ? '保存中' : '保存'}</Button>
        </CardFooter>
      </Card>
    </div>
  )
}
