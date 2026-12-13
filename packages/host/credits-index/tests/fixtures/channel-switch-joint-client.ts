/** Own one built shipped Host and its fresh local workspace for an actual-Go joint case. */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { LlmFailure } from '@deepseek-ai/dsh-llm'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import type { StoredSession } from '../../src/session-refresh.ts'
import { launchWebScaffold, type WebScaffold } from '../../../../../apps/web/tests/scaffold.ts'
import { requireBuilt } from '../../../../../apps/web/tests/support.ts'

export const JOINT_MANAGED_BASE = 'https://8.133.202.230/harness'
export const JOINT_MODEL = 'yunshu-flash'
export const JOINT_PROVIDER = 'yunshu-local'
type OmittedHeader = 'X-Yunshu-Model-Config-Result' | 'X-Yunshu-Model-Config-Version'

export interface JointWire {
  readonly human: string | undefined
  readonly method: string
  readonly path: string
  readonly modelConfigVersion: string | null
  readonly body?: unknown
  readonly bodySha256?: string
  catalog?: unknown
  catalogCaptureFailed?: boolean
  status?: number
  requestId?: string | null
  acceptedVersion?: string | null
  configurationResult?: string | null
  transportError?: string
  omittedResponseHeader?: OmittedHeader
}

export interface JointFailure {
  readonly human: string | undefined
  readonly turn: number
  readonly step: number
  readonly hasOutput: boolean | undefined
  readonly failure: LlmFailure
  recovery?: { readonly reassemble: boolean } | undefined
}

export interface JointClient {
  readonly world: WebScaffold
  readonly sessionId: SessionId
  readonly wire: JointWire[]
  readonly failures: JointFailure[]
  readonly rejectedOrigins: string[]
  readonly home: string
  /** Install exactly one inner stream barrier after ordinary Host policy checks. */
  barrier(operation: (signal: AbortSignal) => Promise<void>): void
  /** Model a lost header on one original human's actual response, never fabricate acceptance proof or a response body. */
  omitResponseHeader(human: string, header: OmittedHeader): void
  /** Refresh the current owned catalog through the actual Go models/pricing routes. */
  refresh(): Promise<readonly string[]>
  /** Send one independently identified human message and await its durable settled turn. */
  prompt(human: string, text: string): Promise<readonly SessionEvent[]>
  /** Copy current JSONL evidence before the owned scaffold removes its persistence root. */
  persist(path: string): Promise<void>
  /** Drain the entire owned Host before restoring the network interceptor. */
  close(): Promise<void>
}

/**
 * Load normal built providers, account ownership and tools against an explicitly supplied loopback Go runtime.
 * @param options - Fresh synthetic account and exact API base; no production credentials are accepted by the driver.
 * @returns The owned Host and per-human observations, with a quiescent disposer.
 */
