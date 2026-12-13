/**
 * ui-model-selection browser half on a real cordis Context with fake command/slots/
 * connection faces and real session scopes: the plugin mounts ModelDirectoryResolver
 * as `models`, the /model contribution and the conversation.input.model
 * seat both register, and BOTH entries resolve the SAME per-session
 * directory through the service — a selection submitted through the seat's
 * inject face is the current the popup's next options pass marks active
 * (and the reverse), the one-shared-state contract of the dual entry.
 * Scope disposal drops the directory (HMR safety).
 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { createScope, scopeOf } from '@deepseek-ai/dsh-api-session-controller/client'
import { ProjectionValueStore } from '@deepseek-ai/dsh-api-session-controller/src/client/sessions/projection-store.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { RemoteError, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { ModelSelection } from '@deepseek-ai/dsh-agent/types'
import type { SessionSelectModelRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ModelSelectionProjection } from '@deepseek-ai/dsh-agent/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm/types'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { CommandContribution, PopupSelectSpec, SelectOption } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { SubagentAddress, SubagentSelectModelRequest } from '@deepseek-ai/dsh-subagent/client'
import type { ModelSelectInjected } from '../src/client/slots.ts'
import { apply, inject } from '../src/client/index.ts'
import { zh } from '../src/client/locales.ts'

const sid = (k: string): SessionId => k as SessionId

const GROUPS = [{
  id: 'deepseek-official',
  name: 'DeepSeek',
  models: [
    {
      id: 'deepseek-v4-flash',
      name: 'DeepSeek-V4-Flash',
      description: 'Fast, efficient, and economical; suited to focused, routine, or parallel tasks.',
      reasoning: {
        efforts: [
          { id: 'off', name: 'Off' },
          { id: 'high', name: 'High' },
          { id: 'max', name: 'Max' },
        ],
        defaultEffort: 'high',
      },
    },
    {
      id: 'deepseek-v4-pro',
      name: 'DeepSeek-V4-Pro',
      description: 'Stronger agentic coding, knowledge, and difficult reasoning; suited to complex or quality-critical tasks at higher cost.',
      reasoning: {
        efforts: [
          { id: 'off', name: 'Off' },
          { id: 'high', name: 'High' },
          { id: 'max', name: 'Max' },
        ],
        defaultEffort: 'high',
      },
    },
  ],
}, {
  id: 'external',
  name: 'External Provider',
  models: [{
    id: 'deepseek-v4-flash',
    name: 'External Flash',
    description: 'Provider-authored description.',
  }],
}]

/** Boot the plugin over fake faces + a stateful fake host (current moves on selectModel). */
async function bench(locale: 'zh' | 'en' = 'zh') {
  const ctx = new Context()
  let defaultSelection: ModelSelection = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }
  let policyDefault: ModelSelection | undefined
  let selected = defaultSelection
  const calls = { models: 0, select: 0, childSelect: 0 }
  let lastSelection: SessionSelectModelRequest | SubagentSelectModelRequest | undefined
  const projections = new Map<SessionId, ProjectionValueStore>()
  let seq = 0
  // Whether the Host advertises available models for the current route.
  let routable = true
  let catalogFailure = false
  let groups: readonly ModelProviderGroup[] = GROUPS
  let selectionFailure: RemoteError<'session/writer-held'> | undefined
  const acceptSelection = async (payload: Pick<SessionSelectModelRequest, 'provider' | 'model' | 'reasoningEffort'>) => {
    if (selectionFailure !== undefined) return Promise.resolve({ ok: false as const, error: selectionFailure })
    selected = {
      provider: payload.provider,
      model: payload.model,
      ...payload.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: brandString<ReasoningEffortId>(payload.reasoningEffort) },
    }
    ++seq
    return Promise.resolve({ ok: true as const, value: { selected } })
  }
  const modelsRemote = {
    catalog: () => {
      calls.models += 1
      if (catalogFailure) return Promise.reject(new Error('catalog offline'))
      return Promise.resolve({
        ok: true as const,
        value: {
          default: defaultSelection,
          ...policyDefault === undefined ? {} : { policyDefault },
          routableProviders: routable ? ['deepseek-official'] : [],
          groups: routable ? groups : [],
          failures: [],
        },
      })
    },
  }
  const sessionRemote = {
    selectModel: async (payload: SessionSelectModelRequest) => {
      calls.select += 1
      lastSelection = payload
      const result = await acceptSelection(payload)
      if (!result.ok) return result
      projections.get(payload.sessionId)!.apply('modelSelection', { lastUsed: null, next: selected }, SessionSeq(seq))
      return { ok: true as const, value: { selected: result.value.selected } }
    },
  }
  const subagentRemote = {
    selectModelByUser: async (payload: SubagentSelectModelRequest) => {
      calls.childSelect += 1
      lastSelection = payload
      const result = await acceptSelection(payload)
      if (result.ok) projections.get(payload.childSessionId)!.apply('modelSelection', { lastUsed: null, next: selected }, SessionSeq(seq))
      return result
    },
  }
  const remote = Object.assign(new TestRemote(ctx), { session: sessionRemote, subagents: subagentRemote, models: modelsRemote })
  ctx.reflect.provide('remote.models', modelsRemote)
  ctx.reflect.provide('remote.session', sessionRemote)
  ctx.reflect.provide('remote.subagents', subagentRemote)
  const blocks = new Map<SessionId, { reason: string } | undefined>()
  const modelInputs = new Map<SessionId, unknown>()
  ctx.provide('conversation', {
    input: { for: (scope: Context) => {
      const id = scopeOf(scope)
      if (id === undefined) throw new Error('Expected known Session scope')
      scope.on('conversation/input-model-capabilities', (value) => { modelInputs.set(id, value) })
      return {} as never
    } },
    blocks: {
      set: (id: SessionId, block: { reason: string } | undefined) => { blocks.set(id, block) },
    },
  })
  let contribution: CommandContribution | undefined
  ctx.provide('commandUi', {
    register(c: CommandContribution) {
      contribution = c
      return () => { contribution = undefined }
    },
  })
  const seats = new Map<string, {
    inject: ((sessionId: SessionId) => ModelSelectInjected) | undefined
    locale: string | undefined
  }>()
  ctx.provide('slots', {
    inject(_name: string, callback: () => () => void) { return callback() },
    register(options: { name: string; locale?: string; inject?: (sessionId: SessionId) => ModelSelectInjected }) {
      seats.set(options.name, { inject: options.inject, locale: options.locale })
      return () => { seats.delete(options.name) }
    },
  })
  const localeRuntime = new LocaleRuntime(ctx)
  // There is no jsdom `window` in this lane, so browser-language detection
  // never runs. Each bench states the locale its assertions require.
  localeRuntime.setLocale(locale)
  ctx.provide('locale', localeRuntime)
  const scopes = new Map<SessionId, Context>()
  const bindings = new Map<SessionId, {
    sessionId: SessionId
    session: {
      sessionId: SessionId
      getSnapshot: () => { blank: boolean }
      projections: {
        faceOf: ProjectionValueStore['faceOf']
      }
    }
    ctx: Context
  }>()
  const addressed = new Map<SessionId, SubagentAddress>()
  ctx.provide('sessions', {
    scope: (id: SessionId) => scopes.get(id),
    binding: (id: SessionId) => bindings.get(id),
    subagentAddress: (id: SessionId) => addressed.get(id),
  })
  const track = vi.fn()
  ctx.provide('productAnalytics', { enabled: true, track } as never)
  ctx.provide('uiResponsive', {} as never)
  const fiber = ctx.plugin({ inject: [...inject], apply })
  await fiber.await()
  await ctx.plugin(function probe() {}).await()
  const mint = (key: string, blank = false) => {
    const id = sid(key)
    const handle = createScope(ctx, id)
    scopes.set(id, handle.ctx)
    const projection = new ProjectionValueStore()
    projection.apply('modelSelection', { lastUsed: null, next: null }, SessionSeq(0))
    projections.set(id, projection)
    const binding = {
      sessionId: id,
      session: { sessionId: id, getSnapshot: () => ({ blank }), projections: {
        faceOf: (key: string) => projection.faceOf(key),
      } },
      ctx: handle.ctx,
    }
    bindings.set(id, binding)
    handle.ctx.effect(() => () => {
      if (bindings.get(id) === binding) bindings.delete(id)
    })
    return { ...handle, projection }
  }
  return {
    ctx, fiber, mint, calls, remote, track,
    contribution: () => contribution!,
    popup: (): PopupSelectSpec => {
      const ui = contribution!.ui
      if (ui.kind !== 'popupSelect') throw new Error('expected the popupSelect kind')
      return ui
    },
    seat: () => seats.get('conversation.input.model')!,
    hostCurrent: () => selected,
    rejectSelection: () => {
      selectionFailure = new RemoteError('session/writer-held', 'writer held', { sessionId: sid('owned') })
    },
    setHostCurrent: (selection: ModelSelection) => { defaultSelection = selection },
    setPolicyDefault: (selection: ModelSelection) => { policyDefault = selection },
    setGroups: (next: readonly ModelProviderGroup[]) => { groups = next },
    setProjected: (id: SessionId, value: ModelSelectionProjection) => {
      projections.get(id)!.apply('modelSelection', value, SessionSeq(++seq))
    },
    address: (id: SessionId, mode: SubagentAddress['mode'] = 'continuable') => {
      addressed.set(id, { parentSessionId: sid('parent'), childSessionId: id, mode })
    },
    lastSelection: () => lastSelection,
    setCatalogFailure: (next: boolean) => { catalogFailure = next },
    setRoutable: (next: boolean) => { routable = next },
    blockOf: (key: string) => blocks.get(sid(key)),
    modelInputOf: (key: string) => modelInputs.get(sid(key)),
  }
}

