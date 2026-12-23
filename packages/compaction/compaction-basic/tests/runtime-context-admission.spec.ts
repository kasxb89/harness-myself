/** Real automatic compaction and AgentLoop request-admission regression. */
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, LlmAdapter, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import BasicCompaction from '@deepseek-ai/dsh-compaction-basic'
import type { BasicCompactionConfig } from '@deepseek-ai/dsh-compaction-basic'
import { expect, it } from 'vitest'

class CompactionAdapter extends LlmAdapter {
  readonly conversation: GenerateOptions[] = []
  readonly summaries: GenerateOptions[] = []
  contextWindow = 8192

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: this.contextWindow } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1)
    const summarizing = last?.content.some(block => block.type === 'text' && block.text.includes('CONTEXT CHECKPOINT COMPACTION')) === true
    if (summarizing) this.summaries.push(options)
    else this.conversation.push(options)
    if (!summarizing && this.conversation.length === 1) {
      this.contextWindow = 2048
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('work-call'), name: 'work', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    } else {
      const text = summarizing ? 'Earlier work completed.' : 'TASK COMPLETE'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
}

it('retains required cwd in the first request after proactive compaction with optional context disabled', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-compaction-admission-')))
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx, {
      workingDirectory: true, systemPrompt: { includeHarnessIdentity: false, includeRuntimeContext: false },
    })
    await ctx.plugin(TokenMeter)
    const adapter = new CompactionAdapter()
    ctx.llm.registerAdapter(['mock'], adapter)
    ctx.tools.register(defineContentToolFixture({
      name: 'work', description: 'Do work.', parameters: {}, async execute() { return [{ type: 'text', text: 'work done' }] },
    }))
    await ctx.plugin(BasicCompaction, {
      auto: true, thresholdRatio: 0.5, headroomTokens: 0, retainTokens: 20, maxTokens: 32, compactionRetries: 0,
    })
    const harness = await mountAgentLoopTestHarness(ctx)
    const agent = await harness.create(brandString<SessionId>('compaction-admission'), { provider: 'mock', model: 'mock' }, { cwd: root })
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Old context evidence. '.repeat(700) + 'Do work once, then finish.' }], source: { kind: 'user' },
    }))
    await agent.whenIdle()
    const events = agent.session.snapshotEvents()
    const summary = events.find(event => event.type === 'compaction/summary')
    const snapshots = events.filter(event => event.type === 'user/message' && event.data.source.kind === 'runtime-context')
    expect(summary?.data.shadowedSeqs).toContain(snapshots[0]?.seq)
    expect(snapshots).toHaveLength(2)
    expect(adapter.summaries).toHaveLength(1)
    expect(adapter.conversation).toHaveLength(2)
    for (const request of adapter.conversation) {
      expect(request.messages.some(message => message.role === 'user' && message.source?.kind === 'runtime-context'
        && message.content.some(block => block.type === 'text' && block.text.includes(JSON.stringify(root))))).toBe(true)
    }
    expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
    expect(events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
  } finally {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})

class PreparedPressureAdapter extends LlmAdapter {
  readonly conversation: GenerateOptions[] = []
  readonly summaries: GenerateOptions[] = []
  summaryText = (_ordinal: number): string => 'Earlier work retained.'

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 32768 },
      defaultMaxTokens: 8192, maxOutputTokens: 8192 })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const summarizing = options.messages.at(-1)?.content.some(block => block.type === 'text'
      && block.text.includes('CONTEXT CHECKPOINT COMPACTION')) === true
    if (summarizing) this.summaries.push(options)
    else this.conversation.push(options)
    if (!summarizing && this.conversation.length === 1) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: brandString<ToolCallId>('retained-pair'), name: 'work', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    const text = summarizing ? this.summaryText(this.summaries.length) : 'Complete.'
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function preparedPressureHarness(config: BasicCompactionConfig = {}, adapter = new PreparedPressureAdapter()) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, {
    systemPrompt: { includeHarnessIdentity: false, includeRuntimeContext: false },
  })
  await ctx.plugin(TokenMeter)
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.tools.register(defineContentToolFixture({
    name: 'work', description: 'Do work.', parameters: {}, async execute() { return [{ type: 'text', text: 'work done' }] },
  }))
  await ctx.plugin(BasicCompaction, {
    auto: true, headroomTokens: 0, retainTokens: 20, maxTokens: 512, compactionRetries: 0,
    ...config,
  })
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(brandString<SessionId>('prepared-pressure'), { provider: 'mock', model: 'mock' })
  return { ctx, adapter, agent }
}

