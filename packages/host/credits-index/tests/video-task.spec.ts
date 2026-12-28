/** A paid video submit is attempted once; every recovery is an original-task GET. */
import { describe, expect, it, vi } from 'vitest'
import { setTimeout as delay } from 'node:timers/promises'
import { executeVideoTask, type VideoTaskOptions } from '../src/video-task.ts'
import type { CreativeVideoReceipt } from '../src/creative-types.ts'
import { VideoSubmissionRejection } from '../src/video-submission-result.ts'
import notSentContract from './fixtures/h3-not-sent-contract.json' with { type: 'json' }
import apiContract from './fixtures/h3-unsent-api-contract.json' with { type: 'json' }
import terminalContract from './fixtures/h3-terminal-api-contract.json' with { type: 'json' }
import mediaContract from './fixtures/media-submission-api-contract-v3.json' with { type: 'json' }
import rejections from './fixtures/media-submission-rejected-synthetic.json' with { type: 'json' }
import type { CreationTaskActivity } from '../src/creation-activity.ts'

const fingerprint = 'a'.repeat(64)
const accepted: CreativeVideoReceipt = { model: 'model_5', route: '/v1/videos', backendFingerprint: fingerprint, phase: 'accepted', taskId: 'public-task-1' }
const json = (body: unknown, status = 200, headers?: HeadersInit): Response =>
  new Response(JSON.stringify(body), { status, ...headers === undefined ? {} : { headers } })

function fixture(overrides: Partial<VideoTaskOptions> = {}) {
  const receipts: CreativeVideoReceipt[] = []
  const submit = vi.fn(async () => json({ id: 'public-task-1' }, 200, { 'x-oneapi-request-id': 'gateway-request-1' }))
  const read = vi.fn(async () => json({ status: 'completed' }))
  const save = vi.fn(async () => '/private/artifacts/video.mp4')
  const options: VideoTaskOptions = {
    model: 'model_5', route: '/v1/videos', backendFingerprint: fingerprint, signal: new AbortController().signal,
    submitTimeoutMs: 180_000, taskTimeoutMs: 900_000, queryTimeoutMs: 1000, pollIntervalMs: 1, queryRetryLimit: 2,
    received: async (receipt) => { receipts.push(receipt) }, submit, read, save, ...overrides,
  }
  return { options, submit, read, save, receipts }
}

