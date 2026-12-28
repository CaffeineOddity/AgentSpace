/**
 * @file opportunity-radar 集成测试、黄金算例与实网 smoke 测试（使用 Node 内置 node:test）。
 */

import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ProviderNotConfiguredError } from "../lib/errors.mjs";
import { loadKeywords } from "../lib/keywords-store.mjs";
import { createEmptyPhase2SeoMetrics } from "../lib/schema.mjs";
import { scoreOpportunity } from "../lib/scoring.mjs";
import {
  analyzeSerpResults,
  classifySerpBucket,
  determineSerpOpportunityPattern,
} from "../lib/providers/serp.mjs";
import {
  ExactSeoMetricsProvider,
  FreeProxyMetricsProvider,
  getStandardAlphaSampleLetters,
} from "../lib/providers/metrics-provider.mjs";
import { GoogleSuggestProvider } from "../lib/providers/google-suggest.mjs";
import { DuckDuckGoSerpProvider } from "../lib/providers/serp.mjs";
import { HnAlgoliaProvider, RedditSearchProvider } from "../lib/providers/community.mjs";
import { AppStoreProvider } from "../lib/providers/store.mjs";

const execFileAsync = promisify(execFile);
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(TEST_DIR, "..", "..");
const CLI_PATH = path.resolve(SKILL_ROOT, "scripts", "cli.mjs");
const OFFICIAL_KEYWORDS_PATH = path.resolve(SKILL_ROOT, "config", "keywords.json");

/**
 * 执行 CLI 子命令并返回 stdout/stderr。
 *
 * @param {readonly string[]} args CLI 参数列表
 * @returns {Promise<{ stdout: string, stderr: string }>} 执行输出
 */
async function runCli(args) {
  return execFileAsync(process.execPath, [CLI_PATH, ...args], {
    cwd: SKILL_ROOT,
    timeout: 60000,
  });
}

test("1. config/keywords.json 28 条初始词表通过严格 Schema 与分布校验", async () => {
  const entries = await loadKeywords(OFFICIAL_KEYWORDS_PATH);
  assert.equal(entries.length, 28, "初始词表应精确包含 28 条");

  const patternCount = entries.filter((item) => item.kind === "pattern").length;
  const seedCount = entries.filter((item) => item.kind === "seed").length;
  assert.equal(patternCount, 12, "pattern 词条应为 12 条");
  assert.equal(seedCount, 16, "seed 词条应为 16 条");

  const googleCount = entries.filter((item) => item.channels.includes("google")).length;
  assert.equal(googleCount, 24, "包含 google 渠道的词条应为 24 条（85.7%）");

  const intentCounts = new Map();
  for (const item of entries) {
    intentCounts.set(item.intent, (intentCounts.get(item.intent) ?? 0) + 1);
  }
  assert.equal(intentCounts.get("convert"), 7);
  assert.equal(intentCounts.get("how-to"), 6);
  assert.equal(intentCounts.get("alternative"), 5);
  assert.equal(intentCounts.get("pain-point"), 5);
  assert.equal(intentCounts.get("store-gap"), 5);
});

