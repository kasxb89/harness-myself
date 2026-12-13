/** Offline upgrade from the Yunshu 0.2.1-alpha.2 v4 media log and version-one operation store. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { logPath } from '@deepseek-ai/dsh-session-persistence-jsonl/src/format.ts'
import { expect, it, vi } from 'vitest'
import { registerMediaSelectionProjection } from '../src/media-request-selection.ts'
import { videoGenerationIntentProjection } from '../src/video-generation-intent.ts'
import { MediaV2Client, type MediaV2Account } from '../src/media-v2-client.ts'
import { mediaV2Object, parseMediaV2Quote, parseMediaV2Task } from '../src/media-v2-protocol.ts'

it('reopens the original Yunshu v4 chat twice and recovers an accepted media operation by GET only', async () => {
  // Frozen physical rows based on the 2c5f4335 native-media example. All IDs and the
  // accepted receipt are synthetic. Never regenerate the input using the new encoder.
  const raw = await readFile(new URL('./fixtures/yunshu-021-media.session.v4.jsonl', import.meta.url), 'utf8')
  const rows: unknown[] = raw.trimEnd().split('\n').map(line => JSON.parse(line))
  const events = rows.slice(1)
  const id = SessionId('synthetic-yunshu-021')
  const operation = '8a89a339-949a-4616-8b41-19798a19bb13'
  const prompt = '生成一条五秒的日落视频，保留原任务编号。'
  const root = await mkdtemp(join(tmpdir(), 'yunshu-021-upgrade-'))
  try {
    const logs = join(root, 'sessions')
    const file = logPath(logs, '/synthetic/yunshu-project', id, 'none')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, raw, { flag: 'wx' })

    const baseUrl = 'https://synthetic.invalid'
    const owner = 'synthetic-account'
    const directory = join(root, 'media')
    const receiptDir = join(directory, createHash('sha256').update(baseUrl + '\n' + owner).digest('hex'))
    await mkdir(receiptDir, { recursive: true })
    const task = { id: 'task-synthetic', model: 'synthetic-video', kind: 'video', status: 'running',
      is_final: false, created_at: 1782000000, updated_at: 1782000000, artifacts: [] }
    const request = { client_operation_id: operation, model: task.model, model_version: 'v1',
      intent: 'text', parameters: { prompt, seconds: 5 }, assets: {} }
    const quote = { ...request, quote_id: 'quote-synthetic', request_sha256: 'a'.repeat(64), retail_cny: '0.30',
      credits: 300, credits_per_yuan: 1000, expires_at: 1782000600, operation_state: 'quoted' }
    await writeFile(join(receiptDir, operation + '.json'), JSON.stringify({
      version: 1, state: 'accepted', owner, updated_at: 1782000000000, request, quote, task,
    }) + '\n', { flag: 'wx', mode: 0o600 })
    const calls: string[] = []
    const account: MediaV2Account = { owner, fetch: async (path, init) => {
      calls.push((init.method ?? 'GET') + ' ' + path)
      if ((init.method ?? 'GET') !== 'GET' || init.body !== undefined) throw new Error('Unexpected mutation')
      if (path === '/v1/media-v2/operations/' + operation) {
        return Response.json({ success: true, data: { client_operation_id: operation, state: 'accepted', quote_id: quote.quote_id, task } })
      }
      if (path === '/v1/media-v2/tasks/' + task.id) return Response.json({ success: true, data: { task } })
      throw new Error('Unexpected recovery target')
    } }
    const beforeSubmit = vi.fn(async () => { throw new Error('Accepted work cannot be submitted again') })
    let afterFirstOpen: string | undefined
    for (const restart of [false, true]) {
      const ctx = new Context()
      try {
        await mountAgentLoopTestDependencies(ctx)
        await ctx.plugin(Jsonl, { root: logs, compression: 'none' })
        await ctx.plugin(AgentLoop, {})
        const choices = await registerMediaSelectionProjection(ctx)
        const intents = await ctx.sessionProjections.register(videoGenerationIntentProjection)
        const attempts = vi.fn()
        ctx.on('agent/request', async (_payload, next) => { attempts(); return next() })
        ctx.on('tools/pre-execute', async (_payload, next) => { attempts(); return next() })
        const handle = await ctx.agents.resume({ resumeSessionId: id })
        try {
          const agent = handle.agent
          await agent.whenIdle()
          // Restore appends one boundary after a completed turn. A second open
          // must recognize this terminal marker rather than adding another.
          const loaded = agent.session.snapshotEvents()
          expect(loaded.slice(0, events.length)).toStrictEqual(events)
          expect(loaded.slice(events.length)).toEqual([{
            type: 'session/end-seed', data: {}, seq: events.length, time: expect.any(Number),
          }])
          expect(agent.inbox.nextTurn).toEqual([])
          expect(agent.inbox.nextStep).toEqual([])
          expect(attempts).not.toHaveBeenCalled()
          const state = choices.stateOf(agent.session)
          expect(state.humans).toEqual([{ seq: 6, text: prompt, requestId: 'synthetic-request-021' }])
          expect(state.selections['synthetic-request-021']).toEqual(mediaV2Object(events[0]).data)
          expect(intents.stateOf(agent.session).calls).toMatchObject([{ callId: 'synthetic-generation', rootCallSeq: 10 }])
          const block = agent.session.deriveMessages().find(message => message.role === 'tool')?.content[0]
          if (block?.type !== 'text') throw new Error('Missing original tool receipt')
          const receipt = mediaV2Object(JSON.parse(block.text))
          expect(receipt.client_operation_id).toBe(operation)
          expect(parseMediaV2Quote(receipt.quote)).toMatchObject(quote)
          expect(parseMediaV2Task(receipt.task)).toEqual(task)
          const client = new MediaV2Client({ baseUrl, directory, timeoutMs: 1000, creditsPerYuan: 1000 })
          expect(await client.record(account, operation)).toMatchObject({ state: 'accepted', request, task })
          expect(calls).toHaveLength(0)
          if (restart) {
            // Exercise the real duplicate-submission fence, with only an in-memory GET responder.
            const restored = await client.submit(account, operation, new AbortController().signal, beforeSubmit)
            expect(restored).toMatchObject({ state: 'accepted', request, task, quote })
          }
          await ctx.sessions.flush(agent.session)
        } finally { await handle.dispose() }
      } finally { await ctx.fiber.dispose() }
      const disk = await readFile(file, 'utf8')
      expect(disk.startsWith(raw)).toBe(true)
      expect(disk.slice(raw.length).trimEnd().split('\n')).toHaveLength(1)
      expect(JSON.parse(disk.slice(raw.length))).toEqual({
        type: 'session/end-seed', data: {}, seq: events.length, time: expect.any(Number),
      })
      if (restart) expect(disk).toBe(afterFirstOpen)
      else afterFirstOpen = disk
    }
    expect(beforeSubmit).not.toHaveBeenCalled()
    expect(calls).toEqual(['GET /v1/media-v2/operations/' + operation, 'GET /v1/media-v2/tasks/' + task.id])
  } finally { await rm(root, { recursive: true, force: true }) }
})
