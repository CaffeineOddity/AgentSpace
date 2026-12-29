import { fetchText } from '../http';
import { cleanText } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';

const EXPLORE_URL = 'https://www.douban.com/group/explore';

/** Douban group explore. Same page as DailyHotApi `douban-group.ts`. */
export function doubanSource(): NewsSource {
  return { id: 'douban', fetch: fetchDouban };
}

async function fetchDouban(): Promise<RawNewsItem[]> {
  const html = await fetchText(EXPLORE_URL);
  const items = parseDoubanGroup(html);
  if (items.length === 0) throw new Error('豆瓣讨论精选为空');
  return items;
}

export function parseDoubanGroup(html: string): RawNewsItem[] {
  const chunks = html.split('class="channel-item"').slice(1);
  if (chunks.length === 0) throw new Error('豆瓣讨论没有 channel-item');
  return chunks.flatMap((chunk) => {
    const linkMatch = /<h3>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(
      chunk
    );
    const link = linkMatch?.[1]?.trim();
    const title = cleanText(linkMatch?.[2] ?? '');
    const id = /topic\/(\d+)/.exec(link ?? '')?.[1];
    if (!link || !title || !id) return [];
    const desc = /<div class="block">\s*<p>([\s\S]*?)<\/(?:p|div)>/i.exec(
      chunk
    )?.[1];
    const cover = /<img[^>]*src="([^"]+)"/i.exec(chunk)?.[1];
    const likes = /(\d+)\s*<br>\s*喜欢/.exec(chunk)?.[1];
    return [
      {
        id,
        title,
        desc: cleanText(desc ?? ''),
        cover: absoluteUrl(cover),
        hot: likes ? Number(likes) : null,
        link,
        mobileUrl: `https://m.douban.com/group/topic/${id}/`,
        category: '豆瓣讨论',
      },
    ];
  });
}

function absoluteUrl(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  return trimmed || null;
}
