import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CreativeStore, type CreativeOwner, type CreativeOperationId, type CreativeProjectId } from '../src/creative-store.ts'
import { beginNativeVideoWork, prepareNativeVideoWork } from '../src/native-video-work.ts'
import { existingVideoWorkResult } from '../src/video-work-execution.ts'
import { VideoWorkStore } from '../src/video-work-store.ts'
import type { VideoGenerationIntent } from '../src/video-generation-intent.ts'

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
const original = '142142a1-0000-4000-8000-000000000001'
const other = '142142a1-0000-4000-8000-000000000002'
const third = '142142a1-0000-4000-8000-000000000003'

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-video-work-')))
  directories.push(root)
  const owner: CreativeOwner = { accountId: 'account-1', sessionFingerprint: 'login-1', sessionId: 'chat-1', workspaceRoot: root }
  const options = { directory: join(root, 'works'), current: async () => owner }
  const intent: VideoGenerationIntent = { grant: { schema: 1, messageId: 'human-1', sourceSeq: 4, turn: 1,
    callId: 'call-1', rootCallId: 'call-1', rootCallSeq: 8 }, calls: [], evidence: [] }
  const creative = new CreativeStore({ directory: join(root, 'creative'), current: options.current,
    video: async () => { throw new Error('A work-admission fixture cannot read or submit video') } })
  return { root, owner, intent, options, store: new VideoWorkStore(options), creative }
}

it('retains native UUIDs in version-two claims while legacy version-one claims remain readable', async () => {
  const { store, owner, intent, options } = await fixture()
  const claimed = await store.claim(owner, intent.grant)
  if (claimed.kind !== 'claimed') throw new Error('Expected first claim')
  const path = join(options.directory, `${claimed.work.workId}.json`)
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ version: 1, state: 'preparing' })
  const linked = await store.attachNative(claimed.claim, original)
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ version: 2, state: 'linked', nativeOperationId: original })
  expect(await store.attachNative(claimed.claim, original)).toEqual(linked)
  expect(await store.release(claimed.claim)).toBe(false)
  await expect(store.attachNative(claimed.claim, other)).rejects.toMatchObject({ code: 'VIDEO_WORK_INVALID' })
  await expect(store.attach(claimed.claim, { projectId: 'cp_00000000-0000-0000-0000-000000000001' as CreativeProjectId,
    operationId: 'op_legacy' as CreativeOperationId })).rejects.toMatchObject({ code: 'VIDEO_WORK_INVALID' })
  const restored = await new VideoWorkStore(options).claim(owner, intent.grant)
  if (restored.kind !== 'existing') throw new Error('Expected original native work')
  expect(existingVideoWorkResult(restored)).toMatchObject({ client_operation_id: original, status: 'existing', remaining_works: 0 })
  expect(existingVideoWorkResult(restored).message).toContain('query_media_operation')
  expect(await store.cancel(claimed.claim)).toMatchObject({ state: 'cancelled', nativeOperationId: original })
})

it('covers every native batch output with one original UUID while preserving independently requested works', async () => {
  const { store, creative, owner, intent, options } = await fixture()
  const prepared = await store.prepare(owner, intent.grant, 3)
  const selection = await prepareNativeVideoWork(store, creative, owner, intent, 2)
  expect(selection.binding.workIds).toEqual(prepared.works.slice(0, 2).map(work => work.workId))
  expect(await beginNativeVideoWork(store, owner, intent, original, selection.binding)).toEqual({ kind: 'ready', workIds: selection.binding.workIds })
  for (const workId of selection.binding.workIds) {
    expect(await new VideoWorkStore(options).claim(owner, intent.grant, workId)).toMatchObject({ kind: 'existing', work: { nativeOperationId: original } })
  }
  expect(await store.pending(owner, selection.binding.workIds[0]!)).toEqual([prepared.works[2]!.workId])
  // This adapter is reentered only after the client proves the same original UUID is still quoted.
  expect(await beginNativeVideoWork(store, owner, intent, original, selection.binding)).toMatchObject({ kind: 'ready' })
  expect(await beginNativeVideoWork(store, owner, intent, other, selection.binding)).toMatchObject({
    kind: 'existing', result: { client_operation_id: original },
  })
  const third = await prepareNativeVideoWork(store, creative, owner, intent, 1, prepared.works[2]!.workId)
  expect(await beginNativeVideoWork(store, owner, intent, other, third.binding)).toMatchObject({ kind: 'ready' })
  const nextHuman: VideoGenerationIntent = { ...intent, grant: { ...intent.grant, messageId: 'human-2', sourceSeq: 30 } }
  const independent = await prepareNativeVideoWork(store, creative, owner, nextHuman, 1)
  expect(independent.binding.workIds[0]).not.toBe(prepared.works[0]!.workId)
  expect(independent.existing).toBeUndefined()
})

