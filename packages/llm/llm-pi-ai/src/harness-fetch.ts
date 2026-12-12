/** HTTP transport confinement for the product's deployed Harness model API. */
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { constants, gzip } from 'node:zlib'
import { LlmAttemptId, LlmError, ProviderRequestId } from '@deepseek-ai/dsh-llm'
import type { LlmTextReselectionProof, LlmTextRetryProof } from '@deepseek-ai/dsh-llm'
import type { HarnessModelConfigRequest } from './harness-account.ts'

const compress = promisify(gzip)

/** Prepared route identity required before accepting a chat request's zero-send evidence. */
export interface HarnessTextReselectionRequest {
  readonly model: string
  readonly managedScope: string
}

/** Read a bounded JSON error without consuming the response the SDK will receive. */
async function errorJson(response: Response): Promise<Record<string, unknown> | undefined> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  try {
    reader = response.clone().body?.getReader()
    if (reader === undefined) return undefined
    const chunks: Uint8Array[] = []
    let bytes = 0
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      bytes += part.value.byteLength
      if (bytes > 32 * 1024) return undefined
      chunks.push(part.value)
    }
    const raw: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? raw as Record<string, unknown> : undefined
  } catch (_unreadableBody: unknown) {
    return undefined
  } finally {
    // A tee cancellation can wait for the SDK's other reader.
    void reader?.cancel().catch(() => {})
    reader?.releaseLock()
  }
}

/** Validate only the gateway's declared model-unavailable rejection statuses. */
async function textReselectionProof(
  response: Response, request: HarnessTextReselectionRequest, origin: string,
): Promise<LlmTextReselectionProof | undefined> {
  if (response.status !== 400 && response.status !== 503) return undefined
  const requestId = response.headers.get('x-oneapi-request-id')
  if (requestId === null || !/^[A-Za-z\d_.-]{1,64}$/u.test(requestId)) return undefined
  const raw = await errorJson(response)
  const error = raw?.error
  if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'model_config_changed') return undefined
  const proof = raw?.text_reselection
  if (proof === null || typeof proof !== 'object' || Array.isArray(proof)) return undefined
  const value = proof as Record<string, unknown>
  if (Object.keys(value).length !== 7 || value.schema_version !== 1 || value.model !== request.model
    || value.request_id !== requestId || value.submission_state !== 'not_submitted'
    || value.upstream_submitted !== false || value.billing_reserved !== false
    || value.reason !== 'model_unavailable') return undefined
  return Object.freeze({ schemaVersion: 1, model: request.model, requestId: ProviderRequestId(requestId), origin,
    managedScope: request.managedScope, submissionState: 'not_submitted', upstreamSubmitted: false,
    billingReserved: false, reason: 'model_unavailable' })
}

