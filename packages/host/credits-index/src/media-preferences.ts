/** Private account/deployment media choices with atomic compare-and-swap publication. @module */
import { createHash } from 'node:crypto'
import { mkdir, open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { normalizeApiBaseUrl } from './api-url.ts'
import { CreativeError } from './creative-store.ts'
import type { ImageParams, ModelCapability, VideoParams } from './media.ts'
import type { MediaPreferenceSelection, MediaPreferences, NativeMediaPreferenceSelection } from './media-preferences-types.ts'
import type { MediaV2Value } from './media-v2-protocol.ts'
import { writePrivateState } from './private-state-file.ts'

const scalar = z.union([z.string().min(1).max(128), z.number().refine(value => !Object.is(value, -0)), z.boolean()])
const legacySelection = z.object({ model: z.string().min(1).max(256),
  parameters: z.record(z.string().max(32), scalar).refine(value => Object.keys(value).length <= 20) }).strict()
const privateField = new RegExp('^(?:prompt|negative_prompt|assets?|asset_ids?|client_asset_id|client_operation_id|quote_id|task_id|'
  + 'token|password|authorization|api_key|secret|file_path|local_path|reference_images?|reference_videos?|reference_audios?)$', 'iu')
const privateText = /\b(?:https?|file|data|blob):|^(?:\/|\\\\|[a-z]:[\\/]|~[\\/]|\.{1,2}[\\/])/iu
const transientIdentity = /^(?:ma_|mva_|asset[_:-]|task[_:-]|operation[_:-])|^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu

/** Bounded static JSON excludes prompts and transient material/credential identities at every depth. */
function nativeParameters(value: unknown): value is Readonly<Record<string, MediaV2Value>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  let nodes = 0
  const valid = (value: unknown, depth: number): boolean => {
    if (++nodes > 2048 || depth > 8) return false
    if (value === null || typeof value === 'boolean') return true
    if (typeof value === 'number') return Number.isFinite(value)
    if (typeof value === 'string') return value.length <= 4096 && !privateText.test(value)
      && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)
    if (Array.isArray(value)) return value.length <= 128 && value.every(item => valid(item, depth + 1))
    if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false
    const entries = Object.entries(value)
    return entries.length <= 64 && entries.every(([name, item]) => /^[A-Za-z][A-Za-z0-9_]{0,95}$/u.test(name)
      && !['__proto__', 'constructor', 'prototype'].includes(name) && !privateField.test(name) && valid(item, depth + 1))
  }
  return valid(value, 0) && Buffer.byteLength(JSON.stringify(value)) <= 16_384
}

/** New native choices remain distinguishable from the released scalar request vocabulary. */
export const nativeMediaPreferenceSelectionSchema = z.object({ schema_version: z.literal(1),
  model_version: z.string().min(1).max(256), intent: z.enum(['text', 'reference', 'frames', 'transform']).optional(),
  parameters: z.custom<Readonly<Record<string, MediaV2Value>>>(nativeParameters) }).strict()
  .transform((value): NativeMediaPreferenceSelection => ({ schema_version: value.schema_version,
    model_version: value.model_version, parameters: value.parameters,
    ...value.intent === undefined ? {} : { intent: value.intent } }))
/** Complete static choices validated at private-store and required request-snapshot boundaries. */
export const mediaPreferenceSelectionSchema = legacySelection.extend({ native: nativeMediaPreferenceSelectionSchema.optional() }).strict()
  .transform((value): MediaPreferenceSelection => ({ model: value.model, parameters: value.parameters,
    ...value.native === undefined ? {} : { native: value.native } }))
const document = z.object({ schema_version: z.literal(1), scope: z.string().regex(/^[a-f0-9]{64}$/u),
  image: legacySelection.nullable(), video: legacySelection.nullable() }).strict()
