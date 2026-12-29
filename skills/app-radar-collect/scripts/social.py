#!/usr/bin/env python3
"""Shared Reddit filtering and supplementary collection planning."""
import argparse, datetime, html, json, os, re, sys, time, tempfile, urllib.request, urllib.error
sys.dont_write_bytecode = True
from common import expand, ensure_parent, positive_int, positive_float, inside_skill

TZ8 = datetime.timezone(datetime.timedelta(hours=8))
SPAM_RE = re.compile(r"\b(hiring|for hire|promo code|referral|giveaway|crypto pump|casino|gambling)\b|互关", re.I)
PAIN_RE = re.compile(
    r"wish (there|i|it|they)|is there (a|an|any) (tool|app|way|alternative)|looking for (a|an|any) (tool|app|alternative)|"
    r"alternative to|alternatives to|recommend (a|an|me)|frustrat|annoy|pain ?point|missing feature|would pay|"
    r"idea|built|launched|aso|geo|seo|app store|mrr|revenue|monetiz", re.I)

HOT_SUBS = ["SideProject", "SomebodyMakeThis", "AppIdeas", "SaaS", "productivity", "iosapps", "macapps",
            "SEO", "TechSEO", "AppBusiness", "ASO"]
BRIEF_SUBS = ["SomebodyMakeThis", "AppIdeas", "SideProject", "iosapps", "macapps", "SaaS"]
EXCLUDE = ' -is:retweet -is:reply -互关 -蓝V互关 -"let\'s connect" -giveaway'
HOT_QUERIES = [
    {"category": "独立开发与 App 产品",
     "query": '("indie hacker" OR "indie dev" OR "build in public" OR "solo founder" OR "ios app" OR "mac app" OR "MRR" OR "独立开发" OR "独立开发者" OR "出海产品")' + EXCLUDE},
    {"category": "ASO / GEO / SEO 增长",
     "query": '(ASO OR "App Store Optimization" OR GEO OR "Generative Engine Optimization" OR "AI SEO" OR SEO) (app OR apps OR SaaS OR startup OR traffic OR 独立站 OR 独立开发 OR 流量 OR 获客)' + EXCLUDE},
    {"category": "用户痛点与求工具",
     "query": '("wish there was an app" OR "wish there was a tool" OR "is there an app" OR "is there a tool" OR "有没有一个" OR "求推荐 App")' + EXCLUDE},
]
BRIEF_QUERIES = [
    {"category": "用户痛点与求工具",
     "query": '("wish there was an app" OR "is there an app for" OR "is there a tool" OR "looking for an app" OR "alternative to") -is:retweet -is:reply'},
    {"category": "中文用户需求与独立产品发布",
     "query": '("求推荐 App" OR "有没有软件" OR "独立开发" OR "I built an app" OR "I launched my app") -is:retweet -is:reply'},
]

def iso_utc(dt):
    return dt.astimezone(datetime.timezone.utc).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")

def plan(mode):
    end = datetime.datetime.now(datetime.timezone.utc)
    start = end - datetime.timedelta(hours=24)
    subs = HOT_SUBS if mode == "hot" else BRIEF_SUBS
    return {
        "window": {"start_time": iso_utc(start), "end_time": iso_utc(end),
                   "start_utc8": start.astimezone(TZ8).strftime("%Y-%m-%d %H:%M"),
                   "end_utc8": end.astimezone(TZ8).strftime("%Y-%m-%d %H:%M")},
        "x": {"sort_order": "relevancy" if mode == "hot" else "recency", "max_results": 25,
              "queries": HOT_QUERIES if mode == "hot" else BRIEF_QUERIES},
        "reddit": {"mode": mode,
                   "urls": {s: f"https://www.reddit.com/r/{s}/top.json?t=day&limit=25" for s in subs}},
    }

