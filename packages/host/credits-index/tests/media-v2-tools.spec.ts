import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { mediaSession } from './fixtures/session.ts'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { JobId } from '@deepseek-ai/dsh-jobs'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import { MediaV2Client, MediaV2Error, type MediaV2Account } from '../src/media-v2-client.ts'
import { mediaV2Object } from '../src/media-v2-protocol.ts'
import { registerMediaV2Tools } from '../src/media-v2-tools.ts'
import { CreativeError, CreativeStore } from '../src/creative-store.ts'
import { registerVideoGenerationIntent } from '../src/video-generation-intent.ts'
import { registerMediaSelectionProjection } from '../src/media-request-selection.ts'
import type { MediaRequestSelection } from '../src/media-preferences-types.ts'
import { nativeVideoWorkTools } from '../src/native-video-work-tools.ts'
import { VideoWorkStore } from '../src/video-work-store.ts'
import { claimChatVideoWork, existingVideoWorkResult } from '../src/video-work-execution.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

it('keeps separate planned shots on one finished work while retaining exact overlap receipts', async () => {
  const f = await planToolFixture(true), planId = await f.ownedPlan()
  const ids: string[] = []
  for (const shot of ['shot-1', 'shot-2']) {
    const quote = await f.call('quote_media_operation', { ...f.input, model: 'native-video-one',
      plan_id: planId, shot_ids: [shot] })
    expect(quote.status).toBe('quoted')
    const id = String(quote.client_operation_id)
    ids.push(id)
    const submitted = await f.call('generate_media_operation', { client_operation_id: id })
    expect(submitted.status).toBe('background')
    expect((await f.ctx.jobs.wait(JobId(String(submitted.job_id)), 2000, f.agent.id)).status).toBe('completed')
    expect((await f.client.record(f.account, id)).task?.status).toBe('succeeded')
  }
  expect(new Set(ids).size).toBe(2)
  const repeated = await f.call('quote_media_operation', { ...f.input, model: 'native-video-two',
    work_key: 'must-not-recreate-shot', plan_id: planId, shot_ids: ['shot-1'] })
  expect(repeated).toMatchObject({ status: 'existing', client_operation_id: ids[0], client_operation_ids: ids })
  expect(f.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(2)
  const legacy = await claimChatVideoWork(f.works, f.creative, f.owner,
    { grant: { schema: 1, ...f.source, callId: 'legacy', rootCallId: 'legacy' }, calls: [], evidence: [] })
  if (legacy.kind !== 'existing') throw new Error('Expected original native parent')
  expect(existingVideoWorkResult(legacy)).toMatchObject({ client_operation_ids: ids })
})

it.each(['legacy', 'native-batch', 'missing-task-batch', 'refunded-delivered'] as const)('runs the real model-tool/job registry with %s and sends once', async (variant) => {
  const batchEnabled = variant !== 'legacy' && variant !== 'refunded-delivered', missingTaskBatch = variant === 'missing-task-batch'
  const directory = await mkdtemp(join(tmpdir(), 'media-v2-tools-'))
  const ctx = new Context()
  cleanups.push(async () => { await rm(directory, { recursive: true, force: true }) })
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(ToolJobs)
  const session = mediaSession(SessionId('native-media-owner'))
  const agent: Agent = { id: session.id, ctx, session, options: {}, model: unsupportedModel(), status: 'running',
    inbox: { nextTurn: [], nextStep: [], clear: vi.fn(), append: vi.fn(), prepend: vi.fn(),
      replace: () => false, remove: () => false, splice: () => [] },
    send: vi.fn(), steer: vi.fn(), followup: vi.fn(), inject: vi.fn(), cancel: vi.fn(), whenIdle: async () => {},
    runMaintenance: async work => await work(new AbortController().signal) }
  await ctx.agents.register(agent)
  const id = '92908b6b-6de4-4652-9b72-00d58376a722'
  const batch = { schema_version: 1, requested_output_count: 2, expected_main_output_count: 2, output_duration_seconds: 5,
    total_output_seconds: 10, meter: 'total_output_seconds', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: 'd'.repeat(64) }
  const request = { client_operation_id: id, model: batchEnabled ? 'video-native-batch' : 'image-layers', model_version: 'schema', intent: 'text',
    parameters: { prompt: '原创分层图', controls: { layers: [{ name: 'front', mask: null }] }, ...batchEnabled ? { count: 2, duration: 5 } : {} }, assets: {} }
  const quote = { ...request, quote_id: 'quote-original', request_sha256: 'a'.repeat(64), retail_cny: '0.3',
    expires_at: Math.floor(Date.now() / 1000) + 600, operation_state: 'quoted', ...batchEnabled ? { batch } : {} }
  const task = { id: 'task-original', model: request.model, kind: batchEnabled ? 'video' : 'image', status: 'succeeded', is_final: true,
    ...batchEnabled && !missingTaskBatch ? { batch: { ...batch, received_main_output_count: 2, completeness: 'complete' } } : {},
    ...variant === 'refunded-delivered' ? { financial_resolution: { schema_version: 1, task_id: 'task-original', model: request.model,
      media_kind: 'image', state: 'refunded', resolution: 'platform_undelivered_refunded', refund_confirmed: true,
      refunded_at: 1798408351, funding_sources: ['paid'], provider_status_at_refund: 'UNKNOWN', automatic_retry: false,
      original_operation_closed: true } } : {},
    created_at: 1, updated_at: 2, artifacts: ['one', 'two'].map((key, order) => ({ key, order, type: batchEnabled ? 'video' : 'image',
      ...batchEnabled ? { role: 'main', output_id: `main-${order + 1}`, output_index: order } : {},
      mime_type: batchEnabled ? 'video/mp4' : 'image/gif', content_url: `/v1/tasks/task-original/artifacts/${key}/content` })) }
  const recursiveSchema = { type: 'object', properties: { prompt: { type: 'string' }, controls: { type: 'object',
    properties: { layers: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, mask: { type: 'null' } } } } } } } }
  const audioModel = { id: 'synthetic-audio', display_name: 'Synthetic audio compatibility', kind: 'audio', model_version: 'audio-schema',
    enabled: true, parameters_schema: recursiveSchema, parameter_conditions: { schema_version: 999, '$future-rule': true }, conditions: { control: { when: { mode: ['custom'] }, required: ['lyrics'] } },
    asset_fields: [], intents: [{ id: 'text', label: 'Text', requires_assets: false }], pricing: { display: 'quote required', quote_required: true } }
  const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 7]), uploadId = '81fb485c-9f4c-490c-a9d7-dced6974d04e'
  const asset = { asset_id: 'ma2-original-image', client_asset_id: uploadId, model: request.model, state: 'ready', media_kind: 'image',
    mime_type: 'image/png', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), expires_at: 2000000000 }
  let submissions = 0, assetReads = 0, uploads = 0
  const account = { owner: 'synthetic-no-credential', fetch: async (path: string, init: RequestInit): Promise<Response> => {
    let data: unknown
    if (path.endsWith('/models')) data = { capabilities: { media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true, parameter_conditions_v1: true, native_video_batch_v1: true }, models: [{ id: request.model, display_name: 'Layer image', kind: batchEnabled ? 'video' : 'image', model_version: 'schema', enabled: true, parameters_schema: recursiveSchema,
      asset_fields: [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 0, max_items: 2, mime_types: ['image/png'], constraints: { max_bytes: 5 * 1024 * 1024 } }],
      intents: [{ id: 'text', label: 'Text', requires_assets: false }], pricing: { display: 'quote required', quote_required: true } }, audioModel] }
    else if (path.endsWith('/quotes')) {
      if (typeof init.body !== 'string') throw new Error('Missing original quote JSON')
      expect(JSON.parse(init.body)).toEqual(request); data = quote
    }
    else if (path.endsWith('/assets')) {
      uploads += 1
      const form = await new Request('https://synthetic.invalid/assets', init).formData()
      const file = form.get('file')
      if (!(file instanceof File)) throw new Error('Missing original uploaded file')
      expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes)
      const receivedId = form.get('client_asset_id')
      if (typeof receivedId !== 'string') throw new Error('Missing original upload identity')
      asset.client_asset_id = receivedId; data = asset
    }
    else if (path.includes('/assets/by-client-id/')) data = asset
    else if (path.endsWith('/tasks')) { submissions += 1; data = { task, replayed: false } }
    else if (path.includes('/operations/')) data = { client_operation_id: id, quote_id: quote.quote_id, state: 'accepted', task }
    else if (path.endsWith('/tasks/task-original')) data = { task }
    else if (path.endsWith('/content')) return new Response(batchEnabled
      ? Buffer.from([0, 0, 0, 16, 102, 116, 121, 112, 109, 112, 52, 50, 0, 0, 0, 0]) : 'GIF89a original',
    { headers: { 'content-type': batchEnabled ? 'video/mp4' : 'image/gif' } })
    else throw new Error(`Unexpected route ${path} ${init.method}`)
    return new Response(JSON.stringify({ success: true, data }))
  } }
  const client = new MediaV2Client({ baseUrl: 'http://synthetic.invalid', directory, timeoutMs: 1000, creditsPerYuan: 1000,
    output: async () => ({ write: async (filename, bytes) => {
      const path = join(directory, filename); await writeFile(path, bytes); return { path }
    }, publish: async () => { throw new Error('Unused') } }) })
  await ctx.plugin(async (scope: Context) => {
    await registerVideoGenerationIntent(scope)
    scope.inject(['tools', 'jobs'], (owner) => {
      registerMediaV2Tools(owner, { client, pollIntervalMs: 1, taskTimeoutMs: 2000, capture: async () => account,
        readAsset: async (_path, _exec, maximum) => {
          assetReads += 1; expect(maximum).toBe(5 * 1024 * 1024)
          return { filename: 'source.png', mime: 'image/png', bytes }
        } })
    })
  })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: '按已选模型生成分层图片' }] }), { surfaceOp: 'append' })
  let calls = 0
  const call = async (name: string, args: Record<string, unknown>, turn = 1) => {
    const callId = ToolCallId(`media-runtime-${String(++calls)}`)
    session.append('tool/call', { turn, step: 1, callId, name, arguments: JSON.stringify(args) })
    const result = await executeToolFixture(ctx, { name, arguments: args, callId, agent, signal: new AbortController().signal })
    return result.content.filter(part => part.type === 'text').map(part => part.text).join('')
  }
  const summary = mediaV2Object(JSON.parse(await call('list_media_models_v2', {})))
  expect(summary.details_included).toBe(false)
  expect(JSON.stringify(summary)).not.toContain('parameters_schema')
  const details = mediaV2Object(JSON.parse(await call('list_media_models_v2', { model: request.model })))
  expect(details.details_included).toBe(true)
  expect(JSON.stringify(details)).toContain('parameters_schema')
  expect(mediaV2Object(details.models instanceof Array ? details.models[0] : {}).parameters_schema).toEqual(recursiveSchema)
  const audio = mediaV2Object(JSON.parse(await call('list_media_models_v2', { kind: 'audio', model: audioModel.id })))
  expect(audio.models).toEqual([{ ...audioModel, pricing: { ...audioModel.pricing, credits_per_yuan: 1000 } }])
  expect(mediaV2Object(JSON.parse(await call('quote_media_operation', request))).quote).toMatchObject({ parameters: request.parameters })
  const uploaded = mediaV2Object(JSON.parse(await call('upload_media_asset', { model: request.model, path: 'source.png', field: 'images' })))
  // Read the stable Host-assigned upload identity from the actual result, rather than inventing another attempt.
  const actualAsset = mediaV2Object(uploaded.asset)
  expect(actualAsset.asset_id).toBe(asset.asset_id)
  await call('upload_media_asset', { model: request.model, path: 'source.png', client_asset_id: actualAsset.client_asset_id })
  expect(assetReads).toBe(1); expect(uploads).toBe(1)
  const first = mediaV2Object(JSON.parse(await call('generate_media_operation', { client_operation_id: id })))
  expect(first.status).toBe('background')
  const job = JobId(String(first.job_id))
  expect((await ctx.jobs.wait(job, 2000, agent.id)).status).toBe(missingTaskBatch ? 'failed' : 'completed')
  const output = await call('job_output', { job_id: job })
  if (variant === 'refunded-delivered') {
    expect(output).toContain('额度已按原资金来源返还')
    expect(output).not.toContain('上游结果仍未确认')
    const retained = mediaV2Object(JSON.parse(await call('query_media_operation', { client_operation_id: id })))
    expect(retained.status).toBe('succeeded')
    expect(retained.code).toBe('MEDIA_PLATFORM_REFUNDED')
    expect(retained.quote).toBeDefined()
    expect(retained.paths).toHaveLength(2)
    expect(mediaV2Object(retained.task).financial_resolution).toBeDefined()
  }

  if (missingTaskBatch) {
    const recovered = mediaV2Object(JSON.parse(await call('query_media_operation', { client_operation_id: id })))
    expect(recovered.status).toBe('unconfirmed')
    expect(recovered.paths).toBeUndefined()
    expect(mediaV2Object(recovered.task).id).toBe(task.id)
    expect(mediaV2Object(recovered.task).artifacts).toHaveLength(2)
  } else {
    expect(output).toMatch(batchEnabled ? /one-视频-01-[a-f0-9-]{36}\.mp4/u : /one-成图-01-[a-f0-9-]{36}\.gif/u)
    expect(output).toMatch(batchEnabled ? /two-视频-02-[a-f0-9-]{36}\.mp4/u : /two-成图-02-[a-f0-9-]{36}\.gif/u)
    if (batchEnabled) expect(output).toContain('requested_output_count')
  }
  await call('generate_media_operation', { client_operation_id: id })
  await Promise.all(ctx.jobs.list(agent.id).map(view => ctx.jobs.wait(view.id, 2000, agent.id)))
  expect(submissions).toBe(1)
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  session.append('turn/start', { turn: 2 })
  const notice = mediaV2Object(JSON.parse(await call('generate_media_operation', { client_operation_id: id }, 2)))
  expect(notice).toMatchObject({ status: 'unconfirmed', code: 'human_request_required', client_operation_id: id })
  const recovered = mediaV2Object(JSON.parse(await call('query_media_operation', { client_operation_id: id }, 2)))
  expect(recovered).toMatchObject({ status: missingTaskBatch ? 'unconfirmed' : 'succeeded', client_operation_id: id })
  expect(mediaV2Object(recovered.task).id).toBe(task.id)
  if (missingTaskBatch) expect(recovered.paths).toBeUndefined()
  else expect(recovered.paths).toHaveLength(2)
  expect(submissions).toBe(1)
})


