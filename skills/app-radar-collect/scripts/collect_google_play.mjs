#!/usr/bin/env node
// Google Play daily new-app and chart-change collector (us, jp, kr, gb).
import os from 'os';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const HELP = [
  'Usage: collect_google_play.mjs [options]',
  '',
  'Collect Google Play charts and changes in us, jp, kr, gb.',
  '',
  'Options:',
  '  -h, --help          Show this help',
  '  --data-dir DIR      Data directory (default: ./data/google-play)',
  '  --dir DIR           Alias for --data-dir',
  '  --output PATH       Candidate JSON path (default: <data-dir>/candidates_latest.json)',
  '  --dry-run           Collect without updating snapshots; write candidates_dryrun.json',
  '  --prev PATH         Read a previous snapshot (default: <data-dir>/snapshot_latest.json)',
  '  --offline-raw PATH  Read a saved collected.json instead of using the network',
  '  --concurrency N     Detail-fetch concurrency (default: 12; actual pool = 2x)',
  '  --max-bytes N       Soft candidate JSON size cap (default: 19500)'
].join('\n');
const args = new Map();
const allowed = new Set(['--data-dir', '--dir', '--output', '--prev', '--offline-raw', '--concurrency', '--max-bytes']);
function fail(msg) { console.error('error: ' + msg); process.exit(2); }
const input = process.argv.slice(2);
if (input.includes('--help') || input.includes('-h')) { console.log(HELP); process.exit(0); }
for (let i = 0; i < input.length; i++) {
  const raw = input[i];
  const eq = raw.indexOf('=');
  let k = raw.startsWith('--') && eq >= 0 ? raw.slice(0, eq) : raw;
  if (k === '--dry-run' && eq < 0) { args.set(k, true); continue; }
  if (!allowed.has(k)) fail('unknown argument: ' + raw);
  const v = eq >= 0 && raw.startsWith('--') ? raw.slice(eq + 1) : input[++i];
  if (!v || v.startsWith('--')) fail('missing value for ' + k);
  if (k === '--dir') k = '--data-dir';
  if (args.has(k)) fail('duplicate option: ' + k);
  args.set(k, v);
}
const opt = (n, d) => args.has(n) ? args.get(n) : d;
const expand = p => path.resolve(p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
const real = p => fs.existsSync(p) ? fs.realpathSync(p) : (path.dirname(p) === p ? p : path.join(real(path.dirname(p)), path.basename(p)));
const positive = (n, d) => {
  const v = String(opt(n, d));
  if (!/^[1-9][0-9]*$/.test(v)) fail(n + ' must be a positive integer');
  return parseInt(v, 10);
};
const DRY = args.has('--dry-run');
const DIR = expand(opt('--data-dir', path.join(process.cwd(), 'data', 'google-play')));
const PREV = expand(opt('--prev', path.join(DIR, 'snapshot_latest.json')));
const OFFLINE = args.has('--offline-raw') ? expand(args.get('--offline-raw')) : null;
const OUT = expand(opt('--output', path.join(DIR, DRY ? 'candidates_dryrun.json' : 'candidates_latest.json')));
const CONC = positive('--concurrency', '12');
const MAX_BYTES = positive('--max-bytes', '19500');
const skillDir = real(path.dirname(__dir));
for (const p of [DIR, OUT]) {
  const r = real(p);
  if (r === skillDir || r.startsWith(skillDir + path.sep)) fail('data and output must be outside the skill directory');
}
if (real(OUT) === real(PREV) || (OFFLINE && real(OUT) === real(OFFLINE)) || /^snapshot_.*\.json$/.test(path.basename(OUT)))
  fail('--output conflicts with input or snapshot file');
if (args.has('--prev') && (!fs.existsSync(PREV) || !fs.statSync(PREV).isFile())) fail('--prev file does not exist: ' + PREV);

const REGIONS = [['us', 'en'], ['jp', 'ja'], ['kr', 'ko'], ['gb', 'en']];
const CHARTS = ['TOP_FREE', 'TOP_PAID', 'GROSSING'];
const CATS = ['PRODUCTIVITY', 'TOOLS', 'PHOTOGRAPHY', 'ART_AND_DESIGN', 'VIDEO_PLAYERS', 'PERSONALIZATION', 'BUSINESS', 'EDUCATION'];
const CHART_CN = { TOP_FREE: '免费总榜', TOP_PAID: '付费总榜', GROSSING: '畅销总榜' };
const CAT_CN = { PRODUCTIVITY: '效率', TOOLS: '工具', PHOTOGRAPHY: '摄影', ART_AND_DESIGN: '艺术与设计', VIDEO_PLAYERS: '视频播放', PERSONALIZATION: '个性化', BUSINESS: '商务', EDUCATION: '教育' };

const SPAM_RE = /casino|gambl|slot|betting|sportsbook|poker|roulette|blackjack|lottery|jackpot|\bbet\b|sweepstake|loan|payday|cash advance|borrow|credit line|wallpaper|wallpapers|live wall|theme pack|icon pack|ringtone|launcher themes|博彩|赌场|老虎机|彩票|赌博|贷款|借贷|借款|网贷|壁纸|壁紙|カジノ|スロット|パチンコ|ギャンブル|ローン|배경화면|카지노|슬롯|도박|대출/i;
const PREFERRED_GENRES = new Set(['PRODUCTIVITY', 'TOOLS', 'PHOTOGRAPHY', 'ART_AND_DESIGN', 'VIDEO_PLAYERS', 'VIDEO_PLAYERS_AND_EDITORS', 'PERSONALIZATION', 'BUSINESS', 'EDUCATION', 'LIFESTYLE', 'HEALTH_AND_FITNESS', 'MUSIC_AND_AUDIO', 'WEATHER', 'MAPS_AND_NAVIGATION', 'BOOKS_AND_REFERENCE', 'COMMUNICATION']);

const t0 = Date.now();
const log = (...a) => console.error(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pool(tasks, n) {
  const res = new Array(tasks.length); let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, n) }, async () => { while (i < tasks.length) { const k = i++; res[k] = await tasks[k](); } }));
  return res;
}
function withTimeout(p, ms, label) {
  let t; const to = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout ' + ms + 'ms ' + label)), ms); });
  return Promise.race([p, to]).finally(() => clearTimeout(t));
}
const clean = (s, n = 180) => { s = String(s || '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' }[e])).replace(/\s+/g, ' ').trim(); return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…'; };

