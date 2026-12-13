/**
 * Session Controller model selection behavior: logged-selection restoration
 * without stale catalog injection, unavailable-model refusals, and the prompt-assembly
 * boundary for a running selection change.
 */
import { AgentModel, modelSelectionProjectionDefinition } from '@deepseek-ai/dsh-agent'
import { createInboxStub, createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'

import { describe, expect, it, vi, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AttachmentStore from '@deepseek-ai/dsh-attachment'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime, { createAssistantMessage, LlmAdapter, LlmError, ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions, LlmCallConfigAdapterDefaults, LlmModelInfo,
  LlmModelReasoningInfo, LlmProviderInfo, LlmResolvedModelInfo, LlmTextCapabilities, StreamChunk,
  UserMessage,
} from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { FileUploadReceiptId } from '@deepseek-ai/dsh-client-file-upload/types'
import type { SessionPromptRequest, SessionRequestId } from '../src/types.ts'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { buildModelCatalog } from '../src/catalog.ts'
import { createSessionTestRemote } from './test-remote.ts'

function request<P>(payload: P): P {
  return payload
}

let nextRequestId = 1
function promptRequest(
  payload: Omit<SessionPromptRequest, 'requestId'>,
): SessionPromptRequest {
  return {
    ...payload,
    requestId: `models-${String(nextRequestId++)}` as SessionRequestId,
  }
}

class CatalogAdapter extends LlmAdapter {
  constructor(
    private readonly name: string,
    private readonly models: readonly LlmModelInfo[] | Error,
    private readonly reasoning?: LlmModelReasoningInfo,
    private readonly exactError?: Error,
  ) {
    super()
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.name }
  }

  override listModels(): Promise<readonly LlmModelInfo[]> {
    return this.models instanceof Error
      ? Promise.reject(this.models)
      : Promise.resolve(this.models)
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    if (this.exactError !== undefined) return Promise.reject(this.exactError)
    return Promise.resolve({
      provider,
      id: model,
      name: model,
      ...this.reasoning === undefined ? {} : { reasoning: this.reasoning },
    })
  }

  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    // Catalog tests never enter provider streaming.
  }
}

const REASONING: LlmModelReasoningInfo = {
  efforts: [
    { id: brandString<ReasoningEffortId>('off'), name: 'Off' },
    { id: brandString<ReasoningEffortId>('high'), name: 'High' },
    { id: brandString<ReasoningEffortId>('max'), name: 'Max' },
  ],
  defaultEffort: brandString<ReasoningEffortId>('high'),
}

async function harness(logged?: {
  provider: string
  model: string
  reasoningEffort?: ReasoningEffortId
  adapterDefaults?: LlmCallConfigAdapterDefaults
}, ctx = new Context()): Promise<{
  ctx: Context
  agent: Agent
  sessionId: SessionId
}> {
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(AgentRegistry)
  ctx.llm.registerAdapter(['deepseek-official'], new CatalogAdapter('DeepSeek', [
    { provider: 'deepseek-official', id: 'deepseek-chat', name: 'DeepSeek Chat' },
    { provider: 'deepseek-official', id: 'deepseek-reasoner', name: 'DeepSeek Reasoner', description: 'Reasoning model' },
  ], REASONING))
  ctx.llm.registerAdapter(['broken'], new CatalogAdapter('Broken Provider', new Error('catalog offline')))
  ctx.llm.registerAdapter(['metadata-broken'], new CatalogAdapter('Metadata Broken', [
    { provider: 'metadata-broken', id: 'listed', name: 'Listed' },
  ], undefined, new Error('reasoning metadata offline')))
  ctx.llm.registerAdapter(['remote-rejected'], new CatalogAdapter(
    'Remote Rejected',
    [],
    undefined,
    new RemoteError('gateway/internal', 'fixture rejected the selection', {}),
  ))
  ctx.llm.registerAdapter(['empty'], new CatalogAdapter('Empty Provider', []))
  ctx.llm.registerAdapter(['duplicate'], new CatalogAdapter('Duplicate Provider', [
    { provider: 'duplicate', id: 'same', name: 'Same' },
    { provider: 'duplicate', id: 'same', name: 'Same Again' },
  ]))
  const session = await createLiveSession(ctx, { id: brandString<SessionId>('model-list-request-session') })
  if (logged !== undefined) {
    const { adapterDefaults, ...config } = logged
    session.append('request/header', {
      header: { config, ...adapterDefaults === undefined ? {} : { adapterDefaults } },
      reason: 'initial',
    })
  }
  const projection = await ctx.sessionProjections.register(modelSelectionProjectionDefinition)
  const options = {
    get provider() { return ctx.agentDefaultModel.currentSelection().provider },
    get model() { return ctx.agentDefaultModel.currentSelection().model },
    get reasoningEffort() { return ctx.agentDefaultModel.currentSelection().reasoningEffort },
  }
  const agent = {
    id: session.id,
    options,
    model: new AgentModel(() => projection.stateOf(session), session, options),
    session,
    status: 'running',
    ctx,
    inbox: createInboxStub(),
    whenIdle: vi.fn(() => Promise.resolve()),
    runMaintenance: async () => { throw new Error('unexpected maintenance') },
    send: vi.fn(),
    inject: vi.fn(),
    cancel: vi.fn(),
    followup: vi.fn(),
    steer: vi.fn(),
  } satisfies Agent
  await ctx.agents.register(agent)
  return { ctx, agent, sessionId: session.id }
}

function expectValue<T>(result: { ok: true; value: T } | { ok: false }): T {
  if (!result.ok) throw new Error('expected successful response')
  return result.value
}

function registerTextOnly(ctx: Context): void {
  ctx.llm.registerAdapter(['text-only'], new class extends CatalogAdapter {
    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'] })
    }
  }('Text Only', [{ provider: 'text-only', id: 'plain', name: 'Plain' }]))
}

/** Resolve the Client-visible next selection from durable state and the Host default. */
function currentSelection(ctx: Context, sessionId: SessionId) {
  const session = ctx.sessions.get(sessionId)
  if (session === undefined) throw new Error('expected a live test Session')
  return ctx.sessionProjections.getProjections(session).values.modelSelection?.next
    ?? ctx.agentDefaultModel.currentSelection()
}

