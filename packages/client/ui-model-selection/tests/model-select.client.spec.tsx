// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { makeTranslate, RemoteError, responsiveHooks, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComponentProps } from 'react'
import { ModelDirectory, type ModelDirectoryState } from '../src/client/directory.ts'
import { ModelCatalogDirectory } from '../src/client/catalog.ts'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { en, zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'

/** The renderer's portal into this test document, as a mounted Slot receives it. */
const Portal = createDocumentPortal(document)

// The seat's key domain is model ∪ common; the stub mirrors the real lookup
// chain: package dictionary, then common vocabulary, then the key.
const t: ComponentProps<typeof ModelSelect>['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key]
    ?? (commonZh as Record<string, string>)[key]
    ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

function modelOptionName(row: HTMLElement) {
  const id = row.getAttribute('aria-labelledby')
  if (id === null) throw new Error('The model row has no accessible name reference')
  const label = document.getElementById(id)
  if (!label || !row.contains(label)) throw new Error('The model label must be part of its row')
  return label.textContent
}

const renderLabel: ComponentProps<typeof ModelSelect>['renderSlot'] = (_name, _owner, options) => options?.fallback ?? null

const resolveText: ComponentProps<typeof ModelSelect>['resolveText'] = text => typeof text === 'string' ? text : text.en

const reasoning = {
  efforts: [
    { id: 'off', name: 'Off' },
    { id: 'low', name: 'Low' },
    { id: 'high', name: 'High' },
    { id: 'max', name: 'Max', description: 'Largest budget' },
  ],
  defaultEffort: 'high',
}

function state(overrides: Partial<ModelDirectoryState> = {}): ModelDirectoryState {
  return {
    current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    routable: true,
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{
        id: 'deepseek-v4-flash',
        name: 'DeepSeek-V4-Flash',
        description: 'Fast catalog description',
        reasoning,
      }],
    }],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
    ...overrides,
  }
}

function modelGroups(count: number): ModelDirectoryState['groups'] {
  const group = state().groups[0]!
  return [{ ...group, models: [
    ...group.models,
    ...Array.from({ length: Math.max(0, count - 1) }, (_, index) => ({
      id: `model-${index + 2}`, name: `Model ${index + 2}`,
    })),
  ].slice(0, count) }]
}

const scrollIntoView = vi.fn()
beforeEach(() => {
  scrollIntoView.mockClear()
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView })
  onTestFinished(() => {
    if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    else Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
  })
})

afterEach(cleanup)

function accountCatalog(modelIds: readonly string[]): ModelCatalog {
  return {
    default: { provider: 'yunshu', model: 'ys-1.0' },
    routableProviders: ['yunshu'],
    groups: [{ id: 'yunshu', name: 'Yunshu', models: modelIds.map(id => ({ id, name: id })) }],
    failures: [],
  }
}

function liveDirectory(models: () => Promise<RemoteResult<ModelCatalog>>) {
  const catalog = new ModelCatalogDirectory({ remote: { models: { catalog: models } } } as never)
  const directory = new ModelDirectory(
    async request => ({ ok: true, value: { selected: {
      provider: request.provider,
      model: request.model,
      ...request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort },
    } } }),
    brandString<SessionId>('live-models'),
    () => undefined,
    catalog,
    createSnapshotStore({ lastUsed: null, next: null }),
    () => true,
  )
  onTestFinished(() => { directory.dispose() })
  return {
    directory,
    load: () => { void directory.reload().catch(() => { /* displayed by the directory store */ }) },
  }
}

describe('ModelSelect purpose guidance', () => {
  it('uses the backend policy default consistently without changing an unavailable saved selection', async () => {
    const saved = { provider: 'backend', model: 'removed', reasoningEffort: 'max' }
    const preferred = { provider: 'backend', model: 'preferred', reasoningEffort: 'off' }
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      current: saved, routable: true, defaultSelection: preferred,
      groups: [{ id: 'backend', name: 'Backend', models: [
        { id: 'first', name: 'First catalog item' },
        { id: 'preferred', name: 'Admin choice', reasoning },
        { id: 'removed', name: 'Unavailable saved choice', executionCapabilities: { available: false } },
      ] }],
    }))
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: '选择模型，当前 Admin choice，推理等级 Off' })
    expect(trigger.textContent).toBe('Admin choiceOff')
    expect(select).not.toHaveBeenCalled()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    expect(screen.getByRole('menuitemradio', { name: 'Admin choice' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('menuitemradio', { name: 'First catalog item' }).getAttribute('aria-checked')).toBe('false')
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'Admin choice' }), { key: 'Escape' })
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    expect(screen.getByRole('menuitemradio', { name: 'Off' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }))
    await waitFor(() => { expect(select).toHaveBeenCalledWith({ ...preferred, reasoningEffort: 'high' }) })
    expect(directory.getSnapshot().current).toEqual(saved)
  })

  it('does not claim the backend default is current for an unlisted saved custom model', () => {
    const saved = { provider: 'backend', model: 'custom-unlisted', reasoningEffort: 'max' }
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      current: saved, routable: false, retainedEffort: 'Max',
      defaultSelection: { provider: 'backend', model: 'preferred', reasoningEffort: 'off' },
      groups: [{ id: 'backend', name: 'Backend', models: [{ id: 'preferred', name: 'Admin choice', reasoning }] }],
    }))
    const select = vi.fn()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: '后台默认模型' })
    expect(trigger.textContent).toBe('后台默认模型')
    fireEvent.click(trigger)
    expect(screen.getByRole('menuitemradio', { name: 'Admin choice' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByRole('menuitem', { name: /推理等级/ })).toBeNull()
    expect(screen.queryByText('custom-unlisted')).toBeNull()
    expect(directory.getSnapshot().current).toEqual(saved)
    expect(select).not.toHaveBeenCalled()
  })

  it('keeps an available manual selection instead of the backend policy default', () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      defaultSelection: { provider: 'backend', model: 'preferred' },
      groups: [...state().groups, { id: 'backend', name: 'Backend', models: [{ id: 'preferred', name: 'Admin choice' }] }],
    }))
    const select = vi.fn()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash，推理等级 High' })).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
  })

  it.each([false, true])('does not display a confirmed unavailable route as the effective model (default unavailable: %s)', (defaultUnavailable) => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      current: { provider: 'backend', model: 'offline' },
      defaultSelection: { provider: 'backend', model: 'preferred' },
      groups: [{ id: 'backend', name: 'Backend', models: [
        { id: 'offline', name: 'Unavailable manual choice', executionCapabilities: { available: false } },
        { id: 'preferred', name: 'Admin choice', executionCapabilities: { available: !defaultUnavailable } },
      ] }],
    }))
    const select = vi.fn()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    expect(screen.getByRole('button', { name: defaultUnavailable ? '后台默认模型' : '选择模型，当前 Admin choice' })).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
  })

  it('uses the backend default caption before loading and replaces it only with an advertised default', () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, groups: [], status: 'loading' }))
    const select = vi.fn()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    expect(screen.getByRole('button', { name: '后台默认模型' }).textContent).toBe('后台默认模型')
    act(() => { directory.set(state({ current: null,
      defaultSelection: { provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'off' } })) })
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4-Flash，推理等级 Off' })).toBeTruthy()
    act(() => { directory.set(state({ current: null, defaultSelection: { provider: 'backend', model: 'missing' } })) })
    expect(screen.getByRole('button', { name: '后台默认模型' })).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
  })

  it('renders backend text literally with complete accessible descriptions and independent clearing', () => {
    const badge = '标'.repeat(32)
    const description = '<b>' + '说'.repeat(493) + '</b>'
    const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, groups: [
      { id: 'yunshu-local', name: '云枢', models: [
        { id: 'yunshu-flash', name: 'Override', presentation: { badge, description } },
        { id: 'yunshu-flash-clear', name: 'Clear', description: 'Provider fallback', presentation: { badge: '', description: '' } },
        { id: 'deepseek-v4-pro', name: 'Badge only', presentation: { badge: '' } },
      ] },
    ] }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: zh['trigger.selectAria'] }))
    const row = screen.getByRole('menuitemradio', { name: 'Override' })
    expect(row.querySelector('b')).toBeNull()
    expect(row.getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)?.textContent))
      .toEqual([badge, description])
    expect(screen.getByRole('menuitemradio', { name: 'Clear' }).getAttribute('aria-describedby')).toBeNull()
    const inherited = screen.getByRole('menuitemradio', { name: 'Badge only' })
    expect(inherited.textContent).toBe('Badge only' + zh['guidance.reasoning'])
    expect(screen.queryByText(zh['guidance.flagship'])).toBeNull()
  })

  it.each(['zh', 'en'] as const)('shows flagship guidance with independent accessible names (%s)', async (locale) => {
    const copy = locale === 'zh' ? zh : en
    const translate: ComponentProps<typeof ModelSelect>['t'] = key => copy[key as keyof typeof copy] ?? key
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      current: null,
      groups: [
        { id: 'yunshu-local', name: '云枢', models: [
          { id: 'yunshu-flash', name: 'Yunshu Flash', reasoning },
          { id: 'deepseek-v4-pro', name: 'DeepSeek Pro' },
        ] },
        { id: 'custom', name: 'Custom', models: [
          { id: 'yunshu-flash', name: 'Custom Flash', description: '<b>Provider text</b>' },
          { id: 'unknown-fastest', name: 'Unknown Fastest' },
        ] },
      ],
    }))
    const select = vi.fn(async () => ({ ok: true as const, value: undefined }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={translate} />)
    fireEvent.click(screen.getByRole('button', { name: copy['trigger.selectAria'] }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.map(modelOptionName)).toEqual(['Yunshu Flash', 'DeepSeek Pro', 'Custom Flash', 'Unknown Fastest'])
    expect(screen.getAllByText(copy['guidance.flagship'])).toHaveLength(1)
    const flagship = screen.getByRole('menuitemradio', { name: 'Yunshu Flash' })
    const description = flagship.getAttribute('aria-describedby')!.split(' ').map(id => document.getElementById(id)?.textContent).join('\n')
    expect(description).toBe(`${copy['guidance.flagship']}\n${copy['guidance.yunshuFlash']}`)
    expect(screen.getByText('<b>Provider text</b>').querySelector('b')).toBeNull()
    expect(screen.getByText(copy['guidance.unspecified'])).toBeTruthy()
    expect(screen.getByText(copy['guidance.latency'])).toBeTruthy()
    await expect(`${rows.map(row => row.textContent).join('\n')}\n`).toMatchFileSnapshot(`./expected/model-guidance-${locale}.txt`)
    fireEvent.keyDown(flagship, { key: 'Enter' })
    fireEvent.click(flagship)
    await waitFor(() => { expect(select).toHaveBeenCalledWith({ provider: 'yunshu-local', model: 'yunshu-flash' }) })
  })

  it('shows reasoning speed guidance only in the advertised effort pane', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={createSnapshotStore(state())} load={vi.fn()} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    expect(screen.queryByText(zh['guidance.effort'])).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    expect(screen.getByText(zh['guidance.effort'])).toBeTruthy()
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Low', 'High', 'Max'])
  })
})

