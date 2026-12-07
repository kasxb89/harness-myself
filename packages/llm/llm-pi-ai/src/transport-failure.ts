/** Preserve observed transport facts before the provider SDK reduces errors to strings. */
import { LlmError } from '@deepseek-ai/dsh-llm'

const timeoutCodes = new Set(['ETIMEDOUT', 'ERR_SOCKET_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])
const dnsCodes = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL'])
const tlsCodes = new Set(['ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL_CERTIFICATE_VERIFY_FAILED', 'ERR_SSL_WRONG_VERSION_NUMBER',
  'ERR_TLS_CERT_SIGNATURE_ALGORITHM_UNSUPPORTED', 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION'])
const connectionCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENETDOWN', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE', 'UND_ERR_SOCKET', 'UND_ERR_DESTROYED', 'UND_ERR_CLOSED'])

function own(value: object, name: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, name)
  return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined
}

/**
 * Classify bounded typed transport facts without reading exception messages or private request values.
 * @param error - Exception from fetch or its response byte stream.
 * @returns A safe typed failure, or absence when the exception does not establish a transport category.
 */
export function providerTransportFailure(error: unknown): LlmError | undefined {
  if (error instanceof LlmError) return undefined
  const seen = new Set<unknown>()
  let current = error
  try {
    for (let depth = 0; depth < 5 && current !== null && typeof current === 'object' && !seen.has(current); depth++) {
      seen.add(current)
      const status = own(current, 'status')
      if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) return undefined
      const code = own(current, 'code'), declaredName = own(current, 'name')
      const name = declaredName ?? (current instanceof DOMException ? current.name : undefined)
      if (name === 'TimeoutError' || typeof code === 'string' && timeoutCodes.has(code)) {
        return new LlmError('The model connection timed out; submission status is unconfirmed.', 'TIMEOUT', { cause: error })
      }
      if (typeof code === 'string' && dnsCodes.has(code)) {
        return new LlmError('The model service name could not be resolved; check the network and DNS settings.', 'NETWORK_DNS', { cause: error })
      }
      if (typeof code === 'string' && tlsCodes.has(code)) {
        return new LlmError('The secure connection to the model service could not be verified.', 'NETWORK_TLS', { cause: error })
      }
      if (name === 'NetworkError' || typeof code === 'string' && connectionCodes.has(code)) {
        return new LlmError('The model connection was interrupted; submission status is unconfirmed.', 'TRANSPORT', { cause: error })
      }
      current = own(current, 'cause')
    }
  } catch (_unreadableTransportFacts: unknown) {
    return undefined
  }
  return undefined
}

/**
 * Retain an observed HTTP rejection when SDK text cannot establish a more specific failure.
 * @param status - Status received from the provider response.
 * @param cause - Original exception when reading the rejected response failed.
 * @returns Status-based failure, or absence for a successful response.
 */
export function providerHttpFailure(status: number, cause?: unknown): LlmError | undefined {
  if (status >= 400) {
    const code = status === 401 || status === 403 ? 'AUTH' : status === 429 ? 'RATE_LIMIT'
      : status === 408 || status === 504 ? 'HTTP_REQUEST_TIMEOUT' : status >= 500 ? 'SERVER'
        : status === 400 || status === 413 || status === 422 ? 'INVALID_REQUEST' : 'HTTP_ERROR'
    return new LlmError('The model service returned an HTTP error.', code, { status, cause })
  }
  return undefined
}

/**
 * Observe typed response-reader errors while keeping status, headers and byte order unchanged.
 * @param response - Original provider response after endpoint-specific receipt checks.
 * @param failed - Request-local owner that retains safe failure facts before SDK flattening.
 * @returns A response forwarding the original bytes and cancellation, or the original bodyless response.
 */
export function observeTransportResponse(response: Response, failed: (failure: LlmError) => void): Response {
  if (response.body === null || response.status === 0) return response
  const reader = response.body.getReader()
  let released = false
  const release = (): void => { if (!released) { released = true; reader.releaseLock() } }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read()
        if (next.done) { release(); controller.close() } else controller.enqueue(next.value)
      } catch (error: unknown) {
        const failure = providerHttpFailure(response.status, error) ?? providerTransportFailure(error)
        if (failure !== undefined) failed(failure)
        release()
        controller.error(error)
      }
    },
    async cancel(reason: unknown) { try { await reader.cancel(reason) } finally { release() } },
  })
  const observed = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
  Object.defineProperties(observed, {
    url: { value: response.url }, redirected: { value: response.redirected }, type: { value: response.type },
  })
  return observed
}
