import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { newestManuscript } from './run-action';

describe('publish manuscript pick', () => {
  test('uses the last file of the newest day', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'news-publish-'));
    await mkdir(path.join(root, '20261212'), { recursive: true });
    await mkdir(path.join(root, '20261213'), { recursive: true });
    await writeFile(path.join(root, '20261212', 'old.md'), '# 旧');
    await writeFile(path.join(root, '20261213', 'a.md'), '# A');
    await writeFile(path.join(root, '20261213', 'b.md'), '# B');
    expect(await newestManuscript(root)).toBe(
      path.join(root, '20261213', 'b.md')
    );
    expect(await newestManuscript(path.join(root, 'missing'))).toBeNull();
  });
});