describe('ModelSelect live catalog', () => {
  it('shows newly available models when the menu reopens without a Host event', async () => {
    const initial = accountCatalog(['ys-1.0'])
    const models = vi.fn(async () => ({ ok: true as const, value: initial }))
    const { directory, load } = liveDirectory(models)
    await directory.load()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory.store} load={load} select={vi.fn()} t={t} />)
    const trigger = screen.getByRole('button', { name: '选择模型，当前 ys-1.0' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    await waitFor(() => { expect(directory.store.getSnapshot().status).toBe('ready') })
    const first = screen.getAllByRole('menuitemradio').map(modelOptionName).join('\n')
    expect(first).toBe('ys-1.0')
    fireEvent.click(trigger)
    models.mockResolvedValue({ ok: true, value: accountCatalog(['ys-1.0', 'deepseek-v4-flash']) })

    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    await screen.findByRole('menuitemradio', { name: 'deepseek-v4-flash' })
    const reopened = screen.getAllByRole('menuitemradio').map(modelOptionName).join('\n')
    expect(models).toHaveBeenCalledTimes(3)
    expect(directory.store.getSnapshot().current).toEqual({ provider: 'yunshu', model: 'ys-1.0' })
    await expect(`first open:\n${first}\n\nreopen:\n${reopened}\n`).toMatchFileSnapshot('./expected/catalog-reopen.txt')
  })

  it('keeps the last models visible after refresh failure and retries on demand', async () => {
    const models = vi.fn(async () => ({ ok: true as const, value: accountCatalog(['ys-1.0']) }))
    const { directory, load } = liveDirectory(models)
    await directory.load()
    models.mockRejectedValueOnce(new Error('catalog offline'))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory.store} load={load} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: '选择模型，当前 ys-1.0' }))
    const retry = await screen.findByRole('button', { name: '重试' })
    expect(screen.getByText('模型操作未完成，请重试')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    expect(screen.getByRole('menuitemradio', { name: 'ys-1.0' })).toBeTruthy()
    models.mockResolvedValue({ ok: true, value: accountCatalog(['ys-1.0', 'deepseek-v4-flash']) })

    fireEvent.click(retry)
    await screen.findByRole('menuitemradio', { name: 'deepseek-v4-flash' })
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    expect(screen.queryByText('模型操作未完成，请重试')).toBeNull()
    expect(models).toHaveBeenCalledTimes(3)
  })

  it('shows a provider refresh failure and retry before drilling into model choices', () => {
    const directory = createSnapshotStore(state({ failures: [
      { id: 'yunshu', name: 'Yunshu', message: 'catalog offline' },
    ] }))
    const load = vi.fn()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={load} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    expect(screen.getByText(/Yunshu.*模型列表暂时无法读取/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(load).toHaveBeenCalledTimes(2)
  })
})

describe('ModelSelect label slot', () => {
  it('distinguishes identical model names and ids by provider across all placements and restores labels on unload', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const sessionId = brandString<SessionId>('model-label')
    await runtime.sessions.add({ id: sessionId })
    const session = runtime.sessions.retainFor(runtime.ctx, sessionId)
    const groups = ['trusted', 'external'].map(id => ({
      id, name: `${id} gateway`, models: [{ id: 'same-model', name: 'Same model' }],
    }))
    const directory = createSnapshotStore(state({ groups, current: { provider: 'trusted', model: 'same-model' } }))
    const select = vi.fn(async (selection: ModelSelection) => {
      directory.update((snapshot) => { snapshot.current = selection })
      return { ok: true as const, value: undefined }
    })
    await runtime.root.declare({
      'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
      'conversation.input.model.options': { kind: 'list', scope: 'session' },
    }, ({ renderSlot, SessionProvider }) => <SessionProvider session={session}>
      <ModelSelect {...responsiveHooks()} locked={false} available directory={directory} load={vi.fn()}
        resolveText={resolveText} select={select} t={t} renderSlot={renderSlot} />
    </SessionProvider>)
    runtime.renderRoot()
    const trigger = screen.getByRole('button', { name: '选择模型，当前 Same model' })
    expect(trigger.textContent).toBe('Same model')
    const plugin = await runtime.mount({ inject: ['slots'], apply(ctx) {
      ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
        name: 'conversation.input.model.label',
      }, ({ provider, model, placement, selected }) => <span
        data-testid={`${placement}-${provider.id}`}
        data-selected={selected}
        title={provider.name}
      >{provider.id}: {model.name}</span>))
    } })
    expect(screen.getByTestId('trigger-trusted').textContent).toBe('trusted: Same model')
    expect(screen.getByTestId('trigger-trusted').title).toBe('trusted gateway')
    expect(trigger.querySelector('div')).toBeNull()
    fireEvent.click(trigger)
    expect(screen.getByTestId('menu-trusted').textContent).toBe('trusted: Same model')
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    expect(screen.getByTestId('option-trusted').getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId('option-external').getAttribute('data-selected')).toBe('false')
    const external = screen.getByRole('menuitemradio', { name: 'external: Same model' })
    expect(external.querySelector('[data-provider-id="external"][data-model-id="same-model"]')).toBeTruthy()
    expect(external.querySelector('div')).toBeNull()
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'trusted: Same model' }), { key: 'ArrowDown' })
    expect(document.activeElement).toBe(external)
    fireEvent.keyDown(external, { key: 'Tab' })
    await waitFor(() => { expect(screen.getByTestId('trigger-external')).toBeTruthy() })
    expect(select).toHaveBeenCalledWith({ provider: 'external', model: 'same-model' })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    await act(async () => { await plugin.dispose() })
    expect(runtime.slots.entries('conversation.input.model.label')).toHaveLength(0)
    expect(trigger.textContent).toBe('Same model')
    expect(trigger.querySelector('[data-provider-id="external"][data-model-id="same-model"]')).toBeTruthy()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Same model' + zh['guidance.unspecified'], 'Same model' + zh['guidance.unspecified']])
  })

  it('does not decorate loading or missing selections with a stale provider', () => {
    const directory = createSnapshotStore(state({ groups: [], status: 'loading' }))
    const renderSlot = vi.fn(() => null)
    render(<ModelSelect {...responsiveHooks()} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={vi.fn()} t={t} renderSlot={renderSlot} />)
    expect(renderSlot).not.toHaveBeenCalled()
    expect(document.querySelector('[data-provider-id]')).toBeNull()
    act(() => { directory.set(state({ groups: [] })) })
    expect(screen.getByRole('button', { name: '后台默认模型' })).toBeTruthy()
    expect(renderSlot).not.toHaveBeenCalled()
  })
})

