/**
 * @file 商业可行性确定性评分纯函数引擎（严格对齐规范第 6 节与黄金算例）。
 */

import {
  DECISION_THRESHOLDS,
  DEMAND_MODIFIER_WEIGHTS,
  MONETIZATION_RULES,
  MVP_FEASIBILITY_RULES,
  SCORE_WEIGHTS,
  clampNumber,
  matchesWordBoundary,
} from "./constants.mjs";
import {
  validateClassifiedSerpItem,
  validatePhase1DemandMetrics,
  validatePhase2SeoMetrics,
} from "./schema.mjs";
import { ValidationError } from "./errors.mjs";

/**
 * @typedef {import("./schema.mjs").KeywordIntent} KeywordIntent
 * @typedef {import("./schema.mjs").DiscoveryChannel} DiscoveryChannel
 * @typedef {import("./schema.mjs").ClassifiedSerpItem} ClassifiedSerpItem
 * @typedef {import("./schema.mjs").SerpOpportunityPattern} SerpOpportunityPattern
 * @typedef {import("./schema.mjs").WeaknessSignal} WeaknessSignal
 * @typedef {import("./schema.mjs").Phase1DemandMetrics} Phase1DemandMetrics
 * @typedef {import("./schema.mjs").Phase2SeoMetrics} Phase2SeoMetrics
 *
 * @typedef {Object} ScoreInput
 * @property {string} query 评估查询词
 * @property {KeywordIntent} intent 五大意图分类
 * @property {readonly DiscoveryChannel[]} channels 渠道列表
 * @property {readonly string[]} tags 标签列表
 * @property {Phase1DemandMetrics} phase1Demand Phase 1 代理需求指标
 * @property {Phase2SeoMetrics} phase2Seo Phase 2 精确 SEO 指标（Phase 1 时全为 null）
 * @property {readonly ClassifiedSerpItem[]} serpItems 已分桶的 SERP Top 10 条目
 * @property {SerpOpportunityPattern} serpOpportunityPattern SERP 蓝海格局分类
 * @property {readonly WeaknessSignal[]} weaknessSignals 命中的竞品弱点信号列表
 * @property {number} weakStoreCompetitorCount 商店弱竞品数（低分或久未更新）
 *
 * @typedef {Object} DimensionScores
 * @property {number} demandStrength 需求强度（0-100）
 * @property {number} competitionWeakness 竞争薄弱度（0-100）
 * @property {number} monetizationClarity 变现清晰度（0-100）
 * @property {number} mvpFeasibility MVP 可行性（0-100）
 *
 * @typedef {Object} ScoreResult
 * @property {"phase1-proxy" | "phase2-verified"} dataPhase 数据阶段标识
 * @property {DimensionScores} dimensions 四维分项得分
 * @property {number} totalScore 加权总分（0-100）
 * @property {"Go" | "Watch" | "Drop"} decision 最终决策分档
 * @property {string[]} vetoReasons 触发的一票否决编码列表
 * @property {"high" | "medium" | "low"} competitionConfidence 竞争分置信度
 * @property {string} recommendedMonetization 建议变现模式
 * @property {string} nextAction 团队建议动作
 */

/**
 * 计算原词与候选补全词命中商业修饰词的加权总分（纯函数，同词条仅计一次）。
 *
 * @param {readonly string[]} texts 待检测文本数组（通常为 [query, ...suggestions]）
 * @returns {{ score: number, matchedHighCommercial: string[], matchedToolIntent: string[], matchedGenericFree: string[] }} 修饰词命中明细
 */
