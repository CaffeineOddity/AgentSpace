import { createHash } from 'node:crypto';
import { newsDayStamp } from '@/news/day';
import { fetchJson, fetchText } from '../http';
import { parseFeed } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';
import { asNumber, asRecord, asString } from './record';

const JSON_HEADERS = { Accept: 'application/json, text/plain, */*' };

/**
 * DailyHotApi routes that publish a public JSON or RSS document.
 * Each call is the same URL the route uses, not the hosted DailyHot server.
 */
export function dailyhotSources(): NewsSource[] {
  return [
    { id: 'hellogithub', fetch: fetchHellogithub },
    { id: 'genshin', fetch: () => fetchMiyoushe('2', 'ys', '原神') },
    { id: 'honkai', fetch: () => fetchMiyoushe('1', 'bh3', '崩坏3') },
    { id: 'starrail', fetch: () => fetchMiyoushe('6', 'sr', '星穹铁道') },
    { id: 'miyoushe', fetch: () => fetchMiyoushe('8', 'zzz', '米游社') },
    { id: 'hupu', fetch: fetchHupu },
    { id: 'lol', fetch: fetchLol },
    { id: 'qq-news', fetch: fetchQqNews },
    { id: 'sina', fetch: fetchSina },
    { id: 'sina-news', fetch: fetchSinaNews },
    { id: 'smzdm', fetch: fetchSmzdm },
    { id: 'sspai', fetch: fetchSspai },
    { id: 'thepaper', fetch: fetchThepaper },
    { id: 'tieba', fetch: fetchTieba },
    { id: 'v2ex', fetch: fetchV2ex },
    { id: 'newsmth', fetch: fetchNewsmth },
    { id: 'weread', fetch: fetchWeread },
    { id: 'yystv', fetch: fetchYystv },
    { id: 'zhihu-daily', fetch: fetchZhihuDaily },
    { id: 'weatheralarm', fetch: fetchWeather },
    { id: 'nodeseek', fetch: fetchNodeseek },
    { id: 'ngabbs', fetch: fetchNga },
  ];
}

async function fetchHellogithub(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://abroad.hellogithub.com/v1/?sort_by=featured&tid=&page=1',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data'], 'HelloGitHub');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.item_id);
      const title = asString(item?.title);
      if (!item || !id || !title) return [];
      const link = `https://hellogithub.com/repository/${id}`;
      return [
        {
          id,
          title,
          desc: asString(item.summary),
          hot: asNumber(item.clicks_total),
          timestamp: asString(item.updated_at),
          link,
          mobileUrl: link,
          category: 'HelloGitHub',
        },
      ];
    }),
    'HelloGitHub 为空'
  );
}

async function fetchMiyoushe(
  gids: string,
  path: string,
  category: string
): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    `https://bbs-api-static.miyoushe.com/painter/wapi/getNewsList?client_type=4&gids=${gids}&last_id=&page_size=20&type=1`,
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data', 'list'], category);
  return nonempty(
    list.flatMap((row) => {
      const post = asRecord(asRecord(row)?.post);
      const id = asString(post?.post_id);
      const title = asString(post?.subject);
      if (!post || !id || !title) return [];
      const link = `https://www.miyoushe.com/${path}/article/${id}`;
      return [
        {
          id,
          title,
          desc: asString(post.content),
          cover: asString(post.cover),
          timestamp: asNumber(post.created_at),
          link,
          mobileUrl: link,
          category,
        },
      ];
    }),
    `${category}为空`
  );
}

async function fetchHupu(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://m.hupu.com/api/v2/bbs/topicThreads?topicId=1&page=1',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data', 'topicThreads'], '虎扑');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.tid);
      const title = asString(item?.title);
      if (!item || !id || !title) return [];
      const link =
        absolute(asString(item.url), 'https://bbs.hupu.com') ??
        `https://bbs.hupu.com/${id}.html`;
      return [
        {
          id,
          title,
          hot: asNumber(item.replies),
          link,
          mobileUrl: link,
          category: '虎扑',
        },
      ];
    }),
    '虎扑为空'
  );
}

async function fetchLol(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://apps.game.qq.com/cmc/zmMcnTargetContentList?r0=json&page=1&num=30&target=24&source=web_pc',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data', 'result'], '英雄联盟');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.iDocID);
      const title = asString(item?.sTitle);
      if (!item || !id || !title) return [];
      const link = `https://lol.qq.com/news/detail.shtml?docid=${encodeURIComponent(id)}`;
      return [
        {
          id,
          title,
          cover: absolute(asString(item.sIMG), 'https://lol.qq.com'),
          hot: asNumber(item.iTotalPlay),
          timestamp: asString(item.sCreated),
          link,
          mobileUrl: link,
          category: '英雄联盟',
        },
      ];
    }),
    '英雄联盟为空'
  );
}

