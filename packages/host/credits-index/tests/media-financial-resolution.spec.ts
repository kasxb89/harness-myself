import { describe, expect, it, vi } from 'vitest'
import { executeImageTask, type ImageTaskOptions } from '../src/image-task.ts'
import { executeVideoTask, type VideoTaskOptions } from '../src/video-task.ts'
import {
  MEDIA_FINANCIAL_RESOLUTION_OUTPUT_SCHEMA, mediaFinancialResolutionDto,
  readMediaFinancialResolution, readMediaTaskFinancialResolution,
} from '../src/media-financial-resolution.ts'
import type { InferValue } from '@deepseek-ai/dsh-tools'
import { parseMediaV2Task } from '../src/media-v2-protocol.ts'

const taskId = `task_${'A'.repeat(32)}`
const financial = {
  schema_version: 1, task_id: taskId, model: 'MiniMax-H3', media_kind: 'video', state: 'refunded',
  resolution: 'platform_undelivered_refunded', refund_confirmed: true, refunded_at: 1798408351,
  funding_sources: ['paid'], provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true,
}

it('matches the exact output schema without sharing mutable transport arrays with retained facts', () => {
  const retained = readMediaFinancialResolution(financial, taskId, 'MiniMax-H3', 'video')
  if (retained === undefined) throw new Error('Expected a complete retained financial fact')
  const dto: InferValue<typeof MEDIA_FINANCIAL_RESOLUTION_OUTPUT_SCHEMA> = mediaFinancialResolutionDto(retained)
  const roundtrip: ReturnType<typeof mediaFinancialResolutionDto> = dto
  expect(roundtrip).toEqual(retained)
  expect(Object.keys(roundtrip)).toHaveLength(12)
  roundtrip.funding_sources.push('gift')
  expect(retained.funding_sources).toEqual(['paid'])
  expect(readMediaFinancialResolution(roundtrip, taskId, 'MiniMax-H3', 'video')).toMatchObject({ funding_sources: ['paid', 'gift'] })
})

function originalVideo(value: unknown) {
  const submit = vi.fn(async () => new Response(null, { status: 500 }))
  const save = vi.fn(async () => '/unused/video.mp4')
  const read = vi.fn(async () => Response.json({ id: taskId, task_id: taskId, model: 'MiniMax-H3', media_kind: 'video',
    status: 'UNKNOWN', financial_resolution: value }))
  const options: VideoTaskOptions = { model: 'MiniMax-H3', route: '/v1/videos', backendFingerprint: 'a'.repeat(64),
    signal: new AbortController().signal, submitTimeoutMs: 1000, taskTimeoutMs: 1000, queryTimeoutMs: 1000,
    queryRetryLimit: 0, pollIntervalMs: 1, submit, read, save,
    resumeReceipt: { model: 'MiniMax-H3', route: '/v1/videos', backendFingerprint: 'a'.repeat(64), phase: 'accepted', taskId } }
  return { options, submit, save, read }
}

describe('original platform financial resolution', () => {
  it('ends refunded legacy observation after one original GET without submitting or saving', async () => {
    const f = originalVideo(financial)
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ submissionState: 'failed', code: 'MEDIA_PLATFORM_REFUNDED', taskId })
    expect(result.message).toContain('已按原资金来源返还')
    expect(f.read).toHaveBeenCalledOnce()
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.save).not.toHaveBeenCalled()
  })

  it('keeps later delivered video and saves its original output despite the earlier financial return', async () => {
    const f = originalVideo(financial)
    f.read.mockImplementation(async () => Response.json({ id: taskId, task_id: taskId, model: 'MiniMax-H3', media_kind: 'video',
      status: 'SUCCESS', financial_resolution: financial }))
    const result = await executeVideoTask(f.options)
    expect(result).toMatchObject({ ok: true, submissionState: 'completed', code: 'MEDIA_PLATFORM_REFUNDED',
      taskId, path: '/unused/video.mp4', financial_resolution: financial })
    expect(result.message).not.toContain('仍未确认')
    expect(f.read).toHaveBeenCalledOnce()
    expect(f.save).toHaveBeenCalledOnce()
    expect(f.submit).not.toHaveBeenCalled()
  })

  it.each([
    { ...financial, task_id: 'different-task' }, { ...financial, model: 'other-model' }, { ...financial, media_kind: 'image' },
    { ...financial, funding_sources: [['paid']] }, { ...financial, funding_sources: ['paid', 'paid'] },
    { ...financial, funding_sources: ['gift', 'paid'] }, { ...financial, funding_sources: [] },
    { ...financial, refunded_at: 0 }, { ...financial, refunded_at: 1.5 }, { ...financial, internal_quota: 1 },
    { ...financial, refund_confirmed: false }, { ...financial, automatic_retry: true }, { ...financial, original_operation_closed: false },
  ])('retains unknown original outcome for contradictory financial fields %#', async (value) => {
    const f = originalVideo(value)
    expect(await executeVideoTask(f.options)).toMatchObject({ submissionState: 'pending', code: 'VIDEO_STATUS_INVALID' })
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('preserves valid native financial fields independently of generation UNKNOWN', () => {
    const result = parseMediaV2Task({ id: taskId, model: 'MiniMax-H3', kind: 'video', status: 'unknown', is_final: false,
      created_at: 1, updated_at: 2, artifacts: [], financial_resolution: financial })
    expect(result).toMatchObject({ status: 'unknown', is_final: false, financial_resolution: financial })
  })
})

