/**
 * @file 社区痛点采集适配器：Hacker News Algolia API 与 Reddit JSON 搜索（遇风控显式标注 blocked，绝不伪造）。
 */

import { PAID_COMPLAINT_PATTERNS, matchesWordBoundary } from "../constants.mjs";
import { fetchTextWithRetry } from "../http-client.mjs";

const HN_ALGOLIA_ENDPOINT = "https://hn.algolia.com/api/v1/search";
const REDDIT_SEARCH_ENDPOINT = "https://www.reddit.com/search.json";
const COMMUNITY_USER_AGENT = "opportunity-radar:v1.0 (indie-research-cli)";

/**
 * @typedef {import("../schema.mjs").SourceHealth} SourceHealth
 *
 * @typedef {Object} CommunityPost
 * @property {"hn" | "reddit"} platform 来源社区
 * @property {string} title 帖子标题
 * @property {string} url 帖子链接
 * @property {number} upvotes 点赞/积分
 * @property {number} comments 评论数
 * @property {string} createdAt ISO-8601 发帖时间
 * @property {boolean} hasPaidComplaint 是否命中付费抱怨词
 *
 * @typedef {Object} CommunityFetchResult
 * @property {number} postCount90d 近 90 天相关帖子数
 * @property {number} engagementSum Top 10 相关贴互动总分（upvotes + comments * 2）
 * @property {number} paidComplaintHits 命中付费抱怨词的帖子数
 * @property {CommunityPost[]} topPosts Top 10 帖子明细
 * @property {string[]} rawTexts 帖子标题与摘录（供竞品弱点提取复用）
 * @property {SourceHealth} health 数据源健康状态
 */

/**
 * 判断文本是否命中付费抱怨词（纯函数）。
 *
 * @param {string} text 帖子标题与正文拼接文本
 * @returns {boolean} 是否命中付费抱怨词
 */
export function containsPaidComplaint(text) {
  return PAID_COMPLAINT_PATTERNS.some((pattern) => matchesWordBoundary(text, pattern));
}

/**
 * 汇总多社区帖子指标（纯函数）。
 *
 * @param {readonly CommunityPost[]} posts 帖子列表
 * @param {readonly string[]} rawTexts 帖子文本列表
 * @param {number} totalCount90d 90 天命中总数
 * @param {SourceHealth} health 数据源健康状态
 * @returns {CommunityFetchResult} 汇总后的社区指标
 */
function buildCommunityResult(posts, rawTexts, totalCount90d, health) {
  const top10 = posts.slice(0, 10);
  let engagementSum = 0;
  let paidComplaintHits = 0;
  for (const post of top10) {
    engagementSum += post.upvotes + post.comments * 2;
    if (post.hasPaidComplaint) {
      paidComplaintHits += 1;
    }
  }
  return {
    postCount90d: totalCount90d,
    engagementSum,
    paidComplaintHits,
    topPosts: top10,
    rawTexts,
    health,
  };
}

/**
 * Hacker News Algolia 免费开放搜索适配器。
 */
export class HnAlgoliaProvider {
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
   * 检索近 90 天 Hacker News 相关帖子与互动数据。
   *
   * @param {string} query 搜索词
   * @param {number} nowEpochSeconds 当前 Unix 时间戳（秒，显式传入）
   * @returns {Promise<CommunityFetchResult>} 社区统计结果与健康状态
   */
  async searchRecent90Days(query, nowEpochSeconds) {
    const fetchedAt = new Date(nowEpochSeconds * 1000).toISOString();
    const ninetyDaysAgo = nowEpochSeconds - 90 * 24 * 60 * 60;
    const url =
      `${HN_ALGOLIA_ENDPOINT}?query=${encodeURIComponent(query)}` +
      `&tags=story&hitsPerPage=10&numericFilters=created_at_i>${ninetyDaysAgo}`;

    try {
      const response = await fetchTextWithRetry({
        source: "hn",
        url,
        headers: {
          "User-Agent": COMMUNITY_USER_AGENT,
          Accept: "application/json",
        },
        timeoutMs: this.config.timeoutMs,
        maxRetries: this.config.maxRetries,
        retryDelayMs: this.config.retryDelayMs,
      });

      if (response.status === 429 || response.status === 403) {
        return buildCommunityResult([], [], 0, {
          source: "hn",
          status: "blocked",
          httpStatus: response.status,
          reason: `HN Algolia 返回 HTTP ${response.status} 限流或拒绝访问`,
          fetchedAt,
        });
      }

      if (response.status !== 200) {
        return buildCommunityResult([], [], 0, {
          source: "hn",
          status: "error",
          httpStatus: response.status,
          reason: `HN Algolia 返回非预期状态码 HTTP ${response.status}`,
          fetchedAt,
        });
      }

      /** @type {{ nbHits?: number, hits?: Array<Record<string, string | number | null | undefined>> }} */
      const payload = JSON.parse(response.body);
      const hits = Array.isArray(payload.hits) ? payload.hits : [];
      const nbHits = typeof payload.nbHits === "number" ? payload.nbHits : hits.length;

      /** @type {CommunityPost[]} */
      const posts = [];
      /** @type {string[]} */
      const rawTexts = [];

      for (const hit of hits) {
        const title = typeof hit.title === "string" ? hit.title.trim() : "";
        const storyText = typeof hit.story_text === "string" ? hit.story_text.trim() : "";
        const objectId = typeof hit.objectID === "string" ? hit.objectID : "";
        const urlValue =
          typeof hit.url === "string" && hit.url.length > 0
            ? hit.url
            : `https://news.ycombinator.com/item?id=${objectId}`;
        const points = typeof hit.points === "number" ? Math.max(0, hit.points) : 0;
        const comments = typeof hit.num_comments === "number" ? Math.max(0, hit.num_comments) : 0;
        const createdAt =
          typeof hit.created_at === "string" ? hit.created_at : fetchedAt;
        const combined = `${title} ${storyText}`.trim();
        rawTexts.push(combined);
        posts.push({
          platform: "hn",
          title,
          url: urlValue,
          upvotes: points,
          comments,
          createdAt,
          hasPaidComplaint: containsPaidComplaint(combined),
        });
      }

      return buildCommunityResult(posts, rawTexts, nbHits, {
        source: "hn",
        status: "ok",
        httpStatus: response.status,
        reason: "",
        fetchedAt,
      });
    } catch (error) {
      return buildCommunityResult([], [], 0, {
        source: "hn",
        status: "error",
        httpStatus: null,
        reason: error instanceof Error ? error.message : String(error),
        fetchedAt,
      });
    }
  }
}

