/**
 * @file 规则常量单一事实来源：枚举集合、修饰词权重字典、6 桶域名分类表、竞品弱点与评分权重。
 */

/** @type {readonly ("pattern" | "seed")[]} */
export const KEYWORD_KINDS = Object.freeze(["pattern", "seed"]);

/** @type {readonly ("convert" | "how-to" | "alternative" | "pain-point" | "store-gap")[]} */
export const KEYWORD_INTENTS = Object.freeze([
  "convert",
  "how-to",
  "alternative",
  "pain-point",
  "store-gap",
]);

/** @type {readonly ("google" | "reddit" | "hn" | "chrome-store" | "app-store")[]} */
export const DISCOVERY_CHANNELS = Object.freeze([
  "google",
  "reddit",
  "hn",
  "chrome-store",
  "app-store",
]);

/** @type {readonly ("store_listing" | "ugc_forum" | "big_tech" | "vertical_incumbent" | "content_media" | "indie_or_niche_tool")[]} */
export const SERP_BUCKETS = Object.freeze([
  "store_listing",
  "ugc_forum",
  "big_tech",
  "vertical_incumbent",
  "content_media",
  "indie_or_niche_tool",
]);

/** @type {readonly ("dataforseo" | "ahrefs" | "semrush" | "google-ads")[]} */
export const PHASE2_PROVIDERS = Object.freeze([
  "dataforseo",
  "ahrefs",
  "semrush",
  "google-ads",
]);

/** @type {readonly string[]} */
export const SUGGEST_ALPHA_SAMPLE_LETTERS = Object.freeze([
  "a",
  "b",
  "c",
  "f",
  "h",
  "i",
  "m",
  "n",
  "o",
  "p",
  "s",
  "w",
]);

/** @type {readonly string[]} */
export const SUGGEST_EXPANSION_MODIFIERS = Object.freeze([
  "online",
  "batch",
  "without watermark",
  "no signup",
  "offline",
  "chrome extension",
  "mac",
]);

/**
 * 长尾商业修饰词权重字典（高痛点 +1.5、标准工具形态 +1.0、泛免费 +0.5）。
 */
export const DEMAND_MODIFIER_WEIGHTS = Object.freeze({
  highCommercial: Object.freeze([
    "without watermark",
    "no watermark",
    "no signup",
    "no login",
    "batch",
    "bulk",
    "offline",
    "local",
    "privacy",
    "one time payment",
    "unlimited",
    "alternative",
    "without adobe",
    "under 1mb",
    "under 2mb",
    "export",
    "csv",
    "excel",
    "api",
    "automated",
  ]),
  toolIntent: Object.freeze([
    "online",
    "tool",
    "converter",
    "convert",
    "generator",
    "extractor",
    "compress",
    "remove",
    "split",
    "merge",
    "scanner",
    "recorder",
    "extension",
    "chrome extension",
    "app",
    "mac",
    "macos",
    "ios",
    "cli",
  ]),
  genericFree: Object.freeze(["free", "free online"]),
});

/**
 * 社区付费抱怨词列表，用于衡量真实付费意愿。
 * @type {readonly string[]}
 */
export const PAID_COMPLAINT_PATTERNS = Object.freeze([
  "willing to pay",
  "would pay",
  "happy to pay",
  "tired of paying",
  "too expensive",
  "subscription fatigue",
  "one time payment",
  "paywall",
  "ripoff",
  "overpriced",
  "watermark",
]);

/**
 * SERP 域名分类表（按优先级互斥匹配：store_listing -> ugc_forum -> big_tech -> vertical_incumbent -> content_media -> indie_or_niche_tool）。
 */
export const SERP_DOMAIN_TABLES = Object.freeze({
  storeListingDomains: Object.freeze([
    "chromewebstore.google.com",
    "addons.mozilla.org",
    "apps.apple.com",
    "play.google.com",
    "marketplace.visualstudio.com",
    "workspace.google.com",
  ]),
  ugcForumDomains: Object.freeze([
    "reddit.com",
    "quora.com",
    "stackoverflow.com",
    "stackexchange.com",
    "superuser.com",
    "askubuntu.com",
    "news.ycombinator.com",
    "indiehackers.com",
    "producthunt.com",
    "community.adobe.com",
    "discussions.apple.com",
    "answers.microsoft.com",
  ]),
  bigTechDomains: Object.freeze([
    "adobe.com",
    "canva.com",
    "microsoft.com",
    "office.com",
    "apple.com",
    "support.apple.com",
    "google.com",
    "docs.google.com",
    "drive.google.com",
    "dropbox.com",
    "atlassian.com",
    "notion.so",
    "figma.com",
    "zoom.us",
    "loom.com",
    "calendly.com",
    "intuit.com",
    "hubspot.com",
    "salesforce.com",
    "grammarly.com",
    "openai.com",
    "cloudflare.com",
    "amazon.com",
    "aws.amazon.com",
    "github.com",
  ]),
  verticalIncumbentDomains: Object.freeze([
    "ilovepdf.com",
    "smallpdf.com",
    "pdf24.org",
    "sodapdf.com",
    "sejda.com",
    "foxit.com",
    "wondershare.com",
    "nitro.com",
    "cloudconvert.com",
    "zamzar.com",
    "convertio.co",
    "freeconvert.com",
    "online-convert.com",
    "veed.io",
    "kapwing.com",
    "descript.com",
    "remove.bg",
    "tinypng.com",
    "tinyjpg.com",
    "photopea.com",
    "zapier.com",
  ]),
  contentMediaDomains: Object.freeze([
    "youtube.com",
    "youtu.be",
    "wikipedia.org",
    "wikihow.com",
    "medium.com",
    "lifehacker.com",
    "howtogeek.com",
    "makeuseof.com",
    "pcmag.com",
    "techradar.com",
    "forbes.com",
    "businessinsider.com",
    "g2.com",
    "capterra.com",
    "alternativeto.net",
    "trustpilot.com",
    "dev.to",
    "freecodecamp.org",
    "geeksforgeeks.org",
  ]),
});

