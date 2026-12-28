import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MediaV2Client, type MediaV2Account } from '../src/media-v2-client.ts'
import { parseMediaV2Request, parseMediaV2Task, type MediaV2Quote } from '../src/media-v2-protocol.ts'

const id = '821072d0-b470-4ab8-ae42-98ef7668f925'
const request = { client_operation_id: id, model: 'model-image', model_version: 'version-1', intent: 'reference',
  parameters: { prompt: '只改变背景', features: ['a', 'b'] }, assets: { images: ['ma2-first', 'ma2-second'] } }
const task = { id: 'task-first', model: request.model, kind: 'image', status: 'succeeded', is_final: true,
  created_at: 1, updated_at: 2, artifacts: [
    { key: 'layer-1', type: 'image', mime_type: 'image/png', role: 'layer', order: 0, content_url: '/v1/tasks/task-first/artifacts/layer-1/content' },
    { key: 'animation', type: 'image', mime_type: 'image/gif', role: 'main', order: 1, content_url: '/v1/tasks/task-first/artifacts/animation/content' },
    { key: 'vector', type: 'file', mime_type: 'image/svg+xml', order: 2, content_url: '/v1/tasks/task-first/artifacts/vector/content' },
  ] }
const quote = { ...request, quote_id: 'quote-1', request_sha256: 'a'.repeat(64), retail_cny: '0.30', credits: 300,
  credits_per_yuan: 1000, expires_at: Math.floor(Date.now() / 1000) + 3600, operation_state: 'quoted' }
const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

it('opts into typed pricing on the existing catalog GET without another read or a changed quote body', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'media-v2-pricing-v2-')); directories.push(directory)
  const calls: { path: string; method: string; pricing: string | null }[] = []
  const client = new MediaV2Client({ baseUrl: 'https://synthetic.invalid', directory, timeoutMs: 1000, creditsPerYuan: 1000 })
  const account: MediaV2Account = { owner: 'pricing-v2-synthetic', fetch: async (path, init) => {
    calls.push({ path, method: init.method ?? 'GET', pricing: new Headers(init.headers).get('X-Yunshu-Media-Pricing-Version') })
    if (path === '/v1/media-v2/models') return Response.json({ success: true, data: { models: [], capabilities: {
      media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true,
      specification_pricing_v2: true, pricing_units_v2: ['per_image', 'per_call', 'per_video', 'per_second'],
    } } })
    expect(path).toBe('/v1/media-v2/quotes')
    if (typeof init.body !== 'string') throw new Error('Expected one original JSON quote body')
    expect(JSON.parse(init.body)).toEqual(request)
    return Response.json({ success: true, data: quote })
  } }
  expect((await client.catalog(account, new AbortController().signal)).capabilities.specification_pricing_v2).toBe(true)
  await client.quote(account, request, new AbortController().signal)
  expect(calls).toEqual([{ path: '/v1/media-v2/models', method: 'GET', pricing: '2' },
    { path: '/v1/media-v2/quotes', method: 'POST', pricing: null }])
})

describe('explicit same-operation price reconfirmation', () => {
  async function fixture(capability = true) {
    const directory = await mkdtemp(join(tmpdir(), 'media-v2-price-')); directories.push(directory)
    const calls: { path: string; method: string; body: unknown; requote: string | null }[] = []
    let current = { ...quote, credits_per_yuan: 1250, credits: 375 }, lost = false, accepted = false
    const client = new MediaV2Client({ baseUrl: 'https://synthetic.invalid', directory, timeoutMs: 1000, creditsPerYuan: 1000 })
    const account: MediaV2Account = { owner: 'exact-price-owner', fetch: async (path, init) => {
      const requote = new Headers(init.headers).get('X-Yunshu-Media-Requote')
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
      calls.push({ path, method: init.method ?? 'GET', body, requote })
      const response = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
      if (path.endsWith('/models')) return response({ credits_per_yuan: 1250, capabilities: {
        media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true,
        explicit_requote_v1: capability }, models: [{ id: request.model, kind: 'image', display_name: 'Exact price',
        model_version: request.model_version, enabled: true, parameters_schema: {}, asset_fields: [],
        intents: [{ id: 'reference', label: 'Reference', requires_assets: true }],
        pricing: { display: 'quote', quote_required: true, credits_per_yuan: 1250 } }] })
      if (path.includes('/operations/')) return response({ client_operation_id: id, state: accepted ? 'accepted' : 'quoted',
        quote_id: current.quote_id, quote: { ...current, ...accepted ? { operation_state: 'accepted', task } : {} },
        ...accepted ? { task } : {} })
      if (path.endsWith('/tasks/' + task.id)) return response({ task })
      if (path.endsWith('/quotes')) {
        if (requote === '1') current = { ...current, quote_id: 'quote-price-2', retail_cny: '1.37', credits: 1712.5 }
        if (lost) { lost = false; throw new Error('lost explicit price response') }
        return response(current)
      }
      throw new Error('Unexpected exact-price route')
    } }
    return { client, account, calls, directory, lose: () => { lost = true }, accept: () => { accepted = true },
      changeRate: () => { current = { ...current, credits_per_yuan: 2500 } } }
  }
  it('uses one explicit header on the same UUID/body and preserves both same-version price snapshots', async () => {
    const f = await fixture(), signal = new AbortController().signal
    const catalog = await f.client.catalog(f.account, signal)
    expect(catalog.models[0]?.pricing.credits_per_yuan).toBe(1250)
    expect(catalog.credits_per_yuan).toBe(1250)
    await f.client.quote(f.account, request, signal)
    const renewed = await f.client.quote(f.account, request, signal, undefined, { reconfirmPrice: true })
    expect(renewed.quote).toMatchObject({ retail_cny: '1.37', credits: 1713, credits_per_yuan: 1250 })
    expect(renewed.configuration_requotes).toMatchObject([{ request, previous_quote: { retail_cny: '0.30' },
      result_quote: { retail_cny: '1.37' } }])
    const posts = f.calls.filter(call => call.method === 'POST')
    expect(posts.map(call => call.body)).toEqual([request, request])
    expect(posts.map(call => call.requote)).toEqual([null, '1'])
    expect(f.calls.filter(call => call.path.endsWith('/tasks'))).toHaveLength(0)
  })
  it('recovers a lost explicit quote with original GET only and no repeated reconfirmation header', async () => {
    const f = await fixture(), signal = new AbortController().signal
    await f.client.quote(f.account, request, signal); f.lose()
    await expect(f.client.quote(f.account, request, signal, undefined, { reconfirmPrice: true }))
      .rejects.toMatchObject({ code: 'request_unavailable', status: 0, stage: 'quote' })
    const restarted = new MediaV2Client({ baseUrl: 'https://synthetic.invalid', directory: f.directory, timeoutMs: 1000, creditsPerYuan: 900 })
    const recovered = await restarted.quote(f.account, request, signal)
    expect(recovered.quote).toMatchObject({ quote_id: 'quote-price-2', credits_per_yuan: 1250, retail_cny: '1.37' })
    expect(recovered.configuration_requotes?.[0]?.result_quote?.quote_id).toBe('quote-price-2')
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(2)
    expect(f.calls.filter(call => call.requote !== null)).toHaveLength(1)
  })
  it('requires a confirmed prior quote and explicit capability while accepted original receipts remain GET-only', async () => {
    const f = await fixture(false), signal = new AbortController().signal
    await expect(f.client.quote(f.account, request, signal, undefined, { reconfirmPrice: true }))
      .rejects.toMatchObject({ code: 'operation_conflict' })
    expect(f.calls).toHaveLength(0)
    await f.client.quote(f.account, request, signal)
    await expect(f.client.quote(f.account, request, signal, undefined, { reconfirmPrice: true }))
      .rejects.toMatchObject({ code: 'operation_conflict' })
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    f.changeRate(); f.accept()
    const accepted = await f.client.quote(f.account, request, signal, undefined, { reconfirmPrice: true })
    expect(accepted.task?.id).toBe(task.id)
    expect(accepted.quote?.retail_cny).toBe('0.30')
    expect(accepted.quote?.credits_per_yuan).toBe(1250)
    expect(accepted.quote?.credits).toBe(375)
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(f.calls.filter(call => call.requote !== null)).toHaveLength(0)
  })
})
async function setup(taskReply: typeof task & { financial_resolution?: unknown } = task) {
  const directory = await mkdtemp(join(tmpdir(), 'media-v2-')); directories.push(directory)
  const calls: { path: string; method: string; body: unknown }[] = []
  const send = vi.fn(async (path: string, init: RequestInit) => {
    calls.push({ path, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
    let data: unknown
    if (path.endsWith('/quotes')) data = quote
    else if (path.endsWith('/operations/' + id)) data = { client_operation_id: id, state: 'accepted', quote_id: quote.quote_id, task: taskReply }
    else if (path.endsWith('/tasks/' + encodeURIComponent(taskReply.id))) data = { task: taskReply }
    else if (path.endsWith('/tasks')) data = { task: taskReply, replayed: false }
    return new Response(JSON.stringify({ success: true, data }), { headers: { 'content-type': 'application/json' } })
  })
  const account: MediaV2Account = { owner: 'synthetic-owner', fetch: send }
  const client = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory, timeoutMs: 1000, creditsPerYuan: 1000 })
  return { directory, client, account, calls, send }
}

