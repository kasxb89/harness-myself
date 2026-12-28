import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { readCreativeProjects } from '../src/client/api.ts'
import { mediaUrl, project } from './fixtures.ts'

afterEach(() => { vi.unstubAllGlobals() })
const SESSION = 'session-a' as SessionId

describe('creative project transport', () => {
  const serverId = 'task_codebloom_http_fixture'
  const originalImage = { route: '/v1/images/generations', model: 'codebloom-gpt-image-2k', phase: 'accepted',
    backendFingerprint: 'a'.repeat(64), serverTaskId: serverId }
  const pendingTask = { id: 'retained-image', status: 'unknown', shotIds: [], completedShots: 0,
    totalShots: 0, outputs: [], canQuery: true }
  const taskPayload = (value: object) => ({ accountId: 'account-a', projects: [{ ...project(), tasks: [value] }] })

  it.each([undefined, 'image-result'])('accepts an original server image receipt with local recovery=%s', async (recovery) => {
    const payload = taskPayload({ ...pendingTask, imageReceipt: originalImage, ...recovery === undefined ? {} : { recovery } })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: true, payload })
  })

  it('accepts the original provider identity and generating origin beside the separate server image identity', async () => {
    const payload = taskPayload({ ...pendingTask, imageReceipt: { ...originalImage, taskId: 'provider-original',
      requestId: 'original-request', origin: { sessionId: SESSION, turn: 3, eventSeq: 5, toolCallId: 'image-call' } } })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: true, payload })
  })

  it.each([undefined, null, false, 5, '', 'task_', 'task_..', 'task_abc/../other', 'task_abc?access=secret',
    'https://gateway.example/task_abc', 'sk-private-credential', 'nap_private-credential',
    ' task_abc', 'task_abc\n', 'task_a'.concat('a'.repeat(251))])(
    'refuses a missing or invalid server-only image identity: %j', async (serverTaskId) => {
      const payload = taskPayload({ ...pendingTask, imageReceipt: { ...originalImage, serverTaskId } })
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
      expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: false, code: 'invalid' })
    },
  )

  it('accepts a bounded 256-character server image identity', async () => {
    const payload = taskPayload({ ...pendingTask, imageReceipt: { ...originalImage, serverTaskId: 'task_a'.concat('a'.repeat(250)) } })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: true, payload })
  })

  it.each([null, 'https://gateway.example/task_abc', 'task_abc/../other'])(
    'rejects an invalid server field even when the provider identity is valid: %j', async (serverTaskId) => {
      const payload = taskPayload({ ...pendingTask, imageReceipt: { ...originalImage, taskId: 'provider-original', serverTaskId } })
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
      expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: false, code: 'invalid' })
    },
  )

  it.each([undefined, 'provider-original'])('does not admit image server identity on a video receipt with provider=%s', async (taskId) => {
    const payload = taskPayload({ ...pendingTask, videoReceipt: { ...originalImage, route: '/v1/videos',
      ...taskId === undefined ? {} : { taskId } } })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: false, code: 'invalid' })
  })

  it.each([
    { requestId: 'sk-private-credential' }, { taskId: 'https://gateway.example/task-original' },
    { backendFingerprint: 'private-path' }, { origin: { sessionId: 'another-session', turn: 3 } },
  ])('retains existing image receipt restrictions with the server identity: %j', async (change) => {
    const payload = taskPayload({ ...pendingTask, imageReceipt: { ...originalImage, ...change } })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: false, code: 'invalid' })
  })

  it.each(['image', 'video'])('preserves an accepted original provider-only %s receipt', async (kind) => {
    const { serverTaskId: _serverTaskId, ...receipt } = originalImage
    const payload = taskPayload({ ...pendingTask, [kind === 'image' ? 'imageReceipt' : 'videoReceipt']: { ...receipt, taskId: 'provider-original' } })
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: true, payload })
  })

  it.each([undefined, 'chat', 'ai-creation'])('retains optional trusted generation entry: %s', async (source) => {
    const task = { id: 'task', status: 'unknown', shotIds: [], completedShots: 0, totalShots: 0, outputs: [],
      ...source === undefined ? {} : { source } }
    const payload = { accountId: 'account-a', projects: [{ ...project(), tasks: [task] }] }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: true, payload })
  })

  it('refuses an invalid generation entry without treating the project list as empty', async () => {
    const task = { id: 'task', source: 'guessed', status: 'unknown', shotIds: [], completedShots: 0, totalShots: 0, outputs: [] }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true,
      payload: { accountId: 'account-a', projects: [{ ...project(), tasks: [task] }] } })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: false, code: 'invalid' })
  })

  it('addresses the exact conversation and validates real saved media routes', async () => {
    const data = { ...project(), outputs: [{ id: 'out1', kind: 'video', name: 'scene.mp4', url: mediaUrl(),
      frames: [{ url: `${mediaUrl()}&frame=0`, timeSeconds: 15.633 }] }] }
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true, payload: { accountId: 'account-a', projects: [data] } }))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    expect(await readCreativeProjects(SESSION, signal)).toEqual({ ok: true, payload: { accountId: 'account-a', projects: [data] } })
    expect(fetcher).toHaveBeenCalledWith('/credits/api/creative/projects?session_id=session-a', expect.objectContaining({
      signal, credentials: 'same-origin', cache: 'no-store',
    }))
  })
  it.each([
    '/private/cache/image.png', 'https://external.example/image.png', '//external.example/image.png',
    '/credits/api/creative/media-other?file=a', '/credits/api/creative/media?file=a#fragment',
    mediaUrl('another-project'), mediaUrl().replace('session-a', 'another-session'),
    `${mediaUrl()}&session_id=session-a`, `${mediaUrl()}&frame=poster`,
  ])('rejects an unauthorized media destination: %s', async (url) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload: { accountId: 'account-a',
      projects: [{ ...project(), outputs: [{ id: 'out1', kind: 'image', name: 'x.png', url }] }] } })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: false, code: 'invalid' })
  })
  it.each([
    { projects: null }, { accountId: 1, projects: [] },
    { accountId: 'account-a', projects: [{ ...project(), shots: [{ id: 's1' }] }] },
    { accountId: 'account-a', projects: [{ ...project(), characters: [null] }] },
    { accountId: 'account-a', projects: [{ ...project(), status: 'success' }] },
  ])('rejects malformed wire project fields', async (payload) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: false, code: 'invalid' })
  })
  it('keeps signed-out, unavailable and malformed responses distinct', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ ok: false }, { status: 503 }))
      .mockResolvedValueOnce(new Response('{'))
      .mockRejectedValueOnce(new Error('private transport details'))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    expect(await readCreativeProjects(SESSION, signal)).toEqual({ ok: false, code: 'signed-out' })
    for (let i = 0; i < 3; i++) expect(await readCreativeProjects(SESSION, signal)).toEqual({ ok: false, code: 'unavailable' })
  })

  it('accepts optional material output receipts and rejects mismatched or malformed ones', async () => {
    const data = project()
    const material = { ...data.assets[0]!, status: 'completed', outputs: [{ id: 'out1', kind: 'image', name: 'reference.png', url: mediaUrl() }] }
    const payload = (asset: unknown) => ({ ok: true, payload: { accountId: 'account-a', projects: [{ ...data, assets: [asset] }] } })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(payload(material)))
      .mockResolvedValueOnce(Response.json(payload({ ...material, status: 'success' })))
      .mockResolvedValueOnce(Response.json(payload({ ...material, outputs: [{ ...material.outputs[0], url: mediaUrl('other-project') }] })))
      .mockResolvedValueOnce(Response.json(payload({ ...material, outputs: null })))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    expect(await readCreativeProjects(SESSION, signal)).toEqual({ ok: true, payload: { accountId: 'account-a',
      projects: [{ ...data, assets: [material] }] } })
    for (let i = 0; i < 3; i++) expect(await readCreativeProjects(SESSION, signal)).toEqual({ ok: false, code: 'invalid' })
  })
})

