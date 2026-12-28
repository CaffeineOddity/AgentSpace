#!/usr/bin/env node
/**
 * @file opportunity-radar CLI 主入口：支持词表管理、模式词扩词、单词深度评估与批量扫描。
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DISCOVERY_CHANNELS,
  KEYWORD_INTENTS,
  KEYWORD_KINDS,
  SUGGEST_ALPHA_SAMPLE_LETTERS,
  SUGGEST_EXPANSION_MODIFIERS,
} from "./lib/constants.mjs";
import { OpportunityRadarError, ValidationError } from "./lib/errors.mjs";
import {
  appendKeywordEntry,
  disableKeywordEntry,
  enableKeywordEntry,
  filterKeywordsByCriteria,
  loadKeywords,
  requireKeywordById,
  saveKeywordsAtomic,
  selectEnabledKeywords,
} from "./lib/keywords-store.mjs";
import { HnAlgoliaProvider, RedditSearchProvider } from "./lib/providers/community.mjs";
import { GoogleSuggestProvider } from "./lib/providers/google-suggest.mjs";
import {
  FreeProxyMetricsProvider,
  getStandardAlphaSampleLetters,
} from "./lib/providers/metrics-provider.mjs";
import { DuckDuckGoSerpProvider, FileSerpProvider } from "./lib/providers/serp.mjs";
import { AppStoreProvider } from "./lib/providers/store.mjs";
import {
  renderMarkdownReport,
  sortOpportunityRecords,
  writeReportFiles,
} from "./lib/reporter.mjs";
import { scoreOpportunity } from "./lib/scoring.mjs";
import { sleepMs } from "./lib/http-client.mjs";

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG_PATH = path.resolve(CURRENT_DIR, "..", "config", "keywords.json");

const LIVE_NETWORK_CONFIG = Object.freeze({
  suggestTimeoutMs: 8000,
  suggestThrottleMs: 180,
  serpTimeoutMs: 10000,
  communityTimeoutMs: 8000,
  storeTimeoutMs: 8000,
  maxRetries: 1,
  retryDelayMs: 600,
  scanItemThrottleMs: 1200,
});

/**
 * 解析形如 `--key value` 与布尔开关 `--all` 的命令行参数（纯函数）。
 *
 * @param {readonly string[]} argv 参数切片
 * @returns {{ values: Map<string, string>, switches: Set<string> }} 参数映射表
 */
function parseCliFlags(argv) {
  /** @type {Map<string, string>} */
  const values = new Map();
  /** @type {Set<string>} */
  const switches = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      throw new ValidationError("cli", `无法识别的位置参数 "${token}"，请使用 --参数名 形式传参`);
    }
    const key = token.slice(2);
    if (key === "all" || key === "help") {
      switches.add(key);
      continue;
    }
    const nextValue = argv[i + 1];
    if (nextValue === undefined || nextValue.startsWith("--")) {
      throw new ValidationError(`--${key}`, "缺少对应的参数值");
    }
    values.set(key, nextValue);
    i += 1;
  }

  return { values, switches };
}

/**
 * 读取必填命令行字符串参数。
 *
 * @param {Map<string, string>} values 参数字典
 * @param {string} key 参数名（不含 --）
 * @returns {string} 非空字符串值
 */
function requireFlagValue(values, key) {
  const val = values.get(key);
  if (val === undefined || val.trim().length === 0) {
    throw new ValidationError(`--${key}`, "为必填参数且不能为空");
  }
  return val.trim();
}

/**
 * 解析逗号分隔的字符串列表（纯函数）。
 *
 * @param {string} raw 逗号分隔文本
 * @returns {string[]} 去除空白与空项后的字符串数组
 */
