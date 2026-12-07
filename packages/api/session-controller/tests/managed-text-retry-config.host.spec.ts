import { describe, expect, it } from 'vitest'
import SessionController from '../src/index.ts'

describe('managed text retry deployment policy', () => {
  it('keeps transient recovery continuous by default with one-second initial and ten-second maximum backoff', () => {
    expect(SessionController.Config({}).managedTextRetry).toEqual({
      initialDelayMs: 1000, maxDelayMs: 10000,
    })
  })

  it('retains an explicit finite step limit', () => {
    expect(SessionController.Config({ managedTextRetry: { maxRetries: 5 } }).managedTextRetry).toEqual({
      maxRetries: 5, initialDelayMs: 1000, maxDelayMs: 10000,
    })
  })

  it('can disable automatic transport recovery without removing receipt-based recovery', () => {
    expect(SessionController.Config({ managedTextRetry: { maxRetries: 0 } }).managedTextRetry).toEqual({
      maxRetries: 0, initialDelayMs: 1000, maxDelayMs: 10000,
    })
  })

  it.each([
    { maxRetries: -1 }, { maxRetries: 1.5 }, { maxRetries: Number.POSITIVE_INFINITY },
    { initialDelayMs: 0 }, { maxDelayMs: 0 },
  ])('rejects invalid finite retry policy %j', (managedTextRetry) => {
    expect(() => SessionController.Config({ managedTextRetry })).toThrow()
  })
})
