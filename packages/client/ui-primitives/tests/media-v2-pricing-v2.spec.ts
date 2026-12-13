/** Strict typed retail rows; these are synthetic contracts, never real prices or qualification evidence. */
import { expect, it } from 'vitest'
import { parseMediaV2Catalog, readMediaV2SpecificationPricing } from '../src/client/media-v2-types.ts'

const revision = 'a'.repeat(64)
const row = { id: 'b'.repeat(64), parameters: { count: 1 }, billing_unit: 'per_call', quantity: 1,
  unit_price_cny: '0.90', total_cny: '0.90', quote_required: true, policy_revision: revision }
const pricing = { display: 'Synthetic typed retail', quote_required: true as const, credits_per_yuan: 1250,
  currency: 'CNY', policy_revision: revision, specification_rows: [row] }

it.each([
  { kind: 'image' as const, unit: 'per_image', quantity: 3, count: 3, each: '0.10', total: '0.30' },
  { kind: 'image' as const, unit: 'per_call', quantity: 1, count: 5, each: '0.90', total: '0.90' },
  { kind: 'video' as const, unit: 'per_call', quantity: 1, count: 4, each: '2.50', total: '2.50' },
  { kind: 'video' as const, unit: 'per_video', quantity: 2, count: 2, each: '1.37', total: '2.74' },
  { kind: 'video' as const, unit: 'per_video', quantity: 4, count: 1, each: '1.37', total: '5.48' },
  { kind: 'video' as const, unit: 'per_second', quantity: 30, count: 1, each: '0.0456666666666667', total: '1.37' },
])('retains exact $unit and its aggregate separately without another multiplier', (input) => {
  const actual = { ...row, parameters: { count: input.count }, billing_unit: input.unit, quantity: input.quantity,
    unit_price_cny: input.each, total_cny: input.total }
  const original = { ...pricing, specification_rows: [actual] }, before = structuredClone(original)
  expect(readMediaV2SpecificationPricing(original, input.kind)?.specification_rows).toEqual([actual])
  expect(original).toEqual(before)
})

it.each([
  { kind: 'image' as const, unit: 'per_video', quantity: 1, count: 1 },
  { kind: 'image' as const, unit: 'per_second', quantity: 30, count: 1 },
  { kind: 'video' as const, unit: 'per_image', quantity: 1, count: 1 },
  { kind: 'audio' as const, unit: 'per_call', quantity: 1, count: 1 },
  { kind: 'image' as const, unit: 'per_call', quantity: 2, count: 2 },
  { kind: 'image' as const, unit: 'per_image', quantity: 1.5, count: 1.5 },
  { kind: 'video' as const, unit: 'per_video', quantity: 0.5, count: 1 },
])('refuses only the wrong-kind or inconsistent typed price: %j', (input) => {
  expect(readMediaV2SpecificationPricing({ ...pricing, specification_rows: [{ ...row, parameters: { count: input.count },
    billing_unit: input.unit, quantity: input.quantity }] }, input.kind)).toBeNull()
})

it.each([
  { id: 'invalid id/path' }, { policy_revision: 'C'.repeat(64) }, { quote_required: false },
  { unit_price_cny: '1e-2' }, { total_cny: '-0.1' }, { parameters: { prompt: 'not a static price parameter' } },
  { future_operator: true }, { quantity: 0 },
])('preserves decimal/policy hashes and admits only bounded example IDs for typed rows: %j', (change) => {
  expect(readMediaV2SpecificationPricing({ ...pricing, specification_rows: [{ ...row, ...change }] }, 'image')).toBeNull()
})

it('retains pricing-v2 capabilities with old and unknown future fields without dropping executable models', () => {
  const model = { id: 'synthetic-price-v2', display_name: 'Typed price', kind: 'image', enabled: true, model_version: 'v1',
    parameters_schema: { type: 'object', properties: {} }, asset_fields: [],
    intents: [{ id: 'text', label: 'Text', requires_assets: false, description: 'Keep this original mode guidance\nwithout replacing input roles' }], pricing }
  const parsed = parseMediaV2Catalog({ models: [model], credits_per_yuan: 1250, capabilities: {
    specification_pricing_v2: true, pricing_units_v2: ['per_image', 'per_call', 'per_video', 'per_second', 'future_unit'],
    unknown_future_capability: { version: 8 },
  } })
  expect(parsed.models[0]?.id).toBe(model.id)
  expect(parsed.models[0]?.intents).toEqual(model.intents)
  expect(parsed.capabilities).toMatchObject({ specification_pricing_v2: true,
    pricing_units_v2: ['per_image', 'per_call', 'per_video', 'per_second', 'future_unit'] })
  const candidate = parsed.models[0]
  if (candidate === undefined) throw new Error('Expected retained image pricing metadata')
  expect(readMediaV2SpecificationPricing(candidate.pricing, candidate.kind)).toMatchObject({
    currency: 'CNY', policy_revision: revision, specification_rows: [row],
  })
})

it('keeps reviewed material measurements and a bounded model-local example ID without exposing assets', () => {
  const actual = { ...row, id: 'image-reference-2', material_quantities: { image_count: 2, video_count: 1, video_seconds: 4.5 } }
  expect(readMediaV2SpecificationPricing({ ...pricing, specification_rows: [actual] }, 'image')?.specification_rows).toEqual([actual])
})
it.each([
  { source_url: 'https://example.invalid/private' }, { image_count: -1 }, { image_count: 1.5 }, { image_count: 129 },
  { video_seconds: 3601 }, { audio_count: Infinity }, { image_count: '2' }, null, [],
])('rejects unknown or invalid material measurements without using the row as a price: %j', (material_quantities) => {
  expect(readMediaV2SpecificationPricing({ ...pricing, specification_rows: [{ ...row, material_quantities }] }, 'image')).toBeNull()
})