function splitCommaList(raw) {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * 解析可选枚举参数，非法值立即抛出 ValidationError。
 *
 * @template {string} T
 * @param {Map<string, string>} values 参数字典
 * @param {string} key 参数名
 * @param {readonly T[]} allowedValues 允许的枚举集合
 * @returns {T | null} 合法枚举值或 null
 */
function parseOptionalEnumFlag(values, key, allowedValues) {
  const raw = values.get(key);
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (!allowedValues.includes(/** @type {T} */ (trimmed))) {
    throw new ValidationError(
      `--${key}`,
      `非法值 "${trimmed}"，允许值：${allowedValues.join(" | ")}`
    );
  }
  return /** @type {T} */ (trimmed);
}

/**
 * 解析词表配置文件路径（支持通过 --config 覆盖以便测试或隔离环境）。
 *
 * @param {Map<string, string>} values 参数字典
 * @returns {string} 绝对路径
 */
function resolveConfigPath(values) {
  const customPath = values.get("config");
  if (customPath === undefined) {
    return DEFAULT_CONFIG_PATH;
  }
  return path.resolve(customPath);
}

/**
 * 构造 Phase 1 零成本采集 Provider 实例（支持注入 DuckDuckGo 在线 SERP 或外部 SERP 文件）。
 *
 * @param {string | null} serpFilePath 外部 SERP JSON 文件路径（null 时使用 DuckDuckGo 在线采集）
 * @returns {FreeProxyMetricsProvider} 组合完成的 Phase 1 指标 Provider
 */
function createLivePhase1Provider(serpFilePath) {
  const suggestProvider = new GoogleSuggestProvider({
    timeoutMs: LIVE_NETWORK_CONFIG.suggestTimeoutMs,
    throttleMs: LIVE_NETWORK_CONFIG.suggestThrottleMs,
    maxRetries: LIVE_NETWORK_CONFIG.maxRetries,
    retryDelayMs: LIVE_NETWORK_CONFIG.retryDelayMs,
  });

  const serpProvider =
    serpFilePath !== null
      ? new FileSerpProvider(path.resolve(serpFilePath))
      : new DuckDuckGoSerpProvider({
          timeoutMs: LIVE_NETWORK_CONFIG.serpTimeoutMs,
          maxRetries: LIVE_NETWORK_CONFIG.maxRetries,
          retryDelayMs: LIVE_NETWORK_CONFIG.retryDelayMs,
        });

  const hnProvider = new HnAlgoliaProvider({
    timeoutMs: LIVE_NETWORK_CONFIG.communityTimeoutMs,
    maxRetries: LIVE_NETWORK_CONFIG.maxRetries,
    retryDelayMs: LIVE_NETWORK_CONFIG.retryDelayMs,
  });

  const redditProvider = new RedditSearchProvider({
    timeoutMs: LIVE_NETWORK_CONFIG.communityTimeoutMs,
    maxRetries: LIVE_NETWORK_CONFIG.maxRetries,
    retryDelayMs: LIVE_NETWORK_CONFIG.retryDelayMs,
  });

  const appStoreProvider = new AppStoreProvider({
    timeoutMs: LIVE_NETWORK_CONFIG.storeTimeoutMs,
    maxRetries: LIVE_NETWORK_CONFIG.maxRetries,
    retryDelayMs: LIVE_NETWORK_CONFIG.retryDelayMs,
  });

  return new FreeProxyMetricsProvider({
    suggestProvider,
    serpProvider,
    hnProvider,
    redditProvider,
    appStoreProvider,
    alphaSampleLetters: getStandardAlphaSampleLetters(),
  });
}

/**
 * 构造 Google Suggest 扩词专用 Provider。
 *
 * @returns {GoogleSuggestProvider} Suggest 适配器实例
 */
function createSuggestOnlyProvider() {
  return new GoogleSuggestProvider({
    timeoutMs: LIVE_NETWORK_CONFIG.suggestTimeoutMs,
    throttleMs: LIVE_NETWORK_CONFIG.suggestThrottleMs,
    maxRetries: LIVE_NETWORK_CONFIG.maxRetries,
    retryDelayMs: LIVE_NETWORK_CONFIG.retryDelayMs,
  });
}

/**
 * 生成带时间戳的安全报告文件名前缀（纯函数）。
 *
 * @param {string} modePrefix 模式前缀
 * @param {string} slug 简短标识
 * @returns {string} 文件名前缀
 */
function buildReportFilePrefix(modePrefix, slug) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const safeSlug = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `${modePrefix}-${safeSlug || "batch"}-${stamp}`;
}

/**
 * 打印词表表格输出到 stdout。
 *
 * @param {readonly import("./lib/schema.mjs").KeywordEntry[]} entries 词条列表
 * @returns {void}
 */
function printKeywordTable(entries) {
  console.log(`共匹配 ${entries.length} 条搜索词：`);
  console.log("");
  console.log("| 状态 | ID | 类型 | 意图 | 渠道 | 查询词 |");
  console.log("|---|---|---|---|---|---|");
  for (const item of entries) {
    const statusLabel = item.enabled ? "enabled" : "disabled";
    console.log(
      `| ${statusLabel} | ${item.id} | ${item.kind} | ${item.intent} | ${item.channels.join(",")} | ${item.query} |`
    );
  }
}

