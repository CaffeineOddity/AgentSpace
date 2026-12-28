/**
 * @file 统一指标 Provider 接口：Phase 1 零成本代理实现（FreeProxyMetricsProvider）与 Phase 2 精确 SEO API 预留（ExactSeoMetricsProvider）。
 */

import { SUGGEST_ALPHA_SAMPLE_LETTERS } from "../constants.mjs";
import { ProviderNotConfiguredError } from "../errors.mjs";
import {
  createEmptyPhase2SeoMetrics,
  validatePhase2SeoMetrics,
} from "../schema.mjs";
import { computeModifierHitScore } from "../scoring.mjs";
import { analyzeSerpResults } from "./serp.mjs";
import {
  createEmptyStoreSummary,
  mergeStoreSummaries,
  summarizeChromeStoreFromSerp,
} from "./store.mjs";

/**
 * @typedef {import("../schema.mjs").KeywordIntent} KeywordIntent
 * @typedef {import("../schema.mjs").DiscoveryChannel} DiscoveryChannel
 * @typedef {import("../schema.mjs").Phase1DemandMetrics} Phase1DemandMetrics
 * @typedef {import("../schema.mjs").Phase2SeoMetrics} Phase2SeoMetrics
 * @typedef {import("../schema.mjs").SourceHealth} SourceHealth
 * @typedef {import("../schema.mjs").StoreSummary} StoreSummary
 * @typedef {import("./serp.mjs").SerpAnalysis} SerpAnalysis
 * @typedef {import("./community.mjs").CommunityPost} CommunityPost
 *
 * @typedef {Object} EvaluationTarget
 * @property {string} id 词条 ID
 * @property {string} query 查询词
 * @property {KeywordIntent} intent 五大意图
 * @property {readonly DiscoveryChannel[]} channels 渠道列表
 * @property {readonly string[]} tags 标签列表
 * @property {string} note 说明备注
 *
 * @typedef {Object} CollectedMetricsBundle
 * @property {"phase1-proxy" | "phase2-verified"} dataPhase 数据阶段标识
 * @property {Phase1DemandMetrics} phase1Demand Phase 1 需求代理指标
 * @property {Phase2SeoMetrics} phase2Seo Phase 2 精确 SEO 指标
 * @property {string[]} suggestDirectSuggestions 原词直查建议词列表
 * @property {string[]} suggestAlphaSampleSuggestions 字母展开样本建议词（最多保留前 20 条展示）
 * @property {SerpAnalysis} serpAnalysis SERP 竞品结构分析
 * @property {CommunityPost[]} communityTopPosts 社区 Top 帖子明细
 * @property {StoreSummary} storeSummary 商店竞品统计摘要
 * @property {SourceHealth[]} sources 各数据源健康状态记录
 */

/**
 * 统一指标 Provider 抽象基类（仅用于外部连接器契约约束）。
 */
export class BaseMetricsProvider {
  /**
   * 采集目标词条的完整指标集合。
   *
   * @param {EvaluationTarget} _target 目标评估词条
   * @returns {Promise<CollectedMetricsBundle>} 指标集合
   */
  async collect(_target) {
    throw new Error("BaseMetricsProvider.collect 必须由具体子类实现");
  }
}

/**
 * Phase 1 零成本代理指标采集 Provider：通过依赖注入组合 Suggest、SERP、HN、Reddit、Store 适配器。
 */
export class FreeProxyMetricsProvider extends BaseMetricsProvider {
  /**
   * @param {{
   *   suggestProvider: import("./google-suggest.mjs").GoogleSuggestProvider,
   *   serpProvider: { fetchTop10: (query: string) => Promise<import("./serp.mjs").SerpFetchResult> },
   *   hnProvider: import("./community.mjs").HnAlgoliaProvider,
   *   redditProvider: import("./community.mjs").RedditSearchProvider,
   *   appStoreProvider: import("./store.mjs").AppStoreProvider,
   *   alphaSampleLetters: readonly string[],
   * }} deps 显式注入的外部数据源适配器集合
   */
  constructor(deps) {
    super();
    this.suggestProvider = deps.suggestProvider;
    this.serpProvider = deps.serpProvider;
    this.hnProvider = deps.hnProvider;
    this.redditProvider = deps.redditProvider;
    this.appStoreProvider = deps.appStoreProvider;
    this.alphaSampleLetters = deps.alphaSampleLetters;
  }