const successorDocument = z.object({ schema_version: z.literal(2), scope: z.string().regex(/^[a-f0-9]{64}$/u),
  image: mediaPreferenceSelectionSchema.nullable(), video: mediaPreferenceSelectionSchema.nullable() }).strict()
const put = z.object({ schema_version: z.union([z.literal(1), z.literal(2)]), expected_account_owner: z.string().regex(/^[a-f0-9]{64}$/u),
  expected_revision: z.string().regex(/^[a-f0-9]{64}$/u),
  image: mediaPreferenceSelectionSchema.nullable(), video: mediaPreferenceSelectionSchema.nullable() }).strict()

function invalid(message = '所选模型参数不合法，请按当前模型目录重新选择；尚未提交生成。'): never {
  throw new CreativeError('MEDIA_PARAMETERS_INVALID', 400, message)
}

function schemaObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function unboundStatic(value: MediaV2Value): boolean {
  if (typeof value === 'string') return !transientIdentity.test(value)
  if (Array.isArray(value)) return value.every(unboundStatic)
  return value === null || typeof value !== 'object' || Object.values(value).every(unboundStatic)
}

/** Validate provided static controls only; generation prompts and required material are supplied for each work. */
function staticSchema(value: MediaV2Value, schema: Record<string, unknown>, depth = 0): boolean {
  if (depth > 8 || Object.keys(schema).some(key => !['type', 'title', 'description', 'default', 'enum', 'const',
    'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength',
    'items', 'minItems', 'maxItems', 'properties', 'required', 'additionalProperties', 'minProperties', 'maxProperties',
    'x-ycapi-contract', 'x-media-native-shape'].includes(key))) return false
  if (schema.const !== undefined && JSON.stringify(value) !== JSON.stringify(schema.const)
    || schema.enum !== undefined && (!Array.isArray(schema.enum)
      || !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value)))) return false
  if (typeof value === 'string' && transientIdentity.test(value)
    && schema.const !== value && !(Array.isArray(schema.enum) && schema.enum.includes(value))) return false
  if (value === null) return schema.type === 'null'
  if (schema.type === 'string') return typeof value === 'string'
    && (schema.minLength === undefined || typeof schema.minLength === 'number' && value.length >= schema.minLength)
    && (schema.maxLength === undefined || typeof schema.maxLength === 'number' && value.length <= schema.maxLength)
  if (schema.type === 'boolean') return typeof value === 'boolean'
  if (schema.type === 'number' || schema.type === 'integer') return typeof value === 'number'
    && (schema.type !== 'integer' || Number.isSafeInteger(value))
    && (schema.minimum === undefined || typeof schema.minimum === 'number' && value >= schema.minimum)
    && (schema.maximum === undefined || typeof schema.maximum === 'number' && value <= schema.maximum)
    && (schema.exclusiveMinimum === undefined || typeof schema.exclusiveMinimum === 'number' && value > schema.exclusiveMinimum)
    && (schema.exclusiveMaximum === undefined || typeof schema.exclusiveMaximum === 'number' && value < schema.exclusiveMaximum)
    && (schema.multipleOf === undefined || typeof schema.multipleOf === 'number' && schema.multipleOf > 0 && Number.isInteger(value / schema.multipleOf))
  if (schema.type === 'array') {
    const item = schemaObject(schema.items)
    return Array.isArray(value) && item !== undefined && value.every((value: MediaV2Value) => staticSchema(value, item, depth + 1))
      && (schema.minItems === undefined || typeof schema.minItems === 'number' && value.length >= schema.minItems)
      && (schema.maxItems === undefined || typeof schema.maxItems === 'number' && value.length <= schema.maxItems)
  }
  if (schema.type === 'object') {
    const row = schemaObject(value), properties = schemaObject(schema.properties)
    const required = schema.required ?? []
    if (row === undefined || !Array.isArray(required) || required.length > 64
      || required.some(name => typeof name !== 'string' || !Object.hasOwn(row, name))
      || new Set(required).size !== required.length
      || schema.minProperties !== undefined && (typeof schema.minProperties !== 'number' || Object.keys(row).length < schema.minProperties)
      || schema.maxProperties !== undefined && (typeof schema.maxProperties !== 'number' || Object.keys(row).length > schema.maxProperties)) return false
    return Object.entries(row).every(([key, value]) => {
      const declared = properties !== undefined && Object.hasOwn(properties, key)
      const field = declared ? schemaObject(properties[key]) : schemaObject(schema.additionalProperties)
      if (field !== undefined) return staticSchema(value as MediaV2Value, field, depth + 1)
      return !declared && (schema.additionalProperties === undefined || schema.additionalProperties === true)
        && unboundStatic(value as MediaV2Value)
    })
  }
  return false
}

