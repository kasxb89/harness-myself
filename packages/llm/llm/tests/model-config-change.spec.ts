import { describe, expect, it } from 'vitest'
import { normalizeLlmFailure } from '../src/adapter-failure.ts'
import { LlmError } from '../src/index.ts'
import { ProviderRequestId } from '../src/brand.ts'

function proof() {
  return { schemaVersion: 1 as const, model: 'yunshu-flash', requestId: ProviderRequestId('config-rejected-1'),
    origin: 'https://8.133.202.230', managedScope: 'same-account', modelConfigVersion: 'a'.repeat(64),
    submissionState: 'not_submitted' as const, upstreamSubmitted: false as const, billingReserved: false as const,
    reason: 'model_config_changed' as const }
}

describe('model configuration rejection evidence', () => {
  it('detaches the exact rejected version and preserves evidence across a foreign adapter boundary', () => {
    const original = proof()
    const error = new LlmError('Configuration changed before billing', 'MODEL_CONFIG_CHANGED', {
      status: 400, requestId: original.requestId, modelConfigChange: original,
    })
    original.model = 'changed-after-construction'
    const normalized = normalizeLlmFailure(Object.assign(new Error(error.message), { code: error.code, failure: error.failure }))
    expect(normalized.modelConfigChange).toEqual(proof())
    expect(normalized.modelConfigChange).not.toBe(error.failure.modelConfigChange)
    expect(Object.isFrozen(normalized.modelConfigChange)).toBe(true)
    expect(normalized).not.toHaveProperty('textReselection')
  })

  it.each([
    { status: 401 }, { status: 408 }, { status: 429 }, { status: 500 }, { code: 'SERVER' },
    { requestId: ProviderRequestId('another-request') },
    { modelConfigChange: { ...proof(), modelConfigVersion: 'A'.repeat(64) } },
    { modelConfigChange: { ...proof(), modelConfigVersion: 'a'.repeat(63) } },
    { modelConfigChange: { ...proof(), upstreamSubmitted: true } },
    { modelConfigChange: { ...proof(), billingReserved: true } },
    { modelConfigChange: { ...proof(), schemaVersion: 2 } },
    { modelConfigChange: { ...proof(), reason: 'model_unavailable' } },
    { modelConfigChange: { ...proof(), origin: 'https://8.133.202.230/harness' } },
    { modelConfigChange: { ...proof(), origin: 'http://ordinary-provider.invalid' } },
    { modelConfigChange: { ...proof(), managedScope: '' } },
    { modelConfigChange: { ...proof(), unexpected: 'not authority' } },
  ])('does not retain inconsistent recovery authority: %j', (change) => {
    const failure = { message: 'Configuration changed', code: 'MODEL_CONFIG_CHANGED', status: 400,
      requestId: proof().requestId, modelConfigChange: proof(), ...change }
    expect(normalizeLlmFailure(Object.assign(new Error(failure.message), { code: failure.code, failure })))
      .not.toHaveProperty('modelConfigChange')
  })

  it('never invokes evidence accessors', () => {
    let reads = 0
    const evidence = Object.defineProperty(proof(), 'modelConfigVersion', { get() { reads++; return 'a'.repeat(64) } })
    const failure = { message: 'Configuration changed', code: 'MODEL_CONFIG_CHANGED', status: 400,
      requestId: proof().requestId, modelConfigChange: evidence }
    expect(normalizeLlmFailure(Object.assign(new Error(failure.message), { code: failure.code, failure })))
      .not.toHaveProperty('modelConfigChange')
    expect(reads).toBe(0)
  })

  it('allows an exact authorized loopback origin without changing other recovery proof syntax', () => {
    const evidence = { ...proof(), origin: 'http://127.0.0.1:43117' }
    expect(new LlmError('Configuration changed', 'MODEL_CONFIG_CHANGED', { status: 400,
      requestId: evidence.requestId, modelConfigChange: evidence }).failure.modelConfigChange).toEqual(evidence)
  })

  it('refuses constructing evidence for an unconfirmed or nonmatching failure', () => {
    expect(() => new LlmError('Unknown outcome', 'MODEL_CONFIG_CONFIRMATION_UNAVAILABLE', {
      status: 200, requestId: proof().requestId, modelConfigChange: proof(),
    })).toThrow(/modelConfigChange/u)
    expect(() => new LlmError('Changed account', 'MODEL_CONFIG_CHANGED', { modelConfigChange: proof() }))
      .toThrow(/modelConfigChange/u)
  })
})
