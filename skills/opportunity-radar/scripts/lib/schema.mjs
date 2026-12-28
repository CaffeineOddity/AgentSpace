/**
 * @file 运行时 Schema 校验器：对词表、SERP 条目、Phase 1/Phase 2 指标与评分输入做严格校验。
 */

import {
  DISCOVERY_CHANNELS,
  KEYWORD_INTENTS,
  KEYWORD_KINDS,
  PHASE2_PROVIDERS,
  SERP_BUCKETS,
} from "./constants.mjs";
import { ValidationError } from "./errors.mjs";

const KEBAB_CASE_REGEX = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * @typedef {"pattern" | "seed"} KeywordKind
 * @typedef {"convert" | "how-to" | "alternative" | "pain-point" | "store-gap"} KeywordIntent
 * @typedef {"google" | "reddit" | "hn" | "chrome-store" | "app-store"} DiscoveryChannel
 * @typedef {"store_listing" | "ugc_forum" | "big_tech" | "vertical_incumbent" | "content_media" | "indie_or_niche_tool"} SerpBucket
 * @typedef {"giant_monopoly" | "forum_gap" | "tutorial_to_tool_gap" | "weak_indie_gap" | "incumbent_friction_gap" | "mixed_competitive"} SerpOpportunityPattern
 * @typedef {"paywall_or_watermark_friction" | "privacy_upload_friction" | "outdated_or_low_rated_competitor" | "multi_step_bloat"} WeaknessSignal
 *
 * @typedef {Object} KeywordEntry
 * @property {string} id 唯一标识（kebab-case）
 * @property {string} query 搜索查询正文
 * @property {KeywordKind} kind 词条类型
 * @property {KeywordIntent} intent 五大意图分类
 * @property {DiscoveryChannel[]} channels 生效渠道列表
 * @property {string[]} tags 结构化标签列表
 * @property {boolean} enabled 启停开关
 * @property {string} note 选品与变现说明
 *
 * @typedef {Object} SourceHealth
 * @property {string} source 数据源名称
 * @property {"ok" | "blocked" | "unavailable" | "skipped" | "error"} status 状态
 * @property {number | null} httpStatus HTTP 状态码
 * @property {string} reason 状态原因说明
 * @property {string} fetchedAt ISO-8601 采集时间
 *
 * @typedef {Object} SerpResultItem
 * @property {number} rank 排名（1-10）
 * @property {string} url 规范化 URL
 * @property {string} domain 规范化域名（去 www. 小写）
 * @property {string} title 标题
 * @property {string} snippet 摘要
 *
 * @typedef {Object} ClassifiedSerpItem
 * @property {number} rank 排名
 * @property {string} url 规范化 URL
 * @property {string} domain 规范化域名
 * @property {string} title 标题
 * @property {string} snippet 摘要
 * @property {SerpBucket} bucket 域名六分桶分类
 *
 * @typedef {Object} Phase1DemandMetrics
 * @property {number} suggestDirectCount 原词直查返回条数（0-10）
 * @property {number} suggestAlphaUniqueCount 字母抽样扩词去重总数
 * @property {number} suggestAlphaSampleSize 本次抽样字母数
 * @property {number} modifierHitScore 原词与补全词命中商业修饰词加权分
 * @property {number} communityPostCount90d 近 90 天社区相关帖子数
 * @property {number} communityEngagementSum 近 90 天社区互动总分
 * @property {number} paidComplaintHits 社区付费抱怨词命中条数
 * @property {number} storeCandidateCount 商店有效竞品数
 *
 * @typedef {Object} Phase2SeoMetrics
 * @property {number | null} monthlySearchVolume 月均精确搜索量
 * @property {number | null} keywordDifficulty SEO 难度（0-100）
 * @property {number | null} cpcUsd Google Ads 单次点击出价（美元）
 * @property {"low" | "medium" | "high" | null} competitionLevel 广告竞争度
 * @property {number | null} trend12m 12 个月搜索趋势变化率
 * @property {"dataforseo" | "ahrefs" | "semrush" | "google-ads" | null} provider 数据源标识
 * @property {string | null} fetchedAt ISO-8601 拉取时间
 *
 * @typedef {Object} StoreSummary
 * @property {number} candidateCount 商店候选竞品总数
 * @property {number} weakCompetitorCount 低分（<4.0）或超 365 天未更竞品数
 * @property {Array<{ name: string, rating: number | null, lastUpdated: string | null, url: string }>} topApps 头部竞品列表
 */

