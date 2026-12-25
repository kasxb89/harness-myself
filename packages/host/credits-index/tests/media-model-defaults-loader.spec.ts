/** Effective per-request model choices through the production Loader and tool registry. */
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { mediaSession } from './fixtures/session.ts'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { projectToolSchema } from '@deepseek-ai/dsh-tools'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import LocalJobs from '@deepseek-ai/dsh-jobs-local'
import { JobId } from '@deepseek-ai/dsh-jobs'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import LocalFS from '@deepseek-ai/dsh-fs-local'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import * as Credits from '../src/index.ts'
import { catalogFromPricing } from '../src/media.ts'
import { MediaPreferencesStore, mediaPreferencesScope } from '../src/media-preferences.ts'
import type { MediaPreferenceSelection } from '../src/media-preferences-types.ts'
import type { MediaV2Model } from '../src/media-v2-protocol.ts'

const video = 'ycapi-seedance-2-0-official'
function videoPricing(durations: readonly number[]) {
  return { model_name: video, display_name: 'Seedance 2.0', supported_endpoint_types: ['openai-video'], parameters: {
    oneOf: durations.map(seconds => ({ properties: { quality: { enum: ['standard'] }, ratio: { enum: ['16:9'] },
      resolution: { enum: ['1080p'] }, seconds: { enum: [seconds] } } })),
  } }
}
const pricing = [
  { model_name: 'MiniMax-H3', display_name: 'mt-MiniMax-H3', supported_endpoint_types: ['openai-video'] },
  videoPricing([5, 10]),
  { model_name: 'ycapi-minimax-h3', supported_endpoint_types: ['openai-video'], parameters: {
    oneOf: ['768p', '2k'].flatMap(resolution => [5, 10].map(seconds => ({ properties: {
      ratio: { enum: ['16:9'] }, resolution: { enum: [resolution] }, seconds: { enum: [seconds] } } }))),
  } },
  { model_name: 'image-a', supported_endpoint_types: ['image-generation'], parameters: {
    size: { enum: ['1:1', '16:9'] }, resolution: { enum: ['1k', '2k'] },
    oneOf: [{ size: { const: '1:1' }, resolution: { const: '1k' } },
      { size: { const: '16:9' }, resolution: { const: '2k' } }],
  } },
]
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.unstubAllGlobals()
})

async function fixture(savedPreferences = true, squareOnly = false,
  videoParameters: MediaPreferenceSelection['parameters'] = {}, liveVideoDurations?: readonly number[]) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-model-defaults-loader-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const stateDir = join(directory, 'credits')
  await mkdir(stateDir)
  await writeFile(join(stateDir, 'session.json'), JSON.stringify({ token: 'fixture-product-token',
    expiresAt: '9999-01-01T00:00:00.000Z', account: { id: '7', phone: 'fixture' },
    upstream: { token: 'fixture-access', expiresAt: '9999-01-01T00:00:00.000Z' },
    relay: { key: 'fixture-relay' } }))
  const base = 'http://127.0.0.1:32127/harness'
  const preferences = new MediaPreferencesStore(join(stateDir, 'media-preferences'))
  const rows = squareOnly ? pricing.map(row => row.model_name === 'image-a' ? { ...row, parameters: {
    size: { enum: ['1:1'] }, resolution: { enum: ['1k'] },
    oneOf: [{ size: { const: '1:1' }, resolution: { const: '1k' } }],
  } } : row) : pricing
  const scope = mediaPreferencesScope(base, '7')
  const initial = await preferences.read(scope)
  if (savedPreferences) await preferences.save(scope, 'a'.repeat(64), { schema_version: 1, expected_account_owner: 'a'.repeat(64),
    expected_revision: initial.revision, image: { model: 'image-a', parameters: {} },
    video: { model: video, parameters: videoParameters } }, catalogFromPricing(rows, null), async () => {})
  let visible = rows.map(row => row.model_name)
  const posts: string[] = []
  const submissions: unknown[] = []
  const quotes: unknown[] = []
  let directoryReply: ((path: string, init?: RequestInit) => Response | undefined | Promise<Response | undefined>) | undefined
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.origin !== 'http://127.0.0.1:32127') throw new Error('Only the fixture relay is permitted')
    if (init?.method === 'POST') posts.push(url.pathname)
    const overridden = await directoryReply?.(url.pathname, init)
    if (overridden !== undefined) return overridden
    if (url.pathname === '/harness/v1/video/quote') {
      if (typeof init?.body !== 'string') throw new Error('Expected fixture JSON quote')
      const quote: unknown = JSON.parse(init.body)
      quotes.push(quote)
    }
    if (url.pathname === '/harness/v1/video/generations') {
      if (typeof init?.body !== 'string') throw new Error('Expected fixture JSON generation')
      const submission: unknown = JSON.parse(init.body)
      submissions.push(submission)
      return Response.json({ error: { code: 'FIXTURE_REJECTED', message: 'Synthetic rejection' } }, { status: 400 })
    }
    if (url.pathname === '/harness/api/status') return Response.json({ success: true, data: {
      client_media_defaults: { schema_version: 1, default_image_model: '', default_video_model: '' },
    } })
    if (url.pathname === '/harness/api/user/self') return Response.json({ success: true,
      data: { id: 7, group: 'default', quota: 500000 } })
    if (url.pathname === '/harness/api/pricing') return Response.json({ success: true,
      data: liveVideoDurations === undefined ? rows : rows.map(row => row.model_name === video ? videoPricing(liveVideoDurations) : row) })
    if (url.pathname === '/harness/v1/models') return Response.json({ data: rows.filter(row => visible.includes(row.model_name))
      .map(row => ({ id: row.model_name, supported_endpoint_types: row.supported_endpoint_types })) })
    return Response.json({ success: false }, { status: 404 })
  }))
  const config = join(directory, 'cordis.yml')
  await writeFile(config, [
    '- name: system-prompt', '- name: tools', '- name: agents', '- name: session-projections', '- name: jobs', '- name: tool-jobs', '- name: fs', '- name: user-questions',
    '- name: webserver', '  config:', "    host: '127.0.0.1'", '    port: 0',
    '- name: credits', '  config:', `    stateDir: '${stateDir}'`, `    newApiBaseUrl: '${base}'`,
    '    timeoutMs: 1000', '    accountReadMinIntervalMs: 0', '',
  ].join('\n'))
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  cleanup.push(() => ctx.fiber.dispose())
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  const modules = new Map<string, unknown>([['system-prompt', SystemPrompt], ['tools', Tools], ['agents', AgentRegistry],
    ['session-projections', SessionProjections], ['jobs', LocalJobs], ['tool-jobs', ToolJobs], ['fs', LocalFS], ['user-questions', UserQuestions], ['webserver', WebServer], ['credits', Credits]])
  ctx.loader.internal = { version: 'v2', async import(...[specifier]: Parameters<ModuleLoaderV2['import']>) {
    if (!modules.has(specifier)) throw new Error(`Unexpected fixture module ${specifier}`)
    return modules.get(specifier)
  } } as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  const id = SessionId('model-defaults')
  const session = mediaSession(id, [], { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false, cwd: directory })
  const unsupported = (): never => { throw new Error('Fixture inbox is immutable') }
  const agent: Agent = { id, session, ctx, options: {}, model: unsupportedModel(), status: 'running',
    inbox: { nextTurn: [], nextStep: [], clear: unsupported, append: unsupported, prepend: unsupported,
      replace: unsupported, remove: unsupported, splice: unsupported },
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel: () => {}, whenIdle: async () => {},
    runMaintenance: task => task(new AbortController().signal) }
  await ctx.agents.register(agent)
  let turn = 0
  let step = 0
  const human = async (text: string) => {
    if (turn > 0) session.append('turn/end', { turn, reason: { kind: 'completed' } })
    turn += 1
    const requestId = brandString<SessionRequestId>(`request-${String(turn)}`)
    const message = createUserMessage({ source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text }] })
    await ctx.waterfall('session/prompt-admission', { agent, requestId, message }, async () => {})
    session.append('turn/start', { turn })
    session.append('user/message', message, { surfaceOp: 'append' })
  }
  const call = async (name: string, args: Record<string, unknown>) => {
    const callId = ToolCallId(`model-call-${String(++step)}`)
    const event = session.append('tool/call', { turn, step, callId, name, arguments: JSON.stringify(args) })
    const result = await executeToolFixture(ctx, { name, callId, arguments: args, agent, signal: new AbortController().signal })
    session.append('tool/result', { turn, step, message: createToolResultMessage({ callId, content: result.content,
      isError: result.isError }) }, { surfaceOp: 'append', sourceEventSeqs: [event.seq] })
    expect(result.isError, JSON.stringify(result)).toBe(false)
    if (result.value === null || typeof result.value !== 'object' || Array.isArray(result.value)) throw new Error('Expected tool object')
    return result.value as Record<string, unknown>
  }
  return { ctx, agent, human, call, posts, submissions, quotes, stateDir,
    hideSavedModel: () => { visible = visible.filter(id => id !== video) },
    setDirectoryReply: (reply: (path: string, init?: RequestInit) => Response | undefined | Promise<Response | undefined>): void => {
      directoryReply = reply
    } }
}