function parseReleased(s) {
  if (!s) return null;
  s = String(s).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const pad = (x) => String(x).padStart(2, '0');
  const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  let m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/.exec(s);
  if (m && MON[m[1]]) return m[3] + '-' + pad(MON[m[1]]) + '-' + pad(m[2]);
  m = /^(\d{4})[\/.\-]\s*(\d{1,2})[\/.\-]\s*(\d{1,2})\.?$/.exec(s);
  if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  const d = new Date(s);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}
const dayDiff = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
const isGame = (a) => /^GAME/.test(a?.genreId || '') || /game/i.test(a?.genre || '');
const isSpam = (a) => SPAM_RE.test((a?.title || '') + ' ' + (a?.summary || '') + ' ' + String(a?.description || '').slice(0, 300));

// ---------------- collection ----------------
async function collectLive() {
  const require = createRequire(path.join(__dir, 'package.json'));
  let mod;
  try {
    mod = require('google-play-scraper');
  } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND') {
      console.error(JSON.stringify({ ok: false, error: 'Missing Google Play dependency: ' + e.message,
        install: 'npm install --prefix "' + __dir + '"' }));
      process.exit(1);
    }
    throw e;
  }
  const gplay = mod.default ?? mod;
  const out = { fetchedAt: new Date().toISOString(), regions: {}, errors: [] };

  const listJobs = [];
  for (const [gl, hl] of REGIONS) {
    out.regions[gl] = { charts: {}, categoryLists: {}, searches: {}, apps: {} };
    for (const c of CHARTS) listJobs.push({ gl, hl, kind: 'chart', c, cat: 'APPLICATION' });
    for (const cat of CATS) for (const c of ['TOP_FREE', 'TOP_PAID']) listJobs.push({ gl, hl, kind: 'cat', c, cat });
  }
  await pool(listJobs.map((j) => async () => {
    const R = out.regions[j.gl];
    const key = j.kind === 'chart' ? j.c : j.cat + '|' + j.c;
    try {
      const l = await withTimeout(gplay.list({ collection: j.c, category: j.cat, num: 50, country: j.gl, lang: j.hl }), 30000, key);
      const arr = l.map((a, idx) => ({ rank: idx + 1, appId: a.appId, title: a.title }));
      if (j.kind === 'chart') R.charts[j.c] = arr; else R.categoryLists[key] = arr;
    } catch (e) {
      // google-play-scraper throws on empty lists (small paid category charts) -> treat as empty
      const empty = /fantasy-land/.test(e.message || '');
      if (j.kind === 'chart') R.charts[j.c] = []; else R.categoryLists[key] = [];
      if (!empty) out.errors.push([j.gl, j.kind, key, e.message].join(' '));
    }
  }), 12);

  const detailJobs = [];
  for (const [gl, hl] of REGIONS) {
    const R = out.regions[gl];
    const ids = new Set();
    for (const c of CHARTS) (R.charts[c] || []).forEach((a) => ids.add(a.appId));
    Object.values(R.categoryLists).forEach((l) => l.forEach((a) => ids.add(a.appId)));
    for (const id of ids) detailJobs.push({ gl, hl, id });
  }
  log('detail requests:', detailJobs.length);
  await pool(detailJobs.map((j) => async () => {
    const R = out.regions[j.gl];
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const a = await withTimeout(gplay.app({ appId: j.id, country: j.gl, lang: j.hl }), 30000, j.id);
        R.apps[j.id] = {
          appId: j.id, title: a.title, developer: a.developer, genre: a.genre, genreId: a.genreId, price: a.price, priceText: a.priceText, currency: a.currency, free: a.free,
          released: a.released ?? null, updated: a.updated ? new Date(a.updated).toISOString() : null, score: a.score ?? null, ratings: a.ratings ?? null, reviews: a.reviews ?? null,
          installs: a.installs ?? null, minInstalls: a.minInstalls ?? null, realInstalls: a.maxInstalls ?? null, summary: a.summary, description: (a.description || '').slice(0, 600),
          url: 'https://play.google.com/store/apps/details?id=' + j.id, offersIAP: a.offersIAP, contentRating: a.contentRating,
        };
        return;
      } catch (e) {
        if (/not found|404/i.test(e.message || '')) { out.errors.push([j.gl, 'app', j.id, e.message].join(' ')); return; }
        if (attempt === 2) out.errors.push([j.gl, 'app', j.id, e.message].join(' ')); else await sleep(1200);
      }
    }
  }), CONC * 2);
  return out;
}