describe('free-quote price policy rejections', () => {
  const message = '当前模型价格暂不可用，请联系管理员。'
  async function fixture(status: number, phase: 'quote' | 'task' = 'quote', code = 'price_policy_unavailable') {
    const directory = await mkdtemp(join(tmpdir(), 'media-v2-price-policy-')); directories.push(directory)
    const calls: { path: string; method: string; body: unknown }[] = []
    const client = new MediaV2Client({ baseUrl: 'https://synthetic.invalid', directory, timeoutMs: 1000, creditsPerYuan: 1000 })
    const account: MediaV2Account = { owner: 'price-policy-owner', fetch: async (path, init) => {
      calls.push({ path, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
      if (path === `/v1/media-v2/${phase === 'quote' ? 'quotes' : 'tasks'}`) {
        return Response.json({ success: false, error: { code, message } }, { status })
      }
      if (path === '/v1/media-v2/quotes') return Response.json({ success: true, data: quote })
      if (path === `/v1/media-v2/operations/${id}`) {
        if (phase === 'quote') return Response.json({ success: false, error: { code: 'operation_unknown', message: '保留原操作。' } }, { status: 404 })
        return Response.json({ success: true, data: { client_operation_id: id, state: 'accepted', quote_id: quote.quote_id,
          quote: { ...quote, operation_state: 'accepted', task }, task } })
      }
      if (path === `/v1/media-v2/tasks/${task.id}`) return Response.json({ success: true, data: { task } })
      throw new Error(`Unexpected price-policy route ${path}`)
    } }
    return { client, account, directory, calls }
  }
  it('retains only an exact HTTP422 free-quote refusal as readable original rejection without a task POST', async () => {
    const f = await fixture(422), signal = new AbortController().signal
    await expect(f.client.quote(f.account, request, signal)).rejects.toMatchObject({ code: 'price_policy_unavailable', status: 422, message })
    const rejected = await f.client.record(f.account, id)
    expect(rejected).toMatchObject({ state: 'quote-rejected', request, quote_failure: { code: 'price_policy_unavailable', message } })
    expect(rejected.quote).toBeUndefined(); expect(rejected.task).toBeUndefined()
    const restarted = new MediaV2Client({ baseUrl: 'https://synthetic.invalid', directory: f.directory, timeoutMs: 1000, creditsPerYuan: 1000 })
    expect(await restarted.query(f.account, id, signal)).toEqual(rejected)
    expect((await restarted.records(f.account)).map(record => record.request.client_operation_id)).toEqual([id])
    expect(f.calls).toEqual([{ path: '/v1/media-v2/quotes', method: 'POST', body: request }])
  })
  it.each([{ status: 400, code: 'price_policy_unavailable', observed: 'price_policy_unavailable' },
    { status: 503, code: 'price_policy_unavailable', observed: 'price_policy_unavailable' },
    { status: 503, code: 'model_price_unavailable', observed: 'model_price_unavailable' },
    { status: 503, code: 'unknown_upstream_error', observed: 'service_unavailable' }])(
    'keeps HTTP$status $code unconfirmed and recovers only the original operation', async ({ status, code, observed }) => {
      const f = await fixture(status, 'quote', code), signal = new AbortController().signal
      await expect(f.client.quote(f.account, request, signal)).rejects.toMatchObject({ code: observed, status,
        ...code === 'model_price_unavailable' ? { message: '当前型号价格暂不可用，请联系管理员；请保留原编号，不要重复生成。' } : {} })
      const retained = await f.client.record(f.account, id)
      expect(retained).toMatchObject({ state: 'quoting', request })
      expect(retained.quote_failure).toBeUndefined(); expect(retained.quote).toBeUndefined(); expect(retained.task).toBeUndefined()
      await expect(f.client.submit(f.account, id, signal)).rejects.toMatchObject({ code: 'operation_unknown', status: 404 })
      expect((await f.client.record(f.account, id)).quote_failure).toBeUndefined()
      expect(f.calls).toEqual([{ path: '/v1/media-v2/quotes', method: 'POST', body: request },
        { path: `/v1/media-v2/operations/${id}`, method: 'GET', body: undefined }])
    })
  it('keeps the same HTTP422 task response behind its submission fence and recovers the accepted original by GET', async () => {
    const f = await fixture(422, 'task'), signal = new AbortController().signal
    const quoted = await f.client.quote(f.account, request, signal)
    expect(quoted).toMatchObject({ state: 'quoted', request, quote: { retail_cny: '0.30', credits: 300 } })
    await expect(f.client.submit(f.account, id, signal)).rejects.toMatchObject({ code: 'price_policy_unavailable', status: 422, message })
    const uncertain = await f.client.record(f.account, id)
    expect(uncertain).toMatchObject({ state: 'unknown', request, quote: quoted.quote })
    expect(uncertain.quote_failure).toBeUndefined(); expect(uncertain.task).toBeUndefined()
    const recovered = await f.client.submit(f.account, id, signal)
    expect(recovered).toMatchObject({ state: 'accepted', request, quote: { retail_cny: '0.30', credits: 300 }, task })
    expect(f.calls.map(call => [call.method, call.path])).toEqual([
      ['POST', '/v1/media-v2/quotes'], ['POST', '/v1/media-v2/tasks'],
      ['GET', `/v1/media-v2/operations/${id}`], ['GET', `/v1/media-v2/tasks/${task.id}`],
    ])
    expect(f.calls[1]?.body).toEqual({ quote_id: quote.quote_id, client_operation_id: id, request_sha256: quote.request_sha256 })
  })
})

describe('V2 original-operation generation', () => {
  it('persists exact ordered references before quote and sends one task even for concurrent clicks', async () => {
    const { client, account, calls, directory } = await setup()
    const first = await client.quote(account, request, new AbortController().signal)
    expect(first.request.assets.images).toEqual(['ma2-first', 'ma2-second'])
    expect(first.quote?.credits).toBe(300)
    await Promise.all(Array.from({ length: 4 }, () => client.submit(account, id, new AbortController().signal)))
    expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
    expect(calls.find(call => call.path.endsWith('/tasks') && call.method === 'POST')?.body).toEqual({ quote_id: 'quote-1', client_operation_id: id, request_sha256: 'a'.repeat(64) })
    const restarted = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory, timeoutMs: 1000, creditsPerYuan: 1000 })
    const record = await restarted.query(account, id, new AbortController().signal)
    expect(record.task?.artifacts).toHaveLength(3)
    expect(record.task?.artifacts.map(item => item.key)).toEqual(['layer-1', 'animation', 'vector'])
    expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
    const records = await restarted.records(account)
    expect(records).toHaveLength(1)
    expect(JSON.stringify(records)).not.toContain('Bearer')
    const folders = await import('node:fs/promises').then(fs => fs.readdir(directory))
    const file = join(directory, folders[0]!, id + '.json')
    // Windows owns file ACL semantics rather than POSIX permission bits.
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
    const stored: unknown = JSON.parse(await readFile(file, 'utf8'))
    expect(stored).toMatchObject({ request })
  })

  it('keeps a lost submit receipt and recovers by GET without sending another task', async () => {
    const { client, account, calls, send } = await setup()
    await client.quote(account, request, new AbortController().signal)
    send.mockImplementationOnce(async (path, init) => {
      calls.push({ path, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
      throw new Error('synthetic lost response after acceptance')
    })
    await expect(client.submit(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'request_unavailable', status: 0, stage: 'submit' })
    expect((await client.records(account))[0]?.state).toBe('unknown')
    const recovered = await client.submit(account, id, new AbortController().signal)
    expect(recovered.task?.id).toBe('task-first')
    expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
  })

  it('recovers a lost quote with its original full receipt using GET only', async () => {
    const { client, account, send, calls } = await setup()
    send.mockImplementationOnce(async (path, init) => { calls.push({ path, method: init.method ?? 'GET', body: undefined }); throw new Error('lost quote') })
    await expect(client.quote(account, request, new AbortController().signal)).rejects.toMatchObject({ code: 'request_unavailable', status: 0, stage: 'quote' })
    send.mockImplementationOnce(async (path, init) => {
      calls.push({ path, method: init.method ?? 'GET', body: undefined })
      return new Response(JSON.stringify({ success: true, data: { client_operation_id: id, state: 'quoted', quote_id: quote.quote_id,
        quote: { ...quote, credits: undefined, credits_per_yuan: undefined } } }))
    })
    const recovered = await client.query(account, id, new AbortController().signal)
    expect(recovered.state).toBe('quoted')
    expect(recovered.quote).toMatchObject({ request_sha256: quote.request_sha256, credits: 300, credits_per_yuan: 1000 })
    expect(calls.map(call => call.method)).toEqual(['POST', 'GET'])
  })

  it('rejects changed bodies and silently modified quote materials before submission', async () => {
    const { client, account, send, calls } = await setup()
    await client.quote(account, request, new AbortController().signal)
    await expect(client.quote(account, { ...request, assets: { images: ['ma2-second'] } }, new AbortController().signal)).rejects.toMatchObject({ code: 'operation_conflict' })
    const changed = { ...request, client_operation_id: '2a1ca40d-96a7-4072-a9a6-e7f80c098edb' }
    send.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { ...quote, ...changed, assets: { images: ['ma2-first'] } } })))
    await expect(client.quote(account, changed, new AbortController().signal)).rejects.toMatchObject({ code: 'quote_changed' })
    expect(calls.some(call => call.path.endsWith('/tasks') && call.method === 'POST')).toBe(false)
  })

  it('keeps unknown after a 404 original read, never treating it as permission to retry', async () => {
    const { client, account, send, calls } = await setup()
    await client.quote(account, request, new AbortController().signal)
    send.mockRejectedValueOnce(new Error('lost'))
    await expect(client.submit(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'request_unavailable', status: 0, stage: 'submit' })
    send.mockResolvedValueOnce(new Response(JSON.stringify({ success: false, error: { code: 'operation_unknown', message: '未知' } }), { status: 404 }))
    await expect(client.submit(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'operation_unknown' })
    expect((await client.records(account))[0]?.state).toBe('unknown')
    expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(0)
  })
})

