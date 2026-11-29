import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { mediaV2Object, parseMediaV2Catalog, parseMediaV2Operation, parseMediaV2Quote, parseMediaV2Request, parseMediaV2Task, parseMediaV2Batch, parseMediaV2TaskBatch, mediaV2TaskComplete, readMediaV2SpecificationPricing } from '../src/media-v2-protocol.ts'

const request = { client_operation_id: '02d6a836-08a6-4db8-8e08-1e562c50ee3c', model: 'synthetic-native',
  model_version: 'original-version', intent: 'reference', parameters: { prompt: '原画面' },
  assets: { first_frame: ['asset-first'], videos: ['asset-video'], audios: ['asset-audio'] } }
const capabilities = { media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true }
const syntheticAudio = { id: 'synthetic-audio', display_name: 'Synthetic audio', kind: 'audio', model_version: 'audio-1',
  parameters_schema: { type: 'object', properties: { text: { type: 'string' } } }, asset_fields: [],
  intents: [{ id: 'text', label: 'Text', requires_assets: false }], enabled: true,
  pricing: { display: 'Synthetic quote only', credits_per_yuan: 1000, quote_required: true as const } }

describe('reviewed indicative material examples', () => {
  const policy = 'c'.repeat(64)
  const row = { id: 'reference-image-2', parameters: { mode: 'multi-reference', count: 1 }, billing_unit: 'per_image',
    quantity: 1, unit_price_cny: '0.25', total_cny: '0.25', quote_required: true, policy_revision: policy,
    material_quantities: { image_count: 2, video_count: 1, video_seconds: 4.5 } }
  const pricing = { ...syntheticAudio.pricing, currency: 'CNY', policy_revision: policy, specification_rows: [row] }
  it('preserves bounded example identities and numeric measurements without another multiplication', () => {
    expect(readMediaV2SpecificationPricing(pricing, 'image')?.specification_rows).toEqual([row])
  })
  it.each([{ source_url: 'https://example.invalid/private' }, { image_count: -1 }, { image_count: 1.5 },
    { image_count: 129 }, { video_seconds: 3601 }, { image_count: '2' }, null, []])('rejects invalid measurements: %j', (value) => {
    expect(readMediaV2SpecificationPricing({ ...pricing, specification_rows: [{ ...row, material_quantities: value }] }, 'image')).toBeNull()
  })
})

describe('selection constraint catalog carrier', () => {
  const selection = { schema_version: 1, combinations: [{ parameters: { text: { allowed_values: ['verse', 'chorus'] } },
    required_parameters: ['text'] }] }
  const catalog = { capabilities: { ...capabilities, selection_constraints_v1: true }, credits_per_yuan: 1000,
    models: [{ ...syntheticAudio, selection_constraints: selection }, { ...syntheticAudio, id: 'unaffected' }] }
  it('retains selection constraints without substituting schema or altering sibling models', () => {
    const decoded = parseMediaV2Catalog(catalog)
    expect(decoded.models[0]?.selection_constraints).toEqual(selection)
    expect(decoded.models[0]?.parameters_schema).toEqual(syntheticAudio.parameters_schema)
    expect(decoded.models[1]).toEqual({ ...syntheticAudio, id: 'unaffected' })
  })
  it('preserves unknown finite constraints losslessly for the per-model consumer to fail closed', () => {
    const unknown = { schema_version: 999, '$future-key': { nested: [null, false, { 'not-a-native-field': 3 }] } }
    const decoded = parseMediaV2Catalog({ ...catalog,
      models: [{ ...syntheticAudio, selection_constraints: unknown }, { ...syntheticAudio, id: 'unaffected' }] })
    expect(decoded.models[0]?.selection_constraints).toEqual(unknown)
    expect(decoded.models[1]?.id).toBe('unaffected')
  })
  it.each([true, false])('strictly retains the %s selection capability boolean', (enabled) => {
    expect(parseMediaV2Catalog({ ...catalog, capabilities: { ...capabilities, selection_constraints_v1: enabled } }).capabilities)
      .toMatchObject({ selection_constraints_v1: enabled })
  })
  it('rejects a malformed capability without claiming to validate unknown rule semantics', () => {
    expect(() => parseMediaV2Catalog({ ...catalog, capabilities: { ...capabilities, selection_constraints_v1: 'true' } })).toThrow()
  })
})

