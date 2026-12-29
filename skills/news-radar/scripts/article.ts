import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractArticle } from '../collectors/articles/extract';
import { flag } from './args';

const source = flag('--source');
const url = flag('--url');
const out =
  flag('--out') ??
  path.join('.claude/skills/news-radar/out/article.md');

function list(name: string): string[] | null {
  const value = flag(name);
  if (value === null) return null;
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

async function main() {
  if (!source) throw new Error('缺少 --source');
  if (!url) throw new Error('缺少 --url');
  const article = await extractArticle({
    source,
    url,
    drop: list('--drop'),
    selectors: list('--selector') ?? [],
  });
  await mkdir(path.dirname(out), { recursive: true });
  await writeFile(out, article.markdown);
  console.log(out);
  console.log(article.title);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