// ---------------- snapshot (schema compatible with existing snapshots) ----------------
function buildSnapshot(d, priorExists) {
  const ft = new Date(Date.parse(d.fetchedAt) + 8 * 3600e3);
  const snap = {
    source: 'Google Play (play.google.com) via google-play-scraper 10.1.4 list()/app(); realInstalls = page data ds:5 [1][2][13][2] (exposed by library as maxInstalls)',
    snapshotDate: ft.toISOString().slice(0, 10), fetchedAtUTC: d.fetchedAt,
    fetchedAtSGT: ft.toISOString().slice(0, 16).replace('T', ' ') + ' (UTC+8)',
    baseline: !priorExists, regionsCovered: REGIONS.map((r) => r[0]), regions: {}, collectionErrors: d.errors,
  };
  const all = new Set(); const stats = {};
  for (const [gl, R] of Object.entries(d.regions)) {
    const apps = {};
    for (const [id, a] of Object.entries(R.apps)) {
      const b = { ...a }; b.releasedRaw = a.releasedRaw ?? a.released; b.released = parseReleased(b.releasedRaw);
      b.url = 'https://play.google.com/store/apps/details?id=' + id + '&gl=' + gl;
      apps[id] = b;
    }
    Object.keys(apps).forEach((i) => all.add(i));
    snap.regions[gl] = { charts: R.charts, categoryCharts: R.categoryLists ?? R.categoryCharts ?? {}, searchResults: R.searches ?? R.searchResults ?? {}, apps };
    const vals = Object.values(apps);
    stats[gl] = { apps: vals.length, charts: Object.fromEntries(Object.entries(R.charts).map(([c, l]) => [c, l.length])), missingReleased: vals.filter((a) => !a.released).length, missingRealInstalls: vals.filter((a) => a.realInstalls == null).length };
  }
  snap.stats = { perRegion: stats, dedupAppsAcrossRegions: all.size };
  return snap;
}

