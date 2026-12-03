/** Exact Go wire bytes are consumed offline with the original fixture nonce. */
import { randomUUID, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { harnessFetch } from '../src/harness-fetch.ts'

vi.mock('node:crypto', async (original) => {
  const { randomUUID: nodeRandomUUID, ...crypto } = await original<typeof import('node:crypto')>()
  return { ...crypto, randomUUID: vi.fn(nodeRandomUUID) }
})
interface GoCase {
  readonly name: string
  readonly status: number
  readonly headers: Record<string, string>
  readonly body: string
  readonly proof_expected: boolean
  readonly billing_calls: number
  readonly provider_calls: number
  readonly request: { readonly client_attempt_id: string }
}
const bytes = readFileSync(new URL('./fixtures/text-pre-dispatch-go-http.json', import.meta.url))
const fixture = JSON.parse(bytes.toString('utf8')) as { readonly cases: readonly GoCase[]; readonly synthetic: boolean }
const nonce = 'b45cc25c-430c-43ef-bc0c-1047635cd3cd'
const baseURL = 'https://8.133.202.230/harness/v1', model = 'yunshu-flash', scope = 'synthetic-owned-account'
const version = brandString<Branded<'ModelConfigVersion'>>('a'.repeat(64))
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(randomUUID).mockReset() })

describe('actual Go pre-dispatch refusal wire', () => {
  it('retains immutable synthetic capture bytes', () => {
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('04b553e70653020624e850d06e3605865278f1778fce35ec24a7a51fb35417ec')
    expect(fixture.synthetic).toBe(true)
  })

  it.each(fixture.cases)('reads $name without making a second HTTP attempt', async (row) => {
    vi.mocked(randomUUID).mockReturnValueOnce(nonce)
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      expect(request.headers.get('X-Yunshu-Text-Attempt-Id')).toBe(nonce)
      return new Response(row.body, { status: row.status, headers: row.headers })
    })
    vi.stubGlobal('fetch', transport)
    const send = harnessFetch(baseURL, undefined, { model, managedScope: scope }, {
      baseURL, model, scope, modelConfigVersion: version, contextWindow: 32768, maxTokens: 8192,
    }, async () => true)
    if (send === undefined) throw new Error('Expected confined transport')
    const call = send(baseURL + '/chat/completions', { method: 'POST', body: JSON.stringify({ model }) })
    if (row.proof_expected) {
      expect(row.request.client_attempt_id).toBe(nonce)
      expect(row.billing_calls).toBe(0)
      expect(row.provider_calls).toBe(0)
      await expect(call).rejects.toMatchObject({ code: 'REQUEST_NOT_SUBMITTED', failure: {
        status: row.status, requestId: row.headers['X-Oneapi-Request-Id'], textRetry: { clientAttemptId: nonce, model, managedScope: scope },
      } })
    } else if (row.status >= 200 && row.status < 300) {
      // The middleware-only fixture intentionally never asserts a published model version.
      await expect(call).rejects.toMatchObject({ code: 'MODEL_CONFIG_CONFIRMATION_UNAVAILABLE' })
    } else {
      expect((await call).status).toBe(row.status)
    }
    expect(transport).toHaveBeenCalledOnce()
  })
})