/**
 * 处理 `keywords` 子命令组（list / add / enable / disable）。
 *
 * @param {readonly string[]} args 子命令参数
 * @returns {Promise<void>}
 */
async function handleKeywordsCommand(args) {
  const action = args[0];
  const { values, switches } = parseCliFlags(args.slice(1));
  const configPath = resolveConfigPath(values);

  if (action === "list") {
    const allEntries = await loadKeywords(configPath);
    const scopeEntries = switches.has("all") ? allEntries : selectEnabledKeywords(allEntries);
    const filtered = filterKeywordsByCriteria(scopeEntries, {
      channel: parseOptionalEnumFlag(values, "channel", DISCOVERY_CHANNELS),
      intent: parseOptionalEnumFlag(values, "intent", KEYWORD_INTENTS),
      kind: parseOptionalEnumFlag(values, "kind", KEYWORD_KINDS),
    });
    printKeywordTable(filtered);
    return;
  }

  if (action === "add") {
    const entries = await loadKeywords(configPath);
    const rawTags = values.get("tags");
    const rawNote = values.get("note");
    const newEntry = {
      id: requireFlagValue(values, "id"),
      query: requireFlagValue(values, "query"),
      kind: requireFlagValue(values, "kind"),
      intent: requireFlagValue(values, "intent"),
      channels: splitCommaList(requireFlagValue(values, "channels")),
      tags: rawTags === undefined ? [] : splitCommaList(rawTags),
      enabled: true,
      note: rawNote === undefined ? "" : rawNote.trim(),
    };
    const result = appendKeywordEntry(entries, newEntry);
    await saveKeywordsAtomic(configPath, result.entries);
    console.log(
      `已新增词条 id="${result.added.id}" query="${result.added.query}"（当前词表共 ${result.entries.length} 条）`
    );
    return;
  }

  if (action === "enable") {
    const id = requireFlagValue(values, "id");
    const entries = await loadKeywords(configPath);
    const result = enableKeywordEntry(entries, id);
    await saveKeywordsAtomic(configPath, result.entries);
    console.log(`已启用词条 id="${result.updated.id}" query="${result.updated.query}"`);
    return;
  }

  if (action === "disable") {
    const id = requireFlagValue(values, "id");
    const entries = await loadKeywords(configPath);
    const result = disableKeywordEntry(entries, id);
    await saveKeywordsAtomic(configPath, result.entries);
    console.log(`已停用词条 id="${result.updated.id}" query="${result.updated.query}"（历史记录已保留）`);
    return;
  }

  throw new ValidationError(
    "keywords",
    `未知子动作 "${String(action)}"，支持：list | add | enable | disable`
  );
}

/**
 * 处理 `expand` 子命令：对 pattern 词执行 Google Suggest 扩词发现。
 *
 * @param {readonly string[]} args 参数列表
 * @returns {Promise<void>}
 */
async function handleExpandCommand(args) {
  const { values } = parseCliFlags(args);
  const idFlag = values.get("id");
  const queryFlag = values.get("query");

  if (idFlag === undefined && queryFlag === undefined) {
    throw new ValidationError("expand", "必须提供 --id <pattern-id> 或 --query \"<查询词>\" 之一");
  }
  if (idFlag !== undefined && queryFlag !== undefined) {
    throw new ValidationError("expand", "--id 与 --query 不能同时传入，请二选一");
  }

  /** @type {string} */
  let baseQuery;
  /** @type {string} */
  let slug;

  if (idFlag !== undefined) {
    const configPath = resolveConfigPath(values);
    const entries = await loadKeywords(configPath);
    const entry = requireKeywordById(entries, idFlag.trim());
    baseQuery = entry.query;
    slug = entry.id;
  } else {
    baseQuery = requireFlagValue(values, "query");
    slug = baseQuery;
  }

  const provider = createSuggestOnlyProvider();
  const expansion = await provider.expandPatternQuery(
    baseQuery,
    SUGGEST_ALPHA_SAMPLE_LETTERS,
    SUGGEST_EXPANSION_MODIFIERS
  );

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: /** @type {const} */ ("expand"),
    evaluations: [],
    expansions: [expansion],
  };

  const outDir = values.get("out");
  if (outDir !== undefined) {
    const paths = await writeReportFiles(
      path.resolve(outDir),
      buildReportFilePrefix("expand", slug),
      payload
    );
    console.log(renderMarkdownReport(payload));
    console.log(`报告已写入：\n- JSON: ${paths.jsonPath}\n- Markdown: ${paths.markdownPath}`);
    return;
  }

  console.log(renderMarkdownReport(payload));
}