function staticAvailable(schema: Record<string, unknown>, value: MediaV2Value,
  parameters: Readonly<Record<string, MediaV2Value>>): boolean {
  const native = schemaObject(schema['x-ycapi-contract'])
  if (native === undefined) return schema['x-ycapi-contract'] === undefined
  const matches = (when: unknown): boolean => {
    if (when === undefined) return true
    const rules = schemaObject(when)
    return rules !== undefined && Object.entries(rules).every(([name, choices]) => Array.isArray(choices)
      && (!Object.hasOwn(parameters, name) || choices.includes(parameters[name])))
  }
  if (native.available === false || !matches(native.available_when)) return false
  if (native.options !== undefined) {
    if (!Array.isArray(native.options)) return false
    for (const raw of native.options) {
      const option = schemaObject(raw)
      if (option?.value === value && (option.available === false || !matches(option.available_when))) return false
    }
  }
  const quality = parameters.quality, byQuality = schemaObject(native.enum_values_by_quality)
  const allowed = typeof quality === 'string' ? byQuality?.[quality] : undefined
  return allowed === undefined || Array.isArray(allowed) && allowed.includes(value)
}

/**
 * Validate a static selection against one same-modality authorized model and complete specifications.
 * @param kind - Image or native video clip preferences.
 * @param value - Parsed static choices, or null to follow the platform.
 * @param models - Current-account authorized directory.
 */
