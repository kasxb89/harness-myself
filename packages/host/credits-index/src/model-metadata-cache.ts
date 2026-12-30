/** Login-scoped conditional reads for model metadata, never task or funding requests. @module */
import { readMediaBytes, MediaTransferLimitError } from './media-transfer.ts'

/** A consumer's existing response-byte ceiling retains its observed HTTP status. */
export class ModelMetadataSizeError extends SyntaxError {
  /** @param status - Actual response status. @param headers - Actual response headers. @param cause - Existing byte-limit failure. */
  constructor(readonly status: number, readonly headers: Headers, cause: MediaTransferLimitError) {
    super('Metadata response exceeds the configured byte limit', { cause })
    this.name = 'ModelMetadataSizeError'
  }
}

/** Consumer-owned JSON acceptance before a conditional representation becomes reusable. */
export interface MetadataValidation {
  /** Stable identity for this acceptance policy; different policies never share bodies or flights. */
  readonly key: string
  /** Runs synchronously once per HTTP 200, before delivery; exceptions reject the read, and no callback is retained afterward. */
  readonly accept: (value: unknown) => boolean
}

interface Representation {
  readonly status: number
  readonly statusText: string
  readonly headers: Headers
  readonly body: ArrayBuffer | null
}
interface Validated { readonly etag: string; readonly response: Representation }
interface Flight {
  readonly controller: AbortController
  readonly observers: Set<symbol>
  readonly promise: Promise<Representation>
}

