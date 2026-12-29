import { fetchJson } from '../http';
import type { NewsSource, RawNewsItem } from '../types';
import { asNumber, asRecord, asString } from './record';

const JSON_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  Referer: 'https://juejin.cn/hot/articles',
};

/** Juejin article rank, category 综合. Same call as DailyHotApi `juejin.ts`. */
export function juejinSource(): NewsSource {
  return { id: 'juejin', fetch: fetchJuejin };
}

async function fetchJuejin(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://api.juejin.cn/content_api/v1/content/article_rank' +
      '?category_id=1&type=hot',
    { headers: JSON_HEADERS }
  );
  const items = parseJuejinHot(payload);
  if (items.length === 0) throw new Error('掘金热榜为空');
  return items;
}

export function parseJuejinHot(payload: unknown): RawNewsItem[] {
  const body = asRecord(payload);
  const errNo = body?.err_no;
  if (typeof errNo === 'number' && errNo !== 0) {
    throw new Error(`掘金返回 ${asString(body?.err_msg) ?? String(errNo)}`);
  }
  const list = body?.data;
  if (!Array.isArray(list)) throw new Error('掘金热榜没有 data');
  return list.flatMap((row) => {
    const item = asRecord(row);
    const content = asRecord(item?.content);
    const id = asString(content?.content_id);
    const title = asString(content?.title);
    if (!item || !content || !id || !title) return [];
    const link = `https://juejin.cn/post/${id}`;
    const counter = asRecord(item.content_counter);
    return [
      {
        id,
        title,
        link,
        mobileUrl: link,
        hot: asNumber(counter?.hot_rank),
        category: '掘金',
      },
    ];
  });
}
