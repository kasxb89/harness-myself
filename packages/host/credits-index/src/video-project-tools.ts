/** Model tools for durable long-video generation and sandboxed local editing. @module */

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JobActionRequired, JobHandle, JobId, JobOutcome } from '@deepseek-ai/dsh-jobs'
import type { Session } from '@deepseek-ai/dsh-session'
import { prepareVideoProject, publishVideoOutput, readVideoProject, recoverVideoProjectOutputs, resolveVideoOutputDirectory, runVideoProject, videoProjectFailure, VideoProjectError } from './video-project.ts'
import type { VideoProjectManifest } from './video-project.ts'
import type { VideoProjectOptions, VideoProjectProvider } from './video-project-types.ts'
import { CreativeError, type CreativeOperation } from './creative-store.ts'
import { creativeOwner } from './creative-tools.ts'
import { resolveCreationVideoInput } from './creation-plan-execution.ts'
import { artifactOriginOf } from './artifact-origin.ts'
import { videoGenerationIntentOf, videoModelChoiceCancelled } from './video-generation-intent.ts'
import { canonicalMediaModelId } from './media-request-selection.ts'
import { chatVideoResolution, DEFAULT_CHAT_VIDEO_MODEL } from './video-model-choice.ts'
import { VideoSubmissionRejection } from './video-submission-result.ts'
import { mediaFilename } from './media-filename.ts'
import { VIDEO_REQUEST_GUIDANCE } from './creation-workflows.ts'
import type { VideoWorkBatch, VideoWorkClaim } from './video-work-store.ts'
import { appendChatVideoWorks, claimChatVideoWork, existingVideoWorkResult, prepareChatVideoWorks, settleVideoWorkPreparation } from './video-work-execution.ts'
import { captureChatVideoBalanceStop, type ChatVideoBalanceStop } from './chat-video-balance-stop.ts'
import { videoSubmissionRevision } from './video-balance-retry.ts'
import { registerReferenceVideoInspection } from './reference-video-inspection.ts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { MEDIA_FINANCIAL_RESOLUTION_OUTPUT_SCHEMA, mediaFinancialResolutionDto, readMediaFinancialResolution, type MediaFinancialResolution } from './media-financial-resolution.ts'

declare module '@deepseek-ai/dsh-jobs/view' {
  interface JobKindMap {
    /** Account-billed ordered video generation followed by local composition. */
    'video-project': 'video-project'
    /** Local existing-clip reordering and trimming, without new generation. */
    'video-edit': 'video-edit'
  }
}

/** Canonical output shared by generation, durable status, and local edit calls. */
interface VideoToolResult {
  status: string
  message: string
  project_id?: string
  job_id?: string
  code?: string
  actionRequired?: JobActionRequired
  plan_seconds?: number[]
  clip_paths?: string[]
  task_ids?: string[]
  cancelled_task_ids?: string[]
  unconfirmed_task_ids?: string[]
  local_stopped?: boolean
  final_path?: string
  duration_seconds?: number
  plan_id?: string
  remaining_works?: number
  work_id?: string
  work_request_id?: string
  operation_id?: string
  client_operation_id?: string
  client_operation_ids?: string[]
  path?: string
  paths?: string[]
  model?: string
  financial_resolutions?: ReturnType<typeof mediaFinancialResolutionDto>[]
  task_id?: string
  native_parameters?: Record<string, JsonValue>
  estimated_credits?: number
  estimated_total_cny?: string
  request_id?: string
  submission_state?: string
  pending_work_ids?: string[]
  works?: {
    work_id: string
    index: number
    state: string
    plan_id?: string
    operation_id?: string
    project_id?: string
    client_operation_id?: string
    client_operation_ids?: string[]
  }[]
}

/** All fields are programmatically available; prose never carries the only job id. */
const output = {
  schema: {
    type: 'object', properties: {
      status: { type: 'string', required: true }, message: { type: 'string', required: true },
      project_id: { type: 'string' }, job_id: { type: 'string' }, code: { type: 'string' },
      path: { type: 'string' }, model: { type: 'string' }, task_id: { type: 'string' },
      financial_resolutions: { type: 'array', items: MEDIA_FINANCIAL_RESOLUTION_OUTPUT_SCHEMA },
      paths: { type: 'array', items: { type: 'string' } },
      request_id: { type: 'string' }, submission_state: { type: 'string' },
      native_parameters: { type: 'object', properties: {}, additionalProperties: true },
      estimated_credits: { type: 'number' }, estimated_total_cny: { type: 'string' },
      actionRequired: { type: 'object', additionalProperties: false, properties: {
        code: { type: 'string', required: true }, scope: { type: 'string' },
      } },
      plan_seconds: { type: 'array', items: { type: 'number' } }, clip_paths: { type: 'array', items: { type: 'string' } },
      task_ids: { type: 'array', items: { type: 'string' } }, final_path: { type: 'string' }, duration_seconds: { type: 'number' },
      cancelled_task_ids: { type: 'array', items: { type: 'string' } }, unconfirmed_task_ids: { type: 'array', items: { type: 'string' } },
      local_stopped: { type: 'boolean' },
      plan_id: { type: 'string' },
      remaining_works: { type: 'number' },
      work_id: { type: 'string' }, work_request_id: { type: 'string' }, operation_id: { type: 'string' },
      client_operation_id: { type: 'string' }, client_operation_ids: { type: 'array', items: { type: 'string' } },
      pending_work_ids: { type: 'array', items: { type: 'string' } },
      works: { type: 'array', items: { type: 'object', properties: {
        work_id: { type: 'string', required: true }, index: { type: 'number', required: true }, state: { type: 'string', required: true },
        plan_id: { type: 'string' }, operation_id: { type: 'string' }, project_id: { type: 'string' },
        client_operation_id: { type: 'string' }, client_operation_ids: { type: 'array', items: { type: 'string' } },
      }, additionalProperties: false } },
    }, additionalProperties: false,
  },
  render: (_args: unknown, value: VideoToolResult) => [{ type: 'text' as const, text: JSON.stringify(value) }],
  presentationMeta: (_args: unknown, value: VideoToolResult) => ({
    ...value.job_id === undefined ? {} : { jobId: value.job_id },
    ...value.actionRequired === undefined ? {} : { actionRequired: { ...value.actionRequired } },
  }),
} as const

/** Preserve only safe declared failures; infrastructure messages may contain secrets. */
function failure(error: unknown): VideoToolResult {
  if (error instanceof CreativeError) return { status: 'failed', code: error.code, message: error.message }
  return { status: 'failed', ...videoProjectFailure(error) }
}

/** Return exact prepared identities without minting generation or hiding existing operations. */
function preparedWorks(batch: VideoWorkBatch): VideoToolResult {
  return { status: 'prepared', work_request_id: batch.requestId,
    pending_work_ids: batch.works.filter(work => work.state === 'prepared').map(work => work.workId),
    works: batch.works.map(work => ({ work_id: work.workId, index: work.index, state: work.state,
      ...work.nativeOperationId === undefined ? {} : { client_operation_id: work.nativeOperationId,
        client_operation_ids: work.nativePlan?.operations.map(operation => operation.clientOperationId) ?? [work.nativeOperationId] },
      ...work.link === undefined ? {} : { plan_id: work.link.projectId, operation_id: work.link.operationId,
        ...work.link.videoProjectId === undefined ? {} : { project_id: work.link.videoProjectId } } })),
    message: '作品编号已准备，尚未新增生成。每条成片使用对应 work_id；继续、重试和恢复同一作品时始终复用原编号。' }
}

