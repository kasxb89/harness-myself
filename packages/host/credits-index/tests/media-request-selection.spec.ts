import { unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { mediaSession } from './fixtures/session.ts'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools, { type ToolRunContext } from '@deepseek-ai/dsh-tools'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { projectNativeMediaDirectory } from '../src/media-native-preferences.ts'
import type { MediaV2Model } from '../src/media-v2-protocol.ts'
import { MediaPreferencesStore, mediaPreferencesScope } from '../src/media-preferences.ts'
import { CreativeError } from '../src/creative-store.ts'
import { registerMediaRequestSelection, resolveMediaRequestSelection, needsMediaRequestSelectionCatalog, mediaRequestModelChoiceOf,
  canonicalMediaModelId, canonicalMediaRequestParameters, type MediaRequestSelectionContext, mediaSelectionState } from '../src/media-request-selection.ts'
import { registerVideoGenerationIntent } from '../src/video-generation-intent.ts'
import type { MediaPreferenceSelection } from '../src/media-preferences-types.ts'
import { preferenceModels } from './media-preferences.fixture.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-request-media-choice-'))
  cleanup.push(() => rm(directory, { recursive: true, force: true }))
  const store = new MediaPreferencesStore(directory)
  const scope = mediaPreferencesScope('https://example.test/harness', '7')
  let owner: string | undefined = 'a'.repeat(64)
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(async (owner: Context) => { await registerVideoGenerationIntent(owner) })
  await ctx.plugin(async (feature: Context) => { await registerMediaRequestSelection(feature, store, async () =>
    owner === undefined ? undefined : { scope, owner }) })
  const session = mediaSession(SessionId('media-chat'), [], { version: SESSION_FORMAT_VERSION, id: SessionId('media-chat'),
    createdAt: 0, isSeeded: false, cwd: directory })
  const unsupported = (): never => { throw new Error('fixture inbox is immutable') }
  const agent: Agent = {
    id: session.header.id, session, ctx, options: {}, model: unsupportedModel(), status: 'running',
    inbox: { nextTurn: [], nextStep: [], clear: unsupported, append: unsupported, prepend: unsupported,
      replace: unsupported, remove: unsupported, splice: unsupported },
    send: () => {}, followup: () => {}, steer: () => {}, inject: () => {}, cancel: () => {},
    whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal),
  }
  let previous = await store.read(scope)
  const save = async (image: MediaPreferenceSelection | null, video: MediaPreferenceSelection | null) => {
    previous = await store.save(scope, owner ?? '', { schema_version: 2, expected_account_owner: owner,
      expected_revision: previous.revision, image, video }, preferenceModels, async () => {})
    return previous
  }
  const admit = async (id: string, text = '生成风景素材', hint?: { scope: string; revision: string; accountOwner: string }) => {
    const requestId = brandString<SessionRequestId>(id)
    const message = createUserMessage({ source: { kind: 'user', rpcId: requestId }, content: [{ type: 'text', text }] })
    await ctx.waterfall('session/prompt-admission', { agent, requestId, message,
      ...hint === undefined ? {} : { inputContext: { credits_media_preferences: hint } } }, async () => {})
    return message
  }
  const selections: Record<string, unknown>[] = []
  const choices: ReturnType<typeof mediaRequestModelChoiceOf>[] = []
  const failures: CreativeError[] = []
  let liveModels = preferenceModels
  let pending: Promise<void> | undefined
  let callerFields: Record<string, unknown> = {}
  let auxiliaryImage: boolean | undefined
  let videoProject: MediaRequestSelectionContext | undefined
  let executionScope = scope
  let inspectLegacySelection = false
  let catalogReads = 0
  const inspect = async (exec: ToolRunContext) => {
    const kind = exec.name === 'image' ? 'image' : 'video'
    const args = { ...callerFields }
    try {
      const needed = await needsMediaRequestSelectionCatalog(exec, kind, async () => executionScope)
      if (needed) catalogReads += 1
      if (needed) choices.push(mediaRequestModelChoiceOf(exec, kind, liveModels, executionScope))
      selections.push(resolveMediaRequestSelection(exec, kind, args, needed || inspectLegacySelection ? liveModels : [], executionScope,
        { ...videoProject, ...auxiliaryImage === undefined ? {} : { auxiliaryImage } }))
    } catch (error) {
      if (error instanceof CreativeError) failures.push(error)
      throw error
    }
    await pending
    return []
  }
  for (const name of ['image', 'video']) ctx.tools.register(defineContentToolFixture({ name, description: 'Inspect request choices.',
    parameters: {}, async execute(_args, exec) { return inspect(exec) } }))
  ctx.tools.register(defineContentToolFixture({ name: 'ptc', description: 'Inspect nested PTC choices.', parameters: {},
    async execute(_args, exec) {
      await executeToolFixture(ctx, {
        agent, signal: exec.signal, rootCallId: exec.rootCallId,
        parent: { token: exec.token, host: exec.host },
        callId: ToolCallId('nested-image'), name: 'image', arguments: {},
      })
      return []
    } }))
  let sequence = 0
  const execute = async (name: 'image' | 'video' | 'ptc') => {
    const callId = ToolCallId(`call-${String(++sequence)}`)
    session.append('tool/call', { turn: 1, step: sequence, callId, name, arguments: '{}' })
    return executeToolFixture(ctx, { agent, signal: new AbortController().signal, callId, name, arguments: {} })
  }
  session.append('turn/start', { turn: 1 })
  return { ctx, directory, store, scope, session, agent, selections, choices, failures, save, admit, execute,
    setModels: (models: typeof liveModels) => { liveModels = models }, setOwner: (value?: string) => { owner = value },
    setPending: (value: Promise<void> | undefined) => { pending = value },
    setCallerFields: (value: Record<string, unknown>) => { callerFields = value },
    setAuxiliary: (value: boolean) => { auxiliaryImage = value },
    setExecutionScope: (value: string) => { executionScope = value },
    inspectLegacy: () => { inspectLegacySelection = true },
    catalogReads: () => catalogReads,
    setProject: (value: MediaRequestSelectionContext) => { videoProject = value } }
}

