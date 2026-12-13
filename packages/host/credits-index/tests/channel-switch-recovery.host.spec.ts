/** Same-model recovery after a captured Go pre-billing configuration refusal. */
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, { LlmError } from '@deepseek-ai/dsh-llm'
import * as Retry from '@deepseek-ai/dsh-llm-retry'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai/src/adapter.ts'
import { resolveProfiles, type PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai/src/config.ts'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import SessionController from '@deepseek-ai/dsh-api-session-controller'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { memoryAuth } from '../../../llm/llm-pi-ai/tests/auth-double.ts'
import { textEvents } from '../../../llm/llm-pi-ai/tests/mock-server.ts'
import { createSessionTestRemote } from '../../../api/session-controller/tests/test-remote.ts'
import { registerProductTextModelPolicy } from '../src/text-model-policy.ts'

const model = 'yunshu-flash', scope = 'synthetic-channel-switch-account'
const baseURL = 'https://8.133.202.230/harness/v1'
const first = brandString<Branded<'ModelConfigVersion'>>('a'.repeat(64))
const second = brandString<Branded<'ModelConfigVersion'>>('b'.repeat(64))
const captured: unknown = JSON.parse(readFileSync(new URL('../../../llm/llm-pi-ai/tests/fixtures/model-config-go-http.json', import.meta.url), 'utf8'))
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected Go fixture record')
  return value as Record<string, unknown>
}
if (!Array.isArray(captured)) throw new Error('Expected captured Go cases')
const refusal = captured.map(record).find(value => value.name === 'stale-text')
if (refusal === undefined) throw new Error('Missing captured stale-text response')
const capturedBody = record(refusal.body)
const capturedHeaders = record(refusal.headers)