it('rejects lost references and text coercion while preserving declared recursive JSON parameters', () => {
  expect(() => parseMediaV2Request({ ...request, assets: {} })).toThrow()
  expect(() => parseMediaV2Request({ ...request, intent: 'text' })).toThrow()
  const nested = { frames: [{ time: 1, options: { enabled: true, mask: null } }] }
  expect(parseMediaV2Request({ ...request, parameters: nested }).parameters).toEqual(nested)
  for (const invalid of [NaN, undefined, new Uint8Array([1])]) {
    expect(() => parseMediaV2Request({ ...request, parameters: { invalid } })).toThrow()
  }
  expect(parseMediaV2Request(request).parameters.features).toEqual(['a', 'b'])
})

it('retains all output types but never treats unknown as a final result', () => {
  expect(parseMediaV2Task(task).artifacts).toHaveLength(3)
  expect(() => parseMediaV2Task({ ...task, status: 'unknown' })).toThrow()
  expect(() => parseMediaV2Task({ ...task, artifacts: [task.artifacts[0], task.artifacts[0]] })).toThrow()
})

it('recovers one immutable lost upload, never repeating its multipart POST or rebinding its bytes', async () => {
  const { client, account, send, calls, directory } = await setup()
  const input = { model: request.model, clientAssetId: '37f2db36-f4aa-47cc-a7db-9d9233c3ca4c', filename: 'source.png', mime: 'image/png', bytes: Buffer.from('exact original synthetic bytes') }
  const asset = { asset_id: 'ma2-original', client_asset_id: input.clientAssetId, model: input.model, state: 'ready', media_kind: 'image',
    mime_type: input.mime, bytes: input.bytes.length, sha256: createHash('sha256').update(input.bytes).digest('hex'), expires_at: 2000000000 }
  send.mockImplementation(async (path, init) => {
    calls.push({ path, method: init.method ?? 'GET', body: undefined })
    if (path.endsWith('/models')) return new Response(JSON.stringify({ success: true, data: {
      capabilities: { media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true },
      models: [{ id: input.model, display_name: 'Image', kind: 'image', model_version: 'version-1', enabled: true,
        parameters_schema: {}, asset_fields: [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 0,
          max_items: 2, mime_types: ['image/png'], constraints: {} }],
        intents: [{ id: 'reference', label: 'Reference', requires_assets: true }], pricing: { display: 'quote', quote_required: true } }] } }))
    throw new Error('lost upload receipt')
  })
  await expect(client.upload(account, input, new AbortController().signal)).rejects.toThrow('lost upload receipt')
  const restarted = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory, timeoutMs: 1000, creditsPerYuan: 1000 })
  send.mockImplementationOnce(async (path, init) => { calls.push({ path, method: init.method ?? 'GET', body: undefined }); return new Response(JSON.stringify({ success: true, data: asset })) })
  expect(await restarted.upload(account, input, new AbortController().signal)).toEqual(asset)
  expect(calls.filter(call => call.path.endsWith('/assets') && call.method === 'POST')).toHaveLength(1)
  expect(calls.filter(call => call.path.includes('/by-client-id/') && call.method === 'GET')).toHaveLength(1)
  await expect(restarted.upload(account, { ...input, bytes: Buffer.from('different') }, new AbortController().signal)).rejects.toMatchObject({ code: 'asset_binding_mismatch' })
})

it('saves every original layer/GIF/vector and restores deleted outputs without generation', async () => {
  const { client, account, send, calls, directory } = await setup({ ...task, id: 'task:original',
    artifacts: task.artifacts.map(item => ({ ...item, key: item.key === 'layer-1' ? 'layer:1' : item.key })) })
  await client.quote(account, request, new AbortController().signal)
  await client.submit(account, id, new AbortController().signal)
  const original = send.getMockImplementation()!
  const content: Record<string, { mime: string; bytes: Buffer }> = {
    'layer:1': { mime: 'image/png', bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]) },
    animation: { mime: 'image/gif', bytes: Buffer.from('GIF89a original animated data') },
    vector: { mime: 'image/svg+xml', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') },
  }
  send.mockImplementation(async (path, init) => {
    if (path.endsWith('/content')) {
      calls.push({ path, method: init.method ?? 'GET', body: undefined })
      const key = decodeURIComponent(path.split('/').at(-2)!), item = content[key]!
      return new Response(new Uint8Array(item.bytes), { headers: { 'content-type': item.mime } })
    }
    return await original(path, init)
  })
  const saving = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory, timeoutMs: 1000, creditsPerYuan: 1000,
    output: async () => ({ write: async (filename, bytes) => {
      expect(filename).not.toMatch(/[<>:"/\\|?*]/u)
      const path = join(directory, filename); await writeFile(path, bytes, { flag: 'wx' }); return { path }
    },
    publish: async () => { throw new Error('unused') } }) })
  const first = await saving.saveArtifacts(account, id, new AbortController().signal)
  expect(first.saved?.map(item => item.path.split('.').at(-1))).toEqual(['png', 'gif', 'svg'])
  expect(first.saved).toHaveLength(3)
  await rm(first.saved![1]!.path)
  const changedVector = first.saved![2]!.path
  await writeFile(changedVector, 'user edited local vector')
  const restored = await saving.saveArtifacts(account, id, new AbortController().signal)
  expect(restored.saved).toHaveLength(3)
  expect(await readFile(changedVector, 'utf8')).toBe('user edited local vector')
  expect(restored.saved!.find(item => item.key === 'vector')!.path).not.toBe(changedVector)
  expect(await readFile(restored.saved!.find(item => item.key === 'animation')!.path)).toEqual(content.animation!.bytes)
  expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
  expect(calls.filter(call => call.path.endsWith('/content'))).toHaveLength(5)
})


