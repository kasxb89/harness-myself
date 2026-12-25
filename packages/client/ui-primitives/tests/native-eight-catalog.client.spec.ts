/** Read eight actual Go projections through the UI decoder; DTO envelopes and asset receipts are synthetic. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mediaV2Defaults, mediaV2FormIssues, type MediaV2SelectedAsset } from '../src/client/media-v2-form.ts'
import { isMediaV2Value, mediaV2Object, parseMediaV2Catalog as parseClientCatalog } from '../src/client/media-v2-types.ts'
import type { MediaV2Intent, MediaV2Kind, MediaV2Model, MediaV2Value } from '../src/client/media-v2-types.ts'

const bytes = readFileSync(new URL('./fixtures/native-eight-20261225/eight-projections.json', import.meta.url))
function object(value: unknown): Record<string, unknown> {
  const result = mediaV2Object(value)
  if (result === null) throw new Error('Expected Go projection object')
  return result
}
function rows(value: unknown): readonly Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error('Expected Go projection entries')
  return value.map(object)
}
function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected Go projection text')
  return value
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Expected Go projection number')
  return value
}
function kind(value: unknown): MediaV2Kind {
  if (value !== 'image' && value !== 'video' && value !== 'audio') throw new Error('Expected Go media kind')
  return value
}
function intent(value: unknown): MediaV2Intent {
  if (value !== 'text' && value !== 'reference' && value !== 'frames' && value !== 'transform') throw new Error('Expected Go media intent')
  return value
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const record = mediaV2Object(value)
  if (record !== null) return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
  const encoded = JSON.stringify(value)
  if (encoded === undefined) throw new Error('Expected finite fixture JSON')
  return encoded
}
function digest(value: unknown): string { return createHash('sha256').update(canonical(value)).digest('hex') }

const fixture = object(JSON.parse(bytes.toString('utf8'))), source = object(fixture.source)
const entries = rows(fixture.models), cases = rows(fixture.cases), apiOnly = rows(fixture.api_only_cases)
const metadata = object(fixture.asset_metadata), now = 1_900_000_000
const expectedEntries: Readonly<Record<string, string>> = {
  'ycapi-seedance-2-5-special': 'b18377ab7ff17c5262d91432ff48f148b54dc456bdbbb88e4127b9e62ed67d5d',
  'ycapi-seedance-2-0-special': 'd526ed1d118cca3b479951639c9fe855a543c308bb8352c19fab9801ab500bde',
  'ycapi-magi-2-special': '264da4eaa750d10deac41c65bdaae16f5c8fbd219c4df361da5c95816546e54c',
  'ycapi-muse-video': '1cb3ee08037d5d5c123a539e0fcf58a6aa2790b15f34e7c6bb4f8084f45c58a2',
  'ycapi-kling-v4': 'c0fd95e4e23a99eaf3d8cbda35d84f1872a0fc51134579512745fa0269f54197',
  'ycapi-minimax-h3': 'c1cd438b8b33dda5a82e3eb62e2b0f6b7af744f0c29ac0a53d1fa77e6b7e8d5c',
  'ycapi-veo-4-omni': 'd061f3f3daa3d1de4af161792a0af80060a9c4257b275aea13773cd75987f2ac',
  'ycapi-seedance-2-0-ecom-special': 'b9bd0ebc9501a3d47a042488de0fa61fadb60fe26a69f68e498fe52605847635',
}
const fallbackMimes = { image: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
  video: ['video/mp4', 'video/webm'], audio: ['audio/mpeg', 'audio/wav', 'audio/mp4'] } as const
const envelope = {
  capabilities: { media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true,
    material_conditions_v1: true, parameter_conditions_v1: true },
  credits_per_yuan: 1000,
  models: entries.map((entry) => {
    const projection = object(entry.projection), properties = object(object(projection.parameters_schema).properties)
    return { id: projection.id, display_name: projection.display_name, kind: projection.kind, enabled: projection.enabled,
      model_version: 'synthetic-eight-source-projection', parameters_schema: projection.parameters_schema,
      asset_fields: rows(projection.asset_fields).map((field) => {
        let mimes = field.mime_types
        if (!Array.isArray(mimes) || mimes.length === 0) mimes = fallbackMimes[kind(field.media_kind)]
        return { name: field.name, media_kind: field.media_kind, native_shape: field.shape,
          min_items: field.min, max_items: field.max, mime_types: mimes,
          constraints: object(properties[text(field.name)])['x-ycapi-contract'] }
      }),
      intents: (Array.isArray(projection.intents) ? projection.intents : []).map((value) => {
        const id = intent(value)
        return { id, label: id, requires_assets: id !== 'text' }
      }),
      ...projection.conditions === null ? {} : { conditions: projection.conditions },
      ...projection.parameter_conditions === null ? {} : { parameter_conditions: projection.parameter_conditions },
      pricing: { display: 'Synthetic display-only metadata; no quoted price', credits_per_yuan: 1000, quote_required: true },
    }
  }),
}
const catalog = parseClientCatalog(envelope)
function model(id: string): MediaV2Model {
  const candidate = catalog.models.find(item => item.id === id)
  if (candidate === undefined) throw new Error(`Missing projected model ${id}`)
  return candidate
}
function caseDraft(entry: Record<string, unknown>):
{ model: MediaV2Model; values: Record<string, MediaV2Value>; assets: MediaV2SelectedAsset[] } {
  const candidate = model(text(entry.model)), assets: MediaV2SelectedAsset[] = []
  let input = object(entry.input)
  let values = mediaV2Defaults(candidate)
  if (entry.rejected !== true) {
    input = object(entry.normalized)
    values = {}
  }
  for (const [field, value] of Object.entries(input)) {
    if (candidate.asset_fields.some(item => item.name === field) && Array.isArray(value)) {
      for (const reference of value) {
        const id = text(reference), meta = object(metadata[id])
        assets.push({ clientId: id, name: id, model: candidate.id, field, role: 'generation', state: 'ready',
          asset: { asset_id: id, client_asset_id: id, model: candidate.id, state: 'ready', media_kind: kind(meta.kind),
            mime_type: text(meta.mime_type), bytes: number(meta.bytes), sha256: createHash('sha256').update(id).digest('hex'),
            expires_at: now + 600, width: number(meta.width), height: number(meta.height),
            duration_seconds: number(meta.duration_seconds), fps: number(meta.fps) } })
      }
    } else {
      if (!isMediaV2Value(value)) throw new Error('Expected original Go parameter JSON')
      values[field] = value
    }
  }
  return { model: candidate, values, assets }
}

describe('eight actual Go video projections through normal UI parsing', () => {
  it('pins the Go export and explicitly synthetic DTO and receipt fields without supplying a price', () => {
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('ebe3cae06da341fd22259ad9028168c1fe10e37d46c6432cd7a14df8d45425c7')
    expect(fixture).toMatchObject({ fixture_kind: 'actual-Go-eight-video-source-projections', synthetic: true,
      execution_qualified: false, model_count: 8, case_count: 28, network: 0, quotes: 0, generations: 0 })
    expect(source).toMatchObject({ actual_go_whole_sha256: 'ca2fd511d0d5719bc208306437c24428a6721a9a8ad7f5247ad0bd5cabc3a23f',
      actual_go_bytes: 239665, source_binding_sha256: '70b469bd4099dedcb438c0c3c0339ef634488f4ae7413e5b4819f96621691b09' })
    expect(catalog.models).toHaveLength(8)
    expect(catalog.models.every(item => item.kind === 'video')).toBe(true)
  })
  it.each(entries)('retains each exact schema, media role and condition after decoding: $source_entry_sha256', (entry) => {
    const projection = object(entry.projection), candidate = model(text(projection.id))
    expect(entry.source_entry_sha256).toBe(expectedEntries[candidate.id])
    expect(digest(projection)).toBe(entry.projection_sha256)
    expect(candidate.parameters_schema).toEqual(projection.parameters_schema)
    expect(candidate.intents.map(item => item.id)).toEqual(projection.intents)
    expect(candidate.conditions).toEqual(projection.conditions ?? undefined)
    expect(candidate.parameter_conditions).toEqual(projection.parameter_conditions ?? undefined)
    expect(candidate.enabled).toBe(projection.enabled)
    expect(candidate.asset_fields.map(field => ({ name: field.name, min: field.min_items,
      max: field.max_items, shape: field.native_shape })))
      .toEqual(rows(projection.asset_fields).map(field => ({ name: field.name, min: field.min, max: field.max, shape: field.shape })))
    const properties = object(object(projection.parameters_schema).properties)
    for (const field of candidate.asset_fields) expect(field.constraints).toEqual(object(properties[field.name])['x-ycapi-contract'])
  })
  it.each(cases)('retains original choices and explicitly separates Go-only historical/admission evidence: $projection.name', (entry) => {
    const example = object(entry.projection), original = JSON.stringify(example)
    expect(digest(example)).toBe(entry.projection_sha256)
    expect(text(entry.source_case_sha256)).toMatch(/^[a-f0-9]{64}$/u)
    expect(example.input_bytes_unchanged).toBe(true)
    const api = apiOnly.find(item => item.name === example.name)
    if (api !== undefined) {
      expect(text(api.reason).length).toBeGreaterThan(0)
      if (example.revision === '63') {
        const projection = object(entries.find(item => object(item.projection).id === example.model)?.projection)
        expect(example.contract_sha256).toBe(projection.previous63_contract_sha256)
      } else {
        expect(model(text(example.model)).enabled).toBe(false)
        expect(example.rejected).toBe(true)
      }
      expect(JSON.stringify(example)).toBe(original)
      return
    }
    const draft = caseDraft(example), before = JSON.stringify(draft)
    const issues = mediaV2FormIssues(draft.model, intent(example.intent), draft.values, draft.assets, now)
    expect(issues.length > 0).toBe(example.rejected === true)
    if (example.rejected === true) {
      const field = /parameter ([^:]+):/u.exec(text(example.error))?.[1]
      expect(field).toBeDefined()
      expect(issues.some(issue => issue.field === field)).toBe(true)
    }
    for (const [field, value] of Object.entries(object(example.input))) {
      if (draft.model.asset_fields.some(item => item.name === field)) {
        expect(draft.assets.filter(item => item.field === field).map(item => item.clientId)).toEqual(value)
      } else expect(draft.values[field]).toEqual(value)
    }
    expect(JSON.stringify(draft)).toBe(before)
    expect(JSON.stringify(example)).toBe(original)
  })
  it('uses new blank defaults while leaving explicit previous choices to the existing draft owner', () => {
    expect(mediaV2Defaults(model('ycapi-seedance-2-0-special')).resolution).toBe('720p')
    expect(mediaV2Defaults(model('ycapi-seedance-2-0-ecom-special')).duration).toBe('15')
    expect(apiOnly).toHaveLength(6)
    expect(apiOnly.filter(item => text(item.reason).startsWith('Historical'))).toHaveLength(5)
    expect(model('ycapi-magi-2-special').enabled).toBe(false)
  })
})
