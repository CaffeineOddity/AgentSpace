export type TextNode = { type: 'text'; text: string };

export type ElementNode = {
  type: 'el';
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
};

export type HtmlNode = TextNode | ElementNode;

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const RAW_TAGS = new Set(['script', 'style', 'textarea', 'title']);

const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'iframe',
  'button',
  'form',
  'nav',
  'aside',
]);

export function parseHtml(html: string): ElementNode {
  const root = element('root');
  const stack = [root];
  let index = 0;
  while (index < html.length) {
    if (html.startsWith('<!--', index)) {
      const end = html.indexOf('-->', index + 4);
      index = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[index] !== '<') {
      const next = html.indexOf('<', index);
      const text = html.slice(index, next < 0 ? html.length : next);
      index = next < 0 ? html.length : next;
      if (text) pushText(stack, decode(text));
      continue;
    }
    if (html[index + 1] === '/') {
      const end = html.indexOf('>', index);
      if (end < 0) break;
      const tag = html
        .slice(index + 2, end)
        .trim()
        .split(/\s/)[0]
        ?.toLowerCase();
      index = end + 1;
      if (tag) closeTag(stack, tag);
      continue;
    }
    const end = html.indexOf('>', index);
    if (end < 0) break;
    const raw = html.slice(index + 1, end);
    index = end + 1;
    const selfClose = /\/\s*$/.test(raw);
    const parsed = parseStartTag(raw.replace(/\/\s*$/, ''));
    if (!parsed) continue;
    const node = element(parsed.tag, parsed.attrs);
    stack.at(-1)?.children.push(node);
    if (selfClose || VOID_TAGS.has(parsed.tag)) continue;
    stack.push(node);
    if (!RAW_TAGS.has(parsed.tag)) continue;
    const close = new RegExp(`</${parsed.tag}\\s*>`, 'i');
    const rest = html.slice(index);
    const match = close.exec(rest);
    const text = match ? rest.slice(0, match.index) : rest;
    if (parsed.tag === 'textarea' || parsed.tag === 'title') {
      pushText(stack, decode(text));
    }
    index += match ? match.index + match[0].length : rest.length;
    stack.pop();
  }
  return root;
}

export function findElement(
  node: ElementNode,
  selector: string
): ElementNode | null {
  return findElements(node, [selector])[0] ?? null;
}

/** Document order. A match is not searched again for nested matches. */
export function findElements(
  node: ElementNode,
  selectors: string[]
): ElementNode[] {
  const found: ElementNode[] = [];
  collect(node, selectors, found);
  return found;
}

export function contains(node: ElementNode, target: ElementNode): boolean {
  if (node === target) return true;
  return node.children.some(
    (child) => child.type === 'el' && contains(child, target)
  );
}

/** Remove matching elements and everything inside them. */
export function dropElements(node: ElementNode, selectors: string[]): void {
  if (selectors.length === 0) return;
  node.children = node.children.flatMap((child) => {
    if (child.type !== 'el') return [child];
    if (selectors.some((selector) => matches(child, selector))) return [];
    dropElements(child, selectors);
    return [child];
  });
}

export function metaContent(
  root: ElementNode,
  attr: string,
  value: string
): string {
  const found = findMeta(root, attr, value);
  return found?.attrs.content?.trim() ?? '';
}

export function renderMarkdown(node: ElementNode, pageUrl: string): string {
  return cleanup(renderNodes(node.children, pageUrl));
}

