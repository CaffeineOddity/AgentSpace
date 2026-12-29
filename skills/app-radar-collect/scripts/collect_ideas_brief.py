#!/usr/bin/env python3
"""Daily App ideas collector for six platforms, with Reddit filtering."""
import argparse, datetime, html, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
sys.dont_write_bytecode = True
from common import add_common, setup_paths, ensure_parent, expand, positive_int, positive_float
from social import add_reddit_options, gather_files, fetch_reddit, filter_reddit, plan

BASE = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.abspath(os.path.join(os.getcwd(), "data", "ideas-brief"))
WRITE_CACHE = True
TZ8 = datetime.timezone(datetime.timedelta(hours=8))
UA_BROWSER = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

HN_PHRASE_RE = re.compile(
    r"wish (there (was|were)|i (could|had)|it (had|could)|they (had|would))|is there (a|an|any) (good |simple |free )?(tool|app|alternative|service|software|way to)|"
    r"looking for (a|an|any) (good |simple |free )?(tool|app|alternative|service|software)|alternatives? to (?!making|being|doing|having|getting)|recommend (a|an|me)|"
    r"any (good )?(tool|app)s? (that|for|to)|would pay for|does anyone know (of )?(a|an) (tool|app)", re.I)
HN_PRODUCT_RE = re.compile(r"\b(tools?|apps?|software|self-host\w*|open[- ]source|saas|workflow|extension|plugin|service|platform|alternative)\b", re.I)
HN_META_RE = re.compile(r"^\s*(tell hn|ask hn: (who is hiring|freelancer|how old|what are you working on)|who wants to be hired|freelancer\? seeking)", re.I)

PAIN_RE = re.compile(
    r"wish (there|i|it|they)|is there (a|an|any) (tool|app|way|alternative)|looking for (a|an|any) (tool|app|alternative)|"
    r"alternative to|alternatives to|recommend (a|an|me)|any (tool|app) (that|for|to)|frustrat|annoy|pain ?point|"
    r"hate (that|when)|missing feature|deal ?breaker|can'?t find|no way to|would pay|"
    r"有没有|求推荐|推荐一?[个款]|有什么.{0,6}(工具|软件|app|应用)|替代品?|替代方案|难用|不好用|吐槽|痛点|希望.{0,8}(功能|支持)|找不到",
    re.I)
LOWINFO_RE = re.compile(
    r"^\W*(crash\w*|crashes|it crashes|keeps crashing|闪退|崩溃|bad|terrible|awful|worst app|scam|useless|garbage|trash|stupid|sucks?|"
    r"垃圾|骗人|差评)\W*$", re.I)
CRASH_RE = re.compile(r"crash|freeze|freezes|闪退|崩溃|卡死", re.I)
FEATURE_RE = re.compile(
    r"subscription|paywall|price|pricing|expensive|update|feature|search|sync|export|import|widget|offline|account|login|"
    r"notif|filter|sort|folder|backup|icloud|layout|ui\b|editor|missing|remove[d]?|can'?t|cannot|doesn'?t|won'?t|no longer|"
    r"wish|please add|bring back|option|setting|"
    r"订阅|付费|收费|会员|更新|功能|搜索|同步|导出|导入|小组件|登录|账号|通知|排序|备份|界面|找不到|希望|建议|不能|无法",
    re.I)
SPAM_RE = re.compile(r"casino|gambl|slot machine|betting|loan|crypto pump|porn|xxx|博彩|贷款|色情", re.I)

def log(*a):
    print(*a, file=sys.stderr, flush=True)

def get(url, timeout=20, headers=None, tries=2):
    h = {"User-Agent": UA_BROWSER, "Accept-Language": "en-US,en;q=0.9"}
    if headers:
        h.update(headers)
    last = None
    for t in range(tries):
        try:
            req = urllib.request.Request(url, headers=h)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            last = f"HTTP {e.code}"
            if e.code in (401, 403, 404, 429):
                return e.code, ""
        except Exception as e:
            last = f"{type(e).__name__}: {e}"
        time.sleep(1.5 * (t + 1))
    raise RuntimeError(last or "unknown error")

def strip_html(s):
    s = re.sub(r"<(p|/p|br)[^>]*>", " ", s or "")
    s = re.sub(r"<[^>]+>", "", s)
    return html.unescape(s)

def clean(s, n):
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", s or "")
    s = re.sub(r"\s+", " ", strip_html(s)).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"