interface Options {
  readonly rejection?: 'missing-proof' | 'repeat' | 'timeout' | 'timeout-once' | 'unconfirmed-success'
  readonly refresh?: 'unchanged' | 'removed' | 'wrong-scope' | 'small-window' | 'no-tools'
  readonly changeOwner?: boolean
  readonly reselect?: boolean
  readonly refreshFailure?: string
  readonly localPreparation?: 'stale' | 'unavailable' | 'repeat'
  readonly followup?: boolean
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function harness(options: Options = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(Retry)
  await ctx.plugin(TokenMeter)
  registerProductTextModelPolicy(ctx, { revision: () => 1 })
  let owner = 'synthetic-original-owner'
  ctx.on('api-session/prompt-owner', () => owner)
  let conflicted = false, refreshed = false, refreshes = 0
  const profile = (): PiAiProviderProfile => ({
    api: 'openai-completions', baseURL, apiKeyEnv: 'SYNTHETIC', managedLimitsScope: scope,
    compat: { maxTokensField: 'max_tokens', supportsStore: false, supportsDeveloperRole: false },
    retryPolicy: { mode: 'always' },
    models: [{ id: model, managedLimits: {
      scope: refreshed && options.refresh === 'wrong-scope' ? 'synthetic-other-account' : scope,
      modelConfigVersion: refreshed && options.refresh !== 'unchanged' ? second : first,
      contextWindow: refreshed && options.refresh === 'small-window' ? 16 : refreshed ? 65536 : 131072,
      maxTokens: refreshed && options.refresh === 'small-window' ? 8 : refreshed ? 4096 : 8192,
      textCapabilities: { schemaVersion: 2, revision: refreshed ? 'new' : 'old', tools: !(refreshed && options.refresh === 'no-tools'),
        vision: false, reasoning: false, stream: true, maxInputTokens: refreshed && options.refresh === 'small-window' ? 8 : 65536,
        verification: { tools: 'supported', vision: 'unsupported', reasoning: 'unsupported' } },
    } }],
  })
  let profiles = resolveProfiles({ product: profile() })
  let localChecks = 0
  const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => 'synthetic-key', auth: memoryAuth(),
    authorizeModelConfig: async (_provider, request) => {
      if (owner !== 'synthetic-original-owner') return false
      if (options.localPreparation === undefined) return true
      if (++localChecks === 1) {
        // A normal same-account directory refresh wins after this call prepared A.
        conflicted = true
        refreshed = true
        profiles = resolveProfiles({ product: profile() })
        if (options.changeOwner) owner = 'synthetic-replacement-owner'
        return false
      }
      return options.localPreparation !== 'repeat' && request.modelConfigVersion === second
    },
    modelConfigStatus: async () => owner !== 'synthetic-original-owner' || options.localPreparation === 'unavailable'
      ? 'unavailable' : 'stale',
    beforeListModels: async () => {
      if (!conflicted) return [model]
      refreshes++
      if (options.refreshFailure !== undefined) throw LlmError.fromFailure({ message: 'synthetic metadata failure', code: options.refreshFailure })
      refreshed = true
      profiles = resolveProfiles({ product: profile() })
      return options.refresh === 'removed' ? [] : [model]
    } })
  ctx.llm.registerAdapter(['product'], adapter)
  ctx.tools.register(defineContentToolFixture({ name: 'echo', description: 'echo', parameters: {},
    async execute() { return [{ type: 'text', text: 'echo' }] } }))
  let mounted: Awaited<ReturnType<typeof createSessionTestRemote>> | undefined
  const mount = Object.assign(async (context: Context) => {
    mounted = await createSessionTestRemote(context, {
      defaultModelSelection: () => ({ provider: 'product', model }), cwd: '/tmp',
      // Exercise receipt-only recovery independently of the ordinary text retry executor.
      ...options.rejection === 'timeout' ? { managedTextRetry: { maxRetries: 0 } } : {},
    })
  }, { inject: SessionController.inject.filter(key => ctx.get(key) !== undefined) })
  await ctx.plugin(mount)
  if (mounted === undefined) throw new Error('Expected Session Remote')
  const remote = mounted, sessionId = SessionId('same-model-channel-switch')
  expect(await remote.create({ sessionId, cwd: '/tmp' })).toMatchObject({ ok: true })
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('Expected shipping Agent loop')
  const wire: { model: unknown; maxTokens: unknown; version: string | null }[] = []
  let supplierPosts = 0
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    expect(request.url).toBe(baseURL + '/chat/completions')
    expect(request.method).toBe('POST')
    const body = record(await request.json())
    wire.push({ model: body.model, maxTokens: body.max_tokens, version: request.headers.get('X-Yunshu-Model-Config-Version') })
    if (options.rejection === 'timeout' || options.rejection === 'timeout-once' && wire.length === 1) throw new DOMException('synthetic deadline', 'TimeoutError')
    if (options.localPreparation === undefined && options.rejection !== 'unconfirmed-success'
      && (wire.length === 1 || options.rejection === 'repeat')) {
      if (options.changeOwner) owner = 'synthetic-replacement-owner'
      if (options.reselect) expect(await remote.selectModel({ sessionId, provider: 'product', model })).toMatchObject({ ok: true })
      conflicted = true
      const headers = new Headers()
      for (const [key, values] of Object.entries(capturedHeaders)) {
        if (!Array.isArray(values) || !values.every(value => typeof value === 'string')) throw new Error('Expected Go headers')
        for (const value of values) headers.append(key, value)
      }
      if (options.rejection === 'missing-proof') headers.delete('X-Yunshu-Model-Config-Result')
      return Response.json(capturedBody, { status: 400, headers })
    }
    supplierPosts++
    return new Response(textEvents.map(frame => `data: ${frame}\n\n`).join(''), { status: 200,
      headers: { 'content-type': 'text/event-stream', ...options.rejection === 'unconfirmed-success' ? {} : {
        'X-Yunshu-Model-Config-Version': request.headers.get('X-Yunshu-Model-Config-Version') ?? '',
      } } })
  }))
  await remote.prompt({ sessionId, requestId: 'original-human-request' as SessionRequestId, mode: 'queue',
    content: [{ type: 'text', text: 'Keep the same model, original request, tools and complete retained context.' }] })
  await agent.whenIdle()
  if (options.followup) {
    await remote.prompt({ sessionId, requestId: 'independent-followup-request' as SessionRequestId, mode: 'queue',
      content: [{ type: 'text', text: 'This is a second independent human request in the same chat after the refreshed call completed.' }] })
    await agent.whenIdle()
  }
  return { agent, wire, supplierPosts, refreshes }
}

