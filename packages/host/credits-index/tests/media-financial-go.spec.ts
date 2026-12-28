/** Actual synthetic Go canonical-controller and native-projection bytes, without supplier execution. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import actual from './fixtures/financial-resolution-actual-go-sqlite-r01.json' with { type: 'json' }
import { executeVideoTask } from '../src/video-task.ts'
import { parseMediaV2Task } from '../src/media-v2-protocol.ts'
import { parseMediaV2Record } from '../../../client/ui-primitives/src/client/media-v2-types.ts'

it('consumes unchanged actual Go canonical fields through original-task Host recovery with zero submissions', async () => {
  const bytes = readFileSync(new URL('./fixtures/financial-resolution-actual-go-sqlite-r01.json', import.meta.url))
  expect(createHash('sha256').update(bytes).digest('hex')).toBe('ae985e0e02e874fe140e69ffa08385e33596e109de3a6412fb46e14de481acc1')
  const task = actual.canonical, model = task.model, taskId = task.task_id
  const submit = vi.fn(async () => new Response(null, { status: 500 })), save = vi.fn(async () => '/not-used.mp4')
  const read = vi.fn(async () => Response.json(task))
  const result = await executeVideoTask({ model, route: '/v1/videos', backendFingerprint: 'a'.repeat(64),
    resumeReceipt: { model, route: '/v1/videos', backendFingerprint: 'a'.repeat(64), phase: 'accepted', taskId },
    signal: new AbortController().signal, submitTimeoutMs: 1000, taskTimeoutMs: 1000, queryTimeoutMs: 1000,
    queryRetryLimit: 0, pollIntervalMs: 1, submit, read, save })
  expect(result).toMatchObject({ code: 'MEDIA_PLATFORM_REFUNDED', submissionState: 'failed', taskId,
    financial_resolution: task.financial_resolution })
  expect(task.status).toBe('UNKNOWN')
  expect(read).toHaveBeenCalledOnce(); expect(submit).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled()
})

it('retains actual Go native projection in a clearly synthetic local Host journal envelope for UI decoding', () => {
  const task = parseMediaV2Task(actual.native)
  const request = { client_operation_id: '9c3f2333-c5cf-42ec-8a8e-4f02402e3561', model: task.model,
    model_version: 'synthetic-host-envelope-only', intent: 'reference', parameters: { duration: 30 },
    assets: { references: ['ma2-first', 'ma2-second'] } }
  const envelope = { version: 1, owner: 'synthetic-local-host-envelope', request, state: 'accepted', updated_at: 1, task }
  const restored = parseMediaV2Record(JSON.parse(JSON.stringify(envelope)))
  expect(restored.request).toEqual(request)
  expect(restored.task).toMatchObject({ id: task.id, model: task.model, kind: task.kind, status: 'unknown', is_final: false,
    financial_resolution: actual.native.financial_resolution })
  expect(actual.native.financial_resolution).toEqual(actual.canonical.financial_resolution)
})
