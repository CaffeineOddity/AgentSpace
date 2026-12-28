/**
 * @file 应用/插件商店竞品采集适配器：Apple iTunes Search API 与 Chrome Web Store 诚实聚合器。
 */

import { fetchTextWithRetry } from "../http-client.mjs";

const ITUNES_SEARCH_ENDPOINT = "https://itunes.apple.com/search";
const STORE_USER_AGENT = "opportunity-radar:v1.0 (indie-research-cli)";
const DAYS_IN_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {import("../schema.mjs").SourceHealth} SourceHealth
 * @typedef {import("../schema.mjs").StoreSummary} StoreSummary
 * @typedef {import("../schema.mjs").ClassifiedSerpItem} ClassifiedSerpItem
 *
 * @typedef {Object} StoreFetchResult
 * @property {StoreSummary} summary 商店竞品统计摘要
 * @property {SourceHealth} health 数据源健康状态
 */

/**
 * 构造空的商店竞品统计摘要（纯函数）。
 *
 * @returns {StoreSummary} 空商店摘要
 */
export function createEmptyStoreSummary() {
  return {
    candidateCount: 0,
    weakCompetitorCount: 0,
    topApps: [],
  };
}

/**
 * 合并两个商店竞品统计摘要（纯函数，不修改入参）。
 *
 * @param {StoreSummary} left 摘要 A
 * @param {StoreSummary} right 摘要 B
 * @returns {StoreSummary} 合并后的摘要
 */
export function mergeStoreSummaries(left, right) {
  return {
    candidateCount: left.candidateCount + right.candidateCount,
    weakCompetitorCount: left.weakCompetitorCount + right.weakCompetitorCount,
    topApps: [...left.topApps, ...right.topApps].slice(0, 10),
  };
}

/**
 * Apple App Store（iTunes Search API）公开检索适配器。
 */
export class AppStoreProvider {
  /**
   * @param {{ timeoutMs: number, maxRetries: number, retryDelayMs: number }} config 显式请求配置
   */
  constructor(config) {
    this.config = {
      timeoutMs: config.timeoutMs,
      maxRetries: config.maxRetries,
      retryDelayMs: config.retryDelayMs,
    };
  }

  /**
   * 查询 Apple iTunes Search API 的前 10 个相关软件并统计低分/久未更新竞品。
   *
   * @param {string} query 搜索词
   * @param {number} nowMs 当前时间戳（毫秒，显式传入）
   * @returns {Promise<StoreFetchResult>} 商店摘要与健康状态
   */
  async searchTop10Apps(query, nowMs) {
    const fetchedAt = new Date(nowMs).toISOString();
    const url = `${ITUNES_SEARCH_ENDPOINT}?entity=software&limit=10&term=${encodeURIComponent(query)}`;

    try {
      const response = await fetchTextWithRetry({
        source: "app-store",
        url,
        headers: {
          "User-Agent": STORE_USER_AGENT,
          Accept: "application/json",
        },
        timeoutMs: this.config.timeoutMs,
        maxRetries: this.config.maxRetries,
        retryDelayMs: this.config.retryDelayMs,
      });

      if (response.status === 403 || response.status === 429) {
        return {
          summary: createEmptyStoreSummary(),
          health: {
            source: "app-store",
            status: "blocked",
            httpStatus: response.status,
            reason: `Apple iTunes Search API 返回 HTTP ${response.status}`,
            fetchedAt,
          },
        };
      }

      if (response.status !== 200) {
        return {
          summary: createEmptyStoreSummary(),
          health: {
            source: "app-store",
            status: "error",
            httpStatus: response.status,
            reason: `Apple iTunes Search API 返回非预期状态码 HTTP ${response.status}`,
            fetchedAt,
          },
        };
      }

      /** @type {{ results?: Array<Record<string, string | number | null | undefined>> }} */
      const payload = JSON.parse(response.body);
      const results = Array.isArray(payload.results) ? payload.results : [];

      /** @type {StoreSummary["topApps"]} */
      const topApps = [];
      let weakCompetitorCount = 0;

      for (const app of results) {
        const name = typeof app.trackName === "string" ? app.trackName.trim() : "";
        if (name.length === 0) {
          continue;
        }
        const rating =
          typeof app.averageUserRating === "number" && Number.isFinite(app.averageUserRating)
            ? Math.round(app.averageUserRating * 100) / 100
            : null;
        const lastUpdated =
          typeof app.currentVersionReleaseDate === "string"
            ? app.currentVersionReleaseDate
            : typeof app.releaseDate === "string"
              ? app.releaseDate
              : null;
        const urlValue = typeof app.trackViewUrl === "string" ? app.trackViewUrl : "";

        const isLowRated = rating !== null && rating > 0 && rating < 4.0;
        let isOutdated = false;
        if (lastUpdated !== null) {
          const updatedTime = Date.parse(lastUpdated);
          if (Number.isFinite(updatedTime)) {
            const daysSinceUpdate = (nowMs - updatedTime) / DAYS_IN_MS;
            if (daysSinceUpdate > 365) {
              isOutdated = true;
            }
          }
        }
        if (isLowRated || isOutdated) {
          weakCompetitorCount += 1;
        }

        topApps.push({
          name,
          rating,
          lastUpdated,
          url: urlValue,
        });
      }

      return {
        summary: {
          candidateCount: topApps.length,
          weakCompetitorCount,
          topApps,
        },
        health: {
          source: "app-store",
          status: "ok",
          httpStatus: response.status,
          reason: "",
          fetchedAt,
        },
      };
    } catch (error) {
      return {
        summary: createEmptyStoreSummary(),
        health: {
          source: "app-store",
          status: "error",
          httpStatus: null,
          reason: error instanceof Error ? error.message : String(error),
          fetchedAt,
        },
      };
    }
  }
}

/**
 * Chrome Web Store 诚实聚合器：Chrome Web Store 无官方免鉴权开放 JSON 搜索接口，
 * 显式标注直连状态为 unavailable，仅聚合已抓取 SERP 中的 store_listing 命中项（不伪造评分或更新时间）。
 *
 * @param {readonly ClassifiedSerpItem[]} classifiedSerpItems 已分桶 SERP 条目
 * @param {string} fetchedAt ISO-8601 时间戳
 * @returns {StoreFetchResult} 聚合结果与显式 unavailable 状态
 */
export function summarizeChromeStoreFromSerp(classifiedSerpItems, fetchedAt) {
  const matchedListings = classifiedSerpItems.filter(
    (item) =>
      item.bucket === "store_listing" &&
      (item.domain.includes("chromewebstore.google.com") || item.domain.includes("chrome.google.com"))
  );

  const topApps = matchedListings.map((item) => ({
    name: item.title,
    rating: null,
    lastUpdated: null,
    url: item.url,
  }));

  return {
    summary: {
      candidateCount: topApps.length,
      weakCompetitorCount: 0,
      topApps,
    },
    health: {
      source: "chrome-store",
      status: "unavailable",
      httpStatus: null,
      reason:
        topApps.length > 0
          ? `Chrome Web Store 无免鉴权开放 JSON API；已从 SERP store_listing 诚实聚合 ${topApps.length} 条插件记录（评分/更新时间保持 null）`
          : "Chrome Web Store 无免鉴权开放 JSON API，且 SERP Top 10 中未命中插件商店结果",
      fetchedAt,
    },
  };
}
