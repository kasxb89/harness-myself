/** Validated, account-authorized reads of retained chat creation projects. */
import { appPath } from '@deepseek-ai/dsh-client-ui-primitives/client'

import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type {
  CreativeAssetView, CreativeCharacter, CreativeOutput, CreativeProjectView, CreativeProjectsPayload,
  CreativeShotView, CreativeStatus, CreativeTaskView, CreativePlanChange, CreativeSubmissionReceipt,
} from '@deepseek-ai/dsh-credits-index/src/creative-types.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Read failures own no paid or mutating operation. */
export type CreativeReadResult =
  | { readonly ok: true; readonly payload: CreativeProjectsPayload }
  | { readonly ok: false; readonly code: 'signed-out' | 'unavailable' | 'invalid' }

/** One cancellable, explicitly Session-scoped project read. */
export type ReadCreativeProjects = (sessionId: SessionId, signal: AbortSignal) => Promise<CreativeReadResult>

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function text(value: unknown): value is string { return typeof value === 'string' }
function texts(value: unknown): value is string[] { return Array.isArray(value) && value.every(text) }
function status(value: unknown): value is CreativeStatus {
  return typeof value === 'string' && ['planned', 'running', 'saving', 'editing', 'completed', 'failed',
    'cancelled', 'interrupted', 'unknown'].includes(value)
}
function media(value: unknown, sessionId: SessionId, projectId: string, outputId: string): value is string {
  if (typeof value !== 'string' || !value.startsWith('/credits/api/creative/media?')) return false
  try {
    const parsed = new URL(value, 'https://creative.invalid')
    const query = parsed.searchParams
    const frame = query.get('frame')
    return parsed.origin === 'https://creative.invalid' && parsed.pathname === '/credits/api/creative/media'
      && parsed.hash === '' && parsed.username === '' && parsed.password === ''
      && query.getAll('session_id').length === 1 && query.get('session_id') === sessionId
      && query.getAll('project_id').length === 1 && query.get('project_id') === projectId
      && query.getAll('output_id').length === 1 && query.get('output_id') === outputId
      && query.getAll('frame').length <= 1 && (frame === null || /^(?:0|[1-9]\d*)$/u.test(frame))
  } catch (_invalidUrl) { return false }
}
function output(value: unknown, sessionId: SessionId, projectId: string): value is CreativeOutput {
  if (!record(value) || !text(value.id)) return false
  const id = value.id
  return text(value.name) && text(value.kind) && ['image', 'video', 'audio'].includes(value.kind)
    && media(value.url, sessionId, projectId, id)
    && (value.posterUrl === undefined || media(value.posterUrl, sessionId, projectId, id))
    && (value.previewUnavailable === undefined || typeof value.previewUnavailable === 'boolean')
    && (value.frames === undefined || Array.isArray(value.frames) && value.frames.every(frame => record(frame)
      && media(frame.url, sessionId, projectId, id)
      && typeof frame.timeSeconds === 'number' && Number.isFinite(frame.timeSeconds) && frame.timeSeconds >= 0))
}
function character(value: unknown): value is CreativeCharacter {
  return record(value) && ['id', 'name', 'appearance', 'clothing', 'personality', 'voice'].every(key => text(value[key]))
    && texts(value.referenceAssetIds)
}
function reference(value: unknown, sessionId: SessionId, projectId: string, assetId: unknown): boolean {
  if (typeof value !== 'string' || !value.startsWith('/credits/api/creative/reference?')) return false
  try {
    const parsed = new URL(value, 'https://creative.invalid')
    return parsed.origin === 'https://creative.invalid' && parsed.pathname === '/credits/api/creative/reference'
      && parsed.hash === '' && parsed.searchParams.getAll('session_id').length === 1
      && parsed.searchParams.get('session_id') === sessionId && parsed.searchParams.getAll('project_id').length === 1
      && parsed.searchParams.get('project_id') === projectId && parsed.searchParams.getAll('asset_id').length === 1
      && parsed.searchParams.get('asset_id') === assetId
  } catch (_invalidReference) { return false }
}
function asset(value: unknown, sessionId: SessionId, projectId: string): value is CreativeAssetView {
  return record(value) && ['id', 'name', 'role', 'description', 'sourcePathOrAssetId'].every(key => text(value[key]))
    && text(value.kind) && ['image', 'video', 'audio', 'document', 'other'].includes(value.kind)
    && (value.status === undefined || status(value.status))
    && (value.referenceUrl === undefined || reference(value.referenceUrl, sessionId, projectId, value.id))
    && (value.outputs === undefined || Array.isArray(value.outputs) && value.outputs.every(item => output(item, sessionId, projectId)))
}
function shot(value: unknown, sessionId: SessionId, projectId: string): value is CreativeShotView {
  return record(value) && ['id', 'title', 'camera', 'scene', 'action', 'prompt', 'dialogue', 'subtitles'].every(key => text(value[key]))
    && typeof value.order === 'number' && Number.isSafeInteger(value.order) && value.order >= 0
    && (value.durationSeconds === undefined || typeof value.durationSeconds === 'number'
      && Number.isFinite(value.durationSeconds) && value.durationSeconds > 0)
    && (value.actualDurationSeconds === undefined || typeof value.actualDurationSeconds === 'number'
      && Number.isFinite(value.actualDurationSeconds) && value.actualDurationSeconds > 0)
    && texts(value.characterIds) && texts(value.assetIds) && status(value.status)
    && Array.isArray(value.outputs) && value.outputs.every(item => output(item, sessionId, projectId))
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function receiptId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value)
    && !/^(?:sk-|nap_)/iu.test(value)
}
function imageServerReceiptId(value: unknown): value is string {
  return typeof value === 'string' && /^task_[A-Za-z0-9][A-Za-z0-9._:-]{0,250}$/u.test(value)
}
function submissionReceipt(value: unknown, sessionId: SessionId, allowImageServer = false): value is CreativeSubmissionReceipt {
  return record(value) && typeof value.route === 'string' && value.route.length <= 512
    && /^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/u.test(value.route)
    && !value.route.split('/').some(part => part === '.' || part === '..')
    && typeof value.model === 'string' && value.model.length > 0 && value.model.length <= 256
    && value.model.trim() === value.model && !/[\u0000-\u001f\u007f]/u.test(value.model)
    && typeof value.backendFingerprint === 'string' && /^[a-f0-9]{64}$/u.test(value.backendFingerprint)
    && typeof value.phase === 'string' && ['submitting', 'accepted', 'completed'].includes(value.phase)
    && (value.taskId === undefined || receiptId(value.taskId))
    && (value.serverTaskId === undefined || allowImageServer && imageServerReceiptId(value.serverTaskId))
    && (value.requestId === undefined || receiptId(value.requestId))
    && (value.phase !== 'accepted' || receiptId(value.taskId) || allowImageServer && imageServerReceiptId(value.serverTaskId))
    && (value.origin === undefined || record(value.origin) && value.origin.sessionId === sessionId
      && count(value.origin.turn)
      && (value.origin.eventSeq === undefined || count(value.origin.eventSeq))
      && (value.origin.toolCallId === undefined || typeof value.origin.toolCallId === 'string' && value.origin.toolCallId !== ''))
}

