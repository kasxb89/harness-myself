/** Confined chat transport accepts only a nonce-bound host refusal. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { harnessFetch } from '../src/harness-fetch.ts'

const baseURL = 'https://8.133.202.230/harness/v1', model = 'yunshu-flash', scope = 'synthetic-owned-account'
const version = brandString<Branded<'ModelConfigVersion'>>('a'.repeat(64))
const identity = { baseURL, model, scope, modelConfigVersion: version, contextWindow: 32768, maxTokens: 8192 }
const requestId = 'safe-refusal-1'
function refusal(request: Request, mutation?: string): Response {
  const headers = new Headers({ 'X-Oneapi-Request-Id': requestId, 'X-Yunshu-Text-Result': 'rejected-before-dispatch' })
  const proof: Record<string, unknown> = { schema_version: 1, client_attempt_id: request.headers.get('X-Yunshu-Text-Attempt-Id'),
    request_id: requestId, submission_state: 'not_submitted', upstream_submitted: false, billing_reserved: false, reason: 'system_overloaded' }
  if (mutation === 'missing-result') headers.delete('X-Yunshu-Text-Result')
  if (mutation === 'wrong-result') headers.set('X-Yunshu-Text-Result', 'unconfirmed')
  if (mutation === 'missing-request-id') headers.delete('X-Oneapi-Request-Id')
  if (mutation === 'task-id') headers.set('X-New-Api-Task-Id', 'accepted-task')
  if (mutation === 'wrong-nonce') proof.client_attempt_id = '00605efb-452e-4e06-9281-dfb16d2ab540'
  if (mutation === 'wrong-request-id') proof.request_id = 'different-request'
  if (mutation === 'submitted') proof.upstream_submitted = true
  if (mutation === 'funded') proof.billing_reserved = true
  if (mutation === 'extra-field') proof.retry = true
  if (mutation === 'wrong-reason') proof.reason = 'rate_limited'
  const body: Record<string, unknown> = { error: { code: 'system_cpu_overloaded', message: 'synthetic refusal' }, text_retry: proof }
  if (mutation === 'missing-proof') delete body.text_retry
  if (mutation === 'extra-envelope') body.accepted = true
  return Response.json(body, { status: mutation === 'wrong-status' ? 500 : 503, headers })
}
function send() {
  const result = harnessFetch(baseURL, undefined, { model, managedScope: scope }, identity, async () => true)
  if (result === undefined) throw new Error('Expected confined transport')
  return result
}
afterEach(() => { vi.unstubAllGlobals() })

describe('request-bound pre-dispatch refusal', () => {
  it('opts in with a fresh UUID and retains exact zero-dispatch evidence', async () => {
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      expect(request.headers.get('X-Yunshu-Text-Retry')).toBe('1')
      expect(request.headers.get('X-Yunshu-Text-Attempt-Id')).toMatch(/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u)
      return refusal(request)
    })
    vi.stubGlobal('fetch', transport)
    await expect(send()(baseURL + '/chat/completions', { method: 'POST', body: JSON.stringify({ model }) }))
      .rejects.toMatchObject({ code: 'REQUEST_NOT_SUBMITTED', failure: { status: 503, requestId,
        textRetry: { model, managedScope: scope, origin: 'https://8.133.202.230', reason: 'system_overloaded' } } })
    expect(transport).toHaveBeenCalledOnce()
  })

  it.each(['missing-result', 'wrong-result', 'missing-request-id', 'task-id', 'wrong-nonce', 'wrong-request-id',
    'submitted', 'funded', 'extra-field', 'wrong-reason', 'missing-proof', 'extra-envelope', 'wrong-status'])(
    'grants no recovery for %s', async (mutation) => {
      const transport = vi.fn<typeof fetch>(async (input, init) => refusal(new Request(input, init), mutation))
      vi.stubGlobal('fetch', transport)
      const response = await send()(baseURL + '/chat/completions', { method: 'POST', body: JSON.stringify({ model }) })
      expect(response.status).toBe(mutation === 'wrong-status' ? 500 : 503)
      expect(transport).toHaveBeenCalledOnce()
    },
  )
})