describe('exact specification price metadata', () => {
  const revision = 'c'.repeat(64)
  const row = { id: 'd'.repeat(64), parameters: { mode: 'text-to-video', duration: '30', count: 1, audio: false },
    billing_unit: 'per_video', quantity: 1, unit_price_cny: '1.37', total_cny: '1.37', quote_required: true, policy_revision: revision }
  const pricing = { ...syntheticAudio.pricing, currency: 'CNY', policy_revision: revision, specification_rows: [row] }
  const catalog = { capabilities: { ...capabilities, exact_specification_pricing_v1: true, explicit_requote_v1: false },
    models: [{ ...syntheticAudio, pricing }], credits_per_yuan: 1250 }
  it('retains exact scalar rows and both explicit capability booleans without changing totals', () => {
    const parsed = parseMediaV2Catalog(catalog)
    expect(parsed.models[0]?.pricing).toEqual(pricing)
    expect(readMediaV2SpecificationPricing(parsed.models[0]!.pricing)).toEqual({ currency: 'CNY', policy_revision: revision, specification_rows: [row] })
    expect(parsed.capabilities).toMatchObject({ exact_specification_pricing_v1: true, explicit_requote_v1: false })
    expect(catalog.models[0]?.pricing.specification_rows[0]?.total_cny).toBe('1.37')
    const seconds = { ...row, billing_unit: 'per_second', quantity: 30, unit_price_cny: '0.045666666666666666666' }
    expect(parseMediaV2Catalog({ ...catalog, models: [{ ...syntheticAudio, pricing: { ...pricing,
      specification_rows: [seconds] } }] }).models[0]?.pricing).toEqual({ ...pricing, specification_rows: [seconds] })
    expect(readMediaV2SpecificationPricing(syntheticAudio.pricing)).toBeUndefined()
    expect(readMediaV2SpecificationPricing({ ...syntheticAudio.pricing, currency: 'CNY', policy_revision: revision }))
      .toEqual({ currency: 'CNY', policy_revision: revision })
  })
  it.each(['exact_specification_pricing_v1', 'explicit_requote_v1'])('rejects nonboolean %s', (key) => {
    expect(() => parseMediaV2Catalog({ ...catalog, capabilities: { ...catalog.capabilities, [key]: 'true' } })).toThrow()
  })
  it('retains empty optional string price selections without accepting empty identities or control characters', () => {
    const selected = { ...row, parameters: { style: '', version: '', mode: 'text-to-image', count: 1 } }
    const read = (candidate: NonNullable<Parameters<typeof readMediaV2SpecificationPricing>[0]['specification_rows']>) =>
      readMediaV2SpecificationPricing({ ...pricing, specification_rows: candidate })
    expect(read([selected])?.specification_rows).toEqual([selected])
    for (const changed of [{ ...selected, id: '' }, { ...selected, policy_revision: '' },
      { ...selected, parameters: { style: '\u0000' } }, { ...selected, parameters: { version: 'v'.repeat(4001) } }]) {
      expect(read([changed])).toBeNull()
    }
  })
  it('preserves malformed exact metadata locally but refuses to trust it, without breaking unrelated models', () => {
    const invalid = [{ ...row, total_cny: '1e3' }, { ...row, unit_price_cny: '-1' }, { ...row, quantity: 0 },
      { ...row, quantity: 0.5 }, { ...row, policy_revision: 'e'.repeat(64) }, { ...row, id: 'invalid id/path' },
      { ...row, quote_required: false }, { ...row, parameters: { duration: ['30'] } },
      { ...row, parameters: { prompt: 'private text' } }, { ...row, parameters: { duration: null } }]
    for (const value of invalid) {
      const parsed = parseMediaV2Catalog({ ...catalog, models: [{ ...syntheticAudio,
        pricing: { ...pricing, specification_rows: [value] } }, { ...syntheticAudio, id: 'unaffected' }] })
      expect(parsed.models[0]?.pricing.specification_rows).toEqual([value])
      expect(readMediaV2SpecificationPricing(parsed.models[0]!.pricing)).toBeNull()
      expect(parsed.models[1]?.id).toBe('unaffected')
    }
    for (const rows of [[row, row], Array.from({ length: 129 }, () => row)]) {
      const parsed = parseMediaV2Catalog({ ...catalog, models: [{ ...syntheticAudio,
        pricing: { ...pricing, specification_rows: rows } }] })
      expect(readMediaV2SpecificationPricing(parsed.models[0]!.pricing)).toBeNull()
    }
  })

  it.each([
    { kind: 'image' as const, unit: 'per_image', quantity: 3, count: 3, each: '0.10', total: '0.30' },
    { kind: 'image' as const, unit: 'per_call', quantity: 1, count: 5, each: '0.20', total: '0.20' },
    { kind: 'video' as const, unit: 'per_video', quantity: 2, count: 2, each: '1.37', total: '2.74' },
    { kind: 'video' as const, unit: 'per_video', quantity: 4, count: 1, each: '1.37', total: '5.48' },
    { kind: 'video' as const, unit: 'per_second', quantity: 30, count: 1, each: '0.0456666666666667', total: '1.37' },
  ])('reads typed $unit without multiplying or dividing the authoritative total', (input) => {
    const value = { ...row, parameters: { count: input.count }, billing_unit: input.unit, quantity: input.quantity,
      unit_price_cny: input.each, total_cny: input.total }
    const original = { ...pricing, specification_rows: [value] }, before = structuredClone(original)
    expect(readMediaV2SpecificationPricing(original, input.kind)?.specification_rows).toEqual([value])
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
  ])('rejects mismatched kind or billable quantity: %j', (input) => {
    expect(readMediaV2SpecificationPricing({ ...pricing, specification_rows: [{ ...row,
      parameters: { count: input.count }, billing_unit: input.unit, quantity: input.quantity }] }, input.kind)).toBeNull()
  })

  it('retains pricing-v2 capabilities and unknown future capability names without accepting malformed row identities', () => {
    const parsed = parseMediaV2Catalog({ ...catalog, capabilities: { ...catalog.capabilities, specification_pricing_v2: true,
      pricing_units_v2: ['per_image', 'per_call', 'per_video', 'per_second', 'future_unit'], future_capability: { version: 3 } } })
    expect(parsed.capabilities).toMatchObject({ specification_pricing_v2: true,
      pricing_units_v2: ['per_image', 'per_call', 'per_video', 'per_second', 'future_unit'] })
    expect(readMediaV2SpecificationPricing({ ...pricing, specification_rows: [{ ...row, id: 'invalid helper/path',
      billing_unit: 'per_image', quantity: 1 }] }, 'image')).toBeNull()
    expect(readMediaV2SpecificationPricing({ display: pricing.display, credits_per_yuan: pricing.credits_per_yuan,
      quote_required: true, currency: 'CNY', specification_rows: [{ ...row, billing_unit: 'per_call' }] }, 'image')).toBeNull()
  })
})

