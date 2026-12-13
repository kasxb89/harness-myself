/**
 * Generic pi-ai-backed implementation of the Harness LLM seam.
 *
 * Each resolution produces one **immutable** snapshot — the profiles plus a
 * `Models` collection holding the `Provider` each route built — and an
 * operation captures a whole snapshot before its first `await`. A
 * configuration change builds a *new* collection rather than mutating the one
 * in use, because `Models.streamSimple()` is lazy: it resolves the provider
 * when the stream is first consumed, which is after the credential await, so a
 * mutated collection would let a request that started under one configuration
 * finish under another — or fail with a provider that no longer exists. This is
 * what makes the seam's per-step call freeze (`llm.prepareCall()`) hold all the
 * way down: switching models mid-reply takes effect on the next step, never
 * inside the one in flight.
 *
 * A route naming a credential reference still resolves it through the harness
 * seam and passes it as the request's `apiKey` option, which pi-ai treats as
 * the highest-priority auth override — that is what keeps the fail-loud
 * reference semantics. Everything that override does not cover reaches pi-ai
 * through the collection's own auth: the credential store holds the records a
 * login wrote and a refresh rotates, and the auth context answers the ambient
 * questions a provider asks while resolving. Both are stable across snapshots,
 * so a configuration change rebuilds the collection without forgetting who is
 * signed in.
 *
 * @module dsh-llm-pi-ai/adapter
 */

import type {
  Api,
  AuthContext,
  CredentialStore,
  Model,
  Models,
  ModelThinkingLevel,
  MutableModels,
  SimpleStreamOptions,
  ThinkingLevel,
} from '@earendil-works/pi-ai'
import {
  attributionHeaders,
  cloneTextCapabilities, effectiveTextCapability, textCapabilityImageAvailable, textCapabilityRouteAvailable,
  contentHasImage,
  isAgentLoopRequest,
  LlmAdapter,
  LlmError,
  ReasoningEffortId,
  CONTEXT_WINDOW_EXCEEDED_CODE,
} from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  ImageAttachmentAccess,
  LlmModelInfo,
  LlmTextCapabilities,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  LlmTextReselectionProof,
  PreparedAdapterCall,
  ReasoningEffortId as ReasoningEffortIdType,
  ResolvedRetryPolicy,
  StreamChunk,
  ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import type { ResolvedPiAiProviderProfile } from './config.ts'
import { MANAGED_RESPONSES_MIN_OUTPUT_TOKENS, MAX_CAPACITY_TOKENS } from './catalog.ts'
import { clampMaxTokensToContext } from '@earendil-works/pi-ai/api/simple-options'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import { toPiContext } from './context.ts'
import { conversationUpdates, createModels, getSupportedThinkingLevels } from './models.ts'
import { toStreamChunks } from './stream.ts'
import { harnessBalanceRejected, harnessFetch } from './harness-fetch.ts'
import { observeTransportResponse, providerHttpFailure, providerTransportFailure } from './transport-failure.ts'
import type { HarnessModelConfigRequest } from './harness-account.ts'
import { gatewayReceipt, withGatewayReceipt, type GatewayReceipt } from './gateway-receipt.ts'

/**
 * Initially active declaration added to an Anthropic request whose projected
 * tools are all deferred, because Anthropic rejects a tool list without one.
 */
const ANTHROPIC_TOOL_UPDATE_PLACEHOLDER: ToolSchema = {
  name: 'DeferredToolPlaceholder',
  description: 'Reserved placeholder that keeps deferred tool loading active; never call this tool.',
  parameters: { type: 'object', properties: {} },
}

/** One resolution's frozen view: the profiles and the collection built from them. */
interface PiAiSnapshot {
  /** The resolved profiles this collection was built from, used as its identity. */
  profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /** Providers for exactly those profiles; never mutated once published. */
  models: Models
}

