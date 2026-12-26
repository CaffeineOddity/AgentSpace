import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card } from '@ui/components/ui/card'
import { Checkbox } from '@ui/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@ui/components/ui/dialog'
import { Input } from '@ui/components/ui/input'
import { Field } from '@ui/components/field'
import { rpc } from '../api'

type Apply = Record<string, Record<string, string>>
type Group = { id: string; name: string; skill_ids?: string[] }
type WorkspaceItem = {
  id: string
  title: string
  path: string
  status: 'ok' | 'missing-dir'
  sessionCount: number
  createdAt: string
  updatedAt: string
  agentName?: string
  installedSkills: Record<string, string[]>
}

type ListWorkspacesPayload = {
  available: boolean
  workspaces: WorkspaceItem[]
  skill_apply: Apply
  skill_groups: Record<string, Group>
}

function workspaceTargets(apply: Apply) {
  const preferred = ['dsh', 'openclaw', 'claudecode', '.agents']
  const names = Object.keys(apply || {})
  const ordered = preferred.filter((t) => names.includes(t)).concat(names.filter((t) => !preferred.includes(t)).sort())
  const opts: { tool: string; slot: string; template: string }[] = []
  for (const tool of ordered) {
    const slots = apply[tool]
    if (!slots) continue
    const slotNames = Object.keys(slots).filter((slot) => slot !== 'global' && typeof slots[slot] === 'string' && slots[slot])
    const slot = slotNames.includes('workspace') ? 'workspace' : slotNames.sort()[0]
    if (slot) opts.push({ tool, slot, template: slots[slot] })
  }
  return opts
}

function resolveTemplatePreview(template: string, workspacePath: string): string {
  return template.split('{workspace}').join(workspacePath)
}