export async function openJointClient(options: {
  readonly apiBase: string
  readonly storedSession: StoredSession
  readonly evidenceRoot: string
  /** Reuse only this joint scope's previously quiesced, marker-bound synthetic home; do not recopy its initial credentials. */
  readonly existingHome?: string
}): Promise<JointClient> {
  const api = new URL(options.apiBase)
  if (api.protocol !== 'http:' || api.hostname !== '127.0.0.1' || api.username + api.password + api.search + api.hash !== '') {
    throw new Error('Joint client requires the fresh loopback API')
  }
  const { isAgentLoopRequest } = requireBuilt('@deepseek-ai/dsh-llm') as typeof import('@deepseek-ai/dsh-llm')
  const home = options.existingHome ?? await mkdtemp(join(tmpdir(), 'yunshu-joint-client-'))
  const lifetime = new AbortController()
  let world: WebScaffold | undefined
  let restoreNetwork = (): void => {}
  try {
    const stateDir = join(home, 'credits')
    await mkdir(stateDir, { recursive: true, mode: 0o700 })
    const marker = { scope: 'e7687c97-1e20-47f4-994a-51f5b8b8426b', apiBase: options.apiBase }
    if (options.existingHome === undefined) {
      await writeFile(join(home, 'joint-owner.json'), JSON.stringify(marker) + '\n', { flag: 'wx', mode: 0o600 })
      await writeFile(join(stateDir, 'session.json'), JSON.stringify({ ...options.storedSession,
        backendBaseUrl: JOINT_MANAGED_BASE }) + '\n', { flag: 'wx', mode: 0o600 })
    } else if (await readFile(join(home, 'joint-owner.json'), 'utf8') !== JSON.stringify(marker) + '\n') {
      throw new Error('The retained home does not belong to this fresh joint fixture')
    }
    const overlay = join(home, 'joint.patch.yml')
    await writeFile(overlay, [
      '- id: tool-registry-native', '  disabled: false', '- id: tool-registry-ptc', '  disabled: true',
      '- id: credits-index', '  config:', `    newApiBaseUrl: ${JSON.stringify(JOINT_MANAGED_BASE)}`,
      `    stateDir: ${JSON.stringify(stateDir)}`, '    baseUrl: ""', '    bridgeBaseUrl: ""',
      '- id: llm-pi-ai', '  config:', '    providers:', `      ${JOINT_PROVIDER}:`,
      '        api: openai-completions', `        baseURL: ${JSON.stringify(JOINT_MANAGED_BASE + '/v1')}`,
      '        apiKeyEnv: YUNSHU_JOINT_SYNTHETIC_ONLY', '        models:', `          - id: ${JOINT_MODEL}`,
      '- id: agent-default-model', '  config:', `    provider: ${JOINT_PROVIDER}`, `    model: ${JOINT_MODEL}`,
      '    followPolicy: false', '- id: univer', '  config:', '    telemetry: false', '',
    ].join('\n'))
    const wire: JointWire[] = [], failures: JointFailure[] = [], rejectedOrigins: string[] = []
    let human: string | undefined
    const ownedHostOrigins = new Set<string>()
    let barrier: ((signal: AbortSignal) => Promise<void>) | undefined
    const activeBarriers = new Set<Promise<void>>()
    const omittedHeaders = new Map<string, OmittedHeader>()
    const nativeFetch = globalThis.fetch
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init), url = new URL(request.url)
      if (url.origin === new URL(JOINT_MANAGED_BASE).origin && url.pathname.startsWith('/harness/')) {
        const suffix = url.pathname.slice('/harness'.length) + url.search
        const target = options.apiBase.replace(/\/+$/u, '') + suffix
        const rawBody = request.method === 'POST' && url.pathname.endsWith('/chat/completions')
          ? await request.clone().text() : undefined
        const item: JointWire = { human, method: request.method, path: url.pathname,
          modelConfigVersion: request.headers.get('X-Yunshu-Model-Config-Version'),
          ...rawBody === undefined ? {} : { body: JSON.parse(rawBody),
            bodySha256: createHash('sha256').update(rawBody).digest('hex') } }
        wire.push(item)
        try {
          const response = await nativeFetch(new Request(target, request), { redirect: 'error' })
          item.status = response.status
          item.requestId = response.headers.get('X-Oneapi-Request-Id')
          item.acceptedVersion = response.headers.get('X-Yunshu-Model-Config-Version')
          item.configurationResult = response.headers.get('X-Yunshu-Model-Config-Result')
          if (request.method === 'GET' && url.pathname.endsWith('/v1/models') && response.ok) {
            try { item.catalog = await response.clone().json() }
            catch (_unreadableCapture: unknown) {
              // The normal Host still owns decoding its unchanged response.
              item.catalogCaptureFailed = true
            }
          }
          const omitted = human === undefined ? undefined : omittedHeaders.get(human)
          if (omitted !== undefined && url.pathname.endsWith('/chat/completions')) {
            const headers = new Headers(response.headers)
            headers.delete(omitted)
            item.omittedResponseHeader = omitted
            return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
          }
          return response
        } catch (error: unknown) {
          item.transportError = error instanceof Error ? error.name : 'unknown'
          throw error
        }
      }
      if (url.origin === api.origin || ownedHostOrigins.has(url.origin)) return nativeFetch(request, { redirect: request.redirect === 'manual' ? 'manual' : 'error' })
      rejectedOrigins.push(url.origin)
      throw new Error('Joint client rejected an unowned network origin')
    })
    restoreNetwork = () => { network.mockRestore() }
    world = await launchWebScaffold({ harnessHome: home, extraOverlayPath: overlay,
      onHostOrigin: (origin) => { ownedHostOrigins.add(origin) } })
    ownedHostOrigins.add(new URL(world.baseUrl).origin)
    const live = world, ctx = live.ctx
    const account = ctx.get('harnessAccount')
    if (account === undefined) throw new Error('Normal built Host account service is missing')
    const refreshModels = account.refreshModels?.bind(account)
    if (refreshModels === undefined) throw new Error('Normal built Host catalog refresh is missing')
    await refreshModels(JOINT_MANAGED_BASE + '/v1')
    await writeFile(join(live.workspaceCwd, 'joint-fixture.ts'), [
      '// New e768 joint-local workspace; the tools must search/read only this owned fixture.',
      'export const JOINT_E768_FIXTURE = "joint-local-code-search-and-read-confirmed"',
      'export const independentResult = JOINT_E768_FIXTURE + ":preserve-tool-history"', '',
    ].join('\n'))
    const sessionId = SessionId(`joint-e768-${randomUUID()}`)
    await ctx.sessionController.create({ sessionId, cwd: live.workspaceCwd })
    ctx.on('llm/stream', async function* (request, next) {
      if (isAgentLoopRequest(request) && request.sessionId === sessionId && barrier !== undefined) {
        const operation = barrier
        barrier = undefined
        const signal = request.signal === undefined ? lifetime.signal : AbortSignal.any([request.signal, lifetime.signal])
        const pending = operation(signal)
        activeBarriers.add(pending)
        try { await pending } finally { activeBarriers.delete(pending) }
      }
      yield* next()
    })
    ctx.on('agent/request-error', async (payload, next) => {
      const item: JointFailure = { human, turn: payload.turn, step: payload.step,
        hasOutput: payload.hasOutput, failure: payload.failure }
      failures.push(item)
      const result = await next()
      if (result?.kind === 'retry') item.recovery = { reassemble: result.reassemble === true }
      return result
    }, { prepend: true })
    return {
      world: live, sessionId, wire, failures, rejectedOrigins, home,
      barrier(operation) {
        if (barrier !== undefined) throw new Error('A joint stream barrier is already armed')
        barrier = operation
      },
      omitResponseHeader(requestId, header) { omittedHeaders.set(requestId, header) },
      refresh: async () => await refreshModels(JOINT_MANAGED_BASE + '/v1'),
      async prompt(requestId, text) {
        lifetime.signal.throwIfAborted()
        if (human !== undefined) throw new Error('A joint human turn is still active')
        human = requestId
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, lifetime.signal])
        const settled = Promise.withResolvers<undefined>()
        const off = ctx.on('session/event', (session, event) => {
          if (session.id === sessionId && event.type === 'turn/end') settled.resolve(undefined)
        })
        const timer = setTimeout(() => {
          const error = new Error('Joint human did not settle within 30s')
          controller.abort(error)
          ctx.agents.get(sessionId)?.cancel({ kind: 'hook', reason: error.message })
          settled.reject(error)
        }, 30_000)
        try {
          const submitted = ctx.sessionController.prompt({ sessionId, requestId: requestId as SessionRequestId,
            mode: 'queue', content: [{ type: 'text', text }] }, signal)
          await Promise.all([submitted, settled.promise])
          const agent = ctx.agents.get(sessionId)
          if (agent === undefined) throw new Error('Normal shipped Agent was not created')
          await agent.whenIdle()
          await ctx.sessions.flush(agent.session)
          return agent.session.snapshotEvents()
        } catch (error: unknown) {
          controller.abort(error)
          const agent = ctx.agents.get(sessionId)
          agent?.cancel({ kind: 'hook', reason: 'Joint human operation failed' })
          await agent?.whenIdle()
          throw error
        } finally {
          clearTimeout(timer)
          off()
          omittedHeaders.delete(requestId)
          human = undefined
        }
      },
      async persist(path) {
        const handle = await ctx.sessionPersistence.open(sessionId, 'read')
        try {
          await writeFile(path, JSON.stringify({ header: handle.header, inheritedEventCount: handle.inheritedEventCount,
            ...await handle.read() }, null, 2) + '\n', { mode: 0o600 })
        }
        finally { await handle.close() }
      },
      async close() {
        lifetime.abort(new Error('Joint client closing'))
        barrier = undefined
        try {
          const settled = await Promise.allSettled([live.close(), ...activeBarriers])
          const errors: unknown[] = []
          for (const result of settled) {
            if (result.status === 'rejected') {
              const reason: unknown = result.reason
              errors.push(reason)
            }
          }
          if (errors.length > 0) throw new AggregateError(errors, 'Joint client did not dispose cleanly')
        }
        finally {
          restoreNetwork()
          // The joint owner keeps this synthetic refresh chain through source continuations, then removes it at QA-ENDED.
        }
      },
    }
  } catch (error: unknown) {
    lifetime.abort(error)
    const failures: unknown[] = [error]
    try {
      await world?.close().catch((closeError: unknown) => { failures.push(closeError) })
      await writeFile(join(options.evidenceRoot, 'boot-failure.json'), JSON.stringify({
        error: error instanceof Error ? error.name : 'unknown', home,
      }) + '\n', { mode: 0o600 }).catch((writeError: unknown) => { failures.push(writeError) })
    } finally {
      restoreNetwork()
      if (options.existingHome === undefined) {
        await rm(home, { recursive: true, force: true }).catch((cleanupError: unknown) => { failures.push(cleanupError) })
      }
    }
    if (failures.length > 1) throw new AggregateError(failures, 'Joint client startup or cleanup failed')
    throw error
  }
}
