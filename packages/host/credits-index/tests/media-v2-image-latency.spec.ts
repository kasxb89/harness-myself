import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { mediaSession } from './fixtures/session.ts'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { JobId } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import { MediaV2Client } from '../src/media-v2-client.ts'
import { mediaV2Object } from '../src/media-v2-protocol.ts'
import { registerMediaV2Tools } from '../src/media-v2-tools.ts'
import { registerVideoGenerationIntent } from '../src/video-generation-intent.ts'

const clock = vi.hoisted(() => ({ delay: vi.fn<(milliseconds: number, value?: unknown,
  options?: { signal?: AbortSignal }) => Promise<unknown>>() }))
vi.mock('node:timers/promises', async original => ({
  ...await original<typeof import('node:timers/promises')>(), setTimeout: clock.delay,
}))
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  clock.delay.mockReset()
})

it.each([
  { kind: 'image', imageInterval: 2000, expected: 2000 },
  { kind: 'video', imageInterval: 2000, expected: 6000 },
  { kind: 'image', imageInterval: undefined, expected: 6000 },
] as const)('polls $kind with image interval $imageInterval without another task POST', async ({ kind, imageInterval, expected }) => {
  const directory = await mkdtemp(join(tmpdir(), 'media-v2-poll-'))
  cleanups.push(async () => { await rm(directory, { recursive: true, force: true }) })
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  const scheduled = Promise.withResolvers<number>(), release = Promise.withResolvers<undefined>()
  cleanups.push(async () => { release.resolve(undefined) })
  const realClock = await vi.importActual<typeof import('node:timers/promises')>('node:timers/promises')
  // Control the producer's real delay seam, without waiting for a supplier or advancing unrelated Host timers.
  clock.delay.mockImplementation(async (milliseconds, value, options) => {
    if (milliseconds !== 2000 && milliseconds !== 6000) return realClock.setTimeout(milliseconds, value, options)
    options?.signal?.throwIfAborted()
    scheduled.resolve(milliseconds)
    const aborted = Promise.withResolvers<never>()
    const onAbort = () => { aborted.reject(options?.signal?.reason) }
    options?.signal?.addEventListener('abort', onAbort, { once: true })
    try { await Promise.race([release.promise, aborted.promise]); return value }
    finally { options?.signal?.removeEventListener('abort', onAbort) }
  })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(LocalJobRegistry)
  await ctx.plugin(ToolJobs)
  const session = mediaSession(SessionId(`image-poll-${randomUUID()}`))
  const agent: Agent = { id: session.id, ctx, session, options: {}, model: unsupportedModel(), status: 'running',
    inbox: { nextTurn: [], nextStep: [], clear: vi.fn(), append: vi.fn(), prepend: vi.fn(),
      replace: () => false, remove: () => false, splice: () => [] },
    send: vi.fn(), steer: vi.fn(), followup: vi.fn(), inject: vi.fn(), cancel: vi.fn(), whenIdle: async () => {},
    runMaintenance: async work => await work(new AbortController().signal) }
  await ctx.agents.register(agent)
  const id = randomUUID(), request = { client_operation_id: id, model: `native-${kind}`, model_version: 'schema',
    intent: 'text', parameters: { prompt: 'one requested work' }, assets: {} }
  const bytes = kind === 'image'
    ? Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/a6S8AAAAASUVORK5CYII=', 'base64')
    : Buffer.from([0, 0, 0, 16, 102, 116, 121, 112, 109, 112, 52, 50, 0, 0, 0, 0])
  const mime = kind === 'image' ? 'image/png' : 'video/mp4'
  const quote = { ...request, quote_id: 'original-quote', request_sha256: 'a'.repeat(64), retail_cny: '0.3',
    expires_at: Math.floor(Date.now() / 1000) + 600, operation_state: 'quoted' }
  const pending = { id: 'original-task', model: request.model, kind, status: 'running', is_final: false,
    created_at: 1, updated_at: 1, artifacts: [] }
  const complete = { ...pending, status: 'succeeded', is_final: true, updated_at: 2,
    artifacts: [{ key: 'original-output', order: 0, type: kind, mime_type: mime, bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      content_url: '/v1/tasks/original-task/artifacts/original-output/content' }] }
  const calls: { path: string; method: string }[] = []
  const account = { owner: 'synthetic-poll-owner', fetch: async (path: string, init: RequestInit): Promise<Response> => {
    calls.push({ path, method: init.method ?? 'GET' })
    let data: unknown
    if (path === '/v1/media-v2/quotes') data = quote
    else if (path === '/v1/media-v2/tasks') data = { task: pending, replayed: false }
    else if (path === `/v1/media-v2/operations/${id}`) data = {
      client_operation_id: id, quote_id: quote.quote_id, state: 'accepted', task: complete }
    else if (path === '/v1/media-v2/tasks/original-task') data = { task: complete }
    else if (path === complete.artifacts[0]!.content_url) return new Response(bytes, { headers: { 'content-type': mime } })
    else throw new Error(`Unexpected synthetic request: ${path}`)
    return new Response(JSON.stringify({ success: true, data }))
  } }
  const client = new MediaV2Client({ baseUrl: 'https://synthetic.invalid', directory, timeoutMs: 1000, creditsPerYuan: 1000,
    output: async () => ({ write: async (name, content) => {
      const path = join(directory, name); await writeFile(path, content); return { path }
    }, publish: async () => { throw new Error('Unused') } }) })
  await client.quote(account, request, new AbortController().signal)
  await ctx.plugin(async (scope: Context) => {
    await registerVideoGenerationIntent(scope)
    scope.inject(['tools', 'jobs'], (owner) => {
      registerMediaV2Tools(owner, { client, pollIntervalMs: 6000,
        ...imageInterval === undefined ? {} : { imagePollIntervalMs: imageInterval }, taskTimeoutMs: 30_000,
        capture: async () => account, readAsset: async () => { throw new Error('No materials requested') } })
    })
  })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({ source: { kind: 'user' },
    content: [{ type: 'text', text: 'Generate the one requested work.' }] }), { surfaceOp: 'append' })
  const callId = ToolCallId('original-generation'), args = { client_operation_id: id }
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'generate_media_operation', arguments: JSON.stringify(args) })
  const returned = await executeToolFixture(ctx, { name: 'generate_media_operation', arguments: args, callId,
    agent, signal: new AbortController().signal })
  const result = mediaV2Object(JSON.parse(returned.content.filter(part => part.type === 'text').map(part => part.text).join('')))
  expect(result.status, JSON.stringify(result)).toBe('background')
  const jobId = JobId(String(result.job_id))
  try {
    expect(await scheduled.promise).toBe(expected)
    expect(calls.filter(call => call.path === '/v1/media-v2/tasks' && call.method === 'POST')).toHaveLength(1)
    expect(calls.filter(call => call.path.includes('/operations/'))).toHaveLength(0)
  } finally {
    release.resolve(undefined)
    expect((await ctx.jobs.wait(jobId, 2000, agent.id)).status).toBe('completed')
  }
  const record = await client.record(account, id)
  expect(record.task?.id).toBe(pending.id)
  expect(record.saved).toHaveLength(1)
  expect(calls.filter(call => call.method === 'POST')).toEqual([
    { path: '/v1/media-v2/quotes', method: 'POST' }, { path: '/v1/media-v2/tasks', method: 'POST' },
  ])
})