  /**
   * 采集目标词条的 Phase 1 全部代理指标，Phase 2 精确字段严格保持 null。
   *
   * @param {EvaluationTarget} target 目标评估词条
   * @returns {Promise<CollectedMetricsBundle>} Phase 1 采集结果集合
   */
  async collect(target) {
    const nowMs = Date.now();
    const nowEpochSeconds = Math.floor(nowMs / 1000);
    const nowIso = new Date(nowMs).toISOString();
    const currentYear = new Date(nowMs).getUTCFullYear();
    /** @type {SourceHealth[]} */
    const sources = [];

    const wantsGoogle = target.channels.includes("google");
    const wantsHn = target.channels.includes("hn");
    const wantsReddit = target.channels.includes("reddit");
    const wantsAppStore = target.channels.includes("app-store");
    const wantsChromeStore = target.channels.includes("chrome-store");

    // 1. Google Suggest（仅当渠道含 google）
    /** @type {string[]} */
    let directSuggestions = [];
    /** @type {string[]} */
    let alphaSuggestions = [];
    let alphaSampleSize = 0;

    if (wantsGoogle) {
      const directRes = await this.suggestProvider.fetchDirectSuggestions(target.query);
      directSuggestions = directRes.suggestions;
      if (directRes.health.status === "ok") {
        const alphaRes = await this.suggestProvider.fetchAlphaSampleSuggestions(
          target.query,
          this.alphaSampleLetters
        );
        alphaSuggestions = alphaRes.uniqueSuggestions;
        alphaSampleSize = alphaRes.sampleSize;
        sources.push(alphaRes.health);
      } else {
        sources.push(directRes.health);
      }
    } else {
      sources.push({
        source: "google-suggest",
        status: "skipped",
        httpStatus: null,
        reason: "词条渠道不包含 google，跳过 Google Suggest 采集",
        fetchedAt: nowIso,
      });
    }

    // 2. 并行采集 SERP、HN、Reddit、App Store（互不阻塞）
    const serpPromise = wantsGoogle
      ? this.serpProvider.fetchTop10(target.query)
      : Promise.resolve({
          items: [],
          health: {
            source: "serp",
            status: /** @type {const} */ ("skipped"),
            httpStatus: null,
            reason: "词条渠道不包含 google，跳过 SERP 采集",
            fetchedAt: nowIso,
          },
        });

    const hnPromise = wantsHn
      ? this.hnProvider.searchRecent90Days(target.query, nowEpochSeconds)
      : Promise.resolve({
          postCount90d: 0,
          engagementSum: 0,
          paidComplaintHits: 0,
          topPosts: [],
          rawTexts: [],
          health: {
            source: "hn",
            status: /** @type {const} */ ("skipped"),
            httpStatus: null,
            reason: "词条渠道不包含 hn，跳过 HN Algolia 采集",
            fetchedAt: nowIso,
          },
        });

    const redditPromise = wantsReddit
      ? this.redditProvider.searchRecent90Days(target.query, nowEpochSeconds)
      : Promise.resolve({
          postCount90d: 0,
          engagementSum: 0,
          paidComplaintHits: 0,
          topPosts: [],
          rawTexts: [],
          health: {
            source: "reddit",
            status: /** @type {const} */ ("skipped"),
            httpStatus: null,
            reason: "词条渠道不包含 reddit，跳过 Reddit 采集",
            fetchedAt: nowIso,
          },
        });

    const appStorePromise = wantsAppStore
      ? this.appStoreProvider.searchTop10Apps(target.query, nowMs)
      : Promise.resolve({
          summary: createEmptyStoreSummary(),
          health: {
            source: "app-store",
            status: /** @type {const} */ ("skipped"),
            httpStatus: null,
            reason: "词条渠道不包含 app-store，跳过 App Store 采集",
            fetchedAt: nowIso,
          },
        });

    const [serpRes, hnRes, redditRes, appStoreRes] = await Promise.all([
      serpPromise,
      hnPromise,
      redditPromise,
      appStorePromise,
    ]);

    sources.push(serpRes.health, hnRes.health, redditRes.health, appStoreRes.health);

    // 3. 修饰词得分计算（原词 + 直接补全词 + 字母展开补全词）
    const modifierResult = computeModifierHitScore([
      target.query,
      ...directSuggestions,
      ...alphaSuggestions,
    ]);

    // 4. 社区指标汇总
    const communityPostCount90d = hnRes.postCount90d + redditRes.postCount90d;
    const communityEngagementSum = hnRes.engagementSum + redditRes.engagementSum;
    const paidComplaintHits = hnRes.paidComplaintHits + redditRes.paidComplaintHits;
    const communityTopPosts = [...hnRes.topPosts, ...redditRes.topPosts]
      .sort((a, b) => b.upvotes + b.comments * 2 - (a.upvotes + a.comments * 2))
      .slice(0, 10);
    const communityTexts = [...hnRes.rawTexts, ...redditRes.rawTexts];

    // 5. 先做一次 SERP 分桶（若需聚合 Chrome Web Store），再做完整 SERP 分析
    let combinedStoreSummary = appStoreRes.summary;
    const preliminarySerpAnalysis = analyzeSerpResults(
      serpRes.items,
      target.query,
      target.tags,
      modifierResult.score,
      communityTexts,
      combinedStoreSummary,
      currentYear
    );

    if (wantsChromeStore) {
      const chromeRes = summarizeChromeStoreFromSerp(preliminarySerpAnalysis.items, nowIso);
      combinedStoreSummary = mergeStoreSummaries(combinedStoreSummary, chromeRes.summary);
      sources.push(chromeRes.health);
    } else {
      sources.push({
        source: "chrome-store",
        status: "skipped",
        httpStatus: null,
        reason: "词条渠道不包含 chrome-store，跳过 Chrome Web Store 聚合",
        fetchedAt: nowIso,
      });
    }

    const finalSerpAnalysis = analyzeSerpResults(
      serpRes.items,
      target.query,
      target.tags,
      modifierResult.score,
      communityTexts,
      combinedStoreSummary,
      currentYear
    );

    // 6. Phase 2 精确 SEO API 显式标注未配置/跳过，所有 Phase 2 字段保持 null
    sources.push({
      source: "seo-api",
      status: "skipped",
      httpStatus: null,
      reason: "当前运行于 Phase 1 零成本代理模式，Phase 2 精确 SEO 字段保持 null",
      fetchedAt: nowIso,
    });

    /** @type {Phase1DemandMetrics} */
    const phase1Demand = {
      suggestDirectCount: directSuggestions.length,
      suggestAlphaUniqueCount: alphaSuggestions.length,
      suggestAlphaSampleSize: alphaSampleSize,
      modifierHitScore: modifierResult.score,
      communityPostCount90d,
      communityEngagementSum,
      paidComplaintHits,
      storeCandidateCount: combinedStoreSummary.candidateCount,
    };

    return {
      dataPhase: "phase1-proxy",
      phase1Demand,
      phase2Seo: createEmptyPhase2SeoMetrics(),
      suggestDirectSuggestions: directSuggestions,
      suggestAlphaSampleSuggestions: alphaSuggestions.slice(0, 20),
      serpAnalysis: finalSerpAnalysis,
      communityTopPosts,
      storeSummary: combinedStoreSummary,
      sources,
    };
  }
}

