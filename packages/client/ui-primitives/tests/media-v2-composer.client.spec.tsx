// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MediaV2Composer } from '../src/client/MediaV2Composer.tsx'
import { mediaV2Defaults, mediaV2FormIssues } from '../src/client/media-v2-form.ts'
import { mediaV2Data, mediaV2Object, parseMediaV2Catalog, parseMediaV2Record } from '../src/client/media-v2-types.ts'
import type { MediaV2Asset, MediaV2Intent, MediaV2Model, MediaV2Record, MediaV2Request, MediaV2Transport, MediaV2Value } from '../src/client/media-v2-types.ts'

const prefix = '/credits/api/media-v2'
const envelope = (data: unknown): unknown => ({ success: true, data })
function readBody(init?: RequestInit): unknown {
  if (typeof init?.body !== 'string') throw new Error('Expected JSON request body')
  const value: unknown = JSON.parse(init.body)
  return value
}
const source: MediaV2Model = {
  id: 'model-a', display_name: 'Image A（图生图都可）', kind: 'image', model_version: 'v1', enabled: true,
  parameters_schema: { type: 'object', additionalProperties: false, properties: {
    prompt: { type: 'string', 'x-ycapi-contract': { label: { zh: '描述' } } },
    mode: { type: 'string', enum: ['std', 'pro'], default: 'std', 'x-ycapi-contract': { label: { zh: '质量模式' } } },
    count: { type: 'integer', minimum: 1, maximum: 4, default: 1, 'x-ycapi-contract': { label: { zh: '数量' } } },
    transparent: { type: 'boolean', default: false, 'x-ycapi-contract': { label: { zh: '透明' } } },
    kinds: { type: 'array', 'x-ycapi-contract': { type: 'multi_enum', enum: ['a', 'b'], label: { zh: '标签' } } },
    images: { type: 'array', 'x-ycapi-contract': { label: { zh: '参考图' }, max_items_by_mode: { std: 2, pro: 1 } } },
  } },
  asset_fields: [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 0, max_items: 2,
    mime_types: ['image/png'], constraints: { max_items_by_mode: { std: 2, pro: 1 } } }],
  intents: [{ id: 'text', label: '文生图', requires_assets: false }, { id: 'reference', label: '图生图', requires_assets: true }],
  pricing: { display: '按实际规格报价', credits_per_yuan: 1000, quote_required: true },
}
function sourceProperties(): Record<string, unknown> {
  const properties = mediaV2Object(source.parameters_schema.properties)
  if (properties === null) throw new Error('Expected declared source fixture properties')
  return properties
}
const asset = (id: string, model = source.id): MediaV2Asset => ({ asset_id: `ma2_${id}`, client_asset_id: id, model, state: 'ready', media_kind: 'image', mime_type: 'image/png', bytes: 1024, sha256: 'a'.repeat(64), expires_at: Date.now() / 1000 + 1000 })
function quoted(request: MediaV2Request): MediaV2Record {
  return { version: 1, owner: 'nonsecret-account', request, state: 'quoted', updated_at: Date.now() / 1000,
    quote: { quote_id: 'quote-a', client_operation_id: request.client_operation_id, request_sha256: 'b'.repeat(64), retail_cny: '0.25', credits: 250, credits_per_yuan: 1000, expires_at: Date.now() / 1000 + 120 } }
}
function backend(models: readonly MediaV2Model[] = [source], initial: readonly MediaV2Record[] = []) {
  let records = [...initial]
  const uploaded = new Map<string, MediaV2Asset>()
  const transport = vi.fn<MediaV2Transport>(async (path, init) => {
    if (path === `${prefix}/models`) return envelope({ models, credits_per_yuan: 1000 })
    if (path === `${prefix}/operations`) return envelope({ operations: records })
    if (path.startsWith(`${prefix}/assets?`)) {
      const url = new URL(path, 'http://localhost'), id = url.searchParams.get('client_asset_id') ?? '', model = url.searchParams.get('model') ?? ''
      const fields = models.find(item => item.id === model)?.asset_fields
      const field = fields?.find(item => item.name === url.searchParams.get('field')) ?? fields?.[0]
      const value = { ...asset(id, model), media_kind: field?.media_kind ?? 'image' as const, mime_type: field?.mime_types[0] ?? 'image/png', ...field?.media_kind === 'video' ? { duration_seconds: 5.2 } : {} }; uploaded.set(id, value); return envelope(value)
    }
    if (path.startsWith(`${prefix}/assets/by-client-id/`)) {
      const id = path.slice(`${prefix}/assets/by-client-id/`.length).split('?')[0] ?? ''
      return envelope(uploaded.get(id) ?? asset(id))
    }
    if (path === `${prefix}/quotes`) {
      const request = readBody(init) as MediaV2Request
      const value = quoted(request)
      records = [...records.filter(item => item.request.client_operation_id !== request.client_operation_id), value]
      return envelope(value)
    }
    if (path === `${prefix}/tasks`) {
      const body = readBody(init) as { client_operation_id: string }
      const original = records.find(item => item.request.client_operation_id === body.client_operation_id)
      if (original === undefined) throw new Error('Unexpected operation')
      const accepted: MediaV2Record = { ...original, state: 'accepted', task: { id: 'task-a', model: original.request.model, kind: models.find(item => item.id === original.request.model)?.kind ?? 'image', status: 'pending', is_final: false, artifacts: [] } }
      records = records.map(item => item === original ? accepted : item); return envelope(accepted)
    }
    if (path.startsWith(`${prefix}/operations/`)) return envelope(records.find(item => item.request.client_operation_id === path.slice(`${prefix}/operations/`.length)))
    if (path === `${prefix}/save`) {
      const body = readBody(init) as { client_operation_id: string }
      const value = records.find(item => item.request.client_operation_id === body.client_operation_id)
      return envelope({ ...value, saved: value?.task?.artifacts.map(item => ({ key: item.key, path: `/artifacts/${item.key}` })) })
    }
    throw new Error(`Unexpected path ${path}`)
  })
  return { transport, records: () => records }
}
const calls = (transport: ReturnType<typeof backend>['transport'], path: string): number => transport.mock.calls.filter(call => call[0] === path).length
async function opened(transport: MediaV2Transport, kind: 'image' | 'video' = 'image') {
  const view = render(<MediaV2Composer kind={kind} accountKey="account-a" transport={transport} onExit={() => undefined} />)
  await screen.findByRole('combobox', { name: '模型' })
  return view
}
async function upload(transport: ReturnType<typeof backend>['transport'], names = ['one.png']): Promise<void> {
  const before = transport.mock.calls.filter(call => call[0].startsWith(`${prefix}/assets?`)).length
  fireEvent.change(screen.getByLabelText('添加素材: 参考图'), { target: { files: names.map(name => new File(['png'], name, { type: 'image/png' })) } })
  await waitFor(() => { expect(transport.mock.calls.filter(call => call[0].startsWith(`${prefix}/assets?`))).toHaveLength(before + names.length) })
  await waitFor(() => { expect(screen.getByRole('combobox', { name: '模型' })).toHaveProperty('disabled', false) })
}
beforeEach(() => { sessionStorage.clear(); vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined); vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('native draft unique defaults', () => {
  const declared = (properties: Record<string, MediaV2Value>): MediaV2Model => ({ ...source,
    parameters_schema: { type: 'object', properties }, asset_fields: [] })

  it('fills declared scalar constants and the sole typed enum without inventing structured values', () => {
    expect(mediaV2Defaults(declared({
      duration: { type: 'string', const: '30' }, count: { type: 'integer', const: 1 },
      sound: { type: 'boolean', const: false }, resolution: { type: 'string', enum: ['720p'] },
      frames: { type: 'array', items: { type: 'string', enum: ['first'] } },
      settings: { type: 'object', const: { strength: 1 } },
    }))).toEqual({ duration: '30', count: 1, sound: false, resolution: '720p' })
  })

  it('uses only the sole available scalar choice after declared dependency defaults', () => {
    expect(mediaV2Defaults(declared({
      resolution: { type: 'string', enum: ['480p', '720p'], 'x-ycapi-contract': {
        available_when: { quality: ['standard'] }, options: [{ value: '480p', available: false },
          { value: '720p', available_when: { quality: ['standard'] } }],
      } }, quality: { type: 'string', enum: ['standard', 'high'], default: 'standard' },
    }))).toEqual({ resolution: '720p', quality: 'standard' })
  })

  it('leaves multiple choices, unavailable fields and invalid scalar schemas unresolved', () => {
    expect(mediaV2Defaults(declared({
      duration: { type: 'string', enum: ['15', '30'] },
      unavailable: { type: 'string', const: 'hidden', 'x-ycapi-contract': { available_when: { quality: ['high'] } } },
      disabled: { type: 'string', enum: ['hidden'], 'x-ycapi-contract': { options: [{ value: 'hidden', available: false }] } },
      disabled_constant: { type: 'string', const: 'hidden', 'x-ycapi-contract': { options: [{ value: 'hidden', available: false }] } },
      wrong_type: { type: 'integer', enum: ['1'] }, too_large: { type: 'integer', const: 4, maximum: 2 },
      future: { type: 'string', const: 'future', oneOf: [{ const: 'future' }] },
    }))).toEqual({})
  })

  it('keeps declared defaults ahead of inferred values and does not replace an unavailable default', () => {
    expect(mediaV2Defaults(declared({
      duration: { type: 'string', enum: ['15', '30'], default: '30' },
      unavailable_default: { type: 'string', enum: ['old', 'new'], default: 'old',
        'x-ycapi-contract': { options: [{ value: 'old', available: false }] } },
    }))).toEqual({ duration: '30' })
  })

  it('populates a fresh required thirty-second reference draft without quoting or changing restored materials', async () => {
    const model: MediaV2Model = { ...source, kind: 'video', parameters_schema: { type: 'object',
      required: ['duration', 'resolution'], properties: {
        prompt: { type: 'string' }, duration: { type: 'string', const: '30' },
        resolution: { type: 'string', enum: ['720p'] },
        images: { type: 'array', 'x-ycapi-contract': { label: { zh: '参考图' } } },
      } }, intents: [{ id: 'reference', label: '参考素材', requires_assets: true }] }
    const api = backend([model])
    const first = await opened(api.transport, 'video')
    expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
    expect(screen.getByLabelText('resolution')).toHaveProperty('value', '720p')
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    await upload(api.transport, ['first.png', 'second.png'])
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'Keep this selected thirty-second scene' } })
    const saved = sessionStorage.getItem('dsh:media-v2:draft-v1:video:account-a')
    if (saved === null) throw new Error('Expected saved reference draft')
    const retained = JSON.parse(saved) as { parameters: Record<string, MediaV2Value>; assets: readonly unknown[] }
    expect(retained.parameters).toMatchObject({ duration: '30', resolution: '720p' })
    first.unmount()
    const changed: MediaV2Model = { ...model, parameters_schema: { ...model.parameters_schema, properties: {
      prompt: { type: 'string' }, duration: { type: 'string', const: '15' },
      resolution: { type: 'string', enum: ['1080p'] },
      images: { type: 'array', 'x-ycapi-contract': { label: { zh: '参考图' } } },
    } } }
    const current = backend([changed])
    await opened(current.transport, 'video')
    expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
    expect(screen.getByLabelText('resolution')).toHaveProperty('value', '720p')
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    expect(screen.getByText('first.png')).toBeTruthy(); expect(screen.getByText('second.png')).toBeTruthy()
    const restored = JSON.parse(sessionStorage.getItem('dsh:media-v2:draft-v1:video:account-a') ?? 'null') as typeof retained
    expect(restored.assets).toEqual(retained.assets)
    expect(restored.parameters).toEqual(retained.parameters)
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    expect(calls(api.transport, `${prefix}/quotes`) + calls(current.transport, `${prefix}/quotes`)).toBe(0)
    expect(calls(api.transport, `${prefix}/tasks`) + calls(current.transport, `${prefix}/tasks`)).toBe(0)
  })
})

describe('model-specific prompt units', () => {
  const limited = (limits: unknown): MediaV2Model => ({ ...source, parameters_schema: { ...source.parameters_schema,
    'x-ycapi-prompt-limits': limits, properties: { ...sourceProperties(),
      negative_prompt: { type: 'string' }, duration: { type: 'string', enum: ['15', '30'], default: '30' } } } })
  it('uses Unicode code points and UTF-8 bytes for prompt only without changing the selected work', () => {
    const model = limited({ max_unicode_characters: 3, max_utf8_bytes: 8 })
    const values = { prompt: 'A中😀', negative_prompt: 'Keep this much longer negative prompt', duration: '30' }
    const original = JSON.stringify(values)
    expect(mediaV2FormIssues(model, 'text', values, [], 0)).toEqual([])
    expect(mediaV2FormIssues(model, 'text', { ...values, prompt: 'A中😀!' }, [], 0)).toEqual([{ field: 'prompt', reason: 'limit' }])
    expect(mediaV2FormIssues(model, 'text', { ...values, prompt: '\ud800' }, [], 0)).toEqual([{ field: 'prompt', reason: 'invalid' }])
    expect(JSON.stringify(values)).toBe(original)
  })
  it.each([null, { max_utf8_bytes: 0 }, { max_unicode_characters: '3' }, { max_utf16_units: 3 }])('blocks malformed limits %j only for that model', (limits) => {
    expect(mediaV2FormIssues(limited(limits), 'text', { prompt: 'test' }, [], 0)).toEqual([{ field: 'parameters', reason: 'unsupported' }])
    expect(mediaV2FormIssues(source, 'text', { prompt: 'test' }, [], 0)).toEqual([])
  })
  it('shows both units, retains overlong text, duration and an uploaded reference across reload without quoting', async () => {
    const model = limited({ max_unicode_characters: 3, max_utf8_bytes: 8 }), api = backend([model])
    const view = await opened(api.transport)
    await upload(api.transport)
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'A中😀' } })
    expect(screen.getByText('字符：3 / 3（Unicode 码点）')).toBeTruthy()
    expect(screen.getByText('UTF-8 字节：8 / 8')).toBeTruthy()
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'A中😀!' } })
    expect(screen.getByLabelText('描述')).toHaveProperty('value', 'A中😀!')
    expect(screen.getByLabelText('描述').getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    const persisted = sessionStorage.getItem('dsh:media-v2:draft-v1:image:account-a')
    view.unmount(); await opened(api.transport)
    expect(screen.getByLabelText('描述')).toHaveProperty('value', 'A中😀!')
    expect(screen.getByText('one.png')).toBeTruthy()
    expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
    expect(sessionStorage.getItem('dsh:media-v2:draft-v1:image:account-a')).toBe(persisted)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('shows localized counters in English without imposing an HTML UTF-16 maxlength', async () => {
    const api = backend([limited({ max_unicode_characters: 3, max_utf8_bytes: 8 })])
    render(<MediaV2Composer kind="image" accountKey="account-a" language="en" transport={api.transport} onExit={() => undefined} />)
    const prompt = await screen.findByLabelText('描述')
    fireEvent.change(prompt, { target: { value: 'A中😀' } })
    expect(screen.getByText('Characters: 3 / 3 (Unicode code points)')).toBeTruthy()
    expect(screen.getByText('UTF-8 bytes: 8 / 8')).toBeTruthy()
    expect(prompt.hasAttribute('maxlength')).toBe(false)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  })
  it('shows unsupported metadata even without a prompt control and leaves another model usable', async () => {
    const malformed: MediaV2Model = { ...source, id: 'malformed-processor', display_name: 'Malformed processor',
      parameters_schema: { properties: {}, 'x-ycapi-prompt-limits': null }, asset_fields: [] }
    const api = backend([malformed, source]); await opened(api.transport)
    expect(screen.getByText('当前客户端尚不支持这项参数规则，已停止报价，请更新后再使用')).toBeTruthy()
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByRole('combobox', { name: '模型' }), { target: { value: source.id } })
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'An unchanged older model' } })
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
})