export function computeModifierHitScore(texts) {
  const combined = texts.join("\n");
  /** @type {string[]} */
  const matchedHighCommercial = [];
  for (const term of DEMAND_MODIFIER_WEIGHTS.highCommercial) {
    if (matchesWordBoundary(combined, term)) {
      matchedHighCommercial.push(term);
    }
  }

  /** @type {string[]} */
  const matchedToolIntent = [];
  for (const term of DEMAND_MODIFIER_WEIGHTS.toolIntent) {
    if (matchesWordBoundary(combined, term)) {
      matchedToolIntent.push(term);
    }
  }

  /** @type {string[]} */
  const matchedGenericFree = [];
  for (const term of DEMAND_MODIFIER_WEIGHTS.genericFree) {
    if (matchesWordBoundary(combined, term)) {
      matchedGenericFree.push(term);
    }
  }

  const rawScore =
    matchedHighCommercial.length * 1.5 +
    matchedToolIntent.length * 1.0 +
    matchedGenericFree.length * 0.5;
  const score = Math.round(rawScore * 10) / 10;

  return {
    score,
    matchedHighCommercial,
    matchedToolIntent,
    matchedGenericFree,
  };
}

/**
 * 判断原词是否包含反摩擦/商业痛点修饰词（纯函数）。
 *
 * @param {string} query 原始查询词
 * @returns {boolean} 是否命中高商业反摩擦词
 */
export function hasAntiFrictionModifier(query) {
  return DEMAND_MODIFIER_WEIGHTS.highCommercial.some((term) => matchesWordBoundary(query, term));
}

/**
 * 针对小而美工具的月搜索量黄金甜点区分段映射（0-100）。
 *
 * @param {number} monthlyVolume 月均搜索量
 * @returns {number} 映射得分（0-100）
 */
export function computePhase2VolumeScore(monthlyVolume) {
  if (monthlyVolume < 100) {
    return Math.round(monthlyVolume * 0.2);
  }
  if (monthlyVolume < 500) {
    return Math.round(20 + ((monthlyVolume - 100) / 400) * 30);
  }
  if (monthlyVolume < 5000) {
    return Math.round(50 + ((monthlyVolume - 500) / 4500) * 35);
  }
  if (monthlyVolume <= 50000) {
    return Math.round(85 + ((monthlyVolume - 5000) / 45000) * 15);
  }
  return 95;
}

/**
 * 计算维度 1：需求强度（Phase 1 代理与 Phase 2 融合）。
 *
 * @param {readonly DiscoveryChannel[]} channels 渠道列表
 * @param {Phase1DemandMetrics} p1 Phase 1 代理需求指标
 * @param {Phase2SeoMetrics} p2 Phase 2 精确 SEO 指标
 * @returns {number} 0-100 整数得分
 */
function computeDemandStrength(channels, p1, p2) {
  const communityPts = Math.min(
    20,
    Math.round(
      Math.log10(1 + p1.communityEngagementSum) * 5 + Math.min(8, p1.communityPostCount90d * 1.5)
    )
  );
  const storePts = Math.min(20, p1.storeCandidateCount * 2);
  const nonGooglePts = Math.max(communityPts, storePts);

  /** @type {number} */
  let demandP1;
  if (channels.includes("google")) {
    const directPts = Math.min(30, p1.suggestDirectCount * 3);
    const alphaHitRate =
      p1.suggestAlphaSampleSize > 0
        ? p1.suggestAlphaUniqueCount / (p1.suggestAlphaSampleSize * 10)
        : 0;
    const alphaPts = Math.min(30, Math.round(alphaHitRate * 40));
    const modPts = Math.min(20, Math.round(p1.modifierHitScore * 4));
    demandP1 = clampNumber(directPts + alphaPts + modPts + nonGooglePts, 0, 100);
  } else {
    demandP1 = clampNumber(
      Math.round((nonGooglePts / 20) * 75 + Math.min(25, p1.modifierHitScore * 6)),
      0,
      100
    );
  }

  if (p2.monthlySearchVolume === null) {
    return demandP1;
  }

  const volScore = computePhase2VolumeScore(p2.monthlySearchVolume);
  const trendScore =
    p2.trend12m === null ? 55 : clampNumber(Math.round(55 + p2.trend12m * 90), 0, 100);
  return clampNumber(Math.round(volScore * 0.65 + trendScore * 0.15 + demandP1 * 0.20), 0, 100);
}