describe('Web session model selection', () => {
  it('composes display-only waterfall metadata without changing available models or retaining mutable entries', async () => {
    const { ctx } = await harness()
    try {
      const upstream = { description: 'Inherited', badge: 'Original' }
      const earlier = vi.fn((_provider: string, _model: string, next: () => unknown) => {
        next()
        return upstream
      })
      const scoped = await ctx.plugin((scope) => {
        scope.on('api-session/model-presentation', (provider, model, next) => {
          const inherited = next()
          return provider === 'deepseek-official' && model === 'deepseek-chat'
            ? { ...inherited, description: '', badge: '<b>Literal</b>' } : inherited
        })
      })
      ctx.on('api-session/model-presentation', earlier)
      const defaultSelection = { provider: 'deepseek-official', model: 'deepseek-chat' }
      const catalog = await buildModelCatalog(ctx, defaultSelection)
      const models = catalog.groups.find(group => group.id === 'deepseek-official')!.models
      expect(models.map(model => [model.id, model.name])).toEqual([
        ['deepseek-chat', 'DeepSeek Chat'], ['deepseek-reasoner', 'DeepSeek Reasoner'],
      ])
      expect(models[0]?.presentation).toEqual({ description: '', badge: '<b>Literal</b>' })
      expect(models[0]?.reasoning?.defaultEffort).toBe('high')
      expect(models[1]?.presentation).toEqual({ description: 'Inherited', badge: 'Original' })
      upstream.badge = 'Mutated later'
      expect(models[1]?.presentation?.badge).toBe('Original')
      expect(earlier).toHaveBeenCalled()
      await scoped.dispose()
      expect((await buildModelCatalog(ctx, defaultSelection)).groups.find(group => group.id === 'deepseek-official')?.models[0]?.presentation)
        .toEqual({ description: 'Inherited', badge: 'Mutated later' })
    } finally { await ctx.fiber.dispose() }
  })

  it('validates an ordered image batch before persisting any member', async () => {
    const { ctx, agent, sessionId } = await harness()
    const validateImage = vi.fn((_input: { data: Uint8Array }) => Promise.resolve())
    const saveImage = vi.fn((input: { data: Uint8Array; mediaType: 'image/png'; name?: string }) => Promise.resolve({
      attachmentId: `att-${String(input.data[0])}`,
      mediaType: input.mediaType,
      bytes: input.data.byteLength,
      width: 1,
      height: 1,
      ...input.name === undefined ? {} : { name: input.name },
    }))
    const attachments = {
      imageLimits: {
        maxImageBytes: 4,
        maxImagesPerMessage: 2,
        maxMessageImageBytes: 4,
        maxImagePixels: 4,
        maxImageDimension: 2000,
        mediaTypes: ['image/png'],
      },
      validateImage,
      saveImage,
    }
    ctx.provide('attachments', Object.setPrototypeOf(attachments, AttachmentStore.prototype) as never)
    const followup = vi.fn()
    Object.assign(agent, { followup })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })

    const result = await remote.prompt(promptRequest({
      sessionId,
      mode: 'queue' as const,
      content: [
        { type: 'image' as const, mediaType: 'image/png' as const, data: 'AQ==', name: 'first.png' },
        { type: 'text' as const, text: 'compare' },
        { type: 'image' as const, mediaType: 'image/png' as const, data: 'Ag==' },
      ],
    }))
    expect(result.ok).toBe(true)
    expect(validateImage.mock.calls.map(([input]) => [...input.data])).toEqual([[1], [2]])
    expect(saveImage.mock.calls.map(([input]) => [...input.data])).toEqual([[1], [2]])
    expect((followup.mock.calls[0]?.[0] as UserMessage).content).toEqual([
      {
        type: 'image',
        attachment: {
          attachmentId: 'att-1', mediaType: 'image/png', bytes: 1, width: 1, height: 1, name: 'first.png',
        },
      },
      { type: 'text', text: 'compare' },
      { type: 'image', attachment: { attachmentId: 'att-2', mediaType: 'image/png', bytes: 1, width: 1, height: 1 } },
    ])

    const denied = await remote.prompt(promptRequest({
      sessionId,
      mode: 'queue' as const,
      content: Array.from({ length: 3 }, () => ({
        type: 'image' as const, mediaType: 'image/png' as const, data: 'AQ==',
      })),
    }))
    expect(denied).toMatchObject({
      ok: false,
      error: { code: 'session/attachment-invalid', details: { reason: 'TOO_MANY_IMAGES' } },
    })
    expect(saveImage).toHaveBeenCalledTimes(2)
    await ctx.fiber.dispose()
  })

  it('delivers an admitted image batch through steer with the same ordered content as queue', async () => {
    const { ctx, agent, sessionId } = await harness()
    const attachments = {
      imageLimits: {
        maxImageBytes: 4,
        maxImagesPerMessage: 2,
        maxMessageImageBytes: 4,
        maxImagePixels: 4,
        maxImageDimension: 2000,
        mediaTypes: ['image/png'],
      },
      validateImage: vi.fn(() => Promise.resolve()),
      saveImage: vi.fn((input: { data: Uint8Array; mediaType: 'image/png'; name?: string }) => Promise.resolve({
        attachmentId: `att-${String(input.data[0])}`,
        mediaType: input.mediaType,
        bytes: input.data.byteLength,
        width: 1,
        height: 1,
        ...input.name === undefined ? {} : { name: input.name },
      })),
    }
    ctx.provide('attachments', Object.setPrototypeOf(attachments, AttachmentStore.prototype) as never)
    const steer = vi.fn()
    const followup = vi.fn()
    Object.assign(agent, { steer, followup })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })

    const result = await remote.prompt(promptRequest({
      sessionId,
      mode: 'steer' as const,
      content: [
        { type: 'text' as const, text: 'look at this' },
        { type: 'image' as const, mediaType: 'image/png' as const, data: 'AQ==', name: 'mid-turn.png' },
      ],
    }))
    expect(result.ok).toBe(true)
    expect((steer.mock.calls[0]?.[0] as UserMessage).content).toEqual([
      { type: 'text', text: 'look at this' },
      {
        type: 'image',
        attachment: {
          attachmentId: 'att-1', mediaType: 'image/png', bytes: 1, width: 1, height: 1, name: 'mid-turn.png',
        },
      },
    ])
    await ctx.fiber.dispose()
  })

  it('allows a text-only selection while durable or pending images remain available for later models', async () => {
    const { ctx, agent, sessionId } = await harness()
    registerTextOnly(ctx)
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })
    const image = {
      type: 'image' as const,
      attachment: { attachmentId: 'att-history', mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1 },
    }
    const imageEvent = agent.session.append('user/message', {
      id: 'image-message', role: 'user', source: { kind: 'user' }, content: [image],
    } as never, { surfaceOp: 'append' })
    expect(expectValue(await remote.selectModel(request({
      sessionId, provider: 'text-only', model: 'plain',
    }))).selected).toEqual({ provider: 'text-only', model: 'plain' })

    agent.session.append('user/message', {
      id: 'summary', role: 'user', source: { kind: 'compact-checkpoint', compactionId: 'model-selection-compaction' },
      content: [{ type: 'text', text: 'image summarized' }],
    } as never, {
      surfaceOp: { op: 'replace', startSeq: imageEvent.seq, endSeq: imageEvent.seq },
      sourceEventSeqs: [imageEvent.seq],
    })
    ;(agent.inbox.nextTurn as UserMessage[]).push({
      id: 'pending-image', role: 'user', source: { kind: 'user' }, content: [image],
    } as never)
    expect(expectValue(await remote.selectModel(request({
      sessionId, provider: 'text-only', model: 'plain',
    }))).selected).toEqual({ provider: 'text-only', model: 'plain' })
    await ctx.fiber.dispose()
  })

  it('restores an unlisted logged selection without adding it to the catalog', async () => {
    const { ctx, sessionId } = await harness({
      provider: 'deepseek-official',
      model: 'private-preview',
      reasoningEffort: brandString<ReasoningEffortId>('max'),
    })
    await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp' })

    expect(currentSelection(ctx, sessionId)).toEqual({
      provider: 'deepseek-official',
      model: 'private-preview',
      reasoningEffort: 'max',
    })
    expect(await ctx.llm.isModelInCatalog('deepseek-official', 'private-preview')).toBe(false)
    await ctx.fiber.dispose()
  })

  it('rejects unlisted models and records validated selections for the next step', async () => {
    const { ctx, agent, sessionId } = await harness()
    const remote = await createSessionTestRemote(ctx, { defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp' })

    expect(currentSelection(ctx, sessionId))
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })

    const selected = expectValue(await remote.selectModel(request({
      sessionId,
      provider: 'deepseek-official',
      model: 'deepseek-reasoner',
      reasoningEffort: 'max',
    })))
    expect(selected.selected).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-reasoner',
      reasoningEffort: 'max',
    })
    expect(agent.model.current()).toEqual(selected.selected)
    expect(agent.session.snapshotEvents().at(-1)).toMatchObject({
      type: 'model/selection', data: selected.selected,
    })

    const unsupported = await remote.selectModel(request({
      sessionId,
      provider: 'deepseek-official',
      model: 'deepseek-reasoner',
      reasoningEffort: 'medium',
    }))
    expect(unsupported).toMatchObject({
      ok: false,
      error: {
        code: 'session/model-unavailable',
        message: 'provider "deepseek-official" model "deepseek-reasoner" does not support reasoning effort "medium"',
      },
    })

    const rejected = await remote.selectModel(request({
      sessionId,
      provider: 'missing',
      model: 'model',
    }))
    expect(rejected).toMatchObject({
      ok: false,
      error: {
        code: 'session/model-unavailable',
        message: 'Select an available model before sending a message.',
        details: { provider: 'missing', model: 'model' },
      },
    })
    expect(await remote.selectModel(request({
      sessionId,
      provider: 'remote-rejected',
      model: 'model',
    }))).toMatchObject({
      ok: false,
      error: {
        code: 'session/model-unavailable',
        message: 'Select an available model before sending a message.',
        details: { provider: 'remote-rejected', model: 'model' },
      },
    })
    expect(currentSelection(ctx, sessionId))
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max' })
    await ctx.fiber.dispose()
  })

  it('follows default changes until an explicit selection through the Web create entrypoint', async () => {
    const { ctx, agent: template } = await harness()
    onTestFinished(() => ctx.fiber.dispose())
    let stored = { provider: 'deepseek-official', model: 'deepseek-chat' }
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => stored,
      saveDefaultModelSelection: (selection) => { stored = selection },
      cwd: '/tmp',
    })
    ctx.agents.setFactory({
      async createAgent(ownerCtx, options) {
        const session = await createLiveSession(ctx, { id: options.sessionId })
        const agentOptions = options.agentOptions ?? {}
        const projection = await ownerCtx.sessionProjections.register(modelSelectionProjectionDefinition)
        const model = new AgentModel(() => projection.stateOf(session), session, agentOptions)
        const agent: Agent = { ...template, id: session.id, session, ctx: ownerCtx, options: agentOptions, model }
        await options.setup?.(ownerCtx, agent)
        await ctx.agents.register(agent)
        return { agent, dispose: () => Promise.resolve() }
      },
      resume: () => Promise.reject(new Error('unexpected resume')),
      createFromData: () => Promise.reject(new Error('unexpected createFromData')),
    })
    const first = expectValue(await remote.create({ cwd: '/tmp' }))
    const second = expectValue(await remote.create({ cwd: '/tmp' }))
    const agent = ctx.agents.get(first.sessionId)!
    expect(agent.model.current()).toEqual(stored)
    stored = { provider: 'deepseek-official', model: 'deepseek-reasoner' }
    expect(agent.model.current()).toEqual(stored)
    const selection = { ...stored, reasoningEffort: brandString<ReasoningEffortId>('high') }
    // The explicit selection is identical to the live fallback, including effort.
    stored = selection
    expectValue(await remote.selectModel({ sessionId: first.sessionId, ...selection }))
    expect(agent.session.snapshotEvents().filter(event => event.type === 'model/selection'))
      .toMatchObject([{ data: selection }])
    expectValue(await remote.selectModel({ sessionId: second.sessionId, provider: 'deepseek-official', model: 'deepseek-chat' }))
    expect(agent.model.current()).toEqual(selection)
    expect(currentSelection(ctx, first.sessionId)).toEqual(selection)
  })

  it('keeps a session on its logged selection when the Agent default differs', async () => {
    const { ctx, sessionId } = await harness({
      provider: 'deepseek-official',
      model: 'deepseek-chat',
    })
    let stored = { provider: 'deepseek-official', model: 'deepseek-chat' }
    await createSessionTestRemote(ctx, {
      defaultModelSelection: () => stored,
      cwd: '/tmp',
    })

    stored = { provider: 'duplicate', model: 'same' }
    expect(currentSelection(ctx, sessionId))
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    await ctx.fiber.dispose()
  })

  it('does not reinterpret an adapter-owned reasoning default as an explicit Web selection', async () => {
    const { ctx, agent } = await harness({
      provider: 'deepseek-official',
      model: 'deepseek-chat',
      reasoningEffort: brandString<ReasoningEffortId>('high'),
      adapterDefaults: { reasoningEffort: true },
    })
    await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'duplicate', model: 'same' }),
      cwd: '/tmp',
    })

    expect(agent.model.current())
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    await ctx.fiber.dispose()
  })

  it('accepts consecutive model switches while default persistence is blocked', async () => {
    const { ctx, sessionId } = await harness()
    const release = Promise.withResolvers<undefined>()
    const saves: Promise<void>[] = []
    const operations: Promise<unknown>[] = []
    onTestFinished(async () => {
      release.resolve(undefined)
      await Promise.allSettled([...operations, ...saves])
      await ctx.fiber.dispose()
    })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      saveDefaultModelSelection: () => {
        saves.push(release.promise)
        return release.promise
      },
      cwd: '/tmp',
    })

    for (const model of ['deepseek-reasoner', 'deepseek-chat']) {
      let returned = false
      const operation = remote.selectModel({ sessionId, provider: 'deepseek-official', model })
        .then((result) => { expectValue(result); returned = true })
      operations.push(operation)
      await expect.poll(() => returned).toBe(true)
      expect(currentSelection(ctx, sessionId)).toMatchObject({ provider: 'deepseek-official', model })
    }
    expect(saves).toHaveLength(2)
  })

  it('saves an accepted selection as the default and survives a storage failure', async () => {
    const { ctx, sessionId } = await harness()
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    onTestFinished(() => { warn.mockRestore() })
    const saved: unknown[] = []
    let reject = false
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      saveDefaultModelSelection: (selection) => {
        saved.push(selection)
        return reject ? Promise.reject(new Error('read-only document')) : Promise.resolve()
      },
      cwd: '/tmp',
    })

    expectValue(await remote.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max',
    })))
    expect(saved).toEqual([
      { provider: 'deepseek-official', model: 'deepseek-reasoner', reasoningEffort: 'max' },
    ])

    // A refused selection never becomes anyone's default.
    await remote.selectModel(request({ sessionId, provider: 'missing', model: 'model' }))
    expect(saved).toHaveLength(1)

    // Storage failing is not the selection failing: the switch already applies
    // to this session, so the call still succeeds.
    reject = true
    const stillAccepted = expectValue(await remote.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'deepseek-chat',
    })))
    expect(stillAccepted.selected).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expect(currentSelection(ctx, sessionId))
      .toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expect(saved[1]).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    await expect.poll(() => warn.mock.calls).toContainEqual([
      'session-controller: model selection changed for the Session but the default was not saved: Error: read-only document',
    ])
    await ctx.fiber.dispose()
  })

  it('admits saved selections without querying the advisory model catalog', async () => {
    const { ctx, sessionId, agent } = await harness()
    const followup = vi.fn()
    Object.assign(agent, { followup })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp',
    })
    const list = vi.spyOn(ctx.llm, 'listModels')
    list.mockRejectedValueOnce(new Error('credential storage offline'))
    try {
      expect(await remote.prompt(promptRequest({
        sessionId, mode: 'queue', content: [{ type: 'text', text: 'hello' }],
      }))).toMatchObject({ ok: true, value: { accepted: true } })
      expect(list).not.toHaveBeenCalled()
      expect(followup).toHaveBeenCalledOnce()
    } finally {
      list.mockRestore()
      await ctx.fiber.dispose()
    }
  })

  it('leaves uncatalogued adapters usable by core callers but unavailable to GUI selection', async () => {
    const { ctx, sessionId } = await harness()
    ctx.llm.registerAdapter(['uncatalogued'], new class extends LlmAdapter {
      override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {}
    }())
    try {
      await expect(ctx.llm.resolveModelInfo('uncatalogued', 'custom-model')).resolves.toMatchObject({ id: 'custom-model' })
      const remote = await createSessionTestRemote(ctx, {
        defaultModelSelection: () => ({ provider: 'uncatalogued', model: 'custom-model' }), cwd: '/tmp',
      })
      expect(await remote.selectModel({ sessionId, provider: 'uncatalogued', model: 'custom-model' }))
        .toMatchObject({ ok: false, error: { code: 'session/model-unavailable' } })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('admits an unavailable saved route for execution without rewriting the selection', async () => {
    const { ctx, sessionId, agent } = await harness()
    const followup = vi.fn()
    Object.assign(agent, { followup })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deleted-gateway', model: 'deleted-model' }),
      cwd: '/tmp',
    })

    const admitted = await remote.prompt(promptRequest({
      sessionId, mode: 'queue' as const, content: [{ type: 'text' as const, text: 'hi' }],
    }))
    expect(admitted).toMatchObject({ ok: true, value: { accepted: true } })
    expect(followup).toHaveBeenCalledOnce()
    const saved = currentSelection(ctx, sessionId)
    expect(await ctx.llm.isModelInCatalog(saved.provider, saved.model)).toBe(false)

    expect(await remote.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'unlisted-but-served',
    }))).toMatchObject({ ok: false, error: { code: 'session/model-unavailable' } })
    expect(currentSelection(ctx, sessionId)).toEqual({ provider: 'deleted-gateway', model: 'deleted-model' })
    await ctx.fiber.dispose()
  })

  it('admits a resolvable unlisted custom model without changing its saved selection', async () => {
    const { ctx, sessionId, agent } = await harness({ provider: 'deepseek-official', model: 'removed-model' })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp',
    })
    const events = [...agent.session.snapshotEvents()]
    const followup = vi.fn()
    Object.assign(agent, { followup })
    expect(await remote.prompt(promptRequest({ sessionId, mode: 'queue', content: [{ type: 'text', text: 'hi' }] })))
      .toMatchObject({ ok: true, value: { accepted: true } })
    expect(followup).toHaveBeenCalledOnce()
    expect(agent.session.snapshotEvents()).toEqual(events)
    expect(currentSelection(ctx, sessionId)).toMatchObject({ provider: 'deepseek-official', model: 'removed-model' })
    await ctx.fiber.dispose()
  })

  it('recovers a deleted exact model while retaining independent attachment validation before enqueue', async () => {
    const { ctx, sessionId, agent } = await harness()
    let removed = false
    ctx.llm.registerAdapter(['changing'], new class extends CatalogAdapter {
      override listModels(): Promise<readonly LlmModelInfo[]> {
        return Promise.resolve((removed ? ['retained'] : ['removed', 'retained']).map(id => ({ provider: 'changing', id, name: id })))
      }
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        if (removed && model === 'removed') return Promise.reject(new LlmError('private removed-model diagnostic', 'UNKNOWN_MODEL'))
        return super.resolveModel(provider, model)
      }
    }('Changing', []))
    const followup = vi.fn()
    Object.assign(agent, { followup })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp',
    })
    try {
      expectValue(await remote.selectModel({ sessionId, provider: 'changing', model: 'removed' }))
      removed = true
      const before = agent.session.snapshotEvents()
      const content: SessionPromptRequest['content'] = [
        { type: 'text', text: 'keep the draft and attachments' },
        { type: 'image', mediaType: 'image/png', data: 'AQ==' },
        { type: 'file', receiptId: 'not-admitted-file' as FileUploadReceiptId },
      ]
      expect(await remote.prompt(promptRequest({ sessionId, mode: 'queue', content }))).toMatchObject({
        ok: false, error: { code: 'session/attachment-invalid', details: { reason: 'FILE_NOT_STAGED' } },
      })
      expect(followup).not.toHaveBeenCalled()
      expect(agent.session.snapshotEvents().slice(before.length)).toMatchObject([
        { type: 'model/selection', data: { provider: 'deepseek-official', model: 'deepseek-chat' } },
      ])
      expect(currentSelection(ctx, sessionId)).toMatchObject({ provider: 'deepseek-official', model: 'deepseek-chat' })
      expect(followup).not.toHaveBeenCalled()
      expectValue(await remote.prompt(promptRequest({ sessionId, mode: 'queue', content: [{ type: 'text', text: 'explicit retry' }] })))
      expect(followup).toHaveBeenCalledOnce()
    } finally { await ctx.fiber.dispose() }
  })

  it.each([
    new Error('catalog temporarily offline'),
    new LlmError('credential temporarily absent', 'MISSING_CREDENTIAL'),
    Object.assign(new Error('not a typed LlmError'), { code: 'UNKNOWN_MODEL' }),
  ])('keeps other resolution failures distinct from confirmed unknown models: %s', async (failure) => {
    const { ctx, sessionId, agent } = await harness({ provider: 'temporarily-broken', model: 'custom' })
    ctx.llm.registerAdapter(['temporarily-broken'], new CatalogAdapter('Temporary', [], undefined, failure))
    const followup = vi.fn()
    Object.assign(agent, { followup })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }), cwd: '/tmp',
    })
    try {
      expect(await remote.prompt(promptRequest({ sessionId, mode: 'queue', content: [{ type: 'text', text: 'keep me' }] })))
        .toMatchObject({ ok: false, error: { code: 'session/agent-busy' } })
      expect(followup).not.toHaveBeenCalled()
      expect(currentSelection(ctx, sessionId)).toMatchObject({ provider: 'temporarily-broken', model: 'custom' })
    } finally { await ctx.fiber.dispose() }
  })

  it('admits Markdown blockquote text without source metadata', async () => {
    const { ctx, agent, sessionId } = await harness()
    const followup = vi.fn()
    Object.assign(agent, { followup })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })
    expectValue(await remote.prompt(promptRequest({
      sessionId,
      mode: 'queue',
      content: [
        { type: 'text', text: 'Question:\n\n' },
        { type: 'text', text: '> quoted source' },
      ],
    })))
    const message = followup.mock.calls[0]?.[0] as UserMessage
    expect(message.content).toEqual([
      { type: 'text', text: 'Question:\n\n' },
      { type: 'text', text: '> quoted source' },
    ])
    expect(message.source.kind).toBe('user')
    expect(message.source).not.toHaveProperty('quotes')

    await ctx.fiber.dispose()
  })

  it('serves a session and its catalog when the stored default names a route that is gone', async () => {
    const { ctx, sessionId } = await harness()
    await createSessionTestRemote(ctx, {
      // What a Models-page removal leaves behind: the settings document still
      // names the route the user last picked, and nothing serves it.
      defaultModelSelection: () => ({ provider: 'deleted-gateway', model: 'deleted-model' }),
      cwd: '/tmp',
    })

    // Passed through rather than repaired: matching no catalog entry is precisely
    // what makes the composer seat prompt for a selection instead of naming a
    // model the deployment cannot reach.
    expect(currentSelection(ctx, sessionId)).toEqual({ provider: 'deleted-gateway', model: 'deleted-model' })
    expect(await ctx.llm.isModelInCatalog('deleted-gateway', 'deleted-model')).toBe(false)
    await ctx.fiber.dispose()
  })

  it('maps image admission failures and accepts image-capable selections', async () => {
    const { ctx, agent, sessionId } = await harness()
    registerTextOnly(ctx)
    ctx.llm.registerAdapter(['image-capable'], new class extends CatalogAdapter {
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({
          provider, id: model, name: model, inputModalities: ['text', 'image'],
        })
      }
    }('Image Capable', [{ provider: 'image-capable', id: 'vision', name: 'Vision' }]))
    ctx.llm.registerAdapter(['string-error'], new class extends CatalogAdapter {
      override resolveModel(): Promise<LlmResolvedModelInfo> {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- non-Error provider normalization is the scenario.
        return Promise.reject('string selection failure')
      }
    }('String Error', [{ provider: 'string-error', id: 'plain', name: 'Plain' }]))
    let saveMode: 'success' | 'error' | 'remote' = 'success'
    const savedRef = {
      attachmentId: 'saved-image', mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1,
    }
    ctx.provide('attachments', Object.setPrototypeOf({
      saveImages: () => {
        if (saveMode === 'error') return Promise.reject(new Error('image store offline'))
        if (saveMode === 'remote') {
          return Promise.reject(new RemoteError('gateway/internal', 'fixture rejected', {}))
        }
        return Promise.resolve([savedRef])
      },
    }, AttachmentStore.prototype) as never)
    const followup = vi.fn()
    Object.assign(agent, { followup })
    const remote = await createSessionTestRemote(ctx, {
      defaultModelSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-chat' }),
      cwd: '/tmp',
    })
    const image = { type: 'image' as const, mediaType: 'image/png' as const, data: 'AQ==' }

    expectValue(await remote.selectModel(request({
      sessionId, provider: 'text-only', model: 'plain',
    })))
    expect(await remote.prompt(promptRequest({
      sessionId, mode: 'queue', content: [image],
    }))).toMatchObject({
      ok: false,
      error: { code: 'session/attachment-invalid', details: { reason: 'MODEL_DOES_NOT_SUPPORT_IMAGES' } },
    })

    expectValue(await remote.selectModel(request({
      sessionId, provider: 'image-capable', model: 'vision',
    })))
    expect(await remote.prompt(promptRequest({
      sessionId, mode: 'queue', content: [{ ...image, data: '' }],
    }))).toMatchObject({
      ok: false,
      error: { code: 'session/attachment-invalid', details: { reason: 'INVALID_IMAGE_BASE64' } },
    })

    saveMode = 'error'
    expect(await remote.prompt(promptRequest({
      sessionId, mode: 'queue', content: [image],
    }))).toMatchObject({ ok: false, error: { code: 'session/agent-busy' } })
    saveMode = 'remote'
    expect(await remote.prompt(promptRequest({
      sessionId, mode: 'queue', content: [image],
    }))).toMatchObject({ ok: false, error: { code: 'gateway/internal', message: 'fixture rejected' } })
    saveMode = 'success'
    expectValue(await remote.prompt(promptRequest({ sessionId, mode: 'queue', content: [image] })))
    expect(followup).toHaveBeenCalledOnce()

    ;(agent.inbox.nextTurn as UserMessage[]).push({
      id: 'pending-image', role: 'user', source: { kind: 'user' },
      content: [{ type: 'image', attachment: savedRef }],
    } as never)
    expectValue(await remote.selectModel(request({
      sessionId, provider: 'deepseek-official', model: 'deepseek-chat',
    })))
    expectValue(await remote.selectModel(request({
      sessionId, provider: 'image-capable', model: 'vision',
    })))
    expect(await remote.selectModel(request({
      sessionId, provider: 'metadata-broken', model: 'listed',
    }))).toMatchObject({
      ok: false, error: { code: 'session/model-unavailable', message: 'reasoning metadata offline' },
    })
    expect(await remote.selectModel(request({
      sessionId, provider: 'string-error', model: 'plain',
    }))).toMatchObject({
      ok: false,
      error: { code: 'session/model-unavailable', message: 'string selection failure' },
    })
    await ctx.fiber.dispose()
  })
})

