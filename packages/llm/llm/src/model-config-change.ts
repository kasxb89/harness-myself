/** Detached prepared-version rejection evidence; HTTP authority remains adapter-owned. */
import { ProviderRequestId } from './brand.ts'
import type { LlmModelConfigChangeProof } from './types.ts'

/**
 * Read bounded own data fields without invoking provider-defined accessors.
 * @param value - Serialized evidence carried by a model configuration failure.
 * @returns Detached frozen evidence, or no permission for configuration recovery.
 * @internal
 */
export function modelConfigChangeSnapshot(value: unknown): LlmModelConfigChangeProof | undefined {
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
    const modelConfigVersion = read('modelConfigVersion')
    if (read('schemaVersion') !== 1 || read('submissionState') !== 'not_submitted' || read('upstreamSubmitted') !== false
      || read('billingReserved') !== false || read('reason') !== 'model_config_changed'
      || !clean(model, 1024) || !clean(requestId, 256) || !clean(origin, 2048) || !clean(managedScope, 512)
      || typeof modelConfigVersion !== 'string' || !/^[a-f0-9]{64}$/u.test(modelConfigVersion)) return undefined
    const url = new URL(origin)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.origin !== origin || url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return undefined
    return Object.freeze({ schemaVersion: 1, model, requestId: ProviderRequestId(requestId), origin, managedScope,
      modelConfigVersion, submissionState: 'not_submitted', upstreamSubmitted: false, billingReserved: false,
      reason: 'model_config_changed' })
  } catch (_unreadableModelConfigurationEvidence: unknown) {
    return undefined
  }
}