describe('ModelSelect catalog badges', () => {
  const BADGE = { text: { en: 'New', zh: '新' }, tone: 'info' } as const
  const badged = () => state({
    current: { provider: 'deepseek-official', model: 'deepseek-flash' },
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-flash', name: 'DeepSeek-V4.1-Flash', badge: BADGE },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    }],
  })
  const chinese: ComponentProps<typeof ModelSelect>['resolveText'] = text => typeof text === 'string' ? text : text.zh ?? text.en

  it('places the badge before the trigger name and after names in the menus', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(badged())}
      load={vi.fn()} resolveText={chinese} select={vi.fn()} t={t} />)
    const trigger = screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4.1-Flash' })
    expect(trigger.textContent).toBe('新 DeepSeek-V4.1-Flash')
    expect(screen.getByText('新').getAttribute('data-tone')).toBe('info')
    fireEvent.click(trigger)
    const current = screen.getByRole('menuitem', { name: /^模型/ })
    expect(current.textContent).toContain('DeepSeek-V4.1-Flash 新')
    fireEvent.click(current)
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual([
      'DeepSeek-V4.1-Flash 新' + zh['guidance.general'], 'DeepSeek-V4-Pro' + zh['guidance.reasoning'],
    ])
  })

  it('hands the badge to a label contribution, which replaces the default rendering', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const sessionId = brandString<SessionId>('model-badge')
    await runtime.sessions.add({ id: sessionId })
    const session = runtime.sessions.retainFor(runtime.ctx, sessionId)
    await runtime.root.declare({
      'conversation.input.model.label': { kind: 'single', scope: 'session', inline: true },
    }, ({ renderSlot, SessionProvider }) => <SessionProvider session={session}>
      <ModelSelect locked={false} available directory={createSnapshotStore(badged())} load={vi.fn()} resolveText={chinese}
        select={vi.fn()} t={t} renderSlot={renderSlot} {...responsiveHooks()} />
    </SessionProvider>)
    runtime.renderRoot()
    await runtime.mount({ inject: ['slots'], apply(ctx) {
      ctx.slots.inject('conversation.input.model.label', () => ctx.slots.register({
        name: 'conversation.input.model.label',
      }, ({ model }) => <span>{model.name} [{model.badge?.tone ?? 'none'}]</span>))
    } })
    expect(screen.getByRole('button', { name: '选择模型，当前 DeepSeek-V4.1-Flash' }).textContent).toBe('DeepSeek-V4.1-Flash [info]')
    expect(screen.queryByText('新')).toBeNull()
  })
})