type FinancialResolution = NonNullable<CreativeTaskView['financial_resolution']>
const FINANCIAL_FIELDS = ['schema_version', 'task_id', 'model', 'media_kind', 'state', 'resolution', 'refund_confirmed',
  'refunded_at', 'funding_sources', 'provider_status_at_refund', 'automatic_retry', 'original_operation_closed']

function financialResolution(value: unknown, taskId: string, model: string, kind: 'image' | 'video'): FinancialResolution | undefined {
  if (!record(value) || Object.keys(value).length !== FINANCIAL_FIELDS.length
    || !Object.keys(value).every(key => FINANCIAL_FIELDS.includes(key))
    || value.schema_version !== 1 || value.task_id !== taskId || value.model !== model || value.media_kind !== kind
    || value.state !== 'refunded' || value.resolution !== 'platform_undelivered_refunded' || value.refund_confirmed !== true
    || value.provider_status_at_refund !== 'UNKNOWN' || value.automatic_retry !== false || value.original_operation_closed !== true
    || typeof value.refunded_at !== 'number' || !Number.isSafeInteger(value.refunded_at) || value.refunded_at <= 0
    || !Array.isArray(value.funding_sources) || !value.funding_sources.every(source => source === 'paid' || source === 'gift')
    || !['paid', 'gift', 'paid,gift'].includes(value.funding_sources.join(','))) return undefined
  return { schema_version: 1, task_id: taskId, model, media_kind: kind, state: 'refunded',
    resolution: 'platform_undelivered_refunded', refund_confirmed: true, refunded_at: value.refunded_at,
    funding_sources: value.funding_sources.map(source => source === 'paid' ? 'paid' : 'gift'),
    provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true }
}