it.each([
  { references: false, lost: 'none' }, { references: true, lost: 'none' },
  { references: false, lost: 'quote' }, { references: false, lost: 'submit' },
  { references: false, lost: 'mcp-quote' },
])('automatically prepares one original native video: $references references, lost $lost response', async ({ references, lost }) => {
  const f = await fixture(true, false, {})
  const model: MediaV2Model = { id: video, display_name: 'Native video', kind: 'video', enabled: true, model_version: 'n'.repeat(64),
    asset_fields: [], intents: [{ id: 'text', label: 'Text', requires_assets: false }],
    pricing: { display: 'Exact quote', credits_per_yuan: 1000, quote_required: true },
    parameters_schema: { type: 'object', additionalProperties: false, required: ['prompt', 'duration', 'resolution', 'aspect_ratio', 'count'],
      properties: { prompt: { type: 'string' }, duration: { type: 'string', enum: ['15', '30'], default: '30' },
        resolution: { type: 'string', const: '720p' }, aspect_ratio: { type: 'string', enum: ['16:9'] },
        count: { type: 'integer', const: 1 } } } }
  const paths = ['ma_originalFirst', 'ma_originalSecond']
  const bytes = [Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')]
  if (references) {
    model.asset_fields = [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 1, max_items: 4,
      mime_types: ['image/png'], constraints: {} }]
    model.intents = [{ id: 'reference', label: 'Reference', requires_assets: true }]
    await mkdir(join(f.stateDir, 'refs'), { recursive: true })
    // The normal account-owned ma_ reader supplies these original local references.
    for (const [index, path] of paths.entries()) {
      await writeFile(join(f.stateDir, 'refs', `${path}.png`), bytes[index]!)
      await writeFile(join(f.stateDir, 'refs', `${path}.png.json`), JSON.stringify({ mediaType: 'image/png', accountId: '7' }))
    }
  }
  const requests: Record<string, unknown>[] = []
  const expiry = Math.floor(Date.now() / 1000) + 600
  let catalogReads = 0, uploads = 0
  f.setDirectoryReply(async (path, init) => {
    if (path === '/harness/api/pricing') return Response.json({ success: true, data: pricing.map(row => row.model_name === video
      ? { ...row, media_runtime: { schema_version: 1, preferred: 'media-v2' } } : row) })
    if (path === '/harness/v1/media-v2/models') {
      catalogReads += 1
      return Response.json({ success: true, data: { models: [model], credits_per_yuan: 1000,
        capabilities: { media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true } } })
    }
    if (path === '/harness/v1/media-v2/assets') {
      const body = Buffer.from(await new Response(init?.body).arrayBuffer())
      const id = /name="client_asset_id"\r\n\r\n([^\r]+)/u.exec(body.toString())?.[1]
      const original = bytes[uploads++]!
      expect(body.includes(original)).toBe(true)
      return Response.json({ success: true, data: { asset_id: `original-asset-${String(uploads)}`, client_asset_id: id,
        model: video, state: 'ready', media_kind: 'image', mime_type: 'image/png', bytes: original.length,
        sha256: createHash('sha256').update(original).digest('hex'), expires_at: Math.floor(Date.now() / 1000) + 600 } })
    }
    if (path === '/harness/v1/media-v2/quotes') {
      if (typeof init?.body !== 'string') throw new Error('Expected original native quote JSON')
      const request = JSON.parse(init.body) as Record<string, unknown>; requests.push(request)
      if (lost === 'quote' || lost === 'mcp-quote' && requests.length === 1) throw new TypeError('Synthetic quote acknowledgement lost')
      return Response.json({ success: true, data: { ...request, quote_id: 'automatic-quote', request_sha256: 'a'.repeat(64),
        retail_cny: '0.3', expires_at: expiry, operation_state: 'quoted' } })
    }
    if (path === '/harness/v1/media-v2/tasks') {
      if (lost === 'submit') throw new TypeError('Synthetic accepted acknowledgement lost')
      return Response.json({ success: true, data: {
        id: 'original-native-task', model: video, kind: 'video', status: 'running', is_final: false,
        created_at: 1, updated_at: 2, artifacts: [] } })
    }
    if (path.startsWith('/harness/v1/media-v2/operations/')) {
      const request = requests.find(item => item.client_operation_id === path.split('/').at(-1))
      const onlyQuote = lost === 'quote' || lost === 'mcp-quote' && request === requests[0]
      const task = {
        id: 'original-native-task', model: video, kind: 'video', status: 'running', is_final: false,
        created_at: 1, updated_at: 2, artifacts: [] }
      return Response.json({ success: true, data: {
        client_operation_id: request?.client_operation_id, state: onlyQuote ? 'quoted' : 'accepted', quote_id: 'automatic-quote',
        quote: { ...request, quote_id: 'automatic-quote', request_sha256: 'a'.repeat(64), retail_cny: '0.3',
          expires_at: expiry, operation_state: onlyQuote ? 'quoted' : 'accepted', ...onlyQuote ? {} : { task } },
        ...onlyQuote ? {} : { task } } })
    }
    if (path === '/harness/v1/media-v2/tasks/original-native-task') return Response.json({ success: true, data: { task: {
      id: 'original-native-task', model: video, kind: 'video', status: 'running', is_final: false,
      created_at: 1, updated_at: 2, artifacts: [] } } })
  })
  await f.human('按偏好生成30秒视频')
  let originalMcpId: string | undefined
  if (lost === 'mcp-quote') {
    const first = await f.call('quote_media_operation', { model: video, model_version: model.model_version, intent: 'text',
      parameters: { prompt: 'Original MCP brief', duration: '30', resolution: '720p', aspect_ratio: '16:9', count: 1 }, assets: {} })
    expect(first.status).toBe('unconfirmed')
    originalMcpId = String(first.client_operation_id)
  }
  const started = await f.call('generate_video_project', { prompt: 'A synthetic lake', ...references ? { reference_images: paths } : {} })
  expect(started, JSON.stringify({ started, requests, posts: f.posts })).toMatchObject(lost === 'quote'
    ? { status: 'unconfirmed', code: 'request_unavailable' } : { status: 'background', model: video })
  expect(started.work_id).toEqual(expect.any(String))
  expect(started.work_id).not.toBe('')
  const quoted = requests.at(-1)
  expect(requests).toHaveLength(lost === 'mcp-quote' ? 2 : 1)
  expect(quoted?.parameters).toEqual({ prompt: 'A synthetic lake', duration: '30', resolution: '720p', aspect_ratio: '16:9', count: 1 })
  expect(quoted?.assets).toEqual(references ? { images: ['original-asset-1', 'original-asset-2'] } : {})
  expect(quoted?.intent).toBe(references ? 'reference' : 'text')
  if (lost !== 'quote') await vi.waitFor(() => { expect(f.posts.filter(path => path === '/harness/v1/media-v2/tasks')).toHaveLength(1) })
  if (lost === 'submit') expect((await f.ctx.jobs.wait(JobId(String(started.job_id)), 2000, f.agent.id)).status).toBe('failed')
  const beforeRecoveryReads = catalogReads
  const again = await f.call('generate_video', { model: 'MiniMax-H3', prompt: 'Do not replace the original' })
  expect(again.client_operation_id).toBe(started.client_operation_id)
  expect(again.work_id).toBe(started.work_id)
  expect(catalogReads).toBe(beforeRecoveryReads)
  if (lost === 'quote') expect((await f.ctx.jobs.wait(JobId(String(again.job_id)), 2000, f.agent.id)).detail)
    .toBe('MEDIA_QUOTE_REQUIRES_CONFIRMATION')
  expect(requests).toHaveLength(lost === 'mcp-quote' ? 2 : 1)
  if (originalMcpId !== undefined) {
    const original = await f.call('generate_media_operation', { client_operation_id: originalMcpId })
    expect(original.status).toBe('background')
    const observed = await f.ctx.jobs.wait(JobId(String(original.job_id)), 2000, f.agent.id)
    expect(observed).toMatchObject({ status: 'failed', detail: 'MEDIA_QUOTE_REQUIRES_CONFIRMATION' })
    const retryOriginal = await f.call('generate_media_operation', { client_operation_id: originalMcpId })
    expect(retryOriginal).toMatchObject({ status: 'existing', client_operation_id: started.client_operation_id })
    const retained = await f.call('query_media_operation', { client_operation_id: originalMcpId })
    expect(retained).toMatchObject({ status: 'quoted', client_operation_id: originalMcpId })
  }
  expect(f.posts.filter(path => path === '/harness/v1/media-v2/tasks')).toHaveLength(lost === 'quote' ? 0 : 1)
  expect(f.submissions).toEqual([])
  expect(catalogReads).toBe(beforeRecoveryReads + (lost === 'mcp-quote' ? 1 : 0))
  expect(uploads).toBe(references ? 2 : 0)
  const recorded = (value: Record<string, unknown>) => ({ ...value,
    ...value.client_operation_id === undefined ? {} : { client_operation_id: '<ORIGINAL_UUID>' },
    ...value.work_id === undefined ? {} : { work_id: '<ORIGINAL_WORK>' },
    ...value.job_id === undefined ? {} : { job_id: '<ORIGINAL_JOB>' } })
  expect({ initial: recorded(started), repeated: recorded(again), ordered_assets: requests[0]?.assets,
    quote_posts: requests.length, generation_posts: f.posts.filter(path => path === '/harness/v1/media-v2/tasks').length })
    .toMatchSnapshot()
})

