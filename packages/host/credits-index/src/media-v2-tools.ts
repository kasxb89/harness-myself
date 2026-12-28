/** Model-facing typed media operations use the same persisted receipts as the creation UI. @module */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { JobId, JobOutcome } from '@deepseek-ai/dsh-jobs'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { MediaV2Client, MediaV2Error, mediaV2Failure, type MediaV2FailureStage, type MediaV2Account, type MediaV2Record, type MediaV2UploadSource, type MediaV2PlanOrigin, type MediaV2PlanTarget } from './media-v2-client.ts'
import { mediaV2TaskComplete, type MediaV2Model } from './media-v2-protocol.ts'
import { mediaHumanRequestParametersOf, mediaRequestSelectionOf } from './media-request-selection.ts'
import { hasCurrentHumanRequest, videoGenerationIntentOf, type VideoGenerationIntent } from './video-generation-intent.ts'
import { prepareAutomaticVideo, type AutomaticVideoChoice, type AutomaticVideoInput, type AutomaticVideoResult } from './native-video-auto.ts'
import { CreativeError } from './creative-store.ts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { MediaV2Value } from './media-v2-protocol.ts'

/** Existing account, file authorization and configured polling used by native tools. */
export interface MediaV2ToolOptions {
  client: MediaV2Client
  pollIntervalMs: number
  /** Known image tasks use this cadence; omission preserves the shared interval for existing callers. */
  imagePollIntervalMs?: number
  taskTimeoutMs: number
  capture(signal: AbortSignal): Promise<MediaV2Account>
  /** Check the same finished work before any new catalog, default or upload work. */
  automaticVideoWork?(exec: ToolRunContext, account: MediaV2Account, workId?: string):
  Promise<{ workId: string; originalOperationId?: string; existing?: Record<string, unknown> }>
  /** Resolve an authorized native model once; absence leaves the existing H3/legacy path intact. */
  automaticVideoChoice?(exec: ToolRunContext, input: AutomaticVideoInput): Promise<AutomaticVideoChoice | undefined>
  /** Validate the exact local plan/target against this captured account, actual chat and workspace. */
  resolvePlan?(exec: ToolRunContext, planId: string, target: MediaV2PlanTarget, accountOwner: string): Promise<MediaV2PlanOrigin>
  /** Bind native finished-video coverage; an occupied work returns its original recovery coordinates. */
  prepareVideoWork?(exec: ToolRunContext, account: MediaV2Account, record: MediaV2Record,
    workId?: string, currentModel?: MediaV2Model): Promise<{ record: MediaV2Record } | { existing: Record<string, unknown> }>
  /** Runs inside the client's never-submitted quotation fence, before any task POST. */
  admitVideoWork?(exec: ToolRunContext, account: MediaV2Account, record: MediaV2Record,
    intent: VideoGenerationIntent | undefined): Promise<Record<string, unknown> | undefined>
  readAsset(path: string, exec: ToolRunContext, maximum: number): Promise<{ filename: string; mime: string } & MediaV2UploadSource>
}
declare module '@deepseek-ai/dsh-jobs/view' { interface JobKindMap { 'media-runtime': 'media-runtime' } }
const output = { schema: { type: 'object' as const, properties: {}, additionalProperties: true },
  render: (_args: unknown, value: Record<string, unknown>) => [{ type: 'text' as const, text: JSON.stringify(value) }] }