async function fetchQqNews(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=50',
    { headers: JSON_HEADERS }
  );
  const idlist = arrayAt(payload, ['idlist'], '腾讯新闻');
  const news = asRecord(idlist[0])?.newslist;
  if (!Array.isArray(news)) throw new Error('腾讯新闻没有 newslist');
  return nonempty(
    news.slice(1).flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.id);
      const title = asString(item?.title);
      if (!item || !id || !title) return [];
      const link = `https://new.qq.com/rain/a/${id}`;
      return [
        {
          id,
          title,
          desc: asString(item.abstract),
          cover: asString(item.miniProShareImage),
          hot: asNumber(asRecord(item.hotEvent)?.hotScore),
          timestamp: asNumber(item.timestamp),
          link,
          mobileUrl: `https://view.inews.qq.com/k/${id}`,
          category: '腾讯新闻',
        },
      ];
    }),
    '腾讯新闻为空'
  );
}

async function fetchSina(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://newsapp.sina.cn/api/hotlist?newsId=HB-1-snhs%2Ftop_news_list-all',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data', 'hotList'], '新浪热榜');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const base = asRecord(asRecord(item?.base)?.base);
      const info = asRecord(item?.info);
      const id = asString(base?.uniqueId);
      const title = asString(info?.title);
      const link = asString(base?.url);
      if (!id || !title || !link) return [];
      return [
        {
          id,
          title,
          hot: chineseHot(asString(info?.hotValue)),
          link,
          mobileUrl: link,
          category: '新浪热榜',
        },
      ];
    }),
    '新浪热榜为空'
  );
}

async function fetchSinaNews(): Promise<RawNewsItem[]> {
  const day = newsDayStamp();
  const url =
    'https://top.news.sina.com.cn/ws/GetTopDataList.php' +
    `?top_type=day&top_cat=www_www_all_suda_suda&top_time=${day}&top_show_num=50`;
  const text = await fetchText(url);
  const payload = parseSinaJsonp(text);
  const list = arrayAt(payload, ['data'], '新浪新闻');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.id);
      const title = asString(item?.title);
      const link = asString(item?.url);
      if (!item || !id || !title || !link) return [];
      const clock = [asString(item.create_date), asString(item.create_time)]
        .filter(Boolean)
        .join(' ');
      return [
        {
          id,
          title,
          hot: asNumber(String(item.top_num ?? '').replace(/,/g, '')),
          timestamp: clock || null,
          link,
          mobileUrl: link,
          category: '新浪新闻',
        },
      ];
    }),
    '新浪新闻为空'
  );
}

async function fetchSmzdm(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://post.smzdm.com/rank/json_more/?unit=1',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data'], '什么值得买');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.article_id);
      const title = asString(item?.title);
      const link = asString(item?.jump_link);
      if (!item || !id || !title || !link) return [];
      return [
        {
          id,
          title,
          desc: asString(item.content),
          cover: asString(item.pic_url),
          hot: asNumber(item.collection_count),
          timestamp: asString(item.time_sort),
          link,
          mobileUrl: link,
          category: '什么值得买',
        },
      ];
    }),
    '什么值得买为空'
  );
}

async function fetchSspai(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    `https://sspai.com/api/v1/article/tag/page/get?limit=40&tag=${encodeURIComponent('热门文章')}`,
    { headers: { ...JSON_HEADERS, Referer: 'https://sspai.com/' } }
  );
  const list = arrayAt(payload, ['data'], '少数派');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.id);
      const title = asString(item?.title);
      if (!item || !id || !title) return [];
      const link = `https://sspai.com/post/${id}`;
      return [
        {
          id,
          title,
          desc: asString(item.summary),
          cover: sspaiCover(asString(item.banner)),
          hot: asNumber(item.like_count),
          timestamp: asNumber(item.released_time),
          link,
          mobileUrl: link,
          category: '少数派',
        },
      ];
    }),
    '少数派为空'
  );
}

async function fetchThepaper(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar',
    {
      headers: { ...JSON_HEADERS, Referer: 'https://www.thepaper.cn/' },
      timeoutMs: 20_000,
    }
  );
  const list = arrayAt(payload, ['data', 'hotNews'], '澎湃新闻');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.contId);
      const title = asString(item?.name);
      if (!item || !id || !title) return [];
      const link = `https://www.thepaper.cn/newsDetail_forward_${id}`;
      return [
        {
          id,
          title,
          cover: asString(item.pic),
          hot: asNumber(item.praiseTimes),
          timestamp: asNumber(item.pubTimeLong),
          link,
          mobileUrl: `https://m.thepaper.cn/newsDetail_forward_${id}`,
          category: '澎湃新闻',
        },
      ];
    }),
    '澎湃新闻为空'
  );
}