// ---------------- analysis ----------------
function catLabel(key) {
  const [cat, col] = key.split('|');
  return (CAT_CN[cat] || cat) + '分类' + (col === 'TOP_PAID' ? '付费' : '免费') + '榜';
}

function analyze(snap, prev, today, prevLabel) {
  const regs = REGIONS.map((r) => r[0]).filter((g) => snap.regions[g]);
  const P = prev?.regions || null;
  const hasPrev = !!P;

  const placements = {};
  const catPlacements = {};
  const meta = {};
  const metaRegion = {};
  for (const gl of regs) {
    const R = snap.regions[gl];
    for (const c of CHARTS) {
      const pc = P?.[gl]?.charts?.[c] || [];
      const pmap = new Map(pc.map((e) => [e.appId, e.rank]));
      for (const e of R.charts[c] || []) {
        const pr = pmap.get(e.appId) ?? null;
        (placements[e.appId] ||= []).push({ region: gl, chart: c, rank: e.rank, prevRank: pr, isNew: pc.length > 0 && pr == null, delta: pr != null ? pr - e.rank : null });
      }
    }
    for (const [k, l] of Object.entries(R.categoryCharts || {})) {
      if (!CATS.includes(k.split('|')[0])) continue;
      const pc = P?.[gl]?.categoryCharts?.[k] || [];
      const pmap = new Map(pc.map((e) => [e.appId, e.rank]));
      for (const e of l || []) {
        const pr = pmap.get(e.appId) ?? null;
        (catPlacements[e.appId] ||= []).push({ region: gl, chart: k, rank: e.rank, prevRank: pr, isNew: pc.length > 0 && pr == null, delta: pr != null ? pr - e.rank : null });
      }
    }
    for (const [id, a] of Object.entries(R.apps || {})) {
      if (!meta[id] || (!meta[id].released && a.released)) { meta[id] = a; metaRegion[id] = gl; }
    }
  }
  const age = (a) => (a?.released ? dayDiff(today, a.released) : null);
  const url = (id, gl) => 'https://play.google.com/store/apps/details?id=' + id + '&gl=' + (gl || 'us');
  const base = (id) => {
    const a = meta[id] || {};
    return {
      appId: id, title: a.title, genre: a.genre, price: a.priceText,
      released: a.released || null, ageDays: age(a), installs: a.installs, realInstalls: a.realInstalls,
      score: a.score != null ? Math.round(a.score * 100) / 100 : null, ratings: a.ratings,
      url: url(id, metaRegion[id]),
    };
  };
  const fmtO = (p) => {
    let s = p.region + ' ' + CHART_CN[p.chart] + '#' + p.rank;
    if (p.prevRank != null && p.delta) s += '(' + prevLabel + '#' + p.prevRank + ' ' + (p.delta > 0 ? '↑' : '↓') + Math.abs(p.delta) + ')';
    else if (p.isNew) s += '(新进榜)';
    return s;
  };
  const fmtC = (p) => {
    let s = p.region + ' ' + catLabel(p.chart) + '#' + p.rank;
    if (p.prevRank != null && p.delta) s += '(' + prevLabel + '#' + p.prevRank + ' ' + (p.delta > 0 ? '↑' : '↓') + Math.abs(p.delta) + ')';
    else if (p.isNew) s += '(新进榜)';
    return s;
  };
  const bad = (id) => { const a = meta[id]; return !a || isGame(a) || isSpam(a); };

  // 1) chart apps released <= 7 days (overall + indie category charts)
  const recent = [];
  const ids = new Set([...Object.keys(placements), ...Object.keys(catPlacements)]);
  for (const id of ids) {
    const a = meta[id]; if (!a) continue;
    const ad = age(a); if (ad == null || ad > 7 || ad < -1) continue;
    const it = base(id);
    const ov = (placements[id] || []).sort((x, y) => x.rank - y.rank);
    const ct = (catPlacements[id] || []).sort((x, y) => x.rank - y.rank);
    if (ov.length) it.overallCharts = ov.map(fmtO);
    if (ct.length) it.categoryCharts = ct.slice(0, 3).map(fmtC);
    if (isGame(a) || isSpam(a)) continue; // drop games and spam from the 7-day chart list entirely
    it._k = [isGame(a) || isSpam(a) ? 1 : 0, ov.length ? 0 : 1, ov.length ? ov[0].rank : 99, ct.length ? ct[0].rank : 99];
    it.desc = clean(a.summary || a.description, 150);
    recent.push(it);
  }
  recent.sort((x, y) => { for (let i = 0; i < 4; i++) if (x._k[i] !== y._k[i]) return x._k[i] - y._k[i]; return 0; });
  recent.forEach((x) => delete x._k);
  const recentTotal = recent.length;
  const recentByRegion = {};
  for (const gl of regs) {
    recentByRegion[gl] = recent.filter((x) => [...(placements[x.appId] || []), ...(catPlacements[x.appId] || [])].some((p) => p.region === gl)).length;
  }
  const recentTop = recent.slice(0, 25);

  // 2) 24h new entries & risers
  const movers = [];
  if (hasPrev) {
    for (const id of new Set([...Object.keys(placements), ...Object.keys(catPlacements)])) {
      if (bad(id)) continue;
      const ma = meta[id]; const mad = age(ma);
      if ((ma.realInstalls || 0) > 50e6 && (mad == null || mad > 365)) continue; // mega-giants
      let score = 0; const mv = [];
      for (const p of placements[id] || []) {
        if (p.isNew && p.rank <= 40) { mv.push(fmtO(p)); score = Math.max(score, 80 - p.rank + 20); }
        else if (p.delta != null && p.delta >= 3) { mv.push(fmtO(p)); score = Math.max(score, p.delta + (p.rank <= 20 ? 20 : 0)); }
      }
      for (const p of catPlacements[id] || []) {
        if (p.isNew && p.rank <= 20) { mv.push(fmtC(p)); score = Math.max(score, 40 - p.rank); }
        else if (p.delta != null && p.delta >= 8) { mv.push(fmtC(p)); score = Math.max(score, p.delta / 2); }
      }
      if (!mv.length) continue;
      const it = base(id);
      it.moves = mv.slice(0, 4);
      it._s = score;
      it.desc = clean(meta[id].summary || meta[id].description, 100);
      movers.push(it);
    }
    movers.sort((a, b) => b._s - a._s);
    movers.forEach((x) => delete x._s);
  }
  const moversTop = movers.slice(0, 15);

  // 3) realInstalls & ratings gainers
  const gainers = [];
  if (hasPrev) {
    const prevApps = {};
    for (const [gl, PR] of Object.entries(P)) for (const [id, a] of Object.entries(PR.apps || {})) (prevApps[id] ||= {})[gl] = a;
    const allIds = new Set();
    for (const gl of regs) Object.keys(snap.regions[gl].apps || {}).forEach((i) => allIds.add(i));
    for (const id of allIds) {
      if (bad(id) || !prevApps[id]) continue;
      let bi = null, br = null;
      for (const gl of regs) {
        const now = snap.regions[gl].apps?.[id]; const pv = prevApps[id][gl];
        if (!now || !pv) continue;
        if (typeof now.realInstalls === 'number' && typeof pv.realInstalls === 'number') {
          const d = now.realInstalls - pv.realInstalls; if (!bi || d > bi.d) bi = { d, gl, prev: pv.realInstalls };
        }
        if (typeof now.ratings === 'number' && typeof pv.ratings === 'number') {
          const d = now.ratings - pv.ratings; if (!br || d > br.d) br = { d, gl, prev: pv.ratings };
        }
      }
      const a = meta[id]; const ad = age(a);
      const ri = a?.realInstalls ?? 0;
      if (ri > 50e6 && (ad == null || ad > 365)) continue;
      const instD = bi?.d || 0, ratD = br?.d || 0;
      if (instD <= 0 && ratD <= 0) continue;
      const it = base(id);
      if (bi) { it.realInstallsDelta = bi.d; it.realInstallsPrev = bi.prev; }
      if (br) { it.ratingsDelta = br.d; it.ratingsPrev = br.prev; }
      it.recent180 = ad != null && ad <= 180;
      const growth = bi && bi.prev ? bi.d / bi.prev : 0;
      it._s = Math.log10(1 + Math.max(instD, 0)) + 0.8 * Math.log10(1 + Math.max(ratD, 0)) + (it.recent180 ? 2 : 0) + Math.min(growth * 20, 2) - (ri > 50e6 ? 3 : 0);
      gainers.push(it);
    }
    gainers.sort((a, b) => b._s - a._s);
    gainers.forEach((x) => delete x._s);
  }
  const gainersTop = gainers.slice(0, 15);

  // 4) notable recent indie/utility/AI apps per region
  const notable = {}; const notableStats = {};
  for (const gl of regs) {
    const R = snap.regions[gl];
    const prevIds = new Set(Object.keys(P?.[gl]?.apps || {}));
    const charted = new Set();
    for (const c of CHARTS) (R.charts[c] || []).forEach((e) => charted.add(e.appId));
    const catted = new Map();
    for (const [k, l] of Object.entries(R.categoryCharts || {})) for (const e of l || []) if (!catted.has(e.appId)) catted.set(e.appId, gl + ' ' + catLabel(k) + '#' + e.rank);
    const dropped = { game: 0, spam: 0, old: 0, genre: 0 };
    const cands = [];
    for (const [id, a] of Object.entries(R.apps || {})) {
      const ad = age(a);
      if (ad == null || ad > 60) { dropped.old++; continue; }
      if (isGame(a)) { dropped.game++; continue; }
      if (isSpam(a)) { dropped.spam++; continue; }
      if (a.genreId && !PREFERRED_GENRES.has(a.genreId)) { dropped.genre++; continue; }
      if ((a.realInstalls || 0) > 20e6) continue;
      let s = 0;
      s += ad <= 14 ? 3 : ad <= 30 ? 2 : 1;
      if (charted.has(id)) s += 3;
      if (catted.has(id)) s += 1.5;
      if (/\bAI\b|GPT|LLM|agent|assistant|智能|인공지능/i.test((a.title || '') + ' ' + (a.summary || ''))) s += 1;
      if (!a.free) s += 0.5;
      s += Math.min(Math.log10(1 + (a.realInstalls || 0)) / 2, 3);
      if (hasPrev && !prevIds.has(id)) s += 1;
      cands.push({ s, id, a });
    }
    cands.sort((x, y) => y.s - x.s);
    notable[gl] = cands.slice(0, 5).map(({ id, a }) => {
      const o = {
        appId: id, title: a.title, developer: a.developer, genre: a.genre, price: a.priceText, released: a.released, ageDays: age(a),
        installs: a.installs, realInstalls: a.realInstalls, ratings: a.ratings,
      };
      const pl = [...(placements[id] || []).filter((p) => p.region === gl).map(fmtO)];
      if (catted.has(id)) pl.push(catted.get(id));
      if (pl.length) o.charts = pl.slice(0, 3);
      if (hasPrev && !prevIds.has(id)) o.newSincePrev = true;
      o.url = url(id, gl);
      o.desc = clean(a.summary || a.description, 160);
      return o;
    });
    notableStats[gl] = { apps: Object.keys(R.apps || {}).length, passedFilter: cands.length, dropped };
  }
  return { hasPrev, recentTop, recentTotal, recentByRegion, moversTop, gainersTop, notable, notableStats };
}

