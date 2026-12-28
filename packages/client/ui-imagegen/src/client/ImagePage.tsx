/** Image creation workspace driven by the deployment's existing media catalog. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  appPath, IconCloseOutlineRegular,
  IconPlusOutlineRegular, IconSearchOutlineRegular, IconSendOutlineRegular,
  IconSparkleRegular, ImageLightbox, MediaV2Composer, ReplicaWorkbench, type ReplicaDraftRequest, type ReplicaDraftOutcome,
  productFailureKind, SegmentedTabs, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsRenderFactories, PropsRuntime, PropsStore, StandardSourceBinding } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-prompt-assist/client'
import type { Context } from '@deepseek-ai/cordis'
import type { LocalizedText } from '@deepseek-ai/dsh-client-creation-content/client'
import type { createImageDraftStore, ImageDraft, ImageUploadResult } from './draft-store.ts'
import { queryImageSubmission, readImageSubmission, submissionFromAnswer, submissionKey } from './image-submission.ts'
import css from './ImagePage.module.css'

/** Plain callbacks injected by this plugin's registration. */
export interface ImagegenInjected {
  readonly prepareReplicaDraft: (request: ReplicaDraftRequest) => Promise<ReplicaDraftOutcome>
  readonly t: (key: string, values?: Record<string, string>) => string
  readonly openVideo: () => void
  readonly openAudio?: () => void
  readonly readDraft: () => ImageDraft
  readonly createReferencePreview: (file: File) => string
  readonly releaseReferencePreview: (url: string) => void
  readonly refreshContent: () => void
  readonly hooks: { readonly creationContent: Context['creationContent']; readonly locale: Context['locale']; readonly creationSession: HostObservable<StandardSourceBinding> }
}

interface Envelope<T> {
  readonly ok: boolean
  /** Observed response status added by the local request reader. */
  readonly httpStatus?: number
  readonly code?: string | null
  readonly message?: string | null
  readonly sessionInvalid?: boolean
  readonly payload?: T
  readonly plan_id?: string | null
  readonly operation_id?: string | null
  readonly task_id?: string | null
  readonly request_id?: string | null
  readonly submission_state?: 'not-submitted' | 'pending' | 'unknown' | 'failed' | 'completed' | null
}

interface SessionInfo {
  readonly signedIn: boolean
  readonly creditsPerYuan: number
  readonly account?: { readonly id?: string | number } | null
}
interface Balance { readonly balance_points: number }
interface ImageSpecification {
  readonly size?: string
  readonly resolution?: string
  readonly ratio?: string
  readonly quality?: string
}

interface ImageModel {
  readonly id: string
  readonly displayName: string
  readonly route?: string
  readonly params: {
    readonly specifications?: readonly ImageSpecification[]
    readonly editSpecifications?: readonly ImageSpecification[]
    readonly sizes: readonly string[]
    readonly resolutions?: readonly string[]
    readonly maxCount: number
    readonly maxEdits: number
    readonly qualities: readonly string[]
    readonly backgrounds: readonly string[]
    readonly formats: readonly string[]
    readonly moderations: readonly string[]
    readonly seed: boolean
  }
}
interface Catalog { readonly image: readonly ImageModel[]; readonly audio?: readonly { readonly id: string }[] }

function generationSpecifications(params: ImageModel['params'], referenceCount: number): readonly ImageSpecification[] | undefined {
  if (referenceCount === 0 || params.maxEdits === 0 || params.editSpecifications === undefined) return params.specifications
  if (params.specifications === undefined) return params.editSpecifications
  const fields = ['size', 'ratio', 'resolution', 'quality'] as const
  const edits = params.editSpecifications.map(edit => ({ ...edit, ...Object.fromEntries(fields.flatMap((field) => {
    const requested = edit[field]
    if (requested === undefined || params.specifications?.some(row => row[field] === requested)) return []
    const equivalent = [...new Set(params.specifications?.flatMap((row) => {
      const value = row[field]
      return value !== undefined && value.toLowerCase() === requested.toLowerCase() ? [value] : []
    }) ?? [])]
    const [value] = equivalent
    return equivalent.length === 1 && value !== undefined ? [[field, value]] : []
  })) }))
  return params.specifications.filter(row => edits.some(edit => fields.every(field =>
    edit[field] === undefined || row[field] === edit[field])))
}
interface ArtifactLocation {
  readonly path: string
  readonly workspaceId?: string
}
interface ArtifactItem extends ArtifactLocation {
  readonly name: string
  readonly kind: string
  readonly mtimeMs?: number
}

type ImagePageProps = PropsRuntime<'main'> & PropsRenderFactories & PropsStore<ReturnType<typeof createImageDraftStore>> & InjectFace<ImagegenInjected>

class ImageRequestFailure extends Error {
  constructor(readonly code: string | undefined, cause: unknown) {
    super('Image workspace request failed', { cause })
  }
}

async function request(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch (error) {
    throw new ImageRequestFailure(error instanceof DOMException && error.name === 'TimeoutError' ? 'TIMEOUT'
      : error instanceof TypeError ? 'TRANSPORT' : undefined, error)
  }
}

async function readAnswer<T>(response: Response): Promise<Envelope<T>> {
  let parsed: unknown
  try {
    parsed = await response.json()
  } catch (error) {
    if (response.ok) throw error
    return { ok: false, httpStatus: response.status }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !('ok' in parsed) || typeof parsed.ok !== 'boolean') {
    if (!response.ok) return { ok: false, httpStatus: response.status }
    throw new Error('Invalid image workspace response')
  }
  const answer = parsed as Envelope<T>
  return { ...answer, ok: response.ok && answer.ok, httpStatus: response.status }
}

function failureText(t: ImagegenInjected['t'], code: unknown, httpStatus?: number): string {
  if (code === 'MEDIA_PLATFORM_REFUNDED') return t('originalRefunded')
  const declared = productFailureKind(code)
  const kind = declared === 'unknown' && httpStatus !== undefined ? productFailureKind(`HTTP_${String(httpStatus)}`) : declared
  switch (kind) {
    case 'signed-out': case 'sign-in': return t('noAuth')
    case 'insufficient-credits': return t('insufficient')
    case 'cancelled': return t('cancelled')
    case 'busy': return t('serverBusy')
    case 'network': return t('networkFailure')
    case 'timeout': return t('requestTimeout')
    case 'invalid-input': return t('invalidInput')
    case 'forbidden': return t('permissionDenied')
    case 'service': return t('serviceUnavailable')
    case 'upstream': return t('upstreamUnavailable')
    case 'local': return t('localFailure')
    case 'unknown': return t('operationFailed')
  }
}

