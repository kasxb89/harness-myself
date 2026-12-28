/** Private video-project records and provider callbacks; no credential is persisted. @module */

import type { Session } from '@deepseek-ai/dsh-session'
import type { ArtifactStorageService } from '@deepseek-ai/dsh-artifacts-index'
import type { VideoEditor } from './video-edit.ts'
import type { CreativeOwner, CreativeStore } from './creative-store.ts'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { VideoProjectActivity } from './creation-activity.ts'
import type { VideoProjectAttemptId } from './video-project.ts'
import type { VideoWorkStore } from './video-work-store.ts'
import type { ModelConfigVersion } from './model-config-version.ts'
import type { AutomaticVideoInput, AutomaticVideoResult } from './native-video-auto.ts'
import type { MediaFinancialResolution } from './media-financial-resolution.ts'

/** Captured model-row identity; an existing object without a version pins legacy absence. */
export interface VideoModelConfigSnapshot {
  /** Exact account-visible model whose row was selected. */
  readonly model: string
  /** Captured row version; omission inside this snapshot pins legacy absence. */
  readonly modelConfigVersion?: ModelConfigVersion
}

/** Credential-free JSON fields retained before the single submission attempt. */
export type VideoRequestValue = string | number | boolean | null | VideoRequestValue[] | { [key: string]: VideoRequestValue }
/** Prepared request saved before submission; private reference snapshots become multipart only at dispatch. */
export type VideoProjectRequest = { [key: string]: VideoRequestValue }

/** Product account and login generation owning a new project. */
export interface VideoProjectIdentity {
  /** Stable backend account id. */
  accountId: string
  /** Non-secret login generation; never an access token. */
  sessionFingerprint: string
}

/** Optional media and output parameters shared by every generated shot. */
export interface VideoProjectInput {
  /** Main brief, retained in the private project record. */
  prompt: string
  /** Optional saved plan title used only for local output names, never provider requests. */
  title?: string
  /** Optional saved shot titles in execution order, used only for local output names. */
  shotTitles?: readonly string[]
  /** Requested final duration, in whole seconds. */
  totalDurationSeconds: number
  /** Shot prompts, one for each planned clip; omitted repeats the brief with sequence context. */
  shotPrompts?: readonly string[]
  /** Exact supported duration for each shot, in execution order; the sum equals the final duration. */
  shotDurations?: readonly number[]
  /** Per-shot image references, merged only with the explicitly shared reference images. */
  shotReferenceImages?: readonly (readonly string[])[]
  /** Per-shot video references, merged only with the explicitly shared reference videos. */
  shotReferenceVideos?: readonly (readonly string[])[]
  /** Per-shot audio references, merged only with the explicitly shared reference audios. */
  shotReferenceAudios?: readonly (readonly string[])[]
  /** Account-visible model id; omission lets the provider select. */
  model?: string
  /** Trusted Host selection metadata, never accepted as a model-facing tool control. */
  modelConfigSnapshot?: VideoModelConfigSnapshot
  /** Validated by the selected provider model. */
  resolution?: string
  /** Exact native size when the complete published specification distinguishes it from resolution. */
  size?: string
  /** Validated by the selected provider model. */
  ratio?: string
  /** Exact published quality tier, retained in the native request and its quote. */
  quality?: string
  /** Exact published vendor mode, independent from quality. */
  mode?: string
  /** Requested audio state; fixed native audio is accepted without inventing a provider switch. */
  audio?: boolean
  /** Explicit deterministic seed when declared by the chosen model. */
  seed?: number
  /** Explicit watermark control when declared by the chosen model. */
  watermark?: boolean
  /** Existing uploaded first/last-frame ids or workspace image paths. */
  frameImages?: readonly string[]
  /** Existing uploaded subject/style ids or workspace image paths. */
  referenceImages?: readonly string[]
  /** Existing uploaded video ids or workspace video paths. */
  referenceVideos?: readonly string[]
  /** Existing uploaded audio ids or workspace WAV/MP3 paths. */
  referenceAudios?: readonly string[]
}

/** One authorized clip's stable admission identity, separate from the requested number of final works. */
export interface VideoProjectSubmission {
  /** Persisted identity of this original clip; repeat dispatch must remain idempotent at the gateway. */
  readonly attemptId: VideoProjectAttemptId
  /** Duration of this clip, never the number of requested videos. */
  readonly durationSeconds: number
  /** One billable clip request; a multi-clip project still represents one final work. */
  readonly count: 1
  /** Original model configuration, sent only as a gateway header. */
  readonly modelConfigVersion?: ModelConfigVersion
}

/** Original task coordinates and separately reported configuration metadata; neither permits replay. */
export interface VideoProjectSubmissionResult {
  readonly taskId: string
  readonly submissionState?: 'unknown'
  readonly acknowledgedModelConfigVersion?: ModelConfigVersion
}