async function planToolFixture(nativeWorks = false) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'media-v2-plan-tools-'))), ctx = new Context()
  cleanups.push(async () => { await rm(directory, { recursive: true, force: true }) })
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry); await ctx.plugin(LocalJobRegistry); await ctx.plugin(ToolJobs)
  const makeAgent = async (name: string) => {
    const id = SessionId(name), session = mediaSession(id, [], { version: SESSION_FORMAT_VERSION, id, createdAt: 0,
      isSeeded: false, cwd: directory })
    const agent: Agent = { id, ctx, session, options: {}, model: unsupportedModel(), status: 'running',
      inbox: { nextTurn: [], nextStep: [], clear: vi.fn(), append: vi.fn(), prepend: vi.fn(),
        replace: () => false, remove: () => false, splice: () => [] },
      send: vi.fn(), steer: vi.fn(), followup: vi.fn(), inject: vi.fn(), cancel: vi.fn(), whenIdle: async () => {},
      runMaintenance: async work => await work(new AbortController().signal) }
    await ctx.agents.register(agent)
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: '按计划完成两份独立作品' }] }), { surfaceOp: 'append' })
    return agent
  }
  const agent = await makeAgent('original-plan-chat'), otherAgent = await makeAgent('other-plan-chat')
  const requests = new Map<string, Record<string, unknown>>(), calls: { method: string; path: string; body?: unknown }[] = []
  const identity = { accountId: 'original-account', sessionFingerprint: 'synthetic-login' }
  const current = async () => identity
  const owner = { ...identity, sessionId: agent.id, workspaceRoot: directory }
  const works = new VideoWorkStore({ directory: join(directory, 'works'), current })
  const creative = new CreativeStore({ directory: join(directory, 'creative'), current,
    video: async () => { throw new Error('Native tool tests cannot submit through legacy video') } })
  const human = agent.session.snapshotEvents().find(event => event.type === 'user/message')
  if (human?.type !== 'user/message') throw new Error('Missing logged human request')
  const source = { messageId: human.data.id, sourceSeq: human.seq, turn: 1 }
  const nativeBatch = (request: Record<string, unknown>) => {
    const count = Number(mediaV2Object(request.parameters).count ?? 1)
    return count === 1 ? undefined : { schema_version: 1, requested_output_count: count, expected_main_output_count: count,
      output_duration_seconds: 5, total_output_seconds: count * 5, meter: 'total_output_seconds', admission_unit: 'native_operation',
      admission_weight: 1, partial_policy: 'retain_reservation_until_complete', policy_revision: 'd'.repeat(64) }
  }
  const nativeVideo = (model: unknown) => nativeWorks && typeof model === 'string' && model.startsWith('native-video-')
  let currentOwner = nativeWorks ? `${identity.accountId}:${identity.sessionFingerprint}` : 'original-account'
  let allowPlan = true, loseSubmit = false, turn = 1, allowedPlan = 'plan-original'
  const account: MediaV2Account = { owner: currentOwner, fetch: async (path: string, init: RequestInit) => {
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method ?? 'GET', path, ...body === undefined ? {} : { body } })
    const makeQuote = (request: Record<string, unknown>) => ({ ...request, quote_id: 'quote-' + String(request.client_operation_id),
      request_sha256: 'a'.repeat(64), retail_cny: '0.30', expires_at: Math.floor(Date.now() / 1000) + 600, operation_state: 'quoted',
      ...nativeVideo(request.model) && nativeBatch(request) !== undefined ? { batch: nativeBatch(request) } : {} })
    const makeTask = (id: string) => {
      const request = requests.get(id), video = request !== undefined && nativeVideo(request.model)
      const batch = video && request !== undefined ? nativeBatch(request) : undefined
      return { id: 'task-' + id, model: nativeWorks ? request?.model : 'model-original', kind: video ? 'video' : 'image', status: 'succeeded', is_final: true,
        ...batch === undefined ? {} : { batch: { ...batch, received_main_output_count: batch.requested_output_count, completeness: 'complete' } },
        created_at: 1, updated_at: 2,
        artifacts: (video ? Array.from({ length: Number(mediaV2Object(request?.parameters).count ?? 1) }, (_, order) => `video-output-${order + 1}`)
          : ['first', 'second']).map((key, order) => ({ key, order, type: video ? 'video' : 'image', mime_type: video ? 'video/mp4' : 'image/gif',
          ...batch === undefined ? {} : { role: 'main', output_id: `main-${order + 1}`, output_index: order },
          content_url: `/v1/tasks/task-${id}/artifacts/${key}/content` })) }
    }
    let data: unknown
    if (path.endsWith('/models')) data = { capabilities: { media_generation_v2: true, quote_required: true,
      durable_operation_receipt: true, all_artifacts: true, ...nativeWorks ? { native_video_batch_v1: true } : {} },
    models: nativeWorks ? ['model-original', 'native-video-one', 'native-video-two'].map(id => ({ id, display_name: id,
      kind: id === 'model-original' ? 'image' : 'video', model_version: 'v1', enabled: true,
      parameters_schema: { type: 'object', properties: { prompt: { type: 'string' }, count: { type: 'number' }, duration: { type: 'number' } } },
      asset_fields: [], intents: [{ id: 'text', label: 'Text', requires_assets: false }], pricing: { display: 'Quote required', quote_required: true } })) : [] }
    else if (path.endsWith('/quotes')) {
      const request = mediaV2Object(body); requests.set(String(request.client_operation_id), request); data = makeQuote(request)
    } else if (path.endsWith('/tasks')) {
      if (loseSubmit) { loseSubmit = false; throw new Error('Lost reply after original acceptance') }
      if (nativeWorks) {
        const id = String(mediaV2Object(body).client_operation_id), record = await client.record(account, id)
        if (nativeVideo(record.request.model)) {
          expect(record.video_work?.workIds).toHaveLength(Number(record.request.parameters.count ?? 1))
          for (const workId of record.video_work?.workIds ?? []) {
            const retained = await works.claim(owner, source, workId)
            expect(retained).toMatchObject({ kind: 'existing', work: { state: 'linked' } })
            if (record.video_work?.part === undefined) expect(retained.work.nativeOperationId).toBe(id)
            else expect(retained.work.nativePlan?.operations).toContainEqual({ clientOperationId: id,
              shotIds: record.video_work.part.shotIds })
          }
        }
      }
      data = { task: makeTask(String(mediaV2Object(body).client_operation_id)), replayed: false }
    }
    else if (path.includes('/operations/')) {
      const id = path.split('/').at(-1)!, request = requests.get(id)
      if (request === undefined) throw new Error('Missing original request')
      data = { client_operation_id: id, quote_id: 'quote-' + id, state: 'accepted', task: makeTask(id) }
    } else if (path.includes('/artifacts/')) return path.includes('/artifacts/video-output-')
      ? new Response(Buffer.from([0, 0, 0, 16, 102, 116, 121, 112, 109, 112, 52, 50, 0, 0, 0, 0]), { headers: { 'content-type': 'video/mp4' } })
      : new Response('GIF89a exact synthetic original', { headers: { 'content-type': 'image/gif' } })
    else if (path.includes('/tasks/task-')) data = { task: makeTask(path.split('/').at(-1)!.slice(5)) }
    else throw new Error('Unexpected synthetic path ' + path)
    return new Response(JSON.stringify({ success: true, data }))
  } }
  const client = new MediaV2Client({ baseUrl: 'http://synthetic.invalid', directory, timeoutMs: 1000, creditsPerYuan: 1000,
    output: async () => ({ write: async (filename, bytes) => {
      const path = join(directory, filename); await writeFile(path, bytes); return { path }
    },
    publish: async () => { throw new Error('Unused') } }) })
  const capture = vi.fn(async () => ({ ...account, owner: currentOwner }))
  await ctx.plugin(async (scope: Context) => {
    await registerVideoGenerationIntent(scope)
    scope.inject(['tools', 'jobs'], (owner) => { registerMediaV2Tools(owner, { client, pollIntervalMs: 1, taskTimeoutMs: 2000,
      ...nativeWorks ? nativeVideoWorkTools(() => ({ client, store: works, creative, current })) : {},
      capture, readAsset: async () => { throw new Error('No upload permitted') },
      resolvePlan: async (exec, planId, target, accountOwner) => {
        if (!allowPlan || accountOwner !== currentOwner || exec.agent?.id !== agent.id || planId !== allowedPlan
          || target.shotIds?.some(id => !['shot-1', 'shot-2'].includes(id)) || target.assetId !== undefined && target.assetId !== 'asset-1') {
          throw new MediaV2Error('plan_access_denied', 'Cannot use this plan in the current scope', 403)
        }
        return { planId, sessionId: agent.id, workspaceRoot: directory, ...target }
      } }) })
  })
  let callCount = 0
  const call = async (name: string, args: Record<string, unknown>, caller = agent) => {
    const callId = ToolCallId('plan-call-' + String(++callCount))
    caller.session.append('tool/call', { turn, step: 1, callId, name, arguments: JSON.stringify(args) })
    const response = await executeToolFixture(ctx, { name, arguments: args, callId, agent: caller, signal: new AbortController().signal })
    return mediaV2Object(JSON.parse(response.content.filter(part => part.type === 'text').map(part => part.text).join('')))
  }
  const input = { model: 'model-original', model_version: 'v1', intent: 'text', parameters: { prompt: 'Original exact plan work' }, assets: {} }
  return { ctx, agent, otherAgent, directory, calls, client, account, input, call, capture, works, creative, owner, source,
    ownedPlan: async () => {
      allowedPlan = await creative.updatePlan(owner, { kind: 'video', title: 'Owned two-shot plan', brief: 'Two shots in one video', style: 'Natural',
        characters: [], assets: [], shots: ['shot-1', 'shot-2'].map((id, index) => ({ id, order: index + 1,
          title: id, durationSeconds: 5, camera: 'Wide', scene: 'Studio', action: 'Walk', prompt: id,
          dialogue: '', subtitles: '', characterIds: [], assetIds: [] })) })
      return allowedPlan
    },
    denyPlan: () => { allowPlan = false }, changeAccount: () => { currentOwner = 'changed-account' },
    workspaceAgent: (): Agent => ({ ...agent, session: mediaSession(agent.id, agent.session.snapshotEvents(),
      { ...agent.session.header, cwd: join(directory, 'another-workspace') }) }),
    loseNextSubmit: () => { loseSubmit = true },
    nextHuman: () => {
      agent.session.append('turn/end', { turn, reason: { kind: 'completed' } }); turn += 1
      agent.session.append('turn/start', { turn })
      agent.session.append('user/message', createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'text', text: '在同一个计划中再制作一份新的独立作品' }] }), { surfaceOp: 'append' })
    } }
}

