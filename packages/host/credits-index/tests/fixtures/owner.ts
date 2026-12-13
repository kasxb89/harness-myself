/** Local test browser with an isolated owner credential and a single trusted origin. */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import LocalCredentials from '@deepseek-ai/dsh-credentials-local'
import { browserCookie, installTokenAuth } from '../../../authentication-token/tests/entry-cookie.ts'

const owners = new WeakMap<Context, { origin: string; cookie: string }>()

/** Complete the test Host with the production browser authentication providers. */
export async function mountOwner(ctx: Context, directory: string): Promise<string> {
  if (ctx.get('credentials') === undefined) {
    await ctx.plugin(LocalCredentials, { path: join(directory, 'test-credentials.yml'), dshHome: directory, watch: false })
  }
  if (ctx.get('connection') === undefined) await ctx.plugin(Connection)
  await installTokenAuth(ctx)
  const origin = ctx.webServer.getOrigin()
  const cookie = await browserCookie(ctx, origin)
  owners.set(ctx, { origin, cookie })
  ctx.effect(() => () => { owners.delete(ctx) })
  return cookie
}

/** Send the fixture cookie solely to this Host. Anonymous calls use the native fetch directly. */
export function ownerFetch(ctx: Context, input: string | URL, init: RequestInit = {}): Promise<Response> {
  const owner = owners.get(ctx)
  if (owner === undefined || new URL(input).origin !== owner.origin) throw new Error('Expected the fixture owner origin')
  const headers = new Headers(init.headers)
  if (!headers.has('cookie')) headers.set('cookie', owner.cookie)
  return fetch(input, { ...init, headers, redirect: 'manual' })
}
