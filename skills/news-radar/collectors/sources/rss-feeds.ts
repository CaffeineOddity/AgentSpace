import { fetchText, mapPool } from '../http';
import { parseFeed } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';

type RssSpec = {
  id: string;
  urls: string[];
  headers?: Record<string, string>;
  linkHint?: string;
  category?: string;
};

/**
 * Same outlets as news_main.py. Public RSS/Atom is used where the HTML
 * page is client-rendered or changes markup often; the source id stays
 * the one news_main.py records.
 */
const FEEDS: RssSpec[] = [
  { id: 'techradar', urls: ['https://www.techradar.com/rss'] },
  { id: 'techstartups', urls: ['https://techstartups.com/feed/'] },
  { id: 'techcrunch', urls: ['https://techcrunch.com/feed/'] },
  { id: 'techspot', urls: ['https://www.techspot.com/backend.xml'] },
  {
    id: 'nytimes',
    urls: ['https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml'],
    category: 'Technology',
  },
  {
    id: 'cnbc',
    urls: [
      'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910',
    ],
    category: 'Technology',
  },
  { id: 'engadget', urls: ['https://www.engadget.com/rss.xml'] },
  { id: 'mashable', urls: ['https://mashable.com/feed'] },
  {
    id: 'searchenginjournal',
    urls: ['https://www.searchenginejournal.com/feed/'],
  },
  {
    id: 'arxiv',
    urls: [
      'https://export.arxiv.org/api/query?search_query=cat:cs.*&sortBy=submittedDate&sortOrder=descending&start=0&max_results=20',
    ],
    linkHint: 'pdf',
    category: 'cs',
  },
  { id: 'producthunt', urls: ['https://www.producthunt.com/feed'] },
  {
    id: 'arstechnica',
    urls: [
      'https://feeds.arstechnica.com/arstechnica/technology-lab',
      'https://feeds.arstechnica.com/arstechnica/features',
    ],
  },
  { id: 'huxiu', urls: ['https://rss.huxiu.com/'] },
  {
    id: 'wuaipojie',
    urls: ['https://www.52pojie.cn/forum.php?mod=guide&view=new&rss=1'],
    headers: {
      Accept: 'application/rss+xml, application/xml, text/xml',
      'User-Agent':
        'Mozilla/5.0 (Linux; Android 6.0; Nexus 5 Build/MRA58N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
    },
  },
  { id: 'ithome', urls: ['https://www.ithome.com/rss/'] },
];

export function rssSources(): NewsSource[] {
  return FEEDS.map((spec) => ({
    id: spec.id,
    fetch: () => fetchFeed(spec),
  }));
}

async function fetchFeed(spec: RssSpec): Promise<RawNewsItem[]> {
  const errors: string[] = [];
  const items: RawNewsItem[] = [];
  for (const url of spec.urls) {
    try {
      const xml = await fetchText(url, { headers: spec.headers });
      const parsed = parseFeed(xml, {
        limit: 20,
        linkHint: spec.linkHint,
      });
      if (parsed.length === 0) {
        errors.push(`没有解析到条目 ${url}`);
        continue;
      }
      for (const entry of parsed) {
        items.push({
          id: entry.id,
          title: entry.title,
          link: entry.link,
          timestamp: entry.publishedAt
            ? Math.floor(entry.publishedAt.getTime() / 1000)
            : null,
          category: entry.category ?? spec.category ?? null,
        });
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (items.length === 0) {
    throw new Error(errors.join('; ') || '没有解析到条目');
  }
  return items;
}

/** Hacker News frontpage and /newest, via the public Firebase API. */
export function hackerNewsSources(): NewsSource[] {
  return [
    {
      id: 'hackernews',
      fetch: () => fetchHackerNews('topstories', 'Tech News'),
    },
    {
      id: 'ycombinator',
      fetch: () => fetchHackerNews('newstories', null),
    },
  ];
}

type HnItem = {
  id?: number;
  title?: string;
  url?: string;
  score?: number;
  time?: number;
};

async function fetchHackerNews(
  list: 'topstories' | 'newstories',
  category: string | null
): Promise<RawNewsItem[]> {
  const ids = await fetchText(
    `https://hacker-news.firebaseio.com/v0/${list}.json`
  ).then((text) => JSON.parse(text) as number[]);
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new Error('Hacker News 列表为空');
  }
  const rows = await mapPool(ids.slice(0, 15), 5, async (id) => {
    try {
      const item = JSON.parse(
        await fetchText(`https://hacker-news.firebaseio.com/v0/item/${id}.json`)
      ) as HnItem;
      if (!item?.title) return null;
      const link =
        item.url || `https://news.ycombinator.com/item?id=${item.id ?? id}`;
      return {
        id: String(item.id ?? id),
        title: item.title,
        link,
        mobileUrl: link,
        hot: typeof item.score === 'number' ? item.score : null,
        timestamp: typeof item.time === 'number' ? item.time : null,
        category,
      } satisfies RawNewsItem;
    } catch {
      return null;
    }
  });
  return rows.filter((row): row is RawNewsItem => row != null);
}