function requestFailureCode(error: unknown): string | undefined {
  return error instanceof ImageRequestFailure ? error.code : undefined
}

async function get<T>(path: string): Promise<Envelope<T>> {
  const response = await request(appPath(path), { headers: { accept: 'application/json' } })
  return await readAnswer<T>(response)
}

async function post<T>(path: string, body: Record<string, unknown>): Promise<Envelope<T>> {
  const response = await request(appPath(path), {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })
  return await readAnswer<T>(response)
}

function rawUrl(file: ArtifactLocation): string {
  return appPath(`/artifacts/api/raw?path=${encodeURIComponent(file.path)}${file.workspaceId === undefined ? '' : `&workspaceId=${encodeURIComponent(file.workspaceId)}`}`)
}

function fileIdentity(file: ArtifactLocation): string { return JSON.stringify([file.workspaceId ?? null, file.path]) }

function reconciliationMessage(t: ImagegenInjected['t'], completed: boolean, refunded: boolean | undefined): string | null {
  if (refunded === true) return t(completed ? 'refundedDelivered' : 'originalRefunded')
  return completed ? t('done') : null
}

/**
 * Render the image mode and retain its draft when the video mode is selected.
 * @param props - framework runtime/store shares and localized plugin callbacks.
 * @returns the image creation workspace.
 */
