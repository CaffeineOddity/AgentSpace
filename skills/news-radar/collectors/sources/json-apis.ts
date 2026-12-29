import { fetchJson } from '../http';
import { cleanText } from '../rss';
import type { NewsSource, RawNewsItem } from '../types';

const JSON_HEADERS = {
  Accept: 'application/json, text/plain, */*',
};

export function jsonApiSources(): NewsSource[] {
  return [
    { id: 'guokr', fetch: fetchGuokr },
    { id: 'geekpark', fetch: fetchGeekpark },
    { id: 'ifanr', fetch: fetchIfanr },
    { id: 'netease', fetch: fetchNetease },
    { id: 'acfun', fetch: fetchAcfun },
    { id: 'csdn', fetch: fetchCsdn },
    { id: 'dgtle', fetch: fetchDgtle },
    { id: '36kr', fetch: fetch36kr },
    { id: 'bilibili', fetch: fetchBilibili },
    { id: 'history', fetch: fetchHistory },
    { id: 'weibo', fetch: fetchWeibo },
    { id: 'douyin', fetch: fetchDouyin },
  ];
}

async function fetchGuokr(): Promise<RawNewsItem[]> {
  const rows = await fetchJson<unknown>(
    'https://www.guokr.com/beta/proxy/science_api/articles?limit=30',
    { headers: JSON_HEADERS }
  );
  if (!Array.isArray(rows)) throw new Error('果壳响应不是数组');
  return rows.flatMap((row) => {
    const item = asRecord(row);
    const id = item?.id;
    if (id == null) return [];
    return [
      {
        id,
        title: asString(item.title),
        link: `https://www.guokr.com/article/${id}`,
        mobileUrl: `https://m.guokr.com/article/${id}`,
        timestamp: asString(item.date_modified),
        category: '科学',
      },
    ];
  });
}

async function fetchGeekpark(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://mainssl.geekpark.net/api/v2',
    { headers: JSON_HEADERS }
  );
  const posts = asRecord(payload)?.homepage_posts;
  if (!Array.isArray(posts)) throw new Error('极客公园没有 homepage_posts');
  return posts.flatMap((row) => {
    const post = asRecord(asRecord(row)?.post);
    const id = post?.id;
    if (!post || id == null || !asString(post.title)) return [];
    const link = `https://www.geekpark.net/news/${id}`;
    return [
      {
        id,
        title: asString(post.title),
        link,
        mobileUrl: link,
        hot: asNumber(post.views),
        timestamp: asNumber(post.published_timestamp),
      },
    ];
  });
}

async function fetchIfanr(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://sso.ifanr.com/api/v5/wp/buzz/?limit=20&offset=0',
    { headers: JSON_HEADERS }
  );
  const objects = asRecord(payload)?.objects;
  if (!Array.isArray(objects)) throw new Error('爱范儿没有 objects');
  return objects.flatMap((row) => {
    const item = asRecord(row);
    if (!item) return [];
    const id = item.id ?? item.post_id;
    const link =
      asString(item.buzz_original_url) ||
      (item.post_id != null ? `https://www.ifanr.com/${item.post_id}` : null);
    if (id == null || !link) return [];
    const likes = asNumber(item.like_count) ?? 0;
    const comments = asNumber(item.comment_count) ?? 0;
    return [
      {
        id,
        title: asString(item.post_title),
        link,
        mobileUrl: link,
        hot: likes + comments,
        timestamp: (item.created_at as number | string | null) ?? null,
        category: '科技资讯',
      },
    ];
  });
}

async function fetchNetease(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://m.163.com/fe/api/hot/news/flow',
    {
      headers: {
        ...JSON_HEADERS,
        Referer: 'https://m.163.com/',
        'User-Agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 14_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/14.0 Mobile/15E148 Safari/604.1',
      },
    }
  );
  const body = asRecord(payload);
  if (body?.code !== 200) {
    throw new Error(`网易返回 ${String(body?.code ?? '未知')}`);
  }
  const list = asRecord(body.data)?.list;
  if (!Array.isArray(list)) throw new Error('网易没有 list');
  return list.flatMap((row) => {
    const item = asRecord(row);
    const docid = asString(item?.docid);
    if (!item || !docid) return [];
    return [
      {
        id: docid,
        title: asString(item.title),
        link: `https://www.163.com/dy/article/${docid}.html`,
        mobileUrl: `https://m.163.com/dy/article/${docid}.html`,
        timestamp: asString(item.ptime),
      },
    ];
  });
}

