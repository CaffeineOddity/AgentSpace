import { fetchText } from '../http';
import { cleanText } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';
import { asRecord, asString } from './record';

const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

/** HTML hot lists from DailyHotApi that have no stable JSON route. */
export function dailyhotPageSources(): NewsSource[] {
  return [
    { id: 'douban-movie', fetch: fetchDoubanMovie },
    { id: 'gameres', fetch: fetchGameres },
    { id: 'github', fetch: fetchGithub },
    { id: 'ithome-xijiayi', fetch: fetchIthomeXijiayi },
    { id: 'kuaishou', fetch: fetchKuaishou },
  ];
}

async function fetchDoubanMovie(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://movie.douban.com/chart/', {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1',
    },
  });
  return nonempty(parseDoubanChart(html), '豆瓣电影新片榜为空');
}

async function fetchGameres(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://www.gameres.com');
  return nonempty(parseGameresHome(html), '游资网为空');
}

async function fetchGithub(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://github.com/trending?since=daily', {
    headers: { 'User-Agent': DESKTOP_UA, 'Accept-Language': 'en-US,en;q=0.5' },
  });
  return nonempty(parseGithubTrending(html), 'GitHub Trending 为空');
}

async function fetchIthomeXijiayi(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://www.ithome.com/zt/xijiayi');
  return nonempty(parseIthomeXijiayi(html), 'IT之家喜加一为空');
}

async function fetchKuaishou(): Promise<RawNewsItem[]> {
  const html = await fetchText('https://www.kuaishou.com/?isHome=1', {
    headers: { 'User-Agent': DESKTOP_UA },
  });
  return nonempty(parseKuaishouHot(html), '快手热榜为空');
}

export function parseDoubanChart(html: string): RawNewsItem[] {
  return html
    .split('<tr class="item">')
    .slice(1)
    .flatMap((block) => {
      const href =
        /href="(https:\/\/movie\.douban\.com\/subject\/(\d+)\/)/.exec(block);
      const title = /<a[^>]*title="([^"]+)"/.exec(block)?.[1];
      const id = href?.[2];
      const link = href?.[1];
      if (!id || !link || !title) return [];
      const score = /class="rating_nums"[^>]*>([^<]+)/.exec(block)?.[1];
      return [
        {
          id,
          title: cleanText(title),
          desc: score ? `评分 ${cleanText(score)}` : null,
          cover: /<img[^>]*src="([^"]+)"/.exec(block)?.[1] ?? null,
          link,
          mobileUrl: `https://m.douban.com/movie/subject/${id}/`,
          category: '豆瓣电影',
        },
      ];
    });
}

export function parseGameresHome(html: string): RawNewsItem[] {
  return html
    .split('<article class="feed-item')
    .slice(1)
    .flatMap((block) => {
      const anchor = /<a\b[^>]*class="[^"]*feed-item-title-a[^"]*"[^>]*>/.exec(
        block
      )?.[0];
      const href = anchor ? /href="([^"]+)"/.exec(anchor)?.[1] : null;
      const title = /class="feed-item-title-text">([^<]+)/.exec(block)?.[1];
      if (!href || !title) return [];
      const link = href.startsWith('http')
        ? href
        : `https://www.gameres.com${href.startsWith('/') ? href : `/${href}`}`;
      const id = href.replace(/\W/g, '') || link;
      return [
        {
          id,
          title: cleanText(title),
          desc: textOf(block, 'feed-item-summary'),
          cover: /class="thumb"[^>]*src="([^"]+)"/.exec(block)?.[1] ?? null,
          link,
          mobileUrl: link,
          category: '游资网',
        },
      ];
    });
}

