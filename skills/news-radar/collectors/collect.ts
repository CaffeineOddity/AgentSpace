import { normalizeItems } from './normalize';
import type { NewsSource, SourceResult } from './types';

const CONCURRENCY = 4;

/**
 * Fetch every source. One failure is recorded and does not stop the rest.
 * An empty parse is a visible failure: a dead page should not look like success.
 */
export async function collectSources(
  sources: readonly NewsSource[]
): Promise<SourceResult[]> {
  const results: SourceResult[] = new Array(sources.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < sources.length) {
      const index = cursor;
      cursor += 1;
      const source = sources[index];
      if (!source) continue;
      results[index] = await runSource(source);
    }
  };
  const workers = Math.max(1, Math.min(CONCURRENCY, sources.length));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results;
}

async function runSource(source: NewsSource): Promise<SourceResult> {
  try {
    const raw = await source.fetch();
    const news = normalizeItems(raw).slice(0, 20);
    if (news.length === 0) {
      return {
        source: source.id,
        news: [],
        error: '没有解析到条目',
      };
    }
    return { source: source.id, news };
  } catch (error) {
    return {
      source: source.id,
      news: [],
      error: errorMessage(error),
    };
  }
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, ' ').trim().slice(0, 500) || '未知错误';
}