def pmap(fn, items, workers=8):
    with ThreadPoolExecutor(workers) as ex:
        return list(ex.map(fn, items))

# ---------------- Hacker News ----------------
def collect_hn(hours):
    since = int(time.time() - hours * 3600)
    status = {"source": "Hacker News", "ok": False, "fetched": 0, "kept": 0, "errors": []}
    items = {}

    def q(params):
        url = "https://hn.algolia.com/api/v1/search_by_date?" + urllib.parse.urlencode(params)
        try:
            st, body = get(url, timeout=20)
            if st != 200:
                status["errors"].append(f"{params}: HTTP {st}"); return []
            return json.loads(body).get("hits", [])
        except Exception as e:
            status["errors"].append(f"{params}: {e}"); return []

    jobs = [
        ("ask", {"tags": "ask_hn", "numericFilters": f"created_at_i>{since}", "hitsPerPage": 100}),
        ("show", {"tags": "show_hn", "numericFilters": f"created_at_i>{since}", "hitsPerPage": 100}),
    ]
    for phrase in ["wish there was", "is there a tool", "looking for a tool", "alternative to", "is there an app", "recommend a tool"]:
        jobs.append(("pain", {"query": f'"{phrase}"', "tags": "comment", "numericFilters": f"created_at_i>{since}", "hitsPerPage": 100}))
        jobs.append(("pain", {"query": f'"{phrase}"', "tags": "story", "numericFilters": f"created_at_i>{since}", "hitsPerPage": 50}))

    results = pmap(lambda j: (j[0], q(j[1])), jobs, 6)
    ask_all, show_all, pain = [], [], []
    for kind, hits in results:
        status["fetched"] += len(hits)
        for h in hits:
            if kind == "ask":
                ask_all.append(h)
            elif kind == "show":
                show_all.append(h)
            else:
                pain.append(h)

    out = []
    seen = set()

    def add(h, kind, score, snippet):
        oid = str(h.get("objectID"))
        if oid in seen:
            return
        seen.add(oid)
        is_comment = "comment" in (h.get("_tags") or [])
        story_id = h.get("story_id") or oid
        title = h.get("title") or h.get("story_title") or ""
        out.append({
            "kind": kind, "title": clean(title, 140),
            "url": h.get("url") or f"https://news.ycombinator.com/item?id={story_id}",
            "hn_url": f"https://news.ycombinator.com/item?id={oid}",
            "points": h.get("points"), "comments": h.get("num_comments"),
            "created": (h.get("created_at") or "")[:16].replace("T", " ") + "Z",
            "snippet": clean(snippet, 220), "_s": score,
        })

    for h in pain:
        text = h.get("comment_text") or h.get("story_text") or h.get("title") or ""
        plain = strip_html(text)
        m = HN_PHRASE_RE.search(plain)
        if not m:
            continue
        if SPAM_RE.search(plain):
            continue
        window = plain[max(0, m.start() - 150): m.end() + 200]
        if not HN_PRODUCT_RE.search(window):
            continue
        if len(plain) < 40:
            continue
        start = max(0, m.start() - 60)
        start = max(0, (m.start() if m else 0) - 60)
        sc = 3 + min(len(plain) / 300, 2) + (1.5 if re.search(r"\b(tool|app|software)s?\b", window, re.I) else 0) + (1 if "?" in window else 0)
        add(h, "pain_comment" if h.get("comment_text") else "pain_story", sc, plain[start:])

    def story_score(h):
        return (h.get("points") or 0) + 1.5 * (h.get("num_comments") or 0)

    asks = sorted(ask_all, key=story_score, reverse=True)
    for h in asks:
        if HN_META_RE.search(h.get("title") or ""):
            continue
        t = (h.get("title") or "") + " " + (h.get("story_text") or "")
        boost = 2 if PAIN_RE.search(t) or re.search(r"tool|app|workflow|software|setup", t, re.I) else 0
        add(h, "ask_hn", 1 + boost + min(story_score(h) / 50, 3), h.get("story_text") or h.get("title") or "")
    shows = sorted(show_all, key=story_score, reverse=True)
    for h in shows[:40]:
        if SPAM_RE.search(h.get("title") or ""):
            continue
        add(h, "show_hn", 0.5 + min(story_score(h) / 60, 3), h.get("story_text") or h.get("title") or "")

    # at most 2 pain items per HN story
    per_story = {}
    dedup = []
    for x in sorted(out, key=lambda x: -x["_s"]):
        if x["kind"].startswith("pain"):
            k = x.get("url")
            if per_story.get(k, 0) >= 2:
                continue
            per_story[k] = per_story.get(k, 0) + 1
        dedup.append(x)
    out = dedup
    out.sort(key=lambda x: -x["_s"])
    # balance kinds: up to 7 pain, 5 ask, 4 show, then fill
    quota = {"pain_comment": 7, "pain_story": 7, "ask_hn": 6, "show_hn": 4}
    picked, counts = [], {}
    for x in out:
        k = "pain" if x["kind"].startswith("pain") else x["kind"]
        lim = 7 if k == "pain" else quota[k]
        if counts.get(k, 0) < lim:
            picked.append(x); counts[k] = counts.get(k, 0) + 1
        if len(picked) >= 15:
            break
    for x in out:
        if len(picked) >= 15:
            break
        if x not in picked:
            picked.append(x)
    for x in picked:
        x.pop("_s", None)
        if x["kind"] != "show_hn" and x["url"] == x["hn_url"]:
            x.pop("url", None)
    status["ok"] = status["fetched"] > 0
    status["kept"] = len(picked)
    status["breakdown"] = {"ask_hn_24h": len(ask_all), "show_hn_24h": len(show_all)}
    return picked, status

