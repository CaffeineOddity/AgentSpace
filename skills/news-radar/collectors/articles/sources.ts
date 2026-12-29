export type ArticlePoint = {
  id: string;
  selector: string;
};

export type ArticleSpec = {
  id: string;
  body: string[];
  points: ArticlePoint[];
};

const SPECS: ArticleSpec[] = [
  {
    id: 'ithome',
    body: ['#paragraph', '.post_content'],
    points: [{ id: 'related', selector: '.related_post' }],
  },
  {
    id: 'sspai',
    body: ['.article-body', '.article__main__content'],
    points: [{ id: 'footer', selector: '.article__footer' }],
  },
  {
    id: 'geekpark',
    body: ['.article-content'],
    points: [{ id: 'more', selector: '.more-news' }],
  },
  {
    id: 'juejin',
    body: ['.markdown-body'],
    points: [{ id: 'catalog', selector: '.article-catalog' }],
  },
  {
    id: 'v2ex',
    body: ['.topic_content'],
    points: [
      { id: 'replies', selector: '.reply_content' },
      { id: 'ad', selector: '.reply-ad' },
    ],
  },
  {
    id: 'huxiu',
    body: ['.article__content'],
    points: [{ id: 'hot', selector: '.hot-article' }],
  },
];

export function articleSpec(source: string): ArticleSpec | null {
  return SPECS.find((spec) => spec.id === source) ?? null;
}

export function articleSourceIds(): string[] {
  return SPECS.map((spec) => spec.id);
}

/**
 * Selectors to remove.
 * `drop` null removes every registered point. A list removes only those ids.
 * `none` removes nothing registered.
 */
export function pointSelectors(
  spec: ArticleSpec,
  drop: string[] | null
): string[] {
  if (drop?.length === 1 && drop[0] === 'none') return [];
  const unknown = (drop ?? []).filter(
    (id) => !spec.points.some((point) => point.id === id)
  );
  if (unknown.length > 0) {
    const known = spec.points.map((point) => point.id).join(', ') || '无';
    throw new Error(`没有插入点 ${unknown.join(', ')}。可用：${known}`);
  }
  const points = drop
    ? spec.points.filter((point) => drop.includes(point.id))
    : spec.points;
  return points.map((point) => point.selector);
}
