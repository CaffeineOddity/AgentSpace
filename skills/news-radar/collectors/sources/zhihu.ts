import { fetchJson } from '../http';
import type { NewsSource, RawNewsItem } from '../types';
import { asNumber, asRecord, asString } from './record';

const JSON_HEADERS = {
  Accept: 'application/json, text/plain, */*',
};

/** Zhihu total hot list. Same endpoint as DailyHotApi `routes/zhihu.ts`. */
export function zhihuSource(): NewsSource {
  return { id: 'zhihu', fetch: fetchZhihu };
}

async function fetchZhihu(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://api.zhihu.com/topstory/hot-lists/total?limit=50',
    { headers: JSON_HEADERS }
  );
  const items = parseZhihuHot(payload);
  if (items.length === 0) throw new Error('知乎热榜为空');
  return items;
}

export function parseZhihuHot(payload: unknown): RawNewsItem[] {
  const list = asRecord(payload)?.data;
  if (!Array.isArray(list)) throw new Error('知乎热榜没有 data');
  return list.flatMap((row) => {
    const item = asRecord(row);
    const target = asRecord(item?.target);
    const title = asString(target?.title);
    const questionId = lastPathSegment(asString(target?.url));
    const id = asString(target?.id) || questionId;
    if (!item || !target || !title || !id) return [];
    const link = `https://www.zhihu.com/question/${questionId || id}`;
    const children = Array.isArray(item.children) ? item.children : [];
    const cover = asString(asRecord(children[0])?.thumbnail);
    return [
      {
        id,
        title,
        desc: asString(target.excerpt),
        cover,
        hot: zhihuHot(asString(item.detail_text)),
        timestamp: asNumber(target.created),
        link,
        mobileUrl: link,
        category: '知乎热榜',
      },
    ];
  });
}

/** `detail_text` is like `1403 万热度`. DailyHotApi scales the first token. */
function zhihuHot(detail: string | null): number | null {
  if (!detail) return null;
  const value = Number.parseFloat(detail.split(' ')[0] ?? '');
  if (!Number.isFinite(value)) return null;
  return Math.round(value * 10_000);
}

function lastPathSegment(url: string | null): string | null {
  if (!url) return null;
  const id = url.split('/').pop()?.trim();
  return id || null;
}
