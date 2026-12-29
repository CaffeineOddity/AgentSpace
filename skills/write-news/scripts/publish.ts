import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readMarkdownMeta, safeCoverSrc } from '@/lib/publisher/frontmatter';
import { flag, radarBase, radarPost } from '../../news-radar/scripts/client';

function ids(name: string): string[] {
  return (flag(name) ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

function openDesk(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('open', ['-a', 'Google Chrome', url], (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function deskUrl(jobId: string): string {
  return `${radarBase()}/zh/dashboard/publish?job=${encodeURIComponent(jobId)}`;
}

async function main() {
  const file = flag('--markdown');
  if (!file) throw new Error('缺少 --markdown');
  const platforms = ids('--platforms');
  if (platforms.length === 0) throw new Error('缺少 --platforms');
  const doc = readMarkdownMeta(readFileSync(file, 'utf8'));
  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify({ dryRun: true, deskUrl: deskUrl('dry-run') }));
    return;
  }
  const result = await radarPost('/api/news-radar/publish', {
    kind: flag('--kind') ?? 'article',
    title: doc.meta.title.trim(),
    body: doc.body,
    html: '',
    cover: safeCoverSrc(doc.meta.cover) ?? '',
    platformIds: platforms,
    choices: [],
    submitIds: ids('--submit'),
  });
  const id =
    result &&
    typeof result === 'object' &&
    'id' in result &&
    typeof result.id === 'string'
      ? result.id
      : '';
  if (!id) throw new Error('发布接口没有返回稿号');
  const url = deskUrl(id);
  await openDesk(url);
  console.log(JSON.stringify({ ...(result as object), deskUrl: url }));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
