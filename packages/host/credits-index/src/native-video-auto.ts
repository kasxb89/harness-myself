/** Complete one new native video from declared defaults without changing retained work. @module */
import { isDeepStrictEqual } from 'node:util'
import { MediaV2Error } from './media-v2-client.ts'
import type { MediaV2Catalog, MediaV2Model, MediaV2Intent, MediaV2Value } from './media-v2-protocol.ts'
import type { MediaPreferenceSelection } from './media-preferences-types.ts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'

/** Existing high-level chat controls; no upstream fields or retained request can enter here. */
export interface AutomaticVideoInput {
  readonly prompt: string
  readonly model?: string
  readonly work_id?: string
  readonly plan_id?: string
  readonly shot_ids?: readonly string[]
  readonly shot_prompts?: readonly string[]
  readonly shot_durations_seconds?: readonly number[]
  readonly total_duration_seconds?: number
  readonly duration_seconds?: number
  readonly resolution?: string
  readonly ratio?: string
  readonly size?: string
  readonly quality?: string
  readonly mode?: string
  readonly audio?: boolean
  readonly watermark?: boolean
  readonly seed?: number
  readonly frame_images?: readonly string[]
  readonly reference_images?: readonly string[]
  readonly reference_videos?: readonly string[]
  readonly reference_audios?: readonly string[]
}
/** One current-account catalog and the same human's frozen choices. */
export interface AutomaticVideoChoice {
  readonly catalog: MediaV2Catalog
  readonly model: MediaV2Model
  readonly saved?: MediaPreferenceSelection['native']
  readonly parameters?: Readonly<Record<string, string | number | boolean>>
  readonly humanParameters?: Readonly<Record<string, string | number | boolean>>
  readonly requestedDuration?: number
  readonly requestedResolution?: string
}
/** Compact high-level receipt; all task and save work remains with the native runtime. */
export interface AutomaticVideoResult {
  readonly status: string
  readonly message: string
  readonly model?: string
  readonly code?: string
  readonly job_id?: string
  readonly work_id?: string
  readonly client_operation_id?: string
  readonly native_parameters?: Record<string, JsonValue>
  readonly estimated_credits?: number
  readonly estimated_total_cny?: string
}
/** Exact inputs ready for authorized upload and one free quotation. */
export interface AutomaticVideoPreparation {
  readonly model: MediaV2Model
  readonly intent: MediaV2Intent
  readonly parameters: Readonly<Record<string, MediaV2Value>>
  readonly materials: readonly { readonly field: string; readonly paths: readonly string[] }[]
}
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
function missing(fields: readonly string[]): never {
  throw new MediaV2Error('invalid_parameters', `当前型号还需明确这些必要选项：${fields.join('、')}；其他参数和参考素材已保留，尚未提交生成。`, 422)
}
function when(raw: unknown, values: Readonly<Record<string, MediaV2Value>>): boolean {
  if (raw === undefined) return true
  const conditions = object(raw)
  return conditions !== undefined && Object.entries(conditions).every(([name, allowed]) =>
    Array.isArray(allowed) && Object.hasOwn(values, name) && allowed.some(value => isDeepStrictEqual(value, values[name])))
}
function valid(value: MediaV2Value, schema: Record<string, unknown>): boolean {
  if (schema.const !== undefined && !isDeepStrictEqual(value, schema.const)
    || Array.isArray(schema.enum) && !schema.enum.some(item => isDeepStrictEqual(item, value))) return false
  if (schema.type === 'string') return typeof value === 'string'
  if (schema.type === 'boolean') return typeof value === 'boolean'
  if (schema.type === 'integer' || schema.type === 'number') return typeof value === 'number' && Number.isFinite(value)
    && (schema.type !== 'integer' || Number.isSafeInteger(value))
    && (typeof schema.minimum !== 'number' || value >= schema.minimum)
    && (typeof schema.maximum !== 'number' || value <= schema.maximum)
  if (schema.type === 'null') return value === null
  if (schema.type === 'array') return Array.isArray(value)
  if (schema.type === 'object') return object(value) !== undefined
  return false
}
function available(schema: Record<string, unknown>, value: MediaV2Value, values: Readonly<Record<string, MediaV2Value>>): boolean {
  const native = object(schema['x-ycapi-contract'])
  if (native?.available === false || !when(native?.available_when, values)) return false
  const options = Array.isArray(native?.options) ? native.options.map(object) : []
  const option = options.find(item => isDeepStrictEqual(item?.value, value))
  const qualityValues = typeof values.quality === 'string' ? object(native?.enum_values_by_quality)?.[values.quality] : undefined
  return option?.available !== false && when(option?.available_when, values)
    && (!Array.isArray(qualityValues) || qualityValues.includes(value))
}
/** Public workflow spellings, independent of a model or provider identity. */
function modeMatches(value: string, intent: MediaV2Intent, frames: number): boolean | undefined {
  const name = value.toLowerCase().replaceAll('_', '-')
  if (['text-to-video', 'text2video', 't2v'].includes(name)) return intent === 'text'
  if (['reference', 'multi-reference', 'image-to-video', 'reference-to-video', 'i2v', 'r2v'].includes(name)) return intent === 'reference'
  if (name === 'first-frame') return intent === 'frames' && frames === 1
  if (name === 'first-last') return intent === 'frames' && frames === 2
  if (['extend', 'video-to-video', 'v2v'].includes(name)) return intent === 'transform'
  return undefined
}
function materialAvailable(model: MediaV2Model, name: string, count: number, values: Readonly<Record<string, MediaV2Value>>): boolean {
  const role = model.asset_fields.find(field => field.name === name)
  const schema = object(object(model.parameters_schema.properties)?.[name]), native = object(schema?.['x-ycapi-contract'])
  if (role === undefined || native?.available === false || !when(native?.available_when, values)) return false
  let maximum = role.max_items
  for (const [key, selection] of [['max_items_by_mode', values.mode], ['max_items_by_quality', values.quality]] as const) {
    const limit = typeof selection === 'string' ? object(native?.[key] ?? role.constraints[key])?.[selection] : undefined
    if (typeof limit === 'number') maximum = Math.min(maximum, limit)
  }
  return count >= role.min_items && count <= maximum
}