function sameTierVideoDurations(durations: readonly number[]) {
  return preferenceModels.map((model) => {
    if (model.id !== 'video-b' || !('durations' in model.params)) return model
    return { ...model, params: { ...model.params, durations: [...durations], resolutions: ['720P'],
      durationByResolution: { '720P': [...durations] },
      specifications: durations.map(seconds => ({ seconds, resolution: '720P', ratio: '16:9' })),
    } }
  })
}

function orientedModels() {
  return preferenceModels.map((model) => {
    if (model.id === 'image-a' && 'sizes' in model.params) return { ...model, params: { ...model.params,
      sizes: [...model.params.sizes, '9:16'],
      specifications: [...model.params.specifications ?? [], { size: '9:16', resolution: '2k' }],
    } }
    if (model.id === 'video-b' && 'durations' in model.params) return { ...model, params: { ...model.params,
      durations: [5, 10, 15], ratios: ['16:9', '9:16'], durationByResolution: { '720P': [5, 15], '1080P': [10] },
      specifications: [...model.params.specifications ?? [], { seconds: 15, resolution: '720P', ratio: '9:16' }],
    } }
    return model
  })
}

describe('per-RPC personal media snapshots through native and nested execution', () => {
  it('uses A for RPC1 and its PTC child even after B is saved, while RPC2 uses B', async () => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, { model: 'video-b', parameters: { seconds: 10, resolution: '1080P', ratio: '16:9' } })
    const first = await f.admit('rpc-1')
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k' } }, { model: 'MiniMax-H3', parameters: {} })
    const second = await f.admit('rpc-2')
    f.session.append('user/message', first, { surfaceOp: 'append' })
    await f.execute('video')
    await f.execute('ptc')
    expect(f.selections).toEqual([{ model: 'video-b', seconds: 10, resolution: '1080P', ratio: '16:9' }, { model: 'image-b' }])
    f.session.append('user/message', second, { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toEqual({ model: 'image-a', size: '16:9', resolution: '2k' })
  })

  it('reuses an unqueued RPC snapshot on retry instead of reading newly saved preferences', async () => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, null)
    await f.admit('retry')
    await f.save({ model: 'image-a', parameters: {} }, null)
    const retry = await f.admit('retry')
    f.session.append('user/message', retry, { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections).toEqual([{ model: 'image-b' }])
    expect(Object.keys(mediaSelectionState(f.ctx, f.session)?.selections ?? {})).toEqual(['retry'])
  })

  it('lets explicit real human model and specification override saved defaults', async () => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
    const message = await f.admit('explicit', '使用image-a生成图片，16:9，2k；用H3生成15秒视频，768P')
    f.session.append('user/message', message, { surfaceOp: 'append' })
    await f.execute('image')
    await f.execute('video')
    expect(f.selections[0]).toEqual({ model: 'image-a', size: '16:9', resolution: '2k' })
    expect(f.choices[0]).toEqual({ model: 'image-a', parameters: { size: '16:9', resolution: '2k' }, source: 'human' })
    expect(f.selections[1]).toMatchObject({ model: 'MiniMax-H3', resolution: '768P' })
  })

  it.each(['生成15秒竖屏视频', '生成视频，时长15秒，九比十六', '生成15秒视频，比例9比16',
    '参考图片生成15秒竖屏视频', '参考视频的风格生成15秒竖屏视频']) (
    'applies the current human output dimensions without changing saved defaults: %s', async (human) => {
      const f = await fixture()
      await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
      const before = await f.store.read(f.scope)
      f.setModels(orientedModels())
      f.setCallerFields({ model: 'video-b', seconds: 10, resolution: '1080P', ratio: '16:9' })
      f.session.append('user/message', await f.admit('human-portrait', human), { surfaceOp: 'append' })
      expect((await f.execute('video')).isError).not.toBe(true)
      expect(f.selections).toEqual([{ model: 'video-b', seconds: 15, resolution: '720P', ratio: '9:16' }])
      expect(await f.store.read(f.scope)).toEqual(before)
    },
  )

  it.each(['生成两张竖版图片，九比十六，2k', '参考图片比例16:9，生成两张竖屏图片，2k',
    '参考图片生成两张竖屏图片，九比十六，2k']) (
    'reads image output orientation separately from the saved landscape and reference: %s', async (human) => {
      const f = await fixture()
      await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k' } }, null)
      f.setModels(orientedModels())
      f.session.append('user/message', await f.admit('human-image-portrait', human), { surfaceOp: 'append' })
      expect((await f.execute('image')).isError).not.toBe(true)
      expect(f.selections).toEqual([{ model: 'image-a', size: '9:16', resolution: '2k', count: 2 }])
    },
  )

  it('uses a requested square output instead of a saved landscape image', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k' } }, null)
    f.session.append('user/message', await f.admit('human-square', '生成正方形图片'), { surfaceOp: 'append' })
    expect((await f.execute('image')).isError).not.toBe(true)
    expect(f.selections).toEqual([{ model: 'image-a', size: '1:1', resolution: '1k' }])
  })

  it('attributes distinct ratios to separately requested image and video outputs in one clause', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k' } },
      { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
    f.setModels(orientedModels())
    f.session.append('user/message', await f.admit('two-output-modalities', '生成9:16图片和16:9视频'), { surfaceOp: 'append' })
    f.setCallerFields({ model: 'image-a' })
    expect((await f.execute('image')).isError).not.toBe(true)
    f.setCallerFields({ model: 'video-b' })
    expect((await f.execute('video')).isError).not.toBe(true)
    expect(f.selections).toEqual([{ model: 'image-a', size: '9:16', resolution: '2k' },
      { model: 'video-b', resolution: '1080P', seconds: 10, ratio: '16:9' }])
  })

  it.each(['生成视频，9:16还是16:9', '生成横屏视频，比例九比十六']) (
    'requires clarification for conflicting output ratios instead of using a saved default: %s', async (human) => {
      const f = await fixture()
      await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
      f.session.append('user/message', await f.admit('ambiguous-output', human), { surfaceOp: 'append' })
      expect((await f.execute('video')).isError).toBe(true)
      expect(f.failures[0]?.code).toBe('SPECIFICATION_REQUIRED')
      expect(f.selections).toEqual([])
    },
  )

  it.each(['生成竖屏视频', '生成视频，比例九比十六']) (
    'rejects an unsupported explicit portrait rather than a landscape fallback: %s', async (human) => {
      const f = await fixture()
      await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
      f.session.append('user/message', await f.admit('unsupported-orientation', human), { surfaceOp: 'append' })
      expect((await f.execute('video')).isError).toBe(true)
      expect(f.failures[0]?.code).toBe('SPECIFICATION_NOT_SUPPORTED')
      expect(f.selections).toEqual([])
    },
  )

  it.each(['生成风景视频，参考视频比例9:16，台词是九比十六', '参考视频比例9:16',
    '参考图片不要生成竖屏视频', '生成风景视频，不要9:16，画面里手机是竖屏', '比较9:16和16:9的效果']) (
    'does not infer output dimensions from reference, content, negation or a comparison: %s', async (human) => {
      const f = await fixture()
      await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
      f.session.append('user/message', await f.admit('not-output-ratio', human), { surfaceOp: 'append' })
      expect((await f.execute('video')).isError).not.toBe(true)
      expect(f.selections).toEqual([{ model: 'video-b', resolution: '1080P', seconds: 10, ratio: '16:9' }])
    },
  )

  it.each(['none', 'other-modality'] as const)('applies explicit output fields with %s preferences', async (mode) => {
    const f = await fixture()
    if (mode === 'other-modality') await f.save({ model: 'image-b', parameters: {} }, null)
    f.setModels(orientedModels())
    f.setCallerFields({ model: 'video-b', seconds: 5, resolution: '720P', ratio: '16:9' })
    f.session.append('user/message', await f.admit('without-video-preference', '生成视频，时长15秒，竖屏'), { surfaceOp: 'append' })
    expect((await f.execute('video')).isError).not.toBe(true)
    expect(f.selections).toEqual([{ model: 'video-b', seconds: 15, resolution: '720P', ratio: '9:16' }])
    expect(f.catalogReads()).toBe(0)
  })

  it.each([0, 1.5, 2])('keeps an initial tool count %s subject to the normal generation validator', async (count) => {
    const f = await fixture()
    f.setCallerFields({ model: 'image-b', count })
    f.session.append('user/message', await f.admit('initial-image-count', '生成一张图片'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections).toEqual([{ model: 'image-b', count }])
    expect(f.catalogReads()).toBe(0)
  })

  it.each(['List the video models with my saved30-second preference.',
    'Compare the available models and formatting tools without generating.'])('does not read English word suffixes as explicit controls: %s', async (human) => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
    f.session.append('user/message', await f.admit('read-native-models', human), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.choices[0]?.parameters).not.toHaveProperty('mode')
    expect(f.choices[0]?.parameters).not.toHaveProperty('format')
    expect(f.choices[0]?.parameters).toMatchObject({ resolution: '1080P', ratio: '16:9' })
  })

  it.each(['mode: text-to-video', 'mode text-to-video'])('retains an explicit English mode: %s', async (human) => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
    f.session.append('user/message', await f.admit('explicit-native-mode', human), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.choices[0]?.parameters.mode).toBe('text-to-video')
  })

  it.each([
    { kind: 'image' as const, human: '使用image-a处理这张参考图并生成16:9图片，2k',
      expected: { model: 'image-a', size: '16:9', resolution: '2k' } },
    { kind: 'video' as const, human: '使用video-b根据参考视频制作16:9视频，1080P',
      expected: { model: 'video-b', ratio: '16:9', resolution: '1080P' } },
  ])('preserves an explicit $kind model and output controls in a reference-editing instruction', async ({ kind, human, expected }) => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, { model: 'MiniMax-H3', parameters: {} })
    f.session.append('user/message', await f.admit('reference-editing-choice', human), { surfaceOp: 'append' })
    const result = await f.execute(kind)
    expect(result.isError).not.toBe(true)
    expect(f.selections).toEqual([expected])
    expect(f.choices[0]?.source).toBe('human')
  })

  it.each([
    '参考图来自使用image-a生成的16:9和2k素材，生成图片',
    '这张参考图使用image-a生成16:9的2k图片，生成图片',
    '参考图片：使用image-a生成16:9的2k图片，生成图片',
    '参考图尺寸为16:9且分辨率2k，生成图片',
    '不要使用image-a将参考图改为16:9和2k，生成图片',
    '说明文字是“使用image-a处理参考图并生成16:9的2k图片”，生成图片',
  ])('keeps reference metadata, negation and quoted choices out of the output selection: %s', async (human) => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, null)
    f.session.append('user/message', await f.admit('reference-description', human), { surfaceOp: 'append' })
    const result = await f.execute('image')
    expect(result.isError).not.toBe(true)
    expect(f.selections).toEqual([{ model: 'image-b' }])
    expect(f.choices).toEqual([{ model: 'image-b', parameters: {}, source: 'personal' }])
  })

  it.each(['模式image-to-image', 'mode: image_to_image', '模式为图生图'])('does not save image input mode as an output parameter: %s', async (inputMode) => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, null)
    f.session.append('user/message', await f.admit('image-input-mode', `使用image-a生成1:1图片，1k，${inputMode}`),
      { surfaceOp: 'append' })
    const result = await f.execute('image')
    expect(result.isError).not.toBe(true)
    expect(f.selections).toEqual([{ model: 'image-a', size: '1:1', resolution: '1k' }])
    expect(f.choices[0]?.parameters).not.toHaveProperty('mode')
  })

  it('resolves saved image defaults against the reference-compatible output subset', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k' } }, null)
    f.setModels(preferenceModels.map(model => model.id !== 'image-a' ? model : { ...model,
      params: { ...model.params, editSpecifications: [{ size: '1:1', resolution: '1k' }] } }))
    f.setProject({ imageEditing: true })
    f.setCallerFields({ reference_images: ['fixture-reference'] })
    f.session.append('user/message', await f.admit('saved-edit-defaults', '修改这张参考图的颜色'), { surfaceOp: 'append' })
    const result = await f.execute('image')
    expect(result.isError).not.toBe(true)
    expect(f.selections).toEqual([{ model: 'image-a', size: '1:1', resolution: '1k', reference_images: ['fixture-reference'] }])
  })

  it('fills the selected edit specification when the human changes the image model', async () => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, null)
    f.setModels(preferenceModels.map(model => model.id !== 'image-a' ? model : { ...model,
      params: { ...model.params, editSpecifications: [{ size: '1:1', resolution: '1k' }] } }))
    f.setProject({ imageEditing: true })
    f.session.append('user/message', await f.admit('explicit-edit-model', '使用image-a修改这张参考图'), { surfaceOp: 'append' })
    const result = await f.execute('image')
    expect(result.isError).not.toBe(true)
    expect(f.selections).toEqual([{ model: 'image-a', size: '1:1', resolution: '1k' }])
  })

  it('rejects an explicit image output that is unavailable for editing', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k' } }, null)
    f.setModels(preferenceModels.map(model => model.id !== 'image-a' ? model : { ...model,
      params: { ...model.params, editSpecifications: [{ size: '1:1', resolution: '1k' }] } }))
    f.setProject({ imageEditing: true })
    f.session.append('user/message', await f.admit('unsupported-explicit-edit', '使用image-a修改参考图并输出16:9图片，2k'),
      { surfaceOp: 'append' })
    const result = await f.execute('image')
    expect(result.isError).toBe(true)
    expect(f.failures[0]?.code).toBe('SPECIFICATION_NOT_SUPPORTED')
    expect(f.selections).toEqual([])
  })

  it('keeps the saved square image specification when only the agent supplies another ratio and resolution', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '1:1', resolution: '1k' } }, null)
    f.setCallerFields({ size: '3:4', resolution: '2k' })
    f.session.append('user/message', await f.admit('saved-square-image', '生成春天风景图片'), { surfaceOp: 'append' })
    const result = await f.execute('image')
    expect(result.isError).not.toBe(true)
    expect(f.failures).toEqual([])
    expect(f.selections).toEqual([{ model: 'image-a', size: '1:1', resolution: '1k' }])
    expect(f.choices).toEqual([{ model: 'image-a', parameters: { size: '1:1', resolution: '1k' }, source: 'personal' }])
  })

  it('rejects a real human unsupported image ratio instead of silently using the saved square specification', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '1:1', resolution: '1k' } }, null)
    f.setCallerFields({ size: '1:1', resolution: '1k' })
    f.session.append('user/message', await f.admit('unsupported-human-image-ratio', '生成3:4比例的春天风景图片'),
      { surfaceOp: 'append' })
    const result = await f.execute('image')
    expect(result.isError).toBe(true)
    expect(f.selections).toEqual([])
    expect(f.failures[0]?.code).toBe('SPECIFICATION_NOT_SUPPORTED')
    expect(JSON.stringify(result.content)).toContain('用户本次明确要求的规格')
  })

  it('does not let one unresponsive generation block the next request capture', async () => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, null)
    const first = await f.admit('running')
    f.session.append('user/message', first, { surfaceOp: 'append' })
    const hold = Promise.withResolvers<undefined>()
    f.setPending(hold.promise)
    const running = f.execute('image')
    await expect.poll(() => f.selections.length).toBe(1)
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k' } }, null)
    const second = await f.admit('new')
    f.session.append('user/message', second, { surfaceOp: 'append' })
    f.setPending(undefined)
    await f.execute('image')
    expect(f.selections).toEqual([{ model: 'image-b' }, { model: 'image-a', size: '16:9', resolution: '2k' }])
    hold.resolve(undefined)
    await running
  })

  it('contains unavailable preference metadata to media execution and rejects removed saved models', async () => {
    const f = await fixture()
    await f.save({ model: 'image-b', parameters: {} }, null)
    f.setModels(preferenceModels.filter(model => model.id !== 'image-b'))
    f.session.append('user/message', await f.admit('removed'), { surfaceOp: 'append' })
    const removed = await f.execute('image')
    expect(removed.isError).toBe(true)
    expect(f.selections).toEqual([])
    f.session.append('user/message', await f.admit('new-explicit', '用image-a生成图片'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections).toEqual([{ model: 'image-a' }])
    await writeFile(join(f.directory, `${f.scope}.v2.json`), '{bad')
    const plain = await f.admit('plain', '今天你好')
    expect(plain.content).toBeDefined()
    f.session.append('user/message', plain, { surfaceOp: 'append' })
    expect((await f.execute('image')).isError).toBe(true)
  })

  it('records owner/revision hint failures but never trusts renderer-provided selections', async () => {
    const f = await fixture()
    const saved = await f.save({ model: 'image-b', parameters: {} }, null)
    await f.admit('stale', '普通文字', { scope: f.scope, revision: 'b'.repeat(64), accountOwner: 'a'.repeat(64) })
    await f.admit('other', '普通文字', { scope: f.scope, revision: saved.revision, accountOwner: 'b'.repeat(64) })
    const state = mediaSelectionState(f.ctx, f.session)
    expect(state?.selections.stale).toMatchObject({ state: 'unavailable', code: 'MEDIA_PREFERENCES_CONFLICT' })
    expect(state?.selections.other).toMatchObject({ state: 'unavailable', code: 'ACCOUNT_CHANGED' })
  })

  it('requires an explicit complete selection for a model-only personal preference with several priced specifications', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: {} })
    f.session.append('user/message', await f.admit('multiple-specs', '生成一个视频'), { surfaceOp: 'append' })
    const result = await f.execute('video')
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('完整规格')
    expect(f.selections).toEqual([])
    expect(f.choices).toEqual([{ model: 'video-b', parameters: {}, source: 'personal' }])
    expect(f.failures[0]?.code).toBe('SPECIFICATION_REQUIRED')
  })

  it.each([
    { id: 'tool-total', human: '生成自然风景视频', args: { total_duration_seconds: 15 } },
    { id: 'human-total', human: '生成15秒自然风景视频', args: {} },
  ])('keeps saved five seconds out of timed project specifications: $id', async ({ id, human, args }) => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { seconds: 5, resolution: '720P', ratio: '16:9' } })
    f.setModels(sameTierVideoDurations([5, 10, 15]))
    f.setProject({ videoProject: true })
    f.setCallerFields(args)
    f.session.append('user/message', await f.admit(id, human), { surfaceOp: 'append' })
    const result = await f.execute('video')
    expect(result.isError).not.toBe(true)
    expect(f.failures).toEqual([])
    expect(f.selections.at(-1)).toMatchObject({ model: 'video-b', resolution: '720P', ratio: '16:9', ...args })
    expect(f.selections.at(-1)).not.toHaveProperty('seconds')
  })

  it('keeps a five-second single-clip default when neither the human nor tool requested a final duration', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { seconds: 5, resolution: '720P', ratio: '16:9' } })
    f.setModels(sameTierVideoDurations([5, 10, 15]))
    f.setProject({ videoProject: true })
    f.session.append('user/message', await f.admit('native-short-default', '生成自然风景视频'), { surfaceOp: 'append' })
    const result = await f.execute('video')
    expect(result.isError).not.toBe(true)
    expect(f.selections.at(-1)).toEqual({ model: 'video-b', seconds: 5, resolution: '720P', ratio: '16:9' })
  })

  it('uses the same selected tier when a timed project outlives its saved short duration', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { seconds: 5, resolution: '720P', ratio: '16:9' } })
    f.setProject({ videoProject: true })
    f.setCallerFields({ total_duration_seconds: 20 })
    f.session.append('user/message', await f.admit('tier-stays-native', '生成20秒视频'), { surfaceOp: 'append' })
    const result = await f.execute('video')
    expect(result.isError).not.toBe(true)
    expect(f.selections.at(-1)).toEqual({ model: 'video-b', total_duration_seconds: 20, resolution: '720P', ratio: '16:9' })
    expect(f.selections.at(-1)).not.toHaveProperty('seconds')
  })

  it('accepts a timed project after only the saved five-second option is withdrawn from the same native tier', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { seconds: 5, resolution: '720P', ratio: '16:9' } })
    f.setModels(sameTierVideoDurations([10, 15]))
    f.setProject({ videoProject: true })
    f.setCallerFields({ total_duration_seconds: 30 })
    f.session.append('user/message', await f.admit('withdrawn-short-duration', '生成30秒视频'), { surfaceOp: 'append' })
    const result = await f.execute('video')
    expect(result.isError).not.toBe(true)
    expect(f.failures).toEqual([])
    expect(f.selections.at(-1)).toEqual({ model: 'video-b', total_duration_seconds: 30, resolution: '720P', ratio: '16:9' })
  })

  it('reports the effective saved model before interpreting another model\'s tool parameters', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: {} })
    f.setCallerFields({ model: 'MiniMax-H3', resolution: '768P', ratio: '9:16' })
    f.setProject({ videoProject: true, plannedDurations: [30, 30] })
    f.session.append('user/message', await f.admit('different-tool-model', '生成一分钟视频'), { surfaceOp: 'append' })
    const result = await f.execute('video')
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('当前请求选择的模型为 video-b')
    expect(JSON.stringify(result.content)).toContain('本次尚未提交生成')
    expect(f.selections).toEqual([])
    expect(f.choices).toEqual([{ model: 'video-b', parameters: {}, source: 'personal' }])
    expect(f.failures[0]?.code).toBe('MEDIA_MODEL_MISMATCH')
  })

  it('uses an explicit real human H3 selection and canonical resolution instead of saved non-H3 parameters', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
    f.setCallerFields({ model: 'MiniMax-H3', resolution: '768p', ratio: '9:16' })
    f.setProject({ videoProject: true, plannedDurations: [15, 15] })
    f.session.append('user/message', await f.admit('human-h3', '用H3生成竖屏视频，9:16，768p'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections).toEqual([{ model: 'MiniMax-H3', resolution: '768P', ratio: '9:16' }])
    expect(f.choices[0]).toMatchObject({ model: 'MiniMax-H3', source: 'human' })
  })

  it('canonicalizes tool enum spelling for the same selected model without changing planned timing', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: {} })
    f.setCallerFields({ model: 'video-b', resolution: '1080p', ratio: '16:9', shot_durations_seconds: [10, 10] })
    f.setProject({ videoProject: true, plannedDurations: [10, 10] })
    f.session.append('user/message', await f.admit('same-model-spelling', '生成20秒视频'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections).toEqual([{ model: 'video-b', resolution: '1080P', ratio: '16:9', shot_durations_seconds: [10, 10] }])
  })

  it('accepts only the exact direct-H3 display alias while retaining its canonical submission id', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: {} })
    f.setCallerFields({ model: 'mt-MiniMax-H3', resolution: '768p' })
    f.session.append('user/message', await f.admit('direct-h3-alias', '用mt-MiniMax-H3生成15秒视频'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections.at(-1)).toMatchObject({ model: 'MiniMax-H3', resolution: '768P', seconds: 15 })
    f.setCallerFields({ model: 'mt-unrelated' })
    f.session.append('user/message', await f.admit('unrelated-prefix', '生成视频'), { surfaceOp: 'append' })
    const result = await f.execute('video')
    expect(result.isError).toBe(true)
    expect(f.selections).toHaveLength(1)
  })

  it('uses the revised timing instead of a saved clip length or a tiny pixel tier', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { seconds: 5, resolution: '720P', ratio: '16:9' } })
    f.setModels(sameTierVideoDurations([5, 15, 30]))
    f.session.append('user/message', await f.admit('first-video', '生成30s的视频'), { surfaceOp: 'append' })
    f.session.append('user/message', await f.admit('changed-video', '2×15的吧'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.failures).toEqual([])
    expect(f.selections.at(-1)).toEqual({ model: 'video-b', seconds: 15, resolution: '720P', ratio: '16:9' })
  })

  it.each(['改成一张吧', '那就1张的吧', '只要一张图片'])('honors a reduced image quantity: %s', async (reply) => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k', count: 3 } }, null)
    f.session.append('user/message', await f.admit('first-image', '生成三张日落图片'), { surfaceOp: 'append' })
    f.session.append('user/message', await f.admit('changed-image', reply), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.failures).toEqual([])
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-a', count: 1, size: '16:9', resolution: '2k' })
  })

  it.each(['none', 'other-modality'] as const)('limits a stale image tool count after a revision with %s preferences', async (mode) => {
    const f = await fixture()
    if (mode === 'other-modality') await f.save(null, { model: 'video-b', parameters: {} })
    f.setCallerFields({ model: 'image-a', count: 3, prompt: '海边日落', reference_images: ['ref.png'] })
    f.session.append('user/message', await f.admit('initial-images', '生成三张日落图片'), { surfaceOp: 'append' })
    f.session.append('user/message', await f.admit('fewer-images', '改成一张吧'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.failures).toEqual([])
    expect(f.selections.at(-1)).toEqual({ model: 'image-a', count: 1, prompt: '海边日落', reference_images: ['ref.png'] })
  })

  it('preserves a smaller batch and leaves auxiliary images outside the revised output quantity', async () => {
    const f = await fixture()
    f.setCallerFields({ model: 'image-a', count: 1 })
    f.session.append('user/message', await f.admit('image-revision', '改成两张吧'), { surfaceOp: 'append' })
    await f.execute('ptc')
    expect(f.selections.at(-1)).toEqual({ model: 'image-a', count: 1 })
    f.setAuxiliary(true)
    f.setCallerFields({ model: 'image-a', asset_id: 'title-card' })
    await f.execute('image')
    expect(f.selections.at(-1)).toEqual({ model: 'image-a', asset_id: 'title-card' })
  })

  it.each(['“改成一张吧”', '不要改成一张', '要不要换成一张？', '改成一张还是两张'])(
    'ignores quoted or inconclusive quantity replies without a catalog read: %s', async (text) => {
      const f = await fixture()
      f.session.append('user/message', await f.admit('no-revision', text), { surfaceOp: 'append' })
      await f.execute('image')
      expect(f.catalogReads()).toBe(0)
      expect(f.selections.at(-1)).toEqual({})
    },
  )

  it('lets current human count, sound, watermark and seed override saved defaults', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k', count: 2, seed: 1 } },
      { model: 'video-b', parameters: { seconds: 10, resolution: '1080P', ratio: '16:9', audio: true, watermark: true, seed: 1 } })
    f.session.append('user/message', await f.admit('image-count', '生成3张图片，随机种子42'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-a', count: 3, seed: 42 })
    f.session.append('user/message', await f.admit('video-flags', '生成视频，不需要声音，不要水印，seed=43'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections.at(-1)).toMatchObject({ model: 'video-b', audio: false, watermark: false, seed: 43 })
  })

  it('preserves legal per-call batches for a larger human total and keeps auxiliary images single', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k', count: 1 } }, null)
    f.setCallerFields({ count: 3 })
    f.session.append('user/message', await f.admit('six-images', '生成6张图片'), { surfaceOp: 'append' })
    await f.execute('image')
    await f.execute('image')
    expect(f.selections.map(value => value.count)).toEqual([3, 3])
    await f.save({ model: 'image-a', parameters: { size: '16:9', resolution: '2k', count: 3 } }, null)
    f.setCallerFields({ plan_id: 'ordinary-image-plan', shot_id: 'shot_1' })
    f.setAuxiliary(false)
    f.session.append('user/message', await f.admit('image-plan', '生成成图'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-a', count: 3 })
    f.setCallerFields({ count: 1, asset_id: 'fox-reference' })
    f.setAuxiliary(true)
    f.session.append('user/message', await f.admit('one-video', '生成1条视频，先画角色参考图'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-a', count: 1 })
    await f.save({ model: 'image-b', parameters: { count: 1 } }, null)
    f.setCallerFields({ count: 1 })
    f.setAuxiliary(false)
    f.session.append('user/message', await f.admit('single-batches', '生成3张图片'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-b', count: 1 })
  })

  it('drops incompatible saved specification dimensions when a human higher tier uniquely determines the legal combination', async () => {
    const f = await fixture()
    await f.save({ model: 'image-a', parameters: { size: '1:1', resolution: '1k' } },
      { model: 'video-b', parameters: { seconds: 5, resolution: '720P', ratio: '16:9' } })
    f.setCallerFields({ size: '1:1', resolution: '1k' })
    f.session.append('user/message', await f.admit('higher-image', '生成2k图片'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-a', size: '16:9', resolution: '2k' })
    f.setCallerFields({ resolution: '720P' })
    f.session.append('user/message', await f.admit('higher-video', '生成1080P视频'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections.at(-1)).toMatchObject({ model: 'video-b', seconds: 10, resolution: '1080P', ratio: '16:9' })
  })

  it('recognizes an unambiguous current directory display name without allowing agent model arguments to replace preferences', async () => {
    const f = await fixture()
    f.setModels(preferenceModels.map(model => model.id === 'image-a' ? { ...model, displayName: '清晰绘图' } : model))
    await f.save({ model: 'image-b', parameters: {} }, null)
    f.session.append('user/message', await f.admit('named', '改用清晰绘图生成图片，16:9，2k'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-a', size: '16:9', resolution: '2k' })
  })

  it('applies an explicit reference workflow and transparent background instead of incompatible saved static defaults', async () => {
    const f = await fixture()
    const live = preferenceModels.map((model) => {
      if (model.id === 'video-b' && 'modes' in model.params) {
        const { specifications: _complete, ...parameters } = model.params
        return { ...model, params: { ...parameters, modes: ['text-to-video', 'image-to-video'] } }
      }
      return model.id === 'image-b' && 'backgrounds' in model.params ? { ...model,
        params: { ...model.params, backgrounds: ['opaque', 'transparent'] } } : model
    })
    f.setModels(live)
    // The production directory validates these declarations before the private-file fixture is captured.
    const initial = await f.store.read(f.scope)
    await f.store.save(f.scope, 'a'.repeat(64), { schema_version: 2, expected_account_owner: 'a'.repeat(64),
      expected_revision: initial.revision, image: { model: 'image-b', parameters: { background: 'opaque' } },
      video: { model: 'video-b', parameters: { mode: 'text-to-video', seconds: 10 } } }, live, async () => {})
    f.setCallerFields({ mode: 'image-to-video', reference_images: ['fixture-reference'] })
    f.session.append('user/message', await f.admit('reference-workflow', '用这张参考图做图生视频'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections.at(-1)).toMatchObject({ model: 'video-b', mode: 'image-to-video' })
    f.setCallerFields({})
    f.session.append('user/message', await f.admit('background', '生成图片，透明背景'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-b', background: 'transparent' })
    f.session.append('user/message', await f.admit('opaque-background', '生成图片，不要透明背景，用白色背景'), { surfaceOp: 'append' })
    await f.execute('image')
    expect(f.selections.at(-1)).toMatchObject({ model: 'image-b', background: 'opaque' })
    f.setCallerFields({ mode: 'text-to-video' })
    f.session.append('user/message', await f.admit('text-workflow', '不要参考图，纯文字生成视频'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections.at(-1)).toMatchObject({ model: 'video-b', mode: 'text-to-video' })
  })

  it('keeps final project duration separate from each planned clip and never overwrites legal mixed clip timing', async () => {
    const f = await fixture()
    await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
    f.setProject({ videoProject: true, plannedDurations: [5, 5] })
    f.setCallerFields({ total_duration_seconds: 10, shot_durations_seconds: [5, 5] })
    f.session.append('user/message', await f.admit('ten-second-project', '用video-b生成720P的10秒视频'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections.at(-1)).toMatchObject({ model: 'video-b', resolution: '720P', total_duration_seconds: 10,
      shot_durations_seconds: [5, 5] })
    expect(f.selections.at(-1)).not.toHaveProperty('seconds')
    const live = preferenceModels.map(model => model.id === 'video-b' && 'specifications' in model.params ? { ...model,
      params: { ...model.params, specifications: [{ resolution: '1080P', seconds: 5, ratio: '16:9' },
        { resolution: '1080P', seconds: 10, ratio: '16:9' }] } } : model)
    f.setModels(live)
    f.setProject({ videoProject: true, plannedDurations: [5, 10] })
    f.setCallerFields({ total_duration_seconds: 15, shot_durations_seconds: [5, 10] })
    f.session.append('user/message', await f.admit('mixed-clip-project', '生成1080P的15秒视频'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections.at(-1)).toMatchObject({ resolution: '1080P', total_duration_seconds: 15, shot_durations_seconds: [5, 10] })
    expect(f.selections.at(-1)).not.toHaveProperty('seconds')
  })

  it('keeps account isolation for the platform-following modality without extra directory reads and tolerates token renewal', async () => {
    const f = await fixture()
    f.setCallerFields({ model: 'image-a' })
    await f.save(null, { model: 'video-b', parameters: { resolution: '1080P', seconds: 10, ratio: '16:9' } })
    const message = await f.admit('other-kind')
    f.session.append('user/message', message, { surfaceOp: 'append' })
    f.setExecutionScope(mediaPreferencesScope('https://example.test/harness', '8'))
    expect((await f.execute('image')).isError).toBe(true)
    expect(f.catalogReads()).toBe(0)
    expect(f.selections).toEqual([])
    f.setExecutionScope(f.scope)
    f.setOwner('c'.repeat(64))
    await f.execute('image')
    expect(f.catalogReads()).toBe(0)
    expect(f.selections).toEqual([{ model: 'image-a' }])
  })

  it('leaves legacy no-preference requests unchanged and writes no required event for ordinary text', async () => {
    const f = await fixture()
    f.setCallerFields({ model: 'MiniMax-H3' })
    f.session.append('user/message', await f.admit('legacy'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections).toEqual([{ model: 'MiniMax-H3' }])
    expect(mediaSelectionState(f.ctx, f.session)?.selections).toEqual({})
    expect(f.catalogReads()).toBe(0)
  })

  it('normalizes only the exact direct-H3 tool alias without a captured preference', async () => {
    const f = await fixture()
    f.inspectLegacy()
    f.setCallerFields({ model: 'mt-MiniMax-H3' })
    f.session.append('user/message', await f.admit('legacy-alias'), { surfaceOp: 'append' })
    await f.execute('video')
    f.setCallerFields({ model: 'ycapi-minimax-h3' })
    f.session.append('user/message', await f.admit('legacy-yc'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections).toEqual([{ model: 'MiniMax-H3' }, { model: 'ycapi-minimax-h3' }])
  })

  it('normalizes legacy tool controls only from the supplied selected model declaration', async () => {
    const f = await fixture()
    f.inspectLegacy()
    f.setCallerFields({ model: 'video-b', resolution: '1080p', seconds: 10 })
    f.session.append('user/message', await f.admit('legacy-spec-spelling'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections).toEqual([{ model: 'video-b', resolution: '1080P', seconds: 10 }])
    expect(canonicalMediaModelId('video', 'mt-MiniMax-H3')).toBe('MiniMax-H3')
    expect(canonicalMediaModelId('video', 'ycapi-minimax-h3')).toBe('ycapi-minimax-h3')
    expect(canonicalMediaModelId('image', 'mt-MiniMax-H3')).toBe('mt-MiniMax-H3')
    expect(canonicalMediaRequestParameters(undefined, { resolution: '1080p' })).toEqual({ resolution: '1080p' })
  })

  it.each(['MiniMax-H3', 'video-b'])('resolves human H3 768k shorthand over the %s preference', async (preferredModel) => {
    const f = await fixture()
    await f.save(null, { model: preferredModel, parameters: {} })
    f.setCallerFields({ model: 'MiniMax-H3', resolution: '768k' })
    f.session.append('user/message', await f.admit('human-h3-shorthand', '用H3生成一条768k视频'), { surfaceOp: 'append' })
    await f.execute('video')
    expect(f.selections.at(-1)).toMatchObject({ model: 'MiniMax-H3', resolution: '768P' })
    const h3 = preferenceModels.find(model => model.id === 'MiniMax-H3')
    if (h3 === undefined) throw new Error('Expected direct H3 fixture')
    expect(canonicalMediaRequestParameters({ ...h3, id: 'ycapi-minimax-h3' }, { resolution: '768K' }))
      .toEqual({ resolution: '768K' })
  })
})


it('freezes complete native parameters for the original human request and refuses a legacy execution', async () => {
  const f = await fixture()
  const model: MediaV2Model = { id: 'native-reference-only', display_name: 'Reference only', kind: 'image', enabled: true, model_version: 'v1',
    parameters_schema: { type: 'object', properties: { voices: { type: 'array', items: { type: 'string' } }, count: { type: 'integer', minimum: 1, maximum: 4 } } },
    asset_fields: [], intents: [{ id: 'reference', label: 'Reference', requires_assets: true }],
    pricing: { display: '', credits_per_yuan: 1000, quote_required: true } }
  const capability = projectNativeMediaDirectory(model)
  if (capability === undefined) throw new Error('Native directory model is missing')
  f.setModels([capability])
  const before = await f.store.read(f.scope)
  const selection: MediaPreferenceSelection = { model: model.id, parameters: {}, native: { schema_version: 1,
    model_version: 'v1', intent: 'reference', parameters: { voices: ['second', 'first'], count: 3 } } }
  await f.store.save(f.scope, 'a'.repeat(64), { schema_version: 2, expected_account_owner: 'a'.repeat(64),
    expected_revision: before.revision, image: selection, video: null }, [capability], async () => {})
  const human = await f.admit('native-original')
  const state = mediaSelectionState(f.ctx, f.session)
  expect(state?.selections['native-original']).toMatchObject({ schema_version: 2, state: 'selected', image: selection })
  f.session.append('user/message', human, { surfaceOp: 'append' })
  const result = await f.execute('image')
  expect(result.isError).toBe(true)
  expect(f.failures.at(-1)?.code).toBe('NATIVE_MEDIA_REQUIRED')
  expect(f.selections).toEqual([])
  expect(f.choices.at(-1)?.native).toEqual(selection.native)
  const stored = await f.store.read(f.scope)
  await f.store.save(f.scope, 'a'.repeat(64), { schema_version: 2, expected_account_owner: 'a'.repeat(64),
    expected_revision: stored.revision, image: null, video: null }, [capability], async () => {})
  expect(mediaSelectionState(f.ctx, f.session)?.selections['native-original'])
    .toMatchObject({ schema_version: 2, image: selection })
})
