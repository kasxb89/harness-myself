import { afterEach, describe, expect, it, vi } from 'vitest'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '../src/adapter.ts'
import { resolveProfiles } from '../src/config.ts'
import { memoryAuth } from './auth-double.ts'
import { observeTransportResponse, providerTransportFailure } from '../src/transport-failure.ts'

afterEach(() => { vi.unstubAllGlobals() })

function adapter(baseURL: string) {
  return new PiAiAdapter({ profiles: () => resolveProfiles({ observed: { api: 'openai-completions', baseURL,
    models: [{ id: 'observed-model' }] } }), resolveApiKey: async () => 'synthetic-test-key', auth: memoryAuth() })
}
async function stream(baseURL: string): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter(baseURL).stream({ provider: 'observed', model: 'observed-model', messages: [] })) chunks.push(chunk)
  return chunks
}
const coded = (code: string) => new TypeError('private URL and credential diagnostic', {
  cause: Object.assign(new Error('private underlying diagnostic'), { code }),
})

describe('typed fetch and response-stream failures', () => {
  it('does not derive transport facts from messages, accessors, unknown codes, HTTP errors or cyclic causes', () => {
    let reads = 0
    const accessor = Object.defineProperty(new Error('ETIMEDOUT'), 'code', { get() { reads++; return 'ETIMEDOUT' } })
    const cycle: { cause?: unknown } = {}; cycle.cause = cycle
    for (const error of [new Error('fetch failed: ENOTFOUND'), accessor, { code: 'UNREVIEWED_NETWORK_CODE' },
      { status: 403, code: 'ECONNRESET' }, cycle]) expect(providerTransportFailure(error)).toBeUndefined()
    expect(reads).toBe(0)
  })

  it('preserves response bytes, headers and origin metadata while forwarding cancellation', async () => {
    const cancellation = vi.fn<(reason: unknown) => void>()
    const original = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array([1, 4, 9])) }, cancel: cancellation,
    }), { status: 201, headers: { 'x-oneapi-request-id': 'stream-receipt' } })
    Object.defineProperties(original, { url: { value: 'https://provider.invalid/v1' }, redirected: { value: true } })
    const failed = vi.fn(), observed = observeTransportResponse(original, failed)
    expect(observed.status).toBe(201)
    expect(observed.headers.get('x-oneapi-request-id')).toBe('stream-receipt')
    expect(observed.url).toBe(original.url)
    expect(observed.redirected).toBe(true)
    const reader = observed.body!.getReader()
    expect((await reader.read()).value).toEqual(new Uint8Array([1, 4, 9]))
    await reader.cancel('caller stopped')
    expect(cancellation).toHaveBeenCalledExactlyOnceWith('caller stopped')
    expect(failed).not.toHaveBeenCalled()
  })

  it.each([
    ['ENOTFOUND', 'NETWORK_DNS'], ['EAI_AGAIN', 'NETWORK_DNS'], ['CERT_HAS_EXPIRED', 'NETWORK_TLS'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'NETWORK_TLS'], ['ETIMEDOUT', 'TIMEOUT'],
    ['UND_ERR_HEADERS_TIMEOUT', 'TIMEOUT'], ['ECONNRESET', 'TRANSPORT'], ['UND_ERR_SOCKET', 'TRANSPORT'],
  ])('keeps observed %s facts before the SDK flattens errors (%s)', async (code, expected) => {
    for (const baseURL of ['https://8.133.202.230/harness/v1', 'https://custom-provider.invalid/v1']) {
      const transport = vi.fn<typeof fetch>(async () => { throw coded(code) })
      vi.stubGlobal('fetch', transport)
      const chunks = await stream(baseURL)
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: expected } } })
      expect(JSON.stringify(chunks)).not.toContain('private')
      expect(chunks.at(-1)).not.toHaveProperty('reason.failure.modelConfigChange')
      expect(transport).toHaveBeenCalledOnce()
    }
  })

  it('recognizes an explicit fetch timeout without changing it into caller cancellation', async () => {
    const transport = vi.fn<typeof fetch>(async () => { throw new DOMException('private timeout', 'TimeoutError') })
    vi.stubGlobal('fetch', transport)
    expect((await stream('https://custom-provider.invalid/v1')).at(-1))
      .toMatchObject({ reason: { kind: 'error', failure: { code: 'TIMEOUT' } } })
    expect(transport).toHaveBeenCalledOnce()
  })

  it('retains the original typed transport cause without exposing it in the failure payload', () => {
    const original = coded('ECONNRESET')
    const failure = providerTransportFailure(original)
    expect(failure?.cause).toBe(original)
    expect(failure?.failure.code).toBe('TRANSPORT')
    expect(JSON.stringify(failure?.failure)).not.toContain('private')
  })

  it.each([[403, 'AUTH'], [429, 'RATE_LIMIT'], [502, 'SERVER'], [503, 'SERVER'], [504, 'HTTP_REQUEST_TIMEOUT']] as const)(
    'keeps observed HTTP%s rejection distinct from connection words in its body', async (status, code) => {
      const transport = vi.fn<typeof fetch>(async () => Response.json({
        error: { message: 'upstream socket connection rejected', type: 'upstream_error' },
      }, { status }))
      vi.stubGlobal('fetch', transport)
      const chunks = await stream('https://custom-provider.invalid/v1')
      expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code, status } } })
      expect(chunks.at(-1)).not.toHaveProperty('reason.failure.textRetry')
      expect(transport).toHaveBeenCalledOnce()
    },
  )

  it('keeps an untyped failure unconfirmed instead of inferring a network cause', async () => {
    const transport = vi.fn<typeof fetch>(async () => { throw new Error('provider connection pool rejected the request') })
    vi.stubGlobal('fetch', transport)
    expect((await stream('https://custom-provider.invalid/v1')).at(-1))
      .toMatchObject({ reason: { kind: 'error', failure: { code: 'PI_AI_ERROR' } } })
    expect(transport).toHaveBeenCalledOnce()
  })

  it('retains partial output when the response ends without its terminal event and sends no second POST', async () => {
    const transport = vi.fn<typeof fetch>(async () => new Response(`data: ${JSON.stringify({
      id: 'partial-response', object: 'chat.completion.chunk', created: 0, model: 'observed-model',
      choices: [{ index: 0, delta: { content: 'retained partial output' }, finish_reason: null }],
    })}\n\n`, { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', transport)
    const chunks = await stream('https://custom-provider.invalid/v1')
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'retained partial output' }))
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'STREAM_CLOSED' } } })
    expect(chunks.at(-1)).not.toHaveProperty('reason.failure.textRetry')
    expect(transport).toHaveBeenCalledOnce()
  })

  it('retains a typed response-body socket failure without another POST', async () => {
    const transport = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
      start(controller) { controller.error(coded('UND_ERR_SOCKET')) },
    }), { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', transport)
    const chunks = await stream('https://custom-provider.invalid/v1')
    expect(chunks.at(-1)).toMatchObject({ reason: { kind: 'error', failure: { code: 'TRANSPORT' } } })
    expect(JSON.stringify(chunks)).not.toContain('private')
    expect(transport).toHaveBeenCalledOnce()
  })

  it.each([[403, 'AUTH'], [429, 'RATE_LIMIT'], [502, 'SERVER']] as const)(
    'does not call an interrupted HTTP%s rejection a network error', async (status, code) => {
      const transport = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
        start(controller) { controller.error(coded('ECONNRESET')) },
      }), { status, headers: { 'content-type': 'application/json' } }))
      vi.stubGlobal('fetch', transport)
      expect((await stream('https://custom-provider.invalid/v1')).at(-1))
        .toMatchObject({ reason: { kind: 'error', failure: { code, status } } })
      expect(transport).toHaveBeenCalledOnce()
    },
  )
})
