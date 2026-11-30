/** Explicit account prerequisite for keyless sidebar scenarios; no fixture starts at import. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright'
import { expect, vi } from 'vitest'
import type { StoredSession } from '../../../packages/host/credits-index/src/session-refresh.ts'

/** Local account requests need no Cordis Host declarations in the browser test program. */
interface AccountFixtureHost {
  readonly baseUrl: string
  /** @param path Local account route. @returns The ordinary Host response. */
  hostFetch(path: string): Promise<Response>
}

/** One file-owned account and egress guard, shared only by that file's explicitly opted-in Hosts. */
export interface ProductAccountFixture {
  /** Extra overlay for this owned account and the existing Office telemetry switch. */
  readonly overlayPath: string
  /** @param origin Newly bound local Host origin, before its first authentication request. */
  readonly allowHostOrigin: (origin: string) => void
  /** @param scaffold Owned Host whose normal account read must verify this account without changing model selection. */
  verifySession(scaffold: AccountFixtureHost): Promise<void>
  /**
   * @param page Owned page, before navigation and any explicit locally fulfilled resource routes.
   * @param scaffold Its local Host.
   */
  guardPage(page: Page, scaffold: AccountFixtureHost): Promise<void>
  /** Close only after this file's Hosts; retain unexpected-request failures and dispose every owned resource. */
  close(): Promise<void>
}

/**
 * Prepare an isolated synthetic sign-in without a relay credential, model route, refresh or real account.
 * @param name Lowercase filename label for sanitized, gitignored observations.
 * @returns An explicit owner; callers register each Host origin and close it after every Host.
 */