describe('ModelSelect reasoning effort', () => {
  it('renders effort names without descriptions and submits the effort as part of the session selection', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const select = vi.fn(async (selection: ModelSelection) => {
      directory.set(state({ current: selection }))
      return { ok: true as const, value: undefined }
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', {
      name: '选择模型，当前 DeepSeek-V4-Flash，推理等级 High',
    })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Low', 'High', 'Max'])
    expect(screen.queryByText('Largest budget')).toBeNull()

    fireEvent.click(screen.getByRole('menuitemradio', { name: /Max/ }))
    await waitFor(() => {
      expect(select).toHaveBeenCalledWith({
        provider: 'deepseek-official',
        model: 'deepseek-v4-flash',
        reasoningEffort: 'max',
      })
      expect(trigger.getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4-Flash，推理等级 Max')
      expect(document.activeElement).toBe(trigger)
    })
  })

  it('offers provider default only when the adapter does not configure a model default', () => {
    const directory = createSnapshotStore(state({
      groups: [{
        id: 'provider',
        name: 'Provider',
        models: [{
          id: 'model',
          name: 'Model',
          reasoning: { efforts: [{ id: 'standard', name: 'Standard' }] },
        }],
      }],
      current: { provider: 'provider', model: 'model' },
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', {
      name: '选择模型，当前 Model，推理等级 Default',
    }))
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Default', 'Standard'])
  })

  const withOff = (provider: string, defaultEffort: string): ModelDirectoryState['groups'] => [{
    id: provider,
    name: 'Provider',
    models: [{
      id: 'model',
      name: 'Model',
      reasoning: {
        efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        defaultEffort,
      },
    }],
  }]

  it.each([
    { provider: 'deepseek-official', defaultEffort: 'high', rows: ['Low', 'High'] },
    { provider: 'deepseek-account', defaultEffort: 'high', rows: ['Low', 'High'] },
    { provider: 'deepseek-official', defaultEffort: 'off', rows: ['Off', 'Low', 'High'] },
    { provider: 'gateway', defaultEffort: 'high', rows: ['Off', 'Low', 'High'] },
  ])('lists $rows for $provider with the model default $defaultEffort', ({ provider, defaultEffort, rows }) => {
    const directory = createSnapshotStore(state({
      groups: withOff(provider, defaultEffort),
      current: { provider, model: 'model' },
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: /^选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(rows)
  })

  it('names a saved off selection on a DeepSeek route without listing it', () => {
    const directory = createSnapshotStore(state({
      groups: withOff('deepseek-official', 'high'),
      current: { provider: 'deepseek-official', model: 'model', reasoningEffort: 'off' },
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: '选择模型，当前 Model，推理等级 Off' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.map(item => item.textContent)).toEqual(['Low', 'High'])
    expect(rows.map(item => item.getAttribute('aria-checked'))).toEqual(['false', 'false'])
  })

  it('opens model choices without exposing a saved route absent from the catalog', () => {
    const directory = createSnapshotStore(state({
      current: { provider: 'deepseek-official', model: 'removed-model' },
    }))
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', { name: '后台默认模型' })
    expect(trigger.textContent).toBe('后台默认模型')
    fireEvent.click(trigger)
    expect(screen.queryByRole('menuitem', { name: /推理等级/ })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: /模型/ })).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'removed-model' })).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })).toBeTruthy()
    expect(screen.getByText('Fast catalog description')).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
    expect(directory.getSnapshot().current).toEqual({ provider: 'deepseek-official', model: 'removed-model' })
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull()
  })

  it.each(['model', 'provider'])('hides the saved id and effort when the selected %s disappears', (removed) => {
    const directory = createSnapshotStore(state({ retainedEffort: 'High' }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={vi.fn()} t={t} />)
    expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toContain('DeepSeek-V4-Flash')
    act(() => { directory.update((snapshot) => {
      snapshot.groups = removed === 'provider' ? [] : snapshot.groups.map(group => ({ ...group, models: [] }))
      snapshot.routable = false
    }) })
    const trigger = screen.getByRole('button', { name: '后台默认模型' })
    expect(trigger.textContent).toBe('后台默认模型')
    expect(directory.getSnapshot().current).toEqual(state().current)
    fireEvent.click(trigger)
    expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
    fireEvent.keyDown(trigger, { key: 'Tab', shiftKey: true })
    expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull()
  })

  it.each([zh, en])('retains an unlisted saved model when no advertised default is available', (dictionary) => {
    const saved = { provider: 'deepseek-official', model: 'unlisted-custom' }
    const directory = createSnapshotStore(state({ current: saved, routable: false }))
    const select = vi.fn()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select}
      t={makeTranslate(dictionary, commonZh)} />)
    fireEvent.click(screen.getByRole('button', { name: dictionary['trigger.selectAria'] }))
    expect(screen.getByRole('note').textContent).toBe(dictionary['warning.savedSelectionUnlisted'])
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })).toBeTruthy()
    expect(directory.getSnapshot().current).toEqual(saved)
    expect(select).not.toHaveBeenCalled()
  })

  it.each(['loading', 'error', 'provider-error', 'unresolved'] as const)('does not label a %s as a missing saved selection', (kind) => {
    const directory = createSnapshotStore(state({ routable: kind === 'unresolved' ? null : false,
      current: { provider: 'deepseek-official', model: 'unlisted-custom' },
      status: kind === 'loading' || kind === 'error' ? kind : 'ready',
      ...kind === 'provider-error' ? { failures: [{ id: 'deepseek-official', name: 'DeepSeek', message: 'temporary read failure' }] } : {},
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: kind === 'loading' ? zh['trigger.loading'] : zh['trigger.selectAria'] }))
    expect(screen.queryByRole('note')).toBeNull()
  })

  it.each([null, state().current])('shows the backend default caption until a catalog selection is known (%j)', async (current) => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      current,
      routable: null,
      groups: [],
      status: 'loading',
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    expect(screen.getByRole('button', { name: '后台默认模型' }).textContent)
      .toContain('后台默认模型')
    directory.set(state())
    await waitFor(() => {
      expect(screen.getByRole('button', {
        name: '选择模型，当前 DeepSeek-V4-Flash，推理等级 High',
      })).toBeTruthy()
    })
  })

  it.each([false, true])('announces rejected selections with ownership guidance only for held writers (%s)', async (sessionInUse) => {
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    }]
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    const select = vi.fn(async () => {
      const error = sessionInUse
        ? new RemoteError('session/writer-held', 'writer held', { sessionId: brandString<SessionId>('owned') })
        : new RemoteError('session/model-unavailable', 'session already contains images', { provider: 'deepseek-official', model: 'deepseek-v4-pro' })
      directory.set(state({ groups, status: 'error', error: 'unrelated catalog refresh' }))
      return { ok: false as const, error }
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={vi.fn()} resolveText={resolveText}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', { name: /选择模型|当前/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const rejected = screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ })
    fireEvent.mouseMove(rejected)
    fireEvent.click(rejected)
    const toast = await screen.findByRole('alert')
    expect(document.activeElement).toBe(trigger)
    expect(toast.textContent).toBe(sessionInUse
      ? zh['error.sessionInUse']
      : '模型操作未完成，请重试')
    // The selection failure does not render the in-menu load strip (no Retry).
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    fireEvent.keyDown(trigger, { key: 'Tab' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
  })

  it('spins on the trigger and the chosen model row until the selection settles, across pane changes', async () => {
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    }]
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    let settle!: () => void
    const select = vi.fn((selection: ModelSelection) => {
      directory.set(state({ groups, status: 'selecting', pending: selection }))
      return new Promise<{ ok: true; value: undefined }>((resolve) => {
        settle = () => {
          directory.set(state({ groups, current: selection }))
          resolve({ ok: true, value: undefined })
        }
      })
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={select} t={t} />)
    const spinners = () => document.querySelectorAll('[data-state="ongoing"]')

    const trigger = screen.getByRole('button', { name: /选择模型|当前/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ }))
    expect(spinners()).toHaveLength(2)
    expect(screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ }).querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(trigger.querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(trigger.getAttribute('aria-busy')).toBe('true')

    // Leaving the pane unmounts the row; the trigger keeps the feedback.
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    expect(spinners()).toHaveLength(1)
    expect(trigger.querySelector('[data-state="ongoing"]')).not.toBeNull()

    await act(async () => { settle() })
    expect(spinners()).toHaveLength(0)
    expect(trigger.getAttribute('aria-busy')).toBe('false')
  })

  it('spins on the chosen effort row only', () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const select = vi.fn((selection: ModelSelection) => {
      directory.set(state({ status: 'selecting', pending: selection }))
      return new Promise<undefined>(() => {})
    })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={select} t={t} />)

    fireEvent.click(screen.getByRole('button', { name: /选择模型|当前/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Max/ }))
    expect(screen.getAllByRole('menuitemradio')
      .filter(row => row.querySelector('[data-state="ongoing"]') !== null)
      .map(row => row.getAttribute('aria-label') ?? row.textContent)).toEqual(['Max'])
  })

  it('anchors the body portal with CSS and closes only on truly-outside mousedown', () => {
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    onTestFinished(() => { measure.mockRestore() })
    const { container } = render(<ModelSelect {...responsiveHooks({ portal: Portal })} renderSlot={renderLabel}
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    const menu = screen.getByRole('menu')
    // Outside the composer subtree — column overflow clips cannot crop it.
    expect(container.contains(menu)).toBe(false)
    expect(document.body.contains(menu)).toBe(true)
    const anchor = trigger.style.getPropertyValue('--dsh-model-anchor')
    expect(anchor).toMatch(/^--dsh-model-/)
    expect(menu.style.getPropertyValue('--dsh-model-anchor')).toBe(anchor)
    expect(menu.style.left).toBe('')
    expect(menu.style.top).toBe('')
    expect(measure).not.toHaveBeenCalled()
    // Interactions inside the trigger subtree or the portaled card stay open;
    // presses on the card keep focus where it is.
    expect(fireEvent.mouseDown(menu)).toBe(false)
    expect(fireEvent.mouseDown(trigger)).toBe(false)
    fireEvent.blur(trigger, { relatedTarget: menu })
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('renders no Agent-bound control for an addressed subagent session', () => {
    const load = vi.fn()
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available={false}
      directory={createSnapshotStore(state())}
      load={load} resolveText={resolveText}
      select={vi.fn().mockResolvedValue(undefined)}
      t={t}
    />)

    expect(screen.queryByRole('button')).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })
})

