/** Temporary local invalidation failures preserve an unknown login and native recovery. */
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { mountOwner, ownerFetch } from './fixtures/owner.ts'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as fileSystem from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import Tools from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { connectDesktopWelcome } from '../../../../apps/desktop/src/welcome-backend.ts'
import * as Credits from '../src/index.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile), rename: vi.fn(actual.rename) }
})

async function fixture(onOrderCreated?: () => void, defaultRequestTimeout = false) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-session-read-storage-'))
  const context = new Context()
  const upstreamCalls: string[] = []
  const source = createServer((request, response) => {
    upstreamCalls.push(request.url ?? '/')
    response.setHeader('content-type', 'application/json')
    if (request.url?.endsWith('/api/user/wechat/native') === true && request.method === 'POST') {
      onOrderCreated?.()
      response.end(JSON.stringify({ success: true, data: { out_trade_no: 'FIXTURE202612300001', amount: 1,
        quota: 50_000, expires_at: Math.floor(Date.now() / 1000) + 60, code_url: 'weixin://fixture/order' } }))
      return
    }
    if (request.url?.includes('/api/user/wechat/order?out_trade_no=FIXTURE202612300001') === true) {
      response.end(JSON.stringify({ success: true, data: { out_trade_no: 'FIXTURE202612300001',
        amount: 1, quota: 50_000, status: 'pending' } }))
      return
    }
    response.end(JSON.stringify({ success: true, data: request.url?.endsWith('/api/user/self') === true
      ? { id: 7, quota: 500_000, used_quota: 0, group: 'default' }
      : { quota_per_unit: 500_000, usd_exchange_rate: 7.3 } }))
  })
  onTestFinished(async () => {
    await context.fiber.dispose()
    source.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      source.close((error) => { if (error === undefined) resolve(); else reject(error) })
    })
    await rm(root, { recursive: true, force: true })
  })
  await new Promise<void>(resolve => source.listen(0, '127.0.0.1', resolve))
  const address = source.address()
  if (address === null || typeof address === 'string') throw new Error('Fixture upstream did not listen')
  const api = `http://127.0.0.1:${String(address.port)}/harness`
  const stateDir = join(root, 'credits')
  await mkdir(stateDir)
  const file = join(stateDir, 'session.json')
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, JSON.stringify([
    { name: '@deepseek-ai/dsh-host-webserver', config: { host: '127.0.0.1', port: 0 } },
    { name: '@deepseek-ai/dsh-system-prompt' }, { name: '@deepseek-ai/dsh-tools' },
    { name: '@deepseek-ai/dsh-credits-index', config: { stateDir, newApiBaseUrl: api,
      ...defaultRequestTimeout ? {} : { timeoutMs: 20 }, refreshRetryBaseDelayMs: 1 } },
  ]))
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(PersistedSessionDataService)
  await context.plugin(SessionProjectionRegistry)
  await context.plugin(NativeToolRegistry)
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@deepseek-ai/dsh-host-webserver', WebServer], ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
    ['@deepseek-ai/dsh-tools', Tools], ['@deepseek-ai/dsh-credits-index', Credits],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(...[specifier]: Parameters<ModuleLoaderV2['import']>) {
      if (!modules.has(specifier)) throw new Error(`Unexpected fixture module: ${specifier}`)
      return modules.get(specifier)
    },
  } as NonNullable<typeof context.loader.internal>
  await context.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
  await context.loader.await()
  const cookie = await mountOwner(context, root)
  const base = `http://127.0.0.1:${String(context.webServer.port)}`
  const native = connectDesktopWelcome(base, cookie, async (input, init) => {
    expect(new Headers(init?.headers).get('cookie')).toBe(cookie)
    if (new URL(input).pathname === '/credits/api/session') return await ownerFetch(context, input, init)
    if (init?.method !== 'POST') return new Response('fixture')
    if (typeof init.body !== 'string') throw new Error('Expected a native RPC JSON body')
    const request = JSON.parse(init.body) as { rpcId: string }
    return Response.json({ type: 'server-response', rpcId: request.rpcId,
      result: { ok: true, value: { namespaces: [{ ns: 'locale', value: {} }] } } })
  })
  onTestFinished(() => { native.dispose() })
  return { context, api, file, base, native, upstreamCalls }
}