/**
 * 计算维度 2：竞争薄弱度（Phase 1 SERP / 商店 / 社区 与 Phase 2 KD 融合）。
 *
 * @param {readonly DiscoveryChannel[]} channels 渠道列表
 * @param {readonly ClassifiedSerpItem[]} serpItems 已分桶的 SERP Top 10
 * @param {readonly WeaknessSignal[]} weaknessSignals 弱点信号列表
 * @param {number} storeCandidateCount 商店竞品总数
 * @param {number} weakStoreCompetitorCount 商店弱竞品数
 * @param {Phase2SeoMetrics} p2 Phase 2 精确指标
 * @returns {{ score: number, compP1: number, confidence: "high" | "medium" | "low" }} 竞争薄弱度与置信度
 */
function computeCompetitionWeakness(
  channels,
  serpItems,
  weaknessSignals,
  storeCandidateCount,
  weakStoreCompetitorCount,
  p2
) {
  const top10 = serpItems.slice(0, 10);
  /** @type {number} */
  let compP1;
  /** @type {"high" | "medium" | "low"} */
  let confidence;

  if (channels.includes("google") && top10.length > 0) {
    let score = 50;
    let ugcCount = 0;
    let ugcTop3Count = 0;
    let contentMediaCount = 0;
    let indieOrStoreCount = 0;

    for (const item of top10) {
      const isTop3 = item.rank <= 3;
      if (item.bucket === "big_tech") {
        score -= isTop3 ? 14 : 5;
      } else if (item.bucket === "vertical_incumbent") {
        score -= isTop3 ? 10 : 3;
      } else if (item.bucket === "ugc_forum") {
        ugcCount += 1;
        if (isTop3) {
          ugcTop3Count += 1;
        }
      } else if (item.bucket === "content_media") {
        contentMediaCount += 1;
      } else if (item.bucket === "indie_or_niche_tool" || item.bucket === "store_listing") {
        indieOrStoreCount += 1;
      }
    }

    score += Math.min(35, ugcCount * 10);
    score += Math.min(10, ugcTop3Count * 5);
    score += Math.min(16, contentMediaCount * 4);
    score += Math.min(20, indieOrStoreCount * 5);
    score += Math.min(24, weaknessSignals.length * 6);

    compP1 = clampNumber(score, 0, 100);
    confidence = top10.length >= 8 ? "high" : "medium";
  } else if (storeCandidateCount > 0) {
    const weakRatio = weakStoreCompetitorCount / Math.max(1, storeCandidateCount);
    compP1 = clampNumber(
      Math.round(35 + weakRatio * 55 + weaknessSignals.length * 5),
      0,
      100
    );
    confidence = "medium";
  } else {
    compP1 = clampNumber(55 + weaknessSignals.length * 8, 0, 85);
    confidence = "low";
  }

  if (p2.keywordDifficulty === null) {
    return { score: compP1, compP1, confidence };
  }

  const kdWeakness = clampNumber(100 - p2.keywordDifficulty, 0, 100);
  const fused = clampNumber(Math.round(kdWeakness * 0.60 + compP1 * 0.40), 0, 100);
  return { score: fused, compP1, confidence: "high" };
}

/**
 * 统计唯一词条在查询词与标签中的命中数量。
 *
 * @param {string} query 查询词
 * @param {readonly string[]} tags 标签列表
 * @param {readonly string[]} dictionary 词表
 * @returns {number} 唯一命中词数量
 */
function countUniqueKeywordMatches(query, tags, dictionary) {
  const combined = `${query} ${tags.join(" ")}`;
  let count = 0;
  for (const term of dictionary) {
    if (matchesWordBoundary(combined, term)) {
      count += 1;
    }
  }
  return count;
}

/**
 * 计算维度 3：变现清晰度（Phase 1 规则与 Phase 2 CPC 融合）。
 *
 * @param {string} query 查询词
 * @param {KeywordIntent} intent 意图分类
 * @param {readonly string[]} tags 标签列表
 * @param {number} paidComplaintHits 社区付费抱怨条数
 * @param {Phase2SeoMetrics} p2 Phase 2 精确指标
 * @returns {number} 0-100 整数得分
 */