async function fetchAcfun(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://www.acfun.cn/rest/pc-direct/rank/channel?channelId=70&rankLimit=30&rankPeriod=DAY',
    {
      headers: {
        ...JSON_HEADERS,
        Referer: 'https://www.acfun.cn/rank/list/?cid=-1&pcid=70&range=DAY',
      },
    }
  );
  const rankList = asRecord(payload)?.rankList;
  if (!Array.isArray(rankList)) throw new Error('AcFun 没有 rankList');
  return rankList.flatMap((row) => {
    const item = asRecord(row);
    const id = item?.dougaId;
    if (!item || id == null) return [];
    return [
      {
        id,
        title: asString(item.contentTitle),
        link: `https://www.acfun.cn/v/ac${id}`,
        mobileUrl: `https://m.acfun.cn/v/?ac=${id}`,
        hot: asNumber(item.likeCount),
        timestamp: asNumber(item.contributeTime),
        category: '科技',
      },
    ];
  });
}

async function fetchCsdn(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://blog.csdn.net/phoenix/web/blog/hot-rank?page=0&pageSize=25',
    {
      headers: { ...JSON_HEADERS, Referer: 'https://blog.csdn.net/' },
    }
  );
  const body = asRecord(payload);
  if (body?.code !== 200) {
    throw new Error(`CSDN 返回 ${String(body?.code ?? '未知')}`);
  }
  const articles = Array.isArray(body.data) ? body.data : [];
  return articles.flatMap((row) => {
    const item = asRecord(row);
    const link = asString(item?.articleDetailUrl);
    if (!item || !link) return [];
    return [
      {
        id: item.productId ?? link,
        title: asString(item.articleTitle),
        link,
        hot: asNumber(item.hotRankScore),
        category: 'tech',
      },
    ];
  });
}

async function fetchDgtle(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://opser.api.dgtle.com/v2/news/index',
    { headers: { ...JSON_HEADERS, Referer: 'https://www.dgtle.com/' } }
  );
  const items = asRecord(payload)?.items;
  if (!Array.isArray(items)) throw new Error('数字尾巴没有 items');
  return items.flatMap((row) => {
    const item = asRecord(row);
    const id = item?.id;
    const type = item?.type;
    if (!item || id == null || type == null) return [];
    return [
      {
        id,
        title: asString(item.title) || cleanText(asString(item.content) ?? ''),
        link: `https://www.dgtle.com/news-${id}-${type}.html`,
        mobileUrl: `https://m.dgtle.com/news-details/${id}`,
        hot: asNumber(item.membernum),
        timestamp: asNumber(item.created_at),
        category: asString(item.cate_name),
      },
    ];
  });
}

async function fetch36kr(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://gateway.36kr.com/api/mis/nav/home/nav/rank/hot',
    {
      method: 'POST',
      headers: { ...JSON_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partner_id: 'wap',
        param: { siteId: 1, platformId: 2 },
      }),
    }
  );
  const list = asRecord(asRecord(payload)?.data)?.hotRankList;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('36氪热榜为空');
  }
  return list.flatMap((row) => {
    const item = asRecord(row);
    const material = asRecord(item?.templateMaterial);
    const id = item?.itemId ?? material?.itemId;
    const title = asString(material?.widgetTitle);
    if (id == null || !title) return [];
    const link = `https://36kr.com/p/${id}`;
    return [
      {
        id,
        title,
        link,
        mobileUrl: link,
        hot: asNumber(material?.statRead),
        timestamp:
          asNumber(material?.publishTime) ?? asNumber(item?.publishTime),
        category: '36氪',
      },
    ];
  });
}

async function fetchBilibili(): Promise<RawNewsItem[]> {
  const headers = {
    ...JSON_HEADERS,
    Referer: 'https://www.bilibili.com/ranking/all',
  };
  const popular = await fetchJson<unknown>(
    'https://api.bilibili.com/x/web-interface/popular?ps=20&pn=1',
    { headers }
  ).catch(() => null);
  const fromPopular = bilibiliList(popular);
  if (fromPopular.length > 0) return fromPopular;
  const ranking = await fetchJson<unknown>(
    'https://api.bilibili.com/x/web-interface/ranking?rid=0&type=all',
    { headers }
  );
  const fromRanking = bilibiliList(ranking);
  if (fromRanking.length === 0) throw new Error('B站热门为空');
  return fromRanking;
}