/** Accept only a host-owned refusal tied to this fetch's newly generated nonce. */
async function textRetryProof(
  response: Response, request: HarnessTextReselectionRequest, origin: string, clientAttemptId: LlmTextRetryProof['clientAttemptId'],
): Promise<LlmTextRetryProof | undefined> {
  if ((response.status !== 429 && response.status !== 503)
    || response.headers.get('X-Yunshu-Text-Result') !== 'rejected-before-dispatch'
    || response.headers.has('X-New-Api-Task-Id')
    || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return undefined
  const requestId = response.headers.get('X-Oneapi-Request-Id')
  if (requestId === null || !/^[A-Za-z\d_.-]{1,64}$/u.test(requestId)) return undefined
  const raw = await errorJson(response), proof = raw?.text_retry
  if (raw === undefined || Object.keys(raw).length !== 2 || !('error' in raw)
    || proof === null || typeof proof !== 'object' || Array.isArray(proof)) return undefined
  const value = proof as Record<string, unknown>
  const reason = response.status === 429 ? 'rate_limited' : 'system_overloaded'
  if (Object.keys(value).length !== 7 || value.schema_version !== 1 || value.client_attempt_id !== clientAttemptId
    || value.request_id !== requestId || value.submission_state !== 'not_submitted' || value.upstream_submitted !== false
    || value.billing_reserved !== false || value.reason !== reason) return undefined
  return Object.freeze({ schemaVersion: 1, clientAttemptId, model: request.model, requestId: ProviderRequestId(requestId), origin,
    managedScope: request.managedScope, submissionState: 'not_submitted', upstreamSubmitted: false, billingReserved: false, reason })
}

/** Only an SDK JSON string with this prepared model can establish request identity. */
function matchesRequest(body: BodyInit | null | undefined, request: HarnessTextReselectionRequest): boolean {
  if (typeof body !== 'string' || request.model.length === 0 || request.model.length > 512
    || request.model !== request.model.trim() || /[\u0000-\u001f\u007f]/u.test(request.model)
    || request.managedScope.length === 0 || request.managedScope.length > 512
    || request.managedScope !== request.managedScope.trim() || /[\u0000-\u001f\u007f]/u.test(request.managedScope)) return false
  try {
    const value: unknown = JSON.parse(body)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      && 'model' in value && value.model === request.model
  } catch (_invalidSdkJson: unknown) {
    return false
  }
}

/** Only the configured gateway's reserved pre-billing receipt confirms a version rejection. */
async function modelConfigRejection(response: Response): Promise<ReturnType<typeof ProviderRequestId> | undefined> {
  if (response.status !== 400 || response.headers.get('X-Yunshu-Model-Config-Result') !== 'rejected-before-billing'
    || response.headers.has('X-New-Api-Task-Id')
    || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return undefined
  const requestId = response.headers.get('X-Oneapi-Request-Id')
  if (requestId === null || !/^[A-Za-z\d_.-]{1,64}$/u.test(requestId)) return undefined
  const raw = await errorJson(response), error = raw?.error
  if (raw === undefined || Object.keys(raw).length !== 1 || error === null || typeof error !== 'object' || Array.isArray(error)) {
    return undefined
  }
  const value = error as Record<string, unknown>
  if (Object.keys(value).length !== 4 || value.code !== 'model_config_changed' || value.type !== 'invalid_request_error'
    || value.param !== '' || typeof value.message !== 'string' || value.message.length === 0 || value.message.length > 1024) return undefined
  return ProviderRequestId(requestId)
}

/** Identify a display-only refusal without inferring submission or billing state. */
async function modelPriceRejected(response: Response): Promise<boolean> {
  if (response.status !== 400) return false
  const error = (await errorJson(response))?.error
  return error !== null && typeof error === 'object' && !Array.isArray(error)
    && 'code' in error && error.code === 'model_price_error'
    && 'type' in error && error.type === 'invalid_request_error'
}

/**
 * Read only a bounded rejected gateway envelope, before the SDK flattens its code.
 * @param response - Rejected response from the confined Harness endpoint.
 * @returns True only for the gateway's explicit user-funding code.
 */
export async function harnessBalanceRejected(response: Response): Promise<boolean> {
  if (response.status !== 403) return false
  const error = (await errorJson(response))?.error
  return error !== null && typeof error === 'object'
    && 'code' in error && error.code === 'insufficient_user_quota'
    && 'type' in error && error.type === 'new_api_error'
}

/**
 * Protect the deployed Harness prefix on its shared production authority.
 * Large versioned product chat JSON travels gzip-encoded when smaller. The
 * live account check runs after compression and before the only dispatch.
 * @param baseUrl - Configured model API root.
 * @param onResponse - Optional transport observer, including rejected HTTP responses.
 * @param reselection - Prepared managed route identity; absent prevents accepting reselection evidence.
 * @param authorizedConfig - Prepared metadata already approved by the live Host account owner; never provider-profile authority.
 * @param authorizeConfig - Rechecks that exact prepared metadata immediately before any network send.
 * @param configStatus - Separately identifies a trusted same-owner stale preparation after authorization fails.
 * @returns A prefix-validating, redirect-refusing fetch for Harness, or the provider's normal transport selection.
 * @throws LlmError when the Harness model root can address the adjacent production service.
 */
export function harnessFetch(
  baseUrl: string,
  onResponse?: (response: Response, proof?: LlmTextReselectionProof) => void | Promise<void>,
  reselection?: HarnessTextReselectionRequest,
  authorizedConfig?: HarnessModelConfigRequest,
  authorizeConfig?: () => Promise<boolean>,
  configStatus?: () => Promise<'current' | 'stale' | 'unavailable'>,
): typeof globalThis.fetch | undefined {
  let base: URL
  try { base = new URL(baseUrl) } catch (_invalidProviderUrl: unknown) {
    // Other providers retain the SDK's endpoint validation and transport behavior.
    return undefined
  }
  const production = base.hostname === '8.133.202.230'
  if (!production && authorizedConfig === undefined) return undefined
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(base.hostname)
  if (production && (base.origin !== 'https://8.133.202.230' || base.pathname.replace(/\/+$/u, '') !== '/harness/v1')
    || !production && (authorizedConfig?.baseURL !== baseUrl || base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback))
    || base.username !== '' || base.password !== '' || baseUrl.includes('@') || baseUrl.includes('?') || baseUrl.includes('#')) {
    throw new LlmError('Harness model endpoint must be https://8.133.202.230/harness/v1', 'INVALID_CONFIG')
  }
  if (authorizedConfig !== undefined && authorizedConfig.baseURL !== baseUrl) {
    throw new LlmError('The authorized model configuration belongs to another endpoint', 'MODEL_CONFIG_CHANGED')
  }
  const prefix = base.pathname.replace(/\/+$/u, '') + '/'
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== base.origin || !url.pathname.startsWith(prefix)
      || url.username !== '' || url.password !== '' || url.hash !== '' || /%(?:2f|5c|25)/iu.test(url.pathname)) {
      throw new LlmError('Harness model request escaped its configured API prefix', 'INVALID_REQUEST')
    }
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const chatPost = method.toUpperCase() === 'POST' && url.pathname === prefix + 'chat/completions'
    const canProve = chatPost && url.search === '' && reselection !== undefined && matchesRequest(init?.body, reselection)
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    // Single-attempt server dispatch does not depend on SDK body representation.
    headers.delete('X-Yunshu-Text-Reselection')
    headers.delete('X-Yunshu-Model-Config-Version')
    headers.delete('X-Yunshu-Text-Retry')
    headers.delete('X-Yunshu-Text-Attempt-Id')
    if (chatPost) headers.set('X-Yunshu-Text-Reselection', '1')
    if (authorizedConfig !== undefined) {
      const sameIdentity = canProve && reselection.model === authorizedConfig.model
        && reselection.managedScope === authorizedConfig.scope
      if (!chatPost || url.search !== '' || !sameIdentity && !matchesRequest(init?.body, {
        model: authorizedConfig.model, managedScope: authorizedConfig.scope,
      })) throw new LlmError('The SDK request does not match the authorized model configuration', 'INVALID_REQUEST')

      // The experimental worker shim exposes a gzip stub but no gzip level constants.
      if (production && sameIdentity && typeof init?.body === 'string' && !headers.has('content-encoding')
        && headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
        && Object.hasOwn(constants, 'Z_BEST_SPEED')) {
        const bytes = Buffer.byteLength(init.body)
        if (bytes > 64 * 1024) {
          init.signal?.throwIfAborted()
          const encoded = await compress(init.body, { level: constants.Z_BEST_SPEED })
          init.signal?.throwIfAborted()
          if (encoded.byteLength < bytes) {
            init = { ...init, body: encoded }
            headers.set('Content-Encoding', 'gzip')
            headers.set('Content-Length', String(encoded.byteLength))
          }
        }
      }
      const authorized = await authorizeConfig?.()
      if (authorized !== true) {
        if (authorized === false && await configStatus?.() === 'stale') {
          throw new LlmError('模型准备后配置已变化，本次尚未发送；需要按新配置重新准备。', 'MODEL_PREPARATION_CHANGED', {
            modelPreparationChange: { schemaVersion: 1, model: authorizedConfig.model, origin: base.origin,
              managedScope: authorizedConfig.scope, modelConfigVersion: authorizedConfig.modelConfigVersion,
              submissionState: 'not_submitted', upstreamSubmitted: false, billingReserved: false, reason: 'prepared_config_changed' },
          })
        }
        throw new LlmError('模型配置或登录状态已变化，本次尚未发送；请刷新目录后明确重试。', 'MODEL_CONFIG_CHANGED')
      }
      init?.signal?.throwIfAborted()
      headers.set('X-Yunshu-Model-Config-Version', authorizedConfig.modelConfigVersion)
    }
    const retryAttempt = canProve && authorizedConfig !== undefined ? LlmAttemptId(randomUUID()) : undefined
    if (retryAttempt !== undefined) {
      headers.set('X-Yunshu-Text-Retry', '1')
      headers.set('X-Yunshu-Text-Attempt-Id', retryAttempt)
    }
    const response = await globalThis.fetch(input, { ...init, headers, redirect: 'error' })
    const rejectedConfig = authorizedConfig === undefined ? undefined : await modelConfigRejection(response)
    const rejectedPrice = rejectedConfig === undefined && await modelPriceRejected(response)
    const proof = rejectedConfig === undefined && !rejectedPrice && canProve
      ? await textReselectionProof(response, reselection, base.origin) : undefined
    const retry = rejectedConfig === undefined && !rejectedPrice && retryAttempt !== undefined && canProve
      ? await textRetryProof(response, reselection, base.origin, retryAttempt) : undefined
    await onResponse?.(response, proof)
    if (retry !== undefined) {
      void response.body?.cancel().catch(() => {})
      throw new LlmError('The request was temporarily refused before dispatch.', 'REQUEST_NOT_SUBMITTED', {
        status: response.status, requestId: retry.requestId, textRetry: retry,
      })
    }
    if (rejectedConfig !== undefined) {
      void response.body?.cancel().catch(() => {})
      throw new LlmError('模型配置已更新，本次请求已在计费前拒绝；需要刷新模型配置后继续。',
        'MODEL_CONFIG_CHANGED', { status: 400, requestId: rejectedConfig,
          ...authorizedConfig === undefined ? {} : { modelConfigChange: {
            schemaVersion: 1, model: authorizedConfig.model, requestId: rejectedConfig, origin: base.origin,
            managedScope: authorizedConfig.scope, modelConfigVersion: authorizedConfig.modelConfigVersion,
            submissionState: 'not_submitted', upstreamSubmitted: false, billingReserved: false, reason: 'model_config_changed',
          } } })
    }
    if (rejectedPrice) {
      void response.body?.cancel().catch(() => {})
      throw new LlmError('The current model price is temporarily unavailable. Contact an administrator.', 'MODEL_PRICE_UNAVAILABLE', { status: 400 })
    }
    if (authorizedConfig !== undefined && response.ok
      && response.headers.get('X-Yunshu-Model-Config-Version') !== authorizedConfig.modelConfigVersion) {
      void response.body?.cancel().catch(() => {})
      throw new LlmError('模型配置版本确认暂不可用，原请求可能已受理；请核对已有记录，不要重复提交。',
        'MODEL_CONFIG_CONFIRMATION_UNAVAILABLE', { status: response.status })
    }
    return response
  }
}
