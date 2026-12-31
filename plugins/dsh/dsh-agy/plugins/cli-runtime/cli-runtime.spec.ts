import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { API_PREFIX, dispatchAgyApi } from '../api.ts'
import { FileAgyConfigStore } from '../config/store.ts'
import { PiAiLiveRegistrar } from '../sync/live-registrar.ts'
import { AgyRefreshService } from '../sync/refresh-service.ts'
import {
  AgyCliStatusMonitor,
  AgyHubManager,
  evaluateEmbedHeaders,
  extractHubUrl,
  parseAgyProcessesFromPs,
  parseHubPort,
  parseLsofCwdOutput,
  parseServerStatus,
  type CommandRunnerPort,
  type HubProbePort,
  type HubSpawnerPort,
  type ManagedHubProcessLike,
} from './index.ts'

test('parseServerStatus / parseAgyProcessesFromPs / parseLsofCwdOutput 解析准确', () => {
  assert.deepEqual(parseServerStatus({ stdout: 'Status: inactive\n', stderr: '', exitCode: 0 }), {
    state: 'inactive',
    activeTurns: 0,
    raw: 'Status: inactive',
  })
  assert.deepEqual(
    parseServerStatus({ stdout: 'Status: running\nActive turns: 2\n', stderr: '', exitCode: 0 }),
    { state: 'running', activeTurns: 2, raw: 'Status: running\nActive turns: 2' },
  )

  const psOut = [
    '  101 S ?? 00:12 /Users/me/.local/bin/agy --print "检查代码" --output-format json --conversation conv-11',
    '  102 S+ ttys001 05:30 agy --project AgentSpace',
    '  103 S ?? 10:00 agy --hub --hub-port 4400',
    '  104 R ttys001 00:01 agy server status',
    '  105 S ?? 02:00 node some-other-app.js',
    '  106 T ?? 01-13:15:29 /Users/me/.local/bin/agy --print 用户[ou_1]: 帮我改脚本 --output-format json --conversation conv-stopped',
    '  107 S ?? 07:35 /Users/me/.local/bin/agy',
  ].join('\n')
  const procs = parseAgyProcessesFromPs(psOut)
  assert.equal(procs.length, 5)
  assert.equal(procs[0]?.pid, 101)
  assert.equal(procs[0]?.mode, 'print')
  assert.equal(procs[0]?.suspended, false)
  assert.equal(procs[0]?.taskSummary, '检查代码')
  assert.equal(procs[0]?.conversationId, 'conv-11')
  assert.equal(procs[1]?.pid, 102)
  assert.equal(procs[1]?.mode, 'tui')
  assert.equal(procs[1]?.tty, 'ttys001')
  assert.equal(procs[1]?.projectFlag, 'AgentSpace')
  assert.equal(procs[2]?.pid, 103)
  assert.equal(procs[2]?.mode, 'hub')
  assert.equal(procs[3]?.pid, 106)
  assert.equal(procs[3]?.processState, 'T')
  assert.equal(procs[3]?.suspended, true)
  assert.equal(procs[3]?.taskSummary, '用户[ou_1]: 帮我改脚本')
  // 无 tty（??）的后台驻留 agy 进程归类为 server，不误判为终端 TUI
  assert.equal(procs[4]?.pid, 107)
  assert.equal(procs[4]?.mode, 'server')

  const cwds = parseLsofCwdOutput('p101\nfcwd\nn/tmp/proj-a\np102\nfcwd\nn/tmp/proj-b\n')
  assert.equal(cwds.get(101), '/tmp/proj-a')
  assert.equal(cwds.get(102), '/tmp/proj-b')
})