/**
 * 执行单条词条的 Phase 1 采集与确定性商业评分。
 *
 * @param {FreeProxyMetricsProvider} provider 指标采集 Provider
 * @param {import("./lib/providers/metrics-provider.mjs").EvaluationTarget} target 目标评估词条
 * @returns {Promise<import("./lib/reporter.mjs").EvaluatedOpportunityRecord>} 单条评估记录
 */
async function evaluateSingleTarget(provider, target) {
  const metrics = await provider.collect(target);
  const score = scoreOpportunity({
    query: target.query,
    intent: target.intent,
    channels: target.channels,
    tags: target.tags,
    phase1Demand: metrics.phase1Demand,
    phase2Seo: metrics.phase2Seo,
    serpItems: metrics.serpAnalysis.items,
    serpOpportunityPattern: metrics.serpAnalysis.serpOpportunityPattern,
    weaknessSignals: metrics.serpAnalysis.weaknessSignals,
    weakStoreCompetitorCount: metrics.storeSummary.weakCompetitorCount,
  });
  return { target, metrics, score };
}

/**
 * 处理 `evaluate` 子命令：对单个查询词做深度评估。
 *
 * @param {readonly string[]} args 参数列表
 * @returns {Promise<void>}
 */
async function handleEvaluateCommand(args) {
  const { values } = parseCliFlags(args);
  const query = requireFlagValue(values, "query");
  const intent = parseOptionalEnumFlag(values, "intent", KEYWORD_INTENTS);
  if (intent === null) {
    throw new ValidationError("--intent", `为必填参数，允许值：${KEYWORD_INTENTS.join(" | ")}`);
  }

  const rawChannels = splitCommaList(requireFlagValue(values, "channels"));
  if (rawChannels.length === 0) {
    throw new ValidationError("--channels", "必须至少指定 1 个有效渠道");
  }
  /** @type {import("./lib/schema.mjs").DiscoveryChannel[]} */
  const channels = [];
  for (const ch of rawChannels) {
    if (!DISCOVERY_CHANNELS.includes(/** @type {import("./lib/schema.mjs").DiscoveryChannel} */ (ch))) {
      throw new ValidationError(
        "--channels",
        `包含无效渠道 "${ch}"，允许值：${DISCOVERY_CHANNELS.join(", ")}`
      );
    }
    channels.push(/** @type {import("./lib/schema.mjs").DiscoveryChannel} */ (ch));
  }

  const rawTags = values.get("tags");
  const tags = rawTags === undefined ? [] : splitCommaList(rawTags);
  const rawNote = values.get("note");
  const note = rawNote === undefined ? "" : rawNote.trim();
  const serpFilePath = values.get("serp-file") ?? null;

  const target = {
    id: `adhoc-${query.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`,
    query,
    intent,
    channels,
    tags,
    note,
  };

  const provider = createLivePhase1Provider(serpFilePath);
  const record = await evaluateSingleTarget(provider, target);

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: /** @type {const} */ ("evaluate"),
    evaluations: [record],
    expansions: [],
  };

  const outDir = values.get("out");
  if (outDir !== undefined) {
    const paths = await writeReportFiles(
      path.resolve(outDir),
      buildReportFilePrefix("evaluate", target.query),
      payload
    );
    console.log(renderMarkdownReport(payload));
    console.log(`报告已写入：\n- JSON: ${paths.jsonPath}\n- Markdown: ${paths.markdownPath}`);
    return;
  }

  console.log(renderMarkdownReport(payload));
}

/**
 * 处理 `scan` 子命令：按词表过滤并批量扫描启用词条。
 *
 * @param {readonly string[]} args 参数列表
 * @returns {Promise<void>}
 */