describe('free plan editing and uploaded references', () => {
  it('sends exact CAS coordinates and distinguishes conflicting revisions without retrying', async () => {
    const { saveCreativePlan } = await import('../src/client/api.ts')
    const data = project()
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, payload: { accountId: 'account-a', projects: [data] } }))
      .mockResolvedValueOnce(Response.json({ ok: false, code: 'CREATIVE_PLAN_STALE' }, { status: 409 }))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    const request = { sessionId: SESSION, projectId: data.id, expectedRevision: data.planRevision,
      change: { kind: 'reorder' as const, shotIds: ['s1'] } }
    expect((await saveCreativePlan(request, signal)).ok).toBe(true)
    expect(fetcher).toHaveBeenCalledWith('/credits/api/creative/plan', expect.objectContaining({ method: 'POST', signal,
      body: JSON.stringify({ session_id: SESSION, project_id: data.id, expected_revision: 'revision-1', change: request.change }) }))
    expect(await saveCreativePlan(request, signal)).toEqual({ ok: false, code: 'stale' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each([
    { sessionId: 'other' }, { planRevision: 1 }, { completedShots: 2, totalShots: 1 },
    { tasks: [{ id: 'task', status: 'running', shotIds: [], completedShots: -1, totalShots: 1, outputs: [] }] },
    { tasks: [{ id: 'task', status: 'completed', shotIds: ['s1'], completedShots: 1, totalShots: 1,
      outputs: [{ id: 'out1', kind: 'video', name: 'bad.mp4', url: 'https://untrusted.example/secret' }] }] },
  ])('rejects mismatched session, revision, progress or task output facts', async (invalid) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true,
      payload: { accountId: 'account-a', projects: [{ ...project(), ...invalid }] } })))
    expect(await readCreativeProjects(SESSION, new AbortController().signal)).toEqual({ ok: false, code: 'invalid' })
  })

  it('accepts only the exact owner-checked uploaded reference route', async () => {
    const data = project()
    const url = '/credits/api/creative/reference?session_id=session-a&project_id=cp_rain&asset_id=station'
    for (const referenceUrl of [url, url.replace('station', 'other'), 'https://external.example/image.png']) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, payload: { accountId: 'account-a', projects: [
        project({ assets: [{ ...data.assets[0]!, referenceUrl }] }),
      ] } })))
      const result = await readCreativeProjects(SESSION, new AbortController().signal)
      expect(result.ok).toBe(referenceUrl === url)
    }
  })

  it('uploads actual bytes with an idempotency key and accepts only an opaque material id', async () => {
    const { uploadCreativeAsset } = await import('../src/client/api.ts')
    const file = new File(['image'], '人物.png', { type: 'image/png' })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, asset: { assetId: 'ma_reference', kind: 'reference_image',
        contentType: 'image/png', sizeBytes: 100, converted: false, firstFrameOnly: false,
        previewUrl: '/credits/api/assets/preview?asset_id=ma_reference' } }))
      .mockResolvedValueOnce(Response.json({ ok: true, asset: { assetId: 'https://untrusted.example/source' } }))
    vi.stubGlobal('fetch', fetcher)
    const signal = new AbortController().signal
    expect(await uploadCreativeAsset(file, signal)).toEqual({ ok: true, assetId: 'ma_reference', kind: 'image',
      sizeBytes: 100, converted: false, firstFrameOnly: false, previewUrl: '/credits/api/assets/preview?asset_id=ma_reference' })
    expect(fetcher).toHaveBeenCalledWith('/credits/api/assets', expect.objectContaining({ signal, body: file }))
    const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers)
    expect(headers.get('content-type')).toBe('image/png')
    expect(headers.get('x-file-name')).toBe(encodeURIComponent('人物.png'))
    expect(headers.get('x-idempotency-key')).toMatch(/^yunshu-asset-/u)
    expect(await uploadCreativeAsset(file, signal)).toEqual({ ok: false, code: 'IMAGE_RESPONSE_INVALID' })
    expect(await uploadCreativeAsset(new File([], 'empty.png', { type: 'image/png' }), signal)).toEqual({ ok: false, code: 'IMAGE_EMPTY' })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('uploads empty-MIME HEIC bytes and uses host-normalized metadata rather than the original file size', async () => {
    const { uploadCreativeAsset } = await import('../src/client/api.ts')
    const file = new File([new Uint8Array(7 * 1024 * 1024)], '生活照.HEIC')
    const asset = { assetId: 'ma_heic', kind: 'reference_image', contentType: 'image/jpeg', sizeBytes: 512,
      converted: true, firstFrameOnly: true, previewUrl: '/credits/api/assets/preview?asset_id=ma_heic' }
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true, asset }))
    vi.stubGlobal('fetch', fetcher)
    expect(await uploadCreativeAsset(file, new AbortController().signal)).toEqual({ ok: true, assetId: asset.assetId,
      kind: 'image', sizeBytes: 512, converted: true, firstFrameOnly: true, previewUrl: asset.previewUrl })
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('content-type')).toBe('application/octet-stream')
  })

  it.each([
    { previewUrl: 'https://untrusted.example/converted.jpg' },
    { previewUrl: '/credits/api/assets/preview?asset_id=ma_other' },
    { previewUrl: '/credits/api/assets/preview?asset_id=ma_reference&extra=1' },
    { contentType: 'image/heic' }, { converted: 'true' }, { firstFrameOnly: undefined }, { kind: 'image' },
    { sizeBytes: 0 }, { sizeBytes: -1 }, { sizeBytes: Number.NaN },
  ])('rejects unusable or unauthorized converted image metadata %j', async (invalid) => {
    const { uploadCreativeAsset } = await import('../src/client/api.ts')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true, asset: {
      assetId: 'ma_reference', kind: 'reference_image', contentType: 'image/png', sizeBytes: 100,
      converted: false, firstFrameOnly: false, previewUrl: '/credits/api/assets/preview?asset_id=ma_reference', ...invalid,
    } })))
    expect(await uploadCreativeAsset(new File(['source'], 'source.png'), new AbortController().signal))
      .toEqual({ ok: false, code: 'IMAGE_RESPONSE_INVALID' })
  })

  it('contains conversion, storage and transport failures without exposing raw upstream messages', async () => {
    const { uploadCreativeAsset } = await import('../src/client/api.ts')
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: false, code: 'IMAGE_DECODE_FAILED', message: 'private decoder details' }))
      .mockResolvedValueOnce(Response.json({ ok: false, code: 'IMAGE_STORAGE_FAILED', message: '/private/path' }))
      .mockRejectedValueOnce(new Error('private transport details'))
    vi.stubGlobal('fetch', fetcher)
    const file = new File(['corrupt'], '损坏.heic')
    const signal = new AbortController().signal
    for (const code of ['IMAGE_DECODE_FAILED', 'IMAGE_STORAGE_FAILED', 'IMAGE_UPLOAD_FAILED']) {
      expect(await uploadCreativeAsset(file, signal)).toEqual({ ok: false, code })
    }
  })
})