/** One live account-bound relay adapter, captured without storing its key. */
export interface VideoProjectProvider {
  /** Opt in only when the gateway durably queues each accepted task before provider dispatch. */
  readonly submissionMode?: 'queued' | undefined
  /** Minimum original-task observation interval advertised by the gateway. */
  readonly pollIntervalMs?: number | undefined
  /** Account and login generation against which later charges are checked. */
  readonly identity: VideoProjectIdentity
  /**
   * Refuse new paid submissions after sign-out, expiry, or account/login change.
   * @returns Resolves only while the captured product login remains current.
   */
  assertCurrent(): Promise<void>
  /**
   * Read a model's scheduling ceiling; missing support uses the local video default of four.
   * @param model - Exact retained project model.
   * @param signal - Cancels the capability read.
   * @returns Positive scheduling ceiling, never a free-slot reservation or a claim of provider capacity.
   */
  parallelism?(model: string, signal: AbortSignal): Promise<number>
  /**
   * Resolve the account-visible model and its actual positive integer duration menu.
   * @param model - Explicit user-selected model, or undefined for account selection.
   * @param signal - Cancels model lookup.
   * @param resolution - Explicit output resolution whose duration menu governs planning.
   * @param quality - Exact quality tier whose native clips are being planned.
   * @param mode - Optional independent vendor mode.
   * @param ratio - Requested aspect ratio whose native duration menu governs planning.
   * @param size - Exact native size when distinct from resolution.
   * @param expectedSnapshot - Exact quoted row version or captured legacy absence, when selected earlier by the Host.
   * @returns Model id and supported whole-second durations.
   */
  model(
    model: string | undefined, signal: AbortSignal, resolution?: string, quality?: string, mode?: string, ratio?: string, size?: string,
    expectedSnapshot?: VideoModelConfigSnapshot,
  ): Promise<{
    id: string
    durations: readonly number[]
    defaultDuration?: number
    modelConfigVersion?: ModelConfigVersion
  }>
  /**
   * Validate and materialize one request without making a paid submission.
   * @param input - Original project brief, references, and parameters.
   * @param model - Resolved model id.
   * @param prompt - Exact shot prompt.
   * @param durationSeconds - Planned supported clip duration.
   * @param signal - Cancels reference reading and request preparation.
   * @returns Credential-free JSON saved before submission, including immutable private reference snapshots when required.
   */
  build(input: VideoProjectInput, model: string, prompt: string, durationSeconds: number, signal: AbortSignal): Promise<VideoProjectRequest>
  /**
   * Check every retained request before choosing admission transport, without submitting work.
   * @param requests - Complete requests retained for this execution, including original accepted tasks.
   * @param signal - Cancels discovery and validation before any new submission.
   * @returns Resolves after the whole project selects a supported transport.
   */
  prepareSubmissions?(requests: readonly VideoProjectRequest[], signal: AbortSignal): Promise<void>
  /**
   * Submit once; only a VideoSubmissionRejection establishes a settled rejection. Other throws remain unknown.
   * @param request - Exact prepared request.
   * @param signal - Cancels the submission; cancellation does not establish whether it was accepted.
   * @param submission - Persisted clip identity for an opt-in idempotent gateway admission.
   * @returns Original platform task id, including a gateway queue task; explicit uncertainty does not establish provider acceptance.
   */
  submit(request: VideoProjectRequest, signal: AbortSignal, submission?: VideoProjectSubmission): Promise<VideoProjectSubmissionResult>
  /**
   * Read only a previously persisted task id. No method may submit from here.
   * @param taskId - Original platform or queue task identifier.
   * @param request - Original request identifying its provider route.
   * @param signal - Cancels this read.
   * @returns Current terminal, accepted-but-queued, or generating task state.
   */
  check(taskId: string, request: VideoProjectRequest, signal: AbortSignal): Promise<{
    status: 'queued' | 'running' | 'succeeded' | 'failed'
    code?: string
    message?: string
    /** Same original task's confirmed return; absence preserves legacy generation behavior. */
    financial_resolution?: MediaFinancialResolution
    /** Complete original queue response confirms whether this failed item reached the provider. */
    submissionState?: 'not_submitted' | 'accepted'
  }>
  /**
   * Cancel an original server queue item only when the gateway confirms it was never dispatched.
   * @param taskId - Original persisted queue identity, never a new generation request.
   * @param request - Original prepared model and duration.
   * @param signal - Cancels this request without establishing remote cancellation.
   * @returns Whether the original queue item is confirmed canceled before submission.
   */
  cancel?(taskId: string, request: VideoProjectRequest, signal: AbortSignal): Promise<{ canceled: boolean }>
  /**
   * Save an already completed task inside its private project cache; no paid generation.
   * @param taskId - Completed upstream task id.
   * @param request - Original request identifying its provider route.
   * @param destination - Exclusive owned project clip path.
   * @param signal - Cancels transfer and waits for stream cleanup.
   * @returns Resolves after the complete clip is atomically saved.
   */
  download(taskId: string, request: VideoProjectRequest, destination: string, signal: AbortSignal): Promise<void>
}

