/** Shared finished-work admission for already validated native video operations. @module */
import { CreativeError, type CreativeOwner, type CreativeStore } from './creative-store.ts'
import type { VideoGenerationIntent } from './video-generation-intent.ts'
import { existingVideoWorkResult, prepareChatVideoWorks, settleVideoWorkPreparation } from './video-work-execution.ts'
import type { VideoWorkBatch, VideoWorkClaim, VideoWorkClaimResult, VideoWorkId, VideoWorkStore } from './video-work-store.ts'
import { nativeVideoPartConflict, parseVideoWorkNativePart, type VideoWorkNativePart } from './video-work-store.ts'

/** Local-only coverage of one native operation; never included in vendor parameters or hashes. */
export interface NativeVideoWorkBinding {
  readonly workIds: readonly VideoWorkId[]
  readonly part?: VideoWorkNativePart
}

type Existing = Extract<VideoWorkClaimResult, { kind: 'existing' }>
/** Exact prepared coverage and any occupied original work; preparation never claims or submits it. */
export type NativeVideoWorkPreparation = {
  readonly binding: NativeVideoWorkBinding
  readonly batch: VideoWorkBatch
  readonly existing?: Existing
}
/** Complete native work admission, or the existing operation's recovery coordinates without a new submission. */
export type NativeVideoWorkAdmission = {
  readonly kind: 'ready'
  readonly workIds: readonly VideoWorkId[]
} | {
  readonly kind: 'existing'
  readonly result: ReturnType<typeof existingVideoWorkResult>
}

function source(intent: VideoGenerationIntent | undefined): VideoGenerationIntent {
  if (intent === undefined) throw new CreativeError('CREATIVE_VIDEO_SOURCE_UNAVAILABLE', 409,
    '当前调用没有可核对的用户来源，尚未提交生成；请查询原操作。')
  return intent
}

/**
 * Bind a validated native video's whole output count to concrete prepared finished works.
 * The caller must establish the exact catalog model's kind=video; images and plan assets do not use this adapter.
 * A batch remains one native operation: its N outputs cover N consecutive Host work ids without N submissions.
 * @param store - Existing durable finished-video work registry shared with compatibility generators.
 * @param creative - Original-source legacy operation reader used when preparing this source's work list.
 * @param owner - Captured account, login, chat and workspace owning the exact work list.
 * @param intent - Host-captured real human source; absence refuses preparation.
 * @param count - Exact original quote batch count, or its declared count/default one.
 * @param suppliedWorkId - Existing concrete first work; omission uses this real source's first work.
 * @param part - Optional actual owned-plan target; disjoint shots share one finished parent without unlocking it for legacy.
 * @returns The complete ordered local binding, its prepared list and any already occupied covered work.
 */
export async function prepareNativeVideoWork(
  store: VideoWorkStore, creative: CreativeStore, owner: CreativeOwner,
  intent: VideoGenerationIntent | undefined, count: number, suppliedWorkId?: string, part?: VideoWorkNativePart,
): Promise<NativeVideoWorkPreparation> {
  source(intent)
  if (!Number.isSafeInteger(count) || count < 1) throw new CreativeError('VIDEO_WORK_INVALID', 409,
    '原生视频的完整作品数量无法核对，尚未提交生成。')
  const batch = suppliedWorkId === undefined
    ? await prepareChatVideoWorks(store, creative, owner, intent, count)
    : await store.batchForWork(owner, suppliedWorkId)
  const start = suppliedWorkId === undefined ? 0 : batch.works.findIndex(work => work.workId === suppliedWorkId)
  if (start < 0 || start + count > batch.works.length) throw new CreativeError('VIDEO_WORK_INVALID', 409,
    '原报价数量超过这份已准备作品清单；请核对原清单和实际数量，尚未提交生成。')
  const selected = batch.works.slice(start, start + count)
  const target = part === undefined ? undefined : parseVideoWorkNativePart(part)
  const occupied = selected.map(work => target === undefined ? work.state === 'prepared' ? undefined : work
    : nativeVideoPartConflict(work, target)).find(work => work !== undefined)
  return { binding: { workIds: selected.map(work => work.workId), ...target === undefined ? {} : { part: target } }, batch,
    ...occupied === undefined ? {} : { existing: { kind: 'existing', work: occupied, batch } } }
}

