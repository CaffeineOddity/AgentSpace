import { regionOf } from '@/news/regions';
import { describe, expect, test } from 'vitest';
import { collectSources } from './collect';
import { newsSources } from './sources';
import { normalizeItem, normalizeItems } from './normalize';
import { parseFeed } from './rss';
import { parseCoolapkHot } from './sources/coolapk';
import { parseCto51Recommend, signCto51 } from './sources/cto51';
import { parseSinaJsonp } from './sources/dailyhot';
import {
  parseDoubanChart,
  parseGameresHome,
  parseGithubTrending,
} from './sources/dailyhot-pages';
import { parseDoubanGroup } from './sources/douban';
import {
  parseA16z,
  parseBaiduHot,
  parseDeepLearning,
  parseEarthquakePage,
} from './sources/html-pages';
import { parseJianshuHome } from './sources/jianshu';
import { parseJuejinHot } from './sources/juejin';
import { parseDouyinHot, parseWeiboHot } from './sources/json-apis';
import { parseToutiaoHot } from './sources/toutiao';
import { parseZhihuHot } from './sources/zhihu';

describe('news feed parser', () => {
  test('reads RSS items and atom pdf links', () => {
    const rss = `<?xml version="1.0"?>
      <rss><channel>
        <item>
          <title><![CDATA[Hello &amp; world]]></title>
          <link>https://example.com/a</link>
          <guid>id-a</guid>
          <pubDate>Wed, 21 Oct 2026 10:00:00 GMT</pubDate>
          <category>Tech</category>
        </item>
      </channel></rss>`;
    const atom = `<?xml version="1.0"?>
      <feed>
        <entry>
          <id>http://arxiv.org/abs/2401.1</id>
          <title>Paper</title>
          <link href="http://arxiv.org/abs/2401.1" rel="alternate"/>
          <link title="pdf" href="https://arxiv.org/pdf/2401.1" rel="related" type="application/pdf"/>
          <published>2026-10-21T00:00:00Z</published>
          <category term="cs.AI"/>
        </entry>
      </feed>`;

    const rssItems = parseFeed(rss);
    expect(rssItems).toHaveLength(1);
    expect(rssItems[0]?.title).toBe('Hello & world');
    expect(rssItems[0]?.id).toBe('id-a');
    expect(rssItems[0]?.category).toBe('Tech');

    const atomItems = parseFeed(atom, { linkHint: 'pdf' });
    expect(atomItems[0]?.link).toBe('https://arxiv.org/pdf/2401.1');
    expect(atomItems[0]?.category).toBe('cs.AI');
  });
});

describe('news normalize', () => {
  test('drops unsafe links and dedupes by external id', () => {
    expect(
      normalizeItem({
        id: '1',
        title: 'nope',
        link: 'javascript:alert(1)',
      })
    ).toBeNull();

    const items = normalizeItems([
      {
        id: '1',
        title: 'First',
        link: 'https://example.com/1',
        hot: '12',
        timestamp: 1_700_000_000,
      },
      {
        id: '1',
        title: 'Duplicate',
        link: 'https://example.com/2',
      },
      {
        title: 'Second',
        link: 'https://example.com/2',
        timestamp: 1_700_000_000_000,
      },
    ]);
    expect(items.map((item) => item.externalId)).toEqual([
      '1',
      'https://example.com/2',
    ]);
    expect(items[0]?.hot).toBe(12);
    expect(items[1]?.publishedAt?.getTime()).toBe(1_700_000_000_000);
  });
});

