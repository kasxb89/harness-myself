/** Loopback test entry through the real token provider and HTTP cookie exchange. */
import type { Context } from '@deepseek-ai/cordis'
import type { WebEntryUrl } from '@deepseek-ai/dsh-host-webserver'
import * as TokenAuth from '../src/index.ts'

/** Mount once after the fixture has loaded Connection, its private credentials and WebServer. */
export async function installTokenAuth(ctx: Context): Promise<void> {
  await ctx.plugin(TokenAuth, { cookieMaxAgeDays: 30 })
}

/** Request the entry URL supplied by this test Host, restricted to its own local listener. */
export function tokenEntryUrl(ctx: Context, base: string): string {
  const url = new URL(base)
  if (url.hostname !== '127.0.0.1' || url.port !== String(ctx.webServer.port)) throw new Error('Expected the test listener')
  const entries: WebEntryUrl[] = []
  ctx.emit('webserver/entry-url', url.origin + '/', entries)
  const entry = entries.find(item => item.open && item.label === 'dsh web')
  if (entry === undefined || new URL(entry.url).origin !== url.origin) throw new Error('Missing local credentialed entry')
  return entry.url
}

/** Exchange the entry URL for the same cookie that an owner browser would carry. */
export async function browserCookie(ctx: Context, base: string): Promise<string> {
  const response = await fetch(tokenEntryUrl(ctx, base), { redirect: 'manual' })
  try {
    const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
    if (response.status !== 303 || !cookie) throw new Error('Failed test cookie exchange')
    return cookie
  } finally {
    await response.body?.cancel()
  }
}
