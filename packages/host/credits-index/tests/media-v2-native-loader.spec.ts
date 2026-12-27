/** Keyless recorded model experience through Loader, AgentLoop and the native media tools. */
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { mediaSession } from './fixtures/session.ts'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import LlmRuntime, { createUserMessage, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { type Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { deriveReplayScript, parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import { normalizeSessionLog, normalizeSessionSnapshot, redactSessionSnapshotIds } from '@deepseek-ai/dsh-session-snapshot'
import { eventLines, toHeaderLine } from '@deepseek-ai/dsh-session-persistence-jsonl/src/format.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MediaV2Client, type MediaV2Account } from '../src/media-v2-client.ts'
import { mediaV2Object, parseMediaV2Request, type MediaV2Catalog, type MediaV2Request } from '../src/media-v2-protocol.ts'
import { registerMediaV2Tools } from '../src/media-v2-tools.ts'
import { MediaPreferencesStore, mediaPreferencesScope } from '../src/media-preferences.ts'
import type { MediaPreferenceSelection } from '../src/media-preferences-types.ts'
import { projectNativeMediaDirectory } from '../src/media-native-preferences.ts'
import { registerMediaRequestSelection } from '../src/media-request-selection.ts'
import { registerVideoGenerationIntent } from '../src/video-generation-intent.ts'
import actualGo from './fixtures/media-v2-native-go-catalog.json' with { type: 'json' }

const modelId = 'ycapi-seedance-2-5'
const humanText = '查看媒体目录，再完整读取 Seedance 2.5 的原生参数与素材限制；只查看，不上传或生成。'
const resources: { ctx: Context; directory: string }[] = []
afterEach(async () => {
  for (const { ctx, directory } of resources.splice(0).reverse()) {
    try { await ctx.fiber.dispose() }
    finally { await rm(directory, { recursive: true, force: true }) }
  }
})

interface NativePreferenceScenario {
  catalog: MediaV2Catalog
  initial: { image: MediaPreferenceSelection | null; video: MediaPreferenceSelection | null }
  later: { image: MediaPreferenceSelection | null; video: MediaPreferenceSelection | null }
  humanText?: string
}

async function boot(script: StreamChunk[][], scenario?: NativePreferenceScenario) {
  const directory = await mkdtemp(join(tmpdir(), 'media-v2-native-loader-')), workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const ctx = new Context(), adapter = new MockAdapter(script)
  resources.push({ ctx, directory })
  const calls: { path: string; method: string }[] = [], quotations: MediaV2Request[] = []
  const store = new MediaPreferencesStore(join(directory, 'preferences'))
  const scope = mediaPreferencesScope('https://synthetic.invalid', 'synthetic-account'), preferenceOwner = 'a'.repeat(64)
  const models = scenario?.catalog.models.flatMap((model) => {
    const value = projectNativeMediaDirectory(model)
    return value === undefined ? [] : [value]
  }) ?? []
  const save = async (selection: NativePreferenceScenario['initial']) => {
    const previous = await store.read(scope)
    return await store.save(scope, preferenceOwner, { schema_version: 2, expected_account_owner: preferenceOwner,
      expected_revision: previous.revision, ...selection }, models, async () => {})
  }
  if (scenario !== undefined) await save(scenario.initial)
  const account: MediaV2Account = { owner: 'keyless-synthetic-owner', async fetch(path, init) {
    calls.push({ path, method: init.method ?? 'GET' })
    if (path === '/v1/media-v2/models' && init.method === 'GET') {
      return Response.json(scenario === undefined ? actualGo : { success: true, data: scenario.catalog })
    }
    if (scenario !== undefined && path === '/v1/media-v2/quotes' && init.method === 'POST' && typeof init.body === 'string') {
      expect(new Headers(init.headers).get('X-Yunshu-Media-Batch-Version')).toBe('2')
      const request = parseMediaV2Request(JSON.parse(init.body))
      quotations.push(request)
      return Response.json({ success: true, data: { ...request, quote_id: 'synthetic-free-quote', request_sha256: 'b'.repeat(64),
        ...typeof request.parameters.count === 'number' && request.parameters.count > 1 ? { batch: {
          schema_version: 1, requested_output_count: request.parameters.count, expected_main_output_count: request.parameters.count,
          meter: 'output_count', output_duration_seconds: 0, total_output_seconds: 0,
          admission_unit: 'native_operation', admission_weight: 1, partial_policy: 'retain_reservation_until_complete',
          policy_revision: 'c'.repeat(64),
        } } : {},
        retail_cny: '0.25', credits: 250, credits_per_yuan: 1000, operation_state: 'quoted', expires_at: Date.now() / 1000 + 3600 } })
    }
    throw new Error('This scenario permits only catalog GET and its explicit synthetic free quote, never generation')
  } }
  const client = new MediaV2Client({ baseUrl: 'https://synthetic.invalid', directory: join(directory, 'receipts'),
    timeoutMs: 1000, creditsPerYuan: 1000 })
  const NativeFixture = { name: 'native-media-fixture', inject: ['llm', 'tools'], async apply(inner: Context) {
    inner.effect(() => inner.llm.registerAdapter(['fixture'], adapter))
    if (scenario !== undefined) {
      await registerVideoGenerationIntent(inner)
      await registerMediaRequestSelection(inner, store, async () => ({ scope, owner: preferenceOwner }))
    }
    registerMediaV2Tools(inner, { client, pollIntervalMs: 1000, taskTimeoutMs: 1000, capture: async () => account,
      readAsset: async () => { throw new Error('A catalog-only model turn cannot read a file') } })
  } }
  const modules = new Map<string, unknown>([
    ['sessions', SessionStore], ['projections', SessionProjections], ['agents', AgentRegistry], ['llm', LlmRuntime],
    ['system-prompt', SystemPrompt], ['tools', Tools], ['agent-loop', AgentLoop], ['native-media-fixture', NativeFixture],
  ])
  const config = join(directory, 'cordis.yml')
  await writeFile(config, ['- name: sessions', '- name: projections', '- name: agents', '- name: llm', '- name: system-prompt',
    '- name: tools', '- name: agent-loop', '- name: native-media-fixture', '',
  ].join('\n'))
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = { version: 'v2', async import(...[specifier]: Parameters<ModuleLoaderV2['import']>) {
    if (!modules.has(specifier)) throw new Error(`Unexpected fixture module ${specifier}`)
    return modules.get(specifier)
  } } as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  const agent = await ctx.agentLoop.create(SessionId('native-media-recorded'), { provider: 'fixture', model: 'fixture' }, { cwd: workspace })
  const admit = async (id: string, text: string) => {
    const requestId = brandString<SessionRequestId>(id)
    const message = createUserMessage({ source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text }] })
    const preferences = await store.read(scope)
    await ctx.waterfall('session/prompt-admission', { agent, requestId, message, inputContext: {
      credits_media_preferences: { scope, revision: preferences.revision, accountOwner: preferenceOwner },
    } }, async () => {})
    return message
  }
  const message = scenario === undefined
    ? createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: humanText }] })
    : await admit('native-first-rpc', scenario.humanText ?? '按我的原生创作偏好处理参考图片和视频；先读取参数并核对免费报价，不要生成。')
  if (scenario !== undefined) await save(scenario.later)
  agent.followup(message)
  await agent.whenIdle()
  return { directory, workspace, agent, adapter, calls, quotations, store, scope, admit }
}
function serializedSession(agent: Agent): string {
  return JSON.stringify(toHeaderLine(agent.session.header)) + '\n' + eventLines(agent.session.snapshotEvents())
}
/** Keep standard clock/path/id normalization while pinning these changed, actually captured tool schemas. */
function recordedSession(raw: string, cwd: string): string {
  const typed = redactSessionSnapshotIds([raw])[0]
  if (typed === undefined) throw new Error('Missing recorded Session')
  const context = { sessionIds: [], cwd }, options = { identityMode: 'preserve' as const }
  const headers = parseSessionLog(normalizeSessionLog(typed, context, options))
    .filter(event => event.type === 'request/header').map(event => event.data.header.tools)
  let cursor = 0
  return normalizeSessionSnapshot(typed, context, options).split('\n').map((line) => {
    if (line === '') return line
    const row = mediaV2Object(JSON.parse(line))
    if (row.type === 'request/header') mediaV2Object(mediaV2Object(row.data).header).tools = headers[cursor++]
    return JSON.stringify(row)
  }).join('\n')
}
function toolMessages(session: Session) {
  return session.deriveMessages().flatMap(message => message.role === 'tool' ? [{ content: message.content, isError: message.isError }] : [])
}