describe('ModelSelect keyboard walk', () => {
  function mountOpen() {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()} resolveText={resolveText}
      select={select}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    return select
  }

  it.each([1, 5])(
    'retains menu keyboard focus on a mobile device with %i models without automatically focusing search',
    async (modelCount) => {
      const select = vi.fn()
      render(<ModelSelect {...responsiveHooks({ mobile: true })} renderSlot={renderLabel} locked={false} available
        directory={createSnapshotStore(state({ groups: modelGroups(modelCount) }))}
        load={vi.fn()} resolveText={resolveText} select={select} t={t}
      />)
      const trigger = screen.getByRole('button', { name: /选择模型/ })
      fireEvent.click(trigger)
      expect(document.activeElement).toBe(trigger)

      const modelCell = screen.getByRole('menuitem', { name: /^模型/ })
      const effortCell = screen.getByRole('menuitem', { name: /推理等级/ })
      fireEvent.keyDown(trigger, { key: 'ArrowDown' })
      fireEvent.keyDown(modelCell, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(effortCell)
      fireEvent.keyDown(effortCell, { key: 'Tab' })
      const high = screen.getByRole('menuitemradio', { name: 'High' })
      const max = screen.getByRole('menuitemradio', { name: /Max/ })
      expect(document.activeElement).toBe(high)
      fireEvent.keyDown(high, { key: 'ArrowDown' })
      expect(document.activeElement).toBe(max)
      fireEvent.keyDown(max, { key: 'Escape' })

      const restoredEffortCell = screen.getByRole('menuitem', { name: /推理等级/ })
      expect(document.activeElement).toBe(restoredEffortCell)
      fireEvent.keyDown(restoredEffortCell, { key: 'ArrowUp' })
      const restoredModelCell = screen.getByRole('menuitem', { name: /^模型/ })
      expect(document.activeElement).toBe(restoredModelCell)
      fireEvent.keyDown(restoredModelCell, { key: 'Tab' })
      const model = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
      expect(document.activeElement).toBe(model)
      if (modelCount > 4) {
        const search = screen.getByRole('searchbox')
        expect(document.activeElement).not.toBe(search)
        fireEvent.keyDown(model, { key: 'ArrowDown' })
        expect(document.activeElement).toBe(search)
      } else {
        expect(screen.queryByRole('searchbox')).toBeNull()
      }
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /^模型/ }))
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
      expect(screen.queryByRole('menu')).toBeNull()
      await waitFor(() => { expect(document.activeElement).toBe(trigger) })
      expect(select).not.toHaveBeenCalled()
    },
  )

  it.each(['model', 'effort'])('prevents button mousedown defaults in the %s pane without selecting it', (pane) => {
    const select = mountOpen()
    const cell = screen.getByRole('menuitem', { name: pane === 'model' ? /^模型/ : /推理等级/ })
    expect(fireEvent.mouseDown(cell.firstElementChild!)).toBe(false)
    fireEvent.click(cell)
    const rows = screen.getAllByRole('menuitemradio')
    const focused = document.activeElement
    expect(fireEvent.mouseDown(rows[0]!.firstElementChild!)).toBe(false)
    fireEvent.mouseUp(screen.getByRole('menu'))
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(focused!, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: pane === 'model' ? /^模型/ : /推理等级/ }))
  })

  it('keeps focus and the card open when non-focusable model pane content is pressed', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(5) }))}
      load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const search = screen.getByRole('searchbox')
    const heading = document.querySelector<HTMLElement>('[data-menu-group-heading]')!
    // false = preventDefault ran, so the browser keeps focus where it was.
    expect(fireEvent.mouseDown(heading)).toBe(false)
    expect(fireEvent.mouseDown(screen.getAllByRole('menu')[0]!)).toBe(false)
    // Text inputs keep their default so the caret can still be placed.
    expect(fireEvent.mouseDown(search)).toBe(true)
    expect(screen.getAllByRole('menu').length).toBeGreaterThan(0)
  })

  it('keeps presses and search acceptance working on a page of another window', () => {
    // A script-isolated plugin runs in its own window while its menu belongs to the page.
    const frame = document.createElement('iframe')
    document.body.append(frame)
    onTestFinished(() => { frame.remove() })
    const page = frame.contentDocument!
    expect(page.defaultView!.Element).not.toBe(Element)
    // jsdom implements no scrolling; the page's elements need the same stub as this window's.
    Object.defineProperty(page.defaultView!.Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks({ portal: createDocumentPortal(page) })} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(5) }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t}
    />, { container: page.body.appendChild(page.createElement('div')) })
    const view = within(page.body)
    fireEvent.click(view.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(view.getByRole('menuitem', { name: /^模型/ }))
    // false = preventDefault ran, so the browser keeps focus where it was.
    expect(fireEvent.mouseDown(page.querySelector<HTMLElement>('[data-menu-group-heading]')!)).toBe(false)
    const search = view.getByRole('searchbox')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'model-2' })
  })

  it('↑↓ walk the rows of the shown pane, wrapping, and stay open', () => {
    mountOpen()
    // The trigger holds focus while the menu opens: the first forward step
    // enters at the first cell instead of skipping it. false = preventDefault ran.
    const cells = screen.getAllByRole('menuitem')
    expect(fireEvent.keyDown(cells[0]!, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(cells[0])

    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.map(row => row.getAttribute('aria-label') ?? row.textContent)).toEqual(['Low', 'High', 'Max'])
    // The pane opens on its checked row, so walking starts from High.
    fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[2])
    fireEvent.keyDown(rows[2]!, { key: 'ArrowDown' }) // wraps to the top
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(rows[0]!, { key: 'ArrowUp' }) // wraps to the bottom
    expect(document.activeElement).toBe(rows[2])
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('Tab settles the focused row like Enter and closes the menu', async () => {
    const select = mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    const rows = screen.getAllByRole('menuitemradio')
    fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' }) // High → Max
    expect(fireEvent.keyDown(rows[2]!, { key: 'Tab' })).toBe(false)
    expect(select).toHaveBeenCalledWith({
      provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max',
    })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  })

  it('Shift+Tab leaves a drilled pane and then closes, like Escape', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(fireEvent.keyDown(rows[0]!, { key: 'Tab', shiftKey: true })).toBe(false)
    // Back on the drilled cell, then closed on the second press.
    const cells = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(cells[1])
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(cells[1]!, { key: 'Tab', shiftKey: true })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Tab with the keyboard still on the trigger enters the menu at the value in use', () => {
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    expect(fireEvent.keyDown(trigger, { key: 'Tab' })).toBe(false)
    // The root pane's first cell carries the current selection.
    const cells = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(cells[0])
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('a backward step from outside the list enters at the last row, and a closed menu leaves Tab native', () => {
    mountOpen()
    const [modelRow, effortRow] = screen.getAllByRole('menuitem')
    expect(fireEvent.keyDown(modelRow!, { key: 'ArrowUp' })).toBe(false)
    expect(document.activeElement).toBe(effortRow)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(fireEvent.keyDown(trigger, { key: 'Tab' })).toBe(true)
  })

  it('hands a drilled pane the focus its unmounted cell left behind, on the value in use', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    const rows = screen.getAllByRole('menuitemradio')
    // The fixture's model defaults to the High effort: the checked row is where
    // the keyboard lands, not the top of the list.
    expect(rows[1]!.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(rows[1])
    // The walk continues from there.
    fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[2])
  })

  it('keeps the card navigable when a pane has no rows, and leaves a retry its Tab', () => {
    const load = vi.fn()
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      groups: [], failures: [], status: 'error', error: 'catalog down',
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={directory}
      load={load} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: '后台默认模型' })
    fireEvent.click(trigger)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    const retry = screen.getByRole('button', { name: '重试' })
    expect(fireEvent.mouseDown(retry)).toBe(false)
    fireEvent.click(retry)
    expect(load).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('group', { name: '模型与推理等级' })).toBeTruthy()
    retry.focus()
    // A control that is not a row keeps the browser's traversal.
    expect(fireEvent.keyDown(retry, { key: 'Tab' })).toBe(true)
    fireEvent.keyDown(retry, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull()
  })

  it('focuses the checked model in a small catalog', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows[0]!.getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(rows[0])
  })

  it('Escape returns to the root pane with the keyboard on the cell that drilled in', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    const rows = screen.getAllByRole('menuitemradio')
    fireEvent.keyDown(rows[0]!, { key: 'Escape' })
    // The root pane is back with its two cells.
    const cells = screen.getAllByRole('menuitem')
    // Back on the drilled cell, so the next keystroke still reaches the menu.
    expect(document.activeElement).toBe(cells[1])
    expect(screen.getByRole('menu')).toBeTruthy()
    // A second Escape closes back to the trigger.
    fireEvent.keyDown(cells[1]!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Escape from the model list lands back on the model cell', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    fireEvent.keyDown(screen.getAllByRole('menuitemradio')[0]!, { key: 'Escape' })
    const cells = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(cells[0])
  })

  it('focuses the first row when no model is checked in a small catalog', () => {
    // The session runs a model the catalog no longer lists: no row is checked.
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel}
      locked={false}
      available
      directory={createSnapshotStore(state({ current: { provider: 'gone', model: 'gone' } }))}
      load={vi.fn()} resolveText={resolveText}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: '后台默认模型' }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.every(row => row.getAttribute('aria-checked') === 'false')).toBe(true)
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.activeElement).toBe(rows[0])
  })
})

