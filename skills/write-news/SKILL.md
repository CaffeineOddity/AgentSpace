---
name: write-news
description: >
  写新闻稿并保存到本技能的 output 目录，再交给发布后台和插件。output/daily.md 是目录，正文在 output/daily/YYYYMMDD/。
  Use when the user says 写新闻, 新闻稿, 写一篇新闻, 发布文稿, or /write-news.
---

# write-news

Write the article the user asked for. Save it only under this skill.

Root: `.claude/skills/write-news/output/`

- One manuscript: `output/daily/YYYYMMDD/<name>.md`
- Catalog: `output/daily.md`

`YYYYMMDD` is the Asia/Shanghai day. Use another day only when the user names one. `<name>` is a short filename, unique in that day folder. Do not put manuscripts anywhere else.

Start the file with `title`, `author`, and `cover` frontmatter. Then write the article. `cover` and the pictures in the body follow the Pictures section.

After adding, renaming, or deleting a manuscript, rebuild the catalog. Do not edit `daily.md` by hand.

```bash
pnpm exec tsx .claude/skills/write-news/scripts/index-daily.ts
```

The catalog lists every `output/daily/YYYYMMDD/*.md`.

## Voice

Retell the news. Do not follow a source's title, paragraph order, headings, or sentences. A line that only swaps a few words is still a copy.

The first sentence is what changed, in this piece's own words. Then add who it reaches, what stayed the same, one comparison, and what a reader can do now. Take those from the collected items and the pages you opened. Write each fact once.

Use the words a person would say. One fact per sentence. If a number needs a definition, give it in the same sentence. Do not invent a quote, a score, or a reaction to make the piece longer.

Put a link on the source's name. Do not end with a source list, a summary, or a heading that repeats the opening.

## Pictures

Use a real picture from the source page or the collected item. `gif`, `jpg`, `jpeg`, `png`, and `webp` are all usable. Keep the file the source published. Do not draw or generate a replacement.

When news-radar can extract that page, keep the pictures it already wrote as `![说明](https://...)`.

Set `cover` to one `https` picture. Prefer a still image for the cover. A `gif` stays in the body. Put each body picture on its own line, after the sentence it shows:

```markdown
![图里是什么](https://example.com/a.jpg)
```

Leave `cover` empty only when the sources have no picture.

## Publish

```bash
pnpm exec tsx .claude/skills/write-news/scripts/publish.ts --markdown path.md --platforms toutiao
```

The file may start with `title`, `author`, and `cover` frontmatter. The command first stores the manuscript. After that request finishes, it opens the online desk at `${radarBase()}/zh/dashboard/publish?job=<id>`: `https://social.nowpub.cn/zh/dashboard/publish?job=<id>` in this repo, because `.env` sets `NEWS_RADAR_URL`. That page runs its own publish action: it loads the manuscript, sends the options saved on the desk, and hands the draft to the extension. Stop there. Do not publish through Chrome DevTools or by operating the editor. `--submit toutiao` puts that platform in `submitIds` so the extension clicks the final publish control. Without `--submit`, the job is fill only. `--kind` defaults to `article`. A saved cover choice that needs an image stops on the desk when the manuscript has no cover. `--dry-run` prints the online desk URL with a placeholder job id and does not enqueue it.
