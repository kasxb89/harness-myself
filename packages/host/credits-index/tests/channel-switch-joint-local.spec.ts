/** Opt-in new actual Go → built product Host/Agent/tools integration; no real vendor transport. */
import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openJointClient, JOINT_MODEL, JOINT_PROVIDER, type JointClient } from './fixtures/channel-switch-joint-client.ts'

const readyPath = process.env.DSH_CHANNEL_SWITCH_JOINT_READY
const outputParent = process.env.DSH_CHANNEL_SWITCH_JOINT_OUTPUT
const existingHome = process.env.DSH_CHANNEL_SWITCH_JOINT_HOME
const phase = process.env.DSH_CHANNEL_SWITCH_JOINT_PHASE ?? 'main'
const scope = 'e7687c97-1e20-47f4-994a-51f5b8b8426b'
const apiSource = 'ca5ad0dc247a594b1ca0568b4efac44cc8e5526b'
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const readySchema = z.object({ scope: z.literal(scope), source_base: z.literal(apiSource),
  status: z.literal('READY_PLAN_CONFIGURED_NO_MODEL_REQUESTS'), physical_base: z.url(), private_manifest: z.string(),
  actual_provider_paid: z.literal(0), outbound_egress_blocked: z.literal(true), synthetic_only: z.literal(true),
  client_tool_plan: z.unknown(), stage_request_directory: z.string(), stage_response_directory: z.string(),
  stage_contract: z.string(), private_manifest_sha256: z.string(),
  fixture_source_sha256: z.string().regex(/^[a-f0-9]{64}$/u), binary_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  pid: z.number().int().positive() })
const privateSchema = z.object({ scope: z.literal(scope), source_base: z.literal(apiSource), physical_base: z.url(),
  storedSession: z.object({ token: z.string().min(1), backendBaseUrl: z.literal('https://8.133.202.230/harness'),
    expiresAt: z.string(), account: z.object({ id: z.literal('792'), phone: z.string().min(1) }),
    upstream: z.object({ token: z.string().min(1), refresh: z.string().min(1), expiresAt: z.string() }),
    relay: z.object({ key: z.string().min(1), id: z.number().int().positive() }) }),
  control_headers: z.object({ 'X-Joint-Fixture-Control': z.string().min(1), 'X-Joint-Fixture-Scope': z.literal(scope) }) })
const financeSchema = z.looseObject({ consume_count: z.number().int(),
  consume_rows: z.array(z.looseObject({ request_id: z.string() })) })
const statusSchema = z.object({ scope: z.literal(scope), stage: z.enum(['A', 'B', 'later']), model_version: z.string().regex(/^[a-f0-9]{64}$/u),
  plan_ready: z.boolean(), provider_posts: z.number().int(), requests: z.number().int(),
  finance: financeSchema, audit_failed: z.boolean() }).loose()
type Status = z.infer<typeof statusSchema>
const gatewayEventSchema = z.object({ scope: z.literal(scope), event: z.literal('gateway-request'),
  detail: z.object({ path: z.string(), request_id: z.string(), request_body_sha256: z.string(),
    provider_post_delta: z.number().int() }).loose() }).loose()
const plan = {
  steps: [
    { label: 'actual-code-search', trigger_contains: 'JOINT_E768_HUMAN', tool_name: 'grep',
      arguments: { pattern: 'JOINT_E768_FIXTURE', path: '.', include: '*.ts' },
      expected_result_contains: 'joint-local-code-search-and-read-confirmed', final_text: 'JOINT_E768_SEARCH_READ_COMPLETE' },
    { label: 'actual-file-read', trigger_contains: 'JOINT_E768_HUMAN', tool_name: 'read',
      arguments: { file_path: 'joint-fixture.ts', offset: 1, limit: 20 },
      expected_result_contains: 'joint-local-code-search-and-read-confirmed', final_text: 'JOINT_E768_SEARCH_READ_COMPLETE' },
  ],
  history_markers: ['JOINT_E768_FIRST_A', 'joint-local-code-search-and-read-confirmed'],
  human_marker: 'JOINT_E768_HUMAN',
  faults: [{ trigger_contains: 'JOINT_E768_PARTIAL_ERROR', kind: 'partial_error' },
    { trigger_contains: 'JOINT_E768_ACCEPTED_EOF', kind: 'accepted_eof' }],
}

