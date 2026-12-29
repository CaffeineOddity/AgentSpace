import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { writeDailyIndex } from './index-daily';

describe('daily news catalog', () => {
  test('lists every manuscript under daily, newest day first', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'write-news-'));
    await mkdir(path.join(root, 'daily', '20261212'), { recursive: true });
    await mkdir(path.join(root, 'daily', '20261213'), { recursive: true });
    await writeFile(
      path.join(root, 'daily', '20261213', 'launch.md'),
      '---\ntitle: 发布会\n---\n\n正文\n'
    );
    await writeFile(
      path.join(root, 'daily', '20261212', 'note.md'),
      '# 旧稿\n'
    );
    await writeFile(path.join(root, 'daily', 'notes.txt'), 'skip');

    const text = await writeDailyIndex(root);
    expect(text).toBe(
      '# 新闻稿目录\n' +
        '\n' +
        '## 20261213\n' +
        '\n' +
        '- [发布会](daily/20261213/launch.md)\n' +
        '\n' +
        '## 20261212\n' +
        '\n' +
        '- [旧稿](daily/20261212/note.md)\n'
    );
    expect(await readFile(path.join(root, 'daily.md'), 'utf8')).toBe(text);
  });
});
