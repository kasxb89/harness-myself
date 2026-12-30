import type { ProductEvent } from '@deepseek-ai/dsh-client-product-analytics/types'
/** Native welcome operations using the shared Web authentication and RPC APIs. */

import { randomUUID } from 'node:crypto'
import type { DesktopActivitySample } from './client-activity.ts'
import { desktopAccountBackend, type DesktopAccountBackend } from './account-backend.ts'
import { DesktopWelcomeUnavailableError, fetchDesktopWelcome, type WelcomeSessionIssue } from './welcome-session.ts'

/** Metadata needed before the native entry or workspace becomes visible. */
export interface WelcomeState {
  readonly loggedIn: boolean
  /** Legacy onboarding fields; manual provider-key entry is disabled in the product. */
  readonly hasApiKey: false
  readonly writable: false
  readonly localePreference: string | null
  /** Present when login validity is unknown; `loggedIn` remains false until a verified read. */
  readonly sessionIssue?: WelcomeSessionIssue
  /** Effective Host theme preference; absent or invalid optional theme settings use system appearance. */
  readonly themePreference: 'light' | 'dark' | 'system'
}

/** Narrow operations available to the native welcome flow. */
export interface DesktopWelcomeBackend {
  /** Cancel in-flight native reads before Host teardown. */
  dispose(): void
  /** @returns the current Host policy; every read observes live configuration. */
  analyticsEnabled(): Promise<boolean>
  readonly account: DesktopAccountBackend
  /** @param sample - native high-level presence, without identity or content. @param signal - bounded local transport lifetime. */
  activity(sample: DesktopActivitySample, signal: AbortSignal): Promise<void>
  /** @param event - desktop-owned fields. @returns after local Host intake. */
  report(event: ProductEvent): Promise<void>
  /** @returns Product phone-session status and the shared language and theme preferences, without credential values. */
  read(): Promise<WelcomeState>
  /** @returns The saved UI language without account or provider requests. */
  readLocalePreference(): Promise<string | null>
  /**
   * @param apiKey - User-entered official provider key.
   * @returns A safe write outcome without provider diagnostics.
   */
  save(apiKey: string): Promise<{ ok: boolean }>
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Connect the native HTTP client to the Desktop Host; every request sends `cookie` explicitly and uses no cookie jar.
 * @param hostUrl - URL of the running Desktop Host; only its origin is used.
 * @param cookie - Desktop-private authentication header for this owned Host.
 * @param send - HTTP client for Host requests.
 * @returns metadata reads and write-only credential operations over standard RPC.
 */
export function connectDesktopWelcome(
  hostUrl: string,
  cookie: string,
  send: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): DesktopWelcomeBackend {
  const origin = new URL(hostUrl).origin
  const lifetime = new AbortController()
  const invoke = async (
    request: { namespace: string; method: string; args: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<unknown> => {
    const rpcId = randomUUID()
    const method = `${request.namespace}/${request.method}`
    const response = await fetchDesktopWelcome(send, new URL(`/api/${method}`, origin).href, {
      method: 'POST', redirect: 'error', signal: signal === undefined ? lifetime.signal : AbortSignal.any([signal, lifetime.signal]),
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: request.args } }),
    })
    if (!response.ok) {
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw new DesktopWelcomeUnavailableError(response.status === 408 || response.status === 504 ? 'timeout'
          : response.status === 429 ? 'rate_limited' : 'host_unavailable')
      }
      throw new Error('desktop welcome: Web request failed')
    }
    let envelope: unknown
    try { envelope = await response.json() }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('desktop welcome: Web RPC failed')
      throw new DesktopWelcomeUnavailableError(error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name) ? 'timeout' : 'network')
    }
    if (!record(envelope) || envelope.type !== 'server-response' || envelope.rpcId !== rpcId
      || !record(envelope.result) || envelope.result.ok !== true) {
      throw new Error('desktop welcome: Web RPC failed')
    }
    return envelope.result.value
  }
  const account = desktopAccountBackend(origin, invoke, cookie)
  const settingsAndReference = async () => {
    const settings = await invoke({ namespace: 'settings', method: 'describe', args: {} })
    if (!record(settings) || !Array.isArray(settings.namespaces)) throw new Error('desktop welcome: missing settings namespaces')
    const official: unknown = settings.namespaces.find((item: unknown) => record(item) && item.ns === 'llm-deepseek')
    if (official === undefined) return { settings: { namespaces: settings.namespaces }, ref: undefined }
    if (!record(official) || !record(official.value) || typeof official.value.apiKeyEnv !== 'string') {
      throw new Error('desktop welcome: missing official DeepSeek credential reference')
    }
    return { settings: { namespaces: settings.namespaces }, ref: official.value.apiKeyEnv }
  }
  const localePreference = (namespaces: unknown[]): string | null => {
    const locale: unknown = namespaces.find((item: unknown) => record(item) && item.ns === 'locale')
    if (!record(locale) || !record(locale.value)
      || (locale.value.preference !== undefined && typeof locale.value.preference !== 'string')) {
      throw new Error('desktop welcome: invalid locale preference')
    }
    return locale.value.preference ?? null
  }
  const themePreference = (namespaces: unknown[]): WelcomeState['themePreference'] => {
    const theme = namespaces.find(item => record(item) && item.ns === 'ui-theme')
    if (theme === undefined) return 'system'
    const preference = record(theme) && record(theme.value) ? theme.value.preference : undefined
    if (preference === 'light' || preference === 'dark' || preference === 'system') return preference
    console.warn('desktop appearance: invalid Host theme preference; using system appearance')
    return 'system'
  }
  const preferences = async () => {
    const settings = await invoke({ namespace: 'settings', method: 'describe', args: {} })
    if (!record(settings) || !Array.isArray(settings.namespaces)) throw new Error('desktop welcome: missing settings namespaces')
    return { preference: localePreference(settings.namespaces), theme: themePreference(settings.namespaces) }
  }
  const readLocalePreference = async (): Promise<string | null> => (await preferences()).preference
  const read = async (): Promise<WelcomeState> => {
    let preference: string | null = null
    let theme: WelcomeState['themePreference'] = 'system'
    try { ({ preference, theme } = await preferences()) }
    catch (error) { if (!(error instanceof DesktopWelcomeUnavailableError)) throw error }
    const unavailable = (sessionIssue: WelcomeSessionIssue): WelcomeState => ({
      loggedIn: false, hasApiKey: false, writable: false, localePreference: preference, themePreference: theme, sessionIssue,
    })
    let response: Response
    try {
      response = await fetchDesktopWelcome(send, new URL('/credits/api/session', origin).href, {
        headers: { cookie }, redirect: 'error', signal: lifetime.signal,
      })
    } catch (error) {
      if (error instanceof DesktopWelcomeUnavailableError) return unavailable(error.reason)
      throw error
    }
    if (!response.ok) {
      if (response.status === 408 || response.status === 504) return unavailable('timeout')
      if (response.status === 429) return unavailable('rate_limited')
      if (response.status >= 500) return unavailable('host_unavailable')
      throw new Error('desktop welcome: product session request failed')
    }
    let session: unknown
    try { session = await response.json() }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('desktop welcome: invalid product session')
      return unavailable(error instanceof DOMException && ['TimeoutError', 'AbortError'].includes(error.name) ? 'timeout' : 'network')
    }
    if (record(session) && session.ok === false && session.code === 'ACCOUNT_STORAGE_UNAVAILABLE'
      && session.signedIn === undefined && session.liveness === 'unknown' && record(session.failure)
      && session.failure.reason === 'storage' && session.failure.stage === 'account-read') {
      return unavailable('storage')
    }
    if (!record(session) || typeof session.signedIn !== 'boolean') throw new Error('desktop welcome: invalid product session')
    if (session.ok === false && typeof session.code === 'string'
      && ['ACCOUNT_UNAVAILABLE', 'ACCOUNT_AUTH_REQUIRED', 'ACCOUNT_ACCESS_DENIED', 'ACCOUNT_RATE_LIMITED',
        'ACCOUNT_TIMEOUT', 'ACCOUNT_NETWORK_ERROR', 'ACCOUNT_INVALID_RESPONSE', 'ACCOUNT_STORAGE_UNAVAILABLE'].includes(session.code)
      && session.signedIn && session.liveness === 'unknown') {
      let issue: WelcomeSessionIssue = 'account_unavailable'
      if (session.failure !== undefined) {
        const failure = session.failure
        const reasons: readonly string[] = ['network', 'timeout', 'rate_limited', 'upstream_unavailable', 'upstream_rejected',
          'protocol', 'identity_mismatch', 'renewal_unavailable', 'storage']
        if (!record(failure) || typeof failure.reason !== 'string' || !reasons.includes(failure.reason)
          || !['account-read', 'renewal'].includes(String(failure.stage))
          || (failure.status !== undefined
            && (!Number.isInteger(failure.status) || Number(failure.status) < 100 || Number(failure.status) > 599))) {
          throw new Error('desktop welcome: invalid product session failure')
        }
        issue = failure.reason as WelcomeSessionIssue
      }
      return unavailable(issue)
    }
    if (session.ok !== true || (session.signedIn && session.liveness !== undefined && session.liveness !== 'verified')) {
      throw new Error('desktop welcome: invalid product session')
    }
    return {
      loggedIn: session.signedIn,
      hasApiKey: false,
      writable: false,
      localePreference: preference,
      themePreference: theme,
    }
  }
  return {
    dispose() { lifetime.abort() },
    account,
    read,
    async activity(sample, signal) {
      const response = await send(new URL('/credits/api/activity', origin).href, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, lifetime.signal]),
        headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(sample),
      })
      await response.body?.cancel()
      if (!response.ok) throw new Error('desktop activity: Host unavailable')
    },
    async analyticsEnabled() {
      const enabled = await invoke({ namespace: 'productAnalytics', method: 'enabled', args: {} }, AbortSignal.timeout(1000))
      if (typeof enabled !== 'boolean') throw new Error('desktop analytics: invalid collection policy')
      return enabled
    },
    async report(event) { await invoke({ namespace: 'productAnalytics', method: 'report', args: { event } }, AbortSignal.timeout(1000)) },
    readLocalePreference,
    async save(apiKey) {
      if (!/^[\x21-\x7e]+$/.test(apiKey)) return { ok: false }
      try {
        const { ref } = await settingsAndReference()
        if (ref === undefined) return { ok: false }
        await invoke({ namespace: 'credentials', method: 'set', args: { ref, value: apiKey } })
        return { ok: true }
      } catch {
        // Provider diagnostics may contain credentials; the native form owns failure copy.
        return { ok: false }
      }
    },
  }
}