it.each([new Error('catalog disconnected'), 'catalog disconnected'])('reports catalog rejection as an unavailable selection: %s', async (failure) => {
  const { ctx } = await harness()
  const { modelAvailable } = await import('../src/catalog.ts')
  const read = vi.spyOn(ctx.llm, 'listModels').mockRejectedValueOnce(failure)
  try {
    await expect(modelAvailable(ctx, { provider: 'deepseek-official', model: 'deepseek-chat' }))
      .rejects.toMatchObject({ code: 'session/model-unavailable', message: 'catalog disconnected' })
  } finally { read.mockRestore(); await ctx.fiber.dispose() }
})


describe('declared model execution capability admission', () => {
  const capabilities = { tools: false, vision: false, reasoning: false, stream: true, maxInputTokens: 32768 }
  async function plainHarness() {
    const f = await harness()
    f.ctx.llm.registerAdapter(['plain'], new class extends CatalogAdapter {
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({ provider, id: model, name: model, inputModalities: ['text'], textCapabilities: capabilities,
          reasoning: REASONING })
      }
    }('Plain', [{ provider: 'plain', id: 'plain-model', name: 'Plain Model' }]))
    const followup = vi.fn()
    Object.assign(f.agent, { followup })
    const remote = await createSessionTestRemote(f.ctx, {
      defaultModelSelection: () => ({ provider: 'plain', model: 'plain-model' }), cwd: '/tmp',
    })
    return { ...f, followup, remote }
  }

  it('publishes live capabilities independently of presentation and admits a new plain text prompt', async () => {
    const f = await plainHarness()
    try {
      const catalog = await buildModelCatalog(f.ctx)
      expect(catalog.groups.find(group => group.id === 'plain')?.models[0])
        .toMatchObject({ inputModalities: ['text'], textCapabilities: capabilities })
      expect(catalog.groups.find(group => group.id === 'plain')?.models[0]?.reasoning).toBeUndefined()
      expect(await f.remote.prompt(promptRequest({ sessionId: f.sessionId, mode: 'queue',
        content: [{ type: 'text', text: '给我讲讲视频创作的方法' }] })))
        .toMatchObject({ ok: true, value: { accepted: true } })
      expect(f.followup).toHaveBeenCalledOnce()
    } finally { await f.ctx.fiber.dispose() }
  })

  it('refuses complete prior tool history before enqueue while preserving its recorded data', async () => {
    const f = await plainHarness()
    try {
      f.agent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
        source: { provider: 'legacy-fixture', model: 'tool-capable' },
        content: [{ type: 'tool-call', id: ToolCallId('old-call'), name: 'read', arguments: '{}' }],
      }) }, { surfaceOp: 'append' })
      const before = f.agent.session.snapshotEvents()
      const result = await f.remote.prompt(promptRequest({ sessionId: f.sessionId, mode: 'queue', content: [{ type: 'text', text: '新的纯文本草稿' }] }))
      expect(result).toMatchObject({ ok: false, error: { code: 'session/model-capability-invalid',
        details: { reason: 'MODEL_CAPABILITY_HISTORY_UNSUPPORTED' } } })
      expect(f.followup).not.toHaveBeenCalled()
      expect(f.agent.session.snapshotEvents()).toEqual(before)
    } finally { await f.ctx.fiber.dispose() }
  })

  it.each(['image', 'file'] as const)('rejects a %s before storing or binding it to a plain text request', async (kind) => {
    const f = await plainHarness()
    try {
      const result = await f.remote.prompt(promptRequest({ sessionId: f.sessionId, mode: 'queue', content: [
        { type: 'text', text: '保留说明' }, ...kind === 'image'
          ? [{ type: 'image' as const, mediaType: 'image/png' as const, data: 'AQ==' }]
          : [{ type: 'file' as const, receiptId: 'unsupported-file' as FileUploadReceiptId }],
      ] }))
      expect(result).toMatchObject({ ok: false, error: { code: 'session/model-capability-invalid',
        details: { reason: 'MODEL_CAPABILITY_INPUT_UNSUPPORTED' } } })
      expect(f.followup).not.toHaveBeenCalled()
    } finally { await f.ctx.fiber.dispose() }
  })
})