# ---------------- App Store reviews ----------------
def collect_appstore():
    status = {"source": "App Store reviews", "ok": False, "fetched": 0, "kept": 0, "errors": []}
    apps = {}
    try:
        with open(os.path.join(BASE, "appstore_apps.json"), encoding="utf-8") as f:
            apps = json.load(f)
    except Exception as e:
        status["errors"].append(f"app list: {e}")
    if not apps:
        return [], status

    cache_path = os.path.join(DATA_DIR, "appstore_reviews_cache.json")
    try:
        cache = json.load(open(cache_path, encoding="utf-8"))
    except Exception:
        cache = {}
    cache_reviews = cache.get("reviews", {})
    variants = [
        ("https://itunes.apple.com/rss/customerreviews/page={p}/id={aid}/sortby=mostrecent/json?cc=us", "Python-urllib/3.13"),
        ("https://itunes.apple.com/us/rss/customerreviews/page={p}/id={aid}/sortby=mostrecent/json", "Python-urllib/3.13"),
        ("https://itunes.apple.com/rss/customerreviews/page={p}/id={aid}/sortby=mostrecent/json?cc=us", UA_BROWSER),
    ]

    def one(job):
        name, aid, p = job
        err = None
        for attempt in range(3):
            for tpl, ua in variants:
                url = tpl.format(p=p, aid=aid)
                try:
                    st, body = get(url, timeout=25, headers={"User-Agent": ua}, tries=1)
                    if st != 200:
                        err = f"HTTP {st}"; continue
                    ents = (json.loads(body).get("feed") or {}).get("entry") or []
                    if isinstance(ents, dict):
                        ents = [ents]
                    ents = [e for e in ents if "im:rating" in e]
                    if ents:
                        return name, aid, p, ents, None
                except Exception as e:
                    err = str(e)
            time.sleep(1.0 + attempt)
        return name, aid, p, [], err

    jobs = [(name, aid, p) for name, aid in apps.items() for p in (1, 2)]
    raw_by_app = {}
    for name, aid, p, ents, err in pmap(one, jobs, 4):
        if err:
            status["errors"].append(f"{name} p{p}: {err}")
        raw_by_app.setdefault(name, {"id": aid, "entries": []})
        raw_by_app[name]["entries"].extend(ents)

    def entry_to_rev(name, aid, e):
        try:
            rating = int(e["im:rating"]["label"])
        except Exception:
            return None
        return {
            "app": name, "id": aid, "rating": rating,
            "date": (e.get("updated") or {}).get("label", ""),
            "review_id": (e.get("id") or {}).get("label", ""),
            "title": (e.get("title") or {}).get("label", ""),
            "content": (e.get("content") or {}).get("label", ""),
        }

    revs = []
    live_apps, cached_apps, failed_apps = [], [], []
    nowiso = datetime.datetime.now(TZ8).isoformat(timespec="seconds")
    for name, aid in apps.items():
        ents = raw_by_app.get(name, {}).get("entries", [])
        status["fetched"] += len(ents)
        if ents:
            live_apps.append(name)
            app_revs = [r for r in (entry_to_rev(name, aid, e) for e in ents) if r]
            # merge with cached reviews for this app (RSS only exposes recent pages; cache widens pool)
            known = {r["review_id"] for r in app_revs}
            for r in cache_reviews.get(name, {}).get("items", []):
                if r.get("review_id") not in known:
                    app_revs.append(r)
            cache_reviews[name] = {"fetchedAt": nowiso, "items": sorted(app_revs, key=lambda r: r.get("date", ""), reverse=True)[:200]}
            revs.extend(app_revs)
        elif cache_reviews.get(name, {}).get("items"):
            cached_apps.append(name)
            revs.extend(cache_reviews[name]["items"])
        else:
            failed_apps.append(name)
    if WRITE_CACHE:
        try:
            os.makedirs(DATA_DIR, exist_ok=True)
            with open(cache_path + ".tmp", "w", encoding="utf-8") as f:
                json.dump({"updatedAt": nowiso, "reviews": cache_reviews}, f, ensure_ascii=False)
            os.replace(cache_path + ".tmp", cache_path)
        except Exception as e:
            status["errors"].append(f"cache write: {e}")
    status["liveApps"] = len(live_apps)
    if cached_apps:
        status["fallbackApps"] = {"fromCache": cached_apps,
                                  "cacheFetchedAt": {n: cache_reviews[n].get("fetchedAt") for n in cached_apps}}
        status["note"] = ("Apple review RSS returned empty or failed feeds for some apps; "
                          "those apps use the last cached reviews, so their newest reviews may lag.")
    if failed_apps:
        status["failedApps"] = failed_apps
    revs = [r for r in revs if isinstance(r.get("rating"), int) and 1 <= r["rating"] <= 3]
    for r in revs:
        if not r.get("date"):
            r["date"] = r.get("updated", "")
    status["low_star_total"] = len(revs)

    scored = []
    seen_ids = set()
    for r in revs:
        if r["review_id"] in seen_ids:
            continue
        seen_ids.add(r["review_id"])
        txt = (r["title"] + ". " + r["content"]).strip()
        body = r["content"].strip()
        if len(body) < 60 or LOWINFO_RE.match(body):
            continue
        if CRASH_RE.search(body) and len(body) < 140 and not FEATURE_RE.search(body):
            continue
        feats = len(set(m.group(0).lower() for m in FEATURE_RE.finditer(txt)))
        if feats == 0 and len(body) < 160:
            continue
        s = feats * 1.5 + min(len(body) / 150, 3) + (0.5 if PAIN_RE.search(txt) else 0) - (0.5 if r["rating"] == 3 else 0)
        try:
            dt = datetime.datetime.fromisoformat(r["date"])
            age = (datetime.datetime.now(dt.tzinfo) - dt).days
        except Exception:
            age = 999
        r["_age"] = age
        s += 4 if age <= 3 else 3 if age <= 7 else 1.5 if age <= 14 else 0 if age <= 30 else -3 if age <= 90 else -6
        scored.append((s, r))
    scored.sort(key=lambda x: (x[0], x[1]["date"]), reverse=True)

    # diversify: max 3 per app first pass
    picked, per_app = [], {}
    for s, r in scored:
        if per_app.get(r["app"], 0) >= 3:
            continue
        picked.append(r); per_app[r["app"]] = per_app.get(r["app"], 0) + 1
        if len(picked) >= 18:
            break
    for s, r in scored:
        if len(picked) >= 18:
            break
        if r not in picked and per_app.get(r["app"], 0) < 4 and r.get("_age", 999) <= 60:
            picked.append(r); per_app[r["app"]] = per_app.get(r["app"], 0) + 1
    picked.sort(key=lambda r: r["date"], reverse=True)
    out = []
    for r in picked:
        out.append({"app": r["app"], "id": r["id"], "rating": r["rating"], "date": r["date"][:10],
                    "review_id": r["review_id"], "title": clean(r["title"], 80), "text": clean(r["content"], 240),
                    "app_url": f"https://apps.apple.com/us/app/id{r['id']}"})
    status["ok"] = status["fetched"] > 0
    status["kept"] = len(out)
    return out, status