it('returns occupied native work on quote preparation without allocating new slots after changing call ids or counts', async () => {
  const { store, creative, owner, intent } = await fixture()
  const first = await prepareNativeVideoWork(store, creative, owner, intent, 2)
  await beginNativeVideoWork(store, owner, intent, original, first.binding)
  const retried = await prepareNativeVideoWork(store, creative, owner,
    { ...intent, grant: { ...intent.grant, callId: 'new-call', rootCallSeq: 90 } }, 1)
  expect(retried.binding.workIds).toEqual([first.binding.workIds[0]])
  expect(retried.existing?.work.nativeOperationId).toBe(original)
  expect(retried.batch.works).toHaveLength(2)
  await expect(prepareNativeVideoWork(store, creative, owner, intent, 3)).rejects.toMatchObject({ code: 'VIDEO_WORK_INVALID' })
})

it('releases only the unlinked partial acquisition when a later covered work already belongs to legacy', async () => {
  const { store, creative, owner, intent } = await fixture()
  const prepared = await store.prepare(owner, intent.grant, 3)
  const selection = await prepareNativeVideoWork(store, creative, owner, intent, 2)
  const middle = await store.claim(owner, intent.grant, prepared.works[1]!.workId)
  if (middle.kind !== 'claimed') throw new Error('Expected middle claim')
  await store.attach(middle.claim, { projectId: 'cp_00000000-0000-0000-0000-000000000001' as CreativeProjectId,
    operationId: 'op_legacy' as CreativeOperationId })
  expect(await beginNativeVideoWork(store, owner, intent, original, selection.binding)).toMatchObject({
    kind: 'existing', result: { operation_id: 'op_legacy' },
  })
  expect(await store.pending(owner, prepared.works[0]!.workId)).toEqual([prepared.works[0]!.workId, prepared.works[2]!.workId])
})

it('retains all work across a partial attachment failure and cannot release it into another route', async () => {
  const { store, creative, owner, intent, options } = await fixture()
  const selection = await prepareNativeVideoWork(store, creative, owner, intent, 2)
  const attach = store.attachNative.bind(store)
  vi.spyOn(store, 'attachNative').mockImplementation(async (claim, id) => {
    if (claim.workId === selection.binding.workIds[1]) throw new Error('Synthetic storage interruption before submit')
    return attach(claim, id)
  })
  await expect(beginNativeVideoWork(store, owner, intent, original, selection.binding)).rejects.toThrow('Synthetic storage interruption')
  const restored = new VideoWorkStore(options)
  expect(await restored.pending(owner, selection.binding.workIds[0]!)).toEqual([])
  expect(await restored.claim(owner, intent.grant, selection.binding.workIds[0])).toMatchObject({ kind: 'existing', work: { nativeOperationId: original } })
  expect(await restored.claim(owner, intent.grant, selection.binding.workIds[1])).toMatchObject({ kind: 'existing', work: { state: 'preparing' } })
})

it('admits at most one of concurrent different-UUID batches using the same prepared outputs', async () => {
  const { store, creative, owner, intent, options } = await fixture()
  const selection = await prepareNativeVideoWork(store, creative, owner, intent, 2)
  const results = await Promise.all([beginNativeVideoWork(store, owner, intent, original, selection.binding),
    beginNativeVideoWork(new VideoWorkStore(options), owner, intent, other, selection.binding)])
  expect(results.filter(result => result.kind === 'ready')).toHaveLength(1)
  expect(results.filter(result => result.kind === 'existing')).toHaveLength(1)
  const batch = await store.batchForWork(owner, selection.binding.workIds[0]!)
  expect(new Set(batch.works.map(work => work.nativeOperationId)).size).toBe(1)
  expect(batch.works.every(work => work.state === 'linked')).toBe(true)
})

it('allows disjoint native shots of one frozen plan and returns every original UUID to the legacy parent', async () => {
  const { store, creative, owner, intent, options } = await fixture()
  const part = { planId: 'owned-plan', shotIds: ['shot-1'], allShotIds: ['shot-1', 'shot-2'] }
  const first = await prepareNativeVideoWork(store, creative, owner, intent, 1, undefined, part)
  expect(await beginNativeVideoWork(store, owner, intent, original, first.binding)).toMatchObject({ kind: 'ready' })
  const second = await prepareNativeVideoWork(store, creative, owner, intent, 1, undefined, { ...part, shotIds: ['shot-2'] })
  expect(second.existing).toBeUndefined()
  expect(second.binding.workIds).toEqual(first.binding.workIds)
  expect(await beginNativeVideoWork(store, owner, intent, other, second.binding)).toMatchObject({ kind: 'ready' })
  const retained = await new VideoWorkStore(options).claim(owner, intent.grant, first.binding.workIds[0])
  if (retained.kind !== 'existing') throw new Error('Expected occupied parent')
  expect(existingVideoWorkResult(retained)).toMatchObject({ client_operation_id: original,
    client_operation_ids: [original, other], remaining_works: 0 })
  expect(retained.work.nativePlan).toEqual({ planId: part.planId, allShotIds: part.allShotIds,
    operations: [{ clientOperationId: original, shotIds: ['shot-1'] }, { clientOperationId: other, shotIds: ['shot-2'] }] })
  // Whole-video generation cannot reuse a parent's already occupied partial plan, even with its first UUID.
  expect(await beginNativeVideoWork(store, owner, intent, original, { workIds: first.binding.workIds }))
    .toMatchObject({ kind: 'existing', result: { client_operation_ids: [original, other] } })
})

