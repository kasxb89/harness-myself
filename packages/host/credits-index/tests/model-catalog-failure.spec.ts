/** Directory failures retain observable causes instead of becoming a configuration mystery. */
import { describe, expect, it } from 'vitest'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { modelCatalogHttpError, modelCatalogReadError } from '../src/model-catalog-failure.ts'

describe('typed model directory failures', () => {
  it.each([[401, 'AUTH'], [403, 'AUTH'], [429, 'RATE_LIMIT'], [408, 'HTTP_REQUEST_TIMEOUT'],
    [504, 'HTTP_REQUEST_TIMEOUT'], [503, 'SERVER'], [422, 'MODEL_CATALOG_UNAVAILABLE']] as const)(
    'retains HTTP %s as %s without assigning a network cause', (status, code) => {
      expect(modelCatalogHttpError(status)).toMatchObject({ code, failure: { status } })
    },
  )
  it.each([['ENOTFOUND', 'NETWORK_DNS'], ['EAI_AGAIN', 'NETWORK_DNS'], ['CERT_HAS_EXPIRED', 'NETWORK_TLS'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'NETWORK_TLS'], ['ECONNRESET', 'TRANSPORT'], ['ETIMEDOUT', 'TIMEOUT']] as const)(
    'retains structured %s and excludes private exception text', (code, expected) => {
      const error = new TypeError('private-token-and-url', { cause: Object.assign(new Error('private'), { code }) })
      const failure = modelCatalogReadError(error)
      expect(failure.code).toBe(expected)
      expect(JSON.stringify(failure.failure)).not.toContain('private')
    },
  )
  it('separates invalid data, unassigned errors, cancellation and explicit deadline', () => {
    expect(modelCatalogReadError(new SyntaxError('private')).code).toBe('MODEL_CATALOG_INVALID')
    expect(modelCatalogReadError(new Error('private')).code).toBe('MODEL_CATALOG_UNAVAILABLE')
    expect(modelCatalogReadError(new DOMException('private', 'TimeoutError')).code).toBe('TIMEOUT')
    const owner = new AbortController()
    owner.abort(new Error('account changed'))
    expect(modelCatalogReadError(new Error('cancelled'), owner.signal).code).toBe('ABORTED')
    const known = new LlmError('safe', 'NETWORK_DNS')
    expect(modelCatalogReadError(known)).toBe(known)
  })
})