export function validateMediaPreference(kind: 'image' | 'video', value: MediaPreferenceSelection | null, models: readonly ModelCapability[]): void {
  if (value === null) return
  const model = models.find(model => model.kind === kind && model.id === value.model)
  if (model === undefined) throw new CreativeError('MEDIA_MODEL_UNAVAILABLE', 409,
    '保存的模型当前不在你的可用目录中，请重新选择或跟随平台默认；尚未提交生成。')
  const fields = value.parameters
  if (value.native !== undefined) {
    const native = model.native, choice = nativeMediaPreferenceSelectionSchema.safeParse(value.native)
    if (model.execution !== 'media-v2' || native === undefined || !choice.success
      || Object.keys(fields).length !== 0
      || choice.data.intent !== undefined && !native.intents.some(intent => intent.id === choice.data.intent)) invalid()
    const properties = schemaObject(native.parameters_schema.properties), roles = new Set(native.asset_fields.map(field => field.name))
    if (properties === undefined || Object.entries(choice.data.parameters).some(([name, item]) => {
      const field = Object.hasOwn(properties, name) ? schemaObject(properties[name]) : undefined
      return roles.has(name) || field === undefined || !staticSchema(item, field)
        || !staticAvailable(field, item, choice.data.parameters)
    })) invalid()
    return
  }
  const menus: Record<string, readonly (string | number | boolean)[]> = {}
  let seed: boolean
  if (kind === 'image') {
    const params = model.params as ImageParams
    Object.assign(menus, { size: params.sizes, resolution: params.resolutions ?? [], quality: params.qualities,
      background: params.backgrounds, format: params.formats, moderation: params.moderations })
    seed = params.seed
    if (fields.count !== undefined && (typeof fields.count !== 'number' || !Number.isSafeInteger(fields.count)
      || fields.count < 1 || fields.count > params.maxCount)) invalid()
  } else {
    const params = model.params as VideoParams
    Object.assign(menus, { resolution: params.resolutions, ratio: params.ratios, mode: params.modes, quality: params.qualities ?? [],
      seconds: params.durations, size: params.specifications?.flatMap(item => item.size === undefined ? [] : [item.size]) ?? [] })
    seed = params.seed
    if (fields.audio !== undefined && (typeof fields.audio !== 'boolean'
      || !params.audioToggle && (params.audioOutput === 'unknown' || fields.audio !== params.audio))) invalid()
    if (fields.watermark !== undefined && (typeof fields.watermark !== 'boolean' || !params.watermark)) invalid()
  }
  for (const [name, value] of Object.entries(fields)) {
    if (name === 'seed') { if (!seed || typeof value !== 'number' || !Number.isSafeInteger(value)) invalid(); continue }
    if (name === 'count' && kind === 'image' || kind === 'video' && (name === 'audio' || name === 'watermark')) continue
    if (!Object.hasOwn(menus, name) || !menus[name]?.includes(value)) invalid()
  }
  const params = model.params as ImageParams | VideoParams
  const dimensions = ['size', 'resolution', 'seconds', 'ratio', 'quality', 'mode'] as const
  if (params.specifications !== undefined && !params.specifications.some(specification => dimensions.every(field =>
    fields[field] === undefined || fields[field] === specification[field]))) invalid()
  if (kind === 'video' && fields.seconds !== undefined && typeof fields.resolution === 'string') {
    const allowed = (params as VideoParams).durationByResolution?.[fields.resolution]
    if (allowed !== undefined && !allowed.includes(Number(fields.seconds))) invalid()
  }
}

function canonical(value: MediaPreferenceSelection | null): MediaPreferenceSelection | null {
  return value === null ? null : { model: value.model,
    parameters: Object.fromEntries(Object.entries(value.parameters).sort(([left], [right]) => left.localeCompare(right))),
    ...value.native === undefined ? {} : { native: { ...value.native, parameters: canonicalNative(value.native.parameters) } } }
}

function canonicalNative(value: Readonly<Record<string, MediaV2Value>>): Readonly<Record<string, MediaV2Value>> {
  const sort = (value: MediaV2Value): MediaV2Value => Array.isArray(value) ? value.map(sort)
    : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right)).map(([name, item]) => [name, sort(item)])) : value
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => [name, sort(value)]))
}

/**
 * Stable scope survives access-token renewal while isolating backend prefixes and accounts.
 * @param backend - Canonical configured API root.
 * @param accountId - Stable authenticated account ID.
 * @returns Opaque private preference key.
 */
export function mediaPreferencesScope(backend: string, accountId: string): string {
  return createHash('sha256').update(JSON.stringify([normalizeApiBaseUrl(backend), accountId])).digest('hex')
}

/** Private schema-2 successors retain released schema-1 files, login credentials and Session logs. */
export class MediaPreferencesStore {
  constructor(private readonly directory: string) {}