/**
 * Reddit 公开 JSON 搜索适配器（遇 403/429/风控页面时显式标注 blocked，绝不伪造）。
 */
export class RedditSearchProvider {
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
   * 检索 Reddit 近 90 天（t=month/year 后客户端精确按 90 天过滤）相关帖子。
   *
   * @param {string} query 搜索词
   * @param {number} nowEpochSeconds 当前 Unix 时间戳（秒）
   * @returns {Promise<CommunityFetchResult>} 社区统计结果与健康状态
   */
  async searchRecent90Days(query, nowEpochSeconds) {
    const fetchedAt = new Date(nowEpochSeconds * 1000).toISOString();
    const ninetyDaysAgo = nowEpochSeconds - 90 * 24 * 60 * 60;
    const url =
      `${REDDIT_SEARCH_ENDPOINT}?q=${encodeURIComponent(query)}` +
      `&sort=relevance&t=year&limit=25`;

    try {
      const response = await fetchTextWithRetry({
        source: "reddit",
        url,
        headers: {
          "User-Agent": COMMUNITY_USER_AGENT,
          Accept: "application/json",
        },
        timeoutMs: this.config.timeoutMs,
        maxRetries: this.config.maxRetries,
        retryDelayMs: this.config.retryDelayMs,
      });

      if (response.status === 403 || response.status === 429) {
        return buildCommunityResult([], [], 0, {
          source: "reddit",
          status: "blocked",
          httpStatus: response.status,
          reason: `Reddit 未认证 JSON 接口返回 HTTP ${response.status}（访问受限/限流）`,
          fetchedAt,
        });
      }

      if (response.status !== 200) {
        return buildCommunityResult([], [], 0, {
          source: "reddit",
          status: "error",
          httpStatus: response.status,
          reason: `Reddit 返回非预期状态码 HTTP ${response.status}`,
          fetchedAt,
        });
      }

      if (!response.contentType.toLowerCase().includes("json")) {
        return buildCommunityResult([], [], 0, {
          source: "reddit",
          status: "blocked",
          httpStatus: response.status,
          reason: `Reddit 返回非 JSON 响应（content-type=${response.contentType}），可能触发风控验证页`,
          fetchedAt,
        });
      }

      /** @type {{ data?: { children?: Array<{ data?: Record<string, string | number | null | undefined> }> } }} */
      const payload = JSON.parse(response.body);
      const children = Array.isArray(payload.data?.children) ? payload.data.children : [];

      /** @type {CommunityPost[]} */
      const posts = [];
      /** @type {string[]} */
      const rawTexts = [];

      for (const child of children) {
        const data = child.data;
        if (typeof data !== "object" || data === null) {
          continue;
        }
        const createdUtc = typeof data.created_utc === "number" ? data.created_utc : 0;
        if (createdUtc < ninetyDaysAgo) {
          continue;
        }
        const title = typeof data.title === "string" ? data.title.trim() : "";
        const selftext = typeof data.selftext === "string" ? data.selftext.trim() : "";
        const permalink = typeof data.permalink === "string" ? data.permalink : "";
        const score = typeof data.score === "number" ? Math.max(0, data.score) : 0;
        const numComments =
          typeof data.num_comments === "number" ? Math.max(0, data.num_comments) : 0;
        const combined = `${title} ${selftext}`.trim();
        rawTexts.push(combined);
        posts.push({
          platform: "reddit",
          title,
          url: permalink.length > 0 ? `https://www.reddit.com${permalink}` : "",
          upvotes: score,
          comments: numComments,
          createdAt: new Date(createdUtc * 1000).toISOString(),
          hasPaidComplaint: containsPaidComplaint(combined),
        });
      }

      return buildCommunityResult(posts, rawTexts, posts.length, {
        source: "reddit",
        status: "ok",
        httpStatus: response.status,
        reason: "",
        fetchedAt,
      });
    } catch (error) {
      return buildCommunityResult([], [], 0, {
        source: "reddit",
        status: "error",
        httpStatus: null,
        reason: error instanceof Error ? error.message : String(error),
        fetchedAt,
      });
    }
  }
}
