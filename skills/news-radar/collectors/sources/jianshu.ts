import { fetchText } from '../http';
import { cleanText } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';

const HOME_URL = 'https://www.jianshu.com/';

/** Jianshu homepage notes. Same page as DailyHotApi `jianshu.ts`. */
export function jianshuSource(): NewsSource {
  return { id: 'jianshu', fetch: fetchJianshu };
}

async function fetchJianshu(): Promise<RawNewsItem[]> {
  const html = await fetchText(HOME_URL, {
    headers: { Referer: 'https://www.jianshu.com' },
  });
  const items = parseJianshuHome(html);
  if (items.length === 0) throw new Error('简书首页文章为空');
  return items;
}

export function parseJianshuHome(html: string): RawNewsItem[] {
  const notes = html.match(/<li[^>]*data-note-id="\d+"[\s\S]*?<\/li>/g);
  if (!notes) throw new Error('简书首页没有 note-list');
  return notes.flatMap((note) => {
    const id = /data-note-id="(\d+)"/.exec(note)?.[1];
    const linkMatch =
      /<a class="title"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(note);
    const href = linkMatch?.[1]?.trim() ?? '';
    const title = cleanText(linkMatch?.[2] ?? '');
    if (!id || !title || !href) return [];
    const link = href.startsWith('http')
      ? href
      : `https://www.jianshu.com${href.startsWith('/') ? href : `/${href}`}`;
    const desc = /<p class="abstract">([\s\S]*?)<\/p>/i.exec(note)?.[1];
    const cover = /<img[^>]*src="([^"]+)"/i.exec(note)?.[1];
    return [
      {
        id,
        title,
        desc: cleanText(desc ?? ''),
        cover: absoluteUrl(cover),
        link,
        mobileUrl: link,
        category: '简书',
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
