/** Exact settlement proofs never infer acceptance, funding or refunds from generic HTTP errors. */
import { describe, expect, it } from 'vitest'
import { h3SubmissionRejection, h3SubmissionQueryRejection, h3ProviderTerminalRejection } from '../src/video-submission-result.ts'
import notSentContract from './fixtures/h3-not-sent-contract.json' with { type: 'json' }
import terminalContract from './fixtures/h3-terminal-api-contract.json' with { type: 'json' }
import refusals from './fixtures/media-submission-rejected-synthetic.json' with { type: 'json' }

const capacity = { code: 'h3_account_capacity_exhausted', data: null, submission_state: 'not_submitted', retryable: false, resubmittable: true }
const refunded = { code: 'h3_upstream_auth_rejected', data: null, submission_state: 'failed', id: 'original-h3-task', task_id: 'original-h3-task',
  refund_confirmed: true, retryable: false, resubmittable: false }
const terminal = terminalContract.fixtures.find(entry => entry.name === 'canonical_get_confirmed_provider_failure')
if (terminal === undefined || typeof terminal.body.task_id !== 'string') throw new Error('Expected the actual provider-terminal fixture')
const terminalTaskId = terminal.body.task_id

describe('H3 upstream quota reason', () => {
  const reason = 'H3 积分余额不足'
  const hint = '上游H3服务积分不足，请联系平台处理'

  it.each(['top', 'nested'])('shows only the safe reason after complete canonical terminal validation: %s', (location) => {
    const body = { ...terminal.body, fail_reason: reason }
    const result = h3ProviderTerminalRejection('MiniMax-H3', 200, location === 'top' ? body : { data: body }, terminalTaskId, true)
    expect(result).toMatchObject({ code: 'PROVIDER_TASK_FAILED', submissionState: 'failed', taskId: terminalTaskId })
    expect(result?.message).toContain(hint)
    expect(result?.message).not.toMatch(/请充值|重新提交/u)
    expect(result?.message).toContain('不代表退款已确认')
  })

  it('keeps the old default and noncanonical terminal classification without the new reason', () => {
    const body = { ...terminal.body, fail_reason: reason }
    for (const result of [h3ProviderTerminalRejection('MiniMax-H3', 200, body, terminalTaskId),
      h3ProviderTerminalRejection('MiniMax-H3', 200, body, terminalTaskId, false)]) {
      expect(result).toMatchObject({ code: 'PROVIDER_TASK_FAILED', submissionState: 'failed' })
      expect(result?.message).not.toContain(hint)
    }
  })

  it.each([
    { fail_reason: 'H3 积分余额不足 ' }, { fail_reason: 'private 4002' }, { fail_reason: ['H3 积分余额不足'] },
    { fail_reason: reason, data: { task_id: terminalTaskId, status: 'FAILURE', fail_reason: 'other reason' } },
    { fail_reason: undefined, data: { fail_reason: reason } },
    { fail_reason: undefined, error: { fail_reason: reason, code: 4002 } },
  ])('does not infer a reason from conflicting, unbound or private diagnostic fields %j', (patch) => {
    const result = h3ProviderTerminalRejection('MiniMax-H3', 200, { ...terminal.body, ...patch }, terminalTaskId, true)
    expect(result).toMatchObject({ code: 'PROVIDER_TASK_FAILED', submissionState: 'failed' })
    expect(result?.message).not.toContain(hint)
    expect(result?.message).not.toMatch(/private|4002|other reason/u)
  })

  it.each([
    { status: 'UNKNOWN' }, { provider_terminal_confirmed: undefined }, { task_id: 'another-task' },
    { model: 'another-model' }, { data: { task_id: 'another-task', fail_reason: reason } },
  ])('never turns a partial or mismatched task into a reason-backed failure %j', (patch) => {
    expect(h3ProviderTerminalRejection('MiniMax-H3', 200, { ...terminal.body, fail_reason: reason, ...patch }, terminalTaskId, true))
      .toBeUndefined()
  })

  it.each([202, 400, 401, 500])('does not use the reason through HTTP %s', (httpStatus) => {
    expect(h3ProviderTerminalRejection('MiniMax-H3', httpStatus, { ...terminal.body, fail_reason: reason }, terminalTaskId, true))
      .toBeUndefined()
  })
})