it('retains a confirmed free quote rejection without a task submission and permits a new explicit draft', async () => {
  const { client, account, calls, send } = await setup()
  send.mockImplementationOnce(async () => new Response(JSON.stringify({ success: false, error: { code: 'invalid_parameters', message: '素材组合无效' } }), { status: 422 }))
  await expect(client.quote(account, request, new AbortController().signal)).rejects.toMatchObject({ code: 'invalid_parameters' })
  const rejected = (await client.records(account))[0]!
  expect(rejected.state).toBe('quote-rejected'); expect(rejected.quote_failure?.message).toBe('素材组合无效')
  expect((await client.query(account, id, new AbortController().signal)).state).toBe('quote-rejected')
  expect(rejected.request).toEqual(request)
  expect(calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(0)
})


it('binds an accepted recovery quote only to its matching outer original task', async () => {
  const { client, account, calls, send } = await setup()
  await client.quote(account, request, new AbortController().signal)
  await client.submit(account, id, new AbortController().signal)
  const original = send.getMockImplementation()!
  send.mockImplementation(async (path, init) => path.endsWith('/operations/' + id)
    ? new Response(JSON.stringify({ success: true, data: { client_operation_id: id, state: 'accepted', quote_id: quote.quote_id, task, quote: { ...quote, operation_state: 'accepted' } } }))
    : original(path, init))
  const recovered = await client.query(account, id, new AbortController().signal)
  expect(recovered.task?.artifacts).toHaveLength(3)
  expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
  send.mockImplementationOnce(async () => new Response(JSON.stringify({ success: true, data: { client_operation_id: id, state: 'accepted', quote_id: quote.quote_id, task, quote: { ...quote, model: 'other', operation_state: 'accepted' } } })))
  await expect(client.query(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'operation_conflict' })
})


async function configurationFixture(capability = true) {
  const directory = await mkdtemp(join(tmpdir(), 'media-v2-config-')); directories.push(directory)
  let remote: MediaV2Quote | undefined, accepted = false, race = false, lost = false, missing = false
  let corruptHash = false, rejectedAcceptance = false
  const calls: { path: string; method: string; body: unknown }[] = []
  const client = new MediaV2Client({ baseUrl: 'http://synthetic.invalid', directory, timeoutMs: 1000, creditsPerYuan: 1000 })
  const account: MediaV2Account = { owner: 'configuration-owner', fetch: async (path, init) => {
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path, method: init.method ?? 'GET', body })
    const answer = (data: unknown) => new Response(JSON.stringify({ success: true, data }))
    if (path.endsWith('/models')) return answer({ capabilities: { media_generation_v2: true, quote_required: true,
      durable_operation_receipt: true, all_artifacts: true, same_operation_configuration_requote: capability }, models: [{
      id: request.model, display_name: 'Configuration image', kind: 'image', model_version: 'version-2', enabled: true,
      parameters_schema: { properties: {} }, asset_fields: [], intents: [{ id: 'reference', label: 'Reference', requires_assets: true }],
      pricing: { display: 'quote', quote_required: true },
    }] })
    if (path.includes('/operations/')) {
      if (missing || remote === undefined) return new Response(JSON.stringify({ success: false, error: { code: 'operation_unknown', message: 'Unknown' } }), { status: 404 })
      return answer({ client_operation_id: id, state: accepted ? 'accepted' : 'quoted', quote_id: remote.quote_id,
        quote: { ...remote, ...accepted ? { operation_state: 'accepted', task } : {} }, ...accepted ? { task } : {} })
    }
    if (path.endsWith('/tasks/' + task.id)) return answer({ task })
    if (path.endsWith('/tasks')) { accepted = true; return answer({ task, replayed: false }) }
    if (path.endsWith('/quotes')) {
      const incoming = parseMediaV2Request(body)
      if (rejectedAcceptance && remote !== undefined) {
        accepted = true
        return new Response(JSON.stringify({ success: false,
          error: { code: 'invalid_parameters', message: '配置拒绝，但原任务并发受理' } }), { status: 422 })
      }
      if (race && remote !== undefined) {
        accepted = true
        if (lost) { lost = false; throw new Error('lost original acceptance race') }
        return answer({ ...remote, operation_state: 'accepted', task })
      }
      if (accepted && remote !== undefined) return answer({ ...remote, operation_state: 'accepted', task })
      remote = { ...quote, ...incoming, quote_id: incoming.model_version === 'version-2' ? 'quote-2' : 'quote-1',
        retail_cny: incoming.model_version === 'version-2' ? '0.60' : '0.30', operation_state: 'quoted', request_sha256: corruptHash ? 'b'.repeat(64) : quote.request_sha256 }
      if (lost) { lost = false; throw new Error('lost replacement quote') }
      return answer(remote)
    }
    throw new Error('Unexpected configuration fixture path')
  } }
  return { client, account, calls, setRace: () => { race = true }, lose: () => { lost = true },
    missing: () => { missing = true }, corrupt: () => { corruptHash = true },
    rejectAndAccept: () => { rejectedAcceptance = true }, directory }
}