/** Constructor options for {@link PiAiAdapter}: the two resolution hooks the plugin owns. */
export interface PiAiAdapterOptions {
  /** Current validated profiles by provider route; called once per operation. */
  profiles: () => ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /** Await an owned catalog; returned IDs restrict the current profile, while undefined leaves other routes unchanged. */
  beforeListModels?: (provider: string) => Promise<readonly string[] | undefined>
  /**
   * Resolve the credential for one already-resolved profile; called once per
   * stream call and frozen for that call. `undefined` defers to the route's own
   * pi-ai auth, which for an installed catalog route is its provider-native
   * ambient discovery; the plugin allows that only for a profile naming no
   * credential at all, because a named reference that misses throws `LlmError`
   * `MISSING_CREDENTIAL` rather than falling back.
   */
  resolveApiKey: (provider: string, profile: ResolvedPiAiProviderProfile) => Promise<string | undefined>
  /** Live Host-owned authorization; persisted provider settings cannot supply this callback. */
  authorizeModelConfig?: (provider: string, request: HarnessModelConfigRequest) => Promise<boolean>
  /** Independent live Host-owned stale status; provider settings cannot grant this authority. */
  modelConfigStatus?: (provider: string, request: HarnessModelConfigRequest) => Promise<'current' | 'stale' | 'unavailable'>
  /**
   * How every collection this adapter builds resolves auth the request-level
   * `apiKey` override does not cover. Required rather than optional: a
   * collection built without them gets pi-ai's in-memory default store, which
   * is empty at every boot and discarded on every configuration change, so a
   * route whose only method is a login would report itself unconfigured on
   * every request no matter how often the human signed in.
   */
  auth: PiAiAuthInjection
  /** Resolve the optional durable attachment service at request time. */
  resolveAttachments?: () => AttachmentStore | undefined
  /** Bridge one attachment reference into the current model-tool execution world. */
  resolveImageAccess?: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
  /**
   * Observe one assistant history message degrading to provider-neutral
   * conversion because its stored replay state is unusable by this build.
   */
  onReplayDegrade?: (detail: { provider: string; model: string; reason: string }) => void
}

/** The two auth injectables a pi-ai collection is built with. */
export interface PiAiAuthInjection {
  /** Durable storage for credentials pi-ai itself writes: logins, and the refreshes it runs under its own lock. */
  credentials: CredentialStore
  /** Ambient lookups a provider performs while resolving its own auth. */
  authContext: AuthContext
}

/** Copy profile stream knobs into pi-ai's common option vocabulary. */
function profileOptions(
  profile: ResolvedPiAiProviderProfile,
  reasoning: ModelThinkingLevel | undefined,
  apiKey: string | undefined,
): SimpleStreamOptions {
  const enabledReasoning: ThinkingLevel | undefined = reasoning === 'off' ? undefined : reasoning
  return {
    ...apiKey === undefined ? {} : { apiKey },
    ...enabledReasoning === undefined ? {} : { reasoning: enabledReasoning },
    ...profile.thinkingBudgets === undefined ? {} : { thinkingBudgets: profile.thinkingBudgets },
    ...profile.cacheRetention === undefined ? {} : { cacheRetention: profile.cacheRetention },
    ...profile.transport === undefined ? {} : { transport: profile.transport },
    ...profile.timeoutMs === undefined ? {} : { timeoutMs: profile.timeoutMs },
    ...profile.websocketConnectTimeoutMs === undefined ? {} : { websocketConnectTimeoutMs: profile.websocketConnectTimeoutMs },
    // The agent recovery layer owns visible attempts; one adapter call is one SDK attempt.
    maxRetries: 0,
  }
}

/**
 * The profile default this exact model can actually take, for DESCRIBING it.
 * A configured level the model does not support yields none rather than
 * throwing: `resolveModel` builds the model catalog, and a catalog that fails
 * takes its whole provider out of every picker — so one mis-set profile field
 * would hide every model on the route, including the ones that support the
 * level. The request path still refuses, which is where a bad configuration
 * belongs: describing what a model can do must not fail because a deployment
 * asked it for something it cannot.
 * @param model - the resolved model descriptor.
 * @param effort - the profile's configured level, if any.
 * @returns the level when this model supports it, otherwise undefined.
 */
function describableReasoningLevel(
  model: Model<Api>,
  effort: ReasoningEffortIdType | ModelThinkingLevel | undefined,
): ModelThinkingLevel | undefined {
  if (effort === undefined) return undefined
  return getSupportedThinkingLevels(model).some(level => level === effort)
    ? effort as ModelThinkingLevel
    : undefined
}

/** Validate an explicit Harness/profile effort without invoking pi-ai's clamp. */
function resolveReasoningLevel(
  model: Model<Api>,
  effort: ReasoningEffortIdType | ModelThinkingLevel | undefined,
): ModelThinkingLevel | undefined {
  if (effort === undefined) return undefined
  const supported = getSupportedThinkingLevels(model)
  if (supported.some(level => level === effort)) return effort as ModelThinkingLevel
  throw new LlmError(
    `pi-ai provider "${model.provider}" model "${model.id}" does not support reasoning effort "${effort}"`,
    'UNSUPPORTED_REASONING_EFFORT',
  )
}

/**
 * Selectable reasoning efforts for one model, or nothing at all.
 *
 * A model that carries no reasoning metadata — every hand-declared one, and
 * every catalog model pi-ai marks as non-reasoning — is reported by pi-ai as
 * supporting the single level `off`. Passing that through would offer a control
 * that cannot do what it says: `off` is translated to *omitting* the reasoning
 * option, which for such a model is byte-for-byte the same request as naming no
 * effort — so a provider whose own default is to think would keep thinking with
 * `off` selected. Omitting `reasoning` entirely is the seam's way of saying the
 * capability is unavailable, which leaves the surface offering only the
 * provider's default.
 * @param model - the resolved model descriptor.
 * @param defaultLevel - the profile's configured effort, already validated.
 * @returns the `reasoning` field, or an empty object when none can be offered.
 */
