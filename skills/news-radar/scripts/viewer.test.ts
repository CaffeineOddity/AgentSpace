import { describe, expect, test } from 'vitest';
import { applyViewerStatus, renderNewsViewer } from './viewer';

describe('news viewer', () => {
  test('embeds the region map and loads news.json', async () => {
    const html = await renderNewsViewer({
      date: '2026-12-11',
      items: [
        {
          source: 'ithome',
          title: '标题',
          link: 'https://www.ithome.com/0/1.htm',
        },
      ],
      reason: { csdn: 'HTTP 521' },
    });
    expect(html).not.toContain('__REGIONS__');
    expect(html).not.toContain('__NEWS__');
    expect(html).toContain('"date":"2026-12-11"');
    expect(html).toContain('"reason":{"csdn":"HTTP 521"}');
    expect(html).toContain('reasonOf(state.source)');
    expect(html).not.toContain("note.className = 'reason'");
    expect(html).toContain('<ul id="sources" class="sources"');
    expect(html).toContain('!counts.has(id)');
    expect(html).toContain('[...counts.keys(), ...missing]');
    expect(html).toContain('data-testid="collect"');
    expect(html).toContain('openAction(\'collect\'');
    expect(html).toContain('data-testid="publish"');
    expect(html).toContain('openAction(\'publish\'');
    expect(html).toContain('newsradar://');
    expect(html).not.toContain('sync-source');
    expect(html).not.toContain('127.0.0.1:4178');
    expect(html).not.toContain('__STATUS__');
    expect(html).toContain(
      '<script id="action-status" type="application/json">null</script>'
    );
    const match = html.match(
      /<script id="region-map" type="application\/json">(.+)<\/script>/
    );
    expect(match?.[1]).toBeTruthy();
    const regions = JSON.parse(match?.[1] ?? '{}');
    expect(regions.ithome).toEqual({ feed: 'cn', label: 'IT之家' });
    expect(regions.techcrunch.feed).toBe('intl');
    const withStatus = applyViewerStatus(html, {
      ok: false,
      action: 'publish',
      at: '2026-12-15T00:00:00.000Z',
      error: '没有新闻稿',
    });
    expect(withStatus).toContain('没有新闻稿');
    expect(withStatus).not.toContain('>null</script>');
  });
});
