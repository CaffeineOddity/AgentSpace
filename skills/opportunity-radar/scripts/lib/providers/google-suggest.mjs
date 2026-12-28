/**
 * @file Google Suggest 零成本搜索补全适配器：支持原词直查、字母抽样展开与模式词扩词。
 */

import { fetchTextWithRetry, sleepMs } from "../http-client.mjs";
import { computeModifierHitScore } from "../scoring.mjs";

const SUGGEST_ENDPOINT = "https://suggestqueries.google.com/complete/search";
const SUGGEST_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * @typedef {import("../schema.mjs").SourceHealth} SourceHealth
 *
 * @typedef {Object} GoogleSuggestConfig
 * @property {number} timeoutMs 单次请求超时毫秒数
 * @property {number} throttleMs 连续请求间的礼貌节流毫秒数
 * @property {number} maxRetries 瞬态故障重试次数
 * @property {number} retryDelayMs 重试基础等待毫秒数
 *
 * @typedef {Object} DirectSuggestResult
 * @property {string[]} suggestions 补全候选词数组（最多 10 条）
 * @property {SourceHealth} health 数据源健康状态
 *
 * @typedef {Object} AlphaSuggestResult
 * @property {string[]} uniqueSuggestions 去重后的字母展开补全词列表
 * @property {number} sampleSize 实际抽样字母数量
 * @property {SourceHealth} health 数据源健康状态
 *
 * @typedef {Object} ExpandedCandidate
 * @property {string} query 候选长尾查询词
 * @property {number} modifierHitScore 商业修饰词加权得分
 * @property {string[]} matchedHighCommercial 命中的高痛点/付费意愿修饰词
 * @property {string[]} matchedToolIntent 命中的工具形态词
 * @property {string} sourceBucket 发现来源分组（direct / alpha / modifier）
 *
 * @typedef {Object} PatternExpansionResult
 * @property {string} baseQuery 原始模式词
 * @property {number} directCount 原词直查条数
 * @property {number} alphaUniqueCount 字母展开去重数
 * @property {number} modifierUniqueCount 修饰词展开去重数
 * @property {ExpandedCandidate[]} candidates 去重并按商业价值排序的候选词列表
 * @property {SourceHealth} health 数据源健康状态
 */

/**
 * 解析 Google Suggest Firefox 客户端 JSON 响应体（纯函数）。
 * 预期格式：[queryString, [suggestion1, suggestion2, ...]]。
 *
 * @param {string} rawBody 响应原文
 * @returns {string[] | null} 规范化去重后的建议词列表；格式不符时返回 null
 */
export function parseGoogleSuggestPayload(rawBody) {
  /** @type {object | null | undefined} */
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length < 2 || !Array.isArray(parsed[1])) {
    return null;
  }
  /** @type {string[]} */
  const unique = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const item of parsed[1]) {
    if (typeof item !== "string") {
      continue;
    }
    const cleaned = item.trim();
    if (cleaned.length === 0) {
      continue;
    }
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(cleaned);
    }
  }
  return unique.slice(0, 10);
}

/**
 * Google Suggest 外部数据源适配器类。
 */
export class GoogleSuggestProvider {
  /**
   * @param {GoogleSuggestConfig} config 显式请求与节流配置
   */
  constructor(config) {
    /** @type {GoogleSuggestConfig} */
    this.config = {
      timeoutMs: config.timeoutMs,
      throttleMs: config.throttleMs,
      maxRetries: config.maxRetries,
      retryDelayMs: config.retryDelayMs,
    };
  }

  /**
   * 发起单次 Google Suggest 原词直查。
   *
   * @param {string} query 查询词
   * @returns {Promise<DirectSuggestResult>} 补全词列表与健康状态
   */
  async fetchDirectSuggestions(query) {
    const fetchedAt = new Date().toISOString();
    const url = `${SUGGEST_ENDPOINT}?client=firefox&hl=en&q=${encodeURIComponent(query)}`;

    try {
      const response = await fetchTextWithRetry({
        source: "google-suggest",
        url,
        headers: {
          "User-Agent": SUGGEST_USER_AGENT,
          Accept: "application/json, text/plain, */*",
        },
        timeoutMs: this.config.timeoutMs,
        maxRetries: this.config.maxRetries,
        retryDelayMs: this.config.retryDelayMs,
      });

      if (response.status === 429 || response.status === 403) {
        return {
          suggestions: [],
          health: {
            source: "google-suggest",
            status: "blocked",
            httpStatus: response.status,
            reason: `Google Suggest 返回 HTTP ${response.status} 限流或拒绝访问`,
            fetchedAt,
          },
        };
      }

      if (response.status !== 200) {
        return {
          suggestions: [],
          health: {
            source: "google-suggest",
            status: "error",
            httpStatus: response.status,
            reason: `Google Suggest 返回非预期状态码 HTTP ${response.status}`,
            fetchedAt,
          },
        };
      }

      const suggestions = parseGoogleSuggestPayload(response.body);
      if (suggestions === null) {
        return {
          suggestions: [],
          health: {
            source: "google-suggest",
            status: "error",
            httpStatus: response.status,
            reason: "Google Suggest 响应体不是预期的 JSON 数组结构",
            fetchedAt,
          },
        };
      }

      return {
        suggestions,
        health: {
          source: "google-suggest",
          status: "ok",
          httpStatus: response.status,
          reason: "",
          fetchedAt,
        },
      };
    } catch (error) {
      return {
        suggestions: [],
        health: {
          source: "google-suggest",
          status: "error",
          httpStatus: null,
          reason: error instanceof Error ? error.message : String(error),
          fetchedAt,
        },
      };
    }
  }