describe('version2 model route facts and selection recovery', () => {
  const unknown: LlmTextCapabilities = { schemaVersion: 2, revision: 'route-revision', tools: false, vision: false, reasoning: false,
    stream: true, maxInputTokens: 32000, verification: { tools: 'unverified', vision: 'unverified', reasoning: 'unverified' },
    reasoningMode: 'unknown', inputModalities: ['text', 'image'], operationalStatus: 'available' }
  async function v2Harness(capabilities: LlmTextCapabilities, savedEffort?: ReasoningEffortId) {
    const f = await harness({ provider: 'v2', model: 'route', ...savedEffort === undefined ? {} : { reasoningEffort: savedEffort } })
    const requests: GenerateOptions[] = []
    f.ctx.llm.registerAdapter(['v2'], new class extends CatalogAdapter {
      override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({ provider, id: model, name: model, textCapabilities: capabilities,
          inputModalities: capabilities.inputModalities ?? ['text'],
          ...capabilities.reasoningMode === 'configurable' ? { reasoning: REASONING } : capabilities.reasoningMode === 'always_on'
            && capabilities.reasoningControls?.properties.reasoning_effort !== undefined ? { reasoning: {
              efforts: capabilities.reasoningControls.properties.reasoning_effort.enum.map(id => ({ id: ReasoningEffortId(id), name: id })),
            } } : {} })
      }
      override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        requests.push(options)
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }('V2', [{ provider: 'v2', id: 'route', name: 'Route' }]))
    const followup = vi.fn()
    Object.assign(f.agent, { followup })
    const remote = await createSessionTestRemote(f.ctx, { defaultModelSelection: () => ({ provider: 'v2', model: 'route' }), cwd: '/tmp' })
    return { ...f, remote, followup, requests }
  }

  it('publishes explicit unverified facts without inheriting the old all-false execution denial', async () => {
    const f = await v2Harness(unknown)
    try {
      f.agent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
        source: { provider: 'old', model: 'tools' }, content: [{ type: 'tool-call', id: ToolCallId('kept-call'), name: 'read', arguments: '{}' }],
      }) }, { surfaceOp: 'append' })
      const before = f.agent.session.snapshotEvents()
      const catalog = await buildModelCatalog(f.ctx)
      const model = catalog.groups.find(group => group.id === 'v2')?.models[0]
      expect(model).toMatchObject({ textCapabilities: unknown, inputModalities: ['text', 'image'], executionCapabilities: { available: true } })
      expect(model?.executionCapabilities).not.toHaveProperty('tools')
      expect(model?.executionCapabilities).not.toHaveProperty('vision')
      const result = await f.remote.prompt(promptRequest({ sessionId: f.sessionId, mode: 'queue', content: [{ type: 'text', text: '继续之前的独立请求' }] }))
      expect(result).toMatchObject({ ok: true })
      expect(f.followup).toHaveBeenCalledOnce()
      expect(f.agent.session.snapshotEvents()).toEqual(before)
      if (model?.textCapabilities?.verification === undefined) throw new Error('Expected detached verification')
      model.textCapabilities.verification.tools = 'unsupported'
      expect(unknown.verification?.tools).toBe('unverified')
    } finally { await f.ctx.fiber.dispose() }
  })

  it('reports no compatible available model before enqueue when the fixed route has no replacement', async () => {
    const f = await v2Harness({ ...unknown, operationalStatus: 'fixed_lane_unavailable', operationalReason: 'current fixed route unavailable' })
    try {
      const result = await f.remote.prompt(promptRequest({ sessionId: f.sessionId, mode: 'queue', content: [{ type: 'text', text: '保留输入' }] }))
      expect(result).toMatchObject({ ok: false, error: { code: 'session/model-unavailable', details: { reason: 'NO_AVAILABLE_MODEL' } } })
      expect(f.followup).not.toHaveBeenCalled()
      expect(f.requests).toEqual([])
    } finally { await f.ctx.fiber.dispose() }
  })

  it('projects an image-only outage and its detached mapping while admitting text with tool history', async () => {
    const partial: LlmTextCapabilities = { ...unknown, tools: true, vision: false,
      verification: { tools: 'supported', vision: 'unverified', reasoning: 'unverified' },
      visionConfig: { verifiedTransports: [], verifiedMimeTypes: [], billing: 'input_tokens',
        operationalStatus: 'temporarily_unavailable', operationalReason: 'synthetic image entry failure' },
      reasoningControlMapping: { enableThinkingWithEffort: true, omitEffortOnNone: true } }
    const f = await v2Harness(partial)
    try {
      const catalog = await buildModelCatalog(f.ctx)
      const model = catalog.groups.find(group => group.id === 'v2')?.models[0]
      expect(model?.executionCapabilities).toEqual({ available: true, tools: true, vision: false,
        visionUnavailable: true, visionUnavailableReason: 'synthetic image entry failure' })
      expect(model?.textCapabilities?.verification?.vision).toBe('unverified')
      if (model?.textCapabilities?.reasoningControlMapping === undefined) throw new Error('Expected detached mapping')
      model.textCapabilities.reasoningControlMapping.omitEffortOnNone = false
      expect(partial.reasoningControlMapping?.omitEffortOnNone).toBe(true)
      const before = f.agent.session.snapshotEvents()
      const refused = await f.remote.prompt(promptRequest({ sessionId: f.sessionId, mode: 'queue', content: [
        { type: 'text', text: '保留图片说明' }, { type: 'image', mediaType: 'image/png', data: 'AQ==' },
      ] }))
      expect(refused).toMatchObject({ ok: false, error: { code: 'session/model-capability-invalid',
        details: { reason: 'MODEL_CAPABILITY_INPUT_UNAVAILABLE' } } })
      expect(f.followup).not.toHaveBeenCalled()
      expect(f.agent.session.snapshotEvents()).toEqual(before)
      f.agent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
        source: { provider: 'prior', model: 'tool-route' },
        content: [{ type: 'tool-call', id: ToolCallId('preserved-partial-tool'), name: 'read', arguments: '{}' }],
      }) }, { surfaceOp: 'append' })
      const accepted = await f.remote.prompt(promptRequest({ sessionId: f.sessionId, mode: 'queue', content: [{ type: 'text', text: '文字与工具继续正常使用' }] }))
      expect(accepted).toMatchObject({ ok: true })
      expect(f.followup).toHaveBeenCalledOnce()
    } finally { await f.ctx.fiber.dispose() }
  })

  it('preserves always-on enum choices through catalog, durable RPC selection and a small-budget dispatch', async () => {
    const capabilities: LlmTextCapabilities = { ...unknown, reasoning: true, reasoningMode: 'always_on',
      reasoningControls: { type: 'object', properties: { reasoning_effort: { type: 'string', enum: ['low', 'high'], default: 'low' } }, additionalProperties: false } }
    const f = await v2Harness(capabilities)
    try {
      const catalog = await buildModelCatalog(f.ctx)
      const model = catalog.groups.find(group => group.id === 'v2')?.models[0]
      expect(model?.reasoning?.efforts.map(value => value.id)).toEqual(['low', 'high'])
      expect(model?.reasoning).not.toHaveProperty('defaultEffort')
      const select = await f.remote.selectModel({ sessionId: f.sessionId, provider: 'v2', model: 'route', reasoningEffort: 'high' })
      expect(select).toMatchObject({ ok: true })
      expect(currentSelection(f.ctx, f.sessionId)?.reasoningEffort).toBe('high')
      for await (const _chunk of f.ctx.llm.stream({ provider: 'v2', model: 'route', messages: [], maxTokens: 123,
        reasoningEffort: ReasoningEffortId('high') })) { /* Verify the actual prepared adapter call. */ }
      expect(f.requests.at(-1)).toMatchObject({ reasoningEffort: 'high', maxTokens: 123 })
      expect(await f.remote.selectModel({ sessionId: f.sessionId, provider: 'v2', model: 'route' })).toMatchObject({ ok: true })
      expect(currentSelection(f.ctx, f.sessionId)).not.toHaveProperty('reasoningEffort')
      for await (const _chunk of f.ctx.llm.stream({ provider: 'v2', model: 'route', messages: [], maxTokens: 123 })) { /* Auto stays omitted. */ }
      expect(f.requests.at(-1)?.reasoningEffort).toBeUndefined()
      expect(f.requests.at(-1)?.maxTokens).toBe(123)
    } finally { await f.ctx.fiber.dispose() }
  })

  it('resets a stale saved High through the real same-model RPC and dispatches without the hidden setting', async () => {
    const disabled: LlmTextCapabilities = { ...unknown, verification: { tools: 'unverified', vision: 'unverified', reasoning: 'unsupported' }, reasoningMode: 'unsupported' }
    const f = await v2Harness(disabled, ReasoningEffortId('high'))
    try {
      const before = f.agent.session.snapshotEvents()
      const streamCurrent = () => {
        const selected = currentSelection(f.ctx, f.sessionId)
        return f.ctx.llm.stream({ provider: selected.provider, model: selected.model, messages: [], maxTokens: 123,
          ...selected.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(selected.reasoningEffort) } })
      }
      const invalid: StreamChunk[] = []
      for await (const chunk of streamCurrent()) invalid.push(chunk)
      expect(invalid).toMatchObject([{ type: 'finish', reason: { kind: 'error', failure: { code: 'MODEL_CAPABILITY_REASONING_UNSUPPORTED' } } }])
      expect(f.requests).toEqual([])
      expect(await f.remote.selectModel({ sessionId: f.sessionId, provider: 'v2', model: 'route' })).toMatchObject({ ok: true, value: { selected: { provider: 'v2', model: 'route' } } })
      expect(currentSelection(f.ctx, f.sessionId)).not.toHaveProperty('reasoningEffort')
      for await (const _chunk of streamCurrent()) { /* Actual adapter dispatch records the recovered controls. */ }
      expect(f.requests).toHaveLength(1)
      expect(f.requests[0]?.reasoningEffort).toBeUndefined()
      expect(f.requests[0]?.maxTokens).toBe(123)
      expect(f.agent.session.snapshotEvents().slice(0, before.length)).toEqual(before)
    } finally { await f.ctx.fiber.dispose() }
  })
})
