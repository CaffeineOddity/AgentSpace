import type { NewsItem, RawNewsItem } from './types';

const TITLE_MAX = 500;
const ID_MAX = 500;
const DESC_MAX = 1_000;
const CATEGORY_MAX = 120;

export function normalizeItem(raw: RawNewsItem): NewsItem | null {
  const title = clip(raw.title, TITLE_MAX);
  const link = safeHttpUrl(raw.link);
  if (!title || !link) return null;
  const id = clip(raw.id == null ? '' : String(raw.id), ID_MAX);
  return {
    externalId: id || link.slice(0, ID_MAX),
    title,
    link,
    description: clip(raw.desc, DESC_MAX),
    cover: safeHttpUrl(raw.cover),
    mobileUrl: safeHttpUrl(raw.mobileUrl),
    hot: asHot(raw.hot),
    publishedAt: asDate(raw.timestamp),
    category: clip(raw.category, CATEGORY_MAX),
  };
}

export function normalizeItems(raw: RawNewsItem[]): NewsItem[] {
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const entry of raw) {
    const item = normalizeItem(entry);
    if (!item || seen.has(item.externalId)) continue;
    seen.add(item.externalId);
    items.push(item);
  }
  return items;
}

export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

function asHot(value: RawNewsItem['hot']): number | null {
  if (value == null || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.round(number));
}

function asDate(value: RawNewsItem['timestamp']): Date | null {
  if (value == null || value === '') return null;
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  const ms = number > 1e12 ? number : number * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date;
}

function clip(value: string | null | undefined, max: number): string | null {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return text.slice(0, max);
}