it('records and independently replays the complete native model details with zero upload, generation or fee operations', async () => {
  const file = new URL('./expected/media-v2-native/session.v4.jsonl', import.meta.url)
  if (process.env.DSH_SNAPSHOT === 'record') {
    const captured = await boot([
      toolCallResponse('native-summary', 'list_media_models_v2', {}),
      toolCallResponse('native-detail', 'list_media_models_v2', { model: modelId }),
      textResponse('已读取当前目录及该型号的全部原生参数与素材限制；没有上传、生成或扣费。'),
    ])
    expect(captured.calls).toEqual(Array.from({ length: 2 }, () => ({ path: '/v1/media-v2/models', method: 'GET' })))
    await mkdir(new URL('./expected/media-v2-native/', import.meta.url), { recursive: true })
    await writeFile(file, recordedSession(serializedSession(captured.agent), captured.workspace))
  }
  const selected = await readFile(file, 'utf8'), events = parseSessionLog(selected)
  const script = deriveReplayScript(events).map((entry) => {
    if (entry.kind !== 'chunks') throw new Error('Expected a complete captured model stream')
    return entry.chunks
  })
  expect(script).toHaveLength(3)
  const f = await boot(script)
  expect(f.adapter.requests).toHaveLength(3)
  expect(f.calls).toEqual(Array.from({ length: 2 }, () => ({ path: '/v1/media-v2/models', method: 'GET' })))
  const results = f.agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
  expect(results).toHaveLength(2)
  const values = results.map((event) => {
    const content = event.data.message.content[0]
    if (content?.type !== 'text') throw new Error('Missing complete model-visible tool result')
    return mediaV2Object(JSON.parse(content.text))
  })
  expect(values[0]).toMatchObject({ status: 'listed', details_included: false })
  expect(JSON.stringify(values[0])).not.toContain('parameters_schema')
  const detail = values[1]
  if (detail === undefined || !Array.isArray(detail.models)) throw new Error('Missing native model detail')
  const model = mediaV2Object(detail.models[0]), original = actualGo.data.models.find(item => item.id === modelId)
  if (original === undefined) throw new Error('Missing retained actual Go model')
  expect(model.parameters_schema).toEqual(original.parameters_schema)
  expect(model.asset_fields).toEqual(original.asset_fields)
  expect(model.model_version).toBe(original.model_version)
  expect(JSON.stringify(model)).toContain('max_total_duration_sec')
  expect(JSON.stringify(model)).toContain('x-ycapi-contract')
  const tools = f.adapter.requests[0]?.tools
  expect(tools?.find(tool => tool.name === 'list_media_models_v2')?.parameters).toMatchObject({ properties: { kind: { enum: ['image', 'video', 'audio'] } } })
  expect(tools?.find(tool => tool.name === 'quote_media_operation')?.description).toContain('Preserve recursive structure')
  const recordedHeader = events.find(event => event.type === 'request/header')
  expect(recordedHeader?.type === 'request/header' ? recordedHeader.data.header.tools : undefined).toEqual(tools)
  const actualFile = join(f.directory, 'captured-session.v4.jsonl')
  await writeFile(actualFile, serializedSession(f.agent))
  const saved = await readFile(actualFile, 'utf8'), restoredEvents = parseSessionLog(saved)
  expect(toolMessages(mediaSession(SessionId('restored-native'), restoredEvents)))
    .toEqual(toolMessages(mediaSession(SessionId('selected-native'), events)))
  expect(deriveReplayScript(restoredEvents)).toHaveLength(3)
  expect(recordedSession(saved, f.workspace)).toBe(selected)
})