describe('single-submission video task receipts', () => {
  const financialReturn = (taskId: string) => ({ schema_version: 1 as const, task_id: taskId, model: 'MiniMax-H3',
    media_kind: 'video' as const, state: 'refunded' as const, resolution: 'platform_undelivered_refunded' as const,
    refund_confirmed: true as const, refunded_at: 1798408351, funding_sources: ['paid' as const, 'gift' as const],
    provider_status_at_refund: 'UNKNOWN' as const, automatic_retry: false as const, original_operation_closed: true as const })

  it('shows a financial return with strict H3 terminal as failed and returned rather than still unknown', async () => {
    const taskId = 'task_' + 'F'.repeat(32), financial = financialReturn(taskId)
    const read = vi.fn(async () => json({ task_id: taskId, model: 'MiniMax-H3', media_kind: 'video', status: 'FAILURE',
      provider_terminal_confirmed: true, fail_reason: 'H3 积分余额不足', financial_resolution: financial }))
    const f = fixture({ resumeReceipt: { ...accepted, model: 'MiniMax-H3', taskId }, read })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ code: 'MEDIA_PLATFORM_REFUNDED', submissionState: 'failed', taskId, financial_resolution: financial })
    expect(result.message).toContain('上游H3服务积分不足，请联系平台处理')
    expect(result.message).toContain('已明确结束且未成功')
    expect(result.message).toContain('按原资金来源返还')
    expect(result.message).not.toMatch(/仍未确认|不代表退款已确认|退款未确认|请充值/u)
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each(['UNKNOWN', 'missing-proof', 'wrong-id', 'raw-source'])('keeps a retained financial return without a canonical strict H3 terminal unknown: %s', async (variant) => {
    const taskId = variant === 'raw-source' ? 'legacy-original-task' : 'task_' + 'F'.repeat(32)
    const financial = financialReturn(taskId)
    const read = vi.fn(async () => json({ task_id: variant === 'wrong-id' ? 'another-task' : taskId,
      model: 'MiniMax-H3', media_kind: 'video', status: variant === 'UNKNOWN' ? 'UNKNOWN' : 'FAILURE',
      ...variant === 'missing-proof' ? {} : { provider_terminal_confirmed: true }, fail_reason: 'H3 积分余额不足' }))
    const f = fixture({ resumeReceipt: { ...accepted, model: 'MiniMax-H3', taskId }, resumeFinancialResolution: financial, read })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ code: 'MEDIA_PLATFORM_REFUNDED', submissionState: 'failed', financial_resolution: financial })
    expect(result.message).toContain('上游结果仍未确认')
    expect(result.message).not.toContain('已明确结束且未成功')
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('saves late SUCCESS with a financial return instead of applying a strict H3 terminal message', async () => {
    const taskId = 'task_' + 'F'.repeat(32), financial = financialReturn(taskId)
    const f = fixture({ resumeReceipt: { ...accepted, model: 'MiniMax-H3', taskId }, resumeFinancialResolution: financial,
      read: vi.fn(async () => json({ task_id: taskId, model: 'MiniMax-H3', media_kind: 'video', status: 'SUCCESS' })) })
    expect(await executeVideoTask(f.options)).toMatchObject({ ok: true, submissionState: 'completed',
      code: 'MEDIA_PLATFORM_REFUNDED', path: '/private/artifacts/video.mp4', financial_resolution: financial })
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).toHaveBeenCalledExactlyOnceWith(taskId, expect.any(AbortSignal))
  })

  it.each([true, false])('shows the H3 upstream quota reason only for a canonical original task read (%s)', async (canonical) => {
    const taskId = canonical ? 'task_' + 'R'.repeat(32) : 'legacy-provider-task'
    const read = vi.fn(async () => json({ task_id: taskId, model: 'MiniMax-H3', status: 'FAILURE',
      provider_terminal_confirmed: true, fail_reason: 'H3 积分余额不足' }))
    const f = fixture({ resumeReceipt: { ...accepted, model: 'MiniMax-H3', taskId }, read })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ code: 'TASK_FAILED', submissionState: 'failed', taskId })
    if (canonical) expect(result.message).toContain('上游H3服务积分不足，请联系平台处理')
    else expect(result.message).not.toContain('上游H3服务积分不足')
    expect(result.message).not.toContain('请充值')
    expect(result.message).toContain('不代表退款已确认')
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledExactlyOnceWith(taskId, expect.any(AbortSignal), ...canonical ? [true] : [])
  })

  it('recovers a refunded video refusal with only the original task GET', async () => {
    const { query } = rejections.cases.video
    const id = 'task_' + 'A'.repeat(32)
    const refusal = { ...query.media_submission_receipt, id, task_id: id, recovery: { method: 'GET', path: `/v1/tasks/${id}` },
      rejection_reason: 'upstream_create_rejected', resubmittable: false }
    const read = vi.fn(async () => json({ ...query.data, id, task_id: id, media_submission_receipt: refusal }))
    const f = fixture({ resumeReceipt: { ...accepted, model: refusal.model, taskId: id }, read })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ submissionState: 'failed', taskId: id, code: 'media_submission_rejected' })
    expect(result.message).toMatch(/退款已确认.*不会自动重新生成/u)
    expect(read).toHaveBeenCalledExactlyOnceWith(id, expect.any(AbortSignal), true)
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each([{ id: 'task_' + 'A'.repeat(32), canonical: true }, { id: 'original-h3-upstream-id', canonical: undefined }])(
    'polls a new alias receipt $id through the same path used on resume', async ({ id, canonical }) => {
      const read = vi.fn(async (_id: string, _signal: AbortSignal, _canonical?: boolean) => json({ status: 'completed' }))
      const f = fixture({ model: 'new-video-alias', submit: vi.fn(async () => json({ id })), read })
      expect(await executeVideoTask(f.options)).toMatchObject({ ok: true, taskId: id })
      expect(read.mock.calls[0]?.[0]).toBe(id)
      expect(read.mock.calls[0]?.[2]).toBe(canonical)
      expect(f.options.submit).toHaveBeenCalledOnce()
    })

  it('observes distinct accepted, queued, generating and saving phases without adding submissions', async () => {
    const events: CreationTaskActivity[] = []
    const states = ['queued', 'running', 'completed']
    const f = fixture({ activity: event => events.push(event), read: vi.fn(async () => json({ status: states.shift() })) })
    expect(await executeVideoTask(f.options)).toMatchObject({ ok: true, submissionState: 'completed' })
    expect(events).toEqual([
      { type: 'stage', stage: 'preparing' }, { type: 'stage', stage: 'submitting' },
      { type: 'stage', stage: 'accepted' }, { type: 'stage', stage: 'queued' },
      { type: 'stage', stage: 'generating' }, { type: 'stage', stage: 'saving' },
      { type: 'end', stage: 'saving', outcome: 'completed' },
    ])
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.options.read).toHaveBeenCalledTimes(3)
  })

  it('ends an unknown original task as unknown even when its observer throws', async () => {
    const events: CreationTaskActivity[] = []
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const f = fixture({ resumeReceipt: accepted, read: vi.fn(async () => json({ status: 'UNKNOWN' })),
        activity: (event) => { events.push(event); throw new Error('private observer detail') } })
      expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', code: 'VIDEO_STATUS_INVALID' })
      expect(events).toEqual([{ type: 'stage', stage: 'preparing' }, { type: 'stage', stage: 'accepted' },
        { type: 'stage', stage: 'unknown' }, { type: 'end', stage: 'unknown', outcome: 'unknown' }])
      expect(warn).toHaveBeenCalledWith('Creation activity observer failed')
      expect(f.submit).not.toHaveBeenCalled()
      expect(f.save).not.toHaveBeenCalled()
    } finally { warn.mockRestore() }
  })

  const capacity = mediaContract.find(entry => entry.method === 'POST' && entry.http_status === 429 && entry.response.media_kind === 'video')
  const canonical = mediaContract.find(entry => entry.method === 'GET' && entry.response.media_kind === 'video' && Object.hasOwn(entry.response, 'media_submission_receipt'))
  const uncertain = mediaContract.find(entry => entry.method === 'POST' && entry.http_status === 202)
  const unknownGet = mediaContract.find(entry => entry.method === 'GET' && entry.response.status === 'UNKNOWN' && entry.response.media_kind === 'video')
  if (capacity === undefined || canonical === undefined || uncertain === undefined || unknownGet === undefined
    || typeof capacity.response.id !== 'string' || typeof uncertain.response.id !== 'string') throw new Error('Actual video receipt fixtures are required')
  const originalId = capacity.response.id

  it('retains the actual non-H3 video rejection, original ID and request header without claiming local non-submission', async () => {
    const f = fixture({ model: capacity.response.model,
      submit: async () => json(capacity.response, capacity.http_status, { 'x-request-id': 'actual-video-request' }) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'failed', code: 'media_account_capacity_exhausted',
      taskId: originalId, requestId: 'actual-video-request', videoReceipt: { phase: 'submitting', route: '/v1/videos', taskId: originalId } })
    expect(f.receipts.at(-1)).toMatchObject({ taskId: originalId, route: '/v1/videos' })
    expect(f.read).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('recovers the exact non-H3 original task proof over canonical GET without a new POST', async () => {
    const read = vi.fn(async () => json(canonical.response, canonical.http_status))
    const f = fixture({ resumeReceipt: { ...accepted, model: capacity.response.model, taskId: originalId }, read })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'failed', code: 'MEDIA_SUBMISSION_NOT_SENT', taskId: originalId })
    expect(read).toHaveBeenCalledExactlyOnceWith(originalId, expect.any(AbortSignal), true)
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('keeps the actual HTTP202 original task unresolved and performs only its fixed canonical GET on resume', async () => {
    const read = vi.fn(async () => json(unknownGet.response, unknownGet.http_status))
    const f = fixture({ model: uncertain.response.model, submit: async () => json(uncertain.response, uncertain.http_status), read })
    const first = await executeVideoTask(f.options)
    expect(first).toMatchObject({ submissionState: 'pending', code: 'VIDEO_STATUS_INVALID', taskId: uncertain.response.id,
      videoReceipt: { route: '/v1/videos', phase: 'accepted' } })
    if (first.videoReceipt === undefined) throw new Error('Expected retained original video task')
    const resumed = fixture({ resumeReceipt: first.videoReceipt, read })
    expect(await executeVideoTask(resumed.options)).toMatchObject({ submissionState: 'pending', taskId: uncertain.response.id })
    expect(read).toHaveBeenCalledTimes(2)
    for (const call of read.mock.calls) expect(call).toEqual([uncertain.response.id, expect.any(AbortSignal), true])
    expect(resumed.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each([
    { upstream_submitted: true }, { schema_version: undefined }, { model: 'other-model' }, { media_kind: 'image' },
    { task_id: 'another-task' }, { billing_state: 'refunded', refund_confirmed: false }, { resubmittable: false },
    { recovery: { method: 'POST', path: '/v1/tasks/' + originalId } },
  ])('keeps an incomplete new video proof unresolved on POST and GET for non-H3 %j', async (patch) => {
    const malformed = { ...capacity.response.media_submission_receipt, ...patch }
    const post = fixture({ model: capacity.response.model,
      submit: async () => json({ ...capacity.response, media_submission_receipt: malformed }, 403) })
    expect((await executeVideoTask(post.options)).submissionState).toMatch(/^(?:pending|unknown)$/u)
    expect(post.read).not.toHaveBeenCalled()
    expect(post.save).not.toHaveBeenCalled()
    const read = vi.fn(async () => json({ ...canonical.response, media_submission_receipt: malformed }))
    const get = fixture({ resumeReceipt: { ...accepted, model: capacity.response.model, taskId: originalId }, read })
    expect(await executeVideoTask(get.options)).toMatchObject({ submissionState: 'pending', code: 'VIDEO_STATUS_INVALID', taskId: originalId })
    expect(get.submit).not.toHaveBeenCalled()
    expect(get.save).not.toHaveBeenCalled()
  })

  it('retains only the request header when a marked video response conflicts on the original identity', async () => {
    const f = fixture({ model: capacity.response.model,
      submit: async () => json({ ...capacity.response, task_id: 'another-task' }, 403, { 'x-request-id': 'safe-request-header' }) })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ submissionState: 'unknown', code: 'VIDEO_SUBMISSION_UNKNOWN', requestId: 'safe-request-header' })
    expect(result).not.toHaveProperty('taskId')
    expect(f.read).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })
  it('settles an exact local quote rejection after receipt persistence with zero POST', async () => {
    const f = fixture({ beforeSubmit: async () => {
      throw new VideoSubmissionRejection('CREATIVE_VIDEO_QUOTE_CHANGED', '报价已变化，未提交新的生成。', 'not_submitted')
    } })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'not-submitted',
      code: 'CREATIVE_VIDEO_QUOTE_CHANGED', message: '报价已变化，未提交新的生成。' })
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.receipts.at(-1)).toMatchObject({ phase: 'submitting' })
    expect(f.receipts.at(-1)).not.toHaveProperty('taskId')
    expect(f.read).not.toHaveBeenCalled()
  })

  it('does not apply a local pre-dispatch proof to an error thrown after the POST began', async () => {
    const submit = vi.fn(async () => {
      throw new VideoSubmissionRejection('CREATIVE_VIDEO_QUOTE_CHANGED', 'untrusted post exception', 'not_submitted')
    })
    const f = fixture({ submit })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'unknown', code: 'VIDEO_SUBMISSION_UNKNOWN' })
    expect(submit).toHaveBeenCalledOnce()
    expect(f.receipts.at(-1)).toMatchObject({ phase: 'submitting' })
  })

  it.each(terminalContract.fixtures.filter(entry => entry.name.startsWith('canonical_get_')))(
    'consumes final API canonical contract $name with original receipt only', async ({ body, http_status: httpStatus }) => {
      const taskId = body.task_id
      if (typeof taskId !== 'string') throw new Error('Expected an actual platform task id')
      const read = vi.fn(async () => json(body, httpStatus))
      const f = fixture({ resumeReceipt: { ...accepted, model: 'MiniMax-H3', taskId }, read })
      const financial = Object.hasOwn(body, 'submission_receipt'), provider = Object.hasOwn(body, 'provider_terminal_confirmed')
      const result = await executeVideoTask(f.options)
      expect(result).toMatchObject({ taskId, submissionState: financial || provider ? 'failed' : 'pending',
        code: financial ? 'H3_SUBMISSION_NOT_SENT' : provider ? 'TASK_FAILED' : 'VIDEO_STATUS_INVALID' })
      if (provider) expect(result.message).toContain('不代表退款已确认')
      expect(f.submit).not.toHaveBeenCalled()
      expect(read).toHaveBeenCalledExactlyOnceWith(taskId, expect.any(AbortSignal), true)
      expect(f.save).not.toHaveBeenCalled()
    },
  )

  it.each([false, 'true', undefined])('keeps a malformed provider marker %j pending even beside FAILURE', async (marker) => {
    const f = fixture({ resumeReceipt: { ...accepted, model: 'MiniMax-H3' },
      read: vi.fn(async () => json({ task_id: accepted.taskId, status: 'FAILURE', provider_terminal_confirmed: marker })) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', code: 'VIDEO_STATUS_INVALID' })
    expect(f.submit).not.toHaveBeenCalled()
  })

  it.each(apiContract.fixtures.filter(entry => entry.name.startsWith('canonical_get_')))(
    'binds actual API writer $name without treating unproven ledger failure as terminal', async ({ body, http_status: httpStatus }) => {
      const taskId = body.task_id
      if (typeof taskId !== 'string') throw new Error('Expected the actual API original id')
      const f = fixture({ resumeReceipt: { ...accepted, model: 'MiniMax-H3', taskId }, read: vi.fn(async () => json(body, httpStatus)) })
      const proven = Object.hasOwn(body, 'submission_receipt')
      expect(await executeVideoTask(f.options)).toMatchObject({ taskId,
        submissionState: proven ? 'failed' : 'pending', code: proven ? 'H3_SUBMISSION_NOT_SENT' : 'VIDEO_STATUS_INVALID' })
      expect(f.submit).not.toHaveBeenCalled()
      expect(f.save).not.toHaveBeenCalled()
    },
  )

  it.each([notSentContract.notCharged, notSentContract.refunded])('retains an unsent HTTP $httpStatus business failure, original task and request without claiming provider acceptance', async ({ httpStatus, body }) => {
    const submit = vi.fn(async () => json(body, httpStatus, { 'x-oneapi-request-id': 'unsent-request', 'x-new-api-task-id': 'untrusted-header-id' }))
    const f = fixture({ model: 'MiniMax-H3', submit })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ ok: false, submissionState: 'failed',
      code: body.code === 'insufficient_user_quota' ? 'INSUFFICIENT_BALANCE' : body.code, taskId: body.id,
      requestId: 'unsent-request', videoReceipt: { phase: 'submitting', taskId: body.id } })
    expect(f.receipts.at(-1)).toMatchObject({ phase: 'submitting', taskId: body.id, requestId: 'unsent-request' })
    expect(result.message).not.toMatch(/private|untrusted/iu)
    if (body.code === 'insufficient_user_quota') expect(result.message).toContain('余额不足，请充值')
    expect(submit).toHaveBeenCalledOnce()
    expect(f.read).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each(['native', 'generic'] as const)('settles only the original accepted id through %s GET proof with no POST', async (envelope) => {
    const receipt = { ...accepted, model: 'MiniMax-H3', taskId: notSentContract.receipt.id, requestId: 'retained-request' }
    const value = { task_id: receipt.taskId, status: 'UNKNOWN', submission_receipt: notSentContract.receipt }
    const read = vi.fn(async () => json(envelope === 'generic' ? { data: value } : value))
    const f = fixture({ resumeReceipt: receipt, read })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'failed', code: 'H3_SUBMISSION_NOT_SENT',
      taskId: receipt.taskId, requestId: 'retained-request', videoReceipt: receipt })
    expect(f.submit).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledExactlyOnceWith(receipt.taskId, expect.any(AbortSignal))
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each([
    { submission_receipt: null }, { submission_receipt: {} },
    { submission_receipt: { ...notSentContract.receipt, upstream_submitted: true } },
    { submission_receipt: { ...notSentContract.receipt, task_id: 'other-task' } },
    { id: 'other-task' },
  ])('does not release an H3 original task for malformed GET proof %j', async (patch) => {
    const receipt = { ...accepted, model: 'MiniMax-H3', taskId: notSentContract.receipt.id }
    const f = fixture({ resumeReceipt: receipt, read: vi.fn(async () => json({ status: 'failed', submission_receipt: notSentContract.receipt, ...patch })) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', code: 'VIDEO_STATUS_INVALID', taskId: receipt.taskId })
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('keeps a generic H3 403 without a ledger proof unknown after dispatch', async () => {
    const submit = vi.fn(async () => json({ code: 'permission_denied' }, 403))
    const f = fixture({ model: 'MiniMax-H3', submit })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'unknown', code: 'VIDEO_SUBMISSION_UNKNOWN' })
    expect(f.read).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledOnce()
  })

  it.each([
    { status: 429, body: { code: 'h3_account_capacity_exhausted', data: null, submission_state: 'not_submitted', retryable: false, resubmittable: true },
      code: 'H3_ACCOUNT_CAPACITY_EXHAUSTED', taskId: undefined },
    { status: 502, body: { code: 'h3_upstream_auth_rejected', data: null, submission_state: 'failed', id: 'failed-h3-task', task_id: 'failed-h3-task',
      refund_confirmed: true, retryable: false, resubmittable: false }, code: 'H3_UPSTREAM_AUTH_REJECTED', taskId: 'failed-h3-task' },
  ])('settles only a complete H3 $status rejection without polling or repeating the POST', async ({ status, body, code, taskId }) => {
    const submit = vi.fn(async () => json(body, status, { 'x-request-id': 'settled-h3-request', 'x-new-api-task-id': 'untrusted-header-task' }))
    const f = fixture({ model: 'MiniMax-H3', submit })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ ok: false, submissionState: 'failed', code, requestId: 'settled-h3-request' })
    expect(result.taskId).toBe(taskId)
    expect(f.receipts.at(-1)?.taskId).toBe(taskId)
    expect(result.message).not.toContain('untrusted-header-task')
    expect(submit).toHaveBeenCalledOnce()
    expect(f.read).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each([
    { status: 429, body: { code: 'h3_account_capacity_exhausted', data: null, submission_state: 'unknown', retryable: false, resubmittable: true } },
    { status: 502, body: { code: 'h3_upstream_auth_rejected', data: null, submission_state: 'failed', refund_confirmed: false, retryable: false, resubmittable: false } },
  ])('keeps an incomplete H3 $status settlement unknown even when a header suggests a task', async ({ status, body }) => {
    const submit = vi.fn(async () => json(body, status, { 'x-new-api-task-id': 'header-is-not-settlement' }))
    const f = fixture({ model: 'MiniMax-H3', submit })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'unknown', code: 'VIDEO_SUBMISSION_UNKNOWN' })
    expect(submit).toHaveBeenCalledOnce()
    expect(f.read).not.toHaveBeenCalled()
  })

  it('retains an H3 unknown 202 task id and recovers it by GET without submitting again', async () => {
    const unknown = { id: 'h3-original-task', task_id: 'h3-original-task', status: 'unknown', submission_state: 'unknown',
      resubmittable: false, retryable: false, code: 'h3_submission_unknown' }
    const submit = vi.fn(async () => json(unknown, 202))
    const read = vi.fn(async () => json(unknown))
    const f = fixture({ model: 'MiniMax-H3', route: '/v1/video/generations', submit, read })
    const pending = await executeVideoTask(f.options)
    expect(pending).toMatchObject({ ok: false, submissionState: 'pending', code: 'VIDEO_STATUS_INVALID', taskId: 'h3-original-task' })
    expect(submit).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledWith('h3-original-task', expect.any(AbortSignal))
    if (pending.videoReceipt === undefined) throw new Error('Expected the retained H3 receipt')
    const resumed = fixture({ resumeReceipt: pending.videoReceipt })
    expect(await executeVideoTask(resumed.options)).toMatchObject({ ok: true, taskId: 'h3-original-task' })
    expect(resumed.submit).not.toHaveBeenCalled()
    expect(resumed.read).toHaveBeenCalledWith('h3-original-task', expect.any(AbortSignal))
  })

  it('persists submitting and accepted facts before the first GET, then marks the saved result complete', async () => {
    const f = fixture()
    f.read.mockImplementation(async () => {
      expect(f.receipts.at(-1)).toMatchObject({ phase: 'accepted', taskId: 'public-task-1', requestId: 'gateway-request-1' })
      return json({ data: { task_status: 'SUCCESS', result_url: 'https://ignored.invalid/private.mp4' } })
    })
    const outcome = await executeVideoTask(f.options)
    expect(outcome).toMatchObject({ ok: true, submissionState: 'completed', taskId: 'public-task-1', requestId: 'gateway-request-1', path: '/private/artifacts/video.mp4' })
    expect(f.receipts.map(receipt => receipt.phase)).toEqual(['submitting', 'submitting', 'accepted', 'completed'])
    expect(f.submit).toHaveBeenCalledTimes(1)
    expect(f.read).toHaveBeenCalledTimes(1)
    expect(f.save).toHaveBeenCalledWith('public-task-1', expect.any(AbortSignal))
  })

  it('retains acceptance across local cancellation and resumes with no second submission', async () => {
    const controller = new AbortController()
    const f = fixture({ signal: controller.signal })
    f.read.mockImplementation(async () => { controller.abort(); return json({ status: 'running' }) })
    const stopped = await executeVideoTask(f.options)
    expect(stopped).toMatchObject({ ok: false, submissionState: 'pending', code: 'VIDEO_WAIT_STOPPED', taskId: 'public-task-1', videoReceipt: { phase: 'accepted' } })
    if (stopped.videoReceipt === undefined) throw new Error('Expected the original retained video receipt')
    const resumed = fixture({ resumeReceipt: stopped.videoReceipt })
    expect(await executeVideoTask(resumed.options)).toMatchObject({ ok: true, taskId: 'public-task-1' })
    expect(f.submit).toHaveBeenCalledTimes(1)
    expect(resumed.submit).not.toHaveBeenCalled()
    expect(resumed.read).toHaveBeenCalledTimes(1)
  })

  it('never repeats a disconnected submission, including recovery with an unknown receipt', async () => {
    const f = fixture({ submit: vi.fn(async () => { throw new Error('connection closed') }) })
    const unknown = await executeVideoTask(f.options)
    expect(unknown).toMatchObject({ ok: false, submissionState: 'unknown', videoReceipt: { phase: 'submitting' } })
    expect(f.read).not.toHaveBeenCalled()
    if (unknown.videoReceipt === undefined) throw new Error('Expected the original retained video receipt')
    const resumed = fixture({ resumeReceipt: unknown.videoReceipt })
    expect(await executeVideoTask(resumed.options)).toMatchObject({ submissionState: 'unknown', code: 'VIDEO_SUBMISSION_UNKNOWN' })
    expect(resumed.submit).not.toHaveBeenCalled()
    expect(resumed.read).not.toHaveBeenCalled()
  })

  it('does not poll until acceptance persistence succeeds and returns that receipt for final settlement', async () => {
    const f = fixture({ received: async (receipt) => { if (receipt.taskId !== undefined) throw new Error('disk interrupted') } })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', taskId: 'public-task-1', videoReceipt: { phase: 'accepted' } })
    expect(f.submit).toHaveBeenCalledTimes(1)
    expect(f.read).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('keeps a completed remote task queryable after local saving fails', async () => {
    const f = fixture({ save: vi.fn(async () => { throw new Error('disk unavailable') }) })
    const pending = await executeVideoTask(f.options)
    expect(pending).toMatchObject({ submissionState: 'pending', taskId: 'public-task-1' })
    if (pending.videoReceipt === undefined) throw new Error('Expected the original retained video receipt')
    const resumed = fixture({ resumeReceipt: pending.videoReceipt })
    expect(await executeVideoTask(resumed.options)).toMatchObject({ ok: true })
    expect(resumed.submit).not.toHaveBeenCalled()
    expect(resumed.save).toHaveBeenCalledTimes(1)
  })

  it('refuses a changed backend without reading or dispatching any request', async () => {
    const f = fixture({ resumeReceipt: accepted, backendFingerprint: 'b'.repeat(64) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', code: 'VIDEO_BACKEND_CHANGED' })
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.read).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each(['SUCCESS', 'succeeded', 'completed', 'succeed'])('saves confirmed %s results through the fixed task identity', async (state) => {
    const f = fixture({ resumeReceipt: accepted, read: vi.fn(async () => json({ status: state })) })
    expect(await executeVideoTask(f.options)).toMatchObject({ ok: true })
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).toHaveBeenCalledWith('public-task-1', expect.any(AbortSignal))
  })

  it.each([json({ status: 'unexpected', secret: 'private' }), json({ error: 'private' }, 403)])('preserves an accepted task when a GET cannot establish its outcome', async (response) => {
    const f = fixture({ resumeReceipt: accepted, read: vi.fn(async () => response) })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ ok: false, submissionState: 'pending', taskId: 'public-task-1' })
    expect(JSON.stringify(result)).not.toContain('private')
    expect(f.submit).not.toHaveBeenCalled()
  })

  it.each([402, 403])('preserves funding reason and submission uncertainty at HTTP%s', async (status) => {
    const submit = vi.fn(async () => json({ error: { code: 'insufficient_user_quota', type: 'new_api_error' } }, status))
    const f = fixture({ submit })
    expect(await executeVideoTask(f.options)).toMatchObject({ ok: false, submissionState: 'unknown', code: 'INSUFFICIENT_BALANCE',
      message: '余额不足，请充值；提交结果尚未确认，请先检查已有任务，不要重复提交。' })
    expect(submit).toHaveBeenCalledOnce()
    expect(f.read).not.toHaveBeenCalled()
  })

  it('keeps a known task pending while reporting a gateway funding rejection', async () => {
    const submit = vi.fn(async () => json({ task_id: 'known-original', code: 'insufficient_user_quota' }, 403))
    const f = fixture({ submit })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', taskId: 'known-original',
      code: 'INSUFFICIENT_BALANCE', message: '余额不足，请充值；原视频任务已受理，请继续查询原任务，不要重复生成。' })
    expect(submit).toHaveBeenCalledOnce()
  })

  it.each([true, false])('reports funding independently from H3 terminal proof=%s', async (proven) => {
    const receipt = { ...accepted, model: 'MiniMax-H3' }
    const read = vi.fn(async () => json({ task_id: receipt.taskId, status: 'failed',
      ...proven ? { provider_terminal_confirmed: true } : {}, failure_code: 'insufficient_user_quota',
      failure_reason: 'private gateway diagnostic', fail_reason: 'private vendor reason' }))
    const f = fixture({ resumeReceipt: receipt, read })
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ submissionState: proven ? 'failed' : 'pending', code: 'INSUFFICIENT_BALANCE',
      taskId: receipt.taskId })
    expect(result.message).toContain('余额不足，请充值')
    expect(JSON.stringify(result)).not.toContain('private')
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each(['insufficient_user_quota', 'pre_consume_token_quota_failed', 'insufficient_quota'])
  ('maps only the gateway funding code on an original terminal task: %s', async (code) => {
    const f = fixture({ resumeReceipt: accepted, read: vi.fn(async () => json({ task_id: accepted.taskId, status: 'failed',
      failure_code: code, failure_reason: 'private raw insufficient balance' })) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'failed',
      code: code === 'insufficient_user_quota' ? 'INSUFFICIENT_BALANCE' : 'TASK_FAILED' })
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('retains an accepted task when its status read reports funding failure', async () => {
    const f = fixture({ resumeReceipt: accepted, read: vi.fn(async () => json({ code: 'insufficient_user_quota' }, 402)) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', taskId: accepted.taskId,
      code: 'INSUFFICIENT_BALANCE', message: '余额不足，请充值；原视频状态尚未确认，请继续查询原任务，不要重复生成。' })
    expect(f.submit).not.toHaveBeenCalled()
  })
})

const retainedVideo: CreativeVideoReceipt = { route: '/v1/videos', model: 'video-model', phase: 'accepted',
  taskId: 'original-video', backendFingerprint: 'a'.repeat(64) }
const recoveryJson = (body: unknown, status = 200) => Response.json(body, { status })
function recoveryOptions(change: Partial<VideoTaskOptions> = {}): VideoTaskOptions {
  return { model: retainedVideo.model, route: retainedVideo.route, backendFingerprint: retainedVideo.backendFingerprint,
    signal: new AbortController().signal, submitTimeoutMs: 1000, taskTimeoutMs: 1000,
    queryTimeoutMs: 100, pollIntervalMs: 1, queryRetryLimit: 1,
    submit: vi.fn(async () => recoveryJson({ task_id: retainedVideo.taskId, status: 'queued' }, 202)),
    read: vi.fn(async () => recoveryJson({ status: 'succeeded', task_result: { videos: [{ url: 'https://media.invalid/original.mp4' }] } })),
    save: vi.fn(async () => '/artifacts/original.mp4'), received: vi.fn(async () => {}), ...change }
}

describe('single video submission and original-task recovery', () => {
  it('keeps every nonterminal provider status pending and saves the actual completed task once', async () => {
    const read = vi.fn<VideoTaskOptions['read']>()
    for (const status of ['pending', 'queued', 'processing', 'running']) read.mockResolvedValueOnce(recoveryJson({ data: { task_status: status } }))
    read.mockResolvedValueOnce(recoveryJson({ data: { task_status: 'succeeded', task_result: { videos: [{ url: 'https://media.invalid/original.mp4' }] } } }))
    const run = recoveryOptions({ read })
    expect(await executeVideoTask(run)).toMatchObject({ ok: true, submissionState: 'completed', taskId: retainedVideo.taskId,
      path: '/artifacts/original.mp4', videoReceipt: { phase: 'completed' } })
    expect(run.submit).toHaveBeenCalledOnce()
    expect(run.save).toHaveBeenCalledOnce()
    expect(run.save).toHaveBeenCalledWith(retainedVideo.taskId, expect.any(AbortSignal))
  })

  it('retains the accepted task through transient query errors and recovers only by GET', async () => {
    const first = recoveryOptions({ queryRetryLimit: 0, read: vi.fn(async () => { throw new Error('temporary network failure') }) })
    const pending = await executeVideoTask(first)
    expect(pending).toMatchObject({ ok: false, submissionState: 'pending', code: 'VIDEO_QUERY_UNAVAILABLE',
      taskId: retainedVideo.taskId, videoReceipt: { phase: 'accepted' } })
    if (pending.videoReceipt === undefined) throw new Error('Expected the accepted video task receipt before recovery')
    const resumed = recoveryOptions({ resumeReceipt: pending.videoReceipt })
    expect(await executeVideoTask(resumed)).toMatchObject({ ok: true, taskId: retainedVideo.taskId })
    expect(resumed.submit).not.toHaveBeenCalled()
    expect(resumed.read).toHaveBeenCalledWith(retainedVideo.taskId, expect.any(AbortSignal))
    expect(first.submit).toHaveBeenCalledOnce()
  })

  it('keeps a completed video recoverable after download or disk failure without a new generation', async () => {
    const first = recoveryOptions({ save: vi.fn(async () => { throw new Error('disk temporarily unavailable') }) })
    const pending = await executeVideoTask(first)
    expect(pending).toMatchObject({ ok: false, submissionState: 'pending', code: 'VIDEO_DOWNLOAD_UNAVAILABLE', taskId: retainedVideo.taskId })
    if (pending.videoReceipt === undefined) throw new Error('Expected the completed video task receipt before saving again')
    const resume = recoveryOptions({ resumeReceipt: pending.videoReceipt,
      read: vi.fn(async () => recoveryJson({ status: 'completed' })) })
    expect(await executeVideoTask(resume)).toMatchObject({ ok: true, path: '/artifacts/original.mp4' })
    expect(resume.save).toHaveBeenCalledWith(retainedVideo.taskId, expect.any(AbortSignal))
    expect(resume.submit).not.toHaveBeenCalled()
  })

  it('marks only an explicit terminal provider rejection failed and preserves submission uncertainty without an id', async () => {
    const failed = recoveryOptions({ read: vi.fn(async () => recoveryJson({ status: 'failed' })) })
    expect(await executeVideoTask(failed)).toMatchObject({ ok: false, submissionState: 'failed', code: 'TASK_FAILED', taskId: retainedVideo.taskId })
    expect(failed.save).not.toHaveBeenCalled()
    const unknown = recoveryOptions({ submit: vi.fn(async () => { throw new Error('response lost') }) })
    expect(await executeVideoTask(unknown)).toMatchObject({ ok: false, submissionState: 'unknown', code: 'VIDEO_SUBMISSION_UNKNOWN' })
    expect(unknown.submit).toHaveBeenCalledOnce()
    expect(unknown.read).not.toHaveBeenCalled()
  })
})


describe('bounded video reads and source retention', () => {
  it('retries only transient GET failures and preserves the original source during recovery', async () => {
    const origin = { sessionId: 'original-chat' as import('@deepseek-ai/dsh-session/types').SessionId, turn: 2 }
    const f = fixture({ origin })
    f.read.mockRejectedValueOnce(new Error('temporary disconnect'))
      .mockResolvedValueOnce(json({ error: 'private diagnostic' }, 503))
    const completed = await executeVideoTask(f.options)
    expect(completed).toMatchObject({ ok: true, videoReceipt: { phase: 'completed', origin } })
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.read).toHaveBeenCalledTimes(3)
    for (const call of f.read.mock.calls) expect(call).toEqual(['public-task-1', expect.any(AbortSignal)])
    const resumed = fixture({ resumeReceipt: { ...accepted, origin }, origin: { ...origin, turn: 9 } })
    expect(await executeVideoTask(resumed.options)).toMatchObject({ ok: true, videoReceipt: { origin } })
    expect(resumed.submit).not.toHaveBeenCalled()
  })

  it('stops after the finite GET retry budget without resubmitting or losing acceptance', async () => {
    const f = fixture({ queryRetryLimit: 2 })
    f.read.mockImplementation(async () => json({ error: 'private diagnostic' }, 503))
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', code: 'VIDEO_QUERY_UNAVAILABLE',
      taskId: 'public-task-1', videoReceipt: { phase: 'accepted' } })
    expect(f.read).toHaveBeenCalledTimes(3)
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('keeps an accepted task pending when preparing its recovery destination fails', async () => {
    const f = fixture({ resumeReceipt: accepted, prepare: async () => { throw new Error('destination unavailable') } })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', taskId: accepted.taskId,
      videoReceipt: accepted })
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.read).not.toHaveBeenCalled()
  })
})