/**
 * Phase 2 各精确 SEO 商业 API 所需的环境变量映射表。
 */
const PHASE2_REQUIRED_ENV_MAP = Object.freeze({
  dataforseo: Object.freeze(["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"]),
  ahrefs: Object.freeze(["AHREFS_API_KEY"]),
  semrush: Object.freeze(["SEMRUSH_API_KEY"]),
  "google-ads": Object.freeze([
    "GOOGLE_ADS_DEVELOPER_TOKEN",
    "GOOGLE_ADS_CLIENT_ID",
    "GOOGLE_ADS_CLIENT_SECRET",
    "GOOGLE_ADS_REFRESH_TOKEN",
    "GOOGLE_ADS_CUSTOMER_ID",
  ]),
});

/**
 * Phase 2 精确 SEO 指标 Provider 预留实现：支持凭证检测、显式抛 ProviderNotConfiguredError
 * 以及将已拉取的精确指标与 Phase 1 代理指标合并输出 phase2-verified 集合。
 */
export class ExactSeoMetricsProvider extends BaseMetricsProvider {
  /**
   * @param {{
   *   providerName: "dataforseo" | "ahrefs" | "semrush" | "google-ads",
   *   env: Record<string, string | undefined>,
   *   baseProxyProvider: FreeProxyMetricsProvider,
   * }} config 显式配置（provider 标识、环境变量字典与 Phase 1 底层代理）
   */
  constructor(config) {
    super();
    this.providerName = config.providerName;
    this.env = config.env;
    this.baseProxyProvider = config.baseProxyProvider;
  }

