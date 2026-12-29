/** Item shape shared by every source before it is normalized. */
export type RawNewsItem = {
  id?: string | number | null;
  title?: string | null;
  link?: string | null;
  mobileUrl?: string | null;
  hot?: number | string | null;
  desc?: string | null;
  cover?: string | null;
  /** Unix seconds, or milliseconds when the value is above 1e12. */
  timestamp?: number | string | null;
  category?: string | null;
};

export type NewsItem = {
  externalId: string;
  title: string;
  link: string;
  description: string | null;
  cover: string | null;
  mobileUrl: string | null;
  hot: number | null;
  publishedAt: Date | null;
  category: string | null;
};

export type NewsSource = {
  id: string;
  fetch: () => Promise<RawNewsItem[]>;
};

export type SourceResult = {
  source: string;
  news: NewsItem[];
  error?: string;
};

export type PendingSource = {
  source: string;
  reason: string;
};
