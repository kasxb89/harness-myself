import { mountOwner, ownerFetch } from './fixtures/owner.ts'
import { createHash } from 'node:crypto'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import LlmRuntime, { createUserMessage, type StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import * as Credits from '../src/index.ts'
import { productModelLimitsScope } from '../src/model-limits.ts'
import { profileComposition } from '../../../settings/settings/tests/profile-composition.ts'
import controllerRevalidation from './fixtures/controller-revalidation-20261225.json' with { type: 'json' }

const reference = credentialRef('MODEL_LIMITS_SYNTHETIC_RELAY')
const first = 'fixture-capacity-one'
const second = 'fixture-capacity-two'
const configurationA = 'a'.repeat(64)
const configurationB = 'b'.repeat(64)
let context: Context | undefined
let upstream: Server | undefined
let directory: string | undefined
let loginAccount = 7
let catalog: Record<string, unknown>[] = []
let modelStatus = 200
let signInCount = 0
let conditionalCatalogs = false
let oversizedStatus = false
let modelReadGate: Promise<void> | undefined
const metadataReplies: { path: string; status: number }[] = []
let controllerStage: 'initial' | 'changed' | undefined
const controllerReplies: { case: string; path: string; status: number; bodySha256: string }[] = []
const requests: { method: string; path: string; body?: Record<string, unknown>; modelConfigVersion?: string }[] = []

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object')
  return value as Record<string, unknown>
}
async function post(base: string, path: string, body: object) {
  return object(await (await ownerFetch(context!, base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json())
}
async function signIn(base: string) {
  signInCount++
  const challenge = await post(base, '/api/session/challenge', { phone: '+8613800000000', idempotencyKey: `challenge-${signInCount}` })
  expect(challenge.ok).toBe(true)
  expect((await post(base, '/api/session/verify', {
    challengeId: object(challenge.payload).challenge_id, code: '123456', idempotencyKey: `login-${signInCount}`,
  })).ok).toBe(true)
}

afterEach(async () => {
  vi.restoreAllMocks()
  await context?.fiber.dispose()
  context = undefined
  if (upstream !== undefined) await new Promise<void>((resolve, reject) => {
    upstream!.close((error) => { if (error === undefined) resolve(); else reject(error) })
    upstream!.closeAllConnections()
  })
  upstream = undefined
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
  loginAccount = 7
  catalog = []
  modelStatus = 200
  signInCount = 0
  conditionalCatalogs = false
  oversizedStatus = false
  modelReadGate = undefined
  metadataReplies.length = 0
  controllerStage = undefined
  controllerReplies.length = 0
  vi.useRealTimers()
  requests.length = 0
})

async function boot(models: readonly Record<string, unknown>[] = [{ id: first }, { id: second }], withAgent = false) {
  directory = await mkdtemp(join(tmpdir(), 'dsh-model-limits-'))
  const root = directory
  upstream = createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
      const chunks: Buffer[] = []
      for await (const chunk of request) {
        if (path === '/harness/v1/chat/completions' && Buffer.isBuffer(chunk)) chunks.push(chunk)
      }
      const body = path === '/harness/v1/chat/completions'
        ? object(JSON.parse(Buffer.concat(chunks).toString('utf8'))) : undefined
      const modelConfigVersion = request.headers['x-yunshu-model-config-version']
      requests.push({ method: request.method ?? 'GET', path, ...body === undefined ? {} : { body },
        ...typeof modelConfigVersion === 'string' ? { modelConfigVersion } : {} })
      response.setHeader('content-type', 'application/json')
      const controllerPath = path.slice('/harness'.length)
      if (controllerStage !== undefined && ['/api/status', '/api/pricing', '/v1/models', '/v1/media-v2/models'].includes(controllerPath)) {
        let name = `initial ${controllerPath}`
        if (controllerStage === 'changed' && controllerPath === '/api/status') name = 'status configuration changed'
        if (controllerStage === 'changed' && controllerPath === '/api/pricing') name = 'retail pricing changed'
        let saved = controllerRevalidation.cases.find(item => item.case === name)
        if (saved === undefined) throw new Error(`Missing actual controller case ${name}`)
        if (request.headers['if-none-match'] === saved.etag) saved = controllerRevalidation.cases.find(item =>
          item.path === controllerPath && item.status === 304 && item.etag === saved?.etag) ?? saved
        expect(createHash('sha256').update(saved.body).digest('hex')).toBe(saved.body_sha256)
        controllerReplies.push({ case: saved.case, path: saved.path, status: saved.status, bodySha256: saved.body_sha256 })
        response.setHeader('etag', saved.etag)
        response.setHeader('cache-control', saved.cache_control)
        response.setHeader('vary', saved.vary.join(', '))
        response.writeHead(saved.status)
        response.end(saved.status === 304 ? undefined : saved.body)
        return
      }
      const reply = (payload: unknown, status = 200) => {
        const body = JSON.stringify(payload)
        if (conditionalCatalogs && status === 200 && ['/harness/api/status', '/harness/api/pricing', '/harness/v1/models'].includes(path)) {
          const etag = `W/"${createHash('sha256').update(body).digest('hex')}"`
          response.setHeader('etag', etag)
          response.setHeader('cache-control', 'private, no-cache')
          response.setHeader('vary', 'Authorization, Cookie, Accept-Encoding, X-Yunshu-Model-Limits-Version')
          if (request.headers['if-none-match'] === etag) status = 304
          metadataReplies.push({ path, status })
        }
        response.writeHead(status)
        response.end(status === 304 ? undefined : body)
      }
      const answer = (data: unknown) => { reply({ success: true, data }) }
      if (path === '/harness/api/status') {
        answer({ quota_per_unit: 500000, usd_exchange_rate: 7.3,
          ...oversizedStatus ? { padding: 'x'.repeat(1024 * 1024) } : {} }); return
      }
      if (path === '/harness/api/user/phone/challenge') {
        answer({ challenge_id: `fixture-challenge-${signInCount}`, delivery_status: 'accepted',
          expires_at: Math.floor(Date.now() / 1000) + 300, resend_after_seconds: 0, expires_in_minutes: 5 }); return
      }
      if (path === '/harness/api/user/phone/login') {
        response.setHeader('set-cookie', 'new_api_refresh=synthetic; HttpOnly; Path=/harness/api/user/auth')
        answer({ access_token: `fixture-access-${loginAccount}`, access_expires_at: Math.floor(Date.now() / 1000) + 900,
          relay_key: `sk-fixture-relay-${loginAccount}`, relay_key_id: loginAccount,
          session: { sid: `fixture-session-${loginAccount}`, current: true },
          user: { id: loginAccount, username: 'fixture', quota: 1000000 } }); return
      }
      if (path === '/harness/api/user/self') {
        const id = Number(request.headers.authorization?.replace(/^Bearer fixture-(?:access|renewed)-/u, ''))
        answer({ id, username: 'fixture', group: 'default', quota: 1000000 }); return
      }
      if (path === '/harness/api/user/auth/refresh/recoverable') {
        expect(request.headers['x-yunshu-refresh-attempt']).toMatch(/^[a-f0-9]{64}$/u)
        response.setHeader('set-cookie', 'new_api_refresh=synthetic-rotated; HttpOnly; Path=/harness/api/user/auth')
        answer({ access_token: `fixture-renewed-${loginAccount}`, access_expires_at: Math.floor(Date.now() / 1000) + 900,
          user: { id: loginAccount } }); return
      }
      if (path === '/harness/api/user/auth/logout') { answer({}); return }
      if (path === '/harness/api/pricing') { answer(catalog.map(row => ({ ...row, model_name: row.id, kind: 'chat' }))); return }
      if (path === '/harness/api/client-activity/heartbeat') {
        answer({ server_time: Math.floor(Date.now() / 1000), heartbeat_interval_seconds: 30, online_timeout_seconds: 90 }); return
      }
      if (path === '/harness/v1/models') {
        expect(request.headers.authorization).toBe(`Bearer sk-fixture-relay-${loginAccount}`)
        await modelReadGate
        reply({ data: catalog.map(row => ({ supported_endpoint_types: ['openai'], ...row })) }, modelStatus); return
      }
      if (path === '/harness/v1/chat/completions') {
        expect(request.headers.authorization).toBe(`Bearer sk-fixture-relay-${loginAccount}`)
        response.setHeader('content-type', 'text/event-stream')
        if (typeof modelConfigVersion === 'string') response.setHeader('X-Yunshu-Model-Config-Version', modelConfigVersion)
        const common = { id: 'chatcmpl-synthetic-limits', object: 'chat.completion.chunk', created: 1, model: body?.model }
        response.end([
          { ...common, choices: [{ index: 0, delta: { role: 'assistant', content: 'Synthetic response.' }, finish_reason: null }] },
          { ...common, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 16, completion_tokens: 2, total_tokens: 18 } },
        ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n')
        return
      }
      response.writeHead(404); response.end('{}')
    })().catch(() => response.destroy())
  })
  await new Promise<void>(resolve => upstream!.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('Expected listener')
  const api = `http://127.0.0.1:${address.port}/harness`
  const built = process.env.TEST_MODEL_LIMITS_ARTIFACTS === '1'
  const creditsModule: unknown = built ? await import(pathToFileURL(join(import.meta.dirname, '../lib/index.js')).href) : Credits
  const llmModule: unknown = built ? await import(pathToFileURL(join(import.meta.dirname, '../../../llm/llm-pi-ai/lib/index.js')).href) : LlmPiAi
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-host-webserver', WebServer], ['@deepseek-ai/dsh-tools', Tools],
    ['@deepseek-ai/dsh-system-prompt', SystemPrompt], ['@deepseek-ai/dsh-credentials-local', LocalCredentialProvider],
    ['@deepseek-ai/dsh-llm', LlmRuntime], ['@deepseek-ai/dsh-llm-pi-ai', llmModule], ['@deepseek-ai/dsh-credits-index', creditsModule],
    ['@deepseek-ai/dsh-session', SessionStore], ['@deepseek-ai/dsh-session-projection', SessionProjections],
    ['@deepseek-ai/dsh-agent', AgentRegistry], ['@deepseek-ai/dsh-agent-loop', AgentLoop],
  ])
  const mount = async () => {
    context = new Context()
    context.baseUrl = pathToFileURL(root).href + '/'
    await context.plugin(PersistedSessionDataService)
    await context.plugin(NativeToolRegistry)
    await context.plugin(Loader)
    context.loader.builtins.include = Include
    context.loader.internal = { version: 'v2', loadCache: new Map(),
      async import(...[specifier]: Parameters<ModuleLoaderV2['import']>) {
        if (!modules.has(specifier)) throw new Error(`Unexpected module ${specifier}`)
        return modules.get(specifier)
      },
    } as NonNullable<typeof context.loader.internal>
    const configuration = join(root, 'cordis.yml')
    await writeFile(configuration, JSON.stringify([
      { name: '@deepseek-ai/dsh-host-webserver', config: { host: '127.0.0.1', port: 0 } },
      { name: '@deepseek-ai/dsh-session-projection' },
      { name: '@deepseek-ai/dsh-tools' }, { name: '@deepseek-ai/dsh-system-prompt' },
      { name: '@deepseek-ai/dsh-credentials-local', config: { path: join(root, 'credentials.yaml'), dshHome: root, watch: false } },
      { name: '@deepseek-ai/dsh-llm' },
      ...withAgent ? [{ name: '@deepseek-ai/dsh-session' },
        { name: '@deepseek-ai/dsh-agent' }, { name: '@deepseek-ai/dsh-agent-loop' }] : [],
      { name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { 'yunshu-local': {
        api: 'openai-completions', baseURL: api + '/v1', apiKeyEnv: reference, models,
      } } } },
      { name: '@deepseek-ai/dsh-credits-index', config: { stateDir: join(root, 'credits'), newApiBaseUrl: api,
        relayTokenEnv: reference, accountReadMinIntervalMs: 0, accountReadFailureCooldownMs: 1 } },
    ]))
    await profileComposition(context, root, configuration)
    await mountOwner(context, root)
    expect([...context.loader.entries()].filter(entry => entry.fiber === undefined && !entry.disabled)).toEqual([])
    const base = `http://127.0.0.1:${context.webServer.port}/credits`
    return base
  }
  return { base: await mount(), api, refresh: () => context!.harnessAccount.refreshModels(api + '/v1'),
    restart: async () => { await context!.fiber.dispose(); return await mount() },
  }
}