  /**
   * 执行字母后缀抽样展开（query + " " + letter），礼貌节流并去重。
   *
   * @param {string} query 原始查询词
   * @param {readonly string[]} letters 抽样字母列表
   * @returns {Promise<AlphaSuggestResult>} 字母展开去重结果与健康状态
   */
  async fetchAlphaSampleSuggestions(query, letters) {
    /** @type {string[]} */
    const uniqueSuggestions = [];
    /** @type {Set<string>} */
    const seen = new Set();
    /** @type {SourceHealth} */
    let lastHealth = {
      source: "google-suggest",
      status: "ok",
      httpStatus: 200,
      reason: "",
      fetchedAt: new Date().toISOString(),
    };

    for (let i = 0; i < letters.length; i += 1) {
      if (i > 0 && this.config.throttleMs > 0) {
        await sleepMs(this.config.throttleMs);
      }
      const expandedQuery = `${query} ${letters[i]}`;
      const result = await this.fetchDirectSuggestions(expandedQuery);
      lastHealth = result.health;

      if (result.health.status === "blocked") {
        return {
          uniqueSuggestions,
          sampleSize: i + 1,
          health: result.health,
        };
      }

      for (const suggestion of result.suggestions) {
        const key = suggestion.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          uniqueSuggestions.push(suggestion);
        }
      }
    }

    return {
      uniqueSuggestions,
      sampleSize: letters.length,
      health: lastHealth,
    };
  }

  /**
   * 对 pattern 模式词执行三组扩词：原词直查 + 字母抽样 + 商业修饰词组合。
   *
   * @param {string} baseQuery 模式词
   * @param {readonly string[]} letters 抽样字母列表
   * @param {readonly string[]} modifiers 商业修饰词列表
   * @returns {Promise<PatternExpansionResult>} 排序后的候选 seed 列表与状态
   */
  async expandPatternQuery(baseQuery, letters, modifiers) {
    /** @type {Map<string, ExpandedCandidate>} */
    const candidateMap = new Map();
    const baseLower = baseQuery.trim().toLowerCase();

    /**
     * 登记候选词并计算修饰词商业分。
     *
     * @param {string} term 候选词
     * @param {string} sourceBucket 来源分组
     */
    const registerCandidate = (term, sourceBucket) => {
      const normalized = term.trim().toLowerCase();
      if (normalized.length === 0 || normalized === baseLower || candidateMap.has(normalized)) {
        return;
      }
      const mod = computeModifierHitScore([term]);
      candidateMap.set(normalized, {
        query: term.trim(),
        modifierHitScore: mod.score,
        matchedHighCommercial: mod.matchedHighCommercial,
        matchedToolIntent: mod.matchedToolIntent,
        sourceBucket,
      });
    };

    // 1. 原词直查
    const directRes = await this.fetchDirectSuggestions(baseQuery);
    for (const s of directRes.suggestions) {
      registerCandidate(s, "direct");
    }
    if (directRes.health.status === "blocked") {
      return {
        baseQuery,
        directCount: directRes.suggestions.length,
        alphaUniqueCount: 0,
        modifierUniqueCount: 0,
        candidates: Array.from(candidateMap.values()),
        health: directRes.health,
      };
    }

    // 2. 字母抽样展开
    if (this.config.throttleMs > 0) {
      await sleepMs(this.config.throttleMs);
    }
    const alphaRes = await this.fetchAlphaSampleSuggestions(baseQuery, letters);
    for (const s of alphaRes.uniqueSuggestions) {
      registerCandidate(s, "alpha");
    }
    if (alphaRes.health.status === "blocked") {
      return {
        baseQuery,
        directCount: directRes.suggestions.length,
        alphaUniqueCount: alphaRes.uniqueSuggestions.length,
        modifierUniqueCount: 0,
        candidates: Array.from(candidateMap.values()),
        health: alphaRes.health,
      };
    }

    // 3. 修饰词组合展开
    /** @type {Set<string>} */
    const modifierSeen = new Set();
    let finalHealth = alphaRes.health;
    for (let i = 0; i < modifiers.length; i += 1) {
      if (this.config.throttleMs > 0) {
        await sleepMs(this.config.throttleMs);
      }
      const modQuery = `${baseQuery} ${modifiers[i]}`;
      const modRes = await this.fetchDirectSuggestions(modQuery);
      finalHealth = modRes.health;
      if (modRes.health.status === "blocked") {
        break;
      }
      for (const s of modRes.suggestions) {
        modifierSeen.add(s.toLowerCase());
        registerCandidate(s, "modifier");
      }
    }

    const candidates = Array.from(candidateMap.values()).sort((a, b) => {
      if (b.modifierHitScore !== a.modifierHitScore) {
        return b.modifierHitScore - a.modifierHitScore;
      }
      return a.query.localeCompare(b.query);
    });

    return {
      baseQuery,
      directCount: directRes.suggestions.length,
      alphaUniqueCount: alphaRes.uniqueSuggestions.length,
      modifierUniqueCount: modifierSeen.size,
      candidates,
      health: finalHealth,
    };
  }
}
