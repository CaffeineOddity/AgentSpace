import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { shanghaiDate } from '@/news/day';
import { collectSources } from '../collectors/collect';
import { newsSources } from '../collectors/sources';
import type { NewsItem } from '../collectors/types';
import { flag } from './args';
import { renderNewsViewer } from './viewer';

const out =
  flag('--out') ??
  path.join('.claude/skills/news-radar/out/news.json');

function selectedSources() {
  const only = flag('--only');
  const sources = newsSources();
  if (!only) return sources;
  const ids = new Set(
    only
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  );
  const known = new Set(sources.map((source) => source.id));
  const missing = [...ids].filter((id) => !known.has(id));
  if (missing.length > 0) {
    throw new Error(`未知来源：${missing.join(', ')}`);
  }
  return sources.filter((source) => ids.has(source.id));
}

function toItem(source: string, item: NewsItem) {
  return {
    source,
    externalId: item.externalId,
    title: item.title,
    link: item.link,
    description: item.description,
    cover: item.cover,
    mobileUrl: item.mobileUrl,
    hot: item.hot,
    publishedAt: item.publishedAt ? item.publishedAt.toISOString() : null,
    category: item.category,
  };
}

async function main() {
  const results = await collectSources(selectedSources());
  const items = results.flatMap((result) =>
    result.error ? [] : result.news.map((item) => toItem(result.source, item))
  );
  const failed = results.filter((result) => result.error);
  for (const result of results) {
    const detail = result.error ?? `${result.news.length} 条`;
    console.error(`${result.source}: ${detail}`);
  }
  if (items.length === 0) {
    throw new Error('没有采集到可提交的新闻');
  }
  const now = new Date();
  const reason: Record<string, string> = {};
  for (const result of failed) {
    if (result.error) reason[result.source] = result.error;
  }
  const body = { date: shanghaiDate(now), items, reason };
  const page = out.replace(/\.json$/i, '') + '.html';
  const staleMarkdown = out.replace(/\.json$/i, '') + '.md';
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(body, null, 2)}\n`);
  await writeFile(page, await renderNewsViewer(body));
  await unlink(staleMarkdown).catch((error: unknown) => {
    if (isMissingFile(error)) return;
    throw error;
  });
  console.log(out);
  console.log(page);
  if (failed.length > 0) {
    console.error(`${failed.length} 个来源失败，其余已写入`);
  }
}

function isMissingFile(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