function writeCandidates(c, file) {
  fs.writeFileSync(file, JSON.stringify(c));
  return fs.statSync(file).size;
}
function compact(x) {
  for (const k of Object.keys(x)) {
    if (x[k] === null || x[k] === undefined || (Array.isArray(x[k]) && !x[k].length)) delete x[k];
  }
  if (x.ratingsDelta != null && x.ratingsDelta <= 0 && !(x.realInstallsDelta > 0 && x.ratingsDelta === 0)) delete x.ratingsPrev;
  return x;
}
const dlen = (x, n) => { if (x.desc) { x.desc = clean(x.desc, n); if (!x.desc) delete x.desc; } };
function shrink(c, file) {
  const lists = () => [c.recentChartApps7d, c.chartMovers24h, c.installGainers24h, ...Object.values(c.notableRecentApps)];
  lists().forEach((l) => l.forEach(compact));
  delete c.notableStats;
  c.chartMovers24h.forEach((x) => dlen(x, 80));
  let size = writeCandidates(c, file);
  const steps = [
    () => c.recentChartApps7d.forEach((x) => dlen(x, 110)),
    () => Object.values(c.notableRecentApps).forEach((g) => g.forEach((x) => dlen(x, 110))),
    () => lists().forEach((l) => l.forEach((x) => { delete x.installs; })),
    () => c.recentChartApps7d.forEach((x) => { if (x.categoryCharts) x.categoryCharts = x.categoryCharts.slice(0, 2); }),
    () => c.recentChartApps7d.forEach((x) => dlen(x, 80)),
    () => { c.recentChartApps7d = c.recentChartApps7d.slice(0, 22); },
    () => c.installGainers24h.forEach((x) => { delete x.score; }),
    () => Object.values(c.notableRecentApps).forEach((g) => g.forEach((x) => dlen(x, 90))),
    () => { c.chartMovers24h = c.chartMovers24h.slice(0, 12); c.installGainers24h = c.installGainers24h.slice(0, 12); },
    () => c.recentChartApps7d.forEach((x) => dlen(x, 60)),
    () => { c.recentChartApps7d = c.recentChartApps7d.slice(0, 18); },
    () => Object.values(c.notableRecentApps).forEach((g, _, arr) => g.forEach((x) => dlen(x, 70))),
    () => lists().forEach((l) => l.forEach((x) => { delete x.score; delete x.ageDays; })),
    () => Object.values(c.notableRecentApps).forEach((g) => g.forEach((x) => { delete x.developer; })),
    () => { c.recentChartApps7d = c.recentChartApps7d.slice(0, 15); },
    () => { c.chartMovers24h = c.chartMovers24h.slice(0, 10); c.installGainers24h = c.installGainers24h.slice(0, 10); },
    () => Object.keys(c.notableRecentApps).forEach((g) => (c.notableRecentApps[g] = c.notableRecentApps[g].slice(0, 4))),
    () => c.chartMovers24h.forEach((x) => dlen(x, 50)),
    () => Object.values(c.notableRecentApps).forEach((g) => g.forEach((x) => dlen(x, 60))),
    () => { c.recentChartApps7d = c.recentChartApps7d.slice(0, 13); },
    () => c.chartMovers24h.forEach((x) => { delete x.desc; }),
    () => { c.installGainers24h = c.installGainers24h.slice(0, 10); c.chartMovers24h = c.chartMovers24h.slice(0, 10); },
  ];
  for (const st of steps) {
    if (size <= MAX_BYTES) break;
    st();
    size = writeCandidates(c, file);
  }
  return size;
}