describe('accepted video foreground waiting', () => {
  it.each(['queued', 'pending', 'in_queue', 'not_start', 'created', 'submitted'])('returns %s as queued and resumes the original task without a generation POST', async (state) => {
    const f = fixture({ foregroundWaitMs: 20, pollIntervalMs: 1000,
      read: vi.fn(async () => json({ data: { task_status: state.toUpperCase() } })) })
    const pending = await executeVideoTask(f.options)
    expect(pending).toMatchObject({ submissionState: 'pending', code: 'VIDEO_QUEUE_WAITING',
      taskId: 'public-task-1', videoReceipt: { phase: 'accepted' } })
    expect(pending.message).toContain('正在排队')
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.save).not.toHaveBeenCalled()
    if (pending.videoReceipt === undefined) throw new Error('Expected the accepted foreground receipt')
    const resumed = fixture({ resumeReceipt: pending.videoReceipt, foregroundWaitMs: 20 })
    expect(await executeVideoTask(resumed.options)).toMatchObject({ ok: true, taskId: pending.taskId })
    expect(resumed.submit).not.toHaveBeenCalled()
    expect(resumed.read).toHaveBeenCalledWith(pending.taskId, expect.any(AbortSignal))
  })

  it.each(['running', 'processing', 'in_progress', 'generating'])('retains %s as generating when foreground waiting ends', async (state) => {
    const f = fixture({ foregroundWaitMs: 20, pollIntervalMs: 1000,
      read: vi.fn(async () => json({ status: state })) })
    const pending = await executeVideoTask(f.options)
    expect(pending).toMatchObject({ submissionState: 'pending', code: 'VIDEO_GENERATION_PENDING', taskId: 'public-task-1' })
    expect(pending.message).toContain('正在生成')
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('bounds a stalled GET and leaves an unread accepted result unclassified', async () => {
    let querySignal: AbortSignal | undefined
    const read = vi.fn<VideoTaskOptions['read']>((_taskId, signal) => {
      querySignal = signal
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('query aborted')) }, { once: true })
      })
    })
    const f = fixture({ foregroundWaitMs: 20, queryTimeoutMs: 60_000, read })
    const pending = await executeVideoTask(f.options)
    expect(querySignal?.aborted).toBe(true)
    expect(pending).toMatchObject({ submissionState: 'pending', code: 'VIDEO_GENERATION_PENDING',
      taskId: 'public-task-1' })
    expect(pending.message).toContain('当前结果待查询')
    expect(pending.message).not.toContain('正在生成')
    expect(pending.message).not.toContain('正在排队')
    expect(f.submit).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledOnce()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('cancels a stalled GET response body at the foreground deadline', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"status":')) },
      cancel() { cancelled = true },
    })
    const f = fixture({ resumeReceipt: accepted, foregroundWaitMs: 20, queryTimeoutMs: 60_000,
      read: vi.fn(async () => new Response(body)) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending',
      code: 'VIDEO_GENERATION_PENDING', taskId: accepted.taskId })
    expect(cancelled).toBe(true)
    expect(body.locked).toBe(false)
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('retains the queued status from acceptance when the first GET stalls', async () => {
    const f = fixture({ foregroundWaitMs: 20,
      submit: vi.fn(async () => json({ id: 'public-task-1', status: 'QUEUED' }, 202)),
      read: vi.fn<VideoTaskOptions['read']>((_taskId, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { reject(new Error('query aborted')) }, { once: true })
      })) })
    const pending = await executeVideoTask(f.options)
    expect(pending).toMatchObject({ submissionState: 'pending', code: 'VIDEO_QUEUE_WAITING', taskId: 'public-task-1' })
    expect(pending.message).toContain('正在排队')
    expect(f.options.submit).toHaveBeenCalledOnce()
  })

  it('saves a queue-to-completion result before the soft deadline', async () => {
    const f = fixture({ foregroundWaitMs: 1000 })
    f.read.mockResolvedValueOnce(json({ status: 'queued' }))
      .mockResolvedValueOnce(json({ status: 'running' }))
    expect(await executeVideoTask(f.options)).toMatchObject({ ok: true, submissionState: 'completed',
      taskId: 'public-task-1', path: '/private/artifacts/video.mp4' })
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.read).toHaveBeenCalledTimes(3)
    expect(f.save).toHaveBeenCalledOnce()
  })

  it('starts the foreground budget only after the accepted submission is retained', async () => {
    const f = fixture({ foregroundWaitMs: 10, submit: vi.fn(async () => {
      await delay(30)
      return json({ id: 'public-task-1' }, 202)
    }) })
    expect(await executeVideoTask(f.options)).toMatchObject({ ok: true, submissionState: 'completed' })
    expect(f.options.submit).toHaveBeenCalledOnce()
    expect(f.read).toHaveBeenCalledOnce()
    expect(f.save).toHaveBeenCalledOnce()
  })

  it('finishes saving an already completed video without the foreground status deadline', async () => {
    const f = fixture({ foregroundWaitMs: 10, save: vi.fn<VideoTaskOptions['save']>(async (_taskId, signal) => {
      await delay(30)
      signal.throwIfAborted()
      return '/private/artifacts/saved-after-foreground.mp4'
    }) })
    expect(await executeVideoTask(f.options)).toMatchObject({ ok: true, submissionState: 'completed',
      path: '/private/artifacts/saved-after-foreground.mp4' })
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.options.save).toHaveBeenCalledOnce()
  })

  it('keeps accepted cancellation pending instead of turning it into a queue timeout', async () => {
    const controller = new AbortController()
    const f = fixture({ foregroundWaitMs: 1000, signal: controller.signal,
      read: vi.fn(async () => { controller.abort(); return json({ status: 'queued' }) }) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', code: 'VIDEO_WAIT_STOPPED',
      taskId: 'public-task-1', videoReceipt: { phase: 'accepted' } })
    expect(f.submit).toHaveBeenCalledOnce()
    expect(f.save).not.toHaveBeenCalled()
  })

  it.each([429, 502, 503])('does not claim unaccepted or queued for an HTTP %s response without a task id', async (status) => {
    const f = fixture({ foregroundWaitMs: 20,
      submit: vi.fn(async () => json({ error: { code: 'concurrency_limit_exceeded', message: 'too many tasks' } }, status)) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'unknown', code: 'VIDEO_SUBMISSION_UNKNOWN',
      videoReceipt: { phase: 'submitting' } })
    expect(f.options.submit).toHaveBeenCalledOnce()
    expect(f.read).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('does not claim queued for a successful submission without a task id', async () => {
    const f = fixture({ foregroundWaitMs: 20, submit: vi.fn(async () => json({ status: 'queued' }, 202)) })
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'unknown', code: 'NO_TASK_ID' })
    expect(f.options.submit).toHaveBeenCalledOnce()
    expect(f.read).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })
})