function configuredRoute() {
  const value = context!.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')?.value
  return object(object(object(value).providers)['yunshu-local'])
}
async function capacity(id: string) {
  const model = await context!.llm.resolveModelInfo('yunshu-local', id)
  return { contextWindow: model.context?.contextWindow, maxOutputTokens: model.maxOutputTokens, defaultMaxTokens: model.defaultMaxTokens }
}

it('coalesces periodic and explicit model refresh, revalidates 304, and observes new configuration and account', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  conditionalCatalogs = true
  catalog = [{ id: first, context_window: 32000, max_output_tokens: 4000 }]
  const f = await boot()
  await signIn(f.base)
  await f.refresh()
  const before = requests.length
  const gate = Promise.withResolvers<undefined>()
  modelReadGate = gate.promise
  vi.advanceTimersByTime(60_000)
  await vi.waitFor(() => { expect(requests.slice(before).filter(item => item.path === '/harness/v1/models')).toHaveLength(1) })
  const explicit = Promise.all(Array.from({ length: 10 }, () => f.refresh()))
  gate.resolve(undefined)
  await explicit
  modelReadGate = undefined
  const calls = requests.slice(before)
  for (const path of ['/harness/v1/models', '/harness/api/pricing', '/harness/api/status']) {
    expect(calls.filter(item => item.path === path)).toHaveLength(1)
    expect(metadataReplies.filter(item => item.path === path).at(-1)?.status).toBe(304)
  }
  expect(await capacity(first)).toMatchObject({ contextWindow: 32000, maxOutputTokens: 4000 })
  catalog = [{ id: first, context_window: 64000, max_output_tokens: 8000 }]
  await f.refresh()
  expect(await capacity(first)).toMatchObject({ contextWindow: 64000, maxOutputTokens: 8000 })
  expect(metadataReplies.filter(item => item.path === '/harness/v1/models').at(-1)?.status).toBe(200)
  loginAccount = 8
  const switchStart = metadataReplies.length
  await signIn(f.base)
  await f.refresh()
  expect(metadataReplies.slice(switchStart).filter(item => item.path === '/harness/v1/models').at(-1)?.status).toBe(200)
})