describe('ModelSelect catalog size', () => {
  it.each([0, 1, 4, 5])('shows search only above four models (%i models)', (count) => {
    const groups = modelGroups(count)
    const current = { provider: 'deepseek-official', model: count > 1 ? 'model-2' : 'deepseek-v4-flash' }
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={createSnapshotStore(state({ groups, current }))}
      load={vi.fn()} select={vi.fn()} t={t} />)
    const trigger = screen.getByRole('button', { name: count === 0 ? '后台默认模型' : /选择模型，当前/ })
    fireEvent.click(trigger)
    if (count > 0) fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const rows = screen.queryAllByRole('menuitemradio')
    expect(rows).toHaveLength(count)
    if (count > 4) {
      const search = screen.getByRole('searchbox')
      expect(search).toBeInstanceOf(HTMLInputElement)
      expect(document.activeElement).toBe(search)
      expect(search.getAttribute('aria-activedescendant')).toBe(rows[1]!.id)
      expect(rows.every(row => row.tabIndex === -1)).toBe(true)
    } else {
      expect(screen.queryByRole('searchbox')).toBeNull()
      expect(document.activeElement).toBe(count === 0 ? trigger : rows[count > 1 ? 1 : 0])
      expect(rows.every(row => row.tabIndex === 0)).toBe(true)
    }
    if (count === 0) expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
  })

  it.each([0, 1, 4, 5])('opens an unselected %i-model catalog on search or its first row', (count) => {
    render(<ModelSelect resolveText={resolveText} {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(count), current: null }))}
      load={vi.fn()} select={vi.fn()} t={t} />)
    const trigger = screen.getByRole('button', { name: '后台默认模型' })
    fireEvent.click(trigger)
    const rows = screen.queryAllByRole('menuitemradio')
    expect(rows).toHaveLength(count)
    expect(rows.every(row => row.getAttribute('aria-checked') === 'false')).toBe(true)
    expect(document.activeElement).toBe(count > 4 ? screen.getByRole('searchbox') : rows[0] ?? trigger)
    if (count <= 4) expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it.each([true, false])('clears search and restores focus across 5 → 4 → 5 models (checked: %s)', (checked) => {
    const current = { provider: 'deepseek-official', model: checked ? 'model-3' : 'removed' }
    const directory = createSnapshotStore(state({ groups: modelGroups(5), current }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: checked ? /选择模型，当前/ : '后台默认模型' }))
    if (checked) fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'Model 5' } })
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1)
    expect(screen.getByRole('searchbox')).toBe(search)
    expect(document.activeElement).toBe(search)

    act(() => { directory.set(state({ groups: modelGroups(4), current })) })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull()
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows).toHaveLength(4)
    expect(document.activeElement).toBe(rows[checked ? 2 : 0])

    act(() => { directory.set(state({ groups: modelGroups(5), current })) })
    const restored = screen.getByRole('searchbox')
    expect(restored.getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(restored)
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(5)
    expect(restored.getAttribute('aria-activedescendant'))
      .toBe(screen.getAllByRole('menuitemradio')[checked ? 2 : 0]!.id)
  })

  it('moves actual row focus with arrows, leaves Enter native, and selects with Tab in a small catalog', async () => {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(4), current: { provider: 'deepseek-official', model: 'model-2' } }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(document.activeElement).toBe(rows[1])
    expect(fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(rows[2])
    fireEvent.keyDown(rows[2]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[3])
    fireEvent.keyDown(rows[3]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(rows[0]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows[3])
    fireEvent.keyDown(rows[3]!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(rows[2])
    expect(rows[2]!.hasAttribute('data-highlighted')).toBe(true)
    expect(fireEvent.keyDown(rows[2]!, { key: 'Enter' })).toBe(true)
    expect(fireEvent.keyDown(rows[2]!, { key: 'ArrowLeft' })).toBe(true)
    expect(document.activeElement).toBe(rows[2])
    expect(select).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(rows[2]!, { key: 'Tab' })).toBe(false)
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'model-3' })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull()
    expect(trigger.hasAttribute('data-selection-focus')).toBe(true)
  })

  it('keeps Tab selection available after hovering a small-catalog row', async () => {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(state({ groups: modelGroups(4) }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t} {...responsiveHooks()} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const row = screen.getByRole('menuitemradio', { name: 'Model 3' })
    fireEvent.mouseMove(row)
    expect(document.activeElement).toBe(row)
    expect(row.hasAttribute('data-highlighted')).toBe(true)
    expect(fireEvent.keyDown(row, { key: 'Tab' })).toBe(false)
    expect(select).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'model-3' })
    await waitFor(() => { expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull() })
  })

  it.each(['Escape', 'Tab'])('leaves a small model pane with %s and returns to its root cell', (key) => {
    const select = vi.fn()
    render(<ModelSelect renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(state({ groups: modelGroups(4) }))}
      load={vi.fn()} resolveText={resolveText} select={select} t={t} {...responsiveHooks()} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const row = screen.getAllByRole('menuitemradio')[0]!
    expect(fireEvent.keyDown(row, { key, shiftKey: key === 'Tab' })).toBe(false)
    const cell = screen.getByRole('menuitem', { name: /^模型/ })
    expect(document.activeElement).toBe(cell)
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(cell, { key, shiftKey: key === 'Tab' })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('ModelSelect search', () => {
  it('clears search when reopening an unselected large catalog', () => {
    render(<ModelSelect resolveText={resolveText} {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
      directory={createSnapshotStore(state({ groups: modelGroups(5), current: null }))}
      load={vi.fn()} select={vi.fn()} t={t} />)
    const trigger = screen.getByRole('button', { name: '后台默认模型' })
    fireEvent.click(trigger)
    const search = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: 'zzzz' } })
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull()
    fireEvent.click(trigger)
    expect(screen.getByRole('searchbox').getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(screen.getByRole('searchbox'))
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(5)
  })

  it('hides empty provider headings and announces an empty catalog', () => {
    const directory = createSnapshotStore(state({ groups: [
      ...state().groups, { id: 'empty', name: 'Empty Provider', models: [] },
    ] }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    expect(screen.queryByRole('group', { name: 'Empty Provider' })).toBeNull()
    act(() => { directory.set(state({ groups: [] })) })
    expect(screen.getByRole('status').textContent).toBe(zh['empty.models'])
    expect(screen.getByRole('status').closest('[role="menu"]')).toBeNull()
  })

  it.each(['Enter', 'Tab'])('returns focus silently after %s accepts the current model, without suppressing later focus', async (key) => {
    const select = vi.fn()
    render(<>
      <button type="button">Outside</button>
      <ModelSelect renderSlot={renderLabel} locked={false} available directory={createSnapshotStore(state({ groups: modelGroups(5) }))}
        load={vi.fn()} resolveText={resolveText} select={select} t={t} {...responsiveHooks()} />
    </>)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    fireEvent.keyDown(screen.getByRole('searchbox'), { key })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    expect(trigger.hasAttribute('data-selection-focus')).toBe(true)
    expect(select).not.toHaveBeenCalled()
    act(() => { screen.getByRole('button', { name: 'Outside' }).focus() })
    expect(trigger.hasAttribute('data-selection-focus')).toBe(false)
    act(() => { trigger.focus() })
    expect(trigger.hasAttribute('data-selection-focus')).toBe(false)
  })

  it.each(['Enter', 'Tab'])('keeps typing focus while arrows wrap across groups and %s accepts the highlight', async (key) => {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    const directory = createSnapshotStore(state({
      current: { provider: 'deepseek-official', model: 'beta' },
      groups: [
        { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }] },
        { id: 'other', name: 'Other', models: [
          { id: 'delta', name: 'Delta' }, { id: 'epsilon', name: 'Epsilon' }, { id: 'gamma', name: 'Gamma' },
        ] },
      ],
    }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={select} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const search = screen.getByRole('searchbox')
    expect(search).toBeInstanceOf(HTMLInputElement)
    const [alpha, beta, delta, epsilon, gamma] = screen.getAllByRole('menuitemradio')
    expect(search.getAttribute('aria-activedescendant')).toBe(beta!.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(delta!.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(epsilon!.id)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(search.getAttribute('aria-activedescendant')).toBe(alpha!.id)
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    expect(gamma!.hasAttribute('data-highlighted')).toBe(true)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(scrollIntoView.mock.instances.at(-1)).toBe(gamma)
    expect(fireEvent.keyDown(search, { key: 'ArrowLeft' })).toBe(true)
    expect(fireEvent.keyDown(search, { key: 'ArrowRight' })).toBe(true)
    fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true })
    expect(search.getAttribute('aria-activedescendant')).toBe(gamma!.id)
    fireEvent.change(search, { target: { value: 'alp' } })
    expect(search.getAttribute('aria-activedescendant')).toBe(screen.getByRole('menuitemradio', { name: 'Alpha' }).id)
    fireEvent.change(search, { target: { value: 'zzzz' } })
    expect(search.hasAttribute('aria-activedescendant')).toBe(false)
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(select).not.toHaveBeenCalled()
    expect(fireEvent.keyDown(search, { key: 'Tab' })).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    const restored = screen.getAllByRole('menuitemradio')
    expect(search.getAttribute('aria-activedescendant')).toBe(restored[0]!.id)
    fireEvent.mouseMove(restored[4]!)
    expect(search.getAttribute('aria-activedescendant')).toBe(restored[4]!.id)
    expect(document.activeElement).toBe(search)
    fireEvent.keyDown(search, { key })
    expect(select).toHaveBeenCalledWith({ provider: 'other', model: 'gamma' })
    await waitFor(() => { expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull() })
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    expect(trigger.hasAttribute('data-selection-focus')).toBe(true)
  })

  it('filters model names fuzzily, hides empty groups, clears on reopening, and selects a result', async () => {
    const directory = createSnapshotStore(state({ groups: [
      ...modelGroups(4),
      { id: 'other', name: 'Other', models: [{ id: 'gemini', name: 'Gemini Flash' }] },
    ] }))
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
      resolveText={resolveText} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const search = screen.getByRole('searchbox')
    expect(document.activeElement).toBe(search)
    expect(search.closest('[role="menu"]')).toBeNull()
    expect(fireEvent.keyDown(search, { key: 'ArrowDown', isComposing: true })).toBe(true)
    expect(document.activeElement).toBe(search)
    fireEvent.change(search, { target: { value: '  GMFL  ' } })
    expect(screen.getAllByRole('menuitemradio').map(modelOptionName)).toEqual(['Gemini Flash'])
    expect(screen.getByRole('searchbox')).toBe(search)
    expect(document.activeElement).toBe(search)
    expect(screen.queryByRole('group', { name: 'DeepSeek' })).toBeNull()
    expect(trigger.textContent).toContain('DeepSeek-V4-Flash')
    fireEvent.change(search, { target: { value: 'zzzz' } })
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('没有匹配的模型。')
    expect(status.closest('[role="menu"]')).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(fireEvent.keyDown(search, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(search)
    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }))
    expect(search.getAttribute('value')).toBe('')
    expect(document.activeElement).toBe(search)
    expect(screen.queryByRole('button', { name: '清除搜索' })).toBeNull()
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(5)
    fireEvent.change(search, { target: { value: 'gmfl' } })
    fireEvent.keyDown(search, { key: 'Escape' })
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    expect(screen.getByRole('searchbox').getAttribute('value')).toBe('')
    const reopened = screen.getByRole('searchbox')
    fireEvent.change(reopened, { target: { value: 'gmfl' } })
    const row = screen.getByRole('menuitemradio', { name: 'Gemini Flash' })
    expect(screen.getByRole('menu', { name: '模型' }).contains(row)).toBe(true)
    fireEvent.keyDown(reopened, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(reopened)
    expect(reopened.getAttribute('aria-activedescendant')).toBe(row.id)
    fireEvent.keyDown(reopened, { key: 'Tab' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select).toHaveBeenCalledWith({ provider: 'other', model: 'gemini' })
  })
})

it('hides the inherited effort until a listed model is selected', async () => {
  const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, routable: false, retainedEffort: 'High' }))
  render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
    locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
  const trigger = screen.getByRole('button', { name: '后台默认模型' })
  expect(trigger.hasAttribute('disabled')).toBe(false)
  await expect(`${trigger.textContent}\n`).toMatchFileSnapshot('./expected/unselected-model.txt')
  expect(trigger.textContent).not.toContain('High')
  fireEvent.click(trigger)
  expect(screen.queryByRole('menuitem', { name: /模型/ })).toBeNull()
  expect(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })).toBeTruthy()
  expect(screen.queryByRole('searchbox')).toBeNull()
  const row = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
  expect(document.activeElement).toBe(row)
  fireEvent.keyDown(row, { key: 'Escape' })
  expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull()
  fireEvent.click(trigger)
  expect(screen.queryByRole('searchbox')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' }))
})