# ---------------- Chrome Web Store ----------------
def cws_reviews_from_html(h):
    out = []
    for m in re.finditer(r"AF_initDataCallback\(\{key: 'ds:\d+'.*?data:(.*?), sideChannel", h, re.S):
        try:
            d = json.loads(m.group(1))
        except Exception:
            continue
        if not (isinstance(d, list) and len(d) >= 2 and isinstance(d[1], list)):
            continue
        for r in d[1]:
            try:
                if isinstance(r, list) and len(r) > 4 and isinstance(r[2], int) and isinstance(r[3], str):
                    ts = r[4][0] if isinstance(r[4], list) and r[4] else None
                    out.append({"review_id": r[0], "rating": r[2], "text": r[3], "ts": ts})
            except Exception:
                pass
        if out:
            break
    name = None
    t = re.search(r"<title>\s*(?:Reviews:\s*)?(.*?)\s*(?:- Chrome Web Store)?\s*</title>", h, re.S)
    if t:
        name = html.unescape(t.group(1)).strip() or None
    return name, out

def collect_cws(hours):
    status = {"source": "Chrome Web Store", "ok": False, "fetched": 0, "kept": 0, "errors": []}
    try:
        exts = json.load(open(os.path.join(BASE, "cws_exts.json"), encoding="utf-8"))
    except Exception as e:
        status["errors"].append(f"cws_exts.json: {e}")
        return [], status

    def one(item):
        eid, slug = item
        url = f"https://chromewebstore.google.com/detail/{slug}/{eid}/reviews?hl=en"
        try:
            st, body = get(url, timeout=25)
            if st != 200:
                return eid, slug, None, [], f"HTTP {st}"
            name, revs = cws_reviews_from_html(body)
            return eid, slug, name, revs, None
        except Exception as e:
            return eid, slug, None, [], str(e)

    now = time.time()
    cands = []
    names = {}
    for eid, slug, name, revs, err in pmap(one, list(exts.items()), 6):
        if err:
            status["errors"].append(f"{eid}: {err}")
        status["fetched"] += len(revs)
        nm = name or urllib.parse.unquote(slug).replace("-", " ")
        names[eid] = nm
        for r in revs:
            if r["rating"] > 3:
                continue
            txt = (r["text"] or "").strip()
            if len(txt) < 40 or LOWINFO_RE.match(txt):
                continue
            age_d = (now - r["ts"]) / 86400 if r["ts"] else None
            feats = len(set(m.group(0).lower() for m in FEATURE_RE.finditer(txt)))
            s = feats * 1.5 + min(len(txt) / 150, 3)
            if age_d is not None:
                s += 3 if age_d <= 7 else 1.5 if age_d <= 30 else 0
            cands.append((s, {"ext": nm, "ext_id": eid, "rating": r["rating"],
                              "date": datetime.datetime.fromtimestamp(r["ts"], TZ8).date().isoformat() if r["ts"] else None,
                              "ageDays": int(age_d) if age_d is not None else None,
                              "text": clean(txt, 220),
                              "url": f"https://chromewebstore.google.com/detail/{eid}/reviews"}))
    cands.sort(key=lambda x: -x[0])
    picked, per = [], {}
    for s, r in cands:
        if per.get(r["ext_id"], 0) >= 2:
            continue
        picked.append(r); per[r["ext_id"]] = per.get(r["ext_id"], 0) + 1
        if len(picked) >= 14:
            break
    recent7 = sum(1 for r in picked if r["ageDays"] is not None and r["ageDays"] <= 7)
    status["ok"] = status["fetched"] > 0
    status["kept"] = len(picked)
    status["note"] = f"CWS pages embed only the ~10 most relevant reviews per extension; {recent7} kept reviews are <=7 days old"
    return picked, status