function originalTaskIds(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 256 || !value.every(receiptId)
    || new Set(value).size !== value.length) return undefined
  return [...value]
}

/**
 * Read displayable returns without changing generation status or granting any task action.
 * @param value - Original sidebar operation and its independently retained task identities.
 * @param projectKind - Owning project kind; an image receipt still identifies its own image task inside a video project.
 * @returns Complete same-task financial facts, or an empty list when optional fields are absent or malformed.
 */
export function creativeTaskFinancialResolutions(value: CreativeTaskView, projectKind: CreativeProjectView['kind']): readonly FinancialResolution[] {
  if (value.financial_resolution !== undefined && value.financial_resolutions !== undefined) return []
  if (value.videoProjectId !== undefined) {
    const ids = originalTaskIds(value.task_ids), model = value.model
    const sources = value.financial_resolutions
    if (projectKind !== 'video' || value.videoProjectId.trim() === '' || typeof model !== 'string' || model === ''
      || ids === undefined || !Array.isArray(sources) || sources.length === 0 || sources.length > ids.length) return []
    const result: FinancialResolution[] = [], retained = new Set<string>()
    for (const source of sources) {
      if (!record(source) || !receiptId(source.task_id) || !ids.includes(source.task_id) || retained.has(source.task_id)) return []
      const financial = financialResolution(source, source.task_id, model, 'video')
      if (financial === undefined) return []
      retained.add(financial.task_id); result.push(financial)
    }
    return result
  }
  if (value.financial_resolutions !== undefined || value.imageReceipt !== undefined && value.videoReceipt !== undefined) return []
  if (value.videoReceipt !== undefined && projectKind !== 'video') return []
  const receipt = value.imageReceipt ?? value.videoReceipt
  const id = value.imageReceipt?.serverTaskId ?? receipt?.taskId
  if (receipt === undefined || id === undefined || !receiptId(id)
    || value.model !== undefined && value.model !== receipt.model) return []
  const financial = financialResolution(value.financial_resolution, id, receipt.model, value.imageReceipt === undefined ? 'video' : 'image')
  if (financial === undefined) return []
  return [financial]
}

function financialProjects(projects: readonly CreativeProjectView[]): CreativeProjectView[] {
  return projects.map(project => ({ ...project, tasks: project.tasks.map((task) => {
    const { financial_resolution: _single, financial_resolutions: _multiple, task_ids: _ids, ...retained } = task
    const facts = creativeTaskFinancialResolutions(task, project.kind)
    const ids = task.videoProjectId === undefined ? undefined : originalTaskIds(task.task_ids)
    const result = { ...retained, ...ids === undefined ? {} : { task_ids: ids } }
    if (facts.length === 0) return result
    if (task.videoProjectId === undefined) {
      const single = facts[0]
      return single === undefined ? result : { ...result, financial_resolution: single }
    }
    return { ...result, financial_resolutions: facts }
  }) }))
}

function task(value: unknown, sessionId: SessionId, projectId: string): value is CreativeTaskView {
  if (!record(value)) return false
  const receipt = value.imageReceipt ?? value.videoReceipt
  return text(value.id) && status(value.status) && texts(value.shotIds)
    && (value.source === undefined || value.source === 'chat' || value.source === 'ai-creation')
    && count(value.completedShots) && count(value.totalShots) && value.completedShots <= value.totalShots
    && ['assetId', 'model', 'videoProjectId', 'errorCode'].every(key => value[key] === undefined || text(value[key]))
    && (value.imageReceipt === undefined || value.videoReceipt === undefined)
    && (value.imageReceipt === undefined || submissionReceipt(value.imageReceipt, sessionId, true))
    && (value.videoReceipt === undefined || submissionReceipt(value.videoReceipt, sessionId))
    && (value.canQuery === undefined || typeof value.canQuery === 'boolean')
    && (value.recovery === undefined || value.recovery === 'image-result' && value.imageReceipt !== undefined
      && value.videoReceipt === undefined && record(receipt) && receipt.taskId === undefined)
    && (value.canQuery !== true || record(receipt) && (receiptId(receipt.taskId)
      || value.imageReceipt !== undefined && imageServerReceiptId(receipt.serverTaskId) || value.recovery === 'image-result'))
    && Array.isArray(value.outputs) && value.outputs.every(item => output(item, sessionId, projectId))
}
function project(value: unknown, sessionId: SessionId): value is CreativeProjectView {
  if (!record(value) || !text(value.id)) return false
  const id = value.id
  return ['title', 'brief', 'style', 'updatedAt', 'planRevision'].every(key => text(value[key]))
    && value.sessionId === sessionId && count(value.completedShots) && count(value.totalShots)
    && value.completedShots <= value.totalShots
    && Array.isArray(value.tasks) && value.tasks.every(item => task(item, sessionId, id))
    && (value.kind === 'image' || value.kind === 'video') && status(value.status)
    && Array.isArray(value.characters) && value.characters.every(character)
    && Array.isArray(value.assets) && value.assets.every(item => asset(item, sessionId, id))
    && Array.isArray(value.shots) && value.shots.every(item => shot(item, sessionId, id))
    && Array.isArray(value.outputs) && value.outputs.every(item => output(item, sessionId, id))
    && (value.errorCode === undefined || text(value.errorCode))
}

