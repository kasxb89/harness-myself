/** Video composer, camera-script templates and real generated clips. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { queryVideoSubmission, readVideoSubmission, submissionFromAnswer, submissionKey } from './video-submission.ts'
import { appPath, Button, IconPlayOutlineRegular, IconPlusOutlineRegular, IconSettingsOutlineRegular, Menu, Modal, MediaV2Composer, ReplicaWorkbench, type ReplicaDraftRequest, type ReplicaDraftOutcome, productFailureKind, SegmentedTabs, Switch, Tooltip, VideoPlayer, type ProductFailureKind } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable, InjectFace, PropsRenderFactories, PropsRuntime, StandardSourceBinding } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-prompt-assist/client'
import type { Context } from '@deepseek-ai/cordis'
import type { LocalizedText } from '@deepseek-ai/dsh-client-creation-content/client'
import type { createVideoDraftStore, Reference, Slot, VideoDraft, Workflow } from './draft-store.ts'
import type { VideogenKey } from './locales.ts'
import { requestJson } from './transport.ts'
import css from './VideoPage.module.css'

/** Values supplied by this package's slot registration. */
export interface VideogenInjected {
  readonly prepareReplicaDraft: (request: ReplicaDraftRequest) => Promise<ReplicaDraftOutcome>
  readonly t: (key: VideogenKey, values?: Record<string, string>) => string
  readonly openImage: () => void
  readonly openAudio?: () => void
  readonly createPreview: (file: File) => string
  readonly releasePreview: (url: string) => void
  readonly readDraft: () => VideoDraft
  readonly refreshContent: () => void
  readonly hooks: { readonly creationContent: Context['creationContent']; readonly locale: Context['locale']; readonly creationSession: HostObservable<StandardSourceBinding> }
}

interface VideoSpecification {
  readonly size?: string
  readonly resolution?: string
  readonly seconds?: number
  readonly ratio?: string
  readonly quality?: string
  readonly mode?: string
}

/** Parameter menus supplied by the existing media catalog. */
interface VideoModel {
  readonly id: string
  readonly displayName: string
  readonly verified: boolean
  readonly source: string
  readonly params: {
    readonly strictReferences?: boolean
    readonly specifications?: readonly VideoSpecification[]
    readonly qualities?: readonly string[]
    readonly durations: readonly number[]
    readonly defaultDuration?: number
    readonly durationByResolution?: Readonly<Record<string, readonly number[]>>
    readonly resolutions: readonly string[]
    readonly ratios: readonly string[]
    readonly frameRatios?: readonly string[]
    readonly frameSlots: number
    readonly maxReferenceImages: number
    readonly maxReferenceVideos: number
    readonly maxReferenceAudios: number
    readonly audio: boolean
    readonly audioOutput?: 'unknown' | 'supported' | 'unsupported'
    readonly audioToggle: boolean
    readonly modes: readonly string[]
    readonly seed: boolean
  }
}
interface Catalog { readonly video: readonly VideoModel[]; readonly audio?: readonly { readonly id: string }[] }
type CatalogRead =
  | { status: 'loading'; data: Catalog | null }
  | { status: 'failed'; data: Catalog | null; reason: ProductFailureKind }
  | { status: 'ready'; data: Catalog }
const NO_MODELS: readonly VideoModel[] = []
interface SessionInfo {
  readonly signedIn: boolean
  readonly creditsPerYuan: number
  readonly account?: { readonly id?: string | number } | null
}
interface ArtifactLocation { readonly path: string; readonly workspaceId?: string }
interface ArtifactItem extends ArtifactLocation { readonly name: string; readonly kind: string; readonly mtimeMs?: number }

/** Only explicit input-mode names constrain references; vendor quality modes remain opaque. */
function videoInputMode(mode: string | undefined): 'text' | 'image' | 'video' | 'reference' | null {
  const normalized = mode?.toLowerCase().replaceAll('_', '-')
  if (['text-to-video', 't2v', 'text2video'].includes(normalized ?? '')) return 'text'
  if (['image-to-video', 'i2v', 'image2video'].includes(normalized ?? '')) return 'image'
  if (['video-to-video', 'v2v', 'video2video'].includes(normalized ?? '')) return 'video'
  if (['reference-to-video', 'r2v', 'ref2v', 'reference2video'].includes(normalized ?? '')) return 'reference'
  return null
}

/** Admit the artifact fields consumed by clip history from the JSON listing. */
function isArtifactItem(value: unknown): value is ArtifactItem {
  return value !== null && typeof value === 'object'
    && 'path' in value && typeof value.path === 'string'
    && 'name' in value && typeof value.name === 'string'
    && 'kind' in value && typeof value.kind === 'string'
    && (!('mtimeMs' in value) || typeof value.mtimeMs === 'number')
    && (!('workspaceId' in value) || typeof value.workspaceId === 'string')
}

const SLOT_TYPES: Record<Slot, { readonly accept: string; readonly types: readonly string[] }> = {
  image: { accept: 'image/*,.heic,.heif,.avif,.bmp,.tif,.tiff', types: ['image/png', 'image/jpeg', 'image/webp'] },
  video: { accept: 'video/mp4,video/quicktime,.mp4,.mov', types: ['video/mp4', 'video/quicktime'] },
  audio: { accept: 'audio/mpeg,audio/wav,.mp3,.wav', types: ['audio/mpeg', 'audio/wav'] },
}

/** Browser MIME values are optional; the Host still validates actual media signatures. */
function uploadContentType(slot: Slot, file: File): string | null {
  const type = file.type.toLowerCase().split(';')[0]?.trim() ?? ''
  if (slot === 'image') return type || 'application/octet-stream'
  if (SLOT_TYPES[slot].types.includes(type)) return type
  if (slot === 'audio' && ['audio/x-wav', 'audio/wave', 'audio/vnd.wave'].includes(type)) return 'audio/wav'
  if (slot === 'audio' && type === 'audio/mp3') return 'audio/mpeg'
  if (type !== '' && type !== 'application/octet-stream') return null
  const extension = file.name.split('.').at(-1)?.toLowerCase()
  if (slot === 'video') return extension === 'mp4' ? 'video/mp4' : extension === 'mov' ? 'video/quicktime' : null
  return extension === 'mp3' ? 'audio/mpeg' : extension === 'wav' ? 'audio/wav' : null
}

function materialSlot(file: File): Slot {
  const type = file.type.toLowerCase()
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  if (type === '' || type === 'application/octet-stream') {
    const extension = file.name.split('.').at(-1)?.toLowerCase()
    if (extension === 'mp4' || extension === 'mov') return 'video'
    if (extension === 'mp3' || extension === 'wav') return 'audio'
  }
  return 'image'
}
const SLOT_LABELS = { image: 'referenceImages', video: 'referenceVideos', audio: 'referenceAudios' } as const
const WORKFLOW_LABELS = { text: 'workflow.text', image: 'workflow.image', frames: 'workflow.frames', reference: 'workflow.reference' } as const
const WORKFLOW_HINTS = { text: 'workflow.text.hint', image: 'workflow.image.hint', frames: 'workflow.frames.hint', reference: 'workflow.reference.hint' } as const
const FAILURE_KEYS = {
  'signed-out': 'noAuth', 'sign-in': 'noAuth', 'insufficient-credits': 'insufficient', cancelled: 'cancelled', busy: 'serverBusy',
  network: 'networkFailure', timeout: 'requestTimeout', 'invalid-input': 'invalidInput', forbidden: 'permissionDenied',
  service: 'serviceUnavailable', upstream: 'upstreamUnavailable', local: 'localFailure', unknown: 'operationFailed',
} satisfies Record<ProductFailureKind, VideogenKey>
const rawUrl = (file: ArtifactLocation): string => appPath(`/artifacts/api/raw?path=${encodeURIComponent(file.path)}${file.workspaceId === undefined ? '' : `&workspaceId=${encodeURIComponent(file.workspaceId)}`}`)
const fileIdentity = (file: ArtifactLocation): string => JSON.stringify([file.workspaceId ?? null, file.path])

function reconciliationMessage(t: VideogenInjected['t'], completed: boolean, refunded: boolean | undefined): string | null {
  if (refunded === true) return t(completed ? 'refundedDelivered' : 'originalRefunded')
  return completed ? t('done') : null
}

/**
 * Render the video mode with window-retained drafts and capability-owned inputs.
 * @param props - renderer-owned runtime/store seats and package callbacks.
 * @returns the video creation page.
 */