# ---------------- V2EX ----------------
def collect_v2ex(hours):
    status = {"source": "V2EX", "ok": False, "fetched": 0, "kept": 0, "errors": []}
    nodes = ["qna", "apple", "create", "programmer", "macos", "iphone", "share"]
    now = time.time()

    def one(node):
        try:
            st, body = get(f"https://www.v2ex.com/api/topics/show.json?node_name={node}", timeout=20)
            if st != 200:
                return node, [], f"HTTP {st}"
            return node, json.loads(body), None
        except Exception as e:
            return node, [], str(e)

    topics = {}
    for node, lst, err in pmap(one, nodes, 4):
        if err:
            status["errors"].append(f"{node}: {err}")
        status["fetched"] += len(lst)
        for t in lst:
            topics[t.get("id")] = t
    status["api_note"] = "V2EX public API returns only the latest ~10-20 topics per node"

    cands = []
    for t in topics.values():
        created = t.get("created") or 0
        age_h = (now - created) / 3600
        if age_h > hours:
            continue
        title = t.get("title") or ""
        content = t.get("content") or ""
        text = title + " " + content
        if SPAM_RE.search(text):
            continue
        node = (t.get("node") or {}).get("name", "")
        s = 0
        if PAIN_RE.search(text):
            s += 3
        if re.search(r"工具|软件|app|应用|插件|效率|AI|mac|iphone|笔记|同步", text, re.I):
            s += 1.5
        if node in ("create", "qna"):
            s += 1
        s += min((t.get("replies") or 0) / 10, 2)
        tool_rel = re.search(r"工具|软件|軟體|app|应用|插件|效率|笔记|同步|客户端|开源|mac|iphone|ios|android|windows|AI|脚本|自动化|网站|产品", text, re.I)
        if not tool_rel:
            continue
        if s < 2.5:
            continue
        if node in ("programmer", "share", "apple") and not PAIN_RE.search(text) and node != "create":
            if not re.search(r"工具|软件|app|应用|插件", title, re.I):
                continue
        cands.append((s, {"title": clean(title, 120), "url": t.get("url"), "node": node, "replies": t.get("replies"),
                          "created": datetime.datetime.fromtimestamp(created, TZ8).strftime("%m-%d %H:%M"),
                          "snippet": clean(content, 200)}))
    cands.sort(key=lambda x: -x[0])
    out = [c for _, c in cands[:14]]
    status["ok"] = status["fetched"] > 0
    status["kept"] = len(out)
    status["topics_in_window"] = sum(1 for t in topics.values() if (now - (t.get("created") or 0)) / 3600 <= hours)
    return out, status