it('keeps native preferences frozen to each human RPC through the normal Loader and model-facing tools', async () => {
  const image = 'native-loader-reference', video = 'native-loader-transform'
  const catalog: MediaV2Catalog = { capabilities: { media_generation_v2: true, quote_required: true,
    durable_operation_receipt: true, all_artifacts: true }, credits_per_yuan: 1000, models: [{
    id: image, display_name: 'Reference image', kind: 'image', enabled: true, model_version: 'reference-v1',
    parameters_schema: { type: 'object', properties: { images: { type: 'array', items: { type: 'string' }, maxItems: 6 },
      count: { type: 'integer', minimum: 1, maximum: 50 }, mode: { type: 'string', enum: ['reference'] },
      controls: { type: 'object', properties: { sequence: { type: 'array', items: { type: 'integer' } } } } }, required: ['images'] },
    asset_fields: [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 1, max_items: 6,
      mime_types: ['image/png'], constraints: { max_bytes: 5242880 } }],
    intents: [{ id: 'reference', label: 'Reference', requires_assets: true }],
    pricing: { display: '精确报价', quote_required: true, credits_per_yuan: 1000 },
  }, { id: video, display_name: 'Video transform', kind: 'video', enabled: true, model_version: 'transform-v1',
    parameters_schema: { type: 'object', properties: { videos: { type: 'array', items: { type: 'string' }, maxItems: 1 },
      duration: { type: 'string', enum: ['15', '30'] } }, required: ['videos'] },
    asset_fields: [{ name: 'videos', media_kind: 'video', native_shape: 'multiple', min_items: 1, max_items: 1,
      mime_types: ['video/mp4'], constraints: { max_bytes: 52428800 } }],
    intents: [{ id: 'transform', label: 'Transform', requires_assets: true }],
    pricing: { display: '精确报价', quote_required: true, credits_per_yuan: 1000 },
  }] }
  const initial: NativePreferenceScenario['initial'] = { image: { model: image, parameters: {}, native: {
    schema_version: 1, model_version: 'reference-v1', intent: 'reference',
    parameters: { count: 2, mode: 'reference', controls: { sequence: [3, 1, 2] } },
  } }, video: { model: video, parameters: {}, native: { schema_version: 1, model_version: 'transform-v1',
    intent: 'transform', parameters: { duration: '30' } } } }
  const later: NativePreferenceScenario['later'] = { ...initial, image: { model: image, parameters: {}, native: {
    schema_version: 1, model_version: 'reference-v1', intent: 'reference',
    parameters: { count: 1, mode: 'reference', controls: { sequence: [1, 2, 3] } },
  } } }
  const parameters = initial.image?.native?.parameters
  if (parameters === undefined) throw new Error('Missing exact synthetic native preference')
  // These are two already-retained synthetic asset identities. This test never uploads or generates media.
  const assets = { images: ['retained-original-first', 'retained-original-second'] }
  const f = await boot([
    toolCallResponse('native-frozen-summary', 'list_media_models_v2', { kind: 'image' }),
    toolCallResponse('native-frozen-detail', 'list_media_models_v2', { model: image }),
    toolCallResponse('native-frozen-video', 'list_media_models_v2', { model: video }),
    toolCallResponse('native-frozen-quote', 'quote_media_operation', { model: image, model_version: 'reference-v1',
      intent: 'reference', parameters, assets }),
    textResponse('已核对原偏好、两张原参考图顺序和免费报价，没有生成。'),
    toolCallResponse('native-next-summary', 'list_media_models_v2', {}),
    textResponse('新请求已读取后来保存的偏好，没有生成。'),
  ], { catalog, initial, later })
  const results = () => f.agent.session.snapshotEvents().filter(event => event.type === 'tool/result').map((event) => {
    const content = event.data.message.content[0]
    if (content?.type !== 'text') throw new Error('Missing model-visible native result')
    return mediaV2Object(JSON.parse(content.text))
  })
  for (const entry of results().slice(0, 3)) expect(entry.chat_preferences).toEqual({ state: 'selected', ...initial })
  const details = results()[1]
  expect(details?.models).toEqual([catalog.models[0]])
  expect(results()[2]?.models).toEqual([catalog.models[1]])
  expect(f.quotations).toHaveLength(1)
  expect(f.quotations[0]).toMatchObject({ intent: 'reference', parameters, assets })
  expect(results()[3]).toMatchObject({ status: 'quoted', quote: { parameters, assets, retail_cny: '0.25', credits: 250 } })
  expect((await f.store.read(f.scope)).image).toEqual(later.image)
  const second = await f.admit('native-second-rpc', '按我现在的创作偏好再查看参数，不上传或生成。')
  f.agent.followup(second)
  await f.agent.whenIdle()
  expect(results().at(-1)?.chat_preferences).toEqual({ state: 'selected', ...later })
  const captured = f.agent.session.snapshotEvents().filter(event => event.type === 'media/request-selection')
  expect(captured.map(event => event.data)).toMatchObject([
    { schema_version: 2, requestId: 'native-first-rpc', image: initial.image, video: initial.video },
    { schema_version: 2, requestId: 'native-second-rpc', image: later.image, video: later.video },
  ])
  expect(f.calls.filter(call => call.method === 'POST')).toEqual([{ path: '/v1/media-v2/quotes', method: 'POST' }])
  expect(f.calls.some(call => /generations|\/tasks|\/assets/u.test(call.path))).toBe(false)
  expect(f.adapter.requests[0]?.tools?.some(tool => tool.name === 'generate_image' || tool.name === 'generate_video')).toBe(false)
})

