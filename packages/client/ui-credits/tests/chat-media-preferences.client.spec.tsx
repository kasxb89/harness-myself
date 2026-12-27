// @vitest-environment jsdom
/** The actual composer editors save only supported, reviewed choices through their root controller. */
import { useSyncExternalStore } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatMediaPreferences } from '../src/client/ChatMediaPreferences.tsx'
import { createMediaPreferences } from '../src/client/media-preferences-controller.ts'
import { en, zh, type CreditsKey } from '../src/client/locales.ts'
import type { CreditsSnapshot } from '../src/client/session-store.ts'
import type { MediaPreferences, PreferenceModel, requestPreferences } from '../src/client/media-preferences.ts'

const stops: (() => void)[] = []
afterEach(() => { cleanup(); for (const stop of stops.splice(0)) stop(); vi.unstubAllGlobals() })
const image: PreferenceModel = { id: 'picture-one', kind: 'image', displayName: 'Picture One', verified: true, source: 'fixture', notes: [], params: { sizes: ['1024x1024', '1536x1024'], qualities: ['standard', 'high'], maxCount: 1, backgrounds: ['auto'], formats: ['png', 'jpeg'], moderations: [], seed: true }, pricing: { schema_version: 1, status: 'available', basis: 'default', source: 'public-retail',
  unit: 'points/image', credits_per_yuan: '1250', coverage: 'complete', rows: [
    { parameters: { size: '1024x1024', quality: 'standard', count: 1 }, points: '250', input: 'unspecified' },
    { parameters: { size: '1536x1024', quality: 'standard', count: 1 }, points: '250', input: 'unspecified' },
    { parameters: { size: '1024x1024', quality: 'high', count: 1 }, points: '375', input: 'unspecified' },
    { parameters: { size: '1536x1024', quality: 'high', count: 1 }, points: '375', input: 'unspecified' },
  ] } }
const video: PreferenceModel = { id: 'video-one', kind: 'video', displayName: 'Video One', verified: true, source: 'fixture', notes: [], params: { specifications: [{ resolution: '768P', seconds: 15, ratio: '16:9' }, { resolution: '2K', seconds: 5, ratio: '9:16' }], audioToggle: true, seed: false },
  pricing: { schema_version: 1, status: 'available', basis: 'default', source: 'public-retail',
    unit: 'points/second', credits_per_yuan: '1250', coverage: 'complete', rows: [
      { parameters: { resolution: '768P', seconds: 15, ratio: '16:9', count: 1 }, points: '125', input: 'unspecified' },
      { parameters: { resolution: '2K', seconds: 5, ratio: '9:16', count: 1 }, points: '250', input: 'unspecified' },
    ] } }
