import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newsFeedParam, regionOf, sourceIdsFor, sourceLabel } from '@/news/regions';

export type ViewerRegion = {
  feed: 'cn' | 'intl';
  label: string;
};

/** Source ids the page uses to switch cn / intl. News rows stay in news.json. */
export function viewerRegions(): Record<string, ViewerRegion> {
  const map: Record<string, ViewerRegion> = {};
  for (const id of [...sourceIdsFor('zh'), ...sourceIdsFor('intl')]) {
    const region = regionOf(id);
    map[id] = {
      feed: newsFeedParam(region === 'intl' ? 'intl' : 'zh'),
      label: sourceLabel(id),
    };
  }
  return map;
}

export type NewsViewerBody = {
  date: string;
  items: unknown[];
  reason?: Record<string, string>;
};

export type ViewerActionStatus = {
  ok: boolean;
  action: string;
  at: string;
  error?: string;
  message?: string;
};

/** Keep the payload safe inside a script tag. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
    .replace(/</g, '\\u003c');
}

export async function renderNewsViewer(body: NewsViewerBody): Promise<string> {
  const template = await readFile(
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'viewer.html'),
    'utf8'
  );
  return template
    .replace('__REGIONS__', scriptJson(viewerRegions()))
    .replace('__NEWS__', scriptJson(body))
    .replace('__STATUS__', 'null');
}

const statusTag =
  /<script id="action-status" type="application\/json">[\s\S]*?<\/script>/;

/** Replace the embedded action result. The page reads it after a reload. */
export function applyViewerStatus(
  html: string,
  status: ViewerActionStatus
): string {
  if (!statusTag.test(html)) throw new Error('页面里没有动作状态');
  const tag =
    `<script id="action-status" type="application/json">` +
    `${scriptJson(status)}</script>`;
  return html.replace(statusTag, tag);
}