/** Bind an execution to its existing workspace and session rather than the host cwd. */
function caller(exec: ToolRunContext): { workspaceRoot: string; session: Session } {
  if (exec.agent === undefined) throw new VideoProjectError('AGENT_REQUIRED', '请在工作区聊天中创建或编辑视频。')
  const session = exec.agent.session
  const workspaceRoot = session.header.cwd
  if (workspaceRoot === undefined || !isAbsolute(workspaceRoot)) throw new VideoProjectError('WORKSPACE_REQUIRED', '请先选择工作区文件夹，再创建或编辑视频。')
  return { workspaceRoot, session }
}

/** Bind financial state to the original segment, without deriving any fact from a display error code. */
function originalReturns(manifest: VideoProjectManifest): MediaFinancialResolution[] {
  return manifest.segments.flatMap((segment) => {
    if (segment.taskId === undefined) return []
    const financial = readMediaFinancialResolution(segment.financial_resolution, segment.taskId, manifest.model, 'video')
    if (financial === undefined) return []
    return [financial]
  })
}

/** Project only replayable, committed durable facts to the model. */
function statusOf(manifest: VideoProjectManifest, running: boolean): VideoToolResult {
  const financial = originalReturns(manifest)
  const result: VideoToolResult = {
    status: running ? 'running' : manifest.status === 'running' || manifest.status === 'editing' ? 'interrupted' : manifest.status,
    project_id: manifest.id, plan_seconds: manifest.segments.map(segment => segment.durationSeconds),
    clip_paths: manifest.segments.flatMap(segment => segment.path === undefined ? [] : [segment.publishedPath ?? segment.path]),
    task_ids: manifest.segments.flatMap(segment => segment.taskId === undefined ? [] : [segment.taskId]),
    ...manifest.finalPath === undefined ? {} : { final_path: manifest.finalPath },
    ...manifest.finalDurationSeconds === undefined ? {} : { duration_seconds: manifest.finalDurationSeconds },
    ...manifest.failureCode === undefined ? {} : { code: manifest.failureCode },
    message: running ? '项目正在后台处理，你可以继续聊天；job_output 只读取当前进度，job_kill 停止本地工作和后续提交。'
      : manifest.status === 'completed' ? '视频已保存，请调用 present 展示 final_path，并在回复中提供产物链接。'
        : manifest.failureCode === 'INSUFFICIENT_BALANCE'
          ? '原视频余额不足。充值后在当前聊天明确继续或重试，并复用此 project_id 调用 resume_video_project；只有完整回执确认未提交上游的片段才会新建尝试，已保存片段保留，已受理或未知任务只查询原编号。'
          : manifest.failureCode === 'VIDEO_TASK_SUBMISSION_UNCONFIRMED'
            ? '提交状态未确认，已保留原平台任务编号，费用待核；可继续查询原项目，不会重新提交，也尚未确认退款。'
            : manifest.failureCode === 'VIDEO_TASK_OBSERVATION_TIMEOUT' || manifest.failureCode === 'VIDEO_TASK_OBSERVATION_UNAVAILABLE'
              ? '本地查询暂时中断，平台任务状态尚待核实，不代表生成失败；可继续按已保留的原任务编号恢复查询，不会重新提交。'
              : '这是保留的项目记录；重启不会自动恢复后台任务。可显式调用 resume_video_project 读取已知任务并继续；未知提交绝不会自动重提。',
  }
  if (financial.length === 0) return result
  return { ...result, model: manifest.model, financial_resolutions: financial.map(mediaFinancialResolutionDto),
    message: `已确认 ${String(financial.length)} 笔原任务的额度按原资金来源返还；原任务状态与已有产物保留。读取或恢复原项目不会重新生成已关闭的任务。` }
}

/**
 * Register generation, durable status/resume, and local edit tools with owned background jobs.
 * @param ctx - credits plugin context with tools and an optional configured jobs provider.
 * @param options - validated deployment limits, account callbacks, and local editor factory.
 */
