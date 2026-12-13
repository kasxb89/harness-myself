/** Managed chat compression preserves the exact SDK body and the single dispatch decision. */
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '../src/adapter.ts'
import { resolveProfiles } from '../src/config.ts'
import { harnessFetch } from '../src/harness-fetch.ts'
import { memoryAuth } from './auth-double.ts'
import { textEvents } from './mock-server.ts'

const provider = 'yunshu-local', baseURL = 'https://8.133.202.230/harness/v1'
const url = baseURL + '/chat/completions', scope = 'synthetic-upload', model = 'yunshu-flash'
const version = brandString<Branded<'ModelConfigVersion'>>('a'.repeat(64))
const identity = { baseURL, model, scope, modelConfigVersion: version, contextWindow: 262144, maxTokens: 8192 }
const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8' }
const receipt = { 'X-Yunshu-Model-Config-Version': version }
const text = '确认工具结果，保留附件。'.repeat(4096)
const pixels = createHash('shake256', { outputLength: 128 * 1024 }).update('synthetic only').digest('base64')
const body = JSON.stringify({ model, messages: [{ role: 'user', content: [
  { type: 'text', text }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + pixels } },
] }], stream: true })

function managed(authorize = async () => true, endpoint = baseURL) {
  const send = harnessFetch(endpoint, undefined, { model, managedScope: scope }, { ...identity, baseURL: endpoint }, authorize)
  if (send === undefined) throw new Error('Missing managed transport')
  return send
}

afterEach(() => { vi.unstubAllGlobals() })

