/** Private demand navigation and account-owned human-engineer conversations. */
import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-credits/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { createDemandController } from './controller.ts'
import { createCommunityController } from './community-controller.ts'
import { createForumController } from './forum-controller.ts'
import { createShowcaseController } from './showcase-controller.ts'
import { DemandPage } from './DemandPage.tsx'
import { DemandPanelIcon } from './DemandPanelIcon.tsx'
import { ja, es, fr, de, ru, pt, en, NS, zh, type DemandLocaleKey } from './locales.ts'
import type { DemandWorkspaceFace } from './types.ts'
import { type Config, DEMANDS_CONFIG_GLOBAL, publicDemandConfig } from '../config.ts'

// Browser Loader has no Host options; defaults must be applied after its public bootstrap is merged.
export type { Config } from '../config.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Human-engineer catalog, demand chat and delivery copy. */
    demands: DemandLocaleKey
  }
}

const PANEL_ID = 'demands' as MainPanelId

/** Runtime dependencies retain the existing shared product login. */
export const inject = ['slots', 'locale', 'layout', 'creditsSession']

/**
 * Register the demand page and enabled sidebar entry without changing AI sessions.
 * @param ctx - Client composition with the shared account, locale and slot services.
 * @param config - Validated carrier timeouts and refresh cadence.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const page = globalThis as Partial<Record<typeof DEMANDS_CONFIG_GLOBAL, unknown>>
  const bootstrap = publicDemandConfig(page[DEMANDS_CONFIG_GLOBAL] ?? {})
  // With no volatile Host fields the loader supplies an empty proxy. Property reads on the
  // proxy synthesize references, so take only actual local options before applying the defaults.
  const local = { ...config }
  const resolved = publicDemandConfig({
    enabled: local.enabled ?? bootstrap.enabled,
    requestTimeoutMs: local.requestTimeoutMs ?? bootstrap.requestTimeoutMs,
    uploadTimeoutMs: local.uploadTimeoutMs ?? bootstrap.uploadTimeoutMs,
    foregroundPollMs: local.foregroundPollMs ?? bootstrap.foregroundPollMs,
    backgroundPollMs: local.backgroundPollMs ?? bootstrap.backgroundPollMs,
    listPollMs: local.listPollMs ?? bootstrap.listPollMs,
    showcaseItems: local.showcaseItems ?? bootstrap.showcaseItems,
  })
  const t = ctx.locale.bind(NS)
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-demands: dictionaries')
  const { start, dispose, setVisible, ...face } = createDemandController(ctx.creditsSession, resolved, {
    translate: t,
    openLogin: () => { ctx.layout.selectPanel('credits' as MainPanelId) },
  })
  const { start: startCommunity, dispose: disposeCommunity, setVisible: setCommunityVisible,
    hooks: communityHooks, ...community } = createCommunityController(ctx.creditsSession, resolved)
  const { start: startForum, dispose: disposeForum, setVisible: setForumVisible,
    hooks: forumHooks, ...forum } = createForumController(ctx.creditsSession, resolved)
  const { start: startShowcases, dispose: disposeShowcases, hooks: showcaseHooks, ...showcases } = createShowcaseController(resolved)
  let workspaceView: Parameters<DemandWorkspaceFace['setWorkspaceView']>[0] = 'other'
  const visibility = (): void => {
    const foreground = ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_ID
      && document.visibilityState !== 'hidden' && document.hasFocus()
    setVisible(foreground && (workspaceView === 'legacy' || workspaceView === 'community'))
    setCommunityVisible(foreground && workspaceView === 'community')
    setForumVisible(foreground && workspaceView === 'forum')
  }
  const setWorkspaceView: DemandWorkspaceFace['setWorkspaceView'] = (view) => { workspaceView = view; visibility() }
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS,
    inject: () => ({ ...face, hooks: { ...face.hooks, ...communityHooks, ...forumHooks, ...showcaseHooks }, community, forum, showcases,
      setWorkspaceView, showcaseItems: resolved.showcaseItems }),
  }, DemandPage))
  if (resolved.enabled) ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 35, label: () => t('panelLabel'), locale: NS,
    inject: () => ({ hooks: forumHooks }),
  }, DemandPanelIcon))
  ctx.effect(() => {
    const stop = start()
    const stopCommunity = startCommunity()
    const stopForum = startForum()
    let stopShowcases: (() => void) | undefined
    const reconcileShowcases = (): void => {
      const session = ctx.creditsSession.getSnapshot().session
      if (session?.signedIn === true && session.account !== undefined
        && typeof session.accountOwner === 'string' && /^[a-f\d]{64}$/u.test(session.accountOwner)) {
        stopShowcases ??= startShowcases()
      } else {
        stopShowcases?.()
        stopShowcases = undefined
      }
    }
    const unsubscribeAccount = ctx.creditsSession.subscribe(reconcileShowcases)
    reconcileShowcases()
    const unsubscribe = ctx.layout.panelInfo.subscribe(visibility)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('focus', visibility)
    window.addEventListener('blur', visibility)
    visibility()
    return async () => {
      unsubscribe()
      unsubscribeAccount()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('focus', visibility)
      window.removeEventListener('blur', visibility)
      stop()
      stopCommunity()
      stopForum()
      stopShowcases?.()
      await Promise.all([dispose(), disposeCommunity(), disposeForum(), disposeShowcases()])
    }
  }, 'ui-demands: account-bound message and upload lifecycle')
}
