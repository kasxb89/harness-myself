import { describe, expect, it } from 'vitest'
import { LlmError } from '../src/index.ts'
import { normalizeLlmFailure } from '../src/adapter-failure.ts'

function proof() {
  return { schemaVersion: 1 as const, model: 'yunshu-flash', origin: 'https://8.133.202.230',
    managedScope: 'same-owner-scope', modelConfigVersion: 'a'.repeat(64), submissionState: 'not_submitted' as const,
    upstreamSubmitted: false as const, billingReserved: false as const, reason: 'prepared_config_changed' as const }
}

describe('local prepared-model configuration evidence', () => {
  it('detaches local zero-I/O evidence without inventing HTTP status or a request receipt', () => {
    const original = proof()
    const error = new LlmError('Prepared model changed locally', 'MODEL_PREPARATION_CHANGED', { modelPreparationChange: original })
    original.model = 'changed-later'
    const normalized = normalizeLlmFailure(Object.assign(new Error(error.message), { code: error.code, failure: error.failure }))
    expect(normalized.modelPreparationChange).toEqual(proof())
    expect(normalized.modelPreparationChange).not.toBe(error.failure.modelPreparationChange)
    expect(Object.isFrozen(normalized.modelPreparationChange)).toBe(true)
    expect(normalized).not.toHaveProperty('status')
    expect(normalized).not.toHaveProperty('requestId')
    expect(normalized).not.toHaveProperty('modelConfigChange')
  })

  it.each([
    { code: 'MODEL_CONFIG_CHANGED' }, { status: 400 }, { requestId: 'fake-receipt' },
    { modelPreparationChange: { ...proof(), requestId: 'fake-receipt' } },
    { modelPreparationChange: { ...proof(), schemaVersion: 2 } },
    { modelPreparationChange: { ...proof(), modelConfigVersion: 'A'.repeat(64) } },
    { modelPreparationChange: { ...proof(), reason: 'model_config_changed' } },
    { modelPreparationChange: { ...proof(), upstreamSubmitted: true } },
    { modelPreparationChange: { ...proof(), billingReserved: true } },
    { modelPreparationChange: { ...proof(), origin: 'http://ordinary.invalid' } },
    { modelPreparationChange: { ...proof(), origin: 'https://8.133.202.230/harness' } },
    { modelPreparationChange: { ...proof(), managedScope: '' } },
  ])('drops inconsistent local recovery authority: %j', (change) => {
    const failure = { message: 'Prepared model changed', code: 'MODEL_PREPARATION_CHANGED',
      modelPreparationChange: proof(), ...change }
    expect(normalizeLlmFailure(Object.assign(new Error(failure.message), { code: failure.code, failure })))
      .not.toHaveProperty('modelPreparationChange')
  })

  it('does not invoke proof accessors or accept a proof with HTTP authority', () => {
    let reads = 0
    const evidence = Object.defineProperty(proof(), 'modelConfigVersion', { get() { reads++; return 'a'.repeat(64) } })
    expect(() => new LlmError('Changed', 'MODEL_PREPARATION_CHANGED', { modelPreparationChange: evidence })).toThrow(/modelPreparationChange/u)
    expect(reads).toBe(0)
    expect(() => new LlmError('Changed', 'MODEL_PREPARATION_CHANGED', { status: 400, modelPreparationChange: proof() }))
      .toThrow(/modelPreparationChange/u)
  })
})
