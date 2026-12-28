import { describe, expect, it } from 'vitest'
import { prepareAutomaticVideo, type AutomaticVideoChoice } from '../src/native-video-auto.ts'
import type { MediaV2Model } from '../src/media-v2-protocol.ts'

function model(): MediaV2Model {
  return { id: 'declared-video', display_name: 'Declared video', kind: 'video', model_version: 'b'.repeat(64), enabled: true,
    parameters_schema: { type: 'object', required: ['prompt', 'duration', 'aspect_ratio', 'resolution', 'count'], properties: {
      prompt: { type: 'string' }, duration: { type: 'string', enum: ['15', '30'], default: '30' },
      aspect_ratio: { type: 'string', enum: ['16:9'] }, resolution: { type: 'string', const: '720p' },
      count: { type: 'integer', const: 1 } } }, asset_fields: [], intents: [{ id: 'text', label: 'Text', requires_assets: false }],
    pricing: { display: 'Exact free quote required', credits_per_yuan: 1000, quote_required: true } }
}
function choice(value = model()): AutomaticVideoChoice {
  return { model: value, catalog: { models: [value], credits_per_yuan: 1000, capabilities: {
    media_generation_v2: true, quote_required: true, durable_operation_receipt: true, all_artifacts: true } } }
}
describe('one new native video preparation', () => {
  it('uses declared defaults and sole scalar values without inventing a quality or another work', () => {
    const input = choice(), original = structuredClone(input)
    expect(prepareAutomaticVideo(input, { prompt: 'Original brief' })).toMatchObject({ intent: 'text', materials: [],
      parameters: { prompt: 'Original brief', duration: '30', aspect_ratio: '16:9', resolution: '720p', count: 1 } })
    expect(input).toEqual(original)
  })
  it('preserves the human 30-second requirement over an older saved duration', () => {
    expect(prepareAutomaticVideo({ ...choice(), requestedDuration: 30, saved: { schema_version: 1,
      model_version: 'old-version', parameters: { duration: '15' } } }, { prompt: 'Original brief' }).parameters.duration).toBe('30')
  })
  it.each([[15, 30], [30, 15]])('rejects a tool %s-second change from a captured %s-second selection without a new human requirement', (saved, supplied) => {
    expect(() => prepareAutomaticVideo({ ...choice(), saved: { schema_version: 1,
      model_version: 'old-version', parameters: { duration: String(saved) } } },
    { prompt: 'Original brief', total_duration_seconds: supplied })).toThrow('规格冲突')
    expect(prepareAutomaticVideo(choice(), { prompt: 'Original brief', total_duration_seconds: supplied }).parameters.duration).toBe(String(supplied))
  })
  it('normalizes a uniquely equivalent current resolution spelling without changing the paid tier', () => {
    expect(prepareAutomaticVideo({ ...choice(), requestedResolution: '720P' }, { prompt: 'Original brief' }).parameters.resolution).toBe('720p')
  })
  it('keeps attributed human ratio and quality above contradictory model tool arguments', () => {
    const selected = model(), properties = selected.parameters_schema.properties as Record<string, unknown>
    selected.parameters_schema = { ...selected.parameters_schema, properties: { ...properties,
      aspect_ratio: { type: 'string', enum: ['16:9', '9:16'] }, quality: { type: 'string', enum: ['standard', 'high'] } } }
    expect(prepareAutomaticVideo({ ...choice(selected), humanParameters: { ratio: '9:16', quality: 'high' } },
      { prompt: 'Original brief', ratio: '16:9', quality: 'standard' }).parameters).toMatchObject({ aspect_ratio: '9:16', quality: 'high' })
  })
  it('keeps an incompatible selected duration instead of replacing it with a legal shorter default', () => {
    const input = { ...choice(), saved: { schema_version: 1 as const, model_version: 'old-version', parameters: { duration: '60' } } }
    expect(() => prepareAutomaticVideo(input, { prompt: 'Original brief' })).toThrow('duration')
    expect(input.saved.parameters.duration).toBe('60')
  })
  it('requests only a genuinely missing multi-value dimension instead of choosing its first paid variant', () => {
    const selected = model()
    selected.parameters_schema = { ...selected.parameters_schema, required: ['prompt', 'mode'], properties: {
      prompt: { type: 'string' }, mode: { type: 'string', enum: ['standard', 'premium'] } } }
    expect(() => prepareAutomaticVideo(choice(selected), { prompt: 'Original brief' })).toThrow('mode')
  })
  it('binds complete ordered reference paths to the sole declared material role without text fallback', () => {
    const selected = model()
    selected.intents = [{ id: 'reference', label: 'Reference', requires_assets: true }]
    selected.asset_fields = [{ name: 'subject_images', media_kind: 'image', native_shape: 'multiple', min_items: 1,
      max_items: 4, mime_types: ['image/png'], constraints: {} }]
    expect(prepareAutomaticVideo(choice(selected), { prompt: 'Original brief', reference_images: ['second.png', 'first.png'] }))
      .toMatchObject({ intent: 'reference', materials: [{ field: 'subject_images', paths: ['second.png', 'first.png'] }] })
    expect(() => prepareAutomaticVideo(choice(selected), { prompt: 'Original brief' })).toThrow('参考素材')
  })
  it('does not guess source versus style roles from names or discard either input', () => {
    const selected = model()
    selected.intents = [{ id: 'reference', label: 'Reference', requires_assets: true }]
    selected.asset_fields = ['subject', 'style'].map(name => ({ name, media_kind: 'image', native_shape: 'single', min_items: 0,
      max_items: 1, mime_types: ['image/png'], constraints: {} })) as MediaV2Model['asset_fields']
    expect(() => prepareAutomaticVideo(choice(selected), { prompt: 'Original brief', reference_images: ['original.png'] }))
      .toThrow('subject/style')
  })
  it.each([
    { input: {}, mode: 'text-to-video', intent: 'text' },
    { input: { reference_images: ['second.png', 'first.png'] }, mode: 'reference', intent: 'reference' },
    { input: { frame_images: ['first.png'] }, mode: 'first-frame', intent: 'frames' },
    { input: { frame_images: ['first.png', 'last.png'] }, mode: 'first-last', intent: 'frames' },
  ])('resolves the declared $intent workflow without retaining a contradictory default', ({ input, mode, intent }) => {
    const selected = model(), properties = selected.parameters_schema.properties as Record<string, unknown>
    selected.parameters_schema = { ...selected.parameters_schema, properties: { ...properties,
      mode: { type: 'string', enum: ['text-to-video', 'first-frame', 'first-last', 'reference'], default: 'text-to-video' },
      images: { type: 'array', 'x-ycapi-contract': { max_items_by_mode: { 'text-to-video': 0,
        'first-frame': 1, 'first-last': 2, reference: 4 } } } } }
    selected.asset_fields = [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 0, max_items: 4,
      mime_types: ['image/png'], constraints: {} }]
    selected.intents = ['text', 'reference', 'frames'].map(id => ({ id, label: id, requires_assets: id !== 'text' })) as MediaV2Model['intents']
    expect(prepareAutomaticVideo(choice(selected), { prompt: 'Original brief', ...input }))
      .toMatchObject({ intent, parameters: { mode } })
    if (intent !== 'text') expect(() => prepareAutomaticVideo(choice(selected), { prompt: 'Original brief', ...input,
      mode: 'text-to-video' })).toThrow('mode')
  })
  it('does not flatten an owned shot plan or silently increase the finished-work count', () => {
    expect(() => prepareAutomaticVideo(choice(), { prompt: 'Original brief', plan_id: 'original-plan', shot_ids: ['original-shot'] }))
      .toThrow('原 plan_id')
    expect(() => prepareAutomaticVideo({ ...choice(), saved: { schema_version: 1, model_version: 'current', parameters: { count: 2 } } },
      { prompt: 'Original brief' })).toThrow('数量为1')
  })
  it('retains transform intent and an extend mode instead of turning its source into reference generation', () => {
    const selected = model()
    selected.intents = [{ id: 'transform', label: 'Transform', requires_assets: true }]
    selected.asset_fields = [{ name: 'source_video', media_kind: 'video', native_shape: 'single', min_items: 1,
      max_items: 1, mime_types: ['video/mp4'], constraints: {} }]
    const properties = selected.parameters_schema.properties as Record<string, unknown>
    selected.parameters_schema = { ...selected.parameters_schema, properties: { ...properties,
      mode: { type: 'string', enum: ['extend', 'text'], default: 'extend' },
      duration: { type: 'string', enum: ['15', '30'], default: '30', 'x-ycapi-contract': { available_when: { mode: ['text'] } } } } }
    const input = { ...choice(selected), saved: { schema_version: 1 as const, model_version: 'original', intent: 'transform' as const,
      parameters: { mode: 'extend' } } }
    const result = prepareAutomaticVideo(input, { prompt: 'Extend this source', reference_videos: ['original.mp4'] })
    expect(result.intent).toBe('transform')
    expect(result.parameters).not.toHaveProperty('duration')
    expect(result.materials).toEqual([{ field: 'source_video', paths: ['original.mp4'] }])
    expect(() => prepareAutomaticVideo(input, { prompt: 'Extend this source', total_duration_seconds: 30,
      reference_videos: ['original.mp4'] })).toThrow('duration')
  })
  it('uses the sole declared transform intent for an explicit extend without a saved intent', () => {
    const selected = model()
    selected.intents = [{ id: 'transform', label: 'Transform', requires_assets: true }]
    selected.asset_fields = [{ name: 'source_video', media_kind: 'video', native_shape: 'single', min_items: 1,
      max_items: 1, mime_types: ['video/mp4'], constraints: {} }]
    const properties = selected.parameters_schema.properties as Record<string, unknown>
    selected.parameters_schema = { ...selected.parameters_schema, properties: { ...properties,
      mode: { type: 'string', enum: ['extend', 'text'], default: 'extend' },
      duration: { type: 'string', enum: ['15', '30'], default: '30', 'x-ycapi-contract': { available_when: { mode: ['text'] } } } } }
    const result = prepareAutomaticVideo(choice(selected), {
      prompt: 'Extend this source', mode: 'extend', reference_videos: ['original.mp4'],
    })
    expect(result.intent).toBe('transform')
    expect(result.parameters.mode).toBe('extend')
    expect(result.parameters).not.toHaveProperty('duration')
    expect(result.materials).toEqual([{ field: 'source_video', paths: ['original.mp4'] }])
    expect(() => prepareAutomaticVideo(choice(selected), {
      prompt: 'Extend this source', mode: 'extend', total_duration_seconds: 30, reference_videos: ['original.mp4'],
    })).toThrow('duration')
    expect(() => prepareAutomaticVideo(choice(selected), {
      prompt: 'Extend this source', mode: 'extend',
    })).toThrow('参考素材')
    expect(() => prepareAutomaticVideo(choice(selected), {
      prompt: 'Extend this source', reference_videos: ['original.mp4'],
    })).toThrow('素材用途')
  })
  it('keeps explicit native intent above a conflicting workflow mode', () => {
    const selected = model()
    selected.intents = [{ id: 'reference', label: 'Reference', requires_assets: true },
      { id: 'transform', label: 'Transform', requires_assets: true }]
    selected.asset_fields = [{ name: 'source_video', media_kind: 'video', native_shape: 'single', min_items: 1,
      max_items: 1, mime_types: ['video/mp4'], constraints: {} }]
    const properties = selected.parameters_schema.properties as Record<string, unknown>
    selected.parameters_schema = { ...selected.parameters_schema, properties: { ...properties,
      mode: { type: 'string', enum: ['reference', 'extend'] } } }
    const input = { ...choice(selected), saved: { schema_version: 1 as const, model_version: 'original',
      intent: 'reference' as const, parameters: { mode: 'extend' } } }
    expect(() => prepareAutomaticVideo(input, { prompt: 'Original brief', reference_videos: ['original.mp4'] }))
      .toThrow('mode')
    selected.intents = [{ id: 'reference', label: 'Reference', requires_assets: true }]
    expect(() => prepareAutomaticVideo(choice(selected), {
      prompt: 'Original brief', mode: 'extend', reference_videos: ['original.mp4'],
    })).toThrow('mode')
  })
  it('preserves an explicit transform duration and every ordered source when the declaration allows them', () => {
    const selected = model()
    selected.intents = [{ id: 'transform', label: 'Transform', requires_assets: true }]
    selected.asset_fields = [{ name: 'source_video', media_kind: 'video', native_shape: 'multiple', min_items: 1,
      max_items: 2, mime_types: ['video/mp4'], constraints: {} }]
    const properties = selected.parameters_schema.properties as Record<string, unknown>
    selected.parameters_schema = { ...selected.parameters_schema, properties: { ...properties,
      mode: { type: 'string', enum: ['extend'] } } }
    const result = prepareAutomaticVideo(choice(selected), {
      prompt: 'Extend these sources', mode: 'extend', total_duration_seconds: 30,
      reference_videos: ['second.mp4', 'first.mp4'],
    })
    expect(result.intent).toBe('transform')
    expect(result.parameters).toMatchObject({ mode: 'extend', duration: '30' })
    expect(result.materials).toEqual([{ field: 'source_video', paths: ['second.mp4', 'first.mp4'] }])
  })
})
