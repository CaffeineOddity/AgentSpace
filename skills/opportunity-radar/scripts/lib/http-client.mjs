/**
 * @file 外部 HTTP 请求工具：显式超时、礼貌节流、带结构化告警日志的重试机制。
 */

import { UpstreamFetchError } from "./errors.mjs";

/**
 * @typedef {Object} HttpRequestOptions
 * @property {string} source 数据源名称（用于结构化日志与错误定位）
 * @property {string} url 请求地址
 * @property {Record<string, string>} headers 请求头
 * @property {number} timeoutMs 单次请求超时毫秒数
 * @property {number} maxRetries 瞬态故障最大重试次数（0 表示不重试）
 * @property {number} retryDelayMs 重试基础退避毫秒数
 *
 * @typedef {Object} HttpResponseData
 * @property {number} status HTTP 状态码
 * @property {string} body 响应文本正文
 * @property {string} contentType 响应 Content-Type 头
 */

/**
 * 异步休眠指定毫秒数（用于礼貌节流与退避重试）。
 *
 * @param {number} delayMs 休眠毫秒数
 * @returns {Promise<void>}
 */
export function sleepMs(delayMs) {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

/**
 * 输出结构化告警日志到 stderr，不把动态值插值进消息字符串。
 *
 * @param {string} event 事件名
 * @param {Record<string, string | number | boolean | null>} fields 结构化字段
 * @returns {void}
 */
export function logStructuredWarning(event, fields) {
  const payload = {
    level: "warn",
    event,
    timestamp: new Date().toISOString(),
    ...fields,
  };
  process.stderr.write(`${JSON.stringify(payload)}\n`);
}

/**
 * 判断 HTTP 状态码是否属于可重试的瞬态服务端故障。
 * 注意：403 / 429 属于明确访问控制或限流，不重试也不绕过，交由调用方显式记录 blocked。
 *
 * @param {number} statusCode HTTP 状态码
 * @returns {boolean} 是否应进行重试
 */
function isRetryableServerStatus(statusCode) {
  return statusCode === 500 || statusCode === 502 || statusCode === 503 || statusCode === 504;
}

/**
 * 执行带超时与告警重试的 HTTP GET 请求；瞬态失败耗尽后显式抛出 UpstreamFetchError。
 *
 * @param {HttpRequestOptions} options 显式请求参数
 * @returns {Promise<HttpResponseData>} 响应状态码与文本正文
 */
export async function fetchTextWithRetry(options) {
  const totalAttempts = options.maxRetries + 1;
  /** @type {Error | null} */
  let lastError = null;

  for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
    try {
      const response = await fetch(options.url, {
        method: "GET",
        headers: options.headers,
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const body = await response.text();
      const contentType = response.headers.get("content-type") ?? "";

      if (isRetryableServerStatus(response.status) && attempt < totalAttempts) {
        logStructuredWarning("upstream_retry_http_status", {
          source: options.source,
          url: options.url,
          httpStatus: response.status,
          attempt,
          totalAttempts,
        });
        await sleepMs(options.retryDelayMs * attempt);
        continue;
      }

      return {
        status: response.status,
        body,
        contentType,
      };
    } catch (error) {
      const errMessage = error instanceof Error ? error.message : String(error);
      lastError = new UpstreamFetchError(options.source, options.url, null, errMessage);
      if (attempt < totalAttempts) {
        logStructuredWarning("upstream_retry_network_error", {
          source: options.source,
          url: options.url,
          attempt,
          totalAttempts,
          errorMessage: errMessage,
        });
        await sleepMs(options.retryDelayMs * attempt);
      }
    }
  }

  if (lastError !== null) {
    throw lastError;
  }
  throw new UpstreamFetchError(options.source, options.url, null, "请求重试耗尽但未捕获具体异常");
}
