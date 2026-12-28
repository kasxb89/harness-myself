/** Display-only validation of independent original-task financial facts. */
const FIELDS = ['schema_version', 'task_id', 'model', 'media_kind', 'state', 'resolution', 'refund_confirmed',
  'refunded_at', 'funding_sources', 'provider_status_at_refund', 'automatic_retry', 'original_operation_closed']

/**
 * Validate an original-task return without deriving submission or retry permission.
 * @param value - Host-projected optional financial fact.
 * @param taskId - Original platform task from the same tool result.
 * @param model - Original model from that result.
 * @param kind - Media kind owned by this tool.
 * @returns Whether this exact display fact is complete and consistently bound.
 */
export function hasMediaFinancialResolution(value: unknown, taskId: string, model: string, kind: string): boolean {
  if (!['image', 'video', 'audio'].includes(kind) || taskId === '' || model === '') return false
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const source = value as Record<string, unknown>
  return Object.keys(source).length === FIELDS.length && Object.keys(source).every(key => FIELDS.includes(key))
    && source.schema_version === 1 && source.task_id === taskId && source.model === model && source.media_kind === kind
    && source.state === 'refunded' && source.resolution === 'platform_undelivered_refunded' && source.refund_confirmed === true
    && source.provider_status_at_refund === 'UNKNOWN' && source.automatic_retry === false && source.original_operation_closed === true
    && typeof source.refunded_at === 'number' && Number.isSafeInteger(source.refunded_at) && source.refunded_at > 0
    && Array.isArray(source.funding_sources) && source.funding_sources.every(item => item === 'paid' || item === 'gift')
    && ['paid', 'gift', 'paid,gift'].includes(source.funding_sources.join(','))
}