it('rejects a local native specification conflict before quotation with no phantom operation', async () => {
  const f = await fixture(true, false, { seconds: 10 })
  const model: MediaV2Model = { id: video, display_name: 'Native video', kind: 'video', enabled: true, model_version: 'n'.repeat(64),
    asset_fields: [], intents: [{ id: 'text', label: 'Text', requires_assets: false }],
    pricing: { display: 'Exact quote', credits_per_yuan: 1000, quote_required: true },
    parameters_schema: { type: 'object', additionalProperties: false, required: ['prompt', 'duration', 'count'],
      properties: { prompt: { type: 'string' }, duration: { type: 'string', enum: ['10', '30'], default: '30' },
        count: { type: 'integer', const: 1 } } } }
  f.setDirectoryReply((path) => {
    if (path === '/harness/api/pricing') return Response.json({ success: true, data: pricing.map(row => row.model_name === video
      ? { ...row, media_runtime: { schema_version: 1, preferred: 'media-v2' } } : row) })
    if (path === '/harness/v1/media-v2/models') return Response.json({ success: true, data: { models: [model], credits_per_yuan: 1000,
      capabilities: { media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true } } })
  })
  await f.human('按偏好生成一段视频')
  const rejected = await f.call('generate_video_project', { prompt: 'A synthetic lake', total_duration_seconds: 30 })
  expect(rejected).toMatchObject({ status: 'failed', code: 'invalid_parameters' })
  expect(rejected.message).toContain('规格冲突')
  expect(rejected.client_operation_id).toBeUndefined()
  expect(f.posts).toEqual([])
})