function failure(error: unknown, stage: MediaV2FailureStage = 'operation'): Record<string, unknown> {
  if (error instanceof CreativeError && error.code === 'SPECIFICATION_REQUIRED') return {
    status: 'needs_clarification', code: error.code, stage, message: error.message,
  }
  const observed = mediaV2Failure(error, stage)
  return { status: 'unconfirmed', code: observed.code, stage: observed.stage, message: observed.message }
}
class ExistingVideoWork extends Error {
  constructor(readonly result: Record<string, unknown>) { super('Original finished work retained'); this.name = 'ExistingVideoWork' }
}
/** One identity per human-requested work, independent of model tool-call retries. */
function operationUUID(exec: ToolRunContext, parts: readonly string[]): string {
  const session = exec.agent?.session
  if (!hasCurrentHumanRequest(exec)) throw new MediaV2Error('human_request_required', '本轮没有新的用户创作请求；可查询原任务，不能自动新建生成。', 400)
  if (session === undefined) throw new MediaV2Error('auth_required', '请从工作区聊天发起媒体操作。', 401)
  const source = videoGenerationIntentOf(exec)?.grant.sourceSeq
  if (source === undefined) throw new MediaV2Error('invalid_request', '无法确认当前真人请求，尚未提交媒体操作。', 400)
  const raw = createHash('sha256').update(JSON.stringify([session.id, source, ...parts])).digest('hex')
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-4${raw.slice(13, 16)}-8${raw.slice(17, 20)}-${raw.slice(20, 32)}`
}
function result(record: MediaV2Record): Record<string, unknown> {
  const count = record.quote?.parameters.count ?? record.request.parameters.count ?? 1
  const completed = record.task !== undefined && (count === 1 || record.quote?.batch !== undefined)
    && mediaV2TaskComplete(record.task, record.quote?.batch)
  const unconfirmedBatch = (count !== 1 || record.quote?.batch !== undefined || record.task?.batch !== undefined)
    && record.task?.status === 'succeeded' && !completed
  const refunded = record.task?.financial_resolution !== undefined
  let state = unconfirmedBatch ? 'unconfirmed' : record.task?.status ?? record.state
  let message = completed ? '原任务已完成，全部产物保留；查询不会重新生成。'
    : '已保留原操作编号；已受理或未知时只查询原任务，不要重新报价另建操作或改用其他模型。'
  if (refunded) {
    if (!completed) state = 'refunded'
    if (record.task?.status === 'failed' && record.task.is_final) {
      message = '原任务已结束，额度已按原资金来源返还；原记录和已有产物保留。'
    } else {
      message = completed ? '原任务已完成，全部产物保留；额度已按原资金来源返还。'
        : '额度已按原资金来源返还，上游结果仍未确认；已保留原任务，不会自动重新生成。'
    }
  }
  return { status: state, ...refunded ? { code: 'MEDIA_PLATFORM_REFUNDED' } : {}, client_operation_id: record.request.client_operation_id,
    ...record.video_work === undefined ? {} : { work_id: record.video_work.workIds[0], work_ids: record.video_work.workIds },
    model: record.request.model, intent: record.request.intent,
    ...record.origin === undefined ? {} : { origin: record.origin }, ...record.quote === undefined ? {} : { quote: record.quote },
    ...record.task === undefined ? {} : { task: record.task },
    ...record.saved === undefined ? {} : { paths: record.saved.map(item => item.path) },
    message }
}
/** Detach the already validated native selection into the model-tool JSON output. */
function toolParameters(values: Readonly<Record<string, MediaV2Value>>): Record<string, JsonValue> {
  const copy = (value: MediaV2Value): JsonValue => {
    if (Array.isArray(value)) return value.map((item: MediaV2Value) => copy(item))
    if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, copy(item)]))
    return value
  }
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [name, copy(value)]))
}
/**
 * Register reversible native tools and account-owned original-task background jobs.
 * @param ctx - Owning injected plugin context.
 * @param options - The existing account controller and native runtime dependencies.
 * @returns The same lifecycle-owned native execution entry for high-level chat video dispatch and recovery.
 */
export function registerMediaV2Tools(ctx: Context, options: MediaV2ToolOptions): {
  automaticVideo(exec: ToolRunContext, input: AutomaticVideoInput, existingOnly?: boolean): Promise<AutomaticVideoResult | undefined>
} {
  const lifetime = new AbortController(), producers = new Set<Promise<JobOutcome>>(), active = new Map<string, JobId>()
  ctx.effect(() => async () => { lifetime.abort(); await Promise.allSettled([...producers]) }, 'credits-index: native media background producers')
  const resolvePlan = async (
    exec: ToolRunContext, account: MediaV2Account, planId: string, target: MediaV2PlanTarget,
  ): Promise<MediaV2PlanOrigin> => {
    if (options.resolvePlan === undefined) throw new MediaV2Error('plan_access_denied', '当前创作计划关联不可用，请保留原计划和操作编号。', 403)
    let origin: MediaV2PlanOrigin
    try { origin = await options.resolvePlan(exec, planId, target, account.owner) }
    catch { throw new MediaV2Error('plan_access_denied', '无法核对当前账号、聊天的创作计划或目标，请先查询原计划。', 403) }
    const actualTarget = { ...origin.shotIds === undefined ? {} : { shotIds: origin.shotIds },
      ...origin.assetId === undefined ? {} : { assetId: origin.assetId } }
    if (origin.planId !== planId || origin.sessionId !== exec.agent?.session.id
      || origin.workspaceRoot !== exec.agent.session.header.cwd || !isDeepStrictEqual(actualTarget, target)) {
      throw new MediaV2Error('plan_access_denied', '创作计划与当前聊天或目标不匹配，请保留原操作。', 403)
    }
    return { planId, sessionId: origin.sessionId, workspaceRoot: origin.workspaceRoot, ...target }
  }
  const validateRecord = async (
    exec: ToolRunContext, account: MediaV2Account, record: MediaV2Record, admission = false,
  ): Promise<void> => {
    const origin = record.origin
    if (origin === undefined) return
    if (record.owner !== account.owner || origin.sessionId !== exec.agent?.session.id
      || origin.workspaceRoot !== exec.agent.session.header.cwd) {
      throw new MediaV2Error('plan_access_denied', '原媒体操作不属于当前账号、聊天或工作区，不能读取或提交。', 403)
    }
    // A plan may change after acceptance. Its original receipt and outputs remain recoverable.
    if (admission) await resolvePlan(exec, account, origin.planId,
      { ...origin.shotIds === undefined ? {} : { shotIds: origin.shotIds },
        ...origin.assetId === undefined ? {} : { assetId: origin.assetId } })
  }
  const start = async (exec: ToolRunContext, id: string): Promise<Record<string, unknown>> => {
    const jobs = ctx.get('jobs'), agent = exec.agent
    const workIntent = videoGenerationIntentOf(exec)
    if (jobs === undefined || agent === undefined) throw new MediaV2Error('jobs_unavailable', '后台任务服务未就绪，尚未提交生成。', 503)
    const account = await options.capture(exec.signal), key = `${account.owner}:${id}`
    let original = await options.client.record(account, id)
    await validateRecord(exec, account, original, original.state === 'quoted' && original.task === undefined)
    if (original.state === 'quoted' && original.task === undefined && options.prepareVideoWork !== undefined) {
      const prepared = await options.prepareVideoWork(exec, account, original)
      if ('existing' in prepared) return prepared.existing
      original = prepared.record
    }
    const previous = active.get(key)
    if (previous !== undefined) return { status: 'background', job_id: previous, client_operation_id: id,
      ...original.origin === undefined ? {} : { origin: original.origin }, message: '原任务已在后台运行，请使用原 job_output，不会重复生成。' }
    const jobId = jobs.start({ kind: 'media-runtime', owner: agent.id, label: '媒体生成与处理', readMode: 'background', backgroundReadConcludesTurn: false,
      run: (job) => {
        const abort = new AbortController()
        const signal = AbortSignal.any([abort.signal, lifetime.signal, AbortSignal.timeout(options.taskTimeoutMs)])
        const done = (async (): Promise<JobOutcome> => {
          try {
            job.updateProgress('提交原媒体操作')
            const context = { ...exec, signal }
            let record = await options.client.record(account, id)
            const admission = record.state === 'quoted' && record.task === undefined
            await validateRecord(context, account, record, admission)
            record = admission ? await options.client.submit(account, id, signal, async (candidate) => {
              const existing = await options.admitVideoWork?.(context, account, candidate, workIntent)
              if (existing !== undefined) throw new ExistingVideoWork(existing)
            }) : await options.client.query(account, id, signal)
            if (record.task === undefined) return { status: 'failed', detail: 'MEDIA_QUOTE_REQUIRES_CONFIRMATION',
              result: JSON.stringify({ ...result(record), message: '原报价已恢复，尚无生成任务。请核对这份原报价；明确提交时只使用原 client_operation_id，不另建报价或轮询未生成任务。' }) }
            while (record.task?.is_final !== true && record.task?.financial_resolution === undefined) {
              job.updateProgress(record.task?.status === 'running' ? '生成或处理中' : '等待原任务结果')
              await delay(record.task?.kind === 'image' ? options.imagePollIntervalMs ?? options.pollIntervalMs
                : options.pollIntervalMs, undefined, { signal })
              await validateRecord(context, account, record)
              record = await options.client.query(account, id, signal)
            }
            if (mediaV2TaskComplete(record.task, record.quote?.batch)) {
              job.updateProgress(`保存全部 ${record.task.artifacts.length} 项原产物`)
              await validateRecord(context, account, record)
              record = await options.client.saveArtifacts(account, id, signal)
            }
            return { status: record.task !== undefined && mediaV2TaskComplete(record.task, record.quote?.batch) ? 'completed' : 'failed', result: JSON.stringify(result(record)) }
          } catch (error) {
            if (error instanceof ExistingVideoWork) return { status: 'failed', detail: 'ORIGINAL_VIDEO_WORK_RETAINED',
              result: JSON.stringify(error.result) }
            return { status: abort.signal.aborted || lifetime.signal.aborted ? 'killed' : 'failed',
              detail: 'MEDIA_OPERATION_UNCONFIRMED', result: JSON.stringify({ ...failure(error, 'query'), client_operation_id: id }) }
          }
        })()
        producers.add(done)
        void done.finally(() => { producers.delete(done); active.delete(key) })
        return { cancel: () => { abort.abort() }, done }
      } })
    active.set(key, jobId)
    return { status: 'background', job_id: jobId, client_operation_id: id,
      ...original.origin === undefined ? {} : { origin: original.origin },
      message: '媒体任务已在后台处理，使用原 job_output 查看结果并展示全部返回路径；停止本地等待不会取消上游，不能重复生成。' }
  }
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'list_media_models_v2',
    description: 'Read executable native image/video/audio generation and processing models, exact operation intents, complete recursive JSON schemas, finite selection_constraints, conditions, asset roles/limits and indicative pricing. This is free. For a complex native-media request, load yunshu-media-agent to coordinate the existing tools and retained plan; a simple request needs no extra planning round. Use this path for motion replication, reference video, lip-sync/avatar, super-resolution, layer decomposition and other native controls not declared by legacy image/video tools. Ordinary mode/quality values remain distinct from text/reference/frames/transform intent. Never discover support through a paid trial. Without model, return a compact overview. Then call again with the exact model ID for its full typed schema and conditions before selecting parameters; preserve nested objects, arrays, ordered frames and declared values exactly, and follow all required/conditional fields; do not put every model schema into chat context. Optional chat_preferences contains only this human request’s saved image/video choices. A choice.native carries its original typed parameters, model_version and optional intent; preserve its native field names and array order, while supplied materials and prompts belong only to this work. Never merge those fields with legacy scalar aliases or re-read later preferences for an already captured request. For new work, obtain the current model_version from exact details and check the retained choices against it; an older saved version does not authorize a quote or justify dropping selected values. Optional human_parameters separates this human request’s explicit image/video output requirements from saved choices. Its normalized size/ratio/seconds hints take precedence over saved defaults, but are not native field names: map them only through the exact current schema, retain unsupported or conflicting requirements as a clarification, and never copy aliases blindly into parameters. Explicit new user requirements take precedence; saved preferences are candidates, not native-schema validation. Read the exact current model schema and map only its supported fields without forcing unsupported preference parameters. Follow with upload_media_asset for real materials and quote_media_operation for exact product credits.',
    parameters: { kind: { type: 'string', enum: ['image', 'video', 'audio'] }, model: { type: 'string' } }, output,
    async execute(args, exec): Promise<Record<string, unknown>> {
      try { const catalog = await options.client.catalog(await options.capture(exec.signal), exec.signal)
        const models = catalog.models.filter(model => (args.kind === undefined || model.kind === args.kind)
          && (args.model === undefined || model.id === args.model))
        if (args.model !== undefined && models.length === 0) throw new MediaV2Error('model_not_available', '当前账号没有这个型号，请保留所选型号并核对目录。', 404)
        const snapshot = mediaRequestSelectionOf(exec)
        const humanParameters = { image: mediaHumanRequestParametersOf(exec, 'image', []),
          video: mediaHumanRequestParametersOf(exec, 'video', []) }
        const hasHumanParameters = Object.keys(humanParameters.image).length > 0 || Object.keys(humanParameters.video).length > 0
        return { status: 'listed', ...catalog, details_included: args.model !== undefined,
          ...snapshot === undefined ? {} : { chat_preferences: snapshot.state === 'selected'
            ? { state: 'selected', image: snapshot.image, video: snapshot.video } : { state: 'unavailable', code: snapshot.code } },
          ...hasHumanParameters ? { human_parameters: humanParameters } : {},
          models: args.model !== undefined ? models : models.map(model => ({ id: model.id, display_name: model.display_name,
            kind: model.kind, model_version: model.model_version, enabled: model.enabled,
            ...model.description === undefined ? {} : { description: model.description },
            intents: model.intents, pricing: model.pricing, read_details: { tool: 'list_media_models_v2', model: model.id } })) } }
      catch (error) { return failure(error, 'catalog') }
    },
  })), 'credits-index: V2 media catalog tool')
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'upload_media_asset',
    description: 'Upload one real current-chat image or readable workspace image/video/audio as exact original bytes for a V2 model. Read the exact model details first; field is the declared material role receiving this file. Host intersects the server, role and deployment size limits; large authorized workspace files stream without a whole-file memory buffer. Model-specific probing and immutable SHA are performed by the server. Do not supply URLs, old ma_ IDs, invented metadata or unrelated attachments. A repeated call for the same actual human request/model/path recovers the same original upload without another POST. After an unknown upload, preserve client_asset_id and use this same call to query its receipt; do not change the path or create a fresh ID.',
    parameters: { model: { type: 'string', required: true }, path: { type: 'string', required: true }, field: { type: 'string' }, client_asset_id: { type: 'string' } }, output,
    async execute(args, exec): Promise<Record<string, unknown>> {
      let id = args.client_asset_id
      try {
        id ??= operationUUID(exec, ['asset', args.model, args.path])
        const account = await options.capture(exec.signal)
        const asset = args.client_asset_id === undefined
          ? await options.client.upload(account,
            { model: args.model, clientAssetId: id, ...args.field === undefined ? {} : { field: args.field },
              ...await options.readAsset(args.path, exec,
                await options.client.uploadLimit(account, args.model, exec.signal, args.field)) }, exec.signal)
          : await options.client.assetByClientId(account, id, args.model, exec.signal)
        return { status: 'ready', asset }
      } catch (error) { return { ...failure(error, 'upload'), client_asset_id: id, model: args.model } }
    },
  })), 'credits-index: V2 original reference tool')
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'quote_media_operation',
    description: 'Obtain an exact free native-media quote before generation. Read list_media_models_v2, preserve every selected field and ordered asset ID, and supply the declared intent. Reference/frames/transform with missing materials is rejected; never substitute text. Parameters contain only fields declared by the exact model schema, including nested objects, arrays, null or prompt only when that schema accepts them. Preserve recursive structure, array order and values; do not stringify objects, flatten frames, truncate arrays or invent fields. Check model selection_constraints, conditions and material constraints before quoting; an unsupported reference remains a reference error, never text fallback. Asset bindings are separate exact field -> ordered asset_id arrays, including singleton fields. Omit client_operation_id for the first quote: Host assigns one stable operation for this actual human request/model/work_key. Repeated calls recover the original record even with a different tool-call ID. Reuse that ID for quote correction, generation and recovery. work_key identifies a concrete separately requested output, not an attempt counter; native count belongs in parameters. Do not invent another work_key to retry an unknown or accepted task. Optional plan_id plus ordered shot_ids or asset_id binds the local record to the actual owned plan; targets are mutually exclusive. This local binding never enters upstream JSON. Keep the original binding with an explicit operation ID; do not attach an existing unbound operation to a plan. No generation or wallet reservation occurs here.',
    parameters: { model: { type: 'string', required: true }, model_version: { type: 'string', required: true },
      intent: { type: 'string', enum: ['text', 'reference', 'frames', 'transform'], required: true },
      parameters: { type: 'object', properties: {}, additionalProperties: true, required: true },
      assets: { type: 'object', properties: {}, additionalProperties: true, required: true },
      client_operation_id: { type: 'string' }, work_key: { type: 'string' }, plan_id: { type: 'string' },
      work_id: { type: 'string', description: 'Host-issued finished-video work_id from prepare_video_works. Reuse it for the same work across native or legacy routes. A native batch covers its complete count from this starting work; images do not consume finished-video work ids.' },
      shot_ids: { type: 'array', items: { type: 'string' } }, asset_id: { type: 'string' },
      reconfirm_price: { type: 'boolean', description: 'Only after the human explicitly asks to reconfirm the original price. Requires the original client_operation_id; never set automatically after failure or unknown status.' } }, output,
    async execute(args, exec): Promise<Record<string, unknown>> {
      let id: string | undefined
      try {
        if (!hasCurrentHumanRequest(exec)) throw new MediaV2Error('human_request_required', '本轮没有新的用户创作请求，请查询原任务。', 400)
        if (args.reconfirm_price === true && args.client_operation_id === undefined) {
          throw new MediaV2Error('invalid_request', '重新核价必须使用原操作编号，请先核对原报价。', 400)
        }
        if (args.plan_id === undefined && (args.shot_ids !== undefined || args.asset_id !== undefined)
          || args.plan_id !== undefined && args.plan_id.trim() === '' || args.asset_id !== undefined && args.asset_id.trim() === ''
          || args.shot_ids !== undefined && (args.shot_ids.length < 1 || args.shot_ids.length > 256
            || args.shot_ids.some(id => id.trim() === '') || new Set(args.shot_ids).size !== args.shot_ids.length)
          || args.shot_ids !== undefined && args.asset_id !== undefined) {
          throw new MediaV2Error('invalid_request', '创作计划、镜头或素材目标无效，尚未报价或生成。', 400)
        }
        const account = await options.capture(exec.signal)
        const origin = args.plan_id === undefined ? undefined : await resolvePlan(exec, account, args.plan_id,
          { ...args.shot_ids === undefined ? {} : { shotIds: args.shot_ids },
            ...args.asset_id === undefined ? {} : { assetId: args.asset_id } })
        id = args.client_operation_id ?? operationUUID(exec, ['operation', args.model, args.work_key ?? 'primary',
          ...args.work_id === undefined ? [] : ['video-work', args.work_id],
          ...origin === undefined ? [] : [JSON.stringify(origin)]])
        let record = await options.client.quote(account, { client_operation_id: id, model: args.model,
          model_version: args.model_version, intent: args.intent, parameters: args.parameters, assets: args.assets }, exec.signal, origin,
        args.reconfirm_price === true ? { reconfirmPrice: true } : undefined)
        if (record.state === 'quoted' && record.task === undefined && options.prepareVideoWork !== undefined) {
          const prepared = await options.prepareVideoWork(exec, account, record, args.work_id)
          if ('existing' in prepared) return prepared.existing
          record = prepared.record
        }
        return result(record)
      } catch (error) { return { ...failure(error, 'quote'), ...id === undefined ? {} : { client_operation_id: id } } }
    },
  })), 'credits-index: V2 exact quote tool')
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'generate_media_operation',
    description: 'Submit the exact quoted V2 media operation requested by the human, once. Supply only its original client_operation_id; this cannot change the model, references or parameters. Accepted/unknown original records are queried, never resubmitted. A normal pending task returns immediately: use query_media_operation at measured intervals and present all real returned paths. Do not call another generator, provider or new work_key to wait for this result. Every requested output remains part of this original operation, including GIF/layers/processed video.',
    parameters: { client_operation_id: { type: 'string', required: true } }, output,
    async execute(args, exec): Promise<Record<string, unknown>> {
      try {
        if (!hasCurrentHumanRequest(exec)) throw new MediaV2Error('human_request_required', '本轮没有新的用户创作请求，请查询原任务。', 400)
        return await start(exec, args.client_operation_id)
      } catch (error) { return { ...failure(error, 'submit'), client_operation_id: args.client_operation_id } }
    },
  })), 'credits-index: V2 receipt-first generation tool')
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'query_media_operation',
    description: 'Read the exact original V2 operation/task and save every original output when ready. This never generates media. Supply the original client_operation_id from this chat’s quote, generation or job_output receipt, or the owned creation plan’s native_operations. Without an ID, return id_required with query guidance only; do not infer the latest operation or list another chat’s receipts. Pending, unknown, 404, timeout and partial downloads retain the operation; recover again with the same ID rather than resubmitting. GIF remains animated, vectors are files and every layer/output is returned. No first-output slicing.',
    parameters: { client_operation_id: { type: 'string', description: 'Exact original V2 operation UUID. Omit only to receive guidance for recovering the original ID; no task is selected or queried.' } }, output,
    async execute(args, exec): Promise<Record<string, unknown>> {
      const id = args.client_operation_id
      if (id === undefined || id.trim() === '') return {
        status: 'id_required', code: 'client_operation_id_required', stage: 'query',
        safe_action: { tool: 'query_media_operation', required_fields: ['client_operation_id'] },
        message: '缺少原操作编号。请从本聊天原报价、生成或 job_output 回执取得 client_operation_id；已关联计划时读取原 get_creation_plan.native_operations 逐项核对，再用原编号查询。本次未查询或生成任何任务；不要猜测最新任务、重新报价或改用其他模型。',
      }
      try {
        const account = await options.capture(exec.signal)
        const original = await options.client.record(account, id)
        await validateRecord(exec, account, original)
        let record = await options.client.query(account, id, exec.signal)
        if (record.task !== undefined && mediaV2TaskComplete(record.task, record.quote?.batch)) {
          await validateRecord(exec, account, record)
          record = await options.client.saveArtifacts(account, id, exec.signal)
        }
        return result(record)
      } catch (error) { return { ...failure(error, 'query'), client_operation_id: id } }
    },
  })), 'credits-index: V2 original result query tool')
  return {
    async automaticVideo(exec, input, existingOnly = false) {
      if (options.automaticVideoChoice === undefined || options.automaticVideoWork === undefined) return undefined
      let operationId: string | undefined
      let workId: string | undefined
      let uploading = false
      try {
        if (!hasCurrentHumanRequest(exec)) throw new MediaV2Error('human_request_required', '请查询原视频编号；本轮没有新的创作请求。', 400)
        const account = await options.capture(exec.signal)
        const work = await options.automaticVideoWork(exec, account, input.work_id)
        workId = work.workId
        const present = (value: Record<string, unknown>, record?: MediaV2Record): AutomaticVideoResult => ({
          ...value, status: String(value.status), message: String(value.message),
          ...value.work_id === undefined ? { work_id: work.workId } : {},
          ...record === undefined ? {} : { model: record.request.model, native_parameters: toolParameters(record.request.parameters),
            ...record.quote === undefined ? {} : { estimated_credits: record.quote.credits,
              estimated_total_cny: record.quote.retail_cny } },
        })
        // This check precedes all current defaults, catalogs and material uploads.
        if (work.originalOperationId !== undefined) {
          operationId = work.originalOperationId
          return present(await start(exec, operationId), await options.client.record(account, operationId))
        }
        // A high-level work keeps one identity even when its quote response was lost before work admission.
        const id = operationUUID(exec, ['automatic-video-work', work.workId])
        let original: MediaV2Record | undefined
        try { original = await options.client.record(account, id) }
        catch (error) {
          // Only absence from the private local journal is a new work. Remote 404 is never this permission.
          if (!(error instanceof MediaV2Error) || error.code !== 'operation_unknown' || error.status !== 404) throw error
        }
        if (original !== undefined) {
          operationId = id
          return present(await start(exec, id), original)
        }
        if (existingOnly) return undefined
        if (work.existing !== undefined) return present(work.existing)
        const choice = await options.automaticVideoChoice(exec, input)
        if (choice === undefined) return undefined
        const prepared = prepareAutomaticVideo(choice, input), assets: Record<string, string[]> = {}
        for (const material of prepared.materials) for (const path of material.paths) {
          const field = prepared.model.asset_fields.find(item => item.name === material.field)
          const maximum = Math.min(choice.catalog.capabilities.max_upload_bytes ?? 50 * 1024 * 1024,
            typeof field?.constraints.max_bytes === 'number' ? field.constraints.max_bytes : Number.MAX_SAFE_INTEGER)
          const uploadId = operationUUID(exec, ['asset', choice.model.id, path])
          uploading = true
          const asset = await options.client.upload(account, { model: choice.model.id, clientAssetId: uploadId, field: material.field,
            ...await options.readAsset(path, exec, maximum) }, exec.signal)
          const bound = assets[material.field] ?? []
          bound.push(asset.asset_id)
          assets[material.field] = bound
        }
        operationId = id
        let record = await options.client.quote(account, { client_operation_id: id, model: choice.model.id,
          model_version: choice.model.model_version, intent: prepared.intent, parameters: prepared.parameters, assets }, exec.signal)
        if (options.prepareVideoWork !== undefined) {
          const binding = await options.prepareVideoWork(exec, account, record, work.workId, choice.model)
          if ('existing' in binding) return present(binding.existing)
          record = binding.record
        }
        return present(await start(exec, id), record)
      } catch (error) {
        if (error instanceof CreativeError) return { status: 'failed', code: error.code, message: error.message }
        const observed = mediaV2Failure(error, 'operation')
        return { code: observed.code, message: observed.message, status: operationId === undefined && !uploading ? 'failed' : 'unconfirmed',
          ...operationId === undefined ? {} : { client_operation_id: operationId },
          ...workId === undefined ? {} : { work_id: workId } }
      }
    },
  }
}
