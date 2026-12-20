/** Run the installed IM host in a Cordis plugin context with synthetic local services only. */
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context, type Plugin } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { imFixtures, inboundText, type ImFixture } from './im-channel-fixtures'

const product = createRequire(new URL('../../../packages/bundle/web-app/package.json', import.meta.url))
const root = dirname(product.resolve('@xmanrui/dsh-im/package.json'))
const load = async (file: string): Promise<unknown> => import(pathToFileURL(join(root, file)).href)
const channels = [...imFixtures.map(fixture => fixture.channel), 'office']
const unexpectedFetch = vi.fn(() => { throw new Error('No network in offline IM tests') })

beforeEach(() => {
  const home = join(tmpdir(), 'im-empty-' + randomUUID())
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('EMAIL_CHANNEL_ENABLED', '1')
  vi.stubGlobal('fetch', unexpectedFetch.mockClear())
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  expect(unexpectedFetch).not.toHaveBeenCalled()
})

type Route = { path: string; fetch: (request: Request) => Promise<Response> }
type GatewayCall = { namespace: string; method: string; args: unknown; peer?: unknown; signal?: AbortSignal }

function localHost() {
  const ctx = new Context()
  const routes = new Map<string, Route>()
  const browserPeer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const calls: GatewayCall[] = []
  const gateway = {
    async invoke(request: GatewayCall) {
      calls.push(request)
      if (request.namespace === 'models') return { groups: [], failures: [] }
      if (request.method === 'prompt') return { accepted: true }
      return []
    },
    async *stream(request: GatewayCall) {
      calls.push(request)
      yield { type: 'baseline', value: { workspaces: [] } }
    },
  }
  const connection = {
    browserPeer,
    fetch: {
      register(route: Route) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
  }
  const credentials = { resolve: vi.fn(), set: vi.fn(), unset: vi.fn() }
  ctx.provide('credentials', credentials)
  ctx.provide('connection', connection)
  ctx.provide('typertGateway', gateway)
  ctx.provide('workspaceController', {})
  ctx.provide('sessionController', {})
  ctx.provide('agents', { get: () => undefined })
  return { ctx, routes, browserPeer, calls, credentials, gateway }
}

it('loads every packaged IM channel and reads status with no saved accounts in a real Cordis child', async () => {
  const { ctx, routes, browserPeer, calls, credentials } = localHost()
  // iMessage status probes both Messages automation and SQLite on macOS.
  // Keep those probes inside the fixture even when the test runs on a real Mac.
  const probe = vi.spyOn(childProcess, 'execFile').mockImplementation(() => {
    throw new Error('No external commands in IM status tests')
  })
  syncBuiltinESMExports()
  try {
    await ctx.plugin(await load('lib/index.js') as Plugin)
    expect(new Set(channels).size).toBe(14)
    for (const channel of channels) {
      const method = 'dsh-im/' + channel
      const route = routes.get('/api/' + method)
      expect.soft(route, channel).toBeDefined()
      if (!route) continue
      const request = new Request('http://127.0.0.1' + route.path, {
        method: 'POST',
        headers: { host: '127.0.0.1', 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request', rpcId: channel, method,
          payload: { method: 'connection.status', payload: {} },
        }),
      })
      const response = await route.fetch(request)
      expect.soft(await response.json(), channel).toMatchObject({ rpcId: channel, result: { ok: true } })
    }
    expect(calls.some(call => call.method === 'modelCatalog')).toBe(false)
    expect(calls).toContainEqual(expect.objectContaining({ namespace: 'models', method: 'catalog', args: {} }))
    for (const call of calls) expect(call.peer).toBe(browserPeer)
    expect(credentials.set).not.toHaveBeenCalled()
    expect(credentials.unset).not.toHaveBeenCalled()
  } finally {
    probe.mockRestore()
    syncBuiltinESMExports()
    await ctx.fiber.dispose()
  }
  expect(browserPeer.signal.aborted).toBe(false)
})

