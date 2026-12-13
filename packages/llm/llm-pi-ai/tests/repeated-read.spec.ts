/** Request projection never edits historical messages, calls or fresh evidence. */
import { describe, expect, it } from 'vitest'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import {
  createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId,
  type ContentBlock, type ContextFormed, type GenerateOptions, type RequestMessage, type ToolCallBlock,
} from '@deepseek-ai/dsh-llm'
import { compactRepeatedReads } from '../src/repeated-read.ts'
import { toPiContext } from '../src/context.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'time-context': { kind: 'time-context' } & ContextFormed
  }
}

const provider = 'yunshu-local', model = 'yunshu-flash'
const value = '原文'.repeat(4096)
const args = '{"file_path":"demo.ts"}'
const request = (...messages: RequestMessage[]): GenerateOptions => ({ provider, model, messages })
const human = () => createUserMessage({ content: [{ type: 'text', text: 'check' }], source: { kind: 'user' } })
const tool = (id: string, name = 'read', raw = args): ToolCallBlock =>
  ({ type: 'tool-call', id: ToolCallId(id), name, arguments: raw })
const reply = (content: ContentBlock[], stopReason: string, route = { provider, model }) => createAssistantMessage({
  content, source: { ...route, replayState: {
    response: { ...route, kind: 'pi-ai', version: 2, api: 'openai-completions', stopReason },
    blocks: content.map(block => ({ type: block.type })),
  } },
})
const call = (id: string, name = 'read', raw = args) => reply([tool(id, name, raw)], 'toolUse')
const done = (reason = 'stop') => reply([{ type: 'text', text: 'done' }], reason)
const result = (id: string, text = value, isError = false) => createToolResultMessage({
  callId: ToolCallId(id), content: [{ type: 'text', text }], isError,
})
const first = () => [human(), call('a'), result('a')]
function same(options: GenerateOptions) {
  expect(compactRepeatedReads(options, 1)).toBe(options)
}

