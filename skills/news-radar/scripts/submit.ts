import { readFile } from 'node:fs/promises';
import { parseNewsBatch, parseNewsCutoff } from '@/news/batch';
import { newsHistoryCutoffDate } from '@/news/day';
import { flag, radarPost } from './client';

async function main() {
  const file = flag('--file');
  if (!file) throw new Error('缺少 --file');
  const raw = JSON.parse(await readFile(file, 'utf8')) as unknown;
  const batch = parseNewsBatch(dropReason(raw));
  if (!batch.ok) throw new Error(batch.error);
  if (batch.items.length === 0 && !process.argv.includes('--allow-empty')) {
    throw new Error('文件里没有新闻，已停止，没有删除旧数据');
  }
  const before = flag('--before') ?? newsHistoryCutoffDate();
  const cutoff = parseNewsCutoff({ date: before });
  if (!cutoff.ok) throw new Error(cutoff.error);
  if (!process.argv.includes('--skip-delete')) {
    const deleted = await radarPost('/api/news-radar/history/delete', {
      date: cutoff.date,
    });
    console.log(JSON.stringify(deleted));
  }
  const inserted = await radarPost('/api/news-radar/history', {
    date: batch.date,
    items: batch.items,
  });
  console.log(JSON.stringify(inserted));
}

/** `reason` is for the local page. The insert body stays date and items. */
function dropReason(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (!('reason' in value)) return value;
  const copy = { ...(value as Record<string, unknown>) };
  delete copy.reason;
  return copy;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