async function fetchTieba(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://tieba.baidu.com/hottopic/browse/topicList',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data', 'bang_topic', 'topic_list'], '贴吧');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.topic_id);
      const title = asString(item?.topic_name);
      const link = absolute(
        asString(item?.topic_url),
        'https://tieba.baidu.com'
      );
      if (!item || !id || !title || !link) return [];
      return [
        {
          id,
          title,
          desc: asString(item.topic_desc),
          cover: asString(item.topic_pic),
          hot: asNumber(item.discuss_num),
          timestamp: asString(item.create_time),
          link,
          mobileUrl: link,
          category: '百度贴吧',
        },
      ];
    }),
    '贴吧为空'
  );
}

async function fetchV2ex(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://www.v2ex.com/api/topics/hot.json',
    { headers: JSON_HEADERS }
  );
  if (!Array.isArray(payload)) throw new Error('V2EX 响应不是数组');
  return nonempty(
    payload.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.id);
      const title = asString(item?.title);
      const link = asString(item?.url);
      if (!item || !id || !title || !link) return [];
      return [
        {
          id,
          title,
          desc: asString(item.content),
          hot: asNumber(item.replies),
          link,
          mobileUrl: link,
          category: 'V2EX',
        },
      ];
    }),
    'V2EX 为空'
  );
}

async function fetchNewsmth(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://wap.newsmth.net/wap/api/hot/global',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data', 'topics'], '水木社区');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const post = asRecord(item?.article);
      const id = asString(item?.firstArticleId);
      const title = asString(post?.subject);
      const topicId = asString(post?.topicId);
      if (!post || !id || !title || !topicId) return [];
      const board = asString(asRecord(item?.board)?.title) ?? '';
      const link =
        `https://wap.newsmth.net/article/${topicId}` +
        `?title=${encodeURIComponent(board)}&from=home`;
      return [
        {
          id,
          title,
          desc: asString(post.body),
          timestamp: asNumber(post.postTime),
          link,
          mobileUrl: link,
          category: '水木社区',
        },
      ];
    }),
    '水木社区为空'
  );
}

async function fetchWeread(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://weread.qq.com/web/bookListInCategory/rising?rank=1',
    {
      headers: {
        ...JSON_HEADERS,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 Edg/114.0.1823.67',
      },
    }
  );
  const list = arrayAt(payload, ['books'], '微信读书');
  return nonempty(
    list.flatMap((row) => {
      const info = asRecord(asRecord(row)?.bookInfo);
      const id = asString(info?.bookId);
      const title = asString(info?.title);
      const slug = id ? wereadSlug(id) : null;
      if (!info || !id || !title || !slug) return [];
      const link = `https://weread.qq.com/web/bookDetail/${slug}`;
      const cover = asString(info.cover)?.replace('s_', 't9_') ?? null;
      return [
        {
          id,
          title,
          desc: asString(info.intro),
          cover,
          hot: asNumber(asRecord(row)?.readingCount),
          link,
          mobileUrl: link,
          category: '微信读书',
        },
      ];
    }),
    '微信读书为空'
  );
}

async function fetchYystv(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://www.yystv.cn/home/get_home_docs_by_page',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data'], '游研社');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.id);
      const title = asString(item?.title);
      if (!item || !id || !title) return [];
      const link = `https://www.yystv.cn/p/${id}`;
      return [
        {
          id,
          title,
          cover: asString(item.cover),
          timestamp: asString(item.createtime),
          link,
          mobileUrl: link,
          category: '游研社',
        },
      ];
    }),
    '游研社为空'
  );
}

async function fetchZhihuDaily(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://daily.zhihu.com/api/4/news/latest',
    {
      headers: {
        ...JSON_HEADERS,
        Referer: 'https://daily.zhihu.com/api/4/news/latest',
      },
    }
  );
  const stories = asRecord(payload)?.stories;
  if (!Array.isArray(stories)) throw new Error('知乎日报没有 stories');
  return nonempty(
    stories.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.id);
      const title = asString(item?.title);
      const link = asString(item?.url);
      if (item?.type !== 0 || !id || !title || !link) return [];
      const images = Array.isArray(item.images) ? item.images : [];
      return [
        {
          id,
          title,
          desc: asString(item.hint),
          cover: asString(images[0]),
          link,
          mobileUrl: link,
          category: '知乎日报',
        },
      ];
    }),
    '知乎日报为空'
  );
}

async function fetchWeather(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://www.nmc.cn/rest/findAlarm?pageNo=1&pageSize=20&signaltype=&signallevel=&province=',
    { headers: JSON_HEADERS }
  );
  const list = arrayAt(payload, ['data', 'page', 'list'], '气象预警');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.alertid);
      const title = asString(item?.title);
      const link = absolute(asString(item?.url), 'https://www.nmc.cn');
      if (!item || !id || !title || !link) return [];
      return [
        {
          id,
          title,
          desc: asString(item.issuetime),
          timestamp: asString(item.issuetime),
          link,
          mobileUrl: link,
          category: '气象预警',
        },
      ];
    }),
    '气象预警为空'
  );
}

