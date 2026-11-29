/** Detached local preparation evidence, separate from a server's HTTP receipt. */
import type { LlmModelPreparationChangeProof } from './types.ts'

/**
 * Validate bounded local evidence without invoking provider-defined accessors.
 * @param value - Local failure evidence captured before the transport invokes fetch.
 * @returns Detached frozen facts, or no permission for local preparation recovery.
 * @internal
 */
export function modelPreparationChangeSnapshot(value: unknown): LlmModelPreparationChangeProof | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  try {
    if (Object.keys(value).length !== 9) return undefined
    const read = (key: string): unknown => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined
    }
    const clean = (input: unknown, maximum: number): input is string => typeof input === 'string'
      && input.length > 0 && input.length <= maximum && input.trim() === input && !/[\u0000-\u001f\u007f]/u.test(input)
    const model = read('model'), origin = read('origin'), managedScope = read('managedScope')
    const modelConfigVersion = read('modelConfigVersion')
    if (read('schemaVersion') !== 1 || read('submissionState') !== 'not_submitted' || read('upstreamSubmitted') !== false
      || read('billingReserved') !== false || read('reason') !== 'prepared_config_changed'
      || !clean(model, 1024) || !clean(origin, 2048) || !clean(managedScope, 512)
      || typeof modelConfigVersion !== 'string' || !/^[a-f0-9]{64}$/u.test(modelConfigVersion)) return undefined
    const url = new URL(origin)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.origin !== origin || url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return undefined
    return Object.freeze({ schemaVersion: 1, model, origin, managedScope, modelConfigVersion,
      submissionState: 'not_submitted', upstreamSubmitted: false, billingReserved: false, reason: 'prepared_config_changed' })
  } catch (_unreadablePreparationEvidence: unknown) {
    return undefined
  }
}