async function main() {
  let prev = null; const priorExists = fs.existsSync(PREV);
  if (priorExists) { try { prev = JSON.parse(fs.readFileSync(PREV, 'utf8')); } catch (e) { log('WARN cannot read previous snapshot', e.message); } }

  let raw;
  if (OFFLINE) {
    const d = JSON.parse(fs.readFileSync(OFFLINE, 'utf8'));
    raw = { fetchedAt: d.fetchedAt, regions: {}, errors: d.errors || [] };
    for (const [gl, R] of Object.entries(d.regions)) raw.regions[gl] = { charts: R.charts, categoryLists: R.categoryLists ?? R.categoryCharts, searches: {}, apps: R.apps };
  } else raw = await collectLive();

  const chartCount = Object.values(raw.regions).reduce((n, R) => n + Object.values(R.charts).filter((l) => l.length).length, 0);
  if (chartCount < 6) {
    console.log(JSON.stringify({ ok: false, error: 'too many chart fetch failures', errors: raw.errors.slice(0, 20) }));
    process.exit(2);
  }
  const snap = buildSnapshot(raw, priorExists);
  const today = snap.snapshotDate;

  let hours = null;
  if (prev?.fetchedAtUTC) hours = Math.round(((Date.parse(snap.fetchedAtUTC) - Date.parse(prev.fetchedAtUTC)) / 3600e3) * 10) / 10;
  const prevLabel = hours != null && hours < 12 ? hours + 'h前' : '昨日';
  const res = analyze(snap, prev, today, prevLabel);

  const cand = {
    store: 'Google Play', regions: REGIONS.map((r) => r[0]),
    generatedAt: snap.fetchedAtSGT, dryRun: DRY,
    previousSnapshot: { path: prev ? PREV : null, fetchedAt: prev?.fetchedAtSGT || prev?.fetchedAtUTC || null, hoursBefore: hours },
    isBaseline: !res.hasPrev,
    fetchErrors: (raw.errors || []).slice(0, 10),
    counts: {
      dedupApps: snap.stats.dedupAppsAcrossRegions,
      recentChartApps7d: res.recentTop.length, recentChartApps7dTotal: res.recentTotal,
      chartMovers24h: res.moversTop.length, installGainers24h: res.gainersTop.length,
      notableRecentApps: Object.fromEntries(Object.entries(res.notable).map(([g, v]) => [g, v.length])),
    },
    recentChartApps7dByRegion: res.recentByRegion,
    regionsWithNo7dChartApps: Object.entries(res.recentByRegion).filter(([, n]) => n === 0).map(([g]) => g),
    recentChartApps7d: res.recentTop,
    chartMovers24h: res.moversTop,
    installGainers24h: res.gainersTop,
    notableRecentApps: res.notable,
    notableStats: res.notableStats,
  };
  if (!res.hasPrev) cand.note = '无历史快照：24h 对比项为空。';
  else if (hours != null && hours < 12) cand.note = "上一份快照仅 " + hours + " 小时前，'24h' 变化实际为约 " + hours + " 小时内的变化。";

  const out = OUT;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (!DRY) fs.mkdirSync(DIR, { recursive: true });
  const size = shrink(cand, out);

  if (!DRY) {
    for (const fn of ['snapshot_latest.json', 'snapshot_' + today + '.json']) {
      const tmp = path.join(DIR, fn + '.tmp');
      fs.writeFileSync(tmp, JSON.stringify(snap, null, 1));
      fs.renameSync(tmp, path.join(DIR, fn));
    }
  }
  console.log(JSON.stringify({
    ok: true, dryRun: DRY, candidates: out, bytes: size, runtimeSec: Math.round((Date.now() - t0) / 100) / 10,
    previousSnapshot: cand.previousSnapshot.fetchedAt, hoursSincePrev: hours, counts: cand.counts,
    fetchErrors: (raw.errors || []).length, fetchErrorSamples: (raw.errors || []).slice(0, 5), snapshotsUpdated: !DRY,
  }));
  process.exit(0);
}
main().catch((e) => { console.log(JSON.stringify({ ok: false, error: String(e && e.stack || e) })); process.exit(1); });
