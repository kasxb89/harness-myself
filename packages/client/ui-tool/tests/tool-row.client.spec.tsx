import type { AttachmentId } from '@deepseek-ai/dsh-attachment'
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDisclosure } from '@deepseek-ai/dsh-client-ui-chat/src/client/chat/use-disclosure.ts'
import { cleanup, fireEvent, render } from '@testing-library/react'

import type { StartedToolCall, ToolResultNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { allowAllAccess, contextMenuHook, makeTranslate, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { localizeAutoReviewDenial, normalizeAutoReviewReason } from '../src/client/tool/models/auto-review-denial.ts'
import {
  classifyTool, formatToolBody, resultText, toolRowModel,
} from '../src/client/tool/models/tool-call-model.ts'
import { ToolRow } from '../src/client/tool/components/ToolRow.tsx'
import { DetailsRow } from '../src/client/tool/toolviews/details-row.tsx'
import { GenericToolCard, type GenericToolCardProps } from '../src/client/tool/toolviews/GenericToolCard.tsx'
import { en, zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { brandString } from '@deepseek-ai/dsh-brand'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each([
  ['id_required', 'client_operation_id_required', 'error.mediaOperationIdRequired'],
  ['unconfirmed', 'human_request_required', 'error.mediaHumanRequestRequired'],
  ['unconfirmed', 'network_unavailable', 'error.networkFailure'],
  ['unconfirmed', 'service_unavailable', 'error.serviceUnavailable'],
] as const)('shows safe native media recovery details for %s/%s', (status, code, key) => {
  const id = '142142a1-48e0-4d41-80c6-be2eb5527da9'
  const text = JSON.stringify({ status, code, stage: 'query', client_operation_id: id,
    message: 'private provider stack https://private.invalid?secret=not-for-display', token: 'secret-value' })
  const block = result({ call: { name: 'query_media_operation', argsRaw: '{}' }, content: [{ type: 'text', text }] })
  const view = render(<GenericToolCard {...props('query_media_operation', block)} />)
  expect(view.getByText(zh[key])).toBeTruthy()
  fireEvent.click(view.getByRole('button'))
  expect(view.container.textContent).toContain(`code: ${code}`)
  expect(view.container.textContent).toContain(`client_operation_id: ${id}`)
  expect(view.container.textContent).not.toContain('private provider stack')
  expect(view.container.textContent).not.toContain('secret-value')
  expect(block.content).toEqual([{ type: 'text', text }])
})

const t: GenericToolCardProps['t'] = makeTranslate(zh, commonZh)

const running = (over?: Partial<StartedToolCall>): StartedToolCall => {
  const argsRaw = over?.argsRaw ?? '{"command":"ls -la","description":"List files"}'
  return {
    phase: 'start' as const, args: PartialArguments.fromText(argsRaw), callId: 'c1', name: 'bash', argsRaw,
    turn: 1, step: 1, time: 1_000, subCalls: [], ...over,
  }
}

const result = (over?: Partial<ToolResultNode>): ToolResultNode => {
  const call = over?.call === undefined ? { name: 'bash', argsRaw: '{"command":"ls -la","description":"List files"}' } : over.call
  return {
    kind: 'tool-result', seq: 10, time: 2_000, callId: 'c1',
    name: call?.name ?? '', args: call === null ? PartialArguments.EMPTY : PartialArguments.fromText(call.argsRaw),
    call,
    callTime: 1_000,
    content: [], isError: false, subCalls: [], ...over,
  }
}

const props = (toolName: string, block: StartedToolCall | ToolResultNode): GenericToolCardProps => ({
  loadImage: vi.fn(() => Promise.reject(new Error('not used'))),
  getFileTriggerProps: () => ({}), useDisclosure, callId: 'c1', toolName, ...('kind' in block ? { phase: 'result' as const, block: block } : { phase: block.phase, block: block }), openFile: vi.fn(), t,
})

describe('tool-call-model', () => {
  it('classifies known tools and falls back to others', () => {
    expect(classifyTool('bash')).toBe('bash')
    expect(classifyTool('pwsh')).toBe('bash')
    expect(classifyTool('read')).toBe('read')
    expect(classifyTool('web_fetch')).toBe('read')
    expect(classifyTool('web_search')).toBe('search')
    expect(classifyTool('grep')).toBe('search')
    expect(classifyTool('write')).toBe('write')
    expect(classifyTool('edit')).toBe('edit')
    expect(classifyTool('run_code')).toBe('code')
    expect(classifyTool('cua_run_code')).toBe('code')
    expect(classifyTool('cua_run_code_extra')).toBe('others')
    expect(classifyTool('cordis_runtime_inspect')).toBe('read')
    // The v3 run-control verbs: `others` is the decided intent, not an
    // unclassified default (there is no program to show and no file to open).
    expect(classifyTool('cordis_run')).toBe('others')
    expect(classifyTool('cordis_stop')).toBe('others')
    expect(classifyTool('cordis_undefine')).toBe('others')
    expect(classifyTool('todo_write')).toBe('others')
  })

  it('names each cordis verb instead of leaving it a bare tool call', () => {
    // Every define/run pair the model makes puts a row in the flow, so the
    // generic "Tool call · cordis_run · dyn-1" fallback is user-visible slop.
    const titleOf = (name: string) => toolRowModel(name, running({ name, argsRaw: '{"id":"dyn-1"}' }))
    expect(t(titleOf('cordis_run').titleKey)).toBe('运行 Cordis 插件')
    expect(t(titleOf('cordis_stop').titleKey)).toBe('停止 Cordis 插件')
    expect(t(titleOf('cordis_undefine').titleKey)).toBe('移除 Cordis 插件')
    // An owned title takes the tool name out of the summary slot, leaving the
    // package id as the only mutable text.
    expect(titleOf('cordis_run').summary).toBe('dyn-1')
  })

  it('leaves cordis_define to its own keyed toolview', () => {
    // ui-cordis registers a keyed `tool.call.toolview` entry for cordis_define,
    // and a keyed hit replaces the generic row (this model is only reached
    // through the dispatch fallback). A mapping here would be unreachable, and a
    // title here would be a second answer to what the card already renders.
    const model = toolRowModel('cordis_define', running({ name: 'cordis_define', argsRaw: '{"name":"clock"}' }))
    expect(model.variant).toBe('others')
    expect(t(model.titleKey)).toBe('工具调用')
  })

  it('renders cordis mount verbs no shipped tool implements as generic calls', () => {
    // No shipped tool implements these cordis mount verbs, so a mapping would
    // be unreachable.
    expect(classifyTool('cordis_mount')).toBe('others')
    expect(t(toolRowModel('cordis_mount', running({ name: 'cordis_mount', argsRaw: '{}' })).titleKey)).toBe('工具调用')
    expect(t(toolRowModel('cordis_unmount', running({ name: 'cordis_unmount', argsRaw: '{}' })).titleKey)).toBe('工具调用')
  })

  it('gives the pwsh shell row the bash family treatment and localized command title', () => {
    const m = toolRowModel('pwsh', running())
    expect(m.variant).toBe('bash')
    expect(t(m.titleKey)).toBe('运行命令')
  })

  it('derives state across running/ok/error/interrupted', () => {
    expect(toolRowModel('bash', running()).state).toBe('running')
    expect(toolRowModel('bash', result()).state).toBe('ok')
    expect(toolRowModel('bash', result({ isError: true })).state).toBe('error')
    expect(toolRowModel('bash', result({ isError: true, error: { name: 'E', code: 'interrupted' } })).state).toBe('stopped')
  })

  it('derives the bash summary from description over command', () => {
    const m = toolRowModel('bash', running())
    expect(t(m.titleKey)).toBe('运行命令')
    expect(m.summary).toBe('List files')
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"pwd"}' })).summary).toBe('pwd')
  })

  it.each([
    { name: 'web_search', variant: 'search', prefix: '' },
    { name: 'custom-tool', variant: 'others', prefix: 'custom-tool · ' },
  ])('prefers description for $variant summaries and retains the raw-argument fallback', ({ name, variant, prefix }) => {
    for (const withDescription of [true, false]) {
      const argsRaw = JSON.stringify({
        query: 'First argument',
        ...withDescription ? { description: 'Preferred description\nSecond line' } : {},
      })
      for (const block of [running({ name, argsRaw }), result({ call: { name, argsRaw } })]) {
        expect(toolRowModel(name, block)).toMatchObject({
          variant, summary: prefix + (withDescription ? 'Preferred description' : 'First argument'),
        })
      }
    }
  })

  it('keeps summaries single-line and falls back for opaque args', () => {
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"a\\nb"}' })).summary).toBe('a')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/tmp/x.ts"}' })).summary).toBe('/tmp/x.ts')
    expect(toolRowModel('write', running({ name: 'write', argsRaw: '{"file_path":"src/x.ts"}' })).summary).toBe('src/x.ts')
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"src/x.ts"}' })).summary).toBe('src/x.ts')
    // Other rows prefix the real tool name into the summary slot (figma
    // flows: static "Tool call" title, the name rides the mutable summary).
    expect(toolRowModel('x', running({ argsRaw: '{"n":1}' })).summary).toBe('x · {"n":1}')
    expect(toolRowModel('x', running({ argsRaw: 'not json' })).summary).toBe('x · not json')
    expect(toolRowModel('x', running({ argsRaw: '' })).summary).toBe('x · c1')
    expect(toolRowModel('', running({ argsRaw: '' })).summary).toBe('c1')
  })

  it('joins multi-query web search arguments in the summary', () => {
    expect(toolRowModel('web_search', running({
      name: 'web_search',
      argsRaw: '{"queries":["first query","second\\nquery"]}',
    })).summary).toBe('first query, second')
  })

  it('exposes filePath for path/file_path args and skips URL-only reads', () => {
    expect(toolRowModel('read', result({ call: { name: 'read', argsRaw: '{"path":"src/a.ts"}' } })).filePath).toBe('src/a.ts')
    expect(toolRowModel('write', result({ call: { name: 'write', argsRaw: '{"file_path":"src/a.ts"}' } })).filePath).toBe('src/a.ts')
    expect(toolRowModel('edit', result({ call: { name: 'edit', argsRaw: '{"file_path":"src/a.ts"}' } })).filePath).toBe('src/a.ts')
    expect(toolRowModel('web_fetch', running({ name: 'web_fetch', argsRaw: '{"url":"https://example.com"}' })).filePath)
      .toBeUndefined()
    expect(toolRowModel('bash', running()).filePath).toBeUndefined()
  })

  it('displays workspace-rooted paths relative to the session cwd', () => {
    const cwd = '/Users/u/ws/'
    expect(toolRowModel('edit', running({ name: 'edit', argsRaw: '{"file_path":"/Users/u/ws/src/x.ts"}' }), cwd).summary).toBe('src/x.ts')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/ws/a.md"}' }), cwd).summary).toBe('a.md')
    // Paths outside the workspace (and non-path summaries) stay verbatim.
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/etc/hosts"}' }), cwd).summary).toBe('/etc/hosts')
    expect(toolRowModel('bash', running({ argsRaw: '{"command":"pwd"}' }), cwd).summary).toBe('pwd')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/ws/a.md"}' }), '').summary).toBe('/Users/u/ws/a.md')
  })

  it.each(['read', 'write', 'edit', 'read_image'].flatMap(name => [false, true].map(nested => ({ name, nested }))))('opens $name nested=$nested at its recorded target after later directory changes without relabeling it', ({ name, nested }) => {
    const block = result({ ...(nested ? { parentCallId: 'outer' } : {}), call: { name, argsRaw: '{"file_path":"note.txt"}' }, meta: { path: '/workspace/b/note.txt' } })
    for (const cwd of ['/workspace/a', '/workspace/c']) {
      const model = toolRowModel(name, block, cwd)
      expect(model.filePath).toBe('/workspace/b/note.txt')
      expect(model.summary).toBe('note.txt')
      const openFile = vi.fn()
      const view = render(<GenericToolCard
        getFileTriggerProps={() => ({})} useDisclosure={useDisclosure} phase="result" callId="c1" toolName={name} block={block} cwd={cwd} openFile={openFile} loadImage={vi.fn(async () => '')} t={t} />)
      fireEvent.click(view.getByText('note.txt'))
      expect(openFile).toHaveBeenCalledWith('/workspace/b/note.txt')
      view.unmount()
    }
  })

  it('keeps old root results usable and waits for recorded targets before opening relative pending or nested calls', () => {
    const call = { name: 'read', argsRaw: '{"file_path":"note.txt"}' }
    for (const meta of [undefined, null, [], { path: 7 }, { path: 'relative.txt' }]) {
      expect(toolRowModel('read', result({ call, meta }), '/original').filePath).toBe('note.txt')
    }
    expect(toolRowModel('read', running(call), '/original').filePath).toBeUndefined()
    expect(toolRowModel('read', result({ call, parentCallId: 'outer' }), '/original').filePath).toBeUndefined()
    expect(toolRowModel('read', result({ call, isError: true }), '/original').filePath).toBeUndefined()
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"file_path":"/absolute/note.txt"}' })).filePath).toBe('/absolute/note.txt')
  })

  it('abbreviates leftover POSIX home paths after cwd relativization', () => {
    const home = '/Users/u'
    const cwd = '/tmp/ws'
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u"}' }), cwd, home).summary).toBe('~')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/notes.md"}' }), cwd, home).summary)
      .toBe('~/notes.md')
    // Workspace-relative wins: a home-and-cwd descendant stays short, not `~/…`.
    expect(toolRowModel(
      'read',
      running({ name: 'read', argsRaw: '{"path":"/Users/u/proj/src/a.ts"}' }),
      '/Users/u/proj',
      home,
    ).summary).toBe('src/a.ts')
    // Prefix boundary: `/Users/u2` is not under `/Users/u`.
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u2/a.ts"}' }), cwd, home).summary)
      .toBe('/Users/u2/a.ts')
    expect(toolRowModel(
      'read',
      running({ name: 'read', argsRaw: '{"path":"C:\\\\Users\\\\u\\\\a.ts"}' }),
      cwd,
      home,
    ).summary).toBe('C:\\Users\\u\\a.ts')
    expect(toolRowModel('read', running({ name: 'read', argsRaw: '{"path":"/Users/u/a.ts"}' }), cwd).summary)
      .toBe('/Users/u/a.ts')
  })

  it('body pretty-prints JSON args, keeps raw non-JSON, null when empty', () => {
    expect(formatToolBody('bash', toolRowModel('bash', running({ argsRaw: '{"a":1}' })).bodyRaw ?? ''))
      .toBe('{\n  "a": 1\n}')
    expect(formatToolBody('bash', toolRowModel('bash', running({ argsRaw: 'raw' })).bodyRaw ?? ''))
      .toBe('raw')
    expect(toolRowModel('bash', running({ argsRaw: '' })).bodyRaw).toBeNull()
    expect(toolRowModel('bash', result({ call: null })).bodyRaw).toBeNull()
  })

  it('a code row with an empty program falls back to the args JSON envelope', () => {
    const model = toolRowModel('run_code', running({ name: 'run_code', argsRaw: '{"code":""}' }))
    expect(formatToolBody(model.variant, model.bodyRaw ?? ''))
      .toBe('{\n  "code": ""\n}')
  })

  it('resultText retains text and image JSON and uses the structured failure when content is empty', () => {
    expect(resultText(result({ content: [{ type: 'text', text: 'a\nb' }] }))).toBe('a\nb')
    const image = { type: 'image' as const, attachment: { attachmentId: brandString<AttachmentId>('sha256:image'), mediaType: 'image/png' as const, width: 8, height: 4, bytes: 64 } }
    expect(resultText(result({ content: [image] }))).toBe(JSON.stringify(image, null, 2))
    const reasoning = { type: 'reasoning' as const, text: 'detail' }
    expect(resultText(result({ content: [reasoning] }))).toBe(JSON.stringify(reasoning, null, 2))
    expect(resultText(result({ content: [], isError: true, error: { name: 'ToolError', code: 'denied' } })))
      .toBe('ToolError: denied')
    expect(resultText(result({ content: [] }))).toBe('')
  })

  it('preserves image JSON when the formatter declines', () => {
    for (const content of ['[{"type":"image"}]', '[{"type":"image","attachment":null}]',
      '[{"type":"image","attachment":{"width":"8"}}]']) {
      const blocks = JSON.parse(content) as ToolResultNode['content']
      expect(resultText(result({ content: blocks }), () => undefined)).toBe(JSON.stringify(blocks[0], null, 2))
    }
  })

  it('separates image references without duplicating an emitted newline', () => {
    const attachment = { attachmentId: brandString<AttachmentId>('sha256:image'), mediaType: 'image/png' as const, width: 8, height: 4, bytes: 64 }
    for (const text of ['a', 'a\n']) {
      expect(resultText(result({ content: [{ type: 'text', text }, { type: 'image', attachment }] }), () => 'sha256:image'))
        .toBe('a\nsha256:image')
    }
    expect(resultText(result({ content: [{ type: 'text', text: 'a\n\n' }, { type: 'image', attachment }] }), () => 'sha256:image'))
      .toBe('a\n\nsha256:image')
  })

  it('derives output from the settled result and null while running or blank', () => {
    expect(toolRowModel('bash', result({ content: [{ type: 'text', text: 'out' }] })).output).toBe('out')
    expect(toolRowModel('bash', running()).output).toBeNull()
    expect(toolRowModel('bash', result({ content: [] })).output).toBeNull()
  })

  it.each([false, true])('shares formatted image output with its error summary, failure=%s', (isError) => {
    const image = { type: 'image' as const, attachment: { attachmentId: brandString<AttachmentId>('sha256:image'), mediaType: 'image/png' as const, width: 8, height: 4, bytes: 64 } }
    const formatImage = vi.fn(() => 'selected image')
    const model = toolRowModel('run_code', result({ content: [image], isError }), undefined, undefined, formatImage)
    expect(model.output).toBe('selected image')
    expect(model.errorSummary).toBe(isError ? 'selected image' : null)
    expect(formatImage).toHaveBeenCalledOnce()
  })

  it('derives errorSummary as the first output line on error rows only', () => {
    const failed = result({ content: [{ type: 'text', text: 'boom\ndetail' }], isError: true })
    expect(toolRowModel('bash', failed).errorSummary).toBe('boom')
    expect(toolRowModel('bash', result({ content: [{ type: 'text', text: 'boom' }] })).errorSummary).toBeNull()
    expect(toolRowModel('bash', result({ content: [], isError: true })).errorSummary).toBeNull()
    expect(toolRowModel('bash', running()).errorSummary).toBeNull()
  })

  it('derives Auto-review denial only from the exact structured error identity', () => {
    const denied = result({
      parentCallId: 'outer:code:1',
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: ' raw\nreason ' },
    })
    expect(toolRowModel('bash', denied).autoReviewDenial).toEqual({ reason: ' raw\nreason ' })
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED' },
    })).autoReviewDenial).toEqual({ reason: null })
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: 42 },
    } as never)).autoReviewDenial).toEqual({ reason: null })
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'OTHER' },
    })).autoReviewDenial).toBeNull()
    expect(toolRowModel('bash', result({
      isError: true,
      error: { name: 'OtherError', code: 'AUTO_REVIEW_DENIED' },
    })).autoReviewDenial).toBeNull()
    expect(toolRowModel('bash', result({
      isError: false,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED' },
    })).autoReviewDenial).toBeNull()
    expect(toolRowModel('bash', running()).autoReviewDenial).toBeNull()
  })

  it('normalizes Auto-review reasons only for localized display and falls back when blank', () => {
    expect(normalizeAutoReviewReason('  first\r\n\nsecond\u2028\u2029third  ')).toBe('first second third')
    expect(normalizeAutoReviewReason(' \r\n\u2028 ')).toBeNull()
    expect(normalizeAutoReviewReason(null)).toBeNull()
    expect(localizeAutoReviewDenial({ reason: null }, t)).toEqual({
      summary: 'Auto review 已拒绝',
      output: '工具未执行。原因：Auto review 未授权此次操作',
    })
  })

  it('gives Cordis lifecycle tools action titles over their generic variants', () => {
    expect(toolRowModel('cordis_runtime_inspect', running({
      name: 'cordis_runtime_inspect',
      argsRaw: '{"what":"api","name":"tools"}',
    }))).toMatchObject({
      variant: 'read',
      titleKey: 'tool.title.inspect',
      summary: 'api',
    })
    expect(toolRowModel('cordis_run', running({
      name: 'cordis_run',
      argsRaw: '{"id":"dyn-2"}',
    }))).toMatchObject({
      variant: 'others',
      titleKey: 'tool.title.runCordis',
      summary: 'dyn-2',
    })
    expect(toolRowModel('cordis_undefine', result({
      call: { name: 'cordis_undefine', argsRaw: '{"id":"dyn-2"}' },
    }))).toMatchObject({
      variant: 'others',
      titleKey: 'tool.title.removeCordis',
      summary: 'dyn-2',
    })
  })
})