/**
 * 竞品弱点信号匹配词表。
 */
export const WEAKNESS_SIGNAL_PATTERNS = Object.freeze({
  paywallOrWatermark: Object.freeze([
    "watermark",
    "upgrade to pro",
    "free trial",
    "limit",
    "max file size",
    "sign up to download",
    "subscription required",
  ]),
  privacySensitiveTags: Object.freeze(["pdf", "image", "finance", "video"]),
  multiStepBloat: Object.freeze([
    "step 1",
    "steps",
    "tutorial",
    "guide",
    "script",
    "command line",
    "install",
  ]),
});

/**
 * 变现清晰度评分词表与意图基础分。
 */
export const MONETIZATION_RULES = Object.freeze({
  intentBaseScores: Object.freeze({
    alternative: 30,
    "pain-point": 26,
    convert: 24,
    "store-gap": 24,
    "how-to": 18,
  }),
  commercialContextKeywords: Object.freeze([
    "b2b",
    "finance",
    "pdf",
    "csv",
    "excel",
    "invoice",
    "receipt",
    "bank",
    "bookmark",
    "dev",
    "creator",
    "video",
    "api",
    "export",
    "markdown",
    "typescript",
  ]),
  antiFrictionKeywords: Object.freeze([
    "one-time",
    "one time payment",
    "without watermark",
    "no watermark",
    "batch",
    "bulk",
    "offline",
    "privacy",
    "no signup",
    "unlimited",
    "anti-giant",
    "subscription-fatigue",
  ]),
  highClarityTags: Object.freeze(["one-time", "credit-pack", "b2b", "batch"]),
  mediumClarityTags: Object.freeze([
    "ads-plus-pro",
    "light-subscription",
    "extension",
    "macos",
    "ios",
  ]),
});

/**
 * MVP 可行性加减分规则词表。
 */
export const MVP_FEASIBILITY_RULES = Object.freeze({
  baseScore: 70,
  lightweightBonuses: Object.freeze([
    Object.freeze({ tag: "client-side-feasible", points: 15 }),
    Object.freeze({ tag: "single-screen-io", points: 10 }),
    Object.freeze({ tag: "extension-or-utility", points: 10 }),
  ]),
  maxLightweightBonus: 30,
  riskGroups: Object.freeze([
    Object.freeze({
      id: "heavy_compute_or_bandwidth",
      penalty: 25,
      terms: Object.freeze([
        "cloud video render",
        "ai video generation",
        "real-time streaming",
        "heavy-ai",
      ]),
    }),
    Object.freeze({
      id: "two_sided_marketplace",
      penalty: 35,
      terms: Object.freeze(["marketplace", "social network", "dating", "two-sided"]),
    }),
    Object.freeze({
      id: "heavy_compliance",
      penalty: 30,
      terms: Object.freeze([
        "medical",
        "diagnosis",
        "legal advice",
        "tax filing",
        "open banking",
        "crypto custody",
      ]),
    }),
    Object.freeze({
      id: "fragile_unofficial_scraper",
      penalty: 20,
      terms: Object.freeze(["instagram scraper", "linkedin scraper", "bypass login"]),
    }),
    Object.freeze({
      id: "enterprise_heavy_suite",
      penalty: 25,
      terms: Object.freeze(["erp", "crm", "sso", "enterprise suite"]),
    }),
  ]),
});

/**
 * 四维总分权重与分档阈值。
 */
export const SCORE_WEIGHTS = Object.freeze({
  demandStrength: 0.25,
  competitionWeakness: 0.30,
  monetizationClarity: 0.25,
  mvpFeasibility: 0.20,
});

export const DECISION_THRESHOLDS = Object.freeze({
  goMinTotal: 72,
  goMinDimension: 50,
  watchMinTotal: 52,
  vetoMinMvp: 40,
  vetoMinMonetization: 30,
});

/**
 * 文本词边界匹配工具（纯函数，避免子串误匹配，例如 api 误命中 rapid）。
 *
 * @param {string} haystack 待检索文本
 * @param {string} term 目标词或短语
 * @returns {boolean} 是否按词边界命中
 */
export function matchesWordBoundary(haystack, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i");
  return pattern.test(haystack);
}

/**
 * 数值区间裁剪（纯函数）。
 *
 * @param {number} value 原始数值
 * @param {number} min 下界
 * @param {number} max 上界
 * @returns {number} 裁剪后数值
 */
export function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