function nativeVideo(resolutions: readonly string[], required = false): PreferenceModel {
  const native = { id: 'native-clip', kind: 'video', display_name: 'Native Clip', enabled: true, model_version: 'current',
    parameters_schema: { type: 'object', additionalProperties: false, ...required ? { required: ['resolution'] } : {}, properties: {
      prompt: { type: 'string' }, resolution: { type: 'string', enum: resolutions, 'x-ycapi-contract': { label: { zh: '视频分辨率' } } },
    } },
    asset_fields: [], intents: [{ id: 'text', label: '文生视频', requires_assets: false }],
    pricing: { display: '', credits_per_yuan: 1000, quote_required: true } }
  return { id: native.id, displayName: native.display_name, kind: 'video', verified: true, source: 'fixture', notes: [], params: {}, native }
}
function fixture(saved: Partial<MediaPreferences> = {}, available = true, english = false, unitPrices = true,
  extraImages: readonly PreferenceModel[] = [], videoUnit: 'points/second' | 'points/video' = 'points/second',
  extraVideos: readonly PreferenceModel[] = []) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const imageModel = { ...image }
  const videoModel = { ...video, ...video.pricing === undefined ? {} : { pricing: { ...video.pricing, unit: videoUnit } } }
  if (!unitPrices) { delete imageModel.pricing; delete videoModel.pricing }
  let prefs: MediaPreferences = { schema_version: 1, scope: 'b'.repeat(64), revision: 'c'.repeat(64), image: null, video: null, ...saved }
  let identity = { id: '7', owner: 'a'.repeat(64) }
  let account: CreditsSnapshot = { loaded: true, accountEpoch: 1, failure: null, balance: null, session: { signedIn: true, creditsPerYuan: 1000, account: { id: '7', phone: 'fixture' }, accountOwner: 'a'.repeat(64) } }
  const listeners = new Set<() => void>()
  const source = { getSnapshot: () => account, subscribe: (listener: () => void) => {
    listeners.add(listener); return () => { listeners.delete(listener) }
  } }
  let fail = false
  const transport = vi.fn<typeof requestPreferences>(async (operation, _signal, body) => {
    if (operation === 'save') {
      if (fail) return { ok: false, failure: 'conflict' }
      prefs = { ...prefs, revision: 'd'.repeat(64), image: body?.image as MediaPreferences['image'], video: body?.video as MediaPreferences['video'] }
    }
    return { ok: true, reply: { accountId: identity.id, accountOwner: identity.owner, preferences: prefs,
      ...operation === 'catalog' ? { catalog: { image: [imageModel, ...extraImages], video: [videoModel, ...extraVideos], defaults: { image: { model: image.id, configured: true, available: true }, video: { model: video.id, configured: true, available: true } } } } : {} } }
  })
  const controller = createMediaPreferences(source, 20_000, transport)
  stops.push(controller.start())
  const view = controller.hooks.mediaPreferences
  const useMediaPreferences: Parameters<typeof ChatMediaPreferences>[0]['useMediaPreferences'] = selector => selector(useSyncExternalStore(listener => view.subscribe(listener), () => view.getSnapshot()))
  const t = (key: string, values?: Record<string, unknown>): string => {
    let text: string = (english ? en : zh)[key as CreditsKey] ?? key
    for (const [name, value] of Object.entries(values ?? {})) text = text.replaceAll(`{${name}}`, String(value))
    return text
  }
  const props = { useMediaPreferences, loadCatalog: controller.loadCatalog,
    savePreference: controller.savePreference, savePreferences: controller.savePreferences, available,
    useSession: (selector: (snapshot: { removed: boolean }) => unknown) => selector({ removed: false }),
    t } as Parameters<typeof ChatMediaPreferences>[0]
  render(<ChatMediaPreferences {...props} />)
  return { controller, transport, setFailure: (value: boolean) => { fail = value },
    setCanonical: (value: MediaPreferences) => { prefs = value },
    switchAccount: (next: Partial<MediaPreferences> = {}) => {
      identity = { id: '8', owner: 'e'.repeat(64) }
      prefs = { schema_version: 1, scope: 'f'.repeat(64), revision: '9'.repeat(64), image: null, video: null, ...next }
      account = { ...account, accountEpoch: account.accountEpoch + 1,
        session: { signedIn: true, creditsPerYuan: 1000, account: { id: identity.id, phone: 'other' }, accountOwner: identity.owner } }
      for (const listener of listeners) listener()
    },
    signOut: () => {
      account = { ...account, accountEpoch: account.accountEpoch + 1, session: { signedIn: false, creditsPerYuan: 1000 } }
      for (const listener of listeners) listener()
    },
  }
}
async function open(kind: 'image' | 'video' = 'image') {
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: zh['media.entryAria'] })) })
  const dialog = await screen.findByRole('dialog', { name: zh['media.title'] })
  fireEvent.click(within(dialog).getByRole('tab', { name: zh[kind === 'image' ? 'media.image' : 'media.video'] }))
  return dialog
}
const saves = (transport: ReturnType<typeof fixture>['transport']) => transport.mock.calls.filter(([operation]) => operation === 'save')
function advancedSettings(dialog: HTMLElement): HTMLDetailsElement {
  const details = within(dialog).getByText(zh['media.advanced'], { exact: true }).closest('details')
  if (details === null) throw new Error('Advanced settings disclosure is missing')
  return details
}
function expandAdvanced(dialog: HTMLElement): HTMLDetailsElement {
  const details = advancedSettings(dialog)
  const summary = details.querySelector('summary')
  if (summary === null) throw new Error('Advanced settings summary is missing')
  if (!details.open) fireEvent.click(summary)
  return details
}