describe('same-model channel configuration recovery', () => {
  it('keeps later independent requests in the same chat on B without another refresh or an extra generation', async () => {
    const f = await harness({ localPreparation: 'stale', followup: true })
    expect(f.wire).toEqual([{ model, maxTokens: 4096, version: second }, { model, maxTokens: 4096, version: second }])
    expect(f.supplierPosts).toBe(2)
    expect(f.refreshes).toBe(1)
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(2)
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(2)
  })

  it('reassembles a locally refused prepared A after directory B without sending A or inventing an HTTP receipt', async () => {
    const f = await harness({ localPreparation: 'stale' })
    expect(f.wire).toEqual([{ model, maxTokens: 4096, version: second }])
    expect(f.supplierPosts).toBe(1)
    expect(f.refreshes).toBe(1)
    const events = f.agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
    expect(events.filter(event => event.type === 'assistant/message')).toHaveLength(1)
    expect(events.filter(event => event.type === 'llm/retry')).toHaveLength(0)
  })

  it.each(['unavailable', 'repeat'] as const)('does not turn local %s into an unbounded POST', async (localPreparation) => {
    const f = await harness({ localPreparation })
    expect(f.wire).toHaveLength(0)
    expect(f.supplierPosts).toBe(0)
    expect(f.refreshes).toBe(localPreparation === 'repeat' ? 1 : 0)
  })

  it('does not recover a local refusal under a changed account', async () => {
    const f = await harness({ localPreparation: 'stale', changeOwner: true })
    expect(f.wire).toHaveLength(0)
    expect(f.refreshes).toBe(0)
    expect(f.supplierPosts).toBe(0)
  })

  it('refreshes a proved stale configuration once and admits the original human input only once', async () => {
    const f = await harness()
    expect(f.wire).toEqual([{ model, maxTokens: 8192, version: first }, { model, maxTokens: 4096, version: second }])
    expect(f.supplierPosts).toBe(1)
    expect(f.refreshes).toBe(1)
    const events = f.agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
    expect(events.filter(event => event.type === 'assistant/message')).toHaveLength(1)
    expect(events.filter(event => event.type === 'llm/retry')).toHaveLength(0)
    expect(f.agent.session.requestContext()).toMatchObject({ provider: 'product', model, contextWindow: 65536 })
  })

  it('stops after the one configuration recovery budget is consumed', async () => {
    const f = await harness({ rejection: 'repeat' })
    expect(f.wire).toHaveLength(2)
    expect(f.refreshes).toBe(1)
    expect(f.supplierPosts).toBe(0)
  })

  it.each(['missing-proof', 'timeout', 'unconfirmed-success'] as const)('never retries %s', async (rejection) => {
    const f = await harness({ rejection })
    expect(f.wire).toHaveLength(1)
    expect(f.refreshes).toBe(0)
  })

  it('retries a transient text timeout on the original route without a configuration refresh', async () => {
    const f = await harness({ rejection: 'timeout-once' })
    expect(f.wire).toHaveLength(2)
    expect(f.wire[1]).toEqual(f.wire[0])
    expect(f.refreshes).toBe(0)
    expect(f.supplierPosts).toBe(1)
    const events = f.agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'llm/retry')).toHaveLength(1)
    expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
  })

  it('bounds recovery even when the refreshed directory still advertises the refused version', async () => {
    const f = await harness({ rejection: 'repeat', refresh: 'unchanged' })
    expect(f.wire).toHaveLength(2)
    expect(f.wire.every(request => request.version === first)).toBe(true)
    expect(f.refreshes).toBe(1)
    expect(f.supplierPosts).toBe(0)
  })

  it.each(['removed', 'wrong-scope', 'small-window', 'no-tools'] as const)(
    'preserves the original request when fresh metadata is %s', async (refresh) => {
      const f = await harness({ refresh })
      expect(f.wire).toHaveLength(1)
      expect(f.supplierPosts).toBe(0)
      expect(f.agent.session.requestHeader()?.config.model).toBe(model)
      if (refresh === 'small-window') expect(f.agent.session.snapshotEvents().findLast(event => event.type === 'turn/end'))
        .toMatchObject({ data: { reason: { kind: 'error', error: { code: 'MODEL_RESELECTION_CAPACITY' } } } })
    },
  )

  it('does not continue under a changed account owner', async () => {
    const f = await harness({ changeOwner: true })
    expect(f.wire).toHaveLength(1)
    expect(f.refreshes).toBe(0)
    expect(f.supplierPosts).toBe(0)
  })

  it('leaves even a same-model manual reselection in control while the original request is pending', async () => {
    const f = await harness({ reselect: true })
    expect(f.wire).toHaveLength(1)
    expect(f.refreshes).toBe(0)
    expect(f.supplierPosts).toBe(0)
  })

  it.each(['NETWORK_DNS', 'NETWORK_TLS', 'TRANSPORT', 'TIMEOUT', 'AUTH', 'RATE_LIMIT', 'SERVER'])(
    'keeps the typed %s cause when metadata refresh fails', async (refreshFailure) => {
      const f = await harness({ refreshFailure })
      expect(f.wire).toHaveLength(1)
      expect(f.refreshes).toBe(1)
      expect(f.supplierPosts).toBe(0)
      expect(f.agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')).toMatchObject({
        data: { reason: { kind: 'error', error: { code: refreshFailure } } },
      })
    },
  )
})