function reasoningInfo(
  model: Model<Api>,
  defaultLevel: ModelThinkingLevel | undefined,
): Pick<LlmResolvedModelInfo, 'reasoning'> | Record<string, never> {
  if (!model.reasoning) return {}
  const levels = getSupportedThinkingLevels(model)
  return {
    reasoning: {
      efforts: levels.map(level => ({
        id: ReasoningEffortId(level),
        name: `${level.charAt(0).toUpperCase()}${level.slice(1)}`,
      })),
      ...defaultLevel === undefined ? {} : { defaultEffort: ReasoningEffortId(defaultLevel) },
    },
  }
}

/** Convert exactly the gateway's declared controls into selectable, opaque effort ids. */
function gatewayReasoningInfo(capabilities: LlmTextCapabilities): Pick<LlmResolvedModelInfo, 'reasoning'> | Record<string, never> {
  const alwaysOn = capabilities.reasoningMode === 'always_on'
  if (capabilities.reasoningMode !== 'configurable' && !alwaysOn) return {}
  const fields = capabilities.reasoningControls?.properties
  if (fields?.reasoning_effort !== undefined) {
    const field = fields.reasoning_effort
    const values = field.enum.filter(id => !alwaysOn || id !== 'none' && id !== 'off')
    return values.length === 0 ? {} : { reasoning: { efforts: values.map(id => ({ id: ReasoningEffortId(id), name: id })) } }
  }
  if (!alwaysOn && fields?.enable_thinking !== undefined) {
    return { reasoning: { efforts: [{ id: ReasoningEffortId('on'), name: 'On' }, { id: ReasoningEffortId('off'), name: 'Off' }] } }
  }
  return {}
}

/** Map a validated selection to the exact public gateway request field. */
function gatewayReasoningPayload(
  capabilities: LlmTextCapabilities, selected: ReasoningEffortIdType | undefined,
): Record<string, string | boolean> {
  if (selected === undefined) return {}
  const alwaysOn = capabilities.reasoningMode === 'always_on'
  if (capabilities.reasoningMode !== 'configurable' && !alwaysOn) throw new LlmError(
    '当前渠道没有可配置推理选项，请使用自动模式。', 'MODEL_CAPABILITY_REASONING_UNSUPPORTED')
  const properties = capabilities.reasoningControls?.properties
  if (properties?.reasoning_effort?.enum.includes(selected) && (!alwaysOn || selected !== 'none' && selected !== 'off')) {
    return { reasoning_effort: selected }
  }
  if (!alwaysOn && properties?.enable_thinking !== undefined && (selected === 'on' || selected === 'off')) {
    return { enable_thinking: selected === 'on' }
  }
  throw new LlmError('所选推理参数不属于当前渠道的可用值。', 'UNSUPPORTED_REASONING_EFFORT')
}

/** Exact SDK payload rewrite restricted to the two gateway-declared reasoning fields. */
function gatewayPayloadHook(controls: Readonly<Record<string, string | boolean>>): (payload: unknown) => unknown {
  return (payload) => {
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new LlmError('Invalid SDK reasoning payload', 'INVALID_REQUEST')
    const record = payload as Record<string, unknown>
    const { reasoning_effort: _effort, enable_thinking: _thinking, ...body } = record
    return { ...body, ...controls }
  }
}

/** Merge deployment headers while removing case-insensitive attribution collisions. */
function requestHeaders(headers: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const attribution = attributionHeaders()
  const reserved = new Set(Object.keys(attribution).map(name => name.toLowerCase()))
  reserved.add('x-yunshu-model-config-version')
  reserved.add('x-yunshu-text-retry')
  reserved.add('x-yunshu-text-attempt-id')
  return {
    ...Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !reserved.has(name.toLowerCase()))),
    ...attribution,
  }
}

/**
 * pi-ai-backed multi-provider adapter. Each operation reads the current
 * profiles, so a configuration change reaches the next request without a
 * restart; model descriptors come from the collection those profiles built.
 */
export class PiAiAdapter extends LlmAdapter {
  private snapshot: PiAiSnapshot | undefined

  constructor(private readonly config: PiAiAdapterOptions) {
    super()
  }

  /**
   * The snapshot for the current profiles. Resolution memoizes its result, so
   * an unchanged configuration is recognized by identity; a changed one gets a
   * brand-new collection, leaving any snapshot an operation already captured
   * untouched for as long as that operation holds it.
   */
  private current(): PiAiSnapshot {
    const profiles = this.config.profiles()
    if (this.snapshot?.profiles === profiles) return this.snapshot
    const models: MutableModels = createModels(this.config.auth)
    for (const profile of profiles.values()) {
      if (profile.piProvider !== undefined) models.setProvider(profile.piProvider)
    }
    this.snapshot = { profiles, models }
    return this.snapshot
  }