describe('fresh native intent selection', () => {
  it.each(['reference', 'frames', 'transform'] as const)('starts a wholly fresh %s-only model in its declared workflow without a quote', async (intent) => {
    const kind = intent === 'reference' ? 'image' : 'video'
    const candidate: MediaV2Model = { ...source, kind, intents: [{ id: intent, label: `Native ${intent}`, requires_assets: true }] }
    const api = backend([candidate]); await opened(api.transport, kind)
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', intent)
    expect(screen.queryByRole('option', { name: /^文本生成$/u })).toBeNull()
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    expect(sessionStorage.length).toBe(0)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('prefers declared text on a wholly fresh model even when another workflow is listed first', async () => {
    const candidate: MediaV2Model = { ...source, intents: [source.intents[1]!, source.intents[0]!] }
    const api = backend([candidate]); await opened(api.transport)
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'text')
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it.each(['text', 'reference'] as const)('retains a saved explicit %s intent, parameters and media when the current model cannot use it', async (intent) => {
    const supported = intent === 'text' ? 'reference' : 'text'
    const candidate: MediaV2Model = { ...source, intents: [{ id: supported, label: `Native ${supported}`, requires_assets: supported === 'reference' }],
      parameters_schema: { properties: { ...sourceProperties(), duration: { type: 'string', enum: ['15', '30'], default: '15' } } } }
    const original = JSON.stringify({ modelId: candidate.id, intent, parameters: { prompt: 'Saved work', duration: '30' },
      assets: [{ clientId: 'saved-reference', model: candidate.id, field: 'images', name: 'original.png', role: 'generation',
        asset: asset('saved-reference', candidate.id) }], currentId: null })
    sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-a', original)
    const api = backend([candidate]); await opened(api.transport)
    const control = screen.getByRole('combobox', { name: '使用方式' })
    expect(control).toHaveProperty('value', intent)
    const retained = within(control).getByRole('option', { name: /当前组合不支持该选项/u })
    expect(retained).toHaveProperty('disabled', true)
    expect(retained).toHaveProperty('selected', true)
    expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
    expect(screen.getByText('original.png')).toBeDefined()
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    expect(sessionStorage.getItem('dsh:media-v2:draft-v1:image:account-a')).toBe(original)
    fireEvent.click(screen.getByRole('button', { name: '刷新模型' }))
    await waitFor(() => { expect(calls(api.transport, `${prefix}/models`)).toBe(2) })
    expect(control).toHaveProperty('value', intent)
    expect(sessionStorage.getItem('dsh:media-v2:draft-v1:image:account-a')).toBe(original)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('keeps the original workflow and material after an explicit model switch instead of choosing its text workflow', async () => {
    const reference: MediaV2Model = { ...source, intents: [source.intents[1]!] }
    const text: MediaV2Model = { ...source, id: 'text-only-target', display_name: 'Text target', intents: [source.intents[0]!], asset_fields: [] }
    const api = backend([reference, text]); await opened(api.transport); await upload(api.transport)
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    fireEvent.change(screen.getByRole('combobox', { name: '模型' }), { target: { value: text.id } })
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    expect(screen.getByRole('option', { name: /参考素材生成 · 当前组合不支持该选项/u })).toHaveProperty('disabled', true)
    expect(screen.getByText('one.png')).toBeDefined()
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
})

describe('controlled native preferences', () => {
  it('edits reference-only parameters and ordered JSON without prompts, uploads or transport calls', async () => {
    const model: MediaV2Model = { ...source, kind: 'video', intents: [{ id: 'transform', label: '素材处理', requires_assets: true }],
      parameters_schema: { type: 'object', additionalProperties: false, required: ['prompt', 'images', 'mode'], properties: {
        prompt: { type: 'string' }, negative_prompt: { type: 'string' }, images: { type: 'array' },
        mode: { type: 'string', enum: ['edit'], default: 'edit',
          'x-ycapi-contract': { options: [{ value: 'edit', ref_min: 1, ref_min_videos: 1 }] } },
        duration: { type: 'string', enum: ['15', '30'], default: '30' },
        generate_audio: { type: 'boolean', default: true },
        voices: { type: 'array', items: { type: 'string' }, maxItems: 3,
          'x-ycapi-contract': { type: 'multi_enum', enum: ['first', 'second'] } },
        motion: { type: 'object', additionalProperties: false, required: ['strength'], properties: { strength: { type: 'number', minimum: 0, maximum: 1 } } },
      } }, asset_fields: [{ ...source.asset_fields[0]!, min_items: 1 }],
      conditions: { schema_version: 1, rules: [{ id: 'source', asset_field: 'images', disallowed_counts: [0], message: 'Generation requires a source' }] },
      selection_constraints: { schema_version: 1, combinations: [{ parameters: { mode: { allowed_values: ['edit'] },
        images: { min_items: 1, max_items: 1 } }, required_parameters: ['images'] }] } }
    const api = backend([model]), onValidity = vi.fn<(value: boolean) => void>()
    let parameters: Record<string, MediaV2Value> = {}, intent: MediaV2Intent | undefined
    const onChange = vi.fn((next: Record<string, MediaV2Value>, nextIntent?: MediaV2Intent) => {
      parameters = next; intent = nextIntent; view.rerender(editor())
    })
    const editor = () => <MediaV2Composer kind="video" accountKey="account-a" transport={api.transport} onExit={() => undefined}
      preferences={{ model, parameters, ...intent === undefined ? {} : { intent }, disabled: false, onChange, onValidity }} />
    const view = render(editor())
    await waitFor(() => { expect(onValidity).toHaveBeenLastCalledWith(true) })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('combobox', { name: '模型' })).toBeNull()
    expect(screen.queryByLabelText('描述')).toBeNull(); expect(screen.queryByLabelText('negative prompt')).toBeNull()
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(screen.queryByRole('button', { name: '获取准确积分' })).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'transform' } })
    fireEvent.change(screen.getByLabelText('mode'), { target: { value: 'edit' } })
    fireEvent.change(screen.getByLabelText('duration'), { target: { value: '30' } })
    expect(screen.getByLabelText('generate audio')).toHaveProperty('checked', true)
    fireEvent.click(screen.getByLabelText('generate audio'))
    fireEvent.click(screen.getByLabelText('second')); fireEvent.click(screen.getByLabelText('first'))
    fireEvent.change(screen.getByLabelText('motion'), { target: { value: '{"strength":0.8}' } })
    expect(parameters).toEqual({ mode: 'edit', duration: '30', generate_audio: false, voices: ['second', 'first'], motion: { strength: 0.8 } })
    expect(intent).toBe('transform')
    expect(onValidity).toHaveBeenLastCalledWith(true)
    fireEvent.change(screen.getByLabelText('motion'), { target: { value: '{"strength":2}' } })
    await waitFor(() => { expect(onValidity).toHaveBeenLastCalledWith(false) })
    expect(parameters.motion).toEqual({ strength: 2 })
    fireEvent.change(screen.getByLabelText('motion'), { target: { value: '{"strength":' } })
    expect(parameters.motion).toEqual({ strength: 2 })
    expect(screen.getByText('请输入有效的 JSON，原参数保留且不会提交')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('motion'), { target: { value: '{"strength":0.5}' } })
    await waitFor(() => { expect(onValidity).toHaveBeenLastCalledWith(true) })
    expect(api.transport).not.toHaveBeenCalled()
    expect(sessionStorage.length).toBe(0)
  })
  it.each([
    null,
    { ...source, kind: 'video' },
    { ...source, conditions: { schema_version: 99, rules: [] } },
    { ...source, parameter_conditions: { schema_version: 99, rules: [] } },
    { ...source, selection_constraints: { schema_version: 99, combinations: [] } },
  ])('rejects malformed or unsupported preference metadata without network I/O', async (model) => {
    const api = backend(), onValidity = vi.fn<(value: boolean) => void>()
    render(<MediaV2Composer kind="image" accountKey="account-a" transport={api.transport} onExit={() => undefined}
      preferences={{ model, parameters: {}, disabled: false, onChange: vi.fn(), onValidity }} />)
    await waitFor(() => { expect(onValidity).toHaveBeenLastCalledWith(false) })
    expect(screen.getByText('当前客户端尚不支持这项参数规则，已停止报价，请更新后再使用')).toBeTruthy()
    expect(api.transport).not.toHaveBeenCalled()
  })
  it('keeps incompatible static selections visible and reports forbidden prompt or material preferences', async () => {
    const api = backend(), onValidity = vi.fn<(value: boolean) => void>(), onChange = vi.fn()
    const model: MediaV2Model = { ...source, parameters_schema: { properties: {
      prompt: { type: 'string' }, images: { type: 'array' }, duration: { type: 'string', enum: ['15'], default: '15' },
    } } }
    const parameters = { duration: '30', prompt: 'Not a persistent preference', images: ['not-an-upload'] }
    render(<MediaV2Composer kind="image" accountKey="account-a" transport={api.transport} onExit={() => undefined}
      preferences={{ model, parameters, disabled: false, onChange, onValidity }} />)
    expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
    expect(screen.getByRole('option', { name: '30' })).toHaveProperty('disabled', true)
    await waitFor(() => { expect(onValidity).toHaveBeenLastCalledWith(false) })
    expect(screen.queryByText('Not a persistent preference')).toBeNull()
    expect(screen.queryByText('not-an-upload')).toBeNull()
    expect(onChange).not.toHaveBeenCalled(); expect(api.transport).not.toHaveBeenCalled()
    expect(parameters).toEqual({ duration: '30', prompt: 'Not a persistent preference', images: ['not-an-upload'] })
  })
  it('does not change disabled preference controls or call their transport', () => {
    const api = backend(), onChange = vi.fn()
    render(<MediaV2Composer kind="image" accountKey="account-a" transport={api.transport} onExit={() => undefined}
      preferences={{ model: source, intent: 'reference', parameters: {}, disabled: true, onChange, onValidity: vi.fn() }} />)
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('disabled', true)
    expect(screen.getByLabelText('质量模式')).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'text' } })
    fireEvent.change(screen.getByLabelText('质量模式'), { target: { value: 'pro' } })
    expect(onChange).not.toHaveBeenCalled(); expect(api.transport).not.toHaveBeenCalled()
  })
})

