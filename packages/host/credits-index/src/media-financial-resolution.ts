/** Original platform returns are independent of supplier submission and delivery facts. @module */
export interface MediaFinancialResolution {
  readonly schema_version: 1
  readonly task_id: string
  readonly model: string
  readonly media_kind: 'image' | 'video' | 'audio'
  readonly state: 'refunded'
  readonly resolution: 'platform_undelivered_refunded'
  readonly refund_confirmed: true
  readonly refunded_at: number
  readonly funding_sources: readonly ('paid' | 'gift')[]
  readonly provider_status_at_refund: 'UNKNOWN'
  readonly automatic_retry: false
  readonly original_operation_closed: true
}

/** Exact optional tool-output shape; generation and admission facts stay separate. */
export const MEDIA_FINANCIAL_RESOLUTION_OUTPUT_SCHEMA = { type: 'object', properties: {
  schema_version: { type: 'number', const: 1, required: true }, task_id: { type: 'string', required: true },
  model: { type: 'string', required: true }, media_kind: { type: 'string', enum: ['image', 'video', 'audio'], required: true },
  state: { type: 'string', const: 'refunded', required: true },
  resolution: { type: 'string', const: 'platform_undelivered_refunded', required: true },
  refund_confirmed: { type: 'boolean', const: true, required: true }, refunded_at: { type: 'number', required: true },
  funding_sources: { type: 'array', items: { type: 'string', enum: ['paid', 'gift'] }, required: true },
  provider_status_at_refund: { type: 'string', const: 'UNKNOWN', required: true },
  automatic_retry: { type: 'boolean', const: false, required: true },
  original_operation_closed: { type: 'boolean', const: true, required: true },
}, additionalProperties: false } as const

/** Independent JSON transport fields with mutable arrays, preserving the exact fact values. */
export type MediaFinancialResolutionDto = {
  -readonly [K in keyof MediaFinancialResolution]: K extends 'funding_sources' ? ('paid' | 'gift')[] : MediaFinancialResolution[K]
}

/**
 * Copy a validated immutable fact for a tool's mutable JSON transport arrays.
 * @param financial - Complete, already-bound original task financial fact.
 * @returns The same twelve fields with a separate funding-source array.
 */
export function mediaFinancialResolutionDto(financial: MediaFinancialResolution): MediaFinancialResolutionDto {
  return { ...financial, funding_sources: [...financial.funding_sources] }
}

const FIELDS = ['schema_version', 'task_id', 'model', 'media_kind', 'state', 'resolution', 'refund_confirmed',
  'refunded_at', 'funding_sources', 'provider_status_at_refund', 'automatic_retry', 'original_operation_closed']

/**
 * Read only a complete same-task platform return, without inferring supplier failure or non-submission.
 * @param value - Untrusted financial fields returned by an original-task GET.
 * @param taskId - Original task being queried.
 * @param model - Frozen public model identifier.
 * @param kind - Original media kind.
 * @returns The confirmed platform return, or undefined without changing the original task outcome.
 */
export function readMediaFinancialResolution(value: unknown, taskId: string, model: string, kind: 'image' | 'video' | 'audio'): MediaFinancialResolution | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const row = value as Record<string, unknown>
  if (Object.keys(row).length !== FIELDS.length || !Object.keys(row).every(key => FIELDS.includes(key))
    || row.schema_version !== 1 || row.task_id !== taskId || row.model !== model || row.media_kind !== kind
    || row.state !== 'refunded' || row.resolution !== 'platform_undelivered_refunded' || row.refund_confirmed !== true
    || row.provider_status_at_refund !== 'UNKNOWN' || row.automatic_retry !== false || row.original_operation_closed !== true
    || typeof row.refunded_at !== 'number' || !Number.isSafeInteger(row.refunded_at) || row.refunded_at <= 0
    || !Array.isArray(row.funding_sources) || !row.funding_sources.every(source => source === 'paid' || source === 'gift')
    || !['paid', 'gift', 'paid,gift'].includes(row.funding_sources.join(','))) return undefined
  return { schema_version: 1, task_id: taskId, model, media_kind: kind, state: 'refunded',
    resolution: 'platform_undelivered_refunded', refund_confirmed: true, refunded_at: row.refunded_at,
    funding_sources: row.funding_sources.map(source => source === 'paid' ? 'paid' : 'gift'),
    provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true }
}


/**
 * Bind the independent fact to a canonical task or the legacy TaskDto envelope.
 * @param value - Original same-origin task response, not vendor-native passthrough.
 * @param taskId - Retained public task id, independent of a numeric TaskDto database id.
 * @param model - Original frozen model.
 * @param kind - Original media kind.
 * @returns One consistent complete return, or undefined without changing submission proof parsing.
 */
export function readMediaTaskFinancialResolution(value: unknown, taskId: string, model: string,
  kind: 'image' | 'video' | 'audio'): MediaFinancialResolution | undefined {
  const object = (input: unknown): Record<string, unknown> | undefined => input !== null && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : undefined
  const row = object(value)
  if (row === undefined) return undefined
  const sources = [row, object(row.data)].filter((source): source is Record<string, unknown> =>
    source !== undefined && Object.hasOwn(source, 'financial_resolution'))
  let retained: MediaFinancialResolution | undefined
  for (const source of sources) {
    if (source.task_id !== taskId && !(source.task_id === undefined && source.id === taskId)
      || typeof source.id === 'string' && source.id !== taskId
      || source.model !== undefined && source.model !== model
      || source.media_kind !== undefined && source.media_kind !== kind) return undefined
    const financial = readMediaFinancialResolution(source.financial_resolution, taskId, model, kind)
    if (financial === undefined
      || retained !== undefined && JSON.stringify(retained) !== JSON.stringify(financial)) return undefined
    retained = financial
  }
  return retained
}
