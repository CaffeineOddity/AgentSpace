import { createHash } from 'node:crypto';
import { fetchJson } from '../http';
import { cleanText } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';
import { asRecord, asString } from './record';

const RECOMMEND_PATH = 'index/index/recommend';
const TOKEN_URL = 'https://api-media.51cto.com/api/token-get';
const RECOMMEND_URL = `https://api-media.51cto.com/${RECOMMEND_PATH}`;

const JSON_HEADERS = {
  Accept: 'application/json, text/plain, */*',
};

/** 51CTO recommend list. Same token and sign as DailyHotApi `51cto.ts`. */
export function cto51Source(): NewsSource {
  return { id: 'cto51', fetch: fetchCto51 };
}

async function fetchCto51(): Promise<RawNewsItem[]> {
  const tokenPayload = await fetchJson<unknown>(TOKEN_URL, {
    headers: JSON_HEADERS,
  });
  const token = asString(
    asRecord(asRecord(asRecord(tokenPayload)?.data)?.data)?.token
  );
  if (!token) throw new Error('51CTO 没有 token');
  const timestamp = Date.now();
  const params = {
    page: '1',
    page_size: '50',
    limit_time: '0',
    name_en: '',
    timestamp: String(timestamp),
    token,
  };
  const signed = new URLSearchParams({
    ...params,
    sign: signCto51(RECOMMEND_PATH, params, timestamp, token),
  });
  const payload = await fetchJson<unknown>(`${RECOMMEND_URL}?${signed}`, {
    headers: JSON_HEADERS,
  });
  const items = parseCto51Recommend(payload);
  if (items.length === 0) throw new Error('51CTO 推荐榜为空');
  return items;
}

/**
 * DailyHotApi hashes the sorted key list, not the values.
 * Array stringification joins keys with a comma.
 */
export function signCto51(
  requestPath: string,
  params: Record<string, string>,
  timestamp: number,
  token: string
): string {
  const keys = Object.keys({ ...params, timestamp, token }).sort();
  const joined = `${keys.join(',')}${md5(token)}${timestamp}`;
  return md5(md5(requestPath) + md5(joined));
}

export function parseCto51Recommend(payload: unknown): RawNewsItem[] {
  const body = asRecord(payload);
  const code = body?.code;
  if (typeof code === 'number' && code !== 200) {
    throw new Error(`51CTO 返回 ${asString(body?.msg) ?? String(code)}`);
  }
  const list = asRecord(asRecord(body?.data)?.data)?.list;
  if (!Array.isArray(list)) throw new Error('51CTO 推荐榜没有 list');
  return list.flatMap((row) => {
    const item = asRecord(row);
    const link = asString(item?.url);
    const title = cleanText(asString(item?.title) ?? '');
    if (!item || !link || !title) return [];
    return [
      {
        id: lastPathSegment(link),
        title,
        desc: cleanText(asString(item.abstract) ?? ''),
        cover: asString(item.cover),
        timestamp: asString(item.pubdate),
        link,
        mobileUrl: link,
        category: '51CTO',
      },
    ];
  });
}

function lastPathSegment(url: string): string {
  const path = url.split('?')[0] ?? url;
  const id = path.split('/').filter(Boolean).pop();
  return id || url;
}

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex');
}