it.each(['EACCES', 'EIO', 'invalid-json', 'invalid-document', 'incomplete-document', 'invalid-expiry', 'empty-expiry'] as const)(
  'contains %s session reads without signing out, changing credentials, or sending authenticated work', async (fault) => {
    const app = await fixture(undefined, true)
    const session = { token: 'fixture-local-login', backendBaseUrl: app.api,
      expiresAt: '9999-01-01T00:00:00Z', account: { id: '7', phone: '***0000' },
      upstream: { token: 'fixture-management-access', expiresAt: '9999-01-01T00:00:00Z' },
      relay: { key: 'sk-fixture-relay' } }
    const saved = JSON.stringify(session)
    await writeFile(app.file, saved)
    const initial: unknown = await (await ownerFetch(app.context, app.base + '/credits/api/session')).json()
    expect(initial, JSON.stringify(initial)).toMatchObject({
      ok: true, signedIn: true, liveness: 'verified', account: { id: '7' } })
    let document = saved
    if (fault === 'invalid-json') document = '{"token":'
    else if (fault === 'invalid-document') document = '["invalid"]'
    else if (fault === 'incomplete-document') document = '{"token":"fixture-local-login"}'
    else if (fault === 'invalid-expiry') document = JSON.stringify({ ...session, expiresAt: 'not-a-date' })
    else if (fault === 'empty-expiry') document = JSON.stringify({ ...session, expiresAt: '' })
    await writeFile(app.file, document)
    const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
    const disk = vi.mocked(fileSystem.readFile)
    const read = disk.getMockImplementation()
    if (read === undefined) throw new Error('Expected the real filesystem implementation')
    let unavailable = fault === 'EACCES' || fault === 'EIO'
    disk.mockImplementation(async (path, options) => {
      if (path === app.file && unavailable) throw Object.assign(new Error('private filesystem detail'), { code: fault })
      return await read(path, options)
    })
    onTestFinished(() => { disk.mockImplementation(read) })
    const calls = app.upstreamCalls.length
    const response = await ownerFetch(app.context, app.base + '/credits/api/session')
    const body: unknown = await response.json()
    expect(response.status).toBe(200)
    expect(body).toMatchObject({ ok: false, code: 'ACCOUNT_STORAGE_UNAVAILABLE', liveness: 'unknown',
      failure: { reason: 'storage', stage: 'account-read' } })
    expect(body).not.toHaveProperty('signedIn')
    expect(JSON.stringify(body)).not.toMatch(/fixture-local-login|fixture-management-access|sk-fixture-relay|private filesystem|EACCES|EIO/)
    const summary = await ownerFetch(app.context, app.base + '/credits/api/summary')
    expect(await summary.json()).toMatchObject({ ok: false, code: 'BALANCE_STORAGE_UNAVAILABLE', balance: null,
      failure: { reason: 'storage', stage: 'account-read' } })
    expect(await app.native.read()).toMatchObject({ loggedIn: false, sessionIssue: 'storage' })
    await expect(app.context.harnessAccount.resolveRelayKey(app.api + '/v1')).rejects.toMatchObject({
      name: 'SessionStorageUnavailableError', code: 'SESSION_STORAGE_UNAVAILABLE' })
    expect(hash(String(await read(app.file, 'utf8')))).toBe(hash(document))
    expect(app.upstreamCalls.slice(calls)).toEqual([])
    unavailable = false
    if (document !== saved) await writeFile(app.file, saved)
    const recovered: unknown = await (await ownerFetch(app.context, app.base + '/credits/api/session')).json()
    expect(recovered, JSON.stringify(recovered)).toMatchObject({
      ok: true, signedIn: true, liveness: 'verified', account: { id: '7' } })
    expect(hash(String(await read(app.file, 'utf8')))).toBe(hash(saved))
    expect(app.upstreamCalls.every(path => !/\/v1\/|\/user\/auth\/(?:refresh|logout)/u.test(path))).toBe(true)
  },
)

