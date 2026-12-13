/** Read the released account and task files after a Desktop upgrade and a second Host start. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include from '@deepseek-ai/cordis-plugin-include'
import Loader, { type ModuleLoaderV2 } from '@deepseek-ai/cordis-plugin-loader'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import * as Credits from '../src/index.ts'
import { mountOwner, ownerFetch } from './fixtures/owner.ts'
import { previousAccount } from './fixtures/yunshu-021-account.ts'

async function readThroughHost(root: string, backend: string, account: ReturnType<typeof previousAccount>) {
  const ctx = new Context()
  try {
    const config = join(root, 'cordis.yml')
    await writeFile(config, JSON.stringify([
      { name: '@deepseek-ai/dsh-host-webserver', config: { host: '127.0.0.1', port: 0 } },
      { name: '@deepseek-ai/dsh-system-prompt' }, { name: '@deepseek-ai/dsh-tools' },
      { name: '@deepseek-ai/dsh-credits-index', config: { newApiBaseUrl: backend } },
    ]))
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/dsh-host-webserver', WebServer], ['@deepseek-ai/dsh-system-prompt', SystemPrompt],
      ['@deepseek-ai/dsh-tools', Tools], ['@deepseek-ai/dsh-credits-index', Credits],
    ])
    ctx.loader.internal = {
      version: 'v2',
      async import(...[specifier]: Parameters<ModuleLoaderV2['import']>) {
        if (!modules.has(specifier)) throw new Error('Unexpected fixture module: ' + specifier)
        return modules.get(specifier)
      },
    } as NonNullable<typeof ctx.loader.internal>
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
    await ctx.loader.await()
    await mountOwner(ctx, root)
    const api = ctx.webServer.getOrigin() + '/credits/api/'
    const get = async (path: string): Promise<unknown> => {
      const response = await ownerFetch(ctx, api + path)
      expect(response.status).toBe(200)
      const body = await response.text()
      expect(body).not.toMatch(/fixture-(access|refresh|relay|login)-/)
      return JSON.parse(body)
    }
    const { session, accountOwner, scope, successor, operations } = account
    expect(await get('session')).toMatchObject({
      ok: true, statePath: join(root, 'plugin-data', 'credits', 'session.json'),
      payload: { signedIn: true, liveness: 'verified', account: session.account, expiresAt: session.expiresAt, accountOwner },
    })
    expect(await get('media/preferences')).toMatchObject({
      ok: true, accountOwner, payload: { scope, image: successor.image, video: successor.video },
    })
    expect(await get('media-v2/operations')).toEqual({ success: true, data: { operations } })
  } finally { await ctx.fiber.dispose() }
}

it('keeps a 0.2.1 login and only its active media records across two Host starts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yunshu-upgrade-'))
  const calls: string[] = []
  const upstream = createServer((request, response) => {
    calls.push(String(request.method) + ' ' + String(request.url))
    response.setHeader('content-type', 'application/json')
    if (request.method === 'GET' && request.url === '/harness/api/user/self'
      && request.headers.authorization === 'Bearer fixture-access-81021') {
      response.end(JSON.stringify({ success: true, data: { id: 81021, quota: 1000, group: 'default' } }))
      return
    }
    response.writeHead(404).end('{}')
  })
  vi.stubEnv('DSH_HOME', root)
  try {
    await new Promise<void>((resolve, reject) => {
      upstream.once('error', reject)
      upstream.listen(0, '127.0.0.1', resolve)
    })
    const address = upstream.address()
    if (address === null || typeof address === 'string') throw new Error('No loopback listener')
    const backend = 'http://127.0.0.1:' + String(address.port) + '/harness'
    const account = previousAccount(backend, '81021', 'fixture-login-a')
    const other = previousAccount(backend, '81022', 'fixture-login-b')
    const stale = previousAccount(backend, '81021', 'fixture-login-before-rotation')
    const files = new Map([...account.files, ...other.files])
    for (const [file, bytes] of stale.files) if (file.startsWith(stale.directory + '/')) files.set(file, bytes)
    files.set('session.json', JSON.stringify(account.session, null, 2) + '\n')
    const state = join(root, 'plugin-data', 'credits')
    for (const [file, bytes] of files) {
      const path = join(state, file)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
    }
    for (let boot = 0; boot < 2; ++boot) {
      await readThroughHost(root, backend, account)
      for (const [file, bytes] of files) expect(await readFile(join(state, file), 'utf8')).toBe(bytes)
    }
    expect(calls).toEqual(['GET /harness/api/user/self', 'GET /harness/api/user/self'])
  } finally {
    vi.unstubAllEnvs()
    upstream.closeAllConnections()
    try {
      if (upstream.listening) await new Promise<void>((resolve, reject) => {
        upstream.close((error) => { if (error === undefined) resolve(); else reject(error) })
      })
    } finally { await rm(root, { recursive: true, force: true }) }
  }
})