function computeMonetizationClarity(query, intent, tags, paidComplaintHits, p2) {
  const basePts = MONETIZATION_RULES.intentBaseScores[intent];
  const commercialMatches = countUniqueKeywordMatches(
    query,
    tags,
    MONETIZATION_RULES.commercialContextKeywords
  );
  const commercialPts = Math.min(20, commercialMatches * 7);

  const antiFrictionMatches = countUniqueKeywordMatches(
    query,
    tags,
    MONETIZATION_RULES.antiFrictionKeywords
  );
  const antiFrictionPts = Math.min(20, antiFrictionMatches * 7);

  const hasHighClarity =
    intent === "alternative" ||
    tags.some((tag) => MONETIZATION_RULES.highClarityTags.includes(tag));
  const hasMediumClarity = tags.some((tag) => MONETIZATION_RULES.mediumClarityTags.includes(tag));
  const modelClarityPts = hasHighClarity ? 20 : hasMediumClarity ? 14 : 8;

  const communityEvidencePts = Math.min(10, paidComplaintHits * 4);
  const freePenalty =
    matchesWordBoundary(query, "free") && commercialMatches + antiFrictionMatches === 0 ? 15 : 0;

  const monetP1 = clampNumber(
    basePts + commercialPts + antiFrictionPts + modelClarityPts + communityEvidencePts - freePenalty,
    0,
    100
  );

  if (p2.cpcUsd === null) {
    return monetP1;
  }

  /** @type {number} */
  let cpcScore;
  if (p2.cpcUsd === 0) {
    cpcScore = 15;
  } else if (p2.cpcUsd < 0.5) {
    cpcScore = 35;
  } else if (p2.cpcUsd < 1.5) {
    cpcScore = 65;
  } else if (p2.cpcUsd < 3.0) {
    cpcScore = 85;
  } else {
    cpcScore = 100;
  }

  const compAdBonus =
    p2.competitionLevel === "high" ? 10 : p2.competitionLevel === "medium" ? 5 : 0;
  const marketMonetScore = clampNumber(cpcScore + compAdBonus, 0, 100);
  return clampNumber(Math.round(marketMonetScore * 0.45 + monetP1 * 0.55), 0, 100);
}

/**
 * 计算维度 4：独立开发 MVP 可行性（Phase 1/2 共用）。
 *
 * @param {string} query 查询词
 * @param {readonly string[]} tags 标签列表
 * @returns {number} 0-100 整数得分
 */
function computeMvpFeasibility(query, tags) {
  let lightBonus = 0;
  for (const rule of MVP_FEASIBILITY_RULES.lightweightBonuses) {
    if (tags.includes(rule.tag)) {
      lightBonus += rule.points;
    }
  }
  lightBonus = Math.min(MVP_FEASIBILITY_RULES.maxLightweightBonus, lightBonus);

  const combined = `${query} ${tags.join(" ")}`;
  let riskPenalty = 0;
  for (const group of MVP_FEASIBILITY_RULES.riskGroups) {
    const hit = group.terms.some((term) => matchesWordBoundary(combined, term));
    if (hit) {
      riskPenalty += group.penalty;
    }
  }

  return clampNumber(MVP_FEASIBILITY_RULES.baseScore + lightBonus - riskPenalty, 0, 100);
}

/**
 * 根据意图与标签生成精炼的建议变现路径说明。
 *
 * @param {KeywordIntent} intent 意图分类
 * @param {readonly string[]} tags 标签列表
 * @returns {string} 建议变现路径
 */
