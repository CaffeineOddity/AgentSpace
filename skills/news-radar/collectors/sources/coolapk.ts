import { createHash } from 'node:crypto';
import { fetchJson } from '../http';
import { cleanText } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';
import { asNumber, asRecord, asString } from './record';

/**
 * Same call as DailyHotApi `coolapk.ts`. A browser UA is HTTP 403;
 * the app UA that matches `X-App-Version` returns the list.
 */
const LIST_URL =
  'https://api.coolapk.com/v6/page/dataList?url=' +
  '/feed/statList?cacheExpires=300&statType=day&sortField=detailnum' +
  '&title=%E4%BB%8A%E6%97%A5%E7%83%AD%E9%97%A8' +
  '&title=%E4%BB%8A%E6%97%A5%E7%83%AD%E9%97%A8&subTitle=&page=1';

/** Coolapk day hot list. Token is generated locally, same as DailyHotApi. */
export function coolapkSource(): NewsSource {
  return { id: 'coolapk', fetch: fetchCoolapk };
}

async function fetchCoolapk(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(LIST_URL, {
    headers: coolapkHeaders(),
  });
  const items = parseCoolapkHot(payload);
  if (items.length === 0) throw new Error('酷安热榜为空');
  return items;
}

export function parseCoolapkHot(payload: unknown): RawNewsItem[] {
  const body = asRecord(payload);
  const list = body?.data;
  if (!Array.isArray(list)) {
    const message = asString(body?.message);
    throw new Error(message ? `酷安 ${message}` : '酷安热榜没有 data');
  }
  return list.flatMap((row) => {
    const item = asRecord(row);
    const title = cleanText(asString(item?.message) ?? '');
    const link = coolapkLink(item);
    const id = asString(item?.id);
    if (!item || !title || !link || !id) return [];
    return [
      {
        id,
        title,
        desc: asString(item.ttitle),
        cover: asString(item.pic) || asString(item.tpic),
        timestamp: asNumber(item.dateline),
        link,
        mobileUrl: link,
        category: '酷安',
      },
    ];
  });
}

function coolapkLink(item: Record<string, unknown> | null): string | null {
  if (!item) return null;
  const share = asString(item.shareUrl);
  if (share) return share;
  const path = asString(item.url);
  if (!path) return null;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  return `https://www.coolapk.com${path.startsWith('/') ? path : `/${path}`}`;
}

/** Same device token as DailyHotApi `utils/getToken/coolapk.ts`. */
function coolapkHeaders(): Record<string, string> {
  return {
    Accept: 'application/json, text/plain, */*',
    'X-Requested-With': 'XMLHttpRequest',
    'X-App-Id': 'com.coolapk.market',
    'X-App-Token': coolapkAppToken(),
    'X-Sdk-Int': '29',
    'X-Sdk-Locale': 'zh-CN',
    'X-App-Version': '11.0',
    'X-Api-Version': '11',
    'X-App-Code': '2101202',
    'User-Agent':
      'Dalvik/2.1.0 (Linux; U; Android 10; Redmi K30 5G MIUI/V12.0.3.0.QGICMXM) ' +
      '(#Build; Redmi; Redmi K30 5G; QKQ1.191222.002 test-keys; 10) ' +
      '+CoolMarket/11.0-2101202',
  };
}

function coolapkAppToken(): string {
  const deviceId = [10, 6, 6, 6, 14]
    .map((length) => Math.random().toString(36).substring(2, length))
    .join('-');
  const now = Math.round(Date.now() / 1000);
  const hexNow = `0x${now.toString(16)}`;
  const body =
    `token://com.coolapk.market/c67ef5943784d09750dcfbb31020f0ab?${md5(String(now))}` +
    `$${deviceId}&com.coolapk.market`;
  const digest = md5(Buffer.from(body).toString('base64'));
  return digest + deviceId + hexNow;
}

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex');
}