it('uses the authenticated native controls for a promoted model without submitting legacy five-second work', async () => {
  const f = await fixture(true, false, { seconds: 10, resolution: '1080p', ratio: '16:9', quality: 'standard' })
  const native = { id: video, display_name: 'Native exact video', kind: 'video', model_version: 'n'.repeat(64),
    enabled: true, asset_fields: [], intents: [{ id: 'text', label: 'Text', requires_assets: false }],
    pricing: { display: 'Original exact quote required', credits_per_yuan: 1250, quote_required: true },
    parameters_schema: { type: 'object', required: ['prompt', 'duration', 'resolution', 'aspect_ratio', 'count'],
      properties: { prompt: { type: 'string' }, duration: { type: 'string', enum: ['30'] },
        resolution: { type: 'string', enum: ['1080p'] }, aspect_ratio: { type: 'string', enum: ['16:9'] },
        quality: { type: 'string', enum: ['standard'] }, count: { type: 'integer', const: 1 } } } }
  let nativeReads = 0
  let nativeAvailable = true
  f.setDirectoryReply((path) => {
    if (path === '/harness/api/pricing') return Response.json({ success: true, data: pricing.map(row => row.model_name === video
      ? { ...row, media_runtime: { schema_version: 1, preferred: 'media-v2' } } : row) })
    if (path === '/harness/v1/media-v2/models') {
      nativeReads += 1
      return Response.json({ success: true, data: { capabilities: { media_generation_v2: true, quote_required: true,
        durable_operation_receipt: true, all_artifacts: true }, models: nativeAvailable ? [native] : [], credits_per_yuan: 1250 } })
    }
  })
  await f.human('按偏好生成一段视频')
  const listed = await f.call('list_video_models', {})
  expect(listed.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: video,
    execution: 'media-v2', native_intents: ['text'],
    read_details: { tool: 'list_media_models_v2', model: video } })]))
  const detailed = await f.call('list_media_models_v2', { model: video })
  expect(detailed).toMatchObject({ status: 'listed', details_included: true,
    models: [{ id: video, parameters_schema: native.parameters_schema, asset_fields: native.asset_fields }] })
  expect(listed).toMatchObject({ default_model_id: video, default_available: true,
    selected_parameters: { seconds: 10 }, default_error_code: 'MEDIA_PARAMETERS_INVALID' })
  expect(nativeReads).toBeGreaterThan(0)
  const result = await f.call('generate_video', { model: video, prompt: 'A synthetic lake', duration_seconds: 30,
    resolution: '1080p', ratio: '16:9', quality: 'standard' })
  expect(result).toMatchObject({ status: 'failed', code: 'NATIVE_MEDIA_REQUIRED' })
  expect(f.posts).toEqual([])
  expect(f.quotes).toEqual([])
  expect(f.submissions).toEqual([])
  const modelViews: readonly unknown[] = Array.isArray(listed.models) ? listed.models : []
  await expect({ models: modelViews.filter(model =>
    model !== null && typeof model === 'object' && 'id' in model && model.id === video),
  selected: { model: listed.default_model_id, parameters: listed.selected_parameters, error: listed.default_error_code }, result })
    .toMatchFileSnapshot('./expected/media-native-defaults.json')
  nativeAvailable = false
  await f.human('查看我仍有权限的旧版视频型号')
  const legacy = await f.call('list_video_models', {})
  expect(legacy.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: video, durations: [5, 10] })]))
  expect(legacy).not.toHaveProperty('default_error_code')
  expect(f.posts).toEqual([])
})