function inferMonetizationAdvice(intent, tags) {
  if (intent === "alternative" || tags.includes("one-time")) {
    return "一次性买断（$9–$39）或极简低价年付，直击竞品订阅疲劳";
  }
  if (tags.includes("credit-pack") || tags.includes("b2b") || tags.includes("finance")) {
    return "按页/按次积分包或轻量 Pro 订阅（$15–$29/月），主打本地隐私解析";
  }
  if (tags.includes("extension") || tags.includes("extension-or-utility")) {
    return "商店 Freemium：基础单次免费，批量/自动导出与高级模板买断或 Pro 解锁";
  }
  if (intent === "convert" || tags.includes("batch")) {
    return "免费单文件引流 + 批量处理/大文件/无限制 Pro 解锁或桌面版买断";
  }
  return "免费单点工具引流 + 去限制/批量/离线版轻量买断或积分包";
}

/**
 * 检测 5 条 Hard Veto 规则（纯函数）。
 *
 * @param {ScoreInput} input 评分输入
 * @param {"phase1-proxy" | "phase2-verified"} dataPhase 当前数据阶段
 * @param {DimensionScores} dimensions 四维分项得分
 * @param {number} compP1 Phase 1 竞争薄弱度得分
 * @returns {string[]} 触发的 Veto 编码列表
 */
function evaluateHardVetoes(input, dataPhase, dimensions, compP1) {
  /** @type {string[]} */
  const vetoes = [];
  const top10 = input.serpItems.slice(0, 10);

  // 1. VETO_NO_TOOL_FORM：纯内容/知识问答，无工具形态
  const hasToolPresenceInSerp = top10.some(
    (item) =>
      item.bucket === "indie_or_niche_tool" ||
      item.bucket === "store_listing" ||
      item.bucket === "vertical_incumbent"
  );
  if (
    input.intent === "how-to" &&
    input.phase1Demand.modifierHitScore < 1.0 &&
    !hasToolPresenceInSerp
  ) {
    vetoes.push("VETO_NO_TOOL_FORM");
  }

  // 2. VETO_GIANT_LOCKDOWN：巨头垄断首页且无细分切口
  const phase2Lockdown =
    input.phase2Seo.keywordDifficulty !== null &&
    input.phase2Seo.keywordDifficulty >= 80 &&
    compP1 < 30;
  if (input.serpOpportunityPattern === "giant_monopoly" || phase2Lockdown) {
    vetoes.push("VETO_GIANT_LOCKDOWN");
  }

  // 3. VETO_UNFEASIBLE_MVP：超出独立开发 1-2 周 MVP 边界
  if (dimensions.mvpFeasibility < DECISION_THRESHOLDS.vetoMinMvp) {
    vetoes.push("VETO_UNFEASIBLE_MVP");
  }

  // 4. VETO_ZERO_DEMAND：无可验证需求死词
  const phase1ZeroDemand =
    dataPhase === "phase1-proxy" &&
    input.phase1Demand.suggestDirectCount === 0 &&
    input.phase1Demand.communityPostCount90d === 0 &&
    input.phase1Demand.storeCandidateCount === 0;
  const phase2ZeroDemand =
    input.phase2Seo.monthlySearchVolume !== null &&
    input.phase2Seo.monthlySearchVolume < 100 &&
    input.phase1Demand.communityPostCount90d < 3;
  if (phase1ZeroDemand || phase2ZeroDemand) {
    vetoes.push("VETO_ZERO_DEMAND");
  }

  // 5. VETO_NO_MONETIZATION：缺乏清晰变现路径
  if (dimensions.monetizationClarity < DECISION_THRESHOLDS.vetoMinMonetization) {
    vetoes.push("VETO_NO_MONETIZATION");
  }

  return vetoes;
}

/**
 * 确定性商业可行性评分主纯函数。
 *
 * @param {ScoreInput} rawInput 评分输入数据
 * @returns {ScoreResult} 完整评分、Veto 与决策结果
 */
