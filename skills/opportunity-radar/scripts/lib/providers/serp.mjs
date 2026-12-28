/**
 * @file SERP Top 10 采集器（DuckDuckGo HTML 与外部 JSON 文件）及纯函数域名 6 桶分类、4 类弱点与 6 种蓝海格局判定。
 */

import { readFile } from "node:fs/promises";
import {
  DEMAND_MODIFIER_WEIGHTS,
  SERP_DOMAIN_TABLES,
  WEAKNESS_SIGNAL_PATTERNS,
  matchesWordBoundary,
} from "../constants.mjs";
import { ValidationError } from "../errors.mjs";
import { fetchTextWithRetry } from "../http-client.mjs";
import { validateSerpResultItem } from "../schema.mjs";
import { hasAntiFrictionModifier } from "../scoring.mjs";

const DDG_HTML_ENDPOINT = "https://html.duckduckgo.com/html/";
const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * @typedef {import("../schema.mjs").SerpResultItem} SerpResultItem
 * @typedef {import("../schema.mjs").ClassifiedSerpItem} ClassifiedSerpItem
 * @typedef {import("../schema.mjs").SerpBucket} SerpBucket
 * @typedef {import("../schema.mjs").SerpOpportunityPattern} SerpOpportunityPattern
 * @typedef {import("../schema.mjs").WeaknessSignal} WeaknessSignal
 * @typedef {import("../schema.mjs").SourceHealth} SourceHealth
 * @typedef {import("../schema.mjs").StoreSummary} StoreSummary
 *
 * @typedef {Object} SerpFetchResult
 * @property {SerpResultItem[]} items 抓取到的自然搜索结果（最多 10 条）
 * @property {SourceHealth} health 数据源健康状态
 *
 * @typedef {Object} SerpAnalysis
 * @property {ClassifiedSerpItem[]} items 已分桶的 SERP Top 10 条目
 * @property {Record<SerpBucket, number>} bucketCounts Top 10 各桶数量统计
 * @property {WeaknessSignal[]} weaknessSignals 命中的竞品弱点信号列表
 * @property {SerpOpportunityPattern} serpOpportunityPattern 蓝海格局分类
 */

/**
 * 解码常见 HTML 实体与数字字符引用（纯函数）。
 *
 * @param {string} raw 含 HTML 实体的文本
 * @returns {string} 解码并压缩空白后的纯文本
 */