it('places account and official models before third-party models', async () => {
  const groups = ['custom', 'deepseek-official', 'deepseek-account', 'another'].map(id => ({
    id, name: id, models: [1, 2].map(index => ({ id: `${id}-${index}`, name: `${id}-${index}` })),
  }))
  const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, groups }))
  render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
    locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: '后台默认模型' }))
  const names = screen.getAllByRole('menuitemradio').map(modelOptionName)
  expect(names).toEqual([
    'deepseek-account-1', 'deepseek-account-2', 'deepseek-official-1', 'deepseek-official-2',
    'custom-1', 'custom-2', 'another-1', 'another-2',
  ])
  expect(groups.map(group => group.id)).toEqual(['custom', 'deepseek-official', 'deepseek-account', 'another'])
  await expect(`${names.join('\n')}\n`).toMatchFileSnapshot('./expected/account-first.txt')
})

it.each([en, zh])('localizes the account group while preserving external names', (copy) => {
  const groups = ['deepseek-account', 'custom'].map(id => ({
    id, name: id === 'deepseek-account' ? 'DeepSeek Account' : 'My Gateway',
    models: [{ id: 'model', name: 'Model' }],
  }))
  render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available
    directory={createSnapshotStore(state({ current: null, groups }))}
    load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={key => key in copy ? copy[key as keyof typeof copy] : key} />)
  fireEvent.click(screen.getByRole('button', { name: copy['trigger.selectAria'] }))
  expect(screen.getByRole('group', { name: copy['provider.account'] })).toBeTruthy()
  expect(screen.getByRole('group', { name: 'My Gateway' })).toBeTruthy()
})

it('restores the account model name after login without changing the saved route', () => {
  const groups = [{ id: 'deepseek-account', name: 'DeepSeek Account', models: [
    { id: 'deepseek-flash', name: 'DeepSeek Flash', reasoning },
  ] }]
  const selected = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }
  const directory = createSnapshotStore(state({ current: selected, groups, retainedEffort: 'High' }))
  render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} locked={false} available directory={directory} load={vi.fn()}
    resolveText={resolveText} select={vi.fn()} t={t} />)
  expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toBe('DeepSeek FlashHigh')
  act(() => { directory.update((snapshot) => { snapshot.groups = []; snapshot.routable = false }) })
  expect(screen.getByRole('button', { name: '后台默认模型' }).textContent).toBe('后台默认模型')
  act(() => { directory.update((snapshot) => { snapshot.groups = groups; snapshot.routable = true }) })
  expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toBe('DeepSeek FlashHigh')
  expect(directory.getSnapshot().current).toEqual(selected)
})