it.each(['network', 'timeout', 'auth', 'protocol'] as const)('classifies native media failures without replaying the original operation: %s', async (kind) => {
  const f = await planToolFixture(), id = 'c1092a16-2d0b-48cc-a1e9-f9fc2c442457'
  const observed: { path: string; method: string }[] = []
  const original = f.account.fetch.bind(f.account)
  const fetch = vi.spyOn(f.account, 'fetch').mockImplementation(async (path, init) => {
    observed.push({ path, method: init.method ?? 'GET' })
    if (path.endsWith('/quotes')) {
      if (kind === 'network') throw Object.assign(new TypeError('sensitive-internal-detail'), { cause: { code: 'ECONNRESET' } })
      if (kind === 'timeout') throw new DOMException('sensitive-internal-detail', 'TimeoutError')
      if (kind === 'auth') throw new CreativeError('AUTH_REQUIRED', 401, 'sensitive-internal-detail')
      return Response.json({ success: true, data: { malformed_quote: 'sensitive-internal-detail' } })
    }
    if (path.includes('/operations/')) return Response.json({ success: false,
      error: { code: 'operation_unknown', message: '原操作尚未确认，请保留原编号。' } }, { status: 404 })
    return await original(path, init)
  })
  try {
    const failed = await f.call('quote_media_operation', { ...f.input, client_operation_id: id })
    const expected = { network: 'network_unavailable', timeout: 'request_timeout', auth: 'auth_required', protocol: 'response_invalid' }[kind]
    expect(failed).toMatchObject({ status: 'unconfirmed', code: expected, stage: 'quote', client_operation_id: id })
    expect(JSON.stringify(failed)).not.toContain('sensitive-internal-detail')
    const record = await f.client.record(f.account, id)
    expect(record.state).toBe('quoting')
    expect(record.request).toEqual({ client_operation_id: id, ...f.input })
    expect(record.task).toBeUndefined()
    const recovered = await f.call('query_media_operation', { client_operation_id: id })
    expect(recovered).toMatchObject({ status: 'unconfirmed', code: 'operation_unknown', client_operation_id: id })
    expect(await f.client.record(f.account, id)).toEqual(record)
    expect(observed.filter(call => call.path.endsWith('/quotes'))).toHaveLength(1)
    expect(observed.filter(call => call.path.endsWith('/tasks'))).toHaveLength(0)
    expect(observed.filter(call => call.path.includes('/operations/'))).toHaveLength(1)
  } finally { fetch.mockRestore() }
})