export function parseGithubTrending(html: string): RawNewsItem[] {
  return html
    .split('<article class="Box-row">')
    .slice(1)
    .flatMap((block) => {
      const href = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"/s.exec(block)?.[1];
      const rawTitle = /<h2[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/s.exec(block)?.[1];
      if (!href || !rawTitle) return [];
      const title = cleanText(rawTitle).replace(/\s*\/\s*/g, '/');
      const link = `https://github.com${href}`;
      const stars = /href="[^"]+\/stargazers"[^>]*>([\s\S]*?)<\/a>/s.exec(
        block
      )?.[1];
      return [
        {
          id: href.replace(/^\//, ''),
          title,
          desc: paragraph(block, 'col-9'),
          hot: stars ? Number(cleanText(stars).replace(/,/g, '')) : null,
          link,
          mobileUrl: link,
          category: 'GitHub',
        },
      ];
    });
}

export function parseIthomeXijiayi(html: string): RawNewsItem[] {
  const chunks = html.split('<div class="newsbody">');
  const items: RawNewsItem[] = [];
  for (let index = 1; index < chunks.length; index += 1) {
    const block = chunks[index] ?? '';
    const href = /href="(https:\/\/www\.ithome\.com\/[^"]+)"/.exec(block)?.[1];
    const title = /<h2>([\s\S]*?)<\/h2>/.exec(block)?.[1];
    if (!href || !title) continue;
    const id = href.replace(/\D/g, '') || href;
    const cover = [
      ...(chunks[index - 1] ?? '').matchAll(/data-original="([^"]+)"/g),
    ].at(-1)?.[1];
    items.push({
      id,
      title: cleanText(title),
      desc: textOf(block, 'hidden-xs'),
      cover: cover ?? null,
      link: href,
      mobileUrl: href,
      category: 'IT之家喜加一',
    });
  }
  return items;
}

export function parseKuaishouHot(html: string): RawNewsItem[] {
  const marker = 'window.__APOLLO_STATE__=';
  const start = html.indexOf(marker);
  if (start < 0) throw new Error('快手页面没有 APOLLO_STATE');
  const slice = html.slice(start + marker.length);
  const endA = slice.indexOf(';(function(');
  const endB = slice.indexOf('</script>');
  const ends = [endA, endB].filter((index) => index >= 0);
  if (ends.length === 0) throw new Error('快手页面没有 APOLLO_STATE 结尾');
  const raw = slice
    .slice(0, Math.min(...ends))
    .trim()
    .replace(/;$/, '');
  const lastBrace = raw.lastIndexOf('}');
  const client = asRecord(
    asRecord(JSON.parse(lastBrace >= 0 ? raw.slice(0, lastBrace + 1) : raw))
      ?.defaultClient
  );
  if (!client) throw new Error('快手页面没有 defaultClient');
  const root =
    asRecord(client['$ROOT_QUERY.visionHotRank({"page":"home"})']) ??
    asRecord(
      client['$ROOT_QUERY.visionHotRank({"page":"home","platform":"web"})']
    );
  const items = root?.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('快手热榜没有条目');
  }
  return items.flatMap((row) => {
    const ref = asString(asRecord(row)?.id);
    const item = ref ? asRecord(client[ref]) : null;
    const title = asString(item?.name);
    const photo = asRecord(item?.photoIds);
    const photos = Array.isArray(photo?.json) ? photo.json : [];
    const videoId = asString(photos[0]);
    if (!item || !title || !videoId) return [];
    const link = `https://www.kuaishou.com/short-video/${videoId}`;
    return [
      {
        id: asString(item.id) || videoId,
        title,
        cover: asString(item.poster),
        link,
        mobileUrl: link,
        category: '快手',
      },
    ];
  });
}

function textOf(block: string, className: string): string | null {
  const match = new RegExp(`class="${className}"[^>]*>([^<]+)`).exec(block);
  const text = match?.[1] ? cleanText(match[1]) : '';
  return text || null;
}

function paragraph(block: string, classToken: string): string | null {
  const match = new RegExp(
    `<p[^>]*class="[^"]*${classToken}[^"]*"[^>]*>([\\s\\S]*?)</p>`
  ).exec(block);
  const text = match?.[1] ? cleanText(match[1]) : '';
  return text || null;
}

function nonempty(items: RawNewsItem[], message: string): RawNewsItem[] {
  if (items.length === 0) throw new Error(message);
  return items;
}