it('consumes exact actual-Go controller metadata through normal Loader refresh and native catalog parsing', async () => {
  controllerStage = 'initial'
  const model = 'synthetic-catalog-573aad38'
  const f = await boot([{ id: model }])
  await signIn(f.base)
  expect(await f.refresh()).toEqual([model])
  const before = controllerReplies.length
  expect(await f.refresh()).toEqual([model])
  for (const path of ['/api/status', '/api/pricing', '/v1/models']) {
    expect(controllerReplies.slice(before).filter(item => item.path === path)).toEqual([
      expect.objectContaining({ status: 304 }),
    ])
  }
  for (let index = 0; index < 2; index++) {
    const result = await ownerFetch(context!, f.base + '/api/media-v2/models')
    expect(object(await result.json())).toMatchObject({ success: true, data: { models: [], credits_per_yuan: 1000,
      capabilities: { max_upload_bytes: 16 * 1024 * 1024 } } })
  }
  expect(controllerReplies.filter(item => item.path === '/v1/media-v2/models').map(item => item.status)).toEqual([200, 304])
  controllerStage = 'changed'
  expect(await f.refresh()).toEqual([model])
  expect(controllerReplies.findLast(item => item.path === '/api/status')?.case).toBe('status configuration changed')
  expect(controllerReplies.findLast(item => item.path === '/api/pricing')?.case).toBe('retail pricing changed')
  expect(requests.some(item => item.method === 'POST' && /\/v1\/(?:media-v2|chat|video)/u.test(item.path))).toBe(false)
})

it('keeps the existing public status byte-limit failure a protocol error in account reads', async () => {
  catalog = [{ id: first }]
  const f = await boot()
  await signIn(f.base)
  await f.refresh()
  oversizedStatus = true
  const result = object(await (await ownerFetch(context!, f.base + '/api/summary')).json())
  expect(result).toMatchObject({ ok: false, code: 'BALANCE_INVALID_RESPONSE', httpStatus: 200 })
})

describe('gateway display names through real Host model synchronization', () => {
  it('shows gateway display names for new and ID-only entries while preserving manual names and request IDs', async () => {
    const fresh = 'ys-fixture-new'
    catalog = [{ id: first, display_name: 'qq-Fixture One' },
      { id: second, display_name: 'qq-Fixture Two' }, { id: fresh, display_name: 'qq-Fixture New' }]
    const { base, refresh } = await boot([{ id: first, name: first }, { id: second, name: 'My own label' }])
    await signIn(base)
    await refresh()
    expect(configuredRoute().models).toMatchObject([
      { id: first, gatewayDisplayName: 'qq-Fixture One' },
      { id: second, name: 'My own label', gatewayDisplayName: 'qq-Fixture Two' },
      { id: fresh, gatewayDisplayName: 'qq-Fixture New' },
    ])
    const models = await context!.llm.listModels('yunshu-local')
    expect(models.map(model => ({ id: model.id, name: model.name }))).toEqual([
      { id: first, name: 'qq-Fixture One' }, { id: second, name: 'My own label' }, { id: fresh, name: 'qq-Fixture New' },
    ])
    catalog = [{ id: first, display_name: 'Gateway One' }, { id: second, display_name: 'Gateway Two' },
      { id: fresh, display_name: 'Gateway New' }]
    await refresh()
    expect((await context!.llm.listModels('yunshu-local')).map(model => ({ id: model.id, name: model.name }))).toEqual([
      { id: first, name: 'Gateway One' }, { id: second, name: 'My own label' }, { id: fresh, name: 'Gateway New' },
    ])
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions')).toHaveLength(0)
    const prepared = await context!.llm.prepareCall({ provider: 'yunshu-local', model: fresh })
    for await (const _chunk of prepared.stream({ ...prepared.config, messages: [] })) { /* Drain the local fixture response. */ }
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions').map(request => request.body?.model)).toEqual([fresh])
  })

  it('keeps synchronized names across restart and does not rewrite or notify on unchanged listings', async () => {
    catalog = [{ id: first, display_name: 'qq-Fixture One' }]
    const { base, refresh, restart } = await boot([{ id: first, name: 'qq-Fixture One' }])
    await signIn(base)
    await refresh()
    const revision = () => context!.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')!.revision
    const changed = vi.fn()
    context!.on('api-session/model-catalog-changed', changed)
    catalog = [{ id: first, display_name: 'Gateway One' }]
    await refresh()
    expect(changed).toHaveBeenCalledTimes(1)
    const before = revision()
    await refresh()
    expect(revision()).toBe(before)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions')).toHaveLength(0)
    await restart()
    await refresh()
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).name).toBe('Gateway One')
    catalog = [{ id: first, display_name: 'Renamed after restart' }]
    await refresh()
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).name).toBe('Renamed after restart')
  })

  it.each([
    ['qq-deepseek-v4.1-flash-1017', 'yunshu-flash'],
    ['My own label', 'My own label'],
  ])('refreshes the published Yunshu Flash label from %s to %s', async (savedName, expectedName) => {
    const id = 'ys-deepseek-v4.1-flash-1017'
    catalog = [{ id, display_name: 'yunshu-flash' }]
    const { base, refresh } = await boot([{ id, name: savedName }])
    await signIn(base)
    await refresh()
    const models = await context!.llm.listModels('yunshu-local')
    expect(models.map(model => ({ id: model.id, name: model.name }))).toEqual([{ id, name: expectedName }])
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions')).toHaveLength(0)
  })

  it('ignores absent, blank and malformed remote labels without replacing existing names', async () => {
    catalog = [{ id: first, display_name: 'qq-Fixture One' }, { id: second, display_name: '  ' }]
    const { base, refresh } = await boot([{ id: first }, { id: second }])
    await signIn(base)
    await refresh()
    for (const display_name of [undefined, '', '  ', null, 42, { name: 'invalid' }]) {
      catalog = [{ id: first, display_name }, { id: second, display_name }]
      await refresh()
      expect((await context!.llm.resolveModelInfo('yunshu-local', first)).name).toBe('qq-Fixture One')
      expect((await context!.llm.resolveModelInfo('yunshu-local', second)).name).toBe(second)
    }
  })
})

