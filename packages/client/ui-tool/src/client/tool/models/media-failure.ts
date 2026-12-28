/** Display-only classification for fixed media workflow failures. */
import { hasMediaFinancialResolution } from './media-financial-resolution.ts'
import { productFailureKind, type ProductFailureKind } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client'

const MEDIA_TOOLS = new Set([
  'generate_image', 'generate_video', 'generate_video_project', 'edit_video', 'assemble_video',
  'video_project_status', 'resume_video_project', 'get_creation_plan', 'update_creation_plan', 'query_image_task', 'query_video_task',
  'list_media_models_v2', 'upload_media_asset', 'quote_media_operation', 'generate_media_operation', 'query_media_operation',
])
const NATIVE_TOOLS = new Set(['list_media_models_v2', 'upload_media_asset', 'quote_media_operation',
  'generate_media_operation', 'query_media_operation'])

// These receipts cannot establish a safe new paid submission. A failed project
// save can also precede dispatch, so the copy must not claim that charging occurred.
const UNKNOWN_OUTCOME_CODES = new Set([
  'SUBMISSION_UNKNOWN', 'CREATIVE_SUBMISSION_UNKNOWN', 'CREATIVE_OUTCOME_UNKNOWN',
  'PROJECT_STORAGE_FAILED', 'TIMEOUT', 'TRANSPORT', 'NO_TASK_ID',
])

type MediaParameterFailure = 'model-parameters' | 'specification-unsupported' | 'specification-required'
  | 'media-parameters-invalid' | 'media-model-mismatch' | 'image-reference-required'

type MediaFailure = ProductFailureKind | MediaParameterFailure
  | 'media-id-required' | 'media-human-required' | 'media-refunded' | 'media-refunded-delivered' | 'media-refunded-recovery'
  | 'balance-unknown-outcome' | 'unknown-outcome' | 'accepted-pending' | 'accepted-queued'
  | 'plan-parameters' | 'video-count-limit' | 'video-intent-unavailable'
  | 'video-quote-unavailable' | 'video-quote-changed' | 'video-choice-unavailable'

const PARAMETER_FAILURES = new Set([
  'DURATION_NOT_SUPPORTED', 'SHOT_DURATION_UNSUPPORTED', 'SHOT_DURATION_MISMATCH', 'SHOT_COUNT_MISMATCH',
  'AUDIO_NOT_SUPPORTED', 'RESOLUTION_NOT_SUPPORTED', 'RATIO_NOT_SUPPORTED', 'PARAMETER_NOT_SUPPORTED',
  'REFERENCES_NOT_SUPPORTED', 'MIX_NOT_SUPPORTED', 'MODE_NOT_SUPPORTED', 'SEED_NOT_SUPPORTED',
  'IMAGE_GENERATION_MODE_CONFLICT', 'IMAGE_GENERATION_MODE_NOT_SUPPORTED', 'IMAGE_REFERENCE_PROTOCOL_NOT_SUPPORTED',
])

