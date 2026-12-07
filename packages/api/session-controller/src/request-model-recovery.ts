/** Owned managed text retries with capped backoff and proved same-human model recovery. */
import { setTimeout as delay } from 'node:timers/promises'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type { Agent, RequestErrorAction } from '@deepseek-ai/dsh-agent'
import { LlmError, isAgentLoopRequest, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-token-meter'
import { ApiSessionAgentController, hasApiSessionSubagentOwner } from './agent.ts'
import { awaitPromptModel, recoverPromptModel, refreshPromptModelConfiguration } from './prompt-model.ts'
import type {} from './peer-projection.ts'

interface AttemptOwner {
  readonly turn: number
  readonly step: number
  readonly provider: string
  readonly model: string
  readonly owner: string | undefined
  readonly managedScope: string | undefined
  readonly selectionRevision: number
  readonly reasoningEffort: string | undefined
  used: boolean
  retries: number
}

/** Automatic recovery of an ordinary managed chat step with capped exponential backoff. */
export interface ManagedTextRetryConfig {
  /** Optional finite recovery-action limit per step; omitted keeps retrying transient failures, zero retains proved-refusal recovery. */
  readonly maxRetries?: number
  /** Positive integral initial exponential-backoff delay in milliseconds (default 1000). */
  readonly initialDelayMs?: number
  /** Positive integral maximum delay, at least the initial delay (default 10000). */
  readonly maxDelayMs?: number
}

interface RecoveryGuard {
  readonly turn: number
  readonly step: number
  readonly model: string
  readonly provider: string
  readonly owner: string
  readonly managedScope: string
  readonly selectionRevision: number
  readonly reasoningEffort: string | undefined
  readonly humanId: string
  readonly humanSeq: number
}

const TRANSIENT_TEXT_CODES = [
  'TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'UPSTREAM_ERROR', 'SERVER', 'SERVER_BUSY', 'HTTP_REQUEST_TIMEOUT', 'EMPTY_RESPONSE',
]

/**
 * Register product-gateway recovery on the existing failed-attempt hook.
 * Receipts govern model reassembly; only typed transient text failures enter automatic retry.
 * @param ctx - Session Controller owner, including its lifetime and account-binding event.
 * @param agents - Session-local model selection owner; global defaults are never saved here.
 * @param config - Capped backoff and optional same-step recovery budget; zero preserves receipt-only recovery.
 */
export function registerRequestModelRecovery(ctx: Context, agents: ApiSessionAgentController, config: ManagedTextRetryConfig = {}): void {
  const maxRetries = config.maxRetries
  const backoff = { initialDelayMs: config.initialDelayMs ?? 1000, maxDelayMs: config.maxDelayMs ?? 10000 }
  const policy = resolveRetryPolicy(maxRetries === undefined ? { mode: 'always', backoff }
    : { mode: 'normal', maxRetries, retryableCodes: [...TRANSIENT_TEXT_CODES, 'RATE_LIMIT', 'REQUEST_NOT_SUBMITTED'], backoff },
  'session-controller.managedTextRetry')
  const attempts = new WeakMap<Agent, AttemptOwner>()
  const guards = new WeakMap<Agent, RecoveryGuard>()
  const active = new Set<Promise<RequestErrorAction>>()
  const preparations = new Set<Promise<void>>()
  const lifetime = new AbortController()
  const ownerFiber = ctx.fiber
  ctx.on('internal/status', (fiber) => {
    if (fiber === ownerFiber && fiber.state === FiberState.UNLOADING) lifetime.abort(new Error('Session model recovery unloading'))
  })
  const owner = (): string | undefined => ctx.waterfall('api-session/prompt-owner', () => undefined)

  function assertGuard(agent: Agent, guard: RecoveryGuard, signal: AbortSignal, incomingStep?: number): void {
    signal.throwIfAborted()
    const authority = ctx.sessionProjections.stateOf(agent.session, 'peerSessionRelay')
    const attempt = attempts.get(agent)
    const step = incomingStep ?? attempt?.step
    if (guard.owner !== owner() || authority?.open !== true || authority.turn !== guard.turn
      || attempt?.turn !== guard.turn || step === undefined || step < guard.step) {
      throw new LlmError('会话或登录账号已变化，本次不再提交。', 'ABORTED')
    }
    // A later step owns normal model selection and admission. Recovery freezes
    // only its failed step; the account and lifetime still belong to this turn.
    if (step > guard.step) return
    const selection = agents.selectionFor(agent)
    const current = selection.current
    if (selection.revision !== guard.selectionRevision || current.provider !== guard.provider
      || current.model !== guard.model || current.reasoningEffort !== guard.reasoningEffort
      || authority.human?.id !== guard.humanId || authority.human.seq !== guard.humanSeq) {
      throw new LlmError('会话、登录账号或模型选择已变化，本次不再提交。', 'ABORTED')
    }
  }

  ctx.on('agent/request', async ({ agent, turn, step, signal }, next) => {
    const guard = guards.get(agent)
    if (guard !== undefined && guard.turn !== turn) guards.delete(agent)
    else if (guard !== undefined) assertGuard(agent, guard, AbortSignal.any([signal, lifetime.signal]), step)
    const capturedOwner = owner()
    const selection = agents.selectionFor(agent)
    const selectionRevision = selection.revision
    const reasoningEffort = selection.current.reasoningEffort
    const config = await next()
    const model = await ctx.llm.resolveModelInfo(config.provider, config.model, signal).catch(() => undefined)
    const previous = attempts.get(agent)
    attempts.set(agent, {
      turn, step, provider: config.provider, model: config.model, owner: capturedOwner,
      managedScope: model?.limits?.managedScope,
      selectionRevision, reasoningEffort,
      used: previous?.turn === turn && previous.used,
      retries: previous?.turn === turn && previous.step === step ? previous.retries : 0,
    })
    if (guards.get(agent)?.turn !== turn) guards.delete(agent)
    return config
  })

  async function retryText(
    payload: Parameters<import('@deepseek-ai/cordis').Events['agent/request-error']>[0],
    next: () => Promise<RequestErrorAction>,
    captured: AttemptOwner,
  ): Promise<RequestErrorAction> {
    const { agent, turn, step, provider, model, signal } = payload
    const combined = AbortSignal.any([signal, lifetime.signal])
    if (combined.aborted || maxRetries === 0 || maxRetries !== undefined && captured.retries >= maxRetries
      || model === undefined || captured.turn !== turn || captured.step !== step
      || captured.provider !== provider || captured.model !== model || captured.managedScope === undefined
      || captured.owner === undefined || captured.owner === 'signed-out'
      || hasApiSessionSubagentOwner(ctx, agent.session, agent) || ctx.get('tokenMeter') === undefined) return
    const authority = ctx.sessionProjections.stateOf(agent.session, 'peerSessionRelay')
    if (authority?.open !== true || authority.turn !== turn || authority.human === undefined) return
    const guard: RecoveryGuard = {
      turn, step, provider, model, owner: captured.owner, managedScope: captured.managedScope,
      selectionRevision: captured.selectionRevision, reasoningEffort: captured.reasoningEffort,
      humanId: authority.human.id, humanSeq: authority.human.seq,
    }
    assertGuard(agent, guard, combined)
    captured.retries += 1
    const previousPolicy = payload.retryPolicy
    const previousSignal = payload.signal
    // The existing executor owns durable countdown events and its cancellable wait.
    // Its fixed policy key cannot reset the budget when transient codes change.
    payload.retryPolicy = policy
    payload.signal = combined
    let action: RequestErrorAction
    try { action = await next() } finally {
      payload.retryPolicy = previousPolicy
      payload.signal = previousSignal
    }
    assertGuard(agent, guard, combined)
    if (action?.kind !== 'retry' || action.reassemble === true) return
    guards.set(agent, guard)
    return { kind: 'retry', signal: lifetime.signal }
  }

  async function recover(
    payload: Parameters<import('@deepseek-ai/cordis').Events['agent/request-error']>[0],
    next: () => Promise<RequestErrorAction>,
  ): Promise<RequestErrorAction> {
    const { agent, turn, step, provider, model, failure, hasOutput, signal } = payload
    const captured = attempts.get(agent)
    const transient = TRANSIENT_TEXT_CODES.includes(failure.code) || failure.code === 'RATE_LIMIT' && failure.status === 429
    if (maxRetries !== 0 && transient) {
      return captured?.managedScope === undefined ? next() : retryText(payload, next, captured)
    }
    const temporaryRefusal = failure.code === 'REQUEST_NOT_SUBMITTED' && failure.textRetry !== undefined
    const preparationChanged = failure.code === 'MODEL_PREPARATION_CHANGED' && failure.modelPreparationChange !== undefined
    const configurationChanged = preparationChanged || failure.code === 'MODEL_CONFIG_CHANGED' && failure.modelConfigChange !== undefined
    const proof = temporaryRefusal ? failure.textRetry : preparationChanged ? failure.modelPreparationChange
      : configurationChanged ? failure.modelConfigChange
        : failure.code === 'MODEL_UNAVAILABLE_NOT_SUBMITTED'
          ? failure.textReselection : undefined
    if (proof === undefined) return next()
    const combined = AbortSignal.any([signal, lifetime.signal])
    if (combined.aborted || hasOutput !== false || model === undefined || captured === undefined
      || captured.used && !(temporaryRefusal && maxRetries !== 0)
      || captured.turn !== turn || captured.step !== step || captured.provider !== provider || captured.model !== model
      || proof.model !== model
      || (preparationChanged ? failure.status !== undefined || failure.requestId !== undefined
        : !('requestId' in proof) || proof.requestId !== failure.requestId
          || (temporaryRefusal ? failure.status !== (failure.textRetry.reason === 'rate_limited' ? 429 : 503)
            : configurationChanged ? failure.status !== 400 : failure.status !== 400 && failure.status !== 503))
      || proof.origin !== 'https://8.133.202.230' || proof.managedScope !== captured.managedScope
      || captured.owner === undefined || captured.owner === 'signed-out' || captured.owner !== owner()
      || hasApiSessionSubagentOwner(ctx, agent.session, agent)) return
    if (temporaryRefusal && maxRetries !== 0) return retryText(payload, next, captured)
    if (maxRetries !== undefined && maxRetries > 0 && captured.retries >= maxRetries) return
    const meter = ctx.get('tokenMeter')
    if (meter === undefined) return
    const capturedOwner = captured.owner
    const authority = ctx.sessionProjections.stateOf(agent.session, 'peerSessionRelay')
    if (authority === undefined) throw new Error('api-session: required peerSessionRelay projection is not registered')
    if (!authority.open || authority.turn !== turn || authority.human === undefined) return
    const human = authority.human
    const assertCurrent = (): void => {
      combined.throwIfAborted()
      if (captured.owner !== owner()) throw new LlmError('登录账号已变化，本次不再提交。', 'ABORTED')
    }
    assertCurrent()
    const selection = agents.selectionFor(agent)
    const current = selection.current
    const revision = selection.revision
    // An explicit selection made while HTTP was pending owns the next request.
    if (current.provider !== provider || current.model !== model || revision !== captured.selectionRevision
      || current.reasoningEffort !== captured.reasoningEffort) return
    captured.used = true
    if (maxRetries !== 0) captured.retries += 1
    try {
      const constraints: Omit<import('./prompt-model.ts').PromptModelRecoveryConstraints, 'confirmedUnavailable'> = {
        managedScope: proof.managedScope,
        inputPressure: (selected, target) => {
          const tools = agent.session.requestHeader()?.tools
          const output = target.maxOutputTokens ?? target.defaultMaxTokens
          return meter.measure(agent.session, { config: { ...selected, ...output === undefined ? {} : { maxTokens: output } },
            ...tools === undefined ? {} : { tools } }).totalTokens
        },
        requireTools: (agent.session.requestHeader()?.tools?.length ?? 0) > 0,
      }
      if (temporaryRefusal) {
        const policy = payload.retryPolicy
        if (policy === undefined) return
        await delay(Math.min(policy.initialDelayMs, policy.maxDelayMs), undefined, { signal: combined })
        assertCurrent()
      }
      const replacement = temporaryRefusal ? current : configurationChanged
        ? await refreshPromptModelConfiguration(ctx, current, agent.session.deriveMessages(), combined, assertCurrent, constraints)
          .then(() => current)
        : await awaitPromptModel(recoverPromptModel(ctx, current, [], agent.session.deriveMessages(), combined, assertCurrent, {
          ...constraints, confirmedUnavailable: { provider, model },
        }), combined)
      assertCurrent()
      if (replacement === undefined) return
      return await awaitPromptModel(agents.serializeImageAdmission(agent, (): RequestErrorAction => {
        assertCurrent()
        const latest = selection.current
        if (revision !== selection.revision || latest.provider !== current.provider || latest.model !== current.model
          || latest.reasoningEffort !== current.reasoningEffort) return
        if (!configurationChanged && !temporaryRefusal) agents.selectForNextRequest(agent, replacement)
        guards.set(agent, { ...replacement, turn, step, owner: capturedOwner, managedScope: proof.managedScope,
          selectionRevision: selection.revision, reasoningEffort: selection.current.reasoningEffort,
          humanId: human.id, humanSeq: human.seq,
        })
        return { kind: 'retry', reassemble: true, signal: lifetime.signal }
      }), combined)
    } catch (error) {
      if (signal.aborted || lifetime.signal.aborted) return
      if (error instanceof LlmError && ['TRANSPORT', 'NETWORK', 'NETWORK_DNS', 'NETWORK_TLS', 'TIMEOUT', 'HTTP_REQUEST_TIMEOUT', 'AUTH',
        'ACCOUNT_SIGNED_OUT', 'RATE_LIMIT', 'SERVER', 'ABORTED', 'UNSUPPORTED_REASONING_EFFORT',
        'CONTEXT_WINDOW_EXCEEDED', 'MODEL_RESELECTION_CAPACITY'].includes(error.code)) throw error
      throw new LlmError(configurationChanged ? '模型配置已更新，但暂时无法安全继续；原输入已保留，请稍后重试。'
        : '当前暂无可用且容量兼容的文本模型，请稍后重试；原输入已保留。',
      configurationChanged ? 'MODEL_CONFIG_REFRESH_UNAVAILABLE' : 'MODEL_RESELECTION_UNAVAILABLE', { cause: error })
    }
  }

  ctx.on('llm/stream', async function* (request, next) {
    if (!isAgentLoopRequest(request)) { yield* next(); return }
    const agent = ctx.agents.currentInitiator()
    const guard = agent === undefined ? undefined : guards.get(agent)
    if (guard === undefined || agent === undefined) {
      yield* next(); return
    }
    const combined = request.signal === undefined ? lifetime.signal : AbortSignal.any([request.signal, lifetime.signal])
    assertGuard(agent, guard, combined)
    if (attempts.get(agent)?.step !== guard.step) { yield* next(); return }
    const preparation = (async () => {
      assertGuard(agent, guard, combined)
      if (request.provider !== guard.provider || request.model !== guard.model) {
        throw new LlmError('模型路由已变化，本次不再提交。', 'ABORTED')
      }
      const target = await ctx.llm.resolveModelInfo(request.provider, request.model, combined)
      const meter = ctx.get('tokenMeter')
      const output = request.maxTokens
      const prepared = agent.session.requestContext()
      const preparedWindow = prepared?.provider === request.provider && prepared.model === request.model
        ? prepared.contextWindow : undefined
      const pressure = meter?.measure(agent.session).totalTokens
      if (target.limits?.managedScope !== guard.managedScope || target.context === undefined || preparedWindow === undefined
        || output !== undefined && target.maxOutputTokens !== undefined && output > target.maxOutputTokens
        || pressure === undefined || pressure > Math.min(preparedWindow, target.context.contextWindow)
        || pressure > (target.textCapabilities?.maxInputTokens ?? Number.POSITIVE_INFINITY)) {
        throw new LlmError('原输入超出替代模型的可用容量，本次未发送；原内容已保留。', 'MODEL_RESELECTION_CAPACITY')
      }
      assertGuard(agent, guard, combined)
    })()
    preparations.add(preparation)
    try { await preparation } finally { preparations.delete(preparation) }
    assertGuard(agent, guard, combined)
    yield* next()
  }, { prepend: true })

  ctx.on('agent/request-error', (payload, next) => {
    if (lifetime.signal.aborted) return Promise.resolve<RequestErrorAction>(undefined)
    const operation = recover(payload, next).finally(() => { active.delete(operation) })
    active.add(operation)
    return operation
  }, { prepend: true })
  ctx.effect(() => async () => {
    lifetime.abort(new Error('Session model recovery disposed'))
    await Promise.allSettled([...active, ...preparations])
  }, 'session-controller: drain model recovery')
}