describe('product model capacities through the real Host Loader and HTTP listing', () => {
  it('proves a same-account prepared configuration changed locally before HTTP, then keeps fresh requests usable', async () => {
    catalog = [{ id: first, context_window: 65536, max_output_tokens: 8192, model_config_version: configurationA }]
    const { base, api, refresh } = await boot([{ id: first }])
    await signIn(base)
    await refresh()
    const owner = () => context!.waterfall('api-session/prompt-owner', () => undefined)
    const initialOwner = owner()
    expect(initialOwner).toEqual(expect.any(String))
    const prepared = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first })
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 4096, model_config_version: configurationB }]
    await refresh()
    expect(owner()).toBe(initialOwner)
    const rejected: StreamChunk[] = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) rejected.push(chunk)
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions')).toHaveLength(0)
    expect(rejected.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: {
      code: 'MODEL_PREPARATION_CHANGED', modelPreparationChange: { schemaVersion: 1, model: first,
        origin: new URL(api).origin, managedScope: productModelLimitsScope(api, '7'), modelConfigVersion: configurationA,
        submissionState: 'not_submitted', upstreamSubmitted: false, billingReserved: false, reason: 'prepared_config_changed' },
    } } })
    expect(rejected.at(-1)).not.toHaveProperty('reason.failure.requestId')
    expect(rejected.at(-1)).not.toHaveProperty('reason.failure.status')
    for (const _freshTurn of [1, 2]) {
      const fresh = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first })
      expect(fresh.config.maxTokens).toBe(4096)
      const completed: StreamChunk[] = []
      for await (const chunk of fresh.stream({ ...fresh.config, messages: [] })) completed.push(chunk)
      expect(completed.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    }
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions').map(request => ({
      version: request.modelConfigVersion, model: request.body?.model, maxTokens: request.body?.max_tokens,
    }))).toEqual([{ version: configurationB, model: first, maxTokens: 4096 },
      { version: configurationB, model: first, maxTokens: 4096 }])
    expect(owner()).toBe(initialOwner)
    expect(signInCount).toBe(1)
    expect(requests.filter(request => request.path === '/harness/api/user/phone/login')).toHaveLength(1)
  })

  it.each(['removed', 'unversioned', 'same-version-different-capacity'] as const)(
    'local configuration %s cannot authorize a prepared-call refresh', async (change) => {
      catalog = [{ id: first, context_window: 65536, max_output_tokens: 8192, model_config_version: configurationA }]
      const { base, refresh } = await boot([{ id: first }])
      await signIn(base)
      await refresh()
      const prepared = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first })
      catalog = change === 'removed' ? [{ id: second, context_window: 32768, max_output_tokens: 4096,
        model_config_version: configurationB }]
        : [{ id: first, context_window: 32768, max_output_tokens: 4096,
          ...change === 'unversioned' ? {} : { model_config_version: configurationA } }]
      await refresh()
      const rejected: StreamChunk[] = []
      for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) rejected.push(chunk)
      expect(requests.filter(request => request.path === '/harness/v1/chat/completions')).toHaveLength(0)
      expect(rejected.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'MODEL_CONFIG_CHANGED' } } })
      expect(rejected.at(-1)).not.toHaveProperty('reason.failure.modelPreparationChange')
    },
  )

  it('local configuration recovery never crosses a changed account owner', async () => {
    catalog = [{ id: first, context_window: 65536, max_output_tokens: 8192, model_config_version: configurationA }]
    const { base, refresh } = await boot([{ id: first }])
    await signIn(base)
    await refresh()
    const owner = () => context!.waterfall('api-session/prompt-owner', () => undefined)
    const originalOwner = owner()
    const prepared = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first })
    expect((await post(base, '/api/session/logout', {})).ok).toBe(true)
    loginAccount = 8
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 4096, model_config_version: configurationB }]
    await signIn(base)
    await refresh()
    expect(owner()).not.toBe(originalOwner)
    const rejected: StreamChunk[] = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) rejected.push(chunk)
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions')).toHaveLength(0)
    expect(rejected.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } })
    expect(rejected.at(-1)).not.toHaveProperty('reason.failure.modelPreparationChange')
  })

  it.each(['http-unavailable', 'invalid-version', 'invalid-capacity-pair'] as const)(
    'local configuration %s keeps a coherent last-good request without inventing stale evidence', async (failure) => {
      catalog = [{ id: first, context_window: 65536, max_output_tokens: 8192, model_config_version: configurationA }]
      const { base, refresh } = await boot([{ id: first }])
      await signIn(base)
      await refresh()
      const prepared = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first })
      if (failure === 'http-unavailable') modelStatus = 503
      else catalog = [{ id: first, context_window: 32768,
        ...failure === 'invalid-version' ? { max_output_tokens: 4096, model_config_version: 'invalid' }
          : { model_config_version: configurationB } }]
      await expect(refresh()).rejects.toThrow()
      const completed: StreamChunk[] = []
      for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) completed.push(chunk)
      expect(completed.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(completed.at(-1)).not.toHaveProperty('reason.failure.modelPreparationChange')
      expect(requests.filter(request => request.path === '/harness/v1/chat/completions').map(request => ({
        version: request.modelConfigVersion, maxTokens: request.body?.max_tokens,
      }))).toEqual([{ version: configurationA, maxTokens: 8192 }])
    },
  )

  it.each([{ status: 503, code: 'SERVER' }, { status: 429, code: 'RATE_LIMIT' }] as const)(
    'keeps model discovery HTTP $status cause without replacing the signed-in owner', async ({ status, code }) => {
      catalog = [{ id: first, context_window: 65536, max_output_tokens: 8192, model_config_version: configurationA }]
      const { base, refresh } = await boot([{ id: first }])
      await signIn(base)
      await refresh()
      const owner = () => context!.waterfall('api-session/prompt-owner', () => undefined)
      const originalOwner = owner()
      modelStatus = status
      await expect(refresh()).rejects.toMatchObject({ code, failure: { code, status } })
      expect(owner()).toBe(originalOwner)
      expect(await capacity(first)).toEqual({ contextWindow: 65536, maxOutputTokens: 8192, defaultMaxTokens: 8192 })
      expect(signInCount).toBe(1)
      expect(requests.filter(request => request.path === '/harness/api/user/phone/login')).toHaveLength(1)
    },
  )

  it('atomically refuses unsupported Responses choices through real settings writes and keeps the previous model usable', async () => {
    catalog = [{ id: first, context_window: 65536, max_output_tokens: 8192 }]
    const { base, api, refresh } = await boot([{ id: first }])
    await signIn(base)
    await refresh()
    const settings = () => context!.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')!
    const route = 'responses-fixture'
    const scope = productModelLimitsScope(api, '7')
    await context!.settings.mutate('llm-pi-ai', [
      { op: 'set', path: ['providers', route], value: { api: 'openai-responses', baseURL: api + '/v1',
        managedLimitsScope: scope, models: [{ id: first, managedLimits: { scope, authoritative: true,
          contextWindow: 65536, maxTokens: 8192 } }] } },
    ], settings().revision)
    const previous = settings()
    const path = ['providers', route, 'modelLimitOverrides', first]
    const resolved = () => context!.llm.resolveModelInfo(route, first)
    for (const choice of [{ scope, maxTokens: 15 }, { scope, contextWindow: 1 }]) {
      await expect(context!.settings.mutate('llm-pi-ai', [{ op: 'set', path, value: choice }], previous.revision)).rejects.toThrow()
      expect(settings().revision).toBe(previous.revision)
      expect(settings().value).toEqual(previous.value)
      expect(await resolved()).toMatchObject({ context: { contextWindow: 65536 }, maxOutputTokens: 8192, defaultMaxTokens: 8192 })
      expect((await context!.llm.listModels(route)).map(model => model.id)).toEqual([first])
    }
    await context!.settings.mutate('llm-pi-ai', [{ op: 'set', path, value: { scope, contextWindow: 8192, maxTokens: 16 } }], previous.revision)
    expect(await resolved()).toMatchObject({ context: { contextWindow: 8192 }, maxOutputTokens: 16, defaultMaxTokens: 16 })
    expect(requests.filter(request => request.path.includes('/chat/completions') || request.path.includes('/responses'))).toHaveLength(0)
  })

  it('persists explicit capacities through model refresh/removal/restart and never transfers them to a different account', async () => {
    const published = { id: first, context_window: 1_048_576, max_output_tokens: 393_216 }
    catalog = [published, { id: second, context_window: 65536, max_output_tokens: 16384 }]
    const { base, api, refresh, restart } = await boot([{ id: first, contextWindow: 32768, maxTokens: 1024 }, { id: second }])
    await signIn(base)
    await refresh()
    const scope = productModelLimitsScope(api, '7')
    const owner = () => context!.waterfall('api-session/prompt-owner', () => undefined)
    const initialOwner = owner()
    expect(initialOwner).toEqual(expect.any(String))
    const choice = { scope, contextWindow: 131072, maxTokens: 32768 }
    const settings = () => context!.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')!
    const path = ['providers', 'yunshu-local', 'modelLimitOverrides', first]
    await context!.settings.mutate('llm-pi-ai', [{ op: 'set', path, value: choice }], settings().revision)
    expect(await capacity(first)).toEqual({ contextWindow: 131072, maxOutputTokens: 32768, defaultMaxTokens: 32768 })
    const generate = async () => {
      const prepared = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first })
      for await (const _chunk of prepared.stream({ ...prepared.config, messages: [] })) { /* Real SDK to the owned loopback fixture. */ }
    }
    await generate()
    catalog = [{ ...published, context_window: 32768, max_output_tokens: 8192 }]
    await refresh()
    expect(configuredRoute().modelLimitOverrides).toEqual({ [first]: choice })
    expect(await capacity(first)).toEqual({ contextWindow: 32768, maxOutputTokens: 8192, defaultMaxTokens: 8192 })
    catalog = [{ id: second, context_window: 65536, max_output_tokens: 16384 }]
    await refresh()
    expect((await context!.llm.listModels('yunshu-local')).map(model => model.id)).not.toContain(first)
    expect(configuredRoute().modelLimitOverrides).toEqual({ [first]: choice })
    catalog = [published]
    await refresh()
    expect(owner()).toBe(initialOwner)
    expect(await capacity(first)).toEqual({ contextWindow: 131072, maxOutputTokens: 32768, defaultMaxTokens: 32768 })
    const restartedBase = await restart()
    expect(configuredRoute().modelLimitOverrides).toEqual({ [first]: choice })
    expect(await capacity(first)).toEqual({ contextWindow: 131072, maxOutputTokens: 32768, defaultMaxTokens: 32768 })
    await vi.waitFor(() => { expect(owner()).toBe(initialOwner) })
    expect((await post(restartedBase, '/api/session/logout', {})).ok).toBe(true)
    loginAccount = 8
    await signIn(restartedBase)
    await refresh()
    expect(owner()).not.toBe(initialOwner)
    expect(await capacity(first)).toEqual({ contextWindow: 1_048_576, maxOutputTokens: 393_216, defaultMaxTokens: 393_216 })
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).limits).not.toHaveProperty('override')
    expect(configuredRoute().modelLimitOverrides).toEqual({ [first]: choice })
    await context!.settings.mutate('llm-pi-ai', [{ op: 'unset', path }], settings().revision)
    expect(configuredRoute().modelLimitOverrides).toEqual({})
    expect(await capacity(first)).toEqual({ contextWindow: 1_048_576, maxOutputTokens: 393_216, defaultMaxTokens: 393_216 })
    await generate()
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions').map(request => request.body?.max_tokens))
      .toEqual([32768, 393_216])
  })

  it('keeps an expected model scope valid through same-account access-token renewal', async () => {
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 8192 }]
    const { base, api, refresh } = await boot()
    await signIn(base)
    await refresh()
    const scope = productModelLimitsScope(api, '7')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 860_000)
    try {
      expect(await context!.harnessAccount.resolveRelayKey(api + '/v1', scope)).toBe('sk-fixture-relay-7')
    } finally { clock.mockRestore() }
    expect(requests.filter(request => request.path === '/harness/api/user/auth/refresh/recoverable')).toHaveLength(1)
    expect(configuredRoute().managedLimitsScope).toBe(scope)
    expect(await capacity(first)).toEqual({ contextWindow: 32768, maxOutputTokens: 8192, defaultMaxTokens: 8192 })
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions')).toHaveLength(0)
  })

  it('rejects an old account prepared call before it can use a replacement account relay key', async () => {
    catalog = [{ id: first, context_window: 1_048_576, max_output_tokens: 384_000 }]
    const { base, api, refresh } = await boot()
    await signIn(base)
    await refresh()
    const firstScope = productModelLimitsScope(api, '7')
    const prepared = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first })
    expect(prepared.config.maxTokens).toBe(384_000)
    expect(await context!.harnessAccount.resolveRelayKey(api + '/v1', firstScope)).toBe('sk-fixture-relay-7')
    expect((await post(base, '/api/session/logout', {})).ok).toBe(true)
    loginAccount = 8
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 8192 }]
    await signIn(base)
    await refresh()
    const replacementScope = productModelLimitsScope(api, '8')
    expect(await context!.harnessAccount.resolveRelayKey(api + '/v1', firstScope)).toBeUndefined()
    expect(await context!.harnessAccount.resolveRelayKey(api + '/v1', replacementScope)).toBe('sk-fixture-relay-8')
    const rejected: StreamChunk[] = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) rejected.push(chunk)
    expect(rejected.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED' } } })
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions')).toHaveLength(0)
    const fresh = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first })
    expect(fresh.config.maxTokens).toBe(8192)
    const completed: StreamChunk[] = []
    for await (const chunk of fresh.stream({ ...fresh.config, messages: [] })) completed.push(chunk)
    expect(completed.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions').map(request => request.body?.max_tokens))
      .toEqual([8192])
  })

  it('consumes both actual Go catalog variants without turning the hard cap into the default', async () => {
    // Captured by router/TestSeparateOutputDefaultCatalogAndSingleCharge, using only local synthetic credentials.
    const fixture = object(JSON.parse(await readFile(new URL('./fixtures/output-budget-go-http.json', import.meta.url), 'utf8')))
    const rows = (path: string, modern: boolean) => {
      const data = object(fixture[`${path}:separate=${String(modern)}`]).data
      if (!Array.isArray(data)) throw new Error('Expected captured Go catalog rows')
      return data.map(object).filter(row => row.id === 'split-output' || row.model_name === 'split-output')
    }
    for (const modern of [false, true]) {
      const [directory] = rows('/v1/models', modern), [price] = rows('/api/pricing', modern)
      expect(price?.max_output_tokens).toBe(directory?.max_output_tokens)
      expect(price?.default_output_tokens).toBe(directory?.default_output_tokens)
    }
    catalog = rows('/v1/models', true)
    const { base, refresh } = await boot([{ id: 'split-output' }])
    await signIn(base)
    await refresh()
    expect(await capacity('split-output')).toMatchObject({ contextWindow: 1048576, defaultMaxTokens: 131072 })
    expect((await capacity('split-output')).maxOutputTokens).toBeGreaterThan(500000)
    catalog = rows('/v1/models', false)
    await refresh()
    expect(await capacity('split-output')).toEqual({ contextWindow: 1048576, maxOutputTokens: 131072, defaultMaxTokens: 131072 })
  })

  it('retains independent output defaults after Host restart and logs distinct ordinary and explicit long requests', async () => {
    catalog = [{ id: first, context_window: 1_048_576, max_output_tokens: 1_048_576, default_output_tokens: 131_072 }]
    const { base, refresh, restart } = await boot(undefined, true)
    await signIn(base)
    await refresh()
    const info = await context!.llm.resolveModelInfo('yunshu-local', first)
    expect(info.defaultMaxTokens).toBe(131_072)
    expect(info.maxOutputTokens).toBeGreaterThan(500_000)
    expect(info.context!.contextWindow - info.defaultMaxTokens!).toBe(917_504)
    await restart()
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).defaultMaxTokens).toBe(131_072)
    for (const maxTokens of [undefined, 500_000]) {
      const agent = await context!.agentLoop.create(SessionId(`split-output-${String(maxTokens)}`), {
        provider: 'yunshu-local', model: first, ...maxTokens === undefined ? {} : { maxTokens },
      })
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Synthetic long-input material. '.repeat(6000) }] }))
      await agent.whenIdle()
      const headers = agent.session.snapshotEvents().flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
      expect(headers).toHaveLength(1)
      expect(headers[0]?.config.maxTokens).toBe(maxTokens ?? 131_072)
      expect(agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(1)
    }
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions').map(request => request.body?.max_tokens))
      .toEqual([131_072, 500_000])
  })

  it('records refreshed default and explicit output caps in real Agent headers and SDK HTTP requests', async () => {
    catalog = [{ id: first, context_window: 1_048_576, max_output_tokens: 384_000 }]
    const { base, refresh } = await boot(undefined, true)
    await signIn(base)
    await refresh()
    const agent = await context!.agentLoop.create(SessionId('managed-capacity-default'), { provider: 'yunshu-local', model: first })
    const send = async (text: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
      await agent.whenIdle()
    }
    await send('Reply briefly with a synthetic acknowledgement.')
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 8192 }]
    await refresh()
    await send('Reply briefly again after the model capacity refresh.')
    const headers = agent.session.snapshotEvents().flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
    expect(headers.map(header => ({ maxTokens: header.config.maxTokens, adapterDefaults: header.adapterDefaults }))).toEqual([
      { maxTokens: 384_000, adapterDefaults: { maxTokens: true } },
      { maxTokens: 8192, adapterDefaults: { maxTokens: true } },
    ])
    const explicit = await context!.agentLoop.create(SessionId('managed-capacity-explicit'), {
      provider: 'yunshu-local', model: first, maxTokens: 384_000,
    })
    explicit.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Reply briefly with the explicit budget capped.' }] }))
    await explicit.whenIdle()
    const explicitHeaders = explicit.session.snapshotEvents().flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
    expect(explicitHeaders.map(header => ({ maxTokens: header.config.maxTokens, adapterDefaults: header.adapterDefaults })))
      .toEqual([{ maxTokens: 8192, adapterDefaults: undefined }])
    const wire = requests.filter(request => request.path === '/harness/v1/chat/completions').map(request => ({
      model: request.body?.model, max_tokens: request.body?.max_tokens, stream: request.body?.stream,
    }))
    expect(wire).toEqual([
      { model: first, max_tokens: 384_000, stream: true },
      { model: first, max_tokens: 8192, stream: true },
      { model: first, max_tokens: 8192, stream: true },
    ])
    expect(agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(2)
    expect(explicit.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(1)
  })

  it('uses each product model’s backend capacities while retaining stored manual fields', async () => {
    catalog = [{ id: first, context_window: 1_048_576, max_output_tokens: 384_000 },
      { id: second, context_window: 32768, max_output_tokens: 8192 }]
    const { base, api, refresh } = await boot([{ id: first, contextWindow: 65536, maxTokens: 2048 }, { id: second }])
    await signIn(base)
    await refresh()
    expect(await capacity(first)).toEqual({ contextWindow: 1_048_576, maxOutputTokens: 384_000, defaultMaxTokens: 384_000 })
    expect(await capacity(second)).toEqual({ contextWindow: 32768, maxOutputTokens: 8192, defaultMaxTokens: 8192 })
    const route = configuredRoute()
    expect(route.managedLimitsScope).toBe(productModelLimitsScope(api, '7'))
    expect(route.models).toMatchObject([
      { id: first, contextWindow: 65536, maxTokens: 2048,
        managedLimits: { scope: route.managedLimitsScope, authoritative: true, contextWindow: 1_048_576, maxTokens: 384_000 } },
      { id: second, managedLimits: { scope: route.managedLimitsScope, authoritative: true, contextWindow: 32768, maxTokens: 8192 } },
    ])
    expect(requests.some(request => request.path.includes('chat/completions'))).toBe(false)
  })

  it('refreshes backend capacities for an existing chat with old manual limits and preserves explicit smaller requests', async () => {
    catalog = [{ id: first }]
    const { base, refresh } = await boot([{ id: first, contextWindow: 65536, maxTokens: 2048 }], true)
    await signIn(base)
    await refresh()
    expect(object((configuredRoute().models as object[])[0])).not.toHaveProperty('managedLimits')
    const agent = await context!.agentLoop.create(SessionId('platform-capacity-existing-chat'), { provider: 'yunshu-local', model: first })
    const observations: object[] = []
    const send = async (stage: string) => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: stage }] }))
      await agent.whenIdle()
      const wire = requests.filter(request => request.path === '/harness/v1/chat/completions').at(-1)?.body
      const header = agent.session.requestHeader()
      observations.push({ stage, capacity: await capacity(first), maxTokens: header?.config.maxTokens,
        adapterDefaults: header?.adapterDefaults, wire: { model: wire?.model, max_tokens: wire?.max_tokens } })
    }
    await send('Before the gateway declares capacities')
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 8192 }]
    await refresh()
    await send('After the first verified capacities')
    catalog = [{ id: first, context_window: 1_048_576, max_output_tokens: 384_000 }]
    await refresh()
    await send('After the gateway raises capacities')
    catalog = [{ id: first, context_window: 0, max_output_tokens: '4096' }]
    await refresh()
    await send('After invalid capacities retain the last verified values')
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 4096 }]
    await refresh()
    await send('After the gateway lowers capacities')
    const explicit = await context!.agentLoop.create(SessionId('platform-capacity-explicit-small'), {
      provider: 'yunshu-local', model: first, maxTokens: 512,
    })
    explicit.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Use the smaller explicit request budget' }] }))
    await explicit.whenIdle()
    expect(explicit.session.requestHeader()?.config.maxTokens).toBe(512)
    expect(requests.filter(request => request.path === '/harness/v1/chat/completions').map(request => request.body?.max_tokens))
      .toEqual([2048, 8192, 384_000, 384_000, 4096, 512])
    expect(agent.session.snapshotEvents().filter(event => event.type === 'assistant/message')).toHaveLength(5)
    expect(configuredRoute().models).toMatchObject([{ id: first, contextWindow: 65536, maxTokens: 2048,
      managedLimits: { authoritative: true, contextWindow: 32768, maxTokens: 4096 } }])
    await expect(JSON.stringify(observations, null, 2) + '\n')
      .toMatchFileSnapshot('./expected/platform-chat-capacity.json')
  })

  it('refreshes increases and decreases without retaining an automatic value as a manual cap', async () => {
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 8192 }]
    const { base, refresh } = await boot()
    await signIn(base)
    await refresh()
    expect(await capacity(first)).toMatchObject({ contextWindow: 32768, maxOutputTokens: 8192, defaultMaxTokens: 8192 })
    const changes = vi.fn()
    context!.on('api-session/model-catalog-changed', changes)
    catalog = [{ id: first, context_window: 1_048_576, max_output_tokens: 384_000 }]
    await refresh()
    expect(await capacity(first)).toMatchObject({ contextWindow: 1_048_576, maxOutputTokens: 384_000, defaultMaxTokens: 384_000 })
    expect(changes).toHaveBeenCalledTimes(1)
    catalog = [{ id: first, context_window: 16384, max_output_tokens: 2048 }]
    await refresh()
    expect(await capacity(first)).toMatchObject({ contextWindow: 16384, maxOutputTokens: 2048, defaultMaxTokens: 2048 })
    expect(changes).toHaveBeenCalledTimes(2)
    await refresh()
    expect(changes).toHaveBeenCalledTimes(2)
    const models = configuredRoute().models
    if (!Array.isArray(models)) throw new Error('Expected configured models')
    expect(object(models[0])).not.toHaveProperty('maxTokens')
  })

  it('retains same-owner valid fields when the endpoint omits, invalidates or fails its metadata', async () => {
    catalog = [{ id: first, context_window: 32768, max_output_tokens: 8192 }]
    const { base, refresh } = await boot()
    await signIn(base)
    await refresh()
    for (const entry of [{ id: first }, { id: first, context_window: 0, max_output_tokens: '4096' },
      { id: first, context_window: 8192, max_output_tokens: 16384 }]) {
      catalog = [entry]
      await refresh()
      expect(await capacity(first)).toMatchObject({ contextWindow: 32768, maxOutputTokens: 8192, defaultMaxTokens: 8192 })
    }
    modelStatus = 503
    await expect(refresh()).rejects.toThrow()
    expect(await capacity(first)).toMatchObject({ contextWindow: 32768, maxOutputTokens: 8192, defaultMaxTokens: 8192 })
  })

  it('retains persisted same-owner capacities after a real Host restart with discovery unavailable', async () => {
    catalog = [{ id: first, context_window: 65536, max_output_tokens: 16384 }]
    const { base, refresh, restart } = await boot()
    await signIn(base)
    await refresh()
    modelStatus = 503
    await restart()
    await expect(refresh()).rejects.toThrow()
    expect(await capacity(first)).toMatchObject({ contextWindow: 65536, maxOutputTokens: 16384, defaultMaxTokens: 16384 })
  })

  it('does not apply retained capacities to another signed-in account', async () => {
    catalog = [{ id: first, context_window: 65536, max_output_tokens: 16384 }]
    const { base, refresh } = await boot()
    await signIn(base)
    await refresh()
    const previousScope = configuredRoute().managedLimitsScope
    expect((await post(base, '/api/session/logout', {})).ok).toBe(true)
    loginAccount = 8
    catalog = [{ id: first }]
    await signIn(base)
    await refresh()
    expect(configuredRoute().managedLimitsScope).not.toBe(previousScope)
    expect(configuredRoute().models).toMatchObject([{ id: first }])
    expect(object((configuredRoute().models as object[])[0])).not.toHaveProperty('managedLimits')
    expect(await capacity(first)).toMatchObject({ contextWindow: 1_000_000, maxOutputTokens: undefined, defaultMaxTokens: undefined })
    catalog = [{ id: first, context_window: 16384, max_output_tokens: 2048 }]
    await refresh()
    expect(await capacity(first)).toMatchObject({ contextWindow: 16384, maxOutputTokens: 2048, defaultMaxTokens: 2048 })
  })

  it('masks retained metadata from another backend while preserving explicit manual limits', async () => {
    catalog = [{ id: first }]
    const { base, refresh } = await boot([{ id: first, contextWindow: 65536, maxTokens: 4096,
      managedLimits: { scope: productModelLimitsScope('https://another.example/harness', '7'), authoritative: true, contextWindow: 8192, maxTokens: 1024 } }])
    await signIn(base)
    await refresh()
    expect(await capacity(first)).toEqual({ contextWindow: 65536, maxOutputTokens: undefined, defaultMaxTokens: 4096 })
  })
})