test("2. CLI keywords list/add/disable/enable 端到端闭环（临时副本，不污染正式词表）", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "opportunity-radar-kw-"));
  const tempKeywordsPath = path.join(tmpDir, "keywords.json");

  try {
    await copyFile(OFFICIAL_KEYWORDS_PATH, tempKeywordsPath);

    // 2.1 list 过滤
    const listRes = await runCli([
      "keywords",
      "list",
      "--config",
      tempKeywordsPath,
      "--intent",
      "convert",
      "--kind",
      "seed",
    ]);
    assert.match(listRes.stdout, /共匹配 4 条搜索词/);
    assert.match(listRes.stdout, /seed-bank-statement-pdf-to-csv/);

    // 2.2 add 新词条
    const addRes = await runCli([
      "keywords",
      "add",
      "--config",
      tempKeywordsPath,
      "--id",
      "seed-test-ofx-to-csv",
      "--query",
      "ofx to csv converter offline",
      "--kind",
      "seed",
      "--intent",
      "convert",
      "--channels",
      "google,reddit",
      "--tags",
      "finance,csv,privacy",
      "--note",
      "测试新增词条",
    ]);
    assert.match(addRes.stdout, /当前词表共 29 条/);

    // 2.3 重复 add 显式失败（KeywordConflictError）
    await assert.rejects(
      runCli([
        "keywords",
        "add",
        "--config",
        tempKeywordsPath,
        "--id",
        "seed-test-ofx-to-csv",
        "--query",
        "another query",
        "--kind",
        "seed",
        "--intent",
        "convert",
        "--channels",
        "google",
      ]),
      (error) => {
        assert.match(error.stderr, /KEYWORD_CONFLICT/);
        return true;
      }
    );

    // 2.4 disable 软停用：默认 list 不可见，--all 可见且状态为 disabled
    const disableRes = await runCli([
      "keywords",
      "disable",
      "--config",
      tempKeywordsPath,
      "--id",
      "seed-test-ofx-to-csv",
    ]);
    assert.match(disableRes.stdout, /已停用词条/);

    const listEnabled = await runCli(["keywords", "list", "--config", tempKeywordsPath]);
    assert.match(listEnabled.stdout, /共匹配 28 条搜索词/);
    assert.doesNotMatch(listEnabled.stdout, /seed-test-ofx-to-csv/);

    const listAll = await runCli(["keywords", "list", "--config", tempKeywordsPath, "--all"]);
    assert.match(listAll.stdout, /共匹配 29 条搜索词/);
    assert.match(listAll.stdout, /\| disabled \| seed-test-ofx-to-csv \|/);

    // 2.5 enable 重新启用
    await runCli([
      "keywords",
      "enable",
      "--config",
      tempKeywordsPath,
      "--id",
      "seed-test-ofx-to-csv",
    ]);
    const listAfterEnable = await runCli(["keywords", "list", "--config", tempKeywordsPath]);
    assert.match(listAfterEnable.stdout, /共匹配 29 条搜索词/);
    assert.match(listAfterEnable.stdout, /\| enabled \| seed-test-ofx-to-csv \|/);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("3. 评分模型黄金算例 A（Go 92 分）、B（Watch 55 分）、C（Hard Veto Drop）精确断言", () => {
  // 样例 A：bank statement pdf to csv -> Go 92 分
  const serpA = [
    { rank: 1, url: "https://tool1.example/csv", domain: "tool1.example", title: "Bank PDF to CSV", snippet: "Convert online", bucket: "indie_or_niche_tool" },
    { rank: 2, url: "https://smallpdf.com/pdf-to-csv", domain: "smallpdf.com", title: "Smallpdf", snippet: "Upload PDF", bucket: "vertical_incumbent" },
    { rank: 3, url: "https://www.reddit.com/r/accounting/comments/1", domain: "reddit.com", title: "Best bank pdf to csv?", snippet: "Tired of watermark", bucket: "ugc_forum" },
    { rank: 4, url: "https://tool2.example/csv", domain: "tool2.example", title: "Statement CSV", snippet: "Convert", bucket: "indie_or_niche_tool" },
    { rank: 5, url: "https://www.reddit.com/r/bookkeeping/comments/2", domain: "reddit.com", title: "Need CSV extractor", snippet: "Paywall", bucket: "ugc_forum" },
    { rank: 6, url: "https://tool3.example/csv", domain: "tool3.example", title: "CSV parser", snippet: "Convert", bucket: "indie_or_niche_tool" },
    { rank: 7, url: "https://www.adobe.com/acrobat", domain: "adobe.com", title: "Adobe Acrobat", snippet: "PDF", bucket: "big_tech" },
    { rank: 8, url: "https://tool4.example/csv", domain: "tool4.example", title: "Bank CSV", snippet: "Convert", bucket: "indie_or_niche_tool" },
    { rank: 9, url: "https://quora.com/How-convert", domain: "quora.com", title: "How to convert", snippet: "Forum", bucket: "ugc_forum" },
    { rank: 10, url: "https://medium.com/post", domain: "medium.com", title: "Guide", snippet: "Article", bucket: "content_media" },
  ];
  const patternA = determineSerpOpportunityPattern(
    serpA,
    "bank statement pdf to csv",
    4.5,
    ["paywall_or_watermark_friction", "privacy_upload_friction"]
  );
  assert.equal(patternA, "forum_gap");

  const resultA = scoreOpportunity({
    query: "bank statement pdf to csv",
    intent: "convert",
    channels: ["google", "reddit"],
    tags: [
      "pdf",
      "finance",
      "web",
      "b2b",
      "credit-pack",
      "client-side-feasible",
      "single-screen-io",
    ],
    phase1Demand: {
      suggestDirectCount: 10,
      suggestAlphaUniqueCount: 90,
      suggestAlphaSampleSize: 12,
      modifierHitScore: 4.5,
      communityPostCount90d: 12,
      communityEngagementSum: 420,
      paidComplaintHits: 3,
      storeCandidateCount: 0,
    },
    phase2Seo: createEmptyPhase2SeoMetrics(),
    serpItems: serpA,
    serpOpportunityPattern: patternA,
    weaknessSignals: ["paywall_or_watermark_friction", "privacy_upload_friction"],
    weakStoreCompetitorCount: 0,
  });

  assert.equal(resultA.dataPhase, "phase1-proxy");
  assert.deepEqual(resultA.dimensions, {
    demandStrength: 98,
    competitionWeakness: 100,
    monetizationClarity: 74,
    mvpFeasibility: 95,
  });
  assert.equal(resultA.totalScore, 92);
  assert.deepEqual(resultA.vetoReasons, []);
  assert.equal(resultA.decision, "Go");

  // 样例 B：svg to png transparent -> Watch 55 分（Top 5 巨头=3 未触发 giant_monopoly）
  const serpB = [
    { rank: 1, url: "https://www.adobe.com/svg-to-png", domain: "adobe.com", title: "Adobe SVG", snippet: "Convert", bucket: "big_tech" },
    { rank: 2, url: "https://cloudconvert.com/svg-to-png", domain: "cloudconvert.com", title: "CloudConvert", snippet: "Convert", bucket: "vertical_incumbent" },
    { rank: 3, url: "https://convertio.co/svg-png/", domain: "convertio.co", title: "Convertio", snippet: "Convert", bucket: "vertical_incumbent" },
    { rank: 4, url: "https://svgtopng.example/", domain: "svgtopng.example", title: "SVG to PNG", snippet: "Online tool", bucket: "indie_or_niche_tool" },
    { rank: 5, url: "https://svgtool.example/", domain: "svgtool.example", title: "SVG Tool", snippet: "Convert", bucket: "indie_or_niche_tool" },
    { rank: 6, url: "https://freeconvert.com/svg-to-png", domain: "freeconvert.com", title: "FreeConvert", snippet: "Convert", bucket: "vertical_incumbent" },
    { rank: 7, url: "https://www.canva.com/svg-to-png", domain: "canva.com", title: "Canva", snippet: "Design", bucket: "big_tech" },
    { rank: 8, url: "https://pngmaker.example/", domain: "pngmaker.example", title: "PNG Maker", snippet: "Tool", bucket: "indie_or_niche_tool" },
    { rank: 9, url: "https://medium.com/svg", domain: "medium.com", title: "Guide", snippet: "Post", bucket: "content_media" },
    { rank: 10, url: "https://youtube.com/watch?v=1", domain: "youtube.com", title: "Video", snippet: "Tutorial", bucket: "content_media" },
  ];
  const patternB = determineSerpOpportunityPattern(
    serpB,
    "svg to png transparent",
    2.5,
    ["privacy_upload_friction"]
  );
  assert.notEqual(patternB, "giant_monopoly");

  const resultB = scoreOpportunity({
    query: "svg to png transparent",
    intent: "convert",
    channels: ["google"],
    tags: ["image", "design", "web", "client-side-feasible", "single-screen-io"],
    phase1Demand: {
      suggestDirectCount: 10,
      suggestAlphaUniqueCount: 60,
      suggestAlphaSampleSize: 12,
      modifierHitScore: 2.5,
      communityPostCount90d: 1,
      communityEngagementSum: 15,
      paidComplaintHits: 0,
      storeCandidateCount: 0,
    },
    phase2Seo: createEmptyPhase2SeoMetrics(),
    serpItems: serpB,
    serpOpportunityPattern: patternB,
    weaknessSignals: ["privacy_upload_friction"],
    weakStoreCompetitorCount: 0,
  });

  assert.deepEqual(resultB.dimensions, {
    demandStrength: 68,
    competitionWeakness: 37,
    monetizationClarity: 32,
    mvpFeasibility: 95,
  });
  assert.equal(resultB.totalScore, 55);
  assert.deepEqual(resultB.vetoReasons, []);
  assert.equal(resultB.decision, "Watch");

  // 样例 C：how to tie a tie -> 触发 VETO_NO_TOOL_FORM 直接 Drop
  const serpC = [
    { rank: 1, url: "https://www.youtube.com/watch?v=tie", domain: "youtube.com", title: "How to tie a tie", snippet: "Video guide", bucket: "content_media" },
    { rank: 2, url: "https://www.wikihow.com/Tie-a-Tie", domain: "wikihow.com", title: "How to Tie a Tie", snippet: "Steps", bucket: "content_media" },
  ];
  const resultC = scoreOpportunity({
    query: "how to tie a tie",
    intent: "how-to",
    channels: ["google"],
    tags: ["lifestyle"],
    phase1Demand: {
      suggestDirectCount: 10,
      suggestAlphaUniqueCount: 80,
      suggestAlphaSampleSize: 12,
      modifierHitScore: 0,
      communityPostCount90d: 0,
      communityEngagementSum: 0,
      paidComplaintHits: 0,
      storeCandidateCount: 0,
    },
    phase2Seo: createEmptyPhase2SeoMetrics(),
    serpItems: serpC,
    serpOpportunityPattern: "mixed_competitive",
    weaknessSignals: [],
    weakStoreCompetitorCount: 0,
  });

  assert.ok(resultC.vetoReasons.includes("VETO_NO_TOOL_FORM"));
  assert.equal(resultC.decision, "Drop");
});

test("4. Phase 2 精确 SEO 融合分支与 ExactSeoMetricsProvider 未配置凭证显式抛错", async () => {
  // 4.1 Phase 2 融合公式验证
  const serpMixed = [
    { rank: 1, url: "https://smallpdf.com/x", domain: "smallpdf.com", title: "Smallpdf", snippet: "PDF", bucket: "vertical_incumbent" },
    { rank: 2, url: "https://www.reddit.com/r/pdf/1", domain: "reddit.com", title: "Need tool", snippet: "Paid", bucket: "ugc_forum" },
  ];
  const phase2Result = scoreOpportunity({
    query: "bank statement pdf to csv",
    intent: "convert",
    channels: ["google"],
    tags: ["pdf", "finance", "b2b", "client-side-feasible", "single-screen-io"],
    phase1Demand: {
      suggestDirectCount: 8,
      suggestAlphaUniqueCount: 60,
      suggestAlphaSampleSize: 12,
      modifierHitScore: 3.0,
      communityPostCount90d: 4,
      communityEngagementSum: 80,
      paidComplaintHits: 2,
      storeCandidateCount: 0,
    },
    phase2Seo: {
      monthlySearchVolume: 5000, // volumeScore = 85
      keywordDifficulty: 25, // kdWeakness = 75
      cpcUsd: 2.4, // cpcScore = 85
      competitionLevel: "high", // +10 -> marketMonetScore = 95
      trend12m: 0.3, // trendScore = round(55 + 27) = 82
      provider: "dataforseo",
      fetchedAt: "2026-12-28T00:00:00.000Z",
    },
    serpItems: serpMixed,
    serpOpportunityPattern: "mixed_competitive",
    weaknessSignals: ["privacy_upload_friction"],
    weakStoreCompetitorCount: 0,
  });

  assert.equal(phase2Result.dataPhase, "phase2-verified");
  assert.equal(phase2Result.competitionConfidence, "high");
  // demandP1 = 24 + 20 + 12 + 16 = 72; fused = round(85*0.65 + 82*0.15 + 72*0.20) = round(55.25 + 12.3 + 14.4) = 82
  assert.equal(phase2Result.dimensions.demandStrength, 82);
  // compP1 = 50 - 10 + 10 + 5 + 6 = 61; fused = round(75*0.60 + 61*0.40) = round(45 + 24.4) = 69
  assert.equal(phase2Result.dimensions.competitionWeakness, 69);
  // monetP1 = 24 + 20 + 0 + 20 + 8 = 72; fused = round(95*0.45 + 72*0.55) = round(42.75 + 39.6) = 82
  assert.equal(phase2Result.dimensions.monetizationClarity, 82);
  assert.equal(phase2Result.dimensions.mvpFeasibility, 95);
  assert.equal(phase2Result.decision, "Go");

  // 4.2 ExactSeoMetricsProvider 缺失环境变量时显式抛 ProviderNotConfiguredError
  const dummyProxy = new FreeProxyMetricsProvider({
    suggestProvider: new GoogleSuggestProvider({
      timeoutMs: 5000,
      throttleMs: 100,
      maxRetries: 0,
      retryDelayMs: 200,
    }),
    serpProvider: new DuckDuckGoSerpProvider({
      timeoutMs: 5000,
      maxRetries: 0,
      retryDelayMs: 200,
    }),
    hnProvider: new HnAlgoliaProvider({
      timeoutMs: 5000,
      maxRetries: 0,
      retryDelayMs: 200,
    }),
    redditProvider: new RedditSearchProvider({
      timeoutMs: 5000,
      maxRetries: 0,
      retryDelayMs: 200,
    }),
    appStoreProvider: new AppStoreProvider({
      timeoutMs: 5000,
      maxRetries: 0,
      retryDelayMs: 200,
    }),
    alphaSampleLetters: getStandardAlphaSampleLetters(),
  });

  const exactProvider = new ExactSeoMetricsProvider({
    providerName: "dataforseo",
    env: {},
    baseProxyProvider: dummyProxy,
  });

  await assert.rejects(
    exactProvider.collect({
      id: "test-1",
      query: "bank statement pdf to csv",
      intent: "convert",
      channels: ["google"],
      tags: ["pdf"],
      note: "",
    }),
    (error) => {
      assert.ok(error instanceof ProviderNotConfiguredError);
      assert.match(error.message, /DATAFORSEO_LOGIN/);
      return true;
    }
  );
});

test("5. SERP 域名 6 桶分类与特例路径规则校验", () => {
  assert.equal(
    classifySerpBucket(
      { rank: 1, url: "https://chromewebstore.google.com/detail/abc", domain: "chromewebstore.google.com", title: "Ext", snippet: "" },
      "export to csv"
    ),
    "store_listing"
  );
  assert.equal(
    classifySerpBucket(
      { rank: 2, url: "https://github.com/org/repo/issues/42", domain: "github.com", title: "Issue", snippet: "" },
      "pdf to csv"
    ),
    "ugc_forum"
  );
  assert.equal(
    classifySerpBucket(
      { rank: 3, url: "https://github.com/org/repo", domain: "github.com", title: "Repo", snippet: "" },
      "pdf to csv"
    ),
    "big_tech"
  );
  assert.equal(
    classifySerpBucket(
      { rank: 4, url: "https://www.ilovepdf.com/compress_pdf", domain: "ilovepdf.com", title: "iLovePDF", snippet: "" },
      "compress pdf"
    ),
    "vertical_incumbent"
  );

  const analysis = analyzeSerpResults(
    [
      { rank: 1, url: "https://smallpdf.com/compress", domain: "smallpdf.com", title: "Smallpdf", snippet: "Upgrade to pro to remove limit" },
      { rank: 2, url: "https://bankstatementconverter.com/", domain: "bankstatementconverter.com", title: "Bank Statement Converter", snippet: "Convert PDF to CSV" },
    ],
    "bank statement pdf to csv",
    ["pdf", "finance", "client-side-feasible"],
    3.5,
    [],
    { candidateCount: 0, weakCompetitorCount: 0, topApps: [] },
    2026
  );
  assert.ok(analysis.weaknessSignals.includes("paywall_or_watermark_friction"));
  assert.ok(analysis.weaknessSignals.includes("privacy_upload_friction"));
});

test("6. 真实联网 smoke test：evaluate 对 2 条真实种子词跑通采集、评分与报告落盘", async () => {
  const tmpOutDir = await mkdtemp(path.join(os.tmpdir(), "opportunity-radar-smoke-"));

  try {
    // 种子词 1：bank statement pdf to csv（含 google, hn, reddit，验证真实采集与受限源显式标注）
    const eval1 = await runCli([
      "evaluate",
      "--query",
      "bank statement pdf to csv",
      "--intent",
      "convert",
      "--channels",
      "google,hn,reddit",
      "--tags",
      "pdf,finance,web,b2b,credit-pack,client-side-feasible",
      "--out",
      tmpOutDir,
    ]);
    assert.match(eval1.stdout, /Opportunity Radar 商业机会简报/);
    assert.match(eval1.stdout, /bank statement pdf to csv/);

    const jsonMatch1 = eval1.stdout.match(/- JSON:\s*(.+\.json)/);
    assert.ok(jsonMatch1 !== null, "evaluate 应输出 JSON 报告路径");
    const report1 = JSON.parse(await readFile(jsonMatch1[1].trim(), "utf8"));

    assert.equal(report1.evaluations.length, 1);
    const ev1 = report1.evaluations[0];
    assert.equal(ev1.metrics.dataPhase, "phase1-proxy");
    assert.equal(ev1.metrics.phase2Seo.monthlySearchVolume, null);
    assert.equal(ev1.metrics.phase2Seo.keywordDifficulty, null);
    assert.equal(ev1.metrics.phase2Seo.cpcUsd, null);

    const suggestHealth1 = ev1.metrics.sources.find((s) => s.source === "google-suggest");
    const hnHealth1 = ev1.metrics.sources.find((s) => s.source === "hn");
    const serpHealth1 = ev1.metrics.sources.find((s) => s.source === "serp");
    const redditHealth1 = ev1.metrics.sources.find((s) => s.source === "reddit");

    assert.equal(suggestHealth1.status, "ok");
    assert.ok(ev1.metrics.phase1Demand.suggestDirectCount >= 1, "Google Suggest 应返回真实补全建议");
    assert.equal(hnHealth1.status, "ok");
    assert.ok(["ok", "blocked"].includes(serpHealth1.status), "SERP 状态应显式为 ok 或 blocked");
    assert.ok(["ok", "blocked", "error"].includes(redditHealth1.status), "Reddit 状态应显式记录");

    // 种子词 2：how to compress pdf under 1mb
    const eval2 = await runCli([
      "evaluate",
      "--query",
      "how to compress pdf under 1mb",
      "--intent",
      "how-to",
      "--channels",
      "google",
      "--tags",
      "pdf,web,client-side-feasible,single-screen-io,privacy",
      "--out",
      tmpOutDir,
    ]);
    const jsonMatch2 = eval2.stdout.match(/- JSON:\s*(.+\.json)/);
    const mdMatch2 = eval2.stdout.match(/- Markdown:\s*(.+\.md)/);
    assert.ok(jsonMatch2 !== null && mdMatch2 !== null);

    const mdStat = await stat(mdMatch2[1].trim());
    assert.ok(mdStat.size > 200, "生成的 Markdown 报告应包含完整内容");
    const report2 = JSON.parse(await readFile(jsonMatch2[1].trim(), "utf8"));
    assert.equal(report2.evaluations[0].score.dataPhase, "phase1-proxy");
    assert.ok(["Go", "Watch", "Drop"].includes(report2.evaluations[0].score.decision));
  } finally {
    await rm(tmpOutDir, { recursive: true, force: true });
  }
});