describe('sidebar financial projection', () => {
  const originalId = 'task_original_return'
  const model = 'MiniMax-H3'
  const financial = { schema_version: 1, task_id: originalId, model, media_kind: 'video', state: 'refunded',
    resolution: 'platform_undelivered_refunded', refund_confirmed: true, refunded_at: 1798408351,
    funding_sources: ['paid', 'gift'], provider_status_at_refund: 'UNKNOWN', automatic_retry: false, original_operation_closed: true }
  const original = { id: 'op_original', model, status: 'unknown', shotIds: ['s1'], completedShots: 0, totalShots: 1,
    canQuery: true, outputs: [], videoReceipt: { route: '/v1/videos', model, taskId: originalId,
      phase: 'accepted', backendFingerprint: 'a'.repeat(64) } }
  const read = async (task: object) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: true,
      payload: { accountId: 'account-a', projects: [{ ...project(), tasks: [task] }] } })))
    return await readCreativeProjects(SESSION, new AbortController().signal)
  }

  it.each(['paid', 'gift', 'paid,gift'])('retains complete sidebar financial facts and original %s funding', async (funding) => {
    const fact = { ...financial, funding_sources: funding.split(',') }
    const result = await read({ ...original, financial_resolution: fact })
    expect(result).toMatchObject({ ok: true, payload: { projects: [{ tasks: [{ ...original, financial_resolution: fact }] }] } })
  })

  it.each([
    { task_id: 'other-task' }, { model: 'other-model' }, { media_kind: 'image' }, { state: 'failed' },
    { refund_confirmed: false }, { provider_status_at_refund: 'FAILED' }, { automatic_retry: true },
    { original_operation_closed: false }, { funding_sources: [] }, { funding_sources: ['paid', 'paid'] },
    { funding_sources: ['gift', 'paid'] }, { refunded_at: 0 }, { refunded_at: 1.5 }, { internal_quota: 1 },
  ])('ignores malformed optional sidebar financial fields without losing the original task: %j', async (patch) => {
    const result = await read({ ...original, errorCode: 'MEDIA_PLATFORM_REFUNDED', financial_resolution: { ...financial, ...patch } })
    expect(result).toMatchObject({ ok: true, payload: { projects: [{ tasks: [original] }] } })
    if (!result.ok) throw new Error('Original task must remain readable')
    expect(result.payload.projects[0]?.tasks[0]?.financial_resolution).toBeUndefined()
    expect(result.payload.projects[0]?.tasks[0]?.status).toBe('unknown')
  })

  it('binds project returns to the independently retained original platform IDs', async () => {
    const first = { ...financial, funding_sources: ['paid'] }, second = { ...financial, task_id: 'task_second_return', funding_sources: ['gift'] }
    const task = { id: original.id, model, status: 'unknown', shotIds: ['s1'], completedShots: 0, totalShots: 1, outputs: [],
      videoProjectId: 'vp_original', task_ids: [originalId, second.task_id, 'task_unreturned'], financial_resolutions: [first, second] }
    expect(await read(task)).toMatchObject({ ok: true, payload: { projects: [{ tasks: [task] }] } })
  })

  it.each([true, false])('binds an auxiliary image return to its original server task, not its provider alias (%s)', async (matchesServer) => {
    const serverId = 'task_codebloom_original', providerId = 'provider-original'
    const fact = { ...financial, media_kind: 'image', task_id: matchesServer ? serverId : providerId }
    const { videoReceipt: _video, ...image } = original
    const result = await read({ ...image, imageReceipt: { route: '/v1/images/generations', model,
      serverTaskId: serverId, taskId: providerId, phase: 'accepted', backendFingerprint: 'a'.repeat(64) }, financial_resolution: fact })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Original image must remain readable')
    const retained = result.payload.projects[0]?.tasks[0]?.financial_resolution
    if (matchesServer) expect(retained).toEqual(fact)
    else expect(retained).toBeUndefined()
  })

  it.each(['missing-ids', 'wrong-task', 'duplicate', 'wrong-model', 'wrong-kind', 'extra-field']) (
    'ignores malformed optional sidebar project return %s without dropping the project', async (variant) => {
      let facts = [financial]
      if (variant === 'wrong-task') facts = [{ ...financial, task_id: 'different-task' }]
      if (variant === 'duplicate') facts = [financial, financial]
      if (variant === 'wrong-model') facts = [{ ...financial, model: 'different-model' }]
      if (variant === 'wrong-kind') facts = [{ ...financial, media_kind: 'image' }]
      const extra = variant === 'extra-field' ? { financial_resolutions: [{ ...financial, internal_cash: 1 }] } : { financial_resolutions: facts }
      const result = await read({ id: original.id, model, status: 'unknown', shotIds: ['s1'], completedShots: 0,
        totalShots: 1, outputs: [], videoProjectId: 'vp_original',
        ...variant === 'missing-ids' ? {} : { task_ids: [originalId, 'task_other'] }, ...extra })
      expect(result).toMatchObject({ ok: true, payload: { projects: [{ tasks: [{ id: original.id, status: 'unknown' }] }] } })
      if (!result.ok) throw new Error('Original project must remain readable')
      expect(result.payload.projects[0]?.tasks[0]?.financial_resolutions).toBeUndefined()
    },
  )
})
