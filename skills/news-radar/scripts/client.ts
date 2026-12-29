import { config as loadEnv } from 'dotenv';
import { flag } from './args';

loadEnv({ path: '.env' });

export { flag };

export function radarBase(): string {
  const raw =
    process.env.NEWS_RADAR_URL?.trim() ||
    process.env.NEXT_PUBLIC_BASE_URL?.trim() ||
    'http://localhost:3000';
  return raw.replace(/\/$/, '');
}

export async function radarPost(
  pathname: string,
  body: unknown
): Promise<unknown> {
  const token = process.env.NEWS_RADAR_TOKEN?.trim();
  if (!token) throw new Error('NEWS_RADAR_TOKEN is not set');
  const response = await fetch(`${radarBase()}${pathname}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { error: text.slice(0, 500) };
    }
  }
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof (payload as { error: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : text.slice(0, 500) || response.statusText;
    throw new Error(`${response.status} ${message}`);
  }
  return payload;
}
