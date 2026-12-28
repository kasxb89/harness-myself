/** Retained video-task coordinates used to prevent blind paid resubmission. */
import { appPath } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Original video task coordinates and query eligibility retained for one account and conversation. */
export interface VideoSubmission {
  readonly accountId: string
  readonly sessionId: string
  readonly state: 'pending' | 'unknown'
  readonly planId?: string
  readonly operationId?: string
  readonly taskId?: string
  readonly requestId?: string
  readonly canQuery: boolean
}

interface Owner {
  readonly accountId: string
  readonly sessionId: string
}
type CheckResult = {
  readonly ok: true
  readonly submission: VideoSubmission | null
  readonly completed: boolean
  readonly refunded?: boolean
}
  | { readonly ok: false }

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value)
    && !/^(?:sk-|nap_)/iu.test(value)
}

function discoverable(task: Record<string, unknown>): boolean {
  if (task.source !== undefined) return task.source === 'ai-creation'
  const receipt = object(task.videoReceipt) ? task.videoReceipt : undefined
  const origin = object(receipt?.origin) ? receipt.origin : undefined
  return !(typeof task.videoProjectId === 'string' && task.videoProjectId !== '')
    && !(typeof origin?.toolCallId === 'string' && origin.toolCallId !== '')
}

/**
 * Identify view state belonging to one account and conversation.
 * @param owner - Captured account and conversation.
 * @returns A view-state key without credentials.
 */
export function submissionKey(owner: Owner): string { return JSON.stringify([owner.accountId, owner.sessionId]) }

/**
 * Retain ambiguous submission coordinates without treating an HTTP response as a saved video.
 * @param answer - local Host envelope, whose receipt fields are top-level.
 * @param owner - account and chat captured before the paid request.
 * @returns a conservative lock for pending/unknown outcomes, otherwise no unsettled view state.
 */
export function submissionFromAnswer(answer: unknown, owner: Owner): VideoSubmission | null {
  if (!object(answer)) return { ...owner, state: 'unknown', canQuery: false }
  const malformedSuccess = answer.ok === true && (!object(answer.payload)
    || typeof answer.payload.path !== 'string' || answer.payload.path === '')
  const financiallyClosed = answer.code === 'MEDIA_PLATFORM_REFUNDED' && answer.submission_state === 'failed'
  if (!malformedSuccess && !financiallyClosed && ['not-submitted', 'failed', 'completed'].includes(String(answer.submission_state))) return null
  const legacyUnknown = ['TIMEOUT', 'TRANSPORT', 'NO_TASK_ID', 'HTTP', 'RESPONSE_INVALID', 'UNKNOWN', 'CANCELLED'].includes(String(answer.code))
    || /^HTTP_\d{3}$/u.test(String(answer.code))
  if (answer.submission_state !== 'pending' && answer.submission_state !== 'unknown' && !legacyUnknown && !malformedSuccess && !financiallyClosed) return null
  return { ...owner, state: answer.submission_state === 'pending' ? 'pending' : 'unknown', canQuery: false,
    ...identifier(answer.plan_id) ? { planId: answer.plan_id } : {},
    ...identifier(answer.operation_id) ? { operationId: answer.operation_id } : {},
    ...identifier(answer.task_id) ? { taskId: answer.task_id } : {},
    ...identifier(answer.request_id) ? { requestId: answer.request_id } : {} }
}

