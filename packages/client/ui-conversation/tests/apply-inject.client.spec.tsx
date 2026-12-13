// @vitest-environment jsdom
import { syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyMenus, inject as injectMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { render, cleanup } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { $getRoot, $isTextNode, PASTE_COMMAND } from 'lexical'
import { createUserTextFixture } from './user-text-component-fixture.client.tsx'
import { registerComposerKeymap } from '../src/client/input/editor/keymap.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CommandContribution, CommandUiContract } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type { ISession, SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import * as messageQuotes from '@deepseek-ai/dsh-message-quotes/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import {
  SlotTestRuntime, stubConfigForm, usePinnedBrowserLanguages,
} from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionBehaviorOverrides } from '@deepseek-ai/dsh-client-test-runtime'
import {
  apply, inject, type ComposerBarInjected, type ConversationInjected, type ConversationShellInjected,
  type ConversationSessionHeaderInjected, type ConversationSessionInjected, type ViewTab,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { createConversationStore } from '../src/client/stores.ts'
import type { SessionInputShell } from '../src/client/input/facade.ts'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { ConversationController } from '../src/client/service.ts'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { ConversationSettingsSchema, type ConversationSettings } from '../src/submission-settings.ts'
import { ConfigFormController } from '../../ui-settings/src/client/config-form.ts'
import { SettingsDescribeMirror, type SettingsDescribeView } from '../../ui-settings/src/client/settings-mirror.ts'
import { SettingsSchemaService } from '../../ui-settings/src/client/schema.ts'
import { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { InboxWireState } from '@deepseek-ai/dsh-agent/types'
import { continuationTurn } from './continuation-fixture.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'quote-probe': { kind: 'single'; scope: 'session' }
  }
}

usePinnedBrowserLanguages('zh-CN')

const ROOT = 'root-1' as SessionId

type ConversationInstance = ReturnType<ReturnType<typeof createConversationStore>['create']>
type ConversationActions = ConversationInstance['actions']

function sessionFakeFor() {
  return {
    loadOlder: vi.fn<ISession['loadOlder']>(() => Promise.resolve()),
    prompt: vi.fn<ISession['prompt']>(() => Promise.resolve({ ok: true, value: { accepted: true } })),
    cancel: vi.fn<ISession['cancel']>(() => Promise.resolve({ ok: true, value: { accepted: true } })),
  } satisfies SessionBehaviorOverrides
}

async function bench(config: { hiddenViews?: string[] } = {}, projectedSettings?: ConfigForm<ConversationSettings>, renderQuote = false) {
  const runtime = await SlotTestRuntime.create()
  const rootUpload = vi.fn(() => Promise.resolve({
    ok: true as const,
    value: {
      receiptId: 'root-receipt' as never,
      file: { attachmentId: 'root-file' as never, name: 'draft.pdf', bytes: 1 },
    },
  }))
  const uploads = new Map<SessionId, (...args: unknown[]) => Promise<unknown>>([[ROOT, rootUpload]])
  runtime.fileUpload.upload = (sessionId: SessionId, ...args: unknown[]) => {
    const upload = uploads.get(sessionId)
    if (upload === undefined) throw new Error('test file upload has no Session fixture')
    return upload(...args)
  }
  const developerTools = createSnapshotStore(true)
  const conversationSettings = stubConfigForm<ConversationSettings>()
  runtime.ctx.provide('configForms', {
    developerTools: {
      enabled: developerTools,
      setEnabled: async (enabled: boolean) => { developerTools.set(enabled) },
    },
    get: () => projectedSettings ?? conversationSettings.scope,
  } as never)
  const connectWorkspace = vi.fn(async () => ROOT)
  const references = new Map<SessionId, SessionReference>()
  const opened = vi.fn<(id: SessionId) => void>()
  let mainReference: SessionReference | undefined
  const replaceMain = (id: SessionId, beforeOpen?: (id: SessionId) => void): void => {
    const next = runtime.sessions.retain(id, { source: 'mainView', facets: { conversation: true } })
    try {
      beforeOpen?.(id)
    } catch (error: unknown) {
      next.release()
      throw error
    }
    mainReference?.release()
    mainReference = next
    opened(id)
  }
  const openSession = vi.fn((id: SessionId) => { replaceMain(id) })
  runtime.ctx.provide('uiWorkspace', {
    openWorkspace: async (_workspaceId: WorkspaceId, beforeOpen: (id: SessionId) => void) => {
      const id = await connectWorkspace()
      replaceMain(id, beforeOpen)
    },
    openSession,
  } as never)
  const sessionFake = sessionFakeFor()
  await runtime.sessions.add({
    id: ROOT,
    summary: { title: 'R', displayTitle: 'R', cwd: '/proj' },
    session: sessionFake,
  })
  const rootReference = runtime.sessions.retain(ROOT)
  references.set(ROOT, rootReference)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
  await runtime.mount({ inject: [...injectMenus], apply: applyMenus }, syncedConfig({ resolutionTimeoutMs: 1000 }))
  await runtime.root.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'quote-probe': { kind: 'single', scope: 'session' },
  }, ({ renderFactorySlot, SessionProvider }) => renderQuote ? (
    <SessionProvider session={rootReference}>
      {renderFactorySlot('conversation.user.text', { text: '> @literal /review', facts: {} })}
    </SessionProvider>
  ) : null)

  const feature = await runtime.mount({ inject: [...inject], apply }, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2, hiddenViews: config.hiddenViews ?? [] }))
  if (renderQuote) await runtime.mount(messageQuotes)
  runtime.renderRoot()
  const entryOf = (key: 'main.conversation' | 'conversation.session' | 'conversation.session.header' | 'conversation.composer.bar') =>
    runtime.slots.entries(key)[0]!
  const conversationApi = (id: SessionId) => {
    const entry = entryOf('conversation.session')
    const instance = runtime.storeOf('conversation.session', references.get(id)) as ConversationInstance
    const injected = (entry.inject as unknown as (
      sessionId: SessionId,
      actions: ConversationActions,
    ) => ConversationSessionInjected)(id, instance.actions)
    return { instance, injected }
  }
  const residentApi = (id: SessionId | undefined) => {
    const definition = runtime.factoryOf('conversation.content')
    return (definition.inject as unknown as (
      sessionId: SessionId | undefined,
    ) => ConversationInjected)(id)
  }
  /** Pick a Workspace as the main occurrence does: the shell opens it and adopts the draft of the Session shown. */
  const selectWorkspace = (id: SessionId | undefined, workspaceId: WorkspaceId): Promise<void> => {
    const shell = runtime.slots.spec('main.conversation') as { inject: ConversationShellInjected }
    return shell.inject.openWorkspace(workspaceId, residentApi(id).moveDraft)
  }
  const headerApi = (id: SessionId) => {
    const entry = entryOf('conversation.session.header')
    const instance = runtime.storeOf('conversation.session.header', references.get(id)) as ConversationInstance
    const injected = (entry.inject as unknown as (
      sessionId: SessionId,
      actions: ConversationActions,
    ) => ConversationSessionHeaderInjected)(id, instance.actions)
    return { instance, injected }
  }
  const composerApi = (id: SessionId | undefined) => {
    const entry = entryOf('conversation.composer.bar')
    return (entry.inject as unknown as (sessionId: SessionId | undefined) => ComposerBarInjected)(id)
  }
  const inputApi = (id: SessionId) => {
    const input = runtime.ctx.conversation.input.for(runtime.sessions.scope(id)!)
    return { state: input.state, actions: input }
  }
  const viewSource = (id: SessionId): ObservableSnapshot<readonly ViewTab[]> =>
    conversationApi(id).injected.hooks.conversationViews
  return {
    runtime, feature, slots: runtime.slots, entryOf, conversationApi, headerApi, residentApi, composerApi, selectWorkspace,
    inputApi, viewSource, sessionFake, connectWorkspace, rootUpload, uploads, rootReference, references, opened,
    conversationSettings,
  }
}