/**
 * Read retained plans and real files; reject malformed data and arbitrary media destinations.
 * @param sessionId - Conversation whose explicitly registered projects are requested.
 * @param signal - Owner cancellation for hiding, switching, logout or disposal.
 * @returns A validated account-owned listing or a localizable read failure.
 */
export const readCreativeProjects: ReadCreativeProjects = async (sessionId, signal) => {
  try {
    const response = await fetch(appPath(`/credits/api/creative/projects?${new URLSearchParams({ session_id: sessionId })}`), {
      signal, credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
    })
    if (response.status === 401) return { ok: false, code: 'signed-out' }
    const value: unknown = await response.json()
    if (!response.ok) return { ok: false, code: 'unavailable' }
    if (!record(value) || value.ok !== true || !record(value.payload) || !text(value.payload.accountId)
      || !Array.isArray(value.payload.projects) || !value.payload.projects.every(item => project(item, sessionId))) {
      return { ok: false, code: 'invalid' }
    }
    return { ok: true, payload: { accountId: value.payload.accountId, projects: financialProjects(value.payload.projects) } }
  } catch (_readFailed) { return { ok: false, code: 'unavailable' } }
}

/** Free plan-edit outcome; ambiguous mutations must not be automatically retried. */
export type CreativeSaveResult = CreativeReadResult | {
  readonly ok: false
  readonly code: 'stale' | 'rejected'
}

/** Browser-safe CAS request owned by the authoritative project controller. */
export interface CreativePlanRequest {
  readonly sessionId: SessionId
  readonly projectId: string
  readonly expectedRevision: string
  readonly change: CreativePlanChange
}

/**
 * Save structured directions only; this endpoint never starts media generation.
 * @param request - captured revision and explicitly addressed plan change.
 * @param signal - editor and account lifetime cancellation.
 * @returns a validated current listing or a failure without automatic retry.
 */
export async function saveCreativePlan(request: CreativePlanRequest, signal: AbortSignal): Promise<CreativeSaveResult> {
  try {
    const response = await fetch(appPath('/credits/api/creative/plan'), {
      method: 'POST', signal, credentials: 'same-origin', cache: 'no-store',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: request.sessionId, project_id: request.projectId,
        expected_revision: request.expectedRevision, change: request.change }),
    })
    if (response.status === 401) return { ok: false, code: 'signed-out' }
    const value: unknown = await response.json()
    if (response.status === 409 && record(value) && value.code === 'CREATIVE_PLAN_STALE') return { ok: false, code: 'stale' }
    if (!response.ok) return { ok: false, code: 'rejected' }
    if (!record(value) || value.ok !== true || !record(value.payload) || !text(value.payload.accountId)
      || !Array.isArray(value.payload.projects) || !value.payload.projects.every(item => project(item, request.sessionId))) {
      return { ok: false, code: 'invalid' }
    }
    return { ok: true, payload: { accountId: value.payload.accountId, projects: financialProjects(value.payload.projects) } }
  } catch (_saveFailed) { return { ok: false, code: 'unavailable' } }
}

/** Original-task query outcome; a rejected query never authorizes another submission. */
export type CreativeRecoverResult = CreativeReadResult | { readonly ok: false; readonly code: 'rejected' }

/**
 * Query one retained image or video task without sending another generation request.
 * @param request - Exact conversation, project, retained operation and optional media kind; omitted kind queries images.
 * @param signal - owning view and account lifetime cancellation.
 * @returns the accepted query's current listing or a failure without automatic retry.
 */