it('preserves the accepted recharge ownership check and reads only the original order after storage recovers', async () => {
  let unreadable = false
  const app = await fixture(() => { unreadable = true }, true)
  const saved = JSON.stringify({ token: 'fixture-local-login', backendBaseUrl: app.api,
    expiresAt: '9999-01-01T00:00:00Z', account: { id: '7', phone: '***0000' },
    upstream: { token: 'fixture-management-access', expiresAt: '9999-01-01T00:00:00Z' },
    relay: { key: 'sk-fixture-relay' } })
  await writeFile(app.file, saved)
  const signedIn: unknown = await (await ownerFetch(app.context, app.base + '/credits/api/session')).json()
  if (signedIn === null || typeof signedIn !== 'object' || !('accountOwner' in signedIn)
    || typeof signedIn.accountOwner !== 'string') throw new Error('Expected the original synthetic account owner')
  const owner = signedIn.accountOwner
  const disk = vi.mocked(fileSystem.readFile)
  const read = disk.getMockImplementation()
  if (read === undefined) throw new Error('Expected the real filesystem implementation')
  disk.mockImplementation(async (path, options) => {
    if (path === app.file && unreadable) throw Object.assign(new Error('private filesystem detail'), { code: 'EIO' })
    return await read(path, options)
  })
  onTestFinished(() => { disk.mockImplementation(read) })
  const created = await ownerFetch(app.context, app.base + '/credits/api/recharge/wechat', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount: 1,
      expected_account_id: '7', expected_account_owner: owner }) })
  const result: unknown = await created.json()
  expect(result, JSON.stringify(result)).toMatchObject({ ok: false, code: 'ACCOUNT_CHANGED' })
  expect(await read(app.file, 'utf8')).toBe(saved)
  expect(app.upstreamCalls.filter(path => path.endsWith('/api/user/wechat/native'))).toHaveLength(1)
  unreadable = false
  const query = new URLSearchParams({ outTradeNo: 'FIXTURE202612300001', expected_account_id: '7', expected_account_owner: owner })
  let orderReadFailure: { name: string } | undefined
  const decode: unknown = Object.getOwnPropertyDescriptor(Response.prototype, 'json')?.value
  if (typeof decode !== 'function') throw new Error('Expected the original response JSON decoder')
  const decoding = vi.spyOn(Response.prototype, 'json').mockImplementation(async function (this: Response) {
    try { const value: unknown = await Reflect.apply(decode, this, []); return value }
    catch (error) {
      if (this.url.includes('/api/user/wechat/order') && error instanceof Error) orderReadFailure = { name: error.name }
      throw error
    }
  })
  onTestFinished(() => { decoding.mockRestore() })
  const original: unknown = await (await ownerFetch(app.context,
    app.base + '/credits/api/recharge/wechat/order?' + query.toString())).json()
  expect(original, JSON.stringify({ original, orderReadFailure, upstreamCalls: app.upstreamCalls })).toMatchObject({ ok: true, account: { id: '7' },
    payload: { out_trade_no: 'FIXTURE202612300001', status: 'pending', amount: 1 } })
  expect(await read(app.file, 'utf8')).toBe(saved)
  expect(app.upstreamCalls.filter(path => path.endsWith('/api/user/wechat/native'))).toHaveLength(1)
  expect(app.upstreamCalls.filter(path => path.includes('/api/user/wechat/order?out_trade_no=FIXTURE202612300001'))).toHaveLength(1)
  expect(app.upstreamCalls.every(path => !/\/v1\/|\/user\/auth\/(?:refresh|logout)/u.test(path))).toBe(true)
})

it('treats only an absent or explicitly cleared session document as signed out', async () => {
  const app = await fixture()
  for (const document of [undefined, '{}\n']) {
    if (document !== undefined) await writeFile(app.file, document)
    expect(await (await ownerFetch(app.context, app.base + '/credits/api/session')).json()).toMatchObject({
      ok: true, signedIn: false, signOutReason: 'no-session' })
  }
})