export function VideoPage(props: PropsRuntime<'main'> & PropsRenderFactories & PropsStore<ReturnType<typeof createVideoDraftStore>> & InjectFace<VideogenInjected>): ReactNode {
  const { t, openImage, openAudio, actions, createPreview, releasePreview, readDraft } = props
  const draft = props.useStore(state => state)
  const sessionId = props.useCreationSession(binding => binding.key)
  const [mediaV2, setMediaV2] = useState(false)
  const [replica, setReplica] = useState(false)
  const { prompt, modelId, resolution, quality, size, ratio, mode, seed, audio, firstFrame, lastFrame, slots,
    phase, uploading, failure, uploadFailures, message, result } = draft
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const [accountIdentity, setAccountIdentity] = useState<string | null>(null)
  const [submissionCheck, setSubmissionCheck] = useState<'checking' | 'ready' | 'failed'>('checking')
  const [checkedOwner, setCheckedOwner] = useState<string | null>(null)
  const [submissionRevision, setSubmissionRevision] = useState(0)
  const [queryingOriginal, setQueryingOriginal] = useState(false)
  const [refundedOperation, setRefundedOperation] = useState<string | null>(null)
  const originalQuery = useRef<AbortController | null>(null)
  const setFailure = useCallback((failure: string | null): void => { actions.patch({ failure }) }, [actions])
  const [creditsPerYuan, setCreditsPerYuan] = useState(1000)
  const [balance, setBalance] = useState<number | null>(null)
  const [catalog, setCatalog] = useState<CatalogRead>({ status: 'loading', data: null })
  const [catalogRevision, setCatalogRevision] = useState(0)
  const catalogRequest = useRef<AbortController | null>(null)
  const refreshModels = useCallback(() => {
    catalogRequest.current?.abort()
    setCatalogRevision(revision => revision + 1)
  }, [])
  const models = catalog.data?.video ?? NO_MODELS
  const audioAvailable = (catalog.data?.audio?.length ?? 0) > 0
  const [stateError, setStateError] = useState(false)
  const [history, setHistory] = useState<readonly ArtifactItem[]>([])
  const [historyError, setHistoryError] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [modelMenu, setModelMenu] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const operation = useRef(false)
  const refreshing = useRef(false)
  const sessionSequence = useRef(0)
  useEffect(() => () => { sessionSequence.current += 1; refreshing.current = false }, [])
  const acceptAccount = useCallback((info: Pick<SessionInfo, 'signedIn' | 'account'>): string | null => {
    const id = info.account?.id
    const accountId = info.signedIn && (typeof id === 'string' || typeof id === 'number') && String(id) !== '' ? String(id) : null
    const current = readDraft()
    if (current.referenceAccountId !== accountId) {
      catalogRequest.current?.abort()
      setCatalog({ status: 'loading', data: null })
      setModelMenu(false)
      if (current.uploading !== null) operation.current = false
      actions.setReferenceAccount(accountId)
      const references = [current.firstFrame, current.lastFrame, ...current.slots.image, ...current.slots.video, ...current.slots.audio]
      for (const reference of references) {
        if (reference !== null) releasePreview(reference.url)
      }
    }
    setSignedIn(info.signedIn)
    setAccountIdentity(accountId)
    return accountId
  }, [actions, readDraft, releasePreview])
  const promptField = useRef<HTMLTextAreaElement | null>(null)
  const submitHintId = useId()
  const model = useMemo(() => models.find(entry => entry.id === modelId) ?? models[0] ?? null, [modelId, models])
  const params = model?.params ?? null
  const busy = phase === 'running' || uploading !== null
  const submissionOwner = accountIdentity === null || sessionId === undefined ? null : { accountId: accountIdentity, sessionId }
  const ownerKey = submissionOwner === null ? null : submissionKey(submissionOwner)
  const originalSubmission = ownerKey === null ? null : draft.unsettled[ownerKey] ?? null
  const locked = busy || draft.promptAssisting
  const submissionLocked = locked || originalSubmission !== null || submissionCheck !== 'ready' || checkedOwner !== ownerKey
    || catalog.status !== 'ready'
  const publication = props.useCreationContent(state => state)
  const language = props.useLocale(state => state.active)
  const text = (value: LocalizedText | undefined): string => value === undefined ? '' : language === 'en' ? value.en || value.zh : value.zh
  const content = publication.content?.video
  const contentCategories = [...content?.categories ?? []].filter(item => item.enabled).sort((a, b) => a.sortOrder - b.sortOrder)
  const contentTemplates = [...content?.templates ?? []].filter(item => item.status === 'published'
    && (item.categoryId === null || contentCategories.some(category => category.id === item.categoryId)))
    .sort((a, b) => a.sortOrder - b.sortOrder)
  const contentPresets = [...content?.presets ?? []].filter(item => item.status === 'published').sort((a, b) => a.sortOrder - b.sortOrder)
  const selectedCategory = contentCategories.some(item => item.id === draft.category) ? draft.category : 'all'
  const previewTemplate = contentTemplates.find(item => item.id === preview) ?? null
  const visibleTemplates = contentTemplates.filter(template => selectedCategory === 'all' || template.categoryId === selectedCategory)
  const workflows: Workflow[] = ['text']
  if (params !== null && params.frameSlots > 0) workflows.push('image')
  if (params !== null && params.frameSlots > 1) workflows.push('frames')
  if (params !== null && params.maxReferenceImages + params.maxReferenceVideos + params.maxReferenceAudios > 0) workflows.push('reference')
  const workflow = draft.workflow
  const workflowUnavailable = params !== null && !workflows.includes(workflow)
  const workflowChoices = workflows.includes(workflow) ? workflows : [...workflows, workflow]
  const frameImages = workflow === 'frames' ? [firstFrame, lastFrame]
    : workflow === 'image' && (params?.frameSlots ?? 0) > 0 ? [firstFrame] : []
  const referenceImages = workflow === 'reference' ? slots.image.filter(item => item.imageRole !== 'writing') : []
  const referenceVideos = workflow === 'reference' ? slots.video : []
  const referenceAudios = workflow === 'reference' ? slots.audio : []
  const compatibleMode = (value: string | undefined): boolean => {
    const input = videoInputMode(value)
    if (input === null) return true
    if (input === 'text') return workflow === 'text'
    if (workflow === 'text') return false
    if (input === 'reference') return workflow === 'reference'
    if (workflow === 'image' || workflow === 'frames') return input === 'image'
    if (referenceVideos.length > 0) return input === 'video'
    if (referenceImages.length > 0) return input === 'image'
    if (referenceAudios.length > 0) return false
    return input === 'image' ? (params?.maxReferenceImages ?? 0) > 0 : (params?.maxReferenceVideos ?? 0) > 0
  }
  const specifications = params?.specifications?.filter(item => compatibleMode(item.mode))
  const sameSpecificationSettings = (item: VideoSpecification): boolean => (item.resolution ?? '') === resolution
    && (item.size ?? '') === size && (item.quality ?? '') === quality && (item.ratio ?? '') === ratio
    && (item.seconds ?? 0) === draft.duration
  const matchingSpecifications = specifications?.filter(sameSpecificationSettings)
  const unselectedSettings = resolution === '' && size === '' && quality === '' && ratio === '' && draft.duration === 0
  const selectedSpecification = matchingSpecifications?.find(item => (item.mode ?? '') === mode)
    ?? (matchingSpecifications?.length === 1 ? matchingSpecifications[0] : undefined)
    ?? (unselectedSettings || specifications?.length === 1 ? specifications?.[0] : undefined)
  const selectedResolution = specifications !== undefined ? selectedSpecification?.resolution ?? ''
    : params?.resolutions.includes(resolution) === true ? resolution : params?.resolutions[0] ?? ''
  const durations = params?.durationByResolution === undefined ? params?.durations ?? []
    : Object.hasOwn(params.durationByResolution, selectedResolution) ? params.durationByResolution[selectedResolution] ?? [] : []
  const preferredDuration = params?.defaultDuration
  const duration = specifications !== undefined ? selectedSpecification?.seconds ?? 0
    : durations.includes(draft.duration) ? draft.duration
      : preferredDuration !== undefined && durations.includes(preferredDuration) ? preferredDuration : durations[0] ?? 0
  const hasVisualMedia = frameImages.some(item => item !== null)
    || ((params?.maxReferenceImages ?? 0) > 0 && referenceImages.length > 0)
    || ((params?.maxReferenceVideos ?? 0) > 0 && referenceVideos.length > 0)
  const hasReferences = hasVisualMedia || ((params?.maxReferenceAudios ?? 0) > 0 && referenceAudios.length > 0)
  const frameWorkflow = workflow === 'image' || workflow === 'frames'
  const ratioMenu = frameWorkflow && params?.frameRatios !== undefined
    ? params.ratios.filter(value => params.frameRatios?.includes(value)) : params?.ratios ?? []
  const frameRatiosUnavailable = frameWorkflow && params?.frameRatios !== undefined && ratioMenu.length === 0
  const allowedRatios = ratioMenu.filter(value => value !== 'adaptive' || hasVisualMedia || frameWorkflow && params?.frameRatios !== undefined)
  const selectedRatio = specifications !== undefined ? selectedSpecification?.ratio ?? ''
    : allowedRatios.includes(ratio) ? ratio : allowedRatios[0] ?? ''
  const modes = params?.modes.filter(compatibleMode) ?? []
  const selectedMode = specifications !== undefined ? selectedSpecification?.mode ?? ''
    : modes.includes(mode) ? mode : modes[0] ?? ''
  const selectedQuality = specifications !== undefined ? selectedSpecification?.quality ?? ''
    : params?.qualities?.includes(quality) === true ? quality : params?.qualities?.[0] ?? ''
  const selectedSize = specifications !== undefined ? selectedSpecification?.size ?? '' : ''
  const specificationLabel = (item: VideoSpecification): string => [item.ratio, item.resolution, item.size,
    item.seconds === undefined ? undefined : t('seconds', { n: String(item.seconds) }), item.quality, item.mode]
    .filter(value => value !== undefined && value !== '').join(' · ')
  const ratioLabel = selectedRatio === 'adaptive' ? t('ratioAdaptive') : selectedRatio
  const settingsValues = { ratio: ratioLabel, resolution: selectedResolution, duration: String(duration) }
  const settingsSummaryKey = selectedRatio === '' ? 'settingsSizeSummary' : 'settingsSummary'
  const settingsTriggerKey = selectedRatio === '' ? 'settingsSizeTrigger' : 'settingsTrigger'
  const modelImageLimit = Math.max(params?.maxReferenceImages ?? 0, params?.frameSlots ?? 0)
  const imageLimit = Math.max(9, modelImageLimit)
  const referenceLimit = (slot: Slot): number => slot === 'image' ? imageLimit
    : slot === 'video' ? params?.maxReferenceVideos ?? 0 : params?.maxReferenceAudios ?? 0
  const overReferenceLimit = params !== null && (referenceImages.length > params.maxReferenceImages
    || referenceVideos.length > params.maxReferenceVideos || referenceAudios.length > params.maxReferenceAudios)
  const settingsInvalid = params !== null && (specifications !== undefined ? selectedSpecification === undefined
    || duration === 0 || frameWorkflow && !allowedRatios.includes(selectedRatio)
    : frameRatiosUnavailable || durations.length === 0 || params.ratios.length > 0 && selectedRatio === ''
      || params.modes.length > 0 && modes.length === 0)
  const requestReferenceBytes = [...new Map([...frameImages, ...referenceImages, ...referenceVideos, ...referenceAudios]
    .filter((item): item is Reference => item !== null).map(item => [item.assetId, item])).values()]
    .reduce((total, item) => total + item.bytes, 0)
  const referenceBytesExceeded = requestReferenceBytes > 48 * 1024 * 1024

  useEffect(() => {
    if (params === null || locked || workflowUnavailable) return
    if (specifications !== undefined && selectedSpecification === undefined) return
    const current = readDraft()
    const updates: Partial<VideoDraft> = {}
    if (current.duration !== duration) updates.duration = duration
    if (current.resolution !== selectedResolution) updates.resolution = selectedResolution
    if (current.ratio !== selectedRatio) updates.ratio = selectedRatio
    if (current.mode !== selectedMode) updates.mode = selectedMode
    if (current.quality !== selectedQuality) updates.quality = selectedQuality
    if (current.size !== selectedSize) updates.size = selectedSize
    if (Object.keys(updates).length === 0) return
    const changedSelection = current.duration !== 0 || current.resolution !== '' || current.ratio !== ''
    actions.patch({ ...updates, ...(changedSelection && !settingsInvalid ? { message: t('settingsAdjusted', {
      ratio: selectedRatio === 'adaptive' ? t('ratioAdaptive') : selectedRatio,
      resolution: selectedResolution, duration: String(duration),
    }) } : settingsInvalid ? { message: null } : {}) })
  }, [actions, duration, locked, mode, params, readDraft, selectedMode, selectedQuality, selectedSize,
    selectedRatio, selectedResolution, selectedSpecification, settingsInvalid, specifications, t, workflowUnavailable])

  useEffect(() => {
    if (locked || signedIn !== true || params === null || accountIdentity === null) return
    const current = readDraft()
    if (current.referenceAccountId !== accountIdentity || current.referenceEpoch !== draft.referenceEpoch
      || current.workflow !== draft.workflow || current.modelId !== draft.modelId) return
    const key = JSON.stringify([accountIdentity, current.referenceEpoch, model?.id, workflow])
    if (current.frameWorkflowSelection === key) return
    const first = current.slots.image[0]
    actions.patch({ frameWorkflowSelection: key,
      ...((workflow === 'image' || workflow === 'frames') && params.frameSlots > 0 && current.firstFrame === null && first !== undefined
        ? { firstFrame: { ...first, imageRole: 'generation' },
          slots: { ...current.slots, image: current.slots.image.map(item => item.assetId === first.assetId
            ? { ...item, imageRole: 'generation' } : item) } } : {}),
    })
  }, [accountIdentity, actions, draft.frameWorkflowSelection, draft.modelId, draft.referenceEpoch, draft.workflow,
    firstFrame, locked, model?.id, params, readDraft, signedIn, slots.image, workflow])

  const assistReferences = useMemo(() => {
    if (accountIdentity === null || draft.referenceAccountId !== accountIdentity || signedIn !== true) return []
    return [...new Set([firstFrame, lastFrame, ...slots.image]
      .filter((item): item is Reference => item !== null).map(item => item.assetId))]
  }, [accountIdentity, draft.referenceAccountId, signedIn, firstFrame, lastFrame, slots.image])
  const assistReferenceLimitExceeded = assistReferences.length > 9
  const assistGeneration = useMemo(() => ({
    model: model?.id ?? '', workflow, duration: String(duration), resolution: selectedResolution,
    ratio: selectedRatio, mode: selectedMode, quality: selectedQuality, size: selectedSize,
  }), [model, workflow, duration, selectedResolution, selectedRatio, selectedMode, selectedQuality, selectedSize])

  // A pending catalog must not hold up account refresh or outlive its owner.
  useEffect(() => {
    if (accountIdentity === null || draft.referenceAccountId !== accountIdentity) return
    const controller = new AbortController()
    catalogRequest.current = controller
    setCatalog(previous => ({ status: 'loading', data: previous.data }))
    void requestJson<Catalog>('/credits/api/media/catalog', { signal: controller.signal }).then((answer) => {
      if (controller.signal.aborted) return
      if (!answer.ok || answer.payload === undefined || !Array.isArray(answer.payload.video)) {
        setCatalog(previous => ({ status: 'failed', data: previous.data, reason: productFailureKind(answer.code) }))
        return
      }
      setCatalog({ status: 'ready', data: answer.payload })
    })
    return () => { controller.abort() }
  }, [accountIdentity, catalogRevision, draft.referenceAccountId, draft.referenceEpoch])

  const loadBalance = useCallback(async (): Promise<void> => {
    const answer = await requestJson<{ balance_points: number }>('/credits/api/summary')
    if (answer.sessionInvalid === true) { acceptAccount({ signedIn: false }); setBalance(null); return }
    setBalance(answer.ok ? answer.payload?.balance_points ?? null : null)
  }, [acceptAccount])

  const loadHistory = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(appPath('/artifacts/api/list'), { headers: { accept: 'application/json' } })
      if (!response.ok) { setHistoryError(true); return }
      const answer: unknown = await response.json()
      if (answer === null || typeof answer !== 'object') { setHistoryError(true); return }
      const payload = 'payload' in answer ? answer.payload : undefined
      const nestedItems = payload !== null && typeof payload === 'object' && 'items' in payload ? payload.items : undefined
      const items: unknown = ('items' in answer ? answer.items : undefined) ?? nestedItems
      if (!Array.isArray(items)) { setHistoryError(true); return }
      const entries: readonly unknown[] = items
      if (!entries.every(isArtifactItem)) { setHistoryError(true); return }
      setHistory(entries.filter(item => item.kind === 'video')
        .sort((left, right) => (right.mtimeMs ?? 0) - (left.mtimeMs ?? 0)).slice(0, 12))
      setHistoryError(false)
    } catch (_error) {
      // Retain existing clips when refreshing the artifact query fails.
      setHistoryError(true)
    }
  }, [])

  const refreshState = useCallback(async (): Promise<void> => {
    if (refreshing.current) return
    refreshing.current = true
    const sequence = ++sessionSequence.current
    try {
      const answer = await requestJson<SessionInfo>('/credits/api/session')
      if (sequence !== sessionSequence.current) return
      if (!answer.ok || answer.payload === undefined) { setStateError(true); return }
      setStateError(false)
      acceptAccount(answer.payload)
      setCreditsPerYuan(answer.payload.creditsPerYuan)
      if (answer.payload.signedIn) {
        refreshModels()
        await Promise.all([loadBalance(), loadHistory()])
      } else setBalance(null)
    } finally { refreshing.current = false }
  }, [acceptAccount, loadBalance, refreshModels, loadHistory])

  useEffect(() => {
    void refreshState()
    const revisit = (): void => { void refreshState() }
    const timer = setInterval(revisit, 30_000)
    window.addEventListener('focus', revisit)
    return () => { clearInterval(timer); window.removeEventListener('focus', revisit) }
  }, [refreshState])

  useEffect(() => {
    if (phase !== 'running') return undefined
    const update = (): void => { setElapsed(Math.floor((Date.now() - draft.startedAt) / 1000)) }
    update()
    const timer = setInterval(update, 1000)
    return () => { clearInterval(timer) }
  }, [phase, draft.startedAt])

  const isReferenceCurrent = useCallback((context: VideoDraft): boolean => {
    const current = readDraft()
    return current.referenceAccountId === context.referenceAccountId && current.referenceEpoch === context.referenceEpoch
  }, [readDraft])

  const releaseUnusedPreview = useCallback((url: string): void => {
    const current = readDraft()
    const references = [current.firstFrame, current.lastFrame, ...current.slots.image, ...current.slots.video, ...current.slots.audio]
    if (!references.some(reference => reference?.url === url)) releasePreview(url)
  }, [readDraft, releasePreview])

  const upload = useCallback(async (
    slot: Slot, file: File, context: VideoDraft, replacing: 'first' | 'last' | null = null,
  ): Promise<Reference | null> => {
    const reject = (reason: string): null => {
      if (isReferenceCurrent(context)) actions.patch({ uploadFailures: [...readDraft().uploadFailures, { name: file.name, reason }] })
      return null
    }
    const contentType = uploadContentType(slot, file)
    if (contentType === null) return reject(t('unsupportedUploadType'))
    if (slot === 'image' && file.size === 0) return reject(t('emptyImage'))
    if (file.size === 0 || file.size > (slot === 'audio' ? 15 : 32) * 1024 * 1024) {
      return reject(t(slot === 'audio' ? 'audioUploadSize' : 'uploadSize'))
    }
    const retainedImages = (): Reference[] => {
      const current = readDraft()
      return [...new Map([replacing === 'first' ? null : current.firstFrame,
        replacing === 'last' ? null : current.lastFrame, ...current.slots.image]
        .filter((item): item is Reference => item !== null).map(item => [item.assetId, item])).values()]
    }
    if (slot === 'image') {
      const images = retainedImages()
      if (images.length >= imageLimit) return reject(t('materialCountLimit', { n: String(imageLimit) }))
      const retainedBytes = images.reduce((sum, item) => sum + item.bytes, 0)
      if (retainedBytes >= 12 * 1024 * 1024) return reject(t('materialTotalFull', { size: (retainedBytes / 1024 / 1024).toFixed(2) }))
    }
    let response: Response
    try {
      response = await fetch(appPath('/credits/api/assets'), {
        method: 'POST', headers: {
          'content-type': contentType, 'x-file-name': encodeURIComponent(file.name),
          'x-idempotency-key': `dsh-asset-${globalThis.crypto.randomUUID()}`, accept: 'application/json',
        }, body: file,
      })
    } catch (error) {
      return reject(t(FAILURE_KEYS[productFailureKind(error instanceof TypeError ? 'TRANSPORT'
        : error instanceof DOMException && error.name === 'TimeoutError' ? 'TIMEOUT' : undefined)]))
    }
    try {
      if (!isReferenceCurrent(context)) return null
      if (!response.ok) return reject(t(FAILURE_KEYS[productFailureKind(`HTTP_${String(response.status)}`)]))
      const answer = await response.json() as {
        ok: boolean
        code?: string
        message?: string
        sessionInvalid?: boolean
        asset?: {
          assetId?: string
          contentType?: string
          sizeBytes?: number
          previewUrl?: string
          converted?: boolean
          firstFrameOnly?: boolean
        } | null
      }
      if (!isReferenceCurrent(context)) return null
      if (answer.sessionInvalid === true) { acceptAccount({ signedIn: false }); actions.patch({ failure: t('noAuth') }); return null }
      const asset = answer.asset
      const assetId = asset?.assetId
      if (!answer.ok || asset === null || asset === undefined || typeof assetId !== 'string' || assetId === '') {
        if (slot !== 'image') return reject(answer.code === 'MEDIA_ASSET_REQUEST_INVALID'
          ? t('unsupportedUploadType') : t(FAILURE_KEYS[productFailureKind(answer.code)]))
        switch (answer.code) {
          case 'IMAGE_EMPTY': return reject(t('emptyImage'))
          case 'IMAGE_INPUT_TOO_LARGE': return reject(t('uploadSize'))
          case 'IMAGE_FORMAT_UNSUPPORTED': return reject(t('unsupportedUploadType'))
          case 'IMAGE_DECODE_FAILED': return reject(t('invalidImage'))
          case 'IMAGE_PIXEL_LIMIT': return reject(t('imageDimensionsLimit'))
          case 'IMAGE_OUTPUT_TOO_LARGE': return reject(t('normalizedSizeLimit'))
          case 'IMAGE_DECODER_UNAVAILABLE': return reject(t('decoderUnavailable'))
          case 'IMAGE_STORAGE_FAILED': return reject(t('imageStorageFailed'))
          case 'IMAGE_CONVERSION_FAILED': return reject(t('conversionFailed'))
          default: return reject(t(FAILURE_KEYS[productFailureKind(answer.code)]))
        }
      }
      if (slot === 'image') {
        const expectedPreview = `/credits/api/assets/preview?asset_id=${encodeURIComponent(assetId)}`
        const legacy = asset.previewUrl === undefined && asset.contentType === undefined && asset.sizeBytes === undefined
          && SLOT_TYPES.image.types.includes(file.type) && file.size <= 6 * 1024 * 1024
        const bytes = legacy ? file.size : asset.sizeBytes
        if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0
          || !legacy && (asset.previewUrl !== expectedPreview || !['image/png', 'image/jpeg'].includes(asset.contentType ?? ''))) {
          return reject(t('invalidUploadResponse'))
        }
        if (bytes > 6 * 1024 * 1024) return reject(t('normalizedSizeLimit'))
        const images = retainedImages()
        if (images.length >= imageLimit) return reject(t('materialCountLimit', { n: String(imageLimit) }))
        const retainedBytes = images.reduce((sum, item) => sum + item.bytes, 0)
        if (retainedBytes + bytes > 12 * 1024 * 1024) return reject(t('materialTotalExceeded', {
          retained: (retainedBytes / 1024 / 1024).toFixed(2), added: (bytes / 1024 / 1024).toFixed(2),
        }))
        return { assetId, name: file.name, url: legacy ? createPreview(file) : expectedPreview, bytes,
          converted: asset.converted === true, firstFrameOnly: asset.firstFrameOnly === true }
      }
      return { assetId, name: file.name, url: createPreview(file), bytes: file.size }
    } catch (_error) {
      return reject(t('operationFailed'))
    }
  }, [acceptAccount, actions, createPreview, imageLimit, isReferenceCurrent, readDraft, t])

  const pick = useCallback(async (targetSlot: Slot | null, files: FileList | null): Promise<void> => {
    if (busy || readDraft().promptAssisting || operation.current || files === null || files.length === 0) return
    const context = readDraft()
    if (signedIn !== true || accountIdentity === null || context.referenceAccountId !== accountIdentity) return
    operation.current = true
    actions.patch({ failure: null, uploadFailures: [], uploading: targetSlot ?? 'materials' })
    try {
      for (const file of Array.from(files)) {
        if (!isReferenceCurrent(context)) return
        const slot = targetSlot ?? materialSlot(file)
        const limit = slot === 'image' ? imageLimit
          : slot === 'video' ? params?.maxReferenceVideos ?? 0 : params?.maxReferenceAudios ?? 0
        if (limit === 0) {
          actions.patch({ uploadFailures: [...readDraft().uploadFailures, { name: file.name, reason: t('unsupportedModelMaterial') }] })
          continue
        }
        if (readDraft().slots[slot].length >= limit) {
          actions.patch({ uploadFailures: [...readDraft().uploadFailures, { name: file.name, reason: slot === 'image' ? t('materialCountLimit', { n: String(limit) }) : t('referenceFull') }] })
          continue
        }
        const reference = await upload(slot, file, readDraft())
        if (reference === null) continue
        if (!isReferenceCurrent(context)) { releasePreview(reference.url); return }
        const current = readDraft()
        const bindsReference = slot === 'image' && (params?.maxReferenceImages ?? 0) > 0
          && (current.workflow === 'text' || current.workflow === 'reference')
        const bindsFrame = slot === 'image' && (params?.frameSlots ?? 0) > 0 && current.firstFrame === null
          && (current.workflow === 'text' || current.workflow === 'image' || current.workflow === 'frames')
        const retained = slot === 'image' ? { ...reference, imageRole: bindsReference || bindsFrame ? 'generation' as const : 'writing' as const } : reference
        actions.addReferences(slot, [retained], limit)
        if (slot === 'image') {
          if (current.workflow === 'text' && bindsReference) actions.patch({ workflow: 'reference' })
          else if (bindsFrame) actions.patch({ firstFrame: retained,
            ...(current.workflow === 'text' ? { workflow: 'image' as const } : {}) })
        } else actions.patch({ workflow: 'reference' })
      }
    } finally { if (isReferenceCurrent(context)) { operation.current = false; actions.patch({ uploading: null }) } }
  }, [accountIdentity, busy, imageLimit, isReferenceCurrent, params, readDraft, releasePreview, signedIn, t, upload, actions])

  const selectFrame = (which: 'first' | 'last', reference: Reference | null): void => {
    const current = readDraft()
    if (locked || signedIn !== true || accountIdentity === null || current.referenceAccountId !== accountIdentity
      || current.referenceEpoch !== draft.referenceEpoch) return
    const previous = which === 'first' ? current.firstFrame : current.lastFrame
    const selected = reference === null ? null : { ...reference, imageRole: 'generation' as const }
    actions.patch({ ...(which === 'first' ? { firstFrame: selected } : { lastFrame: selected }),
      ...(reference === null ? {} : { slots: { ...current.slots, image: current.slots.image.map(item => item.assetId === reference.assetId
        ? { ...item, imageRole: 'generation' as const } : item) } }),
      ...(reference === null ? {} : { workflow: which === 'last' || workflow === 'frames' ? 'frames' as const : 'image' as const }), failure: null })
    if (previous !== null) releaseUnusedPreview(previous.url)
  }

  useEffect(() => {
    if (accountIdentity === null || sessionId === undefined) return undefined
    const owner = { accountId: accountIdentity, sessionId }
    const epoch = readDraft().referenceEpoch
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let readSequence = 0
    const current = (): boolean => !abort.signal.aborted && readDraft().referenceEpoch === epoch
      && readDraft().referenceAccountId === owner.accountId
    const check = async (): Promise<void> => {
      const sequence = ++readSequence
      const retained = readDraft().unsettled[submissionKey(owner)] ?? null
      const result = await readVideoSubmission(owner, retained, abort.signal)
      if (!current() || sequence !== readSequence) return
      // An earlier listing must not erase a newly submitted or newly queried task.
      if ((readDraft().unsettled[submissionKey(owner)] ?? null) !== retained) { void check(); return }
      if (!result.ok) { setSubmissionCheck('failed'); return }
      setCheckedOwner(submissionKey(owner))
      setSubmissionCheck('ready')
      if (result.submission !== null) {
        actions.retainSubmission(result.submission)
        if (result.refunded === true) setRefundedOperation(submissionKey(owner) + ':' + String(result.submission.operationId))
        if (result.refunded !== true && result.submission.state === 'pending' && !document.hidden) {
          timer = setTimeout(() => { timer = undefined; if (!document.hidden) void check() }, 2000)
        }
      } else {
        actions.clearSubmission(owner.accountId, owner.sessionId)
        if (retained !== null) {
          actions.patch({ failure: result.completed || result.refunded === true ? null : t('originalFailed'),
            message: reconciliationMessage(t, result.completed, result.refunded) })
          void loadHistory(); void loadBalance()
        }
      }
    }
    setSubmissionCheck('checking')
    void check()
    const revisit = (): void => {
      if (document.hidden) { if (timer !== undefined) clearTimeout(timer); timer = undefined }
      else if (timer === undefined) void check()
    }
    document.addEventListener('visibilitychange', revisit)
    return () => {
      abort.abort(); originalQuery.current?.abort(); originalQuery.current = null
      setQueryingOriginal(false)
      if (timer !== undefined) clearTimeout(timer)
      document.removeEventListener('visibilitychange', revisit)
    }
  }, [accountIdentity, sessionId, submissionRevision, actions, loadHistory, loadBalance, readDraft, t])

  const queryOriginal = async (): Promise<void> => {
    if (originalSubmission === null || originalQuery.current !== null) return
    const epoch = readDraft().referenceEpoch
    const abort = new AbortController()
    originalQuery.current = abort
    setQueryingOriginal(true); setFailure(null)
    const answer = await queryVideoSubmission(originalSubmission, abort.signal)
    if (!abort.signal.aborted && epoch === readDraft().referenceEpoch) {
      if (!answer.ok) setFailure(t('originalQueryFailed'))
      else {
        if (answer.submission !== null) {
          actions.retainSubmission(answer.submission)
          if (answer.refunded === true) setRefundedOperation(submissionKey(answer.submission) + ':' + String(answer.submission.operationId))
        }
        else {
          actions.clearSubmission(originalSubmission.accountId, originalSubmission.sessionId)
          actions.patch({ message: reconciliationMessage(t, answer.completed, answer.refunded),
            failure: answer.completed || answer.refunded === true ? null : t('originalFailed') })
          void loadHistory(); void loadBalance()
        }
        setSubmissionRevision(value => value + 1)
      }
    }
    if (originalQuery.current === abort) { originalQuery.current = null; setQueryingOriginal(false) }
  }

  const generate = useCallback(async (): Promise<void> => {
    if (submissionLocked || readDraft().promptAssisting || operation.current || signedIn !== true) return
    const context = readDraft()
    if (accountIdentity === null || context.referenceAccountId !== accountIdentity) return
    actions.patch({ failure: null, message: null })
    if (sessionId === undefined) { actions.patch({ failure: t('sessionRequired') }); return }
    if (prompt.trim() === '') { actions.patch({ failure: t('promptRequired') }); promptField.current?.focus(); return }
    if (model === null || params === null) { actions.patch({ failure: t('noModel') }); return }
    if (params.seed && seed.trim() !== '' && !Number.isSafeInteger(Number(seed))) {
      actions.patch({ failure: t('seedInvalid') }); return
    }
    if ((workflow === 'image' && (params.frameSlots > 0 ? firstFrame === null : slots.image.length === 0))
      || (workflow === 'frames' && (firstFrame === null || lastFrame === null))
      || (workflow === 'reference' && !hasReferences)) {
      actions.patch({ failure: t('mediaRequired') }); return
    }
    if (workflowUnavailable || settingsInvalid || overReferenceLimit || referenceBytesExceeded) return
    operation.current = true
    setModelMenu(false)
    actions.patch({ phase: 'running', startedAt: Date.now() })
    const frames = workflow === 'frames' ? [firstFrame, lastFrame] : workflow === 'image' && params.frameSlots > 0 ? [firstFrame] : []
    try {
      if (frames.some(reference => reference !== null) || hasReferences) {
        const sequence = ++sessionSequence.current
        const session = await requestJson<SessionInfo>('/credits/api/session')
        if (sequence !== sessionSequence.current) return
        if (!session.ok || session.payload === undefined) { actions.patch({ failure: t('stateFailed') }); return }
        if (acceptAccount(session.payload) !== context.referenceAccountId || !isReferenceCurrent(context)) {
          actions.patch({ failure: t('referenceAccountChanged') })
          return
        }
      }
      const owner = { accountId: accountIdentity, sessionId }
      actions.retainSubmission({ ...owner, state: 'pending', canQuery: false })
      setSubmissionRevision(value => value + 1)
      const answer = await requestJson<ArtifactLocation>('/credits/api/video/tasks?source=newapi-generate', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          session_id: sessionId, account_id: accountIdentity,
          prompt: prompt.trim(), model: model.id, durationSeconds: duration,
          ...(selectedResolution === '' ? {} : { resolution: selectedResolution }),
          ...(selectedRatio === '' ? {} : { ratio: selectedRatio }),
          ...(selectedMode === '' ? {} : { mode: selectedMode }),
          ...(selectedQuality === '' ? {} : { quality: selectedQuality }),
          ...(selectedSize === '' ? {} : { size: selectedSize }),
          ...(params.seed && seed.trim() !== '' && Number.isSafeInteger(Number(seed)) ? { seed: Number(seed) } : {}),
          ...(params.audioToggle ? { audio } : {}),
          frameImages: frames.filter((item): item is Reference => item !== null).map(item => item.assetId),
          referenceImages: referenceImages.map(item => item.assetId),
          referenceVideos: referenceVideos.map(item => item.assetId),
          referenceAudios: referenceAudios.map(item => item.assetId),
        }),
      })
      if (!isReferenceCurrent(context)) return
      if (answer.sessionInvalid === true) {
        acceptAccount({ signedIn: false }); actions.patch({ failure: t('noAuth') }); return
      }
      const unsettled = submissionFromAnswer(answer, owner)
      if (unsettled !== null) {
        actions.retainSubmission(unsettled)
        if (answer.code === 'MEDIA_PLATFORM_REFUNDED') setRefundedOperation(submissionKey(unsettled) + ':' + String(unsettled.operationId))
        actions.patch({ failure: unsettled.state === 'unknown' || productFailureKind(answer.code) === 'cancelled'
          ? t('outcomeUnknown') : null })
        setSubmissionRevision(value => value + 1)
        return
      }
      actions.clearSubmission(owner.accountId, owner.sessionId)
      if (!answer.ok || typeof answer.payload?.path !== 'string' || answer.payload.path === '') {
        const kind = productFailureKind(answer.code)
        if (answer.code === 'MEDIA_PLATFORM_REFUNDED') actions.patch({ failure: t('originalRefunded') })
        else if (kind === 'insufficient-credits') actions.patch({ failure: t('insufficient') })
        else if (kind === 'sign-in' || kind === 'signed-out') actions.patch({ failure: t('noAuth') })
        else if (kind === 'cancelled') actions.patch({ failure: t('cancelled') })
        else if (answer.ok) actions.patch({ failure: t('outcomeUnknown') })
        else actions.patch({ failure: t(FAILURE_KEYS[kind]) })
        return
      }
      actions.patch({ result: { path: answer.payload.path, ...answer.payload.workspaceId === undefined ? {} : { workspaceId: answer.payload.workspaceId } }, message: t(answer.code === 'MEDIA_PLATFORM_REFUNDED' ? 'refundedDelivered' : 'done') })
      await Promise.all([loadBalance(), loadHistory()])
    } finally { operation.current = false; actions.patch({ phase: 'idle' }) }
  }, [acceptAccount, accountIdentity, submissionLocked, signedIn, actions, prompt, model, params, workflow, firstFrame, lastFrame, slots,
    hasReferences, isReferenceCurrent, readDraft, sessionId,
    duration, workflowUnavailable, settingsInvalid, overReferenceLimit, referenceBytesExceeded,
    referenceImages, referenceVideos, referenceAudios,
    selectedResolution, selectedRatio, selectedMode, selectedQuality, selectedSize, seed, audio, t, loadBalance, loadHistory])

  const frameField = (which: 'first' | 'last'): ReactNode => {
    const reference = which === 'first' ? firstFrame : lastFrame
    const label = t(which === 'first' ? 'firstFrame' : 'lastFrame')
    const options = [...new Map([firstFrame, lastFrame, ...slots.image]
      .filter((item): item is Reference => item !== null).map(item => [item.assetId, item])).values()]
    return <label className={css.frameControl} data-frame={which} data-selected={reference !== null}>
      <span>{label}</span>
      <select className={css.frameChoice} aria-label={label} value={reference?.assetId ?? ''} disabled={locked || options.length === 0}
        onChange={(event) => {
          const selected = options.find(item => item.assetId === event.target.value)
          selectFrame(which, selected ?? null)
        }}>
        <option value="">{t('frameNotSelected')}</option>
        {options.map(item => <option key={item.assetId} value={item.assetId}>{item.name}</option>)}
      </select>
    </label>
  }

  const referenceField = (slot: Slot): ReactNode => {
    const limit = referenceLimit(slot)
    const items = slot === 'image' ? [...new Map([firstFrame, lastFrame, ...slots.image]
      .filter((item): item is Reference => item !== null).map(item => [item.assetId, item])).values()] : slots[slot]
    if (items.length === 0) return null
    return <div className={css.field} key={slot}>
      <span className={css.label}>{t(SLOT_LABELS[slot])}<span className={css.count}>{items.length}/{limit}</span></span>
      <ul className={slot === 'image' ? css.imageFiles : css.files} aria-label={t('materialList', { kind: t(SLOT_LABELS[slot]) })}>
        {items.map((item) => {
          const isFirst = firstFrame?.assetId === item.assetId
          const isLast = lastFrame?.assetId === item.assetId
          const activeFirst = isFirst && (workflow === 'image' || workflow === 'frames') && (params?.frameSlots ?? 0) > 0
          const activeLast = isLast && workflow === 'frames' && (params?.frameSlots ?? 0) > 1
          return <li key={item.assetId} className={slot === 'image' ? css.imageCard : css.fileRow}>
            {slot === 'image' ? <div className={css.imagePreview}>
              <img className={css.fileThumb} src={item.url.startsWith('/') ? appPath(item.url) : item.url} alt={item.name} />
              {(activeFirst || activeLast) && <span className={css.frameBadges}>
                {activeFirst && <span>{t('firstFrame')}</span>}{activeLast && <span>{t('lastFrame')}</span>}
              </span>}
            </div> : <IconPlayOutlineRegular />}
            <span className={css.fileName} title={item.name}>{item.name}</span>
            {slot === 'image' && (item.firstFrameOnly === true || item.converted === true)
              && <span className={css.conversion} title={t(item.firstFrameOnly === true ? 'firstFrameOnly' : 'imageConverted')}>
                {t(item.firstFrameOnly === true ? 'firstFrameOnly' : 'imageConverted')}</span>}
            <div className={css.fileActions}>
              <button type="button" disabled={locked} className={css.link} aria-label={t('removeNamed', { name: item.name })} onClick={() => {
                actions.removeReference(slot, item.assetId)
                if (slot === 'image') actions.patch({ ...(isFirst ? { firstFrame: null } : {}), ...(isLast ? { lastFrame: null } : {}) })
                releaseUnusedPreview(item.url)
              }}>{t('remove')}</button>
            </div>
            {slot === 'audio' && <audio className={css.audioPreview} controls preload="metadata" src={item.url.startsWith('/') ? appPath(item.url) : item.url}
              aria-label={t('audioPreview', { name: item.name })} />}
            {slot === 'video' && <VideoPlayer className={css.videoReferencePreview} controls preload="metadata" src={item.url.startsWith('/') ? appPath(item.url) : item.url}
              aria-label={t('videoPreview', { name: item.name })} />}
          </li>
        })}
      </ul>
      {params !== null && limit === 0 && <p className={css.hint}>{t('unsupportedReferencesRetained')}</p>}
    </div>
  }

  const modelHints = { loading: 'modelsLoading', failed: 'modelsRetryRequired', ready: 'noModel' } as const
  const submitHint = signedIn !== true ? t('signedOut') : draft.promptAssisting ? t('submitWriting')
    : uploading !== null ? t('submitUploading') : phase === 'running' ? t('runningShort')
      : sessionId === undefined ? t('sessionRequired') : accountIdentity === null ? t('stateFailed')
        : originalSubmission !== null ? t('originalLocked') : submissionCheck === 'failed' ? t('originalCheckRequired')
          : submissionCheck !== 'ready' || checkedOwner !== ownerKey ? t('originalChecking')
            : catalog.status !== 'ready' || model === null || params === null ? t(modelHints[catalog.status])
              : prompt.trim() === '' ? t('promptRequired') : workflowUnavailable ? t('workflowUnavailable')
                : frameRatiosUnavailable ? t('frameRatiosUnavailable') : settingsInvalid ? t('settingsUnavailable')
                  : overReferenceLimit ? t('referenceOverLimit') : referenceBytesExceeded ? t('referenceBytesExceeded')
                    : (workflow === 'image' || workflow === 'frames') && params.frameSlots > 0 && firstFrame === null ? t('firstFrameRequired')
                      : workflow === 'frames' && lastFrame === null ? t('lastFrameRequired')
                        : workflow !== 'text' && !hasReferences ? t('mediaRequired') : null
  const generationMaterialSummary = workflowUnavailable ? t('workflowUnavailable') : workflow === 'text' ? t('generationTextOnly')
    : workflow === 'image' && (params?.frameSlots ?? 0) > 0 || workflow === 'frames'
      ? t('generationFrames', { n: String(frameImages.filter(item => item !== null).length) })
      : t('generationReferences', { images: String(referenceImages.length), videos: String(referenceVideos.length), audios: String(referenceAudios.length) })

  const applyTemplate = (id: string): void => {
    if (locked) return
    const template = contentTemplates.find(item => item.id === id)
    if (template === undefined) return
    const script = text(template.prompt)
    actions.patch({ prompt: prompt.trim() === '' ? script : `${prompt}\n\n${script}`, failure: null })
    setPreview(null)
    promptField.current?.focus()
  }

  const exitReplica = useCallback(() => { setReplica(false) }, [])
  const exitNativeMedia = useCallback(() => { setMediaV2(false) }, [])
  const switchMode = useCallback((next: string) => { if (next === 'image') openImage(); else if (next === 'audio') openAudio?.() }, [openAudio, openImage])
  const chooseModel = useCallback((id: string) => { actions.patch({ modelId: id, message: null }); setModelMenu(false) }, [actions])
  const closeModelMenu = useCallback(() => { setModelMenu(false) }, [])
  const toggleAudio = useCallback((value: boolean) => { actions.patch({ audio: value }) }, [actions])
  const onQueryOriginal = useCallback(() => { void queryOriginal() }, [queryOriginal])
  const refreshHistory = useCallback(() => { void loadHistory() }, [loadHistory])
  const closePreview = useCallback(() => { setPreview(null) }, [])
  const usePreview = useCallback(() => { if (preview !== null) applyTemplate(preview) }, [applyTemplate, preview])
  if (replica) return <div className={css.page}><ReplicaWorkbench kind="video" language={language === 'en' ? 'en' : 'zh'} accountKey={accountIdentity}
    onExit={exitReplica} onPrepareDraft={props.prepareReplicaDraft} /></div>

  if (mediaV2) return <div className={css.page}>
    <MediaV2Composer kind="video" accountKey={accountIdentity} language={language === 'en' ? 'en' : 'zh'} onExit={exitNativeMedia} />
  </div>

  return <div className={css.page} id="videogen" role="tabpanel" aria-labelledby="gen-mode-video">
    <header className={css.header}>
      <h1 className={css.title}>{t('title')}</h1>
      <button type="button" className={css.textAction} onClick={() => { setMediaV2(true) }}>{t('modelsAndProcessing')}</button>
      <button type="button" className={css.textAction} onClick={() => { setReplica(true) }}>{t('replica')}</button>
      <SegmentedTabs className={css.modeTabs} items={[
        { value: 'image', label: t('tab.image'), id: 'gen-mode-image', panelId: 'imagegen' },
        { value: 'video', label: t('tab.video'), id: 'gen-mode-video', panelId: 'videogen' },
        ...audioAvailable && openAudio !== undefined ? [{ value: 'audio', label: t('tab.audio'), id: 'gen-mode-audio', panelId: 'audiogen' }] : [],
      ]} value="video" onChange={switchMode} label={t('mode.label')} />
      {balance !== null && <span className={css.balance}>{t('balance', { points: balance.toLocaleString(), yuan: (balance / creditsPerYuan).toFixed(2) })}</span>}
    </header>

    <section className={css.composer} aria-label={t('composer')} aria-busy={busy}>
      <fieldset className={css.composerFields} disabled={signedIn !== true}>
        <div className={css.workflowBar}>{workflowChoices.map(entry => <button key={entry} type="button" disabled={locked} aria-pressed={workflow === entry}
          className={workflow === entry ? `${css.workflow} ${css.workflowActive}` : css.workflow}
          onClick={() => { actions.patch({ workflow: entry, failure: null, message: null,
            ...(entry === 'reference' && (params?.maxReferenceImages ?? 0) > 0 ? { slots: { ...slots,
              image: slots.image.map(item => ({ ...item, imageRole: 'generation' as const })) } } : {}),
          }) }}>{t(WORKFLOW_LABELS[entry])}</button>)}</div>
        <div className={css.composerHero}>
          <div className={css.materialToolbar}>
            <label className={css.addMedia}><IconPlusOutlineRegular size={16} /><span>{t('addMedia')}</span>
              <input type="file" aria-label={t('addMedia')} aria-describedby="videogen-material-capabilities" accept={[SLOT_TYPES.image.accept,
                ...params !== null && params.maxReferenceVideos > 0 ? [SLOT_TYPES.video.accept] : [],
                ...params !== null && params.maxReferenceAudios > 0 ? [SLOT_TYPES.audio.accept] : []].join(',')}
              multiple disabled={locked}
              onChange={(event) => { void pick(null, event.target.files); event.target.value = '' }} />
            </label>
            <p className={css.generationScope}>{generationMaterialSummary}</p>
          </div>
          <ul id="videogen-material-capabilities" className={css.materialCapabilities} aria-label={t('supportedMaterials')}>
            <li>{t(modelImageLimit > 0 ? 'imageReferenceSupport' : 'writingImageSupport', { n: String(modelImageLimit > 0 ? modelImageLimit : imageLimit) })}</li>
            {params !== null && params.maxReferenceVideos > 0 && <li>{t('videoReferenceSupport', { n: String(params.maxReferenceVideos) })}</li>}
            {params !== null && params.maxReferenceAudios > 0 && <li>{t('audioReferenceSupport', { n: String(params.maxReferenceAudios) })}</li>}
          </ul>
          <div className={css.materials}>
            {referenceField('image')}
            {workflow !== 'text' && params !== null && params.frameSlots > 0 && (workflow === 'image' || workflow === 'frames')
              && <div className={css.frameControls}>{frameField('first')}{workflow === 'frames' && frameField('last')}</div>}
            <div className={css.materialNotes}>
              <details className={css.materialHelp}><summary>{t('materialRequirements')}</summary><p className={css.hint}>{t('materialHelp', { n: String(imageLimit) })}</p>
                <p className={css.hint}>{t(WORKFLOW_HINTS[workflow])}</p>
                {(firstFrame !== null || lastFrame !== null || hasReferences) && <p className={css.hint}>{t('inactiveMediaHint')}</p>}</details>
            </div>
            {(slots.video.length > 0 || slots.audio.length > 0) && <div className={css.mediaGrid}>{referenceField('video')}{referenceField('audio')}</div>}
          </div>
        </div>
        <label className={css.promptField}>
          <textarea ref={promptField} className={css.textarea} rows={3} value={prompt} aria-label={t('prompt')}
            placeholder={text(content?.promptPlaceholder) || t('promptPlaceholder')} onChange={(event) => { actions.patch({ prompt: event.target.value }) }} />
          <span className={css.count} aria-hidden="true">{prompt.length}</span>
        </label>
        {props.renderFactorySlot('creation.prompt.assist', {
          kind: 'video', prompt,
          references: assistReferences, generation: assistGeneration,
          disabled: busy || assistReferenceLimitExceeded, signedIn: signedIn === true, accountIdentity,
          onBusyChange: (value) => {
            const current = readDraft()
            if (current.referenceAccountId === accountIdentity && current.referenceEpoch === draft.referenceEpoch) {
              actions.patch({ promptAssisting: value })
              if (value) setModelMenu(false)
            }
          },
          onPromptChange: (value, expectedPrompt) => {
            const current = readDraft()
            if (signedIn !== true || accountIdentity === null || current.referenceAccountId !== accountIdentity
              || current.referenceEpoch !== draft.referenceEpoch || current.uploading !== null || current.phase === 'running'
              || current.prompt !== expectedPrompt || JSON.stringify([current.modelId, current.workflow, current.duration,
              current.resolution, current.ratio, current.mode, current.quality, current.size, current.seed, current.audio,
              current.firstFrame,
              current.lastFrame, current.slots]) !== JSON.stringify([modelId, draft.workflow, draft.duration,
              resolution, ratio, mode, quality, size, seed, audio, firstFrame, lastFrame, slots])) return false
            actions.patch({ prompt: value, failure: null, message: null })
            promptField.current?.focus()
            return true
          },
        })}
        {assistReferenceLimitExceeded && <p className={css.hint} role="status">{t('assistReferenceLimit')}</p>}
        {(slots.video.length > 0 || slots.audio.length > 0) && <p className={css.hint}>{t('assistImagesOnly')}</p>}
        {contentPresets.length > 0 && <div className={css.presets} aria-label={t('cameraIntents')}>{contentPresets.map(preset => <button key={preset.id} type="button" disabled={locked} className={css.chip}
          onClick={() => { actions.appendPrompt(text(preset.promptSuffix)) }}>{text(preset.label)}</button>)}</div>}
        <div className={css.composerBar}>
          <Menu open={modelMenu} portal selectedId={model?.id} items={models.map(entry => ({ id: entry.id, label: entry.displayName }))}
            onSelect={chooseModel}
            onClose={closeModelMenu}
            anchor={<Tooltip label={model?.displayName ?? t('model')} portal side="top"><button type="button" className={css.modelButton} aria-label={t('model')} aria-expanded={modelMenu}
              disabled={locked || models.length === 0} onClick={() => { setModelMenu(!modelMenu) }}><span className={css.modelName}>{model?.displayName ?? t('model')}</span><span aria-hidden="true">⌄</span></button></Tooltip>} />
          <section className={css.settings} aria-label={t('settings')}>
            <div className={css.settingsTrigger} aria-label={params === null || settingsInvalid ? t('settingsUnavailable') : t(settingsTriggerKey, settingsValues)}>
              <span className={css.settingsTitle}><IconSettingsOutlineRegular size={16} /><span>{t('settings')}</span></span>
              <span className={css.settingsValues} aria-hidden="true">{params === null || settingsInvalid ? t('settingsUnavailable') : <>{selectedRatio !== '' && <span>{ratioLabel}</span>}<span>{selectedResolution}</span><span>{t('secondsCompact', { n: String(duration) })}</span>{selectedQuality !== '' && <span>{selectedQuality}</span>}</>}</span>
            </div>
            <div className={css.settingsPanel}>
              <div className={css.settingsHeading}><div><h3>{t('settings')}</h3><p>{t('settingsHint')}</p></div><span className={css.settingsOverview}>{params === null || settingsInvalid ? t('settingsUnavailable') : t(settingsSummaryKey, settingsValues)}</span></div>
              <fieldset className={css.settingsBody} aria-label={t('settings')} disabled={locked}>
                {specifications !== undefined && <fieldset className={css.settingsGroup}><legend>{t('specification')}</legend>
                  <p className={css.hint}>{t('specificationHint')}</p>
                  <div className={css.optionGrid}>{specifications.map((item, index) => <button key={index} type="button"
                    aria-pressed={item === selectedSpecification} className={css.parameterOption}
                    onClick={() => { actions.patch({ size: item.size ?? '', resolution: item.resolution ?? '', duration: item.seconds ?? 0,
                      ratio: item.ratio ?? '', quality: item.quality ?? '', mode: item.mode ?? '', message: null }) }}>
                    {specificationLabel(item)}</button>)}</div></fieldset>}
                {specifications === undefined && params !== null && ratioMenu.length > 0 && <fieldset className={css.settingsGroup}><legend>{t('ratio')}</legend>
                  <div className={css.ratioGrid}>{ratioMenu.map((value) => {
                    const [width = 1, height = 1] = value === 'adaptive' ? [4, 3] : value.split(':').map(Number)
                    const scale = Math.min(30 / width, 24 / height)
                    const category = width === height ? 'ratioSquare' : width > height ? 'ratioLandscape' : 'ratioPortrait'
                    return <button key={value} type="button" aria-pressed={selectedRatio === value}
                      aria-label={t('ratioOption', { ratio: value === 'adaptive' ? t('ratioAdaptive') : value })}
                      className={css.ratioCard} disabled={value === 'adaptive' && !hasVisualMedia}
                      onClick={() => { actions.patch({ ratio: value, message: null }) }}>
                      <span className={css.ratioVisual} aria-hidden="true"><span className={css.ratioShape} data-adaptive={value === 'adaptive'}
                        style={{ width: width * scale, height: height * scale }} /></span>
                      <span className={css.ratioValue}>{value === 'adaptive' ? t('ratioAdaptive') : value}</span><span className={css.ratioCaption}>{t(value === 'adaptive' ? 'ratioAdaptiveCaption' : category)}</span>
                    </button>
                  })}</div></fieldset>}
                {specifications === undefined && ratioMenu.includes('adaptive') && !hasVisualMedia
                  && <p className={css.hint}>{t('adaptiveNeedsVisual')}</p>}
                {specifications === undefined && params !== null && params.resolutions.length > 0 && <fieldset className={css.settingsGroup}><legend>{t('resolution')}</legend>
                  <div className={css.optionGrid}>{params.resolutions.map(value => <button key={value} type="button" aria-pressed={selectedResolution === value}
                    className={css.parameterOption} onClick={() => { actions.patch({ resolution: value, message: null }) }}>
                    {value}</button>,
                  )}</div></fieldset>}
                {specifications === undefined && params !== null && durations.length > 0 && <fieldset className={css.settingsGroup}><legend>{t('duration')}</legend>
                  <div className={css.durationGrid}>{durations.map(value => <button key={value} type="button" aria-pressed={duration === value}
                    className={css.parameterOption} onClick={() => { actions.patch({ duration: value, message: null }) }}>{t('seconds', { n: String(value) })}</button>)}</div></fieldset>}
                {params !== null && <div className={css.audioRow}><div><span className={css.audioTitle}>{t('audio')}</span>
                  <p>{t(params.audioToggle ? 'audioHint' : params.audioOutput === 'unknown' ? 'audioUnknownHint' : params.audio ? 'audioFixedOn' : 'audioFixedOff')}</p></div>
                <div className={css.audioState}><span aria-hidden={params.audioToggle}>{t(params.audioOutput === 'unknown' ? 'audioUnknown' : (params.audioToggle ? audio : params.audio) ? 'on' : 'off')}</span>
                  {params.audioToggle && <Switch checked={audio} onChange={toggleAudio} label={t('audio')} disabled={locked} className={css.audioSwitch} />}
                </div></div>}
                {specifications === undefined && params !== null && params.modes.length > 0 && <fieldset className={css.settingsGroup}><legend>{t('mode')}</legend>
                  <div className={css.optionGrid}>{modes.map(value => <button key={value} type="button" aria-pressed={selectedMode === value}
                    className={css.parameterOption} onClick={() => { actions.patch({ mode: value }) }}>{value}</button>)}</div></fieldset>}
                {specifications === undefined && (params?.qualities?.length ?? 0) > 0 && <fieldset className={css.settingsGroup}><legend>{t('quality')}</legend>
                  <div className={css.optionGrid}>{params?.qualities?.map(value => <button key={value} type="button"
                    aria-pressed={selectedQuality === value} className={css.parameterOption}
                    onClick={() => { actions.patch({ quality: value, message: null }) }}>{value}</button>)}</div></fieldset>}
                {params?.seed === true && <label className={css.field}><span className={css.label}>{t('seed')}</span><input className={css.seed} inputMode="numeric" value={seed}
                  placeholder={t('seedHint')} onChange={(event) => { actions.patch({ seed: event.target.value.replace(/[^0-9]/g, '') }) }} /></label>}
              </fieldset>
            </div>
          </section>
          <span className={css.cost}>{t('costShort')}</span>
          <div className={css.submitArea}>{submitHint !== null && <span className={css.submitHint} id={submitHintId}>{submitHint}</span>}
            <Tooltip label={submitHint ?? t('submit')} portal side="top">
              <button type="button" className={css.send} aria-label={phase === 'running' ? t('runningShort') : t('submit')}
                aria-describedby={submitHint === null ? undefined : submitHintId}
                onClick={() => { void generate() }} disabled={submissionLocked || model === null || sessionId === undefined || prompt.trim() === '' || workflowUnavailable || settingsInvalid
                  || overReferenceLimit || referenceBytesExceeded}>
                <span className={phase === 'running' ? css.spinner : css.sendArrow} aria-hidden="true">{phase === 'running' ? '' : '↑'}</span>
              </button>
            </Tooltip></div>
        </div>
      </fieldset>
      <div className={css.feedback} aria-live="polite">
        {accountIdentity !== null && submissionCheck === 'failed' && <p className={css.error}>{t('originalCheckFailed')} <button type="button"
          className={css.link} onClick={() => { setSubmissionRevision(value => value + 1) }}>{t('originalCheck')}</button></p>}
        {originalSubmission !== null && <div className={css.notice} role="status">
          <p>{refundedOperation === submissionKey(originalSubmission) + ':' + String(originalSubmission.operationId)
            ? t('originalRefunded') : t(originalSubmission.taskId === undefined ? 'originalUnknown' : 'originalAccepted')}</p>
          {originalSubmission.canQuery && <Button variant="outline" disabled={queryingOriginal}
            onClick={onQueryOriginal}>{t(queryingOriginal ? 'originalQuerying' : 'originalQuery')}</Button>}
        </div>}
        {phase === 'running' && <p className={css.notice}>{t('running', { seconds: String(elapsed) })}</p>}
        {uploading !== null && <p className={css.notice}>{t('uploading')}</p>}
        {workflowUnavailable ? <p className={css.error} role="alert">{t('workflowUnavailable')}</p>
          : overReferenceLimit && <p className={css.error} role="alert">{t('referenceOverLimit')}</p>}
        {settingsInvalid && <p className={css.error} role="alert">{t(frameRatiosUnavailable ? 'frameRatiosUnavailable' : 'settingsUnavailableForModel')}</p>}
        {referenceBytesExceeded && <p className={css.error} role="alert">{t('referenceBytesExceeded')}</p>}
        {failure !== null && <p className={css.error} role="alert">{failure}</p>}
        {uploadFailures.length > 0 && <ul className={css.error} role="alert">{uploadFailures.map((item, index) =>
          <li key={`${String(index)}:${item.name}`}>{t('uploadItemFailed', { name: item.name, reason: item.reason })}</li>)}</ul>}
        {message !== null && <p className={css.notice}>{message}</p>}
        {(stateError || signedIn === true && accountIdentity === null) && <p className={css.error}>{t('stateFailed')} <button type="button" className={css.link} onClick={() => { void refreshState() }}>{t('retry')}</button></p>}
        {catalog.status === 'failed' && <p className={css.error} role="alert">{t('modelsFailed', { message: t(FAILURE_KEYS[catalog.reason]) })} <button type="button" className={css.link} onClick={refreshModels}>{t('retry')}</button></p>}
      </div>
    </section>
    {model !== null && <details className={css.capabilityNote}><summary>{t('modelInfo')}</summary><p className={css.hint}>{t('capabilityHint')}</p></details>}

    <section className={css.templates} aria-label={t('templates')}>
      <div className={css.sectionHeading}><div><h2 className={css.sectionTitle}>{text(content?.title) || t('templates')}</h2><p className={css.hint}>{text(content?.description) || t('templatesHint')}</p></div>
        <div className={css.categories} aria-label={t('categories')}>
          <button type="button" className={css.category} aria-pressed={selectedCategory === 'all'} onClick={() => { actions.patch({ category: 'all' }) }}>{t('category_all')}</button>
          {contentCategories.map(category => <button key={category.id} type="button" aria-pressed={selectedCategory === category.id} className={css.category}
            onClick={() => { actions.patch({ category: category.id }) }}>{text(category.label)}</button>)}</div>
      </div>
      {publication.status === 'loading' && <p role="status" className={css.hint}>{t('contentLoading')}</p>}
      {publication.status === 'error' && <p role="alert" className={css.error}>{t('contentFailed')} <Button size="sm" onClick={props.refreshContent}>{t('retry')}</Button></p>}
      <div className={css.templateGrid}>{visibleTemplates.map(template => <button type="button" key={template.id}
        className={css.templateCard} onClick={() => { setPreview(template.id) }} aria-label={t('previewNamed', { name: text(template.title) })}>
        {template.coverAssetId !== null && <img className={css.templateCover} src={appPath(`/credits/api/creation/assets/${encodeURIComponent(template.coverAssetId)}`)} alt="" loading="lazy" />}
        <div className={css.templateBody}><span className={css.templateBadge}>{t('scriptTemplate')}</span><h3>{text(template.title)}</h3><p>{text(template.description)}</p><span className={css.templateLink}>{t('viewScript')}<span aria-hidden="true">↗</span></span></div>
      </button>)}</div>
      {publication.status === 'ready' && contentTemplates.length === 0 && <p className={css.hint}>{t('contentEmpty')}</p>}
      {publication.status === 'ready' && contentTemplates.length > 0 && visibleTemplates.length === 0 && <p className={css.hint}>
        {t('noTemplates')} <button type="button" className={css.link} onClick={() => { actions.patch({ category: 'all' }) }}>{t('resetFilters')}</button></p>}
    </section>

    {result !== null && <section className={css.result} aria-label={t('result')}>
      <div className={css.sectionHeading}><h2 className={css.sectionTitle}>{t('result')}</h2><button type="button" className={css.link} onClick={() => { actions.patch({ result: null }) }}>{t('closePreview')}</button></div>
      <VideoPlayer className={css.video} src={rawUrl(result)} controls preload="metadata" />
      <div className={css.figureMeta}><a className={css.link} href={rawUrl(result)} target="_blank" rel="noreferrer">{t('open')}</a><a className={css.link} href={rawUrl(result)} download={result.path.split(/[\\/]/).pop()}>{t('download')}</a><code className={css.path}>{result.path}</code></div>
    </section>}

    <section className={css.works} aria-label={t('history')}>
      <div className={css.sectionHeading}><div><h2 className={css.sectionTitle}>{t('history')}</h2><p className={css.hint}>{t('historyHint')}</p></div><Button size="sm" onClick={refreshHistory}>{t('refresh')}</Button></div>
      {historyError && <p className={css.error} role="alert">{t('historyFailed')}</p>}
      {history.length === 0 ? <div className={css.emptyWorks}><IconPlayOutlineRegular size={30} /><p>{t('historyEmpty')}</p><span>{t('historyEmptyHint')}</span></div>
        : <ul className={css.history}>{history.map(item => <li key={fileIdentity(item)}><button type="button" className={css.historyButton} aria-label={t('previewNamed', { name: item.name })}
          onClick={() => { actions.patch({ result: { path: item.path, ...item.workspaceId === undefined ? {} : { workspaceId: item.workspaceId } } }) }}><div className={css.historyVisual}><video src={rawUrl(item)} muted preload="metadata" /><span className={css.play}><IconPlayOutlineRegular size={24} /></span></div><span className={css.historyName}>{item.name}</span></button></li>)}</ul>}
    </section>
    <Modal open={previewTemplate !== null} title={previewTemplate === null ? t('scriptTemplate') : text(previewTemplate.title)} closeLabel={t('closePreview')} onClose={closePreview}
      footer={<Button variant="primary" disabled={locked} onClick={usePreview}>{t('useScript')}</Button>}>
      {previewTemplate?.demoVideoAssetId !== null && previewTemplate?.demoVideoAssetId !== undefined && <VideoPlayer controls preload="metadata" className={css.video}
        src={appPath(`/credits/api/creation/assets/${encodeURIComponent(previewTemplate.demoVideoAssetId)}`)} />}
      <p className={css.hint}>{t('scriptPreviewHint')}</p><p className={css.scriptPreview}>{previewTemplate === null ? '' : text(previewTemplate.prompt)}</p>
    </Modal>
  </div>
}
