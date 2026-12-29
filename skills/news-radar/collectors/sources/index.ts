import type { NewsSource, PendingSource } from '../types';
import { coolapkSource } from './coolapk';
import { cto51Source } from './cto51';
import { dailyhotPageSources } from './dailyhot-pages';
import { dailyhotSources } from './dailyhot';
import { doubanSource } from './douban';
import { htmlSources } from './html-pages';
import { jianshuSource } from './jianshu';
import { jsonApiSources } from './json-apis';
import { juejinSource } from './juejin';
import { hackerNewsSources, rssSources } from './rss-feeds';
import { toutiaoSource } from './toutiao';
import { zhihuSource } from './zhihu';

/**
 * easynews news_main.get_news() sources, then DailyHotApi hot lists.
 */
export function newsSources(): NewsSource[] {
  const byId = new Map<string, NewsSource>();
  for (const source of [
    ...rssSources(),
    ...hackerNewsSources(),
    ...jsonApiSources(),
    ...htmlSources(),
    zhihuSource(),
    toutiaoSource(),
    juejinSource(),
    cto51Source(),
    coolapkSource(),
    doubanSource(),
    jianshuSource(),
    ...dailyhotSources(),
    ...dailyhotPageSources(),
  ]) {
    byId.set(source.id, source);
  }
  return SOURCE_ORDER.flatMap((id) => {
    const source = byId.get(id);
    return source ? [source] : [];
  });
}

/**
 * Called by news_main.py, but not fetched here.
 * The block is recorded so the next attempt does not rediscover it.
 */
export const pendingSources: PendingSource[] = [
  {
    source: 'qbitai',
    reason:
      'DailyHotApi 没有量子位路由。https://www.qbitai.com/feed HTTP 403，' +
      'https://www.qbitai.com/ HTTP 403，' +
      'https://www.qbitai.com/wp-json/wp/v2/posts?per_page=10 HTTP 403。',
  },
  {
    source: 'linuxdo',
    reason:
      '浏览器能打开 https://linux.do/top?period=weekly 的周榜。' +
      '服务端请求 https://linux.do/top.rss?period=weekly 得到 HTTP 403，' +
      '正文是 Cloudflare「Just a moment...」，没有免挑战的 JSON。',
  },
  {
    source: 'hostloc',
    reason:
      '浏览器打开 https://hostloc.com/forum.php?mod=guide&view=hot ' +
      '停在 Discuz「休息下，一会见」，并要求登录后才能看列表。' +
      'RSS https://hostloc.com/forum.php?mod=guide&view=hot&rss=1 同样是登录页。',
  },
];

const SOURCE_ORDER = [
  'techradar',
  'techstartups',
  'techcrunch',
  'techspot',
  'nytimes',
  'cnbc',
  'engadget',
  'mashable',
  'searchenginjournal',
  'ycombinator',
  'arxiv',
  'producthunt',
  '36kr',
  'qbitai',
  'arstechnica',
  'a16z',
  'deeplearning',
  'weibo',
  'wuaipojie',
  'acfun',
  'baidu',
  'bilibili',
  'csdn',
  'dgtle',
  'douyin',
  'earthquake',
  'geekpark',
  'guokr',
  'history',
  'hackernews',
  'huxiu',
  'ifanr',
  'ithome',
  'netease',
  // DailyHotApi hot lists. news_main.py does not call these.
  'zhihu',
  'toutiao',
  'juejin',
  'cto51',
  'coolapk',
  'douban',
  'jianshu',
  'hellogithub',
  'genshin',
  'honkai',
  'starrail',
  'miyoushe',
  'hupu',
  'lol',
  'qq-news',
  'sina',
  'sina-news',
  'smzdm',
  'sspai',
  'thepaper',
  'tieba',
  'v2ex',
  'newsmth',
  'weread',
  'yystv',
  'zhihu-daily',
  'weatheralarm',
  'nodeseek',
  'ngabbs',
  'douban-movie',
  'gameres',
  'github',
  'ithome-xijiayi',
  'kuaishou',
];