  /** The profile for one route within one snapshot, or the not-owned failure. */
  private profileOf(snapshot: PiAiSnapshot, provider: string): ResolvedPiAiProviderProfile {
    const profile = snapshot.profiles.get(provider)
    if (profile === undefined) {
      throw new LlmError(`pi-ai adapter does not own provider "${provider}"`, 'NO_ADAPTER')
    }
    return profile
  }

  /** The configured descriptor for one exact route/model pair within one snapshot. */
  private modelOf(snapshot: PiAiSnapshot, provider: string, model: string): Model<Api> {
    const profile = this.profileOf(snapshot, provider)
    const failure = profile.modelErrors.get(model)
      ?? (profile.piProvider === undefined ? profile.catalogError : undefined)
    if (failure !== undefined) throw new LlmError(failure, 'INVALID_CONFIG')
    const resolved = snapshot.models.getModel(provider, model)
    if (resolved === undefined) {
      throw new LlmError(`pi-ai provider "${provider}" has no configured model "${model}"`, 'UNKNOWN_MODEL')
    }
    return resolved
  }

  override providerInfo(provider: string): LlmProviderInfo {
    // The configured name, not the route key: `displayName` exists so a
    // deployment can label a route, and a label only the configuration surface
    // reads would leave every selector showing the raw key.
    return { id: provider, name: this.current().profiles.get(provider)?.displayName ?? provider }
  }

  override providerRetryPolicy(provider: string): ResolvedRetryPolicy | undefined {
    const profile = this.current().profiles.get(provider)
    if (profile === undefined) return undefined
    if (profile.modelConfigurations.size > 0 || profile.baseURL !== undefined && harnessFetch(profile.baseURL) !== undefined) {
      return { ...profile.retryPolicy, mode: 'normal', maxRetries: 0, retryableCodes: [] }
    }
    return profile.retryPolicy
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const allowed = await this.config.beforeListModels?.(provider)
    return await Promise.resolve().then(() => {
      const snapshot = this.current()
      const profile = this.profileOf(snapshot, provider)
      return snapshot.models.getModels(provider).filter(model => allowed === undefined || allowed.includes(model.id)).map((model) => {
        const textCapabilities = profile.textCapabilities.get(model.id)
        return {
          provider,
          id: model.id,
          name: model.name,
          inputModalities: [...model.input],
          ...textCapabilities === undefined ? {} : { textCapabilities: cloneTextCapabilities(textCapabilities) },
        }
      })
    })
  }

  override resolveModel(
    provider: string,
    model: string,
    _signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    return Promise.resolve().then(() => {
      const snapshot = this.current()
      return this.modelInfo(snapshot, provider, model)
    })
  }

  private modelInfo(snapshot: PiAiSnapshot, provider: string, model: string): LlmResolvedModelInfo {
    const profile = this.profileOf(snapshot, provider)
    const resolvedModel = this.modelOf(snapshot, provider, model)
    const textCapabilities = profile.textCapabilities.get(model)
    const defaultLevel = describableReasoningLevel(resolvedModel, effectiveTextCapability(textCapabilities, 'reasoning') === false ? 'off' : profile.reasoning)
    const maxOutputTokens = profile.managedMaxTokens.get(model)
    const limits = profile.limits.get(model)
    // Publish the default the SDK will choose so prepared requests can log it.
    // Installed-catalog and fallback capabilities alone remain provider-owned defaults.
    const defaultMaxTokens = profile.configuredMaxTokens.get(model) ?? maxOutputTokens
    return {
      provider,
      id: model,
      name: resolvedModel.name,
      inputModalities: [...resolvedModel.input],
      ...textCapabilities === undefined ? {} : { textCapabilities: cloneTextCapabilities(textCapabilities) },
      context: { contextWindow: resolvedModel.contextWindow },
      ...defaultMaxTokens === undefined ? {} : { defaultMaxTokens },
      ...maxOutputTokens === undefined ? {} : { maxOutputTokens },
      ...limits === undefined ? {} : { limits: {
        ...limits,
        platform: { ...limits.platform },
        ...limits.override === undefined ? {} : { override: { ...limits.override } },
      } },
      ...textCapabilities?.schemaVersion === 2 ? gatewayReasoningInfo(textCapabilities) : reasoningInfo(resolvedModel, defaultLevel),
      ...conversationUpdates(resolvedModel),
    }
  }

  override prepareCall(provider: string, model: string, _signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const snapshot = this.current()
    return Promise.resolve({
      model: this.modelInfo(snapshot, provider, model),
      stream: (options) => {
        if (snapshot.profiles.get(provider)?.modelConfigurations.has(model)
          && (options.provider !== provider || options.model !== model)) {
          throw new LlmError('Prepared model configuration cannot authorize another model or provider', 'MODEL_CONFIG_CHANGED')
        }
        return this.streamWithSnapshot(options, snapshot)
      },
    })
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.streamWithSnapshot(options, this.current())
  }