function parameterFailure(code: unknown): MediaParameterFailure | null {
  switch (code) {
    case 'IMAGE_REFERENCE_REQUIRED': return 'image-reference-required'
    case 'SPECIFICATION_NOT_SUPPORTED': return 'specification-unsupported'
    case 'SPECIFICATION_REQUIRED': return 'specification-required'
    case 'MEDIA_PARAMETERS_INVALID': return 'media-parameters-invalid'
    case 'MEDIA_MODEL_MISMATCH': return 'media-model-mismatch'
    default: return typeof code === 'string' && PARAMETER_FAILURES.has(code) ? 'model-parameters' : null
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function planParameterFailure(toolName: string, code: unknown): boolean {
  return toolName === 'update_creation_plan' && (code === 'INVALID_ARGS' || code === 'CREATIVE_INVALID')
}

function videoIntentFailure(toolName: string, code: unknown): 'video-count-limit' | 'video-intent-unavailable'
  | 'video-quote-unavailable' | 'video-quote-changed' | 'video-choice-unavailable' | null {
  const generation = toolName === 'generate_video' || toolName === 'generate_video_project'
  if (!generation && toolName !== 'resume_video_project') return null
  if (generation && code === 'CREATIVE_VIDEO_COUNT_LIMIT') return 'video-count-limit'
  if (generation && code === 'CREATIVE_VIDEO_INTENT_UNAVAILABLE') return 'video-intent-unavailable'
  if (code === 'CREATIVE_VIDEO_QUOTE_UNAVAILABLE') return 'video-quote-unavailable'
  if (code === 'CREATIVE_VIDEO_QUOTE_CHANGED') return 'video-quote-changed'
  return code === 'CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE' ? 'video-choice-unavailable' : null
}

/**
 * Recognize explicit media failures without rewriting model-visible results.
 * @param toolName - Exact native workflow tool name.
 * @param block - Original current call or settled result.
 * @returns A safe failure category, or null for confirmed success, ordinary in-flight and unrelated calls.
 */
export function mediaFailure(toolName: string, block: ToolCallBlock): MediaFailure | null {
  if (!('kind' in block)) return null
  if (toolName === 'job_output' && record(block.meta) && record(block.meta.actionRequired)
    && block.meta.actionRequired.code === 'INSUFFICIENT_BALANCE') return 'insufficient-credits'
  if (!MEDIA_TOOLS.has(toolName)) return null
  if (block.isError && block.error?.name === 'AutoReviewDeniedError' && block.error.code === 'AUTO_REVIEW_DENIED') return null
  if (block.isError && typeof block.error?.code === 'string' && UNKNOWN_OUTCOME_CODES.has(block.error.code)) return 'unknown-outcome'
  for (const content of block.content) {
    if (content.type !== 'text') continue
    let value: unknown
    try { value = JSON.parse(content.text) } catch (_error) { continue }
    if (!record(value)) continue
    const task = record(value.task) ? value.task : value
    let id = value.taskId
    if (typeof task.id === 'string') id = task.id
    else if (typeof value.task_id === 'string') id = value.task_id
    let kind = toolName.includes('image') ? 'image' : 'video'
    if (NATIVE_TOOLS.has(toolName) && typeof task.kind === 'string') kind = task.kind
    const model = typeof task.model === 'string' ? task.model : value.model
    const returned = typeof id === 'string' && typeof model === 'string'
      && hasMediaFinancialResolution(task.financial_resolution, id, model, kind)
    const returns = value.financial_resolutions, projectModel = value.model
    const originalIds = value.task_ids
    const returnedProject = typeof projectModel === 'string' && Array.isArray(returns) && returns.length > 0 && returns.length <= 32
      && Array.isArray(originalIds) && returns.every(financial => record(financial) && typeof financial.task_id === 'string'
        && originalIds.includes(financial.task_id) && hasMediaFinancialResolution(financial, financial.task_id, projectModel, 'video'))
    if (returned || returnedProject) {
      if (value.status === 'succeeded' || value.ok === true) return 'media-refunded-delivered'
      if (task.status === 'failed' && task.is_final === true) return 'media-refunded-recovery'
      if (value.code === 'MEDIA_PLATFORM_REFUNDED' && !(Array.isArray(value.clip_paths) && value.clip_paths.length > 0)) return 'media-refunded'
      return 'media-refunded-recovery'
    }
    if (NATIVE_TOOLS.has(toolName)) {
      if (value.code === 'client_operation_id_required') return 'media-id-required'
      if (value.code === 'human_request_required') return 'media-human-required'
      if (value.status !== 'unconfirmed' && value.status !== 'failed' && value.status !== 'unknown') return null
      switch (value.code) {
        case 'auth_required': case 'account_changed': return 'sign-in'
        case 'network_unavailable': case 'network_dns': case 'network_tls': return 'network'
        case 'request_timeout': return 'timeout'
        case 'operation_cancelled': return 'cancelled'
        case 'service_unavailable': return 'service'
        case 'rate_limited': return 'busy'
        case 'invalid_request': case 'invalid_parameters': case 'model_version_changed': return 'invalid-input'
        case 'reference_required': return 'image-reference-required'
        case 'plan_access_denied': case 'access_denied': return 'forbidden'
        case 'receipt_storage_unavailable': return 'local'
        case 'operation_unknown': case 'operation_conflict': case 'quote_changed': return 'unknown-outcome'
        default: return 'unknown'
      }
    }
    const balance = record(value.actionRequired) && value.actionRequired.code === 'INSUFFICIENT_BALANCE'
    if (value.status === 'unauthorized') return 'sign-in'
    if (value.submission_state === 'unknown') return balance ? 'balance-unknown-outcome' : 'unknown-outcome'
    if (value.code === 'VIDEO_QUEUE_WAITING' && value.submission_state === 'pending'
      && typeof value.task_id === 'string' && value.task_id.trim() !== '') return 'accepted-queued'
    if (value.code === 'VIDEO_TASK_TIMEOUT' && Array.isArray(value.task_ids)
      && value.task_ids.some(id => typeof id === 'string' && id.trim() !== '')) return 'accepted-pending'
    if (value.submission_state !== 'failed' && value.status !== 'failed'
      && (value.status === 'pending' || value.status === 'running' || value.submission_state === 'pending')) {
      return typeof value.task_id === 'string' && value.task_id.trim() !== '' ? 'accepted-pending' : 'unknown-outcome'
    }
    if (value.status === 'unknown' || value.status === 'interrupted') return 'unknown-outcome'
    if (value.status === 'cancelled' || value.status === 'killed') return 'cancelled'
    if ((value.status === 'failed' || value.status === 'running' || value.ok === false)
      && typeof value.code === 'string' && UNKNOWN_OUTCOME_CODES.has(value.code)) return 'unknown-outcome'
    if (value.status === 'failed' || value.ok === false) {
      if (balance) return 'insufficient-credits'
      const intentFailure = videoIntentFailure(toolName, value.code)
      if (intentFailure !== null) return intentFailure
      if (planParameterFailure(toolName, value.code)) return 'plan-parameters'
      const parameters = parameterFailure(value.code)
      if (parameters !== null) return parameters
      return value.code === 'AUTH_REQUIRED' ? 'sign-in' : productFailureKind(value.code)
    }
  }
  if (block.isError) {
    const intentFailure = videoIntentFailure(toolName, block.error?.code)
    if (intentFailure !== null) return intentFailure
  }
  if (block.isError && planParameterFailure(toolName, block.error?.code)) return 'plan-parameters'
  if (block.isError) {
    const parameters = parameterFailure(block.error?.code)
    if (parameters !== null) return parameters
  }
  return block.isError ? productFailureKind(block.error?.code) : null
}