def clean(s, n=200):
    s = html.unescape(s or "")
    s = re.sub(r"https?://\S+", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"

def parse_listing(raw_text):
    """Accept raw Reddit Listing JSON or a web-fetch wrapper around it."""
    return parse_listing_detail(raw_text)[0]

def parse_listing_detail(raw_text):
    dec = json.JSONDecoder()
    idx = raw_text.find("{")
    attempts = 0
    while idx != -1 and attempts < 20:
        attempts += 1
        try:
            obj, _ = dec.raw_decode(raw_text, idx)
            if isinstance(obj, dict) and isinstance(obj.get("data"), dict) and isinstance(obj["data"].get("children"), list):
                return obj["data"]["children"], False
        except ValueError:
            pass
        idx = raw_text.find("{", idx + 1)

    # Web-fetch tools may truncate large responses. Keep only complete post objects.
    listing = re.search(r'\{\s*"kind"\s*:\s*"Listing"', raw_text)
    children = re.search(r'"children"\s*:\s*\[', raw_text[listing.end():]) if listing else None
    if children:
        pos = listing.end() + children.end()
        recovered = []
        while pos < len(raw_text):
            while pos < len(raw_text) and raw_text[pos] in " \t\r\n,":
                pos += 1
            try:
                obj, end = dec.raw_decode(raw_text, pos)
            except ValueError:
                break
            if not isinstance(obj, dict):
                break
            if obj.get("kind") == "t3":
                recovered.append(obj)
            pos = end
        if recovered:
            return recovered, True
    raise ValueError("not a Reddit Listing JSON")

def filter_reddit(files, mode, output, hours=24.0, limit=0, min_comments=10, max_bytes=10000, extra_errors=None):
    now = time.time()
    cutoff = now - hours * 3600.0
    limit = limit or (16 if mode == "hot" else 15)
    seen = set()
    total_raw = 0
    dropped = {"stickied": 0, "old": 0, "spam": 0, "dup": 0}
    items, errors = [], list(extra_errors or [])
    valid = 0
    warnings = []

    for path in files:
        try:
            with open(expand(path), encoding="utf-8", errors="replace") as f:
                children, truncated = parse_listing_detail(f.read())
            valid += 1
            if truncated:
                warnings.append({"source": os.path.basename(path), "warning": "Truncated Reddit JSON; recovered complete posts only", "recovered": len(children)})
        except (OSError, ValueError) as e:
            errors.append(f"{path}: {e}")
            continue
        for ch in children:
            d = ch.get("data") if isinstance(ch, dict) else None
            if not isinstance(d, dict):
                continue
            total_raw += 1
            pid = d.get("id") or ""
            if not pid or pid in seen:
                dropped["dup"] += 1
                continue
            seen.add(pid)
            if d.get("stickied") or d.get("removed_by_category"):
                dropped["stickied"] += 1
                continue
            created = d.get("created_utc") or 0
            if not isinstance(created, (int, float)) or not created or created < cutoff or created > now:
                dropped["old"] += 1
                continue
            title = clean(d.get("title") or "", 140)
            body = clean(d.get("selftext") or "", 200)
            if SPAM_RE.search(title):
                dropped["spam"] += 1
                continue
            ups = int(d.get("ups") or d.get("score") or 0)
            nc = int(d.get("num_comments") or 0)
            sub = d.get("subreddit") or ""
            perm = d.get("permalink") or f"/r/{sub}/comments/{pid}/"
            url = "https://www.reddit.com" + perm if perm.startswith("/") else perm
            dt8 = datetime.datetime.fromtimestamp(created, TZ8).strftime("%Y-%m-%d %H:%M")
            if mode == "hot":
                score = nc * 2.5 + ups * 0.4 + (15 if nc >= min_comments else 0) + (8 if PAIN_RE.search(title + " " + body) else 0)
            else:
                score = (20 if PAIN_RE.search(title + " " + body) else 0) + nc * 1.5 + ups * 0.3
            items.append({"id": pid, "sub": sub, "title": title, "url": url,
                          "created_utc8": dt8, "ups": ups, "comments": nc, "snippet": body, "_s": score})

    items.sort(key=lambda x: (-x["_s"], -x["comments"], -x["ups"]))
    picked, per_sub = [], {}
    for x in items:
        if per_sub.get(x["sub"], 0) >= 4:
            continue
        picked.append(x)
        per_sub[x["sub"]] = per_sub.get(x["sub"], 0) + 1
        if len(picked) >= limit:
            break
    picked_ids = {x["id"] for x in picked}
    for x in items:
        if len(picked) >= limit:
            break
        if x["id"] not in picked_ids:
            picked.append(x)
            picked_ids.add(x["id"])
    for x in picked:
        x.pop("_s", None)
        if not x["snippet"]:
            x.pop("snippet")

    out = {"mode": mode, "window_hours": hours,
           "generated_utc8": datetime.datetime.now(TZ8).strftime("%Y-%m-%d %H:%M"),
           "raw_posts_read": total_raw, "kept": len(picked), "dropped": dropped, "posts": picked}
    if warnings:
        out["warnings"] = warnings
    if errors:
        out["errors"] = [{"source": os.path.basename(e.split(": ", 1)[0]), "error": e.split(": ", 1)[-1][:160]} for e in errors[:15]]

    def serialize():
        out["kept"] = len(out["posts"])
        return json.dumps(out, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    data = serialize()
    for n in (140, 90, 0):
        if len(data) <= max_bytes:
            break
        for p in out["posts"]:
            if n == 0:
                p.pop("snippet", None)
            elif p.get("snippet"):
                p["snippet"] = clean(p["snippet"], n)
        data = serialize()
    while len(data) > max_bytes and out["posts"]:
        out["posts"].pop()
        data = serialize()
    if len(data) > max_bytes:
        raise ValueError("--max-bytes is too small for the output metadata")

    result = {"ok": valid > 0, "output": output if valid else None, "raw": total_raw,
              "kept": len(out["posts"]), "dropped": dropped}
    if warnings:
        result["warnings"] = warnings
    if errors:
        result["errors"] = errors
    if not valid:
        result["error"] = "No valid Reddit data. Save fresh Reddit Listing JSON with a web-fetch tool and pass those files."
        return result
    ensure_parent(output)
    with open(output, "wb") as f:
        f.write(data)
    result["bytes"] = len(data)
    return result

def add_reddit_options(ap, filenames="reddit_files"):
    ap.add_argument(filenames, nargs="*", metavar="FILE", help="saved Reddit Listing JSON files from this run")
    ap.add_argument("--reddit-dir", help="read all .json and .txt files directly inside this directory")
    ap.add_argument("--fetch-reddit", action="store_true", help="also try fetching public Reddit JSON directly")
    ap.add_argument("--reddit-limit", type=positive_int, default=0, help="max Reddit posts (default: 16 hot, 15 brief)")
    ap.add_argument("--print-plan", action="store_true", help="print current X queries, time window and Reddit URLs; write nothing")

def gather_files(ap, args, filenames="reddit_files"):
    files = [expand(p) for p in getattr(args, filenames)]
    if args.reddit_dir:
        d = expand(args.reddit_dir)
        if not os.path.isdir(d):
            ap.error("--reddit-dir does not exist: " + d)
        found = [os.path.join(d, n) for n in sorted(os.listdir(d))
                 if n.endswith((".json", ".txt")) and os.path.isfile(os.path.join(d, n))]
        if not found and not files and not args.fetch_reddit:
            ap.error("--reddit-dir contains no .json or .txt files")
        files.extend(found)
    return list(dict.fromkeys(files))

def fetch_reddit(mode, data_dir):
    """Fetch public listings sequentially; stop early if Reddit denies access."""
    base = os.path.join(data_dir, "reddit_raw")
    os.makedirs(base, exist_ok=True)
    stamp = datetime.datetime.now(TZ8).strftime("%Y%m%d-%H%M%S-")
    run_dir = tempfile.mkdtemp(prefix=stamp, dir=base)
    files, errors = [], []
    denied = None
    for sub, url in plan(mode)["reddit"]["urls"].items():
        if denied:
            errors.append(f"{sub}: skipped after Reddit returned {denied}")
            continue
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "app-radar-collect/1.0 (public research)"})
            with urllib.request.urlopen(req, timeout=15) as r:
                body = r.read().decode("utf-8")
            parse_listing(body)
            p = os.path.join(run_dir, f"raw_{sub}.json")
            with open(p, "w", encoding="utf-8") as f:
                f.write(body)
            files.append(p)
        except urllib.error.HTTPError as e:
            errors.append(f"{sub}: HTTP {e.code}")
            if e.code in (401, 403, 429):
                denied = f"HTTP {e.code}"
        except Exception as e:
            errors.append(f"{sub}: {type(e).__name__}: {e}")
    return files, errors