describe('MediaV2Composer', () => {
  it('renders declared primitive controls and keeps vendor quality separate from input intent', async () => {
    const api = backend(); await opened(api.transport)
    expect(screen.getByLabelText('数量')).toHaveProperty('type', 'number')
    expect(screen.getByLabelText('透明')).toHaveProperty('type', 'checkbox')
    expect(screen.getByLabelText('a')).toHaveProperty('type', 'checkbox')
    fireEvent.change(screen.getByLabelText('质量模式'), { target: { value: 'pro' } })
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'text')
    expect(screen.queryByRole('textbox', { name: /json/iu })).toBeNull()
  })
  it('supports a source processor without a manufactured prompt field', async () => {
    const processor: MediaV2Model = { ...source, parameters_schema: { properties: { images: { type: 'array' } } },
      intents: [{ id: 'transform', label: '图片处理', requires_assets: true }], asset_fields: [{ ...source.asset_fields[0]!, min_items: 1 }] }
    const api = backend([processor]); await opened(api.transport)
    expect(screen.queryByLabelText('描述')).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'transform' } })
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  })
  it('quotes a no-prompt video processor using its real source asset and decimal controls', async () => {
    const processor: MediaV2Model = { ...source, id: 'video-processor', kind: 'video', display_name: '视频超分',
      parameters_schema: { properties: { source_video: { type: 'array', 'x-ycapi-contract': { label: { zh: '原视频' } } },
        strength: { type: 'number', minimum: 0.1, maximum: 2, default: 1.8, 'x-ycapi-contract': { label: { zh: '强度' } } } } },
      asset_fields: [{ name: 'source_video', media_kind: 'video', native_shape: 'single', min_items: 1, max_items: 1, mime_types: ['video/mp4'], constraints: {} }],
      intents: [{ id: 'transform', label: '视频处理', requires_assets: true }] }
    const api = backend([processor]); await opened(api.transport, 'video')
    expect(screen.getByLabelText('强度')).toHaveProperty('value', '1.8')
    expect(screen.getByLabelText('强度').getAttribute('step')).toBe('any')
    expect(screen.queryByLabelText('描述')).toBeNull()
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'transform' } })
    fireEvent.change(screen.getByLabelText('添加素材: 原视频'), { target: { files: [new File(['mp4'], 'clip.mp4', { type: 'video/mp4' })] } })
    await waitFor(() => { expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false) })
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
    expect(api.records()[0]?.request.parameters).toEqual({ strength: 1.8 })
    expect(api.records()[0]?.request.assets.source_video).toHaveLength(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('starts a jpeg draft without GIF-only defaults and preserves explicit conflicting values across format changes and restore', async () => {
    const flare: MediaV2Model = { ...source, id: 'flare-image', display_name: 'Flare', asset_fields: [], parameters_schema: { properties: {
      output_format: { type: 'string', enum: ['jpeg', 'gif'], default: 'jpeg', 'x-ycapi-contract': { label: { zh: '输出格式' } } },
      frame_count: { type: 'integer', minimum: 1, default: 9, 'x-ycapi-contract': { label: { zh: '帧数' }, available_when: { output_format: ['gif'] } } },
      frame_duration_ms: { type: 'integer', minimum: 1, default: 200, 'x-ycapi-contract': { label: { zh: '每帧时长' }, available_when: { output_format: ['gif'] } } },
    } } }
    const api = backend([flare]); const first = await opened(api.transport)
    expect(screen.getByLabelText('帧数')).toHaveProperty('value', '')
    expect(screen.getByLabelText('每帧时长')).toHaveProperty('value', '')
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
    expect(api.records()[0]?.request.parameters).toEqual({ output_format: 'jpeg' })
    fireEvent.change(screen.getByLabelText('输出格式'), { target: { value: 'gif' } })
    fireEvent.change(screen.getByLabelText('帧数'), { target: { value: '9' } })
    fireEvent.change(screen.getByLabelText('每帧时长'), { target: { value: '200' } })
    fireEvent.change(screen.getByLabelText('输出格式'), { target: { value: 'jpeg' } })
    expect(screen.getByLabelText('帧数')).toHaveProperty('value', '9')
    expect(screen.getByLabelText('每帧时长')).toHaveProperty('value', '200')
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    first.unmount(); await opened(api.transport)
    expect(screen.getByLabelText('帧数')).toHaveProperty('value', '9')
    expect(screen.getByLabelText('每帧时长')).toHaveProperty('value', '200')
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('retains every uploaded asset and blocks an over-limit quality change without quote or generation', async () => {
    const api = backend(); await opened(api.transport); await upload(api.transport, ['one.png', 'two.png'])
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
    fireEvent.change(screen.getByLabelText('质量模式'), { target: { value: 'pro' } })
    expect(screen.getByText('one.png')).toBeTruthy(); expect(screen.getByText('two.png')).toBeTruthy()
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('preserves reference intent and old assets on a text-only model switch', async () => {
    const other: MediaV2Model = { ...source, id: 'text-only', display_name: 'Text only', asset_fields: [], intents: [source.intents[0]!] }
    const api = backend([source, other]); await opened(api.transport); await upload(api.transport)
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
    fireEvent.change(screen.getByRole('combobox', { name: '模型' }), { target: { value: other.id } })
    expect(screen.getByText('one.png')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  })
  it('retains prompt, duration and material intent when changing models until the user explicitly corrects the draft', async () => {
    const video: MediaV2Model = { ...source, kind: 'video', parameters_schema: { properties: {
      prompt: sourceProperties().prompt, negative_prompt: { type: 'string' }, images: sourceProperties().images,
      duration: { type: 'string', enum: ['15', '30'], default: '30' },
    } } }
    const other: MediaV2Model = { ...video, id: 'short-text-video', display_name: 'Short text video',
      asset_fields: [], intents: [video.intents[0]!], parameters_schema: { properties: {
        prompt: sourceProperties().prompt, negative_prompt: { type: 'string' },
        duration: { type: 'string', enum: ['15'], default: '15' }, new_control: { type: 'boolean', default: true },
      } } }
    const api = backend([video, other]); const first = await opened(api.transport, 'video')
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'Keep the original thirty-second scene' } })
    fireEvent.change(screen.getByLabelText('negative prompt'), { target: { value: 'No captions' } })
    await upload(api.transport)
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
    const retained = JSON.parse(sessionStorage.getItem('dsh:media-v2:draft-v1:video:account-a')!) as { assets: readonly unknown[] }
    fireEvent.change(screen.getByRole('combobox', { name: '模型' }), { target: { value: other.id } })
    expect(screen.getByLabelText('描述')).toHaveProperty('value', 'Keep the original thirty-second scene')
    expect(screen.getByLabelText('negative prompt')).toHaveProperty('value', 'No captions')
    expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
    expect(screen.getByRole('option', { name: '30' })).toHaveProperty('disabled', true)
    expect(screen.getByLabelText('new control')).toHaveProperty('checked', true)
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    expect(screen.getByText('one.png')).toBeTruthy()
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    const saved = JSON.parse(sessionStorage.getItem('dsh:media-v2:draft-v1:video:account-a')!) as { parameters: unknown; assets: unknown }
    expect(saved).toMatchObject({ parameters: { prompt: 'Keep the original thirty-second scene', negative_prompt: 'No captions', duration: '30', new_control: true }, assets: retained.assets })
    first.unmount(); await opened(api.transport, 'video')
    expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText('duration'), { target: { value: '15' } })
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'text' } })
    fireEvent.change(screen.getByLabelText('one.png: 使用方式'), { target: { value: 'writing' } })
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByText('本次费用: 250 积分')
    expect(api.records()[0]?.request.parameters).toEqual({ prompt: 'Keep the original thirty-second scene', negative_prompt: 'No captions', duration: '15', new_control: true })
    expect(api.records()[0]?.request.assets).toEqual({})
    expect(screen.getByText('one.png')).toBeTruthy()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it.each([
    ['zh', { description: '按顺序上传，第一张为首帧，第二张为尾帧', localized_description: { en: 'The first image is the start frame; the second is the end frame' } }, '按顺序上传，第一张为首帧，第二张为尾帧'],
    ['en', { description: '按顺序上传，第一张为首帧，第二张为尾帧', localized_description: { en: 'The first image is the start frame; the second is the end frame' } }, 'The first image is the start frame; the second is the end frame'],
    ['en', { description: 'Original reviewed role description' }, 'Original reviewed role description'],
    ['zh', {}, 'Schema-owned role description'],
  ] as const)('shows only the reviewed localized material description in %s', async (language, constraints, description) => {
    const model: MediaV2Model = { ...source, parameters_schema: { properties: { images: {
      type: 'array', description: 'Schema-owned role description', 'x-ycapi-contract': { label: { zh: '参考图' } },
    } } }, asset_fields: [{ ...source.asset_fields[0]!, constraints: { ...constraints, private_note: 'DO_NOT_RENDER_PRIVATE_METADATA' } }] }
    const api = backend([model])
    render(<MediaV2Composer kind="image" accountKey="account-a" language={language} transport={api.transport} onExit={() => undefined} />)
    expect(await screen.findByText(description)).toBeTruthy()
    expect(screen.queryByText('DO_NOT_RENDER_PRIVATE_METADATA')).toBeNull()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('keeps writing-only media explicit and leaves it out of the frozen generation body', async () => {
    const api = backend(); await opened(api.transport); await upload(api.transport)
    fireEvent.change(screen.getByLabelText('one.png: 使用方式'), { target: { value: 'writing' } })
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByText('本次费用: 250 积分')
    expect(api.records()[0]?.request.assets).toEqual({})
    expect(screen.getByText('one.png')).toBeTruthy()
    expect(screen.getByText('¥0.25')).toBeTruthy()
  })
  it('does not re-quote after a lost quote response and recovers the same operation UUID', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => { const response = await base(path, init); if (path === `${prefix}/quotes`) throw new Error('lost'); return response })
    await opened(api.transport); fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByText('本次费用: 250 积分')
    expect(calls(api.transport, `${prefix}/operations/${api.records()[0]!.request.client_operation_id}`)).toBe(1)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('allows explicit draft correction only after a confirmed free-quote rejection and retains the rejected original', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    let first = true
    api.transport.mockImplementation(async (path, init) => {
      const answer = await base(path, init)
      if (path === `${prefix}/quotes` && first) {
        first = false
        const original = api.records()[0]!
        const { quote: _quote, ...retained } = original
        api.records()[0] = { ...retained, state: 'quote-rejected', quote_failure: { code: 'invalid_parameters', message: '请缩短参考视频后重新报价；尚未提交生成。' } }
        return { success: false, error: { code: 'invalid_parameters', message: '请缩短参考视频后重新报价；尚未提交生成。' } }
      }
      return answer
    })
    await opened(api.transport)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    expect((await screen.findByRole('alert')).textContent).toBe('请缩短参考视频后重新报价；尚未提交生成。')
    expect(screen.getByLabelText('描述')).toHaveProperty('disabled', true)
    const originalId = api.records()[0]!.request.client_operation_id
    fireEvent.click(screen.getByRole('button', { name: '继续编辑新草稿' }))
    expect(screen.getByLabelText('描述')).toHaveProperty('disabled', false)
    expect(screen.getByText(`操作编号: ${originalId}`)).toBeTruthy()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'Explicitly corrected draft' } })
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByText('本次费用: 250 积分')
    expect(api.records()).toHaveLength(2)
    expect(api.records()[0]?.state).toBe('quote-rejected')
    expect(api.records()[0]?.request.client_operation_id).toBe(originalId)
    expect(api.records()[1]?.request.client_operation_id).not.toBe(originalId)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('keeps an unknown free-quote response locked when the original lookup returns 404 instead of inferring rejection', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => {
      if (path.startsWith(`${prefix}/operations/`)) return { success: false, error: { code: 'operation_unknown', message: 'not found' } }
      const answer = await base(path, init)
      if (path === `${prefix}/quotes`) throw new Error('response lost')
      return answer
    })
    await opened(api.transport)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByRole('alert')
    expect(screen.getByLabelText('描述')).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: '继续编辑新草稿' })).toBeNull()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('renews an expired unchanged quote using the same original operation UUID', async () => {
    const request: MediaV2Request = { client_operation_id: 'original-expired', model: source.id, model_version: source.model_version, intent: 'text', parameters: { mode: 'std', count: 1, transparent: false }, assets: {} }
    const original = quoted(request)
    const expired: MediaV2Record = { ...original, quote: { ...original.quote!, expires_at: Date.now() / 1000 - 10 } }
    sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-a', JSON.stringify({ modelId: source.id, intent: 'text', parameters: request.parameters, assets: [], currentId: request.client_operation_id }))
    const api = backend([source], [expired]); await opened(api.transport)
    expect(await screen.findByText('报价已过期，请重新报价')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await waitFor(() => { expect(screen.queryByText('报价已过期，请重新报价')).toBeNull() })
    expect(api.records()).toHaveLength(1)
    expect(api.records()[0]?.request.client_operation_id).toBe(request.client_operation_id)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('locks an existing same-version quote when explicit re-quote and original GET both lose their response', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    let quoteCount = 0, uncertain = false
    api.transport.mockImplementation(async (path, init) => {
      if (path === `${prefix}/quotes` && ++quoteCount === 2) {
        uncertain = true
        const original = api.records()[0]!
        api.records()[0] = { ...original, state: 'unknown' }
        throw new Error('re-quote response lost')
      }
      if (uncertain && path.startsWith(`${prefix}/operations/`)) return { success: false, error: { code: 'operation_unknown', message: 'not found' } }
      return await base(path, init)
    })
    await opened(api.transport)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
    const original = api.records()[0]!
    expect(screen.getByRole('button', { name: '确认生成' })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: '确认生成' })).toBeNull()
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: '继续编辑新草稿' })).toBeNull()
    expect(api.records()[0]).toMatchObject({ request: original.request, quote: original.quote, state: 'unknown' })
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
    await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${original.request.client_operation_id}`)).toBe(2) })
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(2)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    expect(screen.queryByRole('button', { name: '确认生成' })).toBeNull()
  })
  it('requires an explicit same-operation configuration quote and fresh fee confirmation before submitting', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    let catalogVersion = 'v1'
    let original: MediaV2Request | undefined
    api.transport.mockImplementation(async (path, init) => {
      if (path === `${prefix}/models`) return envelope({ models: [{ ...source, model_version: catalogVersion }], credits_per_yuan: 1000,
        capabilities: { same_operation_configuration_requote: true } })
      const answer = await base(path, init)
      if (path === `${prefix}/quotes`) {
        const request = readBody(init) as MediaV2Request
        original ??= request
        const current = api.records()[0]!
        const changed = request.model_version === 'v2'
        const record: MediaV2Record = { ...current, request: original, quote: { ...current.quote!, model_version: request.model_version,
          retail_cny: changed ? '0.50' : '0.25', credits: changed ? 500 : 250 } }
        api.records()[0] = record
        return envelope(record)
      }
      return answer
    })
    await opened(api.transport)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
    const oldId = api.records()[0]!.request.client_operation_id
    catalogVersion = 'v2'
    fireEvent.click(screen.getByRole('button', { name: '刷新模型' }))
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: '确认生成' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: '确认生成' }))
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 500 积分')
    const requests = api.transport.mock.calls.filter(call => call[0] === `${prefix}/quotes`).map(call => readBody(call[1]) as MediaV2Request)
    expect(requests[1]).toEqual({ ...requests[0], model_version: 'v2' })
    expect(requests[1]?.client_operation_id).toBe(oldId)
    expect(api.records()[0]?.request.model_version).toBe('v1')
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    expect(screen.getByRole('button', { name: '确认生成' })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: '确认生成' })); await screen.findByText('等待处理')
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(1)
    expect(api.records()).toHaveLength(1)
  })
  it('does not submit or update an old-version quote without the same-operation capability', async () => {
    const request: MediaV2Request = { client_operation_id: 'original-v1', model: source.id, model_version: 'v1', intent: 'text', parameters: {}, assets: {} }
    const api = backend([source], [quoted(request)]), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => path === `${prefix}/models`
      ? envelope({ models: [{ ...source, model_version: 'v2' }], credits_per_yuan: 1000, capabilities: { same_operation_configuration_requote: false } })
      : await base(path, init))
    sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-a', JSON.stringify({ modelId: source.id, intent: 'text', parameters: {}, assets: [], currentId: request.client_operation_id }))
    await opened(api.transport)
    expect((await screen.findByRole('alert')).textContent).toContain('不支持同操作更新报价')
    expect(screen.getByRole('button', { name: '确认生成' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); fireEvent.click(screen.getByRole('button', { name: '确认生成' }))
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    expect(api.records()[0]?.request.model_version).toBe('v1')
  })
  it('adopts an already accepted original task during a configuration quote race without a new task POST', async () => {
    const request: MediaV2Request = { client_operation_id: 'original-race', model: source.id, model_version: 'v1', intent: 'text', parameters: {}, assets: {} }
    const original = quoted(request)
    const accepted: MediaV2Record = { ...original, state: 'accepted', task: { id: 'original-task', model: source.id, kind: 'image', status: 'pending', is_final: false, artifacts: [] } }
    const api = backend([source], [original]), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => {
      if (path === `${prefix}/models`) return envelope({ models: [{ ...source, model_version: 'v2' }], credits_per_yuan: 1000,
        capabilities: { same_operation_configuration_requote: true } })
      if (path === `${prefix}/quotes`) { api.records()[0] = accepted; return envelope(accepted) }
      return await base(path, init)
    })
    sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-a', JSON.stringify({ modelId: source.id, intent: 'text', parameters: {}, assets: [], currentId: request.client_operation_id }))
    await opened(api.transport)
    expect(screen.getByRole('button', { name: '确认生成' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('等待处理')
    expect(api.records()).toHaveLength(1)
    expect(api.records()[0]?.task?.id).toBe('original-task')
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    expect(screen.queryByRole('button', { name: '确认生成' })).toBeNull()
  })
  it.each([{ kind: 'image', state: 'accepted' }, { kind: 'image', state: 'unknown' },
    { kind: 'video', state: 'accepted' }, { kind: 'video', state: 'unknown' }] as const)('starts a separate $kind work while a $state original remains queryable and saves all of its outputs', async ({ kind, state }) => {
    const model: MediaV2Model = { ...source, kind }
    const reference = asset('original-reference')
    const request: MediaV2Request = { client_operation_id: `original-${state}`, model: source.id, model_version: 'v1', intent: 'reference',
      parameters: { prompt: 'Original work', mode: 'std', count: 1, transparent: false }, assets: { images: [reference.asset_id] } }
    const original: MediaV2Record = { ...quoted(request), state, task: { id: `task-${state}`, model: source.id, kind,
      status: state === 'accepted' ? 'pending' : 'unknown', is_final: false, artifacts: [] } }
    const selected = { clientId: reference.client_asset_id, model: source.id, field: 'images', name: 'original.png', role: 'generation', state: 'ready', asset: reference }
    sessionStorage.setItem(`dsh:media-v2:draft-v1:${kind}:account-a`, JSON.stringify({ modelId: source.id, intent: 'reference',
      parameters: request.parameters, assets: [selected], currentId: request.client_operation_id }))
    const api = backend([model], [original]); await opened(api.transport, kind)
    expect(screen.getByLabelText('描述')).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: '确认生成' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '新建独立作品' }))
    expect(screen.getByLabelText('描述')).toHaveProperty('disabled', false)
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    expect(screen.getByText('original.png')).toBeTruthy()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    const originalCard = screen.getByText(`操作编号: ${request.client_operation_id}`).closest('article')
    if (originalCard === null) throw new Error('Expected retained original operation')
    api.records()[0] = { ...original, state: 'accepted', task: { ...original.task!, status: 'succeeded', is_final: true,
      artifacts: [{ key: 'main-original', type: kind, mime_type: kind === 'video' ? 'video/mp4' : 'image/png', order: 0, filename: kind === 'video' ? 'main.mp4' : 'main.png' },
        { key: 'preview-original', type: 'image', mime_type: 'image/png', order: 1, filename: 'preview.png' }] } }
    fireEvent.click(within(originalCard).getByRole('button', { name: '更新原任务' }))
    await screen.findByRole('img', { name: 'preview.png' })
    fireEvent.click(within(originalCard).getByRole('button', { name: '保存全部产物' }))
    await screen.findByText('/artifacts/main-original'); await screen.findByText('/artifacts/preview-original')
    expect(calls(api.transport, `${prefix}/operations/${request.client_operation_id}`)).toBe(1)
    expect(calls(api.transport, `${prefix}/save`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'A separate explicitly requested work' } })
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByText('本次费用: 250 积分')
    expect(api.records()).toHaveLength(2)
    expect(api.records()[0]?.request).toEqual(request)
    const next = api.records()[1]!.request
    expect(next.client_operation_id).not.toBe(request.client_operation_id)
    expect(next.assets).toEqual(request.assets)
    expect(next.intent).toBe('reference')
    expect(next.parameters.prompt).toBe('A separate explicitly requested work')
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    const submit = screen.getByRole('button', { name: '确认生成' })
    fireEvent.click(submit); fireEvent.click(submit)
    await waitFor(() => { expect(calls(api.transport, `${prefix}/tasks`)).toBe(1) })
    expect(api.transport.mock.calls.filter(call => call[0] === `${prefix}/tasks`).map(call => readBody(call[1]))).toEqual([{ client_operation_id: next.client_operation_id }])
  })
  it('does not detach an operation while its submission response is still in flight', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    let finish: (() => void) | undefined
    const waiting = new Promise<void>((resolve) => { finish = resolve })
    api.transport.mockImplementation(async (path, init) => {
      const response = await base(path, init)
      if (path === `${prefix}/tasks`) await waiting
      return response
    })
    await opened(api.transport)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
    fireEvent.click(screen.getByRole('button', { name: '确认生成' }))
    expect(screen.getByRole('button', { name: '新建独立作品' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: '新建独立作品' }))
    expect(screen.getByLabelText('描述')).toHaveProperty('disabled', true)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(1)
    await act(async () => { finish?.(); await waiting })
    await waitFor(() => { expect(screen.getByRole('button', { name: '新建独立作品' })).toHaveProperty('disabled', false) })
    expect(api.records()).toHaveLength(1)
  })
  it('retains an unknown original ID across a separate work, remount and offline load with query-only recovery', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    let missing = true, offline = false, lostQuote = false
    api.transport.mockImplementation(async (path, init) => {
      if (offline && (path === `${prefix}/models` || path === `${prefix}/operations`)) throw new Error('offline')
      if (path === `${prefix}/operations`) return envelope({ operations: [] })
      if (missing && path.startsWith(`${prefix}/operations/`)) return { success: false, error: { code: 'operation_unknown', message: 'not found' } }
      const response = await base(path, init)
      if (missing && path === `${prefix}/quotes` && !lostQuote) { lostQuote = true; throw new Error('response lost') }
      return response
    })
    const first = await opened(api.transport)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByRole('alert')
    const original = api.records()[0]!.request.client_operation_id
    expect(screen.getByText(`操作编号: ${original}`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新建独立作品' }))
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
    expect(screen.getByText(`操作编号: ${original}`)).toBeTruthy()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'Independent of the unconfirmed original' } })
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
    expect(api.records()).toHaveLength(2)
    expect(api.records()[1]?.request.client_operation_id).not.toBe(original)
    fireEvent.click(screen.getByRole('button', { name: '继续编辑新草稿' }))
    const originalCard = screen.getByText(`操作编号: ${original}`).closest('article')
    if (originalCard === null) throw new Error('Expected retained unknown operation')
    fireEvent.click(within(originalCard).getByRole('button', { name: '更新原任务' })); await screen.findByRole('alert')
    expect(screen.getByText(`操作编号: ${original}`)).toBeTruthy()
    first.unmount(); offline = true
    const second = render(<MediaV2Composer kind="image" accountKey="account-a" transport={api.transport} onExit={() => undefined} />)
    await screen.findByRole('alert')
    expect(screen.getByText(`操作编号: ${original}`)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: '更新原任务' })).toHaveLength(1)
    second.unmount(); offline = false; missing = false
    await opened(api.transport)
    expect(screen.getByText(`操作编号: ${original}`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
    await screen.findByText('已报价，尚未生成')
    expect(screen.getAllByText(`操作编号: ${original}`)).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: '更新原任务' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '确认生成' })).toBeNull()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(2)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it.each(['models', 'operations'])('does not report an empty video catalog when %s fails and reopens the saved model on retry', async (endpoint) => {
    const video: MediaV2Model = { ...source, kind: 'video', id: 'video-original', display_name: 'Original video' }
    const api = backend([{ ...video, id: 'video-other' }, video])
    const key = 'dsh:media-v2:draft-v1:video:account-a'
    const draft = JSON.stringify({ modelId: video.id, intent: 'text', parameters: { prompt: 'First draft' }, assets: [], currentId: null })
    sessionStorage.setItem(key, draft)
    const transport: MediaV2Transport = async (path, init) => {
      if (path === `${prefix}/${endpoint}` && !retry) throw new Error('offline')
      return api.transport(path, init)
    }
    let retry = false
    render(<MediaV2Composer kind="video" accountKey="account-a" transport={transport} onExit={() => undefined} />)
    expect((await screen.findByRole('alert')).textContent).toContain('刷新模型')
    expect(screen.queryByText('当前账号暂无可用的此类模型与处理工具')).toBeNull()
    retry = true
    fireEvent.click(screen.getByRole('button', { name: '刷新模型' }))
    expect(await screen.findByRole('combobox', { name: '模型' })).toHaveProperty('value', video.id)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sessionStorage.getItem(key)).toBe(draft)
    expect(api.transport.mock.calls.every(([path]) => path === `${prefix}/models` || path === `${prefix}/operations`)).toBe(true)
  })
  it('does not confuse a signed-out video editor with an empty catalog', async () => {
    const api = backend()
    render(<MediaV2Composer kind="video" accountKey={null} transport={api.transport} onExit={() => undefined} />)
    expect(await screen.findByText('请先登录以查看模型和原任务')).toBeTruthy()
    expect(screen.queryByText('当前账号暂无可用的此类模型与处理工具')).toBeNull()
    expect(api.transport).not.toHaveBeenCalled()
  })
  it('isolates retained original IDs by account and kind while old drafts without the new field still restore', async () => {
    const api = backend()
    sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-a', JSON.stringify({ modelId: source.id, intent: 'text', parameters: {}, assets: [], currentId: null,
      originalIds: ['original-only-a', 'original-only-a', 3, null] }))
    const view = await opened(api.transport)
    expect(screen.getAllByText('操作编号: original-only-a')).toHaveLength(1)
    view.rerender(<MediaV2Composer kind="image" accountKey="account-b" transport={api.transport} onExit={() => undefined} />)
    await screen.findByRole('combobox', { name: '模型' })
    expect(screen.queryByText('操作编号: original-only-a')).toBeNull()
    view.rerender(<MediaV2Composer kind="video" accountKey="account-a" transport={api.transport} onExit={() => undefined} />)
    await screen.findByText('当前账号暂无可用的此类模型与处理工具')
    expect(screen.queryByText('操作编号: original-only-a')).toBeNull()
    sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-b', JSON.stringify({ modelId: source.id, intent: 'text', parameters: { prompt: 'Legacy saved draft' }, assets: [], currentId: null }))
    view.rerender(<MediaV2Composer kind="image" accountKey="account-b" transport={api.transport} onExit={() => undefined} />)
    await screen.findByDisplayValue('Legacy saved draft')
    expect(screen.queryByText('操作编号: original-only-a')).toBeNull()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('allows only original-operation GET recovery after an accepted submit loses its response', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => { const response = await base(path, init); if (path === `${prefix}/tasks`) throw new Error('lost'); return response })
    await opened(api.transport); fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
    fireEvent.click(screen.getByRole('button', { name: '确认生成' })); await screen.findByRole('alert')
    expect(screen.queryByRole('button', { name: '确认生成' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '更新原任务' })); await screen.findByText('等待处理')
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(1)
    expect(api.records()).toHaveLength(1)
  })
  it('recovers an unresolved asset by its original upload key without a second upload POST', async () => {
    const api = backend(), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => { const response = await base(path, init); if (path.startsWith(`${prefix}/assets?`)) throw new Error('lost'); return response })
    await opened(api.transport); await upload(api.transport)
    await screen.findByRole('button', { name: '核对原上传' })
    fireEvent.click(screen.getByRole('button', { name: '核对原上传' }))
    await waitFor(() => { expect(screen.queryByRole('button', { name: '核对原上传' })).toBeNull() })
    expect(api.transport.mock.calls.filter(call => call[0].startsWith(`${prefix}/assets?`))).toHaveLength(1)
  })
  it('remounts an accepted original operation without another submit', async () => {
    const api = backend(); const first = await opened(api.transport)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
    fireEvent.click(screen.getByRole('button', { name: '确认生成' })); await screen.findByText('等待处理')
    first.unmount(); await opened(api.transport)
    expect(await screen.findByText('等待处理')).toBeTruthy()
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(1)
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  })
  it('keeps an unknown delisted-model operation discoverable in both workspaces and classifies only its recovered task', async () => {
    const video: MediaV2Model = { ...source, id: 'video-model', kind: 'video', display_name: 'Video A' }
    const request = (id: string, model: string): MediaV2Request => ({ client_operation_id: id, model,
      model_version: 'v1', intent: 'text', parameters: {}, assets: {} })
    const orphan: MediaV2Record = { version: 1, owner: 'nonsecret-account', request: request('old-orphan', 'retired-model'),
      state: 'unknown', updated_at: Date.now() / 1000 }
    const knownImage: MediaV2Record = { ...orphan, request: request('known-image', video.id), state: 'accepted',
      task: { id: 'image-task', model: video.id, kind: 'image', status: 'pending', is_final: false, artifacts: [] } }
    const knownVideo: MediaV2Record = { ...orphan, request: request('known-video', source.id), state: 'accepted',
      task: { id: 'video-task', model: source.id, kind: 'video', status: 'pending', is_final: false, artifacts: [] } }
    const recovered: MediaV2Record = { ...orphan, state: 'accepted', task: { id: 'original-video', model: orphan.request.model,
      kind: 'video', status: 'succeeded', is_final: true,
      artifacts: [{ key: 'original-clip', type: 'video', mime_type: 'video/mp4', order: 0, filename: 'original.mp4' }] } }
    const api = backend([source, video], [orphan, knownImage, knownVideo]), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => {
      if (path === `${prefix}/operations/old-orphan`) { api.records()[0] = recovered; return envelope(recovered) }
      return await base(path, init)
    })
    const view = await opened(api.transport)
    expect(screen.getByText('操作编号: old-orphan')).toBeTruthy()
    expect(screen.getByText('操作编号: known-image')).toBeTruthy()
    expect(screen.queryByText('操作编号: known-video')).toBeNull()
    view.rerender(<MediaV2Composer kind="video" accountKey="account-a" transport={api.transport} onExit={() => undefined} />)
    await screen.findByText('操作编号: known-video')
    expect(screen.getByText('操作编号: old-orphan')).toBeTruthy()
    expect(screen.queryByText('操作编号: known-image')).toBeNull()
    view.rerender(<MediaV2Composer kind="image" accountKey="account-a" transport={api.transport} onExit={() => undefined} />)
    await screen.findByText('操作编号: known-image')
    const original = screen.getByText('操作编号: old-orphan').closest('article')!
    expect(within(original).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(within(original).getByRole('button', { name: '更新原任务' }))
    await waitFor(() => { expect(screen.queryByText('操作编号: old-orphan')).toBeNull() })
    view.rerender(<MediaV2Composer kind="video" accountKey="account-a" transport={api.transport} onExit={() => undefined} />)
    await screen.findByText('original.mp4')
    expect(screen.getByText('操作编号: old-orphan')).toBeTruthy()
    expect(screen.getByText('操作编号: known-video')).toBeTruthy()
    expect(screen.queryByText('操作编号: known-image')).toBeNull()
    expect(calls(api.transport, `${prefix}/operations/old-orphan`)).toBe(1)
    expect(api.transport.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(0)
  })
  it('automatically reads a retained operation using the advertised interval and shows all completed outputs without POST', async () => {
    vi.useFakeTimers()
    const request: MediaV2Request = { client_operation_id: 'retained-operation', model: source.id, model_version: source.model_version, intent: 'text', parameters: {}, assets: {} }
    const initial: MediaV2Record = { ...quoted(request), state: 'accepted', task: { id: 'retained-task', model: source.id, kind: 'image', status: 'pending', is_final: false, artifacts: [] } }
    const api = backend([source], [initial]), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => {
      if (path === `${prefix}/models`) return envelope({ models: [source], credits_per_yuan: 1000, poll_after_ms: 1000 })
      if (path === `${prefix}/operations/retained-operation`) return envelope({ ...initial, task: { ...initial.task!, status: 'succeeded', is_final: true,
        artifacts: [{ key: 'done', type: 'image', mime_type: 'image/png', order: 0, filename: 'arrived.png' }] } })
      return await base(path, init)
    })
    await act(async () => { render(<MediaV2Composer kind="image" accountKey="account-a" transport={api.transport} onExit={() => undefined} />) })
    expect(screen.getByText('等待处理')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(screen.getByRole('img', { name: 'arrived.png' })).toBeTruthy()
    expect(calls(api.transport, `${prefix}/operations/retained-operation`)).toBe(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(calls(api.transport, `${prefix}/operations/retained-operation`)).toBe(1)
    expect(api.transport.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(0)
  })
  it.each(['unmount', 'account'] as const)('stops automatic original-operation reads after %s', async (exit) => {
    vi.useFakeTimers()
    const request: MediaV2Request = { client_operation_id: 'retained-operation', model: source.id, model_version: source.model_version, intent: 'text', parameters: {}, assets: {} }
    const initial: MediaV2Record = { ...quoted(request), state: 'accepted', task: { id: 'retained-task', model: source.id, kind: 'image', status: 'pending', is_final: false, artifacts: [] } }
    const api = backend([source], [initial]), base = api.transport.getMockImplementation()!
    api.transport.mockImplementation(async (path, init) => path === `${prefix}/models`
      ? envelope({ models: [source], credits_per_yuan: 1000, poll_after_ms: 1000 }) : await base(path, init))
    let view: ReturnType<typeof render> | undefined
    await act(async () => { view = render(<MediaV2Composer kind="image" accountKey="account-a" transport={api.transport} onExit={() => undefined} />) })
    expect(screen.getByText('等待处理')).toBeTruthy()
    await act(async () => {
      if (exit === 'unmount') view?.unmount()
      else view?.rerender(<MediaV2Composer kind="image" accountKey={null} transport={api.transport} onExit={() => undefined} />)
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
    expect(calls(api.transport, `${prefix}/operations/retained-operation`)).toBe(0)
  })
  it('does not invent a polling interval when the capability is absent', async () => {
    vi.useFakeTimers()
    const request: MediaV2Request = { client_operation_id: 'retained-operation', model: source.id, model_version: source.model_version, intent: 'text', parameters: {}, assets: {} }
    const initial: MediaV2Record = { ...quoted(request), state: 'accepted', task: { id: 'retained-task', model: source.id, kind: 'image', status: 'pending', is_final: false, artifacts: [] } }
    const api = backend([source], [initial])
    await act(async () => { render(<MediaV2Composer kind="image" accountKey="account-a" transport={api.transport} onExit={() => undefined} />) })
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(calls(api.transport, `${prefix}/operations/retained-operation`)).toBe(0)
    expect(screen.getByRole('button', { name: '更新原任务' })).toBeTruthy()
  })
  it('shows every artifact, keeps GIF animated and SVG download-only, and saves all original keys', async () => {
    const request: MediaV2Request = { client_operation_id: 'original', model: source.id, model_version: source.model_version, intent: 'text', parameters: {}, assets: {} }
    const record: MediaV2Record = { ...quoted(request), state: 'accepted', task: { id: 'task-original', model: source.id, kind: 'image', status: 'succeeded', is_final: true, artifacts: [
      { key: 'vector', type: 'file', mime_type: 'image/svg+xml', order: 2, filename: 'vector.svg' },
      { key: 'layer', type: 'image', mime_type: 'image/png', order: 1, filename: 'layer.png' },
      { key: 'animation', type: 'image', mime_type: 'image/gif', order: 0, filename: 'animation.gif' },
    ] } }
    const api = backend([source], [record]); const view = await opened(api.transport)
    const results = screen.getByLabelText('全部产物')
    expect(within(results).getAllByRole('link', { name: '下载原文件' })).toHaveLength(3)
    expect(within(results).getAllByRole('img')).toHaveLength(2)
    expect(within(results).getAllByRole('img')[0]?.getAttribute('src')).toBe(`${prefix}/tasks/task-original/artifacts/animation/content`)
    expect(view.container.querySelector('svg')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '保存全部产物' }))
    await screen.findByText('/artifacts/vector')
    expect(calls(api.transport, `${prefix}/save`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
})

describe('media-v2 conditional field validation', () => {
  it('rejects option conditions and expired or wrong-model assets without dropping them', () => {
    const model: MediaV2Model = { ...source, parameters_schema: { properties: { quality: { type: 'string', enum: ['1080p'], 'x-ycapi-contract': { options: [{ value: '1080p', available_when: { mode: ['std'] } }] } } } } }
    const selected = [{ clientId: 'original-asset', model: 'another', field: 'images', name: 'one.png', state: 'ready' as const, role: 'generation' as const, asset: asset('original-asset', 'another') }]
    expect(mediaV2FormIssues(model, 'reference', { quality: '1080p', mode: 'pro' }, selected, Date.now() / 1000)).toContainEqual({ field: 'quality', reason: 'unavailable' })
    expect(mediaV2FormIssues(model, 'reference', {}, selected, Date.now() / 1000)).toContainEqual({ field: 'images', reason: 'binding' })
    expect(selected).toHaveLength(1)
  })
})

describe('media-v2 native reference intent', () => {
  const model: MediaV2Model = { ...source, id: 'native-reference-mode', kind: 'video', parameters_schema: { properties: {
    prompt: { type: 'string' },
    mode: { type: 'string', enum: ['text-to-video', 'reference', 'multi-reference'], default: 'reference',
      'x-ycapi-contract': { label: { zh: '生成模式' } } },
    images: { type: 'array', 'x-ycapi-contract': { label: { zh: '参考图' } } },
  } } }

  it.each(['reference', 'multi-reference'])('blocks text intent with native %s and no generation materials while retaining writing-only files', async (mode) => {
    const api = backend([model]); await opened(api.transport, 'video')
    fireEvent.change(screen.getByLabelText('生成模式'), { target: { value: mode } })
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'text')
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await upload(api.transport)
    fireEvent.change(screen.getByLabelText('one.png: 使用方式'), { target: { value: 'writing' } })
    expect(screen.getByText('one.png')).toBeTruthy()
    expect(screen.getByLabelText('one.png: 使用方式')).toHaveProperty('value', 'writing')
    expect(screen.getByLabelText('生成模式')).toHaveProperty('value', mode)
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })

  it('quotes explicit text-to-video without manufacturing references', async () => {
    const api = backend([model]); await opened(api.transport, 'video')
    fireEvent.change(screen.getByLabelText('生成模式'), { target: { value: 'text-to-video' } })
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByText('本次费用: 250 积分')
    expect(api.records()[0]?.request).toMatchObject({ intent: 'text', parameters: { mode: 'text-to-video' }, assets: {} })
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })

  it('quotes reference intent with its complete selected material bindings', async () => {
    const api = backend([model]); await opened(api.transport, 'video')
    fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
    await upload(api.transport, ['one.png', 'two.png'])
    expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByText('本次费用: 250 积分')
    expect(screen.getByText('one.png')).toBeTruthy(); expect(screen.getByText('two.png')).toBeTruthy()
    const request = api.records()[0]?.request
    expect(request).toMatchObject({ intent: 'reference', parameters: { mode: 'reference' } })
    const uploaded = api.transport.mock.calls.filter(call => call[0].startsWith(`${prefix}/assets?`))
    expect(request?.assets.images).toEqual(uploaded.map(call => `ma2_${new URL(call[0], 'http://localhost').searchParams.get('client_asset_id') ?? ''}`))
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
})

it('keeps native number and boolean choices typed and supports standard array item enums', async () => {
  const model: MediaV2Model = { ...source, asset_fields: [], parameters_schema: { properties: {
    fps: { type: 'integer', enum: [24, 30], default: 24 },
    sound: { type: 'boolean', enum: [false, true], default: false },
    layers: { type: 'array', items: { type: 'string', enum: ['foreground', 'background'] } },
  } } }
  const api = backend([model]); await opened(api.transport)
  fireEvent.change(screen.getByLabelText('fps'), { target: { value: '30' } })
  fireEvent.change(screen.getByLabelText('sound'), { target: { value: 'true' } })
  fireEvent.click(screen.getByLabelText('foreground'))
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.parameters).toEqual({ fps: 30, sound: true, layers: ['foreground'] })
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('retains complete nested native JSON, blocks malformed editing and restores valid values without coercion', async () => {
  const model: MediaV2Model = { ...source, asset_fields: [], parameters_schema: { properties: {
    timeline: { type: 'array', items: { type: 'object', required: ['time', 'visible'], additionalProperties: false, properties: {
      time: { type: 'number', minimum: 0 }, visible: { type: 'boolean' }, note: { type: 'null' },
    } } },
  } } }
  const api = backend([model]); const view = await opened(api.transport)
  fireEvent.change(screen.getByLabelText('timeline'), { target: { value: '[{"time":0,"visible":true,"note":null}]' } })
  fireEvent.change(screen.getByLabelText('timeline'), { target: { value: '[{' } })
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(screen.getByText('请输入有效的 JSON，原参数保留且不会提交')).toBeTruthy()
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  fireEvent.change(screen.getByLabelText('timeline'), { target: { value: '[{"time":1.5,"visible":false,"note":null}]' } })
  view.unmount(); await opened(api.transport)
  expect(screen.getByLabelText('timeline')).toHaveProperty('value', JSON.stringify([{ time: 1.5, visible: false, note: null }], null, 2))
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.parameters.timeline).toEqual([{ time: 1.5, visible: false, note: null }])
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('blocks an invalid nested member before any quote and retains its complete draft for correction', async () => {
  const model: MediaV2Model = { ...source, asset_fields: [], parameters_schema: { properties: {
    motion: { type: 'object', additionalProperties: false, required: ['strength'], properties: { strength: { type: 'number', minimum: 0, maximum: 1 } } },
  } } }
  const api = backend([model]); await opened(api.transport)
  fireEvent.change(screen.getByLabelText('motion'), { target: { value: '{"strength":2}' } })
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(screen.getByLabelText('motion')).toHaveProperty('value', '{"strength":2}')
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  fireEvent.change(screen.getByLabelText('motion'), { target: { value: '{"strength":0.8}' } })
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
})

it('preserves explicit asset order across movement and restoration in the quoted request', async () => {
  const api = backend(); const view = await opened(api.transport); await upload(api.transport, ['first.png', 'last.png'])
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
  fireEvent.click(screen.getByRole('button', { name: '上移: last.png' }))
  const before = JSON.parse(sessionStorage.getItem('dsh:media-v2:draft-v1:image:account-a')!) as { assets: { name: string; asset: MediaV2Asset }[] }
  expect(before.assets.map(item => item.name)).toEqual(['last.png', 'first.png'])
  view.unmount(); await opened(api.transport)
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.assets.images).toEqual(before.assets.map(item => item.asset.asset_id))
  expect(api.transport.mock.calls.filter(call => call[0].startsWith(`${prefix}/assets?`))).toHaveLength(2)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('admits audio alongside images and videos, restores its original task and renders its original audio artifact', async () => {
  const audio: MediaV2Model = { ...source, id: 'native-audio', kind: 'audio', display_name: '原生音频', asset_fields: [], parameters_schema: { properties: { prompt: { type: 'string' } } } }
  const request: MediaV2Request = { client_operation_id: 'original-audio', model: audio.id, model_version: audio.model_version, intent: 'text', parameters: { prompt: '环境声' }, assets: {} }
  const original: MediaV2Record = { ...quoted(request), state: 'accepted', task: { id: 'original-audio-task', model: audio.id, kind: 'audio', status: 'succeeded', is_final: true,
    artifacts: [{ key: 'original-sound', type: 'audio', mime_type: 'audio/mpeg', order: 0, filename: '环境声.mp3' }] } }
  const api = backend([source, audio], [original])
  render(<MediaV2Composer kind="audio" accountKey="account-a" transport={api.transport} onExit={() => undefined} />)
  await screen.findByRole('combobox', { name: '模型' })
  expect(screen.getByRole('combobox', { name: '模型' }).textContent).toContain('原生音频')
  const link = await screen.findByRole('link', { name: '下载原文件' })
  expect(link.getAttribute('href')).toContain('/tasks/original-audio-task/artifacts/original-sound/content?download=1')
  expect(document.querySelector('audio')?.getAttribute('src')).toContain('/tasks/original-audio-task/artifacts/original-sound/content')
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/original-audio`)).toBe(1) })
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('preserves unknown model conditions and visibly blocks quote instead of dropping the rule', async () => {
  const model: MediaV2Model = { ...source, asset_fields: [], conditions: [{ unsupported_rule: { parameter: 'count' } }] }
  const api = backend([model]); await opened(api.transport)
  expect(screen.getByText('当前客户端尚不支持这项参数规则，已停止报价，请更新后再使用')).toBeTruthy()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

const policyModel: MediaV2Model = { ...source, id: 'conditional-material-video', display_name: '素材组合视频', kind: 'video',
  parameters_schema: { properties: {
    prompt: { type: 'string', 'x-ycapi-contract': { label: { zh: '描述' } } },
    mode: { type: 'string', enum: ['reference', 'first-frame'], 'x-ycapi-contract': { label: { zh: '素材模式' } } },
    images: { type: 'array', 'x-ycapi-contract': { label: { zh: '参考图' } } },
    videos: { type: 'array' }, audios: { type: 'array' },
  } },
  asset_fields: [{ ...source.asset_fields[0]!, max_items: 4, constraints: {} },
    { name: 'videos', media_kind: 'video', native_shape: 'multiple', min_items: 0, max_items: 2, mime_types: ['video/mp4'], constraints: {} },
    { name: 'audios', media_kind: 'audio', native_shape: 'multiple', min_items: 0, max_items: 2, mime_types: ['audio/mpeg'], constraints: {} }],
  intents: [{ id: 'reference', label: '参考生成', requires_assets: true }],
  conditions: { schema_version: 1, rules: [{ id: 'single-image-reference', when: { mode: ['reference'] }, asset_field: 'images',
    disallowed_counts: [1], message: 'Source image count requires an explicit choice' }] },
}
function policyAsset(field: 'images' | 'videos' | 'audios', id: string, role: 'generation' | 'writing' = 'generation') {
  return { clientId: id, model: policyModel.id, field, name: `${id}.media`, role, state: 'ready', asset: {
    ...asset(id, policyModel.id), media_kind: field === 'images' ? 'image' : field === 'videos' ? 'video' : 'audio',
    mime_type: field === 'images' ? 'image/png' : field === 'videos' ? 'video/mp4' : 'audio/mpeg',
  } }
}
function policyDraft(assets: readonly ReturnType<typeof policyAsset>[]) {
  sessionStorage.setItem('dsh:media-v2:draft-v1:video:account-a', JSON.stringify({ modelId: policyModel.id, intent: 'reference',
    parameters: { prompt: 'Keep my original draft and roles', mode: 'reference' }, currentId: null, assets }))
}

it('explains a material condition without discarding files and accepts an explicitly chosen frame mode', async () => {
  policyDraft([policyAsset('images', 'one')])
  const api = backend([policyModel]); await opened(api.transport, 'video')
  expect(screen.getByText('当前素材组合不符合所选模式的要求，请调整素材或模式；原素材已保留')).toBeTruthy()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(screen.getByText('one.media')).toBeTruthy()
  expect(screen.getByLabelText('描述')).toHaveProperty('value', 'Keep my original draft and roles')
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  fireEvent.change(screen.getByLabelText('素材模式'), { target: { value: 'first-frame' } })
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.parameters).toEqual({ prompt: 'Keep my original draft and roles', mode: 'first-frame' })
  expect(api.records()[0]?.request.assets).toEqual({ images: ['ma2_one'] })
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('counts only generation-role images and quotes their original order after an explicit role change', async () => {
  policyDraft([policyAsset('images', 'one'), policyAsset('images', 'two', 'writing')])
  const api = backend([policyModel]); await opened(api.transport, 'video')
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('combobox', { name: 'two.media: 使用方式' })).toHaveProperty('value', 'writing')
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  fireEvent.change(screen.getByRole('combobox', { name: 'two.media: 使用方式' }), { target: { value: 'generation' } })
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.assets).toEqual({ images: ['ma2_one', 'ma2_two'] })
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('rejects audio without generation visual media and preserves both materials until the user changes the role', async () => {
  const model: MediaV2Model = { ...policyModel, conditions: { schema_version: 1, rules: [{ id: 'visual-companion',
    when: { mode: ['reference'] }, asset_field: 'audios', requires_any_assets: ['images', 'videos'], message: 'Audio requires visual media' }] } }
  policyDraft([policyAsset('audios', 'sound'), policyAsset('images', 'visual', 'writing')])
  const api = backend([model]); await opened(api.transport, 'video')
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(screen.getByText('sound.media')).toBeTruthy(); expect(screen.getByText('visual.media')).toBeTruthy()
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  fireEvent.change(screen.getByRole('combobox', { name: 'visual.media: 使用方式' }), { target: { value: 'generation' } })
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.assets).toEqual({ audios: ['ma2_sound'], images: ['ma2_visual'] })
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('permits audio with the remaining video role when images are disabled in the configured model', async () => {
  const model: MediaV2Model = { ...policyModel, asset_fields: policyModel.asset_fields.filter(field => field.name !== 'images'),
    conditions: { schema_version: 1, rules: [{ id: 'visual-companion', when: { mode: ['reference'] },
      asset_field: 'audios', requires_any_assets: ['images', 'videos'], message: 'Audio requires visual media' }] } }
  policyDraft([policyAsset('audios', 'sound'), policyAsset('videos', 'visual')])
  const api = backend([model]); await opened(api.transport, 'video')
  expect(screen.queryByLabelText('添加素材: 参考图')).toBeNull()
  expect(screen.getByText('sound.media')).toBeTruthy(); expect(screen.getByText('visual.media')).toBeTruthy()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.assets).toEqual({ audios: ['ma2_sound'], videos: ['ma2_visual'] })
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('shows a hidden primary zero-count rule and preserves the draft instead of silently disabling quote', async () => {
  const model: MediaV2Model = { ...policyModel, conditions: { schema_version: 1, rules: [{ id: 'hidden-source-needed',
    when: { mode: ['reference'] }, asset_field: 'hidden_primary', disallowed_counts: [0], message: 'Unavailable primary source' }] } }
  policyDraft([policyAsset('images', 'original')])
  const api = backend([model]); await opened(api.transport, 'video')
  expect(screen.getByText('当前素材组合不符合所选模式的要求，请调整素材或模式；原素材已保留')).toBeTruthy()
  expect(screen.getByText('original.media')).toBeTruthy()
  expect(screen.getByLabelText('描述')).toHaveProperty('value', 'Keep my original draft and roles')
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(screen.queryByLabelText('添加素材: hidden primary')).toBeNull()
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('keeps original accepted UUID recovery available when the new catalog has unsupported material conditions', async () => {
  const request: MediaV2Request = { client_operation_id: '10000000-0000-4000-8000-000000000099', model: policyModel.id,
    model_version: 'old-version', intent: 'reference', parameters: { mode: 'reference', count: 2 }, assets: { videos: ['old-one', 'old-two'] } }
  const record: MediaV2Record = { ...quoted(request), state: 'accepted', task: { id: 'original-task', model: policyModel.id,
    kind: 'video', status: 'pending', is_final: false, artifacts: [] } }
  const api = backend([{ ...policyModel, conditions: { schema_version: 999, rules: [] } }], [record]); await opened(api.transport, 'video')
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${request.client_operation_id}`)).toBe(1) })
  expect(api.records()).toEqual([record])
  expect(api.records()[0]?.request).toEqual(request)
  expect(screen.getByText(`操作编号: ${request.client_operation_id}`)).toBeTruthy()
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('checks the declared upload byte cap before creating an upload identity or making a POST', async () => {
  const limited: MediaV2Model = { ...source, asset_fields: [{ ...source.asset_fields[0]!, constraints: { max_bytes: 2 } }] }
  const api = backend([limited]); await opened(api.transport)
  fireEvent.change(screen.getByLabelText('添加素材: 参考图'), { target: { files: [new File(['png'], 'too-large.png', { type: 'image/png' })] } })
  await screen.findByRole('alert')
  expect(api.transport.mock.calls.filter(call => call[0].startsWith(`${prefix}/assets?`))).toHaveLength(0)
  expect(screen.queryByText('too-large.png')).toBeNull()
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
})

it('uses the shared video and audio duration budget before quote without discarding either reference', async () => {
  const model: MediaV2Model = { ...source, id: 'native-reference-video', kind: 'video', parameters_schema: { properties: {
    videos: { type: 'array' }, audios: { type: 'array' },
  } }, intents: [{ id: 'reference', label: '多模态参考', requires_assets: true }], asset_fields: [
    { name: 'videos', media_kind: 'video', native_shape: 'multiple', min_items: 0, max_items: 10, mime_types: ['video/mp4'], constraints: { combined_duration_budget: true, max_total_duration_sec: 30 } },
    { name: 'audios', media_kind: 'audio', native_shape: 'multiple', min_items: 0, max_items: 10, mime_types: ['audio/mpeg'], constraints: { combined_duration_budget: true, max_total_duration_sec: 30 } },
  ] }
  const video = { ...asset('video', model.id), media_kind: 'video', mime_type: 'video/mp4', duration_seconds: 20, width: 1280, height: 720, fps: 30 }
  const audio = { ...asset('audio', model.id), media_kind: 'audio', mime_type: 'audio/mpeg', duration_seconds: 20 }
  sessionStorage.setItem('dsh:media-v2:draft-v1:video:account-a', JSON.stringify({ modelId: model.id, intent: 'reference', parameters: {}, currentId: null,
    assets: [{ clientId: 'video', model: model.id, field: 'videos', name: 'video.mp4', role: 'generation', state: 'ready', asset: video },
      { clientId: 'audio', model: model.id, field: 'audios', name: 'audio.mp3', role: 'generation', state: 'ready', asset: audio }] }))
  const api = backend([model]); await opened(api.transport, 'video')
  expect(screen.getByText('video.mp4')).toBeTruthy(); expect(screen.getByText('audio.mp3')).toBeTruthy()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  fireEvent.change(screen.getByLabelText('audio.mp3: 使用方式'), { target: { value: 'writing' } })
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.assets).toEqual({ videos: ['ma2_video'] })
  expect(screen.getByText('audio.mp3')).toBeTruthy()
})

it.each([
  ['frame rate', { fps: 60 }, { min_fps: 24, max_fps: 59.94 }],
  ['mode minimum', { duration_seconds: 3.9 }, { min_duration_sec: 1.8, min_duration_sec_by_mode: { edit: 4 } }],
  ['mode maximum', { duration_seconds: 4 }, { max_clip_duration_sec_by_mode: { edit: 3 } }],
  ['pixel count', { width: 640, height: 480 }, { min_pixels: 409600 }],
  ['aspect ratio', { width: 1920, height: 300 }, { aspect_max: 2.5 }],
  ['reference plus output', { duration_seconds: 21 }, { max_ref_plus_output_sec: 30 }],
] as const)('blocks a server-observed %s violation before quote while keeping the original file', async (_case, metadata, constraints) => {
  const model: MediaV2Model = { ...source, id: 'native-metadata', kind: 'video', parameters_schema: { properties: { videos: { type: 'array' }, mode: { type: 'string', default: 'edit' }, duration: { type: 'string', default: '10' } } },
    intents: [{ id: 'transform', label: '视频处理', requires_assets: true }], asset_fields: [{ name: 'videos', media_kind: 'video', native_shape: 'single', min_items: 1, max_items: 1, mime_types: ['video/mp4'], constraints }] }
  const original = { ...asset('metadata', model.id), media_kind: 'video', mime_type: 'video/mp4', width: 1280, height: 720, fps: 30, duration_seconds: 5, ...metadata }
  sessionStorage.setItem('dsh:media-v2:draft-v1:video:account-a', JSON.stringify({ modelId: model.id, intent: 'transform', parameters: {}, currentId: null,
    assets: [{ clientId: 'metadata', model: model.id, field: 'videos', name: 'original.mp4', role: 'generation', state: 'ready', asset: original }] }))
  const api = backend([model]); await opened(api.transport, 'video')
  expect(screen.getByText('original.mp4')).toBeTruthy()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('checks combined count and visual dependencies for audio references across named material fields', () => {
  const model: MediaV2Model = { ...source, id: 'native-combined', kind: 'video', parameters_schema: { properties: {
    images: { type: 'array' }, audios: { type: 'array' }, keep_original_audio: { type: 'boolean', 'x-ycapi-contract': { requires_media: ['videos'] } },
  } }, asset_fields: [
    { ...source.asset_fields[0]!, constraints: { max_combined_items: 2 } },
    { name: 'audios', media_kind: 'audio', native_shape: 'multiple', min_items: 0, max_items: 4, mime_types: ['audio/mpeg'], constraints: { requires_visual_reference: true } },
  ], intents: [{ id: 'reference', label: '多模态参考', requires_assets: true }] }
  const audio = { clientId: 'sound', model: model.id, field: 'audios', name: 'sound.mp3', role: 'generation' as const, state: 'ready' as const,
    asset: { ...asset('sound', model.id), media_kind: 'audio' as const, mime_type: 'audio/mpeg', duration_seconds: 5 } }
  expect(mediaV2FormIssues(model, 'reference', { keep_original_audio: true }, [audio], Date.now() / 1000)).toContainEqual({ field: 'audios', reason: 'required' })
  expect(mediaV2FormIssues(model, 'reference', { keep_original_audio: true }, [audio], Date.now() / 1000)).toContainEqual({ field: 'keep_original_audio', reason: 'required' })
  const images = ['one', 'two'].map(id => ({ clientId: id, model: model.id, field: 'images', name: `${id}.png`, role: 'generation' as const, state: 'ready' as const, asset: asset(id, model.id) }))
  const issues = mediaV2FormIssues(model, 'reference', { keep_original_audio: false }, [audio, ...images], Date.now() / 1000)
  expect(issues).toContainEqual({ field: 'images', reason: 'limit' })
  expect(issues).not.toContainEqual({ field: 'keep_original_audio', reason: 'required' })
})


it('uses the retained actual Go image catalog for reference editing without a text fallback', async () => {
  const captured: unknown = JSON.parse(readFileSync('packages/host/credits-index/tests/fixtures/media-v2-native-go-catalog.json', 'utf8'))
  const models = parseMediaV2Catalog(mediaV2Data(captured)).models
  const api = backend(models); await opened(api.transport)
  fireEvent.change(screen.getByLabelText('生成模式'), { target: { value: 'image-edit' } })
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
  fireEvent.change(screen.getByLabelText('添加素材: 参考图片'), { target: { files: [new File(['png'], 'source.png', { type: 'image/png' })] } })
  await waitFor(() => { expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false) })
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.model).toBe('ycapi-gpt-image-2.6-flare')
  expect(api.records()[0]?.request.intent).toBe('reference')
  expect(api.records()[0]?.request.parameters.mode).toBe('image-edit')
  expect(api.records()[0]?.request.assets.images).toHaveLength(1)
  expect(api.transport.mock.calls.find(call => call[0].startsWith(`${prefix}/assets?`))?.[0]).toContain('&field=images')
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})


it('applies shared declared budgets even when an unused marked media field is unavailable in the selected mode', async () => {
  const model: MediaV2Model = { ...source, id: 'shared-budget-model', kind: 'video', parameters_schema: { properties: {
    mode: { type: 'string', default: 'reference' }, videos: { type: 'array' }, audios: { type: 'array' },
  } }, intents: [{ id: 'reference', label: '多模态参考', requires_assets: true }], asset_fields: [
    { name: 'videos', media_kind: 'video', native_shape: 'multiple', min_items: 0, max_items: 10, mime_types: ['video/mp4'], constraints: { combined_duration_budget: true, max_total_duration_sec: 30 } },
    { name: 'audios', media_kind: 'audio', native_shape: 'multiple', min_items: 0, max_items: 10, mime_types: ['audio/mpeg'], constraints: {
      combined_duration_budget: true, max_total_duration_sec: 10, max_combined_items: 0, available_when: { mode: ['audio-only'] },
    } },
  ] }
  const original = { ...asset('shared-budget-video', model.id), media_kind: 'video', mime_type: 'video/mp4', duration_seconds: 20 }
  sessionStorage.setItem('dsh:media-v2:draft-v1:video:account-a', JSON.stringify({ modelId: model.id, intent: 'reference', parameters: {}, currentId: null,
    assets: [{ clientId: 'shared-budget-video', model: model.id, field: 'videos', name: 'original.mp4', role: 'generation', state: 'ready', asset: original }] }))
  const api = backend([model]); await opened(api.transport, 'video')
  expect(screen.getByText('original.mp4')).toBeTruthy()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(mediaV2FormIssues(model, 'reference', { mode: 'reference' }, [{ clientId: 'shared-budget-video', model: model.id, field: 'videos', name: 'original.mp4',
    role: 'generation', state: 'ready', asset: { ...original, media_kind: 'video' } }], Date.now() / 1000)).toContainEqual({ field: 'videos', reason: 'limit' })
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('blocks reviewed native parameter violations before quote and preserves accepted text and uploaded references', async () => {
  const candidate: MediaV2Model = { ...source, parameter_conditions: { schema_version: 2, rules: [
    { id: 'reviewed-version', parameter: 'version', when: { bot_type: ['NIJI_JOURNEY'] },
      disallowed_values: ['8.2'], message: 'Explicit reviewed version' },
    { id: 'reviewed-extra', parameter: 'extra', text_flags: { profile: 'reviewed-native-flags-v1',
      allowed_names: ['fast', 'turbo'], forbidden_names: ['repeat'], reserved_aliases: { v: 'version' }, require_double_dash: true },
    message: 'Use declared controls' },
  ] }, parameters_schema: { properties: { ...sourceProperties(),
    bot_type: { type: 'string', enum: ['NIJI_JOURNEY', 'MID_JOURNEY'], default: 'NIJI_JOURNEY',
      'x-ycapi-contract': { label: { zh: '引擎' } } },
    version: { type: 'string', enum: ['8.2', '7'], default: '8.2', 'x-ycapi-contract': { label: { zh: '版本' } } },
    extra: { type: 'string', 'x-ycapi-contract': { label: { zh: '高级参数' } } },
  } } }
  const api = backend([candidate]); await opened(api.transport); await upload(api.transport)
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
  expect(screen.getByText('当前参数组合不受支持，请使用已声明的选项并调整参数；原文和素材已保留')).toBeDefined()
  expect(screen.getByLabelText('版本')).toHaveProperty('value', '8.2')
  expect(screen.getByRole('option', { name: '8.2' })).toHaveProperty('disabled', true)
  fireEvent.change(screen.getByLabelText('引擎'), { target: { value: 'MID_JOURNEY' } })
  expect(screen.getByRole('option', { name: '8.2' })).toHaveProperty('disabled', false)
  fireEvent.change(screen.getByLabelText('引擎'), { target: { value: 'NIJI_JOURNEY' } })
  expect(screen.getByLabelText('版本')).toHaveProperty('value', '8.2')
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  fireEvent.change(screen.getByLabelText('版本'), { target: { value: '7' } })
  fireEvent.change(screen.getByLabelText('高级参数'), { target: { value: '--repeat 2' } })
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  const acceptedText = '  --fast --turbo  '
  fireEvent.change(screen.getByLabelText('高级参数'), { target: { value: acceptedText } })
  expect(screen.getByText('one.png')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request.parameters.extra).toBe(acceptedText)
  expect(api.records()[0]?.request.assets.images).toHaveLength(1)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(1)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('keeps original accepted operation recovery available when new parameter rules are unsupported', async () => {
  const candidate: MediaV2Model = { ...source, parameter_conditions: { schema_version: 999, rules: [] } }
  const originalId = '02d6a836-08a6-4db8-8e08-1e562c50ee3c'
  const request: MediaV2Request = { client_operation_id: originalId, model: candidate.id, model_version: 'original-version',
    intent: 'reference', parameters: { prompt: 'Original body', count: 2 }, assets: { images: ['original-image'] } }
  const original: MediaV2Record = { version: 1, owner: 'original-owner', state: 'accepted', updated_at: 2, request,
    task: { id: 'original-task', model: candidate.id, kind: 'image', status: 'running', is_final: false, artifacts: [] } }
  const api = backend([candidate], [original]), before = JSON.stringify(original)
  await opened(api.transport)
  expect(screen.getByText('当前客户端尚不支持这项参数规则，已停止报价，请更新后再使用')).toBeDefined()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${originalId}`)).toBe(1) })
  expect(JSON.stringify(api.records()[0])).toBe(before)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('uses one native batch operation, displays the server aggregate and withholds success/save until every main output matches', async () => {
  const quantity = { schema_version: 1, parameter: 'count', minimum: 1, maximum: 3, default: 1,
    semantics: 'native_operation_main_outputs', meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: 'a'.repeat(64), modes: ['approved'] }
  const candidate: MediaV2Model = { ...source, id: 'neutral-native-batch', kind: 'video', quantity,
    parameters_schema: { properties: { ...sourceProperties(),
      count: { type: 'integer', minimum: 1, maximum: 3, default: 1, 'x-ycapi-contract': { label: { zh: '数量' } } },
      mode: { type: 'string', enum: ['approved'], default: 'approved' },
    } } }
  const base = backend([candidate]), batch = { schema_version: 1, requested_output_count: 3, expected_main_output_count: 3,
    output_duration_seconds: 5, total_output_seconds: 15, meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: 'a'.repeat(64) }
  let original: MediaV2Record | undefined
  const readOriginal = (): MediaV2Record | undefined => original
  const artifacts = [
    ...Array.from({ length: 3 }, (_value, index) => ({ key: `main-${String(index + 1)}`, type: 'video' as const,
      mime_type: 'video/mp4', order: index, role: 'main', output_id: `main-${String(index + 1)}`, output_index: index })),
    { key: 'preview', type: 'image' as const, mime_type: 'image/png', order: 3, role: 'preview', output_id: 'main-2', output_index: 1 },
    { key: 'auxiliary', type: 'file' as const, mime_type: 'application/json', order: 4, role: 'auxiliary', output_id: 'main-3', output_index: 2 },
    { key: 'duplicate', type: 'video' as const, mime_type: 'video/mp4', order: 5, role: 'duplicate', output_id: 'main-1', output_index: 0 },
  ]
  const transport = vi.fn<MediaV2Transport>(async (path, init) => {
    if (path === `${prefix}/models`) return envelope({ models: [candidate], credits_per_yuan: 1000, capabilities: { native_video_batch_v1: true } })
    if (path === `${prefix}/quotes`) {
      const request = readBody(init) as MediaV2Request, value = quoted(request)
      if (value.quote === undefined) throw new Error('Expected original quote')
      original = { ...value, quote: { ...value.quote, retail_cny: '0.75', credits: 750, batch } }
      return envelope(original)
    }
    if (path === `${prefix}/tasks`) {
      if (original === undefined) throw new Error('Expected quoted original operation')
      expect(readBody(init)).toEqual({ client_operation_id: original.request.client_operation_id })
      original = { ...original, state: 'accepted', task: { id: 'original-batch', model: candidate.id, kind: 'video',
        status: 'succeeded', is_final: true, batch: { ...batch, received_main_output_count: 1, completeness: 'partial' },
        artifacts: artifacts.slice(0, 1) } }
      return envelope(original)
    }
    if (path.startsWith(`${prefix}/operations/`)) {
      if (original?.task === undefined) throw new Error('Expected accepted original operation')
      expect(path).toBe(`${prefix}/operations/${original.request.client_operation_id}`)
      original = { ...original, task: { ...original.task, batch: { ...batch, received_main_output_count: 3, completeness: 'complete' }, artifacts } }
      return envelope(original)
    }
    return base.transport(path, init)
  })
  await opened(transport, 'video'); await upload(transport)
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
  expect(screen.getByLabelText('数量').getAttribute('max')).toBe('3')
  fireEvent.change(screen.getByLabelText('数量'), { target: { value: '3' } })
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 750 积分')
  expect(screen.queryByText('本次费用: 2,250 积分')).toBeNull()
  expect(screen.getByText('本次主视频数量: 3')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: '确认生成' }))
  await screen.findByText(/已收到主视频: 1 \/ 3/u)
  expect(screen.queryByText('已完成')).toBeNull()
  expect(screen.getByRole('button', { name: '保存全部产物' })).toHaveProperty('disabled', true)
  const id = readOriginal()?.request.client_operation_id, requestBefore = JSON.stringify(readOriginal()?.request)
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await screen.findByText(/已收到主视频: 3 \/ 3 · 全部完成/u)
  expect(screen.getByText('已完成')).toBeDefined()
  expect(screen.getByRole('button', { name: '保存全部产物' })).toHaveProperty('disabled', false)
  expect(screen.getAllByRole('link', { name: '下载原文件' })).toHaveLength(6)
  expect(screen.getByText('第1个输出 · 主视频')).toBeDefined()
  expect(screen.getByText('第2个输出 · 主视频')).toBeDefined()
  expect(screen.getByText('第3个输出 · 主视频')).toBeDefined()
  expect(screen.getByText('第2个输出 · 预览')).toBeDefined()
  expect(screen.getByText('第3个输出 · 辅助')).toBeDefined()
  expect(screen.getByText('第1个输出 · 重复')).toBeDefined()
  expect(readOriginal()?.request.client_operation_id).toBe(id)
  expect(JSON.stringify(readOriginal()?.request)).toBe(requestBefore)
  expect(readOriginal()?.request.parameters.count).toBe(3)
  expect(readOriginal()?.request.assets.images).toHaveLength(1)
  expect(calls(transport, `${prefix}/quotes`)).toBe(1)
  expect(calls(transport, `${prefix}/tasks`)).toBe(1)
  expect(calls(transport, `${prefix}/operations/${String(id)}`)).toBe(1)
})
it.each([undefined, { schema_version: 999, future_counter: 3 }])('keeps a succeeded original task unconfirmed when its frozen batch is missing or unknown: %j', async (taskBatch) => {
  const candidate: MediaV2Model = { ...source, kind: 'video' }, id = '10000000-0000-4000-8000-000000000082'
  const batch = { schema_version: 1, requested_output_count: 2, expected_main_output_count: 2, output_duration_seconds: 5,
    total_output_seconds: 10, meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: 'a'.repeat(64) }
  const value = quoted({ client_operation_id: id, model: candidate.id, model_version: candidate.model_version,
    intent: 'text', parameters: { count: 2 }, assets: {} })
  if (value.quote === undefined) throw new Error('Expected original quote')
  const original: MediaV2Record = { ...value, state: 'accepted', quote: { ...value.quote, batch }, task: { id: 'old-task', model: candidate.id,
    kind: 'video', status: 'succeeded', is_final: true, ...taskBatch === undefined ? {} : { batch: taskBatch },
    artifacts: [{ key: 'retained', type: 'video', mime_type: 'video/mp4', order: 0, role: 'main', output_id: 'main-1', output_index: 0 }] } }
  const before = JSON.stringify(original), api = backend([candidate], [original]); await opened(api.transport, 'video')
  expect(screen.queryByText('已完成')).toBeNull()
  expect(screen.getByText('批量结果尚未确认，请更新原任务；不会自动重新提交')).toBeDefined()
  expect(screen.getByRole('button', { name: '保存全部产物' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('link', { name: '下载原文件' })).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${id}`)).toBe(1) })
  expect(JSON.stringify(api.records()[0])).toBe(before)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  expect(calls(api.transport, `${prefix}/save`)).toBe(0)
})

it('retains an excessive video count visibly but blocks quote until published capability and quantity permit it', async () => {
  const candidate: MediaV2Model = { ...source, kind: 'video' }, api = backend([candidate]); await opened(api.transport, 'video')
  expect(screen.getByLabelText('数量').getAttribute('max')).toBe('1')
  fireEvent.change(screen.getByLabelText('数量'), { target: { value: '2' } })
  expect(screen.getByLabelText('数量')).toHaveProperty('value', '2')
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

const genericImageBatch = { schema_version: 1, requested_output_count: 2, expected_main_output_count: 2,
  output_duration_seconds: 0, total_output_seconds: 0, meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
  partial_policy: 'retain_reservation_until_complete', policy_revision: 'a'.repeat(64) }
const modelessImage: MediaV2Model = { ...source, id: 'modeless-batch-image', asset_fields: [],
  quantity: { schema_version: 1, parameter: 'count', minimum: 1, maximum: 50, default: 1,
    semantics: 'native_operation_main_outputs', meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: 'a'.repeat(64), modes: [] },
  parameters_schema: { properties: { prompt: { type: 'string' },
    count: { type: 'integer', minimum: 1, maximum: 50, default: 1, 'x-ycapi-contract': { label: { zh: '数量' } } } } } }

it('keeps a modeless image batch as one operation and saves every original output only after complete recovery', async () => {
  const api = backend([modelessImage])
  const artifacts = Array.from({ length: 2 }, (_value, index) => ({ key: `image-${String(index + 1)}`, type: 'image' as const,
    mime_type: 'image/png', order: index, role: 'main', output_id: `main-${String(index + 1)}`, output_index: index }))
  let original: MediaV2Record | undefined, reads = 0
  const transport = vi.fn<MediaV2Transport>(async (path, init) => {
    if (path === `${prefix}/models`) return envelope({ models: [modelessImage], credits_per_yuan: 1000,
      capabilities: { native_media_batch_v2: true } })
    if (path === `${prefix}/quotes`) {
      const quotedRecord = quoted(readBody(init) as MediaV2Request)
      if (quotedRecord.quote === undefined) throw new Error('Expected original quote')
      original = { ...quotedRecord, quote: { ...quotedRecord.quote, batch: genericImageBatch } }
      return envelope(original)
    }
    if (path === `${prefix}/tasks`) {
      if (original === undefined) throw new Error('Expected original operation')
      expect(readBody(init)).toEqual({ client_operation_id: original.request.client_operation_id })
      original = { ...original, state: 'accepted', task: { id: 'original-image-batch', model: modelessImage.id,
        kind: 'image', status: 'succeeded', is_final: true, artifacts: artifacts.slice(0, 1),
        batch: { ...genericImageBatch, received_main_output_count: 1, completeness: 'partial' } } }
      return envelope(original)
    }
    if (path.startsWith(`${prefix}/operations/`)) {
      if (original?.task === undefined) throw new Error('Expected original accepted task')
      expect(path).toBe(`${prefix}/operations/${original.request.client_operation_id}`)
      reads += 1
      original = { ...original, task: { ...original.task, artifacts,
        batch: { ...genericImageBatch, received_main_output_count: 2, completeness: reads === 1 ? 'mismatch' : 'complete' } } }
      return envelope(original)
    }
    if (path === `${prefix}/save`) {
      if (original?.task === undefined) throw new Error('Expected recovered original task')
      expect(readBody(init)).toEqual({ client_operation_id: original.request.client_operation_id })
      return envelope({ ...original, saved: artifacts.map(item => ({ key: item.key, path: `/artifacts/${item.key}.png` })) })
    }
    return api.transport(path, init)
  })
  await opened(transport)
  expect(screen.getByLabelText('数量').getAttribute('max')).toBe('50')
  expect(screen.queryByLabelText('mode')).toBeNull()
  fireEvent.change(screen.getByLabelText('数量'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  await screen.findByText('本次费用: 250 积分')
  expect(screen.getByText('本次主产物数量: 2')).toBeDefined()
  expect(screen.queryByText('本次费用: 500 积分')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '确认生成' }))
  await screen.findByText(/已收到主产物: 1 \/ 2/u)
  expect(screen.queryByText('已完成')).toBeNull()
  expect(screen.getByRole('button', { name: '保存全部产物' })).toHaveProperty('disabled', true)
  const request = transport.mock.calls.find(([path]) => path === `${prefix}/quotes`)
  const before = JSON.stringify(readBody(request?.[1]))
  expect(mediaV2Object(readBody(request?.[1]))?.parameters).toEqual({ count: 2 })
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await screen.findByText(/已收到主产物: 2 \/ 2 · 产物数量或对应关系待核对/u)
  expect(screen.queryByText('已完成')).toBeNull()
  expect(screen.getByRole('button', { name: '保存全部产物' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await screen.findByText(/已收到主产物: 2 \/ 2 · 全部完成/u)
  expect(screen.getByRole('button', { name: '保存全部产物' })).toHaveProperty('disabled', false)
  expect(screen.getAllByRole('link', { name: '下载原文件' })).toHaveLength(2)
  expect(screen.getByText('第1个输出 · 主产物')).toBeDefined()
  expect(screen.getByText('第2个输出 · 主产物')).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: '保存全部产物' }))
  await screen.findByText('/artifacts/image-2.png')
  expect(JSON.stringify(readBody(request?.[1]))).toBe(before)
  expect(calls(transport, `${prefix}/quotes`)).toBe(1)
  expect(calls(transport, `${prefix}/tasks`)).toBe(1)
  expect(calls(transport, `${prefix}/save`)).toBe(1)
  expect(transport.mock.calls.filter(([path]) => path.startsWith(`${prefix}/assets`))).toHaveLength(0)
})

it.each([undefined, { schema_version: 999 }, { ...genericImageBatch, output_duration_seconds: 1, total_output_seconds: 2 }])(
  'blocks a new generic image count above one when the original quote lacks matching batch facts: %j', async (batch) => {
    const api = backend([modelessImage]), transport = vi.fn<MediaV2Transport>(async (path, init) => {
      if (path === `${prefix}/models`) return envelope({ models: [modelessImage], credits_per_yuan: 1000,
        capabilities: { native_media_batch_v2: true } })
      if (path === `${prefix}/quotes`) {
        const original = quoted(readBody(init) as MediaV2Request)
        return envelope({ ...original, quote: { ...original.quote, ...batch === undefined ? {} : { batch } } })
      }
      return api.transport(path, init)
    })
    await opened(transport)
    fireEvent.change(screen.getByLabelText('数量'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
    await screen.findByText('本次费用: 250 积分')
    expect(screen.getByRole('button', { name: '确认生成' })).toHaveProperty('disabled', true)
    expect(screen.getByText('批量结果尚未确认，请更新原任务；不会自动重新提交')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: '确认生成' }))
    expect(calls(transport, `${prefix}/tasks`)).toBe(0)
  })

it('preserves modeless image values but refuses a larger new batch when the catalog lacks the generic capability', async () => {
  const api = backend([modelessImage]); await opened(api.transport)
  expect(screen.getByLabelText('数量').getAttribute('max')).toBe('1')
  fireEvent.change(screen.getByLabelText('数量'), { target: { value: '2' } })
  expect(screen.getByLabelText('数量')).toHaveProperty('value', '2')
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('edits modeless image quantity preferences without inventing a native mode or issuing any transport request', async () => {
  const transport = vi.fn<MediaV2Transport>(), onValidity = vi.fn<(valid: boolean) => void>()
  let parameters: Record<string, MediaV2Value> = {}
  const onChange = vi.fn((next: Record<string, MediaV2Value>) => { parameters = next; view.rerender(editor()) })
  const editor = () => <MediaV2Composer kind="image" accountKey="account-a" transport={transport} onExit={() => undefined}
    preferences={{ model: modelessImage, parameters, disabled: false, onChange, onValidity }} />
  const view = render(editor())
  await waitFor(() => { expect(onValidity).toHaveBeenLastCalledWith(true) })
  expect(screen.getByLabelText('数量').getAttribute('max')).toBe('50')
  fireEvent.change(screen.getByLabelText('数量'), { target: { value: '50' } })
  expect(parameters).toEqual({ count: 50 })
  expect(onValidity).toHaveBeenLastCalledWith(true)
  expect(screen.queryByLabelText('mode')).toBeNull()
  expect(transport).not.toHaveBeenCalled()
  expect(sessionStorage.length).toBe(0)
})

it.each([false, true])('keeps a legacy accepted image receipt queryable but unconfirmed without batch metadata, service default=%s', async (defaulted) => {
  const value = quoted({ client_operation_id: '10000000-0000-4000-8000-000000000083', model: modelessImage.id,
    model_version: 'old-v1', intent: 'text', parameters: defaulted ? {} : { count: 2 }, assets: {} })
  if (value.quote === undefined) throw new Error('Expected retained legacy quote')
  const original: MediaV2Record = { ...value, quote: { ...value.quote, ...defaulted ? { parameters: { count: 2 } } : {} },
    state: 'accepted', task: { id: 'legacy-image', model: modelessImage.id,
      kind: 'image', status: 'succeeded', is_final: true,
      artifacts: [{ key: 'legacy-file', type: 'image', mime_type: 'image/png', order: 0 }] } }
  const before = JSON.stringify(original), api = backend([modelessImage], [original])
  const transport = vi.fn<MediaV2Transport>((path, init) => path === `${prefix}/models`
    ? Promise.resolve(envelope({ models: [modelessImage], credits_per_yuan: 1000, capabilities: { native_media_batch_v2: true } }))
    : api.transport(path, init))
  await opened(transport)
  expect(screen.queryByText('已完成')).toBeNull()
  expect(screen.getByText('批量结果尚未确认，请更新原任务；不会自动重新提交')).toBeDefined()
  expect(screen.getByRole('link', { name: '下载原文件' })).toBeDefined()
  expect(screen.getByRole('button', { name: '保存全部产物' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: '保存全部产物' }))
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await waitFor(() => { expect(calls(transport, `${prefix}/operations/${original.request.client_operation_id}`)).toBe(1) })
  expect(JSON.stringify(api.records()[0])).toBe(before)
  expect(calls(transport, `${prefix}/quotes`)).toBe(0)
  expect(calls(transport, `${prefix}/tasks`)).toBe(0)
  expect(calls(transport, `${prefix}/save`)).toBe(0)
})
it.each([undefined, { schema_version: 999, future_batch: true }])('does not confirm a multi-output quote without a supported matching frozen batch: %j', async (quoteBatch) => {
  const quantity = { schema_version: 1, parameter: 'count', minimum: 1, maximum: 3, default: 1,
    semantics: 'native_operation_main_outputs', meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: 'a'.repeat(64), modes: ['approved'] }
  const candidate: MediaV2Model = { ...source, kind: 'video', quantity,
    parameters_schema: { properties: { count: { type: 'integer', minimum: 1, maximum: 3, default: 1,
      'x-ycapi-contract': { label: { zh: '数量' } } }, mode: { type: 'string', default: 'approved' } } } }
  const api = backend([candidate]), transport = vi.fn<MediaV2Transport>(async (path, init) => {
    if (path === `${prefix}/models`) return envelope({ models: [candidate], credits_per_yuan: 1000, capabilities: { native_video_batch_v1: true } })
    if (path === `${prefix}/quotes`) {
      const original = quoted(readBody(init) as MediaV2Request)
      if (original.quote === undefined) throw new Error('Expected original quote')
      return envelope({ ...original, quote: { ...original.quote, ...quoteBatch === undefined ? {} : { batch: quoteBatch } } })
    }
    return api.transport(path, init)
  })
  await opened(transport, 'video')
  fireEvent.change(screen.getByLabelText('数量'), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
  expect(screen.getByText('批量结果尚未确认，请更新原任务；不会自动重新提交')).toBeDefined()
  expect(screen.getByRole('button', { name: '确认生成' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: '确认生成' }))
  expect(calls(transport, `${prefix}/quotes`)).toBe(1)
  expect(calls(transport, `${prefix}/tasks`)).toBe(0)
})

it('generic unit: keeps a removed scalar enum selection visible and disabled after catalog refresh', async () => {
  const original: MediaV2Model = { ...source, parameters_schema: { ...source.parameters_schema, properties: {
    ...sourceProperties(), duration: { type: 'string', enum: ['3', '4'], default: '3',
      'x-ycapi-contract': { label: { zh: '测试时长' } } },
  } } }
  let current = original
  const api = backend([original]), base = api.transport.getMockImplementation()!
  api.transport.mockImplementation((path, init) => path === `${prefix}/models`
    ? Promise.resolve(envelope({ models: [current], credits_per_yuan: 1000 })) : base(path, init))
  await opened(api.transport); await upload(api.transport)
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
  expect(screen.getByLabelText('测试时长')).toHaveProperty('value', '3')
  fireEvent.click(screen.getByLabelText('a'))
  const draft = Object.fromEntries(Object.keys(sessionStorage).map(key => [key, sessionStorage.getItem(key)]))
  current = { ...original, parameters_schema: { ...original.parameters_schema, properties: {
    ...sourceProperties(), kinds: { type: 'array', items: { enum: ['b'] },
      'x-ycapi-contract': { label: { zh: '标签' } } }, duration: { type: 'string', enum: ['4'],
      'x-ycapi-contract': { label: { zh: '测试时长' } } },
  } } }
  fireEvent.click(screen.getByRole('button', { name: '刷新模型' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/models`)).toBe(2) })
  await waitFor(() => { expect(screen.getByRole('button', { name: '刷新模型' })).toHaveProperty('disabled', false) })
  expect(screen.getByLabelText('测试时长')).toHaveProperty('value', '3')
  expect(within(screen.getByLabelText('测试时长')).getByRole('option', { name: '3' })).toHaveProperty('disabled', true)
  expect(screen.getByLabelText('a')).toHaveProperty('checked', true)
  expect(screen.getByLabelText('a')).toHaveProperty('disabled', true)
  expect(screen.getByText('one.png')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
  expect(Object.fromEntries(Object.keys(sessionStorage).map(key => [key, sessionStorage.getItem(key)]))).toEqual(draft)
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it.each([
  ['per_video', 1, '1.25', '1.25', '条'],
  ['per_second', 30, '0.05', '1.50', '秒'],
] as const)('generic exact price view: keeps backend %s unit and total separate from the authoritative quote', async (unit, quantity, price, total, label) => {
  const parameters = { mode: 'text-to-video', duration: '30', count: 1, aspect_ratio: '16:9', resolution: '720p' }
  const candidate: MediaV2Model = { ...source, kind: 'video', asset_fields: [],
    parameters_schema: { properties: Object.fromEntries(Object.entries(parameters).map(([name, value]) =>
      [name, { type: typeof value === 'number' ? 'integer' : 'string', default: value }])) },
    intents: [{ id: 'text', label: 'Text', requires_assets: false }], pricing: { ...source.pricing,
      currency: 'CNY', policy_revision: 'b'.repeat(64), specification_rows: [{ id: 'c'.repeat(64), parameters,
        billing_unit: unit, quantity, unit_price_cny: price, total_cny: total, quote_required: true, policy_revision: 'b'.repeat(64) }] } }
  const api = backend([candidate]); await opened(api.transport, 'video')
  expect(screen.getByText(`参考单价: ¥${price}/${label} · 参考总额: ¥${total}`)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
  expect(screen.getByText('¥0.25')).toBeTruthy()
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})
it('generic explicit price reconfirm: renews only a quoted original UUID on an explicit supported click', async () => {
  const request: MediaV2Request = { client_operation_id: 'original-price-reconfirm', model: source.id,
    model_version: 'old-version', intent: 'text', parameters: {}, assets: {} }
  const original = quoted(request), api = backend([source], [original]), base = api.transport.getMockImplementation()!
  api.transport.mockImplementation((path, init) => path === `${prefix}/models`
    ? Promise.resolve(envelope({ models: [source], credits_per_yuan: 1000, capabilities: { explicit_requote_v1: true } }))
    : base(path, init))
  sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-a', JSON.stringify({ modelId: source.id,
    intent: 'text', parameters: {}, assets: [], currentId: request.client_operation_id }))
  await opened(api.transport)
  const card = screen.getByText('操作编号: original-price-reconfirm').closest('article')
  if (card === null) throw new Error('Expected the original quoted operation')
  const priceButton = screen.getByRole('button', { name: '获取准确积分' })
  expect(priceButton).toHaveProperty('disabled', false)
  fireEvent.click(priceButton); await screen.findByText('本次费用: 250 积分')
  const submission = api.transport.mock.calls.find(([path]) => path === `${prefix}/quotes`)
  expect(new Headers(submission?.[1]?.headers).get('X-Yunshu-Media-Requote')).toBe('1')
  expect(readBody(submission?.[1])).toMatchObject({ client_operation_id: request.client_operation_id, parameters: {}, assets: {} })
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  fireEvent.click(within(card).getByRole('button', { name: '更新原任务' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${request.client_operation_id}`)).toBe(1) })
  for (const [path, init] of api.transport.mock.calls.filter(([path]) => path.startsWith(`${prefix}/operations/`))) {
    expect(new Headers(init?.headers).has('X-Yunshu-Media-Requote')).toBe(false)
    expect(path).toContain(request.client_operation_id)
  }
})

it('generic exact pricing: malformed metadata blocks new quote while retaining original generation material', async () => {
  const candidate: MediaV2Model = { ...source, pricing: { ...source.pricing, currency: 'USD',
    policy_revision: 'b'.repeat(64), specification_rows: [] } }
  const api = backend([candidate]); await opened(api.transport); await upload(api.transport)
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
  expect(screen.getByText('当前客户端尚不支持这项参数规则，已停止报价，请更新后再使用')).toBeTruthy()
  expect(screen.getByText('one.png')).toBeTruthy()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('generic explicit price reconfirm: keeps the first quote, recovery and accepted polling outside the requote header', async () => {
  const api = backend(), base = api.transport.getMockImplementation()!
  let quotes = 0
  api.transport.mockImplementation(async (path, init) => {
    if (path === `${prefix}/models`) return envelope({ models: [source], credits_per_yuan: 1000,
      capabilities: { explicit_requote_v1: true } })
    const result = await base(path, init)
    if (path === `${prefix}/quotes` && ++quotes === 2) throw new Error('lost explicit quote reply')
    return result
  })
  await opened(api.transport)
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' })); await screen.findByText('本次费用: 250 积分')
  const first = api.transport.mock.calls.find(([path]) => path === `${prefix}/quotes`)
  expect(new Headers(first?.[1]?.headers).has('X-Yunshu-Media-Requote')).toBe(false)
  const originalId = api.records()[0]?.request.client_operation_id
  if (originalId === undefined) throw new Error('Expected original quote UUID')
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${originalId}`)).toBe(1) })
  const requests = api.transport.mock.calls.filter(([path]) => path === `${prefix}/quotes`)
  expect(requests).toHaveLength(2)
  expect(new Headers(requests[1]?.[1]?.headers).get('X-Yunshu-Media-Requote')).toBe('1')
  expect(readBody(requests[0]?.[1])).toEqual(readBody(requests[1]?.[1]))
  for (const [, init] of api.transport.mock.calls.filter(([path]) => path.startsWith(`${prefix}/operations/`))) {
    expect(new Headers(init?.headers).has('X-Yunshu-Media-Requote')).toBe(false)
  }
  await waitFor(() => { expect(screen.getByRole('button', { name: '确认生成' })).toHaveProperty('disabled', false) })
  fireEvent.click(screen.getByRole('button', { name: '确认生成' }))
  await waitFor(() => { expect(api.records()[0]?.state).toBe('accepted') })
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(2)
  expect(calls(api.transport, `${prefix}/tasks`)).toBe(1)
})

it('generic finite selections: retains an incompatible saved duration and generation image without a quote', async () => {
  const rawCandidate = { ...source, parameters_schema: { ...source.parameters_schema, properties: {
    ...sourceProperties(), duration: { type: 'integer', enum: [15, 30], default: 30,
      'x-ycapi-contract': { label: { zh: '有限时长' } } },
    resolution: { type: 'string', enum: ['768P', '1080P'], default: '1080P' },
  } }, selection_constraints: { schema_version: 1, combinations: [
    { parameters: { duration: { allowed_values: [30] }, resolution: { allowed_values: ['768P'] } }, required_parameters: ['duration', 'resolution'] },
    { parameters: { duration: { allowed_values: [15] }, resolution: { allowed_values: ['1080P'] } }, required_parameters: ['duration', 'resolution'] },
  ] } }
  const candidate = parseMediaV2Catalog({ models: [rawCandidate], credits_per_yuan: 1000 }).models[0]!
  const api = backend([candidate]); await opened(api.transport); await upload(api.transport)
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
  expect(screen.getByLabelText('有限时长')).toHaveProperty('value', '30')
  expect(within(screen.getByLabelText('有限时长')).getByRole('option', { name: '30' })).toHaveProperty('disabled', true)
  expect(within(screen.getByLabelText('有限时长')).getByRole('option', { name: '15' })).toHaveProperty('disabled', false)
  expect(screen.getByText('one.png')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('generic finite selections: blocks an unknown policy locally but still queries the original accepted UUID', async () => {
  const candidate: MediaV2Model = { ...source, selection_constraints: { schema_version: 999, combinations: [], future_policy: true } }
  const original: MediaV2Record = { version: 1, owner: 'nonsecret-account', state: 'accepted', updated_at: 1,
    request: { client_operation_id: 'accepted-before-selection-change', model: source.id, model_version: 'old-v0',
      intent: 'text', parameters: {}, assets: {} }, task: { id: 'original-accepted-task', model: source.id, kind: 'image',
      status: 'pending', is_final: false, artifacts: [] } }
  const api = backend([candidate], [original]); await opened(api.transport); await upload(api.transport)
  expect(screen.getByText('当前客户端尚不支持这项参数规则，已停止报价，请更新后再使用')).toBeTruthy()
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${original.request.client_operation_id}`)).toBe(1) })
  expect(screen.getByText('one.png')).toBeTruthy()
  expect(api.records()[0]?.request).toEqual(original.request)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('keeps a missing saved model and its thirty-second draft until the user explicitly selects another model', async () => {
  const video: MediaV2Model = { ...source, kind: 'video', parameters_schema: { properties: {
    prompt: sourceProperties().prompt, negative_prompt: { type: 'string' }, images: sourceProperties().images,
    duration: { type: 'string', enum: ['15', '30'], default: '30' },
  } } }
  const other: MediaV2Model = { ...video, id: 'replacement-video', display_name: 'Replacement video', asset_fields: [],
    intents: [video.intents[0]!], parameters_schema: { properties: {
      prompt: sourceProperties().prompt, negative_prompt: { type: 'string' },
      duration: { type: 'string', enum: ['15'], default: '15' },
    } } }
  let published = [video]
  const api = backend([video, other]), base = api.transport.getMockImplementation()!
  api.transport.mockImplementation(async (path, init) => path === `${prefix}/models`
    ? envelope({ models: published, credits_per_yuan: 1000 }) : await base(path, init))
  const first = await opened(api.transport, 'video')
  fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'Keep this original thirty-second scene' } })
  fireEvent.change(screen.getByLabelText('negative prompt'), { target: { value: 'No labels' } })
  await upload(api.transport)
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'reference' } })
  const retained = sessionStorage.getItem('dsh:media-v2:draft-v1:video:account-a')
  published = [other]
  fireEvent.click(screen.getByRole('button', { name: '刷新模型' }))
  await waitFor(() => { expect(screen.getByRole('combobox', { name: '模型' })).toHaveProperty('value', video.id) })
  expect(screen.queryByRole('button', { name: '获取准确积分' })).toBeNull()
  expect(screen.getByText('one.png')).toBeTruthy()
  expect(sessionStorage.getItem('dsh:media-v2:draft-v1:video:account-a')).toBe(retained)
  first.unmount(); await opened(api.transport, 'video')
  expect(screen.getByRole('combobox', { name: '模型' })).toHaveProperty('value', video.id)
  expect(screen.queryByRole('button', { name: '获取准确积分' })).toBeNull()
  expect(screen.getByText('one.png')).toBeTruthy()
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  fireEvent.change(screen.getByRole('combobox', { name: '模型' }), { target: { value: other.id } })
  expect(screen.getByLabelText('描述')).toHaveProperty('value', 'Keep this original thirty-second scene')
  expect(screen.getByLabelText('negative prompt')).toHaveProperty('value', 'No labels')
  expect(screen.getByLabelText('duration')).toHaveProperty('value', '30')
  expect(screen.getByText('one.png')).toBeTruthy()
  expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', true)
  fireEvent.change(screen.getByLabelText('duration'), { target: { value: '15' } })
  fireEvent.change(screen.getByRole('combobox', { name: '使用方式' }), { target: { value: 'text' } })
  fireEvent.change(screen.getByLabelText('one.png: 使用方式'), { target: { value: 'writing' } })
  fireEvent.click(screen.getByRole('button', { name: '获取准确积分' }))
  await screen.findByText('本次费用: 250 积分')
  expect(api.records()[0]?.request).toMatchObject({ model: other.id, intent: 'text',
    parameters: { prompt: 'Keep this original thirty-second scene', negative_prompt: 'No labels', duration: '15' }, assets: {} })
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(1); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it('defaults only a new draft and keeps a missing model original accepted operation queryable', async () => {
  const request: MediaV2Request = { client_operation_id: 'retained-missing-model-operation', model: 'retired-model',
    model_version: 'original-v1', intent: 'text', parameters: { prompt: 'Original work' }, assets: {} }
  const original: MediaV2Record = { ...quoted(request), state: 'accepted', task: { id: 'original-task', model: request.model,
    kind: 'image', status: 'pending', is_final: false, artifacts: [] } }
  const api = backend([source], [original])
  const first = await opened(api.transport)
  expect(screen.getByRole('combobox', { name: '模型' })).toHaveProperty('value', source.id)
  expect(screen.getByLabelText('质量模式')).toHaveProperty('value', 'std')
  first.unmount()
  sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-a', JSON.stringify({ modelId: request.model, intent: 'text',
    parameters: request.parameters, assets: [], currentId: request.client_operation_id, originalIds: [request.client_operation_id] }))
  await opened(api.transport)
  expect(screen.getByRole('combobox', { name: '模型' })).toHaveProperty('value', request.model)
  expect(screen.getByRole('combobox', { name: '模型' })).toHaveProperty('disabled', true)
  expect(screen.getByText(`操作编号: ${request.client_operation_id}`)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
  await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${request.client_operation_id}`)).toBe(1) })
  expect(api.records()[0]?.request).toEqual(request)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})