it('explicitly requotes only version on the original operation and preserves immutable snapshots until confirmation', async () => {
  const fixture = await configurationFixture(), signal = new AbortController().signal
  await fixture.client.quote(fixture.account, request, signal)
  const updated = await fixture.client.quote(fixture.account, { ...request, model_version: 'version-2' }, signal)
  expect(updated.request).toEqual(request)
  expect(updated.quote).toMatchObject({ quote_id: 'quote-2', model_version: 'version-2', credits: 600 })
  expect(updated.configuration_requotes).toHaveLength(1)
  expect(updated.configuration_requotes![0]).toMatchObject({ request: { ...request, model_version: 'version-2' },
    previous_quote: { quote_id: 'quote-1', retail_cny: '0.30' }, result_quote: { quote_id: 'quote-2', retail_cny: '0.60' } })
  expect(fixture.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(0)
  const after = await fixture.client.submit(fixture.account, id, signal)
  expect(after.task?.id).toBe(task.id)
  expect(fixture.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
  const restarted = new MediaV2Client({ baseUrl: 'http://synthetic.invalid', directory: fixture.directory, timeoutMs: 1000, creditsPerYuan: 1000 })
  expect((await restarted.query(fixture.account, id, signal)).request).toEqual(request)
  expect((await restarted.records(fixture.account))[0]?.configuration_requotes).toHaveLength(1)
})

it('returns a retained accepted old-version quote when explicit configuration renewal races original acceptance', async () => {
  const fixture = await configurationFixture(), signal = new AbortController().signal
  await fixture.client.quote(fixture.account, request, signal); fixture.setRace()
  const result = await fixture.client.quote(fixture.account, { ...request, model_version: 'version-2' }, signal)
  expect(result.task?.id).toBe(task.id); expect(result.quote?.model_version).toBe('version-1')
  expect(result.configuration_requotes![0]?.previous_quote.quote_id).toBe('quote-1')
  await fixture.client.submit(fixture.account, id, signal)
  expect(fixture.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(0)
})

it('recovers a lost replacement quotation by original GET without repeating its quote or changing its request', async () => {
  const fixture = await configurationFixture(), signal = new AbortController().signal
  await fixture.client.quote(fixture.account, request, signal); fixture.lose()
  await expect(fixture.client.quote(fixture.account, { ...request, model_version: 'version-2' }, signal)).rejects.toMatchObject({ code: 'request_unavailable', status: 0, stage: 'quote' })
  expect((await fixture.client.records(fixture.account))[0]?.state).toBe('quoting')
  const result = await fixture.client.query(fixture.account, id, signal)
  expect(result.quote?.quote_id).toBe('quote-2'); expect(result.request).toEqual(request)
  expect(result.configuration_requotes![0]?.result_quote?.quote_id).toBe('quote-2')
  expect(fixture.calls.filter(call => call.path.endsWith('/quotes') && call.method === 'POST')).toHaveLength(2)
  expect(fixture.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(0)
})

it('does not enable changed-version quotation without the capability or after original-operation404', async () => {
  const signal = new AbortController().signal, disabled = await configurationFixture(false)
  await disabled.client.quote(disabled.account, request, signal)
  await expect(disabled.client.quote(disabled.account, { ...request, model_version: 'version-2' }, signal)).rejects.toMatchObject({ code: 'operation_conflict' })
  expect(disabled.calls.filter(call => call.path.endsWith('/quotes') && call.method === 'POST')).toHaveLength(1)
  const missing = await configurationFixture()
  await missing.client.quote(missing.account, request, signal); missing.missing()
  await expect(missing.client.quote(missing.account, { ...request, model_version: 'version-2' }, signal)).rejects.toMatchObject({ code: 'operation_unknown' })
  expect((await missing.client.records(missing.account))[0]?.state).toBe('unknown')
  await expect(missing.client.submit(missing.account, id, signal)).rejects.toMatchObject({ code: 'operation_unknown' })
  expect(missing.calls.filter(call => call.path.endsWith('/quotes') && call.method === 'POST')).toHaveLength(1)
  expect(missing.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(0)
})

it('rejects changed semantic content, ordered materials and semantic digest during same-operation configuration renewal', async () => {
  const fixture = await configurationFixture(), signal = new AbortController().signal
  await fixture.client.quote(fixture.account, request, signal)
  for (const changed of [{ ...request, intent: 'frames' }, { ...request, parameters: { prompt: 'different' } },
    { ...request, assets: { images: [...request.assets.images].reverse() } }, { ...request, model: 'different-model' }]) {
    await expect(fixture.client.quote(fixture.account, { ...changed, model_version: 'version-2' }, signal)).rejects.toMatchObject({ code: 'operation_conflict' })
  }
  fixture.corrupt()
  await expect(fixture.client.quote(fixture.account, { ...request, model_version: 'version-2' }, signal)).rejects.toMatchObject({ code: 'operation_conflict' })
  expect(fixture.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(0)
})


it('records the retained original accepted snapshot after a lost configuration-refresh race response', async () => {
  const fixture = await configurationFixture(), signal = new AbortController().signal
  await fixture.client.quote(fixture.account, request, signal); fixture.setRace(); fixture.lose()
  await expect(fixture.client.quote(fixture.account, { ...request, model_version: 'version-2' }, signal)).rejects.toMatchObject({ code: 'request_unavailable', status: 0, stage: 'quote' })
  const recovered = await fixture.client.query(fixture.account, id, signal)
  expect(recovered.task?.id).toBe(task.id); expect(recovered.quote?.quote_id).toBe('quote-1')
  expect(recovered.configuration_requotes![0]?.result_quote?.quote_id).toBe('quote-1')
  expect(recovered.request).toEqual(request)
  expect(fixture.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(0)
})


it('does not hide a concurrent original acceptance behind a confirmed configuration quote refusal', async () => {
  const fixture = await configurationFixture(), signal = new AbortController().signal
  await fixture.client.quote(fixture.account, request, signal); fixture.rejectAndAccept()
  await expect(fixture.client.quote(fixture.account, { ...request, model_version: 'version-2' }, signal)).rejects.toMatchObject({ code: 'invalid_parameters' })
  expect((await fixture.client.records(fixture.account))[0]?.state).toBe('quote-rejected')
  const recovered = await fixture.client.query(fixture.account, id, signal)
  expect(recovered.state).toBe('accepted'); expect(recovered.task?.id).toBe(task.id)
  expect(recovered.request).toEqual(request)
  expect(fixture.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(0)
})

const nativeBatch = { schema_version: 1, requested_output_count: 2, expected_main_output_count: 2,
  output_duration_seconds: 5, total_output_seconds: 10, meter: 'total_output_seconds', admission_unit: 'native_operation',
  admission_weight: 1, partial_policy: 'retain_reservation_until_complete', policy_revision: 'd'.repeat(64) }
const nativeBatchRequest = { ...request, parameters: { prompt: 'Two native outputs', count: 2, duration: 5 } }
const nativeBatchQuote = { ...quote, ...nativeBatchRequest, retail_cny: '1.70', batch: nativeBatch }
const nativeBatchTask = { ...task, kind: 'video', batch: { ...nativeBatch, received_main_output_count: 2, completeness: 'complete' },
  artifacts: [1, 2].map((n, order) => ({ key: `main-${n}`, order, type: 'video', role: 'main', output_id: `main-${n}`, output_index: order,
    mime_type: 'video/mp4', content_url: `/v1/tasks/task-first/artifacts/main-${n}/content` })) }
async function batchSetup(quoted: unknown = nativeBatchQuote, completed: unknown = nativeBatchTask) {
  const fixture = await setup()
  const state = { quote: quoted, task: completed }
  const mp4 = Buffer.from([0, 0, 0, 16, 102, 116, 121, 112, 109, 112, 52, 50, 0, 0, 0, 0])
  fixture.send.mockImplementation(async (path, init) => {
    fixture.calls.push({ path, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
    let data: unknown
    if (path.endsWith('/quotes')) data = state.quote
    else if (path.endsWith('/tasks')) data = { task: state.task }
    else if (path.includes('/operations/')) data = { client_operation_id: id, state: 'accepted', quote_id: quote.quote_id,
      quote: { ...objectQuote(state.quote), operation_state: 'accepted', task: state.task }, task: state.task }
    else if (path.endsWith('/tasks/task-first')) data = { task: state.task }
    else if (path.endsWith('/content')) return new Response(mp4, { headers: { 'content-type': 'video/mp4' } })
    else throw new Error(`Unexpected native batch request: ${path}`)
    return new Response(JSON.stringify({ success: true, data }))
  })
  const client = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory: fixture.directory, timeoutMs: 1000,
    creditsPerYuan: 1000, output: async () => ({ write: async (filename, bytes) => {
      const path = join(fixture.directory, filename); await writeFile(path, bytes); return { path }
    }, publish: async () => { throw new Error('Unused') } }) })
  return { ...fixture, client, state, mp4 }
}
function objectQuote(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected synthetic original quote')
  return value as Record<string, unknown>
}

describe('native batch receipt safety', () => {
  const imageBatch = { ...nativeBatch, meter: 'output_count', output_duration_seconds: 0, total_output_seconds: 0 }
  const imageRequest = { ...request, parameters: { ...request.parameters, count: 2 } }
  const imageQuote = { ...quote, ...imageRequest, retail_cny: '0.48', batch: imageBatch }
  const imageTask = { ...nativeBatchTask, kind: 'image', batch: { ...imageBatch, received_main_output_count: 2, completeness: 'complete' },
    artifacts: nativeBatchTask.artifacts.map(item => ({ ...item, type: 'image', mime_type: 'image/png' })) }
  async function retainLegacyImageReceipt(f: Awaited<ReturnType<typeof batchSetup>>, state: 'quoted' | 'unknown') {
    const [owner] = await readdir(f.directory), path = join(f.directory, owner!, `${id}.json`)
    const raw: unknown = JSON.parse(await readFile(path, 'utf8')), record = objectQuote(raw)
    delete objectQuote(record.quote).batch
    record.state = state
    await writeFile(path, JSON.stringify(record))
  }
  it('rejects a new two-image quote without frozen batch before any task POST', async () => {
    const f = await batchSetup({ ...imageQuote, batch: undefined }, imageTask)
    await expect(f.client.quote(f.account, imageRequest, new AbortController().signal))
      .rejects.toMatchObject({ code: 'quote_changed' })
    expect((await f.client.record(f.account, id)).state).toBe('quoting')
    expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(0)
  })
  it('refuses a retained unaccepted two-image nil-batch quote before submitting or changing its state', async () => {
    const f = await batchSetup(imageQuote, imageTask), signal = new AbortController().signal
    await f.client.quote(f.account, imageRequest, signal)
    await retainLegacyImageReceipt(f, 'quoted')
    await expect(f.client.submit(f.account, id, signal)).rejects.toMatchObject({ code: 'quote_changed' })
    expect((await f.client.record(f.account, id)).state).toBe('quoted')
    expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(0)
  })
  it('validates a server-defaulted output count without inventing a single-output quote', async () => {
    const missing = await batchSetup({ ...imageQuote, batch: undefined }, imageTask)
    await expect(missing.client.quote(missing.account, request, new AbortController().signal))
      .rejects.toMatchObject({ code: 'quote_changed' })
    expect(missing.calls.filter(call => call.path.endsWith('/tasks'))).toHaveLength(0)
    const complete = await batchSetup(imageQuote, imageTask)
    expect((await complete.client.quote(complete.account, request, new AbortController().signal)).quote?.batch).toEqual(imageBatch)
    expect((await complete.client.record(complete.account, id)).request).toEqual(request)
  })
  it('keeps an accepted legacy nil-batch query readable without claiming that one image completes two outputs', async () => {
    const legacyTask = { ...imageTask, batch: undefined, artifacts: imageTask.artifacts.slice(0, 1) }
    const f = await batchSetup(imageQuote, legacyTask), signal = new AbortController().signal
    await f.client.quote(f.account, imageRequest, signal)
    await retainLegacyImageReceipt(f, 'unknown')
    f.state.quote = { ...imageQuote, batch: undefined }
    const recovered = await f.client.query(f.account, id, signal)
    expect(recovered).toMatchObject({ state: 'accepted', task: { id: legacyTask.id, artifacts: legacyTask.artifacts } })
    expect(recovered.task?.batch).toBeUndefined()
    await expect(f.client.saveArtifacts(f.account, id, signal)).rejects.toMatchObject({ code: 'operation_unknown' })
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(f.calls.filter(call => call.path.endsWith('/content'))).toHaveLength(0)
  })
  it('enriches an original accepted protocol1 image batch by GET and saves every original output without another submit', async () => {
    const f = await batchSetup(imageQuote, imageTask), signal = new AbortController().signal
    await f.client.quote(f.account, imageRequest, signal)
    await retainLegacyImageReceipt(f, 'unknown')
    const originalSend = f.send.getMockImplementation()!, png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
    f.send.mockImplementation(async (path, init) => {
      if (!path.endsWith('/content')) return await originalSend(path, init)
      f.calls.push({ path, method: init.method ?? 'GET', body: undefined })
      return new Response(png, { headers: { 'content-type': 'image/png' } })
    })
    const recovered = await f.client.submit(f.account, id, signal)
    expect(recovered).toMatchObject({ state: 'accepted', request: imageRequest,
      quote: { quote_id: imageQuote.quote_id, batch: imageBatch, retail_cny: '0.48' }, task: imageTask })
    const saved = await f.client.saveArtifacts(f.account, id, signal)
    expect(saved.saved).toHaveLength(2)
    for (const output of saved.saved ?? []) expect(await readFile(output.path)).toEqual(png)
    expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    expect(f.calls.filter(call => call.path.endsWith('/content'))).toHaveLength(2)
  })
  it.each(['amount', 'hash', 'defaults', 'count', 'version'] as const)(
    'rejects %s drift while enriching an original accepted protocol1 batch', async (change) => {
      const f = await batchSetup({ ...imageQuote, parameters: { ...imageQuote.parameters, seed: 7 } }, imageTask)
      const signal = new AbortController().signal
      await f.client.quote(f.account, imageRequest, signal)
      await retainLegacyImageReceipt(f, 'unknown')
      f.state.quote = { ...objectQuote(f.state.quote),
        ...change === 'amount' ? { retail_cny: '0.49' } : {},
        ...change === 'hash' ? { request_sha256: 'e'.repeat(64) } : {},
        ...change === 'version' ? { model_version: 'unrelated-version' } : {},
        ...change === 'defaults' || change === 'count' ? { parameters: { ...imageQuote.parameters,
          seed: change === 'defaults' ? 8 : 7, count: change === 'count' ? 3 : 2 } } : {} }
      await expect(f.client.query(f.account, id, signal)).rejects.toMatchObject({
        code: change === 'count' || change === 'version' ? 'quote_changed' : 'operation_conflict' })
      expect((await f.client.record(f.account, id)).quote?.batch).toBeUndefined()
      expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
    })
  it('saves every generic image output and companion, recovers the original UUID by GET and never multiplies the whole price', async () => {
    const artifacts = [...imageTask.artifacts, { ...imageTask.artifacts[0], key: 'duplicate', role: 'duplicate', order: 2 },
      { ...imageTask.artifacts[0], key: 'preview', role: 'preview', order: 3 }]
    const f = await batchSetup(imageQuote, { ...imageTask, artifacts }), originalSend = f.send.getMockImplementation()!
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
    f.send.mockImplementation(async (path, init) => {
      if (!path.endsWith('/content')) return await originalSend(path, init)
      f.calls.push({ path, method: init.method ?? 'GET', body: undefined })
      return new Response(png, { headers: { 'content-type': 'image/png' } })
    })
    const signal = new AbortController().signal
    const quoted = await f.client.quote(f.account, imageRequest, signal)
    expect(quoted.request).toEqual(imageRequest)
    expect(quoted.quote).toMatchObject({ retail_cny: '0.48', credits: 480, batch: imageBatch })
    await Promise.all(Array.from({ length: 4 }, () => f.client.submit(f.account, id, signal)))
    const saved = await f.client.saveArtifacts(f.account, id, signal)
    expect(saved.task).toMatchObject({ kind: 'image', batch: imageTask.batch, artifacts })
    expect(saved.saved).toHaveLength(4)
    for (const file of saved.saved ?? []) {
      expect(await readFile(file.path)).toEqual(png)
      expect(file.sha256).toBe(createHash('sha256').update(png).digest('hex'))
    }
    const restarted = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory: f.directory,
      timeoutMs: 1000, creditsPerYuan: 1000 })
    const recovered = await restarted.quote(f.account, imageRequest, signal)
    expect(recovered).toMatchObject({ state: 'accepted', request: imageRequest,
      quote: { retail_cny: '0.48', batch: imageBatch }, task: { id: imageTask.id, artifacts } })
    expect(f.calls.filter(call => call.path.endsWith('/quotes'))).toHaveLength(1)
    expect(f.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
    expect(f.calls.filter(call => call.path.endsWith('/content'))).toHaveLength(4)
    expect(f.calls.filter(call => call.path.endsWith('/quotes'))[0]?.body).toEqual(imageRequest)
    expect(f.calls.some(call => call.path.endsWith('/models'))).toBe(false)
  })
  it.each(['missing-batch', 'missing-main', 'duplicate-main', 'partial', 'mismatch'] as const)(
    'retains an original image %s task without a completed save or a second task POST', async (variant) => {
      const missing = variant === 'missing-batch'
      const task = { ...imageTask, ...missing ? { batch: undefined } : {},
        ...variant === 'missing-main' ? { artifacts: imageTask.artifacts.slice(0, 1) }
          : variant === 'duplicate-main' ? { artifacts: imageTask.artifacts.map(item => ({ ...item, output_id: 'main-1', output_index: 0 })) }
            : variant === 'partial' || variant === 'mismatch' ? { status: 'unknown', is_final: false, artifacts: [],
              batch: { ...imageTask.batch, completeness: variant, received_main_output_count: variant === 'partial' ? 1 : 3 } } : {} }
      const f = await batchSetup(imageQuote, task), signal = new AbortController().signal
      await f.client.quote(f.account, imageRequest, signal)
      if (variant === 'partial' || variant === 'mismatch') await f.client.submit(f.account, id, signal)
      else await expect(f.client.submit(f.account, id, signal)).rejects.toMatchObject({ code: 'operation_conflict' })
      const invalidMains = variant === 'missing-main' || variant === 'duplicate-main'
      await expect(f.client.saveArtifacts(f.account, id, signal)).rejects.toMatchObject({
        code: invalidMains ? 'operation_conflict' : 'operation_unknown',
      })
      if (invalidMains) await expect(f.client.submit(f.account, id, signal)).rejects.toMatchObject({ code: 'operation_conflict' })
      else expect(await f.client.submit(f.account, id, signal)).toMatchObject({ state: 'accepted' })
      const retained = (await f.client.records(f.account))[0]
      expect(retained).toMatchObject({ request: imageRequest, quote: { retail_cny: '0.48', batch: imageBatch } })
      expect(f.calls.filter(call => call.path.endsWith('/quotes'))).toHaveLength(1)
      expect(f.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
      expect(f.calls.some(call => call.path.endsWith('/content'))).toBe(false)
    },
  )
  it('keeps the original image kind after acceptance even when a later same-ID task claims complete video outputs', async () => {
    const f = await batchSetup(imageQuote, imageTask), signal = new AbortController().signal
    await f.client.quote(f.account, imageRequest, signal)
    await f.client.submit(f.account, id, signal)
    f.state.task = { ...imageTask, kind: 'video', artifacts: imageTask.artifacts.map(item => ({ ...item,
      type: 'video', mime_type: 'video/mp4' })) }
    await expect(f.client.query(f.account, id, signal)).rejects.toMatchObject({ code: 'operation_conflict' })
    expect((await f.client.records(f.account))[0]?.task?.kind).toBe('image')
    expect(f.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
    expect(f.calls.some(call => call.path.endsWith('/content'))).toBe(false)
  })
  it('freezes aggregate price and all logical outputs, sends once, and restores every original file by GET', async () => {
    const { client, account, calls, mp4 } = await batchSetup()
    const first = await client.quote(account, nativeBatchRequest, new AbortController().signal)
    expect(first.quote).toMatchObject({ retail_cny: '1.70', credits: 1700, batch: nativeBatch })
    await Promise.all(Array.from({ length: 4 }, () => client.submit(account, id, new AbortController().signal)))
    const saved = await client.saveArtifacts(account, id, new AbortController().signal)
    expect(saved.task).toMatchObject({ batch: nativeBatchTask.batch, artifacts: nativeBatchTask.artifacts })
    expect(saved.saved).toHaveLength(2)
    for (const file of saved.saved ?? []) {
      expect(await readFile(file.path)).toEqual(mp4)
      expect(file.sha256).toBe(createHash('sha256').update(mp4).digest('hex'))
    }
    await rm(saved.saved![0]!.path)
    const restored = await client.saveArtifacts(account, id, new AbortController().signal)
    expect(restored.saved).toHaveLength(2)
    expect(calls.filter(call => call.path.endsWith('/quotes'))).toHaveLength(1)
    expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
    expect(calls.filter(call => call.path.endsWith('/content'))).toHaveLength(3)
    expect(calls.some(call => call.path.endsWith('/models'))).toBe(false)
  })
  it.each(['partial', 'mismatch'])('retains a %s original and its aggregate reservation without saving or resubmitting', async (completeness) => {
    const retained = { ...nativeBatchTask, status: 'unknown', is_final: false, artifacts: [],
      batch: { ...nativeBatch, received_main_output_count: completeness === 'partial' ? 1 : 3, completeness } }
    const { client, account, calls } = await batchSetup(nativeBatchQuote, retained)
    await client.quote(account, nativeBatchRequest, new AbortController().signal)
    await client.submit(account, id, new AbortController().signal)
    await client.submit(account, id, new AbortController().signal)
    await expect(client.saveArtifacts(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'operation_unknown' })
    const record = (await client.records(account))[0]
    expect(record).toMatchObject({ state: 'accepted', quote: { retail_cny: '1.70', batch: nativeBatch }, task: retained })
    expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
    expect(calls.some(call => call.path.endsWith('/content'))).toBe(false)
  })
  it('refuses a quotation with a different requested batch count before task POST', async () => {
    const { client, account, calls } = await batchSetup({ ...nativeBatchQuote,
      batch: { ...nativeBatch, requested_output_count: 3, expected_main_output_count: 3, total_output_seconds: 15 } })
    await expect(client.quote(account, nativeBatchRequest, new AbortController().signal)).rejects.toMatchObject({ code: 'quote_changed' })
    expect(calls.some(call => call.path.endsWith('/tasks') && call.method === 'POST')).toBe(false)
  })
  it('keeps the send fence after a task policy mismatch and never retries generation', async () => {
    const { client, account, calls } = await batchSetup(nativeBatchQuote, { ...nativeBatchTask,
      batch: { ...nativeBatchTask.batch, policy_revision: 'e'.repeat(64) } })
    await client.quote(account, nativeBatchRequest, new AbortController().signal)
    await expect(client.submit(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'operation_conflict' })
    await expect(client.submit(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'operation_conflict' })
    expect((await client.records(account))[0]).toMatchObject({ state: 'unknown', quote: { batch: nativeBatch } })
    expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
  })
  it('rejects aggregate price drift on an original quote ID while retaining the frozen quote', async () => {
    const { client, account, calls, state } = await batchSetup()
    await client.quote(account, nativeBatchRequest, new AbortController().signal)
    await client.submit(account, id, new AbortController().signal)
    state.quote = { ...nativeBatchQuote, retail_cny: '1.71' }
    await expect(client.query(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'operation_conflict' })
    expect((await client.records(account))[0]?.quote?.retail_cny).toBe('1.70')
    expect(calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
  })
  it('keeps future batch JSON readable for original GET while blocking a new task or completed save', async () => {
    const future = { schema_version: 999, '$future': { count: 2 } }
    const { client, account, calls } = await batchSetup({ ...nativeBatchQuote, batch: future }, { ...nativeBatchTask, batch: future })
    await expect(client.quote(account, nativeBatchRequest, new AbortController().signal)).rejects.toMatchObject({ code: 'quote_changed' })
    const recovered = await client.query(account, id, new AbortController().signal)
    expect(recovered).toMatchObject({ quote: { batch: future }, task: { batch: future, artifacts: nativeBatchTask.artifacts } })
    await client.submit(account, id, new AbortController().signal)
    await expect(client.saveArtifacts(account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'operation_unknown' })
    expect(calls.filter(call => call.path.endsWith('/quotes'))).toHaveLength(1)
    expect(calls.some(call => call.path.endsWith('/tasks') && call.method === 'POST')).toBe(false)
    expect(calls.some(call => call.path.endsWith('/content'))).toBe(false)
  })
})


it('declares generic batch protocol2 on existing catalog, quote, submit and original-GET requests without changing the body', async () => {
  const { client, account, send, calls } = await setup(), originalSend = send.getMockImplementation()!
  const headers: { path: string; method: string; version: string | null }[] = []
  send.mockImplementation(async (path, init) => {
    headers.push({ path, method: init.method ?? 'GET', version: new Headers(init.headers).get('X-Yunshu-Media-Batch-Version') })
    if (path.endsWith('/models')) return new Response(JSON.stringify({ success: true, data: {
      capabilities: { media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true },
      models: [], credits_per_yuan: 1000 } }))
    return await originalSend(path, init)
  })
  await client.catalog(account, new AbortController().signal)
  await client.quote(account, request, new AbortController().signal)
  await client.submit(account, id, new AbortController().signal)
  await client.query(account, id, new AbortController().signal)
  expect(headers.map(item => [item.path.split('/').at(-1), item.method])).toEqual([
    ['models', 'GET'], ['quotes', 'POST'], ['tasks', 'POST'], [id, 'GET'], [task.id, 'GET'],
  ])
  expect(headers.every(item => item.version === '2')).toBe(true)
  expect(calls.filter(item => item.method === 'POST').map(item => item.body)).toEqual([
    request, { quote_id: quote.quote_id, client_operation_id: id, request_sha256: quote.request_sha256 },
  ])
})
it('keeps an unsupported batch client422 as a proven free-quote rejection without a task POST', async () => {
  const { client, account, send, calls } = await setup()
  send.mockImplementation(async (path, init) => {
    calls.push({ path, method: init.method ?? 'GET', body: undefined })
    return new Response(JSON.stringify({ success: false, error: { code: 'media_batch_client_unsupported', message: 'Update the client before confirmation' } }), { status: 422 })
  })
  await expect(client.quote(account, request, new AbortController().signal)).rejects.toMatchObject({ code: 'media_batch_client_unsupported', status: 422 })
  expect((await client.records(account))[0]).toMatchObject({ state: 'quote-rejected', request,
    quote_failure: { code: 'media_batch_client_unsupported', message: 'Update the client before confirmation' } })
  await client.submit(account, id, new AbortController().signal)
  expect(calls.map(item => item.path)).toEqual(['/v1/media-v2/quotes'])
})


describe('local native creation-plan origin', () => {
  const origin = { planId: 'cp-original', sessionId: 'chat-original', workspaceRoot: '/workspace', shotIds: ['shot-1', 'shot-2'] }
  it('persists the validated local origin before the first quote and retains it across restart and all output saves', async () => {
    const f = await setup(), signal = new AbortController().signal
    const original = f.send.getMockImplementation()!
    f.send.mockImplementation(async (path, init) => {
      if (path.endsWith('/quotes')) expect((await f.client.records({ owner: f.account.owner }))[0]?.origin).toEqual(origin)
      if (path.endsWith('/content')) {
        const mime = path.includes('/layer-1/') ? 'image/png' : path.includes('/animation/') ? 'image/gif' : 'image/svg+xml'
        const bytes = mime === 'image/png' ? Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
          : Buffer.from(mime === 'image/gif' ? 'GIF89a original' : '<svg></svg>')
        return new Response(bytes, { headers: { 'content-type': mime } })
      }
      return await original(path, init)
    })
    const first = await f.client.quote(f.account, request, signal, origin)
    expect(first.origin).toEqual(origin)
    expect(f.calls[0]?.body).toEqual(request)
    expect(JSON.stringify(f.calls)).not.toContain('planId')
    const restarted = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory: f.directory,
      timeoutMs: 1000, creditsPerYuan: 1000, output: async () => ({
        write: async (filename, bytes) => { const path = join(f.directory, filename); await writeFile(path, bytes); return { path } },
        publish: async () => { throw new Error('Unused') },
      }) })
    expect((await restarted.record({ owner: f.account.owner }, id)).origin).toEqual(origin)
    await restarted.submit(f.account, id, signal)
    const saved = await restarted.saveArtifacts(f.account, id, signal)
    expect(saved.origin).toEqual(origin)
    expect(saved.saved?.map(item => item.key)).toEqual(['layer-1', 'animation', 'vector'])
    expect((await restarted.records({ owner: f.account.owner }))[0]?.saved).toEqual(saved.saved)
    expect(await restarted.records({ owner: 'other-account' })).toEqual([])
    expect(f.calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/v1/media-v2/quotes', '/v1/media-v2/tasks'])
  })

  it.each([undefined, { planId: 'other-plan' }, { sessionId: 'other-chat' }, { workspaceRoot: '/other-workspace' },
    { shotIds: ['shot-2'] }])('rejects an omitted or changed original binding before network: %j', async (change) => {
    const f = await setup(), signal = new AbortController().signal
    await f.client.quote(f.account, request, signal, origin)
    const before = f.calls.length
    await expect(f.client.quote(f.account, request, signal, change === undefined ? undefined : { ...origin, ...change }))
      .rejects.toMatchObject({ code: 'operation_conflict' })
    expect(f.calls).toHaveLength(before)
    expect((await f.client.records(f.account))[0]?.origin).toEqual(origin)
  })

  it('does not backfill a plan into an existing unbound operation', async () => {
    const f = await setup(), signal = new AbortController().signal
    await f.client.quote(f.account, request, signal)
    const before = f.calls.length
    await expect(f.client.quote(f.account, request, signal, origin)).rejects.toMatchObject({ code: 'operation_conflict' })
    expect(f.calls).toHaveLength(before)
    expect((await f.client.records(f.account))[0]?.origin).toBeUndefined()
  })

  it('recovers a lost original quote and origin through GET only, including after a restart', async () => {
    const f = await setup(), signal = new AbortController().signal
    f.send.mockImplementationOnce(async () => { throw new Error('lost original free quote') })
    await expect(f.client.quote(f.account, request, signal, origin)).rejects.toMatchObject({ code: 'request_unavailable', status: 0, stage: 'quote' })
    expect((await f.client.records(f.account))[0]?.origin).toEqual(origin)
    const restarted = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory: f.directory, timeoutMs: 1000, creditsPerYuan: 1000 })
    const recovered = await restarted.quote(f.account, request, signal, origin)
    expect(recovered.origin).toEqual(origin)
    expect(recovered.task?.artifacts).toHaveLength(3)
    expect(f.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it.each([{ ...origin, workspaceRoot: 'relative' }, { ...origin, shotIds: [] },
    { ...origin, shotIds: ['shot-1', 'shot-1'] }, { ...origin, assetId: 'asset-1' }])('rejects an invalid local origin before quotation: %j', async (invalid) => {
    const f = await setup()
    await expect(f.client.quote(f.account, request, new AbortController().signal, invalid)).rejects.toMatchObject({ code: 'invalid_request' })
    expect(f.calls).toEqual([])
    expect(await f.client.records(f.account)).toEqual([])
  })
})


describe('exact thirty-second receipt boundaries', () => {
  const requested = { ...request, model: 'ycapi-minimax-h3', intent: 'text', assets: {},
    parameters: { prompt: 'One continuous original30s work', duration: '30', count: 1, resolution: '1080p' } }
  const originalQuote = { ...quote, ...requested }

  it('already rejects a free quote changed from30s to15s and only queries its retained original UUID afterwards', async () => {
    const f = await setup(), signal = new AbortController().signal
    f.send.mockImplementation(async (path, init) => {
      f.calls.push({ path, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
      if (path.endsWith('/quotes')) return new Response(JSON.stringify({ success: true, data: {
        ...originalQuote, parameters: { ...requested.parameters, duration: '15' },
      } }))
      if (path.endsWith('/operations/' + id)) return new Response(JSON.stringify({ success: false,
        error: { code: 'operation_unknown', message: 'Original quote unavailable' } }), { status: 404 })
      throw new Error('No generation or catalog probe is permitted')
    })
    await expect(f.client.quote(f.account, requested, signal)).rejects.toMatchObject({ code: 'quote_changed' })
    expect(await f.client.record(f.account, id)).toMatchObject({ state: 'quoting', request: requested })
    await expect(f.client.submit(f.account, id, signal)).rejects.toMatchObject({ code: 'operation_unknown', status: 404 })
    expect(f.calls.map(call => [call.method, call.path])).toEqual([
      ['POST', '/v1/media-v2/quotes'], ['GET', '/v1/media-v2/operations/' + id],
    ])
    expect((await f.client.record(f.account, id)).request.parameters.duration).toBe('30')
  })

  it('already rejects a cached unaccepted15s quote against the frozen30s request before a task POST or fence change', async () => {
    const f = await setup(), signal = new AbortController().signal
    f.send.mockImplementation(async (path, init) => {
      f.calls.push({ path, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
      if (!path.endsWith('/quotes')) throw new Error('No task, catalog or upstream probe is permitted')
      return new Response(JSON.stringify({ success: true, data: originalQuote }))
    })
    const original = await f.client.quote(f.account, requested, signal)
    if (original.quote === undefined) throw new Error('Missing original synthetic quote')
    const directories = await readdir(f.directory)
    if (directories.length !== 1 || directories[0] === undefined) throw new Error('Expected one private owner directory')
    const path = join(f.directory, directories[0], id + '.json')
    await writeFile(path, JSON.stringify({ ...original, quote: {
      ...original.quote, parameters: { ...requested.parameters, duration: '15' },
    } }))
    const before = await readFile(path)
    await expect(f.client.submit(f.account, id, signal)).rejects.toMatchObject({ code: 'quote_changed' })
    expect(await readFile(path)).toEqual(before)
    expect(f.calls.map(call => [call.method, call.path])).toEqual([['POST', '/v1/media-v2/quotes']])
  })

  it('already restores an accepted30s snapshot and every original artifact after current configuration is unavailable', async () => {
    const f = await setup(), signal = new AbortController().signal
    const origin = { planId: 'original-plan30', sessionId: 'original-chat30', workspaceRoot: '/workspace', shotIds: ['original-shot30'] }
    const outputs = [
      { key: 'main', type: 'video', mime_type: 'video/mp4', role: 'main', order: 0,
        bytes: Buffer.from([0, 0, 0, 16, 102, 116, 121, 112, 109, 112, 52, 50, 0, 0, 0, 0]) },
      { key: 'preview', type: 'image', mime_type: 'image/png', role: 'preview', order: 1,
        bytes: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]) },
      { key: 'notes', type: 'file', mime_type: 'text/plain', role: 'auxiliary', order: 2, bytes: Buffer.from('Original delivery notes') },
    ]
    const originalTask = { ...task, model: requested.model, kind: 'video', artifacts: outputs.map(({ bytes, ...artifact }) => ({
      ...artifact, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      content_url: `/v1/tasks/${task.id}/artifacts/${artifact.key}/content`,
    })) }
    let currentConfigurationUnavailable = false
    f.send.mockImplementation(async (path, init) => {
      f.calls.push({ path, method: init.method ?? 'GET', body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined })
      let data: unknown
      if (path.endsWith('/quotes') && !currentConfigurationUnavailable) data = originalQuote
      else if (path.endsWith('/tasks') && !currentConfigurationUnavailable) data = { task: originalTask, replayed: false }
      else if (path.endsWith('/operations/' + id)) data = { client_operation_id: id, state: 'accepted', quote_id: quote.quote_id,
        task: originalTask, quote: { ...originalQuote, operation_state: 'accepted', task: originalTask } }
      else if (path.endsWith('/tasks/' + task.id)) data = { task: originalTask }
      else {
        const artifact = outputs.find(item => path.endsWith(`/artifacts/${item.key}/content`))
        if (artifact !== undefined) return new Response(artifact.bytes, { headers: { 'content-type': artifact.mime_type } })
        throw new Error('Current configuration must not be read and original generation must not be retried')
      }
      return new Response(JSON.stringify({ success: true, data }))
    })
    await f.client.quote(f.account, requested, signal, origin)
    await f.client.submit(f.account, id, signal)
    currentConfigurationUnavailable = true
    const restarted = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory: f.directory,
      timeoutMs: 1000, creditsPerYuan: 1000, output: async () => ({ write: async (filename, bytes) => {
        const path = join(f.directory, filename); await writeFile(path, bytes); return { path }
      }, publish: async () => { throw new Error('Unused') } }) })
    expect((await restarted.query(f.account, id, signal)).quote?.parameters.duration).toBe('30')
    const saved = await restarted.saveArtifacts(f.account, id, signal)
    expect(saved.origin).toEqual(origin)
    expect(saved.request).toEqual(requested)
    expect(saved.task?.id).toBe(task.id)
    expect(saved.saved?.map(item => item.key)).toEqual(['main', 'preview', 'notes'])
    for (const artifact of outputs) {
      const retained = saved.saved?.find(item => item.key === artifact.key)
      if (retained === undefined) throw new Error('Missing original saved output')
      expect(await readFile(retained.path)).toEqual(artifact.bytes)
    }
    expect(f.calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/v1/media-v2/quotes', '/v1/media-v2/tasks'])
    expect(f.calls.some(call => call.path.endsWith('/models'))).toBe(false)
  })
})


it('persists the same native refund, UUID and ordered references through restart and GET-only recovery', async () => {
  const financial = { schema_version: 1, task_id: task.id, model: request.model, media_kind: 'image', state: 'refunded',
    resolution: 'platform_undelivered_refunded', refund_confirmed: true, refunded_at: 1798408351, funding_sources: ['paid'],
    provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true }
  const f = await setup({ ...task, status: 'unknown', is_final: false, artifacts: [], financial_resolution: financial })
  const signal = new AbortController().signal
  await f.client.quote(f.account, request, signal)
  await f.client.submit(f.account, id, signal)
  const before = await f.client.record(f.account, id)
  expect(before.task).toMatchObject({ status: 'unknown', is_final: false, financial_resolution: financial })
  const restarted = new MediaV2Client({ baseUrl: 'http://127.0.0.1:1/harness', directory: f.directory, timeoutMs: 1000, creditsPerYuan: 1000 })
  expect(await restarted.record(f.account, id)).toEqual(before)
  const count = f.calls.length
  await restarted.quote(f.account, request, signal)
  await restarted.submit(f.account, id, signal)
  const recovered = await restarted.query(f.account, id, signal)
  expect(recovered.request).toEqual(before.request)
  expect(recovered.request.assets.images).toEqual(['ma2-first', 'ma2-second'])
  expect(recovered.task).toEqual(before.task)
  expect(f.calls.slice(count).every(call => call.method === 'GET')).toBe(true)
  expect(f.calls.filter(call => call.path.endsWith('/quotes') && call.method === 'POST')).toHaveLength(1)
  expect(f.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
  f.send.mockImplementation(async (path, init) => {
    f.calls.push({ path, method: init.method ?? 'GET', body: undefined })
    if (path.endsWith('/operations/' + id)) return Response.json({ success: true, data: { client_operation_id: id, state: 'accepted', quote_id: quote.quote_id, task } })
    return Response.json({ success: true, data: { task } })
  })
  const delivered = await restarted.query(f.account, id, signal)
  expect(delivered.task).toMatchObject({ status: 'succeeded', is_final: true, financial_resolution: financial, artifacts: task.artifacts.map(({ content_url: _url, ...artifact }) => artifact) })
  expect(f.calls.slice(count).every(call => call.method === 'GET')).toBe(true)
})
