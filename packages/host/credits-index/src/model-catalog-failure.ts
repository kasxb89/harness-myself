/** Safe directory-read failure facts; no remote body or credential becomes a model error. */
import { LlmError } from '@deepseek-ai/dsh-llm'

/**
 * Preserve a rejected directory HTTP status without labelling it a local network fault.
 * @param status - Observed status from the owned directory response.
 * @returns Stable failure facts without exposing a response body.
 */
export function modelCatalogHttpError(status: number): LlmError {
  const code = status === 401 || status === 403 ? 'AUTH' : status === 429 ? 'RATE_LIMIT'
    : status === 408 || status === 504 ? 'HTTP_REQUEST_TIMEOUT' : status >= 500 ? 'SERVER' : 'MODEL_CATALOG_UNAVAILABLE'
  return new LlmError('无法读取当前模型配置，原消息已保留。', code, { status })
}

function own(value: object, key: string): unknown {
  const property = Object.getOwnPropertyDescriptor(value, key)
  return property !== undefined && 'value' in property ? property.value : undefined
}

/**
 * Retain bounded structured transport causes while leaving unclassified failures unassigned.
 * @param error - Directory fetch, reader or decoding failure.
 * @param signal - Owning discovery cancellation or deadline.
 * @returns A stable safe error; source exception text is never published.
 */
export function modelCatalogReadError(error: unknown, signal?: AbortSignal): LlmError {
  if (error instanceof LlmError) return error
  if (signal?.aborted && !(signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError')) {
    return new LlmError('模型目录读取已取消。', 'ABORTED')
  }
  if (error instanceof SyntaxError) return new LlmError('模型目录格式无效，原消息已保留。', 'MODEL_CATALOG_INVALID')
  const seen = new Set<unknown>()
  let value = error
  for (let depth = 0; depth < 5 && value !== null && typeof value === 'object' && !seen.has(value); depth++) {
    seen.add(value)
    const code = own(value, 'code'), name = own(value, 'name') ?? (value instanceof DOMException ? value.name : undefined)
    if (name === 'TimeoutError' || typeof code === 'string'
      && ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)) {
      return new LlmError('读取模型目录超时，原消息已保留。', 'TIMEOUT')
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new LlmError('模型服务地址解析失败。', 'NETWORK_DNS')
    if (typeof code === 'string' && ['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'ERR_TLS_CERT_ALTNAME_INVALID',
      'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL_CERTIFICATE_VERIFY_FAILED'].includes(code)) {
      return new LlmError('读取模型目录时安全连接验证失败。', 'NETWORK_TLS')
    }
    if (name === 'NetworkError' || typeof code === 'string'
      && ['ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'UND_ERR_SOCKET', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code)) {
      return new LlmError('读取模型目录时网络连接中断。', 'TRANSPORT')
    }
    value = own(value, 'cause')
  }
  if (signal?.aborted) return new LlmError('读取模型目录超时。', 'TIMEOUT')
  return new LlmError('暂时无法读取模型配置，原消息已保留。', 'MODEL_CATALOG_UNAVAILABLE')
}
