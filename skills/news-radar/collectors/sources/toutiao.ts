import { fetchJson } from '../http';
import type { NewsSource, RawNewsItem } from '../types';
import { asNumber, asRecord, asString } from './record';

const JSON_HEADERS = {
  Accept: 'application/json, text/plain, */*',
};

/** Toutiao hot board. Same endpoint as DailyHotApi `routes/toutiao.ts`. */
export function toutiaoSource(): NewsSource {
  return { id: 'toutiao', fetch: fetchToutiao };
}

async function fetchToutiao(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc',
    { headers: JSON_HEADERS }
  );
  const items = parseToutiaoHot(payload);
  if (items.length === 0) throw new Error('今日头条热榜为空');
  return items;
}

export function parseToutiaoHot(payload: unknown): RawNewsItem[] {
  const list = asRecord(payload)?.data;
  if (!Array.isArray(list)) throw new Error('今日头条热榜没有 data');
  return list.flatMap((row) => {
    const item = asRecord(row);
    const id = asString(item?.ClusterIdStr);
    const title = asString(item?.Title);
    if (!item || !id || !title) return [];
    const link = `https://www.toutiao.com/trending/${id}/`;
    const mobileUrl =
      'https://api.toutiaoapi.com/feoffline/amos_land/new/html/main/index.html' +
      `?topic_id=${id}`;
    return [
      {
        id,
        title,
        cover: asString(asRecord(item.Image)?.url),
        hot: asNumber(item.HotValue),
        link,
        mobileUrl,
        category: '今日头条',
      },
    ];
  });
}