it('lists current human output requirements separately from unchanged saved native choices without a quote or generation', async () => {
  const catalog: MediaV2Catalog = { capabilities: { media_generation_v2: true, quote_required: true,
    durable_operation_receipt: true, all_artifacts: true }, credits_per_yuan: 1000, models: [{
    id: 'native-current-image', display_name: 'Current image', kind: 'image', enabled: true, model_version: 'image-v1',
    parameters_schema: { type: 'object', properties: { aspect_ratio: { type: 'string', enum: ['16:9', '9:16'] },
      resolution: { type: 'string', enum: ['2K', '4K'] } } }, asset_fields: [],
    intents: [{ id: 'text', label: 'Text', requires_assets: false }],
    pricing: { display: 'Exact quote', quote_required: true, credits_per_yuan: 1000 },
  }, {
    id: 'native-current-video', display_name: 'Current video', kind: 'video', enabled: true, model_version: 'video-v1',
    parameters_schema: { type: 'object', properties: { aspect_ratio: { type: 'string', enum: ['16:9', '9:16'] },
      duration: { type: 'string', enum: ['15', '30'] } } }, asset_fields: [],
    intents: [{ id: 'text', label: 'Text', requires_assets: false }],
    pricing: { display: 'Exact quote', quote_required: true, credits_per_yuan: 1000 },
  }] }
  const initial: NativePreferenceScenario['initial'] = {
    image: { model: 'native-current-image', parameters: {}, native: { schema_version: 1,
      model_version: 'image-v1', parameters: { aspect_ratio: '16:9', resolution: '2K' } } },
    video: { model: 'native-current-video', parameters: {}, native: { schema_version: 1,
      model_version: 'video-v1', parameters: { aspect_ratio: '16:9', duration: '30' } } },
  }
  const f = await boot([toolCallResponse('human-requirements', 'list_media_models_v2', {}),
    textResponse('已区分本轮输出要求和保留偏好，没有报价或生成。'),
    toolCallResponse('two-modalities', 'list_media_models_v2', {}),
    textResponse('图片和视频分别保留本次比例，没有报价或生成。'),
    toolCallResponse('conflicting-requirements', 'list_media_models_v2', {}),
    textResponse('本次比例不明确，等待澄清，没有报价或生成。')], {
    catalog, initial, later: initial,
    humanText: '生成一张竖版图片，九比十六，4K；生成一条15秒竖屏视频。',
  })
  const tool = f.agent.session.snapshotEvents().find(event => event.type === 'tool/result')
  const content = tool?.type === 'tool/result' ? tool.data.message.content[0] : undefined
  if (content?.type !== 'text') throw new Error('Missing native catalog result')
  const result = mediaV2Object(JSON.parse(content.text))
  expect(result.chat_preferences).toEqual({ state: 'selected', ...initial })
  expect(result.human_parameters).toEqual({ image: { size: '9:16', resolution: '4K', count: 1 },
    video: { ratio: '9:16', seconds: 15 } })
  expect(result.models).toHaveLength(catalog.models.length)
  for (const model of catalog.models) expect(result.models).toContainEqual(expect.objectContaining({ id: model.id }))
  expect(f.calls).toEqual([{ path: '/v1/media-v2/models', method: 'GET' }])
  expect(f.quotations).toEqual([])
  expect((await f.store.read(f.scope)).image).toEqual(initial.image)
  expect((await f.store.read(f.scope)).video).toEqual(initial.video)
  f.agent.followup(await f.admit('native-two-modalities-rpc', '生成9:16图片和16:9视频'))
  await f.agent.whenIdle()
  const mixedTool = f.agent.session.snapshotEvents().filter(event => event.type === 'tool/result').at(-1)
  const mixedContent = mixedTool?.data.message.content[0]
  if (mixedContent?.type !== 'text') throw new Error('Missing mixed-modality native catalog result')
  expect(JSON.parse(mixedContent.text)).toMatchObject({ status: 'listed', human_parameters: {
    image: { size: '9:16' }, video: { ratio: '16:9' },
  } })
  f.agent.followup(await f.admit('native-conflicting-rpc', '生成视频，9:16还是16:9'))
  await f.agent.whenIdle()
  const lastTool = f.agent.session.snapshotEvents().filter(event => event.type === 'tool/result').at(-1)
  const lastContent = lastTool?.data.message.content[0]
  if (lastContent?.type !== 'text') throw new Error('Missing native clarification result')
  expect(JSON.parse(lastContent.text)).toMatchObject({ status: 'needs_clarification', code: 'SPECIFICATION_REQUIRED', stage: 'catalog' })
  expect(f.calls).toEqual(Array.from({ length: 3 }, () => ({ path: '/v1/media-v2/models', method: 'GET' })))
  expect(f.quotations).toEqual([])
})