describe('gateway text declarations through real Host model synchronization', () => {
  const declaration = { tools: false, vision: false, reasoning: false, stream: true, max_input_tokens: 32000 }
  it('syncs scoped capabilities, output-aware input room, explicit removal and account replacement', async () => {
    catalog = [{ id: first, context_window: 1000000, max_output_tokens: 8192,
      parameters: { 'x-text-capabilities': declaration } }, { id: second, context_window: 65536, max_output_tokens: 4096 }]
    const { base, refresh } = await boot([{ id: first, input: ['text', 'image'] }, { id: second }])
    await signIn(base)
    await refresh()
    const info = await context!.llm.resolveModelInfo('yunshu-local', first)
    expect(info).toMatchObject({ textCapabilities: { maxInputTokens: 32000, tools: false, vision: false },
      inputModalities: ['text'], context: { contextWindow: 40192 }, maxOutputTokens: 8192 })
    const small = await context!.llm.prepareCall({ provider: 'yunshu-local', model: first, maxTokens: 2048 })
    expect(small.context?.contextWindow).toBe(34048)
    expect((await context!.llm.resolveModelInfo('yunshu-local', second)).textCapabilities).toBeUndefined()
    expect((await context!.llm.listModels('yunshu-local')).find(model => model.id === first)?.textCapabilities?.tools).toBe(false)
    catalog = [{ id: first, context_window: 1000000, max_output_tokens: 8192 }]
    await refresh()
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).textCapabilities).toBeUndefined()
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).inputModalities).toEqual(['text', 'image'])
    catalog = [{ id: first, context_window: 1000000, max_output_tokens: 8192, parameters: { 'x-text-capabilities': declaration } }]
    await refresh()
    expect((await post(base, '/api/session/logout', {})).ok).toBe(true)
    loginAccount = 8
    catalog = [{ id: first }]
    await signIn(base)
    await refresh()
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).textCapabilities).toBeUndefined()
  })
  it('does not replace a valid capability declaration with a malformed successful response', async () => {
    catalog = [{ id: first, context_window: 1000000, max_output_tokens: 8192, parameters: { 'x-text-capabilities': declaration } }]
    const { base, refresh } = await boot()
    await signIn(base)
    await refresh()
    catalog = [{ id: first, parameters: { 'x-text-capabilities': { tools: true } } }]
    await expect(refresh()).rejects.toThrow()
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).textCapabilities?.tools).toBe(false)
  })
})


