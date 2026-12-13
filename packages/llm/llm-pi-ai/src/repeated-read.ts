/** Request-local projection of exact, already consumed read and grep results. */
import type { GenerateOptions, RequestMessage, ToolCallBlock, ToolCallId, ToolResultMessage } from '@deepseek-ai/dsh-llm'
import { toPiAssistant } from './replay.ts'

/** A later reused id also makes earlier references ambiguous. Never index result payloads here. */
function ambiguousIds(messages: readonly RequestMessage[]): Set<ToolCallId> | undefined {
  let reads = 0, searches = 0
  const calls = new Set<ToolCallId>()
  const results = new Set<ToolCallId>()
  const ambiguous = new Set<ToolCallId>()
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type !== 'tool-call') continue
        if (block.name === 'read') reads++
        if (block.name === 'grep') searches++
        if (calls.has(block.id)) ambiguous.add(block.id)
        calls.add(block.id)
      }
    } else if (message.role === 'tool') {
      const id = message.toolCallId
      if (results.has(id)) ambiguous.add(id)
      if (message.source.callId !== id) {
        ambiguous.add(id)
        ambiguous.add(message.source.callId)
      }
      results.add(id)
    }
  }
  return reads > 1 || searches > 1 ? ambiguous : undefined
}

/**
 * Keep one full result per identical read within a human turn. A subsequent
 * successful same-model reply proves the result is already in history.
 * @param options - The current managed OpenAI chat request.
 * @param minBytes - Inclusive UTF-8 threshold for replacing duplicate text.
 * @param assistant - Request-scoped replay decoder shared with the final history conversion.
 * @returns The original options when nothing changes, otherwise a request-only projection.
 */
export function compactRepeatedReads(options: GenerateOptions, minBytes: number, assistant = toPiAssistant): GenerateOptions {
  if (!Number.isSafeInteger(minBytes) || minBytes <= 0 || options.purpose !== undefined) return options
  const ambiguous = ambiguousIds(options.messages)
  if (ambiguous === undefined) return options
  const first = new Map<string, { id: ToolCallId; text: string }>()
  let inTurn = false
  let call: ToolCallBlock | undefined
  let pending: { index: number; message: ToolResultMessage; text: string } | undefined
  let projected: RequestMessage[] | undefined

  for (const [index, message] of options.messages.entries()) {
    if (message.role !== 'assistant' && message.role !== 'tool') {
      const kind: string | undefined = message.role === 'user' ? message.source?.kind : undefined
      if (kind === 'time-context') continue
      if (kind === 'user') inTurn = true
      first.clear()
      call = undefined
      pending = undefined
      continue
    }
    if (!inTurn) continue
    if (message.role === 'tool') {
      const [block] = message.content
      if (call === undefined || pending !== undefined || message.toolCallId !== call.id
        || message.isError !== false || message.content.length !== 1 || block?.type !== 'text') {
        call = undefined
        pending = undefined
      } else {
        pending = { index, message, text: block.text }
      }
      continue
    }

    const replay = message.source.provider === options.provider && message.source.model === options.model
      && message.source.replayState !== undefined && !message.content.some(block => block.type === 'image')
      ? assistant(message) : undefined
    if (replay?.api !== 'openai-completions' || (replay.stopReason !== 'stop' && replay.stopReason !== 'toolUse')) {
      first.clear()
      call = undefined
      pending = undefined
      continue
    }

    if (call !== undefined && pending !== undefined) {
      const { text } = pending
      const key = call.name + ':' + call.arguments
      const bytes = Buffer.byteLength(text)
      const prior = first.get(key)
      if (bytes < minBytes) first.delete(key)
      else if (prior?.text !== text) first.set(key, { id: call.id, text })
      else {
        const marker = '[Same ' + call.name + ' result as call ' + prior.id + ' above.]'
        if (Buffer.byteLength(marker) < bytes) {
          projected ??= options.messages.slice()
          projected[pending.index] = { ...pending.message, content: [{ type: 'text', text: marker }] }
        }
      }
    }
    pending = undefined
    call = undefined
    if (replay.stopReason !== 'toolUse') continue
    for (const [i, block] of message.content.entries()) {
      if (block.type !== 'tool-call') continue
      const native = replay.content[i]
      // Parallel calls have no sequential consumption order within the batch.
      if (call !== undefined || native?.type !== 'toolCall' || native.namespace !== undefined
        || (block.name !== 'read' && block.name !== 'grep') || Object.keys(native.arguments).length === 0
        || ambiguous.has(block.id) || !/^[A-Za-z0-9_-]{1,40}$/u.test(block.id)) {
        call = undefined
        break
      }
      call = block
    }
  }
  return projected === undefined ? options : { ...options, messages: projected }
}