export function decodeHtmlEntities(raw) {
  return raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_match, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 从 URL 中提取规范化域名（转小写并去除前缀 www.，纯函数）。
 *
 * @param {string} rawUrl 原始 URL 字符串
 * @returns {string} 规范化域名；无法解析时返回空字符串
 */
export function extractNormalizedDomain(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * 解包 DuckDuckGo 重定向链接（//duckduckgo.com/l/?uddg=...）为真实目标 URL。
 *
 * @param {string} rawHref HTML 属性中的 href 值
 * @returns {string} 真实目标 URL
 */
function unwrapDuckDuckGoHref(rawHref) {
  const unescaped = rawHref.replace(/&amp;/g, "&").trim();
  const normalized = unescaped.startsWith("//") ? `https:${unescaped}` : unescaped;
  try {
    const parsed = new URL(normalized);
    const target = parsed.searchParams.get("uddg");
    if (target !== null && target.length > 0) {
      return target;
    }
    return normalized;
  } catch {
    return normalized;
  }
}

/**
 * 判断 DuckDuckGo HTML 响应是否命中明确的反爬/验证码拦截页（纯函数）。
 *
 * @param {number} httpStatus HTTP 状态码
 * @param {string} html 响应 HTML 正文
 * @param {number} parsedResultCount 成功解析出的自然结果数
 * @returns {string | null} 拦截原因；未拦截时返回 null
 */
export function detectDuckDuckGoBlockReason(httpStatus, html, parsedResultCount) {
  if (httpStatus === 202 || httpStatus === 403 || httpStatus === 429) {
    return `DuckDuckGo 返回 HTTP ${httpStatus} 限流或反爬挑战`;
  }
  if (
    parsedResultCount === 0 &&
    /anomaly-modal|Unfortunately,\s*bots use DuckDuckGo|g-recaptcha|hcaptcha|Please complete the following challenge/i.test(
      html
    )
  ) {
    return "DuckDuckGo 返回人机验证（CAPTCHA/Anomaly）拦截页";
  }
  return null;
}

/**
 * 解析 DuckDuckGo HTML 页面，过滤广告位并提取自然结果 Top 10（纯函数）。
 *
 * @param {string} html DuckDuckGo HTML 响应正文
 * @returns {SerpResultItem[]} 提取出的自然搜索结果列表（最多 10 条）
 */
export function parseDuckDuckGoHtml(html) {
  const blocks = html.split(/<div[^>]*class="result results_links/g).slice(1);
  /** @type {SerpResultItem[]} */
  const items = [];
  let rank = 0;

  for (const block of blocks) {
    if (rank >= 10) {
      break;
    }
    if (/badge--ad|result--ad/i.test(block.slice(0, 350))) {
      continue;
    }
    const linkMatch = block.match(
      /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/
    );
    if (linkMatch === null) {
      continue;
    }
    const finalUrl = unwrapDuckDuckGoHref(linkMatch[1]);
    const domain = extractNormalizedDomain(finalUrl);
    if (domain.length === 0) {
      continue;
    }
    const snippetMatch = block.match(
      /class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/
    );
    const title = decodeHtmlEntities(linkMatch[2]);
    const snippet = snippetMatch === null ? "" : decodeHtmlEntities(snippetMatch[1]);
    rank += 1;
    items.push({
      rank,
      url: finalUrl,
      domain,
      title,
      snippet,
    });
  }

  return items;
}

/**
 * 检查规范化域名是否精确匹配或为其子域名（纯函数）。
 *
 * @param {string} domain 规范化域名
 * @param {readonly string[]} table 目标域名列表
 * @returns {boolean} 是否命中
 */
function matchesDomainTable(domain, table) {
  return table.some((target) => domain === target || domain.endsWith(`.${target}`));
}

/**
 * 将单条 SERP 结果按 6 桶优先级规则归入唯一桶（纯函数）。
 *
 * @param {SerpResultItem} item 单条 SERP 结果
 * @param {string} query 原始查询词（用于 EMD 域名特征判定）
 * @returns {SerpBucket} 唯一分桶分类
 */
export function classifySerpBucket(item, query) {
  const domain = item.domain.toLowerCase().replace(/^www\./, "");
  let pathname = "";
  try {
    pathname = new URL(item.url).pathname.toLowerCase();
  } catch {
    pathname = "";
  }

  // 1. store_listing
  if (
    matchesDomainTable(domain, SERP_DOMAIN_TABLES.storeListingDomains) ||
    (domain === "chrome.google.com" && pathname.includes("/webstore"))
  ) {
    return "store_listing";
  }

  // 2. ugc_forum（含 support.google.com /thread/ 与 github.com /issues|discussions/ 特例）
  if (
    matchesDomainTable(domain, SERP_DOMAIN_TABLES.ugcForumDomains) ||
    (domain === "support.google.com" && pathname.includes("/thread/")) ||
    (domain === "github.com" &&
      (pathname.includes("/issues/") || pathname.includes("/discussions/")))
  ) {
    return "ugc_forum";
  }

  // 3. big_tech
  if (matchesDomainTable(domain, SERP_DOMAIN_TABLES.bigTechDomains)) {
    return "big_tech";
  }

  // 4. vertical_incumbent
  if (matchesDomainTable(domain, SERP_DOMAIN_TABLES.verticalIncumbentDomains)) {
    return "vertical_incumbent";
  }

  // 5. content_media
  if (matchesDomainTable(domain, SERP_DOMAIN_TABLES.contentMediaDomains)) {
    return "content_media";
  }

  // 6. indie_or_niche_tool（命中 toolIntent 或域名包含查询词 >= 2 个长度 >= 3 的实义 token）
  const combinedToolText = `${domain} ${item.title} ${item.snippet}`;
  const hasToolIntent = DEMAND_MODIFIER_WEIGHTS.toolIntent.some((term) =>
    matchesWordBoundary(combinedToolText, term)
  );
  if (hasToolIntent) {
    return "indie_or_niche_tool";
  }

  const queryTokens = Array.from(
    new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 3)
    )
  );
  let domainTokenHits = 0;
  for (const token of queryTokens) {
    if (domain.includes(token)) {
      domainTokenHits += 1;
    }
  }
  if (domainTokenHits >= 2) {
    return "indie_or_niche_tool";
  }

  // 未命中工具特征的未知博客/媒体归入 content_media
  return "content_media";
}

/**
 * 提取 4 类竞品弱点布尔信号（纯函数）。
 *
 * @param {readonly ClassifiedSerpItem[]} classifiedItems 已分桶的 SERP Top 10
 * @param {readonly string[]} tags 词条标签列表
 * @param {readonly string[]} communityTexts 社区帖子标题与正文文本列表
 * @param {StoreSummary} storeSummary 商店竞品统计摘要
 * @param {number} currentYear 当前年份（显式传入，保持纯函数确定性）
 * @returns {WeaknessSignal[]} 命中的弱点信号列表
 */
export function extractWeaknessSignals(
  classifiedItems,
  tags,
  communityTexts,
  storeSummary,
  currentYear
) {
  /** @type {WeaknessSignal[]} */
  const signals = [];
  const top10 = classifiedItems.slice(0, 10);

  // 1. paywall_or_watermark_friction
  const frictionCorpus = [
    ...top10.map((item) => `${item.title} ${item.snippet}`),
    ...communityTexts,
  ].join("\n");
  const hasPaywallFriction = WEAKNESS_SIGNAL_PATTERNS.paywallOrWatermark.some((term) =>
    matchesWordBoundary(frictionCorpus, term)
  );
  if (hasPaywallFriction) {
    signals.push("paywall_or_watermark_friction");
  }

  // 2. privacy_upload_friction
  const verticalIncumbentCount = top10.filter(
    (item) => item.bucket === "vertical_incumbent"
  ).length;
  const hasPrivacyTag = tags.some((tag) =>
    WEAKNESS_SIGNAL_PATTERNS.privacySensitiveTags.includes(tag)
  );
  if (verticalIncumbentCount >= 1 && hasPrivacyTag && tags.includes("client-side-feasible")) {
    signals.push("privacy_upload_friction");
  }

  // 3. outdated_or_low_rated_competitor
  const hasStoreOutdated = storeSummary.weakCompetitorCount >= 2;
  const hasOldIndieSite = top10.some((item) => {
    if (item.bucket !== "indie_or_niche_tool") {
      return false;
    }
    if (item.url.toLowerCase().startsWith("http://")) {
      return true;
    }
    const yearMatches = `${item.title} ${item.snippet}`.match(/(?:©|copyright)\s*(20\d{2})/i);
    if (yearMatches !== null) {
      const year = Number.parseInt(yearMatches[1], 10);
      return year <= currentYear - 3;
    }
    return false;
  });
  if (hasStoreOutdated || hasOldIndieSite) {
    signals.push("outdated_or_low_rated_competitor");
  }

  // 4. multi_step_bloat
  const mediaAndForumCount = top10.filter(
    (item) => item.bucket === "content_media" || item.bucket === "ugc_forum"
  ).length;
  const serpText = top10.map((item) => `${item.title} ${item.snippet}`).join("\n");
  const hasMultiStepTerms = WEAKNESS_SIGNAL_PATTERNS.multiStepBloat.some((term) =>
    matchesWordBoundary(serpText, term)
  );
  if (mediaAndForumCount >= 5 && hasMultiStepTerms) {
    signals.push("multi_step_bloat");
  }

  return signals;
}

/**
 * 判定 SERP 6 种蓝海格局（按规范优先级互斥匹配，纯函数）。
 *
 * @param {readonly ClassifiedSerpItem[]} classifiedItems 已分桶的 SERP Top 10
 * @param {string} query 原始查询词
 * @param {number} modifierHitScore 修饰词加权分
 * @param {readonly WeaknessSignal[]} weaknessSignals 已提取弱点信号列表
 * @returns {SerpOpportunityPattern} 蓝海格局分类
 */
export function determineSerpOpportunityPattern(
  classifiedItems,
  query,
  modifierHitScore,
  weaknessSignals
) {
  const top10 = classifiedItems.slice(0, 10);
  if (top10.length === 0) {
    return "mixed_competitive";
  }

  const top3 = top10.filter((item) => item.rank <= 3);
  const top5 = top10.filter((item) => item.rank <= 5);

  const giantsTop5 = top5.filter(
    (item) => item.bucket === "big_tech" || item.bucket === "vertical_incumbent"
  ).length;
  const giantsTop3 = top3.filter(
    (item) => item.bucket === "big_tech" || item.bucket === "vertical_incumbent"
  ).length;
  const ugcTop10 = top10.filter((item) => item.bucket === "ugc_forum").length;
  const mediaAndUgcTop10 = top10.filter(
    (item) => item.bucket === "content_media" || item.bucket === "ugc_forum"
  ).length;
  const indieAndStoreTop10 = top10.filter(
    (item) => item.bucket === "indie_or_niche_tool" || item.bucket === "store_listing"
  ).length;
  const bigTechTop10 = top10.filter((item) => item.bucket === "big_tech").length;
  const verticalTop10 = top10.filter((item) => item.bucket === "vertical_incumbent").length;
  const antiFriction = hasAntiFrictionModifier(query);

  if (giantsTop5 >= 4 && ugcTop10 === 0 && !antiFriction) {
    return "giant_monopoly";
  }
  if (ugcTop10 >= 3 && giantsTop3 <= 1) {
    return "forum_gap";
  }
  if (mediaAndUgcTop10 >= 5 && modifierHitScore >= 1.0) {
    return "tutorial_to_tool_gap";
  }
  if (indieAndStoreTop10 >= 3 && bigTechTop10 <= 2 && weaknessSignals.length >= 1) {
    return "weak_indie_gap";
  }
  if (
    verticalTop10 >= 2 &&
    (antiFriction ||
      weaknessSignals.includes("paywall_or_watermark_friction") ||
      weaknessSignals.includes("privacy_upload_friction"))
  ) {
    return "incumbent_friction_gap";
  }
  return "mixed_competitive";
}

/**
 * 对原始 SERP Top 10 执行完整分桶、统计、弱点提取与蓝海格局判定（纯函数）。
 *
 * @param {readonly SerpResultItem[]} items 原始 SERP 条目列表
 * @param {string} query 原始查询词
 * @param {readonly string[]} tags 词条标签列表
 * @param {number} modifierHitScore 商业修饰词加权分
 * @param {readonly string[]} communityTexts 社区帖子文本列表
 * @param {StoreSummary} storeSummary 商店竞品统计摘要
 * @param {number} currentYear 当前年份
 * @returns {SerpAnalysis} 完整 SERP 分析结果
 */
export function analyzeSerpResults(
  items,
  query,
  tags,
  modifierHitScore,
  communityTexts,
  storeSummary,
  currentYear
) {
  const top10 = items.slice(0, 10);
  /** @type {ClassifiedSerpItem[]} */
  const classifiedItems = top10.map((item) => ({
    ...item,
    bucket: classifySerpBucket(item, query),
  }));

  /** @type {Record<SerpBucket, number>} */
  const bucketCounts = {
    store_listing: 0,
    ugc_forum: 0,
    big_tech: 0,
    vertical_incumbent: 0,
    content_media: 0,
    indie_or_niche_tool: 0,
  };
  for (const item of classifiedItems) {
    bucketCounts[item.bucket] += 1;
  }

  const weaknessSignals = extractWeaknessSignals(
    classifiedItems,
    tags,
    communityTexts,
    storeSummary,
    currentYear
  );
  const serpOpportunityPattern = determineSerpOpportunityPattern(
    classifiedItems,
    query,
    modifierHitScore,
    weaknessSignals
  );

  return {
    items: classifiedItems,
    bucketCounts,
    weaknessSignals,
    serpOpportunityPattern,
  };
}

/**
 * DuckDuckGo HTML 免费 SERP 采集器（严禁绕过验证码，遇拦截显式返回 blocked）。
 */
export class DuckDuckGoSerpProvider {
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
   * 采集目标查询词的自然 SERP Top 10。
   *
   * @param {string} query 搜索词
   * @returns {Promise<SerpFetchResult>} 自然结果与数据源健康状态
   */
  async fetchTop10(query) {
    const fetchedAt = new Date().toISOString();
    const url = `${DDG_HTML_ENDPOINT}?q=${encodeURIComponent(query)}`;

    try {
      const response = await fetchTextWithRetry({
        source: "serp",
        url,
        headers: {
          "User-Agent": BROWSER_USER_AGENT,
          "Accept-Language": "en-US,en;q=0.9",
          Accept: "text/html,application/xhtml+xml",
        },
        timeoutMs: this.config.timeoutMs,
        maxRetries: this.config.maxRetries,
        retryDelayMs: this.config.retryDelayMs,
      });

      const items = parseDuckDuckGoHtml(response.body);
      const blockReason = detectDuckDuckGoBlockReason(response.status, response.body, items.length);
      if (blockReason !== null) {
        return {
          items: [],
          health: {
            source: "serp",
            status: "blocked",
            httpStatus: response.status,
            reason: blockReason,
            fetchedAt,
          },
        };
      }

      if (response.status !== 200) {
        return {
          items: [],
          health: {
            source: "serp",
            status: "error",
            httpStatus: response.status,
            reason: `DuckDuckGo HTML 返回非预期状态码 HTTP ${response.status}`,
            fetchedAt,
          },
        };
      }

      return {
        items,
        health: {
          source: "serp",
          status: "ok",
          httpStatus: response.status,
          reason: items.length === 0 ? "请求成功但未解析到自然搜索结果" : "",
          fetchedAt,
        },
      };
    } catch (error) {
      return {
        items: [],
        health: {
          source: "serp",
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
 * 外部 SERP JSON 文件加载器（便于 Agent 通过 web search 工具补充 SERP Top 10）。
 */
export class FileSerpProvider {
  /**
   * @param {string} serpFilePath SERP JSON 文件绝对路径
   */
  constructor(serpFilePath) {
    /** @type {string} */
    this.serpFilePath = serpFilePath;
  }

  /**
   * 读取并校验外部提供的 SERP JSON 数组（最多 10 条）。
   *
   * @param {string} _query 查询词（接口对齐用）
   * @returns {Promise<SerpFetchResult>} 校验通过的 SERP Top 10 与健康状态
   */
  async fetchTop10(_query) {
    const fetchedAt = new Date().toISOString();
    const rawText = await readFile(this.serpFilePath, "utf8");
    /** @type {object | null | undefined} */
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      throw new ValidationError(
        "serpFile",
        `SERP 文件 JSON 解析失败 (${this.serpFilePath})：${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (!Array.isArray(parsed)) {
      throw new ValidationError("serpFile", "SERP 文件根节点必须为 JSON 数组");
    }
    const items = parsed
      .slice(0, 10)
      .map((entry, idx) => validateSerpResultItem(entry, `serpFile[${idx}]`));
    return {
      items,
      health: {
        source: "serp",
        status: "ok",
        httpStatus: null,
        reason: `已从外部 SERP 文件加载 ${items.length} 条记录`,
        fetchedAt,
      },
    };
  }
}
