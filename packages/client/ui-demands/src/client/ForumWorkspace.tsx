/** The forum owns public discussion state independently of private requirements and chat. */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ForumPostDraft } from './forum-view.ts'
import { ForumCenter } from './ForumCenter.tsx'
import { forumAccountTools, forumCenterView, forumImageComposer, forumIssueText, forumOperationView, forumPublicAuthorName } from './forum-adapter.ts'
import type { ForumFace, ForumState } from './forum-types.ts'
import { DemandRowButton, type DemandTranslate } from './DemandUI.tsx'
import css from './DemandPage.module.css'

/**
 * Bind forum controls to their exact draft, post and pending operation identities.
 * @param props - Account snapshot, original-operation commands and dictionary.
 * @returns Public forum plus recoverable drafts when they actually exist.
 */
export function ForumWorkspace({ state, commands, t }: {
  state: ForumState
  commands: Omit<ForumFace, 'hooks'>
  t: DemandTranslate
}): ReactNode {
  const [composerOpen, setComposerOpen] = useState(false)
  const [nicknameOpen, setNicknameOpen] = useState(false)
  const [nicknameValue, setNicknameValue] = useState('')
  const submittedNickname = useRef<string | null>(null)
  const openedScope = useRef<string | null>(null)
  const draft = state.postDrafts.find(row => row.scopeKey === state.activePostDraftScope)
  const publication = draft === undefined ? undefined
    : state.pending.find(row => row.kind === 'post' && row.scopeKey === draft.scopeKey)
  const publicationView = publication === undefined && draft?.error !== undefined && draft.error !== null
    ? { state: 'failed' as const, recoverable: false, message: forumIssueText(draft.error, t) ?? t('forumIssueFailed') }
    : forumOperationView(publication, t)
  const reply = state.pending.find(row => row.kind === 'comment' && row.postId === state.selectedPostId)
  const otherDrafts = state.postDrafts.filter(row => row.postId === null && row.scopeKey !== draft?.scopeKey
    && (row.title !== '' || row.body !== '' || row.locked || state.uploads?.some(upload => upload.target.kind === 'post'
      && upload.target.scopeKey === row.scopeKey) === true))
  const profile = state.activity?.profile
  const publicName = profile?.value === null || profile?.value === undefined ? ''
    : forumPublicAuthorName(profile.value.display_name, profile.value.id) ?? ''
  useEffect(() => {
    setComposerOpen(false)
    openedScope.current = null
    setNicknameOpen(false)
    setNicknameValue('')
    submittedNickname.current = null
  }, [state.accountId])
  useEffect(() => {
    if (submittedNickname.current === null || profile?.saving !== false || profile.status !== 'ready'
      || profile.error !== null || profile.value?.display_name !== submittedNickname.current
      || nicknameValue.trim() !== submittedNickname.current) return
    submittedNickname.current = null
    setNicknameOpen(false)
  }, [profile, nicknameValue])
  const accountControls = forumAccountTools(state, commands, t,
    commands.updateNickname === undefined ? undefined : {
      displayName: publicName, open: nicknameOpen, value: nicknameValue, saving: profile?.saving === true,
      locked: profile?.status !== 'ready' || state.availability !== 'ready',
      canSave: profile?.error?.unknown !== true && nicknameValue.trim() !== '' && Array.from(nicknameValue.trim()).length <= 40
        && nicknameValue.trim() !== publicName,
      error: profile?.error?.unknown === true
        ? `${forumIssueText(profile.error, t) ?? ''} ${t('forumOperationUnknown')}`.trim()
        : forumIssueText(profile?.error ?? null, t),
      onOpen: () => { setNicknameValue(publicName); submittedNickname.current = null; setNicknameOpen(true) },
      onClose: () => { setNicknameOpen(false) }, onChange: setNicknameValue,
      onSave: () => { submittedNickname.current = nicknameValue.trim(); commands.updateNickname?.(nicknameValue.trim()) },
      onRetry: commands.refresh,
      retryLabel: profile?.error?.unknown === true ? t('forumCheckProfile') : t('forumReloadProfile'),
    })
  const postMedia = draft === undefined ? undefined
    : forumImageComposer(state, commands, { kind: 'post', scopeKey: draft.scopeKey }, t)
  const replyMedia = state.selectedPostId === null ? undefined
    : forumImageComposer(state, commands, { kind: 'comment', postId: state.selectedPostId }, t)
  const replyTarget = state.replyTarget?.postId !== state.selectedPostId ? null : state.replyTarget ?? null
  useEffect(() => {
    if (!composerOpen) return
    if (state.activePostDraftScope !== null && draft?.postId === null) {
      openedScope.current = state.activePostDraftScope
      return
    }
    const completed = state.postDrafts.find(row => row.scopeKey === openedScope.current)
    if (completed?.postId !== undefined && completed.postId !== null) {
      openedScope.current = null
      setComposerOpen(false)
    }
  }, [composerOpen, draft?.postId, state.activePostDraftScope, state.postDrafts])
  const openComposer = useCallback(() => { openedScope.current = null; setComposerOpen(true) }, [])
  const closeComposer = useCallback(() => { openedScope.current = null; setComposerOpen(false) }, [])
  const loadMore = useCallback(() => {
    if (state.activity?.scope === 'mine') commands.loadMoreOwnPosts?.()
    else if (state.activity?.scope === 'comments') commands.loadMoreOwnComments?.()
    else commands.loadMorePosts()
  }, [state.activity?.scope, commands.loadMoreOwnPosts, commands.loadMoreOwnComments, commands.loadMorePosts])
  const loadMoreReplies = useCallback(() => {
    if (state.selectedPostId !== null) commands.loadMoreComments(state.selectedPostId)
  }, [state.selectedPostId, commands.loadMoreComments])
  const changePost = useCallback((patch: Partial<ForumPostDraft>) => {
    if (draft !== undefined) commands.updatePostDraft(draft.scopeKey, patch)
  }, [draft?.scopeKey, commands.updatePostDraft])
  const submitPost = useCallback(() => {
    if (draft !== undefined) commands.publishPost(draft.scopeKey)
  }, [draft?.scopeKey, commands.publishPost])
  const checkPost = useCallback(() => {
    if (publication !== undefined) commands.retryOperation(publication.operationId)
  }, [publication?.operationId, commands.retryOperation])
  const changeReply = useCallback((body: string) => {
    if (state.selectedPostId !== null) commands.updateCommentDraft(state.selectedPostId, body)
  }, [state.selectedPostId, commands.updateCommentDraft])
  const submitReply = useCallback(() => {
    if (state.selectedPostId !== null) commands.sendComment(state.selectedPostId)
  }, [state.selectedPostId, commands.sendComment])
  const checkReply = useCallback(() => {
    if (reply !== undefined) commands.retryOperation(reply.operationId)
  }, [reply?.operationId, commands.retryOperation])
  const toggleLike = useCallback((id: string) => {
    if (state.selectedPost?.id === id) commands.setLiked(id, !state.selectedPost.liked)
  }, [state.selectedPost?.id, state.selectedPost?.liked, commands.setLiked])
  const checkLike = useCallback((id: string) => {
    const operation = state.pending.find(row => row.kind === 'like' && row.postId === id)
    if (operation !== undefined) commands.retryOperation(operation.operationId)
  }, [state.pending, commands.retryOperation])
  const openDraft = useCallback((scopeKey: string) => {
    commands.openPostDraft(scopeKey)
    openedScope.current = scopeKey
    setComposerOpen(true)
  }, [commands.openPostDraft])
  return <div className={css.forumWorkspace}>
    {otherDrafts.length === 0 ? null : <div className={css.forumDrafts} role="group" aria-label={t('forumSavedDrafts')}>
      {otherDrafts.map(row => <DemandRowButton key={row.scopeKey} size="sm" variant="ghost"
        item={row.scopeKey} onChoose={openDraft}>
        {t('forumResumeNamed', { title: row.title || t('forumUnnamedDraft') })}</DemandRowButton>)}
    </div>}
    <ForumCenter view={forumCenterView(state, t, commands.contentUrl)} postDraft={{ title: draft?.title ?? '', body: draft?.body ?? '' }}
      replyDraft={state.commentDraft} postLocked={draft?.locked === true} replyLocked={reply !== undefined}
      postOperation={publicationView} replyOperation={forumOperationView(reply, t)}
      postComposerOpen={composerOpen}
      {...(accountControls === undefined ? {} : { accountControls })}
      {...(postMedia === undefined ? {} : { postMedia })}
      {...(replyMedia === undefined ? {} : { replyMedia })}
      replyTarget={replyTarget === null ? null : { id: replyTarget.id,
        authorName: forumPublicAuthorName(replyTarget.author.display_name, replyTarget.author.id), excerpt: replyTarget.body }}
      highlightedReplyId={state.activity?.highlightedCommentId ?? null}
      {...(state.config?.capabilities.comment_replies !== true || commands.setReplyTarget === undefined ? {} : {
        onSelectReply: (id: string) => { if (state.selectedPostId !== null) commands.setReplyTarget?.(state.selectedPostId, id) },
        onCancelReply: () => { if (state.selectedPostId !== null) commands.setReplyTarget?.(state.selectedPostId, null) },
      })}
      {...(state.config?.capabilities.my_activity !== true || commands.openHistoryComment === undefined ? {} : {
        onOpenHistoryComment: (postId: string, commentId: string) => { commands.openHistoryComment?.(postId, commentId) },
      })}
      onOpenPostComposer={openComposer}
      onClosePostComposer={closeComposer}
      onStartPost={commands.startPost} onOpenPost={commands.openPost} onBack={commands.closePost}
      onRefresh={commands.refresh} onLoadMore={loadMore}
      onLoadMoreReplies={loadMoreReplies}
      onChangePost={changePost}
      onSubmitPost={submitPost}
      onCheckPost={checkPost}
      onChangeReply={changeReply}
      onSubmitReply={submitReply}
      onCheckReply={checkReply}
      onToggleLike={toggleLike}
      onCheckLike={checkLike} t={t} />
  </div>
}