/**
 * Fill only absent current-schema defaults and uniquely available scalar values.
 * @param choice - Current native identity and captured same-human selections.
 * @param input - One finished video's exact brief and optional high-level controls.
 * @returns Typed parameters and unambiguous ordered material roles; no I/O or generation occurs.
 */
export function prepareAutomaticVideo(choice: AutomaticVideoChoice, input: AutomaticVideoInput): AutomaticVideoPreparation {
  const model = choice.model, properties = object(model.parameters_schema.properties)
  if (!model.enabled || model.kind !== 'video' || properties === undefined) missing(['当前视频型号'])
  if (input.plan_id !== undefined || input.shot_ids !== undefined || input.shot_prompts !== undefined
    || input.shot_durations_seconds !== undefined) throw new MediaV2Error('invalid_parameters',
    '这份已有分镜计划须沿原 plan_id 和镜头编号使用原生媒体工具逐项执行；不能自动合并、改写时间轴或另建作品。', 422)
  const parameters: Record<string, MediaV2Value> = {}
  const aliases: Readonly<Record<string, readonly string[]>> = {
    seconds: ['duration', 'seconds'], ratio: ['aspect_ratio', 'ratio'], audio: ['generate_audio', 'audio'],
  }
  const attributed = new Set(Object.keys(choice.humanParameters ?? {}).flatMap((name) => {
    const names = aliases[name] ?? [name]
    return names.filter(field => Object.hasOwn(properties, field))
  }))
  if (choice.requestedDuration !== undefined) for (const name of ['duration', 'seconds']) attributed.add(name)
  if (choice.requestedResolution !== undefined) attributed.add('resolution')
  let checkingTool = false
  const assign = (names: readonly string[], value: MediaV2Value | undefined): void => {
    if (value === undefined) return
    const declared = names.filter(name => Object.hasOwn(properties, name))
    if (declared.length !== 1) missing([names.join('/')])
    const name = declared[0]
    if (name !== undefined) {
      const schema = object(properties[name])
      let selected = schema?.type === 'string' && typeof value === 'number' ? String(value) : value
      if (typeof selected === 'string') {
        let menu: unknown[] = []
        if (Array.isArray(schema?.enum)) menu = schema.enum
        else if (schema?.const !== undefined) menu = [schema.const]
        if (!menu.includes(selected)) {
          const requested = selected
          const equivalents = menu.filter((item): item is string => typeof item === 'string' && item.toLowerCase() === requested.toLowerCase())
          const equivalent = equivalents[0]
          if (equivalents.length === 1 && equivalent !== undefined) selected = equivalent
        }
      }
      if (checkingTool && parameters[name] !== undefined && !isDeepStrictEqual(parameters[name], selected)
        && !attributed.has(name)) missing([`规格冲突：${name}，请保留已选值并纠正本次工具参数`])
      parameters[name] = selected
    }
  }
  Object.assign(parameters, choice.saved?.parameters)
  for (const [name, value] of Object.entries(choice.parameters ?? {})) {
    if (name === 'seconds') assign(['duration', 'seconds'], value)
    else if (name === 'ratio') assign(['aspect_ratio', 'ratio'], value)
    else if (name === 'audio') assign(['generate_audio', 'audio'], value)
    else assign([name], value)
  }
  checkingTool = true
  for (const [name, value] of Object.entries(input)) {
    if (['resolution', 'size', 'quality', 'mode', 'seed', 'watermark'].includes(name)) assign([name], value as MediaV2Value)
  }
  assign(['aspect_ratio', 'ratio'], input.ratio)
  assign(['generate_audio', 'audio'], input.audio)
  assign(['duration', 'seconds'], input.total_duration_seconds ?? input.duration_seconds)
  checkingTool = false
  for (const [name, value] of Object.entries(choice.humanParameters ?? {})) {
    if (name === 'seconds') assign(['duration', 'seconds'], value)
    else if (name === 'ratio') assign(['aspect_ratio', 'ratio'], value)
    else if (name === 'audio') assign(['generate_audio', 'audio'], value)
    else assign([name], value)
  }
  assign(['duration', 'seconds'], choice.requestedDuration)
  assign(['resolution'], choice.requestedResolution)
  if (Object.hasOwn(properties, 'prompt')) parameters.prompt = input.prompt
  if (Object.hasOwn(properties, 'count')) {
    if (parameters.count !== undefined && parameters.count !== 1) missing(['本次每件作品数量为1；批量请使用已准备的原生作品清单'])
    parameters.count = 1
  }
  const frames = input.frame_images ?? []
  const groups = [{ kind: 'image', paths: [...frames, ...input.reference_images ?? []] },
    { kind: 'video', paths: input.reference_videos ?? [] }, { kind: 'audio', paths: input.reference_audios ?? [] }] as const
  const supplied = groups.some(group => group.paths.length > 0)
  let requestedIntent: MediaV2Intent | undefined
  if (frames.length > 0) requestedIntent = 'frames'
  else if (supplied) requestedIntent = 'reference'
  if (choice.saved?.intent === 'text' && supplied || choice.saved?.intent === 'frames' && supplied && frames.length === 0
    || choice.saved?.intent === 'reference' && frames.length > 0) missing(['本次素材职责与已选创作用途冲突，请明确参考或首尾帧用途'])
  let intent = choice.saved?.intent ?? requestedIntent
  if (choice.saved?.intent === undefined && frames.length === 0 && supplied && typeof parameters.mode === 'string') {
    const selectedMode = parameters.mode, mode = object(properties.mode)
    if (mode !== undefined && valid(selectedMode, mode) && available(mode, selectedMode, parameters)) {
      const compatible = model.intents.filter(item => item.requires_assets
        && modeMatches(selectedMode, item.id, frames.length) === true)
      if (compatible.length === 1) intent = compatible[0]?.id
    }
  }
  if (intent === undefined && model.intents.some(item => item.id === 'text' && !item.requires_assets)) intent = 'text'
  if (intent === undefined && model.intents.length === 1) intent = model.intents[0]?.id
  const declaration = model.intents.find(item => item.id === intent)
  if (intent === undefined || declaration === undefined) missing(['素材用途（参考/首尾帧/处理）'])
  if (declaration.requires_assets && !supplied || intent !== 'text' && !supplied) missing(['当前创作用途所需的参考素材'])
  const materials = groups.flatMap((group) => {
    if (group.paths.length === 0) return []
    const roles = model.asset_fields.filter(field => field.media_kind === group.kind && field.max_items >= group.paths.length)
    if (roles.length !== 1) missing([`${group.kind}素材角色：${roles.map(role => role.name).join('/') || '当前型号不支持这些素材'}`])
    const role = roles[0]
    return role === undefined ? [] : [{ field: role.name, paths: group.paths }]
  })
  // Independent defaults such as quality are available when resolving a workflow's finite choices.
  for (const [name, raw] of Object.entries(properties)) {
    const schema = object(raw)
    if (name === 'mode' || parameters[name] !== undefined || schema === undefined
      || model.asset_fields.some(field => field.name === name) || schema.default === undefined) continue
    if (valid(schema.default as MediaV2Value, schema) && available(schema, schema.default as MediaV2Value, parameters)) {
      parameters[name] = schema.default as MediaV2Value
    }
  }
  const mode = object(properties.mode)
  if (mode !== undefined) {
    const candidates = Array.isArray(mode.enum) ? mode.enum : mode.const === undefined ? [] : [mode.const]
    const workflowModes = candidates.some(value => typeof value === 'string' && modeMatches(value, intent, frames.length) !== undefined)
    const compatible = candidates.filter((value): value is string => typeof value === 'string' && valid(value, mode)
      && (modeMatches(value, intent, frames.length) ?? (!workflowModes || parameters.mode === value))
      && available(mode, value, { ...parameters, mode: value })
      && materials.every(field => materialAvailable(model, field.field, field.paths.length, { ...parameters, mode: value })))
    if (parameters.mode === undefined) {
      if (typeof mode.default === 'string' && compatible.includes(mode.default)) parameters.mode = mode.default
      else if (compatible.length === 1 && compatible[0] !== undefined) parameters.mode = compatible[0]
      else missing(['mode'])
    } else if (typeof parameters.mode !== 'string' || !compatible.includes(parameters.mode)) missing(['mode'])
  }
  let changed = true
  while (changed) {
    changed = false
    for (const [name, raw] of Object.entries(properties)) {
      if (parameters[name] !== undefined || model.asset_fields.some(field => field.name === name)) continue
      const schema = object(raw)
      if (schema === undefined || !when(object(schema['x-ycapi-contract'])?.available_when, parameters)) continue
      const options = Array.isArray(schema.enum) ? schema.enum.filter(value => valid(value as MediaV2Value, schema)
        && available(schema, value as MediaV2Value, parameters)) : []
      let candidate: unknown
      if (Object.hasOwn(schema, 'const')) candidate = schema.const
      else if (Object.hasOwn(schema, 'default')) candidate = schema.default
      else if (options.length === 1) candidate = options[0]
      if (candidate !== undefined && valid(candidate as MediaV2Value, schema)
        && available(schema, candidate as MediaV2Value, parameters)) {
        parameters[name] = candidate as MediaV2Value; changed = true
      }
    }
  }
  const unresolved: string[] = []
  for (const [name, value] of Object.entries(parameters)) {
    const schema = object(properties[name])
    if (schema === undefined || !valid(value, schema) || !available(schema, value, parameters)) unresolved.push(name)
  }
  const required = new Set<unknown>(Array.isArray(model.parameters_schema.required) ? model.parameters_schema.required : [])
  for (const [name, raw] of Object.entries(properties)) if (object(object(raw)?.['x-ycapi-contract'])?.required === true) required.add(name)
  for (const name of required) {
    if (typeof name !== 'string') continue
    const schema = object(properties[name]), native = object(schema?.['x-ycapi-contract'])
    if (native?.available === false || !when(native?.available_when, parameters)) continue
    if (parameters[name] === undefined && !materials.some(field => field.field === name)) unresolved.push(name)
  }
  for (const field of model.asset_fields) {
    if (field.min_items > (materials.find(item => item.field === field.name)?.paths.length ?? 0)) unresolved.push(field.name)
  }
  for (const field of materials) if (!materialAvailable(model, field.field, field.paths.length, parameters)) unresolved.push(field.field)
  if (unresolved.length > 0) missing([...new Set(unresolved)])
  return { model, intent, parameters, materials }
}