describe('compact chat media preferences', () => {
  it('adds one settings button and does not read the remote catalog or show model prices before opening it', async () => {
    const f = fixture()
    const entry = await screen.findByRole('button', { name: zh['media.entryAria'] })
    await act(async () => { await Promise.resolve() })
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(entry.textContent).toBe(zh['media.entry'])
    expect(entry.textContent).not.toMatch(/积分|Picture|Video/u)
    expect(f.transport.mock.calls.map(([operation]) => operation)).toEqual(['read'])
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect({ entry: entry.textContent, aria: entry.getAttribute('aria-label'), buttons: screen.getAllByRole('button').length }).toMatchSnapshot()
  })

  it('saves a native model-only choice while advanced controls remain collapsed and mounted', async () => {
    const f = fixture({}, true, false, true, [], 'points/second', [nativeVideo(['480p', '720p'], true)])
    const dialog = await open('video')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Native Clip native-clip' })) })
    const details = advancedSettings(dialog)
    expect(details.open).toBe(false)
    expect(details.querySelector('select')).not.toBeNull()
    const save = within(dialog).getByRole('button', { name: zh['media.save'] })
    expect(save.hasAttribute('disabled')).toBe(false)
    expect({ model: 'Native Clip', advanced: within(details).getByText(zh['media.advanced']).textContent,
      expanded: details.open, hint: within(dialog).getByText(zh['media.modelOnlyHint']).textContent,
      saveEnabled: !save.hasAttribute('disabled') }).toMatchSnapshot()
    await act(async () => { fireEvent.click(save) })
    expect(saves(f.transport)).toHaveLength(1)
    expect(saves(f.transport)[0]?.[2]).toMatchObject({ schema_version: 2,
      video: { model: 'native-clip', parameters: {}, native: { schema_version: 1, model_version: 'current', parameters: {} } } })
  })

  it('preserves saved parameters when advanced settings are collapsed and the tabs change', async () => {
    const savedImage = { model: image.id, parameters: { size: '1536x1024', quality: 'high' } }
    const f = fixture({ image: savedImage })
    const dialog = await open()
    expect(advancedSettings(dialog).open).toBe(false)
    const details = expandAdvanced(dialog)
    expect(within(dialog).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.size'] }).value).toBe(JSON.stringify('1536x1024'))
    expect(within(details).getByText(zh['media.customParameters'])).toBeDefined()
    const summary = details.querySelector('summary')
    if (summary === null) throw new Error('Advanced settings summary is missing')
    fireEvent.click(summary)
    expect(details.open).toBe(false)
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.video'] }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Video One video-one' }))
    expect(advancedSettings(dialog).open).toBe(false)
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.image'] }))
    expect(advancedSettings(dialog).open).toBe(false)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(saves(f.transport)[0]?.[2]).toMatchObject({ image: savedImage, video: { model: video.id, parameters: {} } })
  })

  it('opens invalid saved parameters for correction instead of hiding or clearing them', async () => {
    const f = fixture({ image: { model: image.id, parameters: { size: 'retired-size' } } })
    const dialog = await open()
    expect(advancedSettings(dialog).open).toBe(true)
    expect(within(dialog).getByText(zh['media.advancedInvalid'])).toBeDefined()
    const size = within(dialog).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.size'] })
    expect(size.value).toBe(JSON.stringify('retired-size'))
    expect(within(dialog).getByRole('button', { name: zh['media.save'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(size, { target: { value: JSON.stringify('1024x1024') } })
    expect(within(dialog).queryByText(zh['media.advancedInvalid'])).toBeNull()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(saves(f.transport)[0]?.[2]).toMatchObject({ image: { model: image.id, parameters: { size: '1024x1024' } } })
  })

  it('preserves both tab drafts and saves the image and video selections in one acknowledged write', async () => {
    const f = fixture()
    const dialog = await open()
    fireEvent.change(within(dialog).getByRole('textbox', { name: zh['media.search'] }), { target: { value: 'picture' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Picture One picture-one' }))
    expandAdvanced(dialog)
    fireEvent.change(within(dialog).getByRole('combobox', { name: zh['media.param.size'] }), { target: { value: JSON.stringify('1536x1024') } })
    fireEvent.change(within(dialog).getByRole('combobox', { name: zh['media.param.quality'] }), { target: { value: JSON.stringify('high') } })
    expect(within(dialog).getAllByText('约 375 积分/张').length).toBeGreaterThan(0)
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.video'] }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Video One video-one' }))
    expandAdvanced(dialog)
    fireEvent.change(within(dialog).getByRole('combobox', { name: zh['media.param.resolution'] }), { target: { value: JSON.stringify('2K') } })
    expect(within(dialog).getAllByText('约 250 积分/秒').length).toBeGreaterThan(0)
    expect(within(dialog).getByRole('combobox', { name: zh['media.param.seconds'] }).textContent).not.toContain('15')
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.image'] }))
    expect(within(dialog).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.size'] }).value).toBe(JSON.stringify('1536x1024'))
    expect(within(dialog).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.quality'] }).value).toBe(JSON.stringify('high'))
    expect({ tabs: within(dialog).getAllByRole('tab').map(tab => tab.textContent), note: within(dialog).getByText(zh['media.price.note']).textContent,
      price: within(dialog).getAllByText('约 375 积分/张').map(value => value.textContent),
      parameters: within(dialog).getAllByRole('combobox').map(value => value.getAttribute('aria-label')) }).toMatchSnapshot()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(saves(f.transport)).toHaveLength(1)
    expect(saves(f.transport)[0]?.[2]).toMatchObject({ image: { model: image.id, parameters: { size: '1536x1024', quality: 'high' } },
      video: { model: video.id, parameters: { resolution: '2K' } } })
    expect(f.controller.promptHint()?.revision).toBe('d'.repeat(64))
    expect(screen.getByRole('button', { name: zh['media.entryAria'] }).textContent).toBe(zh['media.entry'])
  })

  it('cancels both unsaved tab drafts without changing preferences and closes with Escape', async () => {
    const f = fixture()
    const dialog = await open()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Picture One picture-one' }))
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.video'] }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Video One video-one' }))
    fireEvent.click(within(dialog).getByRole('button', { name: zh['media.cancel'] }))
    expect(saves(f.transport)).toHaveLength(0)
    expect(f.controller.hooks.mediaPreferences.getSnapshot().saved).toMatchObject({ image: null, video: null })
    const reopened = await open('video')
    expect(within(reopened).getByRole('button', { name: /跟随平台默认/u }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps a compatible saved native video unflagged before opening its tab and preserves its settings', async () => {
    const saved = { model: 'native-clip', parameters: {}, native: {
      schema_version: 1, model_version: 'previous', intent: 'text', parameters: { resolution: '720p' },
    } } as const
    const f = fixture({ video: saved }, true, false, true, [], 'points/second', [nativeVideo(['480p', '720p'])])
    const dialog = await open()
    const tab = within(dialog).getByRole('tab', { name: zh['media.video'] })
    expect(tab.textContent).toBe(zh['media.video'])
    fireEvent.click(tab)
    expandAdvanced(dialog)
    expect(within(dialog).getByRole<HTMLSelectElement>('combobox', { name: '视频分辨率' }).value).toBe('720p')
    expect(tab.textContent).toBe(zh['media.video'])
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.image'] }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Picture One picture-one' }))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(saves(f.transport)[0]?.[2]?.video).toEqual(saved)
  })

  it('reserves the unavailable warning for a confirmed missing model, including after a failed recheck', async () => {
    const f = fixture({ video: { model: 'retired-video', parameters: {} } })
    await act(async () => { await Promise.resolve() })
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof requestPreferences>>>()
    f.transport.mockImplementationOnce(() => pending.promise)
    const dialog = await open('video')
    expect(within(dialog).getByText(zh['media.loading'])).toBeDefined()
    expect(within(dialog).queryByText(/不可用/u)).toBeNull()
    await act(async () => { pending.resolve({ ok: false, failure: 'network' }) })
    expect(within(dialog).getByText(zh['media.error.network'])).toBeDefined()
    expect(within(dialog).queryByText(/不可用/u)).toBeNull()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.retry'] })) })
    expect(within(dialog).getByText('retired-video 当前不可用')).toBeDefined()
    f.transport.mockResolvedValueOnce({ ok: false, failure: 'network' })
    await act(async () => { await f.controller.loadCatalog() })
    expect(within(dialog).getByText(zh['media.error.network'])).toBeDefined()
    expect(within(dialog).queryByText(/不可用/u)).toBeNull()
    expect(saves(f.transport)).toHaveLength(0)
  })

  it('checks a changed inactive video draft against a refreshed catalog before permitting a save', async () => {
    const videos = [nativeVideo(['480p', '720p'])]
    const f = fixture({}, true, false, true, [], 'points/second', videos)
    const dialog = await open('video')
    const save = within(dialog).getByRole('button', { name: zh['media.save'] })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Native Clip native-clip' }))
    expandAdvanced(dialog)
    fireEvent.change(within(dialog).getByRole('combobox', { name: '视频分辨率' }), { target: { value: '720p' } })
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.image'] }))
    expect(save.hasAttribute('disabled')).toBe(false)
    videos[0] = nativeVideo(['480p', '1080p'])
    await act(async () => { await f.controller.loadCatalog() })
    expect(save.hasAttribute('disabled')).toBe(true)
    expect(within(dialog).getByRole('alert').textContent).toContain('请打开视频页签核对参数')
    const tab = within(dialog).getByRole('tab', { name: zh['media.video'] })
    fireEvent.click(tab)
    expect(tab.textContent).toContain(zh['media.needsAdjustment'])
    expect(tab.textContent).not.toContain(zh['media.unavailableShort'])
    expect(save.hasAttribute('disabled')).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: zh['media.clearParameters'] }))
    expect(save.hasAttribute('disabled')).toBe(false)
    expect(saves(f.transport)).toHaveLength(0)
  })

  it('allows saving another kind and resetting while unchanged unavailable choices remain preserved', async () => {
    const oldVideo = { model: 'retired-video', parameters: { resolution: '4K' } }
    const f = fixture({ image: { model: 'retired-image', parameters: {} }, video: oldVideo })
    const dialog = await open()
    expect(within(dialog).getByRole('tab', { name: zh['media.video'] }).textContent).toContain(zh['media.unavailableShort'])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Picture One picture-one' }))
    expect(within(dialog).getByRole('button', { name: zh['media.save'] }).hasAttribute('disabled')).toBe(false)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(saves(f.transport)[0]?.[2]).toMatchObject({ image: { model: image.id, parameters: {} }, video: oldVideo })
    const reopened = await open('video')
    expect(within(reopened).getByText('retired-video 当前不可用')).toBeDefined()
    fireEvent.click(within(reopened).getByRole('button', { name: /跟随平台默认/u }))
    await act(async () => { fireEvent.click(within(reopened).getByRole('button', { name: zh['media.save'] })) })
    expect(f.controller.hooks.mediaPreferences.getSnapshot().saved?.video).toBeNull()
  })

  it('blocks only changed invalid parameters and keeps the other tab draft until they are corrected', async () => {
    const f = fixture()
    const dialog = await open()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Picture One picture-one' }))
    expandAdvanced(dialog)
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: zh['media.param.seed'] }), { target: { value: '1.5' } })
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.video'] }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Video One video-one' }))
    expect(within(dialog).getByRole('tab', { name: zh['media.image'] }).textContent).toContain(zh['media.needsAdjustment'])
    expect(within(dialog).getByRole('alert').textContent).toContain('请调整图片参数')
    expect(within(dialog).getByRole('button', { name: zh['media.save'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(within(dialog).getByRole('tab', { name: zh['media.image'] }))
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: zh['media.param.seed'] }), { target: { value: '2' } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(saves(f.transport)[0]?.[2]).toMatchObject({ image: { model: image.id, parameters: { seed: 2 } },
      video: { model: video.id, parameters: {} } })
  })

  it('retains both drafts on conflict and merges only an unedited kind after an explicit catalog recheck', async () => {
    const f = fixture()
    const dialog = await open()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Picture One picture-one' }))
    f.setFailure(true)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(within(dialog).getByRole('alert').textContent).toContain(zh['media.error.conflict'])
    f.setCanonical({ schema_version: 1, scope: 'b'.repeat(64), revision: 'e'.repeat(64), image: null,
      video: { model: video.id, parameters: { resolution: '2K' } } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.retry'] })) })
    expect(within(dialog).getByRole('button', { name: 'Picture One picture-one' }).getAttribute('aria-pressed')).toBe('true')
    f.setFailure(false)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(saves(f.transport)[1]?.[2]).toMatchObject({ expected_revision: 'e'.repeat(64), image: { model: image.id, parameters: {} },
      video: { model: video.id, parameters: { resolution: '2K' } } })
  })

  it('compares scalar parameters by meaning rather than insertion order', async () => {
    const f = fixture({ image: { model: image.id, parameters: { size: '1024x1024', quality: 'standard' } } })
    const dialog = await open()
    expandAdvanced(dialog)
    fireEvent.click(within(dialog).getByRole('button', { name: zh['media.clearParameters'] }))
    fireEvent.change(within(dialog).getByRole('combobox', { name: zh['media.param.quality'] }), { target: { value: JSON.stringify('standard') } })
    fireEvent.change(within(dialog).getByRole('combobox', { name: zh['media.param.size'] }), { target: { value: JSON.stringify('1024x1024') } })
    expect(within(dialog).getByRole('button', { name: zh['media.save'] }).hasAttribute('disabled')).toBe(true)
    expect(saves(f.transport)).toHaveLength(0)
  })

  it('preserves saved and edited parameters when the selected model is clicked again', async () => {
    const f = fixture({ image: { model: image.id, parameters: { size: '1536x1024', quality: 'high' } } })
    const dialog = await open()
    expandAdvanced(dialog)
    const current = within(dialog).getByRole('button', { name: 'Picture One picture-one' })
    fireEvent.click(current)
    expect(within(dialog).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.size'] }).value).toBe(JSON.stringify('1536x1024'))
    expect(within(dialog).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.quality'] }).value).toBe(JSON.stringify('high'))
    expect(within(dialog).getByRole('button', { name: zh['media.save'] }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(within(dialog).getByRole('combobox', { name: zh['media.param.quality'] }), { target: { value: JSON.stringify('standard') } })
    fireEvent.click(current)
    expect(within(dialog).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.quality'] }).value).toBe(JSON.stringify('standard'))
    expect(within(dialog).getByRole('button', { name: zh['media.save'] }).hasAttribute('disabled')).toBe(false)
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    const reopened = await open()
    expandAdvanced(reopened)
    expect(within(reopened).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.size'] }).value).toBe(JSON.stringify('1536x1024'))
    expect(within(reopened).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.quality'] }).value).toBe(JSON.stringify('standard'))
    expect(saves(f.transport)[0]?.[2]).toMatchObject({ image: { model: image.id, parameters: { size: '1536x1024', quality: 'standard' } } })
    fireEvent.click(within(reopened).getByRole('button', { name: zh['media.clearParameters'] }))
    expect(within(reopened).getByRole<HTMLSelectElement>('combobox', { name: zh['media.param.size'] }).value).toBe('')
  })

  it('clears prior-model parameters and preserves a one-image default-only choice after reopening', async () => {
    const onlyDefault: PreferenceModel = { id: 'ys-image-default', displayName: 'Default Image', kind: 'image',
      verified: false, source: 'fixture', notes: [], params: { sizes: [], resolutions: [], qualities: [], backgrounds: [],
        formats: [], moderations: [], maxCount: 1, seed: false } }
    const f = fixture({ image: { model: image.id, parameters: { size: '1536x1024', quality: 'high', seed: 4 } } }, true, false, true, [onlyDefault])
    const dialog = await open()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Default Image ys-image-default' }))
    expandAdvanced(dialog)
    expect(within(dialog).queryByRole('combobox')).toBeNull()
    expect(within(dialog).queryByRole('spinbutton', { name: zh['media.param.seed'] })).toBeNull()
    expect(within(dialog).getByRole('spinbutton', { name: zh['media.param.count'] }).hasAttribute('disabled')).toBe(true)
    expect(dialog.querySelector('input[type="file"]')).toBeNull()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
    expect(saves(f.transport)[0]?.[2]).toMatchObject({ image: { model: onlyDefault.id, parameters: {} } })
    const reopened = await open()
    expect(within(reopened).getByRole('button', { name: 'Default Image ys-image-default' }).getAttribute('aria-pressed')).toBe('true')
    expandAdvanced(reopened)
    expect(within(reopened).queryByRole('combobox')).toBeNull()
    expect(within(reopened).getByRole('spinbutton', { name: zh['media.param.count'] }).hasAttribute('disabled')).toBe(true)
    expect(within(reopened).getByRole('button', { name: zh['media.save'] }).hasAttribute('disabled')).toBe(true)
  })

  it('discards an open draft when the account identity changes', async () => {
    const f = fixture()
    const dialog = await open()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Picture One picture-one' }))
    expandAdvanced(dialog)
    fireEvent.change(within(dialog).getByRole('combobox', { name: zh['media.param.quality'] }), { target: { value: JSON.stringify('high') } })
    await act(async () => { f.switchAccount() })
    expect(screen.queryByRole('dialog')).toBeNull()
    const reopened = await open()
    expect(within(reopened).getByRole('button', { name: /跟随平台默认/u }).getAttribute('aria-pressed')).toBe('true')
    expect(within(reopened).queryByRole('combobox')).toBeNull()
    expect(f.controller.promptHint()).toBeUndefined()
    expect(saves(f.transport)).toHaveLength(0)
  })

  it('allows model-only choices without a reliable price and discards the editor on sign-out', async () => {
    const f = fixture({}, true, false, false)
    const dialog = await open('video')
    expect(within(dialog).getAllByText('按规格报价（积分）').length).toBeGreaterThan(0)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Video One video-one' }))
    expect(within(dialog).getByRole('button', { name: zh['media.save'] }).hasAttribute('disabled')).toBe(false)
    await act(async () => { f.signOut() })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: zh['media.entryAria'] })).toBeNull()
    expect(saves(f.transport)).toHaveLength(0)
  })

  it('hides addressed-subagent controls and uses English chrome', async () => {
    fixture({}, false)
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    fixture({}, true, true)
    expect(await screen.findByRole('button', { name: en['media.entryAria'] })).toHaveProperty('textContent', en['media.entry'])
  })
})

it('generic per-video pricing: labels the backend whole-work unit without multiplying by its seconds', async () => {
  fixture({}, true, false, true, [], 'points/video')
  const dialog = await open('video')
  expect(within(dialog).getAllByText('约 125–250 积分/条').length).toBeGreaterThan(0)
  expect(within(dialog).queryByText(/积分\/秒/u)).toBeNull()
})


it('edits reference-only native settings through the shared controls and saves ordered values without generation I/O', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => { throw new Error('Preferences must not create media operations') })
  vi.stubGlobal('fetch', fetcher)
  const native = { id: 'native-reference-image', kind: 'image', display_name: 'Native Reference Image', enabled: true, model_version: 'native-v1',
    parameters_schema: { type: 'object', additionalProperties: false, properties: {
      prompt: { type: 'string' }, images: { type: 'array' },
      size: { type: 'string', enum: ['2K', '4K'], 'x-ycapi-contract': { label: { zh: '原生尺寸' } } },
      aspect_ratio: { type: 'string', enum: ['1:1', '16:9'], 'x-ycapi-contract': { label: { zh: '原生比例' } } },
      voices: { type: 'array', items: { type: 'string' }, 'x-ycapi-contract': { type: 'multi_enum', enum: ['first', 'second'], label: { zh: '音色列表' } } },
    } },
    asset_fields: [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 1, max_items: 3, mime_types: ['image/png'], constraints: {} }],
    intents: [{ id: 'reference', label: '参考图片', requires_assets: true }],
    pricing: { display: '', credits_per_yuan: 1000, quote_required: true } }
  const f = fixture({}, true, false, true, [{ ...image, id: native.id, displayName: native.display_name, params: {}, native }])
  const dialog = await open()
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: `${native.display_name} ${native.id}` })) })
  expandAdvanced(dialog)
  const editor = within(dialog).getByRole('region')
  await act(async () => {
    fireEvent.change(within(editor).getByRole('combobox', { name: '原生尺寸' }), { target: { value: '2K' } })
    fireEvent.change(within(editor).getByRole('combobox', { name: '原生比例' }), { target: { value: '16:9' } })
    fireEvent.click(within(editor).getByRole('checkbox', { name: 'second' }))
  })
  await act(async () => { fireEvent.click(within(editor).getByRole('checkbox', { name: 'first' })) })
  const intent = within(editor).getAllByRole('combobox').find(input => [...input.querySelectorAll('option')].some(option => option.value === 'reference'))
  if (intent === undefined) throw new Error('Native input selector is missing')
  await act(async () => { fireEvent.change(intent, { target: { value: 'reference' } }) })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: zh['media.save'] })) })
  expect(saves(f.transport)).toHaveLength(1)
  expect(saves(f.transport)[0]?.[2]).toMatchObject({ schema_version: 2,
    image: { model: native.id, parameters: {}, native: { schema_version: 1, model_version: 'native-v1', intent: 'reference',
      parameters: { size: '2K', aspect_ratio: '16:9', voices: ['second', 'first'] } } } })
  expect(fetcher).not.toHaveBeenCalled()
})