function bilibiliList(payload: unknown): RawNewsItem[] {
  const data = asRecord(asRecord(payload)?.data);
  const list = data?.list;
  if (!Array.isArray(list)) return [];
  return list.flatMap((row) => {
    const item = asRecord(row);
    const bvid = asString(item?.bvid);
    if (!item || !bvid) return [];
    const stat = asRecord(item.stat);
    return [
      {
        id: bvid,
        title: asString(item.title),
        link: `https://www.bilibili.com/video/${bvid}`,
        mobileUrl: `https://m.bilibili.com/video/${bvid}`,
        hot: asNumber(stat?.view) ?? asNumber(item.video_review),
        timestamp: asNumber(item.pubdate),
        category: '全站热门',
      },
    ];
  });
}

async function fetchHistory(): Promise<RawNewsItem[]> {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const payload = await fetchJson<unknown>(
    `https://baike.baidu.com/cms/home/eventsOnHistory/${month}.json`,
    { headers: { ...JSON_HEADERS, Referer: 'https://baike.baidu.com/' } }
  );
  const monthNode = asRecord(asRecord(payload)?.[month]);
  const events = monthNode?.[`${month}${day}`];
  if (!Array.isArray(events)) throw new Error('历史上的今天没有这一天');
  return events.flatMap((row) => {
    const item = asRecord(row);
    const title = cleanText(asString(item?.title) ?? '');
    if (!item || !title) return [];
    const year = asString(item.year) ?? '';
    const link = asString(item.link) || 'https://baike.baidu.com/calendar/';
    return [
      {
        id: `${year}:${title}`,
        title: year ? `${year}年 ${title}` : title,
        link,
        mobileUrl: link,
        category: '历史事件',
      },
    ];
  });
}

async function fetchWeibo(): Promise<RawNewsItem[]> {
  const payload = await fetchJson<unknown>(
    'https://weibo.com/ajax/side/hotSearch',
    {
      headers: { ...JSON_HEADERS, Referer: 'https://weibo.com/' },
      timeoutMs: 20_000,
    }
  );
  const items = parseWeiboHot(payload);
  if (items.length === 0) throw new Error('微博热搜为空');
  return items;
}

/** Weibo hot list from `weibo.com/ajax/side/hotSearch`, same call as DailyHotApi. */
export function parseWeiboHot(payload: unknown): RawNewsItem[] {
  const realtime = asRecord(asRecord(payload)?.data)?.realtime;
  if (!Array.isArray(realtime)) throw new Error('微博热搜没有 realtime');
  return realtime.flatMap((row, index) => {
    const item = asRecord(row);
    const title = asString(item?.word) || asString(item?.word_scheme);
    if (!item || !title) return [];
    const link = `https://s.weibo.com/weibo?q=${encodeURIComponent(title)}`;
    return [
      {
        id:
          asString(item.mid) || asString(item.word_scheme) || `weibo-${index}`,
        title,
        desc: asString(item.word_scheme),
        link,
        mobileUrl: link,
        timestamp: asNumber(item.onboard_time),
        category: '微博热搜',
      },
    ];
  });
}

async function fetchDouyin(): Promise<RawNewsItem[]> {
  const csrf = await fetchDouyinCsrf();
  const payload = await fetchJson<unknown>(
    'https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1',
    {
      headers: {
        ...JSON_HEADERS,
        Referer: 'https://www.douyin.com/',
        ...(csrf ? { Cookie: `passport_csrf_token=${csrf}` } : {}),
      },
    }
  );
  const items = parseDouyinHot(payload);
  if (items.length === 0) throw new Error('抖音热榜为空');
  return items;
}

/** Anonymous csrf, then the hot-search list. Same two calls as DailyHotApi. */
async function fetchDouyinCsrf(): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(
      'https://www.douyin.com/passport/general/login_guiding_strategy/?aid=6383',
      { signal: controller.signal, redirect: 'follow', cache: 'no-store' }
    );
    const header = response.headers;
    const cookies =
      typeof header.getSetCookie === 'function'
        ? header.getSetCookie().join('; ')
        : (header.get('set-cookie') ?? '');
    return /passport_csrf_token=([^;]+)/.exec(cookies)?.[1] ?? null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('[news] douyin csrf', message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function parseDouyinHot(payload: unknown): RawNewsItem[] {
  const list = asRecord(asRecord(payload)?.data)?.word_list;
  if (!Array.isArray(list)) throw new Error('抖音热榜没有 word_list');
  return list.flatMap((row) => {
    const item = asRecord(row);
    const id = asString(item?.sentence_id);
    const title = asString(item?.word);
    if (!item || !id || !title) return [];
    const link = `https://www.douyin.com/hot/${id}`;
    return [
      {
        id,
        title,
        link,
        mobileUrl: link,
        hot: asNumber(item.hot_value),
        timestamp: asString(item.event_time) ?? asNumber(item.event_time),
        category: '抖音热点',
      },
    ];
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
