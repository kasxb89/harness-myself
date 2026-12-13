/** Real shipped Loader/profile recovery; only the external gateway is synthetic. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type { PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai/src/config.ts'
import { resolveProfiles } from '@deepseek-ai/dsh-llm-pi-ai/src/config.ts'
import { memoryAuth } from '../../../llm/llm-pi-ai/tests/auth-double.ts'
import { textEvents } from '../../../llm/llm-pi-ai/tests/mock-server.ts'
import { launchWebScaffold, type WebScaffold } from '../../../../apps/web/tests/scaffold.ts'
import { requireBuilt } from '../../../../apps/web/tests/support.ts'

const provider = 'configuration-fixture', model = 'yunshu-flash'
const baseURL = 'https://8.133.202.230/harness/v1'
const endpoint = baseURL + '/chat/completions'
const scope = 'synthetic-loader-channel-owner'
const first = brandString<Branded<'ModelConfigVersion'>>('a'.repeat(64))
const second = brandString<Branded<'ModelConfigVersion'>>('b'.repeat(64))
const human = 'Preserve this original human request, complete history and tools while refreshing the same model.'
let scaffold: WebScaffold | undefined

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected gateway record')
  return value as Record<string, unknown>
}

afterEach(async () => {
  try { await scaffold?.close() }
  finally { scaffold = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks() }
})

async function run(unconfirmedSuccess: boolean, localPreparation = false) {
  scaffold = await launchWebScaffold({ extraOverlayPath: fileURLToPath(new URL('./fixtures/channel-switch-loader.overlay.yml', import.meta.url)) })
  const world = scaffold, ctx = world.ctx
  expect(ctx.get('tokenMeter')).toBeDefined()
  // The external account epoch is an opaque fixture value, never a real login or credential copy.
  ctx.on('api-session/prompt-owner', () => 'synthetic-loader-login', { prepend: true })
  let refused = false, refreshed = false, refreshes = 0, supplierPosts = 0
  const profile = (): PiAiProviderProfile => ({
    api: 'openai-completions', baseURL, apiKeyEnv: 'SYNTHETIC_LOADER_ONLY', managedLimitsScope: scope,
    compat: { maxTokensField: 'max_tokens', supportsStore: false, supportsDeveloperRole: false },
    retryPolicy: { mode: 'always' },
    models: [{ id: model, managedLimits: { scope, modelConfigVersion: refreshed ? second : first,
      contextWindow: refreshed ? 131072 : 1048576, maxTokens: refreshed ? 4096 : 8192,
      textCapabilities: { schemaVersion: 2, revision: refreshed ? 'new' : 'old', tools: true,
        vision: false, reasoning: false, stream: true, maxInputTokens: 131072,
        verification: { tools: 'supported', vision: 'unsupported', reasoning: 'unsupported' } },
    } }],
  })
  let profiles = resolveProfiles({ [provider]: profile() })
  const built = requireBuilt('@deepseek-ai/dsh-llm-pi-ai') as typeof import('@deepseek-ai/dsh-llm-pi-ai')
  let preflightChecks = 0
  const adapter = new built.PiAiAdapter({ profiles: () => profiles, auth: memoryAuth(),
    resolveApiKey: async () => 'synthetic-only-not-a-real-key',
    authorizeModelConfig: async () => {
      if (!localPreparation || ++preflightChecks > 1) return true
      refused = true
      refreshed = true
      profiles = resolveProfiles({ [provider]: profile() })
      return false
    },
    modelConfigStatus: async () => 'stale',
    beforeListModels: async () => {
      if (refused) { refreshes++; refreshed = true; profiles = resolveProfiles({ [provider]: profile() }) }
      return [model]
    } })
  ctx.effect(() => ctx.llm.registerAdapter([provider], adapter))
  const captured: unknown = JSON.parse(await readFile(new URL('../../../llm/llm-pi-ai/tests/fixtures/model-config-go-http.json', import.meta.url), 'utf8'))
  if (!Array.isArray(captured)) throw new Error('Expected captured Go HTTP cases')
  const stale = captured.map(record).find(item => item.name === 'stale-text')
  if (stale === undefined) throw new Error('Missing original Go stale-text response')
  const oldHeaders = record(stale.headers)
  const originalFetch = globalThis.fetch
  const wire: { body: Record<string, unknown>; version: string | null }[] = []
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(input, init)
    if (request.url !== endpoint) {
      const url = new URL(request.url)
      if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return originalFetch(input, init)
      throw new Error('Unexpected external request in isolated Loader fixture')
    }
    expect(request.method).toBe('POST')
    const body: unknown = request.headers.get('content-encoding') === 'gzip'
      ? JSON.parse(gunzipSync(await request.arrayBuffer()).toString('utf8'))
      : await request.json()
    wire.push({ body: record(body), version: request.headers.get('X-Yunshu-Model-Config-Version') })
    if (!localPreparation && !unconfirmedSuccess && wire.length === 1) {
      refused = true
      const headers = new Headers()
      for (const [key, values] of Object.entries(oldHeaders)) {
        if (!Array.isArray(values) || !values.every(value => typeof value === 'string')) throw new Error('Expected captured Go headers')
        for (const value of values) headers.append(key, value)
      }
      return Response.json(stale.body, { status: 400, headers })
    }
    supplierPosts++
    return new Response(textEvents.map(frame => `data: ${frame}\n\n`).join(''), {
      status: 200, headers: { 'content-type': 'text/event-stream',
        ...unconfirmedSuccess ? {} : { 'X-Yunshu-Model-Config-Version': wire.at(-1)?.version ?? '' } },
    })
  }))
  const sessionId = SessionId(`channel-switch-loader-${unconfirmedSuccess ? 'unknown' : 'refresh'}`)
  const admittedDefault = ctx.agentDefaultModel.currentSelection()
  expect(admittedDefault).toEqual({ provider, model })
  await ctx.sessionController.create({ sessionId, cwd: world.workspaceCwd })
  const settled = world.whenTurnSettled()
  await ctx.sessionController.prompt({ sessionId, requestId: 'original-loader-human-request' as SessionRequestId,
    mode: 'queue', content: [{ type: 'text', text: human }] }, new AbortController().signal)
  const agent = ctx.agents.get(sessionId)
  if (agent === undefined) throw new Error('Expected real Loader-created Agent')
  expect(await settled).toBe(sessionId)
  await agent.whenIdle()
  await ctx.sessions.flush(agent.session)
  const persisted = await ctx.sessionPersistence.open(sessionId, 'read')
  try {
    const stored = await persisted.read()
    expect(JSON.stringify(stored.events)).toContain('original-loader-human-request')
    expect(JSON.stringify(stored.events)).toContain(human)
  } finally { await persisted.close() }
  expect(ctx.agentDefaultModel.currentSelection()).toEqual(admittedDefault)
  return { agent, wire, refreshes, supplierPosts }
}

describe('channel-switch recovery through the shipped Loader and JSONL persistence', () => {
  it('reassembles an owned local preparation change with one B request and no old A HTTP', async () => {
    const f = await run(false, true)
    expect(f.wire.map(item => ({ model: item.body.model, max: item.body.max_tokens, version: item.version }))).toEqual([
      { model, max: 4096, version: second },
    ])
    expect(f.refreshes).toBe(1)
    expect(f.supplierPosts).toBe(1)
    expect(JSON.stringify(f.wire[0]?.body.messages)).toContain(human)
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(1)
    expect(f.agent.session.snapshotEvents().filter(event => event.type === 'llm/retry')).toHaveLength(0)
  }, 120_000)

  it('refreshes the same model once, retains the full original input/tools and persists one response', async () => {
    const f = await run(false)
    expect(f.wire.map(item => ({ model: item.body.model, max: item.body.max_tokens, version: item.version }))).toEqual([
      { model, max: 8192, version: first }, { model, max: 4096, version: second },
    ])
    expect(f.refreshes).toBe(1)
    expect(f.supplierPosts).toBe(1)
    expect(f.wire[0]?.body.tools).toEqual(f.wire[1]?.body.tools)
    expect(f.wire[0]?.body.tools).toEqual(expect.arrayContaining([expect.any(Object)]))
    for (const item of f.wire) expect(JSON.stringify(item.body.messages)).toContain(human)
    const events = f.agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
    expect(events.filter(event => event.type === 'assistant/message')).toHaveLength(1)
    expect(events.filter(event => event.type === 'llm/retry')).toHaveLength(0)
    expect(f.agent.session.requestContext()).toMatchObject({ provider, model, contextWindow: 131072 })
  }, 120_000)

  it('does not refresh or resubmit a successful POST whose acceptance echo is missing', async () => {
    const f = await run(true)
    expect(f.wire).toHaveLength(1)
    expect(f.supplierPosts).toBe(1)
    expect(f.refreshes).toBe(0)
    expect(f.agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')).toMatchObject({
      data: { reason: { kind: 'error', error: { code: 'MODEL_CONFIG_CONFIRMATION_UNAVAILABLE' } } },
    })
  }, 120_000)
})