async function actualGoCatalog(): Promise<Record<string, unknown> & { models: readonly Record<string, unknown>[] }> {
  const value: unknown = JSON.parse(await readFile(new URL('./fixtures/media-v2-native-go-catalog.json', import.meta.url), 'utf8'))
  const data = mediaV2Object(mediaV2Object(value).data)
  if (!Array.isArray(data.models)) throw new Error('Actual Go catalog fixture has no models')
  return { ...data, models: data.models.map((model: unknown) => mediaV2Object(model)) }
}

describe('native media protocol values', () => {
  it('retains recursive JSON controls and every ordered material without rewriting caller data', () => {
    const parameters = { prompt: '同一角色', frames: [{ time: 0, settings: { strength: 0.5, enabled: false, mask: null } },
      { time: 2, settings: { strength: 1, enabled: true, mask: 'alpha' } }], weights: [0.2, 0.8], flags: [true, false] }
    const input = { ...request, parameters }, before = JSON.stringify(input)
    const parsed = parseMediaV2Request(input)
    expect(parsed.parameters).toEqual(parameters)
    expect(parsed.assets).toEqual(request.assets)
    expect(parsed.client_operation_id).toBe(request.client_operation_id)
    expect(JSON.stringify(input)).toBe(before)
    expect(parsed.parameters.frames).not.toBe(parameters.frames)
  })

  it.each([NaN, Infinity, undefined, new Uint8Array([1]), new Date(0)])('rejects a non-JSON parameter before dispatch: %s', (value) => {
    expect(() => parseMediaV2Request({ ...request, parameters: { value } })).toThrow()
  })

  it('bounds depth, collection size and complete parameter bytes rather than truncating input', () => {
    let nested: object = { value: 'root' }
    for (let i = 0; i < 14; i++) nested = { next: nested }
    expect(() => parseMediaV2Request({ ...request, parameters: { nested } })).toThrow()
    expect(() => parseMediaV2Request({ ...request, parameters: { values: Array(1001).fill(1) } })).toThrow()
    const tooManyFields = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`key${i}`, 1]))
    expect(() => parseMediaV2Request({ ...request, parameters: tooManyFields })).toThrow()
    expect(() => parseMediaV2Request({ ...request, parameters: { values: Array.from({ length: 11 }, () => 'x'.repeat(100_000)) } })).toThrow()
    const tooManyValues = Array.from({ length: 100 }, () => Array.from({ length: 100 }, () => 1))
    expect(() => parseMediaV2Request({ ...request, parameters: { values: tooManyValues } })).toThrow()
  })

  it('continues to reject missing materials and reference-to-text coercion', () => {
    expect(() => parseMediaV2Request({ ...request, assets: {} })).toThrow()
    expect(() => parseMediaV2Request({ ...request, intent: 'text' })).toThrow()
    expect(() => parseMediaV2Request({ ...request, parameters: { '$future-rule': true } })).toThrow()
  })
})