describe('Conversation inject API', () => {
  it('queues cross-panel View focus for an unmounted shell and rejects unavailable views or Sessions', async () => {
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    b.slots.register({ name: 'conversation.view', id: 'chat', label: 'Chat' }, (() => null) as never)
    await b.runtime.flush()
    const navigation = b.runtime.ctx.conversationViews
    expect(navigation.open('missing' as SessionId, 'chat', 'artifact:missing')).toBe(false)
    expect(navigation.open(ROOT, 'missing-view', 'artifact:missing')).toBe(false)
    expect(navigation.open(ROOT, 'chat', 'artifact:first')).toBe(true)
    const body = b.conversationApi(ROOT)
    expect(body.instance.store.getSnapshot()).toMatchObject({ view: 'chat', viewRequest: { view: 'chat', focus: { kind: 'artifact', identity: 'artifact:first' } } })
    expect(navigation.open(ROOT, 'chat', 'artifact:second')).toBe(true)
    expect(body.instance.store.getSnapshot().viewRequest).toEqual({ view: 'chat', focus: { kind: 'artifact', identity: 'artifact:second' } })
    expect(navigation.open(ROOT, 'missing-view', 'artifact:bad')).toBe(false)
    expect(body.instance.store.getSnapshot().viewRequest?.focus).toEqual({ kind: 'artifact', identity: 'artifact:second' })
  })
  it.each(['zh', 'en'])('submits empty continuation input in the %s locale', async (locale) => {
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    await b.runtime.sessions.replaceEvents(ROOT, continuationTurn({ kind: 'error', error: { code: 'SERVER', message: 'busy' } }))
    await b.runtime.sessions.setProjection(ROOT, 'conversationContinuation', SessionSeq(5))
    const composer = b.composerApi(ROOT)
    b.runtime.ctx.locale.setLocale(locale)
    const pending = Promise.withResolvers<Awaited<ReturnType<ISession['prompt']>>>()
    onTestFinished(() => { pending.resolve({ ok: true, value: { accepted: true } }) })
    b.sessionFake.prompt.mockImplementationOnce(() => pending.promise)
    composer.retry!(SessionSeq(5))
    composer.retry!(SessionSeq(5))
    expect(composer.keyboard!.snapshot.phase).toBe('sending')
    await vi.waitFor(() => { expect(b.sessionFake.prompt).toHaveBeenCalledOnce() })
    expect(b.sessionFake.prompt.mock.calls[0]?.[0]).toEqual([])
    expect(b.sessionFake.prompt.mock.calls[0]?.[1]).toBe('queue')
    pending.resolve({ ok: true, value: { accepted: true } })
    await vi.waitFor(() => { expect(composer.keyboard!.snapshot.phase).toBe('plain') })
    expect(composer.keyboard!.snapshot.draft).toBe('')
  })

  it('rechecks the addressed failure, draft, and live activity before continuing', async () => {
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    await b.runtime.sessions.replaceEvents(ROOT, continuationTurn({ kind: 'error', error: { code: 'TIMEOUT', message: 'timeout' } }))
    await b.runtime.sessions.setProjection(ROOT, 'conversationContinuation', SessionSeq(5))
    const composer = b.composerApi(ROOT)
    const input = b.inputApi(ROOT)
    composer.retry!(SessionSeq(1))
    input.actions.setDraft('Keep my new instruction')
    composer.retry!(SessionSeq(5))
    expect(input.state.getSnapshot().draft).toBe('Keep my new instruction')
    input.actions.setDraft('')
    await b.runtime.sessions.updateSessionSnapshot(ROOT, (state) => { state.running = true })
    composer.retry!(SessionSeq(5))
    await b.runtime.sessions.updateSessionSnapshot(ROOT, (state) => { state.running = false })
    await b.runtime.sessions.appendEvent(ROOT, {
      type: 'event', event: { type: 'turn/start', seq: SessionSeq(6), time: 1, data: { turn: 2 } },
    })
    await b.runtime.sessions.setProjection(ROOT, 'conversationContinuation', null)
    composer.retry!(SessionSeq(5))
    expect(input.state.getSnapshot().draft).toBe('')
    expect(b.sessionFake.prompt).not.toHaveBeenCalled()
  })

  it('keeps continuation available with injected mode context but excludes pending human steering', async () => {
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    await b.runtime.sessions.setProjection(ROOT, 'conversationContinuation', SessionSeq(5))
    const composer = b.composerApi(ROOT)
    const context = { id: 'context', role: 'user', content: [{ type: 'text', text: 'approval policy context' }], source: { kind: 'user-approval' } }
    const inbox: InboxWireState = { 'next-turn': [], 'next-step': [context] }
    await b.runtime.sessions.setProjection(ROOT, 'inbox', inbox)
    const user = createUserMessage({ content: [{ type: 'text', text: 'new instruction' }], source: { kind: 'user' } })
    await b.runtime.sessions.setProjection(ROOT, 'inbox', { ...inbox, 'next-step': [context, user] })
    composer.retry!(SessionSeq(5))
    expect(b.sessionFake.prompt).not.toHaveBeenCalled()
    await b.runtime.sessions.setProjection(ROOT, 'inbox', inbox)
    composer.retry!(SessionSeq(5))
    await vi.waitFor(() => { expect(b.sessionFake.prompt).toHaveBeenCalledOnce() })
    expect(b.sessionFake.prompt.mock.calls[0]?.[0]).toEqual([])
  })

  it.each(['next-turn', 'pending', 'block', 'attachment', 'subagent', 'removed', 'closed'] as const)(
    'rejects a stale continuation click after %s changes', async (condition) => {
      const b = await bench()
      onTestFinished(() => b.runtime.dispose())
      await b.runtime.sessions.setProjection(ROOT, 'conversationContinuation', SessionSeq(5))
      const composer = b.composerApi(ROOT)
      switch (condition) {
        case 'pending':
          await b.runtime.sessions.updateSessionSnapshot(ROOT, (state) => { state.pendingSubmissions = [{ requestId: 'pending' as SessionRequestId, placement: 'transcript', time: 0, text: 'newer message', attachments: [] }] })
          break
        case 'next-turn':
          await b.runtime.sessions.setProjection(ROOT, 'inbox', { 'next-turn': [createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user' } })], 'next-step': [] })
          break
        case 'block':
          b.runtime.ctx.conversation.blocks.set(ROOT, { reason: 'Choose a model' })
          break
        case 'attachment':
          expect(composer.addFiles?.([new File([Uint8Array.of(1)], 'draft.pdf', { type: 'application/pdf' })])).toBeNull()
          break
        case 'subagent':
          await b.runtime.sessions.updateSessionSnapshot(ROOT, (state) => { state.subagent = { address: { parentSessionId: ROOT, childSessionId: ROOT, mode: 'continuable' } } })
          break
        case 'removed':
          await b.runtime.sessions.updateSessionSnapshot(ROOT, (state) => { state.removed = true })
          break
        case 'closed':
          await b.runtime.sessions.updateSessionSnapshot(ROOT, (state) => { state.openState = 'error' })
          break
      }
      const before = b.inputApi(ROOT).state.getSnapshot().draft
      composer.retry!(SessionSeq(5))
      expect(b.inputApi(ROOT).state.getSnapshot().draft).toBe(before)
      expect(b.sessionFake.prompt).not.toHaveBeenCalled()
    },
  )

  it.each(['refused', 'failed'] as const)('keeps continuation input empty and exposes submission failure when %s', async (outcome) => {
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    await b.runtime.sessions.setProjection(ROOT, 'conversationContinuation', SessionSeq(5))
    const composer = b.composerApi(ROOT)
    if (outcome === 'refused') b.sessionFake.prompt.mockImplementationOnce(async () => {
      const error = new RemoteError('gateway/internal', 'request refused', {})
      await b.runtime.sessions.updateSessionSnapshot(ROOT, (state) => { state.promptError = { op: 'send', error } })
      return { ok: false, error }
    })
    else b.sessionFake.prompt.mockRejectedValueOnce(new Error('connection lost'))
    composer.retry!(SessionSeq(5))
    await vi.waitFor(() => { expect(b.sessionFake.prompt).toHaveBeenCalledOnce(); expect(composer.keyboard!.snapshot.phase).toBe('plain') })
    expect(composer.keyboard!.snapshot.draft).toBe('')
    if (outcome === 'refused') expect(b.runtime.sessions.binding(ROOT)!.session.getSnapshot().promptError?.error.message).toBe('request refused')
    else expect(composer.hooks.notices.getSnapshot()).toMatchObject({ level: 'error', text: 'connection lost' })
    composer.retry!(SessionSeq(5))
    await vi.waitFor(() => { expect(b.sessionFake.prompt).toHaveBeenCalledTimes(2) })
  })

  it('renders literal quote text through the actual Factory and keyed node registration', async () => {
    const b = await bench({}, undefined, true)
    onTestFinished(() => b.runtime.dispose())
    const errors = vi.fn()
    const unsubscribe = b.slots.onEntryError(errors)
    onTestFinished(unsubscribe)
    await vi.waitFor(() => { expect(document.querySelector('[data-quote-preview-text]')?.textContent).toBe('@literal /review') })
    expect(document.querySelector('[data-slot-error]')).toBeNull()
    expect(errors).not.toHaveBeenCalled()
  })

  it('owns the File action, reads its mounted composer availability, and unregisters on disposal', async () => {
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    const contributions = new Map<string, CommandContribution>()
    const registry = {
      register: (contribution: CommandContribution) => {
        contributions.set(contribution.name, contribution)
        return () => { contributions.delete(contribution.name) }
      },
    } satisfies Pick<CommandUiContract, 'register'>
    b.runtime.ctx.provide('commandUi', registry)
    await vi.waitFor(() => { expect(contributions.has('file')).toBe(true) })
    const file = contributions.get('file')!
    const target = { sessionId: ROOT }
    expect(file.label!()).toBe('文件')
    expect(file.available(target)).toBe(false)
    expect(file.available({ sessionId: 'missing' as SessionId })).toBe(false)
    if (file.ui.kind !== 'action') throw new Error('File must be an action')
    file.ui.run({ sessionId: 'missing' as SessionId })
    const keyboard = b.composerApi(ROOT).keyboard!
    const open = vi.fn()
    let available = true
    const unbind = keyboard.bindFilePicker({ open, available: () => available })
    expect(file.available(target)).toBe(true)
    file.ui.run(target)
    expect(open).toHaveBeenCalledOnce()
    available = false
    expect(file.available(target)).toBe(false)
    file.ui.run(target)
    expect(open).toHaveBeenCalledOnce()
    const replacement = vi.fn()
    const removeReplacement = keyboard.bindFilePicker({ open: replacement, available: () => true })
    unbind()
    expect(file.available(target)).toBe(true)
    file.ui.run(target)
    expect(replacement).toHaveBeenCalledOnce()
    removeReplacement()
    expect(file.available(target)).toBe(false)
    file.ui.run(target)
    expect(replacement).toHaveBeenCalledOnce()
    await b.feature.dispose()
    expect(contributions.size).toBe(0)
  })

  it('assembles the target-neutral read face without Session side effects', async () => {
    const b = await bench()
    const { injected } = b.conversationApi(ROOT)
    expect(b.sessionFake.loadOlder).not.toHaveBeenCalled()
    expect(Object.keys(injected)).toEqual(['hooks', 'bindDraftPersistence', 'openView'])
    expect(b.viewSource(ROOT).getSnapshot()).toEqual([])
    await b.runtime.dispose()
  })

  it('excludes configured Views from selection, focus, and tool-call inspection', async () => {
    const b = await bench({ hiddenViews: ['trajectory', 'ipollowork-video-studio'] })
    onTestFinished(() => b.runtime.dispose())
    for (const [id, label] of [
      ['chat', 'Chat'], ['trajectory', 'Trajectory'], ['ipollowork-video-studio', 'Video'],
      ['custom', 'Custom'],
    ] as const) {
      b.slots.register({ name: 'conversation.view', id, label }, (() => null) as never)
    }
    b.runtime.ctx.uiConversation.views.register({
      target: 'trajectory',
      accepts: ['tool-call'],
      create: () => ({ empty: null, replace: () => null, apply: () => null }),
    })
    await b.runtime.flush()
    const body = b.conversationApi(ROOT)
    const header = b.headerApi(ROOT)
    const activate = vi.spyOn(b.runtime.ctx.uiConversation.binding(ROOT), 'activate')
    expect(b.viewSource(ROOT).getSnapshot()).toMatchInlineSnapshot(`
      [
        {
          "id": "chat",
          "label": "Chat",
        },
        {
          "id": "custom",
          "label": "Custom",
        },
      ]
    `)
    expect(body.injected.hooks.inspectCall.getSnapshot()).toBeUndefined()
    header.injected.selectView('chat')
    activate.mockClear()
    for (const id of ['trajectory', 'ipollowork-video-studio']) {
      body.injected.openView(id, { kind: 'tool-call', callId: 'hidden-focus' })
      header.injected.selectView(id)
    }
    expect(activate).not.toHaveBeenCalled()
    expect(body.instance.store.getSnapshot()).toMatchObject({ view: 'chat', viewRequest: null })

    await b.runtime.ctx.configForms.developerTools.setEnabled(false)
    await b.runtime.ctx.configForms.developerTools.setEnabled(true)
    expect(b.viewSource(ROOT).getSnapshot().map(view => view.id)).toEqual(['chat', 'custom'])
    header.injected.selectView('custom')
    expect(activate).toHaveBeenLastCalledWith('custom')
    expect(header.instance.store.getSnapshot().view).toBe('custom')
  })

  it('applies the Host hidden-View wire projection and refreshes browser navigation', async () => {
    let hiddenViews = ['trajectory', 'ipollowork-video-studio']
    let revision = 0
    const describe = vi.fn(async () => ({
      ok: true as const,
      // The Host spec pins the live profile projection; this program owns its browser consumer.
      value: JSON.parse(JSON.stringify({
        writable: true, hasDocument: true,
        namespaces: [{
          ns: 'ui-conversation', autoGenerate: false, applies: 'live', revision,
          schema: ConversationSettingsSchema.toJSON(),
          value: { busyEnter: 'queue', hiddenViews },
        }],
      })) as SettingsDescribeView,
    }))
    const remote = { remote: { settings: { describe } } } as never
    const mirror = new SettingsDescribeMirror(remote)
    const schemaContext = new Context()
    onTestFinished(() => schemaContext.fiber.dispose())
    const schemas = new SettingsSchemaService(schemaContext)
    const form = new ConfigFormController<ConversationSettings>(
      remote, { namespace: 'ui-conversation' }, mirror, schemas,
    )
    onTestFinished(() => form.dispose())
    const b = await bench({ hiddenViews: ['custom'] }, form)
    onTestFinished(() => b.runtime.dispose())
    for (const id of ['chat', 'trajectory', 'ipollowork-video-studio', 'custom']) {
      b.slots.register({ name: 'conversation.view', id, label: id }, (() => null) as never)
    }
    b.runtime.ctx.uiConversation.views.register({
      target: 'trajectory', accepts: ['tool-call'],
      create: () => ({ empty: null, replace: () => null, apply: () => null }),
    })
    await b.runtime.flush()
    const body = b.conversationApi(ROOT)
    const header = b.headerApi(ROOT)
    expect(b.viewSource(ROOT).getSnapshot().map(view => view.id)).toEqual(['chat', 'trajectory', 'ipollowork-video-studio'])
    header.injected.selectView('trajectory')
    b.runtime.ctx.uiSession.adapter.bindingSource(b.rootReference).getSnapshot()
    const activate = vi.spyOn(b.runtime.ctx.uiConversation.binding(ROOT), 'activate')
    await mirror.load()
    expect(mirror.getSnapshot().error).toBeNull()
    const projection = mirror.namespace('ui-conversation')!
    expect(schemas.validate(schemas.rehydrate(projection.schema), projection.value)).toBeUndefined()
    expect(form.getSnapshot().status).toBe('ready')
    expect(b.viewSource(ROOT).getSnapshot()).toMatchInlineSnapshot(`
      [
        {
          "id": "chat",
          "label": "chat",
        },
        {
          "id": "custom",
          "label": "custom",
        },
      ]
    `)
    expect(activate).toHaveBeenLastCalledWith('chat')
    expect(body.injected.hooks.inspectCall.getSnapshot()).toBeUndefined()
    activate.mockClear()
    for (const id of ['trajectory', 'ipollowork-video-studio']) {
      header.injected.selectView(id)
      body.injected.openView(id, { kind: 'tool-call', callId: 'hidden-focus' })
    }
    expect(activate).not.toHaveBeenCalled()

    describe.mockRejectedValueOnce(new Error('temporarily unavailable'))
    await mirror.load()
    expect(b.viewSource(ROOT).getSnapshot().map(view => view.id)).toEqual(['chat', 'custom'])
    hiddenViews = []
    revision += 1
    await mirror.load()
    expect(b.viewSource(ROOT).getSnapshot().map(view => view.id)).toEqual(['chat', 'trajectory', 'ipollowork-video-studio', 'custom'])
    expect(body.injected.hooks.inspectCall.getSnapshot()).toBeTypeOf('function')
  }, 20_000)

  it('adopts an already accepted Host roster and retains it when the form becomes unavailable', async () => {
    const host = stubConfigForm<ConversationSettings>()
    host.publish({ status: 'ready', value: { busyEnter: 'queue', hiddenViews: ['trajectory', 'ipollowork-video-studio'] } })
    const b = await bench({}, host.scope)
    onTestFinished(() => b.runtime.dispose())
    for (const id of ['chat', 'trajectory', 'ipollowork-video-studio']) {
      b.slots.register({ name: 'conversation.view', id }, (() => null) as never)
    }
    await b.runtime.flush()
    expect(b.viewSource(ROOT).getSnapshot().map(view => view.id)).toEqual(['chat'])
    host.publish({ status: 'unavailable', value: undefined })
    expect(b.viewSource(ROOT).getSnapshot().map(view => view.id)).toEqual(['chat'])
    await b.feature.dispose()
    expect(host.listenerCount()).toBe(0)
  })

  it.each(['trajectory', 'ipollowork-video-studio'])(
    'activates Chat for a saved hidden View preference (%s)',
    async (hiddenView) => {
      const b = await bench({ hiddenViews: ['trajectory', 'ipollowork-video-studio'] })
      onTestFinished(() => b.runtime.dispose())
      for (const id of ['chat', 'trajectory', 'ipollowork-video-studio']) {
        b.slots.register({ name: 'conversation.view', id }, (() => null) as never)
      }
      await b.runtime.flush()
      localStorage.setItem(`dsh.conversation.${ROOT}`, JSON.stringify({
        draft: '', view: hiddenView, viewRequest: { view: hiddenView, focus: 'old-focus' },
      }))
      onTestFinished(() => { localStorage.removeItem(`dsh.conversation.${ROOT}`) })
      const activate = vi.spyOn(b.runtime.ctx.uiConversation.binding(ROOT), 'activate')
      b.runtime.ctx.uiSession.adapter.bindingSource(b.rootReference).getSnapshot()
      expect(activate).toHaveBeenCalledExactlyOnceWith('chat')
      expect(b.viewSource(ROOT).getSnapshot().map(view => view.id)).toEqual(['chat'])
    },
  )

  it('offers Inspect only while a registered tool-call inspector is visible', async () => {
    const b = await bench()
    const body = b.conversationApi(ROOT)
    const source = body.injected.hooks.inspectCall
    const changed = vi.fn()
    const unsubscribe = source.subscribe(changed)
    expect(source.getSnapshot()).toBeUndefined()
    const removeDefinition = b.runtime.ctx.uiConversation.views.register({
      target: 'trajectory',
      accepts: ['tool-call'],
      create: () => ({ empty: null, replace: () => null, apply: () => null }),
    })
    expect(source.getSnapshot()).toBeUndefined()
    const removeView = b.slots.register(
      { name: 'conversation.view', id: 'trajectory' }, (() => null) as never,
    )
    await b.runtime.flush()
    const inspect = source.getSnapshot()!
    expect(inspect).toBeTypeOf('function')
    expect(source.getSnapshot()).toBe(inspect)
    inspect('call-1')
    expect(body.instance.store.getSnapshot().viewRequest).toEqual({ view: 'trajectory', focus: { kind: 'tool-call', callId: 'call-1' } })
    await b.runtime.ctx.configForms.developerTools.setEnabled(false)
    expect(source.getSnapshot()).toBeUndefined()
    await b.runtime.ctx.configForms.developerTools.setEnabled(true)
    expect(source.getSnapshot()).toBe(inspect)
    // Trajectory still owns inspection while both Views are visible; hiding
    // it must leave a third-party View's inspection capability reachable.
    const removePipelineDefinition = b.runtime.ctx.uiConversation.views.register({
      target: 'pipeline',
      accepts: ['tool-call'],
      create: () => ({ empty: null, replace: () => null, apply: () => null }),
    })
    const removePipelineView = b.slots.register(
      { name: 'conversation.view', id: 'pipeline' }, (() => null) as never,
    )
    await b.runtime.flush()
    expect(source.getSnapshot()).toBe(inspect)
    await b.runtime.ctx.configForms.developerTools.setEnabled(false)
    const pipelineInspect = source.getSnapshot()!
    expect(pipelineInspect).toBeTypeOf('function')
    pipelineInspect('call-2')
    expect(body.instance.store.getSnapshot().viewRequest).toEqual({ view: 'pipeline', focus: { kind: 'tool-call', callId: 'call-2' } })
    await b.runtime.ctx.configForms.developerTools.setEnabled(true)
    removePipelineView()
    removePipelineDefinition()
    await b.runtime.flush()
    expect(source.getSnapshot()).toBe(inspect)
    removeView()
    await b.runtime.flush()
    expect(source.getSnapshot()).toBeUndefined()
    inspect('stale-call')
    expect(body.instance.store.getSnapshot().viewRequest?.focus).not.toEqual({ kind: 'tool-call', callId: 'stale-call' })
    expect(changed).toHaveBeenCalled()
    unsubscribe()
    changed.mockClear()
    removeDefinition()
    expect(changed).not.toHaveBeenCalled()
    await b.runtime.dispose()
  })

  it('offers request inspection independently of tool-call inspection', async () => {
    const b = await bench()
    const body = b.conversationApi(ROOT)
    const source = body.injected.hooks.inspectRequest
    expect(source.getSnapshot()).toBeUndefined()
    const removeDefinition = b.runtime.ctx.uiConversation.views.register({
      target: 'trajectory',
      accepts: ['request'],
      create: () => ({ empty: null, replace: () => null, apply: () => null }),
    })
    expect(source.getSnapshot()).toBeUndefined()
    const removeView = b.slots.register(
      { name: 'conversation.view', id: 'trajectory' }, (() => null) as never,
    )
    await b.runtime.flush()
    const inspect = source.getSnapshot()
    expect(inspect).toBeTypeOf('function')
    inspect?.(3, 2)
    expect(body.instance.store.getSnapshot().viewRequest).toEqual({ view: 'trajectory', focus: { kind: 'request', turn: 3, step: 2 } })
    // A tool-call-only target does not answer request inspection.
    expect(body.injected.hooks.inspectCall.getSnapshot()).toBeUndefined()
    removeView()
    removeDefinition()
    await b.runtime.dispose()
  })

  it('activates a target before committing an explicit View selection', async () => {
    const b = await bench()
    const binding = b.runtime.ctx.uiConversation.binding(ROOT)
    const activate = vi.spyOn(binding, 'activate')
    const removeChat = b.slots.register(
      { name: 'conversation.view', id: 'chat', order: 0 },
      (() => null) as never,
    )
    const removeTrajectory = b.slots.register(
      { name: 'conversation.view', id: 'trajectory', order: 10 },
      (() => null) as never,
    )
    const removeDefinition = b.runtime.ctx.uiConversation.views.register({
      target: 'trajectory',
      accepts: ['tool-call'],
      create: () => ({ empty: null, replace: () => null, apply: () => null }),
    })
    await b.runtime.flush()
    activate.mockClear()

    const body = b.conversationApi(ROOT)
    // A focus kind the target does not accept neither selects it nor queues a request.
    const before = body.instance.store.getSnapshot()
    body.injected.openView('trajectory', { kind: 'request', turn: 1, step: 1 })
    expect(body.instance.store.getSnapshot()).toBe(before)
    expect(before.viewRequest).toBeNull()
    body.injected.openView('trajectory', { kind: 'tool-call', callId: 'call-1' })
    expect(activate).toHaveBeenLastCalledWith('trajectory')
    expect(body.instance.store.getSnapshot()).toMatchObject({
      view: 'trajectory',
      viewRequest: { view: 'trajectory', focus: { kind: 'tool-call', callId: 'call-1' } },
    })

    const header = b.headerApi(ROOT)
    header.injected.selectView('chat')
    expect(activate).toHaveBeenLastCalledWith('chat')
    expect(header.instance.store.getSnapshot().view).toBe('chat')

    removeTrajectory()
    await b.runtime.flush()
    activate.mockClear()
    body.injected.openView('trajectory', { kind: 'tool-call', callId: 'hidden-call' })
    expect(activate).not.toHaveBeenCalled()
    expect(body.instance.store.getSnapshot().view).toBe('chat')
    removeDefinition()
    removeChat()
    await b.runtime.dispose()
  })

  it('restores the selected View when a cached Session becomes Provider-bound', async () => {
    const b = await bench()
    const binding = b.runtime.ctx.uiConversation.binding(ROOT)
    const activate = vi.spyOn(binding, 'activate')
    const removeChat = b.slots.register(
      { name: 'conversation.view', id: 'chat', order: 0 },
      (() => null) as never,
    )
    let removeCustom: (() => void) | undefined
    try {
      await b.runtime.flush()
      localStorage.setItem(`dsh.conversation.${ROOT}`, JSON.stringify({
        draft: '', view: 'custom', viewRequest: null,
      }))

      b.runtime.ctx.uiSession.adapter.bindingSource(b.rootReference).getSnapshot()
      expect(activate).toHaveBeenLastCalledWith('chat')
      activate.mockClear()

      removeCustom = b.slots.register(
        { name: 'conversation.view', id: 'custom', order: 10 },
        (() => null) as never,
      )
      await b.runtime.flush()
      expect(activate).toHaveBeenLastCalledWith('custom')
      activate.mockClear()

      using mainReference = b.runtime.sessions.retain(ROOT, { source: 'mainView', facets: { conversation: true } })
      await b.runtime.flush()
      expect(mainReference.sessionId).toBe(ROOT)
      expect(activate).not.toHaveBeenCalled()
    } finally {
      removeCustom?.()
      removeChat()
      await b.runtime.dispose()
    }
  })

  it.each([false, true])('ignores a withdrawn binding during locale refresh (replacement: %s)', async (replace) => {
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    const owner = b.rootReference.binding
    const conversation = b.runtime.ctx.uiConversation.binding(owner)
    const activate = vi.spyOn(conversation, 'activate')
    const removeChat = b.slots.register(
      { name: 'conversation.view', id: 'chat', order: 0 },
      (() => null) as never,
    )
    onTestFinished(removeChat)
    b.runtime.ctx.uiSession.adapter.bindingSource(b.rootReference).getSnapshot()
    const removeDictionary = b.runtime.ctx.locale.register('view-refresh-race', 'zh', { test: 'test' })
    activate.mockClear()

    // Release withdraws the lookup before the binding's asynchronous scope cleanup.
    b.rootReference.release()
    expect(b.runtime.sessions.binding(ROOT)).toBeUndefined()
    expect(() => b.runtime.ctx.uiConversation.binding(owner)).toThrow(/inactive session/)
    let currentConversation = conversation
    if (replace) {
      const replacement = b.runtime.sessions.retain(ROOT)
      onTestFinished(() => { replacement.release() })
      b.runtime.ctx.uiSession.adapter.bindingSource(replacement).getSnapshot()
      currentConversation = b.runtime.ctx.uiConversation.binding(replacement.binding)
    }
    const activateReplacement = replace ? vi.spyOn(currentConversation, 'activate') : undefined
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => { errors.mockRestore() })
    removeDictionary()
    expect(errors).not.toHaveBeenCalled()
    expect(activate).not.toHaveBeenCalled()
    if (replace) expect(activateReplacement).toHaveBeenCalledExactlyOnceWith('chat')
  })

  it('submits through the provided input machine and mirrors accepted draft edits', async () => {
    const b = await bench()
    const { injected } = b.conversationApi(ROOT)
    const { state, actions } = b.inputApi(ROOT)
    actions.setDraft('   ')
    actions.submit()
    expect(b.sessionFake.prompt).not.toHaveBeenCalled()
    expect(state.getSnapshot().draft).toBe('   ')

    actions.setDraft('hello')
    actions.submit()
    // The draft stays, read-only, until the Host accepts the prompt that
    // follows the paint-yield inside the send pipeline.
    expect(state.getSnapshot()).toMatchObject({ phase: 'sending', draft: 'hello' })
    await vi.waitFor(() => {
      expect(b.sessionFake.prompt).toHaveBeenCalledWith(
        [{ type: 'text', text: 'hello' }], 'queue', expect.any(AbortSignal), expect.any(String),
      )
    })
    await vi.waitFor(() => { expect(state.getSnapshot().draft).toBe('') })

    b.sessionFake.prompt.mockResolvedValueOnce({
      ok: false, error: new RemoteError('session/agent-busy', 'busy', { reason: 'busy' }),
    })
    actions.setDraft('retry me')
    actions.submit()
    await vi.waitFor(() => { expect(b.sessionFake.prompt).toHaveBeenCalledTimes(2) })
    await Promise.resolve()
    expect(state.getSnapshot().draft).toBe('retry me')

    const mirrored: string[] = []
    const unbind = injected.bindDraftPersistence(draft => mirrored.push(draft.text))
    actions.setDraft('mirrored text')
    expect(mirrored).toEqual(['mirrored text'])
    unbind()
    expect(b.inputApi(ROOT).state).toBe(state)

    b.sessionFake.cancel.mockResolvedValueOnce({
      ok: false, error: new RemoteError('gateway/internal', 'stop failed', {}),
    })
    b.composerApi(ROOT).stop!()
    await vi.waitFor(() => { expect(b.sessionFake.cancel).toHaveBeenCalledOnce() })
    await b.runtime.dispose()
  })

  it('releases a draft attachment only after the input shell accepts its removal', async () => {
    const b = await bench()
    const composer = b.composerApi(ROOT)
    expect(composer.addFiles?.([
      new File([Uint8Array.of(1)], 'draft.pdf', { type: 'application/pdf' }),
    ])).toBeNull()
    const controller = b.runtime.ctx.get('conversation') as unknown as {
      releaseDraftAttachment(id: string): void
    }
    const release = vi.spyOn(controller, 'releaseDraftAttachment')
    const input = b.inputApi(ROOT).actions
    const remove = vi.spyOn(input, 'removeAttachment').mockReturnValue(false)
    const draft = composer.resolveDraftAttachments?.(
      b.inputApi(ROOT).state.getSnapshot().attachmentIds,
    )[0]
    if (draft === undefined) throw new Error('missing draft attachment')

    composer.removeAttachment?.(draft.id)
    expect(release).not.toHaveBeenCalled()
    remove.mockReturnValueOnce(true)
    composer.removeAttachment?.(draft.id)
    expect(release).toHaveBeenCalledWith(draft.id)
    await b.runtime.dispose()
  })

  it('cites shell-named files and folders as @ references and refuses folders without the shell bridge', async () => {
    const browser = await bench()
    const folder = new File([], 'project')
    expect(browser.composerApi(ROOT).addFiles?.([folder], new Set([folder])))
      .toBe('只有桌面端支持添加文件夹，浏览器里请添加单个文件')
    expect(browser.inputApi(ROOT).state.getSnapshot().attachmentIds).toEqual([])
    await browser.runtime.dispose()

    const paths = new Map([['project', '/Users/me/my project'], ['notes.md', '/Users/me/notes.md'], ['shot.png', '/Users/me/shot.png']])
    vi.stubGlobal('__DSH_HOST_PATHS__', { pathFor: (file: File) => paths.get(file.name) ?? '' })
    try {
      const desktop = await bench()
      const composer = desktop.composerApi(ROOT)
      const { state } = desktop.inputApi(ROOT)
      const note = new File([Uint8Array.of(1)], 'notes.md', { type: 'text/markdown' })
      const shot = new File([Uint8Array.of(2)], 'shot.png', { type: 'image/png' })
      const pasted = new File([Uint8Array.of(3)], 'pasted.bin', { type: 'application/octet-stream' })
      expect(composer.addFiles?.([folder, note, shot, pasted], new Set([folder]))).toBeNull()
      // The folder and the file became references in the draft; the image and the pathless bytes stayed drafts.
      expect(state.getSnapshot().draft).toBe('@"/Users/me/my project/" @/Users/me/notes.md ')
      const drafts = composer.resolveDraftAttachments?.(state.getSnapshot().attachmentIds) ?? []
      expect(drafts.map(draft => draft.kind)).toEqual(['image', 'file'])
      await vi.waitFor(() => { expect(desktop.rootUpload).toHaveBeenCalledOnce() })
      // A directory the shell cannot name is refused even with the bridge present.
      const nameless = new File([], 'nameless')
      expect(composer.addFiles?.([nameless], new Set([nameless])))
        .toBe('无法获取文件夹路径，请重新拖入')
      await desktop.runtime.dispose()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('preserves selected text and file order and restores pasted directory chips from the draft', async () => {
    vi.stubGlobal('__DSH_HOST_PATHS__', { pathFor: (file: File) => `/proj/${file.name}` })
    onTestFinished(() => { vi.unstubAllGlobals(); cleanup() })
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    const composer = b.composerApi(ROOT)
    const editor = composer.keyboard!.editor
    const { state, actions } = b.inputApi(ROOT)
    actions.setDraft('读取')
    editor.update(() => {
      const text = $getRoot().getAllTextNodes()[0]
      if (text === undefined || !$isTextNode(text)) throw new Error('expected text selection')
      text.select(0, 2)
    }, { discrete: true })
    const off = registerComposerKeymap(editor, {
      arbitrate: () => 'pass', space: () => false, dismissPopup: () => {}, recallHistory: () => false,
      canSubmit: () => true, submit: () => {}, pasteText: (text) => { composer.keyboard!.paste(text) },
      intakeFiles: (files, directories) => { expect(composer.addFiles?.(files, directories)).toBeNull() },
    })
    onTestFinished(off)
    const folder = new File([], 'my project')
    const files = [new File([], 'a.txt'), folder, new File([], 'b.txt')]
    const event = new KeyboardEvent('paste', { cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: {
      items: files.map(file => ({
        kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: file === folder }),
      })), getData: () => '',
    } })
    editor.update(() => { editor.dispatchCommand(PASTE_COMMAND, event) }, { discrete: true })
    // The Session works in `/proj`; each path still stays absolute, so it names the same file after the Session moves.
    expect(state.getSnapshot().draft).toBe('读取 @/proj/a.txt @"/proj/my project/" @/proj/b.txt ')
    const renderText = createUserTextFixture()
    const view = render(<div>{renderText({ text: state.getSnapshot().draft, facts: {} })}</div>)
    expect(view.container.querySelector('[data-ref-chip="folder"]')?.textContent).toBe('my project')
    expect(view.container.querySelector('[data-ref-chip="folder"]')?.getAttribute('title')).toBe('@"/proj/my project/"')
  })

  it('rejects the whole file batch before changing the draft when a later path is unrepresentable', async () => {
    vi.stubGlobal('__DSH_HOST_PATHS__', { pathFor: (file: File) => `/proj/${file.name}` })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    const { state, actions } = b.inputApi(ROOT)
    actions.setDraft('keep this text')
    for (const name of ['bad"name', 'bad\nname']) {
      const files = [new File([], 'good.txt'), new File([], name)]
      expect(b.composerApi(ROOT).addFiles?.(files)).toBe('路径含有无法引用的字符，请改名后再试')
      expect(state.getSnapshot().draft).toBe('keep this text')
      expect(state.getSnapshot().attachmentIds).toEqual([])
      expect(b.rootUpload).not.toHaveBeenCalled()
    }
  })

  it('fails loud for an unknown binding or an unloaded scoped service', async () => {
    const b = await bench()
    const entry = b.entryOf('conversation.composer.bar')
    const injectBar = entry.inject as unknown as (
      sessionId: SessionId | undefined,
    ) => ComposerBarInjected
    expect(() => { injectBar('ghost' as SessionId).stop!() }).toThrow(/resolved no binding/)

    const absent = injectBar(undefined)
    expect(absent.keyboard).toBeUndefined()
    expect(absent.toggleCommandMenu).toBeUndefined()
    expect(absent.stop).toBeUndefined()
    expect(absent.hooks.notices.getSnapshot()).toBeNull()
    expect(absent.hooks.lexicon.getSnapshot().size).toBe(0)
    expect(absent.hooks.menuLauncher.getSnapshot()).toBeNull()

    const stop = injectBar(ROOT).stop!
    await b.feature.dispose()
    expect(() => { stop() }).toThrow(/unavailable through the session scope/)
    await b.runtime.dispose()
  })

  it('moves a draft only when Workspace navigation changes Session', async () => {
    const b = await bench()
    const { state, actions } = b.inputApi(ROOT)
    actions.setDraft('carry me')
    expect(b.composerApi(ROOT).addFiles?.([
      new File([Uint8Array.of(1)], 'draft.pdf', { type: 'application/pdf' }),
    ])).toBeNull()
    await vi.waitFor(() => { expect(b.rootUpload).toHaveBeenCalledOnce() })

    b.connectWorkspace.mockResolvedValueOnce(ROOT)
    await b.selectWorkspace(ROOT, 'workspace-1' as WorkspaceId)
    expect(b.opened).toHaveBeenCalledWith(ROOT)
    expect(state.getSnapshot().draft).toBe('carry me')

    const other = 'other-1' as SessionId
    const targetUpload = vi.fn(() => Promise.resolve({
      ok: true,
      value: {
        receiptId: 'target-receipt' as never,
        file: { attachmentId: 'target-file' as never, name: 'draft.pdf', bytes: 1 },
      },
    }))
    b.uploads.set(other, targetUpload)
    await b.runtime.sessions.add({ id: other, session: {} })
    b.connectWorkspace.mockResolvedValueOnce(other)
    await b.selectWorkspace(ROOT, 'workspace-2' as WorkspaceId)
    expect(b.opened).toHaveBeenCalledWith(other)
    expect(state.getSnapshot().draft).toBe('')
    expect(b.inputApi(other).state.getSnapshot().draft).toBe('carry me')
    await vi.waitFor(() => { expect(targetUpload).toHaveBeenCalledOnce() })
    expect(b.inputApi(other).state.getSnapshot().attachmentIds).toHaveLength(1)
    await b.runtime.dispose()
  })

  it('leaves a draft whose message is still being sent with its Session', async () => {
    const b = await bench()
    const pending = Promise.withResolvers<Awaited<ReturnType<ISession['prompt']>>>()
    b.sessionFake.prompt.mockReturnValueOnce(pending.promise)
    const { state, actions } = b.inputApi(ROOT)
    actions.setDraft('in flight')
    actions.submit()
    await vi.waitFor(() => { expect(b.sessionFake.prompt).toHaveBeenCalledOnce() })
    expect(state.getSnapshot().phase).toBe('sending')
    const other = 'sending-target' as SessionId
    await b.runtime.sessions.add({ id: other, session: {} })
    b.connectWorkspace.mockResolvedValueOnce(other)
    await b.selectWorkspace(ROOT, 'workspace-sending' as WorkspaceId)
    expect(b.opened).toHaveBeenCalledWith(other)
    expect(b.inputApi(other).state.getSnapshot().draft).toBe('')
    expect(state.getSnapshot().draft).toBe('in flight')
    pending.resolve({ ok: true, value: { accepted: true } })
    await vi.waitFor(() => { expect(state.getSnapshot()).toMatchObject({ phase: 'plain', draft: '' }) })
    await b.runtime.dispose()
  })

  it('carries structured references through Workspace selection without flattening them', async () => {
    const b = await bench()
    const draft = {
      text: 'carry @one.ts',
      references: [{ source: 'reference', ref: '@one.ts', label: 'one.ts', appearance: 'file' as const,
        clipboardText: '@one.ts', offset: 6, length: 7 }],
    }
    const shell = b.inputApi(ROOT).actions as SessionInputShell
    shell.setDraft(draft)
    const other = 'structured-target' as SessionId
    await b.runtime.sessions.add({ id: other, session: {} })
    b.connectWorkspace.mockResolvedValueOnce(other)
    await b.selectWorkspace(ROOT, 'workspace-structured' as WorkspaceId)
    expect(b.inputApi(other).state.getSnapshot().draft).toBe(draft.text)
    expect(b.inputApi(other).state.getSnapshot().occurrences).toMatchObject(draft.references)
    expect(b.inputApi(ROOT).state.getSnapshot().draft).toBe('')
    expect(b.inputApi(ROOT).state.getSnapshot().occurrences).toEqual([])
    await b.runtime.dispose()
  })

  it.each([false, true])('cancels a pending Workspace draft transfer after its controller unloads (replacement: %s)', async (replacement) => {
    const b = await bench()
    onTestFinished(() => b.runtime.dispose())
    const resident = b.residentApi(ROOT)
    const shell = b.slots.spec('main.conversation') as { inject: ConversationShellInjected }
    const selectWorkspace = (id: WorkspaceId) => shell.inject.openWorkspace(id, resident.moveDraft)
    const { state, actions } = b.inputApi(ROOT)
    actions.setDraft('keep original draft')
    expect(b.composerApi(ROOT).addFiles?.([
      new File([Uint8Array.of(1)], 'draft.pdf', { type: 'application/pdf' }),
    ])).toBeNull()
    await vi.waitFor(() => { expect(b.rootUpload).toHaveBeenCalledOnce() })
    const original = state.getSnapshot()
    expect(original.attachmentIds).toHaveLength(1)

    const other = 'delayed-workspace-target' as SessionId
    await b.runtime.sessions.add({ id: other, session: {} })
    const reference = b.runtime.sessions.retain(other)
    onTestFinished(() => { reference.release() })
    const target = b.inputApi(other).state
    const connection = Promise.withResolvers<SessionId>()
    b.connectWorkspace.mockReturnValueOnce(connection.promise)
    const navigation = selectWorkspace('workspace-delayed' as WorkspaceId).then(
      () => ({ kind: 'opened' as const }),
      (error: unknown) => ({ kind: 'rejected' as const, error }),
    )
    onTestFinished(async () => {
      connection.resolve(other)
      await navigation
    })
    expect(b.connectWorkspace).toHaveBeenCalledOnce()

    const controller = b.runtime.ctx.conversation as ConversationController
    const provider = [...b.runtime.ctx.registry.get(ConversationController)!.fibers][0]!
    await provider.dispose()
    expect(b.runtime.ctx.get('uiConversation')).toBeDefined()
    expect(b.runtime.ctx.get('conversation')).toBeUndefined()
    if (replacement) {
      await b.feature.fiber.ctx.plugin(ConversationController, {
        input: controller.input,
        blocks: controller.blocks,
        maxConcurrentFileUploads: createSnapshotStore<number | undefined>(2),
      }).await()
      await vi.waitFor(() => { expect(b.slots.entries('conversation.composer.bar')).toHaveLength(1) })
    }

    connection.resolve(other)
    const outcome = await navigation
    expect(state.getSnapshot().draft).toBe(original.draft)
    expect(state.getSnapshot().attachmentIds).toEqual(original.attachmentIds)
    expect(target.getSnapshot().draft).toBe('')
    expect(target.getSnapshot().attachmentIds).toEqual([])
    expect(b.opened).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ kind: 'rejected', error: { name: 'AbortError' } })
    await expect(selectWorkspace('workspace-stale' as WorkspaceId))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(b.connectWorkspace).toHaveBeenCalledOnce()
  })

  it('supports no-Session navigation and propagates Workspace connection failure', async () => {
    const b = await bench()
    b.connectWorkspace.mockResolvedValueOnce(ROOT)
    await b.selectWorkspace(undefined, 'workspace-0' as WorkspaceId)
    expect(b.opened).toHaveBeenCalledWith(ROOT)

    const opens = b.opened.mock.calls.length
    b.connectWorkspace.mockRejectedValueOnce(new Error('offline'))
    await expect(b.selectWorkspace(ROOT, 'workspace-4' as WorkspaceId))
      .rejects.toThrow('offline')
    expect(b.opened).toHaveBeenCalledTimes(opens)
    await b.runtime.dispose()
  })

  it('projects the dynamic View registration ledger', async () => {
    const b = await bench()
    const source = b.viewSource(ROOT)
    const before = source.getSnapshot()
    const listener = vi.fn()
    const unsubscribe = source.subscribe(listener)
    const removeNamed = b.slots.register(
      { name: 'conversation.view', id: 'trajectory', order: 5, label: 'Trajectory' },
      (() => null) as never,
    )
    await vi.waitFor(() => {
      expect(source.getSnapshot()).toEqual([{ id: 'trajectory', label: 'Trajectory' }])
    })
    expect(listener).toHaveBeenCalledOnce()
    expect(source.getSnapshot()).not.toBe(before)

    const removeBare = b.slots.register(
      { name: 'conversation.view', id: 'bare', order: 6 },
      (() => null) as never,
    )
    await vi.waitFor(() => {
      expect(source.getSnapshot().map(view => view.label)).toEqual(['Trajectory', 'bare'])
    })
    removeNamed()
    removeBare()
    unsubscribe()
    await b.runtime.dispose()
  })
})