it('returns the exact overlapping original shot operation after changing UUID or model-tool call identity', async () => {
  const { store, creative, owner, intent } = await fixture()
  const part = { planId: 'owned-plan', shotIds: ['shot-1'], allShotIds: ['shot-1', 'shot-2'] }
  const first = await prepareNativeVideoWork(store, creative, owner, intent, 1, undefined, part)
  await beginNativeVideoWork(store, owner, intent, original, first.binding)
  const second = await prepareNativeVideoWork(store, creative, owner, intent, 1, undefined, { ...part, shotIds: ['shot-2'] })
  await beginNativeVideoWork(store, owner, intent, other, second.binding)
  const retry = { ...intent, grant: { ...intent.grant, callId: 'different-model-call', rootCallSeq: 100 } }
  expect(await beginNativeVideoWork(store, owner, retry, third, second.binding)).toMatchObject({
    kind: 'existing', result: { client_operation_id: other, client_operation_ids: [original, other] },
  })
  expect(await beginNativeVideoWork(store, owner, retry, third, first.binding)).toMatchObject({
    kind: 'existing', result: { client_operation_id: original },
  })
  expect(await beginNativeVideoWork(store, owner, retry, other, second.binding)).toMatchObject({ kind: 'ready' })
})

it('refuses another plan or a changed complete shot list instead of granting new parts', async () => {
  const { store, creative, owner, intent } = await fixture()
  const part = { planId: 'owned-plan', shotIds: ['shot-1'], allShotIds: ['shot-1', 'shot-2'] }
  const first = await prepareNativeVideoWork(store, creative, owner, intent, 1, undefined, part)
  await beginNativeVideoWork(store, owner, intent, original, first.binding)
  for (const changed of [{ ...part, planId: 'another-plan', shotIds: ['shot-2'] },
    { ...part, shotIds: ['shot-3'], allShotIds: [...part.allShotIds, 'shot-3'] },
    { ...part, shotIds: ['shot-2'], allShotIds: ['shot-2', 'shot-1'] }]) {
    const blocked = await prepareNativeVideoWork(store, creative, owner, intent, 1, undefined, changed)
    expect(blocked.existing?.work.nativeOperationId).toBe(original)
    expect(await beginNativeVideoWork(store, owner, intent, other, { workIds: first.binding.workIds, part: changed }))
      .toMatchObject({ kind: 'existing', result: { client_operation_id: original } })
  }
})

it('retains every count-N parent for each planned shot without splitting a native operation', async () => {
  const { store, creative, owner, intent } = await fixture()
  const part = { planId: 'owned-plan', shotIds: ['shot-1'], allShotIds: ['shot-1', 'shot-2'] }
  const first = await prepareNativeVideoWork(store, creative, owner, intent, 2, undefined, part)
  await beginNativeVideoWork(store, owner, intent, original, first.binding)
  const second = await prepareNativeVideoWork(store, creative, owner, intent, 2, undefined, { ...part, shotIds: ['shot-2'] })
  await beginNativeVideoWork(store, owner, intent, other, second.binding)
  for (const workId of first.binding.workIds) {
    const parent = await store.claim(owner, intent.grant, workId)
    if (parent.kind !== 'existing') throw new Error('Expected occupied batch parent')
    expect(existingVideoWorkResult(parent).client_operation_ids).toEqual([original, other])
  }
  expect(await store.pending(owner, first.binding.workIds[0]!)).toEqual([])
})

it('serializes overlapping new parts under the parent lock and retains only one new original operation', async () => {
  const { store, creative, owner, intent, options } = await fixture()
  const part = { planId: 'owned-plan', shotIds: ['shot-1'], allShotIds: ['shot-1', 'shot-2'] }
  const first = await prepareNativeVideoWork(store, creative, owner, intent, 1, undefined, part)
  await beginNativeVideoWork(store, owner, intent, original, first.binding)
  const second = await prepareNativeVideoWork(store, creative, owner, intent, 1, undefined, { ...part, shotIds: ['shot-2'] })
  const results = await Promise.all([beginNativeVideoWork(store, owner, intent, other, second.binding),
    beginNativeVideoWork(new VideoWorkStore(options), owner, intent, third, second.binding)])
  expect(results.filter(result => result.kind === 'ready')).toHaveLength(1)
  expect(results.filter(result => result.kind === 'existing')).toHaveLength(1)
  const parent = (await store.batchForWork(owner, first.binding.workIds[0]!)).works[0]!
  expect(parent.nativePlan?.operations).toHaveLength(2)
  expect(parent.nativePlan?.operations[1]?.shotIds).toEqual(['shot-2'])
})