describe('H3 reference aspect ratios', () => {
  const model = 'MiniMax-H3'
  const detail = { kind: 'image', index: 2, content_index: 4, width: 300, height: 100 }
  const preflight = { ...notSentContract.notCharged.body, code: 'h3_material_aspect_ratio_invalid', material_error: detail }
  const video = refusals.cases.video.body
  const rejected = { ...video, model, resubmittable: false, failure_code: 'h3_upstream_material_rejected',
    media_submission_receipt: { ...video.media_submission_receipt, model, resubmittable: false, rejection_reason: 'upstream_create_rejected' },
    message: 'private diagnostic', material_error: detail }

  it('reports the measured image position independently of prompt text and retains the no-charge proof', () => {
    const result = h3SubmissionRejection(model, 400, preflight)
    expect(result).toMatchObject({ code: preflight.code, taskId: preflight.id, submissionState: 'not_submitted', upstreamSubmitted: false })
    expect(result?.message).toBe('第2张图片（300×100 像素）的宽高比超出范围。请将参考素材的宽高比（宽÷高）调整到 0.4～2.5 之间，可裁剪或补边。原视频请求未发送至上游且未扣费；原任务记录保留，不会自动重新生成。')
  })

  it('identifies a tall video by its video index', () => {
    const material = { ...detail, kind: 'video', index: 1, width: 100, height: 300 }
    expect(h3SubmissionRejection(model, 400, { ...preflight, material_error: material })?.message)
      .toContain('第1段视频（100×300 像素）')
  })

  it.each([
    { index: 0 }, { index: 5 }, { index: '1' }, { content_index: -1 }, { content_index: undefined }, { kind: 'text' },
    { width: 'private' }, { height: 0 }, { width: 1.5 }, { width: 40 }, { width: 250 }, { width: 100 },
  ])('gives only general advice for inconsistent measurements %j', (patch) => {
    const result = h3SubmissionRejection(model, 400, { ...preflight, material_error: { ...detail, ...patch } })
    expect(result?.message).toMatch(/0\.4～2\.5.*未扣费/u)
    expect(result?.message).not.toMatch(/第|像素|private/u)
  })

  it('does not use the error message or a partial receipt to confirm a charge or refusal', () => {
    expect(h3SubmissionRejection(model, 400, { ...preflight, billing_state: undefined })).toBeUndefined()
    expect(h3SubmissionRejection(model, 400, { ...preflight, model: 'other' })).toBeUndefined()
    expect(h3SubmissionRejection(model, 502, preflight)).toBeUndefined()
    expect(h3SubmissionRejection(model, 400, { ...preflight, code: 'other', message: 'aspect ratio' })?.message).not.toContain('宽高比')
    expect(h3SubmissionRejection(model, 400, { ...rejected, refund_confirmed: false })).toBeUndefined()
    expect(h3SubmissionRejection(model, 400, { ...rejected, failure_code: undefined })?.message).not.toContain('宽高比')
  })

  it('keeps the original unsent receipt on GET without guessing an image number', () => {
    const body = { model, task_id: preflight.id, status: 'FAILURE', failure_code: preflight.code,
      submission_receipt: notSentContract.receipt, fail_reason: 'private diagnostic' }
    const result = h3SubmissionQueryRejection(model, 200, body, preflight.id)
    expect(result?.message).toMatch(/0\.4～2\.5.*未扣费/u)
    expect(result?.message).not.toMatch(/第|像素|private/u)
    expect(h3SubmissionQueryRejection(model, 200, { ...body, media_kind: 'image' }, preflight.id)).toBeUndefined()
    expect(h3SubmissionQueryRejection(model, 200, { ...body, submission_receipt: undefined }, preflight.id)).toBeUndefined()
  })

  it('shows the ratio and confirmed refund on the verified POST and original GET without naming a file', () => {
    const query = { model, task_id: rejected.id, media_kind: 'video', status: 'FAILURE', failure_code: rejected.failure_code,
      media_submission_receipt: rejected.media_submission_receipt, fail_reason: 'private diagnostic' }
    for (const result of [h3SubmissionRejection(model, 400, rejected), h3SubmissionQueryRejection(model, 200, query, rejected.id)]) {
      expect(result).toMatchObject({ taskId: rejected.id, code: 'media_submission_rejected', upstreamSubmitted: true })
      expect(result?.message).toMatch(/0\.4～2\.5.*退款已确认.*不会自动重新生成/u)
      expect(result?.message).not.toMatch(/第|像素|private/u)
    }
    expect(h3SubmissionQueryRejection(model, 200, query, 'wrong-task')).toBeUndefined()
    expect(h3SubmissionQueryRejection(model, 200, { ...query, status: 'UNKNOWN' }, rejected.id)).toBeUndefined()
  })
})

