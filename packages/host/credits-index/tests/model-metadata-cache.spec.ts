/** Exact metadata request counts, conditional reuse and observer-owned cancellation. */
import { describe, expect, it, vi } from 'vitest'
import { ModelMetadataCache, type MetadataValidation } from '../src/model-metadata-cache.ts'

const tag = (letter: string) => `W/"${letter.repeat(64)}"`
const signal = () => new AbortController().signal
const response = (letter = 'a', cache = 'private, no-cache') => Response.json({ revision: letter }, {
  headers: { etag: tag(letter), 'cache-control': cache, vary: 'Authorization, Accept-Encoding' },
})
const acceptsRevision = (value: unknown): boolean => value !== null && typeof value === 'object'
  && 'revision' in value && typeof value.revision === 'string'
function deferred<T>() {
  const pending = Promise.withResolvers<T>()
  return pending
}
async function readJson(value: Response): Promise<unknown> {
  const decoded: unknown = await value.json()
  return decoded
}

describe('model metadata conditional reads', () => {
  it('discards invalid JSON before its ETag can replay it on a later fresh read', async () => {
    const cache = new ModelMetadataCache(), conditions: Array<string | null> = []
    const validation: MetadataValidation = { key: 'revision-v1', accept: acceptsRevision }
    const send = vi.fn(async (headers: Headers) => {
      conditions.push(headers.get('if-none-match'))
      if (conditions.length === 1) return new Response('{"revision":', { headers: { etag: tag('a') } })
      if (headers.has('if-none-match')) return new Response(null, { status: 304, headers: { etag: tag('a') } })
      return response()
    })
    await expect(cache.read('owner', '/status', {}, send, signal(), false, 1024, validation)
      .then(readJson)).rejects.toThrow(SyntaxError)
    const recovered = await cache.read('owner', '/status', {}, send, signal(), true, 1024, validation)
      .then(readJson).catch((error: unknown) => error)
    expect(conditions).toEqual([null, null])
    expect(recovered).toEqual({ revision: 'a' })
    expect(await (await cache.read('owner', '/status', {}, send, signal(), false, 1024, validation)).json())
      .toEqual({ revision: 'a' })
    expect(conditions).toEqual([null, null, tag('a')])
  })

  it.each(['private, no-cache', 'no-store'])('rejects unaccepted JSON without retaining or returning its %s response', async (control) => {
    const cache = new ModelMetadataCache(), validation: MetadataValidation = { key: 'revision-v1', accept: acceptsRevision }
    await cache.read('owner', '/status', {}, async () => response(), signal(), false, 1024, validation)
    await expect(cache.read('owner', '/status', {}, async () => Response.json({ private_detail: 'must not leak' }, {
      headers: { etag: tag('b'), 'cache-control': control },
    }), signal(), false, 1024, validation)).rejects.toThrow('Metadata response does not match its consumer contract')
    expect(await (await cache.read('owner', '/status', {}, async (headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return response('c')
    }, signal(), false, 1024, validation)).json()).toEqual({ revision: 'c' })
  })

  it('partitions opaque reads and distinct validation policies before coalescing or reusing bodies', async () => {
    const cache = new ModelMetadataCache(), opaqueGate = deferred<Response>()
    const firstGate = deferred<Response>(), secondGate = deferred<Response>()
    const gates = [opaqueGate, firstGate, secondGate]
    const send = vi.fn(async () => {
      const gate = gates.shift()
      if (gate === undefined) throw new Error('Unexpected synthetic request')
      return await gate.promise
    })
    const opaque = cache.read('owner', '/status', {}, send, signal(), false, 1024)
    const first = cache.read('owner', '/status', {}, send, signal(), false, 1024, { key: 'first-v1', accept: acceptsRevision })
    const second = cache.read('owner', '/status', {}, send, signal(), false, 1024, { key: 'second-v1', accept: acceptsRevision })
    expect(send).toHaveBeenCalledTimes(3)
    opaqueGate.resolve(new Response('opaque', { headers: { etag: tag('a') } }))
    firstGate.resolve(response('b'))
    secondGate.resolve(response('c'))
    expect(await (await opaque).text()).toBe('opaque')
    expect(await (await first).json()).toEqual({ revision: 'b' })
    expect(await (await second).json()).toEqual({ revision: 'c' })
    for (const [key, letter] of [['first-v1', 'b'], ['second-v1', 'c']] as const) {
      expect(await (await cache.read('owner', '/status', {}, async (headers) => {
        expect(headers.get('if-none-match')).toBe(tag(letter))
        return new Response(null, { status: 304, headers: { etag: tag(letter) } })
      }, signal(), false, 1024, { key, accept: acceptsRevision })).json()).toEqual({ revision: letter })
    }
  })

  it('validates a shared 200 once and reuses accepted 304 without repeating the acceptance callback', async () => {
    const cache = new ModelMetadataCache(), gate = deferred<Response>(), accept = vi.fn(acceptsRevision)
    const validation: MetadataValidation = { key: 'revision-v1', accept }
    const send = vi.fn(async () => await gate.promise)
    const reads = Array.from({ length: 20 }, () => cache.read('owner', '/status', {}, send, signal(), false, 1024, validation))
    gate.resolve(response())
    for (const item of await Promise.all(reads)) expect(await item.json()).toEqual({ revision: 'a' })
    expect(send).toHaveBeenCalledOnce()
    expect(accept).toHaveBeenCalledOnce()
    const refreshed = await cache.read('owner', '/status', {}, async () => new Response(null, {
      status: 304, headers: { etag: tag('a') },
    }), signal(), true, 1024, validation)
    expect(await refreshed.json()).toEqual({ revision: 'a' })
    expect(accept).toHaveBeenCalledOnce()
  })

  it('keeps non-200 classification and byte ceilings ahead of optional JSON acceptance', async () => {
    const cache = new ModelMetadataCache(), accept = vi.fn(acceptsRevision)
    const validation: MetadataValidation = { key: 'revision-v1', accept }
    const failed = await cache.read('owner', '/status', {}, async () => new Response('not JSON', { status: 503 }),
      signal(), false, 1024, validation)
    expect(failed.status).toBe(503)
    expect(await failed.text()).toBe('not JSON')
    await expect(cache.read('owner', '/status', {}, async () => response(), signal(), false, 4, validation))
      .rejects.toThrow('Metadata response exceeds the configured byte limit')
    expect(accept).not.toHaveBeenCalled()
    await expect(cache.read('owner', '/status', {}, async () => new Response('{"sensitive":'),
      signal(), false, 1024, validation)).rejects.toThrow('Metadata response is not valid JSON')
    expect(accept).not.toHaveBeenCalled()
  })

  it('shares twenty simultaneous reads and revalidates sequential calls without a new TTL', async () => {
    const cache = new ModelMetadataCache(), gate = deferred<Response>()
    const send = vi.fn(async () => await gate.promise)
    const reads = Array.from({ length: 20 }, () => cache.read('owner/epoch1', '/models', {}, send, signal()))
    expect(send).toHaveBeenCalledOnce()
    gate.resolve(response())
    for (const item of await Promise.all(reads)) expect(await item.json()).toEqual({ revision: 'a' })
    const validate = vi.fn(async (headers: Headers) => {
      expect(headers.get('if-none-match')).toBe(tag('a'))
      return new Response(null, { status: 304, headers: { etag: tag('a'), 'cache-control': 'private, no-cache' } })
    })
    expect(await (await cache.read('owner/epoch1', '/models', {}, validate, signal())).json()).toEqual({ revision: 'a' })
    expect(validate).toHaveBeenCalledOnce()
  })

  it('publishes new metadata after a configuration change and binds subsequent 304 to that exact body', async () => {
    const cache = new ModelMetadataCache()
    await cache.read('a', '/pricing', {}, async () => response(), signal())
    await cache.read('a', '/pricing', {}, async (headers) => {
      expect(headers.get('if-none-match')).toBe(tag('a'))
      return response('b')
    }, signal())
    const current = await cache.read('a', '/pricing', {}, async (headers) => {
      expect(headers.get('if-none-match')).toBe(tag('b'))
      return new Response(null, { status: 304, headers: { etag: '"' + 'b'.repeat(64) + '"' } })
    }, signal())
    expect(await current.json()).toEqual({ revision: 'b' })
  })

  it('separates backend/account/login/epoch, route and every negotiation header', async () => {
    const cache = new ModelMetadataCache()
    const send = vi.fn(async (headers: Headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return response()
    })
    for (const [scope, path, headers] of [
      ['base/a/login1/epoch1', '/models', { authorization: 'Bearer one' }],
      ['base/b/login1/epoch1', '/models', { authorization: 'Bearer one' }],
      ['base/a/login2/epoch1', '/models', { authorization: 'Bearer one' }],
      ['base/a/login1/epoch2', '/models', { authorization: 'Bearer one' }],
      ['base/a/login1/epoch1', '/pricing', { authorization: 'Bearer one' }],
      ['base/a/login1/epoch1', '/models', { authorization: 'Bearer two' }],
      ['base/a/login1/epoch1', '/models', { authorization: 'Bearer one', 'x-yunshu-media-pricing-version': '2' }],
    ] as const) await cache.read(scope, path, headers, send, signal())
    expect(send).toHaveBeenCalledTimes(7)
  })

  it.each(['no-store', 'private, no-store'])('does not retain %s even when an ETag is supplied', async (control) => {
    const cache = new ModelMetadataCache()
    await cache.read('a', '/models', {}, async () => response('a', control), signal())
    await cache.read('a', '/models', {}, async (headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return response()
    }, signal())
  })

  it('rejects a 304 without its exact original 200 representation', async () => {
    const cache = new ModelMetadataCache()
    await expect(cache.read('a', '/models', {}, async () => new Response(null, { status: 304,
      headers: { etag: tag('a') } }), signal())).rejects.toThrow(SyntaxError)
  })

  it('keeps HTTP failures visible and never falls back to the earlier successful body', async () => {
    const cache = new ModelMetadataCache()
    await cache.read('a', '/models', {}, async () => response(), signal())
    const failed = await cache.read('a', '/models', {}, async () => Response.json({ code: 'AUTH' }, { status: 401 }), signal())
    expect(failed.status).toBe(401)
    expect(await failed.json()).toEqual({ code: 'AUTH' })
    await cache.read('a', '/models', {}, async (headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return response()
    }, signal())
  })

  it('lets one observer cancel without cancelling another shared metadata read', async () => {
    const cache = new ModelMetadataCache(), gate = deferred<Response>(), first = new AbortController()
    let shared: AbortSignal | undefined
    const send = vi.fn(async (_headers: Headers, life: AbortSignal) => { shared = life; return await gate.promise })
    const a = cache.read('a', '/models', {}, send, first.signal)
    const b = cache.read('a', '/models', {}, send, signal())
    const rejected = expect(a).rejects.toThrow('observer cancelled')
    first.abort(new Error('observer cancelled'))
    await rejected
    expect(shared?.aborted).toBe(false)
    gate.resolve(response())
    expect(await (await b).json()).toEqual({ revision: 'a' })
    expect(send).toHaveBeenCalledOnce()
  })

  it('aborts an abandoned request and never publishes a late response after clear/logout', async () => {
    const cache = new ModelMetadataCache(), gate = deferred<Response>(), controller = new AbortController()
    let shared: AbortSignal | undefined
    const old = cache.read('a', '/models', {}, async (_headers, life) => { shared = life; return await gate.promise }, controller.signal)
    const rejected = expect(old).rejects.toThrow()
    cache.clear()
    const cancelledBody = vi.fn()
    gate.resolve(new Response(new ReadableStream({ cancel: cancelledBody }), { headers: { etag: tag('a') } }))
    await rejected
    expect(shared?.aborted).toBe(true)
    expect(cancelledBody).toHaveBeenCalledOnce()
    await cache.read('a', '/models', {}, async (headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return response('b')
    }, signal())
  })

  it('starts forced refresh after an older ordinary flight and prevents that old result overwriting it', async () => {
    const cache = new ModelMetadataCache(), old = deferred<Response>(), fresh = deferred<Response>()
    const ordinary = cache.read('a', '/models', {}, async () => await old.promise, signal())
    const forced = cache.read('a', '/models', {}, async () => await fresh.promise, signal(), true)
    fresh.resolve(response('b'))
    expect(await (await forced).json()).toEqual({ revision: 'b' })
    old.resolve(response())
    expect(await (await ordinary).json()).toEqual({ revision: 'a' })
    expect(await (await cache.read('a', '/models', {}, async (headers) => {
      expect(headers.get('if-none-match')).toBe(tag('b'))
      return new Response(null, { status: 304, headers: { etag: tag('b') } })
    }, signal())).json()).toEqual({ revision: 'b' })
  })

  it('preserves a bounded reader before retaining a response and strips decoded gzip framing', async () => {
    const cache = new ModelMetadataCache()
    await expect(cache.read('a', '/status', {}, async () => new Response('12345', { headers: { etag: tag('a') } }),
      signal(), false, 4)).rejects.toThrow()
    const decoded = await cache.read('a', '/status', {}, async (headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return new Response('1234', { headers: { etag: tag('b'), 'content-encoding': 'gzip', 'content-length': '2' } })
    }, signal(), false, 4)
    expect(await decoded.text()).toBe('1234')
    expect(decoded.headers.has('content-encoding')).toBe(false)
    expect(decoded.headers.has('content-length')).toBe(false)
  })

  it('cancels and drains every owned request on disposal, then refuses new reads', async () => {
    const cache = new ModelMetadataCache(), gate = deferred<Response>()
    let shared: AbortSignal | undefined
    const pending = cache.read('a', '/models', {}, async (_headers, life) => { shared = life; return await gate.promise }, signal())
    const rejected = expect(pending).rejects.toThrow()
    let stopped = false
    const closed = cache.dispose().then(() => { stopped = true })
    expect(shared?.aborted).toBe(true)
    expect(stopped).toBe(false)
    gate.resolve(response())
    await Promise.all([rejected, closed])
    await expect(cache.read('a', '/models', {}, async () => response(), signal())).rejects.toThrow('disposed')
  })

  it('drops the validator after an actual transport failure without changing that failure', async () => {
    const cache = new ModelMetadataCache(), failure = new TypeError('synthetic transport failure')
    await cache.read('a', '/models', {}, async () => response(), signal())
    await expect(cache.read('a', '/models', {}, async () => { throw failure }, signal())).rejects.toBe(failure)
    await cache.read('a', '/models', {}, async (headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return response()
    }, signal())
  })

  it('does not retain responses above 8 MiB and evicts earlier bodies to stay within 16 MiB', async () => {
    const cache = new ModelMetadataCache()
    const large = await cache.read('a', '/pricing', {}, async () => new Response('x'.repeat(8 * 1024 * 1024 + 1), {
      headers: { etag: tag('a') },
    }), signal())
    expect((await large.arrayBuffer()).byteLength).toBe(8 * 1024 * 1024 + 1)
    await cache.read('a', '/pricing', {}, async (headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return response()
    }, signal())
    for (let index = 0; index < 9; index++) await cache.read(`owner-${index}`, '/models', {}, async () =>
      new Response('x'.repeat(2 * 1024 * 1024), { headers: { etag: tag('b') } }), signal())
    await cache.read('owner-0', '/models', {}, async (headers) => {
      expect(headers.has('if-none-match')).toBe(false)
      return response()
    }, signal())
  })
})