describe('news hot-list parsers', () => {
  test('reads weibo realtime and douyin word_list', () => {
    const weibo = parseWeiboHot({
      data: {
        realtime: [
          {
            mid: '1',
            word: '热搜词',
            word_scheme: '#热搜词#',
            onboard_time: 10,
          },
          { word_scheme: '只有方案' },
        ],
      },
    });
    expect(weibo[0]).toMatchObject({
      id: '1',
      title: '热搜词',
      category: '微博热搜',
      timestamp: 10,
    });
    expect(weibo[0]?.link).toContain(encodeURIComponent('热搜词'));
    expect(weibo[1]?.id).toBe('只有方案');

    const douyin = parseDouyinHot({
      data: {
        word_list: [
          {
            sentence_id: '99',
            word: '热点',
            hot_value: 1000,
            event_time: '1700000000',
          },
        ],
      },
    });
    expect(douyin[0]).toMatchObject({
      id: '99',
      title: '热点',
      hot: 1000,
      link: 'https://www.douyin.com/hot/99',
    });
  });

  test('maps zhihu, toutiao, and juejin hot lists', () => {
    const zhihu = parseZhihuHot({
      data: [
        {
          detail_text: '1403 万热度',
          children: [{ thumbnail: 'https://pic.example/a.png' }],
          target: {
            id: 'q1',
            title: '问题',
            excerpt: '摘要',
            created: 1_700_000_000,
            url: 'https://api.zhihu.com/questions/q1',
          },
        },
      ],
    });
    expect(zhihu[0]).toMatchObject({
      id: 'q1',
      title: '问题',
      desc: '摘要',
      cover: 'https://pic.example/a.png',
      hot: 14_030_000,
      link: 'https://www.zhihu.com/question/q1',
    });

    const toutiao = parseToutiaoHot({
      data: [
        {
          ClusterIdStr: '88',
          Title: '头条',
          HotValue: '12',
          Image: { url: 'https://img.example/a.jpg' },
        },
      ],
    });
    expect(toutiao[0]).toMatchObject({
      id: '88',
      title: '头条',
      hot: 12,
      cover: 'https://img.example/a.jpg',
      link: 'https://www.toutiao.com/trending/88/',
    });

    const juejin = parseJuejinHot({
      err_no: 0,
      data: [
        {
          content: { content_id: '77', title: '文章' },
          content_counter: { hot_rank: 9 },
        },
      ],
    });
    expect(juejin[0]).toMatchObject({
      id: '77',
      title: '文章',
      hot: 9,
      link: 'https://juejin.cn/post/77',
    });
  });
});

describe('dailyhot parsers', () => {
  test('reads 51cto, coolapk, douban group, and jianshu', () => {
    expect(signCto51('index/index/recommend', { page: '1' }, 1000, 'abc')).toBe(
      '05cafe93a997ecf584a49c7a52e9ecd9'
    );

    const cto = parseCto51Recommend({
      code: 200,
      data: {
        data: {
          list: [
            {
              title: '标题',
              abstract: '摘要&ldquo;引号&rdquo;',
              cover: 'https://img.example/a.jpg',
              pubdate: '2026-10-21 11:03:03',
              url: 'https://ost.51cto.com/posts/60391',
            },
          ],
        },
      },
    });
    expect(cto[0]).toMatchObject({
      id: '60391',
      title: '标题',
      desc: '摘要"引号"',
      link: 'https://ost.51cto.com/posts/60391',
    });

    const cool = parseCoolapkHot({
      data: [
        {
          id: 7,
          message: '<a href="/t/x">标签</a>正文',
          ttitle: '话题',
          pic: 'https://img.example/p.jpg',
          url: '/feed/7',
          shareUrl: '',
          dateline: 1_700_000_000,
        },
        { id: 8, message: '', url: null },
      ],
    });
    expect(cool).toHaveLength(1);
    expect(cool[0]).toMatchObject({
      id: '7',
      title: '标签 正文',
      desc: '话题',
      link: 'https://www.coolapk.com/feed/7',
    });

    const douban = parseDoubanGroup(`
      <div class="channel-item">
        <div class="likes">12<br>喜欢</div>
        <h3><a href="https://www.douban.com/group/topic/99/">标题</a></h3>
        <div class="block"><p>讨论摘要</div>
        <img src="https://img.example/d.jpg">
      </div>
    `);
    expect(douban[0]).toMatchObject({
      id: '99',
      title: '标题',
      desc: '讨论摘要',
      hot: 12,
      link: 'https://www.douban.com/group/topic/99/',
      mobileUrl: 'https://m.douban.com/group/topic/99/',
    });

    const jianshu = parseJianshuHome(`
      <ul class="note-list">
        <li data-note-id="5">
          <a class="title" href="/p/abc">简书标题</a>
          <p class="abstract">摘要</p>
          <img src="//cdn.example/a.jpg">
        </li>
      </ul>
    `);
    expect(jianshu[0]).toMatchObject({
      id: '5',
      title: '简书标题',
      desc: '摘要',
      cover: 'https://cdn.example/a.jpg',
      link: 'https://www.jianshu.com/p/abc',
    });
  });
});