/**
 * 断言给定值为普通对象。
 *
 * @param {object | null | undefined | string | number | boolean} value 待校验值
 * @param {string} fieldPath 字段路径
 * @returns {Record<string, object | string | number | boolean | null | undefined>} 普通对象
 */
function assertPlainObject(value, fieldPath) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ValidationError(fieldPath, "必须为 JSON 对象");
  }
  return /** @type {Record<string, object | string | number | boolean | null | undefined>} */ (value);
}

/**
 * 断言给定值为非空字符串并返回去首尾空格后的值。
 *
 * @param {object | string | number | boolean | null | undefined} value 待校验值
 * @param {string} fieldPath 字段路径
 * @returns {string} 规范化后的非空字符串
 */
function assertNonEmptyString(value, fieldPath) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(fieldPath, "必须为非空字符串");
  }
  return value.trim();
}

/**
 * 断言给定值为有限非负数字。
 *
 * @param {object | string | number | boolean | null | undefined} value 待校验值
 * @param {string} fieldPath 字段路径
 * @returns {number} 合法非负数字
 */
export function assertNonNegativeNumber(value, fieldPath) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new ValidationError(fieldPath, "必须为非负有限数字");
  }
  return value;
}

/**
 * 校验并规范化单条搜索词条（纯函数，返回新对象）。
 *
 * @param {object | null | undefined} raw 原始对象
 * @param {string} fieldPath 字段路径前缀
 * @returns {KeywordEntry} 校验通过的词条对象
 */
export function validateKeywordEntry(raw, fieldPath) {
  const obj = assertPlainObject(raw, fieldPath);
  const id = assertNonEmptyString(obj.id, `${fieldPath}.id`);
  if (!KEBAB_CASE_REGEX.test(id)) {
    throw new ValidationError(
      `${fieldPath}.id`,
      `必须为 kebab-case 格式（/^[a-z0-9]+(-[a-z0-9]+)*$/），当前值="${id}"`
    );
  }

  const query = assertNonEmptyString(obj.query, `${fieldPath}.query`);

  if (typeof obj.kind !== "string" || !KEYWORD_KINDS.includes(/** @type {KeywordKind} */ (obj.kind))) {
    throw new ValidationError(
      `${fieldPath}.kind`,
      `必须为 ${KEYWORD_KINDS.join(" | ")} 之一，当前值="${String(obj.kind)}"`
    );
  }
  const kind = /** @type {KeywordKind} */ (obj.kind);

  if (
    typeof obj.intent !== "string" ||
    !KEYWORD_INTENTS.includes(/** @type {KeywordIntent} */ (obj.intent))
  ) {
    throw new ValidationError(
      `${fieldPath}.intent`,
      `必须为 ${KEYWORD_INTENTS.join(" | ")} 之一，当前值="${String(obj.intent)}"`
    );
  }
  const intent = /** @type {KeywordIntent} */ (obj.intent);

  if (!Array.isArray(obj.channels) || obj.channels.length === 0) {
    throw new ValidationError(`${fieldPath}.channels`, "必须为至少包含 1 项的渠道数组");
  }
  /** @type {DiscoveryChannel[]} */
  const channels = [];
  /** @type {Set<string>} */
  const channelSet = new Set();
  for (let i = 0; i < obj.channels.length; i += 1) {
    const ch = obj.channels[i];
    if (
      typeof ch !== "string" ||
      !DISCOVERY_CHANNELS.includes(/** @type {DiscoveryChannel} */ (ch))
    ) {
      throw new ValidationError(
        `${fieldPath}.channels[${i}]`,
        `无效渠道 "${String(ch)}"，允许值：${DISCOVERY_CHANNELS.join(", ")}`
      );
    }
    if (channelSet.has(ch)) {
      throw new ValidationError(`${fieldPath}.channels[${i}]`, `存在重复渠道 "${ch}"`);
    }
    channelSet.add(ch);
    channels.push(/** @type {DiscoveryChannel} */ (ch));
  }

  if (!Array.isArray(obj.tags)) {
    throw new ValidationError(`${fieldPath}.tags`, "必须为字符串数组");
  }
  /** @type {string[]} */
  const tags = [];
  /** @type {Set<string>} */
  const tagSet = new Set();
  for (let i = 0; i < obj.tags.length; i += 1) {
    const tag = assertNonEmptyString(obj.tags[i], `${fieldPath}.tags[${i}]`);
    if (!tagSet.has(tag)) {
      tagSet.add(tag);
      tags.push(tag);
    }
  }

  if (typeof obj.enabled !== "boolean") {
    throw new ValidationError(`${fieldPath}.enabled`, "必须为布尔值");
  }
  const enabled = obj.enabled;

  if (typeof obj.note !== "string") {
    throw new ValidationError(`${fieldPath}.note`, "必须为字符串");
  }
  const note = obj.note.trim();

  return { id, query, kind, intent, channels, tags, enabled, note };
}