function listing(value: unknown, owner: Owner, retained: VideoSubmission | null): CheckResult {
  if (!object(value) || value.ok !== true || !object(value.payload) || value.payload.accountId !== owner.accountId
    || !Array.isArray(value.payload.projects)) return { ok: false }
  const hasCoordinates = retained !== null && [retained.planId, retained.operationId, retained.taskId, retained.requestId]
    .some(value => value !== undefined)
  let matched: { status: string; projectId: string; task: Record<string, unknown> } | undefined
  const pending: { status: string; projectId: string; task: Record<string, unknown> }[] = []
  for (const project of value.payload.projects) {
    if (!object(project) || project.sessionId !== owner.sessionId || !identifier(project.id) || !Array.isArray(project.tasks)) {
      return { ok: false }
    }
    if (project.kind !== 'video') continue
    for (const task of project.tasks) {
      if (!object(task) || !identifier(task.id) || typeof task.status !== 'string'
        || task.source !== undefined && task.source !== 'chat' && task.source !== 'ai-creation'
        || !['planned', 'running', 'saving', 'editing', 'unknown', 'interrupted', 'completed', 'failed', 'cancelled'].includes(task.status)) {
        return { ok: false }
      }
      if (task.imageReceipt !== undefined && task.videoReceipt !== undefined) return { ok: false }
      if (task.imageReceipt !== undefined || task.assetId !== undefined) continue
      const fact = { status: task.status, projectId: project.id, task }
      if (project.id === retained?.planId && task.id === retained.operationId) matched = fact
      if (['running', 'saving', 'editing', 'unknown'].includes(task.status)
        || task.status === 'interrupted' && object(task.videoReceipt)) pending.push(fact)
    }
  }
  const candidate = hasCoordinates
    ? matched !== undefined && pending.includes(matched) ? matched : undefined
    : pending.find(item => discoverable(item.task) && item.task.canQuery === true)
      ?? pending.find(item => discoverable(item.task))
  if (candidate !== undefined) {
    const receipt = object(candidate.task.videoReceipt) ? candidate.task.videoReceipt : undefined
    const taskId = identifier(receipt?.taskId) ? receipt.taskId : undefined
    return { ok: true, completed: false, ...candidate.task.errorCode === 'MEDIA_PLATFORM_REFUNDED' ? { refunded: true } : {}, submission: { ...owner, planId: candidate.projectId, operationId: String(candidate.task.id),
      state: ['running', 'saving', 'editing'].includes(candidate.status) ? 'pending' : 'unknown',
      canQuery: candidate.task.canQuery === true && taskId !== undefined,
      ...taskId === undefined ? {} : { taskId },
      ...identifier(receipt?.requestId) ? { requestId: receipt.requestId } : {} } }
  }
  const settled = matched !== undefined && (['completed', 'failed', 'cancelled'].includes(matched.status)
    || matched.status === 'interrupted' && !object(matched.task.videoReceipt))
  if (retained !== null && !settled) {
    return { ok: true, submission: retained, completed: false }
  }
  return { ok: true, submission: null, completed: matched?.status === 'completed',
    ...matched?.task.errorCode === 'MEDIA_PLATFORM_REFUNDED' ? { refunded: true } : {} }
}

/**
 * Reconcile exact retained coordinates, otherwise protect AI Creation and ambiguous legacy work while excluding chat tasks.
 * @param owner - current account and explicitly selected chat.
 * @param retained - earlier unsettled request, if one was captured by this view.
 * @param signal - view/account lifetime cancellation.
 * @returns current original-task state; missing records and failed reads never release a captured lock.
 */
export async function readVideoSubmission(owner: Owner, retained: VideoSubmission | null, signal: AbortSignal): Promise<CheckResult> {
  try {
    const response = await fetch(appPath(`/credits/api/creative/projects?${new URLSearchParams({ session_id: owner.sessionId })}`), {
      credentials: 'same-origin', cache: 'no-store', signal, headers: { accept: 'application/json' },
    })
    if (!response.ok) return { ok: false }
    return listing(await response.json(), owner, retained)
  } catch (_readFailure) { return { ok: false } }
}

/**
 * Query only a Host-admitted original task, without another generation request.
 * @param retained - current owner and original task coordinates.
 * @param signal - view/account lifetime cancellation.
 * @returns the accepted query listing; no failure automatically retries or clears the retained task.
 */
export async function queryVideoSubmission(retained: VideoSubmission, signal: AbortSignal): Promise<CheckResult> {
  if (!retained.canQuery || retained.planId === undefined || retained.operationId === undefined || retained.taskId === undefined) {
    return { ok: false }
  }
  try {
    const response = await fetch(appPath('/credits/api/creative/video/recover'), {
      method: 'POST', signal, credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ session_id: retained.sessionId, project_id: retained.planId, operation_id: retained.operationId }),
    })
    if (response.status !== 202) return { ok: false }
    return listing(await response.json(), retained, retained)
  } catch (_queryFailure) { return { ok: false } }
}