export function matches(node: ElementNode, selector: string): boolean {
  const className = selector.match(/^([a-z0-9]+)\.([\w-]+)$/i);
  if (className) {
    return node.tag === className[1] && classes(node).includes(className[2]);
  }
  const idName = selector.match(/^([a-z0-9]+)#([\w-]+)$/i);
  if (idName) {
    return node.tag === idName[1] && node.attrs.id === idName[2];
  }
  if (selector.startsWith('.')) {
    return classes(node).includes(selector.slice(1));
  }
  if (selector.startsWith('#')) return node.attrs.id === selector.slice(1);
  return node.tag === selector;
}

function collect(
  node: ElementNode,
  selectors: string[],
  found: ElementNode[]
): void {
  const matched =
    node.tag !== 'root' &&
    selectors.some((selector) => matches(node, selector));
  if (matched) {
    found.push(node);
    return;
  }
  for (const child of node.children) {
    if (child.type !== 'el') continue;
    collect(child, selectors, found);
  }
}

function findMeta(
  node: ElementNode,
  attr: string,
  value: string
): ElementNode | null {
  if (node.tag === 'meta' && node.attrs[attr] === value) return node;
  for (const child of node.children) {
    if (child.type !== 'el') continue;
    const found = findMeta(child, attr, value);
    if (found) return found;
  }
  return null;
}

function renderNodes(nodes: HtmlNode[], pageUrl: string): string {
  return nodes
    .map((node) => renderNode(node, pageUrl))
    .join('')
    .replace(/[^\S\n]{2,}/g, ' ');
}

function renderNode(node: HtmlNode, pageUrl: string): string {
  if (node.type === 'text') return node.text.replace(/\s+/g, ' ');
  if (SKIP_TAGS.has(node.tag)) return '';
  if (classes(node).includes('katex-mathml')) return '';
  if (node.tag === 'br') return '\n';
  if (node.tag === 'hr') return '\n\n---\n\n';
  if (node.tag === 'img') return image(node, pageUrl);
  if (node.tag === 'a') return link(node, pageUrl);
  if (node.tag === 'strong' || node.tag === 'b') {
    return wrap('**', node, pageUrl);
  }
  if (node.tag === 'em' || node.tag === 'i') return wrap('*', node, pageUrl);
  if (node.tag === 'code') {
    const code = textContent(node).replace(/\s+/g, ' ').trim();
    return code ? `\`${code}\`` : '';
  }
  if (node.tag === 'pre') {
    const code = textContent(node).replace(/\n$/, '');
    return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : '';
  }
  const heading = /^h([1-6])$/.exec(node.tag);
  if (heading) {
    const text = renderNodes(node.children, pageUrl).trim();
    return text ? `\n\n${'#'.repeat(Number(heading[1]))} ${text}\n\n` : '';
  }
  if (node.tag === 'p') {
    const text = renderNodes(node.children, pageUrl).trim();
    return text ? `\n\n${text}\n\n` : '';
  }
  if (node.tag === 'blockquote') return quote(node, pageUrl);
  if (node.tag === 'ul' || node.tag === 'ol') {
    return list(node, node.tag === 'ol', pageUrl);
  }
  if (node.tag === 'table') return table(node, pageUrl);
  return renderNodes(node.children, pageUrl);
}

function image(node: ElementNode, pageUrl: string): string {
  const src = absolute(node.attrs.src ?? '', pageUrl);
  if (!src) return '';
  const alt = (node.attrs.alt ?? '').replace(/[\[\]]/g, '');
  return `![${alt}](${src})`;
}

function link(node: ElementNode, pageUrl: string): string {
  const inner = renderNodes(node.children, pageUrl).trim();
  const href = absolute(node.attrs.href ?? '', pageUrl);
  if (!href) return inner;
  return `[${inner || href}](${href})`;
}

function wrap(mark: string, node: ElementNode, pageUrl: string): string {
  const inner = renderNodes(node.children, pageUrl).trim();
  return inner ? `${mark}${inner}${mark}` : '';
}

function quote(node: ElementNode, pageUrl: string): string {
  const inner = cleanup(renderNodes(node.children, pageUrl));
  if (!inner) return '';
  const lines = inner.split('\n').map((line) => (line ? `> ${line}` : '>'));
  return `\n\n${lines.join('\n')}\n\n`;
}

function table(node: ElementNode, pageUrl: string): string {
  const body = tableRows(node)
    .map((row) => tableCells(row, pageUrl))
    .filter((row) => row.length > 0);
  if (body.length === 0) return '';
  const width = Math.max(...body.map((row) => row.length));
  const lines = body.map((row) => {
    const cells = row.map((cell) => cell.replaceAll('|', '\\|'));
    while (cells.length < width) cells.push('');
    return `| ${cells.join(' | ')} |`;
  });
  lines.splice(1, 0, `| ${Array(width).fill('---').join(' | ')} |`);
  return `\n\n${lines.join('\n')}\n\n`;
}

function tableRows(node: ElementNode): ElementNode[] {
  const rows: ElementNode[] = [];
  for (const child of node.children) {
    if (child.type !== 'el') continue;
    if (child.tag === 'tr') {
      rows.push(child);
      continue;
    }
    const section =
      child.tag === 'thead' ||
      child.tag === 'tbody' ||
      child.tag === 'tfoot';
    if (section) rows.push(...tableRows(child));
  }
  return rows;
}

function tableCells(row: ElementNode, pageUrl: string): string[] {
  return row.children.flatMap((child) => {
    if (child.type !== 'el') return [];
    if (child.tag !== 'th' && child.tag !== 'td') return [];
    const text = renderNodes(child.children, pageUrl)
      .replace(/\s+/g, ' ')
      .trim();
    return [text];
  });
}

function list(node: ElementNode, ordered: boolean, pageUrl: string): string {
  const items: string[] = [];
  for (const child of node.children) {
    if (child.type !== 'el' || child.tag !== 'li') continue;
    const text = renderNodes(child.children, pageUrl)
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const marker = ordered ? `${items.length + 1}. ` : '- ';
    items.push(`${marker}${text}`);
  }
  return items.length ? `\n\n${items.join('\n')}\n\n` : '';
}

function textContent(node: ElementNode): string {
  return node.children
    .map((child) => (child.type === 'text' ? child.text : textContent(child)))
    .join('');
}

function absolute(value: string, pageUrl: string): string {
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('javascript:')
  ) {
    return '';
  }
  try {
    const url = new URL(trimmed, pageUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.href;
  } catch {
    return '';
  }
}

function cleanup(markdown: string): string {
  return markdown
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function element(
  tag: string,
  attrs: Record<string, string> = {}
): ElementNode {
  return { type: 'el', tag, attrs, children: [] };
}

function pushText(stack: ElementNode[], text: string): void {
  if (!text) return;
  stack.at(-1)?.children.push({ type: 'text', text });
}

function closeTag(stack: ElementNode[], tag: string): void {
  for (let index = stack.length - 1; index > 0; index -= 1) {
    if (stack[index]?.tag !== tag) continue;
    stack.length = index;
    return;
  }
}

function parseStartTag(
  raw: string
): { tag: string; attrs: Record<string, string> } | null {
  const name = /^([a-zA-Z][\w:-]*)/.exec(raw.trim());
  if (!name?.[1]) return null;
  const attrs: Record<string, string> = {};
  const attr = /([:@\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  attr.lastIndex = name[0].length;
  let match: RegExpExecArray | null;
  while ((match = attr.exec(raw))) {
    const key = match[1]?.toLowerCase();
    if (!key) continue;
    attrs[key] = decode(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return { tag: name[1].toLowerCase(), attrs };
}

function classes(node: ElementNode): string[] {
  return (node.attrs.class ?? '').split(/\s+/).filter(Boolean);
}

function decode(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, num: string) =>
      String.fromCodePoint(Number(num))
    )
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}