describe.skipIf(readyPath === undefined)('new actual Go product channel switch joint integration', () => {
  let ready: z.infer<typeof readySchema>
  let actor: z.infer<typeof privateSchema>
  let output: string
  let client: JointClient | undefined
  let current: Status
  let stageDirectories: { requests_dir: string; responses_dir: string }
  const turns: Record<string, unknown>[] = []
  const controls: Record<string, unknown>[] = []
  const errors: string[] = []
  const nativeFetch = globalThis.fetch

  async function save(name: string, value: unknown): Promise<void> {
    await writeFile(join(output, name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  }

  async function status(): Promise<Status> {
    const response = await nativeFetch(ready.physical_base + '/__joint/status', {
      headers: actor.control_headers, redirect: 'error', signal: AbortSignal.timeout(5_000),
    })
    expect(response.status).toBe(200)
    const observed = statusSchema.parse(await response.json())
    expect(observed.audit_failed).toBe(false)
    current = observed
    return observed
  }

  async function control(path: '/switch' | '/revision' | '/later', extra: Record<string, unknown> = {}, signal?: AbortSignal) {
    const before = await status()
    const operationKey = randomUUID()
    const body = JSON.stringify({ scope, operation_key: operationKey, action: path.slice(1),
      expected_stage: before.stage, expected_version: before.model_version, ...extra })
    const entry = { operationKey, path, body_sha256: digest(body), before, state: 'intent' }
    controls.push(entry)
    await save(`control-${operationKey}-intent.json`, entry)
    signal?.throwIfAborted()
    const pending = join(stageDirectories.requests_dir, '.' + operationKey + '.tmp')
    await writeFile(pending, body + '\n', { flag: 'wx', mode: 0o600 })
    await link(pending, join(stageDirectories.requests_dir, operationKey + '.json'))
    await unlink(pending)
    // The API owner's responder is the only stage writer. An unknown result is never replaced or replayed.
    const resultPath = join(stageDirectories.responses_dir, operationKey + '.json')
    await expect.poll(async () => {
      signal?.throwIfAborted()
      return await stat(resultPath).then(() => true, (error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
        throw error
      })
    }, { timeout: 21_000 }).toBe(true)
    const raw = await readFile(resultPath)
    const observed: unknown = JSON.parse(raw.toString('utf8'))
    await save(`control-${operationKey}-response.json`, { operationKey, response_sha256: digest(raw), observed })
    const result = z.object({ scope: z.literal(scope), operation_key: z.literal(operationKey), status: z.literal('CONFIRMED'),
      result: z.object({ success: z.literal(true), status: statusSchema }) }).parse(observed)
    entry.state = 'confirmed'
    current = result.result.status
    if (path === '/switch' || path === '/revision') expect(current.model_version).not.toBe(before.model_version)
    return current
  }

  async function gatewayEvents(bodyHashes: ReadonlySet<string>) {
    const rows: z.infer<typeof gatewayEventSchema>[] = []
    for (const name of await readdir(join(dirname(ready.private_manifest), 'events'))) {
      if (!name.endsWith('-gateway-request.json')) continue
      const value = gatewayEventSchema.parse(JSON.parse(await readFile(join(dirname(ready.private_manifest), 'events', name), 'utf8')))
      if (value.detail.path === '/v1/chat/completions' && bodyHashes.has(value.detail.request_body_sha256)) rows.push(value)
    }
    return rows
  }

  async function runHuman(label: string, text: string,
    expectation: { modelHTTP: number; providerPOST: number; tools: number; success: boolean },
    omitHeader?: 'X-Yunshu-Model-Config-Result' | 'X-Yunshu-Model-Config-Version') {
    if (client === undefined) throw new Error('Joint Host is not ready')
    const human = randomUUID(), before = await status()
    await save(`human-${human}-intent.json`, { human, label, text, before, expectation })
    if (omitHeader !== undefined) client.omitResponseHeader(human, omitHeader)
    const events = await client.prompt(human, text + ` [original-human:${human}]`)
    const wire = client.wire.filter(item => item.human === human && item.path.endsWith('/chat/completions'))
    const bodyHashes = new Set(wire.map(item => item.bodySha256).filter((value): value is string => value !== undefined))
    await expect.poll(async () => {
      await status()
      return (await gatewayEvents(bodyHashes)).length
    }, { timeout: 5_000 }).toBeGreaterThanOrEqual(wire.length)
    const gateways = await gatewayEvents(bodyHashes)
    const after = await status()
    const failures = client.failures.filter(item => item.human === human)
    const humanEvent = events.findLast(event => event.type === 'user/message' && JSON.stringify(event.data).includes(human))
    if (humanEvent?.type !== 'user/message') throw new Error('Original human was not durably recorded')
    const originalTurn = events.findLast(event => event.type === 'turn/end')
    if (originalTurn?.type !== 'turn/end') throw new Error('Owned turn did not terminate')
    const turn = originalTurn.data.turn
    const toolCalls = events.filter(event => event.type === 'tool/call' && event.data.turn === turn)
    const toolResults = events.filter(event => event.type === 'tool/result' && event.data.turn === turn)
    const retried = events.filter(event => event.type === 'llm/retry' && event.data.turn === turn)
    const requestIds = new Set(gateways.map(row => row.detail.request_id))
    const consumeRows = after.finance.consume_rows.filter(row => requestIds.has(row.request_id))
    const entry = { human, label, turn, before, after, expectation, modelHTTP: wire.length,
      providerPOST: after.provider_posts - before.provider_posts, consume: after.finance.consume_count - before.finance.consume_count,
      wire, failures, toolCalls, toolResults, genericRetries: retried, gateways, consumeRows, termination: originalTurn.data.reason }
    turns.push(entry)
    await save(`human-${human}-observed.json`, entry)
    expect.soft(entry.modelHTTP, label + ' model HTTP').toBe(expectation.modelHTTP)
    expect.soft(entry.providerPOST, label + ' actual Go vendor POST').toBe(expectation.providerPOST)
    expect.soft(gateways.length, label + ' no hidden HTTP replay').toBe(wire.length)
    expect.soft(gateways.reduce((total, row) => total + row.detail.provider_post_delta, 0)).toBe(entry.providerPOST)
    expect.soft(consumeRows.length, label + ' consumes joined by original request IDs').toBe(entry.consume)
    expect.soft(toolCalls.length, label + ' real tool calls').toBe(expectation.tools)
    expect.soft(toolResults.length, label + ' real tool results').toBe(expectation.tools)
    expect.soft(retried.length, label + ' no generic resend').toBe(0)
    expect.soft(events.filter(event => event.type === 'user/message' && JSON.stringify(event.data).includes(human))).toHaveLength(1)
    expect.soft(client.world.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: JOINT_PROVIDER, model: JOINT_MODEL })
    const latestHeader = events.findLast(event => event.type === 'request/header')
    if (latestHeader?.type !== 'request/header') throw new Error('Normal request header was not persisted')
    const catalog = client.wire.findLast(item => item.catalog !== undefined)
    const capacities = z.object({ data: z.array(z.object({ id: z.string(), context_window: z.number().int().positive(),
      max_output_tokens: z.number().int().positive(), default_max_output_tokens: z.number().int().positive().optional() })) })
      .parse(catalog?.catalog).data.find(row => row.id === JOINT_MODEL)
    if (capacities === undefined) throw new Error('Actual normal Go model capacity was not captured')
    const currentCap = capacities.default_max_output_tokens ?? capacities.max_output_tokens
    expect.soft(latestHeader.data.header.config).toMatchObject({ provider: JOINT_PROVIDER, model: JOINT_MODEL, maxTokens: currentCap })
    expect.soft(latestHeader.data.header.adapterDefaults?.maxTokens).toBe(true)
    expect.soft(client.world.ctx.agents.get(client.sessionId)?.session.requestContext()?.contextWindow).toBe(capacities.context_window)
    for (const item of wire) {
      const body = z.object({ model: z.literal(JOINT_MODEL), max_tokens: z.number(), messages: z.array(z.unknown()),
        tools: z.array(z.unknown()) }).parse(item.body)
      expect.soft(body.max_tokens).toBeGreaterThan(0)
      expect.soft(body.max_tokens).toBeLessThanOrEqual(currentCap)
      expect.soft(JSON.stringify(body.messages)).toContain(human)
      if (label !== 'initial-A-tools' && phase === 'main') expect.soft(JSON.stringify(body.messages)).toContain('JOINT_E768_FIRST_A')
    }
    if (expectation.success) {
      expect.soft(originalTurn.data.reason.kind, label + ' terminal success').not.toBe('error')
      expect.soft(toolCalls.map(event => event.type === 'tool/call' ? event.data.name : '')).toEqual(['grep', 'read'])
      expect.soft(JSON.stringify(toolResults)).toContain('joint-local-code-search-and-read-confirmed')
      expect.soft(entry.consume, label + ' positive consume count').toBe(expectation.providerPOST)
    } else {
      expect.soft(originalTurn.data.reason.kind, label + ' terminal failure').toBe('error')
      expect.soft(entry.consume, label + ' no repeated accepted consume').toBeLessThanOrEqual(expectation.providerPOST)
    }
    return entry
  }

  beforeAll(async () => {
    if (readyPath === undefined || outputParent === undefined) throw new Error('Joint ready and new evidence parent are required')
    expect(['baseline', 'main', 'quiet']).toContain(phase)
    const raw = await readFile(readyPath)
    ready = readySchema.parse(JSON.parse(raw.toString('utf8')))
    const base = new URL(ready.physical_base)
    expect(base.protocol).toBe('http:')
    expect(base.hostname).toBe('127.0.0.1')
    expect(base.username + base.password + base.pathname + base.search + base.hash).toBe('/')
    const runtimeReady = join(dirname(ready.private_manifest), 'API-FIXTURE-READY.json')
    const runtime = z.object({ source_base: z.literal(apiSource), pid: z.literal(ready.pid),
      outbound_egress_blocked: z.literal(true), synthetic_only: z.literal(true), actual_provider_paid: z.literal(0) })
      .parse(JSON.parse(await readFile(runtimeReady, 'utf8')))
    expect(runtime.source_base).toBe(apiSource)
    const stage = z.object({ scope: z.literal(scope), api_pid: z.literal(ready.pid),
      stage_requests: z.string(), stage_responses: z.string() }).parse(JSON.parse(await readFile(ready.stage_contract, 'utf8')))
    expect(resolve(stage.stage_requests)).toBe(resolve(ready.stage_request_directory))
    expect(resolve(stage.stage_responses)).toBe(resolve(ready.stage_response_directory))
    expect(dirname(resolve(stage.stage_requests))).toBe(dirname(resolve(readyPath)))
    expect(dirname(resolve(stage.stage_responses))).toBe(dirname(resolve(readyPath)))
    stageDirectories = { requests_dir: stage.stage_requests, responses_dir: stage.stage_responses }
    expect((await stat(ready.private_manifest)).mode & 0o077).toBe(0)
    const privateBytes = await readFile(ready.private_manifest)
    expect(digest(privateBytes)).toBe(ready.private_manifest_sha256)
    actor = privateSchema.parse(JSON.parse(privateBytes.toString('utf8')))
    expect(actor.physical_base).toBe(ready.physical_base)
    if (existingHome === undefined) expect(Date.parse(actor.storedSession.upstream.expiresAt) - Date.now()).toBeGreaterThan(180_000)
    await mkdir(outputParent, { recursive: true })
    output = await mkdtemp(join(outputParent, `client-${phase}-`))
    await save('binding.json', { scope, ready_path: readyPath, ready_sha256: digest(raw), apiSource,
      fixture_source_sha256: ready.fixture_source_sha256, binary_sha256: ready.binary_sha256, pid: ready.pid,
      private_manifest_sha256: digest(await readFile(ready.private_manifest)), phase, network: 'new loopback + intercepted supplier only' })
    const initial = await status()
    expect(initial.plan_ready).toBe(true)
    expect(ready.client_tool_plan).toEqual(plan)
    expect(JSON.parse(await readFile(join(dirname(ready.private_manifest), 'TOOL-PLAN.private.json'), 'utf8'))).toEqual(plan)
    client = await openJointClient({ apiBase: ready.physical_base, storedSession: actor.storedSession, evidenceRoot: output,
      ...existingHome === undefined ? {} : { existingHome } })
    expect(client.world.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: JOINT_PROVIDER, model: JOINT_MODEL })
    const effectivePolicy = client.world.ctx.llm.providerRetryPolicy(JOINT_PROVIDER)
    expect(effectivePolicy).toMatchObject({ mode: 'normal', maxRetries: 0, retryableCodes: [] })
    await save('effective-product-policy.json', { effectivePolicy, testRetryPolicyOverride: false })
  })

  afterAll(async () => {
    if (output === undefined) return
    try {
      if (client !== undefined) {
        await client.persist(join(output, 'session.private.json'))
        expect(client.rejectedOrigins).toEqual([])
      }
    } catch (error: unknown) { errors.push(error instanceof Error ? error.message : 'unknown evidence failure') }
    finally {
      await client?.close().catch((error: unknown) => { errors.push(error instanceof Error ? error.message : 'unknown cleanup failure') })
    }
    await save('result.private.json', { scope, phase, turns, controls, errors, clientClosed: true,
      retainedHome: client?.home, initialTemplateAdoptedIntoNewHome: existingHome === undefined,
      initialTemplateCopiedIntoRetainedHome: false,
      rejectedOrigins: client?.rejectedOrigins, status: await status(), actual_provider_paid: 0,
      no_production: true, API_owner_must_archive_after_QA_ENDED: true })
    console.info('Joint-local evidence: ' + output)
    expect(errors).toEqual([])
  })

  it.skipIf(phase !== 'baseline')('observes the unchanged shipping retry policy on a new actual partial stream baseline', async () => {
    await runHuman('partial-default-baseline', 'JOINT_E768_HUMAN JOINT_E768_PARTIAL_ERROR BASELINE',
      { modelHTTP: 1, providerPOST: 1, tools: 0, success: false })
    await runHuman('accepted-EOF-default-baseline', 'JOINT_E768_HUMAN JOINT_E768_ACCEPTED_EOF BASELINE',
      { modelHTTP: 1, providerPOST: 1, tools: 0, success: false })
  }, 120_000)

  it.skipIf(phase !== 'quiet')('continues one explicitly new live chat after a real quiet interval without replaying the main transcript', async () => {
    if (client === undefined) throw new Error('Joint Host is missing')
    expect(existingHome).toBeDefined()
    expect(current.stage).toBe('later')
    const originalSessionId = client.sessionId
    await runHuman('quiet-before', 'JOINT_E768_HUMAN JOINT_E768_QUIET_FIRST 请搜索并读取当前工作区代码。',
      { modelHTTP: 3, providerPOST: 3, tools: 2, success: true })
    const originalAgent = client.world.ctx.agents.get(originalSessionId)
    expect(originalAgent).toBeDefined()
    const before = await status(), wallStart = Date.now(), monotonicStart = performance.now()
    const modelCount = client.wire.filter(item => item.path.endsWith('/chat/completions')).length
    const snapshots: { elapsed_ms: number; observed: Status }[] = []
    while (performance.now() - monotonicStart < 65_000) {
      await delay(Math.min(10_000, 65_000 - (performance.now() - monotonicStart)))
      const observed = await status()
      snapshots.push({ elapsed_ms: performance.now() - monotonicStart, observed })
      expect(observed.provider_posts).toBe(before.provider_posts)
      expect(observed.finance.consume_count).toBe(before.finance.consume_count)
      expect(client.wire.filter(item => item.path.endsWith('/chat/completions'))).toHaveLength(modelCount)
      expect(client.world.ctx.agents.get(originalSessionId)).toBe(originalAgent)
      expect(originalAgent?.status).toBe('idle')
    }
    const quiet = { sessionId: originalSessionId, wall_start: wallStart, wall_end: Date.now(),
      elapsed_ms: performance.now() - monotonicStart, before, snapshots, oldMainReplayed: false }
    await save('actual-quiet-interval.json', quiet)
    expect(quiet.elapsed_ms).toBeGreaterThanOrEqual(65_000)
    const later = await runHuman('quiet-after', 'JOINT_E768_HUMAN QUIET_LATER 保留之前搜索和读取结果，再次查代码并读取。',
      { modelHTTP: 3, providerPOST: 3, tools: 2, success: true })
    expect(client.sessionId).toBe(originalSessionId)
    expect(later.failures).toEqual([])
    for (const item of later.wire) expect(JSON.stringify(item.body)).toContain('JOINT_E768_QUIET_FIRST')
    await client.persist(join(output, 'quiet-complete-same-chat.private.json'))
  }, 120_000)

  it.skipIf(phase !== 'main')('preserves same-chat A/B tool history, delayed turns and the shared zero-effect recovery budget', async () => {
    if (client === undefined) throw new Error('Joint Host is missing')
    const joint = client
    expect(current.stage).toBe('A')
    await runHuman('initial-A-tools', 'JOINT_E768_HUMAN JOINT_E768_FIRST_A 请搜索并读取当前工作区代码。',
      { modelHTTP: 3, providerPOST: 3, tools: 2, success: true })
    client.barrier(async (signal) => { await control('/switch', {}, signal); await client!.refresh() })
    const local = await runHuman('prepared-A-local-stale', 'JOINT_E768_HUMAN LOCAL_STALE 保留前面的对话，继续搜索并读取。',
      { modelHTTP: 3, providerPOST: 3, tools: 2, success: true })
    expect.soft(local.failures.map(item => item.failure.code)).toEqual(['MODEL_PREPARATION_CHANGED'])
    expect.soft(local.failures.filter(item => item.recovery?.reassemble)).toHaveLength(1)
    await control('/later', { logical_idle_seconds: 120 })
    await client.refresh()
    await runHuman('logical-idle-B-tools', 'JOINT_E768_HUMAN LATER_B 稍后继续搜索并读取，保留前文。',
      { modelHTTP: 3, providerPOST: 3, tools: 2, success: true })
    await runHuman('independent-later-B', 'JOINT_E768_HUMAN INDEPENDENT_B 这是同一聊天中的独立请求，再查代码并读取。',
      { modelHTTP: 3, providerPOST: 3, tools: 2, success: true })
    client.barrier(async (signal) => { await control('/revision', {}, signal) })
    const gateway = await runHuman('gateway-stale-proof', 'JOINT_E768_HUMAN GATEWAY_PROOF 继续搜索并读取。',
      { modelHTTP: 4, providerPOST: 3, tools: 2, success: true })
    expect.soft(gateway.failures.map(item => item.failure.code)).toEqual(['MODEL_CONFIG_CHANGED'])
    expect.soft(gateway.failures.filter(item => item.recovery?.reassemble)).toHaveLength(1)
    let armSecondChange = true
    const removeBudgetProbe = client.world.ctx.on('tools/execute', async (execution, next) => {
      const result = await next()
      if (armSecondChange && execution.name === 'grep' && execution.agent?.session.id === joint.sessionId) {
        armSecondChange = false
        joint.barrier(async (signal) => { await control('/revision', {}, signal) })
      }
      return result
    })
    client.barrier(async (signal) => { await control('/revision', {}, signal); await client!.refresh() })
    try {
      const budget = await runHuman('shared-recovery-budget', 'JOINT_E768_HUMAN SHARED_BUDGET 搜索后继续读取。',
        { modelHTTP: 2, providerPOST: 1, tools: 1, success: false })
      expect.soft(budget.failures.map(item => item.failure.code)).toEqual(['MODEL_PREPARATION_CHANGED', 'MODEL_CONFIG_CHANGED'])
      expect.soft(budget.failures.filter(item => item.recovery?.reassemble)).toHaveLength(1)
    } finally { removeBudgetProbe() }
    await client.refresh()
    client.barrier(async (signal) => { await control('/revision', {}, signal) })
    const missing = await runHuman('gateway-proof-lost-on-wire', 'JOINT_E768_HUMAN MISSING_PROOF 搜索并读取。',
      { modelHTTP: 1, providerPOST: 0, tools: 0, success: false }, 'X-Yunshu-Model-Config-Result')
    expect.soft(missing.failures.filter(item => item.recovery !== undefined)).toHaveLength(0)
    await client.refresh()
    await runHuman('accepted-echo-lost-on-wire', 'JOINT_E768_HUMAN MISSING_ECHO 搜索并读取。',
      { modelHTTP: 1, providerPOST: 1, tools: 0, success: false }, 'X-Yunshu-Model-Config-Version')
    await runHuman('partial-current', 'JOINT_E768_HUMAN JOINT_E768_PARTIAL_ERROR CURRENT',
      { modelHTTP: 1, providerPOST: 1, tools: 0, success: false })
    await runHuman('accepted-network-EOF', 'JOINT_E768_HUMAN JOINT_E768_ACCEPTED_EOF CURRENT',
      { modelHTTP: 1, providerPOST: 1, tools: 0, success: false })
    await client.persist(join(output, 'completed-same-chat.private.json'))
    const paths = await readdir(join(dirname(ready.private_manifest), 'events'))
    await save('api-events-index.json', { files: paths.sort(), count: paths.length })
  }, 120_000)
})