# ---------------- GitHub Trending ----------------
GH_DROP_RE = re.compile(r"awesome[- ]|tutorial|course|interview|roadmap|book|cheat ?sheet|leetcode|curriculum|papers?\b|dataset|benchmark list", re.I)
GH_KEEP_RE = re.compile(r"\bapp|tool|agent|ai\b|llm|assistant|cli|desktop|editor|note|video|image|photo|audio|voice|transcri|pdf|browser|extension|self-host|automat|workflow|productiv|generator|chat|ui\b|mobile|ios|android|mac", re.I)

def collect_github():
    status = {"source": "GitHub Trending", "ok": False, "fetched": 0, "kept": 0, "errors": []}
    try:
        st, h = get("https://github.com/trending?since=daily", timeout=25)
        if st != 200:
            status["errors"].append(f"HTTP {st}")
            return [], status
    except Exception as e:
        status["errors"].append(str(e)); return [], status
    repos = []
    for art in h.split('<article class="Box-row">')[1:]:
        m = re.search(r'<h2[^>]*>\s*<a[^>]*href="/([^"]+)"', art)
        if not m:
            continue
        repo = m.group(1)
        d = re.search(r'<p class="col-9[^"]*">(.*?)</p>', art, re.S)
        desc = clean(d.group(1), 200) if d else ""
        lang = re.search(r'itemprop="programmingLanguage">([^<]+)<', art)
        st_today = re.search(r'([\d,]+)\s+stars today', art)
        stars = re.search(r'/stargazers"[^>]*>.*?</svg>\s*([\d,]+)\s*</a>', art, re.S)
        repos.append({"repo": repo, "url": f"https://github.com/{repo}",
                      "stars_today": int(st_today.group(1).replace(",", "")) if st_today else None,
                      "stars": int(stars.group(1).replace(",", "")) if stars else None,
                      "language": lang.group(1).strip() if lang else None, "description": desc})
    status["fetched"] = len(repos)
    scored = []
    for i, r in enumerate(repos):
        text = r["repo"] + " " + r["description"]
        if GH_DROP_RE.search(text) or SPAM_RE.search(text):
            continue
        s = (2 if GH_KEEP_RE.search(text) else 0) + min((r["stars_today"] or 0) / 500, 2) - i * 0.01
        scored.append((s, r))
    scored.sort(key=lambda x: -x[0])
    out = [r for _, r in scored[:15]]
    status["ok"] = len(repos) > 0
    status["kept"] = len(out)
    return out, status