it.each([
  { name: 'server failure', status: 503, malformed: false, code: 'SERVER', partial: true },
  { name: 'invalid native data', status: 200, malformed: true, code: 'MODEL_CATALOG_INVALID', partial: true },
  { name: 'rejected account', status: 403, malformed: false, code: 'AUTH', partial: false },
])('reports $name without declaring all video models unavailable or downgrading the saved model', async (scenario) => {
  const f = await fixture(true, false, { seconds: 10, resolution: '1080p', ratio: '16:9', quality: 'standard' })
  const native = { id: video, display_name: 'Native exact video', kind: 'video', model_version: 'n'.repeat(64),
    enabled: true, asset_fields: [], intents: [{ id: 'text', label: 'Text', requires_assets: false }],
    pricing: { display: 'Original exact quote required', credits_per_yuan: 1250, quote_required: true },
    parameters_schema: { type: 'object', properties: { prompt: { type: 'string' }, duration: { type: 'string', enum: ['30'] } } } }
  let failed = false
  f.setDirectoryReply((path) => {
    if (path === '/harness/api/pricing') return Response.json({ success: true, data: pricing.map(row => row.model_name === video
      ? { ...row, media_runtime: { schema_version: 1, preferred: 'media-v2' } } : row) })
    if (path === '/harness/v1/media-v2/models') {
      if (failed) return scenario.malformed ? new Response('private-invalid-native-body', { status: scenario.status })
        : Response.json({ success: false, error: { message: 'private-upstream-detail' } }, { status: scenario.status })
      return Response.json({ success: true, data: { capabilities: { media_generation_v2: true, quote_required: true,
        durable_operation_receipt: true, all_artifacts: true }, models: [native], credits_per_yuan: 1250 } })
    }
  })
  await f.human('只读取当前视频目录')
  failed = true
  const listed = await f.call('list_video_models', {})
  if (scenario.partial) {
    expect(listed).toMatchObject({ status: 'listed', catalog_status: 'partial',
      catalog_error: { code: scenario.code }, default_model_id: video, default_available: false,
      default_error_code: scenario.code })
    expect(listed.default_error_message).toContain('目录')
    expect(listed.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'MiniMax-H3' })]))
    expect(listed.models).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: video })]))
    expect(listed.default_model_id).not.toBe('MiniMax-H3')
  } else {
    expect(listed).toMatchObject({ status: 'failed', code: scenario.code })
    expect(listed).not.toHaveProperty('models')
  }
  const modelIds = Array.isArray(listed.models) ? listed.models.map((model: unknown) =>
    model !== null && typeof model === 'object' && 'id' in model ? model.id : undefined) : undefined
  await expect({ ...listed, models: modelIds }).toMatchFileSnapshot(`./expected/video-directory-${scenario.code.toLowerCase()}.json`)
  expect(JSON.stringify(listed)).not.toMatch(/private-upstream-detail|private-invalid-native-body/u)
  expect(f.posts).toEqual([])
  failed = false
  const refreshed = await f.call('list_video_models', {})
  expect(refreshed).toMatchObject({ status: 'listed', default_model_id: video })
  expect(refreshed.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: video, execution: 'media-v2' })]))
  expect(refreshed).not.toHaveProperty('catalog_error')
  expect(f.posts).toEqual([])
  expect(f.quotes).toEqual([])
  expect(f.submissions).toEqual([])
})

it('carries the actual Go legacy/native catalog pair through the production chat Loader without generation', async () => {
  const raw = await readFile(new URL('./fixtures/yc30-r02/legacy-native-pair.json', import.meta.url))
  expect(createHash('sha256').update(raw).digest('hex')).toBe('7dfbce80f0ade1a306b577275d7b16eb1bda0c835895f5c487bae0f45abe8af8')
  const pair = z.object({ model: z.string(), responses: z.object({ qualified: z.unknown(), native_qualified: z.unknown() }) })
    .parse(JSON.parse(raw.toString('utf8')))
  const versions = z.object({ data: z.array(z.object({ model_name: z.string(), model_config_version: z.string().optional() })) })
    .parse(pair.responses.qualified)
  const f = await fixture(false)
  const reads: string[] = []
  f.setDirectoryReply((path) => {
    if (path === '/harness/api/pricing') { reads.push(path); return Response.json(pair.responses.qualified) }
    if (path === '/harness/v1/media-v2/models') { reads.push(path); return Response.json(pair.responses.native_qualified) }
    if (path === '/harness/v1/models') return Response.json({ data: versions.data.filter(row => row.model_name === pair.model)
      .map(row => ({ id: row.model_name, supported_endpoint_types: ['openai-video'], model_config_version: row.model_config_version })) })
  })
  await f.human(`用 ${pair.model} 生成30秒视频`)
  const listed = await f.call('list_video_models', {})
  const models: readonly unknown[] = Array.isArray(listed.models) ? listed.models : []
  const current = models.find(model => model !== null && typeof model === 'object' && 'id' in model && model.id === pair.model)
  expect(current).toMatchObject({ execution: 'media-v2', native_intents: ['text'],
    read_details: { tool: 'list_media_models_v2', model: pair.model } })
  expect(current).not.toHaveProperty('specifications')
  expect(current).not.toHaveProperty('durations')
  const original = z.object({ data: z.object({ models: z.array(z.object({ id: z.string(), parameters_schema: z.unknown() })) }) })
    .parse(pair.responses.native_qualified).data.models.find(model => model.id === pair.model)
  expect(original).toBeDefined()
  const detailed = await f.call('list_media_models_v2', { model: pair.model })
  expect(detailed).toMatchObject({ status: 'listed', details_included: true,
    models: [{ id: pair.model, parameters_schema: original?.parameters_schema }] })
  const refused = await f.call('generate_video', { model: pair.model, prompt: 'Synthetic clouds', duration_seconds: 30 })
  expect(refused).toMatchObject({ status: 'failed', code: 'NATIVE_MEDIA_REQUIRED' })
  expect(reads).toContain('/harness/v1/media-v2/models')
  expect(f.posts).toEqual([])
})