describe('managed chat upload', () => {
  it('compresses the actual OpenAI SDK JSON and completes the original stream exactly once', async () => {
    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      requests.push(new Request(input, init))
      return new Response(textEvents.map(value => `data: ${value}\n\n`).join(''), {
        headers: { ...receipt, 'content-type': 'text/event-stream' },
      })
    }))
    const profiles = resolveProfiles({ [provider]: { api: 'openai-completions', baseURL, managedLimitsScope: scope,
      compat: { maxTokensField: 'max_tokens' }, models: [{ id: model, managedLimits: { scope, authoritative: true,
        modelConfigVersion: version, contextWindow: 262144, maxTokens: 8192 } }] } })
    const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => 'synthetic',
      authorizeModelConfig: async () => true, auth: memoryAuth() })
    const messages = [createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })]
    const chunks = []
    for await (const chunk of adapter.stream({ provider, model, messages })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(requests).toHaveLength(1)
    const [request] = requests
    if (request === undefined) throw new Error('Expected SDK dispatch')
    expect(request.url).toBe(url)
    expect(request.headers.get('content-encoding')).toBe('gzip')
    const payload = gunzipSync(await request.arrayBuffer())
    expect(JSON.parse(payload.toString('utf8'))).toMatchObject({
      model, messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    })
  })

  it('ships the first and latest read in full while keeping every tool call on the original stream', async () => {
    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
      requests.push(new Request(input, init))
      return new Response(textEvents.map(value => `data: ${value}\n\n`).join(''), {
        headers: { ...receipt, 'content-type': 'text/event-stream' },
      })
    }))
    const profiles = resolveProfiles({ [provider]: { api: 'openai-completions', baseURL, managedLimitsScope: scope,
      repeatedToolResultMinBytes: 8192, compat: { maxTokensField: 'max_tokens' },
      models: [{ id: model, managedLimits: { scope, authoritative: true,
        modelConfigVersion: version, contextWindow: 262144, maxTokens: 8192 } }] } })
    const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => 'synthetic',
      authorizeModelConfig: async () => true, auth: memoryAuth() })
    const messages = [
      createUserMessage({ content: [{ type: 'text', text: 'inspect notes' }], source: { kind: 'user' } }),
      ...['first', 'repeat', 'latest'].flatMap(id => [
        createAssistantMessage({
          content: [{ type: 'tool-call', id: ToolCallId(id), name: 'read', arguments: '{"file_path":"notes.txt"}' }],
          source: { provider, model, replayState: {
            response: { provider, model, kind: 'pi-ai', version: 2, api: 'openai-completions', stopReason: 'toolUse' },
            blocks: [{ type: 'tool-call' }],
          } },
        }),
        createToolResultMessage({ callId: ToolCallId(id), content: [{ type: 'text', text }], isError: false }),
      ]),
    ]
    const saved = structuredClone(messages)
    const chunks = []
    for await (const chunk of adapter.stream({ provider, model, messages })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(messages).toEqual(saved)
    expect(requests).toHaveLength(1)
    const [request] = requests
    if (request === undefined) throw new Error('Expected SDK dispatch')
    const payload = gunzipSync(await request.arrayBuffer())
    expect(JSON.parse(payload.toString('utf8'))).toMatchObject({ messages: [
      { role: 'user' }, { role: 'assistant' }, { role: 'tool', tool_call_id: 'first', content: text },
      { role: 'assistant' }, { role: 'tool', tool_call_id: 'repeat', content: '[Same read result as call first above.]' },
      { role: 'assistant' }, { role: 'tool', tool_call_id: 'latest', content: text },
    ] })
  })

  it('preserves exact UTF-8 JSON, request identity, size and caller-owned headers', async () => {
    const headers = new Headers({ ...jsonHeaders, 'Content-Length': String(Buffer.byteLength(body)) })
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init)
      expect(request.redirect).toBe('error')
      expect(request.headers.get('X-Yunshu-Model-Config-Version')).toBe(version)
      expect(request.headers.get('X-Yunshu-Text-Attempt-Id')).toMatch(/^[a-f0-9-]{36}$/u)
      expect(request.headers.get('Content-Type')).toBe(jsonHeaders['Content-Type'])
      expect(request.headers.get('Content-Encoding')).toBe('gzip')
      const compressed = await request.arrayBuffer()
      expect(compressed.byteLength).toBeLessThan(Buffer.byteLength(body))
      expect(request.headers.get('Content-Length')).toBe(String(compressed.byteLength))
      expect(gunzipSync(compressed).equals(Buffer.from(body))).toBe(true)
      return new Response(null, { headers: receipt })
    })
    vi.stubGlobal('fetch', transport)
    await managed()(url, { method: 'POST', body, headers })
    expect(headers.get('Content-Length')).toBe(String(Buffer.byteLength(body)))
    expect(headers.has('Content-Encoding')).toBe(false)
    expect(transport).toHaveBeenCalledOnce()
  })

  it('rechecks ownership after async encoding and never dispatches stale work', async () => {
    let current = true
    const transport = vi.fn<typeof fetch>(async () => new Response(null, { headers: receipt }))
    vi.stubGlobal('fetch', transport)
    const pending = managed(async () => current)(url, { method: 'POST', body, headers: jsonHeaders })
    current = false
    await expect(pending).rejects.toMatchObject({ code: 'MODEL_CONFIG_CHANGED' })
    expect(transport).not.toHaveBeenCalled()
  })

  it('stops when cancelled during encoding and never retries an ambiguous transfer', async () => {
    const abort = new AbortController()
    const transport = vi.fn<typeof fetch>(async () => { throw new TypeError('connection ended') })
    vi.stubGlobal('fetch', transport)
    const init = { method: 'POST', body, headers: jsonHeaders }
    const pending = managed()(url, { ...init, signal: abort.signal })
    abort.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(transport).not.toHaveBeenCalled()
    await expect(managed()(url, init)).rejects.toThrow('connection ended')
    expect(transport).toHaveBeenCalledOnce()
  })

  it('leaves small, pre-encoded, other media types, development and unmanaged payloads untouched', async () => {
    const transport = vi.fn<typeof fetch>(async (_input, init) => {
      expect(typeof init?.body).toBe('string')
      expect(new Headers(init?.headers).get('Content-Encoding')).not.toBe('gzip')
      return new Response(null, { headers: receipt })
    })
    vi.stubGlobal('fetch', transport)
    const init = { method: 'POST', body, headers: jsonHeaders }
    const boundary = JSON.stringify({ model }).padEnd(65536)
    const local = 'http://127.0.0.1:1234/harness/v1'
    await managed()(url, { ...init, body: boundary })
    await managed()(url, { ...init, headers: { ...jsonHeaders, 'Content-Encoding': 'br' } })
    await managed()(url, { ...init, headers: { 'Content-Type': 'application/jsonl' } })
    await managed(undefined, local)(local + '/chat/completions', init)
    await harnessFetch(baseURL)?.(url, init)
    expect(transport).toHaveBeenCalledTimes(5)
  })
})
