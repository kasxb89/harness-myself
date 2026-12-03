/** Read-only video directory diagnostics, separate from generation or task recovery. @module */
import { LlmError } from '@deepseek-ai/dsh-llm'
import { CreativeError } from './creative-store.ts'
import { MediaCatalogReadError } from './media-catalog-cache.ts'
import { MediaV2Error } from './media-v2-client.ts'
import { MediaV2ProtocolError } from './media-v2-protocol.ts'
import { modelCatalogHttpError, modelCatalogReadError } from './model-catalog-failure.ts'
import { VideoProjectError } from './video-project.ts'

/** Safe reason for one failed directory read; never a generation retry permission. */
export interface VideoCatalogFailure {
  readonly code: string
  readonly message: string
}

const messages: Readonly<Record<string, string>> = {
  AUTH: '登录验证暂未通过，无法读取视频目录；请恢复登录后重新读取目录。尚未提交生成。',
  AUTH_REQUIRED: '请先登录后读取当前账号的视频目录；尚未提交生成。',
  ACCOUNT_CHANGED: '登录账号已变化，请在当前账号重新读取视频目录；原选择已保留，尚未提交生成。',
  RATE_LIMIT: '视频目录读取过于频繁，请稍后重新读取；尚未提交生成。',
  HTTP_REQUEST_TIMEOUT: '视频目录请求超时，请稍后重新读取；这不代表视频模型不可用，尚未提交生成。',
  TIMEOUT: '读取视频目录超时，请稍后重新读取；这不代表视频模型不可用，尚未提交生成。',
  NETWORK_DNS: '视频目录服务地址解析失败，请检查连接后重新读取目录；尚未提交生成。',
  NETWORK_TLS: '视频目录的安全连接验证失败，请检查网络和证书后重新读取目录；尚未提交生成。',
  TRANSPORT: '读取视频目录时连接中断，请检查连接后重新读取目录；尚未提交生成。',
  SERVER: '视频目录服务暂时未能返回数据，请稍后重新读取；这不代表所有视频模型不可用，尚未提交生成。',
  MODEL_CATALOG_INVALID: '视频目录数据未通过校验，请刷新目录或联系管理员；原选择已保留，尚未提交生成。',
  MODEL_CATALOG_UNAVAILABLE: '暂时无法核对视频目录，请重新读取目录；原选择已保留，尚未提交生成。',
  ABORTED: '视频目录读取已取消，原选择已保留，尚未提交生成。',
}

const nativeReadCodes: Readonly<Record<string, string>> = {
  network_unavailable: 'TRANSPORT', network_dns: 'NETWORK_DNS', network_tls: 'NETWORK_TLS',
  operation_cancelled: 'ABORTED', request_unavailable: 'MODEL_CATALOG_UNAVAILABLE',
  response_invalid: 'MODEL_CATALOG_INVALID', receipt_invalid: 'MODEL_CATALOG_INVALID',
  receipt_storage_unavailable: 'LOCAL_STATE_UNAVAILABLE', account_changed: 'ACCOUNT_CHANGED',
}

/**
 * Classify only a read-only catalog failure, without exposing remote text or credentials.
 * @param error - Current invocation's directory, account or transport failure.
 * @param signal - Owning directory cancellation or deadline.
 * @returns A readable reason without authorizing any paid retry.
 */
export function videoCatalogFailure(error: unknown, signal?: AbortSignal): VideoCatalogFailure {
  let code: string
  if (error instanceof CreativeError || error instanceof VideoProjectError) {
    code = error.code === 'VIDEO_ACCOUNT_REQUIRED' ? 'AUTH_REQUIRED'
      : error.code === 'VIDEO_ACCOUNT_CHANGED' ? 'ACCOUNT_CHANGED' : error.code
    const http = /^HTTP_(\d{3})$/u.exec(code)
    if (http !== null) code = modelCatalogHttpError(Number(http[1])).code
    return { code, message: messages[code] ?? error.message }
  }
  if (error instanceof MediaV2Error) code = nativeReadCodes[error.code]
    ?? (error.code === 'auth_required' || error.code === 'session_required' ? error.status === 0 ? 'AUTH_REQUIRED' : 'AUTH'
      : error.code === 'request_timeout' && error.status === 0 ? 'TIMEOUT'
        : error.status >= 400 ? modelCatalogHttpError(error.status).code
          : error.status > 0 ? 'MODEL_CATALOG_INVALID' : 'MODEL_CATALOG_UNAVAILABLE')
  else if (error instanceof MediaV2ProtocolError) code = 'MODEL_CATALOG_INVALID'
  else if (error instanceof MediaCatalogReadError) {
    const status = /^HTTP_(\d{3})$/u.exec(error.code)
    code = status === null ? error.code : modelCatalogHttpError(Number(status[1])).code
  } else code = (error instanceof LlmError ? error : modelCatalogReadError(error, signal)).code
  return { code, message: messages[code] ?? messages.MODEL_CATALOG_UNAVAILABLE ?? '视频目录暂时无法核对。' }
}

/**
 * Keep separately verified legacy entries only for a failed native metadata read.
 * @param failure - Safe native-read classification after the current account is rechecked.
 * @returns Whether unpromoted legacy models can remain visible in a partial directory.
 */
export function canListLegacyVideoModels(failure: VideoCatalogFailure): boolean {
  return ['RATE_LIMIT', 'HTTP_REQUEST_TIMEOUT', 'TIMEOUT', 'NETWORK_DNS', 'NETWORK_TLS', 'TRANSPORT',
    'SERVER', 'MODEL_CATALOG_INVALID', 'MODEL_CATALOG_UNAVAILABLE'].includes(failure.code)
}
