export type FeedItem = {
  id: string;
  title: string;
  link: string;
  publishedAt: Date | null;
  category: string | null;
};

export type ParseFeedOptions = {
  /** Prefer an Atom link whose title or type mentions this token. */
  linkHint?: string;
  limit?: number;
};

/**
 * Minimal RSS 2 / Atom parser. Enough for the public feeds these sources
 * publish; not a general XML library.
 */
export function parseFeed(xml: string, options?: ParseFeedOptions): FeedItem[] {
  const limit = options?.limit ?? 20;
  const blocks = xml.split(/<(?:item|entry)\b/i).slice(1);
  const items: FeedItem[] = [];
  for (const raw of blocks) {
    const block = raw.split(/<\/(?:item|entry)>/i)[0] ?? raw;
    const title = textTag(block, 'title');
    const link = pickLink(block, options?.linkHint);
    if (!title || !link) continue;
    const id = textTag(block, 'guid') ?? textTag(block, 'id') ?? link;
    const published =
      textTag(block, 'pubDate') ??
      textTag(block, 'published') ??
      textTag(block, 'updated') ??
      textTag(block, 'dc:date');
    items.push({
      id: cleanText(id),
      title,
      link,
      publishedAt: parseDate(published),
      category: categoryOf(block),
    });
    if (items.length >= limit) break;
  }
  return items;
}

function pickLink(block: string, hint?: string): string | null {
  const text = textTag(block, 'link');
  const atoms = atomLinks(block);
  if (hint) {
    const hinted = atoms.find((link) => {
      const blob = `${link.title ?? ''} ${link.type ?? ''}`.toLowerCase();
      return blob.includes(hint.toLowerCase());
    });
    if (hinted) return hinted.href;
  }
  if (text && !text.startsWith('<')) return text;
  const alternate = atoms.find((link) => link.rel === 'alternate');
  return alternate?.href ?? atoms[0]?.href ?? text;
}

function atomLinks(block: string): {
  href: string;
  rel: string | null;
  title: string | null;
  type: string | null;
}[] {
  const tags = block.match(/<link\b[^>]*\/?>/gi) ?? [];
  const links = [];
  for (const tag of tags) {
    const href = attr(tag, 'href');
    if (!href) continue;
    links.push({
      href: decodeXml(href),
      rel: attr(tag, 'rel'),
      title: attr(tag, 'title'),
      type: attr(tag, 'type'),
    });
  }
  return links;
}

function categoryOf(block: string): string | null {
  const text = textTag(block, 'category');
  if (text) return text;
  const tag = block.match(/<category\b[^>]*\/?>/i)?.[0];
  if (!tag) return null;
  return attr(tag, 'term');
}

function textTag(block: string, name: string): string | null {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
  const match = block.match(re);
  if (!match?.[1]) return null;
  const text = cleanText(match[1]);
  return text || null;
}

function attr(tag: string, name: string): string | null {
  const re = new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i');
  const match = tag.match(re);
  const value = match?.[2] ?? match?.[3];
  return value ? decodeXml(value) : null;
}

export function cleanText(input: string): string {
  return decodeXml(input)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function decodeXml(input: string): string {
  const cdata = input.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return cdata
    .replace(/&#(\d+);/g, (_, digits: string) =>
      String.fromCodePoint(Number(digits))
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&rsquo;/g, "'")
    .replace(/&lsquo;/g, "'")
    .replace(/&rdquo;/g, '"')
    .replace(/&ldquo;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&hellip;/g, '...')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–');
}

function parseDate(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