async function fetchNodeseek(): Promise<RawNewsItem[]> {
  const xml = await fetchText('https://rss.nodeseek.com/');
  const items = parseFeed(xml, { limit: 20 });
  return nonempty(
    items.map((item) => ({
      id: item.id,
      title: item.title,
      link: item.link,
      mobileUrl: item.link,
      timestamp: item.publishedAt
        ? Math.floor(item.publishedAt.getTime() / 1000)
        : null,
      category: 'NodeSeek',
    })),
    'NodeSeek 为空'
  );
}

async function fetchNga(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://ngabbs.com/nuke.php?__lib=load_topic&__act=load_topic_reply_ladder2&opt=1&all=1',
    {
      method: 'POST',
      body: '__output=14',
      headers: {
        ...JSON_HEADERS,
        Referer: 'https://ngabbs.com/',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'NGA_skull/7.3.1(iPhone13,2;iOS 17.2.1)',
        'X-User-Agent': 'NGA_skull/7.3.1(iPhone13,2;iOS 17.2.1)',
      },
    }
  );
  const result = asRecord(payload)?.result;
  const list = Array.isArray(result) ? result[0] : null;
  if (!Array.isArray(list)) throw new Error('NGA 没有 result');
  return nonempty(
    list.flatMap((row) => {
      const item = asRecord(row);
      const id = asString(item?.tid);
      const title = asString(item?.subject);
      const path = asString(item?.tpcurl);
      if (!item || !id || !title || !path) return [];
      const link = absolute(path, 'https://bbs.nga.cn') ?? '';
      if (!link) return [];
      return [
        {
          id,
          title,
          hot: asNumber(item.replies),
          timestamp: asString(item.postdate),
          link,
          mobileUrl: link,
          category: 'NGA',
        },
      ];
    }),
    'NGA 为空'
  );
}

export function parseSinaJsonp(text: string): unknown {
  const prefix = 'var data = ';
  const trimmed = text.trim();
  if (!trimmed.startsWith(prefix) || !trimmed.endsWith(';')) {
    throw new Error('新浪新闻不是预期的 JSONP');
  }
  return JSON.parse(trimmed.slice(prefix.length, -1));
}

function arrayAt(payload: unknown, path: string[], label: string): unknown[] {
  let current: unknown = payload;
  for (const key of path) current = asRecord(current)?.[key];
  if (!Array.isArray(current))
    throw new Error(`${label}没有 ${path.join('.')}`);
  return current;
}

function nonempty(items: RawNewsItem[], message: string): RawNewsItem[] {
  if (items.length === 0) throw new Error(message);
  return items;
}

function absolute(value: string | null, origin: string): string | null {
  if (!value) return null;
  if (value.startsWith('https://') || value.startsWith('http://')) return value;
  if (value.startsWith('//')) return `https:${value}`;
  if (value.startsWith('/')) return `${origin}${value}`;
  return `${origin}/${value}`;
}

function sspaiCover(banner: string | null): string | null {
  if (!banner) return null;
  if (banner.startsWith('http://') || banner.startsWith('https://')) {
    return banner;
  }
  return `https://cdn.sspai.com/${banner.replace(/^\//, '')}`;
}

function chineseHot(value: string | null): number | null {
  if (!value) return null;
  const number = Number.parseFloat(value.replace(/,/g, ''));
  if (!Number.isFinite(number)) return null;
  if (value.includes('亿')) return Math.round(number * 100_000_000);
  if (value.includes('万')) return Math.round(number * 10_000);
  return Math.round(number);
}

/** Same book-detail slug DailyHotApi builds for weread.qq.com. */
function wereadSlug(bookId: string): string | null {
  const hash = createHash('md5').update(bookId).digest('hex');
  let prefix = hash.slice(0, 3);
  let parts: string[];
  if (/^\d*$/.test(bookId)) {
    parts = [];
    for (let index = 0; index < bookId.length; index += 9) {
      parts.push(
        Number.parseInt(bookId.slice(index, index + 9), 10).toString(16)
      );
    }
    prefix += '3';
  } else {
    parts = [
      [...bookId].map((char) => char.charCodeAt(0).toString(16)).join(''),
    ];
    prefix += '4';
  }
  prefix += `2${hash.slice(-2)}`;
  parts.forEach((part, index) => {
    const length = part.length.toString(16).padStart(2, '0');
    prefix += length + part;
    if (index < parts.length - 1) prefix += 'g';
  });
  if (prefix.length < 20) prefix += hash.slice(0, 20 - prefix.length);
  prefix += createHash('md5').update(prefix).digest('hex').slice(0, 3);
  return prefix;
}
