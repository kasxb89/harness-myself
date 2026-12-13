/** Account-owned community navigation; all mutations stay in the injected model. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CommunityFace, CommunityState } from './community-types.ts'
import type { CommunityBoardView, CommunityPublishDraft } from './community-view.ts'
import type { DemandPageState } from './types.ts'
import { DemandEmpty, type DemandTranslate } from './DemandUI.tsx'
import { CommunityDemandBoard } from './CommunityDemandBoard.tsx'
import { CommunityDemandDetails } from './CommunityDemandDetails.tsx'
import { CommunityDemandPublish } from './CommunityDemandPublish.tsx'
import { CommunityDemandChat } from './CommunityDemandChat.tsx'
import { communityBoardPresentation, communityBoardTarget, communityDetailsPresentation, communityPublishPresentation,
  communityChatPresentation, communityIssueText } from './community-adapter.ts'
import css from './CommunityDemand.module.css'

/**
 * Join authorized collections, explicit public publication and participant-only chat.
 * @param props - Independent account-owned models and original entity callbacks.
 * @returns The personal community workspace without migrating any private record.
 */
export function CommunityWorkspace(props: {
  state: CommunityState
  legacy: DemandPageState
  commands: Omit<CommunityFace, 'hooks'>
  onLegacyOrder: (id: string) => void
  onLegacyDraft: (scopeKey: string) => void
  onOfficial: () => void
  refreshLegacy: () => void
  loadMoreLegacy: () => void
  onChatChange: (open: boolean) => void
  t: DemandTranslate
}): ReactNode {
  const { state, legacy, commands, t } = props
  const [view, setView] = useState<CommunityBoardView>('public')
  const [search, setSearch] = useState('')
  const [listingId, setListingId] = useState<string | null>(null)
  const [chatId, setChatId] = useState<string | null>(null)
  const [publicationOpen, setPublicationOpen] = useState(false)
  const [publicationKey, setPublicationKey] = useState<string | null>(null)
  const previousOrder = useRef(state.selectedOrderId)
  const reselect = useRef<HTMLInputElement>(null)
  const [reselectId, setReselectId] = useState<string | null>(null)
  const board = communityBoardPresentation(state, legacy, view, search, t, commands.contentUrl)
  const moderatedSquare = state.config?.capabilities.community_approval_v1 === true
    && state.config.publication_policy === 'approval_required'
  const draft = state.publications.find(item => item.scopeKey === (publicationKey ?? state.activePublicationScope))
  const publication = draft === undefined ? null : communityPublishPresentation(draft, state, legacy, t, commands.contentUrl)
  const listing = state.selectedListing?.id === listingId ? state.selectedListing : null
  const detail = listing === null ? null : communityDetailsPresentation(listing, state, t, commands.contentUrl)
  const chat = state.conversation?.order.id === chatId ? communityChatPresentation(state, t, commands.contentUrl) : null
  const lastSeq = chatId === null ? 0 : state.conversation?.messages.at(-1)?.seq ?? 0
  useEffect(() => {
    props.onChatChange(chatId !== null)
    return () => { props.onChatChange(false) }
  }, [chatId, props.onChatChange])
  useEffect(() => {
    if (state.selectedOrderId !== null && previousOrder.current !== state.selectedOrderId) {
      setChatId(state.selectedOrderId); setListingId(null); setPublicationOpen(false)
    }
    previousOrder.current = state.selectedOrderId
  }, [state.selectedOrderId])
  useEffect(() => {
    if (chatId !== null && lastSeq > 0) commands.markRead(chatId, lastSeq)
  }, [chatId, lastSeq, commands.markRead])
  const changeView = useCallback((next: CommunityBoardView) => {
    setView(next); setSearch('')
    if (next === 'public') commands.setListingFilter('')
    else commands.loadOrders(next === 'mine' ? 'published' : 'accepted')
  }, [commands.setListingFilter, commands.loadOrders])
  const refresh = useCallback(() => {
    commands.refresh(); if (view === 'mine') props.refreshLegacy()
  }, [commands.refresh, view, props.refreshLegacy])
  const retryUpload = useCallback((id: string) => {
    const upload = state.uploads.find(item => item.operationId === id)
    if (upload?.status === 'reselect') { setReselectId(id); reselect.current?.click() }
    else commands.retryUpload(id)
  }, [state.uploads, commands.retryUpload])
  const open = useCallback((key: string) => {
    const target = communityBoardTarget(key)
    if (target === null) return
    if (target.kind === 'legacy-order') props.onLegacyOrder(target.id)
    else if (target.kind === 'legacy-draft') props.onLegacyDraft(target.id)
    else if (target.kind === 'community-order') { setChatId(target.id); commands.openOrder(target.id) }
    else if (target.kind === 'community-listing') { setListingId(target.id); commands.openListing(target.id) }
    else if (target.kind === 'community-acceptance') {
      if (state.pending.some(item => item.kind === 'accept' && item.operationId === target.id && !item.inflight)) {
        commands.retryOperation(target.id)
      }
    }
    else { setPublicationKey(target.id); setPublicationOpen(true); commands.openPublication(target.id) }
  }, [
    props.onLegacyOrder, props.onLegacyDraft, commands.openOrder, commands.openListing,
    commands.openPublication, commands.retryOperation, state.pending,
  ])
  const loadingDetail = listingId !== null && (detail === null || state.selectedListingStatus !== 'ready')
  const searchBoard = useCallback((value: string) => {
    setSearch(value); if (view === 'public') commands.setListingFilter(value)
  }, [view, commands.setListingFilter])
  const startPublication = useCallback(() => {
    setPublicationKey(null); setPublicationOpen(true); commands.startPublication()
  }, [commands.startPublication])
  const loadMore = useCallback(() => {
    if (view === 'public') commands.loadMoreListings()
    else { commands.loadOrders(view === 'mine' ? 'published' : 'accepted', true); if (view === 'mine') props.loadMoreLegacy() }
  }, [view, commands.loadMoreListings, commands.loadOrders, props.loadMoreLegacy])
  const closeChat = useCallback(() => { setChatId(null) }, [])
  const refreshChat = useCallback(() => { if (chatId !== null) commands.openOrder(chatId) }, [chatId, commands.openOrder])
  const changeMessage = useCallback((text: string) => {
    if (chatId !== null) commands.updateMessageDraft(chatId, text)
  }, [chatId, commands.updateMessageDraft])
  const sendMessage = useCallback(() => { if (chatId !== null) commands.sendMessage(chatId) }, [chatId, commands.sendMessage])
  const addChatFiles = useCallback((files: readonly File[]) => {
    if (chatId !== null) commands.addAttachments({ kind: 'order', orderId: chatId }, 'conversation', files)
  }, [chatId, commands.addAttachments])
  const retryMessage = useCallback((key: string) => {
    const operationId = chat?.messageOperations[key]
    if (operationId !== undefined) commands.retryOperation(operationId)
  }, [chat?.messageOperations, commands.retryOperation])
  const loadMoreMessages = useCallback(() => {
    if (chatId !== null) commands.loadMoreMessages(chatId)
  }, [chatId, commands.loadMoreMessages])
  const closeListing = useCallback(() => { setListingId(null) }, [])
  const refreshListing = useCallback(() => {
    if (listingId !== null) commands.openListing(listingId)
  }, [listingId, commands.openListing])
  const claimListing = useCallback(() => {
    if (listingId !== null) commands.acceptListing(listingId)
  }, [listingId, commands.acceptListing])
  const checkListing = useCallback(() => {
    if (detail?.operationId != null) commands.retryOperation(detail.operationId)
  }, [detail?.operationId, commands.retryOperation])
  const openConversation = useCallback(() => {
    if (listingId === null) return
    setChatId(listingId); commands.openOrder(listingId); setListingId(null)
  }, [listingId, commands.openOrder])
  const closePublication = useCallback(() => { setPublicationOpen(false) }, [])
  const changePublication = useCallback((patch: Partial<CommunityPublishDraft>) => {
    if (draft === undefined) return
    commands.updatePublication(draft.scopeKey, {
      ...patch.title === undefined ? {} : { title: patch.title }, ...patch.brief === undefined ? {} : { publicSummary: patch.brief },
      ...patch.publicBudget === undefined ? {} : { publicBudget: patch.publicBudget },
      ...patch.expectedDeliveryDate === undefined ? {} : { expectedDeliveryDate: patch.expectedDeliveryDate },
      ...patch.serviceId === undefined ? {} : { serviceProfileId: patch.serviceId },
      ...patch.allowPublic === undefined ? {} : { publishToCommunity: patch.allowPublic },
    })
  }, [draft?.scopeKey, commands.updatePublication])
  const addPublicationFiles = useCallback((files: readonly File[]) => {
    if (draft !== undefined) commands.addAttachments({ kind: 'publication', scopeKey: draft.scopeKey }, 'listing', files)
  }, [draft?.scopeKey, commands.addAttachments])
  const submitPublication = useCallback(() => {
    if (draft !== undefined) commands.publish(draft.scopeKey)
  }, [draft?.scopeKey, commands.publish])
  const checkPublication = useCallback(() => {
    if (publication?.operationId != null) commands.retryOperation(publication.operationId)
  }, [publication?.operationId, commands.retryOperation])
  const openOfficial = useCallback(() => { setPublicationOpen(false); props.onOfficial() }, [props.onOfficial])
  return <div className={css.workspace} data-community-chat={chatId !== null}>
    <input ref={reselect} type="file" hidden aria-label={t('selectAttachmentFiles')}
      onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        if (file !== undefined && reselectId !== null) commands.retryUpload(reselectId, file)
        setReselectId(null); event.currentTarget.value = ''
      }} />
    {chatId === null ? <CommunityDemandBoard {...board} view={view} search={search} t={t}
      canCreate={state.availability === 'ready' && state.config?.enabled === true && moderatedSquare}
      onViewChange={changeView} onSearch={searchBoard}
      onCreate={startPublication}
      onOpen={open} onRetry={refresh} onLoadMore={loadMore} /> : chat === null ? <div className={css.orderLoading}>
      <Button size="sm" onClick={closeChat}>{t('communityBackToBoard')}</Button>
      {state.selectedOrderStatus === 'error' ? <DemandEmpty title={t('errorTitle')}
        detail={communityIssueText(state.selectedOrderError, t) ?? t('messagesFailed')}
        actionLabel={t('retry')} onAction={refreshChat} />
        : <span role="status" aria-label={t('loading')}><StateDot state="ongoing" size={24} /></span>}
    </div>
      : <CommunityDemandChat {...chat} t={t} onBack={closeChat}
        onChange={changeMessage} onSend={sendMessage}
        onAddAttachments={addChatFiles}
        onRemoveAttachment={commands.removeUpload} onRetryAttachment={retryUpload}
        onDownloadAttachment={commands.downloadAttachment} onRetryMessage={retryMessage} onCheckMessage={retryMessage}
        onLoadMoreMessages={loadMoreMessages}
        onRefresh={refreshChat} />}
    {!loadingDetail ? null : <Modal open onClose={closeListing} title={t('communityPublicDetails')}
      closeLabel={t('close')}>
      <DemandEmpty title={t(state.selectedListingStatus === 'error' ? 'errorTitle' : 'loading')}
        detail={communityIssueText(state.selectedListingError, t) ?? t('loading')}
        actionLabel={state.selectedListingStatus === 'error' ? t('retry') : undefined}
        onAction={state.selectedListingStatus === 'error' ? refreshListing : undefined} />
    </Modal>}
    {listingId === null || detail === null || loadingDetail ? null : <CommunityDemandDetails {...detail} open t={t}
      onClose={closeListing} onClaim={claimListing}
      onCheck={checkListing}
      onOpenConversation={openConversation}
      onDownloadAttachment={commands.downloadAttachment} />}
    {!publicationOpen || publication === null || draft === undefined ? null : <CommunityDemandPublish {...publication} open t={t}
      attachmentAccept={publication.rules.accept} onClose={closePublication}
      onChange={changePublication} onAddAttachments={addPublicationFiles}
      onRemoveAttachment={commands.removeUpload} onRetryAttachment={retryUpload}
      onSubmit={submitPublication}
      onCheck={checkPublication}
      onOfficialCustomization={openOfficial} />}
  </div>
}
