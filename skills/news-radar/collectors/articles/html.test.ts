import { describe, expect, test } from 'vitest';
import { articleBody } from './extract';
import {
  dropElements,
  findElement,
  parseHtml,
  renderMarkdown,
} from './html';
import { articleSpec, pointSelectors } from './sources';

const page = `
  <html><head>
    <title>标题 - 站点</title>
    <meta property="og:title" content="标题">
  </head><body>
    <div id="paragraph">
      <p>你好 <a href="/a">链接</a> 与 <strong>重点</strong></p>
      <p><img src="/pic.jpg" alt="图"></p>
      <div class="related_post"><p>相关新闻</p></div>
    </div>
  </body></html>
`;

describe('article html', () => {
  test('drops an insertion point and writes markdown', () => {
    const root = parseHtml(page);
    const body = findElement(root, '#paragraph');
    expect(body).not.toBeNull();
    if (!body) return;
    dropElements(body, ['.related_post']);
    const markdown = renderMarkdown(body, 'https://www.ithome.com/1/1.htm');
    expect(markdown).toContain('[链接](https://www.ithome.com/a)');
    expect(markdown).toContain('**重点**');
    expect(markdown).toContain('![图](https://www.ithome.com/pic.jpg)');
    expect(markdown).not.toContain('相关新闻');
  });

  test('writes a markdown table', () => {
    const root = parseHtml(`
      <table>
        <tr><th>名</th><th>值</th></tr>
        <tr><td>成本</td><td>$0.26</td></tr>
      </table>
    `);
    expect(renderMarkdown(root, 'https://juejin.cn/post/1')).toBe(
      ['| 名 | 值 |', '| --- | --- |', '| 成本 | $0.26 |'].join('\n')
    );
  });

  test('keeps one KaTeX reading and drops the hidden copy', () => {
    const root = parseHtml(`
      <p>成本从
        <span class="katex">
          <span class="katex-mathml">
            <math><mn>5.11</mn><annotation>5.11 压到</annotation></math>
          </span>
          <span class="katex-html">5.11 压到</span>
        </span>
        0.26
      </p>
    `);
    const markdown = renderMarkdown(root, 'https://juejin.cn/post/1');
    expect(markdown).toBe('成本从 5.11 压到 0.26');
  });

  test('keeps an insertion point that sits outside the body', () => {
    const spec = articleSpec('ithome');
    expect(spec).not.toBeNull();
    if (!spec) return;
    const root = parseHtml(`
      <div id="paragraph"><p>正文</p></div>
      <div class="related_post"><p>相关新闻</p></div>
    `);
    const dropped = articleBody({
      root,
      spec,
      pageUrl: 'https://www.ithome.com/1/1.htm',
      drop: null,
      selectors: [],
      source: 'ithome',
    });
    expect(dropped).toBe('正文');
    expect(dropped).not.toContain('相关新闻');
    const kept = articleBody({
      root: parseHtml(`
        <div id="paragraph"><p>正文</p></div>
        <div class="related_post"><p>相关新闻</p></div>
      `),
      spec,
      pageUrl: 'https://www.ithome.com/1/1.htm',
      drop: ['none'],
      selectors: [],
      source: 'ithome',
    });
    expect(kept).toContain('正文');
    expect(kept).toContain('相关新闻');
  });

  test('filters which insertion points are removed', () => {
    const spec = articleSpec('v2ex');
    expect(spec).not.toBeNull();
    if (!spec) return;
    expect(pointSelectors(spec, null)).toEqual([
      '.reply_content',
      '.reply-ad',
    ]);
    expect(pointSelectors(spec, ['ad'])).toEqual(['.reply-ad']);
    expect(pointSelectors(spec, ['none'])).toEqual([]);
    expect(() => pointSelectors(spec, ['missing'])).toThrow(/没有插入点/);
  });
});