const projection = (id: string) => ({ sessionId: sid(id) })

describe('ui-model-selection dual entry', () => {
  it('publishes the backend policy default before projection hydration without rewriting unresolved durable intent', async () => {
    const b = await bench()
    try {
      const preferred = { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: brandString<ReasoningEffortId>('max') }
      b.setPolicyDefault(preferred)
      const session = b.mint('policy')
      session.projection.clear()
      const directory = b.ctx.modelDirectories.directoryFor(sid('policy'))
      await directory.reload()
      expect(directory.store.getSnapshot()).toMatchObject({ current: null, defaultSelection: preferred })
      const saved = { provider: 'deepseek-official', model: 'removed', reasoningEffort: brandString<ReasoningEffortId>('off') }
      b.setProjected(sid('policy'), { lastUsed: saved, next: saved })
      await vi.waitFor(() => {
        expect(directory.store.getSnapshot()).toMatchObject({ current: saved, defaultSelection: preferred })
      })
      const options = await b.popup().options(projection('policy'), new AbortController().signal)
      expect(options.filter(option => option.active)).toEqual([])
      expect(session.projection.faceOf('modelSelection').getSnapshot()).toEqual({ lastUsed: saved, next: saved })
      expect(b.calls.select).toBe(0)
    } finally { await b.ctx.fiber.dispose() }
  })

  it('clears the backend policy default and prior groups on an account catalog change before a failed replacement read', async () => {
    const b = await bench()
    try {
      b.setPolicyDefault({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
      b.mint('policy')
      const directory = b.ctx.modelDirectories.directoryFor(sid('policy'))
      await directory.reload()
      expect(directory.store.getSnapshot().defaultSelection?.model).toBe('deepseek-v4-pro')
      b.setCatalogFailure(true)
      b.remote.emit('api-session/model-catalog-changed', [])
      expect(directory.store.getSnapshot()).toMatchObject({ current: null, groups: [], status: 'loading' })
      expect(directory.store.getSnapshot().defaultSelection).toBeUndefined()
      await vi.waitFor(() => { expect(directory.store.getSnapshot()).toMatchObject({ groups: [], status: 'error', error: 'catalog offline' }) })
      expect(b.calls.select).toBe(0)
    } finally { await b.ctx.fiber.dispose() }
  })

  it('refreshes cached defaults for unselected and blank chats while retaining explicit selections', async () => {
    const b = await bench()
    try {
      const initial: ModelSelection = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }
      const replacement: ModelSelection = { provider: 'deepseek-official', model: 'deepseek-v4-pro' }
      const unselected = b.mint('unselected')
      const manual = b.mint('manual')
      b.setProjected(sid('manual'), { lastUsed: initial, next: initial })
      const existing = b.ctx.modelDirectories.directoryFor(sid('unselected'))
      const selected = b.ctx.modelDirectories.directoryFor(sid('manual'))
      await existing.load()
      await selected.load()
      expect(existing.store.getSnapshot().current).toEqual(initial)
      expect(selected.store.getSnapshot().current).toEqual(initial)

      b.setHostCurrent(replacement)
      const blank = b.mint('blank', true)
      const blankDirectory = b.ctx.modelDirectories.directoryFor(sid('blank'))
      await blankDirectory.load()
      expect(blankDirectory.store.getSnapshot().current).toEqual(initial)
      expect(b.calls.models).toBe(1)

      b.remote.emit('api-session/model-catalog-changed', [])

      await vi.waitFor(() => {
        expect(existing.store.getSnapshot()).toMatchObject({ status: 'ready', current: replacement })
        expect(blankDirectory.store.getSnapshot()).toMatchObject({ status: 'ready', current: replacement })
      })
      expect(selected.store.getSnapshot()).toMatchObject({ status: 'ready', current: initial })
      b.mint('new-blank', true)
      expect(b.ctx.modelDirectories.directoryFor(sid('new-blank')).store.getSnapshot().current).toEqual(replacement)
      expect(unselected.projection.faceOf('modelSelection').getSnapshot()).toMatchObject({ next: null })
      expect(blank.projection.faceOf('modelSelection').getSnapshot()).toMatchObject({ next: null })
      expect(manual.projection.faceOf('modelSelection').getSnapshot()).toMatchObject({ next: initial })
      expect(b.calls).toEqual({ models: 2, select: 0, childSelect: 0 })
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it.each(['composer', 'command'] as const)('refreshes newly available models through %s without a Host event', async (entry) => {
    const b = await bench()
    try {
      b.mint('s1')
      const initial = [{ id: 'yunshu', name: 'Yunshu', models: [{ id: 'ys-1.0', name: 'ys-1.0' }] }]
      b.setGroups(initial)
      b.remote.emit('llm/adapters-updated', [])
      const directory = b.ctx.modelDirectories.directoryFor(sid('s1'))
      await directory.load()
      const face = b.seat().inject!(sid('s1'))
      const read = async () => {
        if (entry === 'command') {
          return (await b.popup().options(projection('s1'), new AbortController().signal)).map(option => option.label)
        }
        face.load()
        await vi.waitFor(() => { expect(face.directory.getSnapshot().status).toBe('ready') })
        return face.directory.getSnapshot().groups.flatMap(group => group.models.map(model => model.name))
      }
      expect(await read()).toEqual(['ys-1.0'])
      b.setGroups([{ ...initial[0]!, models: [
        ...initial[0]!.models,
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash' },
      ] }])

      expect(await read()).toEqual(['ys-1.0', 'DeepSeek-V4-Flash'])
      expect(b.calls.models).toBe(4)
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('carries writer contention to the model seat and localizes the command failure', async () => {
    const b = await bench()
    b.mint('owned')
    const input = projection('owned')
    const options = await b.popup().options(input, new AbortController().signal)
    b.rejectSelection()
    await expect(b.popup().onSelect(options[0]!, input)).rejects.toThrow(zh['error.sessionInUse'])
    expect(b.ctx.modelDirectories.directoryFor(sid('owned')).store.getSnapshot()).toMatchObject({
      status: 'error', pending: null, error: 'session/writer-held: writer held',
    })
  })

  it('registers the /model contribution and the composer model seat', async () => {
    const b = await bench()
    expect(b.contribution().name).toBe('model')
    expect(b.contribution().ui.kind).toBe('popupSelect')
    expect(b.seat().inject).toBeTypeOf('function')
    // Copy rides the standard locale seat.
    expect(b.seat().locale).toBe('model')
  })

  it.each([['zh', '新'], ['en', 'New']] as const)('resolves seat badge text for the active %s locale', async (locale, expected) => {
    const b = await bench(locale)
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    expect(face.resolveText({ en: 'New', zh: '新' })).toBe(expected)
    expect(face.resolveText('1017')).toBe('1017')
  })

  it.each(['zh', 'en'] as const)('shows localized guidance and provider descriptions without changing names or order (%s)', async (locale) => {
    const b = await bench(locale)
    b.mint('s1')
    const options = await b.popup().options(projection('s1'), new AbortController().signal)
    expect(options.map((o: SelectOption) => o.label)).toEqual([
      'DeepSeek-V4-Flash', 'DeepSeek-V4-Pro', 'External Flash',
    ])
    expect(options.map(option => option.group?.label)).toEqual(['DeepSeek', 'DeepSeek', 'External Provider'])
    expect(options.map(option => option.detail)).toEqual([
      GROUPS[0]!.models[0]!.description,
      locale === 'zh' ? '适合复杂编程、知识问答与多步推理' : 'For complex coding, knowledge questions, and multi-step reasoning',
      GROUPS[1]!.models[0]!.description,
    ])
    expect(b.popup().searchMode).toBe('fuzzy-label')
    expect(options[0]?.active).toBe(true)
    expect(options[1]?.active).toBeUndefined()
    expect(b.popup().searchLabels?.()).toEqual(locale === 'zh'
      ? { placeholder: '搜索模型…', empty: '暂无可用模型', noResults: '没有匹配的模型。' }
      : { placeholder: 'Search models…', empty: 'No models available.', noResults: 'No matching models.' })
  })

  it('uses display overrides in the composed /model command without changing routing or fallback fields', async () => {
    const b = await bench()
    b.setGroups([{ id: 'yunshu-local', name: '云枢', models: [
      { id: 'yunshu-flash', name: 'Override', presentation: { badge: '后台标签', description: '<b>Plain</b>' } },
      { id: 'deepseek-flash', name: 'Clear', presentation: { badge: '', description: '' } },
      { id: 'deepseek-v4-pro', name: 'Fallback', presentation: { badge: 'New' } },
    ] }])
    b.mint('s1')
    const options = await b.popup().options(projection('s1'), new AbortController().signal)
    expect(options.map(option => [option.id, option.label, option.badge, option.detail])).toEqual([
      ['yunshu-local/yunshu-flash', 'Override', '后台标签', '<b>Plain</b>'],
      ['yunshu-local/deepseek-flash', 'Clear', undefined, undefined],
      ['yunshu-local/deepseek-v4-pro', 'Fallback', 'New', zh['guidance.reasoning']],
    ])
    await b.popup().onSelect(options[0]!, projection('s1'))
    expect(b.ctx.modelDirectories.directoryFor(sid('s1')).store.getSnapshot().current)
      .toEqual({ provider: 'yunshu-local', model: 'yunshu-flash' })
    b.setGroups([{ id: 'yunshu-local', name: '云枢', models: [{ id: 'yunshu-flash', name: 'Override' }] }])
    b.remote.emit('api-session/model-catalog-changed', [])
    const refreshed = await b.popup().options(projection('s1'), new AbortController().signal)
    expect(refreshed[0]?.badge).toBe(zh['guidance.flagship'])
  })

  it.each(['zh', 'en'] as const)('marks only the available Yunshu product route as flagship (%s)', async (locale) => {
    const b = await bench(locale)
    b.setGroups([
      { id: 'yunshu-local', name: '云枢', models: [{ id: 'yunshu-flash', name: 'Yunshu Flash' }] },
      { id: 'external', name: 'External', models: [{ id: 'yunshu-flash', name: 'Custom Flash', description: 'Custom route.' }] },
    ])
    b.mint('s1')
    const options = await b.popup().options(projection('s1'), new AbortController().signal)
    expect(options).toEqual([
      expect.objectContaining({
        id: 'yunshu-local/yunshu-flash', label: 'Yunshu Flash',
        badge: locale === 'zh' ? '旗舰模型' : 'Flagship model',
        detail: locale === 'zh' ? '云枢主力模型，适合日常问答、内容写作与编程' : 'Yunshu’s main model for everyday questions, writing, and coding',
      }),
      expect.objectContaining({ id: 'external/yunshu-flash', label: 'Custom Flash', detail: 'Custom route.' }),
    ])
    expect(options[1]?.badge).toBeUndefined()
    b.setGroups([])
    b.remote.emit('llm/adapters-updated', [])
    expect(await b.popup().options(projection('s1'), new AbortController().signal)).toEqual([])
  })

  it('orders popup provider groups account-first while retaining third-party catalog order', async () => {
    const b = await bench()
    try {
      b.setGroups([
        GROUPS[1]!, GROUPS[0]!, { ...GROUPS[0]!, id: 'deepseek-account', name: 'DeepSeek Account' },
        { ...GROUPS[1]!, id: 'last-provider', name: 'Last Provider' },
      ])
      b.remote.emit('llm/adapters-updated', [])
      b.mint('s1')
      const options = await b.popup().options(projection('s1'), new AbortController().signal)
      expect([...new Set(options.map(option => option.group?.name))])
        .toEqual(['deepseek-account', 'deepseek-official', 'external', 'last-provider'])
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('a seat selection is the current the popup marks active next — one shared state', async () => {
    const b = await bench()
    b.mint('s1')
    const seatFace = b.seat().inject!(sid('s1'))
    // Switch through the SEAT entry; the directory holds the submission until it settles.
    const selection = { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'max' }
    const settled = seatFace.select(selection)
    expect(seatFace.directory.getSnapshot()).toMatchObject({ status: 'selecting', pending: selection })
    expect(await settled).toEqual({ ok: true, value: undefined })
    expect(seatFace.directory.getSnapshot()).toMatchObject({ status: 'ready', pending: null })
    expect(b.hostCurrent()).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    expect(seatFace.directory.getSnapshot().current).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'max',
    })
    // The POPUP's next options pass reflects it without a seat-side reload.
    const options = await b.popup().options(projection('s1'), new AbortController().signal)
    expect(options.find((o: SelectOption) => o.label === 'DeepSeek-V4-Pro')).toMatchObject({ active: true })
  })

  it('a popup selection lands on the seat store — the reverse direction of the same state', async () => {
    const b = await bench()
    b.mint('s1')
    const seatFace = b.seat().inject!(sid('s1'))
    const options = await b.popup().options(projection('s1'), new AbortController().signal)
    const pro = options.find((o: SelectOption) => o.label === 'DeepSeek-V4-Pro')!
    await b.popup().onSelect(pro, projection('s1'))
    expect(seatFace.directory.getSnapshot().current).toEqual({
      provider: 'deepseek-official',
      model: 'deepseek-v4-pro',
      reasoningEffort: 'high',
    })
  })

  it.each(['en', 'zh'] as const)('localizes account provider headings in the %s model popup', async (locale) => {
    const b = await bench(locale)
    try {
      b.setGroups([{ ...GROUPS[0]!, id: 'deepseek-account', name: 'DeepSeek Account' }])
      b.remote.emit('llm/adapters-updated', [])
      b.mint('s1')
      const options = await b.popup().options(projection('s1'), new AbortController().signal)
      expect(options[0]?.group?.label).toBe(locale === 'zh' ? '官方账号' : 'Official account')
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('removes account models from the picker after sign-out', async () => {
    const b = await bench('en')
    try {
      b.setGroups([{ ...GROUPS[0]!, id: 'deepseek-account', name: 'DeepSeek Account' }, ...GROUPS])
      b.remote.emit('llm/adapters-updated', [])
      b.mint('s1')
      const before = await b.popup().options(projection('s1'), new AbortController().signal)
      expect(before.some(option => option.group?.label === 'Official account')).toBe(true)
      b.setGroups(GROUPS)
      b.remote.emit('credentials/record-updated', ['deepseek-account-platform'])
      await vi.waitFor(() => {
        expect(b.ctx.modelDirectories.directoryFor(sid('s1')).store.getSnapshot().groups).toEqual(GROUPS)
      })
      const after = await b.popup().options(projection('s1'), new AbortController().signal)
      expect(after.some(option => option.group?.label === 'Official account')).toBe(false)
      expect(after.length).toBeGreaterThan(0)
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('both entries share one directory instance per session, isolated across sessions', async () => {
    const b = await bench()
    b.mint('a')
    b.mint('b')
    const faceA = b.seat().inject!(sid('a'))
    const faceA2 = b.seat().inject!(sid('a'))
    const faceB = b.seat().inject!(sid('b'))
    expect(faceA.directory).toBe(faceA2.directory)
    expect(faceA.directory).not.toBe(faceB.directory)
    // The service face resolves the same instance the seat inject handed out.
    expect(b.ctx.modelDirectories.directoryFor(sid('a')).store).toBe(faceA.directory)
    await b.ctx.modelDirectories.directoryFor(sid('a')).load()
    faceA.load()
    faceB.load()
    await Promise.all([
      b.popup().options(projection('a'), new AbortController().signal),
      b.popup().options(projection('b'), new AbortController().signal),
    ])
    expect(b.calls.models).toBe(2)
  })

  it('drops a pending selection on connection reset and ignores its late settlement', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    await b.ctx.modelDirectories.directoryFor(sid('s1')).load()
    const late = face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    expect(face.directory.getSnapshot().pending).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    b.ctx.emit('connection/reset')
    expect(face.directory.getSnapshot()).toMatchObject({ status: 'loading', pending: null })
    await late
    expect(face.directory.getSnapshot().pending).toBeNull()
  })

  it('hides the effective selection until the reconnected catalog validates it', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    b.setHostCurrent({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })

    b.ctx.emit('connection/reset')
    expect(face.directory.getSnapshot()).toMatchObject({
      current: null,
      status: 'loading',
    })
    face.load()
    expect(face.directory.getSnapshot()).toMatchObject({
      current: null,
      status: 'loading',
    })
  })

  it('replaces and removes badges in an open directory on model catalog notifications', async () => {
    const b = await bench()
    try {
      b.mint('s1')
      const face = b.seat().inject!(sid('s1'))
      for (const badge of [{ text: 'New', tone: 'info' as const }, { text: 'Updated', tone: 'success' as const }, undefined]) {
        b.setGroups(GROUPS.map(group => ({
          ...group, models: group.models.map(model => ({ ...model, ...(badge === undefined ? {} : { badge }) })),
        })))
        b.remote.emit('llm/models-updated', ['deepseek-official'])
        await vi.waitFor(() => {
          expect(face.directory.getSnapshot().status).toBe('ready')
          expect(face.directory.getSnapshot().groups[0]?.models[0]?.badge).toEqual(badge)
        })
      }
      expect(face.directory.getSnapshot().current?.model).toBe('deepseek-v4-flash')
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('retains the selected model while refreshing its catalog', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    face.load()
    expect(face.directory.getSnapshot().current?.model).toBe('deepseek-v4-flash')

    b.remote.emit('settings/document-updated', ['llm-deepseek', 1])
    b.setProjected(sid('s1'), {
      lastUsed: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      next: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
    })
    expect(face.directory.getSnapshot()).toMatchObject({
      current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      groups: GROUPS,
      routable: null,
      status: 'loading',
    })

    await vi.waitFor(() => {
      expect(face.directory.getSnapshot()).toMatchObject({
        current: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
        status: 'ready',
      })
    })
  })

  it('retains the last catalog on refresh failure and recovers on retry', async () => {
    const b = await bench()
    try {
      b.mint('s1')
      const face = b.seat().inject!(sid('s1'))
      await b.ctx.modelDirectories.directoryFor(sid('s1')).load()
      b.setCatalogFailure(true)
      b.remote.emit('credentials/record-updated', ['DEEPSEEK_API_KEY'])
      await vi.waitFor(() => {
        expect(face.directory.getSnapshot()).toMatchObject({
          current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
          groups: GROUPS, routable: null, status: 'error', error: 'catalog offline',
        })
      })
      expect(b.blockOf('s1')).toBeUndefined()
      b.setCatalogFailure(false)
      await b.ctx.modelDirectories.directoryFor(sid('s1')).load()
      expect(face.directory.getSnapshot().routable).toBe(true)
      expect(b.blockOf('s1')).toBeUndefined()
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('scope disposal drops the directory; a reborn scope gets a fresh one', async () => {
    const b = await bench()
    const first = b.mint('s1')
    const face1 = b.seat().inject!(sid('s1'))
    await first.fiber.dispose()
    b.mint('s1')
    const face2 = b.seat().inject!(sid('s1'))
    expect(face2.directory).not.toBe(face1.directory)
  })

  it('retains saved effort for existing and new sessions after credentials disappear', async () => {
    const b = await bench()
    try {
      b.setHostCurrent({ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: brandString<ReasoningEffortId>('max') })
      b.mint('existing')
      const existing = b.ctx.modelDirectories.directoryFor(sid('existing'))
      await existing.load()
      b.setProjected(sid('existing'), { lastUsed: null,
        next: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: brandString<ReasoningEffortId>('high') } })
      b.setRoutable(false)
      b.remote.emit('settings/document-updated', ['llm-deepseek', 1])
      expect(existing.store.getSnapshot().retainedEffort).toBe('High')
      await vi.waitFor(() => {
        expect(existing.store.getSnapshot()).toMatchObject({ current: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'high' }, routable: false, retainedEffort: 'High' })
      })
      b.mint('new')
      const fresh = b.ctx.modelDirectories.directoryFor(sid('new'))
      expect(fresh.store.getSnapshot()).toMatchObject({ current: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' }, routable: false, retainedEffort: 'Max' })
    } finally {
      await b.ctx.fiber.dispose()
    }
  })

  it('keeps the composer usable when current catalog models disappear', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))

    expect(b.blockOf('s1')).toBeUndefined()
    face.load()
    await Promise.resolve()
    await Promise.resolve()
    expect(b.blockOf('s1')).toBeUndefined()
    expect(b.calls.models).toBe(2)

    b.setRoutable(false)
    b.remote.emit('settings/document-updated', ['llm-deepseek', 1])
    await Promise.resolve()
    await Promise.resolve()
    expect(b.blockOf('s1')).toBeUndefined()
    expect(b.calls.models).toBe(3)

    // Recovering clears it without a reload of the surface.
    b.setRoutable(true)
    b.remote.emit('llm/adapters-updated', [])
    await Promise.resolve()
    await Promise.resolve()
    expect(b.blockOf('s1')).toBeUndefined()
    expect(b.calls.models).toBe(4)
  })

  it('retains an unavailable durable selection without replacing or rewriting it', async () => {
    const b = await bench()
    b.mint('s1')
    const face = b.seat().inject!(sid('s1'))
    const intended = { provider: 'deepseek-official', model: 'unlisted' }
    b.setProjected(sid('s1'), { lastUsed: intended, next: intended })
    await vi.waitFor(() => { expect(face.directory.getSnapshot().status).toBe('ready') })
    expect(face.directory.getSnapshot().current).toEqual(intended)
    expect(b.blockOf('s1')).toBeUndefined()
    expect(b.calls.select).toBe(0)
  })

  it('an unknown session fails loud at the seat inject', async () => {
    const b = await bench()
    expect(() => b.seat().inject!(sid('ghost'))).toThrow(/resolved no scope/)
  })

  it('shares pushed continuable child choices between both entries', async () => {
    const b = await bench()
    const scope = b.mint('child')
    b.address(sid('child'))
    try {
      expect(b.contribution().available(projection('child'))).toBe(true)
      const face = b.seat().inject!(sid('child'))
      await b.ctx.modelDirectories.directoryFor(sid('child')).load()
      expect(face.directory.getSnapshot().current).toBeNull()
      b.setProjected(sid('child'), {
        lastUsed: null, next: { provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: brandString<ReasoningEffortId>('max') },
      })
      const rows = await b.popup().options(projection('child'), new AbortController().signal)
      expect(face.available).toBe(true)
      expect(face.directory.getSnapshot().current?.reasoningEffort).toBe('max')
      expect(rows.find(row => row.active)?.id).toBe('deepseek-official/deepseek-v4-pro')
      await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'off' })
      expect(b.lastSelection()).toEqual({
        childSessionId: 'child', provider: 'deepseek-official',
        model: 'deepseek-v4-flash', reasoningEffort: 'off',
      })
      expect(b.calls.childSelect).toBe(1)
      expect(b.calls.select).toBe(0)
      expect(face.directory.getSnapshot().current?.model).toBe('deepseek-v4-flash')
      const updated = await b.popup().options(projection('child'), new AbortController().signal)
      expect(updated.find(row => row.active)?.id).toBe('deepseek-official/deepseek-v4-flash')
      expect(face.directory.getSnapshot().current?.reasoningEffort).toBe('off')
    } finally { await scope.fiber.dispose(); await b.ctx.fiber.dispose() }
  })

  it.each(['newer projection', 'reset', 'dispose'] as const)('preserves newer state when a child save settles after %s', async (action) => {
    const b = await bench()
    const scope = b.mint('child')
    b.address(sid('child'))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const select = b.remote.subagents.selectModelByUser.bind(b.remote.subagents)
    vi.spyOn(b.remote.subagents, 'selectModelByUser').mockImplementation(async (request) => {
      const receipt = await select(request)
      entered.resolve(undefined)
      await release.promise
      return receipt
    })
    let pending: Promise<unknown> | undefined
    try {
      const face = b.seat().inject!(sid('child'))
      await b.ctx.modelDirectories.directoryFor(sid('child')).load()
      pending = face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
      await entered.promise
      const newer = { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: brandString<ReasoningEffortId>('max') }
      if (action === 'newer projection') b.setProjected(sid('child'), { lastUsed: newer, next: newer })
      else if (action === 'reset') b.ctx.emit('connection/reset')
      else await scope.fiber.dispose()
      release.resolve(undefined)
      await pending
      expect(scope.projection.get('modelSelection')).toEqual(action === 'newer projection'
        ? { lastUsed: newer, next: newer } : { lastUsed: null, next: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } })
      if (action === 'newer projection') expect(face.directory.getSnapshot().current).toEqual(newer)
      else expect(b.track).not.toHaveBeenCalled()
    } finally {
      release.resolve(undefined)
      await pending
      await scope.fiber.dispose()
      await b.ctx.fiber.dispose()
    }
  })

  it('ignores an older child projection after a newer selection reaches both entries', async () => {
    const b = await bench()
    const scope = b.mint('child')
    b.address(sid('child'))
    try {
      const face = b.seat().inject!(sid('child'))
      await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
      await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max' })
      scope.projection.apply('modelSelection', {
        lastUsed: null, next: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
      }, SessionSeq(1))
      expect(face.directory.getSnapshot().current).toEqual({
        provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max',
      })
      const rows = await b.popup().options(projection('child'), new AbortController().signal)
      expect(rows.find(row => row.active)?.id).toBe('deepseek-official/deepseek-v4-flash')
      expect(b.calls).toEqual({ models: 2, select: 0, childSelect: 2 })
    } finally { await scope.fiber.dispose(); await b.ctx.fiber.dispose() }
  })

  it.each(['one-shot', 'unknown'] as const)('withholds model entries from %s children', async (mode) => {
    const b = await bench()
    b.mint('child')
    b.address(sid('child'), mode)

    expect(b.contribution().available(projection('child'))).toBe(false)
    await expect(b.popup().options(
      projection('child'),
      new AbortController().signal,
    )).rejects.toThrow('模型操作未完成，请重试')

    const face = b.seat().inject!(sid('child'))
    expect(face.available).toBe(false)
    face.load()
    await expect(face.select({ provider: 'deepseek', model: 'deepseek-v4-pro' })).resolves.toBeUndefined()
    await expect(b.ctx.modelDirectories.directoryFor(sid('child')).load())
      .rejects.toThrow(/unavailable for addressed subagent/)
    await expect(b.ctx.modelDirectories.directoryFor(sid('child')).reload())
      .rejects.toThrow(/unavailable for addressed subagent/)
    await expect(b.ctx.modelDirectories.directoryFor(sid('child')).select({
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
    })).rejects.toThrow(/unavailable for addressed subagent/)
    b.ctx.emit('connection/reset')
    await Promise.resolve()
    expect(b.calls).toEqual({ models: 2, select: 0, childSelect: 0 })
  })
})


it.each([false, true])('reports accepted switches with blank=%s and no refused switch', async (blank) => {
  const b = await bench('en')
  const scope = b.mint('analytics', blank)
  try {
    const face = b.seat().inject!(sid('analytics'))
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: brandString<ReasoningEffortId>('max') })
    expect(b.track).toHaveBeenCalledWith('model_switch', { ...blank ? {} : { session_id: 'analytics' }, switch_from: 'deepseek-official/deepseek-v4-flash', switch_to: 'deepseek-official/deepseek-v4-pro' })
    b.track.mockClear()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-pro', reasoningEffort: 'high' })
    expect(b.track).toHaveBeenCalledExactlyOnceWith('thinking_level_switch', {
      ...blank ? {} : { session_id: 'analytics' }, model_name: 'deepseek-official/deepseek-v4-pro', switch_from: 'max', switch_to: 'high',
    })
    b.track.mockClear()
    b.rejectSelection()
    await face.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
    expect(b.track).not.toHaveBeenCalled()
  } finally { await scope.fiber.dispose(); await b.ctx.fiber.dispose() }
})


it('pushes exact selected-model input controls to the existing Session scope and clears them for a legacy model', async () => {
  const b = await bench()
  try {
    const scope = b.mint('capability-input')
    const capabilities = { tools: false, vision: false, reasoning: false, stream: true, maxInputTokens: 32768 }
    b.setGroups([{ id: 'deepseek-official', name: 'Plain', models: [
      { id: 'deepseek-v4-flash', name: 'Plain', inputModalities: ['text'], textCapabilities: capabilities },
      { id: 'legacy', name: 'Legacy' },
    ] }])
    const directory = b.ctx.modelDirectories.directoryFor(sid('capability-input'))
    await directory.reload()
    await vi.waitFor(() => {
      expect(b.modelInputOf('capability-input')).toEqual({ tools: false, vision: false, inputModalities: ['text'] })
    })
    await directory.select({ provider: 'deepseek-official', model: 'legacy' })
    await vi.waitFor(() => { expect(b.modelInputOf('capability-input')).toBeUndefined() })
    await scope.fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('clears published input controls when model selection unloads while the Session remains', async () => {
  const b = await bench()
  try {
    const scope = b.mint('capability-unload')
    b.setGroups([{ id: 'deepseek-official', name: 'Plain', models: [{ id: 'deepseek-v4-flash', name: 'Plain',
      textCapabilities: { tools: false, vision: false, reasoning: false, stream: true, maxInputTokens: 32768 } }] }])
    const directory = b.ctx.modelDirectories.directoryFor(sid('capability-unload'))
    await directory.reload()
    await vi.waitFor(() => { expect(b.modelInputOf('capability-unload')).toEqual({ tools: false, vision: false }) })
    await b.fiber.dispose()
    expect(b.modelInputOf('capability-unload')).toBeUndefined()
    await scope.fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})


it('replaces legacy false controls with scoped V2 unverified facts and actual image modalities', async () => {
  const b = await bench()
  try {
    const first = b.mint('v2-first')
    const second = b.mint('v2-second')
    const d1 = b.ctx.modelDirectories.directoryFor(sid('v2-first'))
    const d2 = b.ctx.modelDirectories.directoryFor(sid('v2-second'))
    b.setGroups([{ id: 'deepseek-official', name: 'Routes', models: [
      { id: 'deepseek-v4-flash', name: 'Current', inputModalities: ['text'], textCapabilities: {
        tools: false, vision: false, reasoning: false, stream: true, maxInputTokens: 32000,
      } }, { id: 'legacy', name: 'Legacy' },
    ] }])
    await d1.reload()
    await d2.select({ provider: 'deepseek-official', model: 'legacy' })
    await vi.waitFor(() => { expect(b.modelInputOf('v2-first')).toEqual({ tools: false, vision: false, inputModalities: ['text'] }) })
    const verification = { tools: 'unverified', vision: 'unverified', reasoning: 'unverified' } as const
    b.setGroups([{ id: 'deepseek-official', name: 'Routes', models: [
      { id: 'deepseek-v4-flash', name: 'Current', inputModalities: ['text', 'image'], executionCapabilities: { available: true },
        textCapabilities: { schemaVersion: 2, revision: 'v2-proof', tools: false, vision: false, reasoning: false,
          stream: true, maxInputTokens: 32000, verification, reasoningMode: 'unknown', operationalStatus: 'available' } },
      { id: 'legacy', name: 'Legacy' },
    ] }])
    await d1.reload()
    await vi.waitFor(() => {
      expect(b.modelInputOf('v2-first')).toEqual({ available: true, verification, revision: 'v2-proof', inputModalities: ['text', 'image'] })
    })
    expect(b.modelInputOf('v2-second')).toBeUndefined()
    const rows = await b.popup().options(projection('v2-first'), new AbortController().signal)
    const current = rows.find(row => row.id.includes('deepseek-v4-flash'))
    expect(current?.detail).toContain(zh['guidance.tools.unverified'])
    expect(current?.detail).not.toContain(zh['guidance.tools.unsupported'])
    await b.fiber.dispose()
    expect(b.modelInputOf('v2-first')).toBeUndefined()
    await first.fiber.dispose()
    await second.fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})


it('bridges an image-only temporary outage per Session without disabling tools or sibling inputs', async () => {
  const b = await bench()
  try {
    const first = b.mint('partial-first')
    const second = b.mint('partial-second')
    const d1 = b.ctx.modelDirectories.directoryFor(sid('partial-first'))
    const d2 = b.ctx.modelDirectories.directoryFor(sid('partial-second'))
    const verification = { tools: 'supported', vision: 'unverified', reasoning: 'unverified' } as const
    b.setGroups([{ id: 'deepseek-official', name: 'Routes', models: [
      { id: 'deepseek-v4-flash', name: 'Partial', inputModalities: ['text'],
        executionCapabilities: { available: true, tools: true, vision: false, visionUnavailable: true, visionUnavailableReason: 'synthetic feature outage' },
        textCapabilities: { schemaVersion: 2, tools: true, vision: false, reasoning: true, stream: true, maxInputTokens: 32000,
          verification, operationalStatus: 'available', visionConfig: { verifiedTransports: [], verifiedMimeTypes: [], billing: 'input_tokens',
            operationalStatus: 'temporarily_unavailable', operationalReason: 'synthetic feature outage' } } },
      { id: 'legacy', name: 'Legacy' },
    ] }])
    await d1.reload()
    await d2.select({ provider: 'deepseek-official', model: 'legacy' })
    await vi.waitFor(() => {
      expect(b.modelInputOf('partial-first')).toEqual({ available: true, tools: true, vision: false, visionUnavailable: true,
        visionUnavailableReason: 'synthetic feature outage', verification, inputModalities: ['text'] })
    })
    expect(b.modelInputOf('partial-second')).toBeUndefined()
    const options = await b.popup().options(projection('partial-first'), new AbortController().signal)
    const row = options.find(value => value.id.includes('deepseek-v4-flash'))
    expect(row?.detail).toContain(zh['guidance.visionTemporarilyUnavailable'])
    expect(row?.detail).toContain(zh['guidance.vision.unverified'])
    expect(row?.detail).not.toContain(zh['guidance.vision.unsupported'])
    await first.fiber.dispose()
    await second.fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})


it('retains always-on enum strength through the shared directory and /model while marking automatic tool selection unverified', async () => {
  const b = await bench()
  try {
    const live = b.mint('always-strength')
    const selected = { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: brandString<ReasoningEffortId>('high') }
    b.setProjected(sid('always-strength'), { lastUsed: selected, next: selected })
    b.setGroups([{ id: 'deepseek-official', name: 'Routes', models: [{ id: 'deepseek-v4-flash', name: 'Always',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' },
      textCapabilities: { schemaVersion: 2, tools: true, vision: true, reasoning: true, stream: true, maxInputTokens: 32000,
        verification: { tools: 'supported', vision: 'supported', reasoning: 'unverified' }, reasoningMode: 'always_on',
        reasoningControls: { type: 'object', properties: { reasoning_effort: { type: 'string', enum: ['low', 'high'] } }, additionalProperties: false },
        toolsConfig: { protocol: 'openai-chat', roundtripVerified: true, verifiedToolChoices: ['named'], parallelCalls: 'unverified' } },
      executionCapabilities: { available: true, tools: true, vision: true },
    }] }])
    const directory = b.ctx.modelDirectories.directoryFor(sid('always-strength'))
    await directory.reload()
    expect(directory.store.getSnapshot().retainedEffort).toBe('High')
    const options = await b.popup().options(projection('always-strength'), new AbortController().signal)
    const row = options.find(value => value.id.includes('deepseek-v4-flash'))
    if (row === undefined) throw new Error('Expected always-on route option')
    expect(row.detail).toContain(zh['guidance.reasoningAlwaysOn'])
    expect(row.detail).toContain(zh['guidance.tools.namedVerified'])
    expect(row.detail).toContain(zh['guidance.tools.autoUnverified'])
    await b.popup().onSelect(row, projection('always-strength'))
    expect(b.hostCurrent()).toEqual(selected)
    await directory.select({ provider: selected.provider, model: selected.model })
    expect(directory.store.getSnapshot().current).toEqual({ provider: selected.provider, model: selected.model })
    expect(directory.store.getSnapshot().retainedEffort).toBeUndefined()
    await live.fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})