describe('unchanged execution metadata after real settings normalization', () => {
  const declaration = { tools: false, vision: false, reasoning: false, stream: true, max_input_tokens: 32000 }
  it('does not rewrite normalized capabilities or emit catalog/adapters changes on repeated reads', async () => {
    catalog = [{ id: first, context_window: 1000000, max_output_tokens: 8192,
      parameters: { 'x-text-capabilities': declaration } }, { id: second, context_window: 65536, max_output_tokens: 4096 }]
    const { base, refresh } = await boot()
    await signIn(base)
    await refresh()
    const descriptor = () => context!.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')!
    const initialRevision = descriptor().revision
    expect(typeof initialRevision).toBe('number')
    const settingsChanged = vi.fn()
    context!.on('settings/document-updated', (ns) => { if (ns === 'llm-pi-ai') settingsChanged() })
    const catalogChanged = vi.fn()
    context!.on('api-session/model-catalog-changed', catalogChanged)
    const adaptersChanged = vi.fn()
    context!.on('llm/adapters-updated', adaptersChanged)
    const before = requests.length
    for (let count = 0; count < 6; count++) await refresh()
    expect(descriptor().revision).toBe(initialRevision)
    expect(settingsChanged).not.toHaveBeenCalled()
    expect(catalogChanged).not.toHaveBeenCalled()
    expect(adaptersChanged).not.toHaveBeenCalled()
    expect(requests.slice(before).filter(row => row.path === '/harness/v1/models')).toHaveLength(6)
    expect(requests.slice(before).filter(row => row.path === '/harness/api/pricing')).toHaveLength(6)
    expect(requests.slice(before).filter(row => row.path === '/harness/api/status')).toHaveLength(6)
    catalog = [catalog[1]!, catalog[0]!]
    await refresh()
    expect(catalogChanged).toHaveBeenCalledTimes(1)
    const reorderedModels = configuredRoute().models
    expect(Array.isArray(reorderedModels) ? reorderedModels.map(entry => object(entry).id) : undefined).toEqual([second, first])
    const changedRevision = descriptor().revision
    const changedSettingsCount = settingsChanged.mock.calls.length
    const changedAdaptersCount = adaptersChanged.mock.calls.length
    await refresh()
    expect(descriptor().revision).toBe(changedRevision)
    expect(settingsChanged).toHaveBeenCalledTimes(changedSettingsCount)
    expect(adaptersChanged).toHaveBeenCalledTimes(changedAdaptersCount)
    expect(catalogChanged).toHaveBeenCalledTimes(1)
  })
  it('settles one real model change and the consumer refresh it triggers without a feedback loop', async () => {
    catalog = [{ id: first, context_window: 1000000, max_output_tokens: 8192,
      parameters: { 'x-text-capabilities': declaration } }]
    const { base, refresh } = await boot()
    await signIn(base)
    await refresh()
    let consumerRefreshes = 0
    let feedback = Promise.resolve()
    const changed = vi.fn()
    context!.on('api-session/model-catalog-changed', () => {
      changed()
      // Bound a broken feedback chain so the regression fails without hanging the process.
      if (consumerRefreshes < 4) {
        consumerRefreshes++
        feedback = feedback.then(async () => { await refresh() })
      }
    })
    catalog = [{ id: first, context_window: 1000000, max_output_tokens: 8192,
      parameters: { 'x-text-capabilities': { ...declaration, max_input_tokens: 24000 } } }]
    const before = requests.length
    await refresh()
    for (let count = 0; count < 6; count++) {
      const pending = feedback
      await pending
      if (pending === feedback) break
    }
    expect(changed).toHaveBeenCalledTimes(1)
    expect(consumerRefreshes).toBe(1)
    expect(requests.slice(before).filter(row => row.path === '/harness/v1/models')).toHaveLength(2)
    expect((await context!.llm.resolveModelInfo('yunshu-local', first)).textCapabilities?.maxInputTokens).toBe(24000)
  })
})