# ---------------- Product Hunt ----------------
def collect_ph(hours):
    status = {"source": "Product Hunt", "ok": False, "fetched": 0, "kept": 0, "errors": []}
    try:
        st, body = get("https://www.producthunt.com/feed", timeout=20)
        if st != 200:
            status["errors"].append(f"HTTP {st}"); status["needs_webfetch"] = True
            return [], status
    except Exception as e:
        status["errors"].append(str(e)); status["needs_webfetch"] = True
        return [], status
    import xml.etree.ElementTree as ET
    try:
        root = ET.fromstring(body)
    except Exception as e:
        status["errors"].append(f"parse: {e}"); status["needs_webfetch"] = True
        return [], status
    ns = {"a": "http://www.w3.org/2005/Atom"}
    now = datetime.datetime.now(datetime.timezone.utc)
    items = []
    for e in root.findall("a:entry", ns):
        status["fetched"] += 1
        pub = e.findtext("a:published", namespaces=ns) or e.findtext("a:updated", namespaces=ns) or ""
        try:
            dt = datetime.datetime.fromisoformat(pub)
        except Exception:
            continue
        age_h = (now - dt).total_seconds() / 3600
        if age_h > max(hours, 24) + 2:
            continue
        link = ""
        for l in e.findall("a:link", ns):
            link = l.get("href") or link
        content = e.findtext("a:content", namespaces=ns) or ""
        first_p = re.search(r"<p>(.*?)</p>", content, re.S)
        items.append({"name": clean(e.findtext("a:title", namespaces=ns) or "", 80),
                      "tagline": clean(first_p.group(1) if first_p else content, 160),
                      "url": link.split("?")[0],
                      "published": dt.astimezone(TZ8).strftime("%m-%d %H:%M")})
    status["ok"] = True
    status["kept"] = len(items[:20])
    status["note"] = "public Atom feed (producthunt.com/feed); no vote counts; homepage leaderboard needs WebFetch"
    return items[:20], status

# ---------------- main ----------------
def shrink(c, path, max_bytes):
    def dump():
        with open(path, "w", encoding="utf-8") as f:
            json.dump(c, f, ensure_ascii=False, separators=(",", ":"))
        return os.path.getsize(path)
    size = dump()
    src = c["sources"]
    steps = [
        lambda: [x.__setitem__("snippet", clean(x.get("snippet"), 160)) for x in src.get("hacker_news", [])],
        lambda: [x.__setitem__("text", clean(x.get("text"), 190)) for x in src.get("app_store_reviews", [])],
        lambda: [x.__setitem__("text", clean(x.get("text"), 170)) for x in src.get("chrome_web_store", [])],
        lambda: src.__setitem__("app_store_reviews", src.get("app_store_reviews", [])[:15]),
        lambda: src.__setitem__("v2ex", src.get("v2ex", [])[:12]),
        lambda: src.__setitem__("github_trending", src.get("github_trending", [])[:12]),
        lambda: [x.__setitem__("snippet", clean(x.get("snippet"), 140)) for x in src.get("v2ex", [])],
        lambda: [x.pop("app_url", None) for x in src.get("app_store_reviews", [])],
        lambda: [x.__setitem__("snippet", clean(x.get("snippet"), 170)) for x in src.get("hacker_news", [])],
        lambda: src.__setitem__("product_hunt", src.get("product_hunt", [])[:12]),
        lambda: [x.__setitem__("text", clean(x.get("text"), 150)) for x in src.get("chrome_web_store", [])],
    ]
    for st in steps:
        if size <= max_bytes:
            break
        st(); size = dump()
    return size