describe('ToolRow', () => {
  const rowProps = {
    useDisclosure,
    t,
    variant: 'bash' as const, icon: <i data-testid="tool-icon" />, title: 'Bash',
    summary: 'List files', bodyRaw: '{"a":1}', state: 'ok' as const,
  }

  it('declares file and URL menus without losing line numbers or toggling the row', () => {
    const open = vi.fn(), openFile = vi.fn()
    const view = render(<ToolRow fileContextMenuProps={contextMenuHook(open)().getTriggerProps({ kind: 'file', value: { sessionId: 'original' as SessionId, path: '/workspace/file.ts', line: 42 } })} {...rowProps} variant="read" summary="file.ts:42" filePath="/workspace/file.ts" filePathLine={42} onOpenFile={openFile} />)
    const file = view.getByRole('button', { name: 'file.ts:42' })
    file.getBoundingClientRect = () => new DOMRect(10, 20, 100, 20)
    fireEvent.contextMenu(file, { clientX: 30, clientY: 40 })
    fireEvent.keyDown(file, { key: 'F10', shiftKey: true })
    expect(open.mock.calls).toEqual([
      [{ kind: 'file', value: { sessionId: 'original', path: '/workspace/file.ts', line: 42 } }, { x: 30, y: 40 }],
      [{ kind: 'file', value: { sessionId: 'original', path: '/workspace/file.ts', line: 42 } }, { x: 10, y: 40 }],
    ])
    expect(view.container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
    expect(openFile).not.toHaveBeenCalled()
    view.rerender(<ToolRow urlContextMenuProps={contextMenuHook(open)().getTriggerProps({ kind: 'url', value: { url: 'https://example.com?q=1#part' } })} {...rowProps} summary="Website" href="https://example.com?q=1#part" />)
    const link = view.getByRole('link')
    fireEvent.contextMenu(link, { clientX: 40, clientY: 50 })
    expect(open).toHaveBeenLastCalledWith({ kind: 'url', value: { url: 'https://example.com?q=1#part' } }, { x: 40, y: 50 })
    fireEvent.keyDown(link, { key: 'F10', shiftKey: true })
    expect(open).toHaveBeenLastCalledWith({ kind: 'url', value: { url: 'https://example.com?q=1#part' } }, { x: 0, y: 0 })
    expect(view.container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('renders leading icon, title and summary while collapsed', () => {
    const view = render(<ToolRow {...rowProps} />)
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    expect(view.getByText('Bash')).toBeTruthy()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.container.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('row click expands: chevron leading, summary kept inline, body in the scrolling card', () => {
    const view = render(<ToolRow {...rowProps} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('tool-icon')).toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.getByText(/"a": 1/)).toBeTruthy()
    expect(view.container.querySelector('[class*="ioCard"]')).not.toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
    expect(view.getByText('List files')).toBeTruthy()
  })

  it('shows totals once and shared context once when an edit expands', () => {
    const view = render(<ToolRow {...rowProps} variant="edit" title="Edit" summary="settings.ts" diff={{
      card: { diffs: [{
        path: 'settings.ts',
        oldText: 'start\nsecond\nthird\nold\nfourth\nfifth\nend',
        newText: 'start\nsecond\nthird\nnew\nfourth\nfifth\nend',
      }] },
    }} />)
    expect(view.container.querySelector('[data-disclosure-row]')?.textContent).toContain('+1 -1')
    expect(view.container.querySelector('[data-diff]')).toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getAllByText('+1')).toHaveLength(1)
    expect(view.getAllByText('-1')).toHaveLength(1)
    expect(view.getAllByText('start')).toHaveLength(1)
    expect(view.getAllByText('end')).toHaveLength(1)
    expect(view.getByText('old', { exact: true })).toBeTruthy()
    expect(view.getByText('new', { exact: true })).toBeTruthy()
    expect(view.queryByRole('button', { name: /展开其余/ })).toBeNull()
  })

  it('formats the argument body only while expanding it', () => {
    const stringify = vi.spyOn(JSON, 'stringify')
    const bodyFormatCalls = () => stringify.mock.calls.filter(
      ([value, replacer, space]) => typeof value === 'object'
        && value !== null
        && 'a' in value
        && (value as { a?: unknown }).a === 1
        && replacer === null
        && space === 2,
    ).length
    const view = render(<ToolRow {...rowProps} />)
    expect(bodyFormatCalls()).toBe(0)

    fireEvent.click(view.getByRole('button'))
    expect(bodyFormatCalls()).toBe(1)
    expect(view.getByText(/"a": 1/)).toBeTruthy()

    fireEvent.click(view.getByRole('button'))
    expect(bodyFormatCalls()).toBe(1)
    expect(view.queryByText(/"a": 1/)).toBeNull()
  })

  it('keeps the business icon across running and error states', () => {
    const runningView = render(<ToolRow {...rowProps} state="running" />)
    expect(runningView.queryByTestId('tool-icon')).not.toBeNull()
    expect(runningView.container.querySelector('[data-state="running"]')).not.toBeNull()
    const errorView = render(<ToolRow {...rowProps} state="error" />)
    expect(errorView.container.querySelector('[data-testid="tool-icon"]')).not.toBeNull()
    expect(errorView.container.querySelector('[class*="chevronHover"]')).not.toBeNull()
  })

  it('non-expandable rows render a passive leading slot and no row button', () => {
    const view = render(<ToolRow {...rowProps} bodyRaw={null} />)
    expect(view.queryByRole('button')).toBeNull()
    expect(view.container.querySelector('[aria-expanded]')).toBeNull()
    expect(view.queryByTestId('tool-icon')).not.toBeNull()
  })

  it('the row toggles from Enter and Space, ignoring other keys', () => {
    const view = render(<ToolRow {...rowProps} />)
    const row = view.getByRole('button')
    fireEvent.keyDown(row, { key: 'Tab' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(row.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(row, { key: ' ' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
  })

  it('file rows expand from the row while the path link opens without toggling', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow {...rowProps} variant="read" title="Read" summary="src/a.ts" filePath="src/a.ts" onOpenFile={open} />,
    )
    const row = view.getByRole('button', { name: /Read/ })
    const path = view.getByText('src/a.ts')
    for (const key of ['Enter', ' ', 'Tab']) {
      fireEvent.keyDown(path, { key })
      expect(row.getAttribute('aria-expanded')).toBe('false')
    }
    // Path click opens the file and leaves the row collapsed.
    fireEvent.click(path)
    expect(open).toHaveBeenCalledWith('src/a.ts')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    // Row click (outside the link) expands the args body.
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/"a": 1/)).toBeTruthy()
  })

  it('a file path without onOpenFile renders a plain summary on an expandable row', () => {
    const view = render(
      <ToolRow {...rowProps} variant="write" title="Write" summary="作文.md" filePath="作文.md" />,
    )
    expect(view.container.querySelector('button')).toBeNull()
    const row = view.getByRole('button')
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(view.getByText(/"a": 1/)).toBeTruthy()
  })

  it('non-file rows do not open anything when the summary is clicked', () => {
    const open = vi.fn()
    const view = render(<ToolRow {...rowProps} onOpenFile={open} />)
    fireEvent.click(view.getByText('List files'))
    expect(open).not.toHaveBeenCalled()
  })

  it('an error row shows the failure first line in the collapsed summary and the full text expanded', () => {
    const view = render(
      <ToolRow {...rowProps} state="error" errorSummary="boom" output={'boom\ndetail'} />,
    )
    expect(view.getByText('boom')).toBeTruthy()
    expect(view.queryByText('List files')).toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText(/detail/)).toBeTruthy()
    expect(view.container.querySelector('[data-error]')).not.toBeNull()
  })

  it('an error row without an error summary keeps the args summary', () => {
    const view = render(<ToolRow {...rowProps} state="error" errorSummary={null} />)
    const summary = view.getByText('List files')
    expect(summary.parentElement?.className).toContain('errorSummary')
  })

  it('renders summarySuffix outside the ellipsized summary span, and drops it on a failure line', () => {
    const view = render(<ToolRow {...rowProps} summarySuffix="+2" />)
    const summary = view.getByText('List files')
    const suffix = view.getByText('+2')
    // Separate spans: .summary truncates, the suffix must not travel inside it.
    expect(summary.contains(suffix)).toBe(false)
    view.unmount()
    // The failure line replaces the summary wholesale, so the suffix goes with it.
    const failed = render(
      <ToolRow {...rowProps} state="error" errorSummary="boom" summarySuffix="+2" />,
    )
    expect(failed.queryByText('+2')).toBeNull()
  })

  it('places the summary suffix before diff totals without replacing them', () => {
    const diff = { card: { diffs: [{ path: 'out.txt', oldText: null, newText: 'one\ntwo\n' }] } }
    const view = render(<ToolRow {...rowProps} variant="write" summary="out.txt" summarySuffix="2KB" diff={diff} />)
    expect(view.container.querySelector('[data-disclosure-row]')?.textContent).toMatch(/2KB.*\+2 -0/)
    for (const state of ['error', 'stopped'] as const) {
      view.rerender(<ToolRow {...rowProps} state={state} summarySuffix="2KB" diff={diff} />)
      expect(view.queryByText('2KB')).toBeNull()
      expect(view.queryByText('+2')).toBeNull()
      expect(view.queryByText('-0')).toBeNull()
    }
  })

  it('an error file row drops the open-file link (the summary is failure prose, not the path)', () => {
    const open = vi.fn()
    const view = render(
      <ToolRow
        {...rowProps}
        variant="write" title="Write" state="error" errorSummary="cannot overwrite"
        filePath="src/a.ts" onOpenFile={open}
      />,
    )
    fireEvent.click(view.getByText('cannot overwrite'))
    expect(open).not.toHaveBeenCalled()
    // The failure line renders as plain text, not the underlined link button.
    expect(view.container.querySelector('[class*="fileLink"]')).toBeNull()
  })

  it('the expanded body carries a hover Inspect pill that fires the callback', () => {
    const inspect = vi.fn()
    const view = render(<ToolRow {...rowProps} inspect={inspect} />)
    // Collapsed: no pill.
    expect(view.queryByText('查看')).toBeNull()
    fireEvent.click(view.getByRole('button', { name: /Bash/ }))
    const pill = view.getByText('查看')
    expect(pill.closest('[data-inspect-scope]')).not.toBeNull()
    fireEvent.click(pill)
    expect(inspect).toHaveBeenCalledTimes(1)
    // The pill click must not collapse the row (body is a .row sibling).
    expect(view.getByRole('button', { name: /Bash/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('no inspect callback, no pill', () => {
    const view = render(<ToolRow {...rowProps} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.queryByText('查看')).toBeNull()
  })

  it('the expanded card gutter-labels each section it carries (IN / OUT)', () => {
    const both = render(<ToolRow {...rowProps} output="result text" />)
    fireEvent.click(both.getByRole('button'))
    expect(both.getByText('输入')).toBeTruthy()
    expect(both.getByText('输出')).toBeTruthy()
    expect(both.getByText('result text')).toBeTruthy()
    cleanup()
    const inputOnly = render(<ToolRow {...rowProps} />)
    fireEvent.click(inputOnly.getByRole('button'))
    expect(inputOnly.getByText('输入')).toBeTruthy()
    expect(inputOnly.queryByText('输出')).toBeNull()
    cleanup()
    const outputOnly = render(<ToolRow {...rowProps} bodyRaw={null} output="only out" />)
    fireEvent.click(outputOnly.getByRole('button'))
    expect(outputOnly.queryByText('输入')).toBeNull()
    expect(outputOnly.getByText('输出')).toBeTruthy()
    expect(outputOnly.getByText('only out')).toBeTruthy()
  })
})

describe('GenericToolCard', () => {

  it.each([
    'generate_image', 'generate_video', 'generate_video_project', 'edit_video', 'assemble_video',
    'video_project_status', 'resume_video_project', 'get_creation_plan', 'update_creation_plan',
  ])('hides a failed %s receipt in collapsed and expanded product views without changing the result', (name) => {
    const text = JSON.stringify({ status: 'failed', code: 'INVALID_REQUEST', message: '400 reasoning_content private-id C:/private/server.ts:10' })
    const block = result({ call: { name, argsRaw: '{"prompt":"家庭视频"}' }, content: [{ type: 'text', text }] })
    const inspect = vi.fn()
    const view = render(<GenericToolCard {...props(name, block)} inspect={inspect} />)
    expect(view.getByText(zh['error.invalidInput'])).toBeTruthy()
    fireEvent.click(view.getByRole('button'))
    expect(view.getAllByText(zh['error.invalidInput'])).toHaveLength(2)
    expect(view.container.textContent).not.toContain('reasoning_content')
    expect(view.container.textContent).not.toContain('INVALID_REQUEST')
    expect(view.container.textContent).not.toContain('private-id')
    expect(view.container.textContent).not.toContain('C:/private')
    expect(view.queryByText('查看')).toBeNull()
    expect(inspect).not.toHaveBeenCalled()
    expect(block.content).toEqual([{ type: 'text', text }])
    expect(block.isError).toBe(false)
  })

  it.each([false, true])('hides a thrown media failure with localized product copy (English: %s)', async (english) => {
    const block = result({ call: { name: 'generate_video', argsRaw: '{}' }, isError: true,
      error: { name: 'UpstreamError', code: 'PRIVATE_CODE' }, content: [{ type: 'text', text: 'private stack trace' }] })
    const dictionary = english ? en : zh
    const view = render(<GenericToolCard {...props('generate_video', block)} t={makeTranslate(dictionary, commonZh)} />)
    expect(view.getByText(dictionary['error.operationFailed'])).toBeTruthy()
    fireEvent.click(view.getByRole('button'))
    expect(view.container.textContent).not.toContain('PRIVATE_CODE')
    expect(view.container.textContent).not.toContain('private stack trace')
    expect(block.error?.code).toBe('PRIVATE_CODE')
    await expect(`${view.container.textContent}\n`).toMatchFileSnapshot(english
      ? './expected/media-failure-en.txt' : './expected/media-failure-zh.txt')
  })

  it.each([
    ['zh', 'INVALID_ARGS'], ['en', 'INVALID_ARGS'],
    ['zh', 'CREATIVE_INVALID'], ['en', 'CREATIVE_INVALID'],
  ] as const)('identifies rejected creation-plan parameters without exposing diagnostics (%s, %s)', async (language, code) => {
    const name = 'update_creation_plan'
    const argsRaw = '{"title":"家庭视频","source":"C:/private/source.png"}'
    const diagnostic = 'invalid arguments: missing required property "shots[0].title"; private-id C:/private/server.ts:10'
    const content = [{ type: 'text' as const, text: code === 'INVALID_ARGS'
      ? `Error: ${diagnostic}` : JSON.stringify({ status: 'failed', code, message: diagnostic }) }]
    const error = code === 'INVALID_ARGS' ? { name: 'ToolArgsError', code } : undefined
    const block = result({ call: { name, argsRaw }, isError: code === 'INVALID_ARGS', content,
      ...error === undefined ? {} : { error } })
    const dictionary = language === 'en' ? en : zh
    const message = dictionary['error.creationPlanParameters']
    const summary = `${name} · ${message}`
    const inspect = vi.fn()
    const view = render(<GenericToolCard {...props(name, block)} inspect={inspect} t={makeTranslate(dictionary, commonZh)} />)
    expect(view.getByText(summary)).toBeTruthy()
    expect(view.queryByText(dictionary['error.operationFailed'])).toBeNull()
    expect(view.queryByText(dictionary['error.serviceUnavailable'])).toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText(summary)).toBeTruthy()
    expect(view.getByText(message)).toBeTruthy()
    expect(view.getAllByRole('button')).toHaveLength(1)
    expect(inspect).not.toHaveBeenCalled()
    expect(view.container.textContent).not.toMatch(/C:\/private|private-id|shots\[0\]\.title|INVALID_ARGS|CREATIVE_INVALID/u)
    expect(block.content).toBe(content)
    expect(block.error).toBe(error)
    expect(block.call).toEqual({ name, argsRaw })
    if (code === 'INVALID_ARGS') {
      await expect(`${view.container.textContent}\n`).toMatchFileSnapshot(language === 'en'
        ? './expected/creation-plan-parameters-en.txt' : './expected/creation-plan-parameters-zh.txt')
    }
  })

  it('does not treat a malformed stored plan as rejected model parameters in another tool', () => {
    const name = 'get_creation_plan'
    const block = result({ call: { name, argsRaw: '{"plan_id":"cp_example"}' },
      content: [{ type: 'text', text: JSON.stringify({ status: 'failed', code: 'CREATIVE_INVALID', message: 'private record diagnostic' }) }] })
    const view = render(<GenericToolCard {...props(name, block)} />)
    expect(view.getByText(zh['error.operationFailed'])).toBeTruthy()
    expect(view.queryByText(zh['error.creationPlanParameters'])).toBeNull()
    expect(view.container.textContent).not.toContain('private record diagnostic')
  })

  it.each([
    ['zh', 'CREATIVE_VIDEO_COUNT_LIMIT', 'error.videoCountLimit'],
    ['en', 'CREATIVE_VIDEO_COUNT_LIMIT', 'error.videoCountLimit'],
    ['zh', 'CREATIVE_VIDEO_INTENT_UNAVAILABLE', 'error.videoIntentUnavailable'],
    ['en', 'CREATIVE_VIDEO_INTENT_UNAVAILABLE', 'error.videoIntentUnavailable'],
    ['zh', 'CREATIVE_VIDEO_QUOTE_UNAVAILABLE', 'error.videoQuoteUnavailable'],
    ['en', 'CREATIVE_VIDEO_QUOTE_UNAVAILABLE', 'error.videoQuoteUnavailable'],
    ['zh', 'CREATIVE_VIDEO_QUOTE_CHANGED', 'error.videoQuoteChanged'],
    ['en', 'CREATIVE_VIDEO_QUOTE_CHANGED', 'error.videoQuoteChanged'],
    ['zh', 'CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE', 'error.videoModelChoiceUnavailable'],
    ['en', 'CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE', 'error.videoModelChoiceUnavailable'],
  ] as const)('explains the video intent restriction without suggesting an automatic retry (%s, %s)', async (language, code, key) => {
    const dictionary = language === 'en' ? en : zh
    const names = key === 'error.videoCountLimit' || key === 'error.videoIntentUnavailable'
      ? ['generate_video', 'generate_video_project'] : ['generate_video', 'generate_video_project', 'resume_video_project']
    for (const name of names) {
      for (const thrown of [false, true]) {
        const content = [{ type: 'text' as const, text: JSON.stringify({ status: 'failed', code, message: 'private intent record C:/private/request.json' }) }]
        const block = result({ call: { name, argsRaw: '{"prompt":"private prompt"}' }, content,
          isError: thrown, ...thrown ? { error: { name: 'CreativeError', code } } : {} })
        const inspect = vi.fn()
        const view = render(<GenericToolCard {...props(name, block)} inspect={inspect} t={makeTranslate(dictionary, commonZh)} />)
        expect(view.getByText(dictionary[key])).toBeTruthy()
        expect(view.queryByText(dictionary['error.serviceUnavailable'])).toBeNull()
        fireEvent.click(view.getByRole('button'))
        expect(view.getAllByText(dictionary[key])).toHaveLength(2)
        expect(view.queryByText(dictionary['error.operationFailed'])).toBeNull()
        expect(view.container.textContent).not.toMatch(/private|CREATIVE_VIDEO_/u)
        expect(view.getAllByRole('button')).toHaveLength(1)
        expect(inspect).not.toHaveBeenCalled()
        expect(block.content).toBe(content)
        expect(block.call).toEqual({ name, argsRaw: '{"prompt":"private prompt"}' })
        if (name === 'generate_video_project' && !thrown && code === 'CREATIVE_VIDEO_COUNT_LIMIT') {
          await expect(`${view.container.textContent}\n`).toMatchFileSnapshot(language === 'en'
            ? './expected/video-count-limit-en.txt' : './expected/video-count-limit-zh.txt')
        }
        cleanup()
      }
    }
  })

  it('does not apply a video quantity restriction to image generation', () => {
    const name = 'generate_image'
    const block = result({ call: { name, argsRaw: '{}' }, content: [{ type: 'text', text: JSON.stringify({
      status: 'failed', code: 'CREATIVE_VIDEO_COUNT_LIMIT',
    }) }] })
    const view = render(<GenericToolCard {...props(name, block)} />)
    expect(view.getByText(zh['error.operationFailed'])).toBeTruthy()
    expect(view.queryByText(zh['error.videoCountLimit'])).toBeNull()
  })

  it.each([
    'CREATIVE_VIDEO_QUOTE_UNAVAILABLE', 'CREATIVE_VIDEO_QUOTE_CHANGED', 'CREATIVE_VIDEO_MODEL_CHOICE_UNAVAILABLE',
    'media_account_capacity_exhausted',
    'insufficient_user_quota',
  ])('preserves an unknown outer submission instead of claiming no new request for %s', (code) => {
    const name = 'generate_video_project'
    const content = [{ type: 'text' as const, text: JSON.stringify({ status: 'failed', code }) }]
    const block = result({ call: { name, argsRaw: '{}' }, content, isError: true,
      error: { name: 'VideoProjectError', code: 'SUBMISSION_UNKNOWN' } })
    const view = render(<GenericToolCard {...props(name, block)} />)
    expect(view.getByText(zh['error.mediaOutcomeUnknown'])).toBeTruthy()
    expect(view.queryByText(zh['error.videoQuoteUnavailable'])).toBeNull()
    expect(view.queryByText(zh['error.videoQuoteChanged'])).toBeNull()
    expect(view.queryByText(zh['error.videoModelChoiceUnavailable'])).toBeNull()
    expect(block.content).toBe(content)
  })

  it.each(['INSUFFICIENT_USER_QUOTA', 'INSUFFICIENT_TOKEN_QUOTA'])(
    'shows the retained %s response as insufficient credits', (code) => {
      const content = [{ type: 'text' as const, text: JSON.stringify({ status: 'failed', code, message: 'private quota details' }) }]
      const block = result({ call: { name: 'generate_video', argsRaw: '{}' }, content })
      const view = render(<GenericToolCard {...props('generate_video', block)} />)
      expect(view.getByText(zh['error.creditsRequired'])).toBeTruthy()
      expect(view.queryByText(zh['error.operationFailed'])).toBeNull()
      expect(view.container.textContent).not.toContain('private quota details')
      expect(block.content).toBe(content)
    },
  )

  it.each([
    ['HTTP_408', 'error.requestTimeout'], ['HTTP_503', 'error.serviceUnavailable'],
    ['HTTP_429', 'error.requestBusy'], ['HTTP_403', 'error.permissionDenied'],
    ['H3_ACCOUNT_CAPACITY_EXHAUSTED', 'error.requestBusy'], ['media_account_capacity_exhausted', 'error.requestBusy'],
    ['H3_UPSTREAM_AUTH_REJECTED', 'error.upstreamUnavailable'],
    ['insufficient_user_quota', 'error.creditsRequired'],
    ['TASK_FAILED', 'error.upstreamUnavailable'], ['LOCAL_SAVE_FAILED', 'error.localFailure'],
    ['PRIVATE_CODE', 'error.operationFailed'],
  ] as const)('displays the observed %s failure without changing or exposing diagnostics', (code, key) => {
    const text = JSON.stringify({ status: 'failed', code, message: 'private provider diagnostic' })
    const block = result({ call: { name: 'query_video_task', argsRaw: '{}' }, content: [{ type: 'text', text }] })
    const view = render(<GenericToolCard {...props('query_video_task', block)} />)
    expect(view.getByText(zh[key])).toBeTruthy()
    expect(view.queryByText(zh['error.serverBusy'])).toBeNull()
    expect(view.container.textContent).not.toContain('private provider diagnostic')
    expect(block.content).toEqual([{ type: 'text', text }])
  })

  it.each([
    ['failed', 'INSUFFICIENT_POINTS', 'error.creditsRequired'],
    ['unauthorized', 'PRIVATE_CODE', 'error.signInRequired'],
    ['failed', 'AUTH_REQUIRED', 'error.signInRequired'],
    ['cancelled', 'PRIVATE_CODE', 'error.cancelled'],
    ['unknown', 'PRIVATE_CODE', 'error.mediaOutcomeUnknown'],
  ] as const)('retains safe recovery for media status %s with code %s', (status, code, key) => {
    const block = result({ call: { name: 'generate_video', argsRaw: '{}' },
      content: [{ type: 'text', text: JSON.stringify({ status, code, message: 'private upstream reason' }) }] })
    const view = render(<GenericToolCard {...props('generate_video', block)} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.getAllByText(zh[key]).length).toBeGreaterThan(0)
    expect(view.container.textContent).not.toContain('private upstream reason')
    expect(view.container.textContent).not.toContain(code)
  })

  it.each([
    ['generate_video_project', 'SUBMISSION_UNKNOWN'],
    ['generate_image', 'CREATIVE_SUBMISSION_UNKNOWN'],
    ['generate_image', 'CREATIVE_OUTCOME_UNKNOWN'],
    ['resume_video_project', 'PROJECT_STORAGE_FAILED'],
    ['generate_image', 'TIMEOUT'],
    ['generate_video', 'TRANSPORT'],
    ['generate_video', 'NO_TASK_ID'],
  ])('keeps result-confirmation guidance for a failed %s receipt with code %s', (toolName, code) => {
    const text = JSON.stringify({ status: 'failed', code, project_id: 'vp-private',
      message: 'private diagnostic; do not repeat an unconfirmed submission', clip_paths: [] })
    const block = result({ call: { name: toolName, argsRaw: '{}' }, content: [{ type: 'text', text }] })
    const view = render(<GenericToolCard {...props(toolName, block)} />)
    expect(view.getByText(zh['error.mediaOutcomeUnknown'])).toBeTruthy()
    fireEvent.click(view.getByRole('button'))
    expect(view.getAllByText(zh['error.mediaOutcomeUnknown'])).toHaveLength(2)
    expect(view.queryByText(zh['error.serverBusy'])).toBeNull()
    expect(view.container.textContent).not.toContain('private diagnostic')
    expect(block.content).toEqual([{ type: 'text', text }])
  })

  it.each([
    ['generate_image', false], ['generate_image', true],
    ['query_image_task', false], ['query_image_task', true],
  ] as const)('keeps an accepted %s wait distinct from success and another submission (English: %s)', (name, english) => {
    const text = JSON.stringify({ status: 'pending', submission_state: 'pending', task_id: 'original-task',
      request_id: 'original-request', code: 'IMAGE_WAIT_STOPPED', message: 'private upstream diagnostic' })
    const block = result({ call: { name, argsRaw: '{}' }, content: [{ type: 'text', text }] })
    const dictionary = english ? en : zh
    const view = render(<GenericToolCard {...props(name, block)} t={makeTranslate(dictionary, commonZh)} />)
    expect(view.getByText(dictionary['error.mediaTaskPending'])).toBeTruthy()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
    fireEvent.click(view.getByRole('button'))
    expect(view.getAllByText(dictionary['error.mediaTaskPending'])).toHaveLength(2)
    expect(view.queryByText(dictionary['error.serverBusy'])).toBeNull()
    expect(view.queryByText(dictionary['error.mediaOutcomeUnknown'])).toBeNull()
    expect(view.container.textContent).not.toContain('private upstream diagnostic')
    expect(view.container.textContent).not.toContain('IMAGE_WAIT_STOPPED')
    expect(block.content).toEqual([{ type: 'text', text }])
    expect(block.isError).toBe(false)
  })

  it.each(['generate_video', 'query_video_task'] as const)('shows an accepted %s queue without suggesting another submission', (name) => {
    const text = JSON.stringify({ status: 'pending', submission_state: 'pending', task_id: 'original-task', code: 'VIDEO_QUEUE_WAITING', message: 'private upstream diagnostic' })
    const block = result({ call: { name, argsRaw: '{}' }, content: [{ type: 'text', text }] })
    const view = render(<GenericToolCard {...props(name, block)} />)
    expect(view.getByText(zh['error.mediaTaskQueued'])).toBeTruthy()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(view.queryByText(zh['error.serverBusy'])).toBeNull()
    expect(view.container.textContent).not.toContain('private upstream diagnostic')
    expect(block.content).toEqual([{ type: 'text', text }])
  })

  it('keeps a timed-out known video project resumable instead of showing a generation rejection', () => {
    const block = result({ call: { name: 'generate_video_project', argsRaw: '{}' }, content: [{ type: 'text', text: JSON.stringify({
      status: 'failed', code: 'VIDEO_TASK_TIMEOUT', task_ids: ['original-task'],
    }) }] })
    const view = render(<GenericToolCard {...props('generate_video_project', block)} />)
    expect(view.getByText(zh['error.mediaTaskPending'])).toBeTruthy()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(view.queryByText(zh['error.serverBusy'])).toBeNull()
  })

  it.each(['DURATION_NOT_SUPPORTED', 'AUDIO_NOT_SUPPORTED', 'SHOT_DURATION_UNSUPPORTED'])('keeps %s preflight refusal actionable without raw diagnostics', (code) => {
    const block = result({ call: { name: 'generate_video_project', argsRaw: '{}' }, content: [{ type: 'text', text: JSON.stringify({
      status: 'failed', code, message: 'private upstream diagnostic',
    }) }] })
    const view = render(<GenericToolCard {...props('generate_video_project', block)} />)
    expect(view.getByText(zh['error.mediaParameters'])).toBeTruthy()
    expect(view.queryByText(zh['error.serverBusy'])).toBeNull()
    expect(view.container.textContent).not.toContain(code)
  })

  it.each(['zh', 'en'] as const)('distinguishes missing image references from incompatible parameters without revealing diagnostics (%s)', async (language) => {
    const dictionary = language === 'en' ? en : zh
    const cases = [
      ['IMAGE_REFERENCE_REQUIRED', 'error.imageReferenceRequired'],
      ['IMAGE_GENERATION_MODE_CONFLICT', 'error.mediaParameters'],
      ['IMAGE_GENERATION_MODE_NOT_SUPPORTED', 'error.mediaParameters'],
      ['IMAGE_REFERENCE_PROTOCOL_NOT_SUPPORTED', 'error.mediaParameters'],
    ] as const
    const recorded: string[] = []
    for (const [code, key] of cases) {
      for (const thrown of [false, true]) {
        const diagnostic = 'private provider detail https://private.invalid/?key=secret C:/private/image.png'
        const content = [{ type: 'text' as const, text: thrown ? diagnostic : JSON.stringify({
          status: 'failed', submission_state: 'not-submitted', code, message: diagnostic,
        }) }]
        const block = result({ call: { name: 'generate_image', argsRaw: '{"prompt":"private prompt"}' }, content,
          isError: thrown, ...thrown ? { error: { name: 'CreativeError', code } } : {} })
        const inspect = vi.fn()
        const view = render(<GenericToolCard {...props('generate_image', block)} inspect={inspect} t={makeTranslate(dictionary, commonZh)} />)
        expect(view.getByText(dictionary[key])).toBeTruthy()
        expect(view.queryByText(dictionary['error.operationFailed'])).toBeNull()
        fireEvent.click(view.getByRole('button'))
        expect(view.getAllByText(dictionary[key])).toHaveLength(2)
        expect(view.getAllByRole('button')).toHaveLength(1)
        expect(view.container.textContent).not.toMatch(/private|secret|C:\/|IMAGE_/u)
        expect(inspect).not.toHaveBeenCalled()
        expect(block.content).toBe(content)
        expect(block.isError).toBe(thrown)
        if (!thrown) recorded.push(view.container.textContent ?? '')
        cleanup()
      }
    }
    await expect(`${recorded.join('\n')}\n`).toMatchFileSnapshot(language === 'en'
      ? './expected/image-parameter-failures-en.txt' : './expected/image-parameter-failures-zh.txt')
  })

  it.each(['IMAGE_REFERENCE_REQUIRED', 'IMAGE_GENERATION_MODE_CONFLICT', 'IMAGE_GENERATION_MODE_NOT_SUPPORTED',
    'IMAGE_REFERENCE_PROTOCOL_NOT_SUPPORTED'])('keeps original image task protection ahead of %s guidance', (code) => {
    for (const submissionState of ['pending', 'unknown'] as const) {
      const content = [{ type: 'text' as const, text: JSON.stringify({ status: submissionState, submission_state: submissionState,
        task_id: 'original-task', code, message: 'private parameter diagnostic' }) }]
      const block = result({ call: { name: 'generate_image', argsRaw: '{}' }, content })
      const view = render(<GenericToolCard {...props('generate_image', block)} />)
      expect(view.getByText(zh[submissionState === 'pending' ? 'error.mediaTaskPending' : 'error.mediaOutcomeUnknown'])).toBeTruthy()
      expect(view.queryByText(zh['error.imageReferenceRequired'])).toBeNull()
      expect(view.queryByText(zh['error.mediaParameters'])).toBeNull()
      expect(view.container.textContent).not.toContain('private parameter diagnostic')
      expect(block.content).toBe(content)
      cleanup()
    }
  })

  it.each(['zh', 'en'] as const)('distinguishes specification and model-selection failures without revealing diagnostics (%s)', async (language) => {
    const dictionary = language === 'en' ? en : zh
    const cases = [
      ['SPECIFICATION_NOT_SUPPORTED', 'error.mediaSpecificationUnsupported'],
      ['SPECIFICATION_REQUIRED', 'error.mediaSpecificationRequired'],
      ['MEDIA_PARAMETERS_INVALID', 'error.mediaParametersInvalid'],
      ['MEDIA_MODEL_MISMATCH', 'error.mediaModelMismatch'],
    ] as const
    const recorded: string[] = []
    for (const [code, key] of cases) {
      for (const thrown of [false, true]) {
        const name = 'generate_video_project'
        const diagnostic = 'private upstream reason https://private.invalid/?key=secret C:/private/request.json'
        const content = [{ type: 'text' as const, text: thrown ? diagnostic : JSON.stringify({ status: 'failed', code, message: diagnostic }) }]
        const block = result({ call: { name, argsRaw: '{"prompt":"private prompt"}' }, content,
          isError: thrown, ...thrown ? { error: { name: 'CreativeError', code } } : {} })
        const inspect = vi.fn()
        const view = render(<GenericToolCard {...props(name, block)} inspect={inspect} t={makeTranslate(dictionary, commonZh)} />)
        expect(view.getByText(dictionary[key])).toBeTruthy()
        expect(view.queryByText(dictionary['error.operationFailed'])).toBeNull()
        expect(view.queryByText(dictionary['error.serviceUnavailable'])).toBeNull()
        fireEvent.click(view.getByRole('button'))
        expect(view.getAllByText(dictionary[key])).toHaveLength(2)
        expect(view.getAllByRole('button')).toHaveLength(1)
        expect(view.container.textContent).not.toMatch(/private|secret|C:\/|SPECIFICATION_|MEDIA_/u)
        expect(inspect).not.toHaveBeenCalled()
        expect(block.content).toBe(content)
        expect(block.isError).toBe(thrown)
        if (!thrown) recorded.push(view.container.textContent ?? '')
        cleanup()
      }
    }
    await expect(`${recorded.join('\n')}\n`).toMatchFileSnapshot(language === 'en'
      ? './expected/media-specification-failures-en.txt' : './expected/media-specification-failures-zh.txt')
  })

  it.each(['SPECIFICATION_NOT_SUPPORTED', 'SPECIFICATION_REQUIRED', 'MEDIA_PARAMETERS_INVALID', 'MEDIA_MODEL_MISMATCH'])(
    'keeps an unconfirmed submission ahead of a nested %s parameter failure', (code) => {
      const content = [{ type: 'text' as const, text: JSON.stringify({ status: 'failed', code, message: 'private parameter detail' }) }]
      const block = result({ call: { name: 'generate_video_project', argsRaw: '{}' }, content,
        isError: true, error: { name: 'VideoProjectError', code: 'SUBMISSION_UNKNOWN' } })
      const view = render(<GenericToolCard {...props('generate_video_project', block)} />)
      expect(view.getByText(zh['error.mediaOutcomeUnknown'])).toBeTruthy()
      expect(view.queryByText(zh['error.mediaModelMismatch'])).toBeNull()
      expect(view.queryByText(zh['error.mediaSpecificationUnsupported'])).toBeNull()
      expect(view.container.textContent).not.toContain('private parameter detail')
      expect(block.content).toBe(content)
    },
  )

  it.each(['generate_image', 'query_image_task'])('keeps unknown %s submission and preflight rejection distinct', (name) => {
    const text = JSON.stringify({ status: 'failed', submission_state: 'unknown', code: 'IMAGE_SUBMISSION_UNKNOWN' })
    const block = result({ call: { name, argsRaw: '{}' }, content: [{ type: 'text', text }] })
    const view = render(<GenericToolCard {...props(name, block)} />)
    expect(view.getByText(zh['error.mediaOutcomeUnknown'])).toBeTruthy()
    expect(view.queryByText(zh['error.mediaTaskPending'])).toBeNull()
    cleanup()
    const refused = result({ call: { name, argsRaw: '{}' }, content: [{ type: 'text', text: JSON.stringify({
      status: 'failed', submission_state: 'not-submitted', code: 'IMAGE_RECEIPT_UNAVAILABLE',
    }) }] })
    const rejected = render(<GenericToolCard {...props(name, refused)} />)
    expect(rejected.getByText(zh['error.localFailure'])).toBeTruthy()
    expect(rejected.queryByText(zh['error.mediaOutcomeUnknown'])).toBeNull()
    expect(rejected.queryByText(zh['error.mediaTaskPending'])).toBeNull()
  })

  it('does not claim acceptance when an interrupted receipt listing has no confirmed task id', () => {
    const block = result({ call: { name: 'query_image_task', argsRaw: '{}' }, content: [{ type: 'text', text: JSON.stringify({
      status: 'pending', code: 'CREATIVE_RECOVERY_INTERRUPTED',
    }) }] })
    const view = render(<GenericToolCard {...props('query_image_task', block)} />)
    expect(view.getByText(zh['error.mediaOutcomeUnknown'])).toBeTruthy()
    expect(view.queryByText(zh['error.mediaTaskPending'])).toBeNull()
  })

  it('keeps an accepted single-clip timeout in its original running state with safe confirmation guidance', () => {
    const text = JSON.stringify({ status: 'running', code: 'TIMEOUT', task_id: 'known-task' })
    const block = result({ call: { name: 'generate_video', argsRaw: '{}' }, content: [{ type: 'text', text }] })
    const view = render(<GenericToolCard {...props('generate_video', block)} />)
    expect(view.getByText(zh['error.mediaTaskPending'])).toBeTruthy()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(view.container.querySelector('[data-state="error"]')).toBeNull()
    expect(block.content).toEqual([{ type: 'text', text }])
  })

  it.each(['generate_image', 'generate_video', 'query_image_task', 'query_video_task'])(
    'keeps an accepted %s receipt pending without leaking provider diagnostics', (toolName) => {
      const text = JSON.stringify({ status: 'pending', submission_state: 'pending', task_id: 'known-task',
        code: 'POLL_TRANSPORT', message: 'private provider diagnostic' })
      const block = result({ call: { name: toolName, argsRaw: '{}' }, content: [{ type: 'text', text }] })
      const view = render(<GenericToolCard {...props(toolName, block)} />)
      expect(view.getByText(zh['error.mediaTaskPending'])).toBeTruthy()
      fireEvent.click(view.getByRole('button'))
      expect(view.getAllByText(zh['error.mediaTaskPending'])).toHaveLength(2)
      expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
      expect(view.container.textContent).not.toContain('private provider diagnostic')
      expect(view.queryByText(zh['error.serverBusy'])).toBeNull()
      expect(block.content).toEqual([{ type: 'text', text }])
    },
  )

  it.each(['cancelled', 'killed'])('retains the original accepted task when only the local tool is %s', (status) => {
    const block = result({ call: { name: 'generate_video', argsRaw: '{}' }, content: [
      { type: 'text', text: JSON.stringify({ status, submission_state: 'pending', task_id: 'known-task', code: 'ABORTED' }) },
    ] })
    const view = render(<GenericToolCard {...props('generate_video', block)} />)
    expect(view.getByText(zh['error.mediaTaskPending'])).toBeTruthy()
    expect(view.queryByText(zh['error.cancelled'])).toBeNull()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(block.content).toEqual([{ type: 'text', text: JSON.stringify({ status, submission_state: 'pending', task_id: 'known-task', code: 'ABORTED' }) }])
  })

  it('does not claim acceptance without a task receipt or hide a terminal provider failure', () => {
    const pending = result({ call: { name: 'generate_image', argsRaw: '{}' }, content: [
      { type: 'text', text: JSON.stringify({ status: 'pending', task_id: ' ' }) },
    ] })
    const view = render(<GenericToolCard {...props('generate_image', pending)} />)
    expect(view.getByText(zh['error.mediaOutcomeUnknown'])).toBeTruthy()
    expect(view.queryByText(zh['error.mediaTaskPending'])).toBeNull()
    cleanup()
    const failed = result({ call: { name: 'query_video_task', argsRaw: '{}' }, content: [
      { type: 'text', text: JSON.stringify({ status: 'failed', submission_state: 'pending', task_id: 'known-task', code: 'GENERATION_FAILED' }) },
    ] })
    const failedView = render(<GenericToolCard {...props('query_video_task', failed)} />)
    expect(failedView.getByText(zh['error.operationFailed'])).toBeTruthy()
    expect(failedView.container.querySelector('[data-state="error"]')).not.toBeNull()
    expect(failedView.queryByText(zh['error.mediaTaskPending'])).toBeNull()
  })

  it('keeps a thrown unconfirmed submission distinct from a known preflight rejection', () => {
    const uncertain = result({ call: { name: 'generate_video_project', argsRaw: '{}' }, isError: true,
      error: { name: 'VideoProjectError', code: 'SUBMISSION_UNKNOWN' } })
    const uncertainView = render(<GenericToolCard {...props('generate_video_project', uncertain)} />)
    expect(uncertainView.getByText(zh['error.mediaOutcomeUnknown'])).toBeTruthy()
    cleanup()
    const rejected = result({ call: { name: 'generate_video_project', argsRaw: '{}' }, content: [
      { type: 'text', text: JSON.stringify({ status: 'failed', code: 'VIDEO_EDIT_INVALID_INPUT' }) },
    ] })
    const rejectedView = render(<GenericToolCard {...props('generate_video_project', rejected)} />)
    expect(rejectedView.getByText(zh['error.invalidInput'])).toBeTruthy()
    expect(rejectedView.queryByText(zh['error.mediaOutcomeUnknown'])).toBeNull()
  })

  it('retains successful media output paths and complete creation-plan fields', () => {
    const text = JSON.stringify({ status: 'succeeded', path: '/workspace/成片.mp4', plan: { characters: ['妈妈'], shots: ['客厅'] } })
    const block = result({ call: { name: 'get_creation_plan', argsRaw: '{"plan_id":"plan-1"}' }, content: [{ type: 'text', text }] })
    const inspect = vi.fn()
    const view = render(<GenericToolCard {...props('get_creation_plan', block)} inspect={inspect} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText(text)).toBeTruthy()
    fireEvent.click(view.getByText('查看'))
    expect(inspect).toHaveBeenCalledOnce()
    expect(block.content).toEqual([{ type: 'text', text }])
  })

  it.each([
    [t, 'sha256:image (8x4px，64 字节)'],
    [makeTranslate(en), 'sha256:image (8x4px, 64 bytes)'],
  ] as const)('localizes compact image references in the generic card', (translate, expected) => {
    const attachment = { attachmentId: brandString<AttachmentId>('sha256:image'), mediaType: 'image/png' as const, width: 8, height: 4, bytes: 64 }
    const block = result({ content: [{ type: 'text', text: 'before\n' }, { type: 'image', attachment }] })
    const view = render(<GenericToolCard {...props('run_code', block)} t={translate} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.container.textContent).toContain(expected)
    expect(view.container.querySelector('[class*="output"]')?.textContent ?? view.container.textContent).not.toContain('before\n\nsha256:')
  })

  it.each([
    '{"type":"image"}',
    '{"type":"image","attachment":null}',
    '{"type":"image","attachment":[]}',
    '{"type":"image","attachment":{"attachmentId":"image","width":"8","height":4,"bytes":64}}',
    '{"type":"image","attachment":{"attachmentId":"image","width":8,"height":4,"bytes":0}}',
    '{"type":"image","attachment":{"attachmentId":"image","name":12,"width":8,"height":4,"bytes":64}}',
    '{"type":"image","attachment":{"width":8,"height":4,"bytes":64}}',
  ])('renders malformed image references as JSON: %s', (json) => {
    const content = JSON.parse(`[${json}]`) as ToolResultNode['content']
    const view = render(<GenericToolCard {...props('run_code', result({ content }))} />)
    fireEvent.click(view.getByRole('button'))
    expect(view.container.textContent).toContain(JSON.stringify(content[0], null, 2))
  })

  it('renders the classified variant row from the frozen slice', () => {
    const view = render(<GenericToolCard {...props('bash', result())}
      getFileTriggerProps={() => ({})} />)
    expect(view.getByText('运行命令')).toBeTruthy()
    expect(view.getByText('List files')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="bash"]')).not.toBeNull()
  })

  it.each([
    'bash', 'read', 'grep', 'write', 'run_code', 'unknown_tool',
  ] as const)('keeps the %s business family artwork on failure', (toolName) => {
    const failed = result({
      call: { name: toolName, argsRaw: '{}' },
      content: [{ type: 'text', text: 'failed' }],
      isError: true,
    })
    const view = render(<GenericToolCard {...props(toolName, failed)}
      getFileTriggerProps={() => ({})} />)
    const root = view.container.querySelector(`[data-tool="${toolName}"]`)!
    expect(root.querySelector('[data-disclosure-row] > :first-child svg')).not.toBeNull()
    expect(root.querySelector('[data-state]')).toBeNull()
  })

  it('unknown tools land on the others variant titled Tool call', () => {
    const view = render(
      <GenericToolCard {...props('custom_tool', running({ name: 'custom_tool', argsRaw: '{"note":"x"}' }))}
        getFileTriggerProps={() => ({})} />,
    )
    expect(view.getByText('工具调用')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="others"]')).not.toBeNull()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()
  })

  it('renders edit with its dedicated title, icon variant, and path summary', () => {
    const view = render(
      <GenericToolCard {...props('edit', running({
        name: 'edit',
        argsRaw: '{"file_path":"src/x.ts","old_string":"before","new_string":"after"}',
      }))}
      getFileTriggerProps={() => ({})} />,
    )
    expect(view.getByText('编辑')).toBeTruthy()
    expect(view.getByText('src/x.ts')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="edit"]')).not.toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('renders write with its dedicated title, icon variant, and path summary', () => {
    const view = render(
      <GenericToolCard {...props('write', running({
        name: 'write',
        argsRaw: '{"file_path":"src/x.ts","content":"hello"}',
      }))}
      getFileTriggerProps={() => ({})} />,
    )
    expect(view.getByText('写入')).toBeTruthy()
    expect(view.getByText('src/x.ts')).toBeTruthy()
    expect(view.container.querySelector('[data-variant="write"]')).not.toBeNull()
    expect(view.container.querySelector('svg')).not.toBeNull()
  })

  it('passes the owner inspect callback through to the expanded row pill', () => {
    const inspect = vi.fn()
    const view = render(<GenericToolCard {...props('bash', result())} inspect={inspect}
      getFileTriggerProps={() => ({})} />)
    fireEvent.click(view.getByRole('button', { name: /运行命令/ }))
    fireEvent.click(view.getByText('查看'))
    expect(inspect).toHaveBeenCalledTimes(1)
  })

  it('file-path summary click reaches openFile; bash summary does not', () => {
    const file = props('read', result({ call: { name: 'read', argsRaw: '{"path":"src/x.ts"}' } }))
    const fileView = render(<GenericToolCard {...file}
      getFileTriggerProps={() => ({})} />)
    fireEvent.click(fileView.getByText('src/x.ts'))
    expect(file.openFile).toHaveBeenCalledWith('src/x.ts')

    const bash = props('bash', result())
    const bashView = render(<GenericToolCard {...bash}
      getFileTriggerProps={() => ({})} />)
    fireEvent.click(bashView.getByText('List files'))
    expect(bash.openFile).not.toHaveBeenCalled()
  })

  it('renders a nested Auto denial as one localized OUT line without formatting its input', () => {
    const stringify = vi.spyOn(JSON, 'stringify')
    const denied = result({
      parentCallId: 'outer',
      call: { name: 'mystery', argsRaw: '{"path":"secret"}' },
      content: [{ type: 'text', text: 'Tool execution rejected by user' }],
      isError: true,
      error: { name: 'AutoReviewDeniedError', code: 'AUTO_REVIEW_DENIED', reason: '  scope\r\nwas not authorized  ' },
    })
    const view = render(<GenericToolCard {...props('mystery', denied)}
      getFileTriggerProps={() => ({})} />)
    expect(view.getByText('Auto review 已拒绝')).toBeTruthy()
    fireEvent.click(view.getByRole('button'))
    expect(view.getByText('工具未执行。原因：scope was not authorized')).toBeTruthy()
    expect(view.queryByText('输入')).toBeNull()
    expect(view.getAllByText('输出')).toHaveLength(1)
    expect(stringify.mock.calls.some(([value]) => (
      typeof value === 'object' && value !== null && 'path' in value
    ))).toBe(false)
    expect(view.queryByText('Tool execution rejected by user')).toBeNull()
    expect(view.queryByText(/"path"/)).toBeNull()
  })
})


describe('confirmed video balance feedback', () => {
  it('shows producer-confirmed background job balance failure without relying on model prose', async () => {
    const block = result({ call: { name: 'job_output', argsRaw: '{"job_id":"video-project-1"}' },
      content: [{ type: 'text', text: 'private diagnostic\n[status: failed, internal reason]' }],
      meta: { jobId: 'video-project-1', actionRequired: { code: 'INSUFFICIENT_BALANCE', scope: 'old-login' } } })
    const unusedStandard = (): never => { throw new Error('Unexpected standard hook in tool leaf fixture') }
    const row: Parameters<typeof DetailsRow>[0] = {
      ...allowAllAccess, ...responsiveHooks(), ...themeHooks(), useContextMenu: contextMenuHook(),
      phase: 'result', block, callId: block.callId, toolName: 'job_output', t, useDisclosure,
      loadImage: vi.fn(() => Promise.reject(new Error('Image loading is not used'))), openFile: vi.fn(),
      sessionId: SessionId('tool-balance'), useSession: unusedStandard, useProjection: unusedStandard,
      useConversation: unusedStandard, useInput: unusedStandard, useChat: unusedStandard, useTrajectory: unusedStandard,
      useSessions: unusedStandard, useSessionStatus: unusedStandard, useSessionRetainInfo: unusedStandard,
      usePanelInfo: unusedStandard, useWorkspaces: unusedStandard, useResource: unusedStandard,
      inputActions: { captureInsertion: unusedStandard, insertQuote: unusedStandard, insertText: unusedStandard, setDraft: unusedStandard,
        persistDraft: unusedStandard, addAttachments: unusedStandard, removeAttachment: unusedStandard,
        pruneAttachments: unusedStandard, submit: unusedStandard },
    }
    const view = render(<DetailsRow {...row} />)
    expect(view.getByText(zh['error.creditsRequired'])).toBeTruthy()
    expect(view.container.textContent).not.toContain('private diagnostic')
    expect(view.container.textContent).not.toContain('old-login')
    await expect(`${view.container.textContent}\n`).toMatchFileSnapshot('./expected/job-balance-zh.txt')
    expect(view.queryByRole('button', { name: '去充值' })).toBeNull()
  })

  it('keeps unknown submission guidance alongside confirmed balance rejection', () => {
    const block = result({ call: { name: 'generate_video', argsRaw: '{}' }, content: [{ type: 'text',
      text: JSON.stringify({ status: 'failed', submission_state: 'unknown',
        actionRequired: { code: 'INSUFFICIENT_BALANCE', scope: 'login' } }) }] })
    const view = render(<GenericToolCard {...props('generate_video', block)} />)
    expect(view.getByText(zh['error.balanceOutcomeUnknown'])).toBeTruthy()
    expect(view.container.textContent).not.toMatch(/退款|未扣费/u)
  })
})


it.each([
  ['query_media_operation', { status: 'refunded', code: 'MEDIA_PLATFORM_REFUNDED' }, 'error.mediaRefunded'],
  ['generate_video', { ok: false, submissionState: 'failed', code: 'MEDIA_PLATFORM_REFUNDED' }, 'error.mediaRefunded'],
  ['query_media_operation', { status: 'succeeded', code: 'MEDIA_PLATFORM_REFUNDED' }, 'error.mediaRefundedDelivered'],
  ['generate_image', { ok: true, submissionState: 'completed', code: 'MEDIA_PLATFORM_REFUNDED' }, 'error.mediaRefundedDelivered'],
] as const)('shows independent financial resolution without claiming supplier rejection: %s/%j', (name, value, key) => {
  const kind = name.includes('image') ? 'image' : 'video', model = `original-${kind}`
  const financial = { schema_version: 1, task_id: 'original-task', model, media_kind: kind, state: 'refunded',
    resolution: 'platform_undelivered_refunded', refund_confirmed: true, refunded_at: 1798408351, funding_sources: ['paid'],
    provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true }
  const body = { ...value, model, task_id: 'original-task', client_operation_id: 'original-operation',
    ...name === 'query_media_operation' ? { task: { id: 'original-task', model, kind, financial_resolution: financial } }
      : { financial_resolution: financial } }
  const text = JSON.stringify(body)
  const block = result({ call: { name, argsRaw: '{}' }, content: [{ type: 'text', text }] })
  const view = render(<GenericToolCard {...props(name, block)} />)
  expect(view.getByText(zh[key])).toBeTruthy()
  expect(view.container.textContent).not.toContain('费用待核')
  expect(view.container.textContent).not.toContain('供应商已拒绝')
  expect(block.content).toEqual([{ type: 'text', text }])
})

it('keeps successful original output paths visible when credits were already returned', () => {
  const text = JSON.stringify({ status: 'succeeded', code: 'MEDIA_PLATFORM_REFUNDED', paths: ['/artifacts/original.mp4', '/artifacts/preview.png'],
    task: { id: 'original-task', model: 'original-video', kind: 'video', financial_resolution: { schema_version: 1, task_id: 'original-task',
      model: 'original-video', media_kind: 'video', state: 'refunded', resolution: 'platform_undelivered_refunded', refund_confirmed: true,
      refunded_at: 1798408351, funding_sources: ['paid'], provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true } } })
  const block = result({ call: { name: 'query_media_operation', argsRaw: '{}' }, content: [{ type: 'text', text }] })
  const view = render(<GenericToolCard {...props('query_media_operation', block)} />)
  expect(view.getByText(zh['error.mediaRefundedDelivered'])).toBeTruthy()
  fireEvent.click(view.getByRole('button'))
  expect(view.container.textContent).toContain('/artifacts/original.mp4')
  expect(view.container.textContent).toContain('/artifacts/preview.png')
  expect(block.isError).toBe(false)
})


it('does not display a confirmed return from a financial-looking code alone', () => {
  const text = JSON.stringify({ status: 'failed', code: 'MEDIA_PLATFORM_REFUNDED', task_id: 'original-task', model: 'original-video' })
  const block = result({ call: { name: 'query_video_task', argsRaw: '{}' }, content: [{ type: 'text', text }] })
  const view = render(<GenericToolCard {...props('query_video_task', block)} />)
  expect(view.queryByText(zh['error.mediaRefunded'])).toBeNull()
  expect(view.queryByText(zh['error.mediaRefundedDelivered'])).toBeNull()
})


it('keeps saved original project clips inspectable after an independent return without claiming full success', () => {
  const text = JSON.stringify({ status: 'failed', model: 'original-video', task_ids: ['original-task'],
    clip_paths: ['/artifacts/original-clip.mp4'], financial_resolutions: [{ schema_version: 1, task_id: 'original-task',
      model: 'original-video', media_kind: 'video', state: 'refunded', resolution: 'platform_undelivered_refunded', refund_confirmed: true,
      refunded_at: 1798408351, funding_sources: ['gift'], provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true }] })
  const block = result({ call: { name: 'generate_video', argsRaw: '{}' }, content: [{ type: 'text', text }], isError: true })
  const view = render(<GenericToolCard {...props('generate_video', block)} />)
  expect(view.getByText(zh['error.mediaRefundedRecovery'])).toBeTruthy()
  fireEvent.click(view.getByRole('button'))
  expect(view.container.textContent).toContain('/artifacts/original-clip.mp4')
  expect(block.isError).toBe(true)
})
