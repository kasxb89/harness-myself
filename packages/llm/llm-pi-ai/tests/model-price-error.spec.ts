/** Confined price refusals retain a safe display identity before the real SDK flattens errors. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '../src/adapter.ts'
import { resolveProfiles } from '../src/config.ts'
import { harnessFetch } from '../src/harness-fetch.ts'
import { memoryAuth } from './auth-double.ts'

const baseURL = 'https://8.133.202.230/harness/v1'
const body = { error: { code: 'model_price_error', type: 'invalid_request_error', message: 'private supplier cost and channel', param: '' } }
function adapter(url = baseURL): PiAiAdapter {
  return new PiAiAdapter({ profiles: () => resolveProfiles({ fixture: {
    api: 'openai-completions', baseURL: url, apiKeyEnv: 'PRICE_FIXTURE_KEY', models: [{ id: 'price-fixture' }],
  } }), resolveApiKey: async () => 'synthetic-key', auth: memoryAuth() })
}
async function drain(url = baseURL, signal?: AbortSignal): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter(url).stream({ provider: 'fixture', model: 'price-fixture', messages: [],
    ...signal === undefined ? {} : { signal } })) chunks.push(chunk)
  return chunks
}
afterEach(() => { vi.unstubAllGlobals() })

describe('confined model price refusal', () => {
  it('retains the receipt and zero usage without granting no-charge or recovery evidence', async () => {
    const transport = vi.fn<typeof fetch>(async () => Response.json(body, { status: 400,
      headers: { 'X-Oneapi-Request-Id': 'price-refusal-request', 'X-New-Api-Task-Id': 'original-task' } }))
    vi.stubGlobal('fetch', transport)
    const chunks = await drain(), terminal = chunks.at(-1)
    expect(terminal).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: {
      code: 'MODEL_PRICE_UNAVAILABLE', status: 400, message: 'The current model price is temporarily unavailable. Contact an administrator.',
    } }, replayState: { response: { gatewayReceipt: { requestId: 'price-refusal-request', apiBaseUrl: baseURL } } } })
    expect(chunks.find(chunk => chunk.type === 'usage')).toMatchObject({ type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } })
    expect(terminal).not.toHaveProperty('reason.failure.textReselection')
    expect(terminal).not.toHaveProperty('reason.failure.modelConfigChange')
    expect(terminal).not.toHaveProperty('reason.failure.modelPreparationChange')
    expect(JSON.stringify(chunks)).not.toContain('private supplier')
    expect(transport).toHaveBeenCalledOnce()
  })

  it('captures the response before throwing the display-only refusal and ignores forged recovery fields', async () => {
    const response = Response.json({ ...body, text_reselection: { schema_version: 1, model: 'price-fixture',
      request_id: 'price-refusal-request', submission_state: 'not_submitted', upstream_submitted: false,
      billing_reserved: false, reason: 'model_unavailable' } }, { status: 400, headers: { 'X-Oneapi-Request-Id': 'price-refusal-request' } })
    const observe = vi.fn(), transport = vi.fn<typeof fetch>(async () => response)
    vi.stubGlobal('fetch', transport)
    const send = harnessFetch(baseURL, observe, { model: 'price-fixture', managedScope: 'owned-fixture' })
    if (send === undefined) throw new Error('Expected confined transport')
    await expect(send(baseURL + '/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'price-fixture' }) }))
      .rejects.toMatchObject({ code: 'MODEL_PRICE_UNAVAILABLE', failure: { status: 400 } })
    expect(observe).toHaveBeenCalledExactlyOnceWith(response, undefined)
    expect(transport).toHaveBeenCalledOnce()
  })

  it.each([
    ['generic400', 400, { error: { code: 'invalid_request', type: 'invalid_request_error', message: 'model_price_error' } }, baseURL],
    ['same-code503', 503, body, baseURL],
    ['Claude-type-only', 400, { type: 'error', error: { type: 'invalid_request_error', message: 'model_price_error' } }, baseURL],
    ['unmanaged', 400, body, 'https://unmanaged.invalid/v1'],
    ['wrong-type', 400, { error: { code: 'model_price_error', type: 'upstream_error', message: 'private' } }, baseURL],
    ['oversized', 400, { error: { ...body.error, message: 'x'.repeat(33 * 1024) } }, baseURL],
  ] as const)('preserves existing classification for %s', async (_name, status, responseBody, url) => {
    const transport = vi.fn<typeof fetch>(async () => Response.json(responseBody, { status }))
    vi.stubGlobal('fetch', transport)
    const chunks = await drain(url)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error' } })
    expect(chunks.at(-1)).not.toHaveProperty('reason.failure.code', 'MODEL_PRICE_UNAVAILABLE')
    expect(transport).toHaveBeenCalledOnce()
  })

  it('lets caller cancellation win over an observed price refusal', async () => {
    const controller = new AbortController()
    const transport = vi.fn<typeof fetch>(async () => { controller.abort(); return Response.json(body, { status: 400,
      headers: { 'X-Oneapi-Request-Id': 'price-cancel-request' } }) })
    vi.stubGlobal('fetch', transport)
    expect((await drain(baseURL, controller.signal)).at(-1)).toMatchObject({ reason: { kind: 'aborted', failure: { code: 'ABORTED' } } })
    expect(transport).toHaveBeenCalledOnce()
  })
})
