import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyViewerStatus, type ViewerActionStatus } from './viewer';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..'
);
const scriptDir = path.join(repoRoot, '.claude/skills/news-radar/scripts');
const outDir = path.join(repoRoot, '.claude/skills/news-radar/out');
const outFile = path.join(outDir, 'news.json');
const lockDir = path.join(outDir, '.lock');
const dailyDir = path.join(
  repoRoot,
  '.claude/skills/write-news/output/daily'
);

/** Newest day, then the last filename in that day. */
export async function newestManuscript(dir: string): Promise<string | null> {
  let days: string[];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    days = entries
      .filter((entry) => entry.isDirectory() && /^\d{8}$/.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
  for (const day of days) {
    const files = (await readdir(path.join(dir, day)))
      .filter((name) => name.endsWith('.md'))
      .sort();
    const file = files.at(-1);
    if (file) return path.join(dir, day, file);
  }
  return null;
}

function errorCode(error: unknown): string | null {
  if (!(error instanceof Error) || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

async function lockAlive(): Promise<boolean> {
  let pidText: string;
  try {
    pidText = await readFile(path.join(lockDir, 'pid'), 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
  const pid = Number(pidText.trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

async function acquireLock(): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await mkdir(lockDir);
      await writeFile(path.join(lockDir, 'pid'), `${process.pid}\n`);
      return;
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
      if (await lockAlive()) throw new Error('任务进行中');
      await rm(lockDir, { recursive: true, force: true });
    }
  }
  throw new Error('任务进行中');
}

function runPnpm(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['exec', 'tsx', ...args], {
      cwd: repoRoot,
      env: process.env,
    });
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      process.stdout.write(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString()}`.slice(-2000);
      process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      const detail = stderr.trim().split('\n').at(-1) || `退出码 ${code}`;
      reject(new Error(detail));
    });
  });
}

async function writeStatus(status: ViewerActionStatus): Promise<void> {
  const htmlPath = outFile.replace(/\.json$/i, '.html');
  const html = await readFile(htmlPath, 'utf8');
  await writeFile(htmlPath, applyViewerStatus(html, status));
}

async function runAction(action: string): Promise<void> {
  if (action === 'ping') {
    await mkdir(outDir, { recursive: true });
    const stamp = `${new Date().toISOString()}\n`;
    await writeFile(path.join(outDir, 'ping.txt'), stamp);
    return;
  }
  if (action !== 'collect' && action !== 'publish') {
    throw new Error('未知动作');
  }
  await mkdir(outDir, { recursive: true });
  await acquireLock();
  try {
    if (action === 'collect') {
      await runPnpm([path.join(scriptDir, 'collect.ts'), '--out', outFile]);
      await runPnpm([path.join(scriptDir, 'submit.ts'), '--file', outFile]);
      return;
    }
    const markdown = await newestManuscript(dailyDir);
    if (!markdown) throw new Error('没有新闻稿');
    await runPnpm([
      path.join(
        repoRoot,
        '.claude/skills/write-news/scripts/publish.ts'
      ),
      '--markdown',
      markdown,
      '--platforms',
      'wechat',
    ]);
    await writeStatus({
      ok: true,
      action,
      at: new Date().toISOString(),
      message: '已提交发布',
    });
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
}

function oneLine(message: string): string {
  return message.replace(/\s+/g, ' ').slice(0, 400);
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const action = process.argv[2] ?? '';
  runAction(action).catch(async (error: unknown) => {
    const message = error instanceof Error ? error.message : '失败';
    if (message !== '任务进行中') {
      await writeStatus({
        ok: false,
        action,
        at: new Date().toISOString(),
        error: oneLine(message),
      }).catch(() => undefined);
    }
    console.error(`ERROR ${oneLine(message)}`);
    process.exit(1);
  });
}
