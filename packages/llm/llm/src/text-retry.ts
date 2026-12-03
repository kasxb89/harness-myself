/** Detached pre-dispatch refusal; request transport owns nonce and origin checks. */
import { LlmAttemptId, ProviderRequestId } from './brand.ts'
import type { LlmTextRetryProof } from './types.ts'

/**
 * Read own data fields without invoking foreign error accessors.
 * @param value - Serialized evidence supplied by the confined adapter.
 * @returns A detached refusal, or no retry evidence.
 * @internal
 */
export function textRetrySnapshot(value: unknown): LlmTextRetryProof | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  try {
    if (Object.keys(value).length !== 10) return undefined
    const read = (key: string): unknown => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined
    }
    const clean = (input: unknown, maximum: number): input is string => typeof input === 'string'
      && input.length > 0 && input.length <= maximum && input.trim() === input && !/[\u0000-\u001f\u007f]/u.test(input)
    const model = read('model'), requestId = read('requestId'), origin = read('origin'), managedScope = read('managedScope')
    const attempt = read('clientAttemptId'), reason = read('reason')
    if (read('schemaVersion') !== 1 || read('submissionState') !== 'not_submitted'
      || read('upstreamSubmitted') !== false || read('billingReserved') !== false
      || reason !== 'rate_limited' && reason !== 'system_overloaded'
      || !clean(model, 1024) || !clean(requestId, 64) || !clean(origin, 2048) || !clean(managedScope, 512)
      || typeof attempt !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u.test(attempt)) return undefined
    const url = new URL(origin)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.origin !== origin || url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return undefined
    return Object.freeze({ schemaVersion: 1, model, requestId: ProviderRequestId(requestId), clientAttemptId: LlmAttemptId(attempt),
      origin, managedScope, submissionState: 'not_submitted', upstreamSubmitted: false, billingReserved: false, reason })
  } catch (_unreadablePreDispatchEvidence: unknown) {
    return undefined
  }
}