it.each(['invalid-json', 'unreadable-record'] as const)('classifies native media receipt failures without exposing local paths: %s', async (kind) => {
  const f = await planToolFixture(), id = '4bb4ee56-8b7b-4851-969c-87b223466e66'
  const directory = join(f.directory, createHash('sha256').update('http://synthetic.invalid\n' + f.account.owner).digest('hex'))
  if (kind === 'invalid-json') {
    await f.call('quote_media_operation', { ...f.input, client_operation_id: id })
    await writeFile(join(directory, id + '.json'), '{"sensitive-internal-detail":')
  } else await mkdir(join(directory, id + '.json'), { recursive: true })
  const before = f.calls.length
  const result = await f.call('query_media_operation', { client_operation_id: id })
  expect(result).toMatchObject({ status: 'unconfirmed', code: kind === 'invalid-json' ? 'receipt_invalid' : 'receipt_storage_unavailable',
    stage: 'receipt', client_operation_id: id })
  expect(JSON.stringify(result)).not.toContain(f.directory)
  expect(JSON.stringify(result)).not.toContain('sensitive-internal-detail')
  expect(f.calls).toHaveLength(before)
  if (kind === 'invalid-json') expect(await readFile(join(directory, id + '.json'), 'utf8')).toBe('{"sensitive-internal-detail":')
  else {
    expect((await stat(join(directory, id + '.json'))).isDirectory()).toBe(true)
    expect(await readdir(join(directory, id + '.json'))).toEqual([])
  }
})