it.each([
  [{ image_count: 1 }, false],
  [{ video_count: 1, video_seconds: 8 }, false],
  [{ audio_count: 1, audio_seconds: 3 }, false],
  [{ image_count: 0, video_count: 0, audio_count: 0, video_seconds: 0, audio_seconds: 0 }, true],
  [undefined, true],
] as const)('does not display a no-material exact total for a price example with input measurements %j', async (materials, visible) => {
  const model: MediaV2Model = { ...source, parameters_schema: { properties: {} }, asset_fields: [], pricing: {
    ...source.pricing, currency: 'CNY', policy_revision: 'b'.repeat(64), specification_rows: [{ id: 'c'.repeat(64), parameters: {},
      billing_unit: 'per_image', quantity: 1, unit_price_cny: '1.25', total_cny: '1.25', quote_required: true,
      policy_revision: 'b'.repeat(64), ...materials === undefined ? {} : { material_quantities: materials } }],
  } }
  const api = backend([model]); await opened(api.transport)
  expect(screen.queryByText('参考单价: ¥1.25/张 · 参考总额: ¥1.25') !== null).toBe(visible)
  expect(screen.getByRole('button', { name: '获取准确积分' })).toHaveProperty('disabled', false)
  expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
})


describe('confirmed original funding return', () => {
  function retained(delivered = false): MediaV2Record {
    const request: MediaV2Request = { client_operation_id: 'refunded-original-operation', model: source.id, model_version: 'v1',
      intent: 'reference', parameters: { prompt: 'Keep the selected original scene', mode: 'std', count: 1 },
      assets: { images: ['ma2-first', 'ma2-second'] } }
    return { ...quoted(request), state: 'accepted', task: { id: 'refunded-original-task', model: source.id, kind: 'image',
      status: delivered ? 'succeeded' : 'unknown', is_final: delivered, artifacts: delivered
        ? [{ key: 'original-image', type: 'image', mime_type: 'image/png', order: 0, filename: 'original.png' }] : [],
      financial_resolution: { schema_version: 1, task_id: 'refunded-original-task', model: source.id, media_kind: 'image',
        state: 'refunded', resolution: 'platform_undelivered_refunded', refund_confirmed: true, refunded_at: 1798408351,
        funding_sources: ['paid', 'gift'], provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true } } }
  }
  function restore(original: MediaV2Record): string {
    const value = JSON.stringify({ modelId: source.id, intent: 'reference', parameters: original.request.parameters,
      assets: ['first', 'second'].map(id => ({ clientId: id, model: source.id, field: 'images', name: `${id}.png`, role: 'generation',
        state: 'ready', asset: asset(id) })), currentId: original.request.client_operation_id })
    sessionStorage.setItem('dsh:media-v2:draft-v1:image:account-a', value)
    return value
  }
  it('shows a separate returned-credit state and retains the original selection without automatic GET, quote or submit', async () => {
    const original = retained(), stored = restore(original), api = backend([source], [original])
    const view = await opened(api.transport)
    await screen.findByText('额度已返还')
    expect(screen.getByRole('status').textContent).toContain('额度已按原资金来源返还，上游结果仍未确认')
    expect(screen.getByText('返还原来源: 付费积分、赠送积分')).toBeTruthy()
    expect(screen.getByLabelText('描述')).toHaveProperty('value', original.request.parameters.prompt)
    expect(screen.getByRole('combobox', { name: '使用方式' })).toHaveProperty('value', 'reference')
    expect(screen.getByText('first.png')).toBeTruthy(); expect(screen.getByText('second.png')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '确认生成' })).toBeNull()
    expect(screen.queryByRole('button', { name: '新建独立作品' })).toBeNull()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    vi.useFakeTimers()
    await act(async () => { await vi.advanceTimersByTimeAsync(65000) })
    vi.useRealTimers()
    expect(calls(api.transport, `${prefix}/operations/${original.request.client_operation_id}`)).toBe(0)
    expect(sessionStorage.getItem('dsh:media-v2:draft-v1:image:account-a')).toBe(stored)
    fireEvent.click(screen.getByRole('button', { name: '更新原任务' }))
    await waitFor(() => { expect(calls(api.transport, `${prefix}/operations/${original.request.client_operation_id}`)).toBe(1) })
    expect(api.records()[0]).toEqual(original)
    view.unmount()
    await opened(api.transport)
    await screen.findByText('额度已返还')
    expect(screen.getByText('first.png')).toBeTruthy(); expect(screen.getByText('second.png')).toBeTruthy()
    expect(calls(api.transport, `${prefix}/operations/${original.request.client_operation_id}`)).toBe(1)
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('keeps all later delivered original outputs readable and saveable with historical refunded status', async () => {
    const original = retained(true); restore(original)
    const api = backend([source], [original]); await opened(api.transport)
    await screen.findByText('已完成 · 额度已返还')
    expect(screen.getByRole('status').textContent).toContain('原任务产物已保留')
    expect(screen.queryByText(/上游结果仍未确认/u)).toBeNull()
    expect(screen.getByRole('img', { name: 'original.png' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '保存全部产物' }))
    await screen.findByText('/artifacts/original-image')
    expect(calls(api.transport, `${prefix}/save`)).toBe(1)
    expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    expect(api.records()[0]?.task).toEqual(original.task)
  })
  it('does not describe a known ended task as an unknown supplier outcome after credits were returned', async () => {
    const original = retained(), task = original.task
    if (task === undefined) throw new Error('Expected retained task')
    const ended: MediaV2Record = { ...original, task: { ...task, status: 'failed', is_final: true } }
    restore(ended)
    const api = backend([source], [ended]); await opened(api.transport)
    await screen.findByText('已结束 · 额度已返还')
    expect(screen.queryByText(/上游结果仍未确认/u)).toBeNull()
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
  })
  it('shows an existing public video failure reason alongside the independent returned-credit fact', async () => {
    const original = retained(), task = original.task
    if (task?.financial_resolution === undefined) throw new Error('Expected a retained financial fact')
    const reason = '上游H3服务积分不足，请联系平台处理'
    const failed: MediaV2Record = { ...original, task: { ...task, kind: 'video', status: 'failed', is_final: true,
      financial_resolution: { ...task.financial_resolution, media_kind: 'video' },
      failure: { code: 'provider_task_failed', message: reason } } }
    sessionStorage.setItem('dsh:media-v2:draft-v1:video:account-a', restore(failed))
    const api = backend([{ ...source, kind: 'video' }], [failed]); await opened(api.transport, 'video')
    await screen.findByText('已结束 · 额度已返还')
    expect(screen.getByText(reason)).toBeTruthy()
    expect(screen.queryByText('余额不足，请充值')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('额度已按原资金来源返还')
    expect(calls(api.transport, `${prefix}/quotes`)).toBe(0); expect(calls(api.transport, `${prefix}/tasks`)).toBe(0)
    expect(api.records()[0]).toEqual(failed)
  })
  it('ignores financial metadata for a task whose model contradicts the original request', () => {
    const original = retained(), parsed = parseMediaV2Record({ ...original, request: { ...original.request, model: 'other-model' } })
    expect(parsed.task?.status).toBe('unknown')
    expect(parsed.task?.financial_resolution).toBeUndefined()
  })
  it.each([
    { schema_version: 2 }, { task_id: 'other-task' }, { model: 'other-model' }, { media_kind: 'video' },
    { refund_confirmed: false }, { automatic_retry: true }, { original_operation_closed: false },
    { funding_sources: [['paid']] }, { funding_sources: ['paid', 'paid'] }, { internal_quota: 1000 },
  ])('keeps generation UNKNOWN when optional financial fields are malformed: %j', (patch) => {
    const original = retained(), task = original.task
    if (task === undefined) throw new Error('Expected original task')
    const wire = { ...original, task: { ...task, financial_resolution: { ...task.financial_resolution, ...patch } } }
    const before = JSON.stringify(wire), parsed = parseMediaV2Record(wire)
    expect(parsed.task).toMatchObject({ id: task.id, status: 'unknown', is_final: false })
    expect(parsed.task?.financial_resolution).toBeUndefined()
    expect(JSON.stringify(wire)).toBe(before)
  })
})