it('lists an authenticated native-only model without requiring an unrelated legacy pricing row', async () => {
  const raw = await readFile(new URL('./fixtures/yc30-r02/legacy-native-pair.json', import.meta.url))
  const pair = z.object({ model: z.string(), responses: z.object({ native_qualified: z.unknown() }) })
    .parse(JSON.parse(raw.toString('utf8')))
  const native = z.object({ data: z.object({ models: z.array(z.unknown()) }).loose() }).loose()
    .parse(pair.responses.native_qualified)
  const image = { id: 'synthetic-native-image', kind: 'image', display_name: 'Native image', model_version: 'synthetic-image-v1',
    enabled: true, intents: [{ id: 'text', label: 'Text', requires_assets: false }], asset_fields: [],
    parameters_schema: { type: 'object', properties: { prompt: { type: 'string' }, aspect_ratio: { type: 'string', enum: ['1:1'] },
      resolution: { type: 'string', enum: ['1k'] }, count: { type: 'integer', const: 1 } } },
    pricing: { display: 'Synthetic quote required', quote_required: true } }
  const f = await fixture(false)
  f.setDirectoryReply((path) => {
    if (path === '/harness/api/pricing') return Response.json({ success: true, data: [] })
    if (path === '/harness/v1/models') return Response.json({ data: [] })
    if (path === '/harness/v1/media-v2/models') return Response.json({ ...native, data: { ...native.data,
      models: [...native.data.models, image] } })
  })
  await f.human('查看可用的原生视频型号')
  const listed = await f.call('list_video_models', {})
  const videos = z.array(z.object({ id: z.string(), execution: z.string(), native_intents: z.array(z.string()),
    read_details: z.object({ tool: z.literal('list_media_models_v2'), model: z.string() }) })).parse(listed.models)
  expect(videos).toHaveLength(1)
  expect(videos[0]).toMatchObject({ id: pair.model, execution: 'media-v2', native_intents: ['text'],
    read_details: { tool: 'list_media_models_v2', model: pair.model } })
  const original = z.object({ data: z.object({ models: z.array(z.object({ id: z.string(), parameters_schema: z.unknown() })) }) })
    .parse(pair.responses.native_qualified).data.models.find(model => model.id === pair.model)
  expect(original).toBeDefined()
  expect(await f.call('list_media_models_v2', { model: pair.model })).toMatchObject({ status: 'listed', details_included: true,
    models: [{ id: pair.model, parameters_schema: original?.parameters_schema }] })
  const images = await f.call('list_image_models', {})
  expect(images.models).toEqual([expect.objectContaining({ id: image.id, execution: 'media-v2', native_intents: ['text'],
    read_details: { tool: 'list_media_models_v2', model: image.id } })])
  expect(await f.call('list_media_models_v2', { model: image.id })).toMatchObject({ status: 'listed', details_included: true,
    models: [{ id: image.id, parameters_schema: image.parameters_schema, asset_fields: image.asset_fields }] })
  for (const value of [...videos, ...z.array(z.record(z.string(), z.unknown())).parse(images.models)]) {
    expect(value).not.toHaveProperty('specifications')
    expect(value).not.toHaveProperty('edit_specifications')
    expect(value).not.toHaveProperty('durations')
    expect(value).not.toHaveProperty('sizes')
  }
  expect(f.posts).toEqual([])
})

it.each(['image', 'video'] as const)('rereads a changed %s listing pair before exposing its new controls', async (kind) => {
  const f = await fixture(false)
  let pricingReads = 0, modelReads = 0
  const id = kind === 'image' ? 'image-a' : video
  const endpoint = kind === 'image' ? 'image-generation' : 'openai-video'
  f.setDirectoryReply((path) => {
    if (path === '/harness/api/pricing') {
      pricingReads += 1
      const fresh = pricingReads > 1
      const parameters = kind === 'image' ? { size: { enum: [fresh ? '16:9' : '1:1'] }, resolution: { enum: ['1k'] } }
        : videoPricing([fresh ? 10 : 5]).parameters
      return Response.json({ success: true, model_config_revision: '1'.repeat(64), data: [{ model_name: id,
        supported_endpoint_types: [endpoint], model_config_version: (fresh ? 'b' : 'a').repeat(64), parameters }] },
      { headers: { 'cache-control': 'private, max-age=30' } })
    }
    if (path === '/harness/v1/models') {
      modelReads += 1
      return Response.json({ model_config_revision: '2'.repeat(64), data: [{ id,
        supported_endpoint_types: [endpoint], model_config_version: 'b'.repeat(64) }] })
    }
    return undefined
  })
  await f.human('读取当前可用的创作模型与规格')
  const listed = await f.call(kind === 'image' ? 'list_image_models' : 'list_video_models', {})
  expect(listed).toMatchObject({ status: 'listed', models: [{ id,
    ...kind === 'image' ? { sizes: ['16:9'] } : { durations: [10] } }] })
  expect(pricingReads).toBe(2)
  // The platform-default lookup separately checks the current account's authorization.
  expect(modelReads).toBe(3)
  expect(f.posts).toEqual([])
})