describe('strict H3 submission settlement proofs', () => {
  it('adds a safe recharge reason to an original never-sent GET proof without replacing its settlement facts', () => {
    const taskId = notSentContract.receipt.id
    const result = h3SubmissionQueryRejection('MiniMax-H3', 200, { task_id: taskId, status: 'FAILURE',
      submission_receipt: notSentContract.receipt, failure_code: 'insufficient_user_quota', failure_reason: 'private detail' }, taskId)
    expect(result).toMatchObject({ code: 'INSUFFICIENT_BALANCE', taskId, submissionState: 'not_submitted' })
    expect(result?.message).toContain('余额不足，请充值')
    expect(result?.message).toContain('未发送至上游且未扣费')
    expect(result?.message).not.toContain('private')
  })

  it('recognizes the actual provider terminal without claiming a refund or permitting another submission', () => {
    expect(h3ProviderTerminalRejection('MiniMax-H3', terminal.http_status, terminal.body, terminalTaskId))
      .toMatchObject({ code: 'PROVIDER_TASK_FAILED', submissionState: 'failed', taskId: terminalTaskId })
    expect(h3SubmissionQueryRejection('MiniMax-H3', terminal.http_status, terminal.body, terminalTaskId)).toBeUndefined()
  })

  it.each([
    { provider_terminal_confirmed: undefined }, { provider_terminal_confirmed: false }, { provider_terminal_confirmed: 'true' },
    { task_id: undefined }, { task_id: 'another-task' }, { id: 'another-task' }, { id: 1 },
    { status: 'UNKNOWN' }, { status: 'SUCCESS' }, { task_status: 'running' }, { resubmittable: true }, { object: 'response' },
    { submission_receipt: null }, { data: { provider_terminal_confirmed: true } }, { data: { task_id: 'another-task' } },
    { model: 'another-model' }, { media_kind: 'image' }, { data: { model: 'another-model' } }, { data: { media_kind: 'image' } },
  ])('does not terminalize a partial or conflicting provider marker %j', (patch) => {
    expect(h3ProviderTerminalRejection('MiniMax-H3', 200, { ...terminal.body, ...patch }, terminalTaskId)).toBeUndefined()
  })

  it.each(['model_5', 'minimax-h3', undefined])('does not apply provider confirmation to model %s', (model) => {
    expect(h3ProviderTerminalRejection(model, 200, terminal.body, terminalTaskId)).toBeUndefined()
  })

  it.each([202, 401, 403, 404, 429, 500])('does not trust a provider marker through HTTP %s', (httpStatus) => {
    expect(h3ProviderTerminalRejection('MiniMax-H3', httpStatus, terminal.body, terminalTaskId)).toBeUndefined()
  })

  it('keeps conflicting financial and provider-terminal proofs unresolved', () => {
    const value = { ...terminal.body, task_id: notSentContract.receipt.id, submission_receipt: notSentContract.receipt }
    expect(h3ProviderTerminalRejection('MiniMax-H3', 200, value, notSentContract.receipt.id)).toBeUndefined()
    expect(h3SubmissionQueryRejection('MiniMax-H3', 200, value, notSentContract.receipt.id)).toBeUndefined()
  })

  it.each([notSentContract.notCharged, notSentContract.refunded])('retains business code and original platform id for an unsent HTTP $httpStatus attempt', ({ httpStatus, body }) => {
    const rejection = h3SubmissionRejection('MiniMax-H3', httpStatus, body)
    expect(rejection).toMatchObject({ code: body.code === 'insufficient_user_quota' ? 'INSUFFICIENT_BALANCE' : body.code,
      submissionState: 'not_submitted', taskId: body.id })
    if (body.code === 'insufficient_user_quota') expect(rejection?.message).toContain('余额不足，请充值')
    expect(rejection?.message).not.toContain('private')
  })

  it.each(['submission_code', 'submission_state', 'billing_state', 'upstream_submitted', 'retryable', 'resubmittable', 'id', 'task_id'])('requires the complete unsent proof field %s', (key) => {
    const body = Object.fromEntries(Object.entries(notSentContract.notCharged.body).filter(([field]) => field !== key))
    expect(h3SubmissionRejection('MiniMax-H3', 403, body)).toBeUndefined()
    expect(h3SubmissionQueryRejection('MiniMax-H3', 200, { submission_receipt: body }, 'h3-unsent-original')).toBeUndefined()
  })

  it.each([
    { submission_code: 'not_sent' }, { submission_state: 'unknown' }, { billing_state: 'unknown' },
    { upstream_submitted: true }, { upstream_submitted: 'false' }, { retryable: true }, { resubmittable: false },
    { billing_state: 'refunded' }, { billing_state: 'refunded', refund_confirmed: false },
    { refund_confirmed: true }, { id: 'another-task' }, { id: 'sk-private', task_id: 'sk-private' },
    { id: '../task', task_id: '../task' }, { code: 'private diagnostic with spaces' }, { data: { task_id: 'another-task' } },
    { error: { code: 'conflicting_code' } },
  ])('does not settle an incomplete or conflicting unsent POST proof %j', (patch) => {
    expect(h3SubmissionRejection('MiniMax-H3', 403, { ...notSentContract.notCharged.body, ...patch })).toBeUndefined()
  })

  it.each([200, 201, 202, 302])('does not accept an unsent POST proof over HTTP %s', (status) => {
    expect(h3SubmissionRejection('MiniMax-H3', status, notSentContract.notCharged.body)).toBeUndefined()
  })

  it('accepts original-id native and generic GET proofs without following receipt-supplied recovery paths', () => {
    const receipt = { ...notSentContract.receipt, recovery: { method: 'POST', path: 'https://untrusted.invalid/generate' } }
    for (const body of [{ id: receipt.id, status: 'UNKNOWN', submission_receipt: receipt },
      { data: { task_id: receipt.id, status: 'FAILURE', submission_receipt: receipt } }]) {
      expect(h3SubmissionQueryRejection('MiniMax-H3', 200, body, receipt.id))
        .toMatchObject({ code: 'H3_SUBMISSION_NOT_SENT', taskId: receipt.id, submissionState: 'not_submitted' })
    }
  })

  it.each([
    { id: 'another-task' }, { task_id: 'another-task' },
    { data: { id: 'another-task' } }, { data: { submission_receipt: notSentContract.receipt } },
    { submission_receipt: { ...notSentContract.receipt, id: 'another-task', task_id: 'another-task' } },
    { submission_receipt: { ...notSentContract.receipt, billing_state: 'refunded', refund_confirmed: false } },
  ])('keeps conflicting original-task GET evidence unresolved: %j', (patch) => {
    expect(h3SubmissionQueryRejection('MiniMax-H3', 200,
      { id: 'h3-unsent-original', submission_receipt: notSentContract.receipt, ...patch }, 'h3-unsent-original')).toBeUndefined()
  })

  it.each([401, 403, 404, 429, 500, 502])('never settles an original-task GET through HTTP %s', (status) => {
    expect(h3SubmissionQueryRejection('MiniMax-H3', status,
      { submission_receipt: notSentContract.receipt }, 'h3-unsent-original')).toBeUndefined()
  })

  it('recognizes admission rejection without inventing a task, and confirmed refund with its exact original id', () => {
    expect(h3SubmissionRejection('MiniMax-H3', 429, capacity)).toMatchObject({ code: 'H3_ACCOUNT_CAPACITY_EXHAUSTED', submissionState: 'not_submitted' })
    expect(h3SubmissionRejection('MiniMax-H3', 429, capacity)).not.toHaveProperty('taskId', expect.any(String))
    expect(h3SubmissionRejection('MiniMax-H3', 502, refunded)).toMatchObject({ code: 'H3_UPSTREAM_AUTH_REJECTED', submissionState: 'failed', taskId: 'original-h3-task' })
  })

  it.each([
    { code: 'busy' }, { submission_state: 'unknown' }, { data: undefined }, { data: {} }, { retryable: true },
    { retryable: undefined }, { resubmittable: false }, { resubmittable: undefined }, { id: 'unexpected-task' }, { task_id: 'unexpected-task' },
  ])('does not trust incomplete or conflicting capacity proof %j', (patch) => {
    expect(h3SubmissionRejection('MiniMax-H3', 429, { ...capacity, ...patch })).toBeUndefined()
  })

  it.each([
    { code: 'upstream_error' }, { submission_state: 'unknown' }, { data: undefined }, { data: {} },
    { refund_confirmed: false }, { refund_confirmed: undefined }, { refund_confirmed: 'true' }, { retryable: true },
    { retryable: undefined }, { resubmittable: true }, { resubmittable: undefined }, { id: undefined }, { task_id: undefined },
    { id: 'different-task' }, { id: 'sk-private', task_id: 'sk-private' }, { id: '../private', task_id: '../private' },
  ])('does not trust incomplete or conflicting refund proof %j', (patch) => {
    expect(h3SubmissionRejection('MiniMax-H3', 502, { ...refunded, ...patch })).toBeUndefined()
  })

  it.each([200, 202, 400, 401, 403, 408, 500, 503])('does not take a body-provided proof as HTTP %s settlement', (status) => {
    expect(h3SubmissionRejection('MiniMax-H3', status, capacity)).toBeUndefined()
    expect(h3SubmissionRejection('MiniMax-H3', status, refunded)).toBeUndefined()
  })

  it.each([undefined, 'model_5', 'minimax-h3'])('does not apply H3 settlement to model %s', (model) => {
    expect(h3SubmissionRejection(model, 429, capacity)).toBeUndefined()
    expect(h3SubmissionRejection(model, 502, refunded)).toBeUndefined()
  })
})