describe('version2 metadata survives real schema normalization without refresh loops', () => {
  it.each(['enum', 'boolean', 'empty', 'unverified', 'vision-outage-mapping', 'empty-mapping'])('retains exact optional fields for %s and emits no no-op events', async (kind) => {
    const declaration = { schema_version: 2, revision: 'loop-v2-' + kind, checked_at: '2026-10-31T00:00:00Z',
      tools: true, vision: kind !== 'vision-outage-mapping', reasoning: true, stream: true, max_input_tokens: 32000,
      verification: { tools: kind === 'unverified' ? 'unverified' : 'supported', vision: kind === 'vision-outage-mapping' ? 'unverified' : 'supported', reasoning: 'supported' },
      input_modalities: kind === 'vision-outage-mapping' ? ['text'] : ['text', 'image'],
      tools_config: { protocol: 'openai-chat', roundtrip_verified: true, verified_tool_choices: ['auto'], parallel_calls: 'unverified' },
      vision_config: { verified_transports: ['data_url'], verified_mime_types: ['image/png'], billing: 'input_tokens',
        ...kind === 'vision-outage-mapping' ? { operational_status: 'temporarily_unavailable', operational_reason: 'Temporary image outage.' } : {} },
      ...kind === 'empty-mapping' ? { reasoning_control_mapping: {} } : {},
      ...kind === 'vision-outage-mapping' ? { reasoning_control_mapping: { enable_thinking_with_effort: true, omit_effort_on_none: true } } : {},
      reasoning_mode: kind === 'empty' ? 'automatic' : 'configurable',
      reasoning_controls: { type: 'object', properties: kind === 'enum' ? { reasoning_effort: { type: 'string', enum: ['none', 'high'] } }
        : kind === 'empty' ? {} : { enable_thinking: { type: 'boolean' } }, additionalProperties: false },
      reasoning_omit_behavior: 'provider_default', operational_status: 'available' }
    catalog = [{ id: first, context_window: 1000000, max_output_tokens: 8192, parameters: { 'x-text-capabilities': declaration } }]
    const { base, refresh } = await boot()
    await signIn(base); await refresh()
    const initial = context!.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')!.revision
    const changed = vi.fn()
    context!.on('api-session/model-catalog-changed', changed)
    const before = structuredClone(configuredRoute())
    for (let count = 0; count < 4; count++) await refresh()
    expect(configuredRoute()).toEqual(before)
    expect(context!.settings.describe({ redactSecrets: true }).find(row => row.ns === 'llm-pi-ai')!.revision).toBe(initial)
    expect(changed).not.toHaveBeenCalled()
  })
})
