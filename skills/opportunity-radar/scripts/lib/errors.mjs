/**
 * @file 具体错误类型定义。所有错误均携带结构化上下文，禁止泛泛吞错。
 */

/**
 * 基础业务错误类，附带错误编码与结构化元数据。
 */
export class OpportunityRadarError extends Error {
  /**
   * @param {string} code 错误编码
   * @param {string} message 清晰可操作的错误描述
   * @param {Record<string, string | number | boolean | null>} details 结构化上下文
   */
  constructor(code, message, details) {
    super(message);
    this.name = "OpportunityRadarError";
    /** @type {string} */
    this.code = code;
    /** @type {Record<string, string | number | boolean | null>} */
    this.details = details;
  }
}

/**
 * 输入参数或外部数据 Schema 校验失败错误。
 */
export class ValidationError extends OpportunityRadarError {
  /**
   * @param {string} field 校验失败的字段路径
   * @param {string} reason 失败原因
   */
  constructor(field, reason) {
    super("VALIDATION_ERROR", `字段校验失败 [${field}]: ${reason}`, { field, reason });
    this.name = "ValidationError";
  }
}

/**
 * 词表新增时发生 ID 或查询词重复冲突错误。
 */
export class KeywordConflictError extends OpportunityRadarError {
  /**
   * @param {string} conflictField 冲突字段名（id 或 query）
   * @param {string} value 冲突值
   */
  constructor(conflictField, value) {
    super("KEYWORD_CONFLICT", `词条冲突：${conflictField}="${value}" 已存在于词表中`, {
      conflictField,
      value,
    });
    this.name = "KeywordConflictError";
  }
}

/**
 * 词表中未找到指定 ID 的词条错误。
 */
export class KeywordNotFoundError extends OpportunityRadarError {
  /**
   * @param {string} id 目标词条 ID
   */
  constructor(id) {
    super("KEYWORD_NOT_FOUND", `词表中未找到词条 id="${id}"`, { id });
    this.name = "KeywordNotFoundError";
  }
}

/**
 * Phase 2 精确 SEO Provider 未配置必需凭证时的错误。
 */
export class ProviderNotConfiguredError extends OpportunityRadarError {
  /**
   * @param {string} providerName Provider 标识
   * @param {string} requiredEnvDescription 所需环境变量说明
   */
  constructor(providerName, requiredEnvDescription) {
    super(
      "PROVIDER_NOT_CONFIGURED",
      `精确 SEO 数据源 "${providerName}" 尚未配置凭证，请设置环境变量：${requiredEnvDescription}`,
      { providerName, requiredEnvDescription }
    );
    this.name = "ProviderNotConfiguredError";
  }
}

/**
 * 外部上游请求失败错误（网络异常、非预期状态码或响应格式损坏）。
 */
export class UpstreamFetchError extends OpportunityRadarError {
  /**
   * @param {string} source 数据源名称
   * @param {string} url 请求地址
   * @param {number | null} httpStatus HTTP 状态码（无响应时为 null）
   * @param {string} reason 失败原因或响应摘录
   */
  constructor(source, url, httpStatus, reason) {
    super(
      "UPSTREAM_FETCH_ERROR",
      `上游数据源 "${source}" 请求失败（status=${String(httpStatus)}，url=${url}）：${reason}`,
      { source, url, httpStatus, reason }
    );
    this.name = "UpstreamFetchError";
  }
}