it.each(['inbox', 'runtime'] as const)('prices large new CJK/JSON %s material before the next 32K request', async (source) => {
  const { ctx, adapter, agent } = await preparedPressureHarness()
  try {
    let runtime = ''
    let policy = 'Original instructions.'
    let preSteps = 0
    ctx.systemPrompt.context({ name: 'large-runtime', order: 0, required: true, text: () => runtime })
    ctx.systemPrompt.section({ name: 'current-policy', order: 0, text: () => policy })
    ctx.on('agent/pre-step', (_payload, next) => { preSteps += 1; return next() })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '既有历史。'.repeat(9000) }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(adapter.conversation).toHaveLength(2)
    expect(adapter.summaries).toHaveLength(0)
    const originalEvents = agent.session.snapshotEvents()
    const newText = JSON.stringify({ 输入: '中文资料。'.repeat(12000), 顺序: 1 })
    policy = 'CURRENT POLICY: keep the current input verbatim. '.repeat(80).trim()
    if (source === 'runtime') runtime = newText
    const message = createUserMessage({ content: [{ type: 'text', text: source === 'inbox' ? newText : 'Continue.' }], source: { kind: 'user' } })
    agent.followup(message)
    await agent.whenIdle()
    expect(adapter.summaries).toHaveLength(1)
    expect(adapter.conversation).toHaveLength(3)
    const request = adapter.conversation[2]!
    expect(request.messages.some(item => item.role === 'system'
      && item.content.some(block => block.type === 'text' && block.text === policy))).toBe(true)
    expect(request.messages.some(item => item.content.some(block => block.type === 'text' && block.text.includes(newText)))).toBe(true)
    const events = agent.session.snapshotEvents()
    expect(events.slice(0, originalEvents.length)).toEqual(originalEvents)
    const summary = events.find(event => event.type === 'compaction/summary')!
    const calls = originalEvents.filter(event => event.type === 'tool/call' || event.type === 'tool/result' || event.type === 'assistant/message')
    expect(calls.filter(event => event.type === 'tool/result').every(event => !summary.data.shadowedSeqs.includes(event.seq))).toBe(true)
    expect(request.messages.some(item => item.role === 'tool' && item.toolCallId === 'retained-pair')).toBe(true)
    expect(request.messages.some(item => item.role === 'assistant'
      && item.content.some(block => block.type === 'tool-call' && block.id === 'retained-pair'))).toBe(true)
    const admitted = events.filter(event => event.type === 'user/message' && event.data.id === message.id)
    expect(admitted).toHaveLength(1)
    expect(summary.data.shadowedSeqs).not.toContain(admitted[0]?.seq)
    const input = events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'runtime-context')
    if (source === 'runtime') expect(summary.data.shadowedSeqs).not.toContain(input?.seq)
    expect(agent.session.requestHeader()?.config).toMatchObject({ provider: 'mock', model: 'mock', maxTokens: 8192 })
    expect(events.findLast(event => event.type === 'request/header')).toMatchObject({ data: { reason: 'series' } })
    expect(preSteps).toBe(3)
    expect(events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
    expect(ctx.tokenMeter.measure(agent.session).totalTokens).toBeLessThan(32768 - 8192)
  } finally {
    await ctx.fiber.dispose()
  }
})

it.each(['inbox', 'runtime'] as const)('blocks an oversized first-request %s before provider dispatch and preserves its input', async (source) => {
  const { ctx, adapter, agent } = await preparedPressureHarness()
  try {
    const text = JSON.stringify({ 输入: '中文资料。'.repeat(30000), 顺序: 1 })
    if (source === 'runtime') ctx.systemPrompt.context({ name: 'large-runtime', order: 0, required: true, text })
    const message = createUserMessage({ content: [{ type: 'text', text: source === 'inbox' ? text : 'Start.' }], source: { kind: 'user' } })
    expect(agent.session.requestHeader()).toBeUndefined()
    agent.followup(message)
    await agent.whenIdle()
    expect(adapter.conversation).toHaveLength(0)
    expect(adapter.summaries).toHaveLength(0)
    const events = agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'user/message' && event.data.id === message.id)).toHaveLength(1)
    expect(agent.session.deriveMessages().some(item => item.content.some(block => block.type === 'text' && block.text.includes(text)))).toBe(true)
    expect(events.findLast(event => event.type === 'turn/end')?.data.reason).toMatchObject({
      kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED' },
    })
    expect(events.filter(event => event.type === 'assistant/attempt')).toHaveLength(0)
  } finally {
    await ctx.fiber.dispose()
  }
})