export function registerVideoProjectTools(ctx: Context, options: VideoProjectOptions): void {
  registerReferenceVideoInspection(ctx, options)
  const lifetime = new AbortController()
  const activeProjects = new Map<string, 'starting' | 'cancelling' | { jobId: JobId; done: Promise<JobOutcome> }>()
  const cancellationEpochs = new Map<string, number>()
  const operations = new Set<{ abort: AbortController; done: Promise<JobOutcome> }>()
  /** Optional previews observe committed files and cannot fail the main generation. */
  function runOptions(operation: CreativeOperation | undefined, session: Session, workspaceRoot: string): VideoProjectOptions {
    if (operation === undefined || options.creative === undefined) return options
    const creative = options.creative
    return { ...options, async saved(manifest, index, signal) {
      const path = index === undefined ? manifest.finalPath : manifest.segments[index - 1]?.path
      if (path === undefined) return
      const id = `${operation.operationId}_${index === undefined ? 'final' : `clip_${String(index)}`}`
      try {
        await creative.preview(operation, path, async () => {
          const previewEditor = options.editor(workspaceRoot, session, [join(options.stateDirectory, manifest.id, 'clips'), dirname(path)])
          if (previewEditor.preview === undefined) throw new CreativeError('CREATIVE_PREVIEW_UNAVAILABLE', 503, '本地视频预览工具暂时不可用。')
          return previewEditor.preview(path, join(workspaceRoot, '.yunshu-creative', 'previews', operation.operationId), signal)
        }, id)
      } catch (error) { ctx.logger.warn('Video saved; optional creation preview was not recorded.', error) }
    } }
  }
  ctx.effect(() => async () => {
    lifetime.abort()
    for (const operation of operations) operation.abort.abort()
    await Promise.all([...operations].map(operation => operation.done))
  }, 'video project operations')

  /** Allocate the cancellation lifetime only after jobs admission succeeds. */
  function start(exec: ToolRunContext, kind: 'video-project' | 'video-edit', label: string, run: (job: JobHandle, signal: AbortSignal) => Promise<JobOutcome>, project?: string, backgroundReadConcludesTurn?: false, balanceStop?: ChatVideoBalanceStop): string {
    exec.signal.throwIfAborted()
    lifetime.signal.throwIfAborted()
    const agent = exec.agent
    if (agent === undefined) throw new VideoProjectError('AGENT_REQUIRED', '请在工作区聊天中操作视频。')
    const jobs = ctx.get('jobs')
    if (jobs === undefined) throw new VideoProjectError('JOBS_UNAVAILABLE', '当前工作区没有启用后台任务管理，暂不能生成长视频。')
    if (project !== undefined && activeProjects.has(project)) throw new VideoProjectError('PROJECT_ALREADY_RUNNING', '该项目已经在后台运行，请查看已有任务。')
    if (project !== undefined) activeProjects.set(project, 'starting')
    try {
      return jobs.start({
        kind, label, owner: agent.id, readMode: 'background',
        ...backgroundReadConcludesTurn === undefined ? {} : { backgroundReadConcludesTurn },
        run: (job) => {
          const abort = new AbortController()
          const operation = { abort, done: run(job, abort.signal).catch((error: unknown): JobOutcome => {
            const value = failure(error)
            return { status: 'failed', detail: value.code ?? 'VIDEO_OPERATION_FAILED', result: JSON.stringify(value) }
          }).then(value => balanceStop?.outcome(value) ?? value) }
          operation.done = operation.done.finally(() => {
            operations.delete(operation)
            const active = project === undefined ? undefined : activeProjects.get(project)
            if (project !== undefined && typeof active === 'object' && active.jobId === job.id) activeProjects.delete(project)
          })
          operations.add(operation)
          if (project !== undefined) activeProjects.set(project, { jobId: job.id, done: operation.done })
          return { cancel: () =>{  abort.abort() }, done: operation.done }
        },
      })
    } catch (error) {
      if (project !== undefined) activeProjects.delete(project)
      throw error
    }
  }

  ctx.tools.register(defineTool({
    name: 'prepare_video_works',
    description: 'Prepare concrete finished-video work ids without generation or billing. Omit count for one finished video. When the user requests several works, interpret the full conversation and prepare that complete count before starting any work, then pass a different returned work_id for each finished work. This is a concrete work list, not a language-based permission or quota. Repeating preparation under the same human source returns the original list even with another tool-call id; it never creates extra versions or resets a submitted work. Reuse existing work_id values for confirmations, parameter corrections, queries and recovery. A separate actual human request can prepare an independent list even with the same prompt or plan. Do not prepare again to retry an unknown submission; query its original operation or project. For a later real answer requesting additional works, use append_video_works with the missing count; do not reset existing identities. Only the Host assigns work identities.',
    parameters: {
      count: { type: 'number', description: 'Concrete positive whole number of finished works requested in the conversation. Defaults to one. Shot count, clip count and concurrency do not increase this value. Prepare the complete work list before generating its first work.' },
    }, output,
    presentCall: args => ({ card: 'generic', title: '准备视频作品', kind: 'read',
      content: [{ type: 'text', text: `${String(args.count ?? 1)} 个作品` }] }),
    presentResult: (_args, result) => ({ card: 'generic', title: result.isError ? '作品尚未准备' : '视频作品', content: result.content }),
    async execute(args, exec): Promise<VideoToolResult> {
      try {
        const { workspaceRoot, session } = caller(exec)
        const creative = options.creative
        const store = options.videoWorks
        if (creative === undefined || store === undefined) throw new CreativeError('VIDEO_WORK_UNAVAILABLE', 503,
          '视频作品登记服务尚未准备好，尚未提交生成。')
        const provider = await options.acquireProvider(workspaceRoot, session)
        const batch = await prepareChatVideoWorks(store, creative, creativeOwner(exec, provider.identity),
          videoGenerationIntentOf(exec), args.count)
        return preparedWorks(batch)
      } catch (error) { return failure(error) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'append_video_works',
    description: 'Append concrete additional finished works only when a later real human answer explicitly increases an already prepared list. count is the ADDITIONAL number: an existing list of one changed to three needs count=2. Read the current works first. The Host binds this revision to the exact real answer captured for this execution; repeating it or changing tool-call ids cannot append twice. An answer already used to prepare the list cannot append another copy. Existing work ids, UNKNOWN submissions and operation ids remain unchanged. Use returned pending_work_ids for genuinely new works and query original existing works. Do not append for retries, quality review, parameter correction or concurrency. A new independent human message prepares its own list with prepare_video_works instead. This tool neither generates nor approves a model price; each new non-H3 work still requires its actual quote and human choice.',
    parameters: {
      count: { type: 'number', required: true, description: 'Positive whole number of ADDITIONAL finished works explicitly requested by the later real human answer, excluding all existing works. For a change from one to three, use two.' },
    }, output,
    presentCall: args => ({ card: 'generic', title: '追加视频作品', kind: 'read',
      content: [{ type: 'text', text: `追加 ${String(args.count)} 个作品` }] }),
    presentResult: (_args, result) => ({ card: 'generic', title: result.isError ? '作品尚未追加' : '视频作品清单', content: result.content }),
    async execute(args, exec): Promise<VideoToolResult> {
      try {
        const { workspaceRoot, session } = caller(exec)
        const store = options.videoWorks
        if (store === undefined) throw new CreativeError('VIDEO_WORK_UNAVAILABLE', 503,
          '视频作品登记服务尚未准备好，尚未追加作品。')
        const provider = await options.acquireProvider(workspaceRoot, session)
        return preparedWorks(await appendChatVideoWorks(store, creativeOwner(exec, provider.identity),
          videoGenerationIntentOf(exec), args.count))
      } catch (error) { return failure(error) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'generate_video_project',
    description: 'Default fixed background workflow for every new chat video, including a single short clip and a finished video longer than one model clip. A new single native video also uses this entry: preserve the selected model and materials, omit unspecified technical controls, and let the Host apply this request’s saved choices and declared compatible defaults. Do not ask the human to fill a model schema or choose a control with one legal value. Only unresolved required choices or ambiguous material roles need clarification; an existing multi-shot native plan keeps its original plan and operation tools. Default to one finished work. For several user-requested works, first prepare_video_works with the concrete count and use each returned work_id once. This tool starts one finished work per invocation; clips and gateway concurrency never add works. Reuse work_id when continuing, correcting or retrying the same finished work. Its durable claim survives new tool-call ids and restarts; an existing work returns original task coordinates without a new generation POST. A new actual human request can prepare independent work even with the same prompt, plan or shots, and an earlier unknown task cannot block it. Natural-language phrasing and inferred work totals are not permission gates. pending_work_ids identifies concrete prepared works still available to start; start only those still requested by the user, without waiting for earlier jobs. If the user reduces the count, leave unwanted prepared works unstarted; never generate merely to empty this list. remaining_works counts that list, not a user allowance. Query or resume accepted and unknown original projects instead of generating again. For a simple single-clip brief without an explicit duration, call this tool directly with prompt and any requested model or references; omit total_duration_seconds so the Host resolves actual defaults in one call. Do not load directing skills, write a long storyboard or call list_video_models first for that simple case. For explicit timing or complex plans, read list_video_models for the effective default_model_id, selected_parameters and that model’s own actual controls before splitting clips. An incomplete-default error preserves its selected model; choose from that same model’s complete specifications rather than switching to H3. A model conflict requires correcting the unsubmitted selection, not trying alternative paid combinations. Never discover support by paid retries, inspect installed application archives for a creation request, or silently replace an explicitly named model. Use the yunshu-video-director skill for story, character/reference continuity, dialogue and subtitles, then call this native workflow; do not write polling, download or assembly scripts or manually repeat generate_video for each visual cut. One paid clip can contain several camera beats. A saved seconds preference chooses a single clip only when no final duration was requested; it never caps clip length for a timed project. With a requested total, use the full duration menu for the selected resolution, ratio, quality and mode: first minimize paid clips, then surplus seconds. A supported 15-second work is one 15-second clip even when the saved default is five seconds. For requests such as a 40-second video, plan the fewest supported clips (for a 15-second limit: 15+15+10, or three 15-second clips trimmed to 40), generate independent clips with gateway-approved bounded parallelism using the signed-in account, then normalize, trim, and join them in timeline order. Without a valid gateway declaration, concurrency defaults to four clips. Respect verified pool capacity and any lower local or gateway ceiling. The API owns shared account capacity. Do not launch a separate agent or generation-tool call for every clip. For a catalog with H3 single clips limited to 4–15 seconds, 60 seconds means four 15-second clips, never one 30-second clip. All local tools and every request are checked before billing. Returns a background job_id and durable project_id; read job_output at measured intervals for queued/generating progress and call present on the completed final_path. A busy response without an accepted task id is unknown, not confirmed queue admission. Use job_kill when the user stops; accepted provider tasks may continue billing. A query deadline retains task ids for explicit resume, never a fresh submission. Never claim completion before the job reports a saved final_path. If a current user-supplied chat attachment is outside the workspace, first copy that read-authorized attachment into this workspace with the existing file tools, then pass the copied path; do not copy unrelated files.' + VIDEO_REQUEST_GUIDANCE,
    parameters: {
      work_id: { type: 'string', description: 'Existing work_id from prepare_video_works or an earlier result. Reuse it for the same finished work across retries, confirmations and parameter corrections. Omission uses the current human request’s first default work. For several finished works, prepare their count first and pass each returned work_id; do not create new work ids to retry an unknown submission.' },
      plan_id: { type: 'string', description: 'Explicit update_creation_plan id. Also supply shot_ids in generation order.' },
      shot_ids: { type: 'array', items: { type: 'string' }, description: 'Exact shot ids belonging to plan_id, one per actual supported model clip and in the saved timeline order. Multiple visual cuts may share one paid clip; do not create an unsupported paid clip for each camera beat.' },
      prompt: { type: 'string', required: true, description: 'The complete video brief, visual continuity, story, and desired editing. Before calling, script user-delegated narrative or dialogue scenes with stable character ids, language and brief exact lines, identifying on-screen speakers versus narration; preserve user-supplied wording. Assign each line and its timing to a shot in shot_prompts. Do not reduce a story requiring voices to a music montage. Respect silent/no-dialogue requests and do not add dialogue or subtitles to unrelated nonverbal videos. Include requested lip-sync and subtitle requirements. These request native model generation, not separate speech, lip-sync or subtitle processing; verify the rendered result before claiming they are met.' },
      total_duration_seconds: { type: 'number', description: 'Desired final length in whole seconds; this may exceed the model single-clip limit. For a simple single clip with no plan or explicit shot arrays, omit to use the selected model’s actual default duration. The Host reads the real catalog itself; no separate list_video_models call is needed. Required for explicit plans and shot arrays; never omit a user-specified duration.' },
      shot_prompts: { type: 'array', items: { type: 'string' }, description: 'Exact shot briefs, one per planned clip. With plan_id and shot_ids, omit to use each saved shot’s scene, camera, action, prompt, exact dialogue/subtitles and associated character definitions without another model call. Explicit values remain verbatim. Otherwise allocate delegated narrative lines and timing to stable speakers, distinguishing on-screen speech from narration. Respect silent/no-dialogue requests.' },
      shot_durations_seconds: { type: 'array', items: { type: 'number' }, description: 'Exact model-supported whole seconds per separately required clip, in shot_ids or shot_prompts order. Their sum must equal total_duration_seconds. Omit for ordinary automatic splitting: several visual cuts belong inside one clip prompt, not separate five-second entries. Use only for explicitly fixed clip timing or distinct shot-bound media. When omitted for an explicit creation plan, use its saved shot durations; do not silently change that timeline.' },
      model: { type: 'string', description: 'The current human request overrides the frozen personal video preference, then the backend-configured video model for this account; an older or unset configuration retains MiniMax-H3. Only actual H3 defaults to 768P without a specified tier. Preserve an explicitly requested model; any non-H3 selection requires a current full-price estimate and a real human model choice before generation. Model arguments never approve that change.' },
      resolution: { type: 'string' }, ratio: { type: 'string' },
      size: { type: 'string', description: 'Exact native output size from the complete published specification, when distinct from resolution.' },
      quality: { type: 'string', description: 'Exact quality tier from the complete published specification; used for both quote and submission.' },
      mode: { type: 'string', description: 'Published vendor mode, only when supported.' },
      seed: { type: 'number', description: 'Safe integer random seed, only when declared by the selected model.' },
      watermark: { type: 'boolean', description: 'Watermark switch, only when declared by the selected model.' },
      audio: { type: 'boolean', description: 'Optional requested audio state from list_video_models, not a capability probe. Sent as a switch only when the chosen model declares one; fixed native audio accepts only its declared state. No switch does not mean silent output; an undeclared audio state remains unknown. Do not blindly send true, and do not promise speech, lip-sync, subtitles or silence without checking the media.' },
      frame_images: { type: 'array', items: { type: 'string' }, description: 'Existing uploaded ma_ first/last frame ids or workspace image paths. For a user-supplied chat attachment outside the workspace, first copy the read-authorized attachment into the workspace with existing file tools and pass its copied path.' },
      reference_images: { type: 'array', items: { type: 'string' }, description: 'Shared uploaded ma_ subject/style image ids or workspace image paths used by every shot. With plan_id, each shot’s saved image materials and character references are added only to that shot; do not duplicate unrelated character references here. For a user-supplied chat attachment outside the workspace, first copy the read-authorized attachment into the workspace with existing file tools and pass its copied path.' },
      reference_videos: { type: 'array', items: { type: 'string' }, description: 'Existing uploaded ma_ video reference ids or workspace video paths. For a user-supplied chat attachment outside the workspace, first copy the read-authorized attachment into the workspace with existing file tools and pass its copied path.' },
      reference_audios: { type: 'array', items: { type: 'string' }, description: 'Existing uploaded ma_ audio reference ids or workspace WAV/MP3 paths, only when the chosen model supports audio references. For a user-supplied chat attachment outside the workspace, first copy the read-authorized attachment into the workspace with existing file tools and pass its copied path. A reference does not guarantee copied speech, matching mouth movements or subtitles.' },
    }, output,
    presentCall: args => ({ card: 'generic', title: '生成并剪辑视频', kind: 'edit', content: [{ type: 'text', text: `${args.total_duration_seconds === undefined ? '模型默认时长' : `${String(args.total_duration_seconds)} 秒`} · ${args.prompt}` }] }),
    presentResult: (_args, result) => ({ card: 'generic', title: result.isError ? '视频项目未开始' : '视频项目', content: result.content }),
    async execute(args, exec): Promise<VideoToolResult> {
      let creation: CreativeOperation | undefined
      let workClaim: VideoWorkClaim | undefined
      let balanceStop: ChatVideoBalanceStop | undefined
      try {
        const { workspaceRoot, session } = caller(exec)
        if (videoModelChoiceCancelled(exec)) throw new CreativeError('USER_CANCELLED', 409,
          '你已取消本次视频生成，未提交新的模型请求；需要生成时请明确发送新的生成要求。')
        const native = await options.automaticVideo?.(exec, args)
        if (native !== undefined) return native
        if (options.creative === undefined || options.videoWorks === undefined) throw new CreativeError('VIDEO_WORK_UNAVAILABLE', 503,
          '视频作品登记服务尚未准备好，尚未提交生成。')
        const signal = AbortSignal.any([exec.signal, lifetime.signal])
        signal.throwIfAborted()
        let provider = await options.acquireProvider(workspaceRoot, session)
        balanceStop = captureChatVideoBalanceStop(exec, options.accountScope?.(provider.identity))
        const stopped = balanceStop.stopped()
        if (stopped !== undefined) return stopped
        const owner = creativeOwner(exec, provider.identity)
        const source = videoGenerationIntentOf(exec)
        const reservation = await claimChatVideoWork(options.videoWorks, options.creative, owner, source, args.work_id)
        if (reservation.kind === 'existing') return existingVideoWorkResult(reservation)
        const work = reservation.claim
        workClaim = work
        const videoIntent = await options.creative.preflightVideoWorkCount(
          owner, source, {
            videoWorkId: work.workId,
            ...args.plan_id === undefined ? {} : { planId: args.plan_id },
            ...args.shot_ids === undefined ? {} : { shotIds: args.shot_ids },
          })
        if (options.requestSelection !== undefined) args = await options.requestSelection(args, exec)
        let duration = args.total_duration_seconds
        if (videoIntent.requestedDurationSeconds !== undefined) {
          if (duration !== undefined && duration !== videoIntent.requestedDurationSeconds) {
            throw new CreativeError('CREATIVE_VIDEO_INTENT_UNAVAILABLE', 409,
              '视频总时长与用户明确要求不一致，尚未提交生成；请保持用户要求的每条成片时长。')
          }
          duration = videoIntent.requestedDurationSeconds
        }
        const defaultedModel = videoIntent.requestedModel === undefined && args.model === undefined
        let model = canonicalMediaModelId('video', videoIntent.requestedModel ?? args.model
          ?? await options.defaultModel?.(signal) ?? DEFAULT_CHAT_VIDEO_MODEL)
        const resolution = chatVideoResolution(args.resolution, model, videoIntent.requestedResolution)
        if (duration === undefined) {
          if (args.plan_id !== undefined || args.shot_ids !== undefined
            || args.shot_prompts !== undefined || args.shot_durations_seconds !== undefined) {
            throw new VideoProjectError('INVALID_DURATION', '已有创作计划或分镜时须提供明确总时长；尚未提交生成。')
          }
          const original = provider
          const selected = await original.model(model, signal, resolution, args.quality, args.mode, args.ratio, args.size)
          if (selected.id !== model) {
            throw new VideoProjectError('VIDEO_MODEL_UNAVAILABLE', '所选视频型号与服务返回不一致，尚未提交生成；请重新选择型号。')
          }
          const preference = await options.requestSelection?.({}, exec)
          const preferredSeconds = preference !== undefined && 'seconds' in preference ? preference.seconds : undefined
          duration = typeof preferredSeconds === 'number' ? preferredSeconds : selected.defaultDuration ?? selected.durations[0]
          if (duration === undefined || !Number.isSafeInteger(duration) || !selected.durations.includes(duration) || duration < 1) {
            throw new VideoProjectError('DURATION_MENU_UNAVAILABLE', '当前模型没有合法的默认时长，请选择视频时长后重试；尚未提交生成。')
          }
          model = selected.id
          const prepared: VideoProjectProvider = {
            identity: original.identity, assertCurrent: () => original.assertCurrent(),
            get submissionMode() { return original.submissionMode },
            get pollIntervalMs() { return original.pollIntervalMs },
            ...original.prepareSubmissions === undefined ? {} : {
              prepareSubmissions: (...values) => original.prepareSubmissions?.(...values) ?? Promise.resolve(),
            },
            ...original.cancel === undefined ? {} : {
              cancel: (...values) => original.cancel?.(...values) ?? Promise.resolve({ canceled: false }),
            },
            parallelism: async (id, preparedSignal) => {
              if (original.parallelism === undefined) return 1
              return await original.parallelism(id, preparedSignal)
            },
            model: async (id, preparedSignal, resolution, quality, mode, ratio, size) => {
              preparedSignal.throwIfAborted()
              await original.assertCurrent()
              return id === selected.id && quality === args.quality && mode === args.mode && ratio === args.ratio && size === args.size
                && resolution === chatVideoResolution(args.resolution, selected.id,
                  videoIntent.requestedResolution) ? selected
                : await original.model(id, preparedSignal, resolution, quality, mode, ratio, size)
            },
            build: (...values) => original.build(...values), submit: (...values) => original.submit(...values),
            check: (...values) => original.check(...values), download: (...values) => original.download(...values),
          }
          provider = prepared
        }
        const editor = options.editor(workspaceRoot, session)
        const images = async (values: readonly string[]): Promise<string[]> => {
          const normalized: string[] = []
          for (const value of values) {
            const owned = args.plan_id === undefined ? undefined
              : await options.creativeImageReference?.(creativeOwner(exec, provider.identity), args.plan_id, value)
            normalized.push(owned ?? value)
          }
          return normalized
        }
        const { input: plannedInput, planRevision } = await resolveCreationVideoInput(options, creativeOwner(exec, provider.identity), {
          prompt: args.prompt, totalDurationSeconds: duration,
          ...args.shot_prompts === undefined ? {} : { shotPrompts: args.shot_prompts },
          ...args.shot_durations_seconds === undefined ? {} : { shotDurations: args.shot_durations_seconds },
          model,
          ...resolution === undefined ? {} : { resolution },
          ...args.size === undefined ? {} : { size: args.size },
          ...args.ratio === undefined ? {} : { ratio: args.ratio },
          ...args.quality === undefined ? {} : { quality: args.quality },
          ...args.mode === undefined ? {} : { mode: args.mode },
          ...args.audio === undefined ? {} : { audio: args.audio },
          ...args.seed === undefined ? {} : { seed: args.seed },
          ...args.watermark === undefined ? {} : { watermark: args.watermark },
          ...args.frame_images === undefined ? {} : { frameImages: await images(args.frame_images) },
          ...args.reference_images === undefined ? {} : { referenceImages: await images(args.reference_images) },
          ...args.reference_videos === undefined ? {} : { referenceVideos: args.reference_videos },
          ...args.reference_audios === undefined ? {} : { referenceAudios: args.reference_audios },
        }, args.plan_id, args.shot_ids)
        if (plannedInput.model !== DEFAULT_CHAT_VIDEO_MODEL && options.chatModelChoice === undefined) {
          throw new CreativeError('CREATIVE_VIDEO_QUOTE_UNAVAILABLE', 409,
            '当前无法核实所选视频型号的价格并展示选择，尚未提交生成；请稍后查看报价。')
        }
        const choice = options.chatModelChoice === undefined ? { input: plannedInput }
          : await options.chatModelChoice(plannedInput, exec, provider, defaultedModel)
        const input = choice.input
        const originalProvider = provider
        const beforeSubmit = async (submitSignal: AbortSignal): Promise<void> => {
          if (videoModelChoiceCancelled(exec)) throw new CreativeError('USER_CANCELLED', 409,
            '你已取消本次视频生成，未提交新的模型请求；需要生成时请明确发送新的生成要求。')
          await choice.beforeSubmit?.(submitSignal)
        }
        provider = { identity: originalProvider.identity, assertCurrent: () => originalProvider.assertCurrent(),
          get submissionMode() { return originalProvider.submissionMode },
          get pollIntervalMs() { return originalProvider.pollIntervalMs },
          ...originalProvider.prepareSubmissions === undefined ? {} : {
            prepareSubmissions: (...values) => originalProvider.prepareSubmissions?.(...values) ?? Promise.resolve(),
          },
          ...originalProvider.cancel === undefined ? {} : {
            cancel: (...values) => originalProvider.cancel?.(...values) ?? Promise.resolve({ canceled: false }),
          },
          model: (...values) => originalProvider.model(...values), build: (...values) => originalProvider.build(...values),
          check: (...values) => originalProvider.check(...values), download: (...values) => originalProvider.download(...values),
          ...originalProvider.parallelism === undefined ? {} : {
            parallelism: (...values) => originalProvider.parallelism?.(...values) ?? Promise.resolve(1),
          },
          async submit(request, submitSignal, submission) {
            try { await beforeSubmit(submitSignal) } catch (error) {
              if (error instanceof CreativeError || error instanceof VideoProjectError) {
                throw new VideoSubmissionRejection(error.code, error.message, 'not_submitted')
              }
              throw new VideoSubmissionRejection('CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE',
                '提交前的型号与报价确认未完成，未提交新的生成；请先核对已有任务并重新确认。', 'not_submitted')
            }
            return originalProvider.submit(request, submitSignal, submission)
          },
        }
        const manifest = await prepareVideoProject(options, input, session.id, workspaceRoot,
          provider, editor, signal, artifactOriginOf(exec), videoSubmissionRevision(source))
        await beforeSubmit(signal)
        creation = await options.creative.begin(creativeOwner(exec, provider.identity), {
          source: 'chat',
          kind: 'video', prompt: input.prompt, model: manifest.model,
          shots: manifest.segments.map(segment => ({ prompt: segment.prompt, durationSeconds: segment.durationSeconds })),
          videoProjectId: manifest.id,
          videoWorkId: work.workId,
          ...args.plan_id === undefined ? {} : { planId: args.plan_id }, ...args.shot_ids === undefined ? {} : { shotIds: args.shot_ids },
          ...planRevision === undefined ? {} : { expectedRevision: planRevision },
          videoIntent,
        })
        await options.videoWorks.attach(work, { projectId: creation.projectId, operationId: creation.operationId,
          videoProjectId: manifest.id })
        const runEditor = options.editor(workspaceRoot, session, [join(options.stateDirectory, manifest.id, 'clips')])
        const linked = creation
        const pending = [...await options.videoWorks.pending(owner, work.workId)]
        const remaining = pending.length
        const jobId = start(exec, 'video-project', `${String(input.totalDurationSeconds)} 秒视频`, async (job, signal) => {
          try { return await runVideoProject(runOptions(linked, session, workspaceRoot), manifest, provider, runEditor, job, signal) }
          finally { options.creative?.release(linked) }
        }, manifest.id, remaining > 0 ? false : undefined, balanceStop)
        if (remaining === 0) exec.concludeTurn()
        return { status: 'background', job_id: jobId, project_id: manifest.id, plan_id: creation.projectId,
          work_id: work.workId, work_request_id: work.requestId, operation_id: creation.operationId, pending_work_ids: pending,
          remaining_works: remaining, plan_seconds: manifest.segments.map(segment => segment.durationSeconds),
          message: `${remaining > 0 ? `已准备的清单中还有 ${String(remaining)} 个作品尚未启动，请按用户最新要求选择所需的 pending_work_ids，不必等待先前作品完成，也不要为了清空清单多生成。` : '当前作品清单已全部安排，你可以继续发送其它指令，无需等待生成完成。'}视频项目已在后台开始。查询进度时读取 job_output 当前快照；完成后会通知并提供产物。停止本地任务不代表已取消上游任务或停止计费。` }
      } catch (error) {
        if (creation !== undefined) options.creative?.release(creation)
        if (workClaim !== undefined && error instanceof CreativeError && error.code === 'USER_CANCELLED') {
          if (options.videoWorks !== undefined) await settleVideoWorkPreparation(options.videoWorks, workClaim, true)
        }
        const value = failure(error)
        const result = value.code === 'INSUFFICIENT_BALANCE' && workClaim !== undefined
          ? { ...value, work_id: workClaim.workId, work_request_id: workClaim.requestId } : value
        return (balanceStop ?? captureChatVideoBalanceStop(exec)).result(result)
      } finally {
        if (creation === undefined && workClaim !== undefined && options.videoWorks !== undefined) {
          await settleVideoWorkPreparation(options.videoWorks, workClaim)
        }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_project_status',
    description: 'Read a durable video project owned by this account, workspace, and chat. This does not restart generation or spend credits. After an app restart, an interrupted project is a saved record, not a live job. Inspect clip_paths and task_ids before explicitly resuming.',
    parameters: { project_id: { type: 'string', required: true } }, output,
    presentCall: args => ({ card: 'generic', title: '查看视频项目', kind: 'read', content: [{ type: 'text', text: args.project_id }] }),
    async execute(args, exec): Promise<VideoToolResult> {
      try {
        const { workspaceRoot, session } = caller(exec)
        const signal = AbortSignal.any([exec.signal, lifetime.signal])
        signal.throwIfAborted()
        const provider = await options.acquireProvider(workspaceRoot, session)
        const manifest = await recoverVideoProjectOutputs(options, args.project_id, session.id, workspaceRoot, provider.identity,
          signal, () => provider.assertCurrent())
        return statusOf(manifest, activeProjects.has(manifest.id))
      } catch (error) { return failure(error) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'cancel_video_project',
    description: 'Stop this account, workspace and chat\'s original local video project and wait for all in-flight submissions to settle before reading its latest saved task ids. Request cancellation only for original server queue ids; report cancellation only when the gateway confirms the item was never dispatched. Already dispatching, legacy and uncertain tasks retain their original ids and may continue running and billing. This never resubmits work or promises a refund.',
    parameters: { project_id: { type: 'string', required: true } }, output,
    presentCall: args => ({ card: 'generic', title: '取消视频项目', kind: 'execute', content: [{ type: 'text', text: args.project_id }] }),
    async execute(args, exec): Promise<VideoToolResult> {
      let cancelling: string | undefined
      let locallyStopped = false
      try {
        const { workspaceRoot, session } = caller(exec)
        const signal = AbortSignal.any([exec.signal, lifetime.signal])
        signal.throwIfAborted()
        const provider = await options.acquireProvider(workspaceRoot, session)
        const original = await readVideoProject(options, args.project_id, session.id, workspaceRoot, provider.identity)
        await provider.assertCurrent()
        signal.throwIfAborted()
        if (original.status === 'completed') return statusOf(original, false)
        const active = activeProjects.get(original.id)
        if (active === 'cancelling' || active === 'starting') {
          throw new VideoProjectError('PROJECT_CANCELLATION_PENDING', '该项目正在开始或取消，请等待当前操作完成后查看原项目。')
        }
        activeProjects.set(original.id, 'cancelling')
        cancellationEpochs.set(original.id, (cancellationEpochs.get(original.id) ?? 0) + 1)
        cancelling = original.id
        if (active !== undefined) {
          const jobs = ctx.get('jobs')
          if (jobs === undefined) throw new VideoProjectError('JOBS_UNAVAILABLE', '本地任务管理暂不可用，尚未确认停止；请保留原项目和任务编号。')
          jobs.kill(active.jobId, session.id)
          await active.done
        }
        locallyStopped = true
        signal.throwIfAborted()
        await provider.assertCurrent()
        const manifest = await readVideoProject(options, original.id, session.id, workspaceRoot, provider.identity)
        const cancelled: string[] = []
        const unconfirmed: string[] = []
        let unconfirmedWithoutId = 0
        const seen = new Set<string>()
        for (const segment of manifest.segments) {
          if (segment.path !== undefined || segment.status === 'saved' || segment.status === 'failed') continue
          const taskId = segment.taskId
          if (taskId === undefined) {
            if (segment.status === 'unknown' || segment.status === 'submitting' || segment.status === 'running') unconfirmedWithoutId += 1
            continue
          }
          if (seen.has(taskId)) continue
          seen.add(taskId)
          if (provider.cancel === undefined || !/^vq_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(taskId)) {
            unconfirmed.push(taskId)
            continue
          }
          try {
            signal.throwIfAborted()
            await provider.assertCurrent()
            const result = await provider.cancel(taskId, segment.request, signal)
            if (result.canceled) cancelled.push(taskId)
            else unconfirmed.push(taskId)
          } catch (_cancelUnconfirmed: unknown) { unconfirmed.push(taskId) }
        }
        const confirmed = cancelled.length > 0 && unconfirmed.length === 0 && unconfirmedWithoutId === 0
        return {
          status: confirmed ? 'cancelled' : 'stopped', project_id: manifest.id, local_stopped: true,
          task_ids: manifest.segments.flatMap(segment => segment.taskId === undefined ? [] : [segment.taskId]),
          cancelled_task_ids: cancelled, unconfirmed_task_ids: unconfirmed,
          ...confirmed ? {} : { code: 'VIDEO_CANCELLATION_UNCONFIRMED' },
          message: confirmed ? '本地项目已停止，服务器已确认所列排队任务在派发前取消，未提交上游；原任务编号已保留。'
            : `本地项目已停止；已确认取消 ${String(cancelled.length)} 条排队任务，另有 ${String(unconfirmed.length + unconfirmedWithoutId)} 条任务未确认取消。已派发、旧接口或状态未知的上游任务可能继续运行并计费；请保留原任务编号核对，不会自动重提或承诺退款。`,
        }
      } catch (error) {
        const result = failure(error)
        return locallyStopped ? { ...result, local_stopped: true,
          message: `本地项目已停止；${result.message} 尚未确认取消上游任务，原任务可能继续运行并计费。` } : result
      }
      finally { if (cancelling !== undefined && activeProjects.get(cancelling) === 'cancelling') activeProjects.delete(cancelling) }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'resume_video_project',
    description: 'Explicitly continue a retained project for the same account, workspace, and chat. When the user revises the duration, inspect the old status and plan the revised works instead of resuming the old specification. After the user recharges and sends a new real reply asking to continue or retry, reuse this original project_id: the Host can create a new attempt only for a complete gateway-confirmed funding rejection that never reached upstream. Old attempts and saved clips remain retained. Known original task ids are checked first. Accepted or unknown submissions are never repeated, and other failed clips continue to block new submissions. Do not create another work merely to retry the same finished video. Refuse a second live run. Local cancellation cannot cancel already accepted upstream billing.',
    parameters: { project_id: { type: 'string', required: true } }, output,
    presentCall: args => ({ card: 'generic', title: '继续视频项目', kind: 'edit', content: [{ type: 'text', text: args.project_id }] }),
    async execute(args, exec): Promise<VideoToolResult> {
      let creation: CreativeOperation | undefined
      let balanceStop: ChatVideoBalanceStop | undefined
      const cancellationEpoch = cancellationEpochs.get(args.project_id) ?? 0
      try {
        const { workspaceRoot, session } = caller(exec)
        const signal = AbortSignal.any([exec.signal, lifetime.signal])
        signal.throwIfAborted()
        const originalProvider = await options.acquireProvider(workspaceRoot, session)
        balanceStop = captureChatVideoBalanceStop(exec, options.accountScope?.(originalProvider.identity))
        const manifest = await readVideoProject(options, args.project_id, session.id, workspaceRoot, originalProvider.identity)
        if (manifest.status === 'completed') return statusOf(manifest, false)
        const intent = videoGenerationIntentOf(exec)
        const revision = videoSubmissionRevision(intent)
        const canSubmit = originalReturns(manifest).length === 0 && (manifest.failureCode === 'INSUFFICIENT_BALANCE'
          || manifest.segments.some(segment => segment.status === 'pending' || segment.balanceRejection !== undefined))
        if (canSubmit && revision !== undefined && intent?.requestedDurationSeconds !== undefined
          && intent.requestedDurationSeconds !== manifest.input.totalDurationSeconds) {
          throw new CreativeError('CREATIVE_VIDEO_SPEC_CHANGED', 409,
            `用户已改为每条 ${String(intent.requestedDurationSeconds)} 秒，原项目仍为 ${String(manifest.input.totalDurationSeconds)} 秒。本次未重试原单。请先用 video_project_status 核对原任务，已受理或结果未知的任务只查询。对确认未提交的作品，按用户最新条数和时长用 prepare_video_works 重新规划、保留原素材并核价。`)
        }
        const afterRevision = await options.creative?.videoProjectRevision(creativeOwner(exec, originalProvider.identity), manifest.id)
        let approval: { beforeSubmit?: (signal: AbortSignal) => Promise<void> } | undefined
        let approvalFailure: { error: unknown } | undefined
        if (revision !== undefined && canSubmit) {
          try {
            if (options.chatModelChoice !== undefined) {
              const quoteInput = { ...manifest.input, model: manifest.model,
                shotDurations: manifest.segments.map(segment => segment.durationSeconds) }
              const choice = await options.chatModelChoice(quoteInput, exec, originalProvider, false)
              if (!isDeepStrictEqual({ ...choice.input, model: choice.input.model ?? manifest.model },
                quoteInput)) throw new CreativeError('CREATIVE_VIDEO_QUOTE_CHANGED', 409,
                '本次选择与原视频规格不同，尚未提交新的生成；请确认调整原计划后再生成。')
              approval = choice
            } else if (manifest.model !== DEFAULT_CHAT_VIDEO_MODEL) throw new CreativeError('CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE', 409,
              '恢复其他视频型号前需要重新核实报价并由你选择；尚未提交新的生成。')
          } catch (error) { approvalFailure = { error } }
        }
        const provider: VideoProjectProvider = {
          identity: originalProvider.identity, assertCurrent: () => originalProvider.assertCurrent(),
          get submissionMode() { return originalProvider.submissionMode },
          get pollIntervalMs() { return originalProvider.pollIntervalMs },
          async prepareSubmissions(...values) {
            if (approvalFailure !== undefined) {
              const error = approvalFailure.error
              if (error instanceof CreativeError) throw new VideoProjectError(error.code, error.message, { cause: error })
              throw error
            }
            await originalProvider.prepareSubmissions?.(...values)
          },
          ...originalProvider.cancel === undefined ? {} : {
            cancel: (...values) => originalProvider.cancel?.(...values) ?? Promise.resolve({ canceled: false }),
          },
          model: (...values) => originalProvider.model(...values), build: (...values) => originalProvider.build(...values),
          check: (...values) => originalProvider.check(...values), download: (...values) => originalProvider.download(...values),
          ...originalProvider.parallelism === undefined ? {} : {
            parallelism: (...values) => originalProvider.parallelism?.(...values) ?? Promise.resolve(1),
          },
          async submit(request, submitSignal, submission) {
            if ((manifest.model !== DEFAULT_CHAT_VIDEO_MODEL || request.model !== DEFAULT_CHAT_VIDEO_MODEL) && approval === undefined) {
              throw new VideoSubmissionRejection(
                'CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE',
                '原项目没有当前有效的型号与报价确认，未提交新的生成；已受理任务仍可查询和保存，请重新确认后再新增生成。',
                'not_submitted')
            }
            try { await approval?.beforeSubmit?.(submitSignal) } catch (error) {
              if (error instanceof CreativeError || error instanceof VideoProjectError) throw new VideoSubmissionRejection(error.code, error.message, 'not_submitted')
              throw new VideoSubmissionRejection('CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE', '提交前未能重新确认原型号报价，尚未提交新的生成。', 'not_submitted')
            }
            return originalProvider.submit(request, submitSignal, submission)
          },
        }
        if (activeProjects.has(manifest.id)) throw new VideoProjectError('PROJECT_ALREADY_RUNNING', '该项目已经在后台运行，请查看已有任务。')
        const editor = options.editor(workspaceRoot, session, [join(options.stateDirectory, manifest.id, 'clips')])
        await editor.preflight(signal, manifest.outputDirectory)
        if ((cancellationEpochs.get(manifest.id) ?? 0) !== cancellationEpoch) {
          throw new VideoProjectError('PROJECT_CANCELLED', '该恢复请求开始后项目已被取消，未启动新的本地任务；请查看原项目状态。')
        }
        creation = await options.creative?.resumeVideo(creativeOwner(exec, provider.identity), manifest)
        const linked = creation
        if ((cancellationEpochs.get(manifest.id) ?? 0) !== cancellationEpoch) {
          throw new VideoProjectError('PROJECT_CANCELLED', '该恢复请求开始后项目已被取消，未启动新的本地任务；请查看原项目状态。')
        }
        const jobId = start(exec, 'video-project', `继续 ${String(manifest.input.totalDurationSeconds)} 秒视频`, async (job, signal) => {
          try { return await runVideoProject(runOptions(linked, session, workspaceRoot), manifest, provider, editor, job, signal,
            revision === undefined ? undefined : { revision, ...afterRevision === undefined ? {} : { afterRevision } }) }
          finally { if (linked !== undefined) options.creative?.release(linked) }
        }, manifest.id, undefined, balanceStop)
        exec.concludeTurn()
        return { status: 'background', project_id: manifest.id, job_id: jobId, plan_seconds: manifest.segments.map(segment => segment.durationSeconds), message: '已在后台读取原任务和已保存片段，你可以继续聊天；完成后会通知。未知提交不会重新计费提交。' }
      } catch (error) {
        if (creation !== undefined) options.creative?.release(creation)
        return (balanceStop ?? captureChatVideoBalanceStop(exec)).result(failure(error))
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'edit_video',
    description: 'Edit existing local videos without generating new media or spending model credits. Order clips as supplied, optionally trim each start/end in seconds, normalize and concatenate them, and optionally trim the final length. Input files must be readable inside this workspace or an owned generated-video project. Returns a background job_id; wait for the real final_path, then call present and include the artifact link. This performs ordered cuts and joins; it does not synthesize unseen footage, music, subtitles, or effects. If current user-supplied chat attachments are outside the workspace, first copy only those read-authorized attachments into this workspace with existing file tools, then edit the copied paths.',
    parameters: {
      clips: { type: 'array', required: true, items: { type: 'object', properties: { path: { type: 'string', required: true }, start_seconds: { type: 'number' }, end_seconds: { type: 'number' } }, additionalProperties: false }, description: 'Local clip paths in final playback order, with optional per-clip trim positions. Copy current user-supplied, read-authorized chat attachments from outside the workspace into the workspace with existing file tools before passing their copied paths.' },
      total_duration_seconds: { type: 'number', description: 'Optional final duration after assembling clips; cannot exceed the available trimmed footage.' },
    }, output,
    presentCall: args => ({ card: 'generic', title: '剪辑并拼接视频', kind: 'edit', content: [{ type: 'text', text: `${String(args.clips.length)} 个片段` }], locations: args.clips.map(clip => ({ path: clip.path })) }),
    async execute(args, exec): Promise<VideoToolResult> {
      try {
        const { workspaceRoot, session } = caller(exec)
        const signal = AbortSignal.any([exec.signal, lifetime.signal])
        signal.throwIfAborted()
        if (args.clips.length < 1 || args.clips.length > options.maxSegments) throw new VideoProjectError('INVALID_CLIP_COUNT', `请选择 1 至 ${String(options.maxSegments)} 个视频片段。`)
        if (args.total_duration_seconds !== undefined && (!Number.isFinite(args.total_duration_seconds) || args.total_duration_seconds <= 0 || args.total_duration_seconds > options.maxTotalSeconds)) throw new VideoProjectError('INVALID_DURATION', '剪辑总时长超出当前项目允许范围。')
        for (const clip of args.clips) {
          if (clip.path.trim() === '' || clip.start_seconds !== undefined && (!Number.isFinite(clip.start_seconds) || clip.start_seconds < 0) || clip.end_seconds !== undefined && (!Number.isFinite(clip.end_seconds) || clip.end_seconds <= (clip.start_seconds ?? 0))) throw new VideoProjectError('INVALID_TRIM', '片段路径或裁剪起止时间无效。')
        }
        const root = resolveVideoOutputDirectory(workspaceRoot, options.outputDirectory)
        const ownedMediaRoots: string[] = []
        let editTitle: string | undefined
        for (const [index, clip] of args.clips.entries()) {
          const fromPrivate = relative(options.stateDirectory, resolve(workspaceRoot, clip.path))
          if (fromPrivate.startsWith('..') || isAbsolute(fromPrivate)) continue
          const match = /^(vp_[a-f0-9-]{36})[\\/]clips[\\/]/u.exec(fromPrivate)
          if (match === null) throw new VideoProjectError('PROJECT_ACCESS_DENIED', '私有视频文件必须属于当前账号、聊天和工作区中的已保存项目。')
          const provider = await options.acquireProvider(workspaceRoot, session)
          const manifest = await readVideoProject(options, match[1] ?? '', session.id, workspaceRoot, provider.identity)
          const segment = manifest.segments.find(segment => segment.path === resolve(workspaceRoot, clip.path))
          if (segment === undefined) throw new VideoProjectError('PROJECT_ACCESS_DENIED', '该文件没有已保存的视频项目记录。')
          if (index === 0) editTitle = manifest.input.shotTitles?.[segment.index - 1] ?? manifest.input.title ?? manifest.input.prompt
          const ownedRoot = join(options.stateDirectory, manifest.id, 'clips')
          if (!ownedMediaRoots.includes(ownedRoot)) ownedMediaRoots.push(ownedRoot)
        }
        const editor = options.editor(workspaceRoot, session, ownedMediaRoots)
        await editor.preflight(signal, root)
        const clips = args.clips.map(clip => ({
          path: clip.path,
          ...clip.start_seconds === undefined ? {} : { startSeconds: clip.start_seconds },
          ...clip.end_seconds === undefined ? {} : { endSeconds: clip.end_seconds },
        }))
        for (const clip of clips) await editor.probe(clip.path, signal)
        const publicationDirectory = (await options.publication?.capture(signal))?.directory
        const origin = artifactOriginOf(exec)
        const firstPath = args.clips[0]?.path
        if (editTitle === undefined && firstPath !== undefined) {
          editTitle = basename(firstPath, extname(firstPath))
            .replace(/-(?:成片|分镜|视频|剪辑视频)(?:-\d+)?-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu, '')
          if (/^(?:final|clip[-_]?\d+)$/iu.test(editTitle)) editTitle = '视频'
        }
        const naming = { ...editTitle === undefined ? {} : { title: editTitle }, role: 'edited-video' as const }
        const outputPath = join(root, `edit-${randomUUID()}`, mediaFilename({ ...naming, extension: 'mp4' }))
        const jobId = start(exec, 'video-edit', `剪辑 ${String(clips.length)} 个视频片段`, async (job, signal) => {
          try {
            const result = await editor.compose({ clips, outputPath, ...args.total_duration_seconds === undefined ? {} : { totalDurationSeconds: args.total_duration_seconds }, signal, onProgress: (progress) =>{  job.updateProgress(`剪辑 ${String(progress.completedClips)}/${String(progress.totalClips)}`) } })
            const finalPath = await publishVideoOutput(options, result.path, publicationDirectory, signal, origin, 'final', naming)
            const value: VideoToolResult = { status: 'succeeded', final_path: finalPath, duration_seconds: result.durationSeconds, message: '剪辑视频已实际保存。请调用 present 展示 final_path，并在回复中提供产物链接。' }
            return { status: 'completed', result: JSON.stringify(value) }
          } catch (error) {
            return { status: signal.aborted ? 'killed' : 'failed', result: JSON.stringify(failure(error)) }
          }
        })
        exec.concludeTurn()
        return { status: 'background', job_id: jobId, message: '本地剪辑已在后台开始，你可以继续聊天，不会提交新的计费生成任务。完成后会通知并提供产物。' }
      } catch (error) { return failure(error) }
    },
  }))
}