export function scoreOpportunity(rawInput) {
  if (typeof rawInput.query !== "string" || rawInput.query.trim().length === 0) {
    throw new ValidationError("scoreInput.query", "必须为非空字符串");
  }
  const p1 = validatePhase1DemandMetrics(rawInput.phase1Demand, "scoreInput.phase1Demand");
  const p2 = validatePhase2SeoMetrics(rawInput.phase2Seo, "scoreInput.phase2Seo");
  const serpItems = rawInput.serpItems.map((item, idx) =>
    validateClassifiedSerpItem(item, `scoreInput.serpItems[${idx}]`)
  );

  /** @type {ScoreInput} */
  const input = {
    query: rawInput.query.trim(),
    intent: rawInput.intent,
    channels: [...rawInput.channels],
    tags: [...rawInput.tags],
    phase1Demand: p1,
    phase2Seo: p2,
    serpItems,
    serpOpportunityPattern: rawInput.serpOpportunityPattern,
    weaknessSignals: [...rawInput.weaknessSignals],
    weakStoreCompetitorCount: rawInput.weakStoreCompetitorCount,
  };

  const hasPhase2Data =
    p2.monthlySearchVolume !== null ||
    p2.keywordDifficulty !== null ||
    p2.cpcUsd !== null;
  /** @type {"phase1-proxy" | "phase2-verified"} */
  const dataPhase = hasPhase2Data ? "phase2-verified" : "phase1-proxy";

  const demandStrength = computeDemandStrength(input.channels, p1, p2);
  const compResult = computeCompetitionWeakness(
    input.channels,
    serpItems,
    input.weaknessSignals,
    p1.storeCandidateCount,
    input.weakStoreCompetitorCount,
    p2
  );
  const monetizationClarity = computeMonetizationClarity(
    input.query,
    input.intent,
    input.tags,
    p1.paidComplaintHits,
    p2
  );
  const mvpFeasibility = computeMvpFeasibility(input.query, input.tags);

  /** @type {DimensionScores} */
  const dimensions = {
    demandStrength,
    competitionWeakness: compResult.score,
    monetizationClarity,
    mvpFeasibility,
  };

  const totalScore = Math.round(
    dimensions.demandStrength * SCORE_WEIGHTS.demandStrength +
      dimensions.competitionWeakness * SCORE_WEIGHTS.competitionWeakness +
      dimensions.monetizationClarity * SCORE_WEIGHTS.monetizationClarity +
      dimensions.mvpFeasibility * SCORE_WEIGHTS.mvpFeasibility
  );

  const vetoReasons = evaluateHardVetoes(input, dataPhase, dimensions, compResult.compP1);

  /** @type {"Go" | "Watch" | "Drop"} */
  let decision;
  /** @type {string} */
  let nextAction;

  if (vetoReasons.length > 0) {
    decision = "Drop";
    nextAction = `触发一票否决（${vetoReasons.join(", ")}），归档跳过，不投入研发资源`;
  } else if (
    totalScore >= DECISION_THRESHOLDS.goMinTotal &&
    dimensions.demandStrength >= DECISION_THRESHOLDS.goMinDimension &&
    dimensions.competitionWeakness >= DECISION_THRESHOLDS.goMinDimension &&
    dimensions.monetizationClarity >= DECISION_THRESHOLDS.goMinDimension &&
    dimensions.mvpFeasibility >= DECISION_THRESHOLDS.goMinDimension
  ) {
    decision = "Go";
    nextAction =
      "进入 10 分钟人工复核 SERP 与竞品定价；若已配置 Phase 2 SEO API 则补拉精确 KD/CPC，随后启动 1 周 MVP 或落地页测试";
  } else if (totalScore < DECISION_THRESHOLDS.watchMinTotal) {
    decision = "Drop";
    nextAction = "综合分低于 52，归档跳过";
  } else {
    decision = "Watch";
    if (dimensions.competitionWeakness < DECISION_THRESHOLDS.goMinDimension) {
      nextAction =
        "留在观察池；竞争较卷，建议叠加 offline / batch / no watermark / one time payment 做二次扩词切入垂直痛点";
    } else {
      nextAction = "留在观察池，结合社区痛点与长尾修饰词进一步验证变现与需求深度";
    }
  }

  return {
    dataPhase,
    dimensions,
    totalScore,
    decision,
    vetoReasons,
    competitionConfidence: compResult.confidence,
    recommendedMonetization: inferMonetizationAdvice(input.intent, input.tags),
    nextAction,
  };
}
