/**
 * @file 搜索词表持久化与纯函数查询模块（支持原子写盘、Schema 校验与软启停）。
 */

import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  KeywordConflictError,
  KeywordNotFoundError,
  ValidationError,
} from "./errors.mjs";
import { validateKeywordEntry, validateKeywordList } from "./schema.mjs";

/**
 * @typedef {import("./schema.mjs").KeywordEntry} KeywordEntry
 * @typedef {import("./schema.mjs").KeywordKind} KeywordKind
 * @typedef {import("./schema.mjs").KeywordIntent} KeywordIntent
 * @typedef {import("./schema.mjs").DiscoveryChannel} DiscoveryChannel
 *
 * @typedef {Object} KeywordFilterCriteria
 * @property {DiscoveryChannel | null} channel 按渠道过滤（null 表示不限）
 * @property {KeywordIntent | null} intent 按意图过滤（null 表示不限）
 * @property {KeywordKind | null} kind 按类型过滤（null 表示不限）
 */

/**
 * 从指定路径读取并严格校验搜索词表。
 *
 * @param {string} configPath 词表 JSON 文件绝对路径
 * @returns {Promise<KeywordEntry[]>} 校验通过的词条数组
 */
export async function loadKeywords(configPath) {
  const rawText = await readFile(configPath, "utf8");
  /** @type {object | null | undefined} */
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new ValidationError(
      "configPath",
      `词表文件 JSON 解析失败 (${configPath})：${error instanceof Error ? error.message : String(error)}`
    );
  }
  return validateKeywordList(parsed);
}

/**
 * 将校验通过的词表以原子方式写回磁盘（先写同目录临时文件再 rename）。
 *
 * @param {string} configPath 词表 JSON 文件绝对路径
 * @param {KeywordEntry[]} entries 待写入的词条数组
 * @returns {Promise<void>}
 */
export async function saveKeywordsAtomic(configPath, entries) {
  const validated = validateKeywordList(entries);
  const dir = path.dirname(configPath);
  const base = path.basename(configPath);
  const tmpName = `.${base}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const serialized = `${JSON.stringify(validated, null, 2)}\n`;
  await writeFile(tmpPath, serialized, "utf8");
  await rename(tmpPath, configPath);
}

/**
 * 仅保留启用状态的词条（纯函数，单模式行为）。
 *
 * @param {readonly KeywordEntry[]} entries 词条列表
 * @returns {KeywordEntry[]} 仅含 enabled=true 的新数组
 */
export function selectEnabledKeywords(entries) {
  return entries.filter((entry) => entry.enabled);
}

/**
 * 按渠道、意图、类型条件过滤词条（纯函数，不修改入参）。
 *
 * @param {readonly KeywordEntry[]} entries 词条列表
 * @param {KeywordFilterCriteria} criteria 过滤条件
 * @returns {KeywordEntry[]} 满足条件的新词条数组
 */
export function filterKeywordsByCriteria(entries, criteria) {
  return entries.filter((entry) => {
    if (criteria.channel !== null && !entry.channels.includes(criteria.channel)) {
      return false;
    }
    if (criteria.intent !== null && entry.intent !== criteria.intent) {
      return false;
    }
    if (criteria.kind !== null && entry.kind !== criteria.kind) {
      return false;
    }
    return true;
  });
}

/**
 * 按 ID 查找词条，不存在时显式抛 KeywordNotFoundError。
 *
 * @param {readonly KeywordEntry[]} entries 词条列表
 * @param {string} id 词条 ID
 * @returns {KeywordEntry} 命中的词条对象
 */
export function requireKeywordById(entries, id) {
  const found = entries.find((entry) => entry.id === id);
  if (found === undefined) {
    throw new KeywordNotFoundError(id);
  }
  return found;
}

/**
 * 向词表追加一条新词条（纯函数，返回新数组；ID 或 query 冲突时显式抛 KeywordConflictError）。
 *
 * @param {readonly KeywordEntry[]} entries 现有词条数组
 * @param {object} rawEntry 新词条原始对象
 * @returns {{ entries: KeywordEntry[], added: KeywordEntry }} 追加后的新数组与新词条
 */
export function appendKeywordEntry(entries, rawEntry) {
  const validated = validateKeywordEntry(rawEntry, "newKeyword");
  const duplicateId = entries.find((item) => item.id === validated.id);
  if (duplicateId !== undefined) {
    throw new KeywordConflictError("id", validated.id);
  }
  const normalizedQuery = validated.query.toLowerCase();
  const duplicateQuery = entries.find((item) => item.query.toLowerCase() === normalizedQuery);
  if (duplicateQuery !== undefined) {
    throw new KeywordConflictError("query", validated.query);
  }
  return {
    entries: [...entries, validated],
    added: validated,
  };
}

/**
 * 启用指定 ID 的词条（纯函数，返回新数组；未找到时显式抛 KeywordNotFoundError）。
 *
 * @param {readonly KeywordEntry[]} entries 现有词条数组
 * @param {string} id 目标词条 ID
 * @returns {{ entries: KeywordEntry[], updated: KeywordEntry }} 更新后的新数组与目标词条
 */
export function enableKeywordEntry(entries, id) {
  const target = requireKeywordById(entries, id);
  const updated = { ...target, enabled: true };
  const nextEntries = entries.map((item) => (item.id === id ? updated : item));
  return { entries: nextEntries, updated };
}

/**
 * 停用指定 ID 的词条（软停用，不物理删除；未找到时显式抛 KeywordNotFoundError）。
 *
 * @param {readonly KeywordEntry[]} entries 现有词条数组
 * @param {string} id 目标词条 ID
 * @returns {{ entries: KeywordEntry[], updated: KeywordEntry }} 更新后的新数组与目标词条
 */
export function disableKeywordEntry(entries, id) {
  const target = requireKeywordById(entries, id);
  const updated = { ...target, enabled: false };
  const nextEntries = entries.map((item) => (item.id === id ? updated : item));
  return { entries: nextEntries, updated };
}
