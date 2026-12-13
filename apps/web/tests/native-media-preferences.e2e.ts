/** Built native preferences traverse the real Host; all upstream responses are owned loopback fixtures. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import type { MediaPreferencesCatalog } from '../../../packages/host/credits-index/src/media-preferences-types.ts'
import type { MediaV2Model } from '../../../packages/host/credits-index/src/media-v2-protocol.ts'
import { launchWebScaffold, readPersistedEvents, watchConsole, type WebScaffold } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage } from './support.ts'

const chatModel = 'synthetic-native-preferences-chat', policy = 'b'.repeat(64)
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const referenceImage: MediaV2Model = {
  id: 'synthetic-reference-preferences-image', display_name: 'Native reference image', kind: 'image',
  model_version: 'synthetic-reference-v1', enabled: true,
  parameters_schema: { type: 'object', additionalProperties: false, required: ['prompt', 'images'], properties: {
    prompt: { type: 'string' }, negative_prompt: { type: 'string' }, images: { type: 'array', items: { type: 'string' } },
    size: { type: 'string', enum: ['2K', '4K'], default: '2K', 'x-ycapi-contract': { label: { en: 'Image size' } } },
    aspect_ratio: { type: 'string', enum: ['1:1', '16:9'], default: '1:1', 'x-ycapi-contract': { label: { en: 'Image aspect ratio' } } },
    voices: { type: 'array', items: { type: 'string' }, maxItems: 2,
      'x-ycapi-contract': { label: { en: 'Voice choices' }, type: 'multi_enum', enum: ['voice-a', 'voice-b'] } },
  } },
  asset_fields: [{ name: 'images', media_kind: 'image', native_shape: 'multiple', min_items: 1, max_items: 2,
    mime_types: ['image/png'], constraints: { max_bytes: 1048576, description: 'Ordered generation references' } }],
  intents: [{ id: 'reference', label: 'Reference generation', requires_assets: true }],
  pricing: { display: 'Synthetic image unit', credits_per_yuan: 1000, quote_required: true,
    currency: 'CNY', policy_revision: policy, specification_rows: [{ id: 'c'.repeat(64),
      parameters: { size: '4K', aspect_ratio: '16:9' }, billing_unit: 'per_image', quantity: 1,
      unit_price_cny: '0.25', total_cny: '0.25', quote_required: true, policy_revision: policy }] },
}
const videoParameters = {
  prompt: { type: 'string' },
  duration: { type: 'string', enum: ['15', '30'], default: '15', 'x-ycapi-contract': { label: { en: 'Video duration' } } },
  generate_audio: { type: 'boolean', default: false, 'x-ycapi-contract': { label: { en: 'Generated audio' } } },
}
const nativeVideo: MediaV2Model = {
  id: 'synthetic-thirty-preferences-video', display_name: 'Native thirty-second video', kind: 'video',
  model_version: 'synthetic-video-v1', enabled: true,
  parameters_schema: { type: 'object', additionalProperties: false, required: ['prompt'], properties: videoParameters },
  asset_fields: [], intents: [{ id: 'text', label: 'Text generation', requires_assets: false }],
  pricing: { display: 'Synthetic second unit', credits_per_yuan: 1000, quote_required: true,
    currency: 'CNY', policy_revision: policy, specification_rows: [{ id: 'd'.repeat(64),
      parameters: { duration: '30', generate_audio: true }, billing_unit: 'per_second', quantity: 30,
      unit_price_cny: '0.05', total_cny: '1.50', quote_required: true, policy_revision: policy }] },
}

it('saves complete native image and video defaults and freezes them for the real chat catalog tool without generation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-native-preferences-browser-'))
  const output = process.env.DSH_NATIVE_PREFERENCES_BROWSER_EVIDENCE ?? join(process.cwd(), '.artifacts')
  await mkdir(output, { recursive: true })
  const evidence = await mkdtemp(join(output, 'native-media-preferences-'))
  const cleanup: { scaffold?: WebScaffold; browser?: Browser; page?: Page } = {}
  const requests: { method: string; path: string; authenticated: boolean }[] = []
  const forbidden: string[] = [], external: string[] = [], handlers = new Set<Promise<void>>()
  let chatCalls = 0, publishedModels: readonly MediaV2Model[] = [referenceImage, nativeVideo]
  const upstream = createServer((incoming, response) => {
    const handled = (async () => {
      const path = new URL(incoming.url ?? '/', 'http://127.0.0.1').pathname, method = incoming.method ?? 'GET'
      requests.push({ method, path, authenticated: incoming.headers.authorization !== undefined })
      const chunks: Buffer[] = []
      let bytes = 0
      for await (const chunk of incoming) if (Buffer.isBuffer(chunk)) {
        bytes += chunk.length
        if (bytes > 8 * 1024 * 1024) throw new Error('Synthetic text request exceeded its bounded fixture input')
        chunks.push(chunk)
      }
      response.setHeader('content-type', 'application/json')
      const answer = (data: unknown): void => { response.end(JSON.stringify({ success: true, data })) }
      const reject = (): void => { forbidden.push(`${method} ${path}`); response.statusCode = 405; answer({}) }
      if (method !== 'GET' && path !== '/harness/v1/chat/completions' && !path.endsWith('/client-activity/heartbeat')) { reject(); return }
      if (path === '/harness/v1/media-v2/models') {
        if (method !== 'GET' || incoming.headers.authorization !== 'Bearer sk-synthetic-native-preferences-relay'
          || incoming.headers['x-yunshu-media-batch-version'] !== '1') { reject(); return }
        answer({ models: publishedModels, credits_per_yuan: 1000,
          capabilities: { media_generation_v2: true, quote_required: true, max_upload_bytes: 1048576,
            all_artifacts: true, durable_operation_receipt: true, exact_specification_pricing_v1: true } }); return
      }
      if (path === '/harness/api/pricing') { answer([{ model_name: chatModel, supported_endpoint_types: ['openai'] }]); return }
      if (path === '/harness/v1/models') { response.end(JSON.stringify({ data: [{ id: chatModel, kind: 'text' }] })); return }
      if (path === '/harness/api/status') {
        answer({ quota_per_unit: 500000, usd_exchange_rate: 6.7138,
          client_model_config: { schema_version: 1, default_chat_model: chatModel, model_order: [] },
          client_media_defaults: { schema_version: 1, default_image_model: referenceImage.id, default_video_model: nativeVideo.id } })
        return
      }
      if (path === '/harness/api/user/self') { answer({ id: 7, username: 'synthetic-native-preferences', group: 'default', quota: 500000 }); return }
      if (path.endsWith('/client-activity/heartbeat')) { answer({ server_time: Math.floor(Date.now() / 1000), heartbeat_interval_seconds: 60 }); return }
      if (path === '/harness/api/log/self') { answer({ total: 0, items: [] }); return }
      if (path === '/harness/v1/chat/completions') {
        chatCalls += 1
        if (method !== 'POST' || chatCalls > 2 || chunks.length === 0) { reject(); return }
        const first = chatCalls === 1
        const delta = first ? { role: 'assistant', tool_calls: [{ index: 0, id: 'synthetic-native-preferences-list', type: 'function',
          function: { name: 'list_media_models_v2', arguments: JSON.stringify({ kind: 'video', model: nativeVideo.id }) } }] }
          : { role: 'assistant', content: 'NATIVE_PREFERENCES_FROZEN_READY' }
        response.setHeader('content-type', 'text/event-stream')
        response.end([`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}`,
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: first ? 'tool_calls' : 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 10 } })}`, 'data: [DONE]', ''].join('\n\n')); return
      }
      if (/media-v2|images|videos|recharge|payment|funding|refund/u.test(path)) { reject(); return }
      response.statusCode = 404; answer({})
    })().catch((error: unknown) => { forbidden.push(String(error)); response.destroy() })
    handlers.add(handled)
    void handled.finally(() => { handlers.delete(handled) })
  })
  onTestFinished(async ({ task }) => {
    try {
      if (task.result?.state === 'fail' && cleanup.page !== undefined && !cleanup.page.isClosed()) {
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
            await writeFile(join(evidence, 'observed.json'), JSON.stringify({ requests, forbidden, external, chatCalls,
              fixtureOnly: true, pendingHandlers: handlers.size, upstreamListening: upstream.listening }, null, 2) + '\n')
          } finally { await rm(root, { recursive: true, force: true }) }
        }
      }
    }
  })
  await new Promise<void>((resolve, reject) => { upstream.once('error', reject); upstream.listen(0, '127.0.0.1', resolve) })
  const address = upstream.address()
  if (address === null || typeof address === 'string') throw new Error('Expected an owned loopback listener')
  const state = join(root, 'credits'); await mkdir(state)
  await writeFile(join(state, 'session.json'), JSON.stringify({ token: 'synthetic-native-preferences-product',
    expiresAt: '9999-01-01T00:00:00Z', account: { id: '7', phone: '13800000000' },
    upstream: { token: 'synthetic-native-preferences-access', expiresAt: '9999-01-01T00:00:00Z' },
    relay: { key: 'sk-synthetic-native-preferences-relay', id: 7 } }), { mode: 0o600 })
  const base = `http://127.0.0.1:${address.port}/harness`, overlay = join(root, 'native-preferences.patch.yml')
  await writeFile(overlay, JSON.stringify([
    { id: 'credits-index', config: { newApiBaseUrl: base, baseUrl: '', bridgeBaseUrl: '', stateDir: state, creditsPerYuan: 1000 } },
    { id: 'llm-pi-ai', config: { providers: { 'yunshu-local': { displayName: 'Synthetic chat', api: 'openai-completions',
      baseURL: `${base}/v1`, apiKeyEnv: 'YUNSHU_RELAY_TOKEN', models: [{ id: chatModel }] } } } },
    { id: 'agent-default-model', config: { provider: 'yunshu-local', model: chatModel, followPolicy: true } },
    ...['dsh-market', 'dsh-skin-market'].map(id => ({ id, disabled: true })),
  ]))
  const scaffold = await launchWebScaffold({ extraOverlayPath: overlay, agentPresets: { default: 'standard' } }); cleanup.scaffold = scaffold
  const catalogResponse = await scaffold.hostFetch('/credits/api/media/preferences/catalog')
  expect(catalogResponse.ok).toBe(true)
  const catalog = await catalogResponse.json() as { ok: boolean; payload: MediaPreferencesCatalog }
  expect(catalog.ok).toBe(true)
  expect(catalog.payload.catalog.image.find(model => model.id === referenceImage.id)?.native).toEqual(referenceImage)
  expect(catalog.payload.catalog.video.find(model => model.id === nativeVideo.id)?.native).toEqual(nativeVideo)
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath }); cleanup.browser = browser
  const page = await newEnglishPage(browser); cleanup.page = page
  const console = watchConsole(page), origin = new URL(scaffold.baseUrl).origin
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== origin) {
      external.push(url.origin); await route.abort('blockedbyclient'); return
    }
    if (/^\/credits\/api\/media-v2\/(?:assets|quotes|tasks|save)(?:\/|$)/u.test(url.pathname)
      && route.request().method() !== 'GET') {
      forbidden.push(`BROWSER ${route.request().method()} ${url.pathname}`); await route.abort('blockedbyclient'); return
    }
    await route.continue()
  })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' }); await connectFreshWorkspace(page, scaffold.workspaceCwd)
  const settings = page.getByRole('button', { name: 'Image/video defaults', exact: true })
  await settings.click()
  const editor = page.getByRole('dialog', { name: 'Creation preferences', exact: true })
  await editor.getByRole('button', { name: `${referenceImage.display_name} ${referenceImage.id}`, exact: true }).click()
  await editor.getByRole('combobox', { name: 'Input workflow', exact: true }).selectOption('reference')
  await editor.getByRole('combobox', { name: 'Image size', exact: true }).selectOption('4K')
  await editor.getByRole('combobox', { name: 'Image aspect ratio', exact: true }).selectOption('16:9')
  await editor.getByRole('checkbox', { name: 'voice-b', exact: true }).check()
  await editor.getByRole('checkbox', { name: 'voice-a', exact: true }).check()
  expect(await editor.getByRole('textbox', { name: 'Description', exact: true }).count()).toBe(0)
  expect(await editor.locator('input[type="file"]').count()).toBe(0)
  await page.screenshot({ path: join(evidence, 'image-light.png'), animations: 'disabled' })
  await editor.getByRole('tab', { name: 'Video', exact: true }).click()
  await editor.getByRole('button', { name: `${nativeVideo.display_name} ${nativeVideo.id}`, exact: true }).click()
  await editor.getByRole('combobox', { name: 'Input workflow', exact: true }).selectOption('text')
  await editor.getByRole('combobox', { name: 'Video duration', exact: true }).selectOption('30')
  await editor.getByRole('checkbox', { name: 'Generated audio', exact: true }).check()
  await expect.poll(() => editor.getByRole('button', { name: 'Save', exact: true }).isEnabled()).toBe(true)
  await page.screenshot({ path: join(evidence, 'video-light.png'), animations: 'disabled' })
  const pendingSave = page.waitForResponse(response => new URL(response.url()).pathname === '/credits/api/media/preferences'
    && response.request().method() === 'PUT')
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  const saveResponse = await pendingSave
  expect(saveResponse.ok()).toBe(true)
  expect(saveResponse.request().postDataJSON()).toMatchObject({ schema_version: 2 })
  await editor.waitFor({ state: 'detached' })
  const savedResponse = await scaffold.hostFetch('/credits/api/media/preferences')
  expect(savedResponse.ok).toBe(true)
  const saved = await savedResponse.json() as { payload: MediaPreferencesCatalog }
  expect(saved.payload.image).toEqual({ model: referenceImage.id, parameters: {}, native: { schema_version: 1,
    model_version: referenceImage.model_version, intent: 'reference', parameters: { size: '4K', aspect_ratio: '16:9', voices: ['voice-b', 'voice-a'] } } })
  expect(saved.payload.video).toEqual({ model: nativeVideo.id, parameters: {}, native: { schema_version: 1,
    model_version: nativeVideo.model_version, intent: 'text', parameters: { duration: '30', generate_audio: true } } })
  const successorBytes = await readFile(join(state, 'media-preferences', `${saved.payload.scope}.v2.json`))
  expect(JSON.parse(successorBytes.toString('utf8'))).toMatchObject({ schema_version: 2, image: saved.payload.image, video: saved.payload.video })
  await writeFile(join(evidence, 'saved-native-v2.private.json'), successorBytes, { mode: 0o600 })
  const compatibleImage: MediaV2Model = { ...referenceImage, model_version: 'synthetic-reference-v2' }
  const compatibleVideo: MediaV2Model = { ...nativeVideo, model_version: 'synthetic-video-v2', pricing: { ...nativeVideo.pricing,
    display: 'Synthetic updated second unit', policy_revision: 'e'.repeat(64), specification_rows: [{ id: 'f'.repeat(64),
      parameters: { duration: '30', generate_audio: true }, billing_unit: 'per_second', quantity: 30,
      unit_price_cny: '0.06', total_cny: '1.80', quote_required: true, policy_revision: 'e'.repeat(64) }] } }
  publishedModels = [compatibleImage, compatibleVideo]
  await page.reload({ waitUntil: 'load' }); await settings.click()
  const restored = page.getByRole('dialog', { name: 'Creation preferences', exact: true })
  await expect.poll(() => restored.getByRole('button', { name: `${referenceImage.display_name} ${referenceImage.id}`, exact: true })
    .getAttribute('aria-pressed')).toBe('true')
  expect(await restored.getByRole('combobox', { name: 'Image size', exact: true }).inputValue()).toBe('4K')
  expect(await restored.getByRole('combobox', { name: 'Image aspect ratio', exact: true }).inputValue()).toBe('16:9')
  expect(await restored.getByRole('checkbox', { name: 'voice-b', exact: true }).isChecked()).toBe(true)
  expect(await restored.getByRole('checkbox', { name: 'voice-a', exact: true }).isChecked()).toBe(true)
  await expect.poll(() => restored.getByRole('tab', { name: 'Image', exact: true }).innerText()).toBe('Image')
  await restored.getByRole('tab', { name: 'Video', exact: true }).click()
  await expect.poll(() => restored.getByRole('tab', { name: 'Video', exact: true }).innerText()).toBe('Video')
  expect(await restored.getByRole('combobox', { name: 'Video duration', exact: true }).inputValue()).toBe('30')
  expect(await restored.getByRole('checkbox', { name: 'Generated audio', exact: true }).isChecked()).toBe(true)
  expect(await restored.getByRole('button', { name: 'Save', exact: true }).isDisabled()).toBe(true)
  const compatibleCatalogResponse = await scaffold.hostFetch('/credits/api/media/preferences/catalog')
  expect(compatibleCatalogResponse.ok).toBe(true)
  const compatibleCatalog = await compatibleCatalogResponse.json() as { payload: MediaPreferencesCatalog }
  expect(compatibleCatalog.payload.catalog.image.find(model => model.id === referenceImage.id)?.native?.model_version)
    .toBe(compatibleImage.model_version)
  expect(compatibleCatalog.payload.catalog.video.find(model => model.id === nativeVideo.id)?.native?.model_version)
    .toBe(compatibleVideo.model_version)
  expect(compatibleCatalog.payload.image).toEqual(saved.payload.image); expect(compatibleCatalog.payload.video).toEqual(saved.payload.video)
  expect((await readFile(join(state, 'media-preferences', `${saved.payload.scope}.v2.json`))).equals(successorBytes)).toBe(true)
  await page.screenshot({ path: join(evidence, 'compatible-version-refresh.png'), animations: 'disabled' })
  await page.keyboard.press('Escape'); await restored.waitFor({ state: 'detached' })
  const incompatibleVideo: MediaV2Model = { ...compatibleVideo, model_version: 'synthetic-video-v3',
    parameters_schema: { ...compatibleVideo.parameters_schema, properties: {
      ...videoParameters, duration: { ...videoParameters.duration, enum: ['15'] },
    } } }
  publishedModels = [compatibleImage, incompatibleVideo]
  await settings.click(); await restored.waitFor()
  await restored.getByRole('tab', { name: 'Video', exact: true }).click()
  await expect.poll(() => restored.getByRole('tab', { name: 'Video', exact: true }).innerText()).toContain('Saved model unavailable')
  expect(await restored.getByRole('combobox', { name: 'Video duration', exact: true }).inputValue()).toBe('30')
  const withdrawnOption = restored.getByRole('combobox', { name: 'Video duration', exact: true })
    .getByRole('option', { name: '30', exact: true })
  // isDisabled follows the wrapping label to its select; check the retained option itself.
  await expect.poll(async () => await withdrawnOption.getAttribute('disabled') !== null).toBe(true)
  const withdrawnOptionState = await withdrawnOption.evaluate(element => ({ tag: element.tagName,
    disabled: element instanceof HTMLOptionElement && element.disabled,
    selected: element instanceof HTMLOptionElement && element.selected,
    value: element.getAttribute('value'), outerHTML: element.outerHTML, parentSelectDisabled: element.closest('select')?.disabled }))
  expect(withdrawnOptionState).toMatchObject({ tag: 'OPTION', disabled: true, selected: true, value: '30', parentSelectDisabled: false })
  expect(await restored.getByRole('combobox', { name: 'Video duration', exact: true }).isEnabled()).toBe(true)
  expect(await restored.getByRole('checkbox', { name: 'Generated audio', exact: true }).isChecked()).toBe(true)
  expect(await restored.getByRole('button', { name: 'Save', exact: true }).isDisabled()).toBe(true)
  expect((await readFile(join(state, 'media-preferences', `${saved.payload.scope}.v2.json`))).equals(successorBytes)).toBe(true)
  expect(requests.filter(row => row.path.includes('/media-v2/') && row.method !== 'GET')).toEqual([])
  await page.screenshot({ path: join(evidence, 'removed-enum-retained.png'), animations: 'disabled' })
  await page.keyboard.press('Escape'); await restored.waitFor({ state: 'detached' })
  const restoredVideo: MediaV2Model = { ...compatibleVideo, model_version: 'synthetic-video-v4-restored' }
  publishedModels = [compatibleImage, restoredVideo]
  await settings.click(); await restored.waitFor()
  await restored.getByRole('tab', { name: 'Video', exact: true }).click()
  await expect.poll(() => restored.getByRole('tab', { name: 'Video', exact: true }).innerText()).toBe('Video')
  expect(await restored.getByRole('combobox', { name: 'Video duration', exact: true }).inputValue()).toBe('30')
  expect((await readFile(join(state, 'media-preferences', `${saved.payload.scope}.v2.json`))).equals(successorBytes)).toBe(true)
  const geometry: unknown[] = []
  for (const [theme, width] of [['dark', 1440], ['light', 580]] as const) {
    await page.emulateMedia({ colorScheme: theme }); await page.setViewportSize({ width, height: 900 })
    await restored.getByRole('tab', { name: 'Video', exact: true }).click()
    expect(await restored.getByRole('combobox', { name: 'Video duration', exact: true }).inputValue()).toBe('30')
    expect(await restored.getByRole('checkbox', { name: 'Generated audio', exact: true }).isChecked()).toBe(true)
    await expect.poll(() => restored.evaluate(element => getComputedStyle(element).visibility)).toBe('visible')
    const rect = await restored.boundingBox()
    expect(rect).not.toBe(null)
    expect(rect!.x).toBeGreaterThanOrEqual(0); expect(rect!.x + rect!.width).toBeLessThanOrEqual(width)
    expect(rect!.y).toBeGreaterThanOrEqual(0); expect(rect!.y + rect!.height).toBeLessThanOrEqual(900)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    geometry.push({ theme, width, rect })
    await page.screenshot({ path: join(evidence, `${theme}-${width}.png`), animations: 'disabled' })
    await page.keyboard.press('Escape'); await restored.waitFor({ state: 'detached' })
    expect(await settings.evaluate(element => element === document.activeElement)).toBe(true)
    await settings.click(); await restored.waitFor()
  }
  await page.mouse.click(5, 5); await restored.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 1440, height: 1000 })
  const settled = scaffold.whenTurnSettled(30000)
  const input = page.locator('[data-composer-input][contenteditable="true"]').last()
  await input.fill('Read the exact video catalog with my saved native preferences. Do not upload, quote, generate or charge.')
  await input.press('Enter')
  const sessionId = await settled, events = await readPersistedEvents(scaffold, sessionId)
  expect(events.filter(row => row.type === 'tool/call').map(row => row.data.name)).toEqual(['list_media_models_v2'])
  const selection = events.find(row => row.type === 'media/request-selection')?.data
  expect(selection).toMatchObject({ state: 'selected', image: saved.payload.image, video: saved.payload.video })
  const tool = events.find(row => row.type === 'tool/result')
  if (tool?.type !== 'tool/result') throw new Error('Expected the real native catalog tool result')
  expect(tool.data.message.isError).not.toBe(true)
  const text = tool.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('')
  expect(JSON.parse(text)).toMatchObject({ status: 'listed', details_included: true,
    chat_preferences: { state: 'selected', image: saved.payload.image, video: saved.payload.video },
    models: [{ id: nativeVideo.id, model_version: restoredVideo.model_version, parameters_schema: nativeVideo.parameters_schema }] })
  expect(chatCalls).toBe(2); expect(forbidden).toEqual([]); expect(external).toEqual([])
  expect(console.pageErrors).toEqual([])
  await writeFile(join(evidence, 'events.private.json'), JSON.stringify(events, null, 2) + '\n', { mode: 0o600 })
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ status: 'passed', actualBuiltHostAndClient: true,
    fixtureOnly: true, saved: saved.payload, successorSHA256: sha(successorBytes), geometry, requests, forbidden, external,
    chatCalls, mediaUploads: 0, mediaQuotes: 0, mediaSubmissions: 0, sourceNativeModels: [referenceImage, nativeVideo],
    versionRefresh: { compatibleCatalog: compatibleCatalog.payload, withdrawnDurationModelVersion: incompatibleVideo.model_version,
      withdrawnOptionState,
      restoredCurrentModelVersion: restoredVideo.model_version, originalSuccessorUnchanged: true },
    pageErrors: console.pageErrors, limits: 'Synthetic loopback catalog, account and assistant; no supplier, paid or model qualification.' }, null, 2) + '\n')
})