/**
 * Reserve every covered work and attach the same original native UUID before permitting one task POST.
 * Claim acquisition is ordered; conflicts release only this call's still-unlinked preparations, before any POST.
 * Once attachment starts, an error leaves all acquired work protected for original-operation recovery.
 * The caller must validate the original quote and complete all these associations before invoking submit.
 * @param store - Existing shared finished-video registry; no parallel native registry is created.
 * @param owner - Captured account, login, chat and workspace authorized to access every bound work.
 * @param intent - Real human source retained from the original tool execution before asynchronous submission.
 * @param clientOperationId - Original quoted native UUID attached to all covered works without changing it.
 * @param binding - Complete ordered consecutive Host work coverage retained with this original quote.
 * @returns Ready only after every work retains the same UUID, otherwise the conflicting original work's recovery result.
 */
export async function beginNativeVideoWork(
  store: VideoWorkStore, owner: CreativeOwner, intent: VideoGenerationIntent | undefined,
  clientOperationId: string, binding: { readonly workIds: readonly string[]; readonly part?: VideoWorkNativePart },
): Promise<NativeVideoWorkAdmission> {
  const grant = source(intent).grant
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(clientOperationId)
    || binding.workIds.length === 0
    || new Set(binding.workIds).size !== binding.workIds.length) {
    throw new CreativeError('VIDEO_WORK_INVALID', 409, '原生视频的原操作或作品关联无法核对，尚未提交生成。')
  }
  const first = binding.workIds[0]
  if (first === undefined) throw new CreativeError('VIDEO_WORK_INVALID', 409, '原生视频缺少原作品编号。')
  const batch = await store.batchForWork(owner, first)
  const start = batch.works.findIndex(work => work.workId === first)
  if (binding.workIds.some((id, index) => batch.works[start + index]?.workId !== id)) {
    throw new CreativeError('VIDEO_WORK_INVALID', 409, '原生视频的完整作品关联与原清单不一致，尚未提交生成。')
  }
  const claims: VideoWorkClaim[] = []
  const target = binding.part === undefined ? undefined : parseVideoWorkNativePart(binding.part)
  const retainedParts: VideoWorkId[] = []
  let attaching = false
  try {
    for (const workId of binding.workIds) {
      const result = await store.claim(owner, grant, workId)
      if (result.kind === 'existing') {
        // Only the client's still-quoted beforeSubmit fence may use this adapter again.
        // Reentering the same UUID preserves the association; accepted/unknown clients query instead.
        const conflict = target === undefined ? result.work.state === 'linked' && result.work.nativePlan === undefined
          && result.work.nativeOperationId === clientOperationId ? undefined : result.work
          : nativeVideoPartConflict(result.work, target, clientOperationId)
        if (conflict === undefined) {
          if (target !== undefined) retainedParts.push(result.work.workId)
          continue
        }
        for (const claim of claims) await settleVideoWorkPreparation(store, claim)
        claims.length = 0
        return { kind: 'existing', result: existingVideoWorkResult({ ...result, work: conflict,
          batch: await store.batchForWork(owner, workId) }) }
      }
      claims.push(result.claim)
    }
    attaching = true
    for (const claim of claims) await store.attachNative(claim, clientOperationId, target)
    if (target !== undefined) for (const workId of retainedParts) {
      const attached = await store.attachNativePart(owner, workId, clientOperationId, target)
      if (attached.kind === 'existing') return { kind: 'existing', result: existingVideoWorkResult({ kind: 'existing',
        work: attached.work, batch: await store.batchForWork(owner, workId) }) }
    }
    return { kind: 'ready', workIds: batch.works.slice(start, start + binding.workIds.length).map(work => work.workId) }
  } catch (error) {
    if (!attaching) await Promise.allSettled(claims.map(claim => settleVideoWorkPreparation(store, claim)))
    throw error
  }
}