type HarnessClient = {
  rpc(method: string, payload?: unknown, timeoutMs?: number, options?: { rpcId: string }): Promise<unknown>
  executeCommand(sessionId: string, line: string): Promise<unknown>
}

async function connectClient(ctx: Context, { channel, client }: ImFixture) {
  const { harnessConnection } = await load('plugin-src/host/harness-connection.mjs') as {
    harnessConnection: (ctx: Context) => { apiProxy: unknown; interactionScope: unknown }
  }
  const { createHarnessCommandExecutor } = await load('plugin-src/host/harness-command-executor.mjs') as {
    createHarnessCommandExecutor: (ctx: Context) => unknown
  }
  const file = channel === 'matrix' ? 'matrix-harness-client' : 'harness-client'
  const clients = await load(`src/channels/${channel}/${file}.mjs`) as Record<string, new (options: object) => HarnessClient>
  const Client = clients[client]
  if (!Client) throw new Error('Missing channel client ' + client)
  const child = await ctx.plugin({
    name: 'im-local-' + channel,
    inject: ['connection', 'typertGateway'],
    apply: () => undefined,
  })
  const connection = harnessConnection(child.ctx)
  expect(connection.interactionScope).toBe(ctx)
  return new Client({ ...connection, commandExecutor: createHarnessCommandExecutor(child.ctx) })
}

async function receiveText(fixture: ImFixture, client: HarnessClient) {
  const { channel, parser, route } = fixture
  if (parser) {
    type Message = { content?: string; text?: string | { content: string }; message?: { content: string } }
    const module = await load(`src/channels/${channel}/${parser.file}.mjs`) as Record<string, (...args: unknown[]) => Message | Promise<Message>>
    const parse = module[parser.entry]
    if (!parse) throw new Error('Missing channel parser ' + parser.entry)
    const message = await parse(...parser.args)
    if (typeof message.text === 'string') return message.text
    return message.content ?? message.text?.content ?? message.message?.content
  }

  expect(channel).toBe('whatsapp')
  const { WhatsappHarnessBridge } = await load('src/channels/whatsapp/whatsapp-bridge.mjs') as {
    WhatsappHarnessBridge: new (options: object) => { accept(message: object): Promise<void>; waitForIdle(): Promise<void> }
  }
  const seen = new Set<string>()
  const sendText = vi.fn()
  const bridge = new WhatsappHarnessBridge({
    bot: { sendText },
    state: { hasSeen: (id: string) => seen.has(id), markSeen: (id: string) => seen.add(id) },
    harness: client,
  })
  const input = {
    messageId: 'whatsapp:1', kind: 'direct', conversationId: route.jid, senderId: route.jid,
    content: '/status', replyTarget: route, addressed: true,
  }
  await bridge.accept(input)
  await bridge.waitForIdle()
  await bridge.accept(input)
  expect(sendText).toHaveBeenCalledExactlyOnceWith(route, expect.stringContaining('WhatsApp'))
  return inboundText
}