  private async * streamWithSnapshot(
    options: GenerateOptions,
    snapshot: PiAiSnapshot,
  ): AsyncIterable<StreamChunk> {
    if (options.stop !== undefined) {
      throw new LlmError('llm-pi-ai does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')
    }
    if (options.maxTokens !== undefined && (!Number.isSafeInteger(options.maxTokens)
      || options.maxTokens < 1 || options.maxTokens > MAX_CAPACITY_TOKENS)) {
      throw new LlmError(`maxTokens must be a positive integer no greater than ${MAX_CAPACITY_TOKENS}`, 'INVALID_REQUEST')
    }
    // One capture per stream call, taken before any await: the profile, the
    // model descriptor, and the collection all come from the same immutable
    // snapshot, and the credential freezes with them. A configuration change
    // mid-request builds a separate snapshot, so this request finishes under
    // the one it started with and the next call picks up the new one.
    const profile = this.profileOf(snapshot, options.provider)
    const declaredModel = this.modelOf(snapshot, options.provider, options.model)
    const textCapabilities = profile.textCapabilities.get(options.model)
    const maxOutputTokens = profile.managedMaxTokens.get(options.model)
    const requestedMaxTokens = options.maxTokens ?? profile.configuredMaxTokens.get(options.model)
    const maxTokens = requestedMaxTokens === undefined ? undefined
      : Math.min(requestedMaxTokens, maxOutputTokens ?? requestedMaxTokens)
    const model = textCapabilities === undefined ? declaredModel : { ...declaredModel,
      contextWindow: Math.min(declaredModel.contextWindow, textCapabilities.maxInputTokens + (maxTokens ?? declaredModel.maxTokens)),
    }
    if (!textCapabilityRouteAvailable(textCapabilities)) throw new LlmError(
      '当前渠道暂不可用，请稍后重试或切换模型。', 'MODEL_ROUTE_UNAVAILABLE')
    if (textCapabilities !== undefined) {
      if (!textCapabilityImageAvailable(textCapabilities)
        && options.messages.some(message => contentHasImage(message.content))) throw new LlmError(
        '当前渠道的图片输入暂不可用，请稍后重试或切换模型。', 'MODEL_CAPABILITY_INPUT_UNAVAILABLE')
      if (!textCapabilities.stream) throw new LlmError('This gateway model does not support the streaming adapter', 'MODEL_CAPABILITY_STREAM_UNSUPPORTED')
      if (effectiveTextCapability(textCapabilities, 'tools') === false && (options.tools?.length ?? 0) > 0) {
        throw new LlmError('This gateway model does not support tool declarations; choose a tool-capable model', 'MODEL_CAPABILITY_TOOLS_UNSUPPORTED')
      }
      if (effectiveTextCapability(textCapabilities, 'tools') === false && options.messages.some(message => message.role === 'tool'
        || message.content.some(block => block.type === 'tool-call' || block.type === 'tool-addition' || block.type === 'tool-removal'))) {
        throw new LlmError('This gateway model cannot continue tool history; choose a tool-capable model or start a plain text chat', 'MODEL_CAPABILITY_HISTORY_UNSUPPORTED')
      }
      if (options.messages.some(message => effectiveTextCapability(textCapabilities, 'vision') === false && contentHasImage(message.content)
        || message.content.some(block => block.type === 'file'))) {
        throw new LlmError('This gateway route rejects the image or unprojected file input', 'MODEL_CAPABILITY_INPUT_UNSUPPORTED')
      }
      if (effectiveTextCapability(textCapabilities, 'reasoning') === false && options.reasoningEffort !== undefined
        && options.reasoningEffort !== 'off' && options.reasoningEffort !== 'none') {
        throw new LlmError('This gateway model does not support reasoning controls', 'MODEL_CAPABILITY_REASONING_UNSUPPORTED')
      }
    }
    if (maxOutputTokens !== undefined && model.api === 'openai-responses'
      && maxTokens !== undefined && maxTokens < MANAGED_RESPONSES_MIN_OUTPUT_TOKENS) {
      throw new LlmError(`Responses cannot honor an output budget below ${MANAGED_RESPONSES_MIN_OUTPUT_TOKENS} tokens`, 'INVALID_REQUEST')
    }
    let receipt: GatewayReceipt | undefined
    const gatewayState: {
      transportStarted: boolean
      balanceRejected: boolean
      requestTimeout: boolean
      status: number | undefined
      textReselection: LlmTextReselectionProof | undefined
      modelConfigFailure: LlmError | undefined
      modelPriceFailure: LlmError | undefined
      textRetryFailure: LlmError | undefined
      transportFailure: LlmError | undefined
      httpFailure: LlmError | undefined
    } = {
      transportStarted: false, balanceRejected: false, requestTimeout: false, status: undefined,
      textReselection: undefined, modelConfigFailure: undefined,
      modelPriceFailure: undefined, textRetryFailure: undefined, transportFailure: undefined, httpFailure: undefined,
    }
    let hasOutput = false
    const captureReceipt = (headers: Headers): void => { receipt = gatewayReceipt(model.baseUrl, headers) }
    const rejectedWithoutSubmission = (proof: LlmTextReselectionProof): LlmError => new LlmError(
      '当前模型暂不可用，请稍后重试或切换模型。', 'MODEL_UNAVAILABLE_NOT_SUBMITTED', {
        ...gatewayState.status === undefined ? {} : { status: gatewayState.status },
        requestId: proof.requestId, textReselection: proof,
      },
    )
    const updates = conversationUpdates(model)
    // pi-ai collapses Anthropic tool updates without an initially active declaration.
    const tools = options.tools ?? []
    const needsPlaceholder = model.api === 'anthropic-messages' && updates.toolUpdate === 'in-history'
      && tools.every(tool => tool.deferLoading === true)
      && options.messages.some(message => message.role === 'developer'
        && message.content.some(block => block.type === 'tool-addition' || block.type === 'tool-removal'))
    const request = needsPlaceholder
      ? { ...options, tools: [ANTHROPIC_TOOL_UPDATE_PLACEHOLDER, ...tools] }
      : options
    const gatewayControls = textCapabilities?.schemaVersion === 2
      ? gatewayReasoningPayload(textCapabilities, options.reasoningEffort) : undefined
    const reasoning = gatewayControls !== undefined ? undefined : resolveReasoningLevel(
      model,
      effectiveTextCapability(textCapabilities, 'reasoning') === false ? 'off' : options.reasoningEffort ?? profile.reasoning,
    )
    const apiKey = await this.config.resolveApiKey(options.provider, profile)
    const modelConfiguration = profile.modelConfigurations.get(options.model)
    const authorizedConfig: HarnessModelConfigRequest | undefined = modelConfiguration === undefined ? undefined
      : Object.freeze({ baseURL: model.baseUrl, model: options.model, ...modelConfiguration })
    const guardedFetch = harnessFetch(model.baseUrl, async (response, proof) => {
      captureReceipt(response.headers)
      gatewayState.status = response.status
      gatewayState.textReselection = proof
      gatewayState.requestTimeout = response.status === 408
      gatewayState.balanceRejected = await harnessBalanceRejected(response)
    }, profile.managedLimitsScope === undefined ? undefined : { model: options.model, managedScope: profile.managedLimitsScope },
    authorizedConfig, authorizedConfig === undefined || this.config.authorizeModelConfig === undefined ? undefined
      : async () => await this.config.authorizeModelConfig?.(options.provider, authorizedConfig) === true,
    authorizedConfig === undefined ? undefined : () => this.config.modelConfigStatus?.(options.provider, authorizedConfig)
      ?? Promise.resolve('unavailable'))
    const requestFetch: typeof globalThis.fetch = async (input, init) => {
      gatewayState.transportStarted = true
      try {
        const response = await (guardedFetch ?? globalThis.fetch)(input, init)
        gatewayState.httpFailure = providerHttpFailure(response.status)
        return observeTransportResponse(response, (failure) => { gatewayState.transportFailure = failure })
      }
      catch (error) {
        if (error instanceof LlmError && ['MODEL_CONFIG_CHANGED', 'MODEL_CONFIG_CONFIRMATION_UNAVAILABLE',
          'MODEL_PREPARATION_CHANGED'].includes(error.code)) {
          gatewayState.modelConfigFailure = error
        } else if (error instanceof LlmError && error.code === 'REQUEST_NOT_SUBMITTED') {
          gatewayState.textRetryFailure = error
        } else if (error instanceof LlmError && error.code === 'MODEL_PRICE_UNAVAILABLE') {
          gatewayState.modelPriceFailure = error
        } else gatewayState.transportFailure = providerTransportFailure(error)
        throw error
      }
    }
    if (maxOutputTokens !== undefined && model.api === 'openai-responses' && model.provider === 'openai'
      && model.baseUrl === 'https://api.openai.com/v1' && (apiKey === undefined || !apiKey.startsWith('sk-'))) {
      throw new LlmError('Managed Responses output limits require an explicit OpenAI API key; ChatGPT sign-in omits the output limit', 'UNSUPPORTED_OPTION')
    }

    const consumer = new AbortController()
    const upstream = options.signal === undefined
      ? consumer.signal
      : AbortSignal.any([options.signal, consumer.signal])
    const streamIdleTimeoutMs = profile.streamIdleTimeoutMs
    using watchdog = idleWatchdog(upstream, streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')

    try {
      const containsImage = options.messages.some(message => contentHasImage(message.content))
      if (containsImage && !model.input.includes('image')) {
        throw new LlmError(`pi-ai model "${model.id}" does not support image input`, 'UNSUPPORTED_CONTENT')
      }
      const attachments = containsImage ? this.config.resolveAttachments?.() : undefined
      if (containsImage && attachments === undefined) {
        throw new LlmError('pi-ai image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
      }
      const onReplayDegrade = (reason: string): void => {
        this.config.onReplayDegrade?.({ provider: options.provider, model: options.model, reason })
      }
      const readThreshold = authorizedConfig !== undefined && model.api === 'openai-completions'
        ? profile.repeatedToolResultMinBytes : undefined
      const context = attachments === undefined
        ? toPiContext(request, undefined, onReplayDegrade, readThreshold)
        : await toPiContext({ ...request, signal: watchdog.signal }, {
          attachments,
          resolveImageAccess: ref => this.config.resolveImageAccess?.(attachments, ref),
          maxRequestImageBytes: profile.maxRequestImageBytes,
          ...profile.historicalImageSoftBudgetBytes === undefined ? {} : {
            historicalImageSoftBudgetBytes: profile.historicalImageSoftBudgetBytes,
          },
          requestImagePolicy: {
            maxPixels: profile.requestImagePixelBudget,
            maxBytes: profile.requestImageMaxBytes,
          },
        }, onReplayDegrade, readThreshold)
      if (maxOutputTokens !== undefined && model.api === 'openai-responses'
        && clampMaxTokensToContext(model, normalizeContext(context), maxTokens ?? model.maxTokens) < MANAGED_RESPONSES_MIN_OUTPUT_TOKENS) {
        throw new LlmError('The current Responses history leaves less than the minimum output budget', CONTEXT_WINDOW_EXCEEDED_CODE)
      }
      const events = snapshot.models.streamSimple(model, context, {
        ...profileOptions(profile, reasoning, apiKey),
        ...gatewayControls === undefined ? {} : { onPayload: gatewayPayloadHook(gatewayControls) },
        ...options.temperature === undefined ? {} : { temperature: options.temperature },
        ...maxTokens === undefined ? {} : { maxTokens },
        ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
        signal: watchdog.signal,
        fetch: requestFetch,
        onResponse: (response) => { captureReceipt(new Headers(response.headers)) },
        // Profile headers are deployment-owned; attribution names are
        // Harness-owned and therefore win collisions.
        headers: requestHeaders(profile.headers),
      })
      const iterator = toStreamChunks(events, model.contextWindow, options.signal, model.id)[Symbol.asyncIterator]()
      let exhausted = false
      try {
        while (true) {
          const result = await watchdog.next(iterator)
          if (result.done) {
            exhausted = true
            return
          }
          const chunk = result.value
          // pi-ai synthesizes all-zero usage even for an HTTP rejection.
          if (chunk.type === 'usage' && (gatewayState.textReselection !== undefined || gatewayState.modelConfigFailure !== undefined || gatewayState.textRetryFailure !== undefined) && !hasOutput
            && Object.values(chunk.usage).every(value => value === 0)) continue
          if (chunk.type !== 'finish') hasOutput = true
          if (chunk.type === 'finish' && chunk.reason.kind === 'error' && gatewayState.modelConfigFailure !== undefined
            && !options.signal?.aborted && !watchdog.signal.aborted) {
            yield withGatewayReceipt({ ...chunk, reason: { kind: 'error', failure: gatewayState.modelConfigFailure.failure } }, receipt)
          } else if (chunk.type === 'finish' && chunk.reason.kind === 'error' && gatewayState.textRetryFailure !== undefined
            && !hasOutput && !options.signal?.aborted && !watchdog.signal.aborted) {
            yield withGatewayReceipt({ ...chunk, reason: { kind: 'error', failure: gatewayState.textRetryFailure.failure } }, receipt)
          } else if (chunk.type === 'finish' && chunk.reason.kind === 'error' && gatewayState.modelPriceFailure !== undefined
            && !options.signal?.aborted && !watchdog.signal.aborted) {
            yield withGatewayReceipt({ ...chunk, reason: { kind: 'error', failure: gatewayState.modelPriceFailure.failure } }, receipt)
          } else if (chunk.type === 'finish' && chunk.reason.kind === 'error' && gatewayState.textReselection !== undefined
            && !hasOutput && !options.signal?.aborted && !watchdog.signal.aborted) {
            yield withGatewayReceipt({ ...chunk, reason: { kind: 'error', failure: rejectedWithoutSubmission(gatewayState.textReselection).failure } }, receipt)
          } else if (chunk.type === 'finish' && chunk.reason.kind === 'error' && gatewayState.requestTimeout && !options.signal?.aborted) {
            yield withGatewayReceipt({ ...chunk, reason: { kind: 'error', failure: {
              code: 'HTTP_REQUEST_TIMEOUT', status: 408,
              message: '请求超时，提交状态未确认。',
            } } }, receipt)
          } else if (chunk.type === 'finish' && chunk.reason.kind === 'error' && gatewayState.balanceRejected && !options.signal?.aborted) {
            yield withGatewayReceipt({ ...chunk, reason: { kind: 'error', failure: { code: 'INSUFFICIENT_BALANCE', message: '余额不足，请充值' } } }, receipt)
          } else if (chunk.type === 'finish' && chunk.reason.kind === 'error' && gatewayState.transportFailure !== undefined
            && !options.signal?.aborted && !watchdog.signal.aborted) {
            yield withGatewayReceipt({ ...chunk, reason: { kind: 'error', failure: gatewayState.transportFailure.failure } }, receipt)
          } else if (chunk.type === 'finish' && chunk.reason.kind === 'error' && gatewayState.httpFailure !== undefined
            && !options.signal?.aborted && !watchdog.signal.aborted) {
            const failure = ['PI_AI_ERROR', 'TRANSPORT', 'STREAM_CLOSED', 'TIMEOUT'].includes(chunk.reason.failure.code)
              ? gatewayState.httpFailure.failure
              : { ...chunk.reason.failure, ...gatewayState.httpFailure.failure.status === undefined
                ? {} : { status: gatewayState.httpFailure.failure.status } }
            yield withGatewayReceipt({ ...chunk, reason: { kind: 'error', failure } }, receipt)
          } else yield chunk.type === 'finish' ? withGatewayReceipt(chunk, receipt) : chunk
        }
      } finally {
        if (!exhausted) {
          consumer.abort('pi-ai stream consumer stopped')
          // A demand the deadline abandoned can stay pending forever, and this
          // generator queues its return behind it; the abort above owns SDK termination.
          /* v8 ignore next -- the detached drain only rejects while unwinding an abandoned stream. */
          void iterator.return(undefined).catch(() => {})
        }
      }
    } catch (error: unknown) {
      let failure: LlmError
      let observedRequestFailure = false
      if (gatewayState.modelConfigFailure !== undefined && !options.signal?.aborted && !watchdog.signal.aborted) {
        failure = gatewayState.modelConfigFailure
      } else if (gatewayState.textRetryFailure !== undefined && !hasOutput && !options.signal?.aborted && !watchdog.signal.aborted) {
        failure = gatewayState.textRetryFailure
      } else if (gatewayState.modelPriceFailure !== undefined && !options.signal?.aborted && !watchdog.signal.aborted) {
        failure = gatewayState.modelPriceFailure
      } else if (gatewayState.textReselection !== undefined && !hasOutput && !options.signal?.aborted && !watchdog.signal.aborted) {
        failure = rejectedWithoutSubmission(gatewayState.textReselection)
      } else if (gatewayState.requestTimeout && !options.signal?.aborted) {
        failure = new LlmError('请求超时，提交状态未确认。', 'HTTP_REQUEST_TIMEOUT', { status: 408, cause: error })
        observedRequestFailure = true
      } else if (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined) {
        failure = new LlmError(`pi-ai stream idle timeout after ${streamIdleTimeoutMs}ms`, 'TIMEOUT', { cause: error })
        observedRequestFailure = true
      } else if (options.signal?.aborted) {
        failure = new LlmError('pi-ai request aborted by caller', 'ABORTED', { cause: error })
      } else if (gatewayState.balanceRejected) failure = new LlmError('余额不足，请充值', 'INSUFFICIENT_BALANCE', { cause: error })
      else if (gatewayState.transportFailure !== undefined) {
        failure = gatewayState.transportFailure
        observedRequestFailure = true
      } else if (error instanceof LlmError && error.code === 'STREAM_CLOSED') {
        failure = gatewayState.httpFailure === undefined ? error : new LlmError(gatewayState.httpFailure.message,
          gatewayState.httpFailure.code, { ...gatewayState.httpFailure.failure, cause: error })
        observedRequestFailure = true
      } else if (error instanceof LlmError) failure = error
      else if (gatewayState.httpFailure !== undefined) {
        failure = new LlmError(gatewayState.httpFailure.message,
          gatewayState.httpFailure.code, { ...gatewayState.httpFailure.failure, cause: error })
        observedRequestFailure = true
      } else if (receipt !== undefined) failure = new LlmError(error instanceof Error ? error.message : String(error), 'UNKNOWN', { cause: error })
      else throw error
      // Agent recovery consumes terminal request outcomes, not escaped SDK throws.
      // Other callers and unobserved defects retain their existing throw behavior.
      if (receipt === undefined && !(isAgentLoopRequest(options) && gatewayState.transportStarted
        && observedRequestFailure)) throw failure
      yield withGatewayReceipt({ type: 'finish', reason: { kind: options.signal?.aborted ? 'aborted' : 'error', failure: failure.failure } }, receipt)
    } finally {
      consumer.abort('pi-ai stream consumer stopped')
    }
  }
}