  /**
   * Read one account's choices without any remote access.
   * @param scope - Stable backend/account scope.
   * @returns Saved choices or an empty platform-following document.
   */
  async read(scope: string): Promise<MediaPreferences> {
    if (!/^[a-f0-9]{64}$/u.test(scope)) throw new Error('Invalid preference scope')
    let text: string, successor = true
    try {
      let handle
      try { handle = await open(join(this.directory, `${scope}.v2.json`), 'r') }
      catch (error) {
        if (!(error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
        successor = false
        handle = await open(join(this.directory, `${scope}.json`), 'r')
      }
      try {
        const maximum = successor ? 65_536 : 16_384
        const bytes = Buffer.alloc(maximum + 1)
        let length = 0
        while (length < bytes.length) {
          const result = await handle.read(bytes, length, bytes.length - length, length)
          if (result.bytesRead === 0) break
          length += result.bytesRead
        }
        if (length > maximum) throw new Error('Media preference file exceeds the read limit')
        text = bytes.subarray(0, length).toString('utf8')
      } finally { await handle.close() }
    } catch (error) {
      if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return this.result(scope, null, null)
      throw new CreativeError('MEDIA_PREFERENCES_UNAVAILABLE', 409, '暂时无法读取图片和视频偏好，请稍后重试；尚未提交生成。')
    }
    let parsed: ReturnType<typeof successorDocument.safeParse> | ReturnType<typeof document.safeParse> | undefined
    try { parsed = (successor ? successorDocument : document).safeParse(JSON.parse(text)) }
    catch (_invalidPrivatePreferences: unknown) { parsed = undefined }
    if (parsed?.success !== true || parsed.data.scope !== scope) throw new CreativeError('MEDIA_PREFERENCES_UNAVAILABLE', 409,
      '图片和视频偏好记录暂不可用，请重新保存偏好；尚未提交生成。')
    return this.result(scope, parsed.data.image, parsed.data.video, successor ? 2 : 1)
  }

  /**
   * Save only current authorized static controls, under an owner recheck and revision lock.
   * @param scope - Stable backend/account scope.
   * @param owner - Ephemeral current-login owner shown to the renderer.
   * @param value - Untrusted HTTP JSON.
   * @param models - Same-modality relay/pricing intersection.
   * @param current - Rechecks account identity before publication.
   * @returns Atomically committed choices and their new revision.
   */
  async save(
    scope: string, owner: string, value: unknown, models: readonly ModelCapability[], current: () => Promise<void>,
  ): Promise<MediaPreferences> {
    const parsed = put.safeParse(value)
    if (!parsed.success) invalid()
    if (parsed.data.schema_version === 1 && (parsed.data.image?.native !== undefined || parsed.data.video?.native !== undefined)) invalid()
    if (parsed.data.expected_account_owner !== owner) throw new CreativeError('ACCOUNT_CHANGED', 409, '登录状态已变化，请刷新后重新选择。')
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    return withFileLock(join(this.directory, `${scope}.json`), async () => {
      await current()
      const previous = await this.read(scope)
      if (previous.revision !== parsed.data.expected_revision) throw new CreativeError('MEDIA_PREFERENCES_CONFLICT', 409,
        '图片和视频偏好已在另一窗口变化，请刷新后重新选择。')
      if (parsed.data.schema_version === 1) {
        let successor = false
        try { successor = (await stat(join(this.directory, `${scope}.v2.json`))).isFile() }
        catch (error) { if (!(error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error }
        if (successor) throw new CreativeError('MEDIA_PREFERENCES_CONFLICT', 409,
          '图片和视频偏好已升级，请使用新版客户端修改；原偏好保留。')
      }
      if (JSON.stringify(canonical(previous.image)) !== JSON.stringify(canonical(parsed.data.image))) {
        validateMediaPreference('image', parsed.data.image, models)
      }
      if (JSON.stringify(canonical(previous.video)) !== JSON.stringify(canonical(parsed.data.video))) {
        validateMediaPreference('video', parsed.data.video, models)
      }
      const next = this.result(scope, parsed.data.image, parsed.data.video, 2)
      await current()
      await writePrivateState(join(this.directory, `${scope}.v2.json`), JSON.stringify({ schema_version: 2, scope,
        image: next.image, video: next.video }) + '\n')
      return next
    })
  }

  private result(scope: string, image: MediaPreferenceSelection | null, video: MediaPreferenceSelection | null,
    formatVersion: 1 | 2 = 1): MediaPreferences {
    const body = { schema_version: 1 as const, scope, image: canonical(image), video: canonical(video) }
    return { ...body, revision: createHash('sha256').update(JSON.stringify({ ...body, schema_version: formatVersion })).digest('hex') }
  }
}
