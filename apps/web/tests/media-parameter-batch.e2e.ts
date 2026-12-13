/** Built parameter/batch UI with a neutral synthetic carrier, local preview bytes and no provider generation. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { parseMediaV2Record, type MediaV2Record, type MediaV2Request } from '../../../packages/client/ui-primitives/src/client/media-v2-types.ts'
import { launchWebScaffold, watchConsole, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage } from './support.ts'

const prefix = '/credits/api/media-v2', account = 'synthetic-parameter-batch-owner', owner = 'c'.repeat(64)
const policyRevision = 'd'.repeat(64), prompt = 'Keep the exact original reference and camera movement'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ioAAAAASUVORK5CYII=', 'base64')
const hash = (value: Uint8Array): string => createHash('sha256').update(value).digest('hex')
const parameterConditions = { schema_version: 2, rules: [
  { id: 'niji-explicit-version', when: { bot_type: ['NIJI_JOURNEY'] }, parameter: 'version',
    disallowed_values: ['8.2', '8.1', '6.1', '5.2', '5.1'], message: 'This explicit version is unavailable for the selected engine' },
  { id: 'extra-native-flags', parameter: 'extra', text_flags: { profile: 'reviewed-native-flags-v1',
    allowed_names: ['sameseed', 'fast', 'turbo', 'relax'], forbidden_names: ['repeat', 'r', 'video', 'bs', 'edit'],
    reserved_aliases: { aspect: 'aspect_ratio', ar: 'aspect_ratio', chaos: 'chaos', c: 'chaos', quality: 'quality', q: 'quality',
      stylize: 'stylize', s: 'stylize', version: 'version', v: 'version', weird: 'weird', w: 'weird', seed: 'seed',
      no: 'negative_prompt', raw: 'style', style: 'style', sref: 'sref', tile: 'tile', draft: 'draft', iw: 'iw', niji: 'bot_type',
      sw: 'sw', hd: 'hd', sd: 'hd', stop: 'stop', cref: 'cref', cw: 'cw' }, require_double_dash: true },
  message: 'Use the declared controls or supported zero-argument advanced flags' },
  { id: 'prompt-native-flags', parameter: 'prompt', text_flags: { profile: 'text-no-native-parameter-token-v1' },
    message: 'Use the declared controls and advanced-parameter field instead of native flags in the prompt' },
  { id: 'negative-prompt-content', parameter: 'negative_prompt', text_flags: { profile: 'text-no-native-parameter-token-v1' },
    message: 'Enter unwanted content without native parameter tokens' },
] }
const quantity = { schema_version: 1, parameter: 'count', minimum: 1, maximum: 3, default: 1,
  semantics: 'native_operation_main_outputs', meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
  partial_policy: 'retain_reservation_until_complete', policy_revision: policyRevision, modes: ['first-frame'] }
const model = { id: 'synthetic-ui-parameter-batch-carrier', display_name: 'Synthetic parameter and batch carrier', kind: 'video',
  description: 'UI-only combination of independently tested parameter and batch contracts; this is not an upstream MJ video model.',
  enabled: true, model_version: 'synthetic-v2', quantity, parameter_conditions: parameterConditions,
  parameters_schema: { type: 'object', additionalProperties: false, properties: {
    prompt: { type: 'string' }, extra: { type: 'string' }, negative_prompt: { type: 'string' },
    bot_type: { type: 'string', enum: ['MID_JOURNEY', 'NIJI_JOURNEY'], default: 'MID_JOURNEY' },
    version: { type: 'string', enum: ['8.2', '8.1', '6.1', '5.2', '5.1', '6', '7'], default: '8.2' },
    mode: { type: 'string', enum: ['first-frame'], default: 'first-frame' },
    count: { type: 'integer', minimum: 1, maximum: 3, default: 1 }, duration: { type: 'integer', minimum: 5, maximum: 5, default: 5 },
    images: { type: 'array' },
  } }, asset_fields: [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 0, max_items: 1,
    mime_types: ['image/png'], constraints: { max_bytes: 1048576 } }],
  intents: [{ id: 'frames', label: 'Frame generation', requires_assets: true }],
  pricing: { display: 'Synthetic aggregate quote only', credits_per_yuan: 1000, quote_required: true },
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected synthetic JSON object')
  return value as Record<string, unknown>
}
function chosen(value: unknown): MediaV2Request {
  const row = object(value), parameters = object(row.parameters), assets = object(row.assets)
  if (typeof row.client_operation_id !== 'string' || row.model !== model.id || row.model_version !== model.model_version
    || row.intent !== 'frames') throw new Error('Unexpected synthetic operation identity')
  const expected = { bot_type: 'NIJI_JOURNEY', version: '7', mode: 'first-frame', count: 3, duration: 5,
    prompt, extra: '--fast', negative_prompt: 'watermark' }
  expect(parameters).toEqual(expected)
  expect(assets).toEqual({ images: ['synthetic-original-source'] })
  return { client_operation_id: row.client_operation_id, model: row.model, model_version: row.model_version,
    intent: row.intent, parameters: expected, assets: { images: ['synthetic-original-source'] } }
}

it('keeps engine rules, aggregate batch pricing and original partial-to-complete delivery separate from retries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-parameter-batch-browser-'))
  const output = process.env.DSH_PARAMETER_BATCH_BROWSER_EVIDENCE ?? join(process.cwd(), '.artifacts')
  await mkdir(output, { recursive: true })
  const evidence = await mkdtemp(join(output, 'parameter-batch-'))
  const cleanup: { scaffold?: WebScaffold; browser?: Browser; page?: Page } = {}
  const sentinelCalls: string[] = [], external: string[] = [], unexpected: string[] = []
  const quoteAttempts: unknown[] = [], submissions: unknown[] = [], queries: string[] = [], saves: string[] = []
  const uploads: { id: string; bytes: number; sha256: string }[] = [], contentReads: { key: string; method: string; status: number }[] = []
  const screenshots: string[] = [], decoder: Record<string, unknown> = {}, versions: Record<string, boolean> = {}
  let record: MediaV2Record | undefined, schemaVersion = 2, complete = false
  const saved: { key: string; path: string; bytes: number; sha256: string }[] = []
  const sentinel = createServer((incoming, response) => {
    sentinelCalls.push(`${incoming.method ?? 'GET'} ${incoming.url ?? ''}`)
    response.setHeader('content-type', 'application/json')
    if (incoming.method !== 'GET') { response.statusCode = 405; response.end('{"success":false}'); return }
    if (incoming.url === '/harness/api/status') { response.end('{"success":true,"data":{}}'); return }
    if (incoming.url === '/harness/v1/models') { response.end('{"object":"list","data":[]}'); return }
    if (incoming.url === '/harness/api/pricing') { response.end('{"success":true,"data":[]}'); return }
    response.statusCode = 404; response.end('{"success":false}')
  })
  onTestFinished(async ({ task }) => {
    try {
      if (task.result?.state === 'fail' && cleanup.page !== undefined && !cleanup.page.isClosed()) {
        await cleanup.page.screenshot({ path: join(evidence, 'failure.png'), fullPage: true, animations: 'disabled' })
        await writeFile(join(evidence, 'failure-aria.txt'), await cleanup.page.locator('body').ariaSnapshot())
      }
      await writeFile(join(evidence, 'observed.json'), JSON.stringify({ schemaVersion, complete, versions, uploads, quoteAttempts,
        submissions, queries, saves, saved, contentReads, record, decoder, external, unexpected, sentinelCalls }, null, 2) + '\n')
    } finally {
      try { await cleanup.browser?.close() } finally {
        try { await cleanup.scaffold?.close() } finally {
          try {
            if (sentinel.listening) await new Promise<void>((resolve, reject) => {
              sentinel.close((error) => { if (error === undefined) resolve(); else reject(error) }); sentinel.closeAllConnections()
            })
          } finally { await rm(root, { recursive: true, force: true }) }
        }
      }
    }
  })
  const clipPath = join(root, 'owned-preview.mp4')
  await promisify(execFile)(process.env.DSH_PARAMETER_BATCH_FFMPEG ?? 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin',
    '-f', 'lavfi', '-i', 'color=c=0x4b70a0:s=96x96:r=6', '-t', '5', '-an', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', clipPath], { timeout: 30000, maxBuffer: 1048576 })
  const clip = await readFile(clipPath), auxiliary = Buffer.from('Synthetic batch UI auxiliary file\n')
  const artifacts = [1, 2, 3].map((n, order) => ({ key: `main-${n}`, type: 'video' as const, mime_type: 'video/mp4', role: 'main',
    output_id: `main-${n}`, output_index: order, order, filename: `main-${n}.mp4` }))
  const outputs = [...artifacts,
    { ...artifacts[0]!, key: 'duplicate-1', role: 'duplicate', order: 3, filename: 'duplicate-1.mp4' },
    { key: 'preview-1', type: 'image' as const, mime_type: 'image/png', role: 'preview', output_id: 'main-2', output_index: 1, order: 4, filename: 'preview-1.png' },
    { key: 'notes', type: 'file' as const, mime_type: 'text/plain', role: 'auxiliary', output_id: 'main-3', output_index: 2, order: 5, filename: 'notes.txt' },
  ]
  const bytesFor = (key: string): Buffer => key === 'preview-1' ? png : key === 'notes' ? auxiliary : clip
  const task = (): NonNullable<MediaV2Record['task']> => {
    const batch = { schema_version: 1, requested_output_count: 3, expected_main_output_count: 3, output_duration_seconds: 5,
      total_output_seconds: 15, meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
      partial_policy: 'retain_reservation_until_complete', policy_revision: policyRevision,
      received_main_output_count: complete ? 3 : 1, completeness: complete ? 'complete' : 'partial',
      ...complete ? {} : { failure_reason: 'main_outputs_missing' } }
    return { id: 'synthetic-one-native-task', model: model.id, kind: 'video', status: complete ? 'succeeded' : 'unknown',
      is_final: complete, batch, artifacts: complete ? outputs : [] }
  }
  await new Promise<void>((resolve, reject) => { sentinel.once('error', reject); sentinel.listen(0, '127.0.0.1', resolve) })
  const address = sentinel.address()
  if (address === null || typeof address === 'string') throw new Error('Expected owned sentinel listener')
  const overlay = join(root, 'parameter-batch.patch.yml')
  await writeFile(overlay, JSON.stringify([{ id: 'credits-index', config: { newApiBaseUrl: `http://127.0.0.1:${address.port}/harness`,
    baseUrl: '', bridgeBaseUrl: '', stateDir: join(root, 'credits') } }]))
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay }); cleanup.scaffold = scaffold
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath }); cleanup.browser = browser
  const page = await newEnglishPage(browser); cleanup.page = page; page.setDefaultTimeout(15000)
  const tripwire = watchConsole(page), origin = new URL(scaffold.baseUrl).origin
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin) {
      external.push(url.origin); await route.abort('blockedbyclient'); return
    }
    await route.continue()
  })
  await page.route('**/artifacts/api/list', route => route.fulfill({ status: 200, json: { items: [] } }))
  await page.route('**/credits/api/**', async (route) => {
    const incoming = route.request(), url = new URL(incoming.url()), method = incoming.method()
    const mediaReply = async (data: unknown): Promise<void> => route.fulfill({ status: 200, json: { success: true, data } })
    const reply = async (payload: unknown): Promise<void> => route.fulfill({ status: 200,
      json: { ok: true, payload, account: { id: account }, accountOwner: owner } })
    if (url.pathname === `${prefix}/models` && method === 'GET') {
      await mediaReply({ capabilities: { parameter_conditions_v1: true, native_video_batch_v1: true, max_upload_bytes: 1048576 },
        models: [{ ...model, parameter_conditions: { ...parameterConditions, schema_version: schemaVersion } }],
        credits_per_yuan: 1000 }); return
    }
    if (url.pathname === `${prefix}/operations` && method === 'GET') {
      await mediaReply({ operations: record === undefined ? [] : [{ ...record, saved }] }); return
    }
    if (url.pathname === `${prefix}/assets` && method === 'POST') {
      const bytes = incoming.postDataBuffer(), id = url.searchParams.get('client_asset_id')
      if (bytes === null || id === null || url.searchParams.get('field') !== 'images' || url.searchParams.get('model') !== model.id) {
        throw new Error('Unexpected synthetic source upload')
      }
      expect(bytes).toEqual(png); uploads.push({ id, bytes: bytes.length, sha256: hash(bytes) })
      await mediaReply({ asset_id: 'synthetic-original-source', client_asset_id: id, model: model.id, state: 'ready', media_kind: 'image',
        mime_type: 'image/png', bytes: bytes.length, sha256: hash(bytes), expires_at: Date.now() / 1000 + 600, width: 1, height: 1 }); return
    }
    if (url.pathname === `${prefix}/quotes` && method === 'POST') {
      quoteAttempts.push(incoming.postDataJSON())
      if (quoteAttempts.length !== 1 || schemaVersion !== 2) throw new Error('Unexpected quote or quote under unknown policy')
      const request = chosen(incoming.postDataJSON())
      record = { version: 1, owner: account, request, state: 'quoted', updated_at: Date.now() / 1000,
        quote: { quote_id: 'synthetic-one-quote', client_operation_id: request.client_operation_id, request_sha256: 'b'.repeat(64),
          retail_cny: '1.37', credits: 1370, credits_per_yuan: 1000, expires_at: Date.now() / 1000 + 600,
          batch: { schema_version: 1, requested_output_count: 3, expected_main_output_count: 3, output_duration_seconds: 5,
            total_output_seconds: 15, meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
            partial_policy: 'retain_reservation_until_complete', policy_revision: policyRevision } } }
      await mediaReply(record); return
    }
    if (url.pathname === `${prefix}/tasks` && method === 'POST') {
      const body = object(incoming.postDataJSON()); submissions.push(body)
      if (record === undefined || body.client_operation_id !== record.request.client_operation_id || Object.keys(body).length !== 1
        || submissions.length !== 1) throw new Error('Unexpected or repeated synthetic task submission')
      record = { ...record, state: 'accepted', task: task() }; await mediaReply(record); return
    }
    if (url.pathname.startsWith(`${prefix}/operations/`) && method === 'GET') {
      const id = url.pathname.slice(`${prefix}/operations/`.length)
      if (record === undefined || record.request.client_operation_id !== id) throw new Error('Expected exact original operation query')
      queries.push(id); record = { ...record, task: task() }; await mediaReply({ ...record, saved }); return
    }
    if (url.pathname === `${prefix}/save` && method === 'POST') {
      const id = object(incoming.postDataJSON()).client_operation_id
      if (!complete || record === undefined || typeof id !== 'string' || id !== record.request.client_operation_id || saves.length !== 0) throw new Error('Unexpected save of incomplete or different operation')
      saves.push(id); await mkdir(join(root, 'simulated-host-saves'), { recursive: true })
      for (const artifact of outputs) {
        const path = join(root, 'simulated-host-saves', artifact.filename), bytes = bytesFor(artifact.key)
        await writeFile(path, bytes); saved.push({ key: artifact.key, path, bytes: bytes.length, sha256: hash(bytes) })
      }
      await mediaReply({ ...record, saved }); return
    }
    const content = /^\/credits\/api\/media-v2\/tasks\/synthetic-one-native-task\/artifacts\/([a-z0-9-]+)\/content$/u.exec(url.pathname)
    if (content !== null && (method === 'GET' || method === 'HEAD')) {
      const key = content[1]!, artifact = outputs.find(item => item.key === key)
      if (!complete || artifact === undefined) throw new Error('Unexpected incomplete original artifact read')
      const bytes = bytesFor(key), range = /^bytes=(\d+)-(\d*)$/u.exec(incoming.headers().range ?? '')
      const start = range === null ? 0 : Number(range[1]), end = range?.[2] === '' || range === null ? bytes.length - 1 : Math.min(Number(range[2]), bytes.length - 1)
      if (start < 0 || start > end || start >= bytes.length) throw new Error('Unexpected synthetic byte range')
      const headers = { 'content-type': artifact.mime_type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1),
        ...range === null ? {} : { 'content-range': `bytes ${start}-${end}/${bytes.length}` } }
      contentReads.push({ key, method, status: range === null ? 200 : 206 })
      await route.fulfill({ status: range === null ? 200 : 206, headers, body: method === 'HEAD' ? Buffer.alloc(0) : bytes.subarray(start, end + 1) }); return
    }
    if (url.pathname.startsWith(prefix)) {
      unexpected.push(`${method} ${url.pathname}`); await route.fulfill({ status: 404, json: { success: false } }); return
    }
    if (url.pathname === '/credits/api/session') { await reply({ signedIn: true, creditsPerYuan: 1000,
      accountOwner: owner, account: { id: account, phone: '' } }); return }
    if (url.pathname === '/credits/api/summary') { await reply({ balance_points: 10000 }); return }
    if (url.pathname === '/credits/api/media/catalog') { await reply({ image: [], video: [], audio: [] }); return }
    if (url.pathname === '/credits/api/creation/content') {
      const mode = { title: { en: '', zh: '' }, description: { en: '', zh: '' }, promptPlaceholder: { en: '', zh: '' }, categories: [], templates: [], presets: [] }
      await reply({ schemaVersion: 1, revision: 'synthetic-parameter-batch', image: mode, video: mode }); return
    }
    if (url.pathname === '/credits/api/media/preferences') { await reply({ schema_version: 1, scope: owner,
      revision: 'e'.repeat(64), image: null, video: null }); return }
    if (url.pathname === '/credits/api/creative/projects') { await reply({ accountId: account, projects: [] }); return }
    if (url.pathname === '/credits/api/announcement-banner') { await reply({ enabled: false, scope: '0'.repeat(64),
      revision: '1'.repeat(64), announcements: [] }); return }
    if (url.pathname === '/credits/api/chat-usage') { await reply({ scope: 'chat-model', status: 'unavailable',
      settledRequests: 0, totalRequests: 0, accountId: account }); return }
    if (url.pathname === '/credits/api/usage') { await reply({ rows: [], asOf: new Date().toISOString(), delayMinutes: 0 }); return }
    if (method !== 'GET') unexpected.push(`${method} ${url.pathname}`)
    await route.fulfill({ status: 404, json: { ok: false, code: 'SYNTHETIC_ROUTE_UNAVAILABLE' } })
  })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' }); await connectFreshWorkspace(page, scaffold.workspaceCwd)
  await page.getByRole('button', { name: 'Create', exact: true }).click(); await page.getByRole('tab', { name: 'Videos', exact: true }).click()
  await page.getByRole('button', { name: 'Models and processing', exact: true }).click()
  const composer = page.getByRole('region', { name: 'Models and processing', exact: true })
  const quoteButton = composer.getByRole('button', { name: 'Get exact credits', exact: true })
  await composer.getByRole('combobox', { name: 'Input workflow', exact: true }).selectOption('frames')
  await composer.getByRole('textbox', { name: 'Description', exact: true }).fill(prompt)
  await composer.getByLabel('Add media: images', { exact: true }).setInputFiles({ name: 'owned-source.png', mimeType: 'image/png', buffer: png })
  await expect.poll(() => uploads.length).toBe(1)
  await composer.getByRole('combobox', { name: 'bot type', exact: true }).selectOption('NIJI_JOURNEY')
  const version = composer.getByRole('combobox', { name: 'version', exact: true })
  expect(await version.inputValue()).toBe('8.2')
  for (const value of ['8.2', '8.1', '6.1', '5.2', '5.1']) {
    const option = version.locator(`option[value="${value}"]`)
    await expect.poll(async () => await option.evaluate(element => element instanceof HTMLOptionElement
      && element.disabled && element.matches(':disabled'))).toBe(true)
    versions[value] = await option.evaluate(element => element instanceof HTMLOptionElement
      && element.disabled && element.matches(':disabled'))
  }
  for (const value of ['6', '7']) {
    expect(await version.locator(`option[value="${value}"]`).evaluate(element => element instanceof HTMLOptionElement
      && !element.disabled && !element.matches(':disabled'))).toBe(true)
  }
  await expect.poll(async () => await quoteButton.isDisabled()).toBe(true)
  expect(quoteAttempts).toEqual([]); expect(submissions).toEqual([])
  expect(await composer.getByText('owned-source.png', { exact: true }).count()).toBe(1)
  await version.selectOption('6'); expect(await version.inputValue()).toBe('6')
  await expect.poll(async () => await quoteButton.isEnabled()).toBe(true)
  await version.selectOption('7')
  await composer.getByRole('textbox', { name: 'extra', exact: true }).fill('--repeat 2')
  await expect.poll(async () => await quoteButton.isDisabled()).toBe(true); expect(quoteAttempts).toEqual([])
  expect(await composer.getByRole('textbox', { name: 'extra', exact: true }).inputValue()).toBe('--repeat 2')
  await composer.getByRole('textbox', { name: 'extra', exact: true }).fill('--fast')
  await composer.getByRole('textbox', { name: 'Description', exact: true }).fill(`${prompt}\u0085--video`)
  await expect.poll(async () => await quoteButton.isDisabled()).toBe(true); expect(quoteAttempts).toEqual([])
  expect(await composer.getByRole('textbox', { name: 'Description', exact: true }).inputValue()).toBe(`${prompt}\u0085--video`)
  await composer.getByRole('textbox', { name: 'Description', exact: true }).fill(prompt)
  await composer.getByRole('textbox', { name: 'negative prompt', exact: true }).fill('watermark,--video')
  await expect.poll(async () => await quoteButton.isDisabled()).toBe(true); expect(quoteAttempts).toEqual([])
  await composer.getByRole('textbox', { name: 'negative prompt', exact: true }).fill('watermark')
  await composer.getByRole('spinbutton', { name: 'count', exact: true }).fill('3')
  await expect.poll(async () => await quoteButton.isEnabled()).toBe(true)
  const blockedPath = join(evidence, 'valid-parameters-before-free-quote.png')
  await page.screenshot({ path: blockedPath, fullPage: true, animations: 'disabled' }); screenshots.push(blockedPath)
  await quoteButton.click(); await expect.poll(() => quoteAttempts.length).toBe(1)
  await composer.getByText('This request: 1,370 credits', { exact: true }).waitFor({ state: 'visible' })
  expect(await composer.getByText('¥1.37', { exact: true }).count()).toBe(1)
  expect(await composer.getByText('¥4.11', { exact: true }).count()).toBe(0)
  await composer.getByRole('button', { name: 'Confirm generation', exact: true }).click()
  await expect.poll(() => submissions.length).toBe(1)
  if (record === undefined) throw new Error('Expected synthetic original record')
  const originalId = record.request.client_operation_id, frozenRequest = JSON.stringify(record.request)
  const originalCard = composer.locator('article').filter({ hasText: originalId })
  await originalCard.getByRole('status').filter({ hasText: 'Main videos received: 1 / 3' }).waitFor({ state: 'visible' })
  expect(await originalCard.getByText('Completed', { exact: true }).count()).toBe(0)
  expect(await originalCard.getByRole('button', { name: 'Save every artifact', exact: true }).count()).toBe(0)
  expect(await originalCard.locator('video').count()).toBe(0); expect(saves).toEqual([])
  complete = true
  await originalCard.getByRole('button', { name: 'Update original operation', exact: true }).click()
  await expect.poll(() => queries).toEqual([originalId])
  await originalCard.getByRole('status').filter({ hasText: 'Main videos received: 3 / 3' }).waitFor({ state: 'visible' })
  expect(await originalCard.getByText('Completed', { exact: true }).count()).toBe(1)
  expect(await originalCard.getByRole('link', { name: 'Download original', exact: true }).count()).toBe(outputs.length)
  const captions = [
    ['main-1.mp4', 'Output 1 · Main video'], ['main-2.mp4', 'Output 2 · Main video'], ['main-3.mp4', 'Output 3 · Main video'],
    ['duplicate-1.mp4', 'Output 1 · Duplicate'], ['preview-1.png', 'Output 2 · Preview'], ['notes.txt', 'Output 3 · Auxiliary'],
  ] as const
  for (const [filename, caption] of captions) {
    const figure = originalCard.locator('figure').filter({ has: page.locator('figcaption').getByText(filename, { exact: true }) })
    expect(await figure.count()).toBe(1)
    expect(await figure.locator('figcaption').getByText(caption, { exact: true }).count()).toBe(1)
  }
  expect(await originalCard.locator('video').count()).toBe(4)
  const video = originalCard.locator('video').first()
  await expect.poll(async () => await video.evaluate(element => element instanceof HTMLVideoElement ? element.readyState : 0))
    .toBeGreaterThanOrEqual(1)
  decoder.duration_seconds = await video.evaluate(element => element instanceof HTMLVideoElement ? element.duration : 0)
  expect(decoder.duration_seconds).toBeCloseTo(5, 1)
  const preview = originalCard.getByRole('img', { name: 'preview-1.png', exact: true })
  await expect.poll(async () => await preview.evaluate(element => element instanceof HTMLImageElement ? element.naturalWidth : 0)).toBe(1)
  decoder.preview_width = 1
  for (const artifact of outputs) {
    const path = `${prefix}/tasks/synthetic-one-native-task/artifacts/${artifact.key}/content`
    const received = await page.evaluate(async url => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), path)
    expect(hash(Buffer.from(received))).toBe(hash(bytesFor(artifact.key)))
  }
  await originalCard.getByRole('button', { name: 'Save every artifact', exact: true }).click()
  await expect.poll(() => saved.length).toBe(outputs.length)
  expect(saves).toEqual([originalId])
  for (const entry of saved) {
    expect(await originalCard.getByText(entry.path, { exact: true }).count()).toBe(1)
    expect(hash(await readFile(entry.path))).toBe(entry.sha256)
  }
  const completePath = join(evidence, 'complete-original-all-artifacts.png')
  await page.screenshot({ path: completePath, fullPage: true, animations: 'disabled' }); screenshots.push(completePath)
  await originalCard.getByRole('button', { name: 'Edit a new draft', exact: true }).click()
  schemaVersion = 999
  await composer.getByRole('button', { name: 'Refresh models', exact: true }).click()
  await composer.getByText('This parameter rule requires a newer client. Quoting is blocked.', { exact: true }).waitFor({ state: 'visible' })
  await expect.poll(async () => await quoteButton.isDisabled()).toBe(true)
  expect(await composer.getByText('owned-source.png', { exact: true }).count()).toBe(1)
  await originalCard.getByRole('button', { name: 'Update original operation', exact: true }).click()
  await expect.poll(() => queries).toEqual([originalId, originalId])
  expect(JSON.stringify(record.request)).toBe(frozenRequest)
  expect(submissions).toEqual([{ client_operation_id: originalId }]); expect(quoteAttempts).toHaveLength(1); expect(uploads).toHaveLength(1)
  expect(saves).toEqual([originalId]); expect(saved).toHaveLength(outputs.length)
  expect(external).toEqual([]); expect(unexpected).toEqual([]); expect(sentinelCalls.filter(call => !call.startsWith('GET '))).toEqual([])
  expect(tripwire.pageErrors).toEqual([]); expect(tripwire.warnings).toEqual([])
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ status: 'passed',
    evidence_scope: 'Built UI and owned five-second FFmpeg preview/PNG; supplier/quote/save responses are synthetic browser intercepts.',
    limits: 'No actual supplier qualification, API ledger or Host send-fence proof; those belong to separate actual-Go/Host tests. Simulated save writes are test-driver receipts.',
    decoder, versions, captions, originalId, frozenRequest, uploads, quoteAttempts, submissions, queries, saves, saved,
    files: outputs.map(artifact => ({ key: artifact.key, sha256: hash(bytesFor(artifact.key)), bytes: bytesFor(artifact.key).length })),
    contentReads, external, unexpected, sentinelCalls, screenshots, console: tripwire }, null, 2) + '\n')
})

