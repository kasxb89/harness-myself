import { describe, expect, it } from 'vitest'
import { normalizeLlmFailure } from '../src/adapter-failure.ts'
import { LlmError } from '../src/index.ts'
import { LlmAttemptId, ProviderRequestId } from '../src/brand.ts'

function proof() {
  return { schemaVersion: 1 as const, model: 'yunshu-flash', requestId: ProviderRequestId('pre-dispatch-1'),
    clientAttemptId: LlmAttemptId('28d58fe6-340d-40d0-8bac-628ba19c36f2'), origin: 'https://8.133.202.230', managedScope: 'same-account',
    submissionState: 'not_submitted' as const, upstreamSubmitted: false as const, billingReserved: false as const,
    reason: 'system_overloaded' as const }
}

describe('pre-dispatch text retry evidence', () => {
  it('detaches the request-bound receipt across an adapter boundary', () => {
    const original = proof()
    const error = new LlmError('The request was refused before dispatch', 'REQUEST_NOT_SUBMITTED', {
      status: 503, requestId: original.requestId, textRetry: original,
    })
    original.model = 'changed-after-construction'
    const normalized = normalizeLlmFailure(Object.assign(new Error(error.message), { code: error.code, failure: error.failure }))
    expect(normalized).toHaveProperty('textRetry', proof())
    expect(Object.isFrozen(normalized.textRetry)).toBe(true)
    expect(normalized.textRetry).not.toBe(error.failure.textRetry)
  })

  it.each([
    { status: 400 }, { status: 429 }, { status: 500 }, { code: 'SERVER' },
    { requestId: ProviderRequestId('another-request') },
    { textRetry: { ...proof(), reason: 'rate_limited' } },
    { textRetry: { ...proof(), clientAttemptId: 'not-a-v4-uuid' } },
    { textRetry: { ...proof(), upstreamSubmitted: true } },
    { textRetry: { ...proof(), billingReserved: true } },
    { textRetry: { ...proof(), schemaVersion: 2 } },
    { textRetry: { ...proof(), origin: 'https://8.133.202.230/harness' } },
    { textRetry: { ...proof(), managedScope: '' } },
    { textRetry: { ...proof(), extra: false } },
  ])('drops inconsistent recovery evidence: %j', (change) => {
    const failure = { message: 'Refused', code: 'REQUEST_NOT_SUBMITTED', status: 503,
      requestId: proof().requestId, textRetry: proof(), ...change }
    expect(normalizeLlmFailure(Object.assign(new Error(failure.message), { code: failure.code, failure })))
      .not.toHaveProperty('textRetry')
  })

  it('rejects proof attached to a mismatching live failure', () => {
    const evidence = proof()
    expect(() => new LlmError('Unknown', 'SERVER', { status: 503, requestId: evidence.requestId, textRetry: evidence }))
      .toThrow(/textRetry/u)
    expect(() => new LlmError('Refused', 'REQUEST_NOT_SUBMITTED', { status: 429, requestId: evidence.requestId, textRetry: evidence }))
      .toThrow(/textRetry/u)
    expect(() => new LlmError('Refused', 'REQUEST_NOT_SUBMITTED', { status: 503, requestId: ProviderRequestId('different'), textRetry: evidence }))
      .toThrow(/textRetry/u)
  })

  it('never invokes recovery evidence accessors', () => {
    let reads = 0
    const evidence = Object.defineProperty(proof(), 'clientAttemptId', { get() { reads++; return proof().clientAttemptId } })
    const failure = { message: 'Refused', code: 'REQUEST_NOT_SUBMITTED', status: 503, requestId: proof().requestId, textRetry: evidence }
    expect(normalizeLlmFailure(Object.assign(new Error(failure.message), { code: failure.code, failure }))).not.toHaveProperty('textRetry')
    expect(reads).toBe(0)
  })
})