export async function createProductAccountFixture(name: string): Promise<ProductAccountFixture> {
  if (!/^[a-z0-9-]{1,64}$/u.test(name)) throw new Error('Product account fixture requires a bounded filename label')
  let root: string | undefined
  let server: ReturnType<typeof createServer> | undefined
  let restoreFetch: (() => void) | undefined
  let closed = false
  const unexpectedRequests: string[] = [], unavailablePublicationReads: string[] = []
  const allowedOrigins = new Set<string>(), guardedPages = new WeakSet<Page>()
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    const failures: unknown[] = []
    const evidence = fileURLToPath(new URL('../../../.artifacts/product-account-fixture/', import.meta.url))
    await mkdir(evidence, { recursive: true }).then(() => writeFile(join(evidence, `${name}-${process.pid}.json`),
      JSON.stringify({ unavailablePublicationReads, unexpectedRequests }, null, 2) + '\n'))
      .catch((error: unknown) => failures.push(error))
    if (server !== undefined) {
      const owned = server
      await new Promise<void>((resolve, reject) => {
        owned.close((error) => { if (error === undefined) resolve(); else reject(error) })
        owned.closeAllConnections()
      }).catch((error: unknown) => failures.push(error))
    }
    try { restoreFetch?.() } catch (error) { failures.push(error) }
    if (root !== undefined) await rm(root, { recursive: true, force: true }).catch((error: unknown) => failures.push(error))
    try { expect(unexpectedRequests).toEqual([]) } catch (error) { failures.push(error) }
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'Product account fixture cleanup failed')
  }
  try {
    root = await mkdtemp(join(tmpdir(), `dsh-${name}-account-`))
    const state = join(root, 'credits')
    await mkdir(state, { mode: 0o700 })
    const accessToken = `synthetic-${name}-access`
    const unavailablePublications = new Set([
      '/harness/api/creation/content', '/harness/api/product/demand-showcases/config',
      '/harness/api/product/demands/config', '/harness/api/product/community-demands/config', '/harness/api/product/forum/config',
    ])
    server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname, method = request.method ?? 'GET'
      response.setHeader('content-type', 'application/json')
      const answer = (data: object): void => { response.end(JSON.stringify({ success: true, data })) }
      if (method === 'GET' && path === '/harness/api/status') {
        answer({ quota_per_unit: 500_000, usd_exchange_rate: 6.7138, announcements_enabled: false }); return
      }
      if (method === 'GET' && path === '/harness/api/client-announcements') {
        answer({ schema_version: 1, content_format: 'plain_text', top_banner_enabled: false,
          announcements_enabled: false, announcements: [] }); return
      }
      // These optional publications are absent from this local account backend.
      if (method === 'GET' && unavailablePublications.has(path)) {
        unavailablePublicationReads.push(path)
        response.statusCode = 404; response.end(JSON.stringify({ success: false })); return
      }
      if (request.headers.authorization !== `Bearer ${accessToken}`) {
        unexpectedRequests.push(`${method} ${path}: missing synthetic account authorization`)
        response.statusCode = 401; response.end(JSON.stringify({ success: false })); return
      }
      if (method === 'GET' && path === '/harness/api/user/self') {
        answer({ id: 7, username: `${name}-fixture`, group: 'default', quota: 500_000 }); return
      }
      if (method === 'GET' && path === '/harness/api/user/onboarding-survey') {
        answer({ schema_version: 2, survey_id: 'product-use-v1', config_revision: '0'.repeat(64),
          eligible: false, status: 'not_eligible', options: [{ id: 'office', label: '办公', label_en: 'Office' }],
          max_selections: 1, max_notes_length: 1000, selected_option_ids: [], notes: '',
          registered_at: 0, submitted_at: 0, deferred_at: 0 }); return
      }
      if (method === 'GET' && path === '/harness/api/log/self') { answer({ total: 0, items: [] }); return }
      if (method === 'POST' && path === '/harness/api/client-activity/heartbeat') {
        request.resume()
        answer({ server_time: Math.floor(Date.now() / 1000), heartbeat_interval_seconds: 60 }); return
      }
      unexpectedRequests.push(`${method} ${path}`)
      response.statusCode = 404; response.end(JSON.stringify({ success: false }))
    })
    const owned = server
    await new Promise<void>((resolve, reject) => { owned.once('error', reject); owned.listen(0, '127.0.0.1', resolve) })
    const address = owned.address()
    if (address === null || typeof address === 'string') throw new Error('Product account fixture must bind loopback')
    const base = `http://127.0.0.1:${address.port}/harness`, expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    const session: StoredSession = { token: `synthetic-${name}-session`, backendBaseUrl: base, expiresAt,
      account: { id: '7', phone: '+8613800000000' }, upstream: { token: accessToken, expiresAt } }
    await writeFile(join(state, 'session.json'), JSON.stringify(session), { mode: 0o600 })
    const overlayPath = join(root, 'account.patch.yml')
    await writeFile(overlayPath, JSON.stringify([
      { id: 'credits-index', config: { newApiBaseUrl: base, stateDir: state, baseUrl: '', bridgeBaseUrl: '' } },
      { id: 'univer', config: { telemetry: false } },
    ]))
    allowedOrigins.add(new URL(base).origin)
    const fetch = globalThis.fetch
    const guardedFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (!allowedOrigins.has(url.origin)) {
        unexpectedRequests.push(`Host fetch ${url.origin}`)
        throw new Error('Product account fixture blocked an external Host request')
      }
      return await fetch(input, init)
    })
    restoreFetch = () => { guardedFetch.mockRestore() }
    return {
      overlayPath,
      allowHostOrigin: (origin) => {
        const url = new URL(origin)
        if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.origin !== origin) {
          throw new Error('Product account fixture accepts only owned loopback Host origins')
        }
        allowedOrigins.add(origin)
      },
      verifySession: async (scaffold) => {
        const response = await scaffold.hostFetch('/credits/api/session')
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ ok: true, signedIn: true, liveness: 'verified', account: { id: '7' } })
      },
      guardPage: async (page, scaffold) => {
        if (guardedPages.has(page)) return
        guardedPages.add(page)
        const hostOrigin = new URL(scaffold.baseUrl).origin
        await page.route('**/*', async (route) => {
          const url = new URL(route.request().url())
          if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== hostOrigin) {
            unexpectedRequests.push(`Browser request ${url.origin}`)
            await route.abort('blockedbyclient'); return
          }
          await route.continue()
        })
      },
      close,
    }
  } catch (error) {
    try { await close() } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Product account fixture setup failed and cleanup was incomplete')
    }
    throw error
  }
}