def main():
    global DATA_DIR, WRITE_CACHE
    ap = argparse.ArgumentParser(description="Collect and pre-filter six platforms for the daily App ideas brief; optionally filter saved Reddit JSON.")
    add_common(ap, "ideas-brief")
    add_reddit_options(ap)
    ap.add_argument("--hours", type=positive_float, default=24, help="collection window in hours (default: 24)")
    ap.add_argument("--max-bytes", type=positive_int, default=30000, help="soft size cap for platform candidates (default: 30000)")
    ap.add_argument("--reddit-output", help="Reddit candidate JSON path (default: <data-dir>/reddit_candidates_latest.json)")
    ap.add_argument("--reddit-only", action="store_true", help="only filter the supplied Reddit files; do not recollect other platforms")
    ap.add_argument("--dry-run", action="store_true", help="collect without updating the review cache")
    # Keep compatibility with the original option; collecting six platforms is now the default.
    ap.add_argument("--skip-reddit", action="store_true", help=argparse.SUPPRESS)
    args = ap.parse_args()

    if args.print_plan:
        print(json.dumps(plan("brief"), ensure_ascii=False, indent=2))
        return
    if args.skip_reddit and args.fetch_reddit:
        ap.error("--skip-reddit and --fetch-reddit cannot be combined")
    files = gather_files(ap, args)
    has_reddit = bool(files or args.fetch_reddit)
    if args.reddit_only and not has_reddit:
        ap.error("--reddit-only requires Reddit files, --reddit-dir, or --fetch-reddit")
    if args.reddit_only and args.output and args.reddit_output:
        ap.error("use either --output or --reddit-output with --reddit-only")

    DATA_DIR, out = setup_paths(ap, args, "ideas-brief",
        "candidates_dryrun.json" if args.dry_run else "candidates_latest.json", forbidden=files)
    WRITE_CACHE = not args.dry_run
    reddit_default = "reddit_candidates_dryrun.json" if args.dry_run else "reddit_candidates_latest.json"
    reddit_args = argparse.Namespace(**vars(args))
    reddit_args.output = args.reddit_output or (args.output if args.reddit_only else None)
    _, reddit_out = setup_paths(ap, reddit_args, "ideas-brief", reddit_default, forbidden=files)
    if not args.reddit_only and has_reddit and os.path.realpath(out) == os.path.realpath(reddit_out):
        ap.error("--output and --reddit-output must be different")

    t0 = time.time()
    now = datetime.datetime.now(TZ8)

    def process_reddit():
        errors = []
        inputs = list(files)
        if args.fetch_reddit:
            fetched, errors = fetch_reddit("brief", DATA_DIR)
            inputs.extend(fetched)
        return filter_reddit(inputs, "brief", reddit_out, hours=args.hours, limit=args.reddit_limit, extra_errors=errors)

    if args.reddit_only:
        result = process_reddit()
        print(json.dumps(result, ensure_ascii=False))
        if not result["ok"]:
            sys.exit(2)
        return

    tasks = {
        "hacker_news": lambda: collect_hn(args.hours),
        "app_store_reviews": collect_appstore,
        "chrome_web_store": lambda: collect_cws(args.hours),
        "v2ex": lambda: collect_v2ex(args.hours),
        "github_trending": collect_github,
        "product_hunt": lambda: collect_ph(args.hours),
    }
    results = {}
    def run(name):
        try:
            return name, tasks[name]()
        except Exception as e:
            return name, ([], {"source": name, "ok": False, "fetched": 0, "kept": 0, "errors": [f"crashed: {type(e).__name__}: {e}"]})
    with ThreadPoolExecutor(len(tasks)) as ex:
        for name, (items, st) in ex.map(run, list(tasks)):
            results[name] = (items, st)
    statuses = {k: v[1] for k, v in results.items()}
    reddit_result = process_reddit() if has_reddit else None

    manual = [
        {"source": "X (Twitter)", "how": "X connector search (past 24h pain points / 'wish there was an app' / indie launches)"},
        {"source": "G2", "how": "WebFetch G2 low-star reviews (e.g. Notion/Asana/ClickUp/monday)"},
        {"source": "小红书", "how": "login-walled; only if reachable via WebFetch/browser, otherwise skip and say so"},
    ]
    if not statuses.get("product_hunt", {}).get("ok"):
        manual.insert(0, {"source": "Product Hunt", "how": "WebFetch https://www.producthunt.com/ (today's launches)"})
    if not reddit_result or not reddit_result["ok"]:
        p = plan("brief")
        manual.insert(0, {"source": "Reddit", "how": "Save public Reddit JSON directly to files, then run ideas-brief --reddit-only with those files.",
                          "urls": list(p["reddit"]["urls"].values())})

    c = {
        "brief": "10-platform daily App Ideas brief - pre-filtered candidates",
        "generatedAt": now.isoformat(timespec="seconds") + " (UTC+8)",
        "windowHours": args.hours,
        "sourceStatus": statuses,
        "sources": {k: v[0] for k, v in results.items()},
        "manual_sources": manual,
    }
    ensure_parent(out)
    size = shrink(c, out, args.max_bytes)
    ok = any(st.get("ok") for st in statuses.values())
    summary = {
        "ok": ok, "output": out, "bytes": size, "runtimeSec": round(time.time() - t0, 1),
        "perSource": {k: {"ok": st.get("ok"), "fetched": st.get("fetched"), "kept": st.get("kept"),
                          **({"errors": st["errors"][:3]} if st.get("errors") else {})} for k, st in statuses.items()},
        "manualSources": [m["source"] for m in manual],
    }
    if reddit_result is not None:
        summary["reddit"] = reddit_result
    print(json.dumps(summary, ensure_ascii=False))
    if not ok:
        sys.exit(2)

if __name__ == "__main__":
    main()
