/**
 * @file 商业机会报告生成器：输出结构化 JSON 与人类可读 Markdown 商业简报。
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * @typedef {import("./providers/metrics-provider.mjs").EvaluationTarget} EvaluationTarget
 * @typedef {import("./providers/metrics-provider.mjs").CollectedMetricsBundle} CollectedMetricsBundle
 * @typedef {import("./scoring.mjs").ScoreResult} ScoreResult
 * @typedef {import("./providers/google-suggest.mjs").PatternExpansionResult} PatternExpansionResult
 *
 * @typedef {Object} EvaluatedOpportunityRecord
 * @property {EvaluationTarget} target 评估词条信息
 * @property {CollectedMetricsBundle} metrics 采集指标集合
 * @property {ScoreResult} score 评分与决策结果
 *
 * @typedef {Object} RadarReportPayload
 * @property {string} generatedAt ISO-8601 生成时间
 * @property {"evaluate" | "scan" | "expand"} mode 报告模式
 * @property {EvaluatedOpportunityRecord[]} evaluations 排序后的种子评估列表
 * @property {PatternExpansionResult[]} expansions 模式词扩词结果列表
 */

const DECISION_ORDER = Object.freeze({
  Go: 0,
  Watch: 1,
  Drop: 2,
});

/**
 * 按决策档位（Go -> Watch -> Drop）与总分降序排列评估记录（纯函数，不修改入参）。
 *
 * @param {readonly EvaluatedOpportunityRecord[]} records 原始评估列表
 * @returns {EvaluatedOpportunityRecord[]} 排序后的新数组
 */
export function sortOpportunityRecords(records) {
  return [...records].sort((a, b) => {
    const decisionDiff = DECISION_ORDER[a.score.decision] - DECISION_ORDER[b.score.decision];
    if (decisionDiff !== 0) {
      return decisionDiff;
    }
    if (b.score.totalScore !== a.score.totalScore) {
      return b.score.totalScore - a.score.totalScore;
    }
    return a.target.query.localeCompare(b.target.query);
  });
}

const HEALTH_REASON_PRIORITY = Object.freeze({
  blocked: 4,
  error: 3,
  unavailable: 2,
  ok: 1,
  skipped: 0,
});

/**
 * 汇总整份报告中各外部数据源的健康状态统计（纯函数，优先保留 blocked/error/unavailable 原因）。
 *
 * @param {readonly EvaluatedOpportunityRecord[]} evaluations 评估列表
 * @param {readonly PatternExpansionResult[]} expansions 扩词列表
 * @returns {Array<{ source: string, ok: number, blocked: number, unavailable: number, skipped: number, error: number, latestReason: string }>} 汇总表
 */
function aggregateSourceHealth(evaluations, expansions) {
  /** @type {Map<string, { source: string, ok: number, blocked: number, unavailable: number, skipped: number, error: number, latestReason: string, reasonPriority: number }>} */
  const statsMap = new Map();

  /**
   * 登记单条健康状态。
   *
   * @param {import("./schema.mjs").SourceHealth} health 状态记录
   */
  const recordHealth = (health) => {
    const existing = statsMap.get(health.source) ?? {
      source: health.source,
      ok: 0,
      blocked: 0,
      unavailable: 0,
      skipped: 0,
      error: 0,
      latestReason: "",
      reasonPriority: -1,
    };
    const next = { ...existing };
    next[health.status] += 1;
    const priority = HEALTH_REASON_PRIORITY[health.status];
    if (health.reason.length > 0 && priority >= next.reasonPriority) {
      next.latestReason = health.reason;
      next.reasonPriority = priority;
    }
    statsMap.set(health.source, next);
  };

  for (const ev of evaluations) {
    for (const h of ev.metrics.sources) {
      recordHealth(h);
    }
  }
  for (const exp of expansions) {
    recordHealth(exp.health);
  }

  return Array.from(statsMap.values()).map(({ reasonPriority: _ignored, ...rest }) => rest);
}

/**
 * 生成人类可读的 Markdown 商业机会简报（纯函数）。
 *
 * @param {RadarReportPayload} payload 报告结构化数据
 * @returns {string} Markdown 文本
 */