it('keeps an invalid local operation identifier distinct from an observed service response', async () => {
  const f = await planToolFixture()
  const result = await f.call('query_media_operation', { client_operation_id: 'not-an-operation' })
  expect(result).toMatchObject({ status: 'unconfirmed', code: 'response_invalid', stage: 'query',
    message: '媒体参数或回执格式无法核对，请保留原编号并查询，不要重复生成。' })
  expect(f.calls).toEqual([])
})

it.each([{}, { client_operation_id: '' }, { client_operation_id: ' \n\t' }].flatMap(args => [false, true].map(nativeWorks => ({ args, nativeWorks }))))('returns original-ID guidance without selecting or querying a task: %j', async ({ args, nativeWorks }) => {
  const f = await planToolFixture(nativeWorks)
  const record = vi.spyOn(f.client, 'record'), records = vi.spyOn(f.client, 'records')
  const query = vi.spyOn(f.client, 'query'), submit = vi.spyOn(f.client, 'submit')
  const result = await f.call('query_media_operation', args)
  expect(result).toMatchInlineSnapshot(`
    {
      "code": "client_operation_id_required",
      "message": "缺少原操作编号。请从本聊天原报价、生成或 job_output 回执取得 client_operation_id；已关联计划时读取原 get_creation_plan.native_operations 逐项核对，再用原编号查询。本次未查询或生成任何任务；不要猜测最新任务、重新报价或改用其他模型。",
      "safe_action": {
        "required_fields": [
          "client_operation_id",
        ],
        "tool": "query_media_operation",
      },
      "stage": "query",
      "status": "id_required",
    }
  `)
  expect(f.capture).not.toHaveBeenCalled()
  for (const call of [record, records, query, submit]) expect(call).not.toHaveBeenCalled()
  expect(f.calls).toEqual([])
})

it('requires an explicit original ID with several retained operations and then recovers only that operation', async () => {
  const f = await planToolFixture()
  const first = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', shot_ids: ['shot-1'] })
  const second = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', shot_ids: ['shot-2'] })
  const before = f.calls.length, query = vi.spyOn(f.client, 'query'), records = vi.spyOn(f.client, 'records')
  const submit = vi.spyOn(f.client, 'submit')
  f.capture.mockClear()
  const required = await f.call('query_media_operation', {})
  expect(required).toMatchObject({ status: 'id_required', code: 'client_operation_id_required' })
  expect(required.client_operation_id).toBeUndefined()
  expect(JSON.stringify(required)).not.toContain(first.client_operation_id)
  expect(JSON.stringify(required)).not.toContain(second.client_operation_id)
  expect(f.capture).not.toHaveBeenCalled()
  expect(query).not.toHaveBeenCalled()
  expect(records).not.toHaveBeenCalled()
  expect(f.calls).toHaveLength(before)
  const recovered = await f.call('query_media_operation', { client_operation_id: first.client_operation_id })
  expect(recovered).toMatchObject({ status: 'succeeded', client_operation_id: first.client_operation_id, origin: first.origin })
  expect(recovered.paths).toHaveLength(2)
  expect(query).toHaveBeenCalledWith(expect.objectContaining({ owner: f.account.owner }),
    first.client_operation_id, expect.any(AbortSignal))
  expect(f.calls.slice(before).every(call => call.method === 'GET')).toBe(true)
  expect((await f.client.record(f.account, String(second.client_operation_id))).state).toBe('quoted')
  expect(submit).not.toHaveBeenCalled()
})

