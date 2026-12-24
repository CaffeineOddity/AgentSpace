import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@ui/components/ui/badge'
import { Button } from '@ui/components/ui/button'
import { Card, CardContent } from '@ui/components/ui/card'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@ui/components/ui/dialog'
import { Input } from '@ui/components/ui/input'
import { NativeSelect } from '@ui/components/ui/native-select'
import { Textarea } from '@ui/components/ui/textarea'
import { Field } from '@ui/components/field'
import { rpc, type Status } from '../api'

type Assignee = {
  expertId: string
  expertName: string
  dispatchedBy: string
  dispatchedByName: string
  sessionId: string
  access: 'read' | 'write'
  target?: string
  status: 'running' | 'idle' | 'failed' | 'waiting' | 'need_decision'
  renew?: number
}

type PendingHuman = {
  questions: string[]
  askedBy: string
  askedAt: number
  toHuman?: boolean
  reminded?: boolean
  kind?: 'interrupt'
  interruptedExpertId?: string
}

type TaskBoard = {
  taskId: string
  taskLead: string
  leadName: string
  sender: string
  providerId: string
  sessionParts: Record<string, string>
  originContext: string
  access: 'read' | 'write'
  target?: string
  createdAt: number
  deadlineAt: number
  assignees: Assignee[]
  pendingHuman?: PendingHuman
  body: string
  deliverText?: string
  deliverAttempts?: number
}

type TaskBucket = 'running' | 'done' | 'cancel'

type TasksPayload = {
  running: TaskBoard[]
  done: TaskBoard[]
  cancel: TaskBoard[]
}

type AgentOption = { id: string; name: string }

const ASSIGNEE_STATUS: Record<Assignee['status'], { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  running: { label: '运行中', variant: 'default' },
  idle: { label: '已完成', variant: 'secondary' },
  waiting: { label: '排队中', variant: 'outline' },
  need_decision: { label: '待决策', variant: 'outline' },
  failed: { label: '失败', variant: 'destructive' },
}

function fmtTime(ts: number | undefined): string {
  if (!ts || !Number.isFinite(ts)) return '—'
  return new Date(ts).toLocaleString()
}

