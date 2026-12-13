/** Managed Agent recovers the current text step while preserving completed tools. */
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { Context } from '@deepseek-ai/cordis'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime from '@deepseek-ai/dsh-llm'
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
import { createSessionTestRemote } from '../../../api/session-controller/tests/test-remote.ts'
import { registerProductTextModelPolicy } from '../src/text-model-policy.ts'

const model = 'yunshu-flash', scope = 'synthetic-pre-dispatch-account', provider = 'product'
const baseURL = 'https://8.133.202.230/harness/v1'
const externalBaseURL = 'https://synthetic-provider.invalid/v1'
const version = brandString<Branded<'ModelConfigVersion'>>('a'.repeat(64))
type Scenario = 'recover' | 'repeat' | 'missing-proof' | 'partial' | 'eof' | 'owner' | 'selection' | 'cancel' | 'capacity' | 'cancel-wait' | 'owner-wait' | 'dispose-wait' | 'next-step' | 'timeout' | 'alternating' | 'partial-server' | 'steer-after-retry' | 'transient-storm' | 'rate-limit' | 'balance' | 'invalid' | 'price' | 'empty' | 'select-after-retry' | 'external-transient'
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected SDK request')
  return value as Record<string, unknown>
}
function stream(body: readonly unknown[], done = true): Response {
  return new Response(body.map(value => `data: ${JSON.stringify(value)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : ''), {
    headers: { 'content-type': 'text/event-stream', 'X-Yunshu-Model-Config-Version': version },
  })
}
const base = { id: 'synthetic-pre-dispatch', object: 'chat.completion.chunk', created: 1700000000, model }
function toolResponse(callId = 'local-script-1'): Response {
  return stream([
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function',
      function: { name: 'local_script', arguments: '{}' } }] }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } },
  ])
}
function finalResponse(responseModel = model): Response {
  return stream([{ ...base, model: responseModel, choices: [{ index: 0, delta: { role: 'assistant', content: 'Original script result preserved.' }, finish_reason: null }] },
    { ...base, model: responseModel, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12 } }])
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function harness(scenario: Scenario, autoRecovery: boolean | 'continuous' = false) {
  const ctx = new Context()
  const directory = await mkdtemp(join(tmpdir(), 'dsh-pre-dispatch-retry-'))
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(directory, { recursive: true, force: true }) }
  })
  let owner = 'original-owner'
  const profile: PiAiProviderProfile = {
    api: 'openai-completions', baseURL, apiKeyEnv: 'SYNTHETIC', managedLimitsScope: scope,
    compat: { maxTokensField: 'max_tokens', supportsStore: false, supportsDeveloperRole: false },
    retryPolicy: { mode: 'always', backoff: { initialDelayMs: 100, maxDelayMs: 100, jitterRatio: 0 } },
    models: [{ id: model, managedLimits: { scope, modelConfigVersion: version, contextWindow: 65536, maxTokens: 8192,
      textCapabilities: { schemaVersion: 2, revision: 'fixture', tools: true, vision: false, reasoning: false, stream: true,
        maxInputTokens: 65536, verification: { tools: 'supported', vision: 'unsupported', reasoning: 'unsupported' } } } }],
  }
  const firstModel = profile.models?.[0]
  if (firstModel === undefined) throw new Error('Expected fixture model')
  profile.models?.push({ ...firstModel, id: 'yunshu-flash-next' })
  let profiles = resolveProfiles({ [provider]: profile, external: { api: 'openai-completions', baseURL: externalBaseURL,
    apiKeyEnv: 'SYNTHETIC', models: [{ id: 'yunshu-flash-next' }] } })
  const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: async () => 'synthetic-key',
    auth: memoryAuth(), authorizeModelConfig: async () => owner === 'original-owner' })
  const tool = vi.fn(async () => [{ type: 'text' as const, text: 'script-output-already-written' }])
  let mounted: Awaited<ReturnType<typeof createSessionTestRemote>> | undefined
  let apiFiber: typeof ctx.fiber | undefined
  const Fixture = { name: 'pre-dispatch-retry-fixture', inject: ['llm', 'tools', 'tokenMeter', 'agentLoop'], async apply(inner: Context) {
    registerProductTextModelPolicy(inner, { revision: () => 1 })
    inner.on('api-session/prompt-owner', () => owner)
    inner.effect(() => inner.llm.registerAdapter([provider, 'external'], adapter))
    inner.effect(() => inner.tools.register(defineContentToolFixture({ name: 'local_script', description: 'fixture-owned local script',
      parameters: {}, execute: tool })))
    const mount = Object.assign(async (context: Context) => {
      mounted = await createSessionTestRemote(context, { defaultModelSelection: () => scenario === 'external-transient' ? { provider: 'external', model: 'yunshu-flash-next' } : { provider, model }, cwd: '/tmp',
        managedTextRetry: autoRecovery === 'continuous' ? { initialDelayMs: 10, maxDelayMs: 40 }
          : autoRecovery ? { maxRetries: 5, initialDelayMs: 10, maxDelayMs: 40 } : { maxRetries: 0 } })
    }, { inject: SessionController.inject.filter(key => inner.get(key) !== undefined) })
    apiFiber = await inner.plugin(mount)
  } }
  const modules = new Map<string, unknown>([
    ['llm', LlmRuntime], ['sessions', SessionStore], ['projections', SessionProjections], ['system-prompt', SystemPrompt],
    ['tools', Tools], ['agents', AgentRegistry], ['agent-loop', AgentLoop], ['retry', Retry], ['meter', TokenMeter], ['fixture', Fixture],
  ])
  const config = join(directory, 'cordis.yml')
  await writeFile(config, ['- name: llm', '- name: sessions', '- name: projections', '- name: system-prompt', '- name: tools',
    '- name: agents', '- name: agent-loop', '- name: retry', '- name: meter', '- name: fixture', '',
  ].join('\n'))
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.internal = { version: 'v2', async import(...[specifier]: Parameters<ModuleLoaderV2['import']>) {
    if (!modules.has(specifier)) throw new Error(`Unexpected fixture module: ${specifier}`)
    return modules.get(specifier)
  } } as NonNullable<typeof ctx.loader.internal>
  await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
  await ctx.loader.await()
  expect([...ctx.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
  if (mounted === undefined) throw new Error('Expected normal Session Controller')
  const remote = mounted, sessionId = SessionId('synthetic-pre-dispatch-live-chat')
  expect(await remote.create({ sessionId, cwd: '/tmp' })).toMatchObject({ ok: true })
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('Expected real Agent loop')
  const wire: { body: Record<string, unknown>; nonce: string | null }[] = []
  let supplierPosts = 0
  const waiting = Promise.withResolvers<undefined>()
  ctx.on('agent/request-error', (payload, next) => {
    if (payload.failure.code === 'REQUEST_NOT_SUBMITTED') {
      waiting.resolve(undefined)
      if (scenario === 'owner') owner = 'replacement-owner'
      if (scenario === 'cancel') agent.cancel({ kind: 'user' })
    }
    return next()
  }, { prepend: true })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    expect([baseURL + '/chat/completions', externalBaseURL + '/chat/completions']).toContain(request.url)
    expect(request.method).toBe('POST')
    wire.push({ body: record(await request.json()), nonce: request.headers.get('X-Yunshu-Text-Attempt-Id') })
    if (wire.length === 1) { supplierPosts++; return toolResponse() }
    if (wire.length === 2 && scenario === 'empty') {
      supplierPosts++
      return stream([{ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 0, total_tokens: 7 } }])
    }
    if (wire.length === 2 && ['rate-limit', 'balance', 'invalid', 'price'].includes(scenario)) {
      if (scenario === 'rate-limit') return Response.json({ error: { type: 'rate_limit_error', message: '429 temporary rate limit' } }, { status: 429 })
      if (scenario === 'balance') return Response.json({ error: { type: 'new_api_error', code: 'insufficient_user_quota', message: 'synthetic balance rejection' } }, { status: 403 })
      if (scenario === 'price') return Response.json({ error: { type: 'invalid_request_error', code: 'model_price_error', message: 'synthetic price rejection' } }, { status: 400 })
      return Response.json({ error: { type: 'invalid_request_error', message: '400 invalid request' } }, { status: 400 })
    }
    if (wire.length === 2 && (scenario === 'timeout' || scenario === 'external-transient')) {
      supplierPosts++
      throw new DOMException('synthetic accepted deadline', 'TimeoutError')
    }
    if (wire.length === 3 && (scenario === 'next-step' || scenario === 'steer-after-retry' || scenario === 'select-after-retry')) { supplierPosts++; return toolResponse('local-script-2') }
    if (wire.length === 2 && (scenario === 'partial' || scenario === 'partial-server')) {
      supplierPosts++
      return stream([{ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'partial output' }, finish_reason: null }] },
        { error: { type: 'api_error', message: scenario === 'partial-server' ? 'HTTP 502 synthetic stream failure' : 'synthetic stream failure' } }], false)
    }
    if (wire.length === 2 && (scenario === 'eof' || scenario === 'steer-after-retry' || scenario === 'select-after-retry') || scenario === 'alternating' && wire.length % 2 === 0 || scenario === 'transient-storm' && wire.length < 10) {
      supplierPosts++
      return stream([{ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: 'partial before EOF' }, finish_reason: null }] }], false)
    }
    if (wire.length === 2 || scenario === 'repeat' || scenario === 'alternating' || scenario === 'next-step' && wire.length === 4) {
      const requestId = `refused-before-dispatch-${wire.length}`
      const headers = { 'X-Oneapi-Request-Id': requestId, 'X-Yunshu-Text-Result': 'rejected-before-dispatch' }
      const body = { error: { code: 'system_cpu_overloaded', message: 'synthetic host refusal' },
        ...scenario === 'missing-proof' ? {} : { text_retry: { schema_version: 1, client_attempt_id: request.headers.get('X-Yunshu-Text-Attempt-Id'),
          request_id: requestId, submission_state: 'not_submitted', upstream_submitted: false, billing_reserved: false, reason: 'system_overloaded' } } }
      return Response.json(body, { status: 503, headers })
    }
    supplierPosts++
    return finalResponse(String(wire.at(-1)?.body.model))
  }))
  const run = async () => {
    expect(await remote.prompt({ sessionId, requestId: 'original-local-human' as SessionRequestId, mode: 'queue',
      content: [{ type: 'text', text: 'Run the local script once, then use its result.' }] })).toMatchObject({ ok: true })
    await agent.whenIdle()
  }
  return { ctx, agent, wire, supplierPosts: () => supplierPosts, tool, waiting, run, remote,
    replaceOwner() { owner = 'replacement-owner' },
    async disposeApi() { if (apiFiber === undefined) throw new Error('Expected API owner'); await apiFiber.dispose() },
    replaceCapacity() { profiles = resolveProfiles({ [provider]: { ...profile, models: [{ id: model,
      managedLimits: { scope, modelConfigVersion: version, contextWindow: 16, maxTokens: 8 } }] } }) } }
}

describe('proved pre-dispatch refusal after successful tools', () => {
  it('retries only the current model step once and keeps the completed script result', async () => {
    const f = await harness('recover')
    await f.run()
    expect(f.wire).toHaveLength(3)
    expect(f.supplierPosts()).toBe(2)
    expect(f.tool).toHaveBeenCalledOnce()
    expect(f.wire.map(item => item.body.model)).toEqual([model, model, model])
    expect(f.wire[2]?.body.messages).toEqual(f.wire[1]?.body.messages)
    expect(f.wire[2]?.body.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'tool', content: 'script-output-already-written' })]))
    expect(new Set(f.wire.map(item => item.nonce)).size).toBe(3)
    const events = f.agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
    expect(events.filter(event => event.type === 'tool/call')).toHaveLength(1)
    expect(events.filter(event => event.type === 'tool/result')).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
    expect(f.ctx.llm.providerRetryPolicy(provider)).toMatchObject({ mode: 'normal', maxRetries: 0 })
  })

  it('stops a second proved refusal within the same human turn', async () => {
    const f = await harness('repeat')
    await f.run()
    expect(f.wire).toHaveLength(3)
    expect(f.supplierPosts()).toBe(1)
    expect(f.tool).toHaveBeenCalledOnce()
    expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'REQUEST_NOT_SUBMITTED' } } } })
  })

  it('shares the once-only recovery budget with a later model step in the same human turn', async () => {
    const f = await harness('next-step')
    await f.run()
    expect(f.wire).toHaveLength(4)
    expect(f.supplierPosts()).toBe(2)
    expect(f.tool).toHaveBeenCalledTimes(2)
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
    expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'error' } } })
  })

  it.each(['missing-proof', 'partial', 'eof', 'timeout', 'owner', 'cancel'] as const)('does not repeat the model request for %s', async (scenario) => {
    const f = await harness(scenario)
    await f.run()
    expect(f.wire).toHaveLength(2)
    expect(f.tool).toHaveBeenCalledOnce()
  })

  it.each(['selection', 'capacity', 'cancel-wait', 'owner-wait', 'dispose-wait'] as const)('rechecks %s while the finite wait is pending', async (scenario) => {
    const f = await harness(scenario)
    const run = f.run()
    try {
      await f.waiting.promise
      if (scenario === 'selection') {
        expect(await f.remote.selectModel({ sessionId: f.agent.id, provider, model })).toMatchObject({ ok: true })
      } else if (scenario === 'capacity') f.replaceCapacity()
      else if (scenario === 'cancel-wait') f.agent.cancel({ kind: 'user' })
      else if (scenario === 'owner-wait') f.replaceOwner()
      else await f.disposeApi()
      await run
      expect(f.wire).toHaveLength(2)
      expect(f.tool).toHaveBeenCalledOnce()
    } finally { await run }
  })
})


describe('managed text automatic current-step recovery', () => {
  it.each(['eof', 'partial-server', 'timeout', 'recover', 'empty'] as const)('recovers %s without rerunning the completed tool', async (scenario) => {
    const f = await harness(scenario, true)
    await f.run()
    expect(f.wire).toHaveLength(3)
    expect(f.supplierPosts()).toBe(scenario === 'recover' ? 2 : 3)
    expect(f.tool).toHaveBeenCalledOnce()
    expect(f.wire[2]?.body.messages).toEqual(f.wire[1]?.body.messages)
    expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'llm/retry')).toHaveLength(1)
  })
})


describe('finite managed text recovery budget', () => {
  it.each(['repeat', 'alternating'] as const)('bounds repeated temporary failures across %s codes', async (scenario) => {
    const f = await harness(scenario, true)
    await f.run()
    expect(f.wire).toHaveLength(7)
    expect(f.supplierPosts()).toBe(scenario === 'repeat' ? 1 : 4)
    expect(f.tool).toHaveBeenCalledOnce()
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'llm/retry')).toHaveLength(5)
    expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'error' } } })
  })
})


describe('managed recovery live ownership guards', () => {
  it.each(['selection', 'capacity', 'cancel-wait', 'owner-wait', 'dispose-wait'] as const)('prevents another POST when %s changes during automatic waiting', async (scenario) => {
    const f = await harness(scenario, true)
    const run = f.run()
    try {
      await f.waiting.promise
      if (scenario === 'selection') {
        expect(await f.remote.selectModel({ sessionId: f.agent.id, provider, model })).toMatchObject({ ok: true })
      } else if (scenario === 'capacity') f.replaceCapacity()
      else if (scenario === 'cancel-wait') f.agent.cancel({ kind: 'user' })
      else if (scenario === 'owner-wait') f.replaceOwner()
      else await f.disposeApi()
      await run
      expect(f.wire).toHaveLength(2)
      expect(f.tool).toHaveBeenCalledOnce()
    } finally { await run }
  })
})


it('does not reinterpret an unclassified streamed error as retry permission', async () => {
  const f = await harness('partial', true)
  await f.run()
  expect(f.wire).toHaveLength(2)
  expect(f.tool).toHaveBeenCalledOnce()
  expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'error', error: { code: 'PI_AI_ERROR' } } } })
})


it('accepts a new next-step human after a recovered attempt without treating it as retry ownership drift', async () => {
  const f = await harness('steer-after-retry', true)
  f.tool.mockImplementationOnce(async () => [{ type: 'text', text: 'script-output-already-written' }])
    .mockImplementationOnce(async () => {
      expect(await f.remote.prompt({ sessionId: f.agent.id, requestId: 'later-steering-human' as SessionRequestId,
        mode: 'steer', content: [{ type: 'text', text: 'Continue using both completed local tool results.' }] })).toMatchObject({ ok: true })
      return [{ type: 'text', text: 'second-script-result' }]
    })
  await f.run()
  expect(f.wire).toHaveLength(4)
  expect(f.tool).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(f.wire[3]?.body.messages)).toContain('Continue using both completed local tool results.')
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(2)
  expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
})


it('keeps an unfinished text step running through more than five transient failures by default', async () => {
  const f = await harness('transient-storm', 'continuous')
  await f.run()
  expect(f.wire).toHaveLength(10)
  expect(f.supplierPosts()).toBe(10)
  expect(f.tool).toHaveBeenCalledOnce()
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'llm/retry')).toHaveLength(8)
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
  for (const attempt of f.wire.slice(2)) expect(attempt.body.messages).toEqual(f.wire[1]?.body.messages)
  expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
})


it('automatically retries an observed temporary HTTP 429', async () => {
  const f = await harness('rate-limit', 'continuous')
  await f.run()
  expect(f.wire).toHaveLength(3)
  expect(f.tool).toHaveBeenCalledOnce()
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'llm/retry')).toHaveLength(1)
  expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
})

it.each(['balance', 'invalid', 'price'] as const)('does not auto-submit permanent %s rejection', async (scenario) => {
  const f = await harness(scenario, 'continuous')
  await f.run()
  expect(f.wire).toHaveLength(2)
  expect(f.tool).toHaveBeenCalledOnce()
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'llm/retry')).toHaveLength(0)
})


it.each([provider, 'external'])('applies a legitimate %s model selection in the next step after a recovered attempt', async (nextProvider) => {
  const f = await harness('select-after-retry', true)
  f.tool.mockImplementationOnce(async () => [{ type: 'text', text: 'script-output-already-written' }])
    .mockImplementationOnce(async () => {
      expect(await f.remote.selectModel({ sessionId: f.agent.id, provider: nextProvider, model: 'yunshu-flash-next' })).toMatchObject({ ok: true })
      return [{ type: 'text', text: 'second-script-result' }]
    })
  await f.run()
  expect(f.wire).toHaveLength(4)
  expect(f.wire.map(attempt => attempt.body.model)).toEqual([model, model, model, 'yunshu-flash-next'])
  expect(f.tool).toHaveBeenCalledTimes(2)
  expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
})


it('preserves the configured retry executor for an ordinary external provider', async () => {
  const f = await harness('external-transient', 'continuous')
  await f.run()
  expect(f.wire).toHaveLength(3)
  expect(f.tool).toHaveBeenCalledOnce()
  expect(f.agent.session.snapshotEvents().filter(event => event.type === 'llm/retry')).toHaveLength(1)
  expect(f.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
})