it('submits one native count-two operation for two works and retains it across model, work-key and legacy retries', async () => {
  const f = await planToolFixture(true)
  const batch = await f.works.prepare(f.owner, f.source, 3)
  const input = { ...f.input, model: 'native-video-one', parameters: { prompt: 'Two complete original videos', count: 2, duration: 5 } }
  const original = await f.call('quote_media_operation', input), id = String(original.client_operation_id)
  const record = await f.client.record(f.account, id)
  expect(record.video_work?.workIds).toEqual(batch.works.slice(0, 2).map(work => work.workId))
  const started = await f.call('generate_media_operation', { client_operation_id: id })
  expect(started.status).toBe('background')
  const job = JobId(String(started.job_id))
  expect((await f.ctx.jobs.wait(job, 2000, f.agent.id)).status).toBe('completed')
  const result = mediaV2Object(JSON.parse(f.ctx.jobs.read(job, f.agent.id).result ?? '{}'))
  expect(result.client_operation_id).toBe(id)
  expect(result.paths).toHaveLength(2)
  expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(1)
  const occupied = await f.works.batchForWork(f.owner, batch.works[0]!.workId)
  expect(occupied.works.slice(0, 2)).toEqual(batch.works.slice(0, 2).map(work => ({ ...work, state: 'linked', nativeOperationId: id })))
  expect(occupied.works[2]).toEqual(batch.works[2])
  for (const retry of [
    { client_operation_id: '142142a1-0000-4000-8000-000000000011', model: 'native-video-two' },
    { client_operation_id: '142142a1-0000-4000-8000-000000000012', work_key: 'another-attempt-key' },
    { client_operation_id: '142142a1-0000-4000-8000-000000000013' },
  ]) {
    expect(await f.call('quote_media_operation', { ...input, ...retry })).toMatchObject({ status: 'existing', client_operation_id: id })
    expect(await f.call('generate_media_operation', { client_operation_id: retry.client_operation_id }))
      .toMatchObject({ status: 'existing', client_operation_id: id })
  }
  const legacy = await f.works.claim(f.owner, { ...f.source, callId: 'legacy-retry-call' }, batch.works[0]!.workId)
  if (legacy.kind !== 'existing') throw new Error('Legacy retry unexpectedly acquired a new work')
  expect(existingVideoWorkResult(legacy)).toMatchObject({ status: 'existing', client_operation_id: id,
    pending_work_ids: [batch.works[2]!.workId], remaining_works: 1 })
  expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(1)
  const third = await f.call('quote_media_operation', { ...f.input, model: 'native-video-two', work_key: 'third-concrete-work',
    work_id: batch.works[2]!.workId, parameters: { prompt: 'Third independently prepared video', count: 1, duration: 5 } })
  expect(third.status).toBe('quoted')
  expect(third.client_operation_id).not.toBe(id)
  const thirdStart = await f.call('generate_media_operation', { client_operation_id: third.client_operation_id })
  expect(thirdStart.status).toBe('background')
  expect((await f.ctx.jobs.wait(JobId(String(thirdStart.job_id)), 2000, f.agent.id)).status).toBe('completed')
  expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(2)
  expect((await f.works.batchForWork(f.owner, batch.works[2]!.workId)).works[2])
    .toMatchObject({ state: 'linked', nativeOperationId: third.client_operation_id })
})

it('assigns distinct automatic operation IDs to two explicitly prepared works without work keys', async () => {
  const f = await planToolFixture(true)
  const batch = await f.works.prepare(f.owner, f.source, 2)
  const input = { ...f.input, model: 'native-video-one', parameters: { prompt: 'Same exact selected video specification', count: 1, duration: 5 } }
  const first = await f.call('quote_media_operation', { ...input, work_id: batch.works[0]!.workId })
  const second = await f.call('quote_media_operation', { ...input, work_id: batch.works[1]!.workId })
  expect(first.status).toBe('quoted')
  expect(second.status).toBe('quoted')
  expect(first.client_operation_id).toEqual(expect.any(String))
  expect(second.client_operation_id).toEqual(expect.any(String))
  expect(second.client_operation_id).not.toBe(first.client_operation_id)
  expect((await f.client.record(f.account, String(first.client_operation_id))).video_work?.workIds).toEqual([batch.works[0]!.workId])
  expect((await f.client.record(f.account, String(second.client_operation_id))).video_work?.workIds).toEqual([batch.works[1]!.workId])
  expect(await f.works.batchForWork(f.owner, batch.works[0]!.workId)).toEqual(batch)
  expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/quotes'))).toHaveLength(2)
  expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(0)
})

it('reports an oversized native count as invalid input without occupying the only prepared work', async () => {
  const f = await planToolFixture(true)
  const batch = await f.works.prepare(f.owner, f.source)
  const quoted = await f.call('quote_media_operation', { ...f.input, model: 'native-video-one',
    parameters: { prompt: 'Two outputs cannot use one prepared work', count: 2, duration: 5 } })
  expect(quoted).toMatchObject({ status: 'unconfirmed', code: 'invalid_request', stage: 'quote' })
  expect(String(quoted.code)).not.toMatch(/network|unavailable/u)
  expect((await f.client.record(f.account, String(quoted.client_operation_id))).video_work).toBeUndefined()
  const rejected = await f.call('generate_media_operation', { client_operation_id: quoted.client_operation_id })
  expect(rejected).toMatchObject({ status: 'unconfirmed', code: 'invalid_request', stage: 'submit' })
  expect(await f.works.batchForWork(f.owner, batch.works[0]!.workId)).toEqual(batch)
  expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(0)
})

it('generates a plan character image without claiming its prepared finished-video work', async () => {
  const f = await planToolFixture(true)
  const batch = await f.works.prepare(f.owner, f.source)
  const original = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', asset_id: 'asset-1' })
  expect(original.status).toBe('quoted')
  expect((await f.client.record(f.account, String(original.client_operation_id))).video_work).toBeUndefined()
  const started = await f.call('generate_media_operation', { client_operation_id: original.client_operation_id })
  expect(started.status).toBe('background')
  expect((await f.ctx.jobs.wait(JobId(String(started.job_id)), 2000, f.agent.id)).status).toBe('completed')
  expect(await f.works.batchForWork(f.owner, batch.works[0]!.workId)).toEqual(batch)
  const video = await f.call('quote_media_operation', { ...f.input, model: 'native-video-one', parameters: { prompt: 'Use the prepared video work', count: 1, duration: 5 } })
  expect(video.status).toBe('quoted')
  expect((await f.client.record(f.account, String(video.client_operation_id))).video_work?.workIds).toEqual([batch.works[0]!.workId])
  expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(1)
})