it.each(['expired', 'different-backend'] as const)('keeps %s login recoverable during local writer contention without exposing or using its credentials', async (mode) => {
  const app = await fixture()
  const saved = JSON.stringify({ token: 'fixture-local-login', backendBaseUrl: mode === 'expired' ? app.api : 'https://different.invalid/harness',
    expiresAt: mode === 'expired' ? '2000-01-01T00:00:00Z' : '9999-01-01T00:00:00Z',
    account: { id: '7', phone: '***0000' }, upstream: { token: 'fixture-management-access', expiresAt: '9999-01-01T00:00:00Z' },
    relay: { key: 'sk-fixture-relay' } })
  await writeFile(app.file, saved)
  // The actual cross-Host lock remains owned until both HTTP and native observations settle.
  await withFileLock(app.file, async () => {
    const response = await ownerFetch(app.context, app.base + '/credits/api/session')
    const body: unknown = await response.json()
    expect(response.status).toBe(200)
    expect(body).toMatchObject({ ok: false, code: 'ACCOUNT_STORAGE_UNAVAILABLE', signedIn: true, liveness: 'unknown',
      failure: { reason: 'storage', stage: 'account-read' },
      payload: { signedIn: true, liveness: 'unknown', failure: { reason: 'storage', stage: 'account-read' } } })
    expect(JSON.stringify(body)).not.toMatch(/fixture-local-login|fixture-management-access|sk-fixture-relay|\.lock|EACCES|EBUSY/)
    expect(await app.native.read()).toMatchObject({ loggedIn: false, sessionIssue: 'storage' })
    await expect(app.context.harnessAccount.resolveRelayKey(app.api + '/v1')).rejects.toMatchObject({ name: 'SessionInvalidationUnavailableError' })
    expect(await readFile(app.file, 'utf8')).toBe(saved)
  })
  // The same explicit read can clear the invalid login after the writer releases it.
  expect(await app.native.read()).toEqual({ loggedIn: false, hasApiKey: false, writable: false, localePreference: null, themePreference: 'system' })
  expect(JSON.parse(await readFile(app.file, 'utf8'))).toEqual({})
  expect(app.upstreamCalls.every(path => !/\/v1\/|\/user\/auth\/refresh/.test(path))).toBe(true)
})

it('contains a failed atomic invalidation write, retains the old document, and clears it only after storage recovers', async () => {
  const app = await fixture()
  const saved = JSON.stringify({ token: 'fixture-local-login', backendBaseUrl: app.api,
    expiresAt: '2000-01-01T00:00:00Z', account: { id: '7', phone: '***0000' },
    upstream: { token: 'fixture-management-access', expiresAt: '9999-01-01T00:00:00Z' } })
  await writeFile(app.file, saved)
  const publish = vi.mocked(fileSystem.rename)
  const rename = publish.getMockImplementation()
  if (rename === undefined) throw new Error('Expected the real filesystem implementation')
  publish.mockImplementation(async (source, destination) => {
    if (destination === app.file) throw Object.assign(new Error('private filesystem detail'), { code: 'EACCES' })
    await rename(source, destination)
  })
  onTestFinished(() => { publish.mockImplementation(rename) })
  try {
    expect(await app.native.read()).toMatchObject({ loggedIn: false, sessionIssue: 'storage' })
    await expect(app.context.harnessAccount.resolveRelayKey(app.api + '/v1')).rejects.toMatchObject({ name: 'SessionInvalidationUnavailableError' })
    expect(await readFile(app.file, 'utf8')).toBe(saved)
  } finally { publish.mockImplementation(rename) }
  expect(await app.native.read()).toEqual({ loggedIn: false, hasApiKey: false, writable: false, localePreference: null, themePreference: 'system' })
  expect(JSON.parse(await readFile(app.file, 'utf8'))).toEqual({})
  expect(app.upstreamCalls.every(path => !/\/v1\/|\/user\/auth\/refresh/.test(path))).toBe(true)
})