function reusable(headers: Headers): boolean {
  return !(headers.get('cache-control') ?? '').split(',').some(value => /^no-store(?:$|=)/iu.test(value.trim()))
    && !headers.get('vary')?.split(',').some(value => value.trim() === '*')
}
function etag(headers: Headers): string | undefined {
  const value = headers.get('etag')
  return value !== null && /^(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"$/u.test(value) ? value : undefined
}
function responseCopy(value: Representation): Response {
  return new Response(value.body === null ? null : new Uint8Array(value.body), {
    status: value.status, statusText: value.statusText, headers: value.headers,
  })
}

/** Fixed model metadata GETs revalidate every call; ETags never authorize model execution. */
export class ModelMetadataCache {
  private readonly entries = new Map<string, Validated>()
  private readonly flights = new Map<string, Flight>()
  private readonly operations = new Set<Flight>()
  private closed = false

  /** Discard retained representations and cancel their owning reads. */
  clear(): void {
    for (const flight of this.operations) flight.controller.abort(new Error('Metadata owner changed'))
    this.flights.clear()
    this.entries.clear()
  }

  /** Stop reads and await their owned network completion. */
  async dispose(): Promise<void> {
    this.closed = true
    this.clear()
    await Promise.allSettled([...this.operations].map(flight => flight.promise))
  }

  /**
   * Read one metadata endpoint under the initiating backend/login generation.
   * @param scope - Backend, local login and identity epoch, without exported credentials.
   * @param path - Exact metadata route and query.
   * @param headers - Complete application headers, including authorization and version negotiation.
   * @param send - Bounded GET transport using the shared cancellation signal and supplied headers.
   * @param signal - This observer's cancellation, independent of other observers.
   * @param fresh - Start after earlier ordinary reads rather than joining their in-flight result.
   * @param maximumBytes - Existing consumer byte ceiling; absent retains its unbounded legacy read.
   * @param validation - When present, reject invalid JSON or a failed acceptance check before retaining or delivering HTTP 200.
   * Absent preserves opaque reads. Matching 304 reuses an already accepted body without calling it again.
   * @returns A private response copy; domain parsing and revision checks remain with its consumer.
   */
  async read(scope: string, path: string, headers: HeadersInit,
    send: (headers: Headers, signal: AbortSignal) => Promise<Response>, signal: AbortSignal,
    fresh = false, maximumBytes = Infinity, validation?: MetadataValidation): Promise<Response> {
    signal.throwIfAborted()
    if (this.closed) throw new Error('Metadata owner disposed')
    const supplied = new Headers(headers)
    const key = JSON.stringify([scope, path, [...supplied].sort(([a], [b]) => a.localeCompare(b)), maximumBytes, validation?.key])
    let flight = fresh ? undefined : this.flights.get(key)
    if (flight?.controller.signal.aborted) flight = undefined
    if (flight === undefined) {
      const pending = Promise.withResolvers<Representation>()
      flight = { controller: new AbortController(), observers: new Set(), promise: pending.promise }
      const owned = flight
      this.flights.set(key, owned)
      this.operations.add(owned)
      void this.load(key, owned, supplied, send, maximumBytes, validation).then(pending.resolve, (error: unknown) => {
        if (this.flights.get(key) === owned) this.entries.delete(key)
        pending.reject(error)
      }).finally(() => {
        if (this.flights.get(key) === owned) this.flights.delete(key)
        this.operations.delete(owned)
      })
    }
    const owned = flight, observer = Symbol()
    owned.observers.add(observer)
    const value = await new Promise<Representation>((resolve, reject) => {
      const release = (): boolean => {
        if (!owned.observers.delete(observer)) return false
        signal.removeEventListener('abort', abort)
        if (owned.observers.size === 0) owned.controller.abort(new Error('Metadata read no longer observed'))
        return true
      }
      const abort = (): void => {
        const cause: unknown = signal.reason
        if (release()) reject(cause instanceof Error ? cause : new Error('Metadata observer cancelled', { cause }))
      }
      signal.addEventListener('abort', abort, { once: true })
      void owned.promise.then((result) => { if (release()) resolve(result) }, (error: unknown) => {
        if (release()) reject(error instanceof Error ? error : new Error('Metadata read failed', { cause: error }))
      })
      if (signal.aborted) abort()
    })
    return responseCopy(value)
  }

  private async load(key: string, flight: Flight, headers: Headers,
    send: (headers: Headers, signal: AbortSignal) => Promise<Response>, maximumBytes: number,
    validation: MetadataValidation | undefined): Promise<Representation> {
    const previous = this.entries.get(key)
    if (previous !== undefined) headers.set('if-none-match', previous.etag)
    const response = await send(headers, flight.controller.signal)
    if (flight.controller.signal.aborted) {
      await response.body?.cancel().catch((_cancelFailure: unknown) => { /* The original cancellation remains authoritative. */ })
    }
    flight.controller.signal.throwIfAborted()
    const current = (): boolean => this.flights.get(key) === flight && !flight.controller.signal.aborted
    if (response.status === 304) {
      const returned = etag(response.headers)
      if (previous === undefined || returned === undefined
        || returned.replace(/^W\//u, '') !== previous.etag.replace(/^W\//u, '')) {
        if (current()) this.entries.delete(key)
        throw new SyntaxError('Metadata validation has no matching original response')
      }
      const merged = new Headers(previous.response.headers)
      for (const name of ['etag', 'cache-control', 'vary', 'date', 'age', 'expires']) {
        const value = response.headers.get(name)
        if (value !== null) merged.set(name, value)
      }
      const retained = { ...previous.response, headers: merged }
      if (current()) {
        if (reusable(merged)) this.retain(key, { etag: returned, response: retained })
        else this.entries.delete(key)
      }
      return retained
    }
    let body: ArrayBuffer | null = null
    if (response.body !== null) {
      try { body = Uint8Array.from(await readMediaBytes(response, maximumBytes, flight.controller.signal)).buffer }
      catch (error) {
        if (error instanceof MediaTransferLimitError) throw new ModelMetadataSizeError(response.status, response.headers, error)
        throw error
      }
    }
    flight.controller.signal.throwIfAborted()
    if (response.status === 200 && validation !== undefined) {
      let decoded: unknown
      try { decoded = JSON.parse(new TextDecoder().decode(body ?? undefined)) }
      catch (_invalidJson) {
        throw /* plain-error: Metadata consumers classify invalid wire JSON through SyntaxError without exposing response text. */ new SyntaxError('Metadata response is not valid JSON')
      }
      if (!validation.accept(decoded)) {
        throw /* plain-error: Metadata consumers classify rejected wire representations through SyntaxError. */ new SyntaxError('Metadata response does not match its consumer contract')
      }
    }
    const decodedHeaders = new Headers(response.headers)
    // Fetch has already decoded gzip; a locally reconstructed response carries the decoded bytes.
    decodedHeaders.delete('content-encoding')
    decodedHeaders.delete('content-length')
    const value = { status: response.status, statusText: response.statusText, headers: decodedHeaders, body }
    if (current()) {
      const validator = etag(response.headers)
      if (response.status === 200 && validator !== undefined && reusable(response.headers)) {
        this.retain(key, { etag: validator, response: value })
      } else this.entries.delete(key)
    }
    return value
  }

  private retain(key: string, value: Validated): void {
    this.entries.delete(key)
    const bytes = value.response.body?.byteLength ?? 0
    // Retention cannot exceed the native JSON ceiling per entry or 16 MiB for this Host instance.
    if (bytes > 8 * 1024 * 1024) return
    const retainedBytes = (): number => [...this.entries.values()].reduce((total, entry) =>
      total + (entry.response.body?.byteLength ?? 0), 0)
    while (this.entries.size >= 64 || retainedBytes() + bytes > 16 * 1024 * 1024) {
      const first = this.entries.keys().next()
      if (first.done) break
      this.entries.delete(first.value)
    }
    this.entries.set(key, value)
  }
}