/** Deployment choices supplied by the owning credits plugin configuration. */
export interface VideoProjectOptions {
  /** Dispatch a new native video through the existing receipt-first runtime; absence retains legacy behavior. */
  automaticVideo?(exec: ToolRunContext, input: AutomaticVideoInput): Promise<AutomaticVideoResult | undefined>
  /** Resolve the captured product login's non-secret UI scope without accepting another account's identity. */
  accountScope?(identity: VideoProjectIdentity): string | undefined
  /** Observe only process-live project and clip phases; observer failure never changes execution. */
  activity?(this: void, event: VideoProjectActivity): void
  /** Read the current account’s deployment default only for a new request without an explicit model. */
  defaultModel?(signal: AbortSignal): Promise<string>
  /**
   * Resolve a new native or PTC request before defaults and planning.
   * @param args - Current tool controls, excluding accepted task recovery.
   * @param exec - Exact real-human execution attribution.
   * @returns Controls with the captured personal defaults and current human overrides applied.
   */
  requestSelection?<T extends Readonly<Record<string, unknown>>>(args: T, exec: ToolRunContext): Promise<T & { readonly model?: string }>
  /** Resolve and approve a chat-only model change before preparing any billable project. */
  chatModelChoice?(
    input: VideoProjectInput, exec: ToolRunContext, provider: VideoProjectProvider, defaultedModel?: boolean,
  ): Promise<{ input: VideoProjectInput; beforeSubmit?: (signal: AbortSignal) => Promise<void> }>
  /** Observe a terminal local workflow failure without affecting generation or persisted state. */
  failed?(manifest: import('./video-project.ts').VideoProjectManifest, code: string): void
  /** Optional product-owned planning records; no independent background execution. */
  creative?: CreativeStore
  /** Persistent finished-work identities shared by native chat generation entry points. */
  videoWorks?: VideoWorkStore
  /**
   * Materialize only an owned generated image as an existing local relay reference.
   * @param owner - Captured account, chat and workspace.
   * @param planId - Explicit source creation plan.
   * @param value - Existing uploaded id or logged generated image path.
   * @returns Local uploaded reference id, or undefined to retain ordinary workspace validation.
   */
  creativeImageReference?(owner: CreativeOwner, planId: string, value: string): Promise<string | undefined>
  /**
   * Observe a committed saved clip or final file for optional preview extraction.
   * @param manifest - Current project with the saved path already committed.
   * @param segmentIndex - One-based clip index, or undefined for the final video.
   * @param signal - Owning background job cancellation.
   */
  saved?(manifest: import('./video-project.ts').VideoProjectManifest, segmentIndex: number | undefined, signal: AbortSignal): Promise<void>
  /** Private durable records, outside public artifact directories. */
  stateDirectory: string
  /** Application-private directories excluded even when a calling workspace contains them. */
  referenceInspectionDeniedRoots?: readonly string[]
  /** Workspace-relative artifact directory; resolved against each calling agent's cwd. */
  outputDirectory: string
  /** Optional trusted publication service; composition remains confined to the workspace. */
  publication?: Pick<ArtifactStorageService, 'capture' | 'validate' | 'publish'> | undefined
  /** Maximum accepted final seconds. */
  maxTotalSeconds: number
  /** Maximum billable requests per project. */
  maxSegments: number
  /** Optional local ceiling; omitted follows the provider pool or the fallback of four. */
  maxConcurrentSegments?: number
  /** Interval between reads of a known provider task. */
  pollIntervalMs: number
  /** Deadline for each submission, original-task GET or save; accepted generation has no total elapsed deadline. */
  taskTimeoutMs: number
  /** Maximum consecutive transient original-task GET retries; absence pauses on the first unavailable read. */
  queryRetryLimit?: number
  /**
   * Local editor with preflight, path validation, probe, and composition.
   * @param workspaceRoot - Calling session workspace.
   * @param session - Session whose filesystem and sandbox policy apply.
   * @param ownedMediaRoots - Exact authorized project clip roots, never all account state.
   * @returns An editor confined to these inputs and workspace outputs.
   */
  editor(workspaceRoot: string, session: Session, ownedMediaRoots?: readonly string[]): VideoEditor
  /**
   * Bind a provider to the currently signed-in product account; no fallback deployment key.
   * @param workspaceRoot - Workspace in which reference paths must be readable.
   * @param session - Session whose reference-read policy applies.
   * @returns Captured account adapter without exposing its credentials.
   */
  acquireProvider(workspaceRoot: string, session: Session): Promise<VideoProjectProvider>
}