it.each([['paid'], ['gift'], ['paid', 'gift']])('accepts only ordered original funding sources %j', (...funding_sources) => {
  expect(readMediaFinancialResolution({ ...financial, funding_sources }, taskId, 'MiniMax-H3', 'video')).toEqual({ ...financial, funding_sources })
})

it.each([false, true])('keeps independent image financial facts and original outputs (delivered=%s)', async (delivered) => {
  const model = 'original-image', resolution = { ...financial, model, media_kind: 'image' }
  const input: ImageTaskOptions = { model, route: '/v1/images/generations', backendFingerprint: 'a'.repeat(64),
    signal: new AbortController().signal, submitTimeoutMs: 1000, taskTimeoutMs: 1000, queryTimeoutMs: 1000,
    queryRetryLimit: 0, pollIntervalMs: 1, submit: vi.fn(async () => new Response(null, { status: 500 })),
    read: vi.fn(async () => Response.json({ id: taskId, task_id: taskId, model, media_kind: 'image',
      status: delivered ? 'SUCCESS' : 'UNKNOWN', financial_resolution: resolution,
      ...delivered ? { data: [{ b64_json: 'aW1hZ2U=' }] } : {} })),
    save: vi.fn(async () => '/original/image.png'),
    resumeReceipt: { model, route: '/v1/images/generations', backendFingerprint: 'a'.repeat(64), phase: 'accepted', taskId } }
  const result = await executeImageTask(input)
  expect(result).toMatchObject({ ok: delivered, submissionState: delivered ? 'completed' : 'failed',
    code: 'MEDIA_PLATFORM_REFUNDED', financial_resolution: resolution })
  expect(input.submit).not.toHaveBeenCalled()
  expect(input.read).toHaveBeenCalledOnce()
  expect(input.save).toHaveBeenCalledTimes(delivered ? 1 : 0)
  if (delivered) {
    expect(result.paths).toEqual(['/original/image.png'])
    expect(result.message).not.toContain('仍未确认')
  }
})

it('binds the complete financial fact to exact canonical and legacy TaskDto coordinates only', () => {
  const dto = { id: 7, task_id: taskId, status: 'UNKNOWN', financial_resolution: financial }
  expect(readMediaTaskFinancialResolution({ data: dto }, taskId, 'MiniMax-H3', 'video')).toEqual(financial)
  expect(readMediaTaskFinancialResolution({ task_id: taskId, model: 'MiniMax-H3', financial_resolution: financial }, taskId, 'MiniMax-H3', 'video')).toEqual(financial)
  for (const patch of [{ task_id: 'other' }, { id: 'other' }, { model: 'other' }, { media_kind: 'image' }]) {
    expect(readMediaTaskFinancialResolution({ ...dto, ...patch }, taskId, 'MiniMax-H3', 'video')).toBeUndefined()
  }
  expect(readMediaTaskFinancialResolution({ ...dto, data: { ...dto, financial_resolution: { ...financial, refunded_at: 1 } } }, taskId, 'MiniMax-H3', 'video')).toBeUndefined()
})


it('retains confirmed finance separately when the original successful video cannot be saved locally', async () => {
  const f = originalVideo(financial)
  f.read.mockImplementation(async () => Response.json({ id: taskId, task_id: taskId, model: 'MiniMax-H3', media_kind: 'video',
    status: 'SUCCESS', financial_resolution: financial }))
  f.save.mockRejectedValue(new Error('synthetic original download failed'))
  const result = await executeVideoTask(f.options)
  expect(result.ok).toBe(false)
  expect(result.code).not.toBe('MEDIA_PLATFORM_REFUNDED')
  expect(result.financial_resolution).toEqual(financial)
  expect(result.taskId).toBe(taskId)
  expect(f.read).toHaveBeenCalledOnce(); expect(f.submit).not.toHaveBeenCalled()
})


it('uses the original persisted financial fact to stop after one later GET that temporarily omits the additive field', async () => {
  const f = originalVideo(financial)
  f.read.mockImplementation(async () => Response.json({ id: taskId, task_id: taskId, model: 'MiniMax-H3', media_kind: 'video', status: 'RUNNING' }))
  const result = await executeVideoTask({ ...f.options, resumeFinancialResolution: {
    schema_version: 1, task_id: taskId, model: 'MiniMax-H3', media_kind: 'video', state: 'refunded',
    resolution: 'platform_undelivered_refunded', refund_confirmed: true, refunded_at: 1798408351,
    funding_sources: ['paid'], provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true } })
  expect(result.code).toBe('MEDIA_PLATFORM_REFUNDED')
  expect(result.financial_resolution).toEqual(financial)
  expect(f.read).toHaveBeenCalledOnce(); expect(f.submit).not.toHaveBeenCalled()
})


it('does not extend the new financial contract to raw vendor-native fallback task replies', async () => {
  const rawId = 'vendor-original-task', value = { ...financial, task_id: rawId }
  const f = originalVideo(value)
  f.options.resumeReceipt = { model: 'other-video', route: '/vendor/videos', backendFingerprint: 'a'.repeat(64), phase: 'accepted', taskId: rawId }
  f.read.mockImplementation(async () => Response.json({ id: rawId, task_id: rawId, model: 'other-video', media_kind: 'video',
    status: 'FAILED', financial_resolution: { ...value, model: 'other-video' } }))
  const result = await executeVideoTask(f.options)
  expect(result.financial_resolution).toBeUndefined()
  expect(result.code).toBe('TASK_FAILED')
  expect(f.submit).not.toHaveBeenCalled()
})