it('delivers a modeless two-image batch through the built Host and preserves every original output after reload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-generic-image-batch-browser-'))
  const output = process.env.DSH_PARAMETER_BATCH_BROWSER_EVIDENCE ?? join(process.cwd(), '.artifacts')
  await mkdir(output, { recursive: true })
  const evidence = await mkdtemp(join(output, 'generic-image-batch-'))
  const cleanup: { scaffold?: WebScaffold; browser?: Browser; page?: Page } = {}
  const calls: { method: string; path: string; batchVersion: string | undefined; authenticated: boolean }[] = []
  const forbidden: string[] = [], external: string[] = [], handlers = new Set<Promise<void>>()
  const quotePosts: MediaV2Request[] = [], taskPosts: Record<string, unknown>[] = [], operationReads: string[] = []
  const contentReads: { key: string; method: string; status: number }[] = []
  const relay = 'sk-synthetic-generic-image-batch', taskId = 'synthetic-original-two-images'
  const imageModel = { id: 'synthetic-modeless-batch-image', kind: 'image', display_name: 'Modeless batch image',
    model_version: 'synthetic-modeless-image-v2', enabled: true, quantity: { ...quantity, maximum: 50, modes: [] },
    parameters_schema: { type: 'object', additionalProperties: false, required: ['prompt'], properties: {
      prompt: { type: 'string' }, count: { type: 'integer', minimum: 1, maximum: 50, default: 1 },
    } }, asset_fields: [], intents: [{ id: 'text', label: 'Text generation', requires_assets: false }],
    pricing: { display: 'Synthetic whole-order amount', quote_required: true, credits_per_yuan: 1000 } }
  const frozenBatch = { schema_version: 1, requested_output_count: 2, expected_main_output_count: 2,
    output_duration_seconds: 0, total_output_seconds: 0, meter: 'output_count', admission_unit: 'native_operation', admission_weight: 1,
    partial_policy: 'retain_reservation_until_complete', policy_revision: policyRevision }
  const outputs = [1, 2].map((n, order) => ({ key: `image-${n}`, type: 'image' as const, mime_type: 'image/png',
    role: 'main', output_id: `main-${n}`, output_index: order, order, filename: `original-image-${n}.png`,
    content_url: `/v1/tasks/${taskId}/artifacts/image-${n}/content`, bytes: png.length, sha256: hash(png) }))
  const artifacts = [...outputs, { ...outputs[0]!, key: 'preview', role: 'preview', order: 2, filename: 'original-preview.png',
    content_url: `/v1/tasks/${taskId}/artifacts/preview/content` }]
  let request: MediaV2Request | undefined, accepted = false, completionAllowed = false
  const quote = () => {
    if (request === undefined) throw new Error('Expected the original synthetic quote request')
    return { ...request, quote_id: 'synthetic-image-batch-quote', request_sha256: 'e'.repeat(64), retail_cny: '0.30',
      expires_at: Math.floor(Date.now() / 1000) + 600, operation_state: accepted ? 'accepted' : 'quoted',
      batch: frozenBatch, ...accepted ? { task: task() } : {} }
  }
  const task = () => ({ id: taskId, model: imageModel.id, kind: 'image', status: completionAllowed ? 'succeeded' : 'pending',
    is_final: completionAllowed, created_at: 1, updated_at: 2, artifacts: completionAllowed ? artifacts : [],
    batch: { ...frozenBatch, received_main_output_count: completionAllowed ? 2 : 0,
      completeness: completionAllowed ? 'complete' : 'pending' } })
  const upstream = createServer((incoming, response) => {
    const handled = (async () => {
      const path = new URL(incoming.url ?? '/', 'http://127.0.0.1').pathname, method = incoming.method ?? 'GET'
      const batchVersion = typeof incoming.headers['x-yunshu-media-batch-version'] === 'string'
        ? incoming.headers['x-yunshu-media-batch-version'] : undefined
      calls.push({ method, path, batchVersion, authenticated: incoming.headers.authorization !== undefined })
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of incoming) if (Buffer.isBuffer(chunk)) {
        size += chunk.length
        if (size > 65536) throw new Error('Synthetic image request exceeded its bounded fixture input')
        chunks.push(chunk)
      }
      response.setHeader('content-type', 'application/json')
      const answer = (data: unknown): void => { response.end(JSON.stringify({ success: true, data })) }
      const reject = (): void => { forbidden.push(`${method} ${path}`); response.statusCode = 405; answer({}) }
      if (path.startsWith('/harness/v1/media-v2/')) {
        if (incoming.headers.authorization !== `Bearer ${relay}` || batchVersion !== '2') { reject(); return }
        if (path === '/harness/v1/media-v2/models' && method === 'GET') {
          expect(incoming.headers['x-yunshu-media-pricing-version']).toBe('2')
          answer({ models: [imageModel], credits_per_yuan: 1000, capabilities: { media_generation_v2: true,
            quote_required: true, all_artifacts: true, durable_operation_receipt: true, native_media_batch_v2: true,
            max_upload_bytes: 1048576 } }); return
        }
        if (path === '/harness/v1/media-v2/quotes' && method === 'POST') {
          const value = object(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          expect(quotePosts).toHaveLength(0)
          expect(value).toMatchObject({ model: imageModel.id, model_version: imageModel.model_version, intent: 'text',
            parameters: { prompt: 'Two original image outputs', count: 2 }, assets: {} })
          expect(object(value.parameters)).toEqual({ prompt: 'Two original image outputs', count: 2 })
          if (typeof value.client_operation_id !== 'string') throw new Error('Missing original operation UUID')
          request = { client_operation_id: value.client_operation_id, model: imageModel.id, model_version: imageModel.model_version,
            intent: 'text', parameters: { prompt: 'Two original image outputs', count: 2 }, assets: {} }
          quotePosts.push(request); answer(quote()); return
        }
        if (path === '/harness/v1/media-v2/tasks' && method === 'POST') {
          if (request === undefined) throw new Error('Task preceded the original quote')
          const value = object(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          expect(taskPosts).toHaveLength(0)
          expect(value).toEqual({ quote_id: 'synthetic-image-batch-quote', client_operation_id: request.client_operation_id,
            request_sha256: 'e'.repeat(64) })
          taskPosts.push(value); accepted = true; answer({ task: task() }); return
        }
        if (method === 'GET' && path.startsWith('/harness/v1/media-v2/operations/')) {
          if (request === undefined) throw new Error('Original query preceded the quote')
          const id = path.slice('/harness/v1/media-v2/operations/'.length)
          expect(id).toBe(request.client_operation_id); operationReads.push(id)
          answer({ client_operation_id: id, state: accepted ? 'accepted' : 'quoted', quote_id: 'synthetic-image-batch-quote',
            quote: quote(), ...accepted ? { task: task() } : {} }); return
        }
        if (method === 'GET' && path === `/harness/v1/media-v2/tasks/${taskId}`) { answer({ task: task() }); return }
        reject(); return
      }
      const content = /^\/harness\/v1\/tasks\/synthetic-original-two-images\/artifacts\/([a-z0-9-]+)\/content$/u.exec(path)
      if (content !== null && (method === 'GET' || method === 'HEAD')) {
        const key = content[1]!
        if (!completionAllowed || !artifacts.some(item => item.key === key)
          || incoming.headers.authorization !== `Bearer ${relay}`) { reject(); return }
        const range = /^bytes=(\d+)-(\d*)$/u.exec(incoming.headers.range ?? '')
        const start = range === null ? 0 : Number(range[1])
        const end = range === null || range[2] === '' ? png.length - 1 : Math.min(Number(range[2]), png.length - 1)
        if (start < 0 || start > end || start >= png.length) throw new Error('Unexpected synthetic image byte range')
        response.statusCode = range === null ? 200 : 206
        response.setHeader('content-type', 'image/png'); response.setHeader('accept-ranges', 'bytes')
        response.setHeader('content-length', String(end - start + 1))
        if (range !== null) response.setHeader('content-range', `bytes ${start}-${end}/${png.length}`)
        contentReads.push({ key, method, status: response.statusCode })
        response.end(method === 'HEAD' ? undefined : png.subarray(start, end + 1)); return
      }
      if (path === '/harness/api/status' && method === 'GET') {
        answer({ quota_per_unit: 500000, usd_exchange_rate: 6.7138,
          client_model_config: { schema_version: 1, default_chat_model: 'synthetic-image-batch-chat', model_order: [] },
          client_media_defaults: { schema_version: 1, default_image_model: imageModel.id } }); return
      }
      if (path === '/harness/v1/models' && method === 'GET') {
        response.end(JSON.stringify({ data: [{ id: 'synthetic-image-batch-chat', kind: 'text' }] })); return
      }
      if (path === '/harness/api/pricing' && method === 'GET') {
        answer([{ model_name: 'synthetic-image-batch-chat', supported_endpoint_types: ['openai'] }]); return
      }
      if (path === '/harness/api/user/self' && method === 'GET') {
        answer({ id: 7, username: 'synthetic-image-batch', group: 'default', quota: 500000 }); return
      }
      if (path.endsWith('/client-activity/heartbeat') && method === 'POST') {
        answer({ server_time: Math.floor(Date.now() / 1000), heartbeat_interval_seconds: 60 }); return
      }
      if (path === '/harness/api/log/self' && method === 'GET') { answer({ total: 0, items: [] }); return }
      if (method !== 'GET' || /media-v2|images|videos|recharge|payment|funding|refund/u.test(path)) { reject(); return }
      response.statusCode = 404; answer({})
    })().catch((error: unknown) => { forbidden.push(String(error)); response.destroy() })
    handlers.add(handled)
    void handled.finally(() => { handlers.delete(handled) })
  })
  onTestFinished(async ({ task: result }) => {
    try {
      if (result.result?.state === 'fail' && cleanup.page !== undefined && !cleanup.page.isClosed()) {
        await cleanup.page.screenshot({ path: join(evidence, 'failure.png'), fullPage: true, animations: 'disabled' })
        await writeFile(join(evidence, 'failure-aria.txt'), await cleanup.page.locator('body').ariaSnapshot())
      }
    } finally {
      try { await cleanup.browser?.close() } finally {
        try { await cleanup.scaffold?.close() } finally {
          try {
            if (upstream.listening) await new Promise<void>((resolve, reject) => {
              upstream.close((error) => { if (error === undefined) resolve(); else reject(error) }); upstream.closeAllConnections()
            })
            await Promise.allSettled([...handlers])
            await writeFile(join(evidence, 'observed.json'), JSON.stringify({ calls, quotePosts, taskPosts, operationReads,
              contentReads, forbidden, external, pendingHandlers: handlers.size, upstreamListening: upstream.listening,
              paidSupplierRequests: 0, syntheticLoopbackOnly: true }, null, 2) + '\n')
          } finally { await rm(root, { recursive: true, force: true }) }
        }
      }
    }
  })
  await new Promise<void>((resolve, reject) => { upstream.once('error', reject); upstream.listen(0, '127.0.0.1', resolve) })
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('Expected owned loopback listener')
  const state = join(root, 'credits'); await mkdir(state)
  await writeFile(join(state, 'session.json'), JSON.stringify({ token: 'synthetic-image-batch-product',
    expiresAt: '9999-01-01T00:00:00Z', account: { id: '7', phone: '13800000000' },
    upstream: { token: 'synthetic-image-batch-access', expiresAt: '9999-01-01T00:00:00Z' },
    relay: { key: relay, id: 7 } }), { mode: 0o600 })
  const overlay = join(root, 'generic-image-batch.patch.yml')
  await writeFile(overlay, JSON.stringify([
    { id: 'credits-index', config: { newApiBaseUrl: `http://127.0.0.1:${address.port}/harness`, baseUrl: '', bridgeBaseUrl: '',
      stateDir: state, creditsPerYuan: 1000 } },
    ...['dsh-market', 'dsh-skin-market'].map(id => ({ id, disabled: true })),
  ]))
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay }); cleanup.scaffold = scaffold
  const modelResponse = await scaffold.hostFetch(`${prefix}/models`)
  expect(modelResponse.ok).toBe(true)
  const catalog = object(object(await modelResponse.json()).data)
  expect(object(catalog.capabilities).native_media_batch_v2).toBe(true)
  expect(catalog.models).toMatchObject([{ id: imageModel.id, quantity: { maximum: 50, modes: [] } }])
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath }); cleanup.browser = browser
  const page = await newEnglishPage(browser); cleanup.page = page
  const console = watchConsole(page), origin = new URL(scaffold.baseUrl).origin
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin) {
      external.push(url.origin); await route.abort('blockedbyclient'); return
    }
    await route.continue()
  })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' }); await connectFreshWorkspace(page, scaffold.workspaceCwd)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByRole('tab', { name: 'Images', exact: true }).click()
  await page.getByRole('button', { name: 'Models and processing', exact: true }).click()
  const composer = page.getByRole('region', { name: 'Models and processing', exact: true })
  await composer.getByRole('textbox', { name: 'Description', exact: true }).fill('Two original image outputs')
  expect(await composer.getByLabel('mode', { exact: true }).count()).toBe(0)
  expect(await composer.getByRole('spinbutton', { name: 'count', exact: true }).getAttribute('max')).toBe('50')
  await composer.getByRole('spinbutton', { name: 'count', exact: true }).fill('2')
  await composer.getByRole('button', { name: 'Get exact credits', exact: true }).click()
  await composer.getByText('This request: 300 credits', { exact: true }).waitFor()
  expect(await composer.getByText('¥0.30', { exact: true }).count()).toBe(1)
  expect(await composer.getByText('Main artifacts in this request: 2', { exact: true }).count()).toBe(1)
  await composer.getByRole('button', { name: 'Confirm generation', exact: true }).click()
  await expect.poll(() => taskPosts.length).toBe(1)
  const original = quotePosts[0]
  if (original === undefined) throw new Error('Missing exact original quote request')
  const frozenRequest = JSON.stringify(original), originalId = original.client_operation_id
  completionAllowed = true
  const card = composer.locator('article').filter({ hasText: originalId })
  await card.getByRole('button', { name: 'Update original operation', exact: true }).click()
  await card.getByRole('status').filter({ hasText: 'Main artifacts received: 2 / 2' }).waitFor()
  expect(operationReads.length).toBeGreaterThanOrEqual(1)
  expect(operationReads.every(id => id === originalId)).toBe(true)
  expect(await card.getByText('Completed', { exact: true }).count()).toBe(1)
  expect(await card.getByRole('link', { name: 'Download original', exact: true }).count()).toBe(3)
  for (const caption of ['Output 1 · Main artifact', 'Output 2 · Main artifact', 'Output 1 · Preview']) {
    expect(await card.getByText(caption, { exact: true }).count()).toBe(1)
  }
  for (const artifact of artifacts) {
    const image = card.getByRole('img', { name: artifact.filename, exact: true })
    await image.scrollIntoViewIfNeeded()
    await expect.poll(() => image.evaluate(element => element instanceof HTMLImageElement ? element.naturalWidth : 0)).toBe(1)
    const downloaded = page.waitForEvent('download')
    await card.locator('figure').filter({ has: page.getByRole('img', { name: artifact.filename, exact: true }) })
      .getByRole('link', { name: 'Download original', exact: true }).click()
    const path = await (await downloaded).path()
    if (path === null) throw new Error('Expected an owned browser download path')
    expect(hash(await readFile(path))).toBe(hash(png))
  }
  await card.getByRole('button', { name: 'Save every artifact', exact: true }).click()
  const savedResult = async () => {
    const reply = object(object(await (await scaffold.hostFetch(`${prefix}/operations`)).json()).data)
    if (!Array.isArray(reply.operations)) throw new Error('Expected local Host operation records')
    return reply.operations.map((value: unknown) => {
      const row = object(value), record = parseMediaV2Record(row)
      const saved = Array.isArray(row.saved) ? row.saved.map((entry: unknown) => {
        const file = object(entry)
        if (typeof file.key !== 'string' || typeof file.path !== 'string' || typeof file.bytes !== 'number'
          || typeof file.sha256 !== 'string') throw new Error('Expected actual Host save receipt')
        return { key: file.key, path: file.path, bytes: file.bytes, sha256: file.sha256 }
      }) : []
      return { ...record, saved }
    }).find(item => item.request.client_operation_id === originalId)
  }
  await expect.poll(async () => (await savedResult())?.saved?.length).toBe(3)
  const retained = await savedResult()
  if (retained?.saved === undefined) throw new Error('Missing actual Host save receipts')
  expect(retained.task?.artifacts).toHaveLength(3)
  for (const item of retained.saved) {
    expect(item.path.startsWith(scaffold.harnessHome) || item.path.startsWith(scaffold.workspaceCwd)
      || item.path.startsWith(root)).toBe(true)
    const bytes = await readFile(item.path)
    expect(item.bytes).toBe(png.length); expect(item.sha256).toBe(hash(png)); expect(hash(bytes)).toBe(hash(png))
    await writeFile(join(evidence, `${item.key}.png`), bytes)
  }
  await page.screenshot({ path: join(evidence, 'complete-two-main-images.png'), animations: 'disabled' })
  await page.reload({ waitUntil: 'load' })
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByRole('tab', { name: 'Images', exact: true }).click()
  await page.getByRole('button', { name: 'Models and processing', exact: true }).click()
  await card.getByRole('status').filter({ hasText: 'Main artifacts received: 2 / 2' }).waitFor()
  expect(await composer.getByRole('spinbutton', { name: 'count', exact: true }).inputValue()).toBe('2')
  expect(JSON.stringify(quotePosts[0])).toBe(frozenRequest)
  expect(quotePosts).toHaveLength(1); expect(taskPosts).toHaveLength(1)
  expect((await savedResult())?.saved).toEqual(retained.saved)
  expect(forbidden).toEqual([]); expect(external).toEqual([]); expect(console.pageErrors).toEqual([])
  await page.screenshot({ path: join(evidence, 'reloaded-original-image-operation.png'), animations: 'disabled' })
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ status: 'passed', actualBuiltHostAndClient: true,
    syntheticLoopbackOnly: true, originalId, frozenRequest, catalog, quotePosts, taskPosts, operationReads, contentReads,
    saved: retained.saved, calls, forbidden, external, pageErrors: console.pageErrors, supplierPaidRequests: 0,
    limits: 'Actual built Host and browser with an owned HTTP fixture; not continuous Go, a supplier, or a live billing qualification.' }, null, 2) + '\n')
})