describe('catalog compatibility', () => {
  it.each([true, false, undefined])('retains the optional material-condition capability without inventing support: %s', (advertised) => {
    const parsed = parseMediaV2Catalog({ capabilities: {
      ...capabilities, ...advertised === undefined ? {} : { material_conditions_v1: advertised },
    }, credits_per_yuan: 1000, models: [syntheticAudio] })
    expect(parsed.capabilities.material_conditions_v1).toBe(advertised)
    expect('material_conditions_v1' in parsed.capabilities).toBe(advertised !== undefined)
  })

  it.each([[null], [1], ['true'], [{}], [[]]])('rejects a malformed advertised material-condition capability: %s', (advertised) => {
    expect(() => parseMediaV2Catalog({ capabilities: { ...capabilities, material_conditions_v1: advertised },
      credits_per_yuan: 1000, models: [syntheticAudio] })).toThrow()
  })

  it.each([
    { schema_version: 1, rules: [{ id: 'reference-image-count', when: { mode: ['reference'] }, asset_field: 'images',
      disallowed_counts: [1], message: 'Select explicit first-frame mode for one image' }] },
    { schema_version: 1, rules: [{ id: 'reference-audio-requires-visual', when: { mode: ['reference'] }, asset_field: 'audios',
      requires_any_assets: ['images', 'videos'], message: 'Reference audio needs a visual reference' }] },
    { schema_version: 2, rules: [{ '$future-rule': { depends_on: ['images'] } }] },
    { schema_version: 1, rules: 'unknown rule array' },
  ])('preserves declared and unsupported condition data independently of other models', (conditions) => {
    const input = { capabilities: { ...capabilities, material_conditions_v1: true }, credits_per_yuan: 1000,
      models: [{ ...syntheticAudio, conditions }, { ...syntheticAudio, id: 'unaffected-model' }] }
    const before = JSON.stringify(input), parsed = parseMediaV2Catalog(input)
    expect(parsed.models[0]?.conditions).toEqual(conditions)
    expect(parsed.models[1]?.conditions).toBeUndefined()
    expect(JSON.stringify(input)).toBe(before)
  })

  it('keeps non-JSON or excessive condition data outside the catalog parser budget', () => {
    const catalog = { capabilities, credits_per_yuan: 1000, models: [syntheticAudio] }
    for (const conditions of [NaN, new Date(0), new Uint8Array([1]), { rules: 'x'.repeat(100_001) }]) {
      expect(() => parseMediaV2Catalog({ ...catalog, models: [{ ...syntheticAudio, conditions }] })).toThrow()
    }
  })

  it('decodes an accepted original receipt without consulting newer model conditions or quantity limits', () => {
    const originalId = request.client_operation_id
    const task = { id: 'old-original-task', model: request.model, kind: 'video', status: 'succeeded', is_final: true,
      created_at: 1, updated_at: 2, artifacts: [{ key: 'original', type: 'video', mime_type: 'video/mp4', order: 0,
        content_url: '/v1/tasks/old-original-task/artifacts/original/content', sha256: 'c'.repeat(64), bytes: 123 }] }
    const quoted = { ...request, parameters: { mode: 'reference', count: 2 }, assets: { videos: ['first-video', 'second-video'] },
      quote_id: 'original-quote', request_sha256: 'b'.repeat(64), retail_cny: '1.00', credits: 1000, credits_per_yuan: 1000,
      expires_at: 1, operation_state: 'accepted', task }
    const input = { client_operation_id: originalId, state: 'accepted', quote_id: quoted.quote_id, task, quote: quoted }
    const before = JSON.stringify(input), parsed = parseMediaV2Operation(input)
    expect(parsed.client_operation_id).toBe(originalId)
    expect(parsed.quote?.parameters).toEqual({ mode: 'reference', count: 2 })
    expect(parsed.quote?.assets).toEqual({ videos: ['first-video', 'second-video'] })
    expect(parsed.task?.artifacts).toEqual(task.artifacts)
    expect(JSON.stringify(input)).toBe(before)
  })

  it('preserves the actual Go model definitions and all native constraints', async () => {
    const raw = await actualGoCatalog()
    const parsed = parseMediaV2Catalog({ ...raw, credits_per_yuan: 1000 })
    expect(parsed.models).toHaveLength(2)
    for (const model of parsed.models) {
      const original = raw.models.find(item => item.id === model.id)
      expect(model.parameters_schema).toEqual(original?.parameters_schema)
      expect(model.asset_fields).toEqual(original?.asset_fields)
      expect(model.model_version).toBe(original?.model_version)
    }
  })

  it('keeps image/video catalogs readable alongside a declared audio model and retains conditions', async () => {
    const raw = await actualGoCatalog()
    const conditions = [{ when: { mode: ['reference'] }, requires: ['images'] }]
    const parsed = parseMediaV2Catalog({ ...raw, credits_per_yuan: 1000,
      capabilities: { ...capabilities, max_upload_bytes: 200 * 1024 * 1024 },
      models: [...raw.models, { ...syntheticAudio, conditions }] })
    expect(parsed.models.map(model => model.kind)).toEqual(['image', 'video', 'audio'])
    expect(parsed.models[2]?.conditions).toEqual(conditions)
    expect(parsed.capabilities.max_upload_bytes).toBe(200 * 1024 * 1024)
    expect(() => parseMediaV2Catalog({ ...raw, credits_per_yuan: 1000,
      capabilities: { ...capabilities, max_upload_bytes: -1 } })).toThrow()
  })

  it('decodes an original audio task and every companion output without granting generation', () => {
    const task = parseMediaV2Task({ id: 'task-original-audio', model: syntheticAudio.id, kind: 'audio', status: 'succeeded',
      is_final: true, created_at: 1, updated_at: 2, artifacts: [
        { key: 'main', type: 'audio', mime_type: 'audio/wav', order: 0, content_url: '/v1/tasks/task-original-audio/artifacts/main/content' },
        { key: 'subtitle', type: 'file', mime_type: 'text/plain', order: 1, content_url: '/v1/tasks/task-original-audio/artifacts/subtitle/content' },
      ] })
    expect(task.kind).toBe('audio')
    expect(task.artifacts.map(artifact => artifact.key)).toEqual(['main', 'subtitle'])
  })
})

