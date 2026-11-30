import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { MediaPreferencesStore, mediaPreferencesScope, mediaPreferenceSelectionSchema, nativeMediaPreferenceSelectionSchema,
  validateMediaPreference } from '../src/media-preferences.ts'
import type { MediaPreferenceSelection, NativeMediaPreferenceSelection } from '../src/media-preferences-types.ts'
import type { ModelCapability } from '../src/media.ts'
import { preferenceModels } from './media-preferences.fixture.ts'
import { projectNativeMediaDirectory } from '../src/media-native-preferences.ts'
import type { MediaV2Model, MediaV2Value } from '../src/media-v2-protocol.ts'



const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-media-preferences-'))
  roots.push(directory)
  const store = new MediaPreferencesStore(join(directory, 'preferences'))
  const scope = mediaPreferencesScope('https://example.test/harness/', '7')
  const owner = 'a'.repeat(64)
  const save = async (image: MediaPreferenceSelection | null, video: MediaPreferenceSelection | null,
    models: readonly ModelCapability[] = preferenceModels) => {
    const previous = await store.read(scope)
    return store.save(scope, owner, { schema_version: 2, expected_account_owner: owner,
      expected_revision: previous.revision, image, video }, models, async () => {})
  }
  return { directory, store, scope, owner, save }
}

describe('stable private media choices', () => {
  it('isolates backend prefixes and accounts while retaining choices across token renewal', async () => {
    const { directory, store, scope, save } = await fixture()
    const selected = await save({ model: 'image-a', parameters: { resolution: '2k', size: '16:9' } }, null)
    expect(selected.scope).toBe(scope)
    expect(mediaPreferencesScope('https://example.test/harness', '7')).toBe(scope)
    for (const other of [mediaPreferencesScope('https://example.test/other', '7'), mediaPreferencesScope('https://example.test/harness', '8')]) {
      expect((await store.read(other)).image).toBeNull()
    }
    const reopened = new MediaPreferencesStore(join(directory, 'preferences'))
    expect(await reopened.read(scope)).toEqual(selected)
    const file = join(directory, 'preferences', `${scope}.v2.json`)
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await readFile(file, 'utf8')).not.toMatch(/token|password|prompt|reference/iu)
  })

  it('CAS prevents a stale window from replacing newer preferences and rechecks the login', async () => {
    const { store, scope, owner, save } = await fixture()
    const initial = await store.read(scope)
    const next = await save({ model: 'image-b', parameters: {} }, null)
    await expect(store.save(scope, owner, { schema_version: 1, expected_account_owner: owner,
      expected_revision: initial.revision, image: null, video: null }, preferenceModels, async () => {}))
      .rejects.toMatchObject({ code: 'MEDIA_PREFERENCES_CONFLICT' })
    await expect(store.save(scope, owner, { schema_version: 1, expected_account_owner: 'b'.repeat(64),
      expected_revision: next.revision, image: null, video: null }, preferenceModels, async () => {}))
      .rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
    await expect(store.save(scope, owner, { schema_version: 1, expected_account_owner: owner,
      expected_revision: next.revision, image: null, video: null }, preferenceModels, async () => { throw new Error('new login') }))
      .rejects.toThrow('new login')
    expect(await store.read(scope)).toEqual(next)
  })

  it('permits model-only and matching partial specifications, rejects Cartesian products and hidden values', async () => {
    const { save } = await fixture()
    await expect(save({ model: 'image-a', parameters: {} }, { model: 'video-b', parameters: { resolution: '1080P' } })).resolves.toBeDefined()
    for (const image of [{ model: 'image-a', parameters: { size: '1:1', resolution: '2k' } },
      { model: 'image-a', parameters: { prompt: 'never persist this' } },
      { model: 'image-a', parameters: { reference_images: '/private/user/image.png' } },
      { model: 'image-a', parameters: { count: 900 } }, { model: 'missing', parameters: {} }]) {
      await expect(save(image, null)).rejects.toHaveProperty('code')
    }
    expect(() =>{  validateMediaPreference('video', { model: 'video-b', parameters: { seconds: 5, resolution: '1080P' } }, preferenceModels) })
      .toThrow(expect.objectContaining({ code: 'MEDIA_PARAMETERS_INVALID' }))
    expect(() =>{  validateMediaPreference('image', { model: 'MiniMax-H3', parameters: {} }, preferenceModels) })
      .toThrow(expect.objectContaining({ code: 'MEDIA_MODEL_UNAVAILABLE' }))
  })

  it('keeps a removed preference visible but prevents saving it as an available model', async () => {
    const { store, scope, save } = await fixture()
    const saved = await save({ model: 'image-b', parameters: {} }, null)
    expect(await store.read(scope)).toEqual(saved)
    await expect(save({ model: 'image-b', parameters: { size: '1:1' } }, null, preferenceModels.filter(model => model.id !== 'image-b')))
      .rejects.toMatchObject({ code: 'MEDIA_MODEL_UNAVAILABLE' })
    expect((await save(null, null)).image).toBeNull()
  })

  it('lets each kind reset independently after both saved models are removed', async () => {
    const { store, scope, owner, save } = await fixture()
    const saved = await save({ model: 'image-b', parameters: {} }, { model: 'video-b', parameters: {} })
    const imageReset = await store.save(scope, owner, { schema_version: 2, expected_account_owner: owner,
      expected_revision: saved.revision, image: null, video: saved.video }, [], async () => {})
    expect(imageReset).toMatchObject({ image: null, video: saved.video })
    const cleared = await store.save(scope, owner, { schema_version: 2, expected_account_owner: owner,
      expected_revision: imageReset.revision, image: null, video: null }, [], async () => {})
    expect(cleared).toMatchObject({ image: null, video: null })
  })

  it('returns a contained local failure for malformed and oversized files', async () => {
    const { directory, store, scope, save } = await fixture()
    await save(null, null)
    const file = join(directory, 'preferences', `${scope}.v2.json`)
    for (const value of ['{broken', 'x'.repeat(65_537), JSON.stringify({ schema_version: 2, scope: 'b'.repeat(64), image: null, video: null })]) {
      await writeFile(file, value)
      await expect(store.read(scope)).rejects.toMatchObject({ code: 'MEDIA_PREFERENCES_UNAVAILABLE' })
    }
  })
})