async function handleScanCommand(args) {
  const { values } = parseCliFlags(args);
  const configPath = resolveConfigPath(values);
  const allEntries = await loadKeywords(configPath);
  const enabledEntries = selectEnabledKeywords(allEntries);

  const filtered = filterKeywordsByCriteria(enabledEntries, {
    channel: parseOptionalEnumFlag(values, "channel", DISCOVERY_CHANNELS),
    intent: parseOptionalEnumFlag(values, "intent", KEYWORD_INTENTS),
    kind: parseOptionalEnumFlag(values, "kind", KEYWORD_KINDS),
  });

  const limitRaw = values.get("limit");
  /** @type {import("./lib/schema.mjs").KeywordEntry[]} */
  let selectedEntries = filtered;
  if (limitRaw !== undefined) {
    const limitNum = Number.parseInt(limitRaw, 10);
    if (!Number.isInteger(limitNum) || limitNum <= 0) {
      throw new ValidationError("--limit", `必须为正整数，当前值="${limitRaw}"`);
    }
    selectedEntries = filtered.slice(0, limitNum);
  }

  const metricsProvider = createLivePhase1Provider(null);
  const suggestProvider = createSuggestOnlyProvider();

  /** @type {import("./lib/reporter.mjs").EvaluatedOpportunityRecord[]} */
  const evaluations = [];
  /** @type {import("./lib/providers/google-suggest.mjs").PatternExpansionResult[]} */
  const expansions = [];

  for (let i = 0; i < selectedEntries.length; i += 1) {
    if (i > 0) {
      await sleepMs(LIVE_NETWORK_CONFIG.scanItemThrottleMs);
    }
    const entry = selectedEntries[i];
    if (entry.kind === "seed") {
      const record = await evaluateSingleTarget(metricsProvider, {
        id: entry.id,
        query: entry.query,
        intent: entry.intent,
        channels: entry.channels,
        tags: entry.tags,
        note: entry.note,
      });
      evaluations.push(record);
    } else {
      const expansion = await suggestProvider.expandPatternQuery(
        entry.query,
        SUGGEST_ALPHA_SAMPLE_LETTERS,
        SUGGEST_EXPANSION_MODIFIERS
      );
      expansions.push(expansion);
    }
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: /** @type {const} */ ("scan"),
    evaluations: sortOpportunityRecords(evaluations),
    expansions,
  };

  const outDir = values.get("out");
  if (outDir !== undefined) {
    const kindSlug = values.get("kind") ?? "all";
    const paths = await writeReportFiles(
      path.resolve(outDir),
      buildReportFilePrefix("scan", kindSlug),
      payload
    );
    console.log(renderMarkdownReport(payload));
    console.log(`报告已写入：\n- JSON: ${paths.jsonPath}\n- Markdown: ${paths.markdownPath}`);
    return;
  }

  console.log(renderMarkdownReport(payload));
}

/**
 * 打印精炼 CLI 帮助文档。
 *
 * @returns {void}
 */
function printUsage() {
  console.log(`opportunity-radar CLI 用法：

  keywords list [--config <path>] [--channel <ch>] [--intent <in>] [--kind <seed|pattern>] [--all]
  keywords add [--config <path>] --id <id> --query "<q>" --kind <pattern|seed> --intent <in> --channels <a,b> [--tags <t1,t2>] [--note "<n>"]
  keywords enable [--config <path>] --id <id>
  keywords disable [--config <path>] --id <id>
  expand [--config <path>] (--id <pattern-id> | --query "<q>") [--out <dir>]
  evaluate --query "<q>" --intent <in> --channels <a,b> [--tags <t1,t2>] [--note "<n>"] [--serp-file <path>] [--out <dir>]
  scan [--config <path>] [--channel <ch>] [--intent <in>] [--kind <seed|pattern>] [--limit <n>] [--out <dir>]
`);
}

/**
 * CLI 主入口函数。
 *
 * @param {readonly string[]} argv 命令行参数（process.argv.slice(2)）
 * @returns {Promise<void>}
 */
async function main(argv) {
  const command = argv[0];
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    printUsage();
    return;
  }

  if (command === "keywords") {
    await handleKeywordsCommand(argv.slice(1));
    return;
  }
  if (command === "expand") {
    await handleExpandCommand(argv.slice(1));
    return;
  }
  if (command === "evaluate") {
    await handleEvaluateCommand(argv.slice(1));
    return;
  }
  if (command === "scan") {
    await handleScanCommand(argv.slice(1));
    return;
  }

  throw new ValidationError(
    "command",
    `未知子命令 "${command}"，允许值：keywords | expand | evaluate | scan`
  );
}

main(process.argv.slice(2)).catch((error) => {
  if (error instanceof OpportunityRadarError) {
    process.stderr.write(`[${error.code}] ${error.message}\n`);
  } else if (error instanceof Error) {
    process.stderr.write(`[UNEXPECTED_ERROR] ${error.message}\n`);
  } else {
    process.stderr.write(`[UNEXPECTED_ERROR] ${String(error)}\n`);
  }
  process.exitCode = 1;
});
