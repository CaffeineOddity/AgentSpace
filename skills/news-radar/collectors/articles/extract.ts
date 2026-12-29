import { fetchText } from '../http';
import {
  contains,
  dropElements,
  findElement,
  findElements,
  metaContent,
  parseHtml,
  renderMarkdown,
  type ElementNode,
} from './html';
import { articleSpec, pointSelectors, type ArticleSpec } from './sources';

export type ArticleDocument = {
  title: string;
  author: string;
  cover: string;
  markdown: string;
};

export async function extractArticle(input: {
  source: string;
  url: string;
  drop: string[] | null;
  selectors: string[];
}): Promise<ArticleDocument> {
  const spec = articleSpec(input.source);
  if (!spec) throw new Error(`${input.source} 没有正文提取方法`);
  let page: URL;
  try {
    page = new URL(input.url);
  } catch {
    throw new Error('url 不是合法链接');
  }
  if (page.protocol !== 'http:' && page.protocol !== 'https:') {
    throw new Error('url 必须是 http 或 https');
  }
  const html = await fetchText(page.href, { timeoutMs: 15_000 });
  const root = parseHtml(html);
  const markdown = articleBody({
    root,
    spec,
    pageUrl: page.href,
    drop: input.drop,
    selectors: input.selectors,
    source: input.source,
  });
  const title =
    metaContent(root, 'property', 'og:title') ||
    titleText(root) ||
    input.source;
  const author = metaContent(root, 'name', 'author');
  const cover = metaContent(root, 'property', 'og:image');
  return {
    title,
    author,
    cover,
    markdown: documentMarkdown({
      title,
      author,
      cover,
      source: input.source,
      url: page.href,
      body: markdown,
    }),
  };
}

export function articleBody(input: {
  root: ElementNode;
  spec: ArticleSpec;
  pageUrl: string;
  drop: string[] | null;
  selectors: string[];
  source: string;
}): string {
  const body = input.spec.body
    .map((selector) => findElement(input.root, selector))
    .find((node) => node !== null);
  if (!body) throw new Error(`${input.source} 页面里没有正文`);
  const dropping = new Set(pointSelectors(input.spec, input.drop));
  const kept = input.spec.points
    .map((point) => point.selector)
    .filter((selector) => !dropping.has(selector));
  const outside =
    kept.length === 0
      ? []
      : findElements(input.root, kept).filter(
          (node) => !contains(body, node)
        );
  dropElements(body, [...dropping, ...input.selectors]);
  const parts = [renderMarkdown(body, input.pageUrl)];
  for (const node of outside) {
    dropElements(node, input.selectors);
    const extra = renderMarkdown(node, input.pageUrl);
    if (extra) parts.push(extra);
  }
  const markdown = parts.filter(Boolean).join('\n\n');
  if (!markdown) throw new Error(`${input.source} 没有提取到正文`);
  return markdown;
}

function titleText(root: ReturnType<typeof parseHtml>): string {
  const title = findElement(root, 'title');
  if (!title) return '';
  const text = title.children
    .map((child) => (child.type === 'text' ? child.text : ''))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return text.split(/\s+[-|_|]\s+/)[0]?.trim() ?? text;
}

function documentMarkdown(input: {
  title: string;
  author: string;
  cover: string;
  source: string;
  url: string;
  body: string;
}): string {
  const lines = [
    `title: ${oneLine(input.title)}`,
    `author: ${oneLine(input.author)}`,
    `cover: ${oneLine(input.cover)}`,
    `source: ${input.source}`,
    `url: ${input.url}`,
  ];
  return `---\n${lines.join('\n')}\n---\n\n${input.body}\n`;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