function nativeModel(): ModelCapability {
  const native: MediaV2Model = { id: 'native-reference-only', display_name: 'Native reference', kind: 'image',
    model_version: 'native-version-2', enabled: true, parameters_schema: { type: 'object', additionalProperties: false,
      properties: { prompt: { type: 'string' }, images: { type: 'array', items: { type: 'string' } },
        count: { type: 'integer', minimum: 1, maximum: 50 }, output_format: { type: 'string', enum: ['png', 'webp'] },
        controls: { type: 'object', additionalProperties: false, properties: {
          sequence: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 9 } },
          enabled: { type: 'boolean' },
        } } }, required: ['prompt', 'images'] },
    asset_fields: [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 1, max_items: 6,
      mime_types: ['image/png'], constraints: {} }], intents: [{ id: 'reference', label: 'Reference', requires_assets: true }],
    pricing: { display: '按实际报价', quote_required: true, credits_per_yuan: 1000 } }
  const model = projectNativeMediaDirectory(native)
  if (model === undefined) throw new Error('Native directory entry missing')
  return model
}

describe('native static preferences and released predecessor preservation', () => {
  it('omits optional undefined keys from the exact preference and snapshot shape', () => {
    const legacy = mediaPreferenceSelectionSchema.parse({ model: 'legacy', parameters: {}, native: undefined })
    expect(Object.hasOwn(legacy, 'native')).toBe(false)
    const native = nativeMediaPreferenceSelectionSchema.parse({ schema_version: 1, model_version: 'current',
      parameters: {}, intent: undefined })
    expect(Object.hasOwn(native, 'intent')).toBe(false)
    expect(mediaPreferenceSelectionSchema.parse({ model: 'native', parameters: {}, native })).toEqual({
      model: 'native', parameters: {}, native: { schema_version: 1, model_version: 'current', parameters: {} },
    })
  })

  it('saves native reference defaults independently from required generation prompts and materials', async () => {
    const { store, scope, save } = await fixture(), model = nativeModel()
    const native: NativeMediaPreferenceSelection = { schema_version: 1,
      model_version: model.nativeModelVersion ?? '', intent: 'reference', parameters: { count: 3,
        output_format: 'webp', controls: { enabled: true, sequence: [3, 1, 2] } } }
    const selected: MediaPreferenceSelection = { model: model.id, parameters: {}, native }
    const saved = await save(selected, null, [model])
    expect((await store.read(scope)).image).toEqual(saved.image)
    expect(saved.image?.native?.parameters).toEqual(selected.native?.parameters)
    expect(model.params).toMatchObject({ maxEdits: 0, maxCount: 1 })
    expect(model.native?.asset_fields[0]?.max_items).toBe(6)
    expect(() =>{  validateMediaPreference('image', { ...selected, parameters: { count: 1 } }, [model]) }).toThrow()
    expect(() =>{  validateMediaPreference('image', { ...selected, native: { ...native, model_version: 'old' } }, [model]) }).not.toThrow()
    expect(() =>{  validateMediaPreference('image', { ...selected, native: { ...native, intent: 'text' } }, [model]) }).toThrow()
  })

  it('retains saved defaults across compatible catalog changes and rejects removed values without rewriting the saved native selection', async () => {
    const { save, store, scope } = await fixture(), model = nativeModel()
    const native: NativeMediaPreferenceSelection = { schema_version: 1, model_version: model.nativeModelVersion ?? '',
      intent: 'reference', parameters: { output_format: 'webp', count: 3 } }
    const saved = await save({ model: model.id, parameters: {}, native }, null, [model])
    if (model.native === undefined) throw new Error('Expected full native fixture')
    const compatible = { ...model, native: { ...model.native, model_version: 'catalog-after-price-update' } }
    expect(() =>{  validateMediaPreference('image', saved.image, [compatible]) }).not.toThrow()
    const properties = model.native.parameters_schema.properties
    const incompatible = { ...compatible, native: { ...compatible.native, parameters_schema: {
      type: 'object', properties: { ...typeof properties === 'object' && properties !== null ? properties : {},
        output_format: { type: 'string', enum: ['png'] } },
    } } }
    expect(() =>{  validateMediaPreference('image', saved.image, [incompatible]) }).toThrow()
    expect(await store.read(scope)).toEqual(saved)
    expect(saved.image?.native).toEqual(native)
  })

  it('writes one schema-2 successor without changing the released scalar file and refuses a stale schema-1 writer', async () => {
    const { directory, store, scope, owner } = await fixture()
    const folder = join(directory, 'preferences'), original = join(folder, `${scope}.json`)
    await mkdir(folder, { recursive: true })
    const bytes = JSON.stringify({ schema_version: 1, scope, image: { model: 'image-b', parameters: {} }, video: null }) + '\n'
    await writeFile(original, bytes)
    const legacy = await store.read(scope)
    const saved = await store.save(scope, owner, { schema_version: 1, expected_account_owner: owner,
      expected_revision: legacy.revision, image: legacy.image, video: null }, preferenceModels, async () => {})
    expect(await readFile(original, 'utf8')).toBe(bytes)
    expect(saved.revision).not.toBe(legacy.revision)
    expect(JSON.parse(await readFile(join(folder, `${scope}.v2.json`), 'utf8'))).toMatchObject({ schema_version: 2 })
    await expect(store.save(scope, owner, { schema_version: 1, expected_account_owner: owner,
      expected_revision: saved.revision, image: null, video: null }, preferenceModels, async () => {}))
      .rejects.toMatchObject({ code: 'MEDIA_PREFERENCES_CONFLICT' })
    await writeFile(join(folder, `${scope}.v2.json`), '{broken')
    await expect(store.read(scope)).rejects.toMatchObject({ code: 'MEDIA_PREFERENCES_UNAVAILABLE' })
    expect(await readFile(original, 'utf8')).toBe(bytes)
  })

  const prototypeInput: unknown = JSON.parse('{"__proto__":{"polluted":true}}')
  it.each([
    { prompt: 'private brief' }, { images: ['opaque-reference'] },
    { controls: { sequence: [1, 2], authorization: 'Bearer private' } },
    { output_format: 'https://private.example/file.png' }, { output_format: '/Users/private/file.png' },
    { output_format: 'C:\\private\\file.png' }, { output_format: 'ma_Reference1' },
    { output_format: '12345678-abcd-abcd-abcd-123456789abc' }, { count: 51 },
    { controls: { sequence: [10] } }, { controls: prototypeInput },
    { controls: { sequence: Array.from({ length: 129 }, () => 1) } },
  ])('rejects private material and unsupported static input without changing saved choices: %j', async (parameters) => {
    const { store, scope, owner } = await fixture(), model = nativeModel(), before = await store.read(scope)
    await expect(store.save(scope, owner, { schema_version: 2, expected_account_owner: owner,
      expected_revision: before.revision, image: { model: model.id, parameters: {}, native: { schema_version: 1,
        model_version: model.nativeModelVersion ?? '', parameters } }, video: null }, [model], async () => {}))
      .rejects.toHaveProperty('code')
    expect(await store.read(scope)).toEqual(before)
  })

  it('canonicalizes nested object order while retaining ordered arrays and native version in the revision', async () => {
    const { save } = await fixture(), model = nativeModel()
    const select = (parameters: Record<string, MediaV2Value>): MediaPreferenceSelection => ({
      model: model.id, parameters: {}, native: { schema_version: 1, model_version: model.nativeModelVersion ?? '', parameters } })
    const first = await save(select({ controls: { enabled: true, sequence: [2, 1] }, count: 2 }), null, [model])
    const same = await save(select({ count: 2, controls: { sequence: [2, 1], enabled: true } }), null, [model])
    expect(same.revision).toBe(first.revision)
    const reordered = await save(select({ count: 2, controls: { sequence: [1, 2], enabled: true } }), null, [model])
    expect(reordered.revision).not.toBe(first.revision)
  })

  it('allows declared static preset identifiers while rejecting unavailable options', async () => {
    const { save } = await fixture(), model = nativeModel()
    const schema = model.native?.parameters_schema.properties as Record<string, unknown>
    const preset = '12345678-abcd-abcd-abcd-123456789abc'
    schema.output_format = { type: 'string', enum: [preset, 'metadata:verbose', 'webp'], 'x-ycapi-contract': {
      options: [{ value: preset, available: true }, { value: 'metadata:verbose', available: true }, { value: 'webp', available: false }],
    } }
    const choice = (value: string): MediaPreferenceSelection => ({ model: model.id, parameters: {}, native: {
      schema_version: 1, model_version: model.nativeModelVersion ?? '', parameters: { output_format: value },
    } })
    await expect(save(choice(preset), null, [model])).resolves.toBeDefined()
    await expect(save(choice('metadata:verbose'), null, [model])).resolves.toBeDefined()
    await expect(save(choice('webp'), null, [model])).rejects.toHaveProperty('code')
  })

  it('validates complete selected nested objects and rejects unknown validation operators', async () => {
    const { save } = await fixture(), model = nativeModel()
    const schema = model.native?.parameters_schema.properties as Record<string, unknown>
    const controls = { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'],
      minProperties: 1, maxProperties: 2 }
    schema.controls = controls
    const choice = (value: MediaV2Value): MediaPreferenceSelection => ({ model: model.id, parameters: {}, native: {
      schema_version: 1, model_version: model.nativeModelVersion ?? '', parameters: { controls: value },
    } })
    await expect(save(choice({ enabled: true }), null, [model])).resolves.toBeDefined()
    await expect(save(choice({}), null, [model])).rejects.toHaveProperty('code')
    await expect(save(choice({ enabled: true, extra: 2, third: 3 }), null, [model])).rejects.toHaveProperty('code')
    await expect(save(choice({ enabled: true, preset: 'standard' }), null, [model])).resolves.toBeDefined()
    await expect(save(choice({ enabled: true, unknown: 'ma_PrivateReference' }), null, [model])).rejects.toHaveProperty('code')
    schema.controls = { ...controls, dependentRequired: { enabled: ['future'] } }
    await expect(save(choice({ enabled: false }), null, [model])).rejects.toHaveProperty('code')
  })

  it('bounds native trees and serialized UTF-8 before retaining any defaults', () => {
    const accepts = (parameters: object): boolean => nativeMediaPreferenceSelectionSchema.safeParse({
      schema_version: 1, model_version: 'current', parameters,
    }).success
    let nested: object = {}
    for (let index = 0; index < 8; index += 1) nested = { nested }
    expect(accepts(nested)).toBe(true)
    expect(accepts({ nested })).toBe(false)
    expect(accepts({ values: Array.from({ length: 128 }, () => false) })).toBe(true)
    expect(accepts({ values: Array.from({ length: 129 }, () => false) })).toBe(false)
    expect(accepts(Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`control${index}`, true])))).toBe(true)
    expect(accepts(Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`control${index}`, true])))).toBe(false)
    expect(accepts({ value: '界'.repeat(4096) })).toBe(true)
    expect(accepts({ value: '界'.repeat(4097) })).toBe(false)
    expect(accepts({ first: '界'.repeat(4096), second: '界'.repeat(4096) })).toBe(false)
    expect(accepts({ value: '../private.png' })).toBe(false)
    expect(accepts({ value: '~\\private.png' })).toBe(false)
    expect(accepts(Object.fromEntries(Array.from({ length: 16 }, (_, index) =>
      [`row${index}`, Array.from({ length: 128 }, () => false)])))).toBe(false)
  })
})