describe('qualified native batch metadata', () => {
  const quantity = { schema_version: 1, parameter: 'count', minimum: 1, maximum: 4, default: 1,
    semantics: 'native_operation_main_outputs', meter: 'total_output_seconds', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: 'd'.repeat(64) }
  const batch = { schema_version: 1, requested_output_count: 2, expected_main_output_count: 2, output_duration_seconds: 5,
    total_output_seconds: 10, meter: 'total_output_seconds', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: quantity.policy_revision }
  const selected = { ...request, parameters: { prompt: 'Two original videos', count: 2, duration: 5 } }
  const quote = { ...selected, quote_id: 'batch-original-quote', request_sha256: 'b'.repeat(64), retail_cny: '1.70', credits: 1700,
    credits_per_yuan: 1000, expires_at: 2000000000, operation_state: 'quoted', batch }
  const complete = { id: 'batch-original-task', model: request.model, kind: 'video', status: 'succeeded', is_final: true,
    created_at: 1, updated_at: 2, batch: { ...batch, received_main_output_count: 2, completeness: 'complete' },
    artifacts: [1, 2].map((n, order) => ({ key: `video-${n}`, type: 'video', mime_type: 'video/mp4', role: 'main',
      output_id: `main-${n}`, output_index: order, order, content_url: `/v1/tasks/batch-original-task/artifacts/video-${n}/content` })) }

  it('consumes the unchanged actual-Go image batch projections without claiming an HTTP quote or supplier qualification', async () => {
    const raw = await readFile(new URL('./fixtures/media-v2-batch-v2-image.json', import.meta.url))
    expect(createHash('sha256').update(raw).digest('hex')).toBe('c1d1b371a5d0f5e18a6120090f85b6435c291d7dda213fbab55fa9908ce29a38')
    const fixture = mediaV2Object(JSON.parse(raw.toString('utf8')))
    expect(fixture.classification).toBe('SYNTHETIC_ACTUAL_GO_SERVICE_QUOTE_AND_BATCH_PROJECTIONS_NOT_HTTP_CONTROLLER_OR_SUPPLIER_QUALIFICATION')
    expect(fixture).toMatchObject({ generation_posts: 0, network: 0, wallet_writes: 0, original_uuid_retained: true })
    if (!Array.isArray(fixture.cases)) throw new Error('Missing original Go batch projections')
    expect(fixture.cases.map(value => mediaV2Object(value).case)).toEqual(['complete2', 'partial1', 'duplicate_public_negative'])
    for (const value of fixture.cases) {
      const row = mediaV2Object(value), projectedQuote = mediaV2Object(row.quote)
      // These service-level projections deliberately are not full HTTP quote DTOs.
      const frozen = parseMediaV2Batch(projectedQuote.batch), task = parseMediaV2Task(row.task)
      expect(frozen).toMatchObject({ requested_output_count: 2, meter: 'output_count',
        output_duration_seconds: 0, total_output_seconds: 0 })
      expect(task).toMatchObject({ id: 'task_synthetic_original_image_batch2', kind: 'image', model: 'ycapi-muse-image' })
      expect(projectedQuote.client_operation_id).toBe('a6ddc7b3-50e1-4b19-a790-ff45efc0d525')
      expect(mediaV2TaskComplete(task, { ...frozen })).toBe(row.valid_complete)
      expect(task.artifacts).toEqual(mediaV2Object(row.task).artifacts)
    }
  })

  it.each(['parameter_conditions_v1', 'native_video_batch_v1', 'native_media_batch_v2'])('retains explicit boolean %s capability', (name) => {
    for (const enabled of [true, false]) {
      const parsed = parseMediaV2Catalog({ capabilities: { ...capabilities, [name]: enabled },
        models: [syntheticAudio], credits_per_yuan: 1000 })
      expect(mediaV2Object(parsed.capabilities)[name]).toBe(enabled)
    }
    for (const value of ['true', null, 1, {}, []]) expect(() => parseMediaV2Catalog({ capabilities: { ...capabilities, [name]: value },
      models: [syntheticAudio], credits_per_yuan: 1000 })).toThrow()
  })

  it('preserves quantity and parameter rules including unknown JSON without breaking a neighboring model', () => {
    const parameterConditions = { schema_version: 2, rules: [{ id: 'niji-version', parameter: 'version',
      when: { bot_type: ['NIJI_JOURNEY'] }, disallowed_values: ['8.2'], message: 'Use a supported engine version' }] }
    for (const metadata of [quantity, { schema_version: 999, '$future-quantity': { maximum: 50 } }]) {
      const input = { capabilities: { ...capabilities, parameter_conditions_v1: true, native_video_batch_v1: true },
        models: [{ ...syntheticAudio, quantity: metadata, parameter_conditions: parameterConditions }, { ...syntheticAudio, id: 'unaffected' }], credits_per_yuan: 1000 }
      const before = JSON.stringify(input), parsed = parseMediaV2Catalog(input)
      expect(parsed.models[0]).toMatchObject({ quantity: metadata, parameter_conditions: parameterConditions })
      expect(parsed.models[1]?.id).toBe('unaffected')
      expect(JSON.stringify(input)).toBe(before)
    }
  })
  it('retains a genuinely modeless quantity without inventing a native mode or changing the raw schema', () => {
    const metadata = { ...quantity, meter: 'output_count', modes: [] }
    const model = { ...syntheticAudio, kind: 'image', quantity: metadata,
      parameters_schema: { type: 'object', properties: { prompt: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: 4 } } } }
    const parsed = parseMediaV2Catalog({ capabilities: { ...capabilities, native_media_batch_v2: true },
      models: [model], credits_per_yuan: 1000 })
    expect(parsed.capabilities.native_media_batch_v2).toBe(true)
    expect(parsed.models[0]?.quantity).toEqual(metadata)
    expect(parsed.models[0]?.parameters_schema).toEqual(model.parameters_schema)
    expect(mediaV2Object(parsed.models[0]?.parameters_schema.properties)).not.toHaveProperty('mode')
  })

  it('retains the aggregate batch price and frozen quantity policy on the original quotation', () => {
    expect(parseMediaV2Quote(quote)).toMatchObject({ retail_cny: '1.70', batch })
  })

  it('retains logical video output identities and companion aliases without counting them as extra outputs', () => {
    const artifacts = [...complete.artifacts, { ...complete.artifacts[0], key: 'duplicate-video', role: 'duplicate', order: 2 },
      { key: 'preview', type: 'image', mime_type: 'image/png', role: 'preview', output_id: 'main-1', output_index: 0,
        order: 3, content_url: '/v1/tasks/batch-original-task/artifacts/preview/content' }]
    const parsed = parseMediaV2Task({ ...complete, artifacts })
    expect(parsed).toMatchObject({ batch: complete.batch, artifacts })
    expect(parsed.artifacts).toHaveLength(4)
  })

  it.each([
    { requested_output_count: 2.5 }, { requested_output_count: 51 }, { expected_main_output_count: 1 },
    { total_output_seconds: 9 }, { total_output_seconds: 3601 }, { output_duration_seconds: -1 },
    { meter: 'unknown-meter' }, { policy_revision: 'not-a-sha' }, { admission_weight: 2 },
  ])('blocks new actions for inconsistent batch metadata while retaining the original quote JSON: %s', (change) => {
    const retained = parseMediaV2Quote({ ...quote, batch: { ...batch, ...change } })
    expect(retained).toMatchObject({ batch: { ...batch, ...change } })
    expect(() => parseMediaV2Batch(retained.batch)).toThrow()
  })

  it('never claims missing outputs or a partial batch as a successful completed task', () => {
    expect(mediaV2TaskComplete(parseMediaV2Task(complete), batch)).toBe(true)
    expect(mediaV2TaskComplete(parseMediaV2Task({ ...complete,
      batch: { ...complete.batch, failure_reason: 'main_outputs_missing' } }), batch)).toBe(false)
    expect(mediaV2TaskComplete(parseMediaV2Task({ ...complete, artifacts: complete.artifacts.slice(0, 1) }), batch)).toBe(false)
    expect(mediaV2TaskComplete(parseMediaV2Task({ ...complete,
      batch: { ...complete.batch, received_main_output_count: 1, completeness: 'partial' } }), batch)).toBe(false)
    expect(mediaV2TaskComplete(parseMediaV2Task({ ...complete,
      batch: { ...complete.batch, policy_revision: 'e'.repeat(64) } }), batch)).toBe(false)
    expect(() => parseMediaV2Task({ ...complete,
      artifacts: [{ ...complete.artifacts[0], output_id: 'main-2', output_index: 0 }, complete.artifacts[1]] })).toThrow()
  })
  it('never completes a known video batch when the task claims another media kind', () => {
    const wrongKind = parseMediaV2Task({ ...complete, kind: 'image' })
    expect(mediaV2TaskComplete(wrongKind, batch)).toBe(false)
  })
  const imageBatch = { ...batch, meter: 'output_count', output_duration_seconds: 0, total_output_seconds: 0 }
  const imageComplete = { ...complete, kind: 'image', batch: { ...imageBatch, received_main_output_count: 2, completeness: 'complete' },
    artifacts: complete.artifacts.map(item => ({ ...item, type: 'image', mime_type: 'image/png' })) }
  it('completes a generic image batch with zero video seconds and retains every duplicate and preview artifact', () => {
    const artifacts = [...imageComplete.artifacts, { ...imageComplete.artifacts[0], key: 'duplicate-image', role: 'duplicate', order: 2 },
      { ...imageComplete.artifacts[0], key: 'preview-image', role: 'preview', order: 3 }]
    const parsed = parseMediaV2Task({ ...imageComplete, artifacts })
    expect(parseMediaV2Batch(imageBatch)).toEqual(imageBatch)
    expect(mediaV2TaskComplete(parsed, imageBatch)).toBe(true)
    expect(parsed.artifacts).toEqual(artifacts)
    expect(parsed.artifacts).toHaveLength(4)
  })
  it('keeps an incomplete image batch distinct from a legacy image task without batch metadata', () => {
    for (const changed of [
      { batch: undefined },
      { artifacts: imageComplete.artifacts.slice(0, 1) },
      { artifacts: imageComplete.artifacts.map(item => ({ ...item, output_id: 'main-1', output_index: 0 })) },
      { batch: { ...imageComplete.batch, received_main_output_count: 1, completeness: 'partial' } },
      { batch: { ...imageComplete.batch, received_main_output_count: 3, completeness: 'mismatch' } },
      { batch: { ...imageComplete.batch, policy_revision: 'e'.repeat(64) } },
    ]) expect(mediaV2TaskComplete(parseMediaV2Task({ ...imageComplete, ...changed }), imageBatch)).toBe(false)
    const { batch: _batch, ...legacy } = imageComplete
    expect(mediaV2TaskComplete(parseMediaV2Task(legacy))).toBe(true)
    expect(mediaV2TaskComplete(parseMediaV2Task(legacy), imageBatch)).toBe(false)
  })
  it('does not accept video duration or seconds billing as an image batch policy', () => {
    for (const frozen of [batch, { ...imageBatch, meter: 'total_output_seconds' },
      { ...imageBatch, output_duration_seconds: 5, total_output_seconds: 10 }]) {
      expect(mediaV2TaskComplete(parseMediaV2Task({ ...imageComplete,
        batch: { ...frozen, received_main_output_count: 2, completeness: 'complete' } }), frozen)).toBe(false)
    }
  })
  it('requires every completed-batch artifact role and link to agree with the frozen logical main set', () => {
    for (const companion of [
      { key: 'outside-preview', type: 'image', mime_type: 'image/png', role: 'preview', output_id: 'main-3', output_index: 2 },
      { key: 'missing-role', type: 'file', mime_type: 'text/plain' },
      { key: 'non-video-main', type: 'file', mime_type: 'text/plain', role: 'main', output_id: 'main-1', output_index: 0 },
    ]) {
      const decoded = parseMediaV2Task({ ...complete, artifacts: [...complete.artifacts,
        { ...companion, order: 2, content_url: `/v1/tasks/batch-original-task/artifacts/${companion.key}/content` }] })
      expect(mediaV2TaskComplete(decoded, batch)).toBe(false)
    }
  })
  it('retains future batch metadata for original GET without authorizing a fresh action or complete output', () => {
    const future = { schema_version: 999, '$future-batch': { outputs: [1, 2] } }
    const originalQuote = parseMediaV2Quote({ ...quote, batch: future })
    const originalTask = parseMediaV2Task({ ...complete, batch: future })
    expect(originalQuote).toMatchObject({ batch: future })
    expect(originalTask).toMatchObject({ batch: future, id: complete.id, artifacts: complete.artifacts })
    expect(() => parseMediaV2Batch(originalQuote.batch)).toThrow()
    expect(mediaV2TaskComplete(originalTask, future)).toBe(false)
    expect(mediaV2TaskComplete(originalTask, batch)).toBe(false)
    expect(mediaV2TaskComplete(originalTask)).toBe(false)
  })
  it('retains mismatch counters and out-of-request output indexes within the supplier bound', () => {
    const mismatch = { ...complete, status: 'unknown', is_final: false, artifacts: [],
      batch: { ...batch, received_main_output_count: 3, completeness: 'mismatch', failure_reason: 'main_outputs_mismatch' } }
    expect(parseMediaV2TaskBatch(parseMediaV2Task(mismatch).batch)).toEqual(mismatch.batch)
    const extra = { ...complete.artifacts[0], output_id: 'main-64', output_index: 63 }
    expect(parseMediaV2Task({ ...mismatch, artifacts: [extra] }).artifacts[0]).toMatchObject(extra)
    expect(() => parseMediaV2TaskBatch({ ...mismatch.batch, received_main_output_count: 65 })).toThrow()
    expect(() => parseMediaV2Task({ ...mismatch, artifacts: [{ ...extra, output_index: 64, output_id: 'main-65' }] })).toThrow()
  })
})
