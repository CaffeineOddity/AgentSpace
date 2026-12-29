const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_BYTES = 5_000_000;

const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  Accept:
    'text/html,application/xhtml+xml,application/xml,application/json;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

type FetchOptions = {
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** Force a charset. Otherwise sniff Content-Type and the XML declaration. */
  encoding?: string;
  method?: 'GET' | 'POST';
  body?: string;
};

export async function fetchBuffer(
  url: string,
  options?: FetchOptions
): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: options?.method ?? 'GET',
      body: options?.body,
      headers: { ...DEFAULT_HEADERS, ...options?.headers },
      signal: controller.signal,
      redirect: 'follow',
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${url}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_BYTES) {
      throw new Error(`response too large ${url}`);
    }
    return { bytes, contentType: response.headers.get('content-type') };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`timeout ${timeoutMs}ms ${url}`);
    }
    throw withCause(error);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchText(
  url: string,
  options?: FetchOptions
): Promise<string> {
  const { bytes, contentType } = await fetchBuffer(url, options);
  const encoding = options?.encoding ?? sniffEncoding(bytes, contentType);
  return new TextDecoder(normalizeEncoding(encoding)).decode(bytes);
}

export async function fetchJson<T>(
  url: string,
  options?: FetchOptions
): Promise<T> {
  const text = await fetchText(url, options);
  return JSON.parse(text) as T;
}

export async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) continue;
      out[index] = await fn(item, index);
    }
  };
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return out;
}

function sniffEncoding(bytes: Uint8Array, contentType: string | null): string {
  const fromHeader = /charset=([^;]+)/i.exec(contentType ?? '')?.[1]?.trim();
  if (fromHeader) return fromHeader;
  const head = new TextDecoder('ascii').decode(bytes.subarray(0, 240));
  const fromXml = /encoding=["']([^"']+)["']/i.exec(head)?.[1];
  return fromXml ?? 'utf-8';
}

function withCause(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error));
  const cause = error.cause;
  const detail =
    cause instanceof Error
      ? cause.message
      : typeof cause === 'string'
        ? cause
        : '';
  if (!detail || error.message.includes(detail)) return error;
  return new Error(`${error.message}: ${detail}`);
}

function normalizeEncoding(value: string): string {
  const encoding = value.toLowerCase().replace(/['"]/g, '').trim();
  if (encoding === 'gb2312' || encoding === 'gbk') return 'gbk';
  return encoding || 'utf-8';
}