test('AgyCliStatusMonitor 正确汇总 busy / interactive / idle 与活跃项目并过滤已退出 PID', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-mon-'))
  const activeFile = join(dir, 'agy-active.json')
  try {
    writeFileSync(
      activeFile,
      JSON.stringify({
        'sess-alive': {
          sessionId: 'sess-alive',
          agentName: '全栈研发',
          cwd: '/tmp/proj-a',
          projectName: 'proj-a',
          conversationId: 'conv-a',
          startedAt: 1700000000000,
          pid: 9991,
        },
        'sess-dead': {
          sessionId: 'sess-dead',
          agentName: '已崩溃进程',
          cwd: '/tmp/proj-dead',
          projectName: 'proj-dead',
          startedAt: 1700000000000,
          pid: 9992,
        },
      }),
      'utf8',
    )

    const busyRunner: CommandRunnerPort = {
      async run(bin, args) {
        if (bin === 'agy' && args[0] === 'server') {
          return { stdout: 'Status: running\nActive turns: 1\n', stderr: '', exitCode: 0 }
        }
        if (bin === 'ps') {
          return {
            stdout: '  201 S ?? 00:05 agy --print "fix" --conversation conv-a\n  202 S+ ttys002 01:00 agy\n  203 T ?? 01-07:00:00 agy --print "已挂起任务" --conversation conv-stale\n',
            stderr: '',
            exitCode: 0,
          }
        }
        if (bin === 'lsof') {
          return { stdout: 'p201\nfcwd\nn/tmp/proj-a\np202\nfcwd\nn/tmp/proj-b\np203\nfcwd\nn/tmp/proj-stale\n', stderr: '', exitCode: 0 }
        }
        return { stdout: '', stderr: '', exitCode: 1 }
      },
    }

    const busyMonitor = new AgyCliStatusMonitor({
      runner: busyRunner,
      resolveBinary: () => 'agy',
      agentBotActiveFilePath: () => activeFile,
      isPidAlive: (pid) => pid === 9991,
      now: () => new Date('2026-12-28T01:00:00.000Z'),
    })
    const snapBusy = await busyMonitor.inspect()
    assert.equal(snapBusy.overallState, 'busy')
    assert.equal(snapBusy.agentBotActive.length, 1)
    assert.equal(snapBusy.agentBotActive[0]?.agentName, '全栈研发')
    assert.equal(snapBusy.activeProjects.length, 2)
    assert.equal(snapBusy.activeProjects[0]?.name, 'proj-a')
    assert.equal(snapBusy.activeProjects[0]?.state, 'busy')
    assert.deepEqual(snapBusy.activeProjects[0]?.conversationIds, ['conv-a'])
    assert.deepEqual(snapBusy.activeProjects[0]?.taskSummaries, ['fix'])
    assert.deepEqual(snapBusy.activeProjects[0]?.pids, [9991, 201])
    assert.equal(snapBusy.activeProjects[1]?.name, 'proj-b')
    assert.equal(snapBusy.activeProjects[1]?.state, 'interactive')
    assert.deepEqual(snapBusy.activeProjects[1]?.pids, [202])

    // 只有后台 hub、server（含无 tty 驻留进程）或已暂停 T 状态进程、无活跃回合时应判定为 idle
    const idleMonitor = new AgyCliStatusMonitor({
      runner: {
        async run(bin) {
          if (bin === 'agy') return { stdout: 'Status: running\nActive turns: 0\n', stderr: '', exitCode: 0 }
          if (bin === 'ps') return { stdout: '  301 S ?? 10:00 agy --hub --hub-port 4400\n  302 S ?? 20:00 agy server run\n  303 T ?? 01-13:00:00 agy --print "卡死进程"\n  304 S ?? 07:35 /Users/me/.local/bin/agy\n', stderr: '', exitCode: 0 }
          return { stdout: 'p301\nfcwd\nn/tmp\np303\nfcwd\nn/tmp/ceo\np304\nfcwd\nn/tmp/ceo\n', stderr: '', exitCode: 0 }
        },
      },
      resolveBinary: () => 'agy',
      agentBotActiveFilePath: () => join(dir, 'nonexistent.json'),
      isPidAlive: () => false,
      now: () => new Date('2026-12-28T01:00:00.000Z'),
    })
    const snapIdle = await idleMonitor.inspect()
    assert.equal(snapIdle.overallState, 'idle')
    assert.equal(snapIdle.activeProjects.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('AgyHubManager 启停、URL 提取、响应头嵌入检测与 API 路由', async () => {
  assert.equal(parseHubPort(undefined), 4400)
  assert.equal(parseHubPort('4500'), 4500)
  assert.throws(() => parseHubPort(80), /无效的 Hub 端口/)
  assert.equal(
    extractHubUrl('\u001b[32mOpen http://127.0.0.1:4400/#t=secret123 in your browser.\u001b[0m'),
    'http://127.0.0.1:4400/#t=secret123',
  )
  assert.equal(evaluateEmbedHeaders('SAMEORIGIN', '').embeddable, false)
  assert.equal(evaluateEmbedHeaders('', "frame-ancestors 'self'").embeddable, false)
  assert.equal(evaluateEmbedHeaders('', '').embeddable, true)

  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-hub-'))
  try {
    let killed = false
    let probedCount = 0
    const spawnedArgs: string[][] = []
    const spawner: HubSpawnerPort = {
      spawn(_bin, args) {
        spawnedArgs.push([...args])
        let onOut: ((c: string) => void) | null = null
        let onExit: ((code: number | null, signal: string | null) => void) | null = null
        const proc: ManagedHubProcessLike = {
          pid: 4242,
          onStdout(fn) {
            onOut = fn
            queueMicrotask(() => onOut?.('Serving Antigravity Hub at http://127.0.0.1:4410/#t=tok-abc\n'))
          },
          onStderr() {
            // noop
          },
          onExit(fn) {
            onExit = fn
          },
          onError() {
            // noop
          },
          kill() {
            killed = true
            onExit?.(0, 'SIGTERM')
          },
        }
        return proc
      },
    }

    const probe: HubProbePort = {
      async probe() {
        probedCount += 1
        // 首次探测（启动前检查端口占用）返回不可达；启动后再探测返回可达且带 SAMEORIGIN
        if (probedCount === 1) {
          return { reachable: false, xFrameOptions: '', contentSecurityPolicy: '' }
        }
        return { reachable: true, xFrameOptions: 'SAMEORIGIN', contentSecurityPolicy: '' }
      },
    }

    const hubManager = new AgyHubManager({
      resolveBinary: () => 'agy',
      spawner,
      probe,
      defaultCwd: () => dir,
      startTimeoutMs: 500,
      now: () => new Date('2026-12-28T01:05:00.000Z'),
    })

    const store = new FileAgyConfigStore(join(dir, 'agy-cfg'))
    const registrar = new PiAiLiveRegistrar()
    const refreshService = new AgyRefreshService({ store, liveRegistrar: registrar, env: {} })
    const cliMonitor = new AgyCliStatusMonitor({
      runner: { async run() { return { stdout: 'Status: inactive\n', stderr: '', exitCode: 0 } } },
      resolveBinary: () => 'agy',
      agentBotActiveFilePath: () => join(dir, 'none.json'),
      isPidAlive: () => false,
      now: () => new Date('2026-12-28T01:05:00.000Z'),
    })

    const apiDeps = {
      version: '0.0.1',
      store,
      refreshService,
      liveRegistrar: registrar,
      isCommandRegistered: () => true,
      cliMonitor,
      hubManager,
    }

    const started = await dispatchAgyApi(apiDeps, 'POST', `${API_PREFIX}/hub/start`, {
      port: 4410,
      cwd: dir,
      conversationId: '2d8cb29e-31d7-45e7-9126-697cf353b0f9',
    })
    assert.equal(started.status, 200)
    const hubRunning = started.body.hub as {
      state: string
      url: string
      pid: number
      embeddable: boolean
      conversationId: string
    }
    assert.equal(hubRunning.state, 'running')
    assert.equal(hubRunning.url, 'http://127.0.0.1:4410/#t=tok-abc')
    assert.equal(hubRunning.pid, 4242)
    assert.equal(hubRunning.embeddable, false)
    assert.equal(hubRunning.conversationId, '2d8cb29e-31d7-45e7-9126-697cf353b0f9')
    // agy CLI 禁止 --conversation 与 --hub 同时使用，启动参数必须只含 --hub --hub-port
    assert.deepEqual(spawnedArgs[0], ['--hub', '--hub-port', '4410'])

    const cliRes = await dispatchAgyApi(apiDeps, 'GET', `${API_PREFIX}/cli-status`, {})
    assert.equal(cliRes.status, 200)
    assert.equal(cliRes.body.overallState, 'idle')
    assert.equal((cliRes.body.hub as { state: string }).state, 'running')

    const stopped = await dispatchAgyApi(apiDeps, 'POST', `${API_PREFIX}/hub/stop`, {})
    assert.equal(stopped.status, 200)
    assert.equal(killed, true)
    assert.equal((stopped.body.hub as { state: string }).state, 'stopped')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
