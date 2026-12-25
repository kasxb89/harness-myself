/** Native model tools share finished-video identities with compatibility generators. @module */
import { MediaV2Error, type MediaV2Client, type MediaV2Record, type MediaV2Account } from './media-v2-client.ts'
import { parseMediaV2Batch } from './media-v2-protocol.ts'
import type { MediaV2ToolOptions } from './media-v2-tools.ts'
import type { VideoWorkStore } from './video-work-store.ts'
import { CreativeError, type CreativeStore } from './creative-store.ts'
import type { VideoProjectIdentity } from './video-project-types.ts'
import { creativeOwner } from './creative-tools.ts'
import { beginNativeVideoWork, prepareNativeVideoWork } from './native-video-work.ts'
import { existingVideoWorkResult } from './video-work-execution.ts'
import { videoGenerationIntentOf } from './video-generation-intent.ts'
import { prepareChatVideoWorks } from './video-work-execution.ts'

/** Existing Host state; resolution is deferred until a model tool actually runs. */
export interface NativeVideoWorkServices {
  client: MediaV2Client
  store: VideoWorkStore
  creative: CreativeStore
  current(): Promise<VideoProjectIdentity | undefined>
}

function count(record: MediaV2Record): number {
  const value = record.quote?.batch === undefined ? record.quote?.parameters.count ?? 1
    : parseMediaV2Batch(record.quote.batch).requested_output_count
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 50) {
    throw new MediaV2Error('invalid_request', '原报价的完整视频数量无效，尚未提交生成。', 400)
  }
  return value
}

async function identity(services: NativeVideoWorkServices, account: MediaV2Account): Promise<VideoProjectIdentity> {
  const current = await services.current()
  if (current === undefined || `${current.accountId}:${current.sessionFingerprint}` !== account.owner) {
    throw new MediaV2Error('account_changed', '登录状态已变化，请在原账号核对原视频任务。')
  }
  return current
}

async function workAdmission<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation() }
  catch (error) {
    if (!(error instanceof CreativeError)) throw error
    const codes: Readonly<Record<string, string>> = {
      CREATIVE_ACCESS_DENIED: 'plan_access_denied', CREATIVE_ACCOUNT_CHANGED: 'account_changed',
      CREATIVE_VIDEO_SOURCE_UNAVAILABLE: 'human_request_required', VIDEO_WORK_UNAVAILABLE: 'receipt_storage_unavailable',
      VIDEO_WORK_INVALID: 'invalid_request', VIDEO_WORK_LIMIT: 'invalid_request',
    }
    const code = codes[error.code]
    if (code === undefined) throw error
    throw new MediaV2Error(code, error.message, error.status)
  }
}

/**
 * Connect native quote and submission admission to the Host's durable finished-work list.
 * @param resolve - Current shared stores, resolved after Host initialization without creating another store.
 * @returns Model-tool hooks; image/audio operations and accepted original receipts remain unchanged.
 */
export function nativeVideoWorkTools(resolve: () => NativeVideoWorkServices):
Pick<MediaV2ToolOptions, 'prepareVideoWork' | 'admitVideoWork' | 'automaticVideoWork'> {
  return {
    async automaticVideoWork(exec, account, suppliedWorkId) {
      const services = resolve(), owner = creativeOwner(exec, await identity(services, account))
      return await workAdmission(async () => {
        const batch = suppliedWorkId === undefined
          ? await prepareChatVideoWorks(services.store, services.creative, owner, videoGenerationIntentOf(exec))
          : await services.store.batchForWork(owner, suppliedWorkId)
        const work = suppliedWorkId === undefined ? batch.works[0] : batch.works.find(item => item.workId === suppliedWorkId)
        if (work === undefined) throw new CreativeError('VIDEO_WORK_INVALID', 409, '找不到本次视频作品，请保留原作品编号。')
        return { workId: work.workId, ...work.nativeOperationId === undefined ? {} : { originalOperationId: work.nativeOperationId },
          ...work.state === 'prepared' ? {} : { existing: { ...existingVideoWorkResult({ kind: 'existing', work, batch }) } } }
      })
    },
    async prepareVideoWork(exec, account, record, suppliedWorkId, currentModel) {
      return await workAdmission(async () => {
        if (record.state !== 'quoted' || record.task !== undefined) return { record }
        const services = resolve()
        // Plan assets are intermediate materials, not additional finished-video works.
        if (record.origin?.assetId !== undefined && record.video_work === undefined) return { record }
        if (record.video_work === undefined) {
          const model = currentModel
            ?? (await services.client.catalog(account, exec.signal)).models.find(model => model.id === record.request.model)
          if (model === undefined || model.id !== record.request.model || model.model_version !== record.quote?.model_version) {
            throw new MediaV2Error('model_version_changed', '原报价的模型声明已变化，请保留原编号并核对报价。')
          }
          if (model.kind !== 'video') return { record }
        }
        const owner = creativeOwner(exec, await identity(services, account))
        const origin = record.origin
        const part = origin?.shotIds === undefined ? undefined : { planId: origin.planId, shotIds: origin.shotIds,
          allShotIds: (await services.creative.plan(owner, origin.planId)).shots.map(shot => shot.id) }
        const retained = record.video_work?.workIds[0]
        if (retained !== undefined && suppliedWorkId !== undefined && retained !== suppliedWorkId) {
          throw new MediaV2Error('operation_conflict', '原操作的作品编号已冻结，不能改绑。')
        }
        const prepared = await prepareNativeVideoWork(services.store, services.creative, owner,
          videoGenerationIntentOf(exec), count(record), retained ?? suppliedWorkId, part)
        if (record.video_work !== undefined && (record.video_work.workIds.length !== prepared.binding.workIds.length
        || record.video_work.workIds.some((id, index) => id !== prepared.binding.workIds[index]))) {
          throw new MediaV2Error('operation_conflict', '原操作的完整作品范围已冻结，不能改绑。')
        }
        if (prepared.existing !== undefined && prepared.existing.work.nativeOperationId !== record.request.client_operation_id) {
          return { existing: { ...existingVideoWorkResult(prepared.existing) } }
        }
        return { record: await services.client.bindVideoWork(account, record.request.client_operation_id,
          prepared.binding.workIds, prepared.binding.part) }
      })
    },
    async admitVideoWork(exec, account, record, intent) {
      return await workAdmission(async () => {
        if (record.video_work === undefined) return undefined
        const services = resolve()
        const owner = creativeOwner(exec, await identity(services, account))
        if (record.video_work.workIds.length !== count(record)) {
          throw new MediaV2Error('operation_conflict', '原生视频的作品数与原整单报价不一致，尚未提交生成。')
        }
        const first = record.video_work.workIds[0]
        if (first === undefined) throw new MediaV2Error('operation_conflict', '缺少原视频作品编号。')
        const batch = await services.store.batchForWork(owner, first)
        const start = batch.works.findIndex(work => work.workId === first)
        const workIds = batch.works.slice(start, start + count(record)).map(work => work.workId)
        if (workIds.length !== record.video_work.workIds.length
        || workIds.some((id, index) => id !== record.video_work?.workIds[index])) {
          throw new MediaV2Error('operation_conflict', '原视频作品关联与当前聊天不一致，尚未提交生成。')
        }
        const admitted = await beginNativeVideoWork(services.store, owner, intent, record.request.client_operation_id,
          { workIds, ...record.video_work.part === undefined ? {} : { part: record.video_work.part } })
        return admitted.kind === 'existing' ? { ...admitted.result } : undefined
      })
    },
  }
}