/**
 * 校验整份搜索词表（校验每条 Schema 以及 id / query 唯一性）。
 *
 * @param {object | null | undefined} rawList 原始解析数据
 * @returns {KeywordEntry[]} 校验通过的词条数组
 */
export function validateKeywordList(rawList) {
  if (!Array.isArray(rawList)) {
    throw new ValidationError("keywords", "词表根节点必须为 JSON 数组");
  }
  /** @type {KeywordEntry[]} */
  const entries = [];
  /** @type {Set<string>} */
  const idSet = new Set();
  /** @type {Set<string>} */
  const querySet = new Set();

  for (let i = 0; i < rawList.length; i += 1) {
    const entry = validateKeywordEntry(rawList[i], `keywords[${i}]`);
    if (idSet.has(entry.id)) {
      throw new ValidationError(`keywords[${i}].id`, `存在重复 id="${entry.id}"`);
    }
    const normalizedQuery = entry.query.toLowerCase();
    if (querySet.has(normalizedQuery)) {
      throw new ValidationError(`keywords[${i}].query`, `存在重复 query="${entry.query}"`);
    }
    idSet.add(entry.id);
    querySet.add(normalizedQuery);
    entries.push(entry);
  }
  return entries;
}

/**
 * 校验单条 SERP 结果对象。
 *
 * @param {object | null | undefined} raw 原始对象
 * @param {string} fieldPath 字段路径
 * @returns {SerpResultItem} 校验通过的 SERP 结果
 */
export function validateSerpResultItem(raw, fieldPath) {
  const obj = assertPlainObject(raw, fieldPath);
  if (typeof obj.rank !== "number" || !Number.isInteger(obj.rank) || obj.rank < 1 || obj.rank > 100) {
    throw new ValidationError(`${fieldPath}.rank`, "必须为 1–100 的正整数");
  }
  const url = assertNonEmptyString(obj.url, `${fieldPath}.url`);
  const domain = assertNonEmptyString(obj.domain, `${fieldPath}.domain`)
    .toLowerCase()
    .replace(/^www\./, "");
  const title = typeof obj.title === "string" ? obj.title.trim() : "";
  const snippet = typeof obj.snippet === "string" ? obj.snippet.trim() : "";
  return { rank: obj.rank, url, domain, title, snippet };
}

/**
 * 校验已分桶的 SERP 条目。
 *
 * @param {object | null | undefined} raw 原始对象
 * @param {string} fieldPath 字段路径
 * @returns {ClassifiedSerpItem} 校验通过的已分桶 SERP 条目
 */
export function validateClassifiedSerpItem(raw, fieldPath) {
  const base = validateSerpResultItem(raw, fieldPath);
  const obj = assertPlainObject(raw, fieldPath);
  if (
    typeof obj.bucket !== "string" ||
    !SERP_BUCKETS.includes(/** @type {SerpBucket} */ (obj.bucket))
  ) {
    throw new ValidationError(
      `${fieldPath}.bucket`,
      `必须为 ${SERP_BUCKETS.join(" | ")} 之一`
    );
  }
  return {
    rank: base.rank,
    url: base.url,
    domain: base.domain,
    title: base.title,
    snippet: base.snippet,
    bucket: /** @type {SerpBucket} */ (obj.bucket),
  };
}

/**
 * 校验 Phase 1 代理需求指标对象。
 *
 * @param {object | null | undefined} raw 原始指标对象
 * @param {string} fieldPath 字段路径
 * @returns {Phase1DemandMetrics} 校验通过的 Phase 1 需求指标
 */
export function validatePhase1DemandMetrics(raw, fieldPath) {
  const obj = assertPlainObject(raw, fieldPath);
  const suggestDirectCount = assertNonNegativeNumber(
    obj.suggestDirectCount,
    `${fieldPath}.suggestDirectCount`
  );
  const suggestAlphaUniqueCount = assertNonNegativeNumber(
    obj.suggestAlphaUniqueCount,
    `${fieldPath}.suggestAlphaUniqueCount`
  );
  const suggestAlphaSampleSize = assertNonNegativeNumber(
    obj.suggestAlphaSampleSize,
    `${fieldPath}.suggestAlphaSampleSize`
  );
  const modifierHitScore = assertNonNegativeNumber(
    obj.modifierHitScore,
    `${fieldPath}.modifierHitScore`
  );
  const communityPostCount90d = assertNonNegativeNumber(
    obj.communityPostCount90d,
    `${fieldPath}.communityPostCount90d`
  );
  const communityEngagementSum = assertNonNegativeNumber(
    obj.communityEngagementSum,
    `${fieldPath}.communityEngagementSum`
  );
  const paidComplaintHits = assertNonNegativeNumber(
    obj.paidComplaintHits,
    `${fieldPath}.paidComplaintHits`
  );
  const storeCandidateCount = assertNonNegativeNumber(
    obj.storeCandidateCount,
    `${fieldPath}.storeCandidateCount`
  );

  return {
    suggestDirectCount,
    suggestAlphaUniqueCount,
    suggestAlphaSampleSize,
    modifierHitScore,
    communityPostCount90d,
    communityEngagementSum,
    paidComplaintHits,
    storeCandidateCount,
  };
}

