#!/usr/bin/env python3
"""App Store daily new-app and chart-change collector (us, cn, jp, kr, gb)."""
import argparse, datetime, html, json, os, re, shutil, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
sys.dont_write_bytecode = True
from common import add_common, setup_paths, ensure_parent, expand, positive_int, positive_float

REGIONS = ["us", "cn", "jp", "kr", "gb"]
TZ8 = datetime.timezone(datetime.timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (compatible; appstore-monitor/1.0)"}
META_FIELDS = ["trackName", "artistName", "primaryGenreName", "price", "formattedPrice", "releaseDate",
               "currentVersionReleaseDate", "averageUserRating", "userRatingCount", "trackViewUrl"]

PREFERRED_GENRES = {"Productivity", "Utilities", "Photo & Video", "Graphics & Design", "Developer Tools",
                    "Lifestyle", "Health & Fitness", "Music", "Business", "Education", "Weather", "Travel"}
SECONDARY_GENRES = {"Navigation", "Reference", "Finance", "Medical", "News", "Social Networking",
                    "Entertainment", "Food & Drink", "Shopping", "Book", "Magazines & Newspapers"}
SPAM_RE = re.compile(
    r"casino|gambl|slot|betting|sportsbook|poker|roulette|blackjack|lottery|jackpot|\bbet\b|sweepstake|"
    r"loan|payday|cash advance|borrow|credit line|"
    r"wallpaper|wallpapers|live wall|theme pack|icon pack|ringtone|"
    r"博彩|赌场|赌场|老虎机|彩票|赌博|下注|贷款|借贷|借款|网贷|小额贷|壁纸|壁紙|锁屏主题|"
    r"カジノ|スロット|パチンコ|ギャンブル|賭け|ローン|借入|壁紙|배경화면|카지노|슬롯|도박|대출|대부",
    re.I)
GAME_GENRES = {"Games"}

def log(*a):
    print(*a, file=sys.stderr, flush=True)

def fetch_json(url, tries=4, timeout=45):
    last = None
    for t in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception as e:  # noqa
            last = e
            time.sleep(1.5 * (t + 1))
    raise RuntimeError(f"fetch failed {url}: {last}")

def clean_desc(s, n=180):
    s = html.unescape(s or "")
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"

def parse_date(s):
    if not s:
        return None
    try:
        return datetime.date.fromisoformat(s[:10])
    except Exception:
        return None

def is_game(genre):
    return (genre or "") in GAME_GENRES

GAME_RE = re.compile(r"\b(game|games|puzzle|gameplay|roguelike|RPG)\b|游戏|遊戲|ゲーム|게임", re.I)

def looks_like_game(genre, name, desc=""):
    if is_game(genre):
        return True
    return (genre or "") in ("Entertainment", "") and bool(GAME_RE.search(f"{name or ''} {(desc or '')[:400]}"))

def is_spam(name, desc=""):
    return bool(SPAM_RE.search(f"{name or ''} {desc or ''}"))

# ---------------- fetch ----------------
def fetch_all(offline_raw=None):
    raw = {}
    errors = []
    if offline_raw:
        for c in REGIONS:
            raw[c] = {k: json.load(open(os.path.join(offline_raw, f"{k}_{c}.json"))) for k in ("free", "paid", "new")}
        lk = json.load(open(os.path.join(offline_raw, "lookup.json")))
        return raw, lk, errors

    jobs = []
    for c in REGIONS:
        jobs.append((c, "free", f"https://rss.marketingtools.apple.com/api/v2/{c}/apps/top-free/50/apps.json"))
        jobs.append((c, "paid", f"https://rss.marketingtools.apple.com/api/v2/{c}/apps/top-paid/50/apps.json"))
        jobs.append((c, "new", f"https://itunes.apple.com/{c}/rss/newapplications/limit=100/json"))

    def one(job):
        c, k, u = job
        try:
            return c, k, fetch_json(u), None
        except Exception as e:
            return c, k, None, str(e)

    with ThreadPoolExecutor(8) as ex:
        for c, k, d, err in ex.map(one, jobs):
            raw.setdefault(c, {})[k] = d
            if err:
                errors.append(f"{c} {k}: {err}")

    ids = {}
    for c in REGIONS:
        s = set()
        for k in ("free", "paid"):
            for a in ((raw[c].get(k) or {}).get("feed") or {}).get("results", []):
                s.add(str(a["id"]))
        feed = (raw[c].get("new") or {}).get("feed") or {}
        ents = feed.get("entry") or []
        if isinstance(ents, dict):
            ents = [ents]
        for e in ents:
            try:
                s.add(str(e["id"]["attributes"]["im:id"]))
            except Exception:
                pass
        ids[c] = sorted(s)

    ljobs = []
    for c in REGIONS:
        L = ids[c]
        for i in range(0, len(L), 50):
            ljobs.append((c, L[i:i + 50]))

    def lk(job):
        c, chunk = job
        u = f"https://itunes.apple.com/lookup?id={','.join(chunk)}&country={c}"
        try:
            return c, fetch_json(u).get("results", []), None
        except Exception as e:
            return c, [], str(e)

    lookup = {c: {} for c in REGIONS}
    with ThreadPoolExecutor(6) as ex:
        for c, res, err in ex.map(lk, ljobs):
            if err:
                errors.append(f"{c} lookup: {err}")
            for r in res:
                if "trackId" in r:
                    lookup[c][str(r["trackId"])] = r
    for c in REGIONS:
        miss = [x for x in ids[c] if x not in lookup[c]]
        if miss:
            errors.append(f"{c} lookup missing {len(miss)} ids")
    return raw, lookup, errors

# ---------------- snapshot (schema compatible with existing snapshots) ----------------
def build_snapshot(raw, lookup, now):
    snap = {"timestamp_utc8": now.isoformat(timespec="seconds"), "source": "Apple public RSS / iTunes lookup", "storefronts": {}}
    allids = set()
    for c in REGIONS:
        s = {}
        for k in ("free", "paid"):
            feed = (raw[c].get(k) or {}).get("feed") or {}
            lst = []
            for rank, a in enumerate(feed.get("results", []), 1):
                i = str(a["id"])
                m = meta(lookup, c, i)
                if not m.get("trackName"):
                    m["trackName"] = a.get("name")
                    m["artistName"] = m.get("artistName") or a.get("artistName")
                m["rank"] = rank
                lst.append(m)
                allids.add(i)
            s["top_" + k] = {"feed_updated": feed.get("updated"), "apps": lst}
        feed = (raw[c].get("new") or {}).get("feed") or {}
        ents = feed.get("entry") or []
        if isinstance(ents, dict):
            ents = [ents]
        nl = []
        for e in ents:
            try:
                i = str(e["id"]["attributes"]["im:id"])
            except Exception:
                continue
            m = meta(lookup, c, i)
            if not m.get("trackName"):
                m["trackName"] = (e.get("im:name") or {}).get("label")
            m["rss_releaseDate"] = (e.get("im:releaseDate") or {}).get("label")
            m["description"] = (lookup.get(c, {}).get(i, {}).get("description") or "")[:600]
            nl.append(m)
            allids.add(i)
        s["newapplications"] = nl
        snap["storefronts"][c] = s
    snap["unique_app_count"] = len(allids)
    return snap

def meta(lookup, c, i):
    r = lookup.get(c, {}).get(i, {})
    d = {k: r.get(k) for k in META_FIELDS}
    d["appId"] = i
    return d

# ---------------- previous snapshot normalization (tolerant of schema variants) ----------------
def normalize_prev(prev):
    """Return {region: {"charts": {"free"/"paid": {appId: rank}}, "apps": {appId: meta}}}"""
    out = {}
    if not prev:
        return out
    stores = prev.get("storefronts") or prev.get("regions") or {}
    for c, S in stores.items():
        charts = {"free": {}, "paid": {}}
        apps = {}
        for k in ("free", "paid"):
            block = S.get("top_" + k) or S.get(k) or (S.get("charts") or {}).get("top_" + k) or []
            lst = block.get("apps", []) if isinstance(block, dict) else block
            for idx, a in enumerate(lst, 1):
                i = str(a.get("appId") or a.get("id") or "")
                if not i:
                    continue
                charts[k][i] = a.get("rank") or idx
                apps.setdefault(i, {}).update({kk: vv for kk, vv in a.items() if vv is not None})
        for a in S.get("newapplications") or S.get("new") or []:
            i = str(a.get("appId") or a.get("id") or "")
            if i:
                cur = apps.setdefault(i, {})
                for kk, vv in a.items():
                    if vv is not None and cur.get(kk) is None:
                        cur[kk] = vv
        extra = S.get("apps") if isinstance(S.get("apps"), dict) else {}
        for i, a in extra.items():
            apps.setdefault(str(i), {}).update(a)
        out[c] = {"charts": charts, "apps": apps, "new_ids": {str(a.get("appId")) for a in (S.get("newapplications") or [])}}
    return out

def prev_time(prev):
    if not prev:
        return None
    for k in ("timestamp_utc8", "fetchedAtUTC", "generatedAt"):
        if prev.get(k):
            return prev[k]
    return None

# ---------------- analysis ----------------
def chart_label(k):
    return "免费榜" if k == "free" else "付费榜"

def url_for(c, i, m):
    # short canonical link (trackViewUrl slugs are often long percent-encoded CJK)
    return f"https://apps.apple.com/{c}/app/id{i}"

def analyze(snap, prev, lookup, today):
    P = normalize_prev(prev)
    have_prev = bool(P)
    cur = snap["storefronts"]

    # index current apps
    placements = {}   # appId -> list of (region, chart, rank, prevRank)
    appmeta = {}      # appId -> best meta (prefer region where present)
    desc = {}
    for c in REGIONS:
        S = cur.get(c, {})
        for k in ("free", "paid"):
            pcharts = (P.get(c) or {}).get("charts", {}).get(k, {})
            p_has_chart = bool(pcharts)
            for a in S.get("top_" + k, {}).get("apps", []):
                i = a["appId"]
                pr = pcharts.get(i)
                placements.setdefault(i, []).append({
                    "region": c, "chart": k, "rank": a["rank"],
                    "prevRank": pr, "isNew": (p_has_chart and pr is None),
                    "delta": (pr - a["rank"]) if pr is not None else None})
                if i not in appmeta or not appmeta[i].get("trackName"):
                    appmeta[i] = dict(a, _region=c)
        for a in S.get("newapplications", []):
            i = a["appId"]
            if a.get("description"):
                desc.setdefault(i, a["description"])
            if i not in appmeta or not appmeta[i].get("trackName"):
                appmeta[i] = dict(a, _region=c)
        for i, r in lookup.get(c, {}).items():
            if r.get("description"):
                desc.setdefault(i, r["description"])

    def age_days(m):
        d = parse_date(m.get("releaseDate"))
        return (today - d).days if d else None

    def base_item(i):
        m = appmeta.get(i, {})
        c = m.get("_region", "us")
        rc = m.get("userRatingCount")
        return {
            "appId": i, "name": m.get("trackName"),
            "genre": m.get("primaryGenreName"), "price": m.get("formattedPrice"),
            "releaseDate": (m.get("releaseDate") or "")[:10] or None, "ageDays": age_days(m),
            "rating": round(m["averageUserRating"], 2) if isinstance(m.get("averageUserRating"), (int, float)) and m.get("averageUserRating") else None,
            "userRatingCount": rc,
            "url": url_for(c, i, m),
        }

    prevlbl = globals().get("PREV_LABEL", "上次")

    def fmt_pl(p, compact=False):
        s = f"{p['region']} {chart_label(p['chart'])}#{p['rank']}"
        if p["prevRank"] is not None:
            d = p["delta"]
            if d:
                s += f"({prevlbl}#{p['prevRank']} {'↑' if d > 0 else '↓'}{abs(d)})"
        elif p["isNew"]:
            s += "(新进榜)"
        return s

    def spam_or_game(i):
        m = appmeta.get(i, {})
        return looks_like_game(m.get("primaryGenreName"), m.get("trackName"), desc.get(i, "")) or is_spam(m.get("trackName"), desc.get(i, "")[:300])

    # 1. chart apps released <= 7 days
    recent = []
    for i, pls in placements.items():
        m = appmeta.get(i, {})
        ad = age_days(m)
        if ad is None or ad > 7 or ad < -1:
            continue
        it = base_item(i)
        it["placements"] = [fmt_pl(p) for p in sorted(pls, key=lambda p: (REGIONS.index(p["region"]), p["chart"] != "free", p["rank"]))]
        it["bestRank"] = min(p["rank"] for p in pls)
        g_ = looks_like_game(m.get("primaryGenreName"), m.get("trackName"), desc.get(i, "")); s_ = is_spam(m.get("trackName"), desc.get(i, "")[:300])
        if g_ or s_:
            continue  # drop games and spam from the 7-day chart list entirely
        it["desc"] = clean_desc(desc.get(i) or "", 150)
        recent.append(it)
    recent.sort(key=lambda x: x["bestRank"])
    recent_total = len(recent)
    recent = recent[:30]

    # 2. 24h new entries & risers
    movers = []
    if have_prev:
        for i, pls in placements.items():
            if spam_or_game(i):
                continue
            rc = appmeta.get(i, {}).get("userRatingCount") or 0
            ad_ = age_days(appmeta.get(i, {}))
            if rc > 300000 and (ad_ is None or ad_ > 365):
                continue  # mega-giants
            ev = []
            score = 0
            for p in pls:
                if p["isNew"] and p["rank"] <= 40:
                    ev.append(p); score = max(score, 60 - p["rank"] + 20)
                elif p["delta"] is not None and p["delta"] >= 3:
                    ev.append(p); score = max(score, p["delta"] + (20 if p["rank"] <= 20 else 0))
            if not ev:
                continue
            it = base_item(i)
            it["moves"] = [fmt_pl(p) for p in ev]
            it["newEntry"] = any(p["isNew"] for p in ev)
            it["maxRise"] = max([p["delta"] or 0 for p in ev] or [0])
            it["_score"] = score
            it["desc"] = clean_desc(desc.get(i) or "", 100)
            movers.append(it)
        movers.sort(key=lambda x: -x["_score"])
        for x in movers:
            x.pop("_score", None)
        movers = movers[:15]

    # 3. userRatingCount gainers
    gainers = []
    if have_prev:
        prev_counts = {}
        for c, PC in P.items():
            for i, a in PC["apps"].items():
                v = a.get("userRatingCount")
                if isinstance(v, (int, float)):
                    prev_counts.setdefault(i, {})[c] = v
        for i, m in appmeta.items():
            if spam_or_game(i):
                continue
            # compare within the SAME storefront only (counts differ a lot between regions)
            best = None
            for c in REGIONS:
                nowv = lookup.get(c, {}).get(i, {}).get("userRatingCount")
                pv = prev_counts.get(i, {}).get(c)
                if isinstance(nowv, (int, float)) and isinstance(pv, (int, float)):
                    d = nowv - pv
                    if best is None or d > best[0]:
                        best = (d, c, pv, nowv)
            if not best or best[0] <= 0:
                continue
            d, c, pv, nowv = best
            ad = age_days(m)
            if nowv > 300000 and (ad is None or ad > 365):
                continue  # mega-giants
            it = base_item(i)
            it["ratingCountDelta"] = d
            it["ratingCountPrev"] = pv
            it["ratingCountNow"] = nowv
            it["deltaRegion"] = c
            it["growthPct"] = round(100.0 * d / pv, 2) if pv else None
            it["placements"] = [fmt_pl(p) for p in placements.get(i, [])][:4]
            if i in placements:
                pass
            gainers.append(it)
        # prioritize breakouts: recent apps get a boost; sort by absolute delta but keep a recent-first group
        gainers.sort(key=lambda x: -x["ratingCountDelta"])
        top_abs = gainers[:10]
        recent_g = [g for g in gainers if g["ageDays"] is not None and g["ageDays"] <= 180 and g not in top_abs][:5]
        gainers = top_abs + recent_g

    # 4. pre-filtered newapplications
    notable = {}
    new_stats = {}
    for c in REGIONS:
        prev_new = (P.get(c) or {}).get("new_ids", set())
        cands = []
        lst = cur.get(c, {}).get("newapplications", [])
        dropped = {"game": 0, "spam": 0, "genre": 0}
        for idx, a in enumerate(lst):
            g = a.get("primaryGenreName") or ""
            if looks_like_game(g, a.get("trackName"), a.get("description", "")):
                dropped["game"] += 1; continue
            if is_spam(a.get("trackName"), a.get("description", "")[:400]):
                dropped["spam"] += 1; continue
            if g in PREFERRED_GENRES:
                gs = 3
            elif g in SECONDARY_GENRES:
                gs = 1
            else:
                dropped["genre"] += 1; continue
            d = a.get("description") or ""
            ad = age_days(a)
            sc = gs
            if ad is not None and ad <= 14: sc += 1
            if len(d) >= 300: sc += 1
            if (a.get("userRatingCount") or 0) > 0: sc += 1
            if (a.get("price") or 0) > 0: sc += 0.5
            if re.search(r"\bAI\b|GPT|LLM|人工智能|智能", f"{a.get('trackName')} {d[:300]}"): sc += 0.5
            if len(d) < 80: sc -= 2
            cands.append((sc, idx, a))
        cands.sort(key=lambda x: (-x[0], x[1]))
        out = []
        for sc, idx, a in cands[:5]:
            i = a["appId"]
            out.append({
                "appId": i, "name": a.get("trackName"), "developer": a.get("artistName"),
                "genre": a.get("primaryGenreName"), "price": a.get("formattedPrice"),
                "releaseDate": (a.get("releaseDate") or a.get("rss_releaseDate") or "")[:10] or None,
                **({"newSincePrev": True} if prev_new and i not in prev_new else {}),
                "url": url_for(c, i, a), "desc": clean_desc(a.get("description"), 160),
            })
        notable[c] = out
        new_stats[c] = {"feedCount": len(lst), "passedFilter": len(cands), "dropped": dropped}

    return {
        "hasPrevious": have_prev,
        "recentChartApps7d": recent, "recentChartApps7dTotal": recent_total,
        "chartMovers24h": movers, "ratingCountGainers24h": gainers,
        "notableNewApplications": notable, "newApplicationsStats": new_stats,
    }

def dump(obj, path):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    return os.path.getsize(path)

def compact(cand):
    lists = [cand["recentChartApps7d"], cand["chartMovers24h"], cand["ratingCountGainers24h"]] + list(cand["notableNewApplications"].values())
    for l in lists:
        for x in l:
            for k in list(x.keys()):
                if x[k] is None or x[k] == [] or x[k] == "":
                    x.pop(k)
            if x.get("maxRise") == 0:
                x.pop("maxRise")
    cand.pop("newApplicationsStats", None)
    return cand

def shrink(cand, max_bytes, path):
    """Trim progressively until under max_bytes (bytes, not chars; CJK = 3 bytes)."""
    N = cand["notableNewApplications"]
    R = lambda: cand["recentChartApps7d"]
    def tl(lst, n):
        for x in lst:
            if x.get("desc"):
                x["desc"] = clean_desc(x["desc"], n)
    steps = [
        lambda: tl(R(), 110),
        lambda: [x.pop("bestRank", None) for x in R()],
        lambda: [tl(v, 130) for v in N.values()],
        lambda: tl(cand["chartMovers24h"], 70),
        lambda: tl(R(), 80),
        lambda: [x.pop("developer", None) for v in N.values() for x in v],
        lambda: cand.__setitem__("recentChartApps7d", R()[:20]),
        lambda: [tl(v, 110) for v in N.values()],
        lambda: tl(R(), 70),
        lambda: [x.pop("ageDays", None) for x in R() + cand["chartMovers24h"] + cand["ratingCountGainers24h"]],
        lambda: cand.__setitem__("recentChartApps7d", R()[:18]),
        lambda: [tl(v, 90) for v in N.values()],
        lambda: [cand["notableNewApplications"].__setitem__(c, v[:4]) for c, v in list(N.items())],
        lambda: tl(cand["chartMovers24h"], 50),
        lambda: [tl(v, 75) for v in N.values()],
        lambda: cand.__setitem__("recentChartApps7d", R()[:16]),
        lambda: [x.pop("placements", None) for x in cand["ratingCountGainers24h"]],
        lambda: cand.__setitem__("ratingCountGainers24h", cand["ratingCountGainers24h"][:12]),
        lambda: tl(cand["chartMovers24h"], 0) or [x.pop("desc", None) for x in cand["chartMovers24h"]],
        lambda: cand.__setitem__("ratingCountGainers24h", cand["ratingCountGainers24h"][:10]),
        lambda: cand.__setitem__("chartMovers24h", cand["chartMovers24h"][:12]),
    ]
    size = dump(cand, path)
    for st in steps:
        if size <= max_bytes:
            break
        st()
        size = dump(cand, path)
    return size

def main():
    ap = argparse.ArgumentParser(description="Collect App Store charts and new apps in us, cn, jp, kr, gb.")
    add_common(ap, "app-store")
    ap.add_argument("--dry-run", action="store_true", help="collect without updating snapshots; write candidates_dryrun.json")
    ap.add_argument("--prev", help="previous snapshot (read only; default: <data-dir>/snapshot_latest.json)")
    ap.add_argument("--offline-raw", help="directory containing saved free/paid/new feeds and lookup.json")
    ap.add_argument("--max-bytes", type=positive_int, default=19500, help="soft candidate JSON size cap (default: 19500)")
    args = ap.parse_args()
    t0 = time.time()
    D, output_path = setup_paths(ap, args, "app-store", "candidates_dryrun.json" if args.dry_run else "candidates_latest.json")
    if args.prev and not os.path.isfile(expand(args.prev)):
        ap.error("--prev file does not exist: " + args.prev)
    now = datetime.datetime.now(TZ8)
    today = now.date()

    prev_path = expand(args.prev) if args.prev else os.path.join(D, "snapshot_latest.json")
    prev = None
    if os.path.exists(prev_path):
        try:
            prev = json.load(open(prev_path, encoding="utf-8"))
        except Exception as e:
            log("WARN cannot read previous snapshot:", e)

    raw, lookup, errors = fetch_all(args.offline_raw)
    ok_feeds = sum(1 for c in REGIONS for k in ("free", "paid", "new") if raw.get(c, {}).get(k))
    if ok_feeds < 10:
        print(json.dumps({"ok": False, "error": "too many feed failures", "errors": errors}, ensure_ascii=False))
        sys.exit(2)
    snap = build_snapshot(raw, lookup, now)
    ensure_parent(output_path)
    if not args.dry_run:
        os.makedirs(D, exist_ok=True)
    pt = prev_time(prev)
    hours = None
    try:
        if pt:
            hours = round((now - datetime.datetime.fromisoformat(pt)).total_seconds() / 3600, 1)
    except Exception:
        pass
    globals()["PREV_LABEL"] = "昨日" if (hours is None or hours >= 12) else f"{hours:g}h前"
    res = analyze(snap, prev, lookup, today)

    cand = {
        "store": "App Store", "regions": REGIONS,
        "generatedAt": now.isoformat(timespec="seconds") + " (UTC+8)",
        "dryRun": args.dry_run,
        "previousSnapshot": {"path": prev_path if prev else None, "timestamp": pt, "hoursBefore": hours},
        "isBaseline": not res["hasPrevious"],
        "fetchErrors": errors[:10],
        "counts": {},
    }
    for k in ("recentChartApps7d", "recentChartApps7dTotal", "chartMovers24h", "ratingCountGainers24h",
              "notableNewApplications", "newApplicationsStats"):
        cand[k] = res[k]
    cand["counts"] = {
        "uniqueApps": snap["unique_app_count"],
        "recentChartApps7d": len(res["recentChartApps7d"]),
        "chartMovers24h": len(res["chartMovers24h"]),
        "ratingCountGainers24h": len(res["ratingCountGainers24h"]),
        "notableNewApplications": {c: len(v) for c, v in res["notableNewApplications"].items()},
    }
    if not res["hasPrevious"]:
        cand["note"] = "无历史快照：24h 对比项为空，仅输出近 7 天冲榜新品与新上架候选。"
    elif hours is not None and hours < 12:
        cand["note"] = f"上一份快照仅 {hours} 小时前，'24h' 变化实际为约 {hours} 小时内的变化。"

    out = output_path
    compact(cand)
    size = shrink(cand, args.max_bytes, out)

    if not args.dry_run:
        for fn in ("snapshot_latest.json", f"snapshot_{today.isoformat()}.json"):
            tmp = os.path.join(D, fn + ".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(snap, f, ensure_ascii=False, indent=1)
            os.replace(tmp, os.path.join(D, fn))

    print(json.dumps({
        "ok": True, "dryRun": args.dry_run, "candidates": out, "bytes": size,
        "runtimeSec": round(time.time() - t0, 1), "previousSnapshot": pt, "hoursSincePrev": hours,
        "counts": cand["counts"], "fetchErrors": errors[:10],
        "snapshotsUpdated": (not args.dry_run),
    }, ensure_ascii=False))

if __name__ == "__main__":
    main()
