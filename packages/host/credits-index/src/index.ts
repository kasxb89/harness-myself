/**
 * Account and creation routes for the sidebar Credits panel.
 * Backend requests retain the configured deployment prefix. Access tokens and
 * rotating refresh cookies stay in the Host; model requests use the signed-in
 * account's relay key. Private session files restore the same backend-bound
 * account, while live status parameters convert its current quota to points.
 * @module @deepseek-ai/dsh-credits-index
 */

import {
  MEDIA_FINANCIAL_RESOLUTION_OUTPUT_SCHEMA, mediaFinancialResolutionDto, type MediaFinancialResolution,
} from './media-financial-resolution.ts'
import { mkdir, open, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import type { ArtifactImageRole, ArtifactOrigin } from '@deepseek-ai/dsh-artifacts-index'
import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { addAbortSignal } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { request as httpsRequest } from 'node:https'
import { request as httpRequest } from 'node:http'
import { isDeepStrictEqual } from 'node:util'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-settings-controller'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { ChatReceiptState } from './chat-usage-projection.ts'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-app-boot'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-questions'
import z from '@deepseek-ai/schemastery'
import QRCode from 'qrcode'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import type { HarnessAccount } from '@deepseek-ai/dsh-llm-pi-ai'
import { HarnessError, LlmError } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { apiUrl, normalizeApiBaseUrl } from './api-url.ts'
import { readPhoneBody, phoneFailure, phoneRetryAfter, type PhoneApiBody } from './phone-auth.ts'
import { writePrivateState } from './private-state-file.ts'
import { SessionRefresh, type StoredAccount, type StoredSession } from './session-refresh.ts'
import { sessionTransportFailure, type SessionFailure } from './session-failure.ts'
import { PhoneAuthState, type PhoneDeliveryStatus } from './phone-auth-state.ts'
import { MediaDefaultsCache, mediaDefaultSelection, requireMediaDefault, type MediaDefaultSelection } from './media-defaults.ts'
import { MediaPreferencesStore, mediaPreferencesScope, validateMediaPreference } from './media-preferences.ts'
import { registerMediaRequestSelection, canonicalMediaModelId, canonicalMediaRequestParameters, mediaRequestModelChoiceOf, mediaHumanRequestParametersOf, mediaRequestSelectionOf, resolveMediaRequestSelection, needsMediaRequestSelectionCatalog, type MediaRequestSelectionContext } from './media-request-selection.ts'
import { mediaPreferencePrices } from './media-preference-pricing.ts'
import type { MediaPreferenceModel, MediaPreferencePricing } from './media-preference-pricing-types.ts'
import { readAnnouncementBanner } from './announcement-banner.ts'
import { parseClientModelConfigStatus, parseClientModelPresentationStatus } from './client-model-config.ts'
import type { MediaModelConfigBinding } from './media-model-config-result.ts'
import { readModelConfigRevision, ModelConfigVersionError, modelConfigVersionHeaders, type ModelConfigRevision, type ModelConfigVersion } from './model-config-version.ts'
import { assertModelCatalogConsistent, modelCatalogVersions, ModelCatalogChangedError } from './model-catalog-consistency.ts'
import { modelCatalogHttpError, modelCatalogReadError } from './model-catalog-failure.ts'
import { canListLegacyVideoModels, videoCatalogFailure, type VideoCatalogFailure } from './video-catalog-failure.ts'
import { PRODUCT_MODEL_LIMITS_HEADERS, ProductModelCapabilitiesError, mergeProductModelLimits, productModelLimitsScope, readProductModelLimits, type ProductModelLimits } from './model-limits.ts'
import { registerProductTextModelPolicy } from './text-model-policy.ts'
import { orderProductModels, preferredProductModel, productModelDisplaySignature,
  type ProductModelDisplayMap, type ProductModelPresentation } from './model-presentation.ts'
import { ClientActivitySessions, parseClientActivity, readClientActivityAcknowledgement, type ClientActivitySample } from './client-activity.ts'
import { GenerationActivityReporter, type GenerationActivityAccount } from './generation-activity.ts'
import { attachGenerationActivityRuntime } from './generation-activity-runtime.ts'
import { GenerationActivityCreation } from './generation-activity-creation.ts'
import type { CreationTaskObserver } from './creation-activity.ts'
import { readAnnouncements } from './announcements.ts'
import { readPriceComparisons } from './price-comparisons.ts'
import { readCustomerSupport } from './customer-support.ts'
import { createDemandProxy, type DemandProxyOptions } from './demand-proxy.ts'
import { MediaV2Client, MediaV2Error } from './media-v2-client.ts'
import type { MediaV2Catalog } from './media-v2-protocol.ts'
import { projectNativeMediaDirectory, nativeMediaPreferencePrices } from './media-native-preferences.ts'
import { createMediaV2Proxy } from './media-v2-proxy.ts'
import { registerMediaV2Tools } from './media-v2-tools.ts'
import { readMediaV2File } from './media-v2-file.ts'
import { createCommunityProxy } from './community-proxy.ts'
import { createForumProxy } from './forum-proxy.ts'
import { createShowcaseProxy } from './showcase-proxy.ts'
import { createServiceGalleryProxy } from './service-gallery-proxy.ts'
import { ONBOARDING_SURVEY_RESPONSE_LIMIT, parseSurveyRequest, readOnboardingSurvey } from './onboarding-survey.ts'
import { ClientToolErrorReporter, type ClientToolErrorAccount } from './client-tool-errors.ts'
import { parseUsageWindow, readAccountUsage } from './usage.ts'
import { ChatUsageReader, parseChatUsageQuery } from './chat-usage-reader.ts'
import { isAccountBalanceRejectionText } from './account-balance.ts'
import { AccountReadScheduler, AccountReadError, accountRetryAfter, accountQuotaRate, type AccountGetRequest } from './account-read.ts'
import { chatReceiptProjection, selectChatReceipts } from './chat-usage-projection.ts'
export type { ChatReceiptState } from './chat-usage-projection.ts'
import { assistPrompt, parsePromptAssist, promptAssistFailure } from './prompt-assist.ts'
import { isPromptAssistSelectionCurrent, resolvePromptAssistSelection } from './prompt-assist-selection.ts'
import { relayCreationContent } from './creation-content.ts'
import { createVideoEditor } from './video-edit.ts'
import { registerVideoProjectTools } from './video-project-tools.ts'
import { registerCreationWorkflows, VIDEO_REQUEST_GUIDANCE } from './creation-workflows.ts'
import { planVideoDurations, recoverVideoProjectOutputs, VideoProjectError } from './video-project.ts'
import { createVideoProjectRelay } from './video-project-provider.ts'
import { createVideoProjectDispatch } from './video-project-dispatch.ts'
import { DEFAULT_VIDEO_PROJECT_PARALLELISM, videoProjectParallelism } from './video-concurrency.ts'
import { videoSubmission, type VideoReferenceSnapshot } from './video-submission.ts'
import { bindVideoAccount } from './video-project-account.ts'
import { captureChatVideoBalanceStop } from './chat-video-balance-stop.ts'
import type { VideoBalanceRejection } from './video-balance-retry.ts'
import { artifactOriginOf, captureMediaOutput, type CapturedMediaOutput } from './media-output.ts'
import { mediaFilename, type MediaFilenameOptions } from './media-filename.ts'
import { imageSpecifications, resolveMediaSpecification, videoSpecificationDurations } from './media-request-specification.ts'
import { parseAudioQuote, readAudioTask, submitAudio, validateAudioRequest,
  type AudioExecutionResult, type AudioQuote, type AudioRequest, type AudioReceipt } from './audio-generation.ts'
import { AudioSubmissions, type AudioOwner, type AudioSubmission } from './audio-submissions.ts'
import { executeImageTask } from './image-task.ts'
import { ImageInvocationStore } from './image-invocation.ts'
import { imageGenerationMode, imageGenerationModes } from './image-generation-mode.ts'
import { ImageResultStore, type ImageResultRef } from './image-result-store.ts'
import { ImageJobs } from './image-jobs.ts'
import { GenerationPerformance } from './generation-performance.ts'
import { MediaCatalogCache, MediaCatalogReadError } from './media-catalog-cache.ts'
import { ModelMetadataCache, ModelMetadataSizeError, type MetadataValidation } from './model-metadata-cache.ts'
import { transferMedia, readMediaBytes, MediaTransferLimitError } from './media-transfer.ts'
import { ImageConcurrency, imageConcurrencyCeiling } from './image-concurrency.ts'
import { imageServerArtifactUrl, imageServerResultRecovery, imageServerSubmissionRequiresUpdate, loadImageRecoverySources } from './image-server-recovery.ts'
import { executeVideoTask } from './video-task.ts'
import type { CreativeImageReceipt, CreativeVideoReceipt, CreativeTaskView } from './creative-types.ts'
import type { VideoProjectIdentity, VideoProjectInput, VideoProjectOptions, VideoProjectRequest, VideoRequestValue } from './video-project-types.ts'
import { CreativeError, CreativeStore, parseCreativePlanChange, type CreativeOperation, type CreativeOwner } from './creative-store.ts'
import { VideoWorkStore, type VideoWorkClaim } from './video-work-store.ts'
import { claimChatVideoWork, existingVideoWorkResult, settleVideoWorkPreparation } from './video-work-execution.ts'
import { nativeVideoWorkTools } from './native-video-work-tools.ts'
import { creativeOwner, registerCreativeTools } from './creative-tools.ts'
import { hasCurrentHumanRequest, videoGenerationIntentOf, videoModelChoiceCancelled } from './video-generation-intent.ts'
import { videoShotInput } from './video-shot-references.ts'
import { chatVideoResolution, chooseChatVideoModel, DEFAULT_CHAT_VIDEO_MODEL, readVideoModelQuote, videoModelQuoteSegment,
  VideoQuoteUnsupportedError, type VideoModelCandidate, type VideoQuoteSegment } from './video-model-choice.ts'
import { VideoSubmissionRejection } from './video-submission-result.ts'
import { creativePanelOwner } from './creative-panel.ts'
import { readChatImageReference } from './chat-image-references.ts'
import { normalizeReferenceImage, ReferenceImageError, REFERENCE_IMAGE_INPUT_LIMIT } from './reference-image.ts'
import {
  catalogFromPricing,
  declaredModelKind,
  mediaModelIds,
  pickModel,
  videoDurations,
  type ImageParams,
  type ModelCapability,
  type VideoParams,
} from './media.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'credits-index'

/** The route carrier this plugin registers into. */
export const inject = ['webServer', 'tools']

const MEDIA_FAILURE_GUIDANCE = ' For failed operations, give users only a safe Simplified Chinese summary based on the observed failure category; connection failures and timeouts do not establish whether the cause is local, network, platform or upstream. Distinguish confirmed request or media validation, permission, rate limiting, service HTTP 5xx and upstream task failures; unknown causes remain unconfirmed; never repeat raw HTTP responses, diagnostic JSON, error codes, stacks, internal paths or credentials. Keep actionable guidance for confirmed sign-in, product-credit, file-validation and cancellation failures. When submission or billing outcome is unknown, check existing tasks and artifacts first; do not immediately retry or automatically resubmit. Preserve real tool results. This restriction does not prevent software or code diagnostics explicitly requested by the user.'

/** Plugin config: platform origin, display rate, and where the session file lives. */
export interface Config {
  /** Platform origin, without a trailing slash. */
  baseUrl?: string
  /** Credit units per yuan, for the panel's conversion line. */
  creditsPerYuan?: number
  /** Directory holding `session.json`; empty uses the harness home. */
  stateDir?: string
  /** Deadline for one platform call, in milliseconds. */
  timeoutMs?: number
  /** Local streaming-upload ceiling; the server's declared ceiling and material rules can only lower it. */
  mediaV2MaxUploadBytes?: number
  /** Complete deadline for one native-media upload, including local spooling and response reading. */
  mediaV2UploadTimeoutMs?: number
  /** Complete deadline for a human-engineer demand JSON request. */
  demandRequestTimeoutMs?: number
  /** Complete deadline for one bounded resumable-upload chunk. */
  demandUploadTimeoutMs?: number
  /** Complete deadline for one authorized attachment response, including Range. */
  demandDownloadTimeoutMs?: number
  /** Maximum JSON request size for the demand proxy. */
  demandMaxJsonRequestBytes?: number
  /** Complete community JSON request ceiling, including Unicode text and the whole envelope. */
  communityMaxJsonRequestBytes?: number
  /** Complete community response ceiling for bounded Unicode message and order pages. */
  communityMaxJsonResponseBytes?: number
  /** Maximum decoded demand metadata response size. */
  demandMaxJsonResponseBytes?: number
  /** Local safety ceiling; actual upload slices follow the backend's smaller chunk limit. */
  demandMaxChunkBytes?: number
  /** Minimum interval between failed session renewals. */
  refreshRetryBaseDelayMs?: number
  /** Maximum locally chosen session-renewal delay; valid Retry-After can be longer. */
  refreshRetryMaxDelayMs?: number
  /** Automatic retries inside the API rotating-cookie recovery window. */
  refreshRecoveryRetryLimit?: number
  /** Maximum interval between complete live generation-activity reports. */
  generationActivityReportIntervalMs?: number
  /** Minimum interval between coalesced generation-state changes. */
  generationActivityMinReportIntervalMs?: number
  /** Complete deadline for the single image submission, in milliseconds. */
  imageSubmitTimeoutMs?: number
  /** Complete image execution deadline, including polling and saving. */
  imageTaskTimeoutMs?: number
  /** Delay between read-only image status requests and transient query retries. */
  imagePollIntervalMs?: number
  /** Maximum consecutive transient query retries; image POSTs are never retried. */
  imageQueryRetryLimit?: number
  /** Explicit image ceiling; omitted follows verified pools or defaults to ten without changing batch size. */
  imageConcurrency?: number
  /** Complete single-video submission deadline. */
  videoSubmitTimeoutMs?: number
  /** Complete single-video polling and saving deadline. */
  videoTaskTimeoutMs?: number
  /** Foreground chat observation deadline after a video task is accepted. */
  videoChatWaitMs?: number
  /** Foreground chat recovery deadline for reading an accepted video task. */
  videoChatQueryWaitMs?: number
  /** Delay between original-video task queries. */
  videoPollIntervalMs?: number
  /** Consecutive transient video-query retry budget; submissions are never retried. */
  videoQueryRetryLimit?: number
  /** Loopback port of the model relay; 0 disables it. */
  relayPort?: number
  /** Credential reference the relay's bearer token lives under. */
  relayTokenEnv?: string
  /** HTTPS API base including the deployment prefix; HTTP is restricted to loopback. */
  newApiBaseUrl?: string
  /** Legacy deployment-key setting; account requests never resolve it. */
  newApiKeyEnv?: string
  /** Local Bridge origin serving the SMS login contract. */
  bridgeBaseUrl?: string
  /** Legacy admin-token setting; product account reads use only the signed-in user's access token. */
  newApiAdminTokenFile?: string
  /** LLM provider route whose model list follows this deployment's new-api. */
  chatProviderRoute?: string
  /** Settings namespace holding that provider profile. */
  chatSettingsNamespace?: string
  /** Legacy setting retained for compatibility; prompt assistance follows the current chat model. */
  promptAssistantModel?: string
  /** Legacy setting retained for compatibility; reference assistance requires image input on the current chat model. */
  promptAssistantVisionModel?: string
  /** Deadline for one prompt-assistance operation, independent of account and media timeouts. */
  promptAssistantTimeoutMs?: number
  /** Maximum model output tokens for one prompt-assistance request. */
  promptAssistantMaxTokens?: number
  /** Maximum fresh pricing reuse lifetime, respecting HTTP cache controls. */
  mediaCatalogCacheTtlMs?: number
  /** Maximum independent reference uploads. */
  imageUploadConcurrency?: number
  /** Maximum foreground wait before exposing an owned image background job. */
  imageForegroundWaitMs?: number
  /** Bounded private latency records; zero disables them. */
  generationPerformanceMaxRecords?: number
  /** Maximum independent result downloads. */
  imageDownloadConcurrency?: number
  /** Complete per-image response byte limit. */
  imageDownloadMaxBytes?: number
  /** Complete encoded image response byte limit before JSON parsing or inline decoding. */
  imageResponseMaxBytes?: number
  /** Short-lived whole-view cache; settled receipts have their own longer lifetime. */
  chatUsageCacheTtlMs?: number
  /** Maximum simultaneous exact-request ledger reads shared by all chat views. */
  chatUsageConcurrency?: number
  /** Settled receipt reuse; a later expiry permits refund reconciliation. */
  chatUsageSettledTtlMs?: number
  /** Delay before checking an unsettled receipt again. */
  chatUsagePendingTtlMs?: number
  /** Bounded fallback after a failed account read. */
  accountReadFailureCooldownMs?: number
  /** Minimum interval between account GET starts per login. */
  accountReadMinIntervalMs?: number
  /** Maximum active account GETs. */
  accountReadConcurrency?: number
  /** Maximum final length accepted by natural-language video projects. */
  videoProjectMaxSeconds?: number
  /** Maximum separately billable clips in one video project. */
  videoProjectMaxSegments?: number
  /** Optional local clip ceiling; omitted follows the gateway pool, or four when undeclared. */
  videoProjectConcurrency?: number
  /** Delay between read-only provider task status requests. */
  videoProjectPollIntervalMs?: number
  /** Deadline for one submission, original-task read or save; accepted generation has no total elapsed deadline. */
  videoProjectTaskTimeoutMs?: number
  /** Maximum bytes saved for each generated clip. */
  videoProjectDownloadMaxBytes?: number
  /** Maximum bytes of a workspace reference copied into one provider request. */
  videoProjectReferenceMaxBytes?: number
  /** Workspace-relative directory for completed video files. */
  videoProjectOutputDirectory?: string
  /** Configured local edit deadline, including subprocess cleanup. */
  videoEditTimeoutMs?: number
  /** Common frame rate used when joining clips. */
  videoEditFps?: number
  /** Maximum inputs decoded together in one final encode; larger edits retain serial normalization. */
  videoEditSinglePassMaxInputs?: number
  /** Explicit bundled video runtime; empty uses the Desktop-provided runtime root. */
  videoRuntimeRoot?: string
}

export const Config: z<Config> = z.object({
  // The former account platform is separate from the model and account API.
  baseUrl: z.string().default(''),
  creditsPerYuan: z.number().min(1).default(1000),
  stateDir: z.string().default(''),
  timeoutMs: z.number().step(1).min(1).default(15_000),
  mediaV2MaxUploadBytes: z.natural().min(1).max(1_073_741_824).default(1_073_741_824),
  mediaV2UploadTimeoutMs: z.natural().min(1).max(3_600_000).default(300_000),
  demandRequestTimeoutMs: z.natural().min(1).max(3_600_000).default(20_000),
  demandUploadTimeoutMs: z.natural().min(1).max(3_600_000).default(120_000),
  demandDownloadTimeoutMs: z.natural().min(1).max(3_600_000).default(300_000),
  demandMaxJsonRequestBytes: z.natural().min(1).max(1_048_576).default(65_536),
  communityMaxJsonRequestBytes: z.natural().min(1).max(1_048_576).default(131_072),
  communityMaxJsonResponseBytes: z.natural().min(1).max(16_777_216).default(8_388_608),
  demandMaxJsonResponseBytes: z.natural().min(1).max(16_777_216).default(2_097_152),
  demandMaxChunkBytes: z.natural().min(1).max(67_108_864).default(67_108_864),
  refreshRetryBaseDelayMs: z.number().step(1).min(1).max(2_147_483_647).default(1000),
  refreshRetryMaxDelayMs: z.number().step(1).min(1).max(2_147_483_647).default(60_000),
  refreshRecoveryRetryLimit: z.number().step(1).min(0).max(5).default(2),
  generationActivityReportIntervalMs: z.number().step(1).min(1000).max(60_000).default(30_000),
  generationActivityMinReportIntervalMs: z.number().step(1).min(1).max(60_000).default(1000),
  imageSubmitTimeoutMs: z.number().step(1).min(1).max(2_147_483_647).default(180_000),
  imageTaskTimeoutMs: z.number().step(1).min(1).max(2_147_483_647).default(600_000),
  imagePollIntervalMs: z.number().step(1).min(1).max(60_000).default(2000),
  imageQueryRetryLimit: z.number().step(1).min(0).max(5).default(2),
  imageConcurrency: z.number().step(1).min(1).max(64),
  videoSubmitTimeoutMs: z.number().step(1).min(1).max(2_147_483_647).default(180_000),
  videoTaskTimeoutMs: z.number().step(1).min(1).max(2_147_483_647).default(900_000),
  videoChatWaitMs: z.number().step(1).min(1).max(2_147_483_647).default(60_000),
  videoChatQueryWaitMs: z.number().step(1).min(1).max(2_147_483_647).default(30_000),
  videoPollIntervalMs: z.number().step(1).min(1).max(60_000).default(6000),
  videoQueryRetryLimit: z.number().step(1).min(0).max(5).default(2),
  relayPort: z.number().step(1).min(1).default(8791),
  relayTokenEnv: z.string().default('YUNSHU_RELAY_TOKEN'),
  newApiBaseUrl: z.string().default('https://8.133.202.230/harness'),
  newApiKeyEnv: z.string().default('YUNSHU_NEWAPI_KEY'),
  bridgeBaseUrl: z.string().default('http://127.0.0.1:4310'),
  newApiAdminTokenFile: z.string().default(''),
  chatProviderRoute: z.string().default('yunshu-local'),
  chatSettingsNamespace: z.string().default('llm-pi-ai'),
  promptAssistantModel: z.string().max(256).pattern(/^(?!.*[\u0000-\u001f\u007f])\S*$/u).default(''),
  promptAssistantVisionModel: z.string().max(256).pattern(/^(?!.*[\u0000-\u001f\u007f])\S*$/u).default(''),
  promptAssistantTimeoutMs: z.number().step(1).min(1).max(120_000).default(60_000),
  promptAssistantMaxTokens: z.number().step(1).min(512).max(16_384).default(8192),
  mediaCatalogCacheTtlMs: z.number().step(1).min(0).max(30_000).default(30_000),
  generationPerformanceMaxRecords: z.number().step(1).min(0).max(4096).default(256),
  imageForegroundWaitMs: z.number().step(1).min(1).max(60_000).default(3000),
  imageUploadConcurrency: z.number().step(1).min(1).max(8).default(2),
  imageDownloadConcurrency: z.number().step(1).min(1).max(8).default(3),
  imageDownloadMaxBytes: z.number().step(1).min(1024).max(536_870_912).default(67_108_864),
  imageResponseMaxBytes: z.number().step(1).min(1024).max(1_073_741_824).default(134_217_728),
  chatUsageCacheTtlMs: z.number().step(1).min(1).max(60_000).default(5000),
  chatUsageConcurrency: z.number().step(1).min(1).max(8).default(4),
  chatUsageSettledTtlMs: z.number().step(1).min(1).max(86_400_000).default(3_600_000),
  chatUsagePendingTtlMs: z.number().step(1).min(1).max(60_000).default(5000),
  accountReadFailureCooldownMs: z.number().step(1).min(1).max(300_000).default(10_000),
  accountReadMinIntervalMs: z.number().step(1).min(0).max(60_000).default(750),
  accountReadConcurrency: z.number().step(1).min(1).max(8).default(2),
  videoProjectMaxSeconds: z.natural().min(1).default(300),
  videoProjectMaxSegments: z.natural().min(1).max(32).default(32),
  videoProjectConcurrency: z.natural().min(1).max(64),
  videoProjectPollIntervalMs: z.natural().min(1).default(6000),
  videoProjectTaskTimeoutMs: z.natural().min(1).default(900_000),
  videoProjectDownloadMaxBytes: z.natural().min(12).default(536_870_912),
  videoProjectReferenceMaxBytes: z.natural().min(12).max(67_108_864).default(20_971_520),
  videoProjectOutputDirectory: z.string().default('artifacts/videos'),
  videoEditTimeoutMs: z.natural().min(1).default(300_000),
  videoEditFps: z.natural().min(1).max(120).default(30),
  videoEditSinglePassMaxInputs: z.natural().min(1).max(32).default(3),
  videoRuntimeRoot: z.string().default(''),
})

/** Defaulted fields are resolved; omitted concurrency ceilings retain automatic pool scheduling. */
type ResolvedConfig = Omit<Required<Config>, 'videoProjectConcurrency' | 'imageConcurrency'> & Pick<Config, 'videoProjectConcurrency' | 'imageConcurrency'>

/** The single prefix this plugin owns. */
const ROUTE_PREFIX = '/credits'
const NATIVE_MEDIA_GUIDANCE = ' Simple new native videos use generate_video_project with the brief and actual materials; the Host resolves saved choices and declared defaults without a parameter questionnaire. Advanced native media-generation-v2 plans and processors use list_media_models_v2 with explicit intent, typed parameters and ordered assets, then quote_media_operation, generate_media_operation and query_media_operation. A listed execution=media-v2 or read_details selects that native tool path, including when the exact same ID previously used a legacy generator. Native summary rows expose native_intents and read_details; omitted legacy menus and reference limits do not describe native capabilities. Read its native schema before mapping saved scalar preferences; never reuse old clip lengths, silently shorten duration or drop reference material. Models absent from this legacy catalog cannot fall back to this tool or text generation; preserve their original V2 operation rather than using a legacy route.'

/**
 * Credential address holding the session token. The store only accepts
 * environment-variable-shaped names (`^[A-Za-z_][A-Za-z0-9_]*$`); anything with
 * a slash belongs to the record key space and makes the whole document
 * unreadable at the next boot.
 */
const TOKEN_REF = credentialRef('YUNSHU_SESSION_TOKEN')

/** One platform call's outcome, normalised for the panel. */
interface PlatformResult {
  readonly status: number
  readonly code: string | null
  readonly message: string | null
  readonly retryAfterSeconds: number | null
  readonly body: unknown
}

/** Write one JSON response. */
function json(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  response.end(payload)
}

/**
 * True when an origin names this machine. An empty value counts as loopback
 * because the plugin then simply has no remote backend configured.
 */
function isLoopbackOrigin(origin: string): boolean {
  if (origin === '') return true
  try {
    const { hostname } = new URL(origin)
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]'
  } catch {
    return false
  }
}

/** Refuse cross-site callers; the listener is loopback-only. */
function originAllowed(origin: string | undefined): boolean {
  if (origin === undefined || origin === 'null') return true
  if (origin === 'dsh-app://app') return true
  try {
    const { hostname, protocol } = new URL(origin)
    if (protocol !== 'http:' && protocol !== 'https:') return false
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
  } catch {
    return false
  }
}

/** Read one request body as JSON, with a hard ceiling. */
async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > 64 * 1024) throw new Error('request body too large')
    chunks.push(buffer)
  }
  if (size === 0) return {}
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body must be a JSON object')
  return parsed as Record<string, unknown>
}

/** Read one raw body, bounded; the media upload path never goes through JSON. */
async function readRaw(request: IncomingMessage, limitBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > limitBytes) throw new Error('request body too large')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

/** Read a non-empty string field, or null. */
function readString(source: Record<string, unknown> | null, key: string): string | null {
  if (source === null) return null
  const value = source[key]
  return typeof value === 'string' && value !== '' ? value : null
}

/** Read the masked account out of a payload. */
function readAccount(value: unknown): StoredAccount | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = readString(record, 'id')
  const phone = readString(record, 'phone')
  return id === null || phone === null ? null : { id, phone }
}

/**
 * Perform one platform call over HTTPS with normal certificate verification.
 * The `Host` header carries the origin's authority, which the platform's edge
 * routes on.
 */
function platformCall(
  origin: string,
  path: string,
  options: {
    method: 'GET' | 'POST'
    token?: string | undefined
    idempotencyKey?: string | undefined
    body?: unknown
    extraHeaders?: Record<string, string>
    timeoutMs: number
  },
): Promise<PlatformResult> {
  return new Promise((resolve, reject) => {
    const target = new URL(path, origin)
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body)
    const headers: Record<string, string> = { accept: 'application/json', host: target.host }
    if (payload !== undefined) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(Buffer.byteLength(payload))
    }
    if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`
    if (options.idempotencyKey !== undefined) headers['idempotency-key'] = options.idempotencyKey
    Object.assign(headers, options.extraHeaders ?? {})
    // The local Bridge answers over plain HTTP; the platform over HTTPS. Pick by
    // protocol rather than assuming one, or the loopback login cannot connect.
    const send = target.protocol === 'http:' ? httpRequest : httpsRequest
    const request = send({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port === '' ? undefined : Number(target.port),
      path: `${target.pathname}${target.search}`,
      method: options.method,
      headers,
      timeout: options.timeoutMs,
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(chunk as Buffer))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let body: unknown = null
        try {
          body = text === '' ? null : JSON.parse(text)
        } catch {
          body = text === '' ? null : text
        }
        const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : null
        const retryAfterHeader = response.headers['retry-after']
        const retryAfter = typeof retryAfterHeader === 'string' ? Number(retryAfterHeader) : Number.NaN
        resolve({
          status: response.statusCode ?? 0,
          code: readString(record, 'error'),
          message: readString(record, 'message'),
          retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : null,
          body,
        })
      })
    })
    request.on('timeout', () => { request.destroy(new Error('platform call timed out')) })
    request.on('error', reject)
    if (payload !== undefined) request.write(payload)
    request.end()
  })
}

/** A known invalid login remains unverified when its local cleanup cannot commit. */
class SessionInvalidationUnavailableError extends Error {
  constructor(readonly session: StoredSession, cause: unknown) {
    super('Local account session cleanup is unavailable', { cause })
    this.name = 'SessionInvalidationUnavailableError'
  }
}

/** Storage has not established whether a private login is present or absent. */
class SessionStorageUnavailableError extends HarnessError {
  constructor(cause?: unknown) {
    super('Local account session cannot be read; retry after local storage recovers.', 'SESSION_STORAGE_UNAVAILABLE', { cause })
    this.name = 'SessionStorageUnavailableError'
  }
}

/** Session storage: credential store when mounted, `0600` file otherwise. */
class SessionStore {
  private cached: StoredSession | null | undefined
  private generation = 0

  constructor(private readonly ctx: Context, private readonly file: string) {}

  /** The file holding the non-secret half of the session. */
  get path(): string {
    return this.file
  }

  /** Already committed login snapshot; never starts storage or credential I/O. */
  peek(): StoredSession | null | undefined { return this.cached }

  /** Read one private document; only absence or an explicit empty document establishes sign-out. */
  async read(): Promise<StoredSession | null> {
    const generation = this.generation
    try {
      const value: unknown = JSON.parse(await readFile(this.file, 'utf8'))
      if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new SessionStorageUnavailableError()
      if (generation !== this.generation) return await this.read()
      if (Object.keys(value).length === 0) {
        this.cached = null
        return null
      }
      const parsed = value as Omit<Partial<StoredSession>, 'upstream' | 'relay'> & {
        upstream?: StoredSession['upstream'] | null
        relay?: StoredSession['relay'] | null
      }
      const token = typeof parsed.token === 'string' && parsed.token !== '' ? parsed.token : await this.readCredential()
      const account = readAccount(parsed.account)
      const expiresAt = typeof parsed.expiresAt === 'string' ? parsed.expiresAt : null
      if (generation !== this.generation) return await this.read()
      if (token === null || account === null || expiresAt === null || !Number.isFinite(Date.parse(expiresAt))) {
        throw new SessionStorageUnavailableError()
      }
      const upstream = parsed.upstream === null || typeof parsed.upstream !== 'object' ? undefined : parsed.upstream
      const relay = parsed.relay === null || typeof parsed.relay !== 'object' ? undefined : parsed.relay
      if (generation !== this.generation) return await this.read()
      this.cached = {
        token,
        expiresAt,
        account,
        ...typeof parsed.backendBaseUrl === 'string' ? { backendBaseUrl: parsed.backendBaseUrl } : {},
        ...upstream === undefined ? {} : { upstream },
        ...relay === undefined ? {} : { relay },
      }
      return this.cached
    } catch (error: unknown) {
      if (generation !== this.generation) return await this.read()
      this.cached = undefined
      if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        this.cached = null
        return null
      }
      if (error instanceof SessionStorageUnavailableError) throw error
      throw new SessionStorageUnavailableError(error)
    }
  }

  /** Persist one sign-in; the token goes to the credential store when available. */
  async write(session: {
    token: string
    expiresAt: string
    account: StoredAccount
    backendBaseUrl?: string | undefined
    upstream?: StoredSession['upstream']
    relay?: StoredSession['relay']
  }): Promise<void> {
    // The complete private file commits before the optional credential-reference cache changes.
    await writePrivateState(this.file, `${JSON.stringify({
      token: session.token,
      ...session.backendBaseUrl === undefined ? {} : { backendBaseUrl: session.backendBaseUrl },
      ...session.upstream === undefined ? {} : { upstream: session.upstream },
      ...session.relay === undefined ? {} : { relay: session.relay },
      expiresAt: session.expiresAt,
      account: session.account,
    }, null, 2)}\n`)
    this.generation += 1
    this.cached = { ...session }
    await this.writeCredential(session.token)
  }

  /** Forget the session on both halves. */
  async clear(): Promise<void> {
    await writePrivateState(this.file, '{}\n')
    this.generation += 1
    this.cached = null
    await this.deleteCredential()
  }

  /**
   * Drop the in-memory copy so the next read comes from disk.
   *
   * The sign-in is one document shared by every host that opens this home, and
   * a renewal rotates the token in place. A process holding the previous copy
   * would validate a token that no longer exists and conclude the operator was
   * signed out — taking the *newer* sign-in down with it. Re-reading before
   * that judgement is what keeps one stale process from logging everyone out.
   */
  invalidate(): void {
    this.generation += 1
    this.cached = undefined
  }

  /** The stored session reference, or null while no credential provider is mounted. */
  private async readCredential(): Promise<string | null> {
    try {
      return (await this.ctx.get('credentials')?.resolve(TOKEN_REF))?.value ?? null
    } catch {
      return null
    }
  }

  /** Store the session reference; the private session file also retains it. */
  private async writeCredential(token: string): Promise<boolean> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return false
    try {
      await credentials.set(TOKEN_REF, token)
      return true
    } catch {
      return false
    }
  }

  /** Remove the reference key, independently of the credential record key space. */
  private async deleteCredential(): Promise<void> {
    try {
      await this.ctx.get('credentials')?.unset(TOKEN_REF)
    } catch {
      // The private session file is cleared even when the credential provider is unavailable.
    }
  }

}

/**
 * Upload one file as raw bytes, with the exact-length body and filename header
 * the asset endpoint requires (`Content-Length` is always set from the buffer,
 * never left to a chunked transfer).
 */
function platformUpload(
  origin: string,
  path: string,
  options: {
    token: string
    idempotencyKey: string
    mediaType: string
    filename: string
    bytes: Buffer
    timeoutMs: number
  },
): Promise<PlatformResult> {
  return new Promise((resolve, reject) => {
    const target = new URL(path, origin)
    const request = httpsRequest({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port === '' ? undefined : Number(target.port),
      path: target.pathname,
      method: 'POST',
      headers: {
        accept: 'application/json',
        host: target.host,
        authorization: `Bearer ${options.token}`,
        'content-type': options.mediaType,
        'content-length': String(options.bytes.length),
        'x-yunshu-file-name': encodeURIComponent(options.filename),
        'idempotency-key': options.idempotencyKey,
      },
      timeout: options.timeoutMs,
    }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(chunk as Buffer))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let body: unknown = null
        try {
          body = text === '' ? null : JSON.parse(text)
        } catch {
          body = text === '' ? null : text
        }
        const record = body !== null && typeof body === 'object' ? body as Record<string, unknown> : null
        resolve({
          status: response.statusCode ?? 0,
          code: readString(record, 'error'),
          message: readString(record, 'message'),
          retryAfterSeconds: null,
          body,
        })
      })
    })
    request.on('timeout', () => { request.destroy(new Error('asset upload timed out')) })
    request.on('error', reject)
    request.write(options.bytes)
    request.end()
  })
}

/** Image media types the asset endpoint accepts; this client uploads images only. */
const ALLOWED_ASSET_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

/**
 * Reference video types accepted by the account relay. Clips remain in local
 * storage until a generation request sends their bytes to the configured API.
 */
const ALLOWED_REFERENCE_VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime'])

/** Audio references remain private local uploads, with bounded MP3/WAV inputs. */
const ALLOWED_REFERENCE_AUDIO_TYPES = new Set(['audio/mpeg', 'audio/wav'])

/** Check the declared media family before including stored bytes in a paid request. */
function referenceSignature(bytes: Buffer, mediaType: string): boolean {
  if (mediaType === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (mediaType === 'image/jpeg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (mediaType === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
  if (ALLOWED_REFERENCE_VIDEO_TYPES.has(mediaType)) return bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp'
  if (mediaType === 'audio/wav') return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
  if (mediaType === 'audio/mpeg') {
    if (bytes.length >= 10 && bytes.toString('ascii', 0, 3) === 'ID3') {
      return (bytes[3] === 2 || bytes[3] === 3 || bytes[3] === 4) && bytes.subarray(6, 10).every(value => value < 128)
    }
    const second = bytes[1] ?? 0
    const third = bytes[2] ?? 0
    return bytes.length >= 4 && bytes[0] === 255 && (second & 0xe0) === 0xe0
      && (second & 0x18) !== 0x08 && (second & 0x06) !== 0 && (third & 0xf0) !== 0 && (third & 0xf0) !== 0xf0 && (third & 0x0c) !== 0x0c
  }
  return false
}

/** One reference image on a video manifest. */
interface VideoAssetRef {
  readonly kind: 'reference_image'
  readonly asset_id: string
  readonly order: number
}

/** The video manifest's own shape, as the confirmation fingerprint covers it. */
interface VideoManifest {
  readonly schema: 'yunshu.media.video-confirmation/v1'
  readonly operation_id: string
  readonly prompt: string
  readonly options: {
    readonly duration_seconds: number
    readonly aspect_ratio: '16:9' | '9:16'
    readonly generate_audio: true
    readonly watermark: boolean
  }
  readonly assets: readonly VideoAssetRef[]
  readonly expected_counts: {
    readonly reference_image: number
    readonly reference_video: number
    readonly reference_audio: number
  }
  readonly billing: {
    readonly reserve_points: 0
    readonly points_per_second: number
    readonly settlement: 'actual_duration_seconds'
    readonly pricing_version: string
    readonly billing_mode: 'charge_on_success'
    readonly estimated_cost_points: number
  }
}

/**
 * Canonical JSON for the video fingerprint: object keys sorted at every level,
 * array order preserved, values encoded with `JSON.stringify`, no whitespace.
 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

/** Extension guessed from a media artifact's content type. */
function extensionFor(mediaType: string): string {
  const base = mediaType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (base === 'image/png') return '.png'
  if (base === 'image/jpeg') return '.jpg'
  if (base === 'image/webp') return '.webp'
  if (base === 'image/gif') return '.gif'
  if (base === 'video/mp4') return '.mp4'
  if (base === 'video/webm') return '.webm'
  if (base === 'video/quicktime') return '.mov'
  return '.bin'
}

/** One saved artifact, or the reason saving failed. */
type SaveOutcome =
  | { readonly ok: true; readonly path: string; readonly bytes: number; readonly mediaType: string }
  | { readonly ok: false; readonly code: string; readonly message: string }

const FINANCIAL_RETURN_OUTPUT = MEDIA_FINANCIAL_RESOLUTION_OUTPUT_SCHEMA

/**
 * Stream one artifact onto disk. The path is the platform's own relative
 * `download_path` resolved against its origin, and the session token is
 * attached here rather than by the caller, so a stray absolute URL cannot carry
 * the operator's session anywhere else.
 */
async function downloadToFile(
  url: URL,
  origin: string,
  token: string,
  directory: string,
  timeoutMs: number,
  naming: Pick<MediaFilenameOptions, 'title' | 'prompt'>,
): Promise<SaveOutcome> {
  if (url.origin !== new URL(origin).origin) {
    return { ok: false, code: 'ARTIFACT_ORIGIN', message: 'download path is outside the platform origin' }
  }
  let response: IncomingMessage
  try {
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === 'http:' ? httpRequest : httpsRequest)({
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port === '' ? undefined : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: '*/*', host: url.host },
        timeout: timeoutMs,
      }, (incoming) => {
        incoming.on('error', (_responseError: Error) => { /* The pipeline reports transfer failures; rejected HTTP responses already return a visible failure. */ })
        resolve(incoming)
      })
      request.on('timeout', () => { request.destroy(new Error('artifact download timed out')) })
      request.on('error', reject)
      request.end()
    })
  } catch (_transportError) {
    return { ok: false, code: 'TRANSPORT', message: '素材下载连接中断或超时，请稍后重新保存原素材，无需重新生成。' }
  }
  if (response.statusCode !== 200) {
    response.destroy()
    return { ok: false, code: `HTTP_${String(response.statusCode ?? 0)}`,
      message: '原素材暂时无法下载，请核对登录状态并稍后重新保存，无需重新生成。' }
  }
  const mediaType = response.headers['content-type'] ?? 'application/octet-stream'
  const target = join(directory, mediaFilename({ ...naming, role: mediaType.startsWith('image/') ? 'image' : 'video',
    extension: extensionFor(mediaType) }))
  let handle: Awaited<ReturnType<typeof open>>
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    handle = await open(target, 'wx', 0o600)
  } catch (_writeError) {
    response.destroy()
    return { ok: false, code: 'WRITE_FAILED', message: '素材保存目录不可写或文件已存在，请检查保存位置与磁盘空间后重新保存。' }
  }
  let bytes = 0
  response.on('data', (chunk: Buffer) => { bytes += chunk.length })
  try {
    try { await pipeline(response, handle.createWriteStream()) }
    finally { await handle.close() }
    return { ok: true, path: target, bytes, mediaType }
  } catch (transferError) {
    try { await unlink(target) }
    catch (cleanupError) {
      if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) {
        return { ok: false, code: 'ARTIFACT_PARTIAL_CLEANUP_FAILED', message: '素材保存中断，未完成文件暂未清理，请检查保存位置与磁盘空间后重新保存原素材。' }
      }
    }
    const writeFailed = transferError instanceof Error && 'code' in transferError
      && ['EACCES', 'ENOSPC', 'EIO', 'EROFS', 'EDQUOT', 'EBADF'].includes(String(transferError.code))
    return writeFailed || response.complete
      ? { ok: false, code: 'WRITE_FAILED', message: '素材保存失败，请检查保存位置与磁盘空间后重新保存原素材，无需重新生成。' }
      : { ok: false, code: 'TRANSPORT', message: '素材下载中断或超时，未完成文件已清理；请稍后重新保存原素材，无需重新生成。' }
  }
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const resolved = config as ResolvedConfig
  if (resolved.refreshRetryMaxDelayMs < resolved.refreshRetryBaseDelayMs) {
    throw new Error('credits-index.refreshRetryMaxDelayMs must be at least refreshRetryBaseDelayMs')
  }
  if (resolved.generationActivityMinReportIntervalMs > resolved.generationActivityReportIntervalMs) {
    throw new Error('credits-index.generationActivityMinReportIntervalMs must not exceed generationActivityReportIntervalMs')
  }
  await registerCreationWorkflows(ctx)
  const apiBaseUrl = normalizeApiBaseUrl(resolved.newApiBaseUrl)
  const stateDir = resolved.stateDir === ''
    ? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugin-data', 'credits')
    : resolved.stateDir
  const store = new SessionStore(ctx, join(stateDir, 'session.json'))
  const imageExecutions = new ImageConcurrency(resolved.imageConcurrency)
  const mediaCatalogCache = new MediaCatalogCache(resolved.mediaCatalogCacheTtlMs)
  const modelMetadataCache = new ModelMetadataCache()
  ctx.effect(() => async () => { await modelMetadataCache.dispose() }, 'credits-index: conditional model metadata reads')
  const mediaDefaultsCache = new MediaDefaultsCache(resolved.mediaCatalogCacheTtlMs)
  const mediaPreferences = new MediaPreferencesStore(join(stateDir, 'media-preferences'))
  const generationPerformance = new GenerationPerformance(resolved.generationPerformanceMaxRecords)
  const imageJobs = new ImageJobs(ctx, resolved.imageForegroundWaitMs)
  ctx.effect(() => () => imageJobs.dispose(), 'credits-index: owned image background execution')
  const imageLife = new AbortController()
  ctx.effect(() => () => { imageLife.abort() }, 'credits-index: image execution lifetime')
  const relayRef = credentialRef(resolved.relayTokenEnv)
  let identityVersion = 0
  registerProductTextModelPolicy(ctx, { revision: () => identityVersion })
  let blockedGenerationEpoch: string | undefined
  let refreshGenerationActivity: () => void = () => undefined
  let productModelPresentation: ProductModelPresentation = { defaultChatModel: null, modelOrder: [] }
  let productModelDisplays: ProductModelDisplayMap | undefined
  let productModelOwner: string | undefined
  /** Last-good status belongs to this exact backend, account and local login, including shared-file changes. */
  const productOwner = (session: StoredSession): string =>
    createHash('sha256').update(JSON.stringify([apiBaseUrl, session.backendBaseUrl, session.account.id, session.token])).digest('hex')
  ctx.on('api-session/prompt-owner', () => {
    const session = store.peek()
    return session?.token === undefined ? 'signed-out' : productOwner(session)
  })
  await registerMediaRequestSelection(ctx, mediaPreferences, async () => {
    const session = await store.read()
    return session?.token === undefined ? undefined
      : { scope: mediaPreferencesScope(apiBaseUrl, session.account.id), owner: productOwner(session) }
  })
  /** A late generation failure may offer recharge only to its initiating product login. */
  const videoBalanceScope = (identity: VideoProjectIdentity): string | undefined => {
    const session = store.peek()
    return session?.token !== undefined && session.account.id === identity.accountId
      && createHash('sha256').update(session.token).digest('hex') === identity.sessionFingerprint
      ? productOwner(session) : undefined
  }
  /** A renderer's financial action belongs to the login it actually observed, never the Host's replacement login. */
  const rechargeOwnerFailure = (session: StoredSession, accountId: unknown, owner: unknown):
    { ok: false; code: 'SESSION_REFRESH_REQUIRED' | 'ACCOUNT_CHANGED'; message: string } | undefined => {
    if (typeof accountId !== 'string' || accountId === '' || typeof owner !== 'string' || !/^[a-f\d]{64}$/u.test(owner)) {
      return { ok: false, code: 'SESSION_REFRESH_REQUIRED', message: '请先刷新当前登录账号，再确认充值；尚未创建订单。' }
    }
    if (accountId !== session.account.id || owner !== productOwner(session)) {
      return { ok: false, code: 'ACCOUNT_CHANGED', message: '登录账号已变化，请核对当前账号后再操作；本次未向新账号提交订单。' }
    }
    return undefined
  }
  /** Recheck a captured login after every awaited financial dependency and before publishing its order. */
  const rechargeOwnerCurrent = async (session: StoredSession, version: number): Promise<boolean> => {
    let current: StoredSession | null
    try { current = await store.read() }
    catch (error) {
      if (error instanceof SessionStorageUnavailableError) return false
      throw error
    }
    return version === identityVersion && current?.token !== undefined && current.token === session.token
      && current.account.id === session.account.id && productOwner(current) === productOwner(session)
  }
  ctx.on('llm/stream', (options, next) => {
    const session = store.peek()
    if (session?.token === undefined || options.provider !== resolved.chatProviderRoute) return next()
    return generationPerformance.stream({ owner: productOwner(session), name: options.model,
      ...options.reasoningEffort === undefined ? {} : { reasoningEffort: String(options.reasoningEffort) } }, next())
  })
  ctx.on('tools/execute', async (exec, next) => {
    const session = store.peek()
    if (session?.token === undefined) return await next()
    return await generationPerformance.tool(productOwner(session), exec.name, next)
  })
  let productCatalog: {
    version: number
    owner: string
    ids: readonly string[]
    limits: ReadonlyMap<string, ProductModelLimits>
    selection: ModelSelection | undefined
  } | undefined
  const productCatalogCurrent = (): boolean => {
    const session = store.peek()
    return session !== null && session !== undefined && productCatalog?.version === identityVersion
      && productCatalog.owner === productOwner(session)
  }
  ctx.on('api-session/model-presentation', (provider, model, next) => {
    const inherited = next()
    if (provider !== resolved.chatProviderRoute || !productCatalogCurrent()
      || !productCatalog?.ids.includes(model) || productModelDisplays === undefined || !Object.hasOwn(productModelDisplays, model)) {
      return inherited
    }
    const display = productModelDisplays[model]
    return display?.description === undefined && display?.badge === undefined ? inherited : { ...inherited, ...display }
  })
  ctx.inject(['agentDefaultModel'], (child) => {
    child.effect(() => child.agentDefaultModel.registerPolicySelection(() =>
      productCatalogCurrent() ? productCatalog?.selection : undefined),
    'credits-index: account-authorized deployment default')
  })
  /** Publish committed account or catalog changes without waiting for observer refreshes. */
  const notifyModelCatalogChanged = (): void => {
    if (modelCatalogClosed) return
    refreshGenerationActivity()
    const warn = (): void => { ctx.logger.warn('credits-index: a model catalog change observer failed') }
    for (const listener of ctx.events.dispatch('emit', ['api-session/model-catalog-changed']) as Array<() => unknown>) {
      try { void Promise.resolve(listener()).catch(warn) } catch { warn() }
    }
  }
  const accountReads = new AccountReadScheduler({ concurrency: resolved.accountReadConcurrency,
    minIntervalMs: resolved.accountReadMinIntervalMs, failureCooldownMs: resolved.accountReadFailureCooldownMs })
  const accountReadLife = new AbortController()
  ctx.effect(() => async () => { accountReadLife.abort(); await accountReads.dispose() }, 'credits-index: bounded account reads')
  const accountScope = (session: StoredSession | null): string => JSON.stringify([apiBaseUrl,
    session?.account.id ?? 'signed-out', session === null ? 'signed-out' : productOwner(session), identityVersion])
  const chatUsage = new ChatUsageReader({ baseUrl: apiBaseUrl, timeoutMs: resolved.timeoutMs,
    cacheTtlMs: resolved.chatUsageCacheTtlMs, concurrency: resolved.chatUsageConcurrency,
    settledTtlMs: resolved.chatUsageSettledTtlMs, pendingTtlMs: resolved.chatUsagePendingTtlMs,
    failureCooldownMs: resolved.accountReadFailureCooldownMs, scheduler: accountReads })
  ctx.effect(() => () => chatUsage.dispose(), 'credits-index: current-account chat ledger')
  let receiptProjection: ProjectionHandle<ChatReceiptState> | undefined
  await ctx.inject(['sessionProjections'], async (projectionContext) => {
    const handle = await projectionContext.sessionProjections.register(chatReceiptProjection)
    projectionContext.effect(() => {
      receiptProjection = handle
      return () => { if (receiptProjection === handle) receiptProjection = undefined }
    })
  })
  let sessionMutations = Promise.resolve()
  /** Serialize session and credential writes so logout cannot be overwritten by an older exchange. */
  const mutateSession = async <T>(run: () => Promise<T>): Promise<T> => {
    const operation = sessionMutations.then(async () => {
      await mkdir(dirname(store.path), { recursive: true })
      return await withFileLock(store.path, async () => {
        store.invalidate()
        return await run()
      }, { waitMs: resolved.timeoutMs + resolved.refreshRetryBaseDelayMs })
    })
    sessionMutations = operation.then(() => undefined, (_failure: unknown) => undefined)
    return await operation
  }

  /** Backend requests preserve the validated deployment path and never follow redirects. */
  const apiFetch = async (route: string, init: RequestInit = {}): Promise<Response> =>
    await fetch(apiUrl(apiBaseUrl, route), { ...init, redirect: 'error' })
  const publicStatusLife = new AbortController()
  const publicStatusReads = new Set<Promise<void>>()
  ctx.effect(() => async () => {
    publicStatusLife.abort()
    await Promise.allSettled([...publicStatusReads])
  }, 'credits-index: public status presentation reads')
  /** Revalidate fixed metadata GETs under the exact login, without caching any task or financial operation. */
  const readModelMetadata = async (owner: string,
    path: '/api/status' | '/api/pricing' | '/v1/models' | '/v1/media-v2/models', headers: HeadersInit,
    signal?: AbortSignal, fresh = false, maximumBytes = Infinity, validation?: MetadataValidation): Promise<Response> =>
    await modelMetadataCache.read(JSON.stringify([apiBaseUrl, owner, identityVersion]), path, headers,
      async (conditional, shared) => await apiFetch(path, { headers: conditional,
        signal: AbortSignal.any([shared, AbortSignal.timeout(resolved.timeoutMs)]) }),
      AbortSignal.any([publicStatusLife.signal, ...signal === undefined ? [] : [signal]]), fresh, maximumBytes, validation)
  const surveyLife = new AbortController()
  const surveyOperations = new Set<Promise<void>>()
  ctx.effect(() => async () => {
    surveyLife.abort()
    await Promise.allSettled([...surveyOperations])
  }, 'credits-index: account-owned onboarding survey')
  /** Launcher facts identify Desktop video traffic for diagnostics, never authorization. */
  const videoClientSource = (): 'desktop' | undefined => ctx.get('profileContext')?.name === 'desktop' ? 'desktop' : undefined
  const videoClientHeaders = (): Record<string, string> => videoClientSource() === 'desktop' ? { 'x-yunshu-client': 'desktop' } : {}
  const diagnosticModelIds = new Set<string>()

  /** Remote artifact redirects cannot move a request onto another service. */
  const mediaFetch = async (url: string, init: RequestInit): Promise<Response> => {
    const target = new URL(url)
    if (target.hostname === '8.133.202.230') {
      if (target.origin !== 'https://8.133.202.230' || !target.pathname.startsWith('/harness/')) {
        throw new Error('artifact URL leaves the harness deployment')
      }
      apiUrl('https://8.133.202.230/harness', target.pathname.slice('/harness'.length) + target.search)
    }
    return await fetch(target, { ...init, redirect: 'error' })
  }

  /**
   * The signed-in account's own relay credential, or null when nobody is.
   *
   * This is the only key generation ever uses: the product's rule is that using
   * it requires a sign-in, and that whatever the account spends is what its
   * balance shows. There is deliberately no fallback — a fallback would mean a
   * request billed to the operator while the panel displays someone else.
   */
  const accountKey = async (live?: StoredSession): Promise<{ key: string } | { reason: 'signed-out' | 'no-credential' }> => {
    const session = live ?? await liveSession()
    if (session?.token === undefined) return { reason: 'signed-out' }
    const key = session.relay?.key
    if (key === undefined || key === '') return { reason: 'no-credential' }
    return { key }
  }

  /** What to say when a generation cannot be sent at all. */
  const noCredential = (reason: 'signed-out' | 'no-credential'): { code: string; message: string } =>
    reason === 'no-credential'
      // A session from before per-account credentials existed: it is a sign-in
      // without a key, and only signing in again can mint one.
      ? { code: 'RELAY_MISSING', message: '这个登录还没有中转凭据，请到「额度」里登出后重新登录一次。' }
      : { code: 'SESSION_REQUIRED', message: '请先在「额度」里用手机号登录，登录后才能生成。' }

  /** Remove the model-route reference when the account signs out. */
  const releaseAccountCredential = async (): Promise<void> => {
    try { await ctx.get('credentials')?.unset(relayRef) } catch (_unwritableCredentialReference: unknown) {
      // A read-only environment reference cannot authorize this session-owned model route.
    }
  }

  /** Publish only this signed-in account's relay key to the model route. */
  const holdAccountCredential = async (key: string): Promise<void> => {
    try { await ctx.get('credentials')?.set(relayRef, key) } catch (_unwritableCredentialReference: unknown) {
      // Live session resolution remains authoritative when the optional reference cache is unwritable.
    }
  }

  /**
   * Ask the configured API which models it serves, split by the endpoint types
   * each one declares. This is the live source the model pickers follow, so a
   * channel added on the new-api side shows up here without any config edit.
   */
  const readNewApiModels = async (session?: StoredSession, signal?: AbortSignal, fresh = false): Promise<{
    ok: boolean
    code?: string
    message?: string
    httpStatus?: number
    chat: string[]
    image: string[]
    video: string[]
    audio: string[]
    limits: ReadonlyMap<string, ProductModelLimits>
    names: ReadonlyMap<string, string>
    versions?: ReadonlyMap<string, ModelConfigVersion | undefined>
    modelConfigRevision?: ModelConfigRevision
  }> => {
    const captured = session ?? await liveSession()
    if (captured?.token === undefined) return { ok: false, ...noCredential('signed-out'),
      chat: [], image: [], video: [], audio: [], limits: new Map(), names: new Map() }
    const owned = await accountKey(captured)
    if ('reason' in owned) return { ok: false, ...noCredential(owned.reason), chat: [], image: [], video: [], audio: [], limits: new Map(), names: new Map() }
    const key = owned.key
    try {
      const response = await readModelMetadata(productOwner(captured), '/v1/models', {
        authorization: `Bearer ${key}`, accept: 'application/json', ...PRODUCT_MODEL_LIMITS_HEADERS,
      }, signal, fresh)
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        const error = modelCatalogHttpError(response.status)
        return { ok: false, code: error.code, message: error.message, httpStatus: response.status,
          chat: [], image: [], video: [], audio: [], limits: new Map(), names: new Map() }
      }
      const payload: unknown = await response.json()
      const data = payload !== null && typeof payload === 'object' && 'data' in payload ? payload.data : undefined
      if (!Array.isArray(data)) return { ok: false, code: 'MODEL_CATALOG_INVALID', message: '模型列表格式无效', chat: [], image: [], video: [], audio: [], limits: new Map(), names: new Map() }
      const modelConfigRevision = readModelConfigRevision(payload as Record<string, unknown>)
      const versions = modelCatalogVersions(data, 'id')
      const chat: string[] = []
      const image: string[] = []
      const video: string[] = []
      const audio: string[] = []
      const limits = new Map<string, ProductModelLimits>()
      const names = new Map<string, string>()
      for (const entry of Array.isArray(data) ? data : []) {
        if (entry === null || typeof entry !== 'object') continue
        const record = entry as Record<string, unknown>
        const id = typeof record.id === 'string' ? record.id : null
        if (id === null) continue
        const declared = declaredModelKind(record)
        if (declared === null) continue
        const kind = declared ?? (/(?:^|[-_.])tts(?:$|[-_.])/iu.test(id) ? 'audio' : 'chat')
        if (kind === 'image') image.push(id)
        else if (kind === 'video') video.push(id)
        else if (kind === 'audio') audio.push(id)
        else {
          chat.push(id)
          limits.set(id, readProductModelLimits(record))
          const name = typeof record.display_name === 'string' ? record.display_name.trim() : ''
          if (name !== '') names.set(id, name)
        }
      }
      return { ok: true, chat, image, video, audio, limits, names, versions,
        ...modelConfigRevision === undefined ? {} : { modelConfigRevision } }
    } catch (cause) {
      const error = cause instanceof ProductModelCapabilitiesError || cause instanceof ModelConfigVersionError
        || cause instanceof ModelCatalogChangedError ? new LlmError('模型目录校验未通过，原消息已保留。', 'MODEL_CATALOG_INVALID')
        : modelCatalogReadError(cause, signal)
      return { ok: false, code: error.code, message: error.message,
        ...error.failure.status === undefined ? {} : { httpStatus: error.failure.status },
        chat: [], image: [], video: [], audio: [], limits: new Map(), names: new Map() }
    }
  }

  /**
   * The deployment's own media catalog: `/api/pricing` is public on new-api, so
   * this read needs no credential and follows the running gateway — add a
   * channel on the new-api side and its declared image and video models appear
   * in the panels. Submission still validates account access and billing.
   */
  const readMediaCatalog = async (signal?: AbortSignal, includePublicUnitPrices = false, fresh = false): Promise<{
    ok: boolean
    code?: string
    message?: string
    group: string | null
    models: ModelCapability[]
    rows?: readonly unknown[]
    modelConfigRevision?: ModelConfigRevision
    projectParallelism?: ReadonlyMap<string, number>
    imageCeilings?: ReadonlyMap<string, number | undefined>
    imageServerRecovery?: ReadonlySet<string>
    imageServerUpdateRequired?: ReadonlySet<string>
    preferencePrices?: ReadonlyMap<string, MediaPreferencePricing>
    legacyVisible?: ReadonlySet<string>
    nativeCatalog?: MediaV2Catalog
  }> => {
    let group: string | null = null
    try {
      const epoch = identityVersion
      const session = await liveSession()
      const owner = session === null ? 'signed-out' : productOwner(session)
      const headers = { accept: 'application/json', ...PRODUCT_MODEL_LIMITS_HEADERS }
      const [self, snapshot] = await Promise.all([
        session === null ? Promise.resolve(null) : readSelf(session),
        mediaCatalogCache.snapshot(JSON.stringify([apiBaseUrl, owner, epoch]), headers,
          () => readModelMetadata(owner, '/api/pricing', headers, signal, fresh), signal),
      ])
      const current = await store.read()
      if (epoch !== identityVersion || (current === null ? 'signed-out' : productOwner(current)) !== owner) {
        return { ok: false, code: 'ACCOUNT_CHANGED', message: '登录状态已变化，请重新读取模型目录；尚未提交生成。', group, models: [] }
      }
      if (session !== null && self === null) return { ok: false, code: 'ACCOUNT_UNAVAILABLE',
        message: '暂时无法核对账号的模型权限，请稍后重试；尚未提交生成。', group, models: [] }
      group = self?.group ?? null
      const { rows, modelConfigRevision } = snapshot
      const order = new Map(productModelPresentation.modelOrder.map((id, index) => [id, index]))
      const last = order.size
      const models = catalogFromPricing(rows, group).toSorted((left, right) =>
        (order.get(left.id) ?? last) - (order.get(right.id) ?? last))
      diagnosticModelIds.clear()
      for (const model of models) diagnosticModelIds.add(model.id)
      const projectParallelism = new Map(models.filter(model => model.kind === 'video')
        .map(model => [model.id, videoProjectParallelism(rows, model.id)]))
      const imageCeilings = new Map(models.filter(model => model.kind === 'image')
        .map(model => [model.id, imageConcurrencyCeiling(rows, model.id)]))
      const imageServerRecovery = new Set(models.filter(model => model.kind === 'image'
        && imageServerResultRecovery(rows, model.id)).map(model => model.id))
      const imageServerUpdateRequired = new Set(models.filter(model => model.kind === 'image'
        && imageServerSubmissionRequiresUpdate(rows, model.id)).map(model => model.id))
      let preferencePrices: ReadonlyMap<string, MediaPreferencePricing> | undefined
      if (includePublicUnitPrices) {
        try { preferencePrices = mediaPreferencePrices(rows, models, resolved.creditsPerYuan) }
        catch (_invalidOptionalPublicPriceMetadata: unknown) {
          // Price display failure cannot remove models or change generation authorization.
          preferencePrices = new Map()
        }
      }
      return { ok: true, group, models, rows,
        ...modelConfigRevision === undefined ? {} : { modelConfigRevision },
        projectParallelism, imageCeilings, imageServerRecovery, imageServerUpdateRequired,
        ...preferencePrices === undefined ? {} : { preferencePrices } }
    } catch (error) {
      const http = error instanceof MediaCatalogReadError ? /^HTTP_(\d{3})$/u.exec(error.code) : null
      const failure = http !== null ? modelCatalogHttpError(Number(http[1]))
        : error instanceof MediaCatalogReadError || error instanceof ModelConfigVersionError
          ? new LlmError('模型目录数据未通过校验，原选择已保留。', 'MODEL_CATALOG_INVALID')
          : modelCatalogReadError(error, signal)
      return {
        ok: false,
        code: failure.code,
        message: failure.message,
        group,
        models: [],
      }
    }
  }

  /**
   * Reference media the panels attached, kept on this machine between the
   * upload and the generation call that inlines it. new-api takes the bytes
   * with the request, so this is the whole "asset store" the local stack needs.
   */
  const referenceDir = join(stateDir, 'refs')

  const MEDIA_TYPE_BY_EXTENSION: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
  }

  /** Persist one uploaded reference and report where it landed. */
  const storeReference = async (
    assetId: string,
    bytes: Buffer,
    mediaType: string,
    originalName: string,
    accountId?: string,
  ): Promise<{ path: string; filename: string }> => {
    await mkdir(referenceDir, { recursive: true, mode: 0o700 })
    const extension = Object.entries(MEDIA_TYPE_BY_EXTENSION).find(([, type]) => type === mediaType)?.[0] ?? 'bin'
    const filename = `${assetId}.${extension}`
    const target = join(referenceDir, filename)
    await writeFile(target, bytes, { mode: 0o600 })
    await writeFile(`${target}.json`, `${JSON.stringify({ mediaType, originalName, ...accountId === undefined ? {} : { accountId } }, null, 2)}\n`, { mode: 0o600 })
    return { path: target, filename }
  }

  /** Read one stored reference back, with the media type it was uploaded as. */
  const readReference = async (assetId: string): Promise<{
    bytes: Buffer
    mediaType: string
    filename: string
    accountId?: string
  } | null> => {
    if (!/^ma_[A-Za-z0-9]{1,64}$/.test(assetId)) return null
    try {
      const entries = await readdir(referenceDir)
      const match = entries.find(entry => entry.startsWith(`${assetId}.`) && !entry.endsWith('.json'))
      if (match === undefined) return null
      const bytes = await readFile(join(referenceDir, match))
      const meta = JSON.parse(await readFile(join(referenceDir, `${match}.json`), 'utf8')) as { mediaType?: unknown; originalName?: unknown; accountId?: unknown }
      const extension = match.split('.').pop() ?? 'bin'
      return {
        bytes,
        mediaType: typeof meta.mediaType === 'string' ? meta.mediaType : MEDIA_TYPE_BY_EXTENSION[extension] ?? 'application/octet-stream',
        filename: typeof meta.originalName === 'string' ? meta.originalName : match,
        ...typeof meta.accountId === 'string' ? { accountId: meta.accountId } : {},
      }
    } catch {
      return null
    }
  }

  /** Snapshot only an authorized workspace file, sharing upload signatures and byte limits. */
  const normalizeVideoReference = async (
    value: string,
    kind: 'image' | 'video' | 'audio',
    workspaceRoot: string | undefined,
    references: Map<string, string>,
    signal: AbortSignal,
    accountId?: string,
  ): Promise<string> => {
    const maxBytes = Math.min(resolved.videoProjectReferenceMaxBytes, (kind === 'image' ? 6 : kind === 'audio' ? 15 : 32) * 1024 * 1024)
    if (/^ma_[A-Za-z0-9]{1,64}$/u.test(value)) {
      const stored = await readReference(value)
      signal.throwIfAborted()
      if (stored === null || !stored.mediaType.startsWith(`${kind}/`) || !referenceSignature(stored.bytes, stored.mediaType) || stored.bytes.length > maxBytes) {
        throw new VideoProjectError('VIDEO_REFERENCE_INVALID', '参考素材不存在、类型不匹配或超过大小限制，请重新添加对应素材')
      }
      if (accountId !== undefined) {
        const current = await liveSession()
        signal.throwIfAborted()
        if (current?.account.id !== accountId || stored.accountId !== accountId) throw new VideoProjectError('VIDEO_REFERENCE_INVALID',
          '参考素材不属于当前账号或缺少账号凭据，请在当前账号下重新添加素材；尚未提交生成。')
      }
      return value
    }
    if (workspaceRoot === undefined || !isAbsolute(workspaceRoot)) throw new VideoProjectError('WORKSPACE_REQUIRED', '请先选择工作区文件夹，再使用参考素材路径')
    const fileSystem = ctx.get('fs')
    if (fileSystem === undefined) throw new VideoProjectError('VIDEO_EDIT_SERVICE_UNAVAILABLE', '当前工作区的文件服务未准备好，请联系管理员')
    const cacheKey = `${kind}:${value}`
    const cached = references.get(cacheKey)
    if (cached !== undefined) return cached
    const root = await fileSystem.resolve(workspaceRoot, { signal })
    const target = await fileSystem.resolve(value, { cwd: workspaceRoot, signal })
    const entry = await fileSystem.lstat(value, { cwd: workspaceRoot }, signal)
    if (entry?.type !== 'file' || !fileSystem.contains(root, target)) {
      throw new VideoProjectError('VIDEO_REFERENCE_INVALID', '参考素材必须是当前工作区内可读取的普通文件')
    }
    if (entry.size !== undefined && entry.size > maxBytes) throw new VideoProjectError('VIDEO_REFERENCE_INVALID', '参考素材超过大小限制，请缩小后重试')
    const bytes = Buffer.from(await fileSystem.readBytes(target, signal, maxBytes))
    const mediaType = [...ALLOWED_ASSET_TYPES, ...ALLOWED_REFERENCE_VIDEO_TYPES, ...ALLOWED_REFERENCE_AUDIO_TYPES]
      .find(type => referenceSignature(bytes, type))
    if (mediaType === undefined || !mediaType.startsWith(`${kind}/`)) {
      throw new VideoProjectError('VIDEO_REFERENCE_INVALID', '请提供对应类型的 PNG、JPEG、WebP 图片、MP4/MOV 视频或 WAV/MP3 音频')
    }
    const id = 'ma_' + randomBytes(16).toString('hex')
    signal.throwIfAborted()
    const account = await liveSession()
    if (account === null) throw new VideoProjectError('VIDEO_ACCOUNT_REQUIRED', '请先登录后使用参考素材')
    if (accountId !== undefined && account.account.id !== accountId) throw new VideoProjectError('ACCOUNT_CHANGED',
      '登录账号已变化，尚未提交生成；请在当前账号下重新添加素材。')
    await storeReference(id, bytes, mediaType, basename(fileSystem.processPath(target)), account.account.id)
    references.set(cacheKey, id)
    return id
  }

  /** Capture one public default separately from chat-model synchronization and before any generation. */
  const readMediaDefault = async (kind: 'image' | 'video', signal?: AbortSignal,
    suppliedCatalog?: readonly ModelCapability[]): Promise<MediaDefaultSelection> => {
    const version = identityVersion
    const session = await liveSession()
    if (session?.token === undefined) throw new CreativeError('SESSION_REQUIRED', 409, '请先登录后读取默认模型；尚未提交生成。')
    const owner = productOwner(session)
    const current = async (): Promise<void> => {
      const latest = await store.read()
      if (version !== identityVersion || latest?.token === undefined || productOwner(latest) !== owner) {
        throw new CreativeError('ACCOUNT_CHANGED', 409, '登录账号已变化，请重新读取默认模型；尚未提交生成。')
      }
    }
    const life = AbortSignal.any([publicStatusLife.signal, ...signal === undefined ? [] : [signal],
      AbortSignal.timeout(resolved.timeoutMs)])
    const catalog = suppliedCatalog === undefined ? await readMediaCatalog(life) : { ok: true, models: suppliedCatalog }
    const [defaults, visible] = await Promise.all([
      mediaDefaultsCache.read(JSON.stringify([apiBaseUrl, owner, version]),
        () => readModelMetadata(owner, '/api/status', { accept: 'application/json' }, life, false, 1024 * 1024), life, current),
      readNewApiModels(session, life),
    ])
    await current()
    life.throwIfAborted()
    if (!visible.ok || !catalog.ok) throw new CreativeError('DEFAULT_MEDIA_MODEL_UNAVAILABLE', 409,
      '暂时无法核对默认模型的当前账号权限；尚未提交生成。请重新读取模型目录后重试。')
    return mediaDefaultSelection(defaults, kind, catalog.models,
      new Set([...visible.chat, ...visible.image, ...visible.video, ...visible.audio,
        ...suppliedCatalog?.filter(model => model.execution === 'media-v2').map(model => model.id) ?? []]))
  }

  /** Preserve the selected identity even when its complete output specification still needs a choice. */
  const listedMediaDefault = async (
    exec: ToolRunContext, kind: 'image' | 'video', models: readonly ModelCapability[],
    accountId: string, signal: AbortSignal,
  ): Promise<{
    default_model_id?: string
    default_configured?: boolean
    default_available?: boolean
    default_error_code?: string
    default_error_message?: string
    default_source?: string
    selected_parameters?: Record<string, string | number | boolean>
  }> => {
    let metadata: {
      default_model_id?: string
      default_configured?: boolean
      default_available?: boolean
      default_source?: string
      selected_parameters?: Record<string, string | number | boolean>
    } = {}
    try {
      const scope = mediaPreferencesScope(apiBaseUrl, accountId)
      const choice = mediaRequestModelChoiceOf(exec, kind, models, scope)
      if (choice !== undefined) {
        metadata = { default_model_id: choice.model, default_configured: true,
          default_available: models.some(model => model.kind === kind && model.id === choice.model),
          default_source: choice.source, selected_parameters: { ...choice.parameters } }
        if (models.some(model => model.kind === kind && model.id === choice.model && model.execution === 'media-v2')) {
          validateMediaPreference(kind, { model: choice.model, parameters: choice.native === undefined ? { ...choice.parameters } : {},
            ...choice.native === undefined ? {} : { native: choice.native } }, models)
          return metadata
        }
        const { model: _model, ...parameters } = resolveMediaRequestSelection(exec, kind, {}, models, scope,
          kind === 'video' ? { videoProject: true } : undefined)
        return { ...metadata, selected_parameters: parameters }
      }
      const selected = await readMediaDefault(kind, signal, models)
      return { ...selected.model === null ? {} : { default_model_id: selected.model },
        default_configured: selected.configured, default_available: selected.available,
        default_source: selected.configured ? 'platform' : 'legacy' }
    } catch (error) {
      return { ...metadata, default_error_code: error instanceof CreativeError ? error.code : 'DEFAULT_MEDIA_CONFIG_UNAVAILABLE',
        default_error_message: error instanceof CreativeError ? error.message : '暂时无法确认默认模型，请重新读取当前目录；尚未提交生成。' }
    }
  }

  /** Read pricing before authorization and retry one publication change without losing endpoint failures. */
  const readConsistentMediaCatalogPair = async (session?: StoredSession, signal?: AbortSignal, includePublicUnitPrices = false) => {
    let catalog = await readMediaCatalog(signal, includePublicUnitPrices)
    let visible = await readNewApiModels(session, signal)
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!catalog.ok || !visible.ok) break
      try {
        assertModelCatalogConsistent(visible.versions ?? new Map(), catalog.rows ?? [], visible.limits)
        break
      } catch (error) {
        if (!(error instanceof ModelCatalogChangedError) || attempt === 1) {
          throw new CreativeError('MODEL_CONFIG_CHANGED', 409, '模型配置已变化，请刷新当前目录后重新发起；尚未提交生成。')
        }
        mediaCatalogCache.clear()
        catalog = await readMediaCatalog(signal, includePublicUnitPrices, true)
        visible = await readNewApiModels(session, signal, true)
      }
    }
    return { catalog, visible }
  }

  /** Read pricing first so older endpoint caches have complete model declarations before authorization. */
  const readAuthorizedMediaCatalog = async (session: StoredSession, signal?: AbortSignal,
    publicUnitPrices?: Map<string, MediaPreferencePricing>) => {
    const owner = productOwner(session)
    const epoch = identityVersion
    const { catalog, visible } = await readConsistentMediaCatalogPair(session, signal, publicUnitPrices !== undefined)
    const latest = await store.read()
    if (epoch !== identityVersion || latest?.token === undefined || productOwner(latest) !== owner) {
      throw new CreativeError('ACCOUNT_CHANGED', 409, '登录状态已变化，请重新读取模型目录。')
    }
    if (!catalog.ok || !visible.ok) throw new CreativeError('MODEL_CATALOG_UNAVAILABLE', 409,
      '当前无法读取账号可用的创作模型，请稍后重试；尚未提交生成。')
    const allowed = new Set([...visible.chat, ...visible.image, ...visible.video, ...visible.audio])
    let models = catalog.models.filter(model => allowed.has(model.id) || model.execution === 'media-v2')
    const nativeCatalog = models.some(model => model.execution === 'media-v2') ? await readNativeCatalog(session, signal) : undefined
    if (nativeCatalog !== undefined) {
      const confirmed = new Set(nativeCatalog.models.filter(model => model.enabled).map(model => model.id))
      models = models.flatMap((model) => {
        if (model.execution !== 'media-v2' || confirmed.has(model.id)) return [model]
        if (!allowed.has(model.id)) return []
        const { execution: _nativeUnavailableForAccount, ...original } = model
        return [original]
      })
    }
    if (publicUnitPrices !== undefined) for (const model of models) {
      const price = catalog.preferencePrices?.get(model.id)
      if (price !== undefined) publicUnitPrices.set(model.id, price)
    }
    return { ...catalog, models, legacyVisible: allowed, ...nativeCatalog === undefined ? {} : { nativeCatalog } }
  }

  const readPreferenceCatalog = async (session: StoredSession, signal?: AbortSignal,
    publicUnitPrices?: Map<string, MediaPreferencePricing>): Promise<ModelCapability[]> => {
    const catalog = await readAuthorizedMediaCatalog(session, signal, publicUnitPrices)
    return await nativePreferenceModels(session, catalog.models, signal, publicUnitPrices, catalog.legacyVisible, catalog.nativeCatalog)
  }

  /** Read native permissions under the same initiating login as the legacy listing. */
  const readNativeCatalog = async (session: StoredSession, signal?: AbortSignal) => {
    const life = signal ?? AbortSignal.timeout(resolved.timeoutMs)
    const epoch = identityVersion, owner = productOwner(session)
    const account = await captureMediaV2Account(life)
    const native = await mediaV2Client.catalog(account, life)
    const latest = await store.read()
    if (epoch !== identityVersion || latest?.token === undefined || productOwner(latest) !== owner || !await account.isCurrent()) {
      throw new CreativeError('ACCOUNT_CHANGED', 409, '登录状态已变化，请重新读取原生模型目录。')
    }
    return native
  }

  /** Native permission is confirmed before a public runtime hint can shadow a legacy choice. */
  const nativePreferenceModels = async (session: StoredSession, models: readonly ModelCapability[], signal?: AbortSignal,
    publicUnitPrices?: Map<string, MediaPreferencePricing>, legacyVisible?: ReadonlySet<string>,
    suppliedNative?: MediaV2Catalog): Promise<ModelCapability[]> => {
    const preferred = new Set(models.filter(model => model.execution === 'media-v2').map(model => model.id))
    let native: MediaV2Catalog
    try { native = suppliedNative ?? await readNativeCatalog(session, signal) }
    catch (error) {
      // Older deployments have no native endpoint. A published native hint must not take this compatibility path.
      if (error instanceof MediaV2Error && error.status === 404 && preferred.size === 0) {
        return models.filter(model => model.kind === 'image' || model.kind === 'video')
      }
      throw error
    }
    const legacyIds = new Set(models.map(model => model.id))
    const confirmed = new Set(native.models.filter(model => model.enabled
      && (preferred.has(model.id) || !legacyIds.has(model.id))).map(model => model.id))
    const legacy = models.flatMap((model) => {
      if (model.kind !== 'image' && model.kind !== 'video' || confirmed.has(model.id)) return []
      if (model.execution !== 'media-v2') return [model]
      if (legacyVisible?.has(model.id) !== true) return []
      const { execution: _nativeUnavailableForAccount, ...original } = model
      return [original]
    })
    const projected = native.models.filter(model => confirmed.has(model.id)).flatMap((model) => {
      const projection = projectNativeMediaDirectory(model)
      return projection === undefined ? [] : [projection]
    })
    for (const id of confirmed) publicUnitPrices?.delete(id)
    if (publicUnitPrices !== undefined) for (const [id, price] of nativeMediaPreferencePrices(native.models, projected)) {
      publicUnitPrices.set(id, price)
    }
    return [...legacy, ...projected]
  }

  /** Apply only this exact human request's captured choices; recovery calls do not enter here. */
  const resolveChatMediaSelection = async <T extends Readonly<Record<string, unknown>>>(
    exec: ToolRunContext, kind: 'image' | 'video', args: T, context?: MediaRequestSelectionContext,
  ): Promise<T & { readonly model?: string }> => {
    const requested = typeof args.model === 'string' ? { ...args, model: canonicalMediaModelId(kind, args.model) } : args
    let currentScope: string | undefined
    const needed = await needsMediaRequestSelectionCatalog(exec, kind, async () => {
      const local = await store.read()
      currentScope = local?.token === undefined ? undefined : mediaPreferencesScope(apiBaseUrl, local.account.id)
      return currentScope
    })
    if (!needed) return resolveMediaRequestSelection(exec, kind, requested, [], currentScope ?? '', context)
    const session = await liveSession()
    if (session?.token === undefined) throw new CreativeError('UNAUTHORIZED', 409, '请先登录后生成。')
    const models = await readPreferenceCatalog(session, exec.signal)
    const choice = mediaRequestModelChoiceOf(exec, kind, models, mediaPreferencesScope(apiBaseUrl, session.account.id))
    if (models.some(model => model.execution === 'media-v2' && model.id === (choice?.model ?? requested.model))) {
      throw new CreativeError('NATIVE_MEDIA_REQUIRED', 409,
        '所选型号使用原生媒体工具；请先用 list_media_models_v2 读取同一型号的当前参数，再报价生成。已保留偏好和素材，尚未提交生成。')
    }
    if (kind === 'video' && context?.videoProject === true) {
      let plannedDurations = Array.isArray(args.shot_durations_seconds)
        && args.shot_durations_seconds.every(value => typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
        ? args.shot_durations_seconds as number[] : undefined
      if (plannedDurations === undefined && typeof args.plan_id === 'string') {
        const binding = await bindCurrentVideoAccount()
        const plan = await creative.plan(creativeOwner(exec, binding.identity), args.plan_id)
        const requested = Array.isArray(args.shot_ids) ? new Set(args.shot_ids) : undefined
        const shots = plan.shots.filter(shot => requested === undefined || requested.has(shot.id))
        if (shots.length > 0 && shots.every(shot => typeof shot.durationSeconds === 'number' && Number.isSafeInteger(shot.durationSeconds))) {
          plannedDurations = shots.flatMap(shot => shot.durationSeconds === undefined ? [] : [shot.durationSeconds])
        }
      }
      context = { ...context, ...plannedDurations === undefined ? {} : { plannedDurations } }
    }
    return resolveMediaRequestSelection(exec, kind, requested, models, mediaPreferencesScope(apiBaseUrl, session.account.id), context)
  }

  /** One published media capability, or a readable catalog lookup failure. */
  const capabilityFor = async (
    kind: 'image' | 'video',
    id: string | null,
    signal?: AbortSignal,
  ): Promise<{ ok: true; model: ModelCapability; imageCeiling?: number; serverResultRecovery?: boolean }
    | { ok: false; code: string; message: string; catalog: ModelCapability[] }> => {
    const session = await liveSession()
    let catalog: Awaited<ReturnType<typeof readMediaCatalog>>
    try { catalog = session?.token === undefined ? await readMediaCatalog(signal) : await readAuthorizedMediaCatalog(session, signal) }
    catch (error) {
      return { ok: false, code: error instanceof CreativeError ? error.code : 'MODEL_CATALOG_UNAVAILABLE',
        message: error instanceof CreativeError ? error.message : '当前无法核对模型配置，请刷新后重试；尚未提交生成。', catalog: [] }
    }
    if (!catalog.ok) return { ok: false, code: catalog.code ?? 'CATALOG_FAILED', message: catalog.message ?? '模型表不可用', catalog: [] }
    if (id === null) id = requireMediaDefault(await readMediaDefault(kind, signal, catalog.models))
    const model = pickModel(catalog.models, kind, id)
    if (model === null) {
      return {
        ok: false,
        code: id === null ? 'NO_MEDIA_MODEL' : 'MODEL_NOT_AVAILABLE',
        message: id === null
          ? `本机 new-api 当前没有可用的${kind === 'image' ? '生图' : '生视频'}模型`
          : `模型 ${id} 不在你的分组（${catalog.group ?? '未知'}）可用范围内`,
        catalog: catalog.models,
      }
    }
    if (model.execution === 'media-v2') return { ok: false, code: 'NATIVE_MEDIA_REQUIRED',
      message: '所选型号使用原生媒体参数，请通过“模型与处理”或 list_media_models_v2 读取同一型号；已保留原素材，尚未提交生成。',
      catalog: catalog.models }
    if (kind === 'image' && catalog.imageServerUpdateRequired?.has(model.id) === true) {
      return { ok: false, code: 'IMAGE_SERVER_UPDATE_REQUIRED',
        message: '当前服务端尚未支持此模型的图片回执恢复，暂未提交且不会扣费；请稍后重试或选择其他图片模型。', catalog: catalog.models }
    }
    const imageCeiling = kind === 'image' ? catalog.imageCeilings?.get(model.id) : undefined
    return { ok: true, model, ...imageCeiling === undefined ? {} : { imageCeiling },
      ...kind !== 'image' ? {} : { serverResultRecovery: catalog.imageServerRecovery?.has(model.id) === true } }
  }

  /** What one media generation produced, in the shape both callers report. */
  interface MediaOutcome {
    readonly ok: boolean
    readonly code?: string | undefined
    readonly message?: string | undefined
    readonly model?: string | undefined
    readonly taskId?: string | undefined
    readonly serverTaskId?: string | undefined
    readonly requestId?: string | undefined
    readonly imageReceipt?: CreativeImageReceipt | undefined
    readonly videoReceipt?: CreativeVideoReceipt | undefined
    readonly submissionState?: 'not-submitted' | 'pending' | 'unknown' | 'failed' | 'completed' | undefined
    readonly path?: string | undefined
    readonly balanceRejection?: VideoBalanceRejection
    readonly financial_resolution?: MediaFinancialResolution
  }

  /** A gateway refusal may be unsubmitted upstream while its local HTTP receipt must remain immutable. */
  const mediaDispatchNotStarted = (outcome: MediaOutcome): boolean => outcome.submissionState === 'not-submitted'
    && [outcome.imageReceipt, outcome.videoReceipt].every(receipt => receipt === undefined
      || receipt.phase === 'submitting' && receipt.taskId === undefined
      && receipt.serverTaskId === undefined && receipt.requestId === undefined)

  /**
   * Submit one prepared video job to the configured API and wait for its file.
   * The server's task plugin maps the prepared fields to its selected upstream.
   */
  const runVideoTask = async (
    key: string, route: string, request: Record<string, unknown>, signal = new AbortController().signal,
    submitting?: () => Promise<void>, received?: (receipt: CreativeVideoReceipt) => Promise<void>,
    resumeReceipt?: CreativeVideoReceipt, currentKey?: () => Promise<string>, savedOutput?: (path: string) => Promise<void>,
    reuseSavedOutput?: (bytes: Uint8Array) => Promise<string | undefined>,
    origin?: ArtifactOrigin,
    foregroundWaitMs?: number,
    beforeSubmit?: (signal: AbortSignal) => Promise<void>,
    activity?: CreationTaskObserver,
    naming?: Omit<MediaFilenameOptions, 'extension'>,
    modelConfigBinding?: MediaModelConfigBinding,
    resumeFinancialResolution?: MediaFinancialResolution,
  ): Promise<MediaOutcome> => {
    let output: CapturedMediaOutput | undefined
    let submitKey = key
    let preparedSubmission: ReturnType<typeof videoSubmission> | undefined
    return executeVideoTask({
      ...resumeFinancialResolution === undefined ? {} : { resumeFinancialResolution },
      ...modelConfigBinding === undefined ? {} : { modelConfigBinding },
      ...activity === undefined ? {} : { activity },
      ...origin === undefined ? {} : { origin },
      model: resumeReceipt?.model ?? readString(request, 'model') ?? '', route,
      backendFingerprint: createHash('sha256').update(apiBaseUrl).digest('hex'), signal,
      submitTimeoutMs: Math.max(resolved.timeoutMs, resolved.videoSubmitTimeoutMs, 180_000), taskTimeoutMs: resolved.videoTaskTimeoutMs,
      queryTimeoutMs: resolved.timeoutMs, pollIntervalMs: resolved.videoPollIntervalMs, queryRetryLimit: resolved.videoQueryRetryLimit,
      ...foregroundWaitMs === undefined ? {} : { foregroundWaitMs },
      prepare: async (operationSignal) => { output = await captureMediaOutput(ctx.get('artifactStorage'), join(stateDir, 'media'), operationSignal, resumeReceipt === undefined ? origin : resumeReceipt.origin, 'final') },
      ...submitting === undefined ? {} : { submitting }, ...received === undefined ? {} : { received },
      ...resumeReceipt === undefined ? {} : { resumeReceipt },
      beforeSubmit: async (operationSignal) => {
        submitKey = await currentKey?.() ?? key
        preparedSubmission = videoSubmission(request)
        await beforeSubmit?.(operationSignal)
      },
      submit: async (operationSignal) => {
        operationSignal.throwIfAborted()
        const submission = preparedSubmission ?? videoSubmission(request)
        return apiFetch(route, { method: 'POST', headers: { authorization: `Bearer ${submitKey}`, accept: 'application/json', ...submission.headers, ...videoClientHeaders(), ...modelConfigVersionHeaders(modelConfigBinding?.modelConfigVersion) }, body: submission.body, signal: operationSignal })
      },
      read: async (taskId, operationSignal, canonical) => {
        const ownedKey = await currentKey?.() ?? key
        operationSignal.throwIfAborted()
        const queryRoute = canonical === true || (resumeReceipt?.model ?? readString(request, 'model')) === 'MiniMax-H3' ? '/v1/tasks' : route
        const response = await apiFetch(`${queryRoute}/${encodeURIComponent(taskId)}`, { headers: { authorization: `Bearer ${ownedKey}`, accept: 'application/json', ...videoClientHeaders() }, signal: operationSignal })
        if (canonical !== true || response.status !== 404 || queryRoute === route) return response
        await response.body?.cancel()
        const fallbackKey = await currentKey?.() ?? key
        operationSignal.throwIfAborted()
        return apiFetch(`${route}/${encodeURIComponent(taskId)}`, { headers: { authorization: `Bearer ${fallbackKey}`, accept: 'application/json', ...videoClientHeaders() }, signal: operationSignal })
      },
      save: async (taskId, operationSignal) => {
        const ownedKey = await currentKey?.() ?? key
        operationSignal.throwIfAborted()
        const response = await apiFetch(`/v1/videos/${encodeURIComponent(taskId)}/content`, {
          headers: { authorization: `Bearer ${ownedKey}`, accept: 'video/mp4', ...videoClientHeaders() }, redirect: 'error', signal: AbortSignal.any([operationSignal, AbortSignal.timeout(300_000)]),
        })
        if (!response.ok) { await response.body?.cancel(); throw new VideoProjectError('VIDEO_CONTENT_UNAVAILABLE', '原视频暂时无法下载，请继续查询原任务，不要重新生成。') }
        const declared = Number(response.headers.get('content-length'))
        if (Number.isFinite(declared) && declared > resolved.videoProjectDownloadMaxBytes) {
          await response.body?.cancel()
          throw new VideoProjectError('VIDEO_CONTENT_LIMIT', '原视频超过本机保存上限，请保留任务并联系管理员；不要重新生成。')
        }
        if (response.body === null) throw new VideoProjectError('VIDEO_CONTENT_INVALID', '原视频尚无可下载内容，请稍后查询原任务。')
        const reader = response.body.getReader()
        const chunks: Uint8Array[] = []
        let size = 0
        try {
          for (;;) {
            operationSignal.throwIfAborted()
            const chunk = await reader.read()
            if (chunk.done) break
            size += chunk.value.byteLength
            if (size > resolved.videoProjectDownloadMaxBytes) throw new VideoProjectError('VIDEO_CONTENT_LIMIT', '原视频超过本机保存上限，请保留任务并联系管理员；不要重新生成。')
            chunks.push(chunk.value)
          }
        } finally {
          await reader.cancel().catch((_closedBody: unknown) => { /* Completion or cancellation already released this transfer. */ })
          reader.releaseLock()
        }
        const bytes = Buffer.concat(chunks)
        if (bytes.length < 12 || bytes.subarray(4, 8).toString('ascii') !== 'ftyp') throw new VideoProjectError('VIDEO_CONTENT_INVALID', '原视频文件暂时无法确认，请继续查询原任务，不要重新生成。')
        await currentKey?.()
        operationSignal.throwIfAborted()
        const existing = await reuseSavedOutput?.(bytes)
        operationSignal.throwIfAborted()
        if (existing !== undefined) { await savedOutput?.(existing); return existing }
        if (output === undefined) throw new Error('Video output was not prepared')
        const saved = await output.write(mediaFilename({ ...naming, prompt: naming?.prompt ?? readString(request, 'prompt') ?? '',
          role: naming?.role ?? 'video', extension: 'mp4' }), bytes)
        await savedOutput?.(saved.path)
        return saved.path
      },
    })
  }

  /** Only stored references reach a request; anything else is dropped. */
  const referenceIds = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.startsWith('ma_')) : []

  /**
   * Turn a panel or tool request into the body the gateway's video plugins
   * decode, refusing anything the chosen model's declared capability would
   * reject — a wrong duration, an unsupported resolution, or a frame/reference
   * combination the model forbids.
   */
  const buildVideoRequest = async (
    model: ModelCapability,
    body: Record<string, unknown>,
  ): Promise<{ ok: true; request: Record<string, unknown> } | { ok: false; code: string; message: string }> => {
    if (model.execution === 'media-v2') return { ok: false, code: 'NATIVE_MEDIA_REQUIRED',
      message: '该型号必须使用原生媒体参数报价，不能转换成旧版视频请求；已保留原素材，尚未提交生成。' }
    const params = model.params as VideoParams
    body = canonicalMediaRequestParameters(model, body)
    for (const field of ['size', 'resolution', 'ratio', 'mode', 'quality']) {
      if (body[field] !== undefined && (typeof body[field] !== 'string' || body[field].trim() === '')) {
        return { ok: false, code: 'INVALID_REQUEST', message: `${field} 需要是有效的模型参数；尚未提交生成` }
      }
    }
    if (body.seed !== undefined && (typeof body.seed !== 'number' || !Number.isSafeInteger(body.seed))) {
      return { ok: false, code: 'INVALID_REQUEST', message: '随机种子需要是安全整数；尚未提交生成' }
    }
    if (body.audio !== undefined && typeof body.audio !== 'boolean') {
      return { ok: false, code: 'INVALID_REQUEST', message: '音频开关需要是布尔值；尚未提交生成' }
    }
    if (body.durationSeconds !== undefined && (typeof body.durationSeconds !== 'number' || !Number.isSafeInteger(body.durationSeconds))) {
      return { ok: false, code: 'DURATION_NOT_SUPPORTED', message: '视频时长需要是合法整数；尚未提交生成。' }
    }
    if (body.watermark !== undefined && (typeof body.watermark !== 'boolean' || !params.watermark)) {
      return { ok: false, code: 'PARAMETER_NOT_SUPPORTED', message: '当前型号不支持该水印开关；尚未提交生成。' }
    }
    const prompt = readString(body, 'prompt') ?? ''
    if (body.size !== undefined && params.specifications === undefined) {
      return { ok: false, code: 'PARAMETER_NOT_SUPPORTED', message: '请使用当前模型目录公布的分辨率；尚未提交生成。' }
    }
    const complete = resolveMediaSpecification(params.specifications, {
      ...typeof body.size !== 'string' ? {} : { size: body.size },
      ...typeof body.resolution !== 'string' ? {} : { resolution: body.resolution },
      ...typeof body.durationSeconds !== 'number' ? {} : { seconds: body.durationSeconds },
      ...typeof body.ratio !== 'string' ? {} : { ratio: body.ratio },
      ...typeof body.quality !== 'string' ? {} : { quality: body.quality },
      ...typeof body.mode !== 'string' ? {} : { mode: body.mode },
    })
    if (!complete.ok) return complete
    const specification = complete.specification
    const resolution = specification.resolution ?? null
    if (resolution !== null && !params.resolutions.includes(resolution)) {
      return { ok: false, code: 'RESOLUTION_NOT_SUPPORTED', message: `${model.id} 的分辨率可选：${params.resolutions.join('、')}` }
    }
    const durations = videoDurations(params, resolution)
    const duration = specification.seconds === undefined
      ? params.defaultDuration !== undefined && durations.includes(params.defaultDuration) ? params.defaultDuration : durations[0]
      : specification.seconds
    if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || !durations.includes(duration)) {
      return { ok: false, code: 'DURATION_NOT_SUPPORTED', message: `${model.id} 当前分辨率的时长可选：${durations.join('、') || '无'} 秒，请选择受支持的分辨率和时长` }
    }
    let ratio = specification.ratio ?? null
    if (ratio !== null && model.source !== 'plugin:blackrxai-video' && !params.ratios.includes(ratio)) {
      return { ok: false, code: 'RATIO_NOT_SUPPORTED', message: `${model.id} 的画面比例可选：${params.ratios.join('、')}` }
    }
    // Quality tiers, seed and the audio switch exist only where the vendor's
    // own route reads them; everything else is refused by name rather than
    // silently dropped on the floor.
    const mode = specification.mode ?? null
    const quality = specification.quality ?? null
    if (quality !== null && !(params.qualities ?? []).includes(quality)) {
      return { ok: false, code: 'QUALITY_NOT_SUPPORTED', message: `${model.id} 的质量档位可选：${(params.qualities ?? []).join('、') || '无'}；尚未提交生成。` }
    }
    if (mode !== null && model.source !== 'plugin:blackrxai-video' && !params.modes.includes(mode)) {
      return { ok: false, code: 'MODE_NOT_SUPPORTED', message: params.modes.length === 0
        ? `${model.id} 不支持档位参数，请移除 mode 后重试；尚未提交生成`
        : `${model.id} 的档位可选：${params.modes.join('、')}` }
    }
    const seed = typeof body.seed === 'number' && Number.isInteger(body.seed) ? body.seed : null
    if (seed !== null && !params.seed) {
      return { ok: false, code: 'SEED_NOT_SUPPORTED', message: `${model.id} 不支持随机种子` }
    }
    const audio = typeof body.audio === 'boolean' ? body.audio : null
    if (audio !== null && !params.audioToggle && (params.audioOutput === 'unknown' || audio !== params.audio)) {
      return { ok: false, code: 'AUDIO_NOT_SUPPORTED', message: params.audioOutput === 'unknown'
        ? `${model.id} 接口没有独立音频开关，声音效果需以成片为准；若接受上游默认输出，请省略 audio 参数。需要明确的对白音轨时请选择已声明支持音频的模型，不能假定该模型必定无声。尚未提交生成。`
        : params.audio ? `${model.id} 原生生成音频，不能关闭音轨` : `${model.id} 不支持生成音频` }
    }
    for (const field of ['frameImages', 'referenceImages', 'referenceVideos', 'referenceAudios']) {
      const ids = body[field]
      if (ids !== undefined && (!Array.isArray(ids)
        || ids.some(id => typeof id !== 'string' || !/^ma_[A-Za-z0-9]{1,64}$/u.test(id)))) {
        return { ok: false, code: 'REFERENCE_MISSING', message: '参考素材编号无效，请重新添加对应素材' }
      }
    }
    const frames = referenceIds(body.frameImages)
    const referenceImages = referenceIds(body.referenceImages)
    const referenceVideos = referenceIds(body.referenceVideos)
    const referenceAudios = referenceIds(body.referenceAudios)
    if (frames.length > 0 && params.frameRatios !== undefined) {
      if (params.frameRatios.length === 0) return { ok: false, code: 'RATIO_NOT_SUPPORTED', message: `${model.id} 的首尾帧比例与当前模型目录配置不匹配，请切换模型；尚未提交生成。` }
      if (ratio === null) ratio = params.frameRatios[0] ?? null
      else if (!params.frameRatios.includes(ratio)) return { ok: false, code: 'RATIO_NOT_SUPPORTED', message: `${model.id} 的首尾帧比例可选：${params.frameRatios.join('、')}；尚未提交生成。` }
    }
    const caps: readonly [string, number, number][] = [
      ['首尾帧图', frames.length, params.maxFrameImages],
      ['参考图', referenceImages.length, params.maxReferenceImages],
      ['参考视频', referenceVideos.length, params.maxReferenceVideos],
      ['参考音频', referenceAudios.length, params.maxReferenceAudios],
    ]
    for (const [label, used, allowed] of caps) {
      if (used > allowed) {
        return {
          ok: false,
          code: 'REFERENCES_NOT_SUPPORTED',
          message: allowed === 0 ? `${model.id} 不支持${label}` : `${model.id} 最多接受 ${String(allowed)} 个${label}`,
        }
      }
    }
    if (!params.mixFramesAndReferences && frames.length > 0
      && referenceImages.length + referenceVideos.length + referenceAudios.length > 0) {
      return { ok: false, code: 'MIX_NOT_SUPPORTED', message: `${model.id} 不能同时使用首尾帧和参考素材，请只留一种` }
    }
    if (ratio === 'adaptive' && frames.length + referenceImages.length + referenceVideos.length === 0) {
      return { ok: false, code: 'RATIO_NOT_SUPPORTED', message: '自适应比例需要实际提交图片或视频参考' }
    }

    const blackrx = model.source === 'plugin:blackrxai-video'
    if (blackrx && (ratio !== null || mode !== null)) {
      return { ok: false, code: 'PARAMETER_NOT_SUPPORTED', message: `${model.id} 请直接选择实际宽高尺寸，不支持额外比例或档位参数` }
    }
    const account = await liveSession()
    const snapshots: VideoReferenceSnapshot[] = []
    let referenceBytes = 0
    let imageBytes = 0
    /** Validate the stored kind, signature and complete byte budget before billing. */
    const inline = async (ids: readonly string[], kind: 'image' | 'video' | 'audio'): Promise<string[] | null> => {
      const values: string[] = []
      for (const id of ids) {
        const value = await readReference(id)
        if (value === null || !value.mediaType.startsWith(`${kind}/`) || !referenceSignature(value.bytes, value.mediaType)
          || account?.account.id === undefined || value.accountId !== account.account.id) return null
        const limit = (kind === 'image' ? 6 : kind === 'audio' ? 15 : 32) * 1024 * 1024
        referenceBytes += value.bytes.length
        if (kind === 'image') imageBytes += value.bytes.length
        if (value.bytes.length > limit || referenceBytes > 48 * 1024 * 1024 || imageBytes > 12 * 1024 * 1024) return null
        if (blackrx) snapshots.push({ kind, mediaType: value.mediaType, filename: `reference-${String(snapshots.length + 1)}.${Object.entries(MEDIA_TYPE_BY_EXTENSION).find(([, type]) => type === value.mediaType)?.[0] ?? 'bin'}`, base64: value.bytes.toString('base64') })
        else values.push(`data:${value.mediaType};base64,${value.bytes.toString('base64')}`)
      }
      return values
    }
    const frameUrls = await inline(frames, 'image')
    const imageUrls = await inline(referenceImages, 'image')
    const videoUrls = await inline(referenceVideos, 'video')
    const audioUrls = await inline(referenceAudios, 'audio')
    if (frameUrls === null || imageUrls === null || videoUrls === null || audioUrls === null) {
      return { ok: false, code: 'REFERENCE_MISSING', message: '参考素材已失效、缺少当前账号凭据、类型不匹配或超过大小限制，请在当前账号下重新添加对应素材' }
    }

    if (blackrx) {
      const request = {
        model: model.id, prompt, seconds: duration, size: resolution ?? params.resolutions[0],
        gen_type: snapshots.length === 0 ? 'text_to_video' : 'reference_to_video', n: 1,
        _blackrxReferences: snapshots,
      }
      if (Buffer.byteLength(JSON.stringify(request)) > 64 * 1024 * 1024) {
        return { ok: false, code: 'REFERENCE_REQUEST_TOO_LARGE', message: '参考素材编码后超过请求大小限制，请减少素材后重试；尚未提交生成' }
      }
      return { ok: true, request }
    }

    const metadata: Record<string, unknown> = {}
    if (ratio !== null) metadata.ratio = ratio
    if (model.id === 'MiniMax-H3' && resolution !== null) metadata.resolution = resolution
    const ark = model.source === 'plugin:doubao'
    if (ark) {
      if (resolution !== null && params.resolutions.includes(resolution)) metadata.resolution = resolution
      if (audio !== null && params.audioToggle) metadata.generate_audio = audio
      if (seed !== null && params.seed) metadata.seed = seed
      if (typeof body.watermark === 'boolean' && params.watermark) metadata.watermark = body.watermark
    }
    // Ark reads ordered frame roles inside content; other gateway plugins
    // read named first/last frames alongside positional images.
    if (!ark && frameUrls[0] !== undefined) metadata.first_frame_image = frameUrls[0]
    if (!ark && frameUrls[1] !== undefined) metadata.last_frame_image = frameUrls[1]
    if ((model.id === 'MiniMax-H3' || ark) && imageUrls.length + videoUrls.length + audioUrls.length + (ark ? frameUrls.length : 0) > 0) {
      // These routes consume typed content; flat reference aliases do not establish their media inputs.
      metadata.content = [
        { type: 'text', text: prompt },
        ...ark ? frameUrls.map((url, index) => ({ type: 'image_url', role: index === 0 ? 'first_frame' : 'last_frame', image_url: { url } })) : [],
        ...imageUrls.map(url => ({ type: 'image_url', role: 'reference_image', image_url: { url } })),
        ...videoUrls.map(url => ({ type: 'video_url', role: 'reference_video', video_url: { url } })),
        ...audioUrls.map(url => ({ type: 'audio_url', role: 'reference_audio', audio_url: { url } })),
      ]
    } else if (imageUrls.length > 0) {
      metadata.content = [{ type: 'text', text: prompt }, ...imageUrls.map(url => ({ type: 'image_url', role: 'reference_image', image_url: { url } }))]
    }
    if (model.id !== 'MiniMax-H3' && !ark) {
      if (videoUrls.length > 0) metadata.reference_video = videoUrls
      if (audioUrls.length > 0) metadata.reference_audio = audioUrls
    }

    const request: Record<string, unknown> = {
      model: model.id,
      prompt,
      duration,
      // Both spellings travel: plugins read `duration` or `seconds`, and
      // `resolution` or `size`, and each ignores the one it does not know.
      seconds: duration,
      ...resolution === null ? {} : { resolution, size: specification.size ?? resolution },
      ...specification.size === undefined || resolution !== null ? {} : { size: specification.size },
      ...ratio === null ? {} : { ratio, aspect_ratio: ratio },
      ...mode === null || params.modes.length === 0 ? {} : { mode },
      ...quality === null ? {} : { quality },
      ...seed === null ? {} : { seed },
      ...audio === null || !params.audioToggle ? {} : { generate_audio: audio },
      ...typeof body.watermark !== 'boolean' || !params.watermark ? {} : { watermark: body.watermark },
      ...Object.keys(metadata).length === 0 ? {} : { metadata },
      ...ark || frameUrls.length === 0 ? {} : { images: frameUrls },
    }
    if (Buffer.byteLength(JSON.stringify(request)) > 64 * 1024 * 1024) {
      return { ok: false, code: 'REFERENCE_REQUEST_TOO_LARGE', message: '参考素材编码后超过请求大小限制，请减少素材后重试；尚未提交生成' }
    }
    return { ok: true, request }
  }

  /**
   * Generate images on the local new-api, one entry point for the panel and the
   * tool. Text-to-image posts the documented JSON body; a request carrying
   * reference images posts multipart to `/images/edits`, which is the shape
   * new-api's own image adapter reads. The internal task model instead uploads
   * authorized references through this gateway before sending receipt URLs.
   */
  const runImageGeneration = async (
    key: string,
    body: Record<string, unknown>,
    signal = new AbortController().signal,
    savedOutput?: (path: string) => Promise<void>,
    submitting?: () => Promise<void>,
    received?: (receipt: CreativeImageReceipt) => Promise<void>,
    resumeReceipt?: CreativeImageReceipt,
    reuseSavedOutput?: (bytes: Uint8Array) => Promise<string | undefined>,
    currentKey?: () => Promise<string>,
    origin?: ArtifactOrigin,
    imageRole?: ArtifactImageRole,
    activity?: CreationTaskObserver,
    naming?: Omit<MediaFilenameOptions, 'extension'>,
    progress?: (stage: string) => void,
    originalResult?: { operation: CreativeOperation; reference?: ImageResultRef; financial_resolution?: MediaFinancialResolution },
  ): Promise<MediaOutcome & { paths?: readonly string[]; mode?: string }> => {
    const outputImageRole = resumeReceipt === undefined ? imageRole ?? 'final' : imageRole
    const imageEpoch = identityVersion
    signal = AbortSignal.any([signal, imageLife.signal])
    let releaseImage: (() => void) | undefined
    let imageAccount: Awaited<ReturnType<typeof bindCurrentVideoAccount>> | undefined
    let submitKey = key
    const assertImageCurrent = (): void => {
      if (imageEpoch !== identityVersion) throw new VideoProjectError('IMAGE_ACCOUNT_CHANGED',
        '登录状态已变化，已停止本次图片操作；请核对原任务后再决定是否生成。')
    }
    const imageKey = async (): Promise<string> => {
      assertImageCurrent()
      if (imageAccount === undefined) throw new VideoProjectError('IMAGE_ACCOUNT_CHANGED', '登录状态尚未确认，已停止本次图片操作。')
      const ownedKey = await imageAccount.key()
      await currentKey?.()
      assertImageCurrent()
      return ownedKey
    }
    const backendFingerprint = createHash('sha256').update(apiBaseUrl).digest('hex')
    const resultScope = originalResult === undefined ? undefined : { owner: originalResult.operation.owner,
      operationId: originalResult.operation.operationId, backendFingerprint }
    let retainedResultRef = originalResult?.reference
    let serverResultRecovery = resumeReceipt?.serverTaskId !== undefined
    let imageModelConfigBinding: MediaModelConfigBinding | undefined
    const execute = async (
      model: string, route: string, mode: string,
      submit: (requestSignal: AbortSignal) => Promise<Response>,
    ): Promise<MediaOutcome & { paths?: readonly string[]; mode?: string }> => {
      let output: CapturedMediaOutput | undefined
      const sourceReference = retainedResultRef
      const recoverySources = resumeReceipt !== undefined && resumeReceipt.taskId === undefined
        && resultScope !== undefined && sourceReference !== undefined
        ? await loadImageRecoverySources(() => imageResults.load(resultScope, sourceReference), resumeReceipt.serverTaskId) : undefined
      const resumeResult = recoverySources?.kind === 'local' ? recoverySources.result : undefined
      const localResultUnavailable = recoverySources?.kind === 'server'
      const result = await executeImageTask({
        ...originalResult?.financial_resolution === undefined ? {} : { resumeFinancialResolution: originalResult.financial_resolution },
        ...imageModelConfigBinding === undefined ? {} : { modelConfigBinding: imageModelConfigBinding },
        ...activity === undefined ? {} : { activity },
        model, route, backendFingerprint, signal, submit, ...origin === undefined ? {} : { origin },
        serverResultRecovery,
        prepare: async (operationSignal) => {
          output = await captureMediaOutput(ctx.get('artifactStorage'), join(stateDir, 'media'), operationSignal,
            resumeReceipt === undefined ? origin : resumeReceipt.origin, undefined, outputImageRole)
        },
        submitTimeoutMs: resolved.imageSubmitTimeoutMs, taskTimeoutMs: resolved.imageTaskTimeoutMs,
        queryTimeoutMs: resolved.timeoutMs, pollIntervalMs: resolved.imagePollIntervalMs,
        queryRetryLimit: resolved.imageQueryRetryLimit,
        downloadConcurrency: resolved.imageDownloadConcurrency,
        imageMaxBytes: resolved.imageDownloadMaxBytes, responseMaxBytes: resolved.imageResponseMaxBytes,
        submitting: async () => {
          submitKey = await imageKey()
          await submitting?.()
          assertImageCurrent()
        },
        beforeSubmit: assertImageCurrent,
        ...received === undefined ? {} : { received },
        ...resumeReceipt === undefined ? {} : { resumeReceipt },
        ...resumeResult === undefined ? {} : { resumeResult },
        receivedResult: async (items, receipt) => {
          if (localResultUnavailable || resultScope === undefined || originalResult === undefined || receipt.taskId !== undefined) return
          retainedResultRef = await imageResults.retain(resultScope, receipt, items,
            ref => creative.imageResult(originalResult.operation, ref))
        },
        savedResult: async (index, path) => {
          if (!localResultUnavailable && resultScope !== undefined && retainedResultRef !== undefined) {
            await imageResults.saved(resultScope, retainedResultRef, index, path)
          }
        },
        read: async (taskId, requestSignal, canonical) => {
          const ownedKey = await imageKey()
          assertImageCurrent()
          requestSignal.throwIfAborted()
          const response = await apiFetch(`${canonical === true ? '/v1/tasks' : route}/${encodeURIComponent(taskId)}`, {
            headers: { authorization: `Bearer ${ownedKey}`, accept: 'application/json' }, signal: requestSignal,
          })
          if (canonical !== true || response.status !== 404 || route === '/v1/tasks') return response
          await response.body?.cancel()
          const fallbackKey = await imageKey()
          assertImageCurrent()
          requestSignal.throwIfAborted()
          return apiFetch(`${route}/${encodeURIComponent(taskId)}`, {
            headers: { authorization: `Bearer ${fallbackKey}`, accept: 'application/json' }, signal: requestSignal,
          })
        },
        readServerTask: async (taskId, requestSignal) => {
          const ownedKey = await imageKey()
          assertImageCurrent()
          requestSignal.throwIfAborted()
          return apiFetch(`/v1/tasks/${encodeURIComponent(taskId)}`, {
            headers: { authorization: `Bearer ${ownedKey}`, accept: 'application/json' }, signal: requestSignal,
          })
        },
        readArtifacts: async (taskId, requestSignal) => {
          const ownedKey = await imageKey()
          assertImageCurrent()
          requestSignal.throwIfAborted()
          return apiFetch(`/v1/tasks/${encodeURIComponent(taskId)}/artifacts`, {
            headers: { authorization: `Bearer ${ownedKey}`, accept: 'application/json' }, signal: requestSignal,
          })
        },
        resolveArtifactUrl: (taskId, key, url) => imageServerArtifactUrl(apiBaseUrl, taskId, key, url),
        save: async (entry, index, operationSignal) => {
          await imageKey()
          assertImageCurrent()
          operationSignal.throwIfAborted()
          const b64 = readString(entry, 'b64_json')
          const remote = readString(entry, 'url')
          let bytes: Buffer
          if (b64 !== null) bytes = Buffer.from(b64, 'base64')
          else if (remote !== null) {
            progress?.('downloading')
            const image = await mediaFetch(remote, { signal: AbortSignal.any([operationSignal, AbortSignal.timeout(120_000)]) })
            if (!image.ok) throw new VideoProjectError('IMAGE_DOWNLOAD_UNAVAILABLE', '原图片暂时无法下载，请继续查询原任务并保存；无需重新生成。')
            bytes = await readMediaBytes(image, resolved.imageDownloadMaxBytes, operationSignal)
          } else return undefined
          if (bytes.length > resolved.imageDownloadMaxBytes) throw new MediaTransferLimitError()
          if (bytes.length === 0) throw new VideoProjectError('IMAGE_DOWNLOAD_UNAVAILABLE', '原图片内容尚未取回，请继续查询原任务并保存；无需重新生成。')
          const mediaType = [...ALLOWED_ASSET_TYPES].find(type => referenceSignature(bytes, type))
          if (mediaType === undefined) throw new VideoProjectError('IMAGE_RESULT_INVALID',
            '原任务返回的内容尚不能确认为有效图片，请保留原任务继续查询；不会重新生成。')
          const previous = await reuseSavedOutput?.(bytes)
          await imageKey()
          assertImageCurrent()
          operationSignal.throwIfAborted()
          if (previous !== undefined) return previous
          const suffix = mediaType === 'image/jpeg' ? 'jpg' : mediaType === 'image/webp' ? 'webp' : 'png'
          const filename = mediaFilename({ ...naming, prompt: naming?.prompt ?? readString(body, 'prompt') ?? '',
            role: naming?.role ?? (outputImageRole === 'storyboard' ? 'shot-image' : 'image'), extension: suffix, index: naming?.index ?? index + 1 })
          if (output === undefined) throw new Error('Image output destination was not prepared')
          const path = (await output.write(filename, bytes)).path
          await savedOutput?.(path)
          return path
        },
      })
      return { ...result, mode }
    }
    try {
      imageAccount = await bindCurrentVideoAccount()
      if (await imageKey() !== key) throw new VideoProjectError('IMAGE_ACCOUNT_CHANGED', '登录状态已变化，尚未提交本次图片生成。')
      if (resumeReceipt !== undefined) {
        return await execute(resumeReceipt.model, resumeReceipt.route, 'recover', () => Promise.reject(new Error('Image recovery cannot submit a generation')))
      }
      signal.throwIfAborted()
      const prompt = readString(body, 'prompt')
      if (prompt === null) return { ok: false, submissionState: 'not-submitted', code: 'INVALID_REQUEST', message: 'prompt 必填' }
      const references = referenceIds(body.references)
      if (body.references !== undefined && (!Array.isArray(body.references)
        || references.length !== body.references.length)) {
        return { ok: false, submissionState: 'not-submitted', code: 'IMAGE_REFERENCE_INVALID', message: '参考图编号无效，请重新添加图片；尚未提交生成。' }
      }
      const editing = imageGenerationMode(body.generation_mode, references.length) === 'image-to-image'
      progress?.('catalog')
      const capability = await capabilityFor('image', readString(body, 'model'), signal)
      if (!capability.ok) {
        return {
          ok: false, submissionState: 'not-submitted',
          code: capability.code,
          message: `${capability.message}${capability.catalog.length === 0 ? '' : `（可用：${capability.catalog.map(entry => entry.id).join('、')}）`}`,
        }
      }
      const params = capability.model.params as ImageParams
      body = canonicalMediaRequestParameters(capability.model, body)
      const model = capability.model.id
      imageModelConfigBinding = { url: apiUrl(apiBaseUrl, capability.model.route === '/v1/images/generations'
        && referenceIds(body.references).length > 0 ? '/v1/images/edits' : capability.model.route), method: 'POST',
      model, accountId: imageAccount.identity.accountId,
      ...capability.model.modelConfigVersion === undefined ? {} : { modelConfigVersion: capability.model.modelConfigVersion } }
      serverResultRecovery = capability.serverResultRecovery === true
      const internalImage = model === 'yunshu-internal-gpt-image-2'
      const standardImageRoute = capability.model.route === '/v1/images/generations' || capability.model.route === '/v1/images/edits'
      if (capability.model.route === '/v1/images/edits' && !editing) {
        return { ok: false, submissionState: 'not-submitted', model, code: 'IMAGE_REFERENCE_REQUIRED',
          message: `${model} 的当前接口仅支持图生图，请补充真实参考图；尚未提交生成。` }
      }
      if (editing && !standardImageRoute && !internalImage) {
        return { ok: false, submissionState: 'not-submitted', model, code: 'IMAGE_REFERENCE_PROTOCOL_NOT_SUPPORTED',
          message: `${model} 的当前接口尚未声明可用的参考图提交协议，尚未上传参考图或提交生成；请核对模型接口配置。` }
      }
      if (internalImage) {
        const unsupported = ['quality', 'background', 'format', 'compression', 'moderation', 'seed', 'output_format', 'output_compression', 'aspect_ratio']
          .find(field => body[field] !== undefined)
        if (unsupported !== undefined) return { ok: false, submissionState: 'not-submitted', model, code: 'PARAMETER_NOT_SUPPORTED',
          message: `${model} 不支持 ${unsupported}，请使用目录公布的 size 比例和 resolution 档位；尚未提交生成` }
      }
      for (const field of ['size', 'resolution', 'quality', 'background', 'format', 'moderation']) {
        if (body[field] !== undefined && (typeof body[field] !== 'string' || body[field].trim() === '')) {
          return { ok: false, submissionState: 'not-submitted', code: field === 'size' ? 'SIZE_NOT_SUPPORTED' : field === 'resolution' ? 'RESOLUTION_NOT_SUPPORTED' : 'INVALID_REQUEST',
            message: `${field} 需要是有效的模型参数；尚未提交生成。` }
        }
      }
      const complete = resolveMediaSpecification(imageSpecifications(params, editing), {
        ...typeof body.size !== 'string' ? {} : { size: body.size },
        ...typeof body.resolution !== 'string' ? {} : { resolution: internalImage ? body.resolution.toLowerCase() : body.resolution },
        ...typeof body.quality !== 'string' ? {} : { quality: body.quality },
      })
      if (!complete.ok) return { ...complete, submissionState: 'not-submitted' }
      const resolution = complete.specification.resolution
      if (body.resolution !== undefined && (resolution === undefined || !(params.resolutions ?? []).includes(resolution))) {
        return { ok: false, submissionState: 'not-submitted', code: 'RESOLUTION_NOT_SUPPORTED',
          message: `${model} 的分辨率可选：${(params.resolutions ?? []).join('、') || '无'}` }
      }
      const size = complete.specification.size ?? null
      const constrainedSizes = params.sizes.length > 0 || capability.model.notes.includes('sizes')
      if (internalImage && body.size !== undefined && (size === null || !params.sizes.includes(size))
        || size !== null && constrainedSizes && !params.sizes.includes(size)) {
        return { ok: false, submissionState: 'not-submitted', code: 'SIZE_NOT_SUPPORTED', message: `${model} 不支持 ${size}，可选：${params.sizes.join('、')}` }
      }
      const quality = internalImage ? null : complete.specification.quality ?? null
      if (quality !== null && !params.qualities.includes(quality)) {
        return { ok: false, submissionState: 'not-submitted', code: 'QUALITY_NOT_SUPPORTED', message: `${model} 不支持 ${quality}，可选：${params.qualities.join('、')}` }
      }
      // Every optional field below is "not sent" unless the caller chose one, so
      // a model that has never heard of `background` is never asked about it.
      const background = internalImage ? null : readString(body, 'background')
      if (background !== null && !params.backgrounds.includes(background)) {
        return { ok: false, submissionState: 'not-submitted', code: 'BACKGROUND_NOT_SUPPORTED', message: `${model} 不支持背景 ${background}，可选：${params.backgrounds.join('、')}` }
      }
      const format = internalImage ? null : readString(body, 'format')
      if (format !== null && !params.formats.includes(format)) {
        return { ok: false, submissionState: 'not-submitted', code: 'FORMAT_NOT_SUPPORTED', message: `${model} 不支持输出格式 ${format}，可选：${params.formats.join('、')}` }
      }
      const moderation = internalImage ? null : readString(body, 'moderation')
      if (moderation !== null && !params.moderations.includes(moderation)) {
        return { ok: false, submissionState: 'not-submitted', code: 'MODERATION_NOT_SUPPORTED', message: `${model} 不支持审核级别 ${moderation}，可选：${params.moderations.join('、')}` }
      }
      const rawCompression = !internalImage && typeof body.compression === 'number' ? Math.round(body.compression) : null
      if (rawCompression !== null && (rawCompression < 0 || rawCompression > 100)) {
        return { ok: false, submissionState: 'not-submitted', code: 'COMPRESSION_NOT_SUPPORTED', message: '压缩质量需要在 0–100 之间' }
      }
      const compression = rawCompression !== null && format !== null && format !== 'png' ? rawCompression : null
      const seed = !internalImage && typeof body.seed === 'number' && Number.isInteger(body.seed) ? body.seed : null
      if (seed !== null && !params.seed) {
        return { ok: false, submissionState: 'not-submitted', code: 'SEED_NOT_SUPPORTED', message: `${model} 不支持随机种子` }
      }
      if (body.count !== undefined && (typeof body.count !== 'number' || !Number.isSafeInteger(body.count))) {
        return { ok: false, submissionState: 'not-submitted', model, code: 'COUNT_NOT_SUPPORTED', message: '图片张数需要是安全整数；尚未提交生成' }
      }
      const count = typeof body.count === 'number' ? body.count : 1
      if (count < 1 || count > params.maxCount) {
        return { ok: false, submissionState: 'not-submitted', code: 'COUNT_NOT_SUPPORTED', message: `${model} 一次可出 1–${String(params.maxCount)} 张` }
      }
      if (references.length > params.maxEdits) {
        return {
          ok: false, submissionState: 'not-submitted',
          code: 'REFERENCES_NOT_SUPPORTED',
          message: params.maxEdits === 0
            ? `${model} 只支持文生图，不能带参考图`
            : `${model} 最多接受 ${String(params.maxEdits)} 张参考图`,
        }
      }
      const headers = { 'content-type': 'application/json', accept: 'application/json',
        ...modelConfigVersionHeaders(capability.model.modelConfigVersion),
        ...params.asyncSubmit === true && serverResultRecovery ? { prefer: 'respond-async' } : {} }
      /** The optional knobs, spelled the way both the relay and the vendors read them. */
      const extras: Record<string, unknown> = {
        ...size === null ? {} : { size },
        ...resolution === undefined ? {} : { resolution },
        ...quality === null ? {} : { quality },
        ...background === null ? {} : { background },
        ...format === null ? {} : { output_format: format },
        ...compression === null ? {} : { output_compression: compression },
        ...moderation === null ? {} : { moderation },
        ...seed === null ? {} : { seed },
      }

      const referenceUrls: string[] = []
      const prepared: { bytes: Buffer; mediaType: string; filename: string }[] = []
      if (references.length > 0) {
        progress?.('validating-references')
        const session = await liveSession()
        const referenceMaxBytes = params.referenceMaxBytes ?? 10 * 1024 * 1024
        for (const [index, assetId] of references.entries()) {
          const file = await readReference(assetId)
          const filename = file === null ? `参考图 ${String(index + 1)}`
            : basename(file.filename.replace(/\\/gu, '/')).replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 256) || `参考图 ${String(index + 1)}`
          const invalid = file === null ? '已失效，请重新上传'
            : file.accountId !== undefined && file.accountId !== session?.account.id ? '不属于当前账号，请重新上传'
              : !ALLOWED_ASSET_TYPES.has(file.mediaType) ? '只支持 PNG、JPEG 或 WebP 图片'
                : file.bytes.length === 0 ? '内容为空，请重新选择图片'
                  : file.bytes.length > referenceMaxBytes ? `超过 ${String(referenceMaxBytes / 1024 / 1024)} MB，请缩小后重新上传`
                    : !referenceSignature(file.bytes, file.mediaType) ? '内容与图片格式不匹配，请重新上传' : undefined
          if (file === null || invalid !== undefined) {
            return { ok: false, submissionState: 'not-submitted', model, code: 'IMAGE_REFERENCE_INVALID', message: `参考图「${filename}」${invalid ?? '不可读取'}；尚未提交生成。` }
          }
          prepared.push({ ...file, filename })
        }
      }
      if ((internalImage || params.referenceUpload === 'ycapi') && prepared.length > 0) {
        // Validate every local image before sending any bytes. Uploads have
        // no generation charge; only the later generation POST is dispatched.
        progress?.('uploading-references')
        const uploadedReferences = await transferMedia(prepared, resolved.imageUploadConcurrency, signal,
          async (file, _index, uploadSignal) => {
            await imageKey()
            assertImageCurrent()
            if ((await liveSession())?.relay?.key !== key) {
              throw new VideoProjectError('AUTH_REQUIRED', '登录状态已变化，请重新登录；尚未提交生成。')
            }
            const form = new FormData()
            form.set('model', model)
            const extension = file.mediaType === 'image/jpeg' ? 'jpg' : file.mediaType === 'image/webp' ? 'webp' : 'png'
            form.set('file', new Blob([new Uint8Array(file.bytes)], { type: file.mediaType }), `reference.${extension}`)
            let uploaded: Response
            let receipt: unknown
            try {
              uploadSignal.throwIfAborted()
              uploaded = await apiFetch('/v1/uploads/images', {
                method: 'POST', headers: { authorization: `Bearer ${key}`, accept: 'application/json' }, body: form,
                signal: AbortSignal.any([uploadSignal, AbortSignal.timeout(Math.max(resolved.timeoutMs, 60_000))]),
              })
              const bytes = await readMediaBytes(uploaded, 1_048_576, uploadSignal)
              receipt = uploaded.ok ? JSON.parse(bytes.toString('utf8')) : null
            } catch {
              uploadSignal.throwIfAborted()
              throw new VideoProjectError('IMAGE_REFERENCE_UPLOAD_FAILED', `参考图「${file.filename}」上传未完成，请稍后重试；尚未提交生成。`)
            }
            if (!uploaded.ok) {
              const reason = uploaded.status === 401 ? '登录已失效，请重新登录'
                : uploaded.status === 403 ? '当前账号无权上传图片'
                  : uploaded.status === 413 ? '超过上传大小限制，请缩小图片'
                    : uploaded.status === 400 || uploaded.status === 415 ? '图片格式或内容不受支持，请重新选择'
                      : uploaded.status === 429 ? '上传过于频繁，请稍后重试'
                        : uploaded.status === 408 || uploaded.status === 504 ? '上传等待响应超时，原因尚未确认，请稍后重试'
                          : uploaded.status >= 500 && uploaded.status < 600 ? '上传服务暂时不可用，请稍后重试'
                            : '上传未完成，原因尚未确认，请稍后重试'
              throw new VideoProjectError('IMAGE_REFERENCE_UPLOAD_FAILED', `参考图「${file.filename}」${reason}；尚未提交生成。`)
            }
            const result = receipt !== null && typeof receipt === 'object' && !Array.isArray(receipt) ? receipt as Record<string, unknown> : null
            const data = result?.data !== null && typeof result?.data === 'object' && !Array.isArray(result.data) ? result.data as Record<string, unknown> : null
            const remote = readString(data, 'url')
            let validUrl = false
            if (remote !== null && remote.length <= 2048 && !/[\u0000-\u0020\u007f\\?#]/u.test(remote)) {
              try {
                const url = new URL(remote)
                validUrl = (params.referenceUpload === 'ycapi'
                  ? url.origin === 'https://assets.token6688.com' && url.pathname.startsWith('/sha256/') && url.pathname.length > 70
                  : (url.origin === 'https://files.toapis.cn' || url.origin === 'https://files.toapis.com')
                    && url.pathname.startsWith('/uploads/') && url.pathname.length > '/uploads/'.length)
                && url.username === '' && url.password === '' && url.search === '' && url.hash === ''
              } catch { validUrl = false }
            }
            if (result?.success !== true || !validUrl || remote === null || readString(data, 'id') === null
            || data?.mime_type !== file.mediaType || data.size !== file.bytes.length) {
              throw new VideoProjectError('IMAGE_REFERENCE_UPLOAD_INVALID', `参考图「${file.filename}」上传回执无效，请稍后重试；尚未提交生成。`)
            }
            return remote
          })
        referenceUrls.push(...uploadedReferences)
      }

      const editForm = new FormData()
      if (standardImageRoute && references.length > 0 && params.referenceUpload !== 'ycapi') {
        const form = editForm
        form.set('model', model)
        form.set('prompt', prompt)
        form.set('n', String(count))
        for (const [field, value] of Object.entries(extras)) form.set(field, String(value))
        for (const file of prepared) {
          const extension = file.mediaType === 'image/jpeg' ? 'jpg' : file.mediaType === 'image/webp' ? 'webp' : 'png'
          form.append('image[]', new Blob([new Uint8Array(file.bytes)], { type: file.mediaType }), `reference-${String(form.getAll('image[]').length + 1)}.${extension}`)
        }
        signal.throwIfAborted()
      }
      const submit = async (requestSignal: AbortSignal): Promise<Response> => {
        if (!standardImageRoute) {
          return apiFetch(capability.model.route, {
            method: 'POST', headers: { ...headers, authorization: `Bearer ${submitKey}` },
            body: JSON.stringify(internalImage
              ? { model, prompt, n: 1, ...resolution === undefined ? {} : { resolution }, ...size === null ? {} : { size },
                ...referenceUrls.length === 0 ? {} : { reference_images: referenceUrls } }
              : { model, prompt, n: count, ...extras }),
            signal: requestSignal,
          })
        }
        if (references.length === 0) return apiFetch('/v1/images/generations', {
          method: 'POST', headers: { ...headers, authorization: `Bearer ${submitKey}` },
          body: JSON.stringify({ model, prompt, n: count, response_format: 'b64_json', ...extras }), signal: requestSignal,
        })
        if (params.referenceUpload === 'ycapi') return apiFetch('/v1/images/edits', {
          method: 'POST', headers: { ...headers, authorization: `Bearer ${submitKey}` },
          body: JSON.stringify({ model, prompt, n: count, ...extras, image: referenceUrls }), signal: requestSignal,
        })
        requestSignal.throwIfAborted()
        return apiFetch('/v1/images/edits', {
          method: 'POST', headers: { authorization: `Bearer ${submitKey}`, accept: 'application/json',
            ...modelConfigVersionHeaders(capability.model.modelConfigVersion),
            ...params.asyncSubmit === true && serverResultRecovery ? { prefer: 'respond-async' } : {} }, body: editForm, signal: requestSignal,
        })
      }
      assertImageCurrent()
      progress?.('local-queue')
      releaseImage = await imageExecutions.acquire(model, capability.imageCeiling, signal, imageEpoch)
      signal.throwIfAborted()
      return await execute(model, capability.model.route, references.length === 0 ? 'generate' : 'edit', submit)
    } catch (error) {
      return { ok: false, submissionState: resumeReceipt === undefined ? 'not-submitted' : 'pending',
        ...resumeReceipt === undefined ? {} : { imageReceipt: resumeReceipt, model: resumeReceipt.model,
          ...resumeReceipt.taskId === undefined ? {} : { taskId: resumeReceipt.taskId },
          ...resumeReceipt.serverTaskId === undefined ? {} : { serverTaskId: resumeReceipt.serverTaskId },
          ...resumeReceipt.requestId === undefined ? {} : { requestId: resumeReceipt.requestId } },
        code: error instanceof VideoProjectError || error instanceof CreativeError ? error.code
          : error instanceof MediaTransferLimitError ? 'IMAGE_DOWNLOAD_TOO_LARGE' : signal.aborted ? 'ABORTED' : 'IMAGE_PREPARATION_FAILED',
        message: error instanceof VideoProjectError || error instanceof CreativeError ? error.message
          : error instanceof MediaTransferLimitError
            ? '原图片超过当前下载大小上限，未覆盖任何文件；请保留原任务查询，无需重新生成。' : resumeReceipt === undefined ? '生成准备未完成，尚未提交生成，请检查素材与保存位置。'
              : '原任务的查询或保存暂未完成，请检查原任务；不会重新生成。' }
    } finally {
      releaseImage?.()
    }
  }

  const audioSubmissions = new AudioSubmissions(join(stateDir, 'audio'))
  const audioQuotes = new Map<string, {
    owner: AudioOwner
    request: AudioRequest
    quote: AudioQuote
    epoch: number
    expiresMonotonic: number
  }>()
  const audioRunning = new Set<string>()
  const audioOperations = new Set<Promise<void>>()
  const audioLife = new AbortController()
  ctx.effect(() => async () => {
    audioLife.abort()
    await Promise.allSettled([...audioOperations])
  }, 'credits-index: speech execution lifetime')
  /** UI-safe original attempt coordinates; private text and authentication stay in the Host. */
  const audioView = (record: AudioSubmission): Record<string, unknown> => ({
    submissionId: record.id, model: record.request.model, status: record.status,
    ...record.taskId === undefined ? {} : { taskId: record.taskId },
    ...record.code === undefined ? {} : { code: record.code },
    ...record.filename === undefined ? {} : { filename: record.filename },
    ...record.status !== 'completed' ? {} : { mediaUrl:
      `/credits/api/audio/content?session_id=${encodeURIComponent(record.owner.sessionId)}&submission_id=${record.id}` },
  })
  const speechParameters = (body: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(
    ['model', 'input', 'voice', 'response_format', 'speed', 'instructions'].filter(field => body[field] !== undefined)
      .map(field => [field, body[field]]))

  /** Cookie rotation and logout declare the backend origin, without its deployment path. */
  const declaredOrigin = { origin: new URL(apiBaseUrl).origin }

  /** Live quota conversion parameters; unavailable status never supplies a guessed rate. */
  const readQuotaRate = async (): Promise<{ quotaPerUnit: number; usdExchangeRate: number }> => {
    const session = await store.read()
    const status = await accountReads.read({ scope: accountScope(session), path: '/api/status', authenticated: false,
      signal: accountReadLife.signal, request: accountRequest(session) })
    const rate = accountQuotaRate(status.body)
    if (rate === undefined) throw new AccountReadError('protocol', status.status)
    return rate
  }

  /** Convert signed account quota or a validated top-up amount at the current rates. */
  const convertQuota = (quota: number, rate: { quotaPerUnit: number; usdExchangeRate: number }): { points: number; yuan: number } => {
    if (!Number.isFinite(quota)) throw new Error('BALANCE_UNAVAILABLE')
    const yuan = quota / rate.quotaPerUnit * rate.usdExchangeRate
    const points = yuan * resolved.creditsPerYuan
    if (!Number.isFinite(yuan) || !Number.isFinite(points)) throw new Error('BALANCE_UNAVAILABLE')
    // Rounding a fractional overdraft to zero would hide it in the account summary.
    return { yuan, points: points < 0 ? points : Math.round(points) }
  }

  /**
   * Run one authenticated call; a dead session clears the stored sign-in and
   * reports `sessionInvalid` so the panel returns to the login form.
   */
  const withToken = async (
    run: (token: string) => Promise<PlatformResult>,
  ): Promise<{ result: PlatformResult; sessionInvalid: boolean }> => {
    const session = await liveSession()
    if (session?.token === undefined) {
      return {
        result: { status: 401, code: 'SESSION_INVALID', message: 'not signed in', retryAfterSeconds: null, body: null },
        sessionInvalid: true,
      }
    }
    const result = await run((session.upstream?.token ?? ''))
    if (result.status === 401 && result.code === 'SESSION_INVALID') {
      const cleared = await invalidateSession(session)
      return { result: cleared ? result : { ...result, status: 409, code: 'ACCOUNT_CHANGED',
        message: '登录账号已变化，请重新读取当前账号。' }, sessionInvalid: cleared }
    }
    return { result, sessionInvalid: false }
  }

  /** Persist request identities before dispatch and bind recovery to the complete backend URL. */
  const phoneAuth = new PhoneAuthState(join(stateDir, `phone-auth-${createHash('sha256').update(apiBaseUrl).digest('hex')}.json`), apiBaseUrl)
  let phoneLoginAttempt = 0


  const phoneVerifications = new Map<string, {
    flowToken: string
    phone: string
    methods: string[]
    expiresAt: number
    version: number
    attempt: number
    busy: boolean
    uncertain: boolean
  }>()

  /** Validate and publish a complete phone session after all required security checks. */
  const acceptPhoneSession = async (login: Response | null, loginBody: PhoneApiBody, phoneForLogin: string,
    version: number, attempt: number, key: string) => {
    const payload = loginBody.data ?? null
    const token = payload?.access_token
    const user = payload?.user !== null && typeof payload?.user === 'object' && !Array.isArray(payload.user)
      ? payload.user as Record<string, unknown> : undefined
    const rawPhone = typeof user?.phone_e164 === 'string' ? user.phone_e164 : phoneForLogin
    const accountId = user?.id
    const id = typeof accountId === 'number' && Number.isSafeInteger(accountId) && accountId > 0 ? String(accountId)
      : typeof accountId === 'string' && /^[1-9]\d*$/u.test(accountId) && Number.isSafeInteger(Number(accountId)) ? accountId : null
    const expiry = payload?.access_expires_at
    const relayKey = payload?.relay_key
    const refresh = login === null ? undefined : refreshFromSetCookie(login) ?? undefined
    if (login?.ok === true && loginBody.success === true && refresh !== undefined
      && loginBody.code !== 'PHONE_LOGIN_VERIFICATION_REQUIRED' && payload?.require_verification !== true && typeof token === 'string' && token.trim() !== '' && id !== null
      && typeof expiry === 'number' && Number.isFinite(expiry) && expiry * 1000 > Date.now()
      && Number.isFinite(new Date(expiry * 1000).getTime()) && typeof relayKey === 'string' && /^sk-\S+$/u.test(relayKey)) {
      if (version !== identityVersion || attempt !== phoneLoginAttempt) {
        return { ok: false, code: 'ACCOUNT_CHANGED', message: '登录状态已变更，请重新操作。' }
      }
      const account = { id, phone: rawPhone }
      const sessionToken = randomBytes(32).toString('hex')
      const sessionExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
      const relayId = typeof payload?.relay_key_id === 'number' && Number.isSafeInteger(payload.relay_key_id) && payload.relay_key_id > 0
        ? payload.relay_key_id : undefined
      const committedVersion = await mutateSession(async (): Promise<number | null> => {
        if (version !== identityVersion || attempt !== phoneLoginAttempt) return null
        await store.write({ token: sessionToken, expiresAt: sessionExpiresAt, account, backendBaseUrl: apiBaseUrl,
          upstream: { token, refresh, expiresAt: new Date(expiry * 1000).toISOString() },
          relay: { key: relayKey, ...relayId === undefined ? {} : { id: relayId } } })
        if (version !== identityVersion) return null
        identityVersion += 1
        productModelDisplays = undefined
        productModelOwner = undefined
        chatUsage.reset()
        accountReads.reset()
        mediaCatalogCache.clear()
        modelMetadataCache.clear()
        mediaDefaultsCache.clear()
        generationPerformance.clear()
        const committed = identityVersion
        invalidateModelCatalog()
        await writeProductModels([]).catch(reportModelRefreshFailure)
        await holdAccountCredential(relayKey)
        return committed
      })
      if (committedVersion === null || committedVersion !== identityVersion) {
        return { ok: false, code: 'ACCOUNT_CHANGED', message: '登录状态已变更，请重新操作。' }
      }
      notifyModelCatalogChanged()
      await phoneAuth.complete(key)
      return { ok: true, payload: { status: 'authorized', expiresAt: sessionExpiresAt, account } }
    } else {
      const failure = phoneFailure(login, loginBody, 'login')
      if (failure.retryAfterSeconds !== null) await phoneAuth.delayExchange(key, Date.now() + failure.retryAfterSeconds * 1000)
      return failure
    }

  }

  /** The `new_api_refresh` value inside one response's `Set-Cookie` headers. */
  const refreshFromSetCookie = (response: Response): string | null => {
    const cookies = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie') ?? '']
    for (const cookie of cookies) {
      const match = /(?:^|[,;]\s*)new_api_refresh=([^;,\s]+)/.exec(cookie)
      if (match?.[1] !== undefined && match[1] !== '') return match[1]
    }
    return null
  }

  /** Clear only the captured owner and credential epoch, including across local Hosts. */
  const invalidateSession = async (previous: StoredSession, version = identityVersion): Promise<boolean> => {
    const owner = previous.token
    if (owner === undefined) return false
    const cleared = await mutateSession(async () => {
      const current = await store.read()
      if (version !== identityVersion || current?.token !== owner || current.account.id !== previous.account.id
        || current.backendBaseUrl !== previous.backendBaseUrl
        || current.upstream?.refresh !== previous.upstream?.refresh || current.upstream?.token !== previous.upstream?.token
        || current.upstream?.expiresAt !== previous.upstream?.expiresAt) return false
      identityVersion += 1
      blockedGenerationEpoch = owner
      refreshGenerationActivity()
      productModelDisplays = undefined
      productModelOwner = undefined
      chatUsage.reset()
      accountReads.reset()
      mediaCatalogCache.clear()
      modelMetadataCache.clear()
      mediaDefaultsCache.clear()
      generationPerformance.clear()
      invalidateModelCatalog()
      await store.clear()
      await releaseAccountCredential()
      return true
    })
    if (cleared) notifyModelCatalogChanged()
    return cleared
  }
  const rejectSession = async (response: ServerResponse, previous: StoredSession): Promise<void> => {
    if (await invalidateSession(previous)) sessionExpired(response)
    else json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED', message: '登录账号已变化，请重新读取当前账号。' })
  }
  const renewal = new SessionRefresh({
    baseUrl: apiBaseUrl, timeoutMs: resolved.timeoutMs,
    retryBaseDelayMs: resolved.refreshRetryBaseDelayMs, retryMaxDelayMs: resolved.refreshRetryMaxDelayMs,
    recoveryRetryLimit: resolved.refreshRecoveryRetryLimit, store, version: () => identityVersion, mutate: mutateSession,
    fetch: async (cookie, signal) => await apiFetch('/api/user/auth/refresh', {
      method: 'POST', headers: { cookie: `new_api_refresh=${cookie}`, ...declaredOrigin,
        'content-type': 'application/json', accept: 'application/json' }, body: '{}', signal,
    }),
    fetchRecoverable: async (cookie, proof, signal) => await apiFetch('/api/user/auth/refresh/recoverable', {
      method: 'POST', headers: { cookie: `new_api_refresh=${cookie}`, ...declaredOrigin, 'X-Yunshu-Refresh-Attempt': proof,
        'content-type': 'application/json', accept: 'application/json' }, body: '{}', signal,
    }),
    unauthorized: invalidateSession,
    unavailable: (reason) => { ctx.logger.warn(reason === 'recovery-exhausted'
      ? 'Account renewal could not confirm a rotating cookie; keeping the login without replaying the old cookie. Sign in again to recover.'
      : 'Account renewal is temporarily unavailable; keeping the login and applying the shared cooldown.') },
  })
  ctx.effect(() => async () => { await renewal.dispose() }, 'credits-index: session renewal and bounded recovery')
  const refreshSession = async (previous: StoredSession): Promise<StoredSession | null> => await renewal.refresh(previous)

  /** A stored login belongs to one backend, and awaits renewal before protected calls. */
  const liveSession = async (): Promise<StoredSession | null> => {
    const session = await store.read()
    if (session?.token === undefined) return null
    const bound = session.backendBaseUrl ?? (isLoopbackOrigin(apiBaseUrl) ? apiBaseUrl : undefined)
    const expiry = Date.parse(session.upstream?.expiresAt ?? '')
    if (bound !== apiBaseUrl || !Number.isFinite(Date.parse(session.expiresAt)) || Date.parse(session.expiresAt) <= Date.now()
      || (!Number.isFinite(expiry) && !isLoopbackOrigin(apiBaseUrl))) {
      try { await invalidateSession(session) } catch (cause) {
        blockedGenerationEpoch = session.token
        refreshGenerationActivity()
        throw new SessionInvalidationUnavailableError(session, cause)
      }
      return null
    }
    if (!await renewal.canUseAccess(session) || (Number.isFinite(expiry) && expiry - Date.now() < 60_000)) {
      const renewed = await refreshSession(session)
      if (renewed !== null) return renewed
      const current = await store.read()
      return current?.token === session.token && current.account.id === session.account.id
        && Date.parse(current.upstream?.expiresAt ?? '') > Date.now() && await renewal.canUseAccess(current) ? current : null
    }
    return session
  }

  /** Replay only an explicitly rejected access request, once, after serialized renewal. */
  const accountFetch = async (session: StoredSession, route: string, init: RequestInit = {}): Promise<Response> => {
    const owner = session.token
    if (owner === undefined) return new Response(null, { status: 401 })
    const send = async (current: StoredSession): Promise<Response> => {
      const latest = await store.read()
      if (latest?.token !== owner || latest.account.id !== current.account.id
        || latest.upstream?.token !== current.upstream?.token || latest.upstream?.refresh !== current.upstream?.refresh
        || latest.upstream?.expiresAt !== current.upstream?.expiresAt) return new Response(null, { status: 401 })
      return await apiFetch(route, { ...init,
        headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: `Bearer ${latest.upstream?.token ?? ''}` },
        signal: init.signal ?? AbortSignal.timeout(resolved.timeoutMs) })
    }
    let current = await store.read()
    if (current?.token !== owner || current.account.id !== session.account.id) return new Response(null, { status: 401 })
    if (!await renewal.canUseAccess(current)) {
      const recovered = await refreshSession(current)
      if (recovered === null || recovered.token !== owner) return new Response(null, { status: 401 })
      current = recovered
    }
    const answered = await send(current)
    if (answered.status !== 401) return answered
    await renewal.rejectAccess(current)
    const renewed = await refreshSession(current)
    const latest = await store.read()
    if (renewed === null || latest === null || latest.token !== owner || latest.upstream?.token !== renewed.upstream?.token) return answered
    await answered.body?.cancel()
    return await send(latest)
  }

  const demandProxyOptions: DemandProxyOptions = {
    baseUrl: apiBaseUrl,
    requestRejection: (request) => {
      const connection = ctx.get('connection')
      return connection === undefined ? 403 : connection.requestRejection(request)
    },
    captureAccount: async (signal) => {
      const version = identityVersion
      const session = await liveSession()
      if (signal.aborted || session?.upstream?.token === undefined || !await rechargeOwnerCurrent(session, version)) return null
      return {
        id: session.account.id,
        owner: productOwner(session),
        isCurrent: async () => await rechargeOwnerCurrent(session, version),
        fetch: async (route, init) => {
          signal.throwIfAborted()
          if (!await rechargeOwnerCurrent(session, version)) return new Response(null, { status: 401 })
          const latest = await store.read()
          if (latest?.upstream?.token === undefined || latest.token !== session.token) return new Response(null, { status: 401 })
          const response = await apiFetch(route, { ...init,
            headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: `Bearer ${latest.upstream.token}` },
            signal: init.signal ?? signal,
          })
          // A chunk is a one-shot stream. Rejected access is renewed by the next
          // captured operation; this invocation never replays a request body.
          if (response.status === 401 && await rechargeOwnerCurrent(session, version)) await renewal.rejectAccess(latest)
          return response
        },
      }
    },
    fetchPublic: async (route, init) => await apiFetch(route, init),
    limits: () => ({ requestTimeoutMs: resolved.demandRequestTimeoutMs, uploadTimeoutMs: resolved.demandUploadTimeoutMs,
      downloadTimeoutMs: resolved.demandDownloadTimeoutMs, maxJsonRequestBytes: resolved.demandMaxJsonRequestBytes,
      maxJsonResponseBytes: resolved.demandMaxJsonResponseBytes, maxChunkBytes: resolved.demandMaxChunkBytes }),
  }
  const serviceGalleryProxy = createServiceGalleryProxy(demandProxyOptions)
  const mediaV2Client = new MediaV2Client({ baseUrl: apiBaseUrl, directory: join(stateDir, 'media-v2'), timeoutMs: resolved.timeoutMs,
    maxUploadBytes: resolved.mediaV2MaxUploadBytes, uploadTimeoutMs: resolved.mediaV2UploadTimeoutMs,
    creditsPerYuan: resolved.creditsPerYuan,
    pollIntervalMs: resolved.videoPollIntervalMs,
    maxArtifactBytes: resolved.videoProjectDownloadMaxBytes,
    output: async signal => await captureMediaOutput(ctx.get('artifactStorage'), join(stateDir, 'media'), signal) })
  const captureMediaV2Account = async (signal: AbortSignal) => {
    signal.throwIfAborted()
    const binding = await bindCurrentVideoAccount()
    return {
      owner: `${binding.identity.accountId}:${binding.identity.sessionFingerprint}`,
      isCurrent: async () => { try { await binding.key(); return true } catch { return false } },
      fetch: async (path: string, init: RequestInit) => {
        const key = await binding.key()
        signal.throwIfAborted()
        const headers = { ...Object.fromEntries(new Headers(init.headers)), authorization: `Bearer ${key}` }
        if (path === '/v1/media-v2/models' && (init.method ?? 'GET') === 'GET') {
          return await readModelMetadata(`${binding.identity.accountId}:${binding.identity.sessionFingerprint}`, path, headers,
            init.signal ?? signal, false, 8 * 1024 * 1024)
        }
        return await apiFetch(path, { ...init, headers,
          signal: init.signal ?? signal })
      },
    }
  }
  const mediaV2Proxy = createMediaV2Proxy({ client: mediaV2Client,
    requestRejection: demandProxyOptions.requestRejection, capture: captureMediaV2Account })
  const nativeMediaRuntime = registerMediaV2Tools(ctx, { client: mediaV2Client, capture: captureMediaV2Account,
    ...nativeVideoWorkTools(() => ({ client: mediaV2Client, store: videoWorks, creative, current: creativeIdentity })),
    automaticVideoChoice: async (exec, args) => {
      const session = await liveSession()
      if (session?.token === undefined) throw new MediaV2Error('auth_required', '请先登录后生成视频。', 401)
      const snapshot = mediaRequestSelectionOf(exec), human = videoGenerationIntentOf(exec)
      if (snapshot?.state === 'unavailable') throw new CreativeError(snapshot.code, 409,
        '当前请求的创作偏好无法核对，请保留规格和素材后重新读取偏好；尚未提交生成。')
      const saved = snapshot?.state === 'selected' ? snapshot.video : null
      const catalog = await readMediaCatalog(exec.signal)
      if (!catalog.ok) throw new MediaV2Error('request_unavailable', catalog.message ?? '当前视频目录暂时不可读取。')
      let selected = canonicalMediaModelId('video', human?.requestedModel ?? saved?.model ?? args.model
        ?? (await readMediaDefault('video', exec.signal, catalog.models)).model ?? DEFAULT_CHAT_VIDEO_MODEL)
      if (args.model !== undefined && saved !== null && human?.requestedModel === undefined
        && canonicalMediaModelId('video', args.model) !== saved.model) throw new CreativeError('MEDIA_MODEL_MISMATCH', 409,
        '工具指定型号与本次已保存选择不一致，请沿原型号继续；尚未提交生成。')
      const legacy = catalog.models.find(model => model.kind === 'video' && model.id === selected)
      if (saved?.native === undefined && legacy !== undefined && legacy.execution !== 'media-v2') return undefined
      const native = await readNativeCatalog(session, exec.signal)
      const projected = native.models.flatMap((model) => {
        const value = projectNativeMediaDirectory(model)
        return value === undefined ? [] : [value]
      })
      const models = [...catalog.models.filter(model => !projected.some(value => value.id === model.id)), ...projected]
      const choice = mediaRequestModelChoiceOf(exec, 'video', models, mediaPreferencesScope(apiBaseUrl, session.account.id))
      selected = choice?.model ?? selected
      const model = native.models.find(model => model.enabled && model.kind === 'video' && model.id === selected)
      if (model === undefined) throw new MediaV2Error('model_not_available', '所选原生视频型号不在当前账号目录中，原选择和素材已保留。', 404)
      return { catalog: native, model, ...choice?.native === undefined ? {} : { saved: choice.native },
        ...choice === undefined ? {} : { parameters: choice.parameters },
        humanParameters: mediaHumanRequestParametersOf(exec, 'video', models),
        ...human?.requestedDurationSeconds === undefined ? {} : { requestedDuration: human.requestedDurationSeconds },
        ...human?.requestedResolution === undefined ? {} : { requestedResolution: human.requestedResolution } }
    },
    resolvePlan: async (exec, planId, target, accountOwner) => {
      const identity = await creativeIdentity()
      if (identity === undefined || `${identity.accountId}:${identity.sessionFingerprint}` !== accountOwner) {
        throw new MediaV2Error('account_changed', '登录状态已变化，请在原账号读取创作计划。', 409)
      }
      const owner = creativeOwner(exec, identity)
      let plan: Awaited<ReturnType<CreativeStore['plan']>>
      try { plan = await creative.plan(owner, planId) }
      catch (error) {
        if (error instanceof CreativeError) throw new MediaV2Error('invalid_request', error.message, error.status)
        throw error
      }
      if (target.shotIds?.some(id => !plan.shots.some(shot => shot.id === id))
        || target.assetId !== undefined && !plan.assets.some(asset => asset.id === target.assetId)) {
        throw new MediaV2Error('invalid_request', '指定的镜头或素材不属于本次创作计划，尚未提交生成。', 400)
      }
      const after = await creativeIdentity()
      if (after?.accountId !== identity.accountId || after.sessionFingerprint !== identity.sessionFingerprint) {
        throw new MediaV2Error('account_changed', '登录状态已变化，已停止关联创作计划。', 409)
      }
      return { planId, sessionId: owner.sessionId, workspaceRoot: owner.workspaceRoot, ...target }
    },
    pollIntervalMs: resolved.videoPollIntervalMs, imagePollIntervalMs: resolved.imagePollIntervalMs,
    taskTimeoutMs: Math.max(resolved.videoTaskTimeoutMs, resolved.imageTaskTimeoutMs),
    readAsset: async (value, exec, maximum) => {
      if (!value.startsWith('ma_')) return await readMediaV2File(value, exec.agent?.session, ctx.get('attachments'), ctx.get('fs'), maximum, exec.signal)
      const session = await liveSession(), reference = await readReference(value)
      if (session?.token === undefined || reference?.accountId !== session.account.id) throw new MediaV2Error('asset_binding_mismatch',
        '参考素材不属于当前账号，不能转换为当前生成素材。', 403)
      if (reference.bytes.length > maximum) throw new MediaV2Error('invalid_parameters', '参考素材超过当前型号上传上限，尚未上传。', 413)
      return { bytes: reference.bytes, mime: reference.mediaType, filename: reference.filename }
    } })
  const showcaseProxy = createShowcaseProxy({ ...demandProxyOptions,
    limits: () => ({ ...demandProxyOptions.limits(), maxJsonResponseBytes: resolved.communityMaxJsonResponseBytes }),
  })
  const demandProxy = createDemandProxy(demandProxyOptions)
  const communityProxy = createCommunityProxy({ ...demandProxyOptions,
    limits: () => ({ ...demandProxyOptions.limits(), maxJsonRequestBytes: resolved.communityMaxJsonRequestBytes,
      maxJsonResponseBytes: resolved.communityMaxJsonResponseBytes }),
  })
  const forumProxy = createForumProxy({ ...demandProxyOptions,
    limits: () => ({ ...demandProxyOptions.limits(), maxJsonRequestBytes: resolved.communityMaxJsonRequestBytes,
      maxJsonResponseBytes: resolved.communityMaxJsonResponseBytes }),
  })
  ctx.effect(() => async () => { await serviceGalleryProxy.close() }, 'credits-index: published service media')
  ctx.effect(() => async () => { await showcaseProxy.close() }, 'credits-index: published case materials')
  ctx.effect(() => async () => { await demandProxy.close() }, 'credits-index: private human-engineer demand requests')
  ctx.effect(() => async () => { await communityProxy.close() }, 'credits-index: ordinary-user community demand requests')
  ctx.effect(() => async () => { await forumProxy.close() }, 'credits-index: ordinary-user public forum requests')
  ctx.effect(() => async () => { await mediaV2Proxy.close() }, 'credits-index: typed media V2 operations')

  /** All account data reads share one login-owned admission and the existing unique renewal owner. */
  const accountRequest = (session: StoredSession | null): AccountGetRequest => async (path, authenticated, signal, body) => {
    if (body !== undefined && (!authenticated || path !== '/api/log/self/batch')) throw new AccountReadError('protocol')
    const init = { headers: { accept: 'application/json', ...body === undefined ? {} : { 'content-type': 'application/json' } },
      ...body === undefined ? {} : { method: 'POST', body } }
    const bounded = AbortSignal.any([signal, accountReadLife.signal, AbortSignal.timeout(resolved.timeoutMs)])
    if (authenticated) {
      if (session === null) return new Response(null, { status: 401 })
      const response = await accountFetch(session, path, { ...init, signal: bounded })
      if (response.status === 401 && (await store.read())?.token === session.token) {
        const failure = renewal.lastFailure(session)
        if (failure !== undefined && failure.status !== 401) {
          await response.body?.cancel()
          throw new AccountReadError(failure.reason === 'rate_limited' ? 'rate_limited'
            : failure.reason === 'timeout' ? 'timeout' : failure.reason === 'network' ? 'network'
              : failure.reason === 'protocol' ? 'protocol' : 'upstream', failure.status, failure.retryAfterSeconds)
        }
      }
      return response
    }
    if (body === undefined && path === '/api/status') {
      try {
        return await readModelMetadata(session === null ? 'signed-out' : productOwner(session), path,
          init.headers, bounded, false, 1024 * 1024,
          { key: 'account-conversion-v1', accept: value => accountQuotaRate(value) !== undefined })
      } catch (error) {
        if (!(error instanceof ModelMetadataSizeError)) throw error
        if (error.status >= 400) return new Response(null, { status: error.status, headers: error.headers })
        throw new AccountReadError('protocol', error.status)
      }
    }
    return await apiFetch(path, { ...init, signal: bounded })
  }
  /** Safe account diagnostics keep the observed status and server-directed delay. */
  const accountReadFailure = (error: unknown): SessionFailure => {
    if (error instanceof SessionStorageUnavailableError) return { reason: 'storage', stage: 'account-read' }
    return error instanceof AccountReadError
      ? { reason: error.reason === 'rate_limited' ? 'rate_limited' : error.reason === 'protocol' ? 'protocol'
        : error.reason === 'upstream' ? 'upstream_unavailable' : error.reason === 'timeout' ? 'timeout'
          : error.reason === 'auth' || error.reason === 'access' ? 'upstream_rejected' : 'network', stage: 'account-read',
      ...error.httpStatus === undefined ? {} : { status: error.httpStatus },
      ...error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds } }
      : sessionTransportFailure(error, 'account-read')
  }
  const readFailureFields = (prefix: 'BALANCE' | 'ACCOUNT' | 'USAGE' | 'CHAT_USAGE', failure: SessionFailure): {
    code: string
    httpStatus?: number
    retryAfterSeconds?: number
    failure: SessionFailure
  } => {
    if (failure.reason === 'storage') return { code: `${prefix}_STORAGE_UNAVAILABLE`, failure,
      ...failure.status === undefined ? {} : { httpStatus: failure.status },
      ...failure.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: failure.retryAfterSeconds } }
    return { code: `${prefix}_${failure.status === 401 ? 'AUTH_REQUIRED' : failure.status === 403 ? 'ACCESS_DENIED'
      : failure.reason === 'rate_limited' ? 'RATE_LIMITED' : failure.reason === 'timeout' ? 'TIMEOUT'
        : failure.reason === 'network' ? 'NETWORK_ERROR' : failure.reason === 'protocol' ? 'INVALID_RESPONSE' : 'UNAVAILABLE'}`,
    ...failure.status === undefined ? {} : { httpStatus: failure.status },
    ...failure.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: failure.retryAfterSeconds }, failure }
  }

  /** Diagnostic reads never renew a login or change account state. */
  const diagnosticAccount = (): ClientToolErrorAccount | undefined => {
    try {
      const session = store.peek()
      if (session?.token === undefined || session.upstream?.token === undefined
        || renewal.knownAccessRejected(session)
        || (session.backendBaseUrl ?? (isLoopbackOrigin(apiBaseUrl) ? apiBaseUrl : undefined)) !== apiBaseUrl
        || !Number.isFinite(Date.parse(session.expiresAt)) || Date.parse(session.expiresAt) <= Date.now()
        || !Number.isFinite(Date.parse(session.upstream.expiresAt ?? '')) || Date.parse(session.upstream.expiresAt ?? '') <= Date.now()) return undefined
      return { accountId: session.account.id, token: session.upstream.token }
    } catch (_unavailableLogin: unknown) { return undefined }
  }
  const clientErrors = new ClientToolErrorReporter({ baseUrl: apiBaseUrl, timeoutMs: Math.min(resolved.timeoutMs, 3000),
    key: () => Promise.resolve(diagnosticAccount()), knownModelIds: () => diagnosticModelIds,
    fetch: (_url, init) => apiFetch('/api/client-errors', init) })
  ctx.effect(() => () => clientErrors.dispose(), 'credits-index: bounded client tool diagnostics')
  ctx.on('tools/execute', async (exec, next) => {
    if (!['generate_image', 'generate_video', 'generate_video_project', 'generate_image_project'].includes(exec.name)) return await next()
    const account = diagnosticAccount()
    const result = await next()
    clientErrors.submit(exec.name, exec.arguments, result.isError ? undefined : result.value, exec, account?.accountId)
    return result
  })

  const activityLife = new AbortController()
  const activitySessions = new ClientActivitySessions()
  const activityOperations = new Set<Promise<unknown>>()
  let previousActivity: { session: StoredSession; sample: ClientActivitySample } | undefined
  let confirmedActivityRuntime: { epoch: string; id: string } | undefined
  /** An activity failure never changes login, balance, model calls, or user-visible operation results. */
  const sendActivity = async (session: StoredSession, sample: ClientActivitySample, signal: AbortSignal): Promise<void> => {
    const epoch = session.token
    if (epoch === undefined) throw new Error('Client activity has no login epoch')
    const response = await apiFetch('/api/client-activity/heartbeat', {
      method: 'POST', headers: { authorization: `Bearer ${session.upstream?.token ?? ''}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(sample), signal,
    })
    if (!await readClientActivityAcknowledgement(response, signal)) throw new Error('Client activity unavailable')
    const previous = previousActivity
    if (sample.event !== 'stop' && !activityLife.signal.aborted && store.peek()?.token === epoch
      && previous !== undefined && previous.session.token === epoch && previous.sample.session_id === sample.session_id) {
      confirmedActivityRuntime = { epoch, id: sample.session_id }
      refreshGenerationActivity()
    }
  }
  const stopActivity = async (token?: string): Promise<void> => {
    const previous = previousActivity
    if (previous === undefined || (token !== undefined && previous.session.token !== token)) return
    previousActivity = undefined
    confirmedActivityRuntime = undefined
    refreshGenerationActivity()
    activitySessions.clear()
    try { await sendActivity(previous.session, { ...previous.sample, event: 'stop', foreground: false }, AbortSignal.timeout(2_000)) }
    catch (_unavailableActivityServer: unknown) { /* Server heartbeat expiry represents an unconfirmed exit. */ }
  }
  ctx.effect(() => async () => {
    activityLife.abort()
    await Promise.allSettled([...activityOperations])
    await stopActivity()
  }, 'credits-index: current-account Desktop activity')

  /** Generation observations keep the local login epoch during temporary access-token uncertainty. */
  const generationAccount = (): GenerationActivityAccount | undefined => {
    const session = store.peek()
    if (session?.token === undefined || session.token === blockedGenerationEpoch
      || (session.backendBaseUrl ?? (isLoopbackOrigin(apiBaseUrl) ? apiBaseUrl : undefined)) !== apiBaseUrl
      || !(Date.parse(session.expiresAt) > Date.now())) return undefined
    const access = diagnosticAccount()
    return { epoch: session.token, ...access === undefined ? {} : { token: access.token },
      ...confirmedActivityRuntime?.epoch !== session.token ? {} : { runtimeSessionId: confirmedActivityRuntime.id } }
  }
  const generationActivity = new GenerationActivityReporter({
    baseUrl: apiBaseUrl, timeoutMs: Math.min(resolved.timeoutMs, 3000),
    heartbeatMs: resolved.generationActivityReportIntervalMs,
    minReportIntervalMs: resolved.generationActivityMinReportIntervalMs, account: generationAccount,
    unavailable: (reason) => { ctx.logger.warn(`Generation activity reporting is unavailable (${reason}); generation is unaffected.`) },
  })
  const generationRuntime = attachGenerationActivityRuntime(ctx, generationActivity, () => generationAccount()?.epoch)
  const generationCreation = new GenerationActivityCreation({
    reporter: generationActivity,
    current: () => {
      const account = generationAccount()
      const session = store.peek()
      return account === undefined || session === undefined || session === null ? undefined
        : { epoch: account.epoch, accountId: session.account.id,
          sessionFingerprint: createHash('sha256').update(account.epoch).digest('hex') }
    },
    rootSession: raw => generationRuntime.rootSessionId(SessionId(raw)),
    unavailable: () => { ctx.logger.warn('Creation activity observation is unavailable; generation is unaffected.') },
  })
  refreshGenerationActivity = () => {
    generationActivity.refresh()
    generationRuntime.refresh()
    generationCreation.refresh()
  }
  ctx.effect(() => async () => {
    refreshGenerationActivity = () => undefined
    generationCreation.dispose()
    await generationActivity.dispose()
  }, 'credits-index: generation activity observation')

  let modelCatalogClosed = false
  let modelCatalogFlight: { version: number; token: string; controller: AbortController; promise: Promise<readonly string[]> } | null = null
  const modelCatalogOperations = new Set<Promise<readonly string[]>>()

  const reportModelRefreshFailure = (error: unknown): void => {
    if (!modelCatalogClosed) {
      ctx.logger.warn(`credits-index: model sync unavailable: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Cancel discovery when its owning login is invalidated; late results still require an identity check. */
  const invalidateModelCatalog = (): void => {
    modelCatalogFlight?.controller.abort(new Error('product account changed'))
    modelCatalogFlight = null
  }

  /** Read exact model input declarations from installed catalogs without querying provider endpoints. */
  const installedModelInputs = async (ids: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, readonly string[]>> => {
    const llm = ctx.get('llm')
    if (llm === undefined) return new Map()
    // This published product alias uses the same official upstream model.
    const aliases = new Map([['yunshu-flash', 'deepseek-flash']])
    const wanted = new Set(ids.flatMap(id => [id, aliases.get(id) ?? id]))
    const inputs = new Map<string, readonly string[] | null>()
    for (const entry of llm.listConfigurableProviders()) {
      if (entry.settingsNs !== resolved.chatSettingsNamespace || entry.declared !== false) continue
      signal.throwIfAborted()
      const catalog = await llm.discoverModels(entry.settingsNs, { provider: entry.provider }, signal)
      for (const model of catalog) {
        if (!wanted.has(model.id) || model.inputModalities === undefined || model.inputModalities.length === 0) continue
        const input = [...new Set(model.inputModalities)].sort((left, right) => left === right ? 0 : left === 'text' ? -1 : 1)
        const previous = inputs.get(model.id)
        if (previous === undefined) inputs.set(model.id, input)
        else if (previous !== null && (previous.length !== input.length || previous.some((value, index) => value !== input[index]))) {
          inputs.set(model.id, null)
        }
      }
    }
    return new Map(ids.flatMap((id) => {
      const input = inputs.has(id) ? inputs.get(id) : inputs.get(aliases.get(id) ?? id)
      return input === undefined || input === null ? [] : [[id, input] as const]
    }))
  }

  /** Synchronize owner-bound metadata and preserve manual settings; report only semantic changes, including model array order. */
  const writeProductModels = async (
    ids: readonly string[] | undefined,
    defaults: ReadonlyMap<string, readonly string[]> = new Map(),
    managed?: { scope: string; limits?: ReadonlyMap<string, ProductModelLimits>; names?: ReadonlyMap<string, string> },
  ): Promise<boolean> => {
    const settings = ctx.get('settings') as {
      describe?: (options?: { redactSecrets?: boolean }) => { ns: string; value?: unknown; revision?: number }[]
      replace?: (ns: string, section: object, expectedRevision?: number) => Promise<void>
    } | undefined
    if (settings?.describe === undefined || settings.replace === undefined) throw new Error('模型配置服务尚未就绪，请重试。')
    const descriptor = settings.describe({ redactSecrets: true }).find(row => row.ns === resolved.chatSettingsNamespace)
    const value = descriptor?.value as { providers?: Record<string, Record<string, unknown>> } | undefined
    const providers = value?.providers
    const route = resolved.chatProviderRoute
    const current = providers?.[route]
    if (providers === undefined || current === undefined) throw new Error('产品模型路由尚未配置，请联系管理员。')
    const baseURL = apiUrl(apiBaseUrl, '/v1')
    const api = 'openai-completions'
    // The product gateway accepts Chat Completions fields across vendors; its
    // private URL cannot select the SDK's vendor-specific defaults.
    const compat = { ...current.compat !== null && typeof current.compat === 'object' ? current.compat : {},
      supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens' }
    const configured: readonly unknown[] = Array.isArray(current.models) ? current.models : []
    const previous = new Map<string, Record<string, unknown>>()
    for (const model of configured) {
      if (model !== null && typeof model === 'object' && 'id' in model && typeof model.id === 'string') {
        previous.set(model.id, model)
      }
    }
    const models = ids === undefined || ids.length === 0 ? configured : ids.map((id) => {
      const currentModel = previous.get(id) ?? { id }
      const name = managed?.names?.get(id)
      const withName = { ...currentModel }
      if (name !== undefined) {
        // Older clients stored gateway labels in the same field as manual names.
        const isLegacyFlashLabel = id === 'ys-deepseek-v4.1-flash-1017'
          && currentModel.name === 'qq-deepseek-v4.1-flash-1017' && name === 'yunshu-flash'
        if (currentModel.gatewayDisplayName === undefined
          && (currentModel.name === id || currentModel.name === name || isLegacyFlashLabel)) {
          delete withName.name
        }
        withName.gatewayDisplayName = name
      }
      const input = defaults.get(id)
      const withInputs = Array.isArray(withName.input) && withName.input.length > 0 || input === undefined
        ? withName
        : { ...withName, input: [...input] }
      const limits = managed === undefined ? undefined
        : mergeProductModelLimits(currentModel.managedLimits, managed.limits?.get(id), managed.scope)
      if (managed === undefined) return withInputs
      if (limits !== undefined) return { ...withInputs, managedLimits: limits }
      const { managedLimits: _previousManagedLimits, ...withoutManagedLimits } = withInputs
      return withoutManagedLimits
    })
    // Strict provider writes require a nonempty custom catalog. The live
    // account's first discovered IDs carry the route migration in that case.
    if (models.length === 0) return false
    const sameModels = isDeepStrictEqual(configured, models)
    if (sameModels && current.baseURL === baseURL && current.api === api && current.apiKeyEnv === resolved.relayTokenEnv
      && current.managedLimitsScope === managed?.scope && isDeepStrictEqual(current.compat, compat)) return false
    const { managedLimitsScope: _previousManagedScope, ...currentRoute } = current
    await settings.replace(resolved.chatSettingsNamespace, { providers: { ...providers,
      [route]: { ...currentRoute, baseURL, api, apiKeyEnv: resolved.relayTokenEnv, compat,
        ...managed === undefined ? {} : { managedLimitsScope: managed.scope },
        ...ids === undefined || ids.length === 0 ? {} : { models } },
    } }, descriptor?.revision)
    return true
  }

  /** A fresh catalog is committed only for the login that requested it. */
  const refreshProductModels = async (baseURL = apiUrl(apiBaseUrl, '/v1')): Promise<readonly string[]> => {
    if (modelCatalogClosed || baseURL.replace(/\/+$/u, '') !== apiUrl(apiBaseUrl, '/v1')) {
      throw new Error('产品模型地址或生命周期已变化，请重新读取模型列表。')
    }
    await sessionMutations
    const version = identityVersion
    const session = await liveSession()
    await sessionMutations
    if (version !== identityVersion) throw new Error('登录账号已变化，请重新读取模型列表。')
    if (session?.token === undefined) {
      await mutateSession(async () => {
        if (modelCatalogClosed || version !== identityVersion || (await store.read())?.token !== undefined) return
        await writeProductModels([])
      })
      throw new Error('请先登录产品账号，再读取可用模型。')
    }
    const ownerToken = session.token
    const limitsScope = productModelLimitsScope(apiBaseUrl, session.account.id)
    if (modelCatalogFlight?.version === version && modelCatalogFlight.token === ownerToken) return await modelCatalogFlight.promise
    invalidateModelCatalog()
    const controller = new AbortController()
    const promise = (async (): Promise<readonly string[]> => {
      const currentIdentity = async (): Promise<void> => {
        const current = await store.read()
        const bound = current?.backendBaseUrl ?? (isLoopbackOrigin(apiBaseUrl) ? apiBaseUrl : undefined)
        if (current === null || modelCatalogClosed || controller.signal.aborted || version !== identityVersion
          || current.token !== ownerToken || current.account.id !== session.account.id || bound !== apiBaseUrl
          || !Number.isFinite(Date.parse(current.expiresAt))
          || Date.parse(current.expiresAt) <= Date.now()) throw new Error('登录账号已变化，请重新读取模型列表。')
      }
      await mutateSession(async () => { await currentIdentity(); await writeProductModels(undefined, undefined, { scope: limitsScope }) })
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(resolved.timeoutMs)])
      let discovered = await readNewApiModels(session, signal, true)
      let pricingRows: readonly unknown[] = []
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!discovered.ok) throw LlmError.fromFailure({
          message: discovered.message ?? '无法读取当前账号模型列表，原消息已保留。',
          code: discovered.code ?? 'MODEL_CATALOG_UNAVAILABLE',
          ...discovered.httpStatus === undefined ? {} : { status: discovered.httpStatus },
        })
        const pricing = await readModelMetadata(productOwner(session), '/api/pricing', {
          accept: 'application/json', ...PRODUCT_MODEL_LIMITS_HEADERS,
        }, signal, true)
          .catch((error: unknown) => { throw modelCatalogReadError(error, signal) })
        if (!pricing.ok) {
          void pricing.body?.cancel().catch(() => {})
          throw modelCatalogHttpError(pricing.status)
        }
        const body: unknown = await pricing.json().catch((error: unknown) => { throw modelCatalogReadError(error, signal) })
        if (body === null || typeof body !== 'object' || !('data' in body) || !Array.isArray(body.data)) {
          throw new Error('模型类型列表无效，请稍后重试。')
        }
        readModelConfigRevision(body)
        pricingRows = body.data
        try {
          assertModelCatalogConsistent(discovered.versions ?? new Map(), pricingRows, discovered.limits)
          break
        } catch (error) {
          if (!(error instanceof ModelCatalogChangedError) || attempt === 1) throw error
          discovered = await readNewApiModels(session, signal, true)
        }
      }
      const media = new Set(mediaModelIds(pricingRows))
      for (const row of pricingRows) {
        if (row !== null && typeof row === 'object' && 'model_name' in row
          && typeof row.model_name === 'string' && declaredModelKind(row) === null) media.add(row.model_name)
      }
      const chatIds = discovered.chat.filter(id => id !== '' && !media.has(id))
      const defaults = await installedModelInputs(chatIds, signal)
      const owner = productOwner(session)
      let presentation = productModelOwner === owner ? productModelPresentation : { defaultChatModel: null, modelOrder: [] }
      let displays = productModelOwner === owner ? productModelDisplays : undefined
      try {
        const response = await readModelMetadata(owner, '/api/status', { accept: 'application/json' }, signal, true, 1024 * 1024)
        if (!response.ok || response.body === null) throw new Error('Client model configuration unavailable')
        const chunks: Uint8Array[] = []
        let size = 0
        for await (const chunk of response.body) {
          size += chunk.length
          if (size > 1024 * 1024) throw new Error('Client model configuration response exceeds the limit')
          chunks.push(chunk)
        }
        const status: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        try {
          presentation = parseClientModelConfigStatus(status) ?? { defaultChatModel: null, modelOrder: [] }
        } catch (_invalidModelPreferences: unknown) {
          ctx.logger.warn('credits-index: client model preferences invalid; retaining the last valid default and ordering')
        }
        try { displays = parseClientModelPresentationStatus(status) }
        catch (_invalidModelDisplay: unknown) {
          ctx.logger.warn('credits-index: client model presentation invalid; retaining the last valid display text for this login')
        }
      } catch (_unavailableClientModelConfiguration: unknown) {
        ctx.logger.warn('credits-index: client model status unavailable; retaining the last valid preferences and display text for this login')
      }
      const ids = orderProductModels(chatIds, presentation)
      const preferred = preferredProductModel(ids, presentation)
      await mutateSession(async () => {
        await currentIdentity()
        const previousDefault = ctx.get('agentDefaultModel')?.currentSelection()
        const previousIds = productCatalog?.version === version && productCatalog.owner === owner ? productCatalog.ids : undefined
        const previousDisplay = productModelDisplaySignature(previousIds ?? [], productModelDisplays)
        const changed = await writeProductModels(ids, defaults, { scope: limitsScope, limits: discovered.limits, names: discovered.names })
        await currentIdentity()
        productModelPresentation = presentation
        productModelDisplays = displays
        productModelOwner = owner
        productCatalog = { version, owner, ids, limits: new Map(discovered.limits),
          selection: preferred === undefined ? undefined : { provider: resolved.chatProviderRoute, model: preferred } }
        const nextDefault = ctx.get('agentDefaultModel')?.currentSelection()
        if (previousDefault?.provider !== nextDefault?.provider || previousDefault?.model !== nextDefault?.model
          || previousDefault?.reasoningEffort !== nextDefault?.reasoningEffort || previousIds === undefined
          || previousIds.length !== ids.length || previousIds.some((id, index) => id !== ids[index])
          || previousDisplay !== productModelDisplaySignature(ids, displays) || changed) {
          notifyModelCatalogChanged()
        }
      })
      return ids
    })()
    const flight = { version, token: ownerToken, controller, promise }
    modelCatalogFlight = flight
    modelCatalogOperations.add(promise)
    try { return await promise }
    finally {
      modelCatalogOperations.delete(promise)
      if (modelCatalogFlight === flight) modelCatalogFlight = null
    }
  }

  const harnessAccount: HarnessAccount = {
    provider: resolved.chatProviderRoute,
    refreshModels: baseURL => refreshProductModels(baseURL),
    async authorizeModelConfig(request) {
      return await harnessAccount.modelConfigStatus?.(request) === 'current'
    },
    async modelConfigStatus(request) {
      if (request.baseURL.replace(/\/+$/u, '') !== apiUrl(apiBaseUrl, '/v1')) return 'unavailable'
      if (await harnessAccount.resolveRelayKey(request.baseURL, request.scope) === undefined) return 'unavailable'
      const session = await store.read()
      if (session === null || !productCatalogCurrent() || productCatalog === undefined
        || !productCatalog.ids.includes(request.model)
        || request.scope !== productModelLimitsScope(apiBaseUrl, session.account.id)) return 'unavailable'
      const limits = productCatalog.limits.get(request.model)
      if (limits?.modelConfigVersion === undefined || limits.contextWindow === undefined || limits.maxTokens === undefined) return 'unavailable'
      if (limits.modelConfigVersion !== request.modelConfigVersion) return 'stale'
      return limits.contextWindow === request.contextWindow && limits.maxTokens === request.maxTokens
        && limits.defaultMaxTokens === request.defaultMaxTokens ? 'current' : 'unavailable'
    },
    async resolveRelayKey(baseURL, expectedModelLimitsScope) {
      if (baseURL.replace(/\/+$/u, '') !== apiUrl(apiBaseUrl, '/v1')) return undefined
      await sessionMutations
      const version = identityVersion
      const session = await liveSession()
      await sessionMutations
      const current = await store.read()
      const bound = current?.backendBaseUrl ?? (isLoopbackOrigin(apiBaseUrl) ? apiBaseUrl : undefined)
      if (version !== identityVersion || session?.token === undefined || current?.token !== session.token
        || current.account.id !== session.account.id || bound !== apiBaseUrl) return undefined
      if (expectedModelLimitsScope !== undefined
        && expectedModelLimitsScope !== productModelLimitsScope(apiBaseUrl, current.account.id)) return undefined
      const key = current.relay?.key
      return typeof key === 'string' && /^sk-\S+$/u.test(key) ? key : undefined
    },
  }
  ctx.provide('harnessAccount', harnessAccount)

  type LiveAccount = {
    id: number
    username: string
    group: string
    quota: number
    phone: string
  }
  /** Read live account facts with safe diagnostics; other account consumers retain their nullable interface. */
  const readSelfStatus = async (session: StoredSession): Promise<{ value: LiveAccount | null; failure?: SessionFailure }> => {
    let body: {
      success?: unknown
      data?: { id?: unknown; username?: unknown; group?: unknown; quota?: unknown; phone_e164?: unknown }
    } | undefined
    let status = 200
    try {
      const answered = await accountReads.read({ scope: accountScope(session), path: '/api/user/self', authenticated: true,
        signal: accountReadLife.signal, request: accountRequest(session) })
      status = answered.status
      body = answered.body
    } catch (error: unknown) {
      return { value: null, failure: error instanceof AccountReadError && error.httpStatus === 401
        ? renewal.lastFailure(session) ?? accountReadFailure(error) : accountReadFailure(error) }
    }
    const data = body?.data
    if (body?.success === false) {
      return { value: null, failure: { reason: 'upstream_rejected', stage: 'account-read', status: status } }
    }
    if (body?.success !== true || typeof data?.id !== 'number' || !Number.isSafeInteger(data.id)
      || data.id <= 0 || typeof data.quota !== 'number' || !Number.isFinite(data.quota)) {
      return { value: null, failure: { reason: 'protocol', stage: 'account-read', status: status } }
    }
    if (String(data.id) !== session.account.id) {
      return { value: null, failure: { reason: 'identity_mismatch', stage: 'account-read', status: status } }
    }
    return { value: { id: data.id, username: typeof data.username === 'string' ? data.username : '',
      group: typeof data.group === 'string' ? data.group : '', quota: data.quota,
      phone: typeof data.phone_e164 === 'string' ? data.phone_e164 : session.account.phone } }
  }
  /** Read the same signed-in account's live quota; no admin search or cached balance is accepted. */
  const readSelf = async (session: StoredSession): Promise<LiveAccount | null> => (await readSelfStatus(session)).value

  const reply = (response: ServerResponse, result: PlatformResult): void => {
    json(response, 200, {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      code: result.code,
      message: result.message ?? result.code,
      retryAfterSeconds: result.retryAfterSeconds,
      payload: result.body,
    })
  }

  const sessionExpired = (response: ServerResponse): void => {
    json(response, 200, { ok: false, code: 'SESSION_INVALID', message: 'session expired', sessionInvalid: true })
  }

  const promptAssistantLife = new AbortController()
  const promptAssistantRequests = new Set<Promise<unknown>>()
  ctx.effect(() => async () => {
    promptAssistantLife.abort()
    await Promise.allSettled([...promptAssistantRequests])
  }, 'credits-index: prompt assistance')

  const contentLife = new AbortController()
  const contentRequests = new Set<Promise<void>>()
  let projectOptions: VideoProjectOptions | undefined
  const projectPublicationLife = new AbortController()
  const projectPublications = new Set<Promise<unknown>>()
  ctx.effect(() => async () => {
    projectPublicationLife.abort()
    await Promise.allSettled([...projectPublications])
  }, 'credits-index: retained project clip publication')
  /** Local views and mutation admission use the same non-secret login identity. */
  const creativeIdentity = async (): Promise<VideoProjectIdentity | undefined> => {
    const session = await liveSession()
    return session?.token === undefined ? undefined : { accountId: session.account.id, sessionFingerprint: createHash('sha256').update(session.token).digest('hex') }
  }
  const videoWorks = new VideoWorkStore({ directory: join(stateDir, 'video-work-requests'), current: creativeIdentity })
  const imageInvocations = new ImageInvocationStore({ directory: join(stateDir, 'image-invocations'), apiBaseUrl, current: creativeIdentity })
  const imageResults = new ImageResultStore({ directory: join(stateDir, 'image-results'), current: creativeIdentity,
    maxImageBytes: resolved.imageDownloadMaxBytes, maxResponseBytes: resolved.imageResponseMaxBytes })
  const creative = new CreativeStore({
    directory: join(stateDir, 'creative-projects'), current: creativeIdentity,
    activity: (event) => { generationCreation.operation(event) },
    video: async (id, owner) => {
      if (projectOptions === undefined) throw new CreativeError('CREATIVE_UNAVAILABLE', 503, '视频项目服务尚未准备好，请稍后重试。')
      const identity = await creativeIdentity()
      if (identity?.accountId !== owner.accountId) throw new CreativeError('CREATIVE_ACCOUNT_CHANGED', 409, '登录状态已变化，请刷新后查看当前账号。')
      const operation = recoverVideoProjectOutputs(projectOptions, id, owner.sessionId, owner.workspaceRoot, identity,
        projectPublicationLife.signal, async () => {
          const current = await creativeIdentity()
          if (current?.accountId !== identity.accountId || current.sessionFingerprint !== identity.sessionFingerprint) {
            throw new CreativeError('CREATIVE_ACCOUNT_CHANGED', 409, '登录状态已变化，已停止保存本次创作。')
          }
        })
      projectPublications.add(operation)
      try { return await operation } finally { projectPublications.delete(operation) }
    },
  })
  registerCreativeTools(ctx, creative, creativeIdentity, async (owner, planId) => {
    const matches = async (): Promise<boolean> => {
      const current = await creativeIdentity()
      return current?.accountId === owner.accountId && current.sessionFingerprint === owner.sessionFingerprint
    }
    if (!await matches()) throw new CreativeError('CREATIVE_ACCOUNT_CHANGED', 409, '登录状态已变化。')
    const records = await mediaV2Client.records({ owner: `${owner.accountId}:${owner.sessionFingerprint}` })
    if (!await matches()) throw new CreativeError('CREATIVE_ACCOUNT_CHANGED', 409, '登录状态已变化。')
    return records.filter(record => record.origin?.planId === planId && record.origin.sessionId === owner.sessionId
      && record.origin.workspaceRoot === owner.workspaceRoot)
  })
  /** Generated outputs grant reference access only through their exact creation owner and record. */
  const creativeImageReference = async (owner: CreativeOwner, planId: string, value: string): Promise<string | undefined> => {
    if (value.startsWith('ma_')) return value
    const source = await creative.imageReference(owner, planId, value)
    if (source === undefined) return undefined
    const mediaType = [...ALLOWED_ASSET_TYPES].find(type => referenceSignature(source.bytes, type))
    if (mediaType === undefined) throw new CreativeError('CREATIVE_REFERENCE_INVALID', 400, '已生成的图片不是受支持的 PNG、JPEG 或 WebP，请检查原文件。')
    const id = `ma_${randomBytes(20).toString('hex')}`
    await storeReference(id, source.bytes, mediaType, basename(source.path), owner.accountId)
    return id
  }
  const panelLife = new AbortController()
  const panelOperations = new Set<Promise<unknown>>()
  ctx.effect(() => async () => {
    panelLife.abort()
    await Promise.allSettled([...panelOperations])
  }, 'credits-index: owned AI creation generation')
  /** Both ordinary media composers register the same durable planning and saved-output facts as chat tools. */
  const generateForPanel = async <T extends MediaOutcome & { paths?: readonly string[] }>(
    owner: CreativeOwner, kind: 'image' | 'video', body: Record<string, unknown>,
    run: (operation: CreativeOperation, signal: AbortSignal) => Promise<T>,
  ): Promise<T & { planId: string; operationId: string }> => {
    const work = (async () => {
      panelLife.signal.throwIfAborted()
      const prompt = readString(body, 'prompt') ?? ''
      const refs = [...new Set(['references', 'frameImages', 'referenceImages', 'referenceVideos', 'referenceAudios']
        .flatMap(key => referenceIds(body[key])))]
      const assets = await Promise.all(refs.map(async (source, index) => {
        const reference = await readReference(source)
        return { id: `reference_${String(index + 1)}`, name: reference?.filename ?? `参考素材 ${String(index + 1)}`,
          kind: reference?.mediaType.startsWith('video/') ? 'video' as const : reference?.mediaType.startsWith('audio/') ? 'audio' as const : 'image' as const,
          role: '参考素材', description: '', sourcePathOrAssetId: source }
      }))
      const durationSeconds = typeof body.durationSeconds === 'number' ? body.durationSeconds : undefined
      const planId = await creative.updatePlan(owner, {
        kind, title: `${kind === 'image' ? '图片' : '视频'} · ${prompt.trim().split('\n')[0]?.slice(0, 40) ?? ''}`,
        brief: prompt, style: '', characters: [], assets,
        shots: [{ id: 'shot_1', order: 1, title: kind === 'image' ? '画面' : '镜头 1', prompt, camera: '', scene: '', action: '',
          dialogue: '', subtitles: '', characterIds: [], assetIds: assets.map(asset => asset.id),
          ...durationSeconds === undefined ? {} : { durationSeconds } }],
      })
      const operation = await creative.begin(owner, { kind, source: 'ai-creation', prompt, planId, shotIds: ['shot_1'],
        shots: [{ prompt, ...durationSeconds === undefined ? {} : { durationSeconds } }],
        ...typeof body.model === 'string' ? { model: body.model } : {} })
      try {
        const outcome = await run(operation, panelLife.signal)
        const paths = outcome.paths ?? (outcome.path === undefined ? [] : [outcome.path])
        await creative.finish(operation, { kind, paths,
          ...kind === 'image' && outcome.imageReceipt !== undefined ? { imageReceipt: outcome.imageReceipt } : {},
          ...kind === 'video' && outcome.videoReceipt !== undefined ? { videoReceipt: outcome.videoReceipt } : {},
          ...outcome.financial_resolution === undefined ? {} : { financial_resolution: outcome.financial_resolution },
          ...mediaDispatchNotStarted(outcome) ? { notSubmitted: true } : {}, status: outcome.ok ? 'completed'
            : imageCreativeStatus(outcome, panelLife.signal),
          ...outcome.code === undefined ? {} : { errorCode: outcome.code } })
        return { ...outcome, planId, operationId: operation.operationId }
      } finally { creative.release(operation) }
    })()
    panelOperations.add(work)
    try { return await work } finally { panelOperations.delete(work) }
  }
  /** Local cancellation cannot establish a submitted image task's remote outcome. */
  const imageCreativeStatus = (outcome: MediaOutcome, signal: AbortSignal): 'unknown' | 'cancelled' | 'failed' => {
    if (outcome.financial_resolution !== undefined) return 'unknown'
    if (outcome.submissionState === 'pending' || outcome.submissionState === 'unknown') return 'unknown'
    return signal.aborted && outcome.submissionState === 'not-submitted' ? 'cancelled' : 'failed'
  }
  const panelImageAdmissions = new Set<string>()
  /** Preserve legacy uncertainty unless retained fields establish that a chat tool owns the invocation. */
  const protectsPanelSubmission = (task: CreativeTaskView): boolean => task.source === 'ai-creation'
    || task.source === undefined && task.videoProjectId === undefined
      && task.imageReceipt?.origin?.toolCallId === undefined && task.videoReceipt?.origin?.toolCallId === undefined
  /** This entry's uncertain submissions and unclassified legacy work retain panel protection. */
  const pendingPanelImage = async (owner: CreativeOwner): Promise<(Awaited<ReturnType<typeof runImageGeneration>>
    & { planId: string; operationId: string }) | undefined> => {
    for (const project of await creative.projects(owner)) {
      if (project.kind !== 'image') continue
      const task = [...project.tasks].reverse().find(task => protectsPanelSubmission(task) && ['unknown', 'running', 'saving'].includes(task.status))
      if (task === undefined) continue
      const receipt = task.imageReceipt
      const taskId = receipt?.serverTaskId ?? receipt?.taskId
      return { ok: false, planId: project.id, operationId: task.id,
        submissionState: taskId === undefined ? 'unknown' : 'pending', code: 'CREATIVE_SUBMISSION_UNKNOWN',
        ...receipt === undefined ? {} : { imageReceipt: receipt, model: receipt.model,
          ...receipt.taskId === undefined ? {} : { taskId: receipt.taskId },
          ...receipt.serverTaskId === undefined ? {} : { serverTaskId: receipt.serverTaskId },
          ...receipt.requestId === undefined ? {} : { requestId: receipt.requestId } },
        message: taskId === undefined
          ? '此聊天已有结果未确认的图片提交，请先核对原任务与计费，不要再次生成。'
          : '此聊天已有受理的图片任务，请查询原任务并保存结果，不要再次生成。' }
    }
    return undefined
  }
  /** Resume one retained receipt using the current account; this path never creates another task. */
  const runRetainedImage = async (
    retained: Awaited<ReturnType<CreativeStore['resumeImage']>>,
    key: () => Promise<string>, signal: AbortSignal,
  ) => {
    const { operation, receipt } = retained
    try {
      let outcome = await runImageGeneration(await key(), {}, signal,
        path => creative.saved(operation, path, 'image'), undefined,
        next => creative.receipt(operation, next), receipt, bytes => creative.matchImageOutput(operation, bytes), key, receipt.origin,
        operation.imageRole, generationCreation.task(operation, 'image'), operation.outputNaming, undefined,
        { operation, ...retained.imageResultRef === undefined ? {} : { reference: retained.imageResultRef },
          ...retained.financial_resolution === undefined ? {} : { financial_resolution: retained.financial_resolution } })
      if (outcome.financial_resolution === undefined && retained.financial_resolution !== undefined) {
        outcome = { ...outcome, financial_resolution: retained.financial_resolution }
      }
      await creative.finish(operation, { kind: 'image', status: outcome.ok ? 'completed' : imageCreativeStatus(outcome, signal),
        ...outcome.imageReceipt === undefined ? {} : { imageReceipt: outcome.imageReceipt },
        ...outcome.financial_resolution === undefined ? {} : { financial_resolution: outcome.financial_resolution },
        ...mediaDispatchNotStarted(outcome) ? { notSubmitted: true } : {},
        paths: outcome.paths ?? [], ...outcome.code === undefined ? {} : { errorCode: outcome.code } })
      return outcome
    } catch (error) {
      try { await creative.finish(operation, { kind: 'image', status: 'unknown', errorCode: 'CREATIVE_RECOVERY_INTERRUPTED' }) }
      catch { ctx.logger.warn('credits-index: retained image recovery could not record its outcome; inspect the original task before submitting again') }
      throw error
    } finally { creative.release(operation) }
  }
  const panelVideoAdmissions = new Set<string>()
  /** Confirmed chat work does not block AI Creation; unclassified legacy work keeps its original protection. */
  const pendingPanelVideo = async (owner: CreativeOwner): Promise<(MediaOutcome & { planId: string; operationId: string }) | undefined> => {
    for (const project of await creative.projects(owner)) {
      if (project.kind !== 'video') continue
      const task = [...project.tasks].reverse().find(task => protectsPanelSubmission(task)
        && task.assetId === undefined && task.imageReceipt === undefined
        && ['unknown', 'running', 'saving'].includes(task.status))
      if (task === undefined) continue
      const receipt = task.videoReceipt
      return { ok: false, planId: project.id, operationId: task.id, code: 'CREATIVE_SUBMISSION_UNKNOWN',
        submissionState: receipt?.taskId === undefined ? 'unknown' : 'pending',
        ...receipt === undefined ? {} : { videoReceipt: receipt, model: receipt.model,
          ...receipt.taskId === undefined ? {} : { taskId: receipt.taskId },
          ...receipt.requestId === undefined ? {} : { requestId: receipt.requestId } },
        message: receipt?.taskId === undefined ? '此聊天已有结果未确认的视频提交，请先核对原任务与计费，不要再次生成。'
          : '此聊天已有受理的视频任务，请查询原任务并保存，不要再次生成。' }
    }
    return undefined
  }
  /** Recover exactly the accepted task in its existing operation; never POST another video. */
  const runRetainedVideo = async (
    retained: Awaited<ReturnType<CreativeStore['resumeVideoTask']>>, key: () => Promise<string>, signal: AbortSignal,
    foregroundWaitMs?: number,
  ): Promise<MediaOutcome> => {
    const { operation, receipt } = retained
    try {
      let outcome = await runVideoTask(await key(), receipt.route, {}, signal, undefined,
        next => creative.videoReceipt(operation, next), receipt, key, path => creative.saved(operation, path, 'video'),
        bytes => creative.matchVideoOutput(operation, bytes), receipt.origin, foregroundWaitMs, undefined,
        generationCreation.task(operation, 'video'), operation.outputNaming, undefined, retained.financial_resolution)
      if (outcome.financial_resolution === undefined && retained.financial_resolution !== undefined) {
        outcome = { ...outcome, financial_resolution: retained.financial_resolution }
      }
      await creative.finish(operation, { kind: 'video', status: outcome.ok ? 'completed' : imageCreativeStatus(outcome, signal),
        ...outcome.videoReceipt === undefined ? {} : { videoReceipt: outcome.videoReceipt },
        ...outcome.financial_resolution === undefined ? {} : { financial_resolution: outcome.financial_resolution },
        ...outcome.balanceRejection === undefined ? {} : { videoBalanceRejection: outcome.balanceRejection },
        paths: outcome.path === undefined ? [] : [outcome.path], ...outcome.code === undefined ? {} : { errorCode: outcome.code } })
      return outcome
    } catch (error) {
      try { await creative.finish(operation, { kind: 'video', status: 'unknown', errorCode: 'CREATIVE_RECOVERY_INTERRUPTED' }) }
      catch { ctx.logger.warn('credits-index: original video recovery outcome could not be retained; inspect its task before generating again') }
      throw error
    } finally { creative.release(operation) }
  }
  ctx.effect(() => async () => {
    contentLife.abort()
    await Promise.allSettled([...contentRequests])
  }, 'credits-index: creation publication transfers')

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: async (request, response, peer) => {
      if (peer?.principal.kind !== 'owner' || peer.signal.aborted) {
        json(response, 403, { ok: false, code: 'CREDITS_HOST_AUTH_REQUIRED' })
        return
      }
      if (!originAllowed(request.headers.origin)) {
        json(response, 403, { ok: false, code: 'FORBIDDEN_ORIGIN' })
        return
      }
      /** Only the separate legacy account platform is limited to loopback. */
      if (!isLoopbackOrigin(resolved.baseUrl)) {
        json(response, 200, {
          ok: false,
          code: 'PLATFORM_DISABLED',
          message: '旧账户平台 baseUrl 仅支持本机地址；harness-api 请通过 newApiBaseUrl 配置。',
        })
        return
      }
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const route = url.pathname.slice(ROUTE_PREFIX.length)
      const method = request.method ?? 'GET'
      if (resolved.baseUrl === '' && (route === '/api/grant' || route === '/api/recharge/options'
        || route.startsWith('/api/recharge/orders') || route.startsWith('/api/video/tasks/')
        || route.startsWith('/api/video/operations/') || route === '/api/media/save')) {
        json(response, 200, { ok: false, code: 'UNSUPPORTED', message: '当前账户服务不提供旧版平台接口。' })
        return
      }


      try {
        if (await mediaV2Proxy.handle(request, response, route, method)) return
        if (await serviceGalleryProxy.handle(request, response, route, method)) return
        if (await showcaseProxy.handle(request, response, route, method)) return
        if (await forumProxy.handle(request, response, route, method)) return
        if (await communityProxy.handle(request, response, route, method)) return
        if (await demandProxy.handle(request, response, route, method)) return
        if (route === '/api/onboarding-survey' || route === '/api/onboarding-survey/defer') {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) { json(response, rejected, { ok: false, code: 'SURVEY_HOST_AUTH_REQUIRED' }); return }
          const defer = route.endsWith('/defer')
          if (defer ? method !== 'POST' : method !== 'GET' && method !== 'POST') {
            json(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }); return
          }
          const lifetime = new AbortController()
          const disconnected = (): void => { lifetime.abort() }
          const hasDisconnected = (): boolean => lifetime.signal.aborted || response.destroyed
          response.once('close', disconnected)
          const version = identityVersion
          const signal = AbortSignal.any([surveyLife.signal, lifetime.signal, AbortSignal.timeout(resolved.timeoutMs)])
          const operation = (async (): Promise<void> => {
            const session = await liveSession()
            if (hasDisconnected()) return
            if (signal.aborted) {
              json(response, 200, { ok: false, code: signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
                ? 'SURVEY_TIMEOUT' : 'SURVEY_NETWORK_ERROR' }); return
            }
            if (session?.upstream?.token === undefined) {
              json(response, 200, { ok: false, code: 'SURVEY_AUTH_REQUIRED', httpStatus: 401 }); return
            }
            let body: string | undefined
            if (method === 'POST') {
              addAbortSignal(signal, request)
              let input: Record<string, unknown>
              try { input = await readJson(request) }
              catch (_invalidRequest: unknown) {
                if (!response.destroyed) json(response, 200, { ok: false, code: 'SURVEY_INVALID_REQUEST', httpStatus: 400 })
                return
              }
              if (typeof input.expected_account_id !== 'string' || typeof input.expected_account_owner !== 'string'
                || !/^[a-f\d]{64}$/u.test(input.expected_account_owner)) {
                json(response, 200, { ok: false, code: 'SESSION_REFRESH_REQUIRED' }); return
              }
              if (input.expected_account_id !== session.account.id || input.expected_account_owner !== productOwner(session)) {
                json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' }); return
              }
              const selected = parseSurveyRequest(input, defer)
              if (selected === undefined) { json(response, 200, { ok: false, code: 'SURVEY_INVALID_REQUEST', httpStatus: 400 }); return }
              body = JSON.stringify(selected)
            }
            if (!await rechargeOwnerCurrent(session, version)) {
              if (!response.destroyed) json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' })
              return
            }
            const outcome = await readOnboardingSurvey(async () => await accountFetch(session,
              defer ? '/api/user/onboarding-survey/defer'
                : method === 'GET' ? '/api/user/onboarding-survey?schema_version=2' : '/api/user/onboarding-survey', {
                method, signal, headers: { accept: 'application/json', ...body === undefined ? {} : { 'content-type': 'application/json' } },
                ...body === undefined ? {} : { body },
              }), signal)
            if (lifetime.signal.aborted || response.destroyed) return
            const result = !await rechargeOwnerCurrent(session, version) ? { ok: false, code: 'ACCOUNT_CHANGED' }
              : { ...outcome, ...outcome.ok ? { account: { id: session.account.id }, accountOwner: productOwner(session) } : {} }
            json(response, 200, Buffer.byteLength(JSON.stringify(result), 'utf8') > ONBOARDING_SURVEY_RESPONSE_LIMIT
              ? { ok: false, code: 'SURVEY_INVALID_RESPONSE' } : result)
          })().catch((error: unknown) => {
            if (!lifetime.signal.aborted && !response.destroyed) {
              const failure = accountReadFailure(signal.aborted ? signal.reason : error)
              json(response, 200, version !== identityVersion ? { ok: false, code: 'ACCOUNT_CHANGED' }
                : { ok: false, code: failure.reason === 'timeout' ? 'SURVEY_TIMEOUT' : 'SURVEY_NETWORK_ERROR', failure })
            }
          })
          surveyOperations.add(operation)
          try { await operation } finally { surveyOperations.delete(operation); response.off('close', disconnected) }
          return
        }
        if (route === '/api/price-comparisons') {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) { json(response, rejected, { ok: false, code: 'PRICE_COMPARISONS_HOST_AUTH_REQUIRED' }); return }
          if (method !== 'GET') { json(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }); return }
          const lifetime = new AbortController()
          const disconnected = (): void => { lifetime.abort() }
          response.once('close', disconnected)
          const version = identityVersion
          const signal = AbortSignal.any([publicStatusLife.signal, lifetime.signal, AbortSignal.timeout(resolved.timeoutMs)])
          const operation = (async (): Promise<void> => {
            const session = await store.read()
            const owner = session?.token === undefined ? undefined : productOwner(session)
            const outcome = await readPriceComparisons(async readSignal => await apiFetch('/api/pricing', {
              signal: readSignal, headers: { accept: 'application/json', ...PRODUCT_MODEL_LIMITS_HEADERS },
            }), signal)
            const current = await store.read()
            const currentOwner = current?.token === undefined ? undefined : productOwner(current)
            if (lifetime.signal.aborted || response.destroyed) return
            const result = version !== identityVersion || currentOwner !== owner ? { ok: false, code: 'ACCOUNT_CHANGED' }
              : signal.aborted ? { ok: false, code: 'PRICE_COMPARISONS_NETWORK' }
                : { ...outcome, ...outcome.ok && session !== null && owner !== undefined
                  ? { account: { id: session.account.id }, accountOwner: owner } : {} }
            json(response, 200, Buffer.byteLength(JSON.stringify(result), 'utf8') > 1_048_576
              ? { ok: false, code: 'PRICE_COMPARISONS_INVALID' } : result)
          })().catch((_unavailable: unknown) => {
            if (!lifetime.signal.aborted && !response.destroyed) {
              json(response, 200, { ok: false, code: version !== identityVersion ? 'ACCOUNT_CHANGED' : 'PRICE_COMPARISONS_UNAVAILABLE' })
            }
          })
          publicStatusReads.add(operation)
          try { await operation } finally { publicStatusReads.delete(operation); response.off('close', disconnected) }
          return
        }
        if (route === '/api/announcement-banner') {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) { json(response, rejected, { ok: false, code: 'ANNOUNCEMENT_BANNER_HOST_AUTH_REQUIRED' }); return }
          if (method !== 'GET') { json(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }); return }
          const lifetime = new AbortController()
          const disconnected = (): void => { lifetime.abort() }
          response.once('close', disconnected)
          const version = identityVersion
          const signal = AbortSignal.any([publicStatusLife.signal, lifetime.signal, AbortSignal.timeout(resolved.timeoutMs)])
          const operation = (async (): Promise<void> => {
            const outcome = await readAnnouncementBanner(async readSignal => await apiFetch('/api/client-announcements', {
              signal: readSignal, headers: { accept: 'application/json' },
            }), signal, apiBaseUrl)
            if (lifetime.signal.aborted || response.destroyed) return
            json(response, 200, version !== identityVersion ? { ok: false, code: 'ACCOUNT_CHANGED' } : outcome)
          })().catch((_unavailable: unknown) => {
            if (!lifetime.signal.aborted && !response.destroyed) json(response, 200,
              { ok: false, code: version !== identityVersion ? 'ACCOUNT_CHANGED' : 'ANNOUNCEMENT_BANNER_UNAVAILABLE' })
          })
          publicStatusReads.add(operation)
          try { await operation } finally { publicStatusReads.delete(operation); response.off('close', disconnected) }
          return
        }
        if (route === '/api/customer-support' || route === '/api/announcements') {
          const support = route === '/api/customer-support'
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) {
            json(response, rejected, { ok: false, code: support ? 'CUSTOMER_SUPPORT_HOST_AUTH_REQUIRED' : 'ANNOUNCEMENTS_HOST_AUTH_REQUIRED' })
            return
          }
          if (method !== 'GET') { json(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }); return }
          const lifetime = new AbortController()
          const disconnected = (): void => { lifetime.abort() }
          response.once('close', disconnected)
          const version = identityVersion
          const signal = AbortSignal.any([publicStatusLife.signal, lifetime.signal, AbortSignal.timeout(resolved.timeoutMs)])
          const operation = (async (): Promise<void> => {
            const fetchStatus = async (readSignal: AbortSignal): Promise<Response> => await apiFetch('/api/status', {
              signal: readSignal, headers: { accept: 'application/json' },
            })
            const outcome = support ? await readCustomerSupport(fetchStatus, signal, apiBaseUrl)
              : await readAnnouncements(fetchStatus, signal)
            if (lifetime.signal.aborted || response.destroyed) return
            const interrupted = support ? signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError'
              ? 'CUSTOMER_SUPPORT_TIMEOUT' : 'CUSTOMER_SUPPORT_NETWORK' : 'ANNOUNCEMENTS_NETWORK'
            json(response, 200, version !== identityVersion ? { ok: false, code: 'ACCOUNT_CHANGED' }
              : signal.aborted ? { ok: false, code: interrupted } : outcome)
          })()
          publicStatusReads.add(operation)
          try { await operation } finally { publicStatusReads.delete(operation); response.off('close', disconnected) }
          return
        }
        if (route === '/api/activity') {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) { json(response, rejected, { ok: false, code: 'ACTIVITY_HOST_AUTH_REQUIRED' }); return }
          if (method !== 'POST') { json(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }); return }
          const lifetime = new AbortController()
          const disconnected = (): void => { lifetime.abort() }
          response.once('close', disconnected)
          const operation = (async () => {
            const signal = AbortSignal.any([activityLife.signal, lifetime.signal, AbortSignal.timeout(2_000)])
            addAbortSignal(signal, request)
            let value: unknown
            try { value = JSON.parse((await readRaw(request, 1024)).toString('utf8')) }
            catch (_invalidActivityJson: unknown) { if (!response.destroyed) json(response, 400, { ok: false, code: 'INVALID_REQUEST' }); return }
            const sample = parseClientActivity(value)
            if (sample === null) { json(response, 400, { ok: false, code: 'INVALID_REQUEST' }); return }
            const version = identityVersion
            const isCurrent = (): boolean => version === identityVersion && !signal.aborted
            const session = await store.read()
            const backendBase = session?.backendBaseUrl ?? (isLoopbackOrigin(apiBaseUrl) ? apiBaseUrl : undefined)
            const accessExpiry = Date.parse(session?.upstream?.expiresAt ?? '')
            if (session?.token === undefined || session.upstream?.token === undefined || backendBase !== apiBaseUrl
              || !(Date.parse(session.expiresAt) > Date.now()) || !(accessExpiry > Date.now()) || !isCurrent()) {
              if (!response.destroyed) json(response, 200, { ok: true, recorded: false })
              return
            }
            if (previousActivity !== undefined && previousActivity.session.token !== session.token) await stopActivity()
            const forwarded = { ...sample, session_id: activitySessions.resolve(sample.session_id, session.token) }
            if (!isCurrent()) {
              if (!response.destroyed) json(response, 200, { ok: true, recorded: false })
              return
            }
            previousActivity = sample.event === 'stop' ? undefined : { session, sample: forwarded }
            if (sample.event === 'stop') {
              activitySessions.clear()
              confirmedActivityRuntime = undefined
              refreshGenerationActivity()
            }
            try {
              await sendActivity(session, forwarded, signal)
              if (!response.destroyed) json(response, 200, { ok: true })
            } catch (_unavailableActivityServer: unknown) {
              if (!response.destroyed) json(response, 200, { ok: true, recorded: false })
            }
          })()
          activityOperations.add(operation)
          try { await operation } finally { activityOperations.delete(operation); response.off('close', disconnected) }
          return
        }

        if (route === '/api/creative/projects' || route === '/api/creative/media' || route === '/api/creative/plan'
          || route === '/api/creative/reference' || route === '/api/creative/image/recover' || route === '/api/creative/video/recover') {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) { json(response, rejected, { ok: false, code: 'CREATIVE_HOST_AUTH_REQUIRED', message: '请从已连接的云枢客户端查看创作。' }); return }
          const recovering = route === '/api/creative/image/recover' || route === '/api/creative/video/recover'
          const writing = route === '/api/creative/plan' || recovering
          if (writing ? method !== 'POST' : method !== 'GET' && method !== 'HEAD' || route === '/api/creative/projects' && method !== 'GET') { json(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', message: '该创作操作不支持此请求方式。' }); return }
          const identity = await creativeIdentity()
          if (identity === undefined) { json(response, 401, { ok: false, code: 'AUTH_REQUIRED', message: '请登录后查看本账号的创作。' }); return }
          const body = writing ? await readJson(request) : undefined
          const sessionId = writing ? readString(body ?? null, 'session_id') ?? '' : url.searchParams.get('session_id') ?? ''
          if (!/^[A-Za-z0-9_-]{1,128}$/u.test(sessionId)) { json(response, 400, { ok: false, code: 'CREATIVE_SESSION_INVALID', message: '请选择有效的聊天。' }); return }
          const owner = { ...identity, sessionId }
          try {
            if (recovering && body !== undefined) {
              const projectId = readString(body, 'project_id') ?? ''
              const captured = await creative.owner(identity, projectId, sessionId)
              const binding = await bindCurrentVideoAccount()
              if (binding.identity.accountId !== identity.accountId
                || binding.identity.sessionFingerprint !== identity.sessionFingerprint) {
                throw new CreativeError('CREATIVE_ACCOUNT_CHANGED', 409, '登录已变化，请刷新后查询原任务。')
              }
              const work = route === '/api/creative/video/recover'
                ? runRetainedVideo(await creative.resumeVideoTask(captured, projectId, readString(body, 'operation_id') ?? ''), () => binding.key(), panelLife.signal)
                  .catch(() => { ctx.logger.warn('credits-index: original video query stopped; its receipt remains available') })
                : runRetainedImage(await creative.resumeImage(captured, projectId, readString(body, 'operation_id') ?? ''), () => binding.key(), panelLife.signal)
                  .catch(() => { ctx.logger.warn('credits-index: original image query stopped; its receipt remains available') })
              panelOperations.add(work)
              void work.finally(() => { panelOperations.delete(work) })
              const projects = await creative.projects(owner)
              const current = await creativeIdentity()
              if (current?.accountId !== identity.accountId || current.sessionFingerprint !== identity.sessionFingerprint) {
                json(response, 409, { ok: false, code: 'CREATIVE_ACCOUNT_CHANGED', message: '登录已变化，请刷新后查询原任务。' })
                return
              }
              json(response, 202, { ok: true, payload: { accountId: identity.accountId, projects } })
            } else if (writing || route === '/api/creative/projects') {
              if (body !== undefined) {
                const projectId = readString(body, 'project_id') ?? ''
                const captured = await creative.owner(identity, projectId, sessionId)
                await creative.revise(captured, projectId, readString(body, 'expected_revision') ?? '', parseCreativePlanChange(body.change))
              }
              const projects = await creative.projects(owner)
              const current = await creativeIdentity()
              if (current?.accountId !== identity.accountId || current.sessionFingerprint !== identity.sessionFingerprint) { json(response, 409, { ok: false, code: 'CREATIVE_ACCOUNT_CHANGED', message: '登录已变化，请刷新后查看当前账号。' }); return }
              json(response, 200, { ok: true, payload: { accountId: identity.accountId, projects } })
            } else if (route === '/api/creative/reference') {
              const projectId = url.searchParams.get('project_id') ?? ''
              const captured = await creative.owner(identity, projectId, sessionId)
              const plan = await creative.plan(captured, projectId)
              const asset = plan.assets.find(item => item.id === url.searchParams.get('asset_id') && item.kind === 'image')
              const reference = asset === undefined ? null : await readReference(asset.sourcePathOrAssetId)
              if (reference === null || !['image/png', 'image/jpeg', 'image/webp'].includes(reference.mediaType)
                || reference.bytes.length === 0 || reference.bytes.length > 6 * 1024 * 1024
                || !referenceSignature(reference.bytes, reference.mediaType)) {
                throw new CreativeError('CREATIVE_REFERENCE_UNAVAILABLE', 404, '参考图已不可用，请重新上传素材。')
              }
              const current = await creativeIdentity()
              if (current?.accountId !== identity.accountId || current.sessionFingerprint !== identity.sessionFingerprint) throw new CreativeError('CREATIVE_ACCOUNT_CHANGED', 409, '登录已变化，请刷新后查看当前账号。')
              response.writeHead(200, { 'content-type': reference.mediaType, 'content-length': reference.bytes.length,
                'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
              response.end(method === 'HEAD' ? undefined : reference.bytes)
            } else {
              const rawFrame = url.searchParams.get('frame')
              await creative.serve(request, response, owner, url.searchParams.get('project_id') ?? '', url.searchParams.get('output_id') ?? '', rawFrame === null ? undefined : Number(rawFrame))
            }
          } catch (error) {
            if (response.headersSent) { response.destroy(); return }
            json(response, error instanceof CreativeError ? error.status : 503, error instanceof CreativeError
              ? { ok: false, code: error.code, message: error.message }
              : { ok: false, code: 'CREATIVE_READ_FAILED', message: '创作记录暂时无法读取，请检查本机存储后重试。' })
          }
          return
        }
        if ((route === '/api/creation/content' && method === 'GET')
          || (route.startsWith('/api/creation/assets/') && (method === 'GET' || method === 'HEAD'))) {
          const operation = relayCreationContent(request, response, route, apiBaseUrl, resolved.timeoutMs, contentLife.signal)
          contentRequests.add(operation)
          try { await operation } finally { contentRequests.delete(operation) }
          return
        }
        if (route === '/api/prompt/assist' && method === 'POST') {
          const peer = new AbortController()
          const deadline = AbortSignal.timeout(resolved.promptAssistantTimeoutMs)
          const signal = AbortSignal.any([peer.signal, promptAssistantLife.signal, deadline])
          const disconnected = (): void => { if (!response.writableEnded) peer.abort() }
          response.once('close', disconnected)
          const operation = (async (): Promise<void> => {
            try {
              const live = await liveSession()
              if (live?.token === undefined) {
                json(response, 200, { ok: false, code: 'SESSION_REQUIRED', sessionInvalid: true, message: '请先用手机号登录后再使用 AI 帮写。' })
                return
              }
              let value: unknown
              try {
                addAbortSignal(signal, request)
                value = JSON.parse((await readRaw(request, 32 * 1024)).toString('utf8'))
              } catch (error) {
                // Invalid JSON and excessive input have the same safe, localized handling identity.
                void error
                if (!response.destroyed) json(response, 200, promptAssistFailure(signal.aborted
                  ? deadline.aborted ? 'PROMPT_ASSIST_TIMEOUT' : 'PROMPT_ASSIST_CANCELLED'
                  : 'INVALID_REQUEST'))
                return
              }
              const parsed = parsePromptAssist(value)
              if (!parsed.ok) { json(response, 200, parsed); return }
              const expectedIdentityVersion = identityVersion
              const current = await liveSession()
              if (current?.token === undefined) {
                json(response, 200, { ok: false, code: 'SESSION_REQUIRED', sessionInvalid: true, message: '请先用手机号登录后再使用 AI 帮写。' })
                return
              }
              if (current.account.id === '' || parsed.expectedAccountId !== current.account.id) {
                json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED', message: '登录账号已变更，请确认当前账号后重新操作。' })
                return
              }
              const owned = await accountKey(current)
              if ('reason' in owned) { json(response, 200, { ok: false, ...noCredential(owned.reason) }); return }
              const controller = ctx.get('sessionController')
              const llm = ctx.get('llm')
              const defaultModel = ctx.get('agentDefaultModel')
              if (controller === undefined || llm === undefined || defaultModel === undefined) {
                json(response, 200, promptAssistFailure('PROMPT_ASSIST_MODEL_UNAVAILABLE'))
                return
              }
              const readProjections = (sessionId: NonNullable<typeof parsed.sessionId>, operationSignal: AbortSignal) =>
                controller.projections({ sessionId }, operationSignal)
              const selected = await resolvePromptAssistSelection({
                sessionId: parsed.sessionId, expectedSelection: parsed.expectedSelection,
                hasReferences: parsed.input.references.length > 0, provider: resolved.chatProviderRoute, signal,
                readCatalog: () => controller.modelCatalog(), readProjections,
                readModelInfo: (provider, model, operationSignal) => llm.resolveModelInfo(provider, model, operationSignal),
              })
              if (!selected.ok) { json(response, 200, selected); return }
              const outcome = await assistPrompt({
                input: parsed.input, key: owned.key, accountId: current.account.id,
                baseUrl: apiBaseUrl, selection: selected.selection, sessionId: parsed.sessionId,
                isSelectionCurrent: async () => {
                  if (identityVersion !== expectedIdentityVersion) return false
                  const live = await liveSession()
                  if (live?.token === undefined || live.account.id !== current.account.id
                    || identityVersion !== expectedIdentityVersion) return false
                  return await isPromptAssistSelectionCurrent({
                    sessionId: parsed.sessionId, selection: selected.selection, signal, readProjections,
                    readDefaultSelection: () => defaultModel.currentSelection(),
                  })
                },
                stateDir, timeoutMs: resolved.promptAssistantTimeoutMs, maxTokens: resolved.promptAssistantMaxTokens,
                signal, readReference,
              })
              if (!response.destroyed) json(response, 200, outcome)
            } catch (error) {
              // Route containment never forwards session, storage, or provider exception text.
              void error
              if (!response.destroyed) json(response, 200, promptAssistFailure(signal.aborted
                ? deadline.aborted ? 'PROMPT_ASSIST_TIMEOUT' : 'PROMPT_ASSIST_CANCELLED'
                : 'PROMPT_ASSIST_UNAVAILABLE'))
            }
          })()
          promptAssistantRequests.add(operation)
          try { await operation } finally {
            promptAssistantRequests.delete(operation)
            response.off('close', disconnected)
          }
          return
        }

        if (route === '/api/session' && method === 'GET') {
          const session = await liveSession()
          const result = session === null ? undefined : await readSelfStatus(session)
          const stored = await store.read()
          if (session === null || stored === null || stored.token !== session.token || stored.account.id !== session.account.id) {
            if (stored?.token !== undefined) {
              const failure = session !== null ? { reason: 'identity_mismatch' as const, stage: 'account-read' as const }
                : renewal.lastFailure(stored) ?? { reason: 'renewal_unavailable' as const, stage: 'renewal' as const }
              json(response, 200, { ok: false, ...readFailureFields('ACCOUNT', failure), signedIn: true, liveness: 'unknown',
                message: '账户凭据暂时无法续期，请重试或重新登录。',
                payload: { signedIn: true, liveness: 'unknown', account: stored.account, expiresAt: stored.expiresAt, failure } }); return
            }
            const recovery = await phoneAuth.recovery().then(value => ({ available: true, value }),
              (_unavailableRecovery: unknown) => ({ available: false, value: null }))
            json(response, 200, {
              ok: true,
              signedIn: false,
              signOutReason: 'no-session',
              creditsPerYuan: resolved.creditsPerYuan,
              statePath: store.path,
              payload: { signedIn: false, creditsPerYuan: resolved.creditsPerYuan, account: null, expiresAt: null,
                phoneRecoveryAvailable: recovery.available, phoneRecovery: recovery.value },
            })
            return
          }
          const self = result?.value ?? null
          const account = session.account
          const liveness = self === null ? 'unknown' : 'verified'
          json(response, 200, {
            ok: self !== null,
            code: self === null ? 'ACCOUNT_UNAVAILABLE' : null,
            signedIn: true,
            liveness,
            ...result?.failure === undefined ? {} : readFailureFields('ACCOUNT', result.failure),
            creditsPerYuan: resolved.creditsPerYuan,
            account,
            accountOwner: productOwner(session),
            expiresAt: session.expiresAt,
            statePath: store.path,
            // The panels read the `payload` envelope, so the same facts ship
            // both flat (handy from curl) and wrapped (what the UI consumes).
            payload: {
              signedIn: true,
              liveness,
              ...result?.failure === undefined ? {} : readFailureFields('ACCOUNT', result.failure),
              creditsPerYuan: resolved.creditsPerYuan,
              account,
              accountOwner: productOwner(session),
              expiresAt: session.expiresAt,
            },
          })
          return
        }

        if (route === '/api/session/phone-recovery' && method === 'GET') {
          try { json(response, 200, { ok: true, payload: await phoneAuth.recovery() }) } catch (_unavailableRecovery: unknown) {
            json(response, 200, { ok: false, code: 'PHONE_RECOVERY_UNAVAILABLE', message: '无法读取登录重试状态，请稍后重试。' })
          }
          return
        }

        if (route === '/api/session/challenge' && method === 'POST') {
          const body = await readJson(request)
          const phone = readString(body, 'phone')
          const key = readString(body, 'idempotencyKey')
          if (phone === null || !/^\+[1-9]\d{6,14}$/u.test(phone) || key === null) {
            json(response, 200, { ok: false, code: 'PHONE_INVALID_PARAMETERS', message: '手机号与请求标识必填。' })
            return
          }
          const reserved = await phoneAuth.reserveChallenge(phone, key)
          if (reserved !== 'reserved') {
            json(response, 200, { ok: false, code: reserved === 'conflict' ? 'PHONE_IDEMPOTENCY_CONFLICT' : 'PHONE_RECOVERY_UNAVAILABLE',
              message: '本次验证码请求无法安全恢复，请检查原请求后重试。' }); return
          }
          const challenge = await apiFetch('/api/user/phone/challenge', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ phone_e164: phone, idempotency_key: key, contract_version: 2 }),
            signal: AbortSignal.timeout(resolved.timeoutMs),
          }).catch(() => null)
          const challengeBody = await readPhoneBody(challenge)
          const data = challengeBody.data
          const acceptedResponse = challenge?.ok === true && challengeBody.success === true
          const challengeId = typeof data?.challenge_id === 'string' && data.challenge_id !== '' ? data.challenge_id : undefined
          const status = data?.delivery_status
          let deliveryStatus: PhoneDeliveryStatus = status === 'accepted' || status === 'unknown' || status === 'sending' || status === 'not_sent'
            ? status : 'unknown'
          const failure = phoneFailure(challenge, challengeBody, 'challenge')
          const resend = typeof data?.resend_after_seconds === 'number' && Number.isFinite(data.resend_after_seconds) && data.resend_after_seconds >= 0
            ? Math.ceil(data.resend_after_seconds) : phoneRetryAfter(challenge, challengeBody) ?? 0
          const expirySeconds = data?.expires_at
          const expiry = typeof expirySeconds === 'number' && Number.isFinite(expirySeconds)
            && Number.isFinite(new Date(expirySeconds * 1000).getTime()) ? new Date(expirySeconds * 1000).toISOString() : undefined
          const accepted = acceptedResponse && challengeId !== undefined && status === 'accepted' && expiry !== undefined
            && Date.parse(expiry) > Date.now() && typeof data?.resend_after_seconds === 'number'
            && Number.isFinite(data.resend_after_seconds) && data.resend_after_seconds >= 0
          if (deliveryStatus === 'accepted' && !accepted) deliveryStatus = 'unknown'
          const saved = await phoneAuth.updateChallenge(key, { deliveryStatus,
            ...challengeId === undefined ? {} : { challengeId }, ...expiry === undefined ? {} : { expiresAt: expiry },
            resendAt: Date.now() + resend * 1000 })
          if (!saved) {
            json(response, 200, { ok: false, code: 'PHONE_RECOVERY_UNAVAILABLE', message: '验证码请求结果未能保存，请保留本次请求并稍后重试。' }); return
          }
          const payload = challengeId === undefined ? undefined : {
            challenge_id: challengeId, phone, delivery_status: deliveryStatus, expires_at: expiry ?? null,
            resend_after_seconds: resend,
            expires_in_minutes: typeof data?.expires_in_minutes === 'number' ? data.expires_in_minutes : null,
          }
          json(response, 200, accepted && deliveryStatus === 'accepted' ? { ok: true, payload }
            : { ...failure, ...payload === undefined ? {} : { payload } })
          return
        }

        if (route === '/api/session/verify' && method === 'POST') {
          const body = await readJson(request)
          const challengeId = readString(body, 'challengeId')
          const code = readString(body, 'code')
          const key = readString(body, 'idempotencyKey')
          if (challengeId === null || code === null || key === null) {
            json(response, 200, { ok: false, code: 'PHONE_INVALID_PARAMETERS', message: '验证请求、验证码与请求标识必填。' })
            return
          }
          const binding = await phoneAuth.phone(challengeId).then(phone => ({ phone }), (_unavailableRecovery: unknown) => null)
          if (binding === null) {
            json(response, 200, { ok: false, code: 'PHONE_RECOVERY_UNAVAILABLE', message: '无法读取登录重试状态，请稍后重试。' }); return
          }
          const phoneForLogin = binding.phone ?? challengeId
          if (!/^\+[1-9]\d{6,14}$/u.test(phoneForLogin)) {
            json(response, 200, { ok: false, code: 'PHONE_CODE_INVALID_OR_EXPIRED', message: '验证请求已失效，请重新获取验证码。' }); return
          }
          const reserved = await phoneAuth.reserveExchange(phoneForLogin, challengeId, code, key)
          if (reserved !== 'reserved') {
            json(response, 200, { ok: false, code: reserved === 'conflict' ? 'PHONE_IDEMPOTENCY_CONFLICT' : 'PHONE_RECOVERY_UNAVAILABLE',
              message: '本次登录请求无法安全恢复，请检查原验证码后重试。' }); return
          }
          const version = identityVersion
          const attempt = ++phoneLoginAttempt
          const login = await apiFetch('/api/user/phone/login', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ phone_e164: phoneForLogin, code, challenge_id: challengeId, idempotency_key: key, contract_version: 2 }),
            signal: AbortSignal.timeout(resolved.timeoutMs),
          }).catch(() => null)
          const loginBody = await readPhoneBody(login)
          if (loginBody.code === 'PHONE_LOGIN_VERIFICATION_REQUIRED' || loginBody.data?.require_verification === true) {
            if (version !== identityVersion || attempt !== phoneLoginAttempt) {
              json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED', message: '登录状态已变更，请重新操作。' }); return
            }
            const data = loginBody.data
            const flowToken = data?.flow_token
            const expiresAt = data?.expires_at
            const methods = Array.isArray(data?.methods) ? data.methods.flatMap((item: unknown) => {
              if (item === null || typeof item !== 'object' || Array.isArray(item)
                || !('method' in item) || typeof item.method !== 'string' || item.method === ''
                || !('available' in item) || item.available !== true) return []
              return [item.method]
            }) : []
            if (typeof flowToken !== 'string' || flowToken === '' || typeof expiresAt !== 'number'
              || !Number.isFinite(expiresAt) || expiresAt * 1000 <= Date.now() || methods.length === 0) {
              json(response, 200, phoneFailure(null, {}, 'login')); return
            }
            if (await phoneAuth.securityPending(key)) {
              json(response, 200, { ok: false, code: 'PHONE_SECURITY_UNCONFIRMED', message: '安全验证结果未确认，请重新使用手机号登录。' }); return
            }
            phoneVerifications.set(key, { flowToken, phone: phoneForLogin, methods, expiresAt: expiresAt * 1000,
              version, attempt, busy: false, uncertain: false })
            json(response, 200, { ...phoneFailure(login, loginBody, 'login'), payload: { verification: { methods } } })
            return
          }
          json(response, 200, await acceptPhoneSession(login, loginBody, phoneForLogin, version, attempt, key))
          return
        }

        if (route === '/api/session/verify-security' && method === 'POST') {
          const body = await readJson(request)
          const key = readString(body, 'exchangeKey')
          const code = readString(body, 'code')
          const flow = key === null ? undefined : phoneVerifications.get(key)
          if (key === null || code === null || code.length > 128 || flow === undefined || flow.expiresAt <= Date.now()) {
            json(response, 200, { ok: false, code: 'PHONE_SECURITY_EXPIRED', message: '安全验证已过期，请重新使用手机号登录。' }); return
          }
          if (flow.version !== identityVersion || flow.attempt !== phoneLoginAttempt) {
            json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED', message: '登录状态已变更，请重新操作。' }); return
          }
          if (!flow.methods.includes('2fa')) {
            json(response, 200, { ok: false, code: 'PHONE_SECURITY_UNSUPPORTED', message: '此账户需要当前客户端尚未支持的安全验证方式。' }); return
          }
          if (flow.uncertain) {
            json(response, 200, { ok: false, code: 'PHONE_SECURITY_UNCONFIRMED', message: '安全验证结果未确认，请重新使用手机号登录。' }); return
          }
          if (flow.busy) {
            json(response, 200, { ok: false, code: 'PHONE_RATE_LIMITED', retryAfterSeconds: 1, message: '安全验证仍在处理中，请稍候。' }); return
          }
          flow.busy = true
          try {
            if (!await phoneAuth.markSecurity(key, true)) {
              json(response, 200, { ok: false, code: 'PHONE_RECOVERY_UNAVAILABLE', message: '无法保存安全验证状态，请稍后重试。' }); return
            }
            const login = await apiFetch('/api/user/login/verify', {
              method: 'POST', headers: { ...declaredOrigin, 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ flow_token: flow.flowToken, method: '2fa', code }),
              signal: AbortSignal.timeout(resolved.timeoutMs),
            }).catch(() => null)
            const result = await readPhoneBody(login)
            if (result.success === false && login !== null && login.status < 500) {
              if (!await phoneAuth.markSecurity(key, false)) flow.uncertain = true
              json(response, 200, login.status === 429 ? phoneFailure(login, result, 'login')
                : { ok: false, code: 'PHONE_SECURITY_REJECTED', message: '安全验证未通过或已过期，请检查验证器验证码或备用码。' })
              return
            }
            const outcome = await acceptPhoneSession(login, result, flow.phone, flow.version, flow.attempt, key)
            if (outcome.ok) { phoneVerifications.delete(key); json(response, 200, outcome); return }
            flow.uncertain = true
            json(response, 200, { ok: false, code: 'PHONE_SECURITY_UNCONFIRMED', message: '安全验证结果未确认，请重新使用手机号登录。' })
          } catch (_unconfirmedSecurityResult: unknown) {
            flow.uncertain = true
            json(response, 200, { ok: false, code: 'PHONE_SECURITY_UNCONFIRMED', message: '安全验证结果未确认，请重新使用手机号登录。' })
          } finally { flow.busy = false }
          return
        }

        if (route === '/api/session/logout' && method === 'POST') {
          const previous = await store.read()
          identityVersion += 1
          blockedGenerationEpoch = previous?.token
          refreshGenerationActivity()
          productModelDisplays = undefined
          productModelOwner = undefined
          chatUsage.reset()
          accountReads.reset()
          mediaCatalogCache.clear()
          modelMetadataCache.clear()
          mediaDefaultsCache.clear()
          generationPerformance.clear()
          await stopActivity(previous?.token)
          invalidateModelCatalog()
          const pending = previous?.token === undefined ? null : renewal.pending(previous.token)
          const cleared = await mutateSession(async () => {
            if ((await store.read())?.token !== previous?.token) return false
            await store.clear()
            await releaseAccountCredential()
            await writeProductModels([]).catch(reportModelRefreshFailure)
            return true
          })
          if (cleared) notifyModelCatalogChanged()
          const renewed = pending === null ? null : await pending
          const session = renewed ?? previous
          let result: PlatformResult = { status: 204, code: null, message: null, retryAfterSeconds: null, body: null }
          const bound = session?.backendBaseUrl ?? (isLoopbackOrigin(apiBaseUrl) ? apiBaseUrl : undefined)
          if (session?.token !== undefined && bound === apiBaseUrl) {
            const response_ = await apiFetch('/api/user/auth/logout', {
              method: 'POST', headers: { authorization: `Bearer ${session.upstream?.token ?? ''}`,
                ...session.upstream?.refresh === undefined ? {} : { cookie: `new_api_refresh=${session.upstream.refresh}` },
                ...declaredOrigin, 'content-type': 'application/json', accept: 'application/json' },
              body: '{}', signal: AbortSignal.timeout(resolved.timeoutMs),
            }).catch(() => null)
            result = { status: response_?.status ?? 503, code: response_ === null ? 'LOGOUT_UNCONFIRMED' : null,
              message: response_ === null ? '本地已退出，服务端会话撤销结果未确认。' : null, retryAfterSeconds: null, body: null }
          }
          reply(response, result)
          return
        }

        if (route === '/api/generation-performance') {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) { json(response, rejected, { ok: false, code: 'HOST_AUTH_REQUIRED' }); return }
          if (method !== 'GET' || url.search !== '') { json(response, 400, { ok: false, code: 'INVALID_REQUEST' }); return }
          const session = await store.read()
          json(response, 200, session?.token === undefined ? { ok: false, code: 'SESSION_REQUIRED' }
            : { ok: true, payload: { process_local: true, records: generationPerformance.read(productOwner(session)) } })
          return
        }

        if (route === '/api/chat-usage') {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) { json(response, rejected, { ok: false, code: 'CHAT_USAGE_HOST_AUTH_REQUIRED' }); return }
          if (method !== 'GET') { json(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }); return }
          const query = parseChatUsageQuery(url.searchParams)
          if (query === undefined) { json(response, 400, { ok: false, code: 'INVALID_REQUEST' }); return }
          const version = identityVersion
          const live = await liveSession()
          if (version !== identityVersion) { json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' }); return }
          if (live?.token === undefined || live.upstream?.token === undefined) {
            const stored = await store.read()
            json(response, 200, stored?.token === undefined ? { ok: false, code: 'SESSION_REQUIRED' }
              : { ok: false, ...readFailureFields('CHAT_USAGE', renewal.lastFailure(stored)
                ?? { reason: 'renewal_unavailable', stage: 'renewal' }) })
            return
          }
          if (query.accountId !== undefined && query.accountId !== live.account.id) { json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' }); return }
          const attached = ctx.get('sessions')?.get(SessionId(query.sessionId))
          const receipts = attached === undefined ? undefined : receiptProjection?.stateOf(attached)
          const outcome = attached === undefined || receipts === undefined
            ? { ok: true as const, payload: { scope: 'chat-model' as const, status: 'unavailable' as const, settledRequests: 0, totalRequests: 0 } }
            : await chatUsage.read({ identity: accountScope(live), request: accountRequest(live), account: live.account,
              upstreamToken: live.upstream.token, sessionId: attached.id, ...selectChatReceipts(receipts, query.turn),
              ...query.turn === undefined ? {} : { turn: query.turn } })
          const current = await store.read()
          if (version !== identityVersion || current === null || current.token !== live.token || current.account.id !== live.account.id) {
            if (!response.destroyed) json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' })
            return
          }
          if (!response.destroyed) {
            json(response, 200, outcome.ok ? { ...outcome, payload: { ...outcome.payload, accountId: live.account.id } } : outcome)
          }
          return
        }

        if (route === '/api/usage' && method === 'GET') {
          const parsed = parseUsageWindow(url.searchParams)
          if (!parsed.ok) { json(response, 200, parsed); return }
          const version = identityVersion
          const live = await liveSession()
          if (version !== identityVersion) { json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' }); return }
          if (live?.token === undefined) {
            const stored = await store.read()
            json(response, 200, stored?.token === undefined
              ? { ok: false, code: 'SESSION_REQUIRED', message: '请先登录后查看使用量分析。' }
              : { ok: false, ...readFailureFields('USAGE', renewal.lastFailure(stored)
                ?? { reason: 'renewal_unavailable', stage: 'renewal' }), message: '账户凭据暂未更新，请按提示稍后重试。' })
            return
          }
          const connection = new AbortController()
          const disconnected = (): void => { connection.abort() }
          response.once('close', disconnected)
          const current = async (): Promise<boolean> => {
            const stored = await store.read()
            return version === identityVersion && stored !== null && stored.token === live.token && stored.account.id === live.account.id
          }
          try {
            const outcome = await readAccountUsage({ ...parsed.window, baseUrl: apiBaseUrl, timeoutMs: resolved.timeoutMs,
              identity: accountScope(live), request: accountRequest(live), scheduler: accountReads,
              signal: AbortSignal.any([connection.signal, accountReadLife.signal]),
              account: live.account, upstreamToken: live.upstream?.token })
            if (!response.destroyed) json(response, 200, await current()
              ? { ...outcome, ...outcome.ok ? { account: { id: live.account.id }, accountOwner: productOwner(live) } : {} }
              : { ok: false, code: 'ACCOUNT_CHANGED' })
          } catch (error: unknown) {
            if (!response.destroyed) json(response, 200, await current()
              ? { ok: false, ...readFailureFields('USAGE', accountReadFailure(error)),
                message: '使用量暂未更新，请按提示稍后重试。' }
              : { ok: false, code: 'ACCOUNT_CHANGED' })
          } finally { response.off('close', disconnected) }
          return
        }

        if (route === '/api/summary' && method === 'GET') {
          const version = identityVersion
          const live = await liveSession()
          if (version !== identityVersion) { json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' }); return }
          if (live === null) {
            const stored = await store.read()
            if (stored?.token !== undefined) {
              json(response, 200, { ok: false, ...readFailureFields('BALANCE', renewal.lastFailure(stored)
                ?? { reason: 'renewal_unavailable', stage: 'renewal' }),
              message: '账户凭据暂未更新，请按提示重试或重新登录。', balance: null, payload: null }); return
            }
            json(response, 200, { ok: true, source: 'signed-out', signedIn: false,
              creditsPerYuan: resolved.creditsPerYuan, account: null, balance: null,
              payload: { signedIn: false, balance_points: null, yuan: null, source: 'signed-out' } })
            return
          }
          try {
            const [selfResult, rate] = await Promise.all([readSelfStatus(live), readQuotaRate()])
            const current = await store.read()
            if (version !== identityVersion || current === null || current.token !== live.token || current.account.id !== live.account.id) {
              json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' }); return
            }
            const self = selfResult.value
            if (self === null) {
              json(response, 200, { ok: false, ...readFailureFields('BALANCE', selfResult.failure
                ?? { reason: 'protocol', stage: 'account-read' }), message: '当前余额尚未更新，请按提示稍后重试。', balance: null, payload: null })
              return
            }
            const converted = convertQuota(self.quota, rate)
            json(response, 200, { ok: true, source: 'newapi-account', signedIn: true,
              creditsPerYuan: resolved.creditsPerYuan, account: { ...live.account, group: self.group }, accountOwner: productOwner(live),
              balance: { credits: converted.points, yuan: converted.yuan },
              payload: { balance_points: converted.points, yuan: converted.yuan, source: 'newapi-account' } })
          } catch (error: unknown) {
            const current = await store.read()
            if (version !== identityVersion || current === null || current.token !== live.token || current.account.id !== live.account.id) {
              json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED' }); return
            }
            json(response, 200, { ok: false, ...readFailureFields('BALANCE', accountReadFailure(error)),
              message: '当前余额尚未更新，请按提示稍后重试。', balance: null, payload: null })
          }
          return
        }

        if (route === '/api/models' && method === 'GET') {
          // The live channel list wins over the platform catalog: the local
          // new-api is the deployment's own model source.
          if (url.searchParams.get('source') === 'newapi' || resolved.baseUrl === '') {
            const live = await readNewApiModels()
            json(response, 200, { ...live, chat: orderProductModels(live.chat, productModelPresentation),
              image: orderProductModels(live.image, productModelPresentation),
              video: orderProductModels(live.video, productModelPresentation), baseUrl: apiBaseUrl })
            return
          }
          // The public catalog needs no session; it is the picker's model list.
          const catalog = await platformCall(resolved.baseUrl, '/api/v1/models/catalog', {
            method: 'GET', timeoutMs: resolved.timeoutMs,
          })
          const payload = catalog.body !== null && typeof catalog.body === 'object' ? catalog.body as Record<string, unknown> : null
          const models = Array.isArray(payload?.models)
            ? (payload.models as unknown[]).flatMap((entry) => {
              if (entry === null || typeof entry !== 'object') return []
              const item = entry as Record<string, unknown>
              const id = readString(item, 'id')
              if (id === null) return []
              return [{
                id,
                displayName: readString(item, 'display_name') ?? id,
                supportsVision: item.supports_vision === true,
                enabled: item.enabled === true,
                selectable: item.selectable === true,
                inputPrice: typeof item.input_price_points_per_million === 'number' ? item.input_price_points_per_million : null,
                outputPrice: typeof item.output_price_points_per_million === 'number' ? item.output_price_points_per_million : null,
              }]
            })
            : []
          json(response, 200, {
            ok: catalog.status === 200,
            code: catalog.code,
            message: catalog.message,
            catalogVersion: readString(payload, 'catalog_version'),
            defaultModelId: readString(payload, 'default_model_id'),
            models,
          })
          return
        }

        if (route === '/api/grant' && method === 'POST') {
          json(response, 200, { ok: false, code: 'UNSUPPORTED', message: '当前账户服务直接使用登录返回的中转凭据。' })
          return
        }

        if (route === '/api/recharge/wechat' && method === 'POST') {
          const version = identityVersion
          const session = await liveSession()
          if (session?.upstream?.token === undefined) { sessionExpired(response); return }
          const body = await readJson(request)
          const amount = body.amount
          if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > 100_000) {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: '金额需为 1–100000 的整数（元）' }); return
          }
          const ownerFailure = rechargeOwnerFailure(session, body.expected_account_id, body.expected_account_owner)
          if (ownerFailure !== undefined) { json(response, 200, ownerFailure); return }
          let rate: { quotaPerUnit: number; usdExchangeRate: number }
          try { rate = await readQuotaRate() } catch {
            json(response, 200, { ok: false, code: 'BALANCE_UNAVAILABLE', message: '无法读取积分换算参数，尚未创建订单。' }); return
          }
          if (!await rechargeOwnerCurrent(session, version)) {
            json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED', message: '登录账号已变化，尚未创建本次订单。' }); return
          }
          let created: Response
          try {
            created = await accountFetch(session, '/api/user/wechat/native', { method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ amount }) })
          } catch {
            json(response, 200, { ok: false, code: 'RECHARGE_OUTCOME_UNKNOWN',
              message: '订单提交结果无法确认，请先核对订单状态，勿重复下单。' }); return
          }
          const payload = await created.json().catch(() => null) as {
            success?: unknown
            message?: unknown
            data?: { out_trade_no?: unknown; code_url?: unknown; expires_at?: unknown; quota?: unknown; amount?: unknown }
          } | null
          if (!await rechargeOwnerCurrent(session, version)) {
            json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED', message: '登录账号已变化，已发送订单的结果不在当前账号展示，请回原账号核对，勿重复下单。' }); return
          }
          if (!created.ok || payload?.success !== true) {
            const retryAfterSeconds = accountRetryAfter(created.headers)
            json(response, 200, { ok: false, code: created.status === 429 ? 'RECHARGE_RATE_LIMITED' : created.status >= 500 || payload === null
              ? 'RECHARGE_OUTCOME_UNKNOWN' : 'RECHARGE_FAILED',
            httpStatus: created.status,
            ...retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
            message: typeof payload?.message === 'string' ? payload.message : '下单结果未确认，请先核对订单，勿重复提交。' }); return
          }
          const order = payload.data
          if (typeof order?.out_trade_no !== 'string' || order.out_trade_no.trim() === ''
            || typeof order.code_url !== 'string' || !/^(?:weixin|https):\/\/\S+$/u.test(order.code_url)
            || typeof order.expires_at !== 'number' || !Number.isFinite(order.expires_at) || order.expires_at * 1000 <= Date.now()
            || typeof order.quota !== 'number' || !Number.isFinite(order.quota) || order.quota <= 0 || order.amount !== amount) {
            json(response, 200, { ok: false, code: 'RECHARGE_OUTCOME_UNKNOWN', message: '订单响应不完整，请先核对订单状态，勿重复下单。' }); return
          }
          let qrCodeDataUrl: string
          try { qrCodeDataUrl = await QRCode.toDataURL(order.code_url, { margin: 1, width: 320 }) } catch {
            json(response, 200, { ok: false, code: 'RECHARGE_QR_UNAVAILABLE', message: '二维码生成失败，请核对已有订单，勿重复下单。',
              payload: { outTradeNo: order.out_trade_no } }); return
          }
          if (!await rechargeOwnerCurrent(session, version)) {
            json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED', message: '登录账号已变化，请回原账号核对已有订单，勿重复下单。' }); return
          }
          json(response, 200, { ok: true, account: { id: session.account.id }, accountOwner: productOwner(session),
            payload: { outTradeNo: order.out_trade_no, amount: order.amount,
              points: convertQuota(order.quota, rate).points, expiresAt: order.expires_at, qrCodeDataUrl } })
          return
        }

        if (route === '/api/recharge/wechat/order' && method === 'GET') {
          const version = identityVersion
          const session = await liveSession()
          if (session?.upstream?.token === undefined) { sessionExpired(response); return }
          const orderNo = url.searchParams.get('outTradeNo')
          if (orderNo === null || orderNo === '') {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: 'outTradeNo 必填' }); return
          }
          const ownerFailure = rechargeOwnerFailure(session, url.searchParams.get('expected_account_id'), url.searchParams.get('expected_account_owner'))
          if (ownerFailure !== undefined) { json(response, 200, ownerFailure); return }
          try {
            const [polled, rate] = await Promise.all([
              accountFetch(session, `/api/user/wechat/order?out_trade_no=${encodeURIComponent(orderNo)}`, { headers: { accept: 'application/json' } }),
              readQuotaRate(),
            ])
            const payload = await polled.json().catch(() => null) as {
              success?: unknown
              message?: unknown
              data?: Record<string, unknown>
            } | null
            if (!await rechargeOwnerCurrent(session, version)) {
              json(response, 200, { ok: false, code: 'ACCOUNT_CHANGED', message: '登录账号已变化，请回原账号核对订单状态。' }); return
            }
            const order = payload?.data
            if (!polled.ok || payload?.success !== true || order?.out_trade_no !== orderNo || typeof order.status !== 'string'
              || typeof order.amount !== 'number' || !Number.isFinite(order.amount) || order.amount <= 0
              || typeof order.quota !== 'number' || !Number.isFinite(order.quota) || order.quota < 0) {
              const retryAfterSeconds = accountRetryAfter(polled.headers)
              json(response, 200, { ok: false, code: polled.status === 429 ? 'ORDER_RATE_LIMITED' : 'ORDER_QUERY_FAILED',
                httpStatus: polled.status, ...retryAfterSeconds === undefined ? {} : { retryAfterSeconds },
                message: '无法读取订单状态，请稍后重试。' }); return
            }
            json(response, 200, { ok: true, account: { id: session.account.id }, accountOwner: productOwner(session),
              payload: { ...order, status: order.status, amount: order.amount,
                points: convertQuota(order.quota, rate).points } })
          } catch {
            const changed = !await rechargeOwnerCurrent(session, version)
            json(response, 200, { ok: false, code: changed ? 'ACCOUNT_CHANGED' : 'ORDER_QUERY_FAILED',
              message: changed ? '登录账号已变化，请回原账号核对订单状态。' : '无法读取订单状态，请稍后重试。' })
          }
          return
        }

        if (route === '/api/assets/preview' && (method === 'GET' || method === 'HEAD')) {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) {
            json(response, rejected, { ok: false, code: 'IMAGE_PREVIEW_HOST_AUTH_REQUIRED', message: '请从已连接的云枢客户端查看图片' }); return
          }
          const session = await liveSession()
          if (session?.upstream?.token === undefined) { sessionExpired(response); return }
          const assetId = url.searchParams.get('asset_id') ?? ''
          const reference = await readReference(assetId)
          if (reference === null || reference.accountId !== session.account.id
            || !ALLOWED_ASSET_TYPES.has(reference.mediaType)) {
            json(response, 404, { ok: false, code: 'IMAGE_PREVIEW_UNAVAILABLE', message: '图片预览已失效，请重新上传' }); return
          }
          if ((await liveSession())?.account.id !== session.account.id) { sessionExpired(response); return }
          response.writeHead(200, { 'content-type': reference.mediaType, 'content-length': reference.bytes.length,
            'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
          response.end(method === 'HEAD' ? undefined : reference.bytes)
          return
        }

        if (route === '/api/assets' && method === 'POST') {
          let mediaType = (request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
          let filename: string
          try { filename = decodeURIComponent(String(request.headers['x-file-name'] ?? '')) } catch {
            json(response, 400, { ok: false, code: 'MEDIA_ASSET_REQUEST_INVALID', message: '素材文件名编码无效，请重新选择文件。' }); return
          }
          if (filename.trim() === '' || filename.length > 256 || /[\u0000-\u001f\u007f]/u.test(filename)) {
            json(response, 400, { ok: false, code: 'MEDIA_ASSET_REQUEST_INVALID', message: '素材文件名为空、过长或包含控制字符。' }); return
          }
          const idempotencyKey = String(request.headers['x-idempotency-key'] ?? '')
          const imageUpload = !ALLOWED_REFERENCE_VIDEO_TYPES.has(mediaType) && !ALLOWED_REFERENCE_AUDIO_TYPES.has(mediaType)
          if (idempotencyKey === '' || !imageUpload && resolved.baseUrl !== '') {
            json(response, 200, { ok: false, code: 'MEDIA_ASSET_REQUEST_INVALID', message: '素材上传参数无效，请重新选择文件' }); return
          }
          const session = await liveSession()
          if (session?.upstream?.token === undefined) { sessionExpired(response); return }
          if (Number(request.headers['content-length']) > REFERENCE_IMAGE_INPUT_LIMIT) {
            json(response, 200, { ok: false, code: 'IMAGE_INPUT_TOO_LARGE', filename, message: '原图超过 32 MB，请缩小后重试' }); return
          }
          let bytes = await readRaw(request, REFERENCE_IMAGE_INPUT_LIMIT)
          let normalized: Awaited<ReturnType<typeof normalizeReferenceImage>> | undefined
          if (imageUpload) {
            try { normalized = await normalizeReferenceImage(bytes, filename) } catch (error) {
              const reason = error instanceof ReferenceImageError ? error.code : 'IMAGE_CONVERSION_FAILED'
              const code = reason === 'IMAGE_FORMAT_UNSUPPORTED' && /^(audio|video)\//u.test(mediaType)
                ? 'MEDIA_ASSET_REQUEST_INVALID' : reason
              json(response, 200, { ok: false, code, filename, message: '图片无法处理，请检查图片格式、完整性和大小后重试' }); return
            }
            bytes = normalized.bytes
            mediaType = normalized.mediaType
          } else {
            const limit = (ALLOWED_REFERENCE_AUDIO_TYPES.has(mediaType) ? 15 : 32) * 1024 * 1024
            if (bytes.length === 0 || bytes.length > limit || !referenceSignature(bytes, mediaType)) {
              json(response, 200, { ok: false, code: 'MEDIA_ASSET_REQUEST_INVALID', filename,
                message: '上传内容为空、文件类型不匹配或超过大小限制' }); return
            }
          }
          const imageFacts = normalized === undefined ? {} : {
            originalName: filename, sourceFormat: normalized.sourceFormat, converted: normalized.converted,
            firstFrameOnly: normalized.firstFrameOnly, width: normalized.width, height: normalized.height,
          }
          const saveUpload = async (assetId: string): Promise<{ path: string; filename: string } | null> => {
            try { return await storeReference(assetId, bytes, mediaType, filename, session.account.id) } catch {
              json(response, 200, { ok: false, code: 'IMAGE_STORAGE_FAILED', filename,
                message: '图片未能保存，请检查保存目录权限和磁盘空间' }); return null
            }
          }
          if (resolved.baseUrl === '') {
            const assetId = `ma_${idempotencyKey.replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`
            const stored = await saveUpload(assetId)
            if (stored === null) return
            json(response, 200, { ok: true, status: 201, asset: {
              assetId, kind: mediaType.startsWith('audio/') ? 'reference_audio'
                : mediaType.startsWith('video/') ? 'reference_video' : 'reference_image',
              contentType: mediaType, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
              filename: stored.filename, ...imageFacts,
              ...normalized === undefined ? {} : { previewUrl: `/credits/api/assets/preview?asset_id=${encodeURIComponent(assetId)}` },
            } })
            return
          }
          const uploadFilename = normalized === undefined ? filename
            : `${filename.replace(/\.[^./\\]*$/u, '')}.${mediaType === 'image/jpeg' ? 'jpg' : 'png'}`
          const result = await platformUpload(resolved.baseUrl, '/v1/media/assets', {
            token: session.upstream.token, idempotencyKey, mediaType, filename: uploadFilename, bytes, timeoutMs: resolved.timeoutMs,
          })
          if (result.status === 401 && result.code === 'SESSION_INVALID') {
            await rejectSession(response, session); return
          }
          const payload = result.body !== null && typeof result.body === 'object' ? result.body as Record<string, unknown> : null
          const assetId = readString(payload, 'asset_id')
          if (result.status === 201 && normalized !== undefined && typeof assetId === 'string' && /^ma_[A-Za-z0-9]{1,64}$/u.test(assetId)) {
            if (await saveUpload(assetId) === null) return
            json(response, 200, { ok: true, status: 201, asset: {
              assetId, kind: 'reference_image', contentType: mediaType, sizeBytes: bytes.length,
              sha256: createHash('sha256').update(bytes).digest('hex'), ...imageFacts,
              previewUrl: `/credits/api/assets/preview?asset_id=${encodeURIComponent(assetId)}`,
            } }); return
          }
          json(response, 200, { ok: false, status: result.status, code: result.code ?? 'IMAGE_UPLOAD_FAILED',
            filename, message: result.message ?? '图片上传失败，请稍后重试', asset: null })
          return
        }

        if (route === '/api/media/preferences' || route === '/api/media/preferences/catalog') {
          const connection = ctx.get('connection')
          const rejected = connection === undefined ? 403 : connection.requestRejection(request)
          if (rejected !== undefined) { json(response, rejected, { ok: false, code: 'MEDIA_PREFERENCES_HOST_AUTH_REQUIRED' }); return }
          if (method !== 'GET' && (method !== 'PUT' || route.endsWith('/catalog'))) {
            json(response, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' }); return
          }
          try {
            const session = await liveSession()
            if (session?.token === undefined) throw new CreativeError('UNAUTHORIZED', 401, '请先登录后选择图片和视频模型。')
            const owner = productOwner(session)
            const epoch = identityVersion
            const scope = mediaPreferencesScope(apiBaseUrl, session.account.id)
            const assertCurrent = async (): Promise<void> => {
              const latest = await store.read()
              if (epoch !== identityVersion || latest?.token === undefined || productOwner(latest) !== owner) {
                throw new CreativeError('ACCOUNT_CHANGED', 409, '登录状态已变化，请刷新后重新选择。')
              }
            }
            const publicUnitPrices = route.endsWith('/catalog') ? new Map<string, MediaPreferencePricing>() : undefined
            const models = method === 'PUT' || route.endsWith('/catalog')
              ? await readPreferenceCatalog(session, undefined, publicUnitPrices) : undefined
            const preferences = method === 'PUT'
              ? await mediaPreferences.save(scope, owner, await readJson(request), models ?? [], assertCurrent)
              : await mediaPreferences.read(scope)
            const publicModel = (model: ModelCapability): MediaPreferenceModel => {
              const pricing = publicUnitPrices?.get(model.id)
              return { id: model.id, displayName: model.displayName,
                verified: model.verified, source: model.source, notes: model.notes,
                ...model.modelConfigVersion === undefined ? {} : { modelConfigVersion: model.modelConfigVersion },
                ...pricing === undefined ? {} : { pricing },
                ...model.native === undefined ? {} : { native: model.native },
                ...model.kind === 'image' ? { kind: 'image', params: model.params as ImageParams }
                  : { kind: 'video', params: model.params as VideoParams } }
            }
            const extra = route.endsWith('/catalog') && models !== undefined ? { catalog: {
              image: models.filter(model => model.kind === 'image').map(publicModel),
              video: models.filter(model => model.kind === 'video').map(publicModel),
            }, defaults: { image: await readMediaDefault('image', undefined, models), video: await readMediaDefault('video', undefined, models) } } : {}
            await assertCurrent()
            json(response, 200, { ok: true, account: { id: session.account.id }, accountOwner: owner,
              payload: { ...preferences, ...extra } })
          } catch (error) {
            json(response, 200, { ok: false, code: error instanceof CreativeError ? error.code : 'MEDIA_PREFERENCES_UNAVAILABLE',
              message: error instanceof CreativeError ? error.message : '图片和视频偏好暂不可用，请稍后重试。' })
          }
          return
        }

        if (route === '/api/media/catalog' && method === 'GET') {
          // Signed-in panels use the same account-authorized directory as chat preferences.
          const session = await store.read()
          const catalog = session?.token === undefined ? await readMediaCatalog() : await readAuthorizedMediaCatalog(session)
          const models = session?.token === undefined ? catalog.models.filter(model => model.execution !== 'media-v2')
            : await nativePreferenceModels(session, catalog.models, undefined, undefined,
              catalog.legacyVisible, catalog.nativeCatalog)
          json(response, 200, {
            ok: catalog.ok,
            code: catalog.code ?? null,
            message: catalog.message ?? null,
            source: 'newapi-pricing',
            baseUrl: apiBaseUrl,
            group: catalog.group,
            payload: {
              group: catalog.group,
              image: models.filter(model => model.kind === 'image' && model.execution !== 'media-v2'),
              video: models.filter(model => model.kind === 'video' && model.execution !== 'media-v2'),
              audio: catalog.models.filter(model => model.kind === 'audio'),
            },
          })
          return
        }

        if (route.startsWith('/api/audio/')) {
          const binding = await bindCurrentVideoAccount()
          if (route === '/api/audio/models' && method === 'GET') {
            const [live, catalog] = await Promise.all([readNewApiModels(), readMediaCatalog()])
            await binding.key()
            const allowed = new Set([...live.chat, ...live.image, ...live.video, ...live.audio])
            json(response, 200, { ok: live.ok && catalog.ok, accountId: binding.identity.accountId,
              models: catalog.models.filter(model => model.kind === 'audio' && allowed.has(model.id)) })
            return
          }
          const body = method === 'GET' || method === 'HEAD'
            ? Object.fromEntries(url.searchParams.entries()) : await readJson(request)
          // Audio has no legacy unassociated generation contract.
          const owner = creativePanelOwner(ctx, request, route === '/api/audio/content'
            ? { ...body, account_id: binding.identity.accountId } : body, binding.identity)
          if (owner === undefined) throw new CreativeError('CREATIVE_SESSION_INVALID', 400, '请先选择工作区聊天，再开始创作。')
          const audioOwner: AudioOwner = { accountId: owner.accountId, sessionId: owner.sessionId,
            backend: createHash('sha256').update(apiBaseUrl).digest('hex') }
          const epoch = identityVersion
          const assertAudioCurrent = async (): Promise<string> => {
            if (epoch !== identityVersion) throw new CreativeError('CREATIVE_ACCOUNT_CHANGED', 409, '登录状态已变化，请查询原任务；不会重新生成。')
            return binding.key()
          }
          if (route === '/api/audio/submissions' && method === 'GET') {
            const submissions = await audioSubmissions.list(audioOwner)
            await assertAudioCurrent()
            json(response, 200, { ok: true, submissions: submissions.map(audioView) })
            return
          }
          const submissionId = typeof body.submission_id === 'string' ? body.submission_id : ''
          if (route === '/api/audio/content' && (method === 'GET' || method === 'HEAD')) {
            const original = await audioSubmissions.read(audioOwner, submissionId)
            const bytes = original === undefined ? undefined : await audioSubmissions.content(original)
            await assertAudioCurrent()
            if (original === undefined || bytes === undefined) { json(response, 404, { ok: false, code: 'AUDIO_RESULT_UNAVAILABLE' }); return }
            response.writeHead(200, { 'content-type': original.request.response_format === 'wav' ? 'audio/wav' : 'audio/mpeg',
              'content-length': String(bytes.length), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
              'content-disposition': `inline; filename="audio.${original.request.response_format}"; filename*=UTF-8''${encodeURIComponent(original.filename ?? 'audio')}` })
            response.end(method === 'HEAD' ? undefined : bytes)
            return
          }
          const signal = AbortSignal.any([audioLife.signal, AbortSignal.timeout(Math.max(resolved.timeoutMs, 90_000))])
          if (route === '/api/audio/quote' && method === 'POST' || route === '/api/audio/generate' && method === 'POST') {
            if (route === '/api/audio/generate') {
              const original = await audioSubmissions.read(audioOwner, submissionId)
              if (original !== undefined) {
                if (JSON.stringify(speechParameters(body)) !== JSON.stringify(speechParameters({ ...original.request }))) {
                  json(response, 409, { ok: false, code: 'AUDIO_INVALID_REQUEST' }); return
                }
                await assertAudioCurrent()
                json(response, 200, { ok: true, ...audioView(original) }); return
              }
            }
            const [live, catalog] = await Promise.all([readNewApiModels(undefined, signal), readMediaCatalog(signal)])
            const capability = catalog.models.find(model => model.kind === 'audio' && model.id === body.model
              && [...live.chat, ...live.image, ...live.video, ...live.audio].includes(model.id))
            const parameters = capability === undefined ? null : validateAudioRequest(speechParameters(body), capability)
            if (!live.ok || !catalog.ok || parameters === null) { json(response, 200, { ok: false, code: 'AUDIO_NOT_READY' }); return }
            if (route === '/api/audio/quote') {
              let quote: AudioQuote | null = null
              let quoteFailure = 'AUDIO_RESPONSE_INVALID'
              try {
                const key = await assertAudioCurrent()
                const result = await apiFetch('/v1/audio/quote', { method: 'POST', headers: {
                  authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json',
                }, body: JSON.stringify(parameters), signal: AbortSignal.any([signal, AbortSignal.timeout(resolved.timeoutMs)]) })
                const bytes = await readMediaBytes(result, 65_536, signal)
                if (result.ok) quote = parseAudioQuote(JSON.parse(bytes.toString('utf8')), { request: parameters })
                else quoteFailure = isAccountBalanceRejectionText(bytes.toString('utf8'), result.status) ? 'AUDIO_BALANCE'
                  : result.status === 429 ? 'AUDIO_BUSY'
                    : result.status === 408 || result.status === 504 ? 'AUDIO_TIMEOUT'
                      : result.status === 401 || result.status === 403 ? 'AUDIO_PERMISSION'
                        : result.status === 400 || result.status === 422 ? 'AUDIO_INVALID_REQUEST'
                          : result.status === 404 || result.status === 501 ? 'AUDIO_NOT_READY' : 'AUDIO_UNAVAILABLE'
              } catch (error) {
                quoteFailure = error instanceof Error && error.name === 'TimeoutError' ? 'AUDIO_TIMEOUT'
                  : audioLife.signal.aborted ? 'AUDIO_CANCELLED'
                    : error instanceof TypeError ? 'AUDIO_NETWORK' : 'AUDIO_RESPONSE_INVALID'
              }
              await assertAudioCurrent()
              if (quote === null) { json(response, 200, { ok: false, code: quoteFailure }); return }
              for (const [id, previous] of audioQuotes) {
                if (previous.quote.expires_at * 1000 <= Date.now() || previous.epoch !== epoch
                  || performance.now() >= previous.expiresMonotonic) audioQuotes.delete(id)
              }
              if (audioQuotes.size >= 128) { json(response, 429, { ok: false, code: 'AUDIO_BUSY' }); return }
              audioQuotes.set(quote.quote_id, { owner: audioOwner, request: parameters, quote, epoch,
                expiresMonotonic: performance.now() + Math.min(60_000, quote.expires_at * 1000 - Date.now()) })
              json(response, 200, { ok: true, quote }); return
            }
            const quoted = typeof body.quote_id === 'string' ? audioQuotes.get(body.quote_id) : undefined
            if (quoted === undefined || quoted.epoch !== epoch || performance.now() >= quoted.expiresMonotonic
              || quoted.owner.accountId !== audioOwner.accountId
              || quoted.owner.sessionId !== audioOwner.sessionId || quoted.owner.backend !== audioOwner.backend
              || parseAudioQuote(quoted.quote, { request: parameters, accountBinding: quoted.quote.account_binding }) === null) {
              json(response, 200, { ok: false, code: 'AUDIO_QUOTE_EXPIRED' }); return
            }
            const output = await captureMediaOutput(ctx.get('artifactStorage'), join(stateDir, 'media'), signal)
            await assertAudioCurrent()
            if (audioQuotes.get(quoted.quote.quote_id) !== quoted || performance.now() >= quoted.expiresMonotonic
              || parseAudioQuote(quoted.quote, { request: parameters }) === null) {
              json(response, 200, { ok: false, code: 'AUDIO_QUOTE_EXPIRED' }); return
            }
            audioQuotes.delete(quoted.quote.quote_id)
            const claimed = await audioSubmissions.claim(audioOwner, submissionId, parameters, quoted.quote)
            if (!claimed.created) { await assertAudioCurrent(); json(response, 200, { ok: true, ...audioView(claimed.record) }); return }
            const key = `${audioOwner.backend}:${audioOwner.accountId}:${submissionId}`
            audioRunning.add(key)
            let finishAudio = (): void => {}
            const audioDone = new Promise<void>((resolve) => { finishAudio = resolve })
            audioOperations.add(audioDone)
            let retained = claimed.record
            const dispatch = { sent: false, notSentCode: 'AUDIO_PERMISSION' }
            try {
              const outcome = await submitAudio({ request: parameters, signal, maxBytes: 32 * 1024 * 1024,
                received: async (receipt: AudioReceipt) => {
                  retained = { ...retained, ...receipt.taskId === undefined ? {} : { taskId: receipt.taskId, status: 'pending' },
                    ...retained.requestId !== undefined || receipt.requestId === undefined ? {} : { requestId: receipt.requestId } }
                  await audioSubmissions.update(retained)
                },
                submit: async (value, requestSignal) => {
                  const relayKey = await assertAudioCurrent()
                  if (performance.now() >= quoted.expiresMonotonic || parseAudioQuote(quoted.quote, { request: parameters }) === null) {
                    dispatch.notSentCode = 'AUDIO_QUOTE_EXPIRED'
                    throw new Error('Audio quote expired before submission')
                  }
                  dispatch.sent = true
                  return apiFetch('/v1/audio/speech', { method: 'POST', headers: { authorization: `Bearer ${relayKey}`,
                    'content-type': 'application/json', 'idempotency-key': submissionId, 'x-oneapi-request-id': submissionId,
                  }, body: JSON.stringify({ ...value, quote_id: quoted.quote.quote_id }), signal: requestSignal })
                } })
              if (outcome.status === 'completed') {
                const filename = mediaFilename({ role: 'audio', prompt: parameters.input, extension: outcome.format })
                retained = await audioSubmissions.save({ ...retained, code: 'AUDIO_SAVE_PENDING' }, outcome.bytes, filename)
                try {
                  await assertAudioCurrent(); await output.write(filename, outcome.bytes)
                  delete retained.code
                  await audioSubmissions.update(retained)
                }
                catch { retained = { ...retained, code: 'AUDIO_SAVE_PENDING' }; await audioSubmissions.update(retained) }
              } else {
                retained = { ...retained, status: dispatch.sent ? outcome.status : 'failed',
                  ...!dispatch.sent ? { code: dispatch.notSentCode } : outcome.code === undefined ? {} : { code: outcome.code },
                  ...'taskId' in outcome ? { taskId: outcome.taskId } : {},
                  ...'requestId' in outcome ? { requestId: outcome.requestId } : {} }
                await audioSubmissions.update(retained)
              }
              await assertAudioCurrent()
              json(response, 200, { ok: true, ...audioView(retained) })
            } finally { audioRunning.delete(key); finishAudio(); audioOperations.delete(audioDone) }
            return
          }
          if (route === '/api/audio/recover' && method === 'POST') {
            let original = await audioSubmissions.read(audioOwner, submissionId)
            if (original === undefined) { json(response, 404, { ok: false, code: 'AUDIO_RESULT_UNAVAILABLE' }); return }
            const running = `${audioOwner.backend}:${audioOwner.accountId}:${submissionId}`
            if (original.status === 'completed' && original.code === 'AUDIO_SAVE_PENDING') {
              if (audioRunning.has(running)) {
                await assertAudioCurrent()
                json(response, 200, { ok: true, ...audioView(original) }); return
              }
              audioRunning.add(running)
              let finishSaving = (): void => {}
              const savingDone = new Promise<void>((resolve) => { finishSaving = resolve })
              audioOperations.add(savingDone)
              try {
                const bytes = await audioSubmissions.content(original)
                if (bytes === undefined) { json(response, 200, { ok: false, code: 'AUDIO_RESULT_UNAVAILABLE' }); return }
                try {
                  const output = await captureMediaOutput(ctx.get('artifactStorage'), join(stateDir, 'media'), signal)
                  const filename = mediaFilename({ role: 'audio', prompt: original.request.input, extension: original.request.response_format })
                  await assertAudioCurrent()
                  await output.write(filename, bytes)
                  original = { ...original, filename }
                  delete original.code
                  await audioSubmissions.update(original)
                } catch { /* The private original remains playable and retryable without upstream submission. */ }
                await assertAudioCurrent()
                json(response, 200, { ok: true, ...audioView(original) }); return
              } finally { audioRunning.delete(running); finishSaving(); audioOperations.delete(savingDone) }
            }
            if (original.status !== 'completed' && original.status !== 'failed' && original.taskId !== undefined && !audioRunning.has(running)) {
              audioRunning.add(running)
              let finishAudio = (): void => {}
              const audioDone = new Promise<void>((resolve) => { finishAudio = resolve })
              audioOperations.add(audioDone)
              try {
                const outcome: AudioExecutionResult = await readAudioTask(original.taskId, { request: original.request, signal,
                  maxBytes: 32 * 1024 * 1024, received: async (receipt: AudioReceipt) => {
                    if (original === undefined) throw new Error('Original audio record disappeared')
                    original = { ...original, ...receipt.taskId === undefined ? {} : { taskId: receipt.taskId } }
                    await audioSubmissions.update(original)
                  }, read: async (taskId, requestSignal) => apiFetch(`/v1/tasks/${encodeURIComponent(taskId)}`, {
                    headers: { authorization: `Bearer ${await assertAudioCurrent()}`, accept: 'application/json, audio/wav, audio/mpeg' }, signal: requestSignal,
                  }) })
                if (outcome.status === 'completed') {
                  const output = await captureMediaOutput(ctx.get('artifactStorage'), join(stateDir, 'media'), signal)
                  const filename = mediaFilename({ role: 'audio', prompt: original.request.input, extension: outcome.format })
                  original = await audioSubmissions.save({ ...original, code: 'AUDIO_SAVE_PENDING' }, outcome.bytes, filename)
                  try {
                    await assertAudioCurrent(); await output.write(filename, outcome.bytes)
                    delete original.code
                    await audioSubmissions.update(original)
                  }
                  catch { original = { ...original, code: 'AUDIO_SAVE_PENDING' }; await audioSubmissions.update(original) }
                } else {
                  original = { ...original, status: outcome.status, ...outcome.code === undefined ? {} : { code: outcome.code } }
                  await audioSubmissions.update(original)
                }
              } finally { audioRunning.delete(running); finishAudio(); audioOperations.delete(audioDone) }
            }
            await assertAudioCurrent()
            json(response, 200, { ok: true, ...audioView(original) }); return
          }
          json(response, 404, { ok: false, code: 'NOT_FOUND' }); return
        }

        if (route === '/api/image/pricing' && method === 'GET') {
          // The local new-api channel is the deployment's own image source; ask
          // it first so the panel stops depending on the platform quote flow.
          if (url.searchParams.get('source') === 'newapi' || resolved.baseUrl === '') {
            const live = await readNewApiModels()
            const model = live.image[0] ?? null
            json(response, 200, {
              ok: live.ok && model !== null,
              source: 'newapi',
              baseUrl: apiBaseUrl,
              model,
              imageModels: live.image,
            })
            return
          }
          const { result, sessionInvalid } = await withToken(token => platformCall(
            resolved.baseUrl, '/v1/media/images/pricing', { method: 'GET', token, timeoutMs: resolved.timeoutMs },
          ))
          if (sessionInvalid) { sessionExpired(response); return }
          reply(response, result)
          return
        }

        if (route === '/api/image/generate' && method === 'POST') {
          const owned = await accountKey()
          if ('reason' in owned) {
            json(response, 200, { ok: false, ...noCredential(owned.reason) })
            return
          }
          const key = owned.key
          const binding = await bindCurrentVideoAccount()
          const body = await readJson(request)
          const owner = body.session_id === undefined && body.account_id === undefined ? undefined
            : creativePanelOwner(ctx, request, body, binding.identity)
          let outcome: Awaited<ReturnType<typeof runImageGeneration>> & { planId?: string; operationId?: string }
          if (owner === undefined) outcome = await runImageGeneration(key, body, undefined,
            undefined, undefined, undefined, undefined, undefined, () => binding.key(), undefined, undefined,
            generationCreation.task(undefined, 'image'))
          else {
            const admission = `${owner.accountId}:${owner.sessionId}`
            if (panelImageAdmissions.has(admission)) {
              outcome = await pendingPanelImage(owner) ?? { ok: false, submissionState: 'unknown', code: 'CREATIVE_SHOT_RUNNING',
                message: '此聊天的图片提交正在处理，请等待并查询原任务，不要再次生成。' }
            } else {
              panelImageAdmissions.add(admission)
              try {
                outcome = await pendingPanelImage(owner) ?? await generateForPanel(owner, 'image', body,
                  async (operation, signal) => runImageGeneration(await binding.key(), body, signal,
                    path => creative.saved(operation, path, 'image'), async () => {
                      await binding.key()
                      await creative.dispatched(operation)
                    }, receipt => creative.receipt(operation, receipt), undefined, undefined, () => binding.key(),
                    undefined, operation.imageRole, generationCreation.task(operation, 'image'), operation.outputNaming, undefined,
                    { operation }))
              } finally { panelImageAdmissions.delete(admission) }
            }
          }
          json(response, 200, {
            ok: outcome.ok,
            source: 'newapi',
            model: outcome.model ?? null,
            mode: outcome.mode ?? null,
            code: outcome.code ?? null,
            message: outcome.message ?? null,
            submission_state: outcome.submissionState ?? null,
            ...outcome.financial_resolution === undefined ? {} : {
              financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
            },
            task_id: outcome.serverTaskId ?? outcome.taskId ?? null,
            request_id: outcome.requestId ?? null,
            plan_id: outcome.planId ?? null,
            operation_id: outcome.operationId ?? null,
            payload: outcome.ok ? { path: outcome.path, paths: outcome.paths, model: outcome.model, ...'planId' in outcome ? { plan_id: outcome.planId } : {} } : null,
          })
          return
        }

        if (route === '/api/image/tasks' && method === 'POST') {
          const body = await readJson(request)
          const operationId = readString(body, 'operationId')
          const prompt = readString(body, 'prompt')
          const aspectRatio = readString(body, 'aspectRatio') ?? '1:1'
          const references = Array.isArray(body.references)
            ? body.references.filter((item): item is string => typeof item === 'string' && item.startsWith('ma_'))
            : []
          if (operationId === null || prompt === null || !/^[A-Za-z0-9._:-]{1,96}$/.test(operationId)) {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: 'operationId 与 prompt 必填' })
            return
          }
          if (new Set(references).size !== references.length || references.length > 6) {
            // The schema allows ten; the current image adapter serves six, and the
            // stricter capability is the one this client advertises.
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: '参考图最多 6 张且不能重复' })
            return
          }
          const session = await liveSession()
          const token = session?.token
          if (session === null || token === undefined) { sessionExpired(response); return }
          // The quote is taken host-side, immediately before submission, and
          // carried verbatim as the contract's `billing` snapshot.
          const quote = await platformCall(resolved.baseUrl, '/v1/media/images/pricing', {
            method: 'GET', token, timeoutMs: resolved.timeoutMs,
          })
          if (quote.status === 401 && quote.code === 'SESSION_INVALID') { await rejectSession(response, session); return }
          const quoteBody = quote.body !== null && typeof quote.body === 'object' ? quote.body as Record<string, unknown> : null
          const pricedModel = readString(quoteBody, 'model_id')
          const billing = quoteBody?.billing
          if (quote.status !== 200 || billing === undefined) {
            json(response, 200, { ok: false, code: quote.code ?? 'IMAGE_PRICING_FAILED', message: quote.message ?? '报价不可用' })
            return
          }
          const created = await platformCall(resolved.baseUrl, '/v1/media/images/tasks', {
            method: 'POST',
            token,
            body: {
              schema: 'yunshu.media.image-operation/v1',
              operation_id: operationId,
              prompt,
              aspect_ratio: aspectRatio,
              references,
              mode: references.length === 0 ? 'generate' : 'edit',
              billing,
            },
            timeoutMs: resolved.timeoutMs,
          })
          if (created.status === 401 && created.code === 'SESSION_INVALID') { await rejectSession(response, session); return }
          const createdBody = created.body !== null && typeof created.body === 'object' ? created.body as Record<string, unknown> : null
          json(response, 200, {
            ok: created.status === 200 || created.status === 202,
            status: created.status,
            code: created.code,
            message: created.message,
            retryAfterSeconds: created.retryAfterSeconds,
            operationId,
            modelId: pricedModel,
            quote: billing,
            task: createdBody,
          })
          return
        }

        if (route.startsWith('/api/image/tasks/') && method === 'GET') {
          const taskId = decodeURIComponent(route.slice('/api/image/tasks/'.length))
          const { result, sessionInvalid } = await withToken(token => platformCall(
            resolved.baseUrl, `/v1/media/images/tasks/${encodeURIComponent(taskId)}`,
            { method: 'GET', token, timeoutMs: resolved.timeoutMs },
          ))
          if (sessionInvalid) { sessionExpired(response); return }
          reply(response, result)
          return
        }

        if (route.startsWith('/api/image/operations/') && method === 'GET') {
          const operationId = decodeURIComponent(route.slice('/api/image/operations/'.length))
          const { result, sessionInvalid } = await withToken(token => platformCall(
            resolved.baseUrl, `/v1/media/images/operations/${encodeURIComponent(operationId)}`,
            { method: 'GET', token, timeoutMs: resolved.timeoutMs },
          ))
          if (sessionInvalid) { sessionExpired(response); return }
          reply(response, result)
          return
        }

        if (route === '/api/video/tasks' && method === 'POST') {
          if (url.searchParams.get('source') === 'newapi-generate') {
            const owned = await accountKey()
            if ('reason' in owned) { json(response, 200, { ok: false, ...noCredential(owned.reason) }); return }
            const key = owned.key
            const body = await readJson(request)
            const prompt = readString(body, 'prompt')
            if (prompt === null || prompt.trim() === '') {
              json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: 'prompt 必填' })
              return
            }
            const capability = await capabilityFor('video', readString(body, 'model'))
            if (!capability.ok) {
              json(response, 200, {
                ok: false,
                code: capability.code,
                message: capability.message,
                models: capability.catalog.map(entry => entry.id),
              })
              return
            }
            const built = await buildVideoRequest(capability.model, body)
            if (!built.ok) {
              json(response, 200, { ok: false, code: built.code, message: built.message })
              return
            }
            const taskBinding = await bindCurrentVideoAccount()
            const generationModelConfigBinding: MediaModelConfigBinding = {
              url: apiUrl(apiBaseUrl, capability.model.route), method: 'POST', model: capability.model.id,
              accountId: taskBinding.identity.accountId,
              ...capability.model.modelConfigVersion === undefined ? {} : { modelConfigVersion: capability.model.modelConfigVersion },
            }
            const binding = body.session_id === undefined && body.account_id === undefined ? undefined : taskBinding
            const owner = binding === undefined ? undefined : creativePanelOwner(ctx, request, body, binding.identity)
            let outcome: MediaOutcome & { planId?: string; operationId?: string }
            if (owner === undefined || binding === undefined) {
              if (capability.model.source === 'plugin:blackrxai-video') throw new CreativeError('CREATIVE_SESSION_INVALID', 400, '请在当前聊天中生成视频，以便保存原任务回执。')
              outcome = await runVideoTask(key, capability.model.route, built.request, undefined,
                undefined, undefined, undefined, () => taskBinding.key(), undefined, undefined, undefined, undefined, undefined,
                generationCreation.task(undefined, 'video'), undefined, generationModelConfigBinding)
            } else {
              const admission = `${owner.accountId}:${owner.sessionId}`
              if (panelVideoAdmissions.has(admission)) outcome = await pendingPanelVideo(owner) ?? { ok: false, submissionState: 'unknown', code: 'CREATIVE_SHOT_RUNNING', message: '此聊天的视频提交正在处理，请查询原任务，不要再次生成。' }
              else {
                panelVideoAdmissions.add(admission)
                try {
                  outcome = await pendingPanelVideo(owner) ?? await generateForPanel(owner, 'video', body,
                    async (operation, signal) => runVideoTask(await binding.key(), capability.model.route, built.request, signal,
                      async () => { await binding.key(); await creative.dispatched(operation) },
                      receipt => creative.videoReceipt(operation, receipt), undefined, () => binding.key(),
                      path => creative.saved(operation, path, 'video'), undefined, undefined, undefined, undefined,
                      generationCreation.task(operation, 'video'), operation.outputNaming, generationModelConfigBinding))
                } finally { panelVideoAdmissions.delete(admission) }
              }
            }
            json(response, 200, {
              ok: outcome.ok,
              source: 'newapi',
              model: capability.model.id,
              code: outcome.code ?? null,
              message: outcome.message ?? null,
              taskId: outcome.taskId ?? null,
              task_id: outcome.taskId ?? null, request_id: outcome.requestId ?? null,
              submission_state: outcome.submissionState ?? null,
              ...outcome.financial_resolution === undefined ? {} : {
                financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
              },
              plan_id: outcome.planId ?? null, operation_id: outcome.operationId ?? null,
              payload: outcome.ok ? { path: outcome.path, taskId: outcome.taskId, ...'planId' in outcome ? { plan_id: outcome.planId } : {} } : null,
            })
            return
          }
          if (url.searchParams.get('source') === 'newapi' || resolved.baseUrl === '') {
            const owned = await accountKey()
            if ('reason' in owned) { json(response, 200, { ok: false, ...noCredential(owned.reason) }); return }
            const key = owned.key
            const body = await readJson(request)
            const prompt = readString(body, 'prompt')
            if (prompt === null) { json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: 'prompt 必填' }); return }
            const capability = await capabilityFor('video', readString(body, 'model'))
            if (!capability.ok) {
              json(response, 200, { ok: false, code: capability.code, message: capability.message })
              return
            }
            const built = await buildVideoRequest(capability.model, body)
            if (!built.ok) {
              json(response, 200, { ok: false, code: built.code, message: built.message })
              return
            }
            if (capability.model.source === 'plugin:blackrxai-video') throw new CreativeError('CREATIVE_SESSION_INVALID', 400, '请通过当前聊天的视频生成入口保存原任务回执。')
            const submission = videoSubmission(built.request)
            const created = await apiFetch(capability.model.route, {
              method: 'POST',
              headers: { authorization: `Bearer ${key}`, accept: 'application/json', ...submission.headers, ...videoClientHeaders(), ...modelConfigVersionHeaders(capability.model.modelConfigVersion) },
              body: submission.body,
              signal: AbortSignal.timeout(Math.max(resolved.timeoutMs, 180_000)),
            })
            const text = await created.text()
            let parsed: unknown = null
            try { parsed = JSON.parse(text) } catch { parsed = text }
            json(response, 200, { ok: created.ok, status: created.status, source: 'newapi', task: parsed })
            return
          }
          const body = await readJson(request)
          const operationId = readString(body, 'operationId')
          const prompt = readString(body, 'prompt')
          const duration = typeof body.durationSeconds === 'number' ? body.durationSeconds : 10
          const aspectRatio = readString(body, 'aspectRatio') ?? '16:9'
          const watermark = body.watermark === true
          const references = Array.isArray(body.references)
            ? body.references.filter((item): item is string => typeof item === 'string' && item.startsWith('ma_'))
            : []
          if (operationId === null || !/^[A-Za-z0-9._:-]{1,96}$/.test(operationId) || prompt === null || prompt.length === 0) {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: 'operationId 与 prompt 必填' })
            return
          }
          if (prompt.length > 7000) {
            // The schema allows 8000, the current adapter 7000; the client stays
            // on the stricter side rather than discovering it at submission.
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: '提示词最长 7000 字符' })
            return
          }
          if (!Number.isInteger(duration) || duration < 4 || duration > 15) {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: '时长须为 4–15 秒的整数' })
            return
          }
          if (aspectRatio !== '16:9' && aspectRatio !== '9:16') {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: '比例只支持 16:9 或 9:16' })
            return
          }
          if (new Set(references).size !== references.length || references.length > 9) {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: '参考图最多 9 张且不能重复' })
            return
          }
          const session = await liveSession()
          if (session?.token === undefined) { sessionExpired(response); return }
          const manifest: VideoManifest = {
            schema: 'yunshu.media.video-confirmation/v1',
            operation_id: operationId,
            prompt,
            options: { duration_seconds: duration, aspect_ratio: aspectRatio, generate_audio: true, watermark },
            assets: references.map((assetId, index) => ({ kind: 'reference_image' as const, asset_id: assetId, order: index })),
            expected_counts: { reference_image: references.length, reference_video: 0, reference_audio: 0 },
            billing: {
              reserve_points: 0,
              points_per_second: 300,
              settlement: 'actual_duration_seconds',
              pricing_version: 'yunshu-video-v3',
              billing_mode: 'charge_on_success',
              estimated_cost_points: duration * 300,
            },
          }
          const fingerprint = createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex')
          const created = await platformCall(resolved.baseUrl, '/v1/media/videos/tasks', {
            method: 'POST',
            token: session.token,
            body: {
              operation_id: operationId,
              manifest,
              confirmation: { user_confirmed: true, precharge_points: 0, fingerprint },
            },
            timeoutMs: resolved.timeoutMs,
          })
          if (created.status === 401 && created.code === 'SESSION_INVALID') {
            await rejectSession(response, session)
            return
          }
          const createdBody = created.body !== null && typeof created.body === 'object' ? created.body as Record<string, unknown> : null
          json(response, 200, {
            ok: created.status === 200 || created.status === 202,
            status: created.status,
            code: created.code,
            message: created.message,
            retryAfterSeconds: created.retryAfterSeconds,
            operationId,
            estimatedCostPoints: duration * 300,
            task: createdBody,
          })
          return
        }

        if (route.startsWith('/api/video/tasks/') && method === 'GET') {
          const taskId = decodeURIComponent(route.slice('/api/video/tasks/'.length))
          const { result, sessionInvalid } = await withToken(token => platformCall(
            resolved.baseUrl, `/v1/media/videos/tasks/${encodeURIComponent(taskId)}`,
            { method: 'GET', token, timeoutMs: resolved.timeoutMs },
          ))
          if (sessionInvalid) { sessionExpired(response); return }
          reply(response, result)
          return
        }

        if (route.startsWith('/api/video/operations/') && method === 'GET') {
          const operationId = decodeURIComponent(route.slice('/api/video/operations/'.length))
          const { result, sessionInvalid } = await withToken(token => platformCall(
            resolved.baseUrl, `/v1/media/videos/operations/${encodeURIComponent(operationId)}`,
            { method: 'GET', token, timeoutMs: resolved.timeoutMs },
          ))
          if (sessionInvalid) { sessionExpired(response); return }
          reply(response, result)
          return
        }

        if (route === '/api/media/save' && method === 'POST') {
          // new-api answers images inline; this branch exists for the platform's
          // relative download paths only.
          const body = await readJson(request)
          const downloadPath = readString(body, 'downloadPath')
          if (downloadPath === null || !downloadPath.startsWith('/')) {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: 'downloadPath 必须是服务端返回的相对路径' })
            return
          }
          const session = await liveSession()
          if (session?.token === undefined) { sessionExpired(response); return }
          const target = new URL(downloadPath, resolved.baseUrl)
          const signal = new AbortController().signal
          const storage = ctx.get('artifactStorage')
          const output = await captureMediaOutput(storage, join(stateDir, 'media'), signal)
          const directory = join(stateDir, storage === undefined ? 'media' : 'downloads')
          const title = readString(body, 'title')
          const prompt = readString(body, 'prompt')
          let saved = await downloadToFile(target, resolved.baseUrl, session.token, directory, resolved.timeoutMs,
            { ...title === null ? {} : { title }, ...prompt === null ? {} : { prompt } })
          if (saved.ok) saved = { ...saved, path: (await output.publish(saved.path, basename(saved.path))).path }
          json(response, 200, saved.ok
            ? { ok: true, path: saved.path, bytes: saved.bytes, mediaType: saved.mediaType }
            : { ok: false, code: saved.code, message: saved.message })
          return
        }

        if (route === '/api/recharge/orders' && method === 'POST') {
          const body = await readJson(request)
          const amount = typeof body.amountCents === 'number' ? body.amountCents : Number.NaN
          const key = readString(body, 'idempotencyKey')
          if (!Number.isInteger(amount) || key === null) {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: 'amountCents 与 idempotencyKey 必填' })
            return
          }
          const { result, sessionInvalid } = await withToken(token => platformCall(resolved.baseUrl, '/api/v1/payments/wechat/native', {
            method: 'POST', token, idempotencyKey: key, body: { amount_cents: amount }, timeoutMs: resolved.timeoutMs,
          }))
          if (sessionInvalid) { sessionExpired(response); return }
          const payload = result.body !== null && typeof result.body === 'object' ? result.body as Record<string, unknown> : null
          const codeUrl = readString(payload, 'code_url')
          let qrCodeDataUrl: string | null = null
          if (result.status === 201 && codeUrl !== null) {
            try {
              qrCodeDataUrl = await QRCode.toDataURL(codeUrl, { margin: 1, width: 320 })
            } catch {
              qrCodeDataUrl = null
            }
          }
          json(response, 200, {
            ok: result.status === 201,
            status: result.status,
            code: result.code,
            message: result.message,
            retryAfterSeconds: result.retryAfterSeconds,
            order: result.status === 201 && payload !== null ? { ...payload, qrCodeDataUrl } : null,
          })
          return
        }

        if (route.startsWith('/api/recharge/orders/') && method === 'GET') {
          const orderNo = decodeURIComponent(route.slice('/api/recharge/orders/'.length))
          if (!/^[A-Z0-9][A-Z0-9_-]{5,31}$/.test(orderNo)) {
            json(response, 200, { ok: false, code: 'INVALID_REQUEST', message: 'merchantOrderNo 格式非法' })
            return
          }
          const { result, sessionInvalid } = await withToken(token => platformCall(
            resolved.baseUrl,
            `/api/v1/payments/recharge-orders/${encodeURIComponent(orderNo)}`,
            { method: 'GET', token, timeoutMs: resolved.timeoutMs },
          ))
          if (sessionInvalid) { sessionExpired(response); return }
          reply(response, result)
          return
        }

        json(response, 404, { ok: false, code: 'NOT_FOUND', message: 'unknown credits route' })
      } catch (error) {
        if (route === '/api/session' && method === 'GET' && error instanceof SessionInvalidationUnavailableError) {
          const failure: SessionFailure = { reason: 'storage', stage: 'account-read' }
          json(response, 200, { ok: false, ...readFailureFields('ACCOUNT', failure), signedIn: true, liveness: 'unknown',
            message: '无法保存登录状态变更，请检查本地存储后重试；暂未确认退出登录。',
            payload: { signedIn: true, liveness: 'unknown', account: error.session.account,
              expiresAt: error.session.expiresAt, failure } }); return
        }
        if (error instanceof SessionStorageUnavailableError) {
          const failure: SessionFailure = { reason: 'storage', stage: 'account-read' }
          let prefix: 'BALANCE' | 'ACCOUNT' | 'USAGE' | 'CHAT_USAGE' = 'ACCOUNT'
          if (route === '/api/summary') prefix = 'BALANCE'
          else if (route === '/api/usage') prefix = 'USAGE'
          else if (route === '/api/chat-usage') prefix = 'CHAT_USAGE'
          json(response, 200, { ok: false, ...readFailureFields(prefix, failure), liveness: 'unknown',
            message: '本地登录状态暂时无法读取，请检查本地存储后重试；暂未确认退出登录。',
            ...route === '/api/summary' ? { balance: null, payload: null } : {} }); return
        }
        if (route === '/api/session/challenge' || route === '/api/session/verify'
          || route === '/api/session/verify-security' || route === '/api/session/phone-recovery') {
          json(response, 200, phoneFailure(null, {}, route === '/api/session/challenge' ? 'challenge' : 'login')); return
        }
        if (error instanceof CreativeError) {
          json(response, error.status, { ok: false, code: error.code, message: error.message }); return
        }
        if (route.startsWith('/api/audio/')) {
          const storage = error instanceof VideoProjectError && error.code.startsWith('ARTIFACT_')
            || error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            && ['EISDIR', 'ENOSPC', 'EIO', 'EACCES', 'EPERM', 'EROFS'].includes(error.code)
          const permission = error instanceof VideoProjectError
            && ['VIDEO_ACCOUNT_REQUIRED', 'VIDEO_ACCOUNT_CHANGED', 'AUTH_REQUIRED'].includes(error.code)
          json(response, 200, { ok: false, code: storage ? 'AUDIO_LOCAL_STORAGE' : permission ? 'AUDIO_PERMISSION'
            : error instanceof SyntaxError ? 'AUDIO_INVALID_REQUEST' : 'AUDIO_UNAVAILABLE',
          message: storage ? '本地音频记录或产物暂时无法保存，请检查磁盘空间和目录权限；保留原提交编号，无需重新生成。'
            : '音频操作暂未完成，请保留原提交编号并查询原任务；不要重复生成。' }); return
        }
        json(response, 200, {
          ok: false,
          code: error instanceof Error && error.message === 'ACCOUNT_UNAVAILABLE' ? 'ACCOUNT_UNAVAILABLE' : 'TRANSPORT',
          message: error instanceof Error && error.message === 'ACCOUNT_UNAVAILABLE' ? '账户凭据暂时无法续期，请重试或重新登录。'
            : error instanceof Error ? error.message : String(error),
        })
      }
    },
  }), 'credits-index: routes')

  ctx.effect(() => {
    const timer = setInterval(() => { void refreshProductModels().catch(reportModelRefreshFailure) }, 60_000)
    void refreshProductModels().catch(reportModelRefreshFailure)
    return async () => {
      modelCatalogClosed = true
      clearInterval(timer)
      const pending = modelCatalogFlight
      pending?.controller.abort(new Error('model catalog owner disposed'))
      await Promise.allSettled([...modelCatalogOperations])
    }
  }, 'credits-index: model sync')

  /** The signed-in token, or null with a message the model can relay. */
  const requireToken = async (): Promise<{ token: string } | { error: string }> => {
    const session = await liveSession()
    if (session?.token === undefined) {
      return { error: '未登录：请让用户在「额度」面板用手机号登录后再生成。' }
    }
    return { token: session.token }
  }

  /** The new-api relay key, or a message the model can relay. */
  const requireRelayKey = async (): Promise<{ key: string } | { error: string }> => {
    const owned = await accountKey()
    if ('reason' in owned) return { error: noCredential(owned.reason).message }
    return { key: owned.key }
  }

  /** Keep reference preparation and subsequent billing bound to the initiating login. */
  const bindCurrentVideoAccount = () => bindVideoAccount(async () => {
    const current = await liveSession()
    if (current?.token === undefined) return undefined
    const owned = await accountKey(current)
    return 'reason' in owned ? undefined : { accountId: current.account.id, token: current.token, key: owned.key }
  })

  /** Resolve both chat entry points against the same catalog and real human selection. */
  const selectChatVideoModel = async (
    input: VideoProjectInput, exec: ToolRunContext, identity: VideoProjectIdentity, assertCurrent: () => Promise<void>,
    defaultedModel = false,
  ): Promise<{ input: VideoProjectInput; beforeSubmit: (signal: AbortSignal) => Promise<void> }> => {
    if (videoModelChoiceCancelled(exec)) throw new CreativeError('USER_CANCELLED', 409,
      '你已取消本次视频生成，未提交新的模型请求；需要生成时请明确发送新的生成要求。')
    const intent = videoGenerationIntentOf(exec)
    if (intent === undefined) throw new CreativeError('CREATIVE_VIDEO_INTENT_UNAVAILABLE', 409,
      '无法确认本次新增视频的请求，尚未提交生成；请明确提出需要生成的视频及数量。')
    const selectedSession = await liveSession()
    if (selectedSession?.token === undefined) throw new CreativeError('AUTH_REQUIRED', 401, '请先登录再选择视频模型。')
    const catalog = await readAuthorizedMediaCatalog(selectedSession, exec.signal)
    if (!catalog.ok) throw new CreativeError('VIDEO_MODELS_UNAVAILABLE', 409, '当前无法读取视频型号，尚未提交生成。')
    const baselinePlan = { requiresReplan: false }
    const candidate = (model: string, resolution: string | undefined, allowReplan = false): VideoModelCandidate => {
      const capability = catalog.models.find(value => value.kind === 'video' && value.id === model)
      if (capability === undefined) throw new CreativeError('VIDEO_MODEL_UNAVAILABLE', 409,
        '所选视频型号当前不可用，尚未提交生成；请查看当前可用型号。')
      if (capability.execution === 'media-v2') throw new CreativeError('NATIVE_MEDIA_REQUIRED', 409,
        '所选型号使用原生媒体工具，请读取 list_media_models_v2 的同一型号，不要沿用旧版片段参数；尚未提交生成。')
      const params = capability.params as VideoParams
      const implicitConfigured = defaultedModel && model === targetModel && model !== DEFAULT_CHAT_VIDEO_MODEL
      if (!implicitConfigured) resolution ??= capability.source === 'plugin:blackrxai-video' || params.specifications !== undefined
        ? params.resolutions[0] : undefined
      let ratio = input.ratio ?? (implicitConfigured || params.specifications === undefined ? undefined : params.ratios[0])
      let size = model === targetModel ? input.size : undefined
      let quality = model === targetModel ? input.quality : undefined
      let mode = model === targetModel ? input.mode : undefined
      const canonical = canonicalMediaRequestParameters(capability, { resolution, ratio, size, quality, mode })
      resolution = typeof canonical.resolution === 'string' ? canonical.resolution : resolution
      ratio = typeof canonical.ratio === 'string' ? canonical.ratio : ratio
      size = typeof canonical.size === 'string' ? canonical.size : size
      quality = typeof canonical.quality === 'string' ? canonical.quality : quality
      mode = typeof canonical.mode === 'string' ? canonical.mode : mode
      if (resolution !== undefined && !params.resolutions.includes(resolution)) {
        throw new CreativeError('RESOLUTION_NOT_SUPPORTED', 409,
          '所选型号不支持请求的分辨率，尚未提交生成；请按当前型号规格重新选择。')
      }
      const menu = videoSpecificationDurations(params, { ...resolution === undefined ? {} : { resolution },
        ...ratio === undefined ? {} : { ratio }, ...size === undefined ? {} : { size },
        ...quality === undefined ? {} : { quality },
        ...mode === undefined ? {} : { mode } })
      let durations = input.shotDurations
        ?? planVideoDurations(input.totalDurationSeconds, menu, resolved.videoProjectMaxSegments)
      if (allowReplan && (durations.some(duration => !menu.includes(duration))
        || input.shotPrompts !== undefined && input.shotPrompts.length !== durations.length)) {
        durations = planVideoDurations(input.totalDurationSeconds, menu, resolved.videoProjectMaxSegments)
        baselinePlan.requiresReplan = true
      }
      if (durations.length === 0 || durations.some(duration => !menu.includes(duration))
        || durations.reduce((sum, duration) => sum + duration, 0) < input.totalDurationSeconds) {
        throw new CreativeError('DURATION_NOT_SUPPORTED', 409,
          '所选型号与本次分镜时长不兼容，尚未提交生成；请保留用户时长并重新规划。')
      }
      return { model, ...resolution === undefined ? {} : { resolution },
        ...ratio === undefined ? {} : { ratio }, ...size === undefined ? {} : { size },
        ...quality === undefined ? {} : { quality },
        ...mode === undefined ? {} : { mode }, durations: [...durations],
        ...capability.modelConfigVersion === undefined ? {} : { modelConfigVersion: capability.modelConfigVersion } }
    }
    const targetModel = canonicalMediaModelId('video', intent.requestedModel ?? input.model
      ?? requireMediaDefault(await readMediaDefault('video', exec.signal)) ?? DEFAULT_CHAT_VIDEO_MODEL)
    const target = candidate(targetModel, chatVideoResolution(input.resolution, targetModel, intent.requestedResolution))
    let baseline: VideoModelCandidate | undefined = target
    const baselineUnsupported = (error: unknown): boolean => error instanceof VideoQuoteUnsupportedError
      || (error instanceof CreativeError || error instanceof VideoProjectError)
      && ['VIDEO_MODEL_UNAVAILABLE', 'RESOLUTION_NOT_SUPPORTED', 'DURATION_NOT_SUPPORTED', 'AUDIO_NOT_SUPPORTED',
        'REFERENCES_NOT_SUPPORTED', 'MIX_NOT_SUPPORTED', 'RATIO_NOT_SUPPORTED', 'PARAMETER_NOT_SUPPORTED',
        'TOO_MANY_SEGMENTS', 'DURATION_MENU_UNAVAILABLE', 'DURATION_PLAN_FAILED'].includes(error.code)
    if (targetModel !== DEFAULT_CHAT_VIDEO_MODEL) {
      try { baseline = candidate(DEFAULT_CHAT_VIDEO_MODEL, chatVideoResolution(undefined, DEFAULT_CHAT_VIDEO_MODEL), true) }
      catch (error) { if (baselineUnsupported(error)) baseline = undefined; else throw error }
    }
    const quoteSegments = new Map<string, Promise<readonly VideoQuoteSegment[]>>()
    const references = new Map<string, string>()
    const prepareQuoteSegments = (value: VideoModelCandidate): Promise<readonly VideoQuoteSegment[]> => {
      const key = JSON.stringify(value)
      const existing = quoteSegments.get(key)
      if (existing !== undefined) return existing
      const preparing = (async () => {
        const capability = catalog.models.find(model => model.id === value.model && model.kind === 'video')
        if (capability === undefined) throw new CreativeError('VIDEO_MODEL_UNAVAILABLE', 409, '所选视频型号当前不可用，尚未提交生成。')
        const normalize = async (values: readonly string[] | undefined, kind: 'image' | 'video' | 'audio'): Promise<string[]> => {
          const result: string[] = []
          for (const source of values ?? []) result.push(await normalizeVideoReference(source, kind,
            exec.agent?.session.header.cwd, references, exec.signal, identity.accountId))
          return result
        }
        const segments: VideoQuoteSegment[] = []
        for (const [index, durationSeconds] of value.durations.entries()) {
          const shot = videoShotInput(input, index)
          const built = await buildVideoRequest(capability, {
            prompt: input.shotPrompts?.[index] ?? input.prompt, durationSeconds,
            ...value.resolution === undefined ? {} : { resolution: value.resolution },
            ...value.ratio === undefined ? {} : { ratio: value.ratio },
            ...value.size === undefined ? {} : { size: value.size },
            ...value.quality === undefined ? {} : { quality: value.quality },
            ...value.mode === undefined ? {} : { mode: value.mode }, ...input.audio === undefined ? {} : { audio: input.audio },
            ...input.seed === undefined ? {} : { seed: input.seed },
            ...input.watermark === undefined ? {} : { watermark: input.watermark },
            frameImages: await normalize(input.frameImages, 'image'),
            referenceImages: await normalize(shot.referenceImages, 'image'),
            referenceVideos: await normalize(shot.referenceVideos, 'video'), referenceAudios: await normalize(shot.referenceAudios, 'audio'),
          })
          if (!built.ok) throw new CreativeError(built.code, 409, built.message)
          segments.push(videoModelQuoteSegment(built.request, index))
        }
        return segments
      })()
      quoteSegments.set(key, preparing)
      return preparing
    }
    if (baseline !== undefined && targetModel !== DEFAULT_CHAT_VIDEO_MODEL) {
      try { await prepareQuoteSegments(baseline) }
      catch (error) { if (baselineUnsupported(error)) baseline = undefined; else throw error }
    }
    const questions = ctx.get('userQuestions')
    let approval: { assertCurrent(signal: AbortSignal): Promise<void> } | undefined
    const selected = await chooseChatVideoModel({ target, baseline, accountId: identity.accountId,
      workCount: 1, signal: exec.signal, assertCurrent,
      baselineRequiresReplan: baselinePlan.requiresReplan, onApproved: (value) => { approval = value },
      quote: async (value, workCount, signal) => {
        const segments = await prepareQuoteSegments(value)
        return readVideoModelQuote({ candidate: value, accountId: identity.accountId, signal,
          binding: { url: apiUrl(apiBaseUrl, '/v1/video/quote'), method: 'POST', model: value.model, accountId: identity.accountId,
            ...value.modelConfigVersion === undefined ? {} : { modelConfigVersion: value.modelConfigVersion } },
          request: { model: value.model, works_count: workCount, segments },
          transport: async (request, requestSignal, modelConfigVersion) => {
            await assertCurrent()
            const current = await bindCurrentVideoAccount()
            if (current.identity.accountId !== identity.accountId || current.identity.sessionFingerprint !== identity.sessionFingerprint) {
              throw new CreativeError('VIDEO_ACCOUNT_CHANGED', 409, '登录状态已变化，尚未提交新的生成；请在原账户核对已有任务。')
            }
            const key = await current.key()
            return apiFetch('/v1/video/quote', { method: 'POST', headers: {
              authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json',
              ...modelConfigVersionHeaders(modelConfigVersion),
            }, body: JSON.stringify(request), signal: AbortSignal.any([requestSignal, AbortSignal.timeout(resolved.timeoutMs)]) })
          },
        })
      },
      ...questions === undefined ? {} : { ask: async (items, signal) => questions.ask({
        questions: items, ...exec.agent === undefined ? {} : { agent: exec.agent }, signal,
      }) },
    })
    if (selected === baseline && baselinePlan.requiresReplan) throw new CreativeError('CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE', 409,
      '已选择 H3，但原分镜时长与 H3 不兼容，本次未提交生成；请明确按 H3 重新规划，保留原定成片时长。')
    await assertCurrent()
    const selectedInput = { ...input }
    delete selectedInput.quality
    delete selectedInput.mode
    delete selectedInput.resolution
    delete selectedInput.ratio
    delete selectedInput.size
    const selectedCapability = catalog.models.find(model => model.id === selected.model && model.kind === 'video')
    const specifications = (selectedCapability?.params as VideoParams | undefined)?.specifications
    const fixed = { ...selected }
    if (specifications !== undefined) {
      const prepared = await prepareQuoteSegments(selected)
      for (const field of ['quality', 'mode', 'resolution', 'ratio', 'size'] as const) {
        if (!specifications.some(specification => specification[field] !== undefined)) continue
        const values = new Set(prepared.map(segment => segment.parameters[field]))
        const [value] = values
        if (values.size !== 1 || typeof value !== 'string') throw new CreativeError('SPECIFICATION_REQUIRED', 409,
          '本次分镜需要统一的完整规格，请明确分辨率、比例和质量档位；尚未提交生成。')
        fixed[field] = value
      }
    }
    return { input: { ...selectedInput, model: selected.model,
      modelConfigSnapshot: { model: selected.model,
        ...selected.modelConfigVersion === undefined ? {} : { modelConfigVersion: selected.modelConfigVersion } },
      ...fixed.quality === undefined ? {} : { quality: fixed.quality },
      ...fixed.mode === undefined ? {} : { mode: fixed.mode },
      ...fixed.ratio === undefined ? {} : { ratio: fixed.ratio },
      ...fixed.size === undefined ? {} : { size: fixed.size },
      ...fixed.resolution === undefined ? {} : { resolution: fixed.resolution } }, async beforeSubmit(signal) {
      signal.throwIfAborted()
      if (videoModelChoiceCancelled(exec)) throw new CreativeError('USER_CANCELLED', 409,
        '你已取消本次视频生成，未提交新的模型请求；需要生成时请明确发送新的生成要求。')
      await assertCurrent()
      await approval?.assertCurrent(signal)
      if (videoModelChoiceCancelled(exec)) throw new CreativeError('USER_CANCELLED', 409,
        '你已取消本次视频生成，未提交新的模型请求；需要生成时请明确发送新的生成要求。')
    } }
  }

  // Keep registration visible in custom deployments; missing local capabilities fail before generation.
  {
    const videoContext = ctx
    const projectState = join(stateDir, 'video-projects')
    projectOptions = {
      automaticVideo: (exec, args) => nativeMediaRuntime.automaticVideo(exec, args),
      creative,
      videoWorks,
      accountScope: videoBalanceScope,
      activity: (event) => { generationCreation.project(event) },
      defaultModel: async signal => requireMediaDefault(await readMediaDefault('video', signal)) ?? DEFAULT_CHAT_VIDEO_MODEL,
      requestSelection: async (args, exec) => resolveChatMediaSelection(exec, 'video', args, { videoProject: true }),
      chatModelChoice: async (input, exec, provider, defaultedModel) => {
        return selectChatVideoModel(input, exec, provider.identity, () => provider.assertCurrent(), defaultedModel)
      },
      failed: (manifest, code) => { clientErrors.submit('generate_video_project', { model: manifest.model },
        { status: 'failed', code }, {}, manifest.identity.accountId) },
      creativeImageReference,
      stateDirectory: projectState,
      referenceInspectionDeniedRoots: [stateDir, process.env.DSH_HOME ?? join(homedir(), '.dsh')],
      outputDirectory: resolved.videoProjectOutputDirectory,
      get publication() { return videoContext.get('artifactStorage') },
      maxTotalSeconds: resolved.videoProjectMaxSeconds,
      maxSegments: resolved.videoProjectMaxSegments,
      ...resolved.videoProjectConcurrency === undefined ? {} : { maxConcurrentSegments: resolved.videoProjectConcurrency },
      pollIntervalMs: resolved.videoProjectPollIntervalMs,
      taskTimeoutMs: resolved.videoProjectTaskTimeoutMs,
      queryRetryLimit: resolved.videoQueryRetryLimit,
      editor: (workspaceRoot, session, ownedMediaRoots) => {
        for (const name of ['jobs', 'fs', 'subprocess', 'sandboxPolicy', 'sandbox'] as const) {
          if (videoContext.get(name) === undefined) throw new VideoProjectError('VIDEO_EDIT_SERVICE_UNAVAILABLE', '当前工作区的视频处理服务未准备好，请联系管理员')
        }
        return createVideoEditor(videoContext, {
          workspaceRoot, session, fps: resolved.videoEditFps, timeoutMs: resolved.videoEditTimeoutMs,
          singlePassMaxInputs: resolved.videoEditSinglePassMaxInputs,
          ...(resolved.videoRuntimeRoot === '' ? {} : { runtimeRoot: resolved.videoRuntimeRoot }),
          ...(ownedMediaRoots === undefined ? {} : { ownedMediaRoots }),
        })
      },
      acquireProvider: async (workspaceRoot, _session) => {
        const fileSystem = videoContext.get('fs')
        if (fileSystem === undefined) throw new VideoProjectError('VIDEO_EDIT_SERVICE_UNAVAILABLE', '当前工作区的文件服务未准备好，请联系管理员')
        const binding = await bindCurrentVideoAccount()
        const relay = createVideoProjectRelay({
          origin: apiBaseUrl, timeoutMs: resolved.timeoutMs, submitTimeoutMs: Math.max(resolved.timeoutMs, 180_000),
          downloadTimeoutMs: Math.max(resolved.timeoutMs, 300_000),
          maxDownloadBytes: resolved.videoProjectDownloadMaxBytes, cacheRoot: projectState, key: () => binding.key(),
          clientSource: videoClientSource(), accountId: binding.identity.accountId,
        })
        const models = new Map<string, ModelCapability>()
        /** Resolve the saved model again when resuming a project with a fresh provider. */
        const requestRoute = async (request: VideoProjectRequest): Promise<string> => {
          if (typeof request.model !== 'string') throw new VideoProjectError('VIDEO_REQUEST_INVALID', '视频请求缺少原始模型，已停止操作')
          const cached = models.get(request.model)
          if (cached?.execution === 'media-v2') throw new VideoProjectError('NATIVE_MEDIA_REQUIRED',
            '该型号的新作品必须使用原生媒体参数；请保留原任务编号查询，不会转换或重新提交。')
          if (cached !== undefined) return cached.route
          const capability = await capabilityFor('video', request.model)
          if (!capability.ok) throw new VideoProjectError(capability.code, capability.message)
          models.set(request.model, capability.model)
          return capability.model.route
        }
        const dispatch = createVideoProjectDispatch({ relay,
          queue: { origin: apiBaseUrl, timeoutMs: resolved.timeoutMs, key: () => binding.key(),
            clientSource: videoClientSource(), accountId: binding.identity.accountId },
          queryRoute: async (model, signal) => {
            await binding.key()
            const session = await liveSession()
            if (session?.token === undefined) throw new VideoProjectError('AUTH_REQUIRED', '请在原账号查询任务。')
            const { catalog, visible } = await readConsistentMediaCatalogPair(session, signal)
            signal.throwIfAborted()
            await binding.key()
            const original = catalog.models.find(value => value.kind === 'video' && value.id === model)
            if (!catalog.ok || !visible.ok || !visible.video.includes(model) || original === undefined) throw new VideoProjectError('VIDEO_MODEL_UNAVAILABLE',
              '暂时无法读取原任务的兼容查询路径，请保留原任务编号；不会重新生成。')
            return original.route
          },
          route: requestRoute })
        const references = new Map<string, string>()
        let preparedBytes = 0
        /** Materialize only serializable provider fields, preserving exact reference bytes without credentials. */
        const requestValue = (value: unknown): VideoRequestValue => {
          if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
          if (typeof value === 'number' && Number.isFinite(value)) return value
          if (Array.isArray(value)) return value.map(requestValue)
          if (typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, requestValue(item)]))
          throw new VideoProjectError('VIDEO_REQUEST_INVALID', '视频请求包含无法保存的参数，尚未提交生成')
        }
        return {
          identity: binding.identity,
          get submissionMode() { return dispatch.submissionMode },
          get pollIntervalMs() { return dispatch.pollIntervalMs },
          prepareSubmissions: dispatch.prepareSubmissions,
          assertCurrent: async () => { await binding.key() },
          parallelism: async (id, signal) => {
            signal.throwIfAborted()
            await binding.key()
            signal.throwIfAborted()
            const [ids, catalog] = await Promise.all([relay.modelIds(signal), readMediaCatalog(signal)])
            signal.throwIfAborted()
            await binding.key()
            if (!catalog.ok) return DEFAULT_VIDEO_PROJECT_PARALLELISM
            if (!ids.includes(id) || !catalog.models.some(model => model.id === id && model.kind === 'video')) {
              throw new VideoProjectError('VIDEO_MODEL_UNAVAILABLE', '当前登录账户没有可用的所选视频模型，请检查后台模型配置')
            }
            return catalog.projectParallelism?.get(id) ?? DEFAULT_VIDEO_PROJECT_PARALLELISM
          },
          model: async (id, signal, resolution, quality, mode, ratio, size, expectedSnapshot) => {
            await binding.key()
            const session = await liveSession()
            if (session?.token === undefined) throw new VideoProjectError('AUTH_REQUIRED', '请先登录产品账号。')
            const catalog = await readAuthorizedMediaCatalog(session, signal)
            signal.throwIfAborted()
            await binding.key()
            if (!catalog.ok) throw new VideoProjectError('VIDEO_MODELS_UNAVAILABLE', '无法读取视频模型参数，请稍后重试')
            const selected = pickModel(catalog.models, 'video', id ?? null)
            if (selected === null) throw new VideoProjectError('VIDEO_MODEL_UNAVAILABLE', '当前登录账户没有可用的所选视频模型，请检查后台模型配置')
            if (expectedSnapshot !== undefined && (expectedSnapshot.model !== selected.id
              || expectedSnapshot.modelConfigVersion !== selected.modelConfigVersion)) {
              throw new VideoProjectError('MODEL_CONFIG_CHANGED', '模型配置已更新，请刷新目录后明确重新发起；尚未提交生成。')
            }
            models.set(selected.id, selected)
            const params = selected.params as VideoParams
            return { id: selected.id,
              ...selected.modelConfigVersion === undefined ? {} : { modelConfigVersion: selected.modelConfigVersion },
              durations: videoSpecificationDurations(params, {
                ...resolution === undefined ? {} : { resolution }, ...quality === undefined ? {} : { quality },
                ...mode === undefined ? {} : { mode }, ...ratio === undefined ? {} : { ratio }, ...size === undefined ? {} : { size } }),
              ...params.defaultDuration === undefined ? {} : { defaultDuration: params.defaultDuration } }
          },
          build: async (input, model, prompt, durationSeconds, signal): Promise<VideoProjectRequest> => {
            await binding.key()
            const capability = models.get(model)
            if (capability === undefined) throw new VideoProjectError('VIDEO_MODEL_UNAVAILABLE', '请先确认当前账户的视频模型参数')
            const normalize = async (values: readonly string[] | undefined, kind: 'image' | 'video' | 'audio'): Promise<string[]> => {
              const result: string[] = []
              for (const value of values ?? []) result.push(await normalizeVideoReference(value, kind,
                workspaceRoot, references, signal, binding.identity.accountId))
              return result
            }
            const built = await buildVideoRequest(capability, {
              prompt, durationSeconds,
              ...input.resolution === undefined ? {} : { resolution: input.resolution },
              ...input.ratio === undefined ? {} : { ratio: input.ratio },
              ...input.size === undefined ? {} : { size: input.size },
              ...input.quality === undefined ? {} : { quality: input.quality },
              ...input.mode === undefined ? {} : { mode: input.mode },
              ...input.audio === undefined ? {} : { audio: input.audio },
              ...input.seed === undefined ? {} : { seed: input.seed },
              ...input.watermark === undefined ? {} : { watermark: input.watermark },
              frameImages: await normalize(input.frameImages, 'image'), referenceImages: await normalize(input.referenceImages, 'image'),
              referenceVideos: await normalize(input.referenceVideos, 'video'),
              referenceAudios: await normalize(input.referenceAudios, 'audio'),
            })
            signal.throwIfAborted()
            if (!built.ok) throw new VideoProjectError(built.code, built.message)
            const value = requestValue(built.request)
            if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new VideoProjectError('VIDEO_REQUEST_INVALID', '视频请求无法保存，尚未提交生成')
            // An empty local carrier contains no reference material; nonempty snapshots retain the legacy multipart transport.
            if (Array.isArray(value._blackrxReferences) && value._blackrxReferences.length === 0) delete value._blackrxReferences
            preparedBytes += Buffer.byteLength(JSON.stringify(value))
            if (preparedBytes > 67_108_864) throw new VideoProjectError('VIDEO_PROJECT_INPUT_LIMIT', '项目素材过大，请减少参考素材或分镜数量后重试；尚未提交生成')
            return value
          },
          submit: dispatch.submit,
          check: dispatch.check,
          cancel: dispatch.cancel,
          download: dispatch.download,
        }
      },
    }
    registerVideoProjectTools(videoContext, projectOptions)
  }

  ctx.tools.register(defineTool({
    name: 'list_image_models',
    description: 'Read the signed-in account’s available image models and current Host-validated generation controls without submitting images or charging for generation. Read when an exact image model, size, aspect ratio, resolution, count or reference-image limit is needed. Use exact ids and the size strings as returned, including aspect-ratio strings; resolution is a separate field. generation_modes identifies executable text-to-image and image-to-image inputs. For image-to-image, use edit_specifications when present and supply real reference_images; an edits-only model cannot generate without references. Empty menus and omitted fields offer no optional choice. Unverified model limits are conservative local limits, not confirmed upstream capabilities. Only pass controls declared by generate_image; this catalog also describes controls available to AI Creation. Read default_model_id, default_source and selected_parameters before choosing a model or static controls. A default_error_code with an available model means complete its selection from that same model’s declared specifications; it does not authorize a different model. Before asking about an image model or static parameters, read this listing. Saved selected_parameters already answer those choices; a single supported value needs no question. Offer only unresolved choices from the selected model’s compatible complete specifications, never a generic ratio menu. Listing does not reserve capacity, estimate prices or authorize a generation.' + NATIVE_MEDIA_GUIDANCE,
    parameters: {},
    isConcurrencySafe: () => true,
    output: { schema: { type: 'object', properties: {
      native_media_catalog: { type: 'string' },
      status: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' },
      default_model_id: { type: 'string' }, default_configured: { type: 'boolean' },
      default_available: { type: 'boolean' }, default_error_code: { type: 'string' }, default_error_message: { type: 'string' },
      default_source: { type: 'string' }, selected_parameters: { type: 'object', additionalProperties: true },
      models: { type: 'array', items: { type: 'object', properties: {
        id: { type: 'string' }, display_name: { type: 'string' }, parameters_verified: { type: 'boolean' },
        execution: { type: 'string' }, read_details: { type: 'object', additionalProperties: true },
        native_intents: { type: 'array', items: { type: 'string' } },
        sizes: { type: 'array', items: { type: 'string' } },
        resolutions: { type: 'array', items: { type: 'string' } },
        max_count: { type: 'number' }, max_reference_images: { type: 'number' },
        generation_modes: { type: 'array', items: { type: 'string' } },
        max_reference_bytes: { type: 'number' },
        edit_specifications: { type: 'array', items: { type: 'object', properties: {
          size: { type: 'string' }, resolution: { type: 'string' }, quality: { type: 'string' },
        }, additionalProperties: false } },
        qualities: { type: 'array', items: { type: 'string' } },
        backgrounds: { type: 'array', items: { type: 'string' } },
        formats: { type: 'array', items: { type: 'string' } },
        moderations: { type: 'array', items: { type: 'string' } }, seed: { type: 'boolean' },
        specifications: { type: 'array', items: { type: 'object', properties: {
          size: { type: 'string' }, resolution: { type: 'string' }, quality: { type: 'string' },
        }, additionalProperties: false } },
      }, additionalProperties: false } },
    }, additionalProperties: false }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: () => ({ card: 'generic', title: '读取图片模型与参数', kind: 'read' }),
    async execute(_args, exec) {
      try {
        const binding = await bindCurrentVideoAccount()
        const session = await liveSession()
        const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(resolved.timeoutMs)])
        const { catalog, visible } = await readConsistentMediaCatalogPair(session ?? undefined, signal)
        await binding.key()
        exec.signal.throwIfAborted()
        if (!catalog.ok || !visible.ok) {
          const code = !visible.ok
            ? visible.httpStatus === undefined ? visible.code : `HTTP_${visible.httpStatus}`
            : catalog.code
          if (code === 'HTTP_401' || code === 'SESSION_REQUIRED' || code === 'RELAY_MISSING') {
            return { status: 'failed', code: 'IMAGE_MODELS_AUTH_REQUIRED', message: '登录或中转授权已失效，请确认登录后重试；尚未提交生成。' }
          }
          if (code === 'HTTP_403') return { status: 'failed', code: 'IMAGE_MODELS_FORBIDDEN', message: '当前账号无权读取图片模型，请核对账号权限；尚未提交生成。' }
          if (code === 'HTTP_429') return { status: 'failed', code: 'IMAGE_MODELS_RATE_LIMITED', message: '图片模型目录读取受到限流，请稍后重试；尚未提交生成。' }
          if (code === 'HTTP_408' || code === 'HTTP_504') return { status: 'failed', code: 'IMAGE_MODELS_TIMEOUT', message: '读取图片模型目录超时，请稍后重试；尚未提交生成。' }
          if (code !== undefined && /^HTTP_5\d\d$/u.test(code)) return { status: 'failed', code: 'IMAGE_MODELS_SERVICE_UNAVAILABLE', message: '图片模型目录服务暂不可用，请稍后重试；尚未提交生成。' }
          if (code === 'TRANSPORT') return { status: 'failed', code: 'IMAGE_MODELS_TRANSPORT', message: '连接中断或读取超时，暂未取得完整图片模型目录；请稍后重试，尚未提交生成。' }
          return { status: 'failed', code: 'IMAGE_MODELS_UNAVAILABLE', message: '图片模型目录暂不可用，请稍后重试；尚未提交生成。' }
        }
        const allowed = new Set(visible.image)
        const candidates = catalog.models.filter(model => model.kind === 'image' && (allowed.has(model.id) || model.execution === 'media-v2'))
        const effective = (session?.token === undefined ? candidates
          : await nativePreferenceModels(session, candidates, signal, undefined, allowed)).filter(model => model.kind === 'image')
        const models = effective.map((model) => {
          if (model.execution === 'media-v2' && model.native !== undefined) return {
            id: model.id, display_name: model.displayName, parameters_verified: true, execution: model.execution,
            native_intents: model.native.intents.map(intent => intent.id),
            read_details: { tool: 'list_media_models_v2', model: model.id } }
          const params = model.params as ImageParams
          const generationModes = imageGenerationModes(model)
          const editing = generationModes.includes('image-to-image')
          const editSpecifications = params.editSpecifications === undefined ? undefined : imageSpecifications(params, true)
          return { id: model.id, display_name: model.displayName, parameters_verified: model.verified,
            ...model.execution === undefined ? {} : { execution: model.execution,
              read_details: { tool: 'list_media_models_v2', model: model.id } },
            sizes: model.verified || model.notes.includes('sizes') || model.notes.includes('specifications') ? [...params.sizes] : [],
            ...params.resolutions === undefined ? {} : { resolutions: [...params.resolutions] },
            max_count: params.maxCount, max_reference_images: editing ? params.maxEdits : 0,
            generation_modes: [...generationModes],
            ...!editing || params.referenceMaxBytes === undefined ? {} : { max_reference_bytes: params.referenceMaxBytes },
            ...model.execution === 'media-v2' || !editing || editSpecifications === undefined ? {}
              : { edit_specifications: editSpecifications.map(value => ({ ...value })) },
            qualities: model.verified || model.notes.includes('qualities') ? [...params.qualities] : [],
            backgrounds: model.verified || model.notes.includes('backgrounds') ? [...params.backgrounds] : [],
            formats: model.verified || model.notes.includes('formats') ? [...params.formats] : [],
            moderations: model.verified || model.notes.includes('moderations') ? [...params.moderations] : [],
            // Native combinations remain in the exact-model tool, not this potentially large multi-model summary.
            ...model.execution === 'media-v2' || params.specifications === undefined ? {}
              : { specifications: params.specifications.map(value => ({ ...value })) },
            seed: (model.verified || model.notes.includes('seed')) && params.seed }
        })
        const defaultMetadata = await listedMediaDefault(exec, 'image',
          effective,
          binding.identity.accountId, exec.signal)
        await binding.key()
        exec.signal.throwIfAborted()
        return { native_media_catalog: 'list_media_models_v2', status: 'listed', ...defaultMetadata, models, message: models.length === 0 ? '当前账号没有可用的图片模型；尚未提交生成。'
          : '按精确型号和已声明参数生成；空菜单不提供可选规格，未验证型号的数量限制仅为客户端保守限制。尚未提交生成。' }
      } catch (error) {
        if (error instanceof VideoProjectError && error.code === 'VIDEO_ACCOUNT_REQUIRED') {
          return { status: 'failed', code: 'IMAGE_MODELS_AUTH_REQUIRED', message: '请先在「额度」里登录，再读取图片模型；尚未提交生成。' }
        }
        if (error instanceof VideoProjectError && error.code === 'VIDEO_ACCOUNT_CHANGED') {
          return { status: 'failed', code: 'ACCOUNT_CHANGED', message: '登录状态已变化，请在当前账号下重新读取图片模型；尚未提交生成。' }
        }
        if (error instanceof CreativeError && error.code === 'MODEL_CONFIG_CHANGED' && !exec.signal.aborted) {
          return { status: 'failed', code: error.code, message: error.message }
        }
        return { status: 'failed', code: exec.signal.aborted ? 'CANCELLED' : 'IMAGE_MODELS_UNAVAILABLE',
          message: exec.signal.aborted ? '已停止读取图片模型；尚未提交生成。' : '暂时无法确认图片模型目录，请稍后重试；尚未提交生成。' }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'generate_image',
    isConcurrencySafe: () => true,
    description: 'Generate images or edit reference images through the signed-in account relay and save every result into the artifacts directory. Quick completions return paths; longer operations return a background job_id with original plan_id and operation_id. Use job_output at measured intervals for progress and completion, then present the real paths. job_kill stops local waiting; accepted upstream work may continue billing. Never resubmit to wait for a background result. For pending or unknown results, never resubmit this tool: use query_image_task with the original plan_id and operation_id to query an accepted task or save a retained synchronous result without generating again. The task listing marks recoverable records with can_query. If neither an original task id nor a retained result is available, keep the unknown outcome and reconcile the original request before any paid retry. For image-to-image requests, pass the current-chat user attachment or an authorized workspace image in reference_images. Use list_image_models when the requested model or image controls need checking; preserve its exact model ids, size strings, independent resolution tiers and count/reference limits. Ask the user to choose a model only when their request requires that choice.' + MEDIA_FAILURE_GUIDANCE + NATIVE_MEDIA_GUIDANCE,
    parameters: {
      plan_id: { type: 'string', description: 'Explicit update_creation_plan id for this generation. Also provide exactly one of shot_id or asset_id.' },
      shot_id: { type: 'string', description: 'Exact shot id in the explicit plan; never guess a latest project.' },
      asset_id: { type: 'string', description: 'Exact image asset id in plan_id, including a video plan. Mutually exclusive with shot_id. Creates or reconstructs this source asset, not a finished shot.' },
      prompt: { type: 'string', required: true, description: 'What the image should show.' },
      model: { type: 'string', description: 'Optional image model id such as gpt-image-2. The current human request overrides the frozen personal image preference, then the backend-configured image default for this account; an older or unset configuration retains the account’s first available image model.' },
      generation_mode: { type: 'string', enum: ['text-to-image', 'image-to-image'], description: 'Optional image input mode from generation_modes in list_image_models. Image-to-image requires real reference_images; text-to-image cannot carry references. When omitted, actual references select image-to-image, otherwise text-to-image. This field does not select a provider quality mode.' },
      size: { type: 'string', description: 'Optional output size from the selected model’s published menu. yunshu-internal-gpt-image-2 accepts aspect-ratio strings only when its live catalog declares them, never pixel dimensions; use resolution for its independent 1k, 2k or 4k tier. An undeclared value is refused before generation.' },
      resolution: { type: 'string', description: 'Optional named output tier, only when declared by the chosen model. yunshu-internal-gpt-image-2 accepts 1k, 2k or 4k and defaults to 1k; this is independent from pixel size.' },
      count: { type: 'number', description: 'How many images to render, within max_count returned by list_image_models; do not infer a model’s batch limit.' },
      quality: { type: 'string', description: 'Exact published image quality, only when declared by the selected model.' },
      background: { type: 'string', description: 'Published image background mode.' },
      format: { type: 'string', description: 'Published output container format.' },
      moderation: { type: 'string', description: 'Published moderation setting.' },
      seed: { type: 'number', description: 'Safe integer random seed, only for a model declaring this control.' },
      reference_images: { type: 'array', items: { type: 'string' }, description: 'Reference images for editing: current-chat user image attachment ids or their exact read-only paths, readable PNG/JPEG/WebP files inside the current workspace, uploaded ma_ ids, or real generated image output ids/paths owned by the same explicit plan_id. Other-chat attachments, unrelated local paths and URLs are refused.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          financial_resolution: FINANCIAL_RETURN_OUTPUT,
          status: { type: 'string' },
          job_id: { type: 'string' },
          elapsed_ms: { type: 'number' },
          phase_timings: { type: 'array', items: { type: 'object', properties: { stage: { type: 'string' }, duration_ms: { type: 'number' } }, additionalProperties: false } },
          path: { type: 'string' },
          paths: { type: 'array', items: { type: 'string' } },
          model: { type: 'string' },
          plan_id: { type: 'string' },
          operation_id: { type: 'string' },
          task_id: { type: 'string' },
          request_id: { type: 'string' },
          submission_state: { type: 'string' },
          code: { type: 'string' },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      let operation: CreativeOperation | undefined
      const submission = { started: false }
      try {
        if (exec.agent !== undefined && !hasCurrentHumanRequest(exec)) {
          throw new CreativeError('CREATIVE_IMAGE_INTENT_UNAVAILABLE', 409,
            '本轮没有可确认的用户请求，尚未提交图片生成；会话消息或任务通知不能自动发起付费生成。')
        }
        const editing = imageGenerationMode(args.generation_mode, args.reference_images?.length ?? 0, exec) === 'image-to-image'
        const binding = await bindCurrentVideoAccount()
        const owner = creativeOwner(exec, binding.identity)
        const source = videoGenerationIntentOf(exec)?.grant
        const invocation = await imageInvocations.claim(owner, {
          sourceSeq: source?.sourceSeq ?? 0,
          ...source?.rootCallSeq === undefined ? {} : { rootCallSeq: source.rootCallSeq },
          rootCallId: String(exec.rootCallId), callId: String(exec.callId),
        })
        if (invocation.kind === 'existing') return { status: 'existing',
          ...invocation.view.link === undefined ? {} : { plan_id: invocation.view.link.projectId,
            operation_id: invocation.view.link.operationId },
          message: invocation.view.link === undefined
            ? '本次提交已有准备登记，尚未重复生成；请核对原调用。独立的新请求可继续生成。'
            : '本次提交已有原任务，尚未重复生成；请用原 plan_id 和 operation_id 查询或恢复。' }
        const planKind = args.plan_id === undefined ? undefined : (await creative.plan(owner, args.plan_id)).kind
        args = await resolveChatMediaSelection(exec, 'image', args,
          { imageEditing: editing, ...planKind === undefined ? {} : { auxiliaryImage: planKind === 'video' } })
        const references: string[] = []
        const referenceCache = new Map<string, string>()
        for (const value of args.reference_images ?? []) {
          let source = value.startsWith('ma_') ? value : args.plan_id === undefined ? undefined : await creativeImageReference(owner, args.plan_id, value)
          if (source === undefined) {
            const attached = await readChatImageReference(value, exec.agent?.session, ctx.get('attachments'), ctx.get('fs'), Math.min(resolved.videoProjectReferenceMaxBytes, 6 * 1024 * 1024), exec.signal)
            if (attached !== undefined) {
              const bytes = Buffer.from(attached.data)
              if (!ALLOWED_ASSET_TYPES.has(attached.ref.mediaType) || !referenceSignature(bytes, attached.ref.mediaType)) {
                throw new CreativeError('CREATIVE_REFERENCE_INVALID', 400, '参考图须为可读取的 PNG、JPEG 或 WebP 图片，请重新上传。')
              }
              source = `ma_${randomBytes(20).toString('hex')}`
              exec.signal.throwIfAborted()
              await storeReference(source, bytes, attached.ref.mediaType, attached.ref.name ?? 'chat-image')
            }
          }
          references.push(await normalizeVideoReference(source ?? value, 'image', exec.agent?.session.header.cwd, referenceCache, exec.signal))
        }
        operation = await creative.begin(owner, { kind: 'image', source: 'chat', imageInvocationId: invocation.claim.invocationId, prompt: args.prompt, shots: [{ prompt: args.prompt }], ...args.model === undefined ? {} : { model: args.model }, ...args.plan_id === undefined ? {} : { planId: args.plan_id }, ...args.shot_id === undefined ? {} : { shotIds: [args.shot_id] }, ...args.asset_id === undefined ? {} : { assetId: args.asset_id } })
        const creation = operation
        await imageInvocations.attach(invocation.claim, { projectId: creation.projectId, operationId: creation.operationId })
        return await imageJobs.run(exec, { plan_id: creation.projectId, operation_id: creation.operationId },
          async (jobSignal, progress) => {
            const observe = generationCreation.task(creation, 'image')
            try {
              const outcome = await runImageGeneration(await binding.key(), {
                prompt: args.prompt,
                ...args.generation_mode === undefined ? {} : { generation_mode: args.generation_mode },
                ...args.model === undefined ? {} : { model: args.model },
                ...args.size === undefined ? {} : { size: args.size },
                ...args.resolution === undefined ? {} : { resolution: args.resolution },
                ...args.count === undefined ? {} : { count: args.count },
                ...args.quality === undefined ? {} : { quality: args.quality },
                ...args.background === undefined ? {} : { background: args.background },
                ...args.format === undefined ? {} : { format: args.format },
                ...args.moderation === undefined ? {} : { moderation: args.moderation },
                ...args.seed === undefined ? {} : { seed: args.seed },
                ...args.reference_images === undefined ? {} : { references },
              }, jobSignal, path => creative.saved(creation, path, 'image'), async () => {
                await binding.key()
                await creative.dispatched(creation)
                submission.started = true
              }, receipt => creative.receipt(creation, receipt), undefined, undefined, () => binding.key(), artifactOriginOf(exec),
              creation.imageRole, (event) => { observe(event); if (event.type === 'stage') progress(event.stage) }, creation.outputNaming, progress,
              { operation: creation })
              const paths = [...outcome.paths ?? []]
              await creative.finish(creation, { status: outcome.ok ? 'completed' : imageCreativeStatus(outcome, jobSignal), paths, kind: 'image',
                ...outcome.imageReceipt === undefined ? {} : { imageReceipt: outcome.imageReceipt },
                ...outcome.financial_resolution === undefined ? {} : {
                  financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
                },
                ...mediaDispatchNotStarted(outcome) ? { notSubmitted: true } : {},
                ...outcome.code === undefined ? {} : { errorCode: outcome.code } })
              const taskId = outcome.serverTaskId ?? outcome.taskId
              const receipt = { operation_id: creation.operationId, submission_state: outcome.submissionState ?? 'not-submitted',
                ...taskId === undefined ? {} : { task_id: taskId },
                ...outcome.requestId === undefined ? {} : { request_id: outcome.requestId } }
              if (!outcome.ok) return { status: outcome.submissionState === 'pending' ? 'pending' : outcome.submissionState === 'unknown' ? 'unknown' : 'failed',
                plan_id: creation.projectId, ...receipt, model: outcome.model ?? '', ...outcome.code === undefined ? {} : { code: outcome.code },
                ...outcome.financial_resolution === undefined ? {} : {
                  financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
                }, message: outcome.message ?? outcome.code ?? '生成失败' }
              return { status: 'succeeded', plan_id: creation.projectId, ...receipt, path: outcome.path ?? '', paths, model: outcome.model ?? '',
                ...outcome.code === undefined ? {} : { code: outcome.code },
                ...outcome.financial_resolution === undefined ? {} : {
                  financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
                },
                message: outcome.message ?? `图片已保存到产物目录（共 ${String(paths.length)} 张）。` }
            } catch (error: unknown) {
              try { await creative.finish(creation, { kind: 'image', status: submission.started ? 'unknown' : jobSignal.aborted ? 'cancelled' : 'failed',
                ...submission.started ? {} : { notSubmitted: true },
                errorCode: submission.started ? 'CREATIVE_OUTCOME_UNKNOWN' : 'CREATIVE_PREFLIGHT_FAILED' }) }
              catch (_unconfirmedSettlement: unknown) { ctx.logger.warn('credits-index: image operation requires original-task reconciliation') }
              creative.release(creation)
              return { status: submission.started ? 'unknown' : 'failed', plan_id: creation.projectId, operation_id: creation.operationId,
                code: error instanceof CreativeError || error instanceof VideoProjectError ? error.code : submission.started ? 'CREATIVE_OUTCOME_UNKNOWN' : 'CREATIVE_PREFLIGHT_FAILED',
                message: submission.started ? '原图片任务结果暂未确认，请查询原任务；不会重新生成。' : '图片生成准备未完成，尚未提交生成，请检查连接与素材。' }
            }
          })
      } catch (error) {
        if (operation !== undefined) {
          try { await creative.finish(operation, { kind: 'image', status: submission.started ? 'unknown' : 'failed',
            errorCode: submission.started ? 'CREATIVE_OUTCOME_UNKNOWN' : 'CREATIVE_PREFLIGHT_FAILED' }) }
          catch { ctx.logger.warn('credits-index: image operation settlement could not be recorded; inspect retained outputs before submitting again') }
          creative.release(operation)
        }
        return error instanceof CreativeError || error instanceof VideoProjectError
          ? { status: 'failed', code: error.code, message: error.message }
          : { status: 'failed', code: operation === undefined ? 'CREATIVE_OPERATION_UNAVAILABLE' : 'CREATIVE_OUTCOME_UNKNOWN', message: '图片生成或创作记录未完成，请检查产物和原始任务；不要重复提交结果未知的生成。' }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'query_image_task',
    description: 'Without operation_id, list unresolved image invocations owned by this account and chat (optionally filter by plan_id) to recover original ids after interruption or restart. With both original plan_id and operation_id, query that accepted task or continue saving a privately retained synchronous image result, including results without a task id. This only reads original retained work; it never submits another generation or accepts a caller-supplied remote URL or task id. can_query indicates that original-task recovery or original-result saving is available. Without either original task identity or a retained result, keep the unknown outcome and reconcile the original request instead of generating again.' + MEDIA_FAILURE_GUIDANCE,
    parameters: {
      plan_id: { type: 'string', description: 'Original retained creation plan id; required when querying one operation.' },
      operation_id: { type: 'string', description: 'Original generation operation id. Omit to list unresolved receipts without starting queries.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          financial_resolution: FINANCIAL_RETURN_OUTPUT,
          status: { type: 'string' }, plan_id: { type: 'string' }, operation_id: { type: 'string' },
          submission_state: { type: 'string' }, task_id: { type: 'string' }, request_id: { type: 'string' },
          path: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } },
          model: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' },
          tasks: { type: 'array', items: { type: 'object', properties: {
            plan_id: { type: 'string' }, operation_id: { type: 'string' }, status: { type: 'string' },
            can_query: { type: 'boolean' }, task_id: { type: 'string' }, request_id: { type: 'string' },
          }, additionalProperties: false } },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      try {
        const binding = await bindCurrentVideoAccount()
        if (args.operation_id === undefined) {
          const owner = creativeOwner(exec, binding.identity)
          const projects = await creative.projects(owner)
          const tasks = projects.filter(project => args.plan_id === undefined || project.id === args.plan_id)
            .flatMap(project => project.tasks.filter(task => ['unknown', 'running', 'saving'].includes(task.status)
              && (project.kind === 'image' || task.imageReceipt !== undefined)).map((task) => {
              const taskId = task.imageReceipt?.serverTaskId ?? task.imageReceipt?.taskId
              return { plan_id: project.id, operation_id: task.id, status: task.status, can_query: task.canQuery === true,
                ...taskId === undefined ? {} : { task_id: taskId },
                ...task.imageReceipt?.requestId === undefined ? {} : { request_id: task.imageReceipt.requestId } }
            }))
          await binding.key()
          if (tasks.length > 100) return { status: 'failed', code: 'CREATIVE_TASK_LIST_TOO_LARGE', message: '未确认任务较多，请提供原计划编号缩小查询范围。' }
          return { status: 'listed', tasks, message: '已列出本聊天未完成的原任务。can_query 为 true 的记录可查询原任务或继续保存原图；本次未提交生成。' }
        }
        if (args.plan_id === undefined) throw new CreativeError('CREATIVE_INVALID', 400, '查询原任务需要计划编号与原操作编号；请先列出现有回执。')
        const retained = await creative.resumeImage(creativeOwner(exec, binding.identity), args.plan_id, args.operation_id)
        const outcome = await runRetainedImage(retained, () => binding.key(), exec.signal)
        const taskId = outcome.serverTaskId ?? outcome.taskId
        return {
          status: outcome.ok ? 'succeeded' : outcome.submissionState === 'pending' ? 'pending' : outcome.submissionState === 'unknown' ? 'unknown' : 'failed',
          plan_id: retained.operation.projectId, operation_id: retained.operation.operationId,
          submission_state: outcome.submissionState ?? 'pending', model: outcome.model ?? retained.receipt.model,
          ...taskId === undefined ? {} : { task_id: taskId },
          ...outcome.requestId === undefined ? {} : { request_id: outcome.requestId },
          ...outcome.code === undefined ? {} : { code: outcome.code },
          ...outcome.financial_resolution === undefined ? {} : {
            financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
          },
          ...outcome.path === undefined ? {} : { path: outcome.path },
          paths: [...outcome.paths ?? []], message: outcome.message ?? (outcome.ok ? '原任务图片已保存。' : '原任务已受理，暂未确认结果；可继续查询原任务，请勿重新生成。'),
        }
      } catch (error) {
        return error instanceof CreativeError || error instanceof VideoProjectError
          ? { status: 'failed', code: error.code, message: error.message }
          : { status: 'pending', code: 'CREATIVE_RECOVERY_INTERRUPTED', message: '原任务查询暂时中断，请保留回执并继续查询原任务，不要重新生成。' }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'query_video_task',
    description: 'Without operation_id, list unresolved video invocations owned by this account and chat (optionally filter by plan_id) to recover original ids after interruption or restart. With both original plan_id and operation_id, query that accepted task and save completed outputs. This only reads retained tasks; it never submits another generation or accepts a caller-supplied remote URL or task id. If the original submission has no task id, retain its unknown outcome and reconcile the original request instead of generating again.' + MEDIA_FAILURE_GUIDANCE,
    parameters: {
      plan_id: { type: 'string', description: 'Original retained creation plan id; required when querying one operation.' },
      operation_id: { type: 'string', description: 'Original generation operation id. Omit to list unresolved receipts without starting queries.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          financial_resolution: FINANCIAL_RETURN_OUTPUT,
          status: { type: 'string' }, plan_id: { type: 'string' }, operation_id: { type: 'string' },
          submission_state: { type: 'string' }, task_id: { type: 'string' }, request_id: { type: 'string' },
          path: { type: 'string' }, paths: { type: 'array', items: { type: 'string' } },
          model: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' },
          actionRequired: { type: 'object', properties: {
            code: { type: 'string', required: true }, scope: { type: 'string' },
          }, additionalProperties: false },
          tasks: { type: 'array', items: { type: 'object', properties: {
            plan_id: { type: 'string' }, operation_id: { type: 'string' }, status: { type: 'string' },
            can_query: { type: 'boolean' }, task_id: { type: 'string' }, request_id: { type: 'string' },
          }, additionalProperties: false } },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      try {
        const binding = await bindCurrentVideoAccount()
        if (args.operation_id === undefined) {
          const owner = creativeOwner(exec, binding.identity)
          const projects = await creative.projects(owner)
          const tasks = projects.filter(project => args.plan_id === undefined || project.id === args.plan_id)
            .flatMap(project => project.tasks.filter(task => ['unknown', 'running', 'saving'].includes(task.status)
              && task.assetId === undefined && task.imageReceipt === undefined
              && (project.kind === 'video' || task.videoReceipt !== undefined)).map(task => ({
              plan_id: project.id, operation_id: task.id, status: task.status,
              can_query: task.videoReceipt?.taskId !== undefined && task.canQuery === true,
              ...task.videoReceipt?.taskId === undefined ? {} : { task_id: task.videoReceipt.taskId },
              ...task.videoReceipt?.requestId === undefined ? {} : { request_id: task.videoReceipt.requestId },
            })))
          await binding.key()
          if (tasks.length > 100) return { status: 'failed', code: 'CREATIVE_TASK_LIST_TOO_LARGE', message: '未确认任务较多，请提供原计划编号缩小查询范围。' }
          return { status: 'listed', tasks, message: '已列出本聊天未确认的视频原任务。can_query 为 true 的记录可继续查询原视频任务；本次未提交生成。' }
        }
        if (args.plan_id === undefined) throw new CreativeError('CREATIVE_INVALID', 400, '查询原任务需要计划编号与原操作编号；请先列出现有回执。')
        const retained = await creative.resumeVideoTask(creativeOwner(exec, binding.identity), args.plan_id, args.operation_id)
        const currentRequest = videoGenerationIntentOf(exec)?.grant
        const sameRequest = retained.requestGrant !== undefined && currentRequest !== undefined
          && retained.requestGrant.messageId === currentRequest.messageId
          && retained.requestGrant.sourceSeq === currentRequest.sourceSeq
        const balanceStop = sameRequest ? captureChatVideoBalanceStop(exec, videoBalanceScope(binding.identity)) : undefined
        const outcome = await runRetainedVideo(retained, () => binding.key(), exec.signal, resolved.videoChatQueryWaitMs)
        const result = {
          status: outcome.ok ? 'succeeded' : outcome.submissionState === 'pending' ? 'pending' : outcome.submissionState === 'unknown' ? 'unknown' : 'failed',
          plan_id: retained.operation.projectId, operation_id: retained.operation.operationId,
          submission_state: outcome.submissionState ?? 'pending', model: outcome.model ?? retained.receipt.model,
          ...outcome.taskId === undefined ? {} : { task_id: outcome.taskId },
          ...outcome.requestId === undefined ? {} : { request_id: outcome.requestId },
          ...outcome.code === undefined ? {} : { code: outcome.code },
          ...outcome.financial_resolution === undefined ? {} : {
            financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
          },
          ...outcome.path === undefined ? {} : { path: outcome.path },
          paths: [...outcome.path === undefined ? [] : [outcome.path]], message: outcome.message ?? (outcome.ok ? '原任务视频已保存。' : '原任务已受理，暂未确认结果；可继续查询原任务，请勿重新生成。'),
        }
        return balanceStop?.result(result) ?? result
      } catch (error) {
        return error instanceof CreativeError || error instanceof VideoProjectError
          ? { status: 'failed', code: error.code, message: error.message }
          : { status: 'pending', code: 'CREATIVE_RECOVERY_INTERRUPTED', message: '原任务查询暂时中断，请保留回执并继续查询原任务，不要重新生成。' }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'list_video_models',
    description: 'Read the signed-in account’s current video models and exact generation parameters without submitting or charging for generation. Call when planning explicit model controls or paid clip lengths. A simple single-clip request can directly call generate_video_project without total_duration_seconds: the Host resolves actual model defaults in the same call. Use exact ids, durations by resolution, size strings, reference limits and audio_output; do not infer audio from a missing switch or use display names as ids. Read default_model_id, default_source and selected_parameters before planning. selected_parameters.seconds is a default single-clip length, not the largest clip this model supports. For a requested final duration, use every supported duration within the selected resolution, ratio, quality and mode, minimizing clip count before excess generated seconds; never split one supported 15-second work into three five-second clips just because the saved default is five. Preserve that selected model unless the human chooses another one; a tool model argument alone cannot override a saved choice. If default_error_code reports an incomplete specification, use the returned selected model and its own specifications, not another model’s duration or resolution menu. Distinct ids such as MiniMax-H3 and ycapi-minimax-h3 are different channels, not interchangeable aliases. Before asking about a video model or static parameters, read this listing. Saved selected_parameters already answer those choices; a single supported value needs no question. Offer only unresolved choices from the selected model’s compatible complete specifications, never a generic ratio menu. This catalog does not report live upstream capacity. A partial catalog retains separately verified models while its catalog_error identifies a failed native directory read; omitted native entries are unconfirmed, not proof of supplier unavailability. Preserve the selected default and parameters; a partial listing never approves another model or generation. For queued work use the background generate_video_project workflow, including one clip.' + NATIVE_MEDIA_GUIDANCE,
    parameters: {},
    output: { schema: { type: 'object', properties: {
      native_media_catalog: { type: 'string' },
      status: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' },
      default_model_id: { type: 'string' }, default_configured: { type: 'boolean' },
      default_available: { type: 'boolean' }, default_error_code: { type: 'string' }, default_error_message: { type: 'string' },
      default_source: { type: 'string' }, selected_parameters: { type: 'object', additionalProperties: true },
      catalog_status: { type: 'string', enum: ['partial'] },
      catalog_error: { type: 'object', properties: { source: { type: 'string', const: 'native', required: true },
        code: { type: 'string', required: true }, message: { type: 'string', required: true } }, additionalProperties: false },
      unverified_model_ids: { type: 'array', items: { type: 'string' } },
      models: { type: 'array', items: { type: 'object', additionalProperties: true } },
    }, additionalProperties: false }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: () => ({ card: 'generic', title: '读取视频模型与参数', kind: 'read' }),
    async execute(_args, exec) {
      try {
        const binding = await bindCurrentVideoAccount()
        const session = await liveSession()
        const { catalog, visible } = await readConsistentMediaCatalogPair(session ?? undefined, exec.signal)
        await binding.key()
        exec.signal.throwIfAborted()
        if (!catalog.ok || !visible.ok) {
          const failure = !catalog.ok ? catalog : visible
          return { status: 'failed', ...videoCatalogFailure(new CreativeError(failure.code ?? 'MODEL_CATALOG_UNAVAILABLE',
            409, failure.message ?? '暂时无法核对视频目录，原选择已保留。'), exec.signal) }
        }
        const allowed = new Set(visible.video)
        const candidates = catalog.models.filter(model => model.kind === 'video' && (allowed.has(model.id) || model.execution === 'media-v2'))
        let effective = candidates
        let nativeFailure: VideoCatalogFailure | undefined
        if (session?.token !== undefined) {
          try { effective = (await nativePreferenceModels(session, candidates, exec.signal, undefined, allowed))
            .filter(model => model.kind === 'video') }
          catch (error) {
            await binding.key()
            exec.signal.throwIfAborted()
            nativeFailure = videoCatalogFailure(error, exec.signal)
            if (!canListLegacyVideoModels(nativeFailure)) return { status: 'failed', ...nativeFailure }
            effective = candidates.filter(model => model.execution !== 'media-v2')
            if (effective.length === 0) return { status: 'failed', ...nativeFailure }
          }
        }
        const models = effective.map((model) => {
          if (model.execution === 'media-v2' && model.native !== undefined) return {
            id: model.id, display_name: model.displayName, execution: model.execution,
            native_intents: model.native.intents.map(intent => intent.id),
            read_details: { tool: 'list_media_models_v2', model: model.id } }
          const params = model.params as VideoParams
          return { id: model.id, display_name: model.displayName, durations: [...params.durations],
            ...model.execution === undefined ? {} : { execution: model.execution,
              read_details: { tool: 'list_media_models_v2', model: model.id } },
            ...params.defaultDuration === undefined ? {} : { default_duration: params.defaultDuration },
            ...params.durationByResolution === undefined ? {} : {
              durations_by_resolution: Object.fromEntries(Object.entries(params.durationByResolution)
                .map(([resolution, durations]) => [resolution, [...durations]])),
            },
            resolutions: [...params.resolutions], ratios: [...params.ratios], frame_slots: params.maxFrameImages,
            ...params.frameRatios === undefined ? {} : { frame_ratios: [...params.frameRatios] },
            max_reference_images: params.maxReferenceImages, max_reference_videos: params.maxReferenceVideos,
            max_reference_audios: params.maxReferenceAudios, mix_frames_and_references: params.mixFramesAndReferences,
            audio_output: params.audioOutput ?? (params.audio ? 'supported' : 'unsupported'), audio_toggle: params.audioToggle,
            modes: [...params.modes], seed: params.seed,
            ...params.qualities === undefined ? {} : { qualities: [...params.qualities] },
            ...model.execution === 'media-v2' || params.specifications === undefined ? {}
              : { specifications: params.specifications.map(value => ({ ...value })) } }
        })
        const unverifiedModelIds = candidates.filter(model => model.execution === 'media-v2').map(model => model.id)
        let defaultMetadata = await listedMediaDefault(exec, 'video',
          effective,
          binding.identity.accountId, exec.signal)
        if (nativeFailure !== undefined && defaultMetadata.default_model_id !== undefined
          && unverifiedModelIds.includes(defaultMetadata.default_model_id)) {
          defaultMetadata = { ...defaultMetadata, default_available: false,
            default_error_code: nativeFailure.code, default_error_message: nativeFailure.message }
        }
        await binding.key()
        exec.signal.throwIfAborted()
        return { native_media_catalog: 'list_media_models_v2', status: 'listed', ...defaultMetadata, models,
          ...nativeFailure === undefined ? {} : { catalog_status: 'partial' as const, catalog_error: { source: 'native' as const, ...nativeFailure },
            unverified_model_ids: unverifiedModelIds },
          message: nativeFailure === undefined
            ? '按当前参数规划生成片段；一个片段可含多个镜头切换。无独立音频开关不代表成片必定无声，未声明的音频能力不能保证对白。'
            : '当前只列出已核对的视频型号，原生目录尚未确认；请重新读取目录后继续原型号，原选择和素材已保留，不要据此自动更换模型。' }
      } catch (error) {
        return { status: 'failed', ...videoCatalogFailure(error, exec.signal) }
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'generate_video',
    description: 'Compatibility single-clip generation through the account relay. Read list_video_models first. Prefer generate_video_project for new video requests, including a single clip: its background job exposes queue and generation progress without holding chat open. Default to one finished work. For several user-requested works, first prepare_video_works with their concrete count and pass a separate returned work_id for each work. Reuse work_id when confirming, correcting or retrying the same finished work: even a new tool-call id returns its original operation instead of another generation POST. A separate actual human request can prepare independent work even with the same brief or plan, while the original accepted or unknown work retains its own task. Natural-language intent and inferred total counts do not gate execution. Progress checks and continuing the original task use its existing query or resume tools. Do not write submission, polling or download scripts or probe invalid paid durations. For story direction, character/reference continuity, dialogue or subtitles, use the yunshu-video-director skill. For a complete video such as 40 seconds or automatic assembly, always use generate_video_project; several camera beats may fit one clip. Accepted work that outlasts this foreground wait returns pending: query_video_task reads its original receipt without repeating that submission. Edit existing clips with edit_video. Only declared duration, resolution, ratio, frames and references are accepted.' + VIDEO_REQUEST_GUIDANCE + MEDIA_FAILURE_GUIDANCE + NATIVE_MEDIA_GUIDANCE,
    parameters: {
      work_id: { type: 'string', description: 'Existing work_id from prepare_video_works or an earlier generation result. Reuse it for the same finished work across tool calls and confirmations. Omission selects the current request’s first default work; it never creates another version of that work. For several works, prepare the complete count first and use each returned work_id once.' },
      plan_id: { type: 'string', description: 'Explicit update_creation_plan id for this generation. Also provide shot_id.' },
      shot_id: { type: 'string', description: 'Exact shot id in the explicit plan; never guess a latest project.' },
      prompt: { type: 'string', required: true, description: 'What the video should show. Before calling, script user-delegated narrative or dialogue scenes with stable character ids, language, brief exact lines and their timing, identifying on-screen speakers versus narration; preserve user-supplied wording. Do not reduce a story requiring voices to a music montage. Respect silent/no-dialogue requests and do not add dialogue or subtitles to unrelated nonverbal videos. Include requested lip-sync and subtitle requirements. These request native model generation, not separate speech, lip-sync or subtitle processing; verify the rendered result before claiming they are met.' },
      model: { type: 'string', description: 'When omitted, use the backend-configured video model for this account; an older or unset configuration retains MiniMax-H3. Only actual H3 defaults to 768P when no resolution is given. A non-H3 model requires a current full-price estimate and a real human model selection before generation; model arguments never approve that change.' },
      duration_seconds: { type: 'number', description: 'Clip length in seconds; only values the chosen model declares are accepted.' },
      resolution: { type: 'string', description: 'Output resolution such as 768P or 2K, when the model offers choices.' },
      size: { type: 'string', description: 'Exact native size from a complete specification, when distinct from resolution.' },
      quality: { type: 'string', description: 'Exact quality tier from the selected complete specification; preserve it for quote and generation.' },
      mode: { type: 'string', description: 'Optional published vendor mode, distinct from quality.' },
      ratio: { type: 'string', description: 'Aspect ratio such as 16:9 or 9:16; adaptive inherits it from the reference media.' },
      seed: { type: 'number', description: 'Safe integer random seed, only when declared by the selected model.' },
      watermark: { type: 'boolean', description: 'Watermark switch, only when declared by the selected model.' },
      audio: { type: 'boolean', description: 'Optional requested audio state. Sent as a switch only when the chosen model declares one; fixed native audio accepts only its declared state. An audio stream does not verify dialogue, lip-sync or subtitles.' },
      frame_images: { type: 'array', items: { type: 'string' }, description: 'Optional stored ids (ma_…) used as first/last frame.' },
      reference_images: { type: 'array', items: { type: 'string' }, description: 'Optional stored ids (ma_…) used as multimodal subject/style references, when the model supports them.' },
      reference_videos: { type: 'array', items: { type: 'string' }, description: 'Optional uploaded ma_ ids or readable workspace MP4/MOV paths, only when the exact model supports reference videos. First copy a current user-supplied, read-authorized chat attachment outside the workspace into the workspace using existing file tools. Do not copy unrelated files or attachments from other chats. Direct external paths, URLs and attachment ids are not accepted.' },
      reference_audios: { type: 'array', items: { type: 'string' }, description: 'Optional uploaded ma_ audio ids or workspace WAV/MP3 paths, when the model supports audio references. First copy a user-supplied, read-authorized chat attachment outside the workspace into the workspace using existing file tools; do not copy unrelated files. References do not guarantee copied speech, matching mouth movements or subtitles.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          financial_resolution: FINANCIAL_RETURN_OUTPUT,
          status: { type: 'string' },
          path: { type: 'string' },
          model: { type: 'string' },
          task_id: { type: 'string' },
          plan_id: { type: 'string' },
          operation_id: { type: 'string' }, request_id: { type: 'string' }, submission_state: { type: 'string' },
          work_id: { type: 'string' }, work_request_id: { type: 'string' }, project_id: { type: 'string' },
          job_id: { type: 'string' }, final_path: { type: 'string' }, duration_seconds: { type: 'number' },
          paths: { type: 'array', items: { type: 'string' } },
          plan_seconds: { type: 'array', items: { type: 'number' } },
          clip_paths: { type: 'array', items: { type: 'string' } },
          task_ids: { type: 'array', items: { type: 'string' } },
          cancelled_task_ids: { type: 'array', items: { type: 'string' } },
          unconfirmed_task_ids: { type: 'array', items: { type: 'string' } }, local_stopped: { type: 'boolean' },
          works: { type: 'array', items: { type: 'object', properties: {
            work_id: { type: 'string', required: true }, index: { type: 'number', required: true }, state: { type: 'string', required: true },
            plan_id: { type: 'string' }, operation_id: { type: 'string' }, project_id: { type: 'string' },
          }, additionalProperties: false } },
          pending_work_ids: { type: 'array', items: { type: 'string' } }, remaining_works: { type: 'number' },
          client_operation_id: { type: 'string' },
          native_parameters: { type: 'object', properties: {}, additionalProperties: true },
          estimated_credits: { type: 'number' }, estimated_total_cny: { type: 'string' },
          actionRequired: { type: 'object', properties: {
            code: { type: 'string', required: true }, scope: { type: 'string' },
          }, additionalProperties: false },
          code: { type: 'string' },
          message: { type: 'string' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const session = await requireToken()
      if ('error' in session) return { status: 'unauthorized', message: session.error }
      const relay = await requireRelayKey()
      if ('error' in relay) return { status: 'failed', message: relay.error }
      let operation: CreativeOperation | undefined
      let workClaim: VideoWorkClaim | undefined
      let balanceStop: ReturnType<typeof captureChatVideoBalanceStop> | undefined
      let retry: { planId: string; operationId: string; model?: string; proof: VideoBalanceRejection } | undefined
      try {
        const native = await nativeMediaRuntime.automaticVideo(exec, args, true)
        if (native !== undefined) return native
        const binding = await bindCurrentVideoAccount()
        balanceStop = captureChatVideoBalanceStop(exec, videoBalanceScope(binding.identity))
        const stopped = balanceStop.stopped()
        if (stopped !== undefined) return stopped
        if (videoModelChoiceCancelled(exec)) throw new CreativeError('USER_CANCELLED', 409,
          '你已取消本次视频生成，未提交新的模型请求；需要生成时请明确发送新的生成要求。')
        const owner = creativeOwner(exec, binding.identity)
        const source = videoGenerationIntentOf(exec)
        const reservation = await claimChatVideoWork(videoWorks, creative, owner, source, args.work_id)
        if (reservation.kind === 'existing') {
          const link = reservation.work.link
          if (link === undefined || link.videoProjectId !== undefined) return existingVideoWorkResult(reservation)
          const retained = await creative.videoWorkRetryState(owner, link.projectId, link.operationId)
          let proof = retained.balanceRejection
          if (retained.receipt !== undefined && retained.receipt.backendFingerprint !== createHash('sha256').update(apiBaseUrl).digest('hex')) {
            return { ...existingVideoWorkResult(reservation), operation_id: retained.operationId,
              message: '原视频所属服务已变化，请恢复原服务后核对任务；本次没有重新生成。' }
          }
          if ((retained.status === 'failed' || retained.status === 'unknown') && retained.receipt?.taskId !== undefined
            && (proof !== undefined || retained.fundingRejected)) {
            if (exec.agent === undefined) throw new CreativeError('AGENT_REQUIRED', 409, '请在原聊天继续视频。')
            const provider = await projectOptions.acquireProvider(owner.workspaceRoot, exec.agent.session)
            try { await provider.check(retained.receipt.taskId, { model: retained.receipt.model }, exec.signal); proof = undefined }
            catch (error) {
              if (error instanceof VideoSubmissionRejection && error.submissionState === 'not_submitted' && !error.upstreamSubmitted
                && error.taskId === retained.receipt.taskId) {
                // A legacy GET can omit the funding code; a retained funding proof still owns the classification.
                if (error.code === 'INSUFFICIENT_BALANCE' || proof !== undefined || retained.fundingRejected) proof = {
                  code: 'INSUFFICIENT_BALANCE', submissionState: 'not_submitted', taskId: error.taskId,
                }
              } else throw error
            }
          }
          if (proof === undefined) return { ...existingVideoWorkResult(reservation), operation_id: retained.operationId }
          if (args.plan_id !== undefined && args.plan_id !== link.projectId) throw new CreativeError('CREATIVE_SHOT_MISMATCH', 409,
            '重试同一作品时请保留原计划编号，尚未重新提交。')
          const retainedModel = retained.model ?? retained.receipt?.model
          retry = { planId: link.projectId, operationId: retained.operationId, proof,
            ...retainedModel === undefined ? {} : { model: retainedModel } }
        }
        const work = reservation.kind === 'claimed' ? reservation.claim : {
          workId: reservation.work.workId, requestId: reservation.batch.requestId,
        }
        if (reservation.kind === 'claimed') workClaim = reservation.claim
        const videoIntent = retry === undefined ? await creative.preflightVideoWorkCount(owner, source, {
          videoWorkId: work.workId,
          ...args.plan_id === undefined ? {} : { planId: args.plan_id },
          ...args.shot_id === undefined ? {} : { shotIds: [args.shot_id] },
        }) : source
        if (videoIntent === undefined) throw new CreativeError('CREATIVE_VIDEO_SOURCE_UNAVAILABLE', 409,
          '请在当前聊天明确继续或重试原视频，尚未提交新的生成。')
        if (retry === undefined) {
          const selected = await resolveChatMediaSelection(exec, 'video', { ...args,
            ...args.duration_seconds === undefined ? {} : { seconds: args.duration_seconds } })
          args = { ...selected,
            ...typeof selected.seconds !== 'number' || videoIntent.requestedDurationSeconds !== undefined ? {} : { duration_seconds: selected.seconds } }
        }
        const requestedDuration = args.plan_id === undefined ? videoIntent.requestedDurationSeconds : undefined
        if (requestedDuration !== undefined && args.duration_seconds !== undefined && requestedDuration !== args.duration_seconds) {
          throw new CreativeError('CREATIVE_VIDEO_INTENT_UNAVAILABLE', 409,
            '视频时长与用户明确要求不一致，尚未提交生成；请保持用户要求的每条成片时长。')
        }
        const durationSeconds = args.duration_seconds ?? requestedDuration
        const defaultedModel = retry === undefined && videoIntent.requestedModel === undefined && args.model === undefined
        const requestedModel = canonicalMediaModelId('video', videoIntent.requestedModel ?? args.model ?? retry?.model
          ?? (retry === undefined ? requireMediaDefault(await readMediaDefault('video', exec.signal)) : DEFAULT_CHAT_VIDEO_MODEL)
          ?? DEFAULT_CHAT_VIDEO_MODEL)
        const requestedResolution = chatVideoResolution(args.resolution, requestedModel, videoIntent.requestedResolution)
        let capability = await capabilityFor('video', requestedModel)
        if (!capability.ok) return { status: 'failed', code: capability.code, message: capability.message }
        const referenceAudios: string[] = []
        const referenceVideos: string[] = []
        const references = new Map<string, string>()
        for (const value of args.reference_audios ?? []) {
          referenceAudios.push(await normalizeVideoReference(value, 'audio', exec.agent?.session.header.cwd,
            references, exec.signal, binding.identity.accountId))
        }
        for (const value of args.reference_videos ?? []) {
          referenceVideos.push(await normalizeVideoReference(value, 'video', exec.agent?.session.header.cwd,
            references, exec.signal, binding.identity.accountId))
        }
        const images = async (values: readonly string[] | undefined): Promise<string[]> => {
          const result: string[] = []
          for (const value of values ?? []) {
            const source = value.startsWith('ma_') ? value : args.plan_id === undefined ? undefined : await creativeImageReference(owner, args.plan_id, value)
            if (source === undefined) throw new CreativeError('CREATIVE_REFERENCE_INVALID', 400, '请使用已上传的图片，或同一创作计划内实际生成的图片。')
            result.push(await normalizeVideoReference(source, 'image', exec.agent?.session.header.cwd,
              references, exec.signal, binding.identity.accountId))
          }
          return result
        }
        const requestInput = {
          prompt: args.prompt,
          ...durationSeconds === undefined ? {} : { durationSeconds },
          ...requestedResolution === undefined ? {} : { resolution: requestedResolution },
          ...args.ratio === undefined ? {} : { ratio: args.ratio },
          ...args.size === undefined ? {} : { size: args.size },
          ...args.quality === undefined ? {} : { quality: args.quality },
          ...args.mode === undefined ? {} : { mode: args.mode },
          ...args.audio === undefined ? {} : { audio: args.audio },
          ...args.seed === undefined ? {} : { seed: args.seed },
          ...args.watermark === undefined ? {} : { watermark: args.watermark },
          ...args.frame_images === undefined ? {} : { frameImages: await images(args.frame_images) },
          ...args.reference_images === undefined ? {} : { referenceImages: await images(args.reference_images) },
          ...args.reference_videos === undefined ? {} : { referenceVideos },
          referenceAudios,
        }
        let built = await buildVideoRequest(capability.model, requestInput)
        if (!built.ok) return { status: 'failed', code: built.code, model: capability.model.id, message: built.message }
        const duration = built.request.seconds
        if (typeof duration !== 'number') throw new CreativeError('DURATION_NOT_SUPPORTED', 409,
          '当前视频时长无法核实，尚未提交生成；请明确视频时长。')
        const choice = await selectChatVideoModel({ ...requestInput, totalDurationSeconds: duration,
          model: capability.model.id, shotDurations: [duration] }, exec, binding.identity,
        async () => { await binding.key() }, defaultedModel)
        const selection = choice.input
        const snapshot = selection.modelConfigSnapshot
        if (snapshot === undefined || snapshot.model !== selection.model) {
          throw new CreativeError('MODEL_CONFIG_CHANGED', 409, '本次模型配置尚未完整确认，请刷新目录后重新发起；尚未提交生成。')
        }
        if (selection.model !== capability.model.id || snapshot.modelConfigVersion !== capability.model.modelConfigVersion
          || selection.resolution !== requestedResolution
          || selection.quality !== args.quality || selection.mode !== args.mode
          || selection.ratio !== args.ratio || selection.size !== args.size) {
          capability = await capabilityFor('video', selection.model ?? DEFAULT_CHAT_VIDEO_MODEL, exec.signal)
          if (!capability.ok) return { status: 'failed', code: capability.code, message: capability.message }
          built = await buildVideoRequest(capability.model, { ...requestInput,
            resolution: selection.resolution, quality: selection.quality, mode: selection.mode,
            ratio: selection.ratio, size: selection.size })
          if (!built.ok) return { status: 'failed', code: built.code, model: capability.model.id, message: built.message }
        }
        if (snapshot.model !== capability.model.id || snapshot.modelConfigVersion !== capability.model.modelConfigVersion) {
          throw new CreativeError('MODEL_CONFIG_CHANGED', 409, '模型配置已更新，请刷新目录后明确重新发起；尚未提交生成。')
        }
        exec.signal.throwIfAborted()
        await choice.beforeSubmit(exec.signal)
        operation = retry === undefined
          ? await creative.begin(owner, { kind: 'video', source: 'chat', model: capability.model.id, prompt: args.prompt, shots: [{ prompt: args.prompt, ...durationSeconds === undefined ? {} : { durationSeconds } }], ...args.plan_id === undefined ? {} : { planId: args.plan_id }, ...args.shot_id === undefined ? {} : { shotIds: [args.shot_id] }, videoIntent, videoWorkId: work.workId })
          : await creative.beginVideoWorkRetry(owner, retry.planId, retry.operationId, videoIntent,
            { prompt: args.prompt, model: capability.model.id }, retry.proof)
        if (workClaim !== undefined) {
          await videoWorks.attach(workClaim, { projectId: operation.projectId, operationId: operation.operationId })
        }
        const creation = operation
        const outcome = await runVideoTask(await binding.key(), capability.model.route, built.request, exec.signal,
          async () => { await binding.key(); await creative.dispatched(creation) },
          receipt => creative.videoReceipt(creation, receipt), undefined, () => binding.key(), path => creative.saved(creation, path, 'video'),
          undefined, artifactOriginOf(exec), resolved.videoChatWaitMs, async (submitSignal) => {
            try { await choice.beforeSubmit(submitSignal) } catch (error) {
              if (error instanceof CreativeError) throw new VideoSubmissionRejection(error.code, error.message, 'not_submitted')
              throw new VideoSubmissionRejection('CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE',
                '提交前的型号与报价确认未完成，未提交新的生成；请重新确认。', 'not_submitted')
            }
          }, generationCreation.task(creation, 'video'), creation.outputNaming, {
            url: apiUrl(apiBaseUrl, capability.model.route), method: 'POST', model: capability.model.id,
            accountId: binding.identity.accountId,
            ...snapshot.modelConfigVersion === undefined ? {} : { modelConfigVersion: snapshot.modelConfigVersion },
          })
        await creative.finish(operation, { status: outcome.ok ? 'completed' : imageCreativeStatus(outcome, exec.signal), kind: 'video',
          ...mediaDispatchNotStarted(outcome) ? { notSubmitted: true } : {},
          ...outcome.videoReceipt === undefined ? {} : { videoReceipt: outcome.videoReceipt },
          ...outcome.financial_resolution === undefined ? {} : {
            financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
          },
          ...outcome.balanceRejection === undefined ? {} : { videoBalanceRejection: outcome.balanceRejection },
          ...outcome.path === undefined ? {} : { paths: [outcome.path] },
          ...outcome.code === undefined ? {} : { errorCode: outcome.code } })
        const pending = [...await videoWorks.pending(owner, work.workId)]
        const workFields = { work_id: work.workId, work_request_id: work.requestId,
          pending_work_ids: pending, remaining_works: pending.length }
        if (!outcome.ok) {
          return balanceStop.result({
            ...workFields,
            status: outcome.submissionState === 'pending' ? 'pending' : outcome.submissionState === 'unknown' ? 'unknown' : 'failed',
            plan_id: operation.projectId, operation_id: operation.operationId, submission_state: outcome.submissionState ?? 'unknown',
            ...outcome.requestId === undefined ? {} : { request_id: outcome.requestId },
            model: capability.model.id,
            task_id: outcome.taskId ?? '',
            ...outcome.code === undefined ? {} : { code: outcome.code },
            ...outcome.financial_resolution === undefined ? {} : {
              financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
            },
            message: (outcome.message ?? outcome.code ?? '生成失败') + (outcome.balanceRejection === undefined ? ''
              : ' 充值后在当前聊天明确继续或重试，复用此 work_id 调用 generate_video；原任务与计费记录保留，查询原任务不会重新生成。'),
          })
        }
        if (outcome.path !== undefined && exec.agent !== undefined) {
          const savedPath = outcome.path
          const session = exec.agent.session
          const owner = operation.owner
          const creation = operation
          await creative.preview(operation, savedPath, async () => {
            const editor = createVideoEditor(ctx, { workspaceRoot: owner.workspaceRoot, session, ownedMediaRoots: [dirname(savedPath)], fps: resolved.videoEditFps, timeoutMs: resolved.videoEditTimeoutMs, singlePassMaxInputs: resolved.videoEditSinglePassMaxInputs, ...resolved.videoRuntimeRoot === '' ? {} : { runtimeRoot: resolved.videoRuntimeRoot } })
            if (editor.preview === undefined) throw new CreativeError('CREATIVE_PREVIEW_UNAVAILABLE', 503, '本地视频预览工具暂时不可用。')
            return editor.preview(savedPath, join(owner.workspaceRoot, '.yunshu-creative', 'previews', creation.operationId), exec.signal)
          }).catch((error: unknown) => { ctx.logger.warn('Video saved; optional creation preview was not recorded.', error) })
        }
        return {
          ...workFields,
          status: 'succeeded',
          plan_id: operation.projectId, operation_id: operation.operationId, submission_state: outcome.submissionState ?? 'completed',
          path: outcome.path ?? '',
          model: capability.model.id,
          task_id: outcome.taskId ?? '',
          ...outcome.code === undefined ? {} : { code: outcome.code },
          ...outcome.financial_resolution === undefined ? {} : {
            financial_resolution: mediaFinancialResolutionDto(outcome.financial_resolution),
          },
          message: outcome.message ?? '视频已保存到产物目录。',
        }
      } catch (error) {
        if (operation !== undefined) creative.release(operation)
        if (workClaim !== undefined && error instanceof CreativeError && error.code === 'USER_CANCELLED') {
          await settleVideoWorkPreparation(videoWorks, workClaim, true)
        }
        if (error instanceof VideoProjectError || error instanceof CreativeError) {
          const failure = { status: 'failed', code: error.code, message: error.message,
            ...error.code === 'INSUFFICIENT_BALANCE' && workClaim !== undefined
              ? { work_id: workClaim.workId, work_request_id: workClaim.requestId } : {} }
          return balanceStop?.result(failure) ?? failure
        }
        throw error
      } finally {
        if (operation === undefined && workClaim !== undefined) await settleVideoWorkPreparation(videoWorks, workClaim)
      }
    },
  }))
}