it('rejects an expired native quote before finished-work admission and any task POST', async () => {
  const f = await planToolFixture(true)
  const quoted = await f.call('quote_media_operation', { ...f.input, model: 'native-video-one',
    parameters: { prompt: 'Original expiring videos', count: 2, duration: 5 } })
  const id = String(quoted.client_operation_id), record = await f.client.record(f.account, id)
  const firstWork = record.video_work?.workIds[0]
  if (firstWork === undefined) throw new Error('Missing original prepared work')
  const batch = await f.works.batchForWork(f.owner, firstWork)
  const path = join(f.directory, createHash('sha256').update('http://synthetic.invalid\n' + f.account.owner).digest('hex'), id + '.json')
  const retained = mediaV2Object(JSON.parse(await readFile(path, 'utf8')))
  mediaV2Object(retained.quote).expires_at = Math.floor(Date.now() / 1000) - 1
  await writeFile(path, JSON.stringify(retained))
  const started = await f.call('generate_media_operation', { client_operation_id: id })
  expect(started.status).toBe('background')
  const job = JobId(String(started.job_id))
  expect((await f.ctx.jobs.wait(job, 2000, f.agent.id)).status).toBe('failed')
  expect(mediaV2Object(JSON.parse(f.ctx.jobs.read(job, f.agent.id).result ?? '{}')))
    .toMatchObject({ status: 'unconfirmed', code: 'quote_expired', client_operation_id: id })
  expect(await f.works.batchForWork(f.owner, firstWork)).toEqual(batch)
  expect((await f.client.record(f.account, id)).state).toBe('quoted')
  expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tasks'))).toHaveLength(0)
})

it.each([1, 999])('carries selection constraints through exact tool details without schema rewriting: v%s', async (version) => {
  const f = await planToolFixture()
  const selection = version === 1 ? { schema_version: version,
    combinations: [{ parameters: { quality: { allowed_values: ['standard'] } }, required_parameters: ['quality'] }] }
    : { schema_version: version, '$future-selection': { preserve: [true, 'native', null] } }
  const model = { id: 'selection-model', kind: 'image', display_name: 'Selection metadata', model_version: 'selection-version',
    enabled: true, parameters_schema: { type: 'object', properties: { quality: { type: 'string', enum: ['standard', 'high'] } } },
    asset_fields: [], intents: [{ id: 'text', label: 'Text', requires_assets: false }],
    selection_constraints: selection, pricing: { display: 'Quote required', credits_per_yuan: 1250, quote_required: true } }
  const fetch = vi.spyOn(f.account, 'fetch').mockImplementation(async (path, init) => {
    expect(path).toBe('/v1/media-v2/models'); expect(init.method).toBe('GET')
    return Response.json({ success: true, data: { credits_per_yuan: 1250, capabilities: {
      media_generation_v2: true, quote_required: true, durable_operation_receipt: true,
      all_artifacts: true, selection_constraints_v1: true }, models: [model] } })
  })
  const listed = await f.call('list_media_models_v2', { model: model.id })
  expect(listed.status).toBe('listed'); expect(listed.details_included).toBe(true)
  expect(listed.models).toEqual([model])
  expect(listed.capabilities).toMatchObject({ selection_constraints_v1: true })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(await f.client.records(f.account)).toEqual([])
})

it('binds separate shot operations and returns the original plan and every saved output without a retry', async () => {
  const f = await planToolFixture()
  const one = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', shot_ids: ['shot-1'] })
  const two = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', shot_ids: ['shot-2'] })
  expect(one.origin).toEqual({ planId: 'plan-original', sessionId: f.agent.id, workspaceRoot: f.directory, shotIds: ['shot-1'] })
  expect(two.client_operation_id).not.toBe(one.client_operation_id)
  expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(2)
  const same = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', shot_ids: ['shot-1'] })
  expect(same.client_operation_id).toBe(one.client_operation_id)
  expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(2)
  const recovered = await f.call('query_media_operation', { client_operation_id: one.client_operation_id })
  expect(recovered.origin).toEqual(one.origin)
  expect(recovered.paths).toHaveLength(2)
  const retained = (await f.client.records({ owner: f.account.owner }))
    .find(item => item.request.client_operation_id === one.client_operation_id)
  expect(retained?.saved).toHaveLength(2)
  expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(2)
  expect(JSON.stringify(f.calls)).not.toContain('plan_id')
  expect(JSON.stringify(f.calls)).not.toContain('planId')
})

it('does not call an accepted legacy count2 nil-batch receipt complete in a model-facing quote recovery', async () => {
  const f = await planToolFixture()
  await f.call('quote_media_operation', f.input)
  const original = (await f.client.records(f.account))[0]!
  vi.spyOn(f.client, 'quote').mockResolvedValue({ ...original, state: 'accepted',
    request: { ...original.request, parameters: { ...original.request.parameters, count: 2 } },
    quote: { ...original.quote!, parameters: { ...original.quote!.parameters, count: 2 } },
    task: { id: 'retained-legacy-image-task', model: f.input.model, kind: 'image', status: 'succeeded', is_final: true,
      created_at: 1, updated_at: 2, artifacts: [{ key: 'only-image', order: 0, type: 'image', mime_type: 'image/png',
        content_url: '/v1/tasks/retained-legacy-image-task/artifacts/only-image/content' }] } })
  const recovered = await f.call('quote_media_operation', f.input)
  expect(recovered.status).toBe('unconfirmed')
  expect(recovered.client_operation_id).toBe(original.request.client_operation_id)
  expect(recovered.message).not.toContain('原任务已完成')
  expect(recovered.paths).toBeUndefined()
  expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
})

it.each([{ shot_ids: ['shot-1'] }, { plan_id: 'plan-original', shot_ids: [], asset_id: 'asset-1' },
  { plan_id: 'plan-original', shot_ids: ['shot-1', 'shot-1'] }, { plan_id: 'plan-original', shot_ids: ['missing-shot'] },
  { plan_id: 'missing-plan', asset_id: 'asset-1' }])('rejects invalid or unowned target before a quote POST: %j', async (target) => {
  const f = await planToolFixture()
  const result = await f.call('quote_media_operation', { ...f.input, ...target })
  expect(result.status).toBe('unconfirmed')
  expect(f.calls).toEqual([])
  expect(await f.client.records(f.account)).toEqual([])
})

it.each(['chat', 'account', 'workspace'] as const)('prevents a linked query and generation from changed %s scope before any I/O', async (scope) => {
  const f = await planToolFixture()
  const original = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', asset_id: 'asset-1' })
  if (scope === 'account') f.changeAccount()
  const before = f.calls.length, caller = scope === 'chat' ? f.otherAgent : scope === 'workspace' ? f.workspaceAgent() : f.agent
  const missing = await f.call('query_media_operation', {}, caller)
  expect(missing).toMatchObject({ status: 'id_required', code: 'client_operation_id_required' })
  expect(JSON.stringify(missing)).not.toContain(original.client_operation_id)
  for (const name of ['generate_media_operation', 'query_media_operation']) {
    const rejected = await f.call(name, { client_operation_id: original.client_operation_id }, caller)
    expect(rejected.status).toBe('unconfirmed')
  }
  expect(f.calls).toHaveLength(before)
  expect((await f.client.records(f.account))[0]?.origin).toEqual(original.origin)
})


