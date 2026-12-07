import { afterEach, describe, expect, it, vi } from 'vitest'
import { LlmError, markAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '../src/adapter.ts'
import { resolveProfiles } from '../src/config.ts'
import { memoryAuth } from './auth-double.ts'
import { observeTransportResponse, providerTransportFailure } from '../src/transport-failure.ts'

const sdkThrow = vi.hoisted((): { failure: Error | undefined; terminalEof: boolean } => ({ failure: undefined, terminalEof: false }))
vi.mock('../src/stream.ts', async (original) => {
  const actual = await original<typeof import('../src/stream.ts')>()
  return { ...actual, async * toStreamChunks(...args: Parameters<typeof actual.toStreamChunks>) {
    const [events, ...options] = args
    async function* source() {
      for await (const event of events) {
        if (sdkThrow.terminalEof && (event.type === 'done' || event.type === 'error')) return
        yield event
      }
    }
    for await (const chunk of actual.toStreamChunks(source(), ...options)) {
      if (chunk.type === 'finish' && sdkThrow.failure !== undefined) throw sdkThrow.failure
      yield chunk
    }
  } }
})

afterEach(() => { sdkThrow.failure = undefined; sdkThrow.terminalEof = false; vi.unstubAllGlobals() })

function adapter(baseURL: string) {
  return new PiAiAdapter({ profiles: () => resolveProfiles({ observed: { api: 'openai-completions', baseURL,
    models: [{ id: 'observed-model' }] } }), resolveApiKey: async () => 'synthetic-test-key', auth: memoryAuth() })
}
async function stream(baseURL: string, agentLoop = false, signal?: AbortSignal): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  const options: GenerateOptions = { provider: 'observed', model: 'observed-model', messages: [],
    ...signal === undefined ? {} : { signal } }
  for await (const chunk of adapter(baseURL).stream(agentLoop ? markAgentLoopRequest(options) : options)) chunks.push(chunk)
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

describe('Agent-loop SDK throws after an observed request failure', () => {
  it.each([
    { partial: false, agentLoop: false }, { partial: true, agentLoop: false },
    { partial: false, agentLoop: true }, { partial: true, agentLoop: true },
  ])('keeps genuine event-source EOF partial=$partial agentLoop=$agentLoop in its request path', async ({ partial, agentLoop }) => {
    sdkThrow.terminalEof = true
    const frames = [
      { choices: [{ index: 0, delta: { role: 'assistant', content: partial ? 'retained partial output' : '' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ]
    const transport = vi.fn<typeof fetch>(async () => new Response(
      frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    ))
    vi.stubGlobal('fetch', transport)
    const chunks: StreamChunk[] = []
    const options: GenerateOptions = { provider: 'observed', model: 'observed-model', messages: [] }
    const drain = async (): Promise<void> => {
      for await (const chunk of adapter('https://8.133.202.230/harness/v1').stream(
        agentLoop ? markAgentLoopRequest(options) : options,
      )) chunks.push(chunk)
    }

    if (agentLoop) {
      await drain()
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'STREAM_CLOSED' } } })
      expect(chunks.at(-1)).not.toHaveProperty('reason.failure.status')
      expect(chunks.at(-1)).not.toHaveProperty('reason.failure.textRetry')
      expect(chunks.at(-1)).not.toHaveProperty('replayState.response.gatewayReceipt')
      expect(chunks.filter(chunk => chunk.type === 'finish')).toHaveLength(1)
    } else {
      await expect(drain()).rejects.toMatchObject({ code: 'STREAM_CLOSED' })
      expect(chunks.some(chunk => chunk.type === 'finish')).toBe(false)
    }
    expect(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'retained partial output')).toBe(partial)
    expect(transport).toHaveBeenCalledOnce()
  })

  it.each([[403, 'AUTH'], [502, 'SERVER']] as const)(
    'retains observed HTTP%s when the real event source closes without its error event', async (status, code) => {
      sdkThrow.terminalEof = true
      const transport = vi.fn<typeof fetch>(async () => Response.json({ error: { message: 'rejected' } }, { status }))
      vi.stubGlobal('fetch', transport)

      expect((await stream('https://8.133.202.230/harness/v1', true)).at(-1))
        .toMatchObject({ reason: { kind: 'error', failure: { code, status } } })
      expect(transport).toHaveBeenCalledOnce()
    },
  )

  it('does not treat a pre-dispatch STREAM_CLOSED defect as an observed stream ending', async () => {
    const original = new LlmError('local context defect', 'STREAM_CLOSED')
    const message = Object.defineProperty({}, 'content', { get() { throw original } })
    const transport = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', transport)
    const drain = async (): Promise<void> => {
      for await (const _chunk of adapter('https://8.133.202.230/harness/v1').stream(markAgentLoopRequest({
        provider: 'observed', model: 'observed-model', messages: [message as never],
      }))) { /* Fail before dispatch. */ }
    }

    await expect(drain()).rejects.toBe(original)
    expect(transport).not.toHaveBeenCalled()
  })

  it.each([['ENOTFOUND', 'NETWORK_DNS'], ['CERT_HAS_EXPIRED', 'NETWORK_TLS'], ['ECONNRESET', 'TRANSPORT']] as const)(
    'delivers observed %s as a terminal failure without requiring response headers', async (code, expected) => {
      const original = coded(code)
      sdkThrow.failure = new Error('SDK iteration failed after fetch')
      const transport = vi.fn<typeof fetch>(async () => { throw original })
      vi.stubGlobal('fetch', transport)

      const chunks = await stream('https://8.133.202.230/harness/v1', true)
      expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: expected } } })
      expect(chunks.at(-1)).not.toHaveProperty('reason.failure.status')
      expect(chunks.at(-1)).not.toHaveProperty('reason.failure.requestId')
      expect(chunks.at(-1)).not.toHaveProperty('reason.failure.textRetry')
      expect(chunks.at(-1)).not.toHaveProperty('replayState.response.gatewayReceipt')
      expect(JSON.stringify(chunks)).not.toContain('private')
      expect(transport).toHaveBeenCalledOnce()
    },
  )

  it('retains streamed text before a typed reader failure and terminal SDK throw', async () => {
    sdkThrow.failure = new Error('SDK iteration failed after partial output')
    let interrupt: (() => void) | undefined
    const transport = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
          id: 'partial-response', object: 'chat.completion.chunk', created: 0, model: 'observed-model',
          choices: [{ index: 0, delta: { content: 'retained partial output' }, finish_reason: null }],
        })}\n\n`))
        interrupt = () => { controller.error(coded('UND_ERR_SOCKET')) }
      },
    }), { headers: { 'content-type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', transport)
    const chunks: StreamChunk[] = []
    for await (const chunk of adapter('https://8.133.202.230/harness/v1').stream(markAgentLoopRequest({
      provider: 'observed', model: 'observed-model', messages: [],
    }))) {
      chunks.push(chunk)
      if (chunk.type === 'text-delta') interrupt?.()
    }

    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'retained partial output' }))
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT' } } })
    expect(chunks.filter(chunk => chunk.type === 'finish')).toHaveLength(1)
    expect(transport).toHaveBeenCalledOnce()
  })

  it.each([[403, 'AUTH'], [408, 'HTTP_REQUEST_TIMEOUT'], [502, 'SERVER']] as const)(
    'keeps observed HTTP%s ahead of typed words on the later SDK throw', async (status, code) => {
      sdkThrow.failure = coded('ENOTFOUND')
      const transport = vi.fn<typeof fetch>(async () => Response.json({ error: { message: 'rejected' } }, { status }))
      vi.stubGlobal('fetch', transport)

      expect((await stream('https://8.133.202.230/harness/v1', true)).at(-1))
        .toMatchObject({ reason: { kind: 'error', failure: { code, status } } })
      expect(transport).toHaveBeenCalledOnce()
    },
  )

  it('keeps caller cancellation out of automatic request recovery', async () => {
    const controller = new AbortController()
    const original = new Error('SDK cancelled')
    sdkThrow.failure = original
    const transport = vi.fn<typeof fetch>(async () => {
      controller.abort('caller stopped')
      throw coded('ECONNRESET')
    })
    vi.stubGlobal('fetch', transport)

    await expect(stream('https://8.133.202.230/harness/v1', true, controller.signal))
      .rejects.toMatchObject({ code: 'ABORTED', cause: original })
    expect(transport).toHaveBeenCalledOnce()
  })

  it('keeps an unbranded SDK caller on its existing typed throw path', async () => {
    const original = coded('ENOTFOUND')
    sdkThrow.failure = new Error('SDK iteration failed after fetch')
    const transport = vi.fn<typeof fetch>(async () => { throw original })
    vi.stubGlobal('fetch', transport)

    await expect(stream('https://8.133.202.230/harness/v1')).rejects.toMatchObject({ code: 'NETWORK_DNS', cause: original })
    expect(transport).toHaveBeenCalledOnce()
  })

  it.each([new Error('SDK parser failed'), new LlmError('owner changed', 'MODEL_CONFIG_CHANGED')])(
    'does not convert an unobserved SDK or owner defect into a recoverable finish (%s)', async (original) => {
      sdkThrow.failure = original
      const transport = vi.fn<typeof fetch>(async () => Response.json({ error: { message: 'unclassified failure' } }, { status: 200 }))
      vi.stubGlobal('fetch', transport)

      await expect(stream('https://8.133.202.230/harness/v1', true)).rejects.toBe(original)
      expect(transport).toHaveBeenCalledOnce()
    },
  )
})