  /**
   * 检查目标精确 SEO API 的必需环境变量是否完整；缺失时显式抛出 ProviderNotConfiguredError。
   *
   * @returns {void}
   */
  assertCredentialsConfigured() {
    const requiredKeys = PHASE2_REQUIRED_ENV_MAP[this.providerName];
    const missing = requiredKeys.filter((key) => {
      const value = this.env[key];
      return typeof value !== "string" || value.trim().length === 0;
    });
    if (missing.length > 0) {
      throw new ProviderNotConfiguredError(this.providerName, missing.join(", "));
    }
  }

  /**
   * 将 Phase 1 代理采集集合与外部精确 SEO 指标合并为 phase2-verified 集合（纯函数辅助方法）。
   *
   * @param {CollectedMetricsBundle} phase1Bundle Phase 1 代理采集集合
   * @param {Phase2SeoMetrics} rawPhase2Metrics Phase 2 精确 SEO 指标
   * @returns {CollectedMetricsBundle} 融合后的 phase2-verified 指标集合
   */
  mergeVerifiedSeoMetrics(phase1Bundle, rawPhase2Metrics) {
    const validatedSeo = validatePhase2SeoMetrics(rawPhase2Metrics, "phase2Seo");
    const updatedSources = phase1Bundle.sources.map((item) =>
      item.source === "seo-api"
        ? {
            source: "seo-api",
            status: /** @type {const} */ ("ok"),
            httpStatus: 200,
            reason: `已接入 Phase 2 精确指标（provider=${String(validatedSeo.provider)}）`,
            fetchedAt: validatedSeo.fetchedAt ?? new Date().toISOString(),
          }
        : item
    );

    return {
      ...phase1Bundle,
      dataPhase: "phase2-verified",
      phase2Seo: validatedSeo,
      sources: updatedSources,
    };
  }

  /**
   * 采集 Phase 2 精确指标；当前版本先校验凭证，未配置时显式抛 ProviderNotConfiguredError。
   *
   * @param {EvaluationTarget} _target 目标词条
   * @returns {Promise<CollectedMetricsBundle>} 指标集合
   */
  async collect(_target) {
    this.assertCredentialsConfigured();
    throw new ProviderNotConfiguredError(
      this.providerName,
      `${this.providerName} 在线 HTTP 客户端尚未启用，请通过 mergeVerifiedSeoMetrics 注入或升级至 Phase 2 实现`
    );
  }
}

/**
 * 工厂辅助：返回规范定义的 12 字母默认抽样集合副本（避免外部直接修改常量）。
 *
 * @returns {string[]} 12 字母抽样列表
 */
export function getStandardAlphaSampleLetters() {
  return [...SUGGEST_ALPHA_SAMPLE_LETTERS];
}