describe('compactRepeatedReads', () => {
  it.each([['read', args], ['grep', '{"pattern":"abc"}']])('projects only consumed repeated %s output', (name, raw) => {
    const messages = [human(), ...['a', 'b', 'c', 'd'].flatMap(id => [call(id, name, raw), result(id)])]
    const options = request(...messages)
    const before = structuredClone(options)
    Object.freeze(options.messages)
    const projected = compactRepeatedReads(options, 1024)
    const marker = '[Same ' + name + ' result as call a above.]'
    expect(projected.messages).toEqual(messages.map((message, i) => i === 4 || i === 6
      ? { ...message, content: [{ type: 'text', text: marker }] } : message))
    expect(options).toEqual(before)
    expect(compactRepeatedReads(structuredClone(before), 1024)).toEqual(projected)
    expect(compactRepeatedReads(projected, 1024)).toBe(projected)
    const context = toPiContext(projected)
    expect(context.messages.filter(m => m.role === 'toolResult').map(m => m.toolCallId)).toEqual(['a', 'b', 'c', 'd'])
    expect(JSON.stringify(context).split(value)).toHaveLength(3)
    expect(JSON.stringify(context).split(marker)).toHaveLength(3)
  })

  it('leaves timing metadata in place and never folds across unknown user-role injections', () => {
    const stamp = createUserMessage({ content: [{ type: 'text', text: 'time' }], source: { kind: 'time-context' } })
    const options = request(...first(), stamp, call('b'), result('b'), done())
    const projected = compactRepeatedReads(options, 1)
    expect(projected.messages[3]).toBe(stamp)
    expect(projected.messages[5]?.content).toEqual([{ type: 'text', text: '[Same read result as call a above.]' }])
    const unknown = createUserMessage({ content: stamp.content, source: { kind: 'system-prompt' } })
    same(request(...first(), done(), unknown, call('b'), result('b'), done()))
  })

  it('uses the inclusive UTF-8 threshold, never expanding a short result or altering auxiliary calls', () => {
    const options = request(...first(), call('b'), result('b'), done())
    const bytes = Buffer.byteLength(value)
    expect(compactRepeatedReads(options, bytes)).not.toBe(options)
    for (const limit of [0, -1, Number.NaN, 1.5, bytes + 1]) expect(compactRepeatedReads(options, limit)).toBe(options)
    same(request(human(), call('a'), result('a', 'short'), call('b'), result('b', 'short'), done()))
    same({ ...options, purpose: 'compaction' })
    same({ ...options, purpose: 'session-title' })
  })

  it('never shares results across human, implicit input, route or replay boundaries', () => {
    const noReplay = createAssistantMessage({ content: [{ type: 'text', text: 'done' }], source: { provider, model } })
    const invalid = createAssistantMessage({ content: [], source: { provider, model, replayState: { version: 1 } } })
    for (const boundary of [human(), noReplay, invalid, done('error'), done('length'), done('aborted'), done('unknown'),
      reply([], 'stop', { provider: 'another', model }), reply([], 'stop', { provider, model: 'another' })]) {
      same(request(...first(), call('b'), result('b'), boundary))
      same(request(...first(), boundary, call('b'), result('b'), done()))
    }
    same(request(...first(), done(), human(), call('b'), result('b'), done()))
    same(request(...first(), done(), { role: 'user', content: [] }, call('b'), result('b'), done()))
    same(request(call('a'), result('a'), call('b'), result('b'), done()))
    same(request(human(), call('b'), result('b'), done()))
  })

  it('requires exact raw arguments, tool, result and unambiguous call identity', () => {
    for (const next of [call('b', 'grep'), call('b', 'read', args + ' '), call('b', 'write'),
      reply([tool('b'), tool('c')], 'toolUse'), reply([tool('b')], 'stop')]) {
      same(request(...first(), next, result('b'), done()))
    }
    for (const id of ['a', 'bad\ncall', 'x'.repeat(41), 'a|b']) {
      same(request(human(), call(id), result(id), call('a'), result('a'), done()))
    }
    same(request(...first(), call('b'), result('b'), done(), call('a')))
    same(request(...first(), call('b'), result('b'), done(), result('b')))
    same(request(...first(), call('b'), result('c'), done()))
    same(request(...first(), call('b'), { ...result('b'), source: result('c').source }, done()))
    same(request(...first(), call('b'), result('b', value + ' '), done()))
    same(request(...first(), call('b'), result('b', value, true), done()))
    same(request(human(), call('a'), result('a', value, true), call('b'), result('b'), done()))
  })

  it('does not touch malformed, namespaced or non-read calls even when everything repeats', () => {
    for (const [name, raw] of [['write', args], ['read', '{'], ['read', 'null']] as const) {
      same(request(human(), call('a', name, raw), result('a'), call('b', name, raw), result('b'), done()))
    }
    const namespaced = (id: string) => createAssistantMessage({ content: [tool(id)], source: { provider, model, replayState: {
      response: { kind: 'pi-ai', version: 2, api: 'openai-completions', provider, model, stopReason: 'toolUse' },
      blocks: [{ type: 'tool-call', namespace: 'external' }],
    } } })
    same(request(human(), namespaced('a'), result('a'), namespaced('b'), result('b'), done()))
    same(request(...first(), call('b'), result('b', 'a newer snapshot'), call('c'), result('c'), done()))
  })

  it('retains batched results, multi-block output, attachments, and the latest unconsumed output', () => {
    const image: ContentBlock = { type: 'image', attachment: {
      attachmentId: AttachmentId('owned'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    } }
    const text: ContentBlock = { type: 'text', text: value }
    for (const content of [[image], [text, image], [text, text]]) {
      same(request(...first(), call('b'), createToolResultMessage({ callId: ToolCallId('b'), content, isError: false }), done()))
    }
    same(request(...first(), reply([tool('b'), tool('c')], 'toolUse'), result('b'), result('c'), done()))
    same(request(...first(), call('b'), result('b')))
  })
})
