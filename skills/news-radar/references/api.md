# news-radar HTTP API

Base URL is `NEWS_RADAR_URL`, else `NEXT_PUBLIC_BASE_URL`, else `http://localhost:3000`. This repo's `.env` sets `NEWS_RADAR_URL=https://social.nowpub.cn`, so the skill scripts use the online desk by default; `NEXT_PUBLIC_BASE_URL` stays for the local app.

Every call sends `Authorization: Bearer $NEWS_RADAR_TOKEN` and `Content-Type: application/json`. The token is the server env `NEWS_RADAR_TOKEN`. A missing or wrong token is `401`.

Field checks live in `src/news/batch.ts` and `src/lib/news-radar/publish.ts`. This page matches those checks.

## Delete history

`POST /api/news-radar/history/delete`

```json
{ "date": "YYYY-MM-DD" }
```

Deletes rows whose collected Shanghai date is that day or earlier. The date cannot be after today. Success: `{ "date", "deleted" }`.

The default date is `newsHistoryCutoffDate()` in `src/news/day.ts`: the Shanghai day before the current day minus five days.

## Insert one news day

`POST /api/news-radar/history`

```json
{
  "date": "YYYY-MM-DD",
  "items": [
    {
      "source": "ithome",
      "externalId": "source id or link",
      "title": "标题",
      "link": "https://example.com/a",
      "description": null,
      "cover": null,
      "mobileUrl": null,
      "hot": 12,
      "publishedAt": "2026-12-11T01:00:00.000Z",
      "category": null
    }
  ]
}
```

- `date` is the Shanghai news day and cannot be after today.
- `source` must be a tab id from `src/news/regions.ts`.
- `link`, and `cover` / `mobileUrl` when set, are `http` or `https`.
- At most 2000 items. The same `source` + `externalId` keeps the last copy.
- A repeat row updates the text and the collected day, and keeps the admin visible flag.
- Today's `date` sets `updatedAt` to now, so `/news` shows the batch. An older `date` is stored at noon and stays off today's list.
- Success: `{ "date", "upserted" }`.

## Publish a manuscript

`POST /api/news-radar/publish`

Body is the desk `publish.handoff` object:

```json
{
  "kind": "article",
  "title": "标题",
  "body": "去掉文首 --- 之后的 Markdown",
  "html": "",
  "cover": "https://example.com/cover.jpg",
  "platformIds": ["wechat"],
  "choices": [
    { "platformId": "wechat", "settingId": "cover", "choiceIds": ["use"] }
  ],
  "submitIds": []
}
```

- `kind` is `article`, `image`, `audio`, or `video`.
- `platformIds` are enabled for that kind. Fit must be `ok` or `truncate` (X over 280 is `truncate` and is still queued). A missing required title or a disabled kind is `400`.
- `submitIds` is the subset that should click the platform's final publish control. Empty means fill only.
- `choices` use that platform's setting and choice ids. `[]` is allowed.
- `cover` is empty, `http(s)`, or a same-site path starting with one `/`.
- Empty `html` is rendered with markdown-nice and `public/publisher/styles/default.css`.
- Success stores `news_publish_job` and returns `{ "id", "status": "queued", "kind", "title", "platformIds", "submitIds", "fits" }`. The desk page `/zh/dashboard/publish?job=<id>` loads that row.