it.each(imFixtures)('$channel uses the host peer for local RPC and validates outbound routes', async (fixture) => {
  const { ctx, calls, browserPeer } = localHost()
  const { channel, kind, route } = fixture
  try {
    const client = await connectClient(ctx, fixture)
    const text = await receiveText(fixture, client)
    expect(text).toBe(inboundText)
    const sessionId = 'existing-session'
    const rpcId = channel + '-original-request'
    const payload = { sessionId, mode: 'queue', content: [{ type: 'text', text }] }
    expect(await client.rpc('session.list', {})).toEqual([])
    expect(await client.rpc('workspace.list')).toEqual({ workspaces: [] })
    expect(await client.rpc('llm.models')).toEqual({ groups: [], failures: [] })
    expect(await client.rpc('session.prompt', payload, 5000, { rpcId })).toEqual({ accepted: true })
    await client.executeCommand(sessionId, '/compact')
    expect(calls.map(({ namespace, method, args }) => [namespace, method, args])).toEqual([
      ['session', 'list', { _request: {} }],
      ['workspace', 'follow', {}],
      ['models', 'catalog', {}],
      ['session', 'prompt', { request: { requestId: rpcId, ...payload } }],
      ['commands', 'execute', { agentId: sessionId, line: '/compact', submittedAttachments: [] }],
    ])
    for (const call of calls) expect(call.peer).toBe(browserPeer)
    expect(calls[1]?.signal?.aborted).toBe(true)

    const { createDeliveryAdapter } = await load('plugin-src/host/delivery-adapter.mjs') as {
      createDeliveryAdapter: (config: object) => { sendText(botId: string, target: object, text: string): Promise<unknown> }
    }
    const sendProactiveText = vi.fn()
    const adapter = createDeliveryAdapter({
      channel, workspaces: {}, coreController: { sendProactiveText }, stateFor: async () => ({}),
    })
    const target = { targetId: 'target', name: 'fixture', kind, route }
    const botId = channel + '-bot'
    await expect(adapter.sendText(botId, target, '已收到')).resolves.toEqual({ sent: true })
    await expect(adapter.sendText(botId, { ...target, route: {} }, '拒绝')).rejects.toThrow()
    expect(sendProactiveText).toHaveBeenCalledExactlyOnceWith(botId, target, '已收到', {})
  } finally {
    await ctx.fiber.dispose()
  }
  expect(browserPeer.signal.aborted).toBe(false)
})

it('does not resubmit messages or commands after an unknown dispatch outcome', async () => {
  const { ctx, browserPeer, gateway } = localHost()
  const fixture = imFixtures.find(entry => entry.channel === 'weixin')
  if (!fixture) throw new Error('Missing weixin fixture')
  try {
    const client = await connectClient(ctx, fixture)
    const invoke = vi.spyOn(gateway, 'invoke').mockRejectedValue(new Error('Response lost'))
    const payload = { sessionId: 'existing', mode: 'queue', content: [{ type: 'text', text: inboundText }] }
    await expect(client.rpc('session.prompt', payload, 5000, { rpcId: 'original' })).rejects.toThrow()
    await expect(client.executeCommand('existing', '/compact')).rejects.toThrow('Response lost')
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(invoke.mock.calls.map(([call]) => call.method)).toEqual(['prompt', 'execute'])
    for (const [call] of invoke.mock.calls) expect(call.peer).toBe(browserPeer)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('receives an Office connector event and returns its result on the matching job path', async () => {
  const { OfficeTransport } = await load('src/channels/office/office-transport.mjs') as {
    OfficeTransport: new (options: object) => {
      stream(options: object): Promise<void>
      completeJob(id: string, lease: string, result: object): Promise<unknown>
    }
  }
  const fetchImpl = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(new Response('id: 7\nevent: job\ndata: {"jobId":"fixture-job"}\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
  const transport = new OfficeTransport({ baseUrl: 'https://office.invalid', deviceId: 'fixture', token: 'fixture', fetchImpl })
  const onEvent = vi.fn()
  // A finite stream deliberately exercises the disconnection path after dispatch.
  await expect(transport.stream({ onEvent })).rejects.toThrow('AI Office SSE stream ended')
  expect(onEvent).toHaveBeenCalledExactlyOnceWith({ id: '7', type: 'job', data: { jobId: 'fixture-job' } })
  const result = { text: '已收到' }
  await expect(transport.completeJob('fixture-job', 'local-lease', result)).resolves.toEqual({ ok: true })
  expect(fetchImpl).toHaveBeenCalledTimes(2)
  expect(fetchImpl.mock.calls[0]?.[0].pathname).toBe('/api/harness/connector/stream')
  expect(fetchImpl.mock.calls[1]?.[0].pathname).toBe('/api/harness/connector/jobs/fixture-job/result')
  expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
    method: 'POST', body: JSON.stringify(result), headers: { 'x-harness-lease-token': 'local-lease' },
  })
})