/**
 * 校验 Phase 2 精确 SEO 指标对象（Phase 1 时所有字段均为 null）。
 *
 * @param {object | null | undefined} raw 原始指标对象
 * @param {string} fieldPath 字段路径
 * @returns {Phase2SeoMetrics} 校验通过的 Phase 2 指标
 */
export function validatePhase2SeoMetrics(raw, fieldPath) {
  const obj = assertPlainObject(raw, fieldPath);

  /** @type {number | null} */
  let monthlySearchVolume = null;
  if (obj.monthlySearchVolume !== null) {
    monthlySearchVolume = assertNonNegativeNumber(
      obj.monthlySearchVolume,
      `${fieldPath}.monthlySearchVolume`
    );
  }

  /** @type {number | null} */
  let keywordDifficulty = null;
  if (obj.keywordDifficulty !== null) {
    const kd = assertNonNegativeNumber(obj.keywordDifficulty, `${fieldPath}.keywordDifficulty`);
    if (kd > 100) {
      throw new ValidationError(`${fieldPath}.keywordDifficulty`, "范围必须为 0–100");
    }
    keywordDifficulty = kd;
  }

  /** @type {number | null} */
  let cpcUsd = null;
  if (obj.cpcUsd !== null) {
    cpcUsd = assertNonNegativeNumber(obj.cpcUsd, `${fieldPath}.cpcUsd`);
  }

  /** @type {"low" | "medium" | "high" | null} */
  let competitionLevel = null;
  if (obj.competitionLevel !== null) {
    if (
      obj.competitionLevel !== "low" &&
      obj.competitionLevel !== "medium" &&
      obj.competitionLevel !== "high"
    ) {
      throw new ValidationError(
        `${fieldPath}.competitionLevel`,
        "必须为 low | medium | high | null"
      );
    }
    competitionLevel = obj.competitionLevel;
  }

  /** @type {number | null} */
  let trend12m = null;
  if (obj.trend12m !== null) {
    if (typeof obj.trend12m !== "number" || !Number.isFinite(obj.trend12m)) {
      throw new ValidationError(`${fieldPath}.trend12m`, "必须为有限数字或 null");
    }
    trend12m = obj.trend12m;
  }

  /** @type {"dataforseo" | "ahrefs" | "semrush" | "google-ads" | null} */
  let provider = null;
  if (obj.provider !== null) {
    if (
      typeof obj.provider !== "string" ||
      !PHASE2_PROVIDERS.includes(
        /** @type {"dataforseo" | "ahrefs" | "semrush" | "google-ads"} */ (obj.provider)
      )
    ) {
      throw new ValidationError(
        `${fieldPath}.provider`,
        `必须为 ${PHASE2_PROVIDERS.join(" | ")} | null`
      );
    }
    provider = /** @type {"dataforseo" | "ahrefs" | "semrush" | "google-ads"} */ (obj.provider);
  }

  /** @type {string | null} */
  let fetchedAt = null;
  if (obj.fetchedAt !== null) {
    fetchedAt = assertNonEmptyString(obj.fetchedAt, `${fieldPath}.fetchedAt`);
  }

  return {
    monthlySearchVolume,
    keywordDifficulty,
    cpcUsd,
    competitionLevel,
    trend12m,
    provider,
    fetchedAt,
  };
}

/**
 * 构造空的 Phase 2 精确指标对象（用于 Phase 1 代理模式，保持所有字段显式为 null）。
 *
 * @returns {Phase2SeoMetrics} 全空 Phase 2 指标对象
 */
export function createEmptyPhase2SeoMetrics() {
  return {
    monthlySearchVolume: null,
    keywordDifficulty: null,
    cpcUsd: null,
    competitionLevel: null,
    trend12m: null,
    provider: null,
    fetchedAt: null,
  };
}