export function WorkspacePage() {
  const [available, setAvailable] = useState(true)
  const [workspaces, setWorkspaces] = useState<WorkspaceItem[]>([])
  const [apply, setApply] = useState<Apply>({})
  const [groups, setGroups] = useState<Record<string, Group>>({})
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)

  const [activeWs, setActiveWs] = useState<WorkspaceItem | null>(null)
  const [toolKey, setToolKey] = useState('')
  const [pickedGroups, setPickedGroups] = useState<string[]>([])
  const [saving, setSaving] = useState(false)

  async function load() {
    setLoading(true)
    const r = await rpc<ListWorkspacesPayload>('listWorkspaces')
    setLoading(false)
    if (!r.ok || !r.value) {
      toast.error(r.error || '加载工作区失败')
      return
    }
    setAvailable(r.value.available)
    setWorkspaces(Array.isArray(r.value.workspaces) ? r.value.workspaces : [])
    setApply(r.value.skill_apply || {})
    setGroups(r.value.skill_groups || {})
  }

  useEffect(() => {
    void load()
  }, [])

  const targets = useMemo(() => workspaceTargets(apply), [apply])
  const groupList = useMemo(
    () => Object.values(groups).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    [groups],
  )
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return workspaces
    return workspaces.filter(
      (ws) =>
        ws.title.toLowerCase().includes(q) ||
        ws.path.toLowerCase().includes(q) ||
        (ws.agentName || '').toLowerCase().includes(q),
    )
  }, [workspaces, query])

  function openApplyDialog(ws: WorkspaceItem) {
    setActiveWs(ws)
    setToolKey(targets[0] ? `${targets[0].tool}\t${targets[0].slot}` : '')
    setPickedGroups([])
  }

  async function submitApply() {
    if (!activeWs) return
    const tab = toolKey.indexOf('\t')
    if (tab < 0) {
      toast.error('没有可用的项目级落点')
      return
    }
    if (pickedGroups.length === 0) {
      toast.error('请先选择技能组')
      return
    }
    const tool = toolKey.slice(0, tab)
    const slot = toolKey.slice(tab + 1)
    setSaving(true)
    const r = await rpc<{ linked?: string[] }>('applyWorkspaceSkillGroups', {
      path: activeWs.path,
      tool,
      slot,
      groupIds: pickedGroups,
    })
    setSaving(false)
    if (!r.ok) {
      toast.error(r.error || '应用失败')
      return
    }
    const count = r.value?.linked?.length ?? 0
    toast.success(`已应用到 ${tool} · ${slot}（${count} 个技能）`)
    setActiveWs(null)
    void load()
  }

  const selectedTarget = targets.find((o) => `${o.tool}\t${o.slot}` === toolKey)
  const resolvedDest = activeWs && selectedTarget
    ? resolveTemplatePreview(selectedTarget.template, activeWs.path)
    : '（无可用落点）'

  return (
    <div className="grid w-full gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Workspace</h1>
          <p className="text-sm text-muted-foreground">列出当前 DSH 已登记的全部工作区，并向项目目录软链项目级技能（含 .agents/skills）。</p>
        </div>
        <div className="flex items-center gap-2">
          <Input
            className="w-60"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="按名称或路径筛选"
          />
          <Button variant="outline" disabled={loading} onClick={() => void load()}>
            {loading ? '刷新中…' : '刷新'}
          </Button>
        </div>
      </div>

      {!available ? (
        <Card className="p-6 text-sm text-muted-foreground">
          当前宿主未提供 <code>workspaceRegistry</code> 服务，无法读取 DSH 工作区列表。
        </Card>
      ) : (
        <Card className="divide-y">
          {filtered.length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">
              {workspaces.length === 0 ? '当前 DSH 尚无已登记的工作区。' : '没有匹配的工作区。'}
            </p>
          ) : (
            filtered.map((ws) => {
              const installedEntries = Object.entries(ws.installedSkills || {})
              return (
                <div key={ws.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <b>{ws.title}</b>
                      <Badge variant={ws.status === 'ok' ? 'secondary' : 'destructive'}>
                        {ws.status === 'ok' ? '正常' : '目录缺失'}
                      </Badge>
                      <Badge variant="outline">{ws.sessionCount} 个会话</Badge>
                      {ws.agentName ? <Badge variant="outline">Agent: {ws.agentName}</Badge> : null}
                    </div>
                    <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{ws.path}</p>
                    {installedEntries.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {installedEntries.map(([tool, skills]) => (
                          <Badge key={tool} variant="secondary" className="font-mono text-xs">
                            {tool}: {skills.join('、')}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-xs text-muted-foreground">尚未检测到项目级技能。</p>
                    )}
                  </div>
                  <Button
                    variant="outline"
                    disabled={ws.status !== 'ok' || targets.length === 0}
                    onClick={() => openApplyDialog(ws)}
                  >
                    添加技能
                  </Button>
                </div>
              )
            })
          )}
        </Card>
      )}

      <Dialog open={activeWs !== null} onOpenChange={(open) => { if (!open) setActiveWs(null) }}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>添加项目级技能：{activeWs?.title || ''}</DialogTitle>
            <p className="break-all font-mono text-xs text-muted-foreground">{activeWs?.path || ''}</p>
          </DialogHeader>
          <div className="grid gap-4">
            <Field label="落点工具">
              {targets.length === 0 ? (
                <p className="text-sm text-muted-foreground">没有可用的项目级落点。</p>
              ) : (
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {targets.map((o) => {
                    const value = `${o.tool}\t${o.slot}`
                    return (
                      <label key={value} className="inline-flex min-h-8 items-center gap-2 text-sm">
                        <input
                          type="radio"
                          name="ws-skill-tool"
                          checked={toolKey === value}
                          onChange={() => setToolKey(value)}
                        />
                        {o.tool}
                      </label>
                    )
                  })}
                </div>
              )}
            </Field>
            <p className="break-all rounded-md bg-muted px-3 py-2 font-mono text-xs">{resolvedDest}</p>
            <Field label="技能组" hint="只清理该工具落点目录里本插件托管的旧软链；不影响其他目录与非托管文件。">
              <div className="max-h-56 overflow-auto rounded-md border p-2">
                {groupList.length === 0 ? (
                  <p className="p-2 text-sm text-muted-foreground">
                    暂无技能组，请先前往 <a className="underline" href="/agent-bot/skills#groups">Skills → skills组</a> 创建。
                  </p>
                ) : (
                  groupList.map((g) => (
                    <label key={g.id} className="flex min-h-8 items-center gap-2 rounded-md px-2 text-sm hover:bg-accent">
                      <Checkbox
                        checked={pickedGroups.includes(g.id)}
                        onCheckedChange={(v) =>
                          setPickedGroups((prev) =>
                            v ? [...prev, g.id] : prev.filter((id) => id !== g.id),
                          )
                        }
                      />
                      <span>{g.name}</span>
                      <span className="text-xs text-muted-foreground">
                        ({(g.skill_ids || []).length} 个技能)
                      </span>
                    </label>
                  ))
                )}
              </div>
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActiveWs(null)}>取消</Button>
            <Button disabled={saving || targets.length === 0 || groupList.length === 0} onClick={() => void submitApply()}>
              {saving ? '应用中…' : '应用到工作区'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