export function TasksPage() {
  const [data, setData] = useState<TasksPayload>({ running: [], done: [], cancel: [] })
  const [bucket, setBucket] = useState<TaskBucket>('running')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [busyId, setBusyId] = useState<string>('')
  const [agents, setAgents] = useState<AgentOption[]>([])
  const [providers, setProviders] = useState<{ id: string; label?: string }[]>([])

  // 主动唤醒测试弹窗
  const [wakeOpen, setWakeOpen] = useState(false)
  const [wakeAgentId, setWakeAgentId] = useState('')
  const [wakePrompt, setWakePrompt] = useState('')
  const [wakeSessionKey, setWakeSessionKey] = useState('')
  const [wakeProviderId, setWakeProviderId] = useState('')
  const [wakeSessionParts, setWakeSessionParts] = useState('')
  const [wakeBusy, setWakeBusy] = useState(false)
  const [wakeReply, setWakeReply] = useState('')

  async function load() {
    const [lt, la, ls] = await Promise.all([
      rpc<TasksPayload>('listTasks'),
      rpc<AgentOption[] | { agents: AgentOption[] }>('listAgents'),
      rpc<Status>('status'),
    ])
    if (lt.ok && lt.value) {
      setData({
        running: lt.value.running || [],
        done: lt.value.done || [],
        cancel: lt.value.cancel || [],
      })
    }
    if (la.ok && la.value) {
      setAgents(Array.isArray(la.value) ? la.value : la.value.agents || [])
    }
    if (ls.ok && ls.value) {
      setProviders(ls.value.providers || [])
    }
  }

  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), 10000)
    return () => clearInterval(id)
  }, [])

  async function handleReconcile(taskId = '') {
    setBusyId(taskId || '__all__')
    const r = await rpc('reconcileTask', taskId ? { taskId } : {})
    setBusyId('')
    if (r.ok) {
      toast.success(taskId ? `已触发任务 ${taskId} 复核` : '已触发全局巡检复核')
      void load()
    } else {
      toast.error(r.error || '复核失败')
    }
  }

  async function handleCancel(task: TaskBoard) {
    if (!confirm(`确认取消任务「${task.taskId}」（负责大脑：${task.leadName || task.taskLead}）？取消后将移至 cancel/ 并解绑关联会话。`)) return
    setBusyId(task.taskId)
    const r = await rpc('cancelTask', { taskId: task.taskId })
    setBusyId('')
    if (r.ok) {
      toast.success(`任务 ${task.taskId} 已取消`)
      void load()
    } else {
      toast.error(r.error || '取消失败')
    }
  }

  async function handleProactiveAsk() {
    if (!wakePrompt.trim()) {
      toast.error('请填写唤醒指令 prompt')
      return
    }
    let deliverTo: { providerId: string; sessionParts: Record<string, string> } | undefined
    if (wakeProviderId.trim()) {
      if (!wakeSessionParts.trim()) {
        toast.error('选择推送通道后须填写目标会话 JSON（如 {"chat_id":"oc_xxx"}）')
        return
      }
      try {
        const parsed = JSON.parse(wakeSessionParts.trim()) as Record<string, unknown>
        const parts: Record<string, string> = {}
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string' && v.trim()) parts[k] = v.trim()
        }
        if (Object.keys(parts).length === 0) {
          toast.error('sessionParts 至少包含一个非空字符串键值对')
          return
        }
        deliverTo = { providerId: wakeProviderId.trim(), sessionParts: parts }
      } catch {
        toast.error('sessionParts 须为合法 JSON 对象')
        return
      }
    }
    setWakeBusy(true)
    setWakeReply('')
    const r = await rpc<{ ok?: boolean; text?: string; error?: string; delivered?: boolean; agentId?: string }>('proactiveAsk', {
      agentId: wakeAgentId || undefined,
      prompt: wakePrompt.trim(),
      sessionKey: wakeSessionKey.trim() || undefined,
      deliverTo,
    })
    setWakeBusy(false)
    if (!r.ok || !r.value) {
      toast.error(r.error || '主动唤醒失败')
      return
    }
    if (!r.value.ok) {
      toast.error(r.value.error || '执行返回错误')
      setWakeReply(r.value.error || '执行失败')
      return
    }
    toast.success(r.value.delivered ? '已完成并推送至目标通道' : '主动唤醒执行完成')
    setWakeReply(r.value.text || '（无文本返回）')
    void load()
  }

  const list = data[bucket]
  const tabs: { key: TaskBucket; label: string; count: number }[] = [
    { key: 'running', label: '运行中', count: data.running.length },
    { key: 'done', label: '已完成', count: data.done.length },
    { key: 'cancel', label: '已取消', count: data.cancel.length },
  ]

  return (
    <div className="grid w-full gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">任务看板</h1>
          <p className="mt-1 text-sm text-muted-foreground">查看协作任务状态、子专家进度与待决问卷，支持一键复核重试或人工取消。</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void load()}>刷新</Button>
          <Button variant="outline" disabled={busyId === '__all__'} onClick={() => void handleReconcile('')}>
            {busyId === '__all__' ? '复核中…' : '立即巡检复核'}
          </Button>
          <Button onClick={() => { setWakeReply(''); setWakeOpen(true) }}>主动唤醒测试</Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <Button
            key={t.key}
            variant={bucket === t.key ? 'default' : 'outline'}
            onClick={() => setBucket(t.key)}
          >
            {t.label}
            <Badge variant={bucket === t.key ? 'secondary' : 'outline'} className="ml-2">{t.count}</Badge>
          </Button>
        ))}
      </div>

      {list.length === 0 ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground">
            当前分类下暂无任务。
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {list.map((task) => {
            const isOpen = !!expanded[task.taskId]
            return (
              <Card key={task.taskId}>
                <CardContent className="grid gap-3 pt-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold">{task.taskId}</span>
                        <Badge variant="secondary">Lead: {task.leadName || task.taskLead}</Badge>
                        <Badge variant="outline">{task.access}</Badge>
                        <Badge variant="outline">{task.providerId}</Badge>
                        {task.deliverText ? (
                          <Badge variant="destructive">待投递重试 ({task.deliverAttempts ?? 0})</Badge>
                        ) : null}
                      </div>
                      <p className="mt-1 text-sm">{task.originContext || '（无原始需求摘要）'}</p>
                      <p className="mt-1 font-mono text-xs text-muted-foreground">
                        发起人: {task.sender || '—'} · 创建: {fmtTime(task.createdAt)} · 截止: {fmtTime(task.deadlineAt)}
                        {task.target ? ` · 目标目录: ${task.target}` : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1">
                      {bucket === 'running' ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyId === task.taskId}
                            onClick={() => void handleReconcile(task.taskId)}
                          >
                            复核/重试
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-destructive"
                            disabled={busyId === task.taskId}
                            onClick={() => void handleCancel(task)}
                          >
                            取消任务
                          </Button>
                        </>
                      ) : null}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setExpanded((prev) => ({ ...prev, [task.taskId]: !prev[task.taskId] }))}
                      >
                        {isOpen ? '收起正文' : '查看正文'}
                      </Button>
                    </div>
                  </div>

                  {task.assignees.length > 0 ? (
                    <div className="grid gap-1.5 rounded-md border bg-muted/30 p-2.5">
                      <p className="text-xs font-medium text-muted-foreground">派发员工 ({task.assignees.length})</p>
                      {task.assignees.map((a, idx) => {
                        const st = ASSIGNEE_STATUS[a.status] || { label: a.status, variant: 'outline' as const }
                        return (
                          <div key={`${a.expertId}-${idx}`} className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-medium">{a.expertName || a.expertId}</span>
                            <Badge variant={st.variant}>{st.label}</Badge>
                            <span className="font-mono text-muted-foreground">{a.access}{a.target ? ` @ ${a.target}` : ''}</span>
                            {a.renew ? <span className="text-muted-foreground">续期 ×{a.renew}</span> : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : null}

                  {task.pendingHuman ? (
                    <div className="grid gap-1 rounded-md border border-amber-500/40 bg-amber-500/5 p-2.5 text-xs">
                      <p className="font-medium">
                        待决问卷（提问者：{task.pendingHuman.askedBy} · {task.pendingHuman.toHuman ? '等待人工答复' : '等待 Lead 决策'}
                        {task.pendingHuman.reminded ? ' · 已提醒' : ''}）
                      </p>
                      <ul className="list-disc pl-4">
                        {task.pendingHuman.questions.map((q, i) => <li key={i}>{q}</li>)}
                      </ul>
                    </div>
                  ) : null}

                  {isOpen ? (
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs">
                      {task.body || '（正文为空）'}
                    </pre>
                  ) : null}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      <Dialog open={wakeOpen} onOpenChange={setWakeOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>主动唤醒 Agent（proactiveAsk）</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <Field label="目标 Agent" hint="留空则自动路由至全局默认团队大脑（如内置 CEO）。">
              <NativeSelect value={wakeAgentId} onChange={(e) => setWakeAgentId(e.target.value)}>
                <option value="">（使用默认团队大脑）</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.id})</option>)}
              </NativeSelect>
            </Field>
            <Field label="指令 Prompt" htmlFor="wake-prompt">
              <Textarea
                id="wake-prompt"
                rows={4}
                value={wakePrompt}
                onChange={(e) => setWakePrompt(e.target.value)}
                placeholder="例如：汇总本周独立开发盈利进度，并检查是否有待推进的研发/增长任务。"
              />
            </Field>
            <Field label="会话 Key（可选）" htmlFor="wake-sk" hint="相同 sessionKey 将按 Agent 配置复用上下文。">
              <Input id="wake-sk" value={wakeSessionKey} onChange={(e) => setWakeSessionKey(e.target.value)} placeholder="如 manual-daily-brief" />
            </Field>
            <Field label="推送通道（可选）" hint="选定在线通道并填 sessionParts 后，结果将主动推送到该通道。">
              <NativeSelect value={wakeProviderId} onChange={(e) => setWakeProviderId(e.target.value)}>
                <option value="">（不推送，仅返回预览）</option>
                {providers.map((p) => <option key={p.id} value={p.id}>{p.label || p.id} ({p.id})</option>)}
              </NativeSelect>
            </Field>
            {wakeProviderId ? (
              <Field label="sessionParts (JSON)" htmlFor="wake-parts" hint='例如飞书群/私聊：{"chat_id":"oc_xxx"}'>
                <Input id="wake-parts" value={wakeSessionParts} onChange={(e) => setWakeSessionParts(e.target.value)} placeholder='{"chat_id":"oc_..."}' />
              </Field>
            ) : null}
            {wakeReply ? (
              <div className="grid gap-1">
                <span className="text-xs font-medium text-muted-foreground">执行返回</span>
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-xs">{wakeReply}</pre>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setWakeOpen(false)}>关闭</Button>
            <Button disabled={wakeBusy} onClick={() => void handleProactiveAsk()}>
              {wakeBusy ? '执行中…' : '立即执行'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
