import { fetchText } from '../http';
import { cleanText } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';

export function htmlSources(): NewsSource[] {
  return [
    { id: 'baidu', fetch: fetchBaidu },
    { id: 'earthquake', fetch: fetchEarthquake },
    { id: 'a16z', fetch: fetchA16z },
    { id: 'deeplearning', fetch: fetchDeepLearning },
  ];
}

async function fetchBaidu(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://top.baidu.com/board?tab=realtime', {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 14_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/1.0 Mobile/12F69 Safari/605.1.15',
    },
  });
  return parseBaiduHot(html);
}

async function fetchEarthquake(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://news.ceic.ac.cn/speedsearch.html');
  return parseEarthquakePage(html);
}

type BaiduRow = {
  word?: unknown;
  query?: unknown;
  hotScore?: unknown;
  rawUrl?: unknown;
  url?: unknown;
  content?: BaiduRow[];
};

export function parseBaiduHot(html: string): RawNewsItem[] {
  const match = /<!--s-data:([\s\S]*?)-->/.exec(html);
  if (!match?.[1]) throw new Error('未找到百度热搜数据');
  const payload = JSON.parse(match[1]) as {
    cards?: { content?: BaiduRow[] }[];
  };
  const content = baiduRows(payload.cards?.[0]?.content);
  if (content.length === 0) throw new Error('百度热搜数据为空');
  return content.flatMap((item) => {
    const title = typeof item.word === 'string' ? item.word.trim() : '';
    const query =
      typeof item.query === 'string' && item.query.trim()
        ? item.query.trim()
        : title;
    if (!title || !query) return [];
    const mobile =
      typeof item.rawUrl === 'string'
        ? item.rawUrl
        : typeof item.url === 'string'
          ? item.url
          : null;
    const hot = Number(item.hotScore);
    return [
      {
        id: query,
        title,
        link: `https://www.baidu.com/s?wd=${encodeURIComponent(query)}`,
        mobileUrl: mobile,
        hot: Number.isFinite(hot) ? hot : null,
        category: '百度热搜',
      },
    ];
  });
}

function baiduRows(content: BaiduRow[] | undefined): BaiduRow[] {
  if (!Array.isArray(content) || content.length === 0) return [];
  const nested = content[0]?.content;
  if (Array.isArray(nested) && nested.some((row) => row.word)) return nested;
  return content;
}

export function parseEarthquakePage(html: string): RawNewsItem[] {
  const match = /const newdata = (\[.*?\]);/s.exec(html);
  if (!match?.[1]) throw new Error('未找到地震数据');
  const rows = JSON.parse(match[1]) as Record<string, unknown>[];
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('地震数据为空');
  }
  return rows.flatMap((item) => {
    const id = typeof item.NEW_DID === 'string' ? item.NEW_DID : '';
    const location =
      typeof item.LOCATION_C === 'string' ? item.LOCATION_C : '未知位置';
    const magnitude = item.M == null ? '未知' : String(item.M);
    if (!id) return [];
    const link = `https://news.ceic.ac.cn/${id}.html`;
    return [
      {
        id,
        title: `${location}发生${magnitude}级地震`,
        link,
        mobileUrl: link,
        timestamp: typeof item.O_TIME === 'string' ? item.O_TIME : null,
        category: '地震信息',
      },
    ];
  });
}

const A16Z_SKIP = new Set([
  '/',
  '/news-content',
  '/news-content/',
  '/global',
  '/global/',
  '/about',
  '/about/',
]);

async function fetchA16z(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://a16z.com/news-content/');
  return parseA16z(html);
}

export function parseA16z(html: string): RawNewsItem[] {
  const re = /href="(https:\/\/a16z\.com\/[^"]+)"[^>]*>([^<]{8,180})</g;
  const items: RawNewsItem[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(re)) {
    const link = match[1];
    const title = cleanText(match[2] ?? '');
    if (!link || !title || seen.has(link)) continue;
    let path = '/';
    try {
      path = new URL(link).pathname;
    } catch {
      continue;
    }
    if (A16Z_SKIP.has(path)) continue;
    if (/^a16z\b/i.test(title) && title.length < 20) continue;
    seen.add(link);
    items.push({ id: path, title, link, category: 'a16z' });
    if (items.length >= 20) break;
  }
  if (items.length === 0) throw new Error('没有解析到 a16z 条目');
  return items;
}

async function fetchDeepLearning(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://www.deeplearning.ai/the-batch/');
  return parseDeepLearning(html);
}

export function parseDeepLearning(html: string): RawNewsItem[] {
  const re = /aria-label="([^"]+)" href="(\/the-batch\/[^"]+)"/g;
  const items: RawNewsItem[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(re)) {
    const title = cleanText(match[1] ?? '');
    const path = match[2] ?? '';
    if (!title || !path || path.includes('/tag/') || path.includes('/page/')) {
      continue;
    }
    if (path === '/the-batch' || path === '/the-batch/') continue;
    if (seen.has(path)) continue;
    seen.add(path);
    items.push({
      id: path,
      title,
      link: `https://www.deeplearning.ai${path}`,
      category: 'The Batch',
    });
    if (items.length >= 20) break;
  }
  if (items.length === 0) throw new Error('没有解析到 The Batch 条目');
  return items;
}
