import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { MediaV2Client, type MediaV2Account } from '../src/media-v2-client.ts'
import type { MediaV2Request } from '../src/media-v2-protocol.ts'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true }))) })
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'media-prompt-limits-')); directories.push(directory)
  const client = new MediaV2Client({ baseUrl: 'https://synthetic.invalid', directory, timeoutMs: 1000, creditsPerYuan: 1000 })
  const request: MediaV2Request = { client_operation_id: randomUUID(), model: 'synthetic-model', model_version: 'version-1',
    intent: 'reference', parameters: { prompt: 'A中😀!', duration: '30' }, assets: { images: ['ma2-original-reference'] } }
  const calls: { path: string; method: string; body: unknown }[] = []
  let limits: unknown = { max_unicode_characters: 3, max_utf8_bytes: 8 }, declared = true, accepted = false
  const result = (input: MediaV2Request) => ({ ...input, quote_id: 'original-quote', request_sha256: 'a'.repeat(64),
    retail_cny: '1.20', credits: 1200, credits_per_yuan: 1000, expires_at: Math.floor(Date.now() / 1000) + 3600,
    operation_state: accepted ? 'accepted' : 'quoted', ...accepted ? { task: task(input) } : {} })
  const task = (input: MediaV2Request) => ({ id: 'original-task', model: input.model, kind: 'video', status: 'pending',
    created_at: 1, updated_at: 2, is_final: false, artifacts: [] })
  let original = request
  const account: MediaV2Account = { owner: 'prompt-owner', fetch: async (path, init) => {
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, method: init.method ?? 'GET', body })
    if (path.endsWith('/models')) return Response.json({ success: true, data: { capabilities: {
      media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true,
    }, models: [{ id: request.model, model_version: request.model_version, display_name: 'Synthetic prompt limits', kind: 'video', enabled: true,
      parameters_schema: { ...declared ? { 'x-ycapi-prompt-limits': limits } : {} },
      asset_fields: [], intents: [{ id: 'reference', label: 'Reference', requires_assets: true }],
      pricing: { display: 'quote required', quote_required: true } }] } })
    if (path.endsWith('/quotes')) {
      if (typeof init.body !== 'string') throw new Error('Expected request bytes')
      const input: unknown = JSON.parse(init.body)
      expect(input).toEqual(expect.objectContaining({ client_operation_id: request.client_operation_id }))
      original = { ...request, ...input as MediaV2Request }
      return Response.json({ success: true, data: result(original) })
    }
    if (path.includes('/operations/')) return Response.json({ success: true, data: { client_operation_id: original.client_operation_id,
      state: 'accepted', quote_id: 'original-quote', quote: result(original), task: task(original) } })
    if (path.endsWith('/tasks/original-task')) return Response.json({ success: true, data: { task: task(original) } })
    throw new Error(`Unexpected route ${path}`)
  } }
  return { client, account, request, calls, setLimits: (value: unknown) => { limits = value },
    omitLimits: () => { declared = false }, accept: () => { accepted = true } }
}

describe('catalog-owned prompt precheck', () => {
  it('rejects an exact owner/version violation without quoting, persisting an unknown operation or changing the input', async () => {
    const f = await fixture(), signal = new AbortController().signal, original = JSON.stringify(f.request)
    await f.client.catalog(f.account, signal)
    await expect(f.client.quote(f.account, f.request, signal)).rejects.toMatchObject({ code: 'invalid_parameters', status: 0, stage: 'quote' })
    expect(f.calls).toHaveLength(1)
    expect(await f.client.records(f.account)).toEqual([])
    expect(JSON.stringify(f.request)).toBe(original)
  })
  it.each([null, { max_unicode_characters: '3' }, { max_utf8_bytes: 0 }])('rejects malformed current limits %j without dispatch', async (limits) => {
    const f = await fixture(), signal = new AbortController().signal; f.setLimits(limits)
    await f.client.catalog(f.account, signal)
    await expect(f.client.quote(f.account, f.request, signal)).rejects.toMatchObject({ code: 'invalid_parameters', status: 0 })
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(0)
    expect(await f.client.records(f.account)).toEqual([])
  })
  it('uses the original unmodified request once at an exact Unicode boundary', async () => {
    const f = await fixture(), signal = new AbortController().signal
    const input = { ...f.request, parameters: { ...f.request.parameters, prompt: 'A中😀', negative_prompt: 'Not limited by the prompt rule' } }
    await f.client.catalog(f.account, signal)
    await f.client.quote(f.account, input, signal)
    expect(f.calls).toHaveLength(2)
    expect(f.calls[1]?.body).toEqual(input)
    expect((await f.client.record(f.account, input.client_operation_id)).request).toEqual(input)
  })
  it.each(['owner', 'version', 'absent', 'unread'] as const)('leaves %s metadata to the authoritative free quote without another catalog GET', async (difference) => {
    const f = await fixture(), signal = new AbortController().signal
    if (difference === 'absent') f.omitLimits()
    if (difference !== 'unread') await f.client.catalog(f.account, signal)
    const account = difference === 'owner' ? { ...f.account, owner: 'different-owner' } : f.account
    const request = difference === 'version' ? { ...f.request, model_version: 'different-version' } : f.request
    await f.client.quote(account, request, signal)
    expect(f.calls.filter(call => call.method === 'POST')).toEqual([{ path: '/v1/media-v2/quotes', method: 'POST', body: request }])
    expect(f.calls.filter(call => call.path.endsWith('/models'))).toHaveLength(difference === 'unread' ? 0 : 1)
  })
  it('keeps an accepted original receipt queryable after newly read metadata would reject its prompt', async () => {
    const f = await fixture(), signal = new AbortController().signal; f.accept()
    const first = await f.client.quote(f.account, f.request, signal)
    expect(first.state).toBe('accepted')
    f.setLimits(null); await f.client.catalog(f.account, signal)
    const recovered = await f.client.quote(f.account, f.request, signal)
    expect(recovered.task?.id).toBe('original-task')
    expect(recovered.request).toEqual(f.request)
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(f.calls.filter(call => call.path.endsWith('/tasks'))).toHaveLength(0)
    expect(f.calls.some(call => call.path.includes('/operations/'))).toBe(true)
  })
  it('keeps an uncertain original query-only rather than reclassifying it as a new local rejection', async () => {
    const f = await fixture(), signal = new AbortController().signal
    const posts: unknown[] = [], reads: string[] = []
    const account: MediaV2Account = { owner: f.account.owner, fetch: async (path, init) => {
      if (path.endsWith('/quotes')) { posts.push(init.body); throw new TypeError('Synthetic lost quote acknowledgement') }
      if (path.includes('/operations/')) {
        reads.push(path)
        return Response.json({ success: false, error: { code: 'operation_unknown', message: 'Synthetic original still unknown' } }, { status: 404 })
      }
      return await f.account.fetch(path, init)
    } }
    await expect(f.client.quote(account, f.request, signal)).rejects.toMatchObject({ status: 0 })
    f.setLimits(null); await f.client.catalog(account, signal)
    await expect(f.client.quote(account, f.request, signal)).rejects.toMatchObject({ code: 'operation_unknown' })
    const record = await f.client.record(account, f.request.client_operation_id)
    expect(record.state).toBe('unknown'); expect(record.request).toEqual(f.request)
    expect(posts).toHaveLength(1)
    expect(reads).toEqual([`/v1/media-v2/operations/${f.request.client_operation_id}`])
  })
})
