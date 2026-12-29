---
name: news-radar
description: >
  采集热榜、按日期删除旧新闻、把新闻写入 social-now-pub，或按来源提取新闻正文并转成 Markdown。
  Use when the user says 采集新闻, news-radar, 提交热榜, 删除历史新闻, 提取正文, 新闻转 markdown, or /news-radar.
---

# news-radar

Run every command from the social-now-pub repo root. The site stores news. This skill collects it and calls the site.

Read `references/api.md` before changing a request body. Do not scrape inside the Next.js app.

`NEWS_RADAR_TOKEN` must match the server env of the same name. Scripts load it from the environment or `.env`. Do not print the token.

## 1. Collect

```bash
pnpm exec tsx .claude/skills/news-radar/scripts/collect.ts --out .claude/skills/news-radar/out/news.json
```

Add `--only ithome,zhihu` to fetch those source ids. The json file is `{ date, items, reason }`. `date` is today in Asia/Shanghai. `reason` maps a source id to the error when that source failed. Submit still sends only `{ date, items }`. The same basename is also written as `news.html`, with that body embedded, so the file opens directly in a browser. The page can switch `cn` / `intl` and a source. The source list shows the name and count. Selecting a source with no items shows its `reason`. If nothing was collected, the command exits and does not write a file.

The page buttons open `newsradar://collect` and `newsradar://publish`. Each click starts the command, and the process exits when it finishes. Register the handler once on this machine:

```bash
bash .claude/skills/news-radar/launcher/install.sh
```

采集 runs the collect command, then section 2 with `out/news.json`. 发布 runs section 3. The page does not send a path or platform.

## 2. Delete old days, then submit

```bash
pnpm exec tsx .claude/skills/news-radar/scripts/submit.ts --file .claude/skills/news-radar/out/news.json
```

This first `POST /api/news-radar/history/delete` for five days before today in Asia/Shanghai, then `POST /api/news-radar/history` with the file. That date and earlier are deleted. The file is checked before the delete. An empty item list stops and does not delete.

`--before YYYY-MM-DD` overrides the delete date. `--skip-delete` only inserts.

## 3. Publish a manuscript

Manuscript publish is the write-news skill. The page 发布 button runs that command for the newest manuscript, `--platforms wechat`, fill only.

## 4. Article to Markdown

```bash
pnpm exec tsx .claude/skills/news-radar/scripts/article.ts --source ithome --url https://www.ithome.com/0/1.htm
```

`--source` selects that source's extractor. The command fetches the URL, removes the source's insertion points, and writes Markdown. `--out` defaults to `.claude/skills/news-radar/out/article.md`. Frontmatter is `title`, `author`, `cover`, `source`, and `url`.

`--drop related,ad` removes only those insertion point ids. `--drop none` keeps them. `--selector .foo,.bar` removes extra nodes. A source with no extractor exits and does not write a file.