it.each(['image', 'video'] as const)('stops a persistently inconsistent %s listing without exposing stale controls or generating', async (kind) => {
  const f = await fixture(false)
  let pricingReads = 0, modelReads = 0
  const id = kind === 'image' ? 'image-a' : video
  const endpoint = kind === 'image' ? 'image-generation' : 'openai-video'
  f.setDirectoryReply((path) => {
    if (path === '/harness/api/pricing') {
      pricingReads += 1
      return Response.json({ success: true, data: [{ model_name: id, supported_endpoint_types: [endpoint],
        model_config_version: 'a'.repeat(64), parameters: kind === 'image'
          ? { size: { enum: ['1:1'] } } : videoPricing([5]).parameters }] })
    }
    if (path === '/harness/v1/models') {
      modelReads += 1
      return Response.json({ data: [{ id, supported_endpoint_types: [endpoint], model_config_version: 'b'.repeat(64) }] })
    }
    return undefined
  })
  await f.human('读取当前可用的创作模型与规格')
  const listed = await f.call(kind === 'image' ? 'list_image_models' : 'list_video_models', {})
  expect(listed).toMatchObject({ status: 'failed', code: 'MODEL_CONFIG_CHANGED' })
  expect(listed).not.toHaveProperty('models')
  expect(pricingReads).toBe(2)
  expect(modelReads).toBe(2)
  expect(f.posts).toEqual([])
})

it('projects the sole square specification as already selected without asking for an invented ratio', async () => {
  const f = await fixture(true, true)
  await f.human('生成一张柔和光线的头像')
  const listed = await f.call('list_image_models', {})
  expect(listed).toMatchObject({ default_model_id: 'image-a', default_source: 'personal',
    default_available: true, selected_parameters: { size: '1:1', resolution: '1k' } })
  expect(listed.default_error_code).toBeUndefined()
  expect(listed.models).toEqual([expect.objectContaining({ id: 'image-a', sizes: ['1:1'], resolutions: ['1k'],
    specifications: [{ size: '1:1', resolution: '1k' }] })])
  for (const name of ['list_image_models', 'list_video_models']) {
    const description = f.ctx.tools.getAll()
      .map(definition => projectToolSchema(definition, true))
      .find(tool => tool.name === name)?.description
    expect(description).toContain('Before asking about')
    expect(description).toContain('a single supported value needs no question')
    expect(description).toContain('never a generic ratio menu')
    expect(description).toContain('list_media_models_v2')
    expect(description).toContain('explicit intent')
  }
  expect(listed.native_media_catalog).toBe('list_media_models_v2')
  expect(f.posts).toEqual([])
  await expect(JSON.stringify({ model: listed.default_model_id, source: listed.default_source,
    selected_parameters: listed.selected_parameters, models: listed.models }, null, 2) + '\n')
    .toMatchFileSnapshot('./expected/media-model-square-default.json')
})

it.each(['image', 'video'])('does not send an explicit V2-only %s id to a legacy default or route', async (kind) => {
  const f = await fixture(false)
  await f.human(`使用 ycapi-v2-only-${kind} 生成一份新作品`)
  const value = await f.call(kind === 'image' ? 'generate_image' : 'generate_video', {
    model: `ycapi-v2-only-${kind}`, prompt: '明确指定的新原生型号',
    ...kind === 'video' ? { duration_seconds: 5, resolution: '1080p' } : {},
  })
  expect(value.status).toBe('failed')
  expect(f.posts.filter(path => !path.endsWith('/api/client-errors'))).toEqual([])
  expect(f.submissions).toEqual([])
})

it('keeps model-only saved choices visible, then corrects the unsubmitted request using that same model', async () => {
  const f = await fixture()
  await f.human('生成一分钟视频')
  const videoList = await f.call('list_video_models', {})
  expect(videoList).toMatchObject({ status: 'listed', default_model_id: video, default_configured: true,
    default_available: true, default_source: 'personal',
    selected_parameters: { quality: 'standard', resolution: '1080p', ratio: '16:9' } })
  expect(videoList.default_error_code).toBeUndefined()
  const imageList = await f.call('list_image_models', {})
  expect(imageList).toMatchObject({ status: 'listed', default_model_id: 'image-a', default_available: true,
    default_source: 'personal', selected_parameters: {}, default_error_code: 'SPECIFICATION_REQUIRED' })
  const mismatched = await f.call('generate_video_project', { prompt: '自然纪录短片', model: 'MiniMax-H3',
    resolution: '768P', ratio: '9:16', total_duration_seconds: 60 })
  expect(mismatched).toMatchObject({ status: 'failed', code: 'MEDIA_MODEL_MISMATCH' })
  const corrected = await f.call('generate_video_project', { prompt: '自然纪录短片', model: video,
    quality: 'standard', resolution: '1080p', ratio: '16:9',
    shot_prompts: Array.from({ length: 6 }, (_, index) => `镜头${String(index + 1)}`),
    shot_durations_seconds: [10, 10, 10, 10, 10, 10], total_duration_seconds: 60 })
  // The corrected selection reaches the next, intentionally unprovided local editor capability.
  expect(corrected).toMatchObject({ status: 'failed', code: 'VIDEO_EDIT_SERVICE_UNAVAILABLE' })
  expect(f.posts).toEqual([])
  expect(f.ctx.jobs.list(f.agent.id)).toEqual([])
  const defaults = (listed: Record<string, unknown>) => Object.fromEntries(Object.entries(listed)
    .filter(([key]) => key.startsWith('default_') || key === 'selected_parameters'))
  await expect(JSON.stringify({ video: defaults(videoList), image: defaults(imageList),
    conflict: { status: mismatched.status, code: mismatched.code } }, null, 2) + '\n')
    .toMatchFileSnapshot('./expected/media-model-defaults.json')
})