it('blocks oversized new input before spending a summary request on existing history', async () => {
  const { ctx, adapter, agent } = await preparedPressureHarness()
  try {
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '既有历史。'.repeat(9000) }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(adapter.conversation).toHaveLength(2)
    const before = agent.session.snapshotEvents()
    const message = createUserMessage({ content: [{ type: 'text', text: '新输入。'.repeat(40000) }], source: { kind: 'user' } })
    agent.followup(message)
    await agent.whenIdle()
    expect(adapter.conversation).toHaveLength(2)
    expect(adapter.summaries).toHaveLength(0)
    const events = agent.session.snapshotEvents()
    expect(events.slice(0, before.length)).toEqual(before)
    expect(events.filter(event => event.type === 'user/message' && event.data.id === message.id)).toHaveLength(1)
    expect(events.findLast(event => event.type === 'turn/end')?.data.reason).toMatchObject({
      kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED' },
    })
  } finally {
    await ctx.fiber.dispose()
  }
})

it('rechecks a rebuilt hard-fitting input above the soft threshold without another summary budget', async () => {
  const { ctx, adapter, agent } = await preparedPressureHarness({ thresholdRatio: 0.5 })
  try {
    adapter.summaryText = ordinal => 'S'.repeat(Math.max(1, Math.floor(2048 / 2 ** ordinal)))
    let preSteps = 0
    ctx.on('agent/pre-step', (_payload, next) => { preSteps += 1; return next() })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '既有历史。'.repeat(8000) }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(adapter.conversation).toHaveLength(2)
    const before = agent.session.snapshotEvents()
    const text = '当前输入。'.repeat(14000)
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    agent.followup(message)
    await agent.whenIdle()
    expect(adapter.summaries).toHaveLength(1)
    expect(adapter.conversation).toHaveLength(3)
    expect(adapter.conversation[2]?.messages.some(item => item.content.some(block => block.type === 'text' && block.text === text))).toBe(true)
    const events = agent.session.snapshotEvents()
    expect(events.slice(0, before.length)).toEqual(before)
    expect(events.filter(event => event.type === 'user/message' && event.data.id === message.id)).toHaveLength(1)
    expect(events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
    expect(preSteps).toBe(3)
    const measured = ctx.tokenMeter.measure(agent.session).totalTokens
    expect(measured).toBeGreaterThanOrEqual(32768 * 0.5)
    expect(measured + 8192).toBeLessThanOrEqual(32768)
  } finally {
    await ctx.fiber.dispose()
  }
})

class MaximumOutputOnlyAdapter extends PreparedPressureAdapter {
  lookups = 0

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    this.lookups += 1
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 1000 }, maxOutputTokens: 300 })
  }
}

it.each([false, true])('reserves a bound maximum-only output cap before dispatch, exhausted: %s', async (exhausted) => {
  const adapter = new MaximumOutputOnlyAdapter()
  const { ctx, agent } = await preparedPressureHarness({}, adapter)
  try {
    const text = 'x'.repeat(exhausted ? 3000 : 2400)
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    agent.followup(message)
    await agent.whenIdle()
    expect(agent.session.requestHeader()?.config.maxTokens).toBeUndefined()
    const events = agent.session.snapshotEvents()
    expect(events.filter(event => event.type === 'user/message' && event.data.id === message.id)).toHaveLength(1)
    expect(adapter.summaries).toHaveLength(0)
    if (exhausted) {
      expect(adapter.conversation).toHaveLength(0)
      expect(adapter.lookups).toBe(1)
      expect(events.findLast(event => event.type === 'turn/end')?.data.reason).toMatchObject({
        kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED' },
      })
    } else {
      expect(adapter.conversation).toHaveLength(2)
      expect(adapter.lookups).toBe(2)
      expect(events.findLast(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
      expect(ctx.tokenMeter.measure(agent.session).totalTokens + 300).toBeLessThanOrEqual(1000)
    }
  } finally {
    await ctx.fiber.dispose()
  }
})