export async function recoverCreativeImage(request: {
  readonly sessionId: SessionId
  readonly projectId: string
  readonly operationId: string
  readonly kind?: 'image' | 'video'
}, signal: AbortSignal): Promise<CreativeRecoverResult> {
  try {
    const response = await fetch(appPath(`/credits/api/creative/${request.kind ?? 'image'}/recover`), {
      method: 'POST', signal, credentials: 'same-origin', cache: 'no-store',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: request.sessionId, project_id: request.projectId, operation_id: request.operationId }),
    })
    if (response.status === 401) return { ok: false, code: 'signed-out' }
    if (response.status !== 202) return { ok: false, code: 'rejected' }
    const value: unknown = await response.json()
    if (!record(value) || value.ok !== true || !record(value.payload) || !text(value.payload.accountId)
      || !Array.isArray(value.payload.projects) || !value.payload.projects.every(item => project(item, request.sessionId))) {
      return { ok: false, code: 'invalid' }
    }
    return { ok: true, payload: { accountId: value.payload.accountId, projects: financialProjects(value.payload.projects) } }
  } catch (_queryFailed) { return { ok: false, code: 'unavailable' } }
}

/** Upload result contains an opaque material id, never a provider URL. */
export type CreativeUploadResult =
  | { readonly ok: true
    readonly assetId: string
    readonly kind: 'image' | 'video' | 'audio'
    readonly sizeBytes?: number
    readonly previewUrl?: string
    readonly converted?: boolean
    readonly firstFrameOnly?: boolean }
  | { readonly ok: false; readonly code?: string }

/**
 * Upload a real source file through the existing authenticated material endpoint.
 * @param file - Nonempty source of at most 32 MiB; the host identifies and normalizes image bytes.
 * @param signal - editor and account lifetime cancellation.
 * @returns An opaque material id with normalized image metadata, or a localizable failure code.
 */
export async function uploadCreativeAsset(file: File, signal: AbortSignal): Promise<CreativeUploadResult> {
  if (file.size === 0) return { ok: false, code: 'IMAGE_EMPTY' }
  if (file.size > 32 * 1024 * 1024) return { ok: false, code: 'IMAGE_INPUT_TOO_LARGE' }
  try {
    const response = await fetch(appPath('/credits/api/assets'), {
      method: 'POST', signal, credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name),
        'x-idempotency-key': `yunshu-asset-${randomUUID()}`, accept: 'application/json' }, body: file,
    })
    const value: unknown = await response.json()
    if (!response.ok || !record(value) || value.ok !== true) {
      return { ok: false, code: record(value) && text(value.code) ? value.code : 'IMAGE_UPLOAD_FAILED' }
    }
    if (!record(value.asset) || !text(value.asset.assetId) || !/^ma_[A-Za-z0-9_-]+$/u.test(value.asset.assetId)) {
      return { ok: false, code: 'IMAGE_RESPONSE_INVALID' }
    }
    const asset = value.asset
    const kind = asset.kind === 'reference_image' ? 'image' : asset.kind === 'reference_video' ? 'video'
      : asset.kind === 'reference_audio' ? 'audio' : null
    if (kind === null || !count(asset.sizeBytes) || asset.sizeBytes === 0) return { ok: false, code: 'IMAGE_RESPONSE_INVALID' }
    if (kind !== 'image') return { ok: true, assetId: value.asset.assetId, kind, sizeBytes: asset.sizeBytes }
    if (asset.contentType !== 'image/png' && asset.contentType !== 'image/jpeg'
      || typeof asset.converted !== 'boolean' || typeof asset.firstFrameOnly !== 'boolean'
      || asset.previewUrl !== `/credits/api/assets/preview?asset_id=${encodeURIComponent(value.asset.assetId)}`) {
      return { ok: false, code: 'IMAGE_RESPONSE_INVALID' }
    }
    if (asset.sizeBytes > 6 * 1024 * 1024) return { ok: false, code: 'IMAGE_OUTPUT_TOO_LARGE' }
    return { ok: true, assetId: value.asset.assetId, kind, sizeBytes: asset.sizeBytes,
      previewUrl: asset.previewUrl, converted: asset.converted, firstFrameOnly: asset.firstFrameOnly }
  } catch (_uploadFailed) { return { ok: false, code: 'IMAGE_UPLOAD_FAILED' } }
}