it.each(['用H3生成15秒视频，768P', '用mt-MiniMax-H3生成15秒视频，768P'])(
  'reports the human model choice for %s rather than the saved personal model', async (text) => {
    const f = await fixture()
    await f.human(text)
    expect(await f.call('list_video_models', {})).toMatchObject({ status: 'listed', default_model_id: 'MiniMax-H3',
      default_available: true, default_source: 'human', selected_parameters: { resolution: '768P' } })
    expect(f.posts).toEqual([])
  })

it.each([false, true])('lists a timed project against its full native tier even when the saved five-second option is withdrawn: %s',
  async (withdrawn) => {
    const f = await fixture(true, false, { seconds: 5, quality: 'standard', resolution: '1080p', ratio: '16:9' },
      withdrawn ? [10] : undefined)
    await f.human('生成30秒自然风景视频')
    const listed = await f.call('list_video_models', {})
    expect(listed).toMatchObject({ default_model_id: video, default_available: true, default_source: 'personal',
      selected_parameters: { quality: 'standard', resolution: '1080p', ratio: '16:9' } })
    expect(listed.default_error_code).toBeUndefined()
    expect(listed.selected_parameters).not.toHaveProperty('seconds')
    expect(listed.models).toEqual(expect.arrayContaining([expect.objectContaining({ id: video, durations: withdrawn ? [10] : [5, 10] })]))
    expect(f.posts).toEqual([])
  })

it('lists a saved five-second default for a new single clip without a requested final duration', async () => {
  const f = await fixture(true, false, { seconds: 5, quality: 'standard', resolution: '1080p', ratio: '16:9' })
  await f.human('生成自然风景视频')
  const listed = await f.call('list_video_models', {})
  expect(listed).toMatchObject({ default_model_id: video, default_available: true, default_source: 'personal',
    selected_parameters: { seconds: 5, quality: 'standard', resolution: '1080p', ratio: '16:9' } })
  expect(listed.default_error_code).toBeUndefined()
  expect(f.posts).toEqual([])
})

it('retains a removed saved model identity while marking it unavailable', async () => {
  const f = await fixture()
  f.hideSavedModel()
  await f.human('生成一分钟视频')
  expect(await f.call('list_video_models', {})).toMatchObject({ status: 'listed', default_model_id: video,
    default_available: false, default_source: 'personal', default_error_code: 'MEDIA_MODEL_UNAVAILABLE' })
  expect(f.posts).toEqual([])
})


it.each([
  ['生成5秒视频', 5, undefined, '768P'],
  ['用mt-MiniMax-H3生成15秒视频', 15, '768p', '768P'],
  ['用mt-MiniMax-H3生成15秒2K视频', 15, '2K', '2K'],
] as const)(
  'normalizes the exact direct-H3 alias through the real no-preference entry for %s', async (text, seconds, resolution, expected) => {
    const f = await fixture(false)
    await f.human(text)
    const result = await f.call('generate_video', { prompt: '自然纪录短片', model: 'mt-MiniMax-H3',
      ...resolution === undefined ? {} : { resolution }, ratio: '16:9', duration_seconds: seconds })
    expect(f.posts).toContain('/harness/v1/video/generations')
    expect(f.submissions).toHaveLength(1)
    expect(f.submissions).toMatchObject([{ model: 'MiniMax-H3', metadata: { resolution: expected } }])
    expect(result).toMatchObject({ status: 'unknown', code: 'VIDEO_SUBMISSION_UNKNOWN', model: 'MiniMax-H3' })
  })


it.each([[video, '1080P', '1080p'], ['ycapi-minimax-h3', '768p', '768p']] as const)(
  'quotes the exact %s route using its declared resolution for %s with no personal preference', async (model, requested, resolution) => {
    const f = await fixture(false)
    await f.human('生成5秒视频')
    const result = await f.call('generate_video', { prompt: '自然纪录短片', model, resolution: requested,
      ratio: '16:9', duration_seconds: 5, ...model === video ? { quality: 'standard' } : {} })
    expect(result).toMatchObject({ status: 'failed', code: 'CREATIVE_VIDEO_QUOTE_UNAVAILABLE' })
    const quote = f.quotes.find(value => typeof value === 'object' && value !== null && 'model' in value && value.model === model)
    expect(quote).toMatchObject({ model, segments: [{ parameters: { resolution } }] })
    expect(f.submissions).toEqual([])
  },
)

it('does not reinterpret an undeclared YC 768k tier as its 768p paid specification', async () => {
  const f = await fixture(false)
  await f.human('生成5秒视频')
  const result = await f.call('generate_video', { prompt: '自然纪录短片', model: 'ycapi-minimax-h3',
    resolution: '768k', ratio: '16:9', duration_seconds: 5 })
  expect(result).toMatchObject({ status: 'failed', code: 'SPECIFICATION_NOT_SUPPORTED' })
  expect(f.quotes).toEqual([])
  expect(f.submissions).toEqual([])
})

it('preserves the unsupported tier from a real human YC request before any quote', async () => {
  const f = await fixture(false)
  await f.human('用ycapi-minimax-h3生成5秒768k视频')
  const result = await f.call('generate_video', { prompt: '自然纪录短片', model: 'ycapi-minimax-h3',
    resolution: '768k', ratio: '16:9', duration_seconds: 5 })
  expect(result).toMatchObject({ status: 'failed', code: 'SPECIFICATION_NOT_SUPPORTED' })
  expect(f.quotes).toEqual([])
  expect(f.submissions).toEqual([])
})