it('retains plan-level ownership while distinct work keys and later human requests remain independent', async () => {
  const f = await planToolFixture(), target = { plan_id: 'plan-original' }
  const first = await f.call('quote_media_operation', { ...f.input, ...target })
  const second = await f.call('quote_media_operation', { ...f.input, ...target, work_key: 'separate-original-work' })
  f.nextHuman()
  const third = await f.call('quote_media_operation', { ...f.input, ...target })
  expect(new Set([first.client_operation_id, second.client_operation_id, third.client_operation_id]).size).toBe(3)
  expect([first, second, third].map(row => row.origin)).toEqual(Array.from({ length: 3 }, () => ({
    planId: 'plan-original', sessionId: f.agent.id, workspaceRoot: f.directory,
  })))
  expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(3)
})

it('keeps an explicit tool price reconfirmation local and requires the original operation ID', async () => {
  const f = await planToolFixture(), quote = vi.spyOn(f.client, 'quote')
  const refused = await f.call('quote_media_operation', { ...f.input, reconfirm_price: true })
  expect(refused.status).toBe('unconfirmed'); expect(quote).not.toHaveBeenCalled(); expect(f.calls).toEqual([])
  const first = await f.call('quote_media_operation', f.input)
  const second = await f.call('quote_media_operation', { ...f.input, client_operation_id: first.client_operation_id, reconfirm_price: true })
  expect(second.client_operation_id).toBe(first.client_operation_id)
  expect(quote.mock.calls.at(-1)?.[4]).toEqual({ reconfirmPrice: true })
  expect(f.calls.filter(call => call.method === 'POST')).toHaveLength(1)
  expect(JSON.stringify(f.calls)).not.toContain('reconfirm_price')
})

it('validates the bound asset before one background submit and retains all saved paths for original queries', async () => {
  const f = await planToolFixture()
  const quoted = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', asset_id: 'asset-1' })
  const started = await f.call('generate_media_operation', { client_operation_id: quoted.client_operation_id })
  expect(started, JSON.stringify(started)).toMatchObject({ status: 'background' })
  expect(started.origin).toEqual(quoted.origin)
  const completed = await f.ctx.jobs.wait(JobId(String(started.job_id)), 2000, f.agent.id)
  expect(completed.status).toBe('completed')
  const actual = mediaV2Object(JSON.parse(f.ctx.jobs.read(JobId(String(started.job_id)), f.agent.id).result ?? '{}'))
  expect(actual.origin).toEqual(quoted.origin)
  expect(actual.paths).toHaveLength(2)
  const recovered = await f.call('query_media_operation', { client_operation_id: quoted.client_operation_id })
  expect(recovered.paths).toEqual(actual.paths)
  expect(f.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
})


it.each(['selected', 'unavailable'] as const)('returns only safe %s personal media choices from the exact real-human session projection', async (state) => {
  const f = await planToolFixture()
  await f.ctx.plugin((scope: Context) => {
    scope.inject(['sessionProjections'], async (owner) => { await registerMediaSelectionProjection(owner) })
  })
  const legacy = await f.call('list_media_models_v2', {})
  expect(legacy.chat_preferences).toBeUndefined()
  const requestId = brandString<SessionRequestId>('preferences-original-rpc')
  const snapshot: MediaRequestSelection = state === 'selected'
    ? { schema_version: 1, requestId, state, scope: 'private-scope-not-for-model', revision: 'private-revision-not-for-model',
      image: { model: 'image-user-selected', parameters: { size: '16:9', quality: 'high', seed: 7 } },
      video: { model: 'MiniMax-H3', parameters: { resolution: '768P', seconds: 15, audio: false } } }
    : { schema_version: 1, requestId, state, code: 'ACCOUNT_CHANGED' }
  f.agent.session.append('media/request-selection', snapshot)
  f.agent.session.append('user/message', createUserMessage({ source: { kind: 'user', rpcId: requestId },
    content: [{ type: 'text', text: '保留我的偏好，先查看可用型号，不要生成' }] }), { surfaceOp: 'append' })
  const listed = await f.call('list_media_models_v2', {})
  expect(listed.chat_preferences).toEqual(snapshot.state === 'selected'
    ? { state: 'selected', image: snapshot.image, video: snapshot.video } : { state: 'unavailable', code: snapshot.code })
  expect(JSON.stringify(listed)).not.toContain('private-scope-not-for-model')
  expect(JSON.stringify(listed)).not.toContain('private-revision-not-for-model')
  expect(JSON.stringify(listed.chat_preferences)).not.toContain('requestId')
  expect(f.calls.map(call => [call.method, call.path])).toEqual([['GET', '/v1/media-v2/models'], ['GET', '/v1/media-v2/models']])
})


it('recovers accepted and unknown original outputs after a plan target is removed, while a new paid submission stays blocked', async () => {
  const fresh = await planToolFixture()
  const quoted = await fresh.call('quote_media_operation', { ...fresh.input, plan_id: 'plan-original', shot_ids: ['shot-1'] })
  fresh.denyPlan()
  expect((await fresh.call('generate_media_operation', { client_operation_id: quoted.client_operation_id })).status).toBe('unconfirmed')
  expect(fresh.calls.some(call => call.path.endsWith('/tasks') && call.method === 'POST')).toBe(false)
  for (const state of ['accepted', 'unknown'] as const) {
    const f = await planToolFixture()
    const original = await f.call('quote_media_operation', { ...f.input, plan_id: 'plan-original', shot_ids: ['shot-1'] })
    const id = String(original.client_operation_id)
    if (state === 'unknown') {
      f.loseNextSubmit()
      await expect(f.client.submit(f.account, id, new AbortController().signal)).rejects.toMatchObject({ code: 'request_unavailable', status: 0, stage: 'submit' })
    } else await f.client.submit(f.account, id, new AbortController().signal)
    expect((await f.client.record(f.account, id)).state).toBe(state)
    f.denyPlan()
    const recovered = await f.call('query_media_operation', { client_operation_id: id })
    expect(recovered.status).toBe('succeeded')
    expect(recovered.origin).toEqual(original.origin)
    expect(recovered.paths).toHaveLength(2)
    const background = await f.call('generate_media_operation', { client_operation_id: id })
    expect(background.status).toBe('background')
    const jobId = JobId(String(background.job_id))
    expect((await f.ctx.jobs.wait(jobId, 2000, f.agent.id)).status).toBe('completed')
    expect(mediaV2Object(JSON.parse(f.ctx.jobs.read(jobId, f.agent.id).result ?? '{}')).paths).toEqual(recovered.paths)
    expect(f.calls.filter(call => call.path.endsWith('/tasks') && call.method === 'POST')).toHaveLength(1)
    expect(f.calls.filter(call => call.path.endsWith('/quotes') && call.method === 'POST')).toHaveLength(1)
    expect((await f.client.record(f.account, id)).origin).toEqual(original.origin)
  }
})
