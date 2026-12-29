import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = /^\d{8}$/;

export function manuscriptTitle(markdown: string, filename: string): string {
  const fence = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const line = fence?.[1]
    .split('\n')
    .find((row) => row.trim().startsWith('title:'));
  const fromMeta = line
    ?.slice(line.indexOf(':') + 1)
    .trim()
    .replace(/^['"]|['"]$/g, '');
  if (fromMeta) return fromMeta;
  const heading = markdown.match(/^#\s+(.+)$/m);
  if (heading?.[1].trim()) return heading[1].trim();
  return filename.replace(/\.md$/i, '');
}

function linkText(title: string): string {
  return title.replace(/[\[\]]/g, '\\$&');
}

export async function writeDailyIndex(outputDir: string): Promise<string> {
  const dailyDir = path.join(outputDir, 'daily');
  const days = await readDays(dailyDir);
  const sections: string[] = ['# 新闻稿目录', ''];
  for (const day of days) {
    const files = (await readdir(path.join(dailyDir, day)))
      .filter((name) => name.endsWith('.md'))
      .sort();
    if (files.length === 0) continue;
    sections.push(`## ${day}`, '');
    for (const file of files) {
      const markdown = await readFile(path.join(dailyDir, day, file), 'utf8');
      const title = linkText(manuscriptTitle(markdown, file));
      sections.push(`- [${title}](daily/${day}/${encodeURI(file)})`);
    }
    sections.push('');
  }
  const text = `${sections.join('\n').trimEnd()}\n`;
  await mkdir(outputDir, { recursive: true });
  await writeFile(path.join(outputDir, 'daily.md'), text);
  return text;
}

async function readDays(dailyDir: string): Promise<string[]> {
  try {
    const entries = await readdir(dailyDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && DAY.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .reverse();
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  );
}

function flag(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index < 0) return null;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) return null;
  return value;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const outputDir =
    flag('--root') ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../output');
  writeDailyIndex(outputDir).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