export function ImagePage(props: ImagePageProps): ReactNode {
  const { t, openVideo, openAudio, createReferencePreview, releaseReferencePreview, readDraft, actions } = props
  const draft = props.useStore(state => state)
  const sessionId = props.useCreationSession(binding => binding.key)
  const [mediaV2, setMediaV2] = useState(false)
  const [replica, setReplica] = useState(false)
  const {
    prompt, modelId, size, resolution, quality, background, format, compression, moderation, seed, count,
    references, uploading, uploadResult, generationStartedAt, sessionInvalid, message, failure, resultPaths: result,
  } = draft
  const running = generationStartedAt !== null
  const publication = props.useCreationContent(state => state)
  const language = props.useLocale(state => state.active)
  const text = (value: LocalizedText | undefined): string => value === undefined ? '' : language === 'en' ? value.en || value.zh : value.zh
  const content = publication.content?.image
  const contentCategories = [...content?.categories ?? []].filter(item => item.enabled).sort((a, b) => a.sortOrder - b.sortOrder)
  const contentTemplates = [...content?.templates ?? []].filter(item => item.status === 'published'
    && (item.categoryId === null || contentCategories.some(category => category.id === item.categoryId)))
    .sort((a, b) => a.sortOrder - b.sortOrder)
  const contentPresets = [...content?.presets ?? []].filter(item => item.status === 'published').sort((a, b) => a.sortOrder - b.sortOrder)
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const [accountIdentity, setAccountIdentity] = useState<string | null>(null)
  const [submissionCheck, setSubmissionCheck] = useState<'checking' | 'ready' | 'failed'>('checking')
  const [checkedOwner, setCheckedOwner] = useState<string | null>(null)
  const [submissionRevision, setSubmissionRevision] = useState(0)
  const [queryingOriginal, setQueryingOriginal] = useState(false)
  const [refundedOperation, setRefundedOperation] = useState<string | null>(null)
  const originalQuery = useRef<AbortController | null>(null)
  const [creditsPerYuan, setCreditsPerYuan] = useState(1000)
  const [balance, setBalance] = useState<number | null>(null)
  const [audioAvailable, setAudioAvailable] = useState(false)
  const [models, setModels] = useState<readonly ImageModel[]>([])
  const [modelsError, setModelsError] = useState<string | null>(null)
  const [stateError, setStateError] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const setMessage = useCallback((message: string | null): void => { actions.patch({ message }) }, [actions])
  const setFailure = useCallback((failure: string | null): void => { actions.patch({ failure }) }, [actions])
  const [dragging, setDragging] = useState(false)
  const [history, setHistory] = useState<readonly ArtifactItem[]>([])
  const [historyError, setHistoryError] = useState(false)
  const [preview, setPreview] = useState<(ArtifactLocation & { name: string }) | null>(null)
  const [category, setCategory] = useState<string>('all')
  const [search, setSearch] = useState('')
  const promptField = useRef<HTMLTextAreaElement | null>(null)
  const fileField = useRef<HTMLInputElement | null>(null)
  const sessionSequence = useRef(0)
  useEffect(() => () => { sessionSequence.current += 1 }, [])

  const acceptAccount = useCallback((info: Pick<SessionInfo, 'signedIn' | 'account'>): string | null => {
    const id = info.account?.id
    const accountId = info.signedIn && (typeof id === 'string' || typeof id === 'number') && String(id) !== '' ? String(id) : null
    const current = readDraft()
    if (current.referenceAccountId !== accountId) {
      actions.setReferenceAccount(accountId)
      for (const reference of current.references) releaseReferencePreview(reference.url)
    }
    setSignedIn(info.signedIn)
    setAccountIdentity(accountId)
    return accountId
  }, [actions, readDraft, releaseReferencePreview])

  const model = useMemo(() => models.find(entry => entry.id === modelId) ?? models[0] ?? null, [modelId, models])
  const params = model?.params ?? null
  const generationReferences = useMemo(() => references.filter(item => item.role !== 'writing'), [references])
  const specifications = useMemo(() => params === null ? undefined : generationSpecifications(params, generationReferences.length),
    [params, generationReferences.length])
  const specificationIndex = specifications?.findIndex(item => (item.size ?? item.ratio ?? '') === size
    && (item.resolution ?? '') === resolution && (item.quality ?? '') === quality) ?? -1
  const maxEdits = params?.maxEdits ?? 0
  const referenceRequired = model?.route === '/v1/images/edits' && generationReferences.length === 0
  const referenceOverflow = generationReferences.length > maxEdits
  const settingsInvalid = referenceRequired || referenceOverflow || specifications !== undefined && specifications.length === 0
  const specificationLabel = (item: ImageSpecification): string => [item.size ?? item.ratio, item.resolution, item.quality]
    .filter(value => value !== undefined && value !== '').join(' · ')
  const isSignedIn = signedIn === true && !sessionInvalid
  const ownsReferences = isSignedIn && accountIdentity !== null && draft.referenceAccountId === accountIdentity
  const submissionOwner = accountIdentity === null || sessionId === undefined ? null : { accountId: accountIdentity, sessionId }
  const ownerKey = submissionOwner === null ? null : submissionKey(submissionOwner)
  const originalSubmission = ownerKey === null ? null : draft.unsettled[ownerKey] ?? null
  const locked = running || uploading || draft.promptAssisting
  const submissionLocked = locked || originalSubmission !== null || submissionCheck !== 'ready' || checkedOwner !== ownerKey
  const canUpload = ownsReferences && references.length < 6 && !locked
  const assistReferences = useMemo(() => ownsReferences ? references.map(item => item.assetId) : [],
    [references, ownsReferences])
  const assistGeneration = useMemo(() => ({
    model: model?.id ?? '', size, resolution, quality, background, count: String(count),
  }), [model, size, resolution, quality, background, count])
  const selectedCategory = contentCategories.some(item => item.id === category) ? category : 'all'
  const visibleTemplates = contentTemplates.filter((template) => {
    const words = `${text(template.title)} ${text(template.description)}`.toLocaleLowerCase()
    return (selectedCategory === 'all' || template.categoryId === selectedCategory) && words.includes(search.trim().toLocaleLowerCase())
  })
  const works = useMemo(() => {
    const recent = new Map<string, ArtifactLocation & { name: string }>()
    for (const path of result) {
      const item = { path, name: path.split(/[\\/]/).pop() ?? path }
      recent.set(fileIdentity(item), item)
    }
    for (const item of history) if (!recent.has(fileIdentity(item))) recent.set(fileIdentity(item), item)
    return [...recent.values()]
  }, [history, result])

  const loadModels = useCallback(async (): Promise<void> => {
    try {
      const answer = await get<Catalog>('/credits/api/media/catalog')
      if (!answer.ok || answer.payload === undefined) {
        setModelsError(failureText(t, answer.code, answer.httpStatus))
        return
      }
      const items = answer.payload.image
      setModels(items)
      setAudioAvailable((answer.payload.audio?.length ?? 0) > 0)
      setModelsError(items.length === 0 ? t('noModels') : null)
    } catch (error) {
      // Catalog errors leave the last readable model choices visible.
      setModelsError(failureText(t, requestFailureCode(error)))
    }
  }, [t])

  const loadBalance = useCallback(async (): Promise<void> => {
    try {
      const answer = await get<Balance>('/credits/api/summary')
      if (answer.sessionInvalid === true) {
        acceptAccount({ signedIn: false }); actions.patch({ sessionInvalid: true }); setBalance(null); return
      }
      setBalance(answer.payload?.balance_points ?? null)
    } catch (_error) {
      // A balance read must not turn a successfully saved image into a failure.
      setBalance(null)
    }
  }, [acceptAccount, actions])

  const loadHistory = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(appPath('/artifacts/api/list'), { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP_${String(response.status)}`)
      const answer = await response.json() as { items?: readonly ArtifactItem[]; payload?: { items?: readonly ArtifactItem[] } }
      const items = answer.items ?? answer.payload?.items
      if (items === undefined) throw new Error('INVALID_ARTIFACT_LIST')
      setHistory(items.filter(item => item.kind === 'image')
        .sort((left, right) => (right.mtimeMs ?? 0) - (left.mtimeMs ?? 0)).slice(0, 24))
      setHistoryError(false)
    } catch (_error) {
      // Retain the visible works while the index is temporarily unavailable.
      setHistoryError(true)
    }
  }, [])

  const refreshState = useCallback(async (): Promise<void> => {
    const sequence = ++sessionSequence.current
    const startedWithInvalidSession = readDraft().sessionInvalid
    try {
      const answer = await get<SessionInfo>('/credits/api/session')
      if (sequence !== sessionSequence.current) return
      if (!answer.ok || answer.payload === undefined) throw new Error('SESSION_UNAVAILABLE')
      const info = answer.payload
      setCreditsPerYuan(info.creditsPerYuan)
      acceptAccount(info)
      if (!info.signedIn) actions.patch({ sessionInvalid: true })
      else if (startedWithInvalidSession) actions.patch({ sessionInvalid: false })
      setStateError(false)
      if (info.signedIn) await Promise.all([loadBalance(), loadModels()])
      else setBalance(null)
    } catch (_error) {
      if (sequence === sessionSequence.current) setStateError(true)
    }
  }, [acceptAccount, actions, loadBalance, loadModels, readDraft])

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
      const result = await readImageSubmission(owner, retained, abort.signal)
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
    const answer = await queryImageSubmission(originalSubmission, abort.signal)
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

  useEffect(() => { void refreshState(); void loadHistory() }, [refreshState, loadHistory])
  useEffect(() => {
    const revisit = (): void => { void refreshState() }
    const timer = setInterval(revisit, 30_000)
    window.addEventListener('focus', revisit)
    return () => { clearInterval(timer); window.removeEventListener('focus', revisit) }
  }, [refreshState])

  useEffect(() => {
    if (params === null || model === null) return
    const current = readDraft()
    const specification = specifications?.find(item => (item.size ?? item.ratio ?? '') === current.size
      && (item.resolution ?? '') === current.resolution && (item.quality ?? '') === current.quality) ?? specifications?.[0]
    actions.patch({
      modelId: model.id,
      size: specifications !== undefined ? specification?.size ?? specification?.ratio ?? ''
        : params.sizes.includes(current.size) ? current.size : params.sizes[0] ?? '',
      resolution: specifications !== undefined ? specification?.resolution ?? ''
        : params.resolutions?.includes(current.resolution) === true ? current.resolution : params.resolutions?.[0] ?? '',
      quality: specifications !== undefined ? specification?.quality ?? ''
        : params.qualities.includes(current.quality) ? current.quality : '',
      background: params.backgrounds.includes(current.background) ? current.background : '',
      format: params.formats.includes(current.format) ? current.format : '',
      moderation: params.moderations.includes(current.moderation) ? current.moderation : '',
      count: Math.max(1, Math.min(current.count, params.maxCount)),
      seed: params.seed ? current.seed : '',
    })
  }, [params, model, specifications, actions, releaseReferencePreview, readDraft, setMessage, t])

  useEffect(() => {
    if (generationStartedAt === null) { void loadHistory(); return undefined }
    const tick = (): void => { setElapsed(Math.floor((Date.now() - generationStartedAt) / 1000)) }
    tick()
    const timer = setInterval(tick, 1000)
    return () => { clearInterval(timer) }
  }, [generationStartedAt, loadHistory])

  const removeReference = useCallback((assetId: string): void => {
    const current = readDraft()
    if (current.uploading || current.generationStartedAt !== null || current.promptAssisting) return
    const removed = current.references.find(item => item.assetId === assetId)
    if (removed !== undefined) releaseReferencePreview(removed.url)
    actions.removeReference(assetId)
  }, [actions, readDraft, releaseReferencePreview])

  const setReferenceRole = useCallback((assetId: string, role: 'generation' | 'writing'): void => {
    const current = readDraft()
    if (current.uploading || current.generationStartedAt !== null || current.promptAssisting || accountIdentity === null
      || current.referenceAccountId !== accountIdentity || current.referenceEpoch !== draft.referenceEpoch) return
    actions.patch({ references: current.references.map(item => item.assetId === assetId ? { ...item, role } : item), failure: null })
  }, [accountIdentity, actions, draft.referenceEpoch, readDraft])

  const clearReferences = useCallback((): void => {
    const current = readDraft()
    if (current.uploading || current.generationStartedAt !== null || current.promptAssisting) return
    for (const item of current.references) releaseReferencePreview(item.url)
    actions.patch({ references: [], uploadResult: null })
  }, [actions, readDraft, releaseReferencePreview])

  const addReferences = useCallback(async (source: readonly File[] | ArtifactLocation): Promise<void> => {
    const current = readDraft()
    if (current.uploading || current.generationStartedAt !== null || current.promptAssisting || current.sessionInvalid || signedIn !== true
      || accountIdentity === null || current.referenceAccountId !== accountIdentity) return
    const owner = current.referenceAccountId
    const epoch = current.referenceEpoch
    const isCurrent = (): boolean => {
      const latest = readDraft()
      return latest.referenceAccountId === owner && latest.referenceEpoch === epoch
    }
    if (!('path' in source) && source.length === 0) return
    let result: ImageUploadResult = { added: 0, converted: 0, firstFrames: 0, failures: [] }
    const reject = (name: string, reason: string): void => {
      result = { ...result, failures: [...result.failures, { name, reason }] }
      if (isCurrent()) actions.patch({ uploadResult: result })
    }
    const failureReason = (code: string | null | undefined, httpStatus?: number): string => {
      switch (code) {
        case 'IMAGE_EMPTY': return t('emptyImage')
        case 'IMAGE_INPUT_TOO_LARGE': return t('fileSizeLimit')
        case 'IMAGE_FORMAT_UNSUPPORTED': return t('unsupportedType')
        case 'IMAGE_DECODE_FAILED': return t('invalidImage')
        case 'IMAGE_CONVERSION_FAILED': return t('conversionFailed')
        case 'IMAGE_DECODER_UNAVAILABLE': return t('decoderUnavailable')
        case 'IMAGE_STORAGE_FAILED': return t('imageStorageFailed')
        case 'IMAGE_UPLOAD_FAILED': return t('operationFailed')
        case 'IMAGE_PIXEL_LIMIT': return t('imageDimensionsLimit')
        case 'IMAGE_OUTPUT_TOO_LARGE': return t('normalizedSizeLimit')
        default: return failureText(t, code, httpStatus)
      }
    }
    actions.patch({ uploading: true, failure: null, uploadResult: null })
    try {
      let files: readonly File[]
      if ('path' in source) {
        const response = await request(rawUrl(source))
        if (!isCurrent()) return
        if (!response.ok) throw new ImageRequestFailure(`HTTP_${String(response.status)}`, undefined)
        const blob = await response.blob()
        if (!isCurrent()) return
        files = [new File([blob], source.path.split(/[\\/]/).pop() ?? 'image.png', { type: blob.type })]
      } else files = source
      for (const file of files) {
        if (!isCurrent()) return
        if (readDraft().references.length >= 6) { reject(file.name, t('referenceLimit', { n: '6' })); continue }
        if (file.size === 0) { reject(file.name, t('emptyImage')); continue }
        if (file.size > 32 * 1024 * 1024) { reject(file.name, t('fileSizeLimit')); continue }
        try {
          const response = await request(appPath('/credits/api/assets'), {
            method: 'POST',
            headers: {
              'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name),
              'x-idempotency-key': `dsh-asset-${globalThis.crypto.randomUUID()}`, accept: 'application/json',
            },
            body: file,
          })
          if (!isCurrent()) return
          const answer = await readAnswer<never>(response) as Envelope<never> & { asset?: {
            assetId: string | null
            contentType?: string
            sizeBytes?: number
            previewUrl?: string
            converted?: boolean
            firstFrameOnly?: boolean
          } | null }
          if (!isCurrent()) return
          if (answer.sessionInvalid === true) {
            reject(file.name, t('noAuth'))
            acceptAccount({ signedIn: false })
            actions.patch({ sessionInvalid: true, failure: t('noAuth') })
            return
          }
          const asset = answer.asset
          if (!response.ok || !answer.ok) { reject(file.name, failureReason(answer.code, answer.httpStatus)); continue }
          if (asset === null || asset === undefined || typeof asset.assetId !== 'string' || asset.assetId === '') {
            reject(file.name, t('invalidUploadResponse')); continue
          }
          const expectedPreview = `/credits/api/assets/preview?asset_id=${encodeURIComponent(asset.assetId)}`
          const legacy = asset.previewUrl === undefined && asset.contentType === undefined && asset.sizeBytes === undefined
            && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) && file.size <= 6 * 1024 * 1024
          const bytes = legacy ? file.size : asset.sizeBytes
          if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 6 * 1024 * 1024
            || !legacy && (asset.previewUrl !== expectedPreview || !['image/png', 'image/jpeg'].includes(asset.contentType ?? ''))) {
            reject(file.name, t('invalidUploadResponse')); continue
          }
          const latest = readDraft()
          if (latest.references.length >= 6) { reject(file.name, t('referenceLimit', { n: '6' })); continue }
          if (latest.references.reduce((sum, item) => sum + item.bytes, 0) + bytes > 12 * 1024 * 1024) {
            reject(file.name, t('referenceTotalLimit')); continue
          }
          actions.appendReference({ assetId: asset.assetId, name: file.name,
            url: legacy ? createReferencePreview(file) : expectedPreview, bytes,
            role: (models.find(entry => entry.id === latest.modelId)?.params.maxEdits ?? 0) > 0 ? 'generation' : 'writing' })
          result = { ...result, added: result.added + 1, converted: result.converted + (asset.converted === true ? 1 : 0),
            firstFrames: result.firstFrames + (asset.firstFrameOnly === true ? 1 : 0) }
          actions.patch({ uploadResult: result })
        } catch (error) {
          if (!isCurrent()) return
          reject(file.name, failureText(t, requestFailureCode(error)))
        }
      }
    } catch (error) {
      if (isCurrent()) reject('path' in source ? source.path.split(/[\\/]/).pop() ?? source.path : '', failureText(t, requestFailureCode(error)))
    } finally {
      if (isCurrent()) actions.patch({ uploading: false })
    }
  }, [acceptAccount, accountIdentity, actions, createReferencePreview, models, readDraft, signedIn, t])

  const generate = useCallback(async (): Promise<void> => {
    const current = readDraft()
    if (current.uploading || current.generationStartedAt !== null || current.promptAssisting || current.sessionInvalid || signedIn !== true
      || accountIdentity === null || current.referenceAccountId !== accountIdentity || submissionCheck !== 'ready') return
    if (sessionId === undefined) { setFailure(t('sessionRequired')); return }
    const owner = { accountId: accountIdentity, sessionId }
    if (checkedOwner !== submissionKey(owner)) return
    if (current.unsettled[submissionKey(owner)] !== undefined) return
    const selected = models.find(entry => entry.id === current.modelId)
    if (selected === undefined) return
    const accepted = selected.params
    if (current.prompt.trim() === '') { setFailure(t('promptRequired')); promptField.current?.focus(); return }
    const activeReferences = current.references.filter(item => item.role !== 'writing')
    if (activeReferences.length > accepted.maxEdits) {
      setFailure(t(accepted.maxEdits === 0 ? 'generationUnsupported' : 'generationOverflow', { n: String(accepted.maxEdits) })); return
    }
    if (selected.route === '/v1/images/edits' && activeReferences.length === 0) { setFailure(t('referenceRequired')); return }
    const acceptedSpecifications = generationSpecifications(accepted, activeReferences.length)
    const specification = acceptedSpecifications?.find(item => (item.size ?? item.ratio ?? '') === current.size
      && (item.resolution ?? '') === current.resolution && (item.quality ?? '') === current.quality)
    if (acceptedSpecifications !== undefined && specification === undefined) { setFailure(t('settingsUnavailable')); return }
    if (accepted.seed && current.seed.trim() !== '' && !Number.isSafeInteger(Number(current.seed))) {
      setFailure(t('seedInvalid')); return
    }
    actions.patch({ generationStartedAt: Date.now(), failure: null, message: null })
    setElapsed(0)
    try {
      if (current.references.length > 0) {
        const sequence = ++sessionSequence.current
        let session: Envelope<SessionInfo>
        try {
          session = await get<SessionInfo>('/credits/api/session')
        } catch (_error) {
          if (sequence === sessionSequence.current) setFailure(t('stateFailed'))
          return
        }
        if (sequence !== sessionSequence.current) return
        if (!session.ok || session.payload === undefined) { setFailure(t('stateFailed')); return }
        const confirmed = acceptAccount(session.payload)
        if (confirmed !== current.referenceAccountId || readDraft().referenceEpoch !== current.referenceEpoch) {
          if (!session.payload.signedIn) actions.patch({ sessionInvalid: true })
          setFailure(t('referenceAccountChanged'))
          return
        }
      }
      actions.retainSubmission({ ...owner, state: 'pending', canQuery: false })
      // Read accepted receipts while this original generation request is still waiting.
      setSubmissionRevision(value => value + 1)
      const answer = await post<{ path: string; paths?: readonly string[] }>('/credits/api/image/generate', {
        session_id: sessionId, account_id: accountIdentity,
        prompt: current.prompt.trim(), model: selected.id, count: Math.max(1, Math.min(current.count, accepted.maxCount)),
        generation_mode: activeReferences.length > 0 ? 'image-to-image' : 'text-to-image',
        ...(specification !== undefined ? current.size !== '' : accepted.sizes.includes(current.size)) ? { size: current.size } : {},
        ...(specification !== undefined ? current.resolution !== '' : accepted.resolutions?.includes(current.resolution) === true) ? { resolution: current.resolution } : {},
        ...(specification !== undefined ? current.quality !== '' : accepted.qualities.includes(current.quality)) ? { quality: current.quality } : {},
        ...accepted.backgrounds.includes(current.background) ? { background: current.background } : {},
        ...accepted.formats.includes(current.format) ? { format: current.format } : {},
        ...accepted.moderations.includes(current.moderation) ? { moderation: current.moderation } : {},
        ...accepted.formats.includes(current.format) && (current.format === 'jpeg' || current.format === 'webp') ? { compression: current.compression } : {},
        ...accepted.seed && current.seed.trim() !== '' ? { seed: Number(current.seed) } : {},
        references: activeReferences.map(item => item.assetId),
      })
      if (readDraft().referenceEpoch !== current.referenceEpoch) return
      if (answer.sessionInvalid === true) { acceptAccount({ signedIn: false }); actions.patch({ sessionInvalid: true, failure: t('noAuth') }); return }
      const unsettled = submissionFromAnswer(answer, owner)
      if (unsettled !== null) {
        actions.retainSubmission(unsettled)
        if (answer.code === 'MEDIA_PLATFORM_REFUNDED') setRefundedOperation(submissionKey(unsettled) + ':' + String(unsettled.operationId))
        setFailure(answer.submission_state === undefined ? t('generationConnectionLost') : null)
        setSubmissionRevision(value => value + 1)
        return
      }
      actions.clearSubmission(owner.accountId, owner.sessionId)
      if (!answer.ok || answer.payload === undefined) {
        const referenceFailure = answer.code === 'IMAGE_REFERENCE_INVALID' || answer.code === 'IMAGE_REFERENCE_UPLOAD_FAILED'
          || answer.code === 'IMAGE_REFERENCE_UPLOAD_INVALID'
        setFailure(referenceFailure && typeof answer.message === 'string' && answer.message !== '' ? answer.message
          : answer.submission_state === undefined && (answer.code === 'TIMEOUT' || answer.code === 'TRANSPORT' || answer.code === 'NO_TASK_ID')
            ? t('generationConnectionLost') : failureText(t, answer.code, answer.httpStatus))
        return
      }
      actions.patch({ resultPaths: answer.payload.paths ?? [answer.payload.path], message: t(answer.code === 'MEDIA_PLATFORM_REFUNDED' ? 'refundedDelivered' : 'done') })
      await Promise.all([loadBalance(), loadHistory()])
    } catch (_error) {
      // A disconnected request may have completed upstream; never retry it automatically.
      if (readDraft().referenceEpoch === current.referenceEpoch) {
        const retained = readDraft().unsettled[submissionKey(owner)]
        if (retained !== undefined) actions.retainSubmission({ ...retained, state: 'unknown', canQuery: false })
        setFailure(t('generationConnectionLost')); setSubmissionRevision(value => value + 1)
      }
      void loadHistory()
    } finally {
      if (readDraft().referenceEpoch === current.referenceEpoch) actions.patch({ generationStartedAt: null })
    }
  }, [acceptAccount, accountIdentity, actions, checkedOwner, loadBalance, loadHistory, models, readDraft, setFailure,
    sessionId, signedIn, submissionCheck, t])

  const applyTemplate = (value: string): void => {
    if (locked) return
    actions.patch({ prompt: value })
    setMessage(t('templateApplied'))
    promptField.current?.focus()
  }

  const exitReplica = useCallback(() => { setReplica(false) }, [])
  const exitNativeMedia = useCallback(() => { setMediaV2(false) }, [])
  const switchMode = useCallback((next: string) => { if (next === 'video') openVideo(); else if (next === 'audio') openAudio?.() }, [openAudio, openVideo])
  const closePreview = useCallback(() => { setPreview(null) }, [])
  if (replica) return <div className={css.page}><div className={css.content}><ReplicaWorkbench kind="image" language={language === 'en' ? 'en' : 'zh'} accountKey={accountIdentity}
    onExit={exitReplica} onPrepareDraft={props.prepareReplicaDraft} /></div></div>

  if (mediaV2) return <div className={css.page}><div className={css.content}>
    <MediaV2Composer kind="image" accountKey={accountIdentity} language={language === 'en' ? 'en' : 'zh'} onExit={exitNativeMedia} />
  </div></div>

  return (
    <div className={css.page} id="imagegen" role="tabpanel" aria-labelledby="gen-mode-image">
      <div className={css.content}>
        <header className={css.header}>
          <h1 className={css.title}>{t('title')}</h1>
          <button type="button" className={css.textAction} onClick={() => { setMediaV2(true) }}>{t('modelsAndProcessing')}</button>
          <button type="button" className={css.textAction} onClick={() => { setReplica(true) }}>{t('replica')}</button>
          <SegmentedTabs
            className={css.modeTabs}
            items={[
              { value: 'image', label: t('tab.image'), id: 'gen-mode-image', panelId: 'imagegen' },
              { value: 'video', label: t('tab.video'), id: 'gen-mode-video', panelId: 'videogen' },
              ...audioAvailable && openAudio !== undefined ? [{ value: 'audio', label: t('tab.audio'), id: 'gen-mode-audio', panelId: 'audiogen' }] : [],
            ]}
            value="image" onChange={switchMode} label={t('mode.label')}
          />
          {isSignedIn && balance !== null && <span className={css.balance}>{t('balance', { points: balance.toLocaleString(), yuan: (balance / creditsPerYuan).toFixed(2) })}</span>}
        </header>

        <section className={`${css.composer} ${dragging ? css.dragging : ''}`}
          aria-label={t('composer')}
          onDragOver={(event) => { if (canUpload) { event.preventDefault(); setDragging(true) } }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); void addReferences([...event.dataTransfer.files]) }}
        >
          <div className={css.materials} aria-label={t('reference')}>
            <div className={css.referenceColumn}>
              <Tooltip label={t('dropHint')} side="bottom" portal>
                <button type="button" className={css.addReference} aria-label={t('addReference')} disabled={!canUpload}
                  onClick={() => { fileField.current?.click() }}>
                  <IconPlusOutlineRegular size={22} />
                  <span>{uploading ? t('uploadingShort') : t('addReference')}</span>
                </button>
              </Tooltip>
              <input ref={fileField} type="file" aria-label={t('addReference')} accept="image/*,.png,.jpg,.jpeg,.jfif,.webp,.avif,.gif,.bmp,.tif,.tiff,.heic,.heif" multiple hidden
                disabled={!canUpload} onChange={(event) => { void addReferences([...event.target.files ?? []]); event.target.value = '' }} />
            </div>
            {references.length > 0 && <div className={css.referenceTray}>
              <ul className={css.thumbs} aria-label={t('reference')}>
                {references.map(item => <li key={item.assetId} className={css.thumb}>
                  <img src={item.url.startsWith('/') ? appPath(item.url) : item.url} alt={item.name} />
                  <select className={css.referenceRole} aria-label={t('referenceRole', { name: item.name })}
                    value={item.role ?? 'generation'} disabled={locked}
                    onChange={(event) => { setReferenceRole(item.assetId, event.target.value === 'writing' ? 'writing' : 'generation') }}>
                    <option value="generation">{t('referenceForGeneration')}</option>
                    <option value="writing">{t('referenceForWriting')}</option>
                  </select>
                  <Tooltip label={t('removeReference', { name: item.name })} side="top" portal>
                    <button type="button" className={css.remove} aria-label={t('removeReference', { name: item.name })} disabled={locked}
                      onClick={() => { removeReference(item.assetId) }}><IconCloseOutlineRegular size={12} /></button>
                  </Tooltip>
                </li>)}
              </ul>
              <span className={css.hint}>{references.length}/6</span>
              <button type="button" className={css.textAction} onClick={clearReferences} disabled={locked}>{t('clearReferences')}</button>
            </div>}
          </div>
          <label className={css.promptField}>
            <textarea ref={promptField} className={css.textarea} rows={4} value={prompt} aria-label={t('prompt')}
              placeholder={text(content?.promptPlaceholder) || t('promptPlaceholder')} onChange={(event) => { actions.patch({ prompt: event.target.value }) }} />
            <span className={css.characterCount} aria-hidden="true">{prompt.length}</span>
          </label>
          <p className={css.parameterHint}>{t('materialHelp')} {maxEdits === 0 ? t('generationTextOnly') : t('generationReferences', { n: String(maxEdits) })}</p>
          {uploadResult !== null && <div className={css.uploadResult} aria-live="polite">
            <p className={css.notice}>{t('uploadSummary', { added: String(uploadResult.added), failed: String(uploadResult.failures.length) })}</p>
            {uploadResult.converted > 0 && <p className={css.hint}>{t('uploadConverted', { n: String(uploadResult.converted) })}</p>}
            {uploadResult.firstFrames > 0 && <p className={css.hint}>{t('uploadFirstFrames', { n: String(uploadResult.firstFrames) })}</p>}
            {uploadResult.failures.length > 0 && <ul className={css.uploadFailures} aria-label={t('uploadFailures')}>
              {uploadResult.failures.map((item, index) => <li key={index} className={css.error}>
                <span className={css.uploadFileName}>{item.name}</span><span>{item.reason}</span>
              </li>)}
            </ul>}
          </div>}
          {props.renderFactorySlot('creation.prompt.assist', {
            kind: 'image', prompt, references: assistReferences, generation: assistGeneration,
            disabled: uploading || running, signedIn: isSignedIn, accountIdentity,
            onBusyChange: (value) => {
              const current = readDraft()
              if (current.referenceAccountId === accountIdentity && current.referenceEpoch === draft.referenceEpoch) {
                actions.patch({ promptAssisting: value })
              }
            },
            onPromptChange: (value, expectedPrompt) => {
              const current = readDraft()
              if (!isSignedIn || accountIdentity === null || current.referenceAccountId !== accountIdentity
                || current.referenceEpoch !== draft.referenceEpoch || current.sessionInvalid || current.uploading
                || current.generationStartedAt !== null || current.prompt !== expectedPrompt
                || JSON.stringify([current.references, current.modelId, current.size, current.resolution,
                  current.quality, current.background,
                  current.format, current.compression, current.moderation, current.seed, current.count])
                  !== JSON.stringify([references, modelId, size, resolution, quality, background,
                    format, compression, moderation, seed, count])) {
                return false
              }
              actions.patch({ prompt: value, failure: null, message: null })
              promptField.current?.focus()
              return true
            },
          })}
          <div className={css.composerBar}>
            <label className={css.modelInline}>
              <select className={css.select} value={model?.id ?? ''} aria-label={t('model')} disabled={locked || models.length === 0}
                onChange={(event) => { actions.patch({ modelId: event.target.value }) }}>
                {models.length === 0 && <option value="">{t('noModelsShort')}</option>}
                {models.map(entry => <option key={entry.id} value={entry.id}>{entry.displayName}</option>)}
              </select>
            </label>
            <span className={css.mode}>{referenceRequired ? t('modeEditRequired')
              : referenceOverflow ? t('modeBlocked') : generationReferences.length === 0 ? t('modeGenerate')
                : t('modeEdit', { count: String(generationReferences.length) })}</span>
            <Tooltip label={originalSubmission !== null ? t('originalLocked') : running ? t('runningShort') : t('submit')} side="top" portal>
              <button type="button" className={css.send} aria-label={running ? t('runningShort') : t('submit')}
                disabled={submissionLocked || model === null || !isSignedIn || sessionId === undefined || prompt.trim() === '' || settingsInvalid}
                onClick={() => { void generate() }}>
                {running ? <span className={css.spinner} /> : <IconSendOutlineRegular size={19} />}
              </button>
            </Tooltip>
          </div>
          {params !== null && <div className={css.parameters} role="group" aria-label={t('parameters')}>
            <p className={css.parameterTitle}>{t('parameters')}</p>
            {specifications !== undefined && <label className={css.field}><span>{t('specification')}</span>
              <select className={css.select} aria-label={t('specification')} value={specificationIndex} disabled={locked || settingsInvalid}
                onChange={(event) => {
                  const item = specifications[Number(event.target.value)]
                  if (item !== undefined) actions.patch({ size: item.size ?? item.ratio ?? '', resolution: item.resolution ?? '', quality: item.quality ?? '', message: null })
                }}>
                {specifications.map((item, index) => <option key={index} value={index}>{specificationLabel(item)}</option>)}
              </select></label>}
            {settingsInvalid && <p className={css.parameterHint} role="alert">{t(referenceRequired ? 'referenceRequired' : referenceOverflow
              ? maxEdits === 0 ? 'generationUnsupported' : 'generationOverflow' : 'settingsUnavailable', { n: String(maxEdits) })}</p>}
            {specifications === undefined && (params.resolutions?.length ?? 0) > 0 && <label className={css.field}><span>{t('resolution')}</span><select className={css.select} aria-label={t('resolution')} value={resolution} disabled={locked}
              onChange={(event) => { actions.patch({ resolution: event.target.value }) }}>
              {params.resolutions?.map(value => <option key={value} value={value}>{value.toUpperCase()}</option>)}
            </select></label>}

            {specifications === undefined && params.sizes.length > 0 && <label className={css.field}><span>{t('ratio')}</span><select className={css.select} value={size} disabled={locked}
              onChange={(event) => { actions.patch({ size: event.target.value }) }}>{params.sizes.map(value => <option key={value} value={value}>{value === 'auto' ? t('sizeAuto') : value}</option>)}</select></label>}
            {params.maxCount > 1 && <label className={css.field}><span>{t('count')}</span><select className={css.select} value={count} disabled={locked}
              onChange={(event) => { actions.patch({ count: Number(event.target.value) }) }}>
              {Array.from({ length: params.maxCount }, (_, i) => i + 1).map(value => <option key={value} value={value}>{value}</option>)}
            </select></label>}
            {([
              { key: 'quality', values: params.qualities, value: quality },
              { key: 'background', values: params.backgrounds, value: background },
              { key: 'format', values: params.formats, value: format },
              { key: 'moderation', values: params.moderations, value: moderation },
            ] as const).filter(field => field.values.length > 0 && (specifications === undefined || field.key !== 'quality')).map(field => <label className={css.field} key={field.key}>
              <span>{t(field.key)}</span><select className={css.select} value={field.value} disabled={locked}
                onChange={(event) => { actions.patch({ [field.key]: event.target.value }) }}><option value="">{t('inherit')}</option>
                {field.values.map(value => <option key={value} value={value}>{field.key === 'background' && ['auto', 'transparent', 'opaque'].includes(value) ? t(`bg_${value}`) : value}</option>)}
              </select></label>)}
            {(format === 'jpeg' || format === 'webp') && <label className={css.field}><span>{t('compression', { n: String(compression) })}</span>
              <input type="range" min={0} max={100} value={compression} disabled={locked} onChange={(event) => { actions.patch({ compression: Number(event.target.value) }) }} /></label>}
            {params.seed && <label className={css.field}><span>{t('seed')}</span><input className={css.select} inputMode="numeric" value={seed} placeholder={t('seedHint')} disabled={locked}
              onChange={(event) => { actions.patch({ seed: event.target.value.replace(/[^0-9]/g, '') }) }} /></label>}
            <p className={css.parameterHint}>{maxEdits > 0 ? t('referenceHelp', { n: String(maxEdits) }) : t('badgeNoEdits')}</p>
          </div>}
        </section>
        <div className={css.feedback} aria-live="polite">
          {sessionId === undefined && <p className={css.hint}>{t('sessionRequired')}</p>}
          {stateError && <p className={css.error}>{t('stateFailed')} <button type="button" className={css.textAction} onClick={() => { void refreshState() }}>{t('retry')}</button></p>}
          {(signedIn === false || sessionInvalid) && <p className={css.hint}>{t('signedOut')}</p>}
          {modelsError !== null && <p className={css.error}>{t('modelsFailed', { message: modelsError })} <button type="button" className={css.textAction} onClick={() => { void loadModels() }}>{t('retry')}</button></p>}
          {running && <p className={css.notice}><span className={css.statusDot} />{t('running', { seconds: String(elapsed) })}</p>}
          {ownsReferences && submissionCheck === 'failed' && <p className={css.error}>{t('originalCheckFailed')} <button type="button"
            className={css.textAction} onClick={() => { setSubmissionRevision(value => value + 1) }}>{t('originalCheck')}</button></p>}
          {originalSubmission !== null && <div className={css.notice}>
            <p>{refundedOperation === submissionKey(originalSubmission) + ':' + String(originalSubmission.operationId)
              ? t('originalRefunded') : t(originalSubmission.taskId === undefined ? 'originalUnknown' : 'originalAccepted')}</p>
            <details><summary>{t('originalReceipt')}</summary>
              {originalSubmission.planId !== undefined && <p>{t('originalPlanId', { id: originalSubmission.planId })}</p>}
              {originalSubmission.operationId !== undefined && <p>{t('originalOperationId', { id: originalSubmission.operationId })}</p>}
              {originalSubmission.taskId !== undefined && <p>{t('originalTaskId', { id: originalSubmission.taskId })}</p>}
              {originalSubmission.requestId !== undefined && <p>{t('originalRequestId', { id: originalSubmission.requestId })}</p>}
            </details>
            {originalSubmission.canQuery && <button type="button" className={css.textAction} disabled={queryingOriginal}
              onClick={() => { void queryOriginal() }}>{t(queryingOriginal ? 'originalQuerying' : 'originalQuery')}</button>}
          </div>}
          {failure !== null && <p className={css.error} role="alert">{failure}</p>}
          {message !== null && <p className={css.notice}>{message}</p>}
        </div>

        <section className={css.templates} aria-label={t('templatesTitle')}>
          <header className={css.sectionHead}><h2>{text(content?.title) || t('templatesTitle')}</h2><span className={css.hint}>{text(content?.description) || t('templatesHint')}</span></header>
          {publication.status === 'loading' && <p role="status" className={css.hint}>{t('contentLoading')}</p>}
          {publication.status === 'error' && <p role="alert" className={css.error}>{t('contentFailed')} <button type="button" className={css.textAction} onClick={props.refreshContent}>{t('retry')}</button></p>}
          <div className={css.templateToolbar}>
            <div className={css.categories} role="group" aria-label={t('categories')}>
              <button type="button" aria-pressed={selectedCategory === 'all'} className={css.category} onClick={() => { setCategory('all') }}>{t('category_all')}</button>
              {contentCategories.map(item => <button key={item.id} type="button" aria-pressed={selectedCategory === item.id} className={css.category}
                onClick={() => { setCategory(item.id) }}>{text(item.label)}</button>)}
            </div>
            <label className={css.search}><IconSearchOutlineRegular size={14} /><input type="search" aria-label={t('searchTemplates')} placeholder={t('searchTemplates')}
              value={search} onChange={(event) => { setSearch(event.target.value) }} /></label>
          </div>
          <ul className={css.templateGrid}>
            {visibleTemplates.map(template => <li key={template.id}><button type="button" className={css.templateCard} disabled={locked} onClick={() => { applyTemplate(text(template.prompt)) }}>
              {template.coverAssetId !== null && <img className={css.templateCover} src={appPath(`/credits/api/creation/assets/${encodeURIComponent(template.coverAssetId)}`)} alt="" loading="lazy" />}
              <span className={css.templateCopy}><span className={css.templateName}>{text(template.title)}</span>
                <span className={css.templateHint}>{text(template.description)}</span></span>
            </button></li>)}
          </ul>
          {publication.status === 'ready' && contentTemplates.length === 0 && <p className={css.empty}>{t('contentEmpty')}</p>}
          {publication.status === 'ready' && contentTemplates.length > 0 && visibleTemplates.length === 0 && <p className={css.empty}>
            {t('noTemplates')} <button type="button" className={css.textAction} onClick={() => { setSearch(''); setCategory('all') }}>{t('resetFilters')}</button></p>}
          {contentPresets.length > 0 && <div className={css.styles} role="group" aria-label={t('styles')}><span className={css.hint}>{t('styles')}</span>{contentPresets.map(preset => <button key={preset.id} type="button" disabled={locked} className={css.styleChip}
            onClick={() => { const suffix = text(preset.promptSuffix); actions.patch({ prompt: prompt.includes(suffix) ? prompt : `${prompt}${suffix}` }); promptField.current?.focus() }}>{text(preset.label)}</button>)}</div>}
        </section>

        <section className={css.works} aria-label={t('history')}>
          <header className={css.sectionHead}><h2>{t('history')}</h2><button type="button" className={css.textAction} onClick={() => { void loadHistory() }}>{t('refreshWorks')}</button></header>
          {historyError && <p className={css.error}>{t('historyFailed')}</p>}
          {works.length === 0 ? <div className={css.emptyWorks}><IconSparkleRegular size={24} /><p>{t('historyEmpty')}</p><span>{t('historyEmptyHint')}</span></div> :
            <ul className={css.worksGrid}>{works.map(item => <li key={fileIdentity(item)} className={css.workCard}>
              <button type="button" className={css.workImage} aria-label={t('previewNamed', { name: item.name })} onClick={() => { setPreview(item) }}>
                <img src={rawUrl(item)} alt={item.name} loading="lazy" />
              </button>
              <div className={css.workMeta}><span className={css.workName}>{item.name}</span><div className={css.workActions}>
                <a className={css.textAction} href={rawUrl(item)} download={item.name}>{t('download')}</a>
                <button type="button" className={css.textAction} disabled={!canUpload} onClick={() => { void addReferences(item) }}>{t('useAsReference')}</button>
              </div></div>
            </li>)}</ul>}
        </section>
      </div>
      {preview !== null && <ImageLightbox src={rawUrl(preview)} alt={preview.name} labels={{ dialog: t('preview'), close: t('closePreview') }} onClose={closePreview} />}
    </div>
  )
}