describe('declared model capability guidance', () => {
  it('keeps legacy policy copy visible and lets the user reset a saved High on the same model', async () => {
    const directory = createSnapshotStore(state({ current: { provider: 'plain', model: 'plain', reasoningEffort: 'high' },
      retainedEffort: 'High', groups: [{ id: 'plain', name: 'Plain', models: [{ id: 'plain', name: 'Plain Model',
        presentation: { description: '' }, reasoning, inputModalities: ['text'],
        textCapabilities: { tools: false, vision: false, reasoning: false, stream: true, maxInputTokens: 32768 } }] }] }))
    const select = vi.fn(async () => ({ ok: true as const, value: undefined }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: /选择模型，当前 Plain Model/ })
    expect(trigger.textContent).toContain('high')
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    expect(screen.queryByRole('menuitemradio', { name: 'High' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default' }))
    await waitFor(() => { expect(select).toHaveBeenCalledWith({ provider: 'plain', model: 'plain' }) })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const row = screen.getByRole('menuitemradio', { name: 'Plain Model' })
    expect(row.textContent).toContain(zh['guidance.textOnly'])
    expect(row.textContent).toContain(zh['guidance.noTools'])
    expect(row.textContent).toContain('32,768')
  })

  it('renders distinct per-route support, unverified and unavailable facts without inventing reasoning choices', () => {
    const directory = createSnapshotStore(state({ current: { provider: 'v2', model: 'mixed' }, groups: [{ id: 'v2', name: 'V2', models: [{
      id: 'mixed', name: 'Mixed', presentation: { description: '' }, reasoning,
      textCapabilities: { schemaVersion: 2, revision: 'probe-v1', tools: false, vision: true, reasoning: true,
        stream: true, maxInputTokens: 32000, verification: { tools: 'unverified', vision: 'supported', reasoning: 'supported' },
        operationalStatus: 'fixed_lane_unavailable', reasoningMode: 'always_on' },
      executionCapabilities: { available: false, vision: true, reasoning: true },
    }] }] }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: '后台默认模型' }))
    expect(screen.queryByRole('menuitem', { name: /推理等级/ })).toBeNull()
    const row = screen.getByRole('menuitemradio', { name: 'Mixed' })
    expect(row.getAttribute('aria-checked')).toBe('false')
    expect(row.textContent).toContain(zh['guidance.tools.unverified'])
    expect(row.textContent).toContain(zh['guidance.vision.supported'])
    expect(row.textContent).toContain(zh['guidance.reasoningAlwaysOn'])
    expect(row.textContent).toContain(zh['guidance.routeUnavailable'])
    expect(row.textContent).not.toContain(zh['guidance.noTools'])
    expect(row.textContent).not.toContain(zh['guidance.tools.unsupported'])
  })

  it('shows an image-only temporary outage independently from unverified facts and whole-route availability', () => {
    const directory = createSnapshotStore(state({ current: { provider: 'v2', model: 'partial' }, groups: [{ id: 'v2', name: 'V2', models: [{
      id: 'partial', name: 'Partial', textCapabilities: { schemaVersion: 2, tools: true, vision: false, reasoning: true, stream: true, maxInputTokens: 32000,
        verification: { tools: 'supported', vision: 'unverified', reasoning: 'unverified' }, operationalStatus: 'available',
        visionConfig: { verifiedTransports: [], verifiedMimeTypes: [], billing: 'input_tokens', operationalStatus: 'temporarily_unavailable' } },
      executionCapabilities: { available: true, tools: true, vision: false, visionUnavailable: true },
    }] }] }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型，当前 Partial/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const row = screen.getByRole('menuitemradio', { name: 'Partial' })
    expect(row.textContent).toContain(zh['guidance.visionTemporarilyUnavailable'])
    expect(row.textContent).toContain(zh['guidance.vision.unverified'])
    expect(row.textContent).not.toContain(zh['guidance.vision.unsupported'])
    expect(row.textContent).not.toContain(zh['guidance.routeUnavailable'])
  })

  it('shows an independent route outage when selecting a model fails', async () => {
    const directory = createSnapshotStore(state({ groups: [{ id: 'new', name: 'New', models: [{ id: 'offline', name: 'Offline' }] }] }))
    const select = vi.fn(async () => ({ ok: false as const, error: new RemoteError('session/model-capability-invalid', 'private route details', { reason: 'MODEL_ROUTE_UNAVAILABLE' as const }) }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: '后台默认模型' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Offline' }))
    await waitFor(() => { expect(screen.getByText(zh['error.routeUnavailable'])).toBeTruthy() })
    expect(screen.queryByText(zh['error.action'])).toBeNull()
  })

  it('offers always-on declared effort strengths and Auto without adding Off or materializing its schema default', async () => {
    const directory = createSnapshotStore(state({ current: { provider: 'v2', model: 'always', reasoningEffort: 'low' }, groups: [{ id: 'v2', name: 'V2', models: [{
      id: 'always', name: 'Always', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'off', name: 'Off' }], defaultEffort: 'high' },
      textCapabilities: { schemaVersion: 2, tools: true, vision: true, reasoning: true, stream: true, maxInputTokens: 32000,
        verification: { tools: 'supported', vision: 'supported', reasoning: 'unverified' }, reasoningMode: 'always_on',
        reasoningControls: { type: 'object', properties: { reasoning_effort: { type: 'string', enum: ['low', 'high'], default: 'high' } }, additionalProperties: false } },
      executionCapabilities: { available: true, tools: true, vision: true },
    }] }] }))
    const select = vi.fn(async () => ({ ok: true as const, value: undefined }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型，当前 Always/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    expect(screen.queryByRole('menuitemradio', { name: 'Off' })).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'none' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }))
    await waitFor(() => { expect(select).toHaveBeenCalledWith({ provider: 'v2', model: 'always', reasoningEffort: 'high' }) })
    fireEvent.click(screen.getByRole('button', { name: /选择模型，当前 Always/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: zh['effort.providerAuto'] }))
    await waitFor(() => { expect(select).toHaveBeenLastCalledWith({ provider: 'v2', model: 'always' }) })
  })

  it.each(['zh', 'en'] as const)('distinguishes named-only tool evidence from automatic selection (%s)', (locale) => {
    const messages = locale === 'zh' ? zh : en
    const translate: ComponentProps<typeof ModelSelect>['t'] = makeTranslate(messages, commonZh)
    const directory = createSnapshotStore(state({ current: { provider: 'v2', model: 'named' }, groups: [{ id: 'v2', name: 'V2', models: [{
      id: 'named', name: 'Named', textCapabilities: { schemaVersion: 2, tools: true, vision: true, reasoning: true, stream: true, maxInputTokens: 32000,
        verification: { tools: 'supported', vision: 'supported', reasoning: 'unverified' },
        toolsConfig: { protocol: 'openai-chat', roundtripVerified: true, verifiedToolChoices: ['named'], parallelCalls: 'unverified' } },
    }] }] }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={translate} />)
    fireEvent.click(screen.getByRole('button', { name: /Named/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: `${messages['menu.model']}Named` }))
    const row = screen.getByRole('menuitemradio', { name: 'Named' })
    expect(row.textContent).toContain(messages['guidance.tools.namedVerified'])
    expect(row.textContent).toContain(messages['guidance.tools.autoUnverified'])
    expect(row.textContent).not.toContain(messages['guidance.tools.unsupported'])
  })

  it('passes boolean-control opaque on/off IDs to selection unchanged', async () => {
    const directory = createSnapshotStore(state({ current: { provider: 'v2', model: 'boolean', reasoningEffort: 'on' }, groups: [{ id: 'v2', name: 'V2', models: [{
      id: 'boolean', name: 'Boolean', reasoning: { efforts: [{ id: 'on', name: 'On' }, { id: 'off', name: 'Off' }], defaultEffort: 'off' },
      textCapabilities: { schemaVersion: 2, tools: true, vision: false, reasoning: true, stream: true, maxInputTokens: 32000,
        verification: { tools: 'supported', vision: 'unsupported', reasoning: 'supported' }, reasoningMode: 'configurable' },
      executionCapabilities: { available: true, tools: true, vision: false, reasoning: true },
    }] }] }))
    const select = vi.fn(async () => ({ ok: true as const, value: undefined }))
    render(<ModelSelect {...responsiveHooks()} renderSlot={renderLabel} resolveText={resolveText}
      locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型，当前 Boolean/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /推理等级/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Off' }))
    await waitFor(() => { expect(select).toHaveBeenCalledWith({ provider: 'v2', model: 'boolean', reasoningEffort: 'off' }) })
  })
})

it('dismisses contributed options with focus on the trigger before opening another overlay', () => {
  const renderSlot = vi.fn((_name: string, _owner: object) => null)
  render(<ModelSelect {...responsiveHooks()} locked={false} available directory={createSnapshotStore(state())}
    load={vi.fn()} resolveText={resolveText} select={vi.fn()} t={t} renderSlot={renderSlot} />)
  const trigger = screen.getByRole('button', { name: /^选择模型/ })
  fireEvent.click(trigger)
  const options = renderSlot.mock.calls.find(call => call[0] === 'conversation.input.model.options')
  if (options?.[0] !== 'conversation.input.model.options') throw new Error('Missing model options')
  act(() => {
    screen.getAllByRole('menuitem')[0]!.focus()
    ;(options[1] as OwnerOf<'conversation.input.model.options'>).dismiss()
    expect(document.activeElement).toBe(trigger)
  })
  expect(screen.queryByRole('menu')).toBeNull()
})