export function renderMarkdownReport(payload) {
  const sortedEvaluations = sortOpportunityRecords(payload.evaluations);
  const sourceStats = aggregateSourceHealth(sortedEvaluations, payload.expansions);

  const goCount = sortedEvaluations.filter((r) => r.score.decision === "Go").length;
  const watchCount = sortedEvaluations.filter((r) => r.score.decision === "Watch").length;
  const dropCount = sortedEvaluations.filter((r) => r.score.decision === "Drop").length;

  /** @type {string[]} */
  const lines = [];
  lines.push("# Opportunity Radar 商业机会简报");
  lines.push("");
  lines.push(`- **生成时间**：\`${payload.generatedAt}\``);
  lines.push(`- **运行模式**：\`${payload.mode}\``);
  lines.push(
    `- **评估汇总**：共评估 **${sortedEvaluations.length}** 条种子词（Go: **${goCount}** / Watch: **${watchCount}** / Drop: **${dropCount}**），扩词发现 **${payload.expansions.length}** 条模式词`
  );
  lines.push("");

  // 1. 数据源健康度表
  lines.push("## 1. 外部数据源健康度");
  lines.push("");
  lines.push("| 数据源 | ok | blocked | unavailable | skipped | error | 说明/最近原因 |");
  lines.push("|---|---:|---:|---:|---:|---:|---|");
  for (const row of sourceStats) {
    const reasonText = row.latestReason.length > 0 ? row.latestReason.replace(/\|/g, "\\|") : "-";
    lines.push(
      `| \`${row.source}\` | ${row.ok} | ${row.blocked} | ${row.unavailable} | ${row.skipped} | ${row.error} | ${reasonText} |`
    );
  }
  lines.push("");

  // 2. 机会评估总览表
  if (sortedEvaluations.length > 0) {
    lines.push("## 2. 种子机会评分排序（Go → Watch → Drop）");
    lines.push("");
    lines.push(
      "| 决策 | 总分 | 查询词 | 意图 | 需求 | 竞争薄弱 | 变现 | MVP | SERP 格局 | 数据阶段 |"
    );
    lines.push("|---|---:|---|---|---:|---:|---:|---:|---|---|");
    for (const item of sortedEvaluations) {
      const d = item.score.dimensions;
      lines.push(
        `| **${item.score.decision}** | **${item.score.totalScore}** | \`${item.target.query}\` | \`${item.target.intent}\` | ${d.demandStrength} | ${d.competitionWeakness} | ${d.monetizationClarity} | ${d.mvpFeasibility} | \`${item.metrics.serpAnalysis.serpOpportunityPattern}\` | \`${item.score.dataPhase}\` |`
      );
    }
    lines.push("");

    // 3. 每个机会的详情卡片
    lines.push("## 3. 逐条机会分析明细");
    lines.push("");
    for (const item of sortedEvaluations) {
      const p1 = item.metrics.phase1Demand;
      const p2 = item.metrics.phase2Seo;
      const serp = item.metrics.serpAnalysis;
      const d = item.score.dimensions;

      lines.push(`### [${item.score.decision} · ${item.score.totalScore} 分] ${item.target.query}`);
      lines.push("");
      lines.push(
        `- **基础信息**：id=\`${item.target.id}\` | intent=\`${item.target.intent}\` | channels=\`${item.target.channels.join(", ")}\` | tags=\`${item.target.tags.join(", ")}\``
      );
      lines.push(
        `- **四维得分**：需求 \`${d.demandStrength}\` / 竞争薄弱 \`${d.competitionWeakness}\`（置信度 \`${item.score.competitionConfidence}\`） / 变现 \`${d.monetizationClarity}\` / MVP \`${d.mvpFeasibility}\``
      );
      if (item.score.vetoReasons.length > 0) {
        lines.push(`- **触发一票否决**：\`${item.score.vetoReasons.join(", ")}\``);
      }
      lines.push(
        `- **Phase 1 代理需求**：Suggest 直查 \`${p1.suggestDirectCount}\` 条，字母抽样去重 \`${p1.suggestAlphaUniqueCount}\` 条（抽样 ${p1.suggestAlphaSampleSize} 字母），修饰词分 \`${p1.modifierHitScore}\`，社区 90 天帖子 \`${p1.communityPostCount90d}\`（互动分 ${p1.communityEngagementSum}，付费抱怨 ${p1.paidComplaintHits}），商店竞品 \`${p1.storeCandidateCount}\``
      );
      lines.push(
        `- **Phase 2 精确指标**：volume=\`${String(p2.monthlySearchVolume)}\` | KD=\`${String(p2.keywordDifficulty)}\` | CPC=\`${String(p2.cpcUsd)}\` | trend12m=\`${String(p2.trend12m)}\``
      );
      lines.push(
        `- **SERP 格局**：\`${serp.serpOpportunityPattern}\`（big_tech=${serp.bucketCounts.big_tech}, vertical_incumbent=${serp.bucketCounts.vertical_incumbent}, ugc_forum=${serp.bucketCounts.ugc_forum}, content_media=${serp.bucketCounts.content_media}, indie=${serp.bucketCounts.indie_or_niche_tool}, store=${serp.bucketCounts.store_listing}）`
      );
      lines.push(
        `- **竞品弱点信号**：${serp.weaknessSignals.length > 0 ? serp.weaknessSignals.map((s) => `\`${s}\``).join(", ") : "无明显命中"}`
      );
      lines.push(`- **变现建议**：${item.score.recommendedMonetization}`);
      lines.push(`- **下一步动作**：${item.score.nextAction}`);
      if (item.target.note.length > 0) {
        lines.push(`- **词表备注**：${item.target.note}`);
      }
      if (serp.items.length > 0) {
        lines.push("");
        lines.push("**SERP Top 5 样本：**");
        for (const row of serp.items.slice(0, 5)) {
          lines.push(`1. [#${row.rank} · \`${row.bucket}\`] **${row.domain}** — ${row.title}`);
        }
      }
      lines.push("");
    }
  }

  // 4. 模式词扩词发现结果
  if (payload.expansions.length > 0) {
    lines.push("## 4. 模式词（pattern）扩词候选发现");
    lines.push("");
    for (const exp of payload.expansions) {
      lines.push(`### 模式词：\`${exp.baseQuery}\``);
      lines.push("");
      lines.push(
        `- **采集状态**：\`${exp.health.status}\`${exp.health.reason.length > 0 ? `（${exp.health.reason}）` : ""} | 原词直查 \`${exp.directCount}\` 条 | 字母去重 \`${exp.alphaUniqueCount}\` 条 | 修饰词去重 \`${exp.modifierUniqueCount}\` 条 | 候选总数 \`${exp.candidates.length}\` 条`
      );
      lines.push("");
      lines.push("| 排名 | 候选查询词 | 商业修饰词得分 | 来源 | 命中高商业词 |");
      lines.push("|---:|---|---:|---|---|");
      const topCandidates = exp.candidates.slice(0, 20);
      for (let i = 0; i < topCandidates.length; i += 1) {
        const c = topCandidates[i];
        lines.push(
          `| ${i + 1} | \`${c.query}\` | ${c.modifierHitScore} | \`${c.sourceBucket}\` | ${c.matchedHighCommercial.join(", ") || "-"} |`
        );
      }
      lines.push("");
    }
  }

  return `${lines.join("\n").trim()}\n`;
}

/**
 * 将结构化 JSON 与 Markdown 简报写入指定输出目录。
 *
 * @param {string} outputDir 输出目录路径
 * @param {string} filePrefix 文件名前缀（不含扩展名）
 * @param {RadarReportPayload} payload 报告数据
 * @returns {Promise<{ jsonPath: string, markdownPath: string }>} 写入的文件绝对路径
 */
export async function writeReportFiles(outputDir, filePrefix, payload) {
  await mkdir(outputDir, { recursive: true });
  const sortedPayload = {
    ...payload,
    evaluations: sortOpportunityRecords(payload.evaluations),
  };
  const jsonPath = path.resolve(outputDir, `${filePrefix}.json`);
  const markdownPath = path.resolve(outputDir, `${filePrefix}.md`);
  const markdown = renderMarkdownReport(sortedPayload);

  await writeFile(jsonPath, `${JSON.stringify(sortedPayload, null, 2)}\n`, "utf8");
  await writeFile(markdownPath, markdown, "utf8");

  return { jsonPath, markdownPath };
}