describe('dailyhot page parsers', () => {
  test('reads douban chart, github trending, and sina jsonp', () => {
    const movies = parseDoubanChart(`
      <tr class="item">
        <a class="nbg" href="https://movie.douban.com/subject/36179101/" title="希望">
          <img src="https://img.example/a.jpg" />
        </a>
        <span class="rating_nums">8.2</span>
      </tr>
    `);
    expect(movies[0]).toMatchObject({
      id: '36179101',
      title: '希望',
      desc: '评分 8.2',
      link: 'https://movie.douban.com/subject/36179101/',
    });

    const repos = parseGithubTrending(`
      <article class="Box-row">
        <h2><a href="/php/php-src">php / php-src</a></h2>
        <p class="col-9 color-fg-muted">The PHP Interpreter</p>
        <a href="/php/php-src/stargazers">1,234</a>
      </article>
    `);
    const games = parseGameresHome(`
      <article class="feed-item is-original">
        <a href="/901.html" class="feed-item-title-a js-nav-link">
          <span class="feed-item-title-text">游资标题</span>
        </a>
        <p class="feed-item-summary">摘要</p>
        <img class="thumb" src="https://img.example/g.jpg">
      </article>
    `);
    expect(games[0]).toMatchObject({
      title: '游资标题',
      desc: '摘要',
      link: 'https://www.gameres.com/901.html',
    });

    expect(repos[0]).toMatchObject({
      id: 'php/php-src',
      title: 'php/php-src',
      desc: 'The PHP Interpreter',
      hot: 1234,
      link: 'https://github.com/php/php-src',
    });

    const sina = parseSinaJsonp(
      'var data = {"data":[{"id":"1","title":"标题","url":"https://news.sina.com.cn/a","top_num":"1,200","create_date":"2026-10-23","create_time":"08:00:00"}]};'
    );
    expect(sina).toMatchObject({
      data: [{ id: '1', title: '标题' }],
    });
  });
});

describe('news html parsers', () => {
  test('reads baidu hot payload and earthquake rows', () => {
    const baidu = parseBaiduHot(
      `<!--s-data:{"cards":[{"content":[{"word":"词条","query":"查询","hotScore":99,"rawUrl":"https://m.baidu.com/s?wd=1"}]}]}-->`
    );
    expect(baidu[0]?.title).toBe('词条');
    expect(baidu[0]?.id).toBe('查询');
    expect(baidu[0]?.hot).toBe(99);

    const quake = parseEarthquakePage(
      'const newdata = [{"NEW_DID":"abc","LOCATION_C":"某地","M":"3.2","O_TIME":"2026-10-21 08:00:00"}];'
    );
    expect(quake[0]?.title).toBe('某地发生3.2级地震');
    expect(quake[0]?.link).toBe('https://news.ceic.ac.cn/abc.html');

    const nested = parseBaiduHot(
      '<!--s-data:{"cards":[{"content":[{"content":[{"word":"新结构","url":"https://m.baidu.com/s?word=1"}]}]}]}-->'
    );
    expect(nested[0]?.title).toBe('新结构');
    expect(nested[0]?.mobileUrl).toContain('m.baidu.com');

    const a16z = parseA16z(
      '<a href="https://a16z.com/global/">a16z Global</a><a href="https://a16z.com/superhuman-hardware/">Superhuman Hardware Design</a>'
    );
    expect(a16z.map((item) => item.title)).toEqual([
      'Superhuman Hardware Design',
    ]);

    const batch = parseDeepLearning(
      '<a class="absolute inset-0" aria-label="Issue title" href="/the-batch/issue-1"></a><a aria-label="Skip" href="/the-batch/tag/letters"></a>'
    );
    expect(batch[0]?.link).toBe(
      'https://www.deeplearning.ai/the-batch/issue-1'
    );
  });
});

describe('collectSources', () => {
  test('keeps going when one source throws or parses nothing', async () => {
    const results = await collectSources([
      {
        id: 'ok',
        fetch: async () => [
          { id: 'a', title: 'Alpha', link: 'https://example.com/a' },
        ],
      },
      {
        id: 'boom',
        fetch: async () => {
          throw new Error('site down');
        },
      },
      {
        id: 'empty',
        fetch: async () => [{ title: ' ', link: 'notaurl' }],
      },
    ]);
    expect(results.map((result) => result.source)).toEqual([
      'ok',
      'boom',
      'empty',
    ]);
    expect(results[0]?.news).toHaveLength(1);
    expect(results[1]?.error).toBe('site down');
    expect(results[1]?.news).toEqual([]);
    expect(results[2]?.error).toBe('没有解析到条目');
  });
});

describe('news source ids', () => {
  test('every collector id belongs to one public tab', () => {
    const missing = newsSources()
      .map((source) => source.id)
      .filter((id) => regionOf(id) == null);
    expect(missing).toEqual([]);
  });
});
