// The Host's native-onboarding setting must reach the assembled browser before its dialogs register.
import { credentialKeyId, credentialKeyScope } from '@deepseek-ai/dsh-credentials'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import {
  acknowledgeReloadConnectionLoss, assertFixtureInventory, captureStableAria, compareOrRefreshGolden,
  launchWebScaffold, watchConsole, webSnapshotMode, WELCOME_NOTICE_COPY, type WebScaffold,
  WELCOME_NOTICE_ACK_FIELD, WELCOME_NOTICE_SETTINGS_NAMESPACE,
} from './scaffold.ts'
import { openSettings, ZH_BROWSER_LOCALE, saveFailureShot } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/onboarding-native', import.meta.url))
const SIGNED_OUT_MENU_EXPECTED = join(SNAPSHOT_DIR, 'signed-out-menu.expected.md')
const MODE = webSnapshotMode()

describe.skipIf(MODE === 'record').each([false, true])('web e2e: native credential onboarding (desktop marker: %s)', (desktop) => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>
  const events: SessionEvent[] = []

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      deepSeekMissingCredential: true,
      welcomeNoticePending: true,
      extraOverlayPath: [
        fileURLToPath(new URL('./fixtures/stock-account-ui.patch.yml', import.meta.url)),
        fileURLToPath(new URL('./fixtures/stock-deepseek-onboarding.patch.yml', import.meta.url)),
        ...desktop ? [] : [fileURLToPath(new URL('./fixtures/onboarding-native/cordis.patch.yml', import.meta.url))],
      ],
    })
    scaffold.ctx.on('session/event', (_session, event: SessionEvent) => { events.push(event) })
    // The explicit loopback route reaches the unsigned-in guard before any model-directory request.
    expect(scaffold.ctx.settings.describe().find(row => row.ns === 'llm-pi-ai')?.value)
      .toMatchObject({ providers: { 'yunshu-local': { baseURL: 'http://127.0.0.1:9/v1' } } })
    await expect(scaffold.ctx.llm.listModels('yunshu-local'))
      .rejects.toThrow('请先登录产品账号，再读取可用模型。')
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: ZH_BROWSER_LOCALE })
    // The shared menu golden uses the Linux shortcut profile on every test host.
    await page.addInitScript(() => { Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' }) })
    if (desktop) await page.addInitScript(() => { Object.defineProperty(globalThis, 'dshDesktop', { value: { protocolVersion: 1 } }) })
    tripwire = watchConsole(page)
  })

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  it('keeps Models settings without a preview notice, extra credential dialog, or credential write', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-onboarding-native'))
    const credentialWrites: string[] = []
    scaffold.ctx.on('credentials/reference-updated', (ref) => { credentialWrites.push(ref) })
    scaffold.ctx.on('credentials/record-updated', (key) => {
      // Signing in and recognizing this browser update Token's device journal.
      if (credentialKeyScope(key) === 'host-authentication-token' && credentialKeyId(key).startsWith('device-credentials-')) return
      credentialWrites.push(key)
    })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const welcome = page.getByRole('dialog', { name: WELCOME_NOTICE_COPY.zh.title })
    const noticeVersion = () => {
      const value = scaffold.ctx.settings.describe().find(row => row.ns === WELCOME_NOTICE_SETTINGS_NAMESPACE)?.value
      if (typeof value !== 'object' || value === null) throw new Error('General settings unavailable')
      return WELCOME_NOTICE_ACK_FIELD in value ? value[WELCOME_NOTICE_ACK_FIELD] : undefined
    }

    for (const reload of [false, true]) {
      if (reload) {
        // Product and native shells do not revive the optional browser notice or overwrite old acknowledgements.
        await scaffold.ctx.settings.mutate(WELCOME_NOTICE_SETTINGS_NAMESPACE, [{
          op: 'set', path: [WELCOME_NOTICE_ACK_FIELD], value: 'previous-copy-version',
        }])
        const warningsBefore = tripwire.warnings.length
        await page.reload({ waitUntil: 'load' })
        acknowledgeReloadConnectionLoss(tripwire, warningsBefore)
      }
      const accountMenu = page.getByRole('button', { name: '账号菜单', exact: true })
      await accountMenu.waitFor()
      expect(await accountMenu.textContent()).toBe('更多')
      const triggerBox = (await accountMenu.boundingBox())!
      expect(Math.abs(triggerBox.height - 32)).toBeLessThan(1)
      await accountMenu.click()
      const menu = page.getByRole('menu')
      await menu.waitFor()
      expect(await menu.getByRole('menuitem').count()).toBe(3)
      for (const name of ['设置', '意见反馈', '登录']) {
        expect(await menu.getByRole('menuitem', { name, exact: true }).count()).toBe(1)
      }
      const menuBox = (await menu.boundingBox())!
      expect(Math.abs(menuBox.width - 124)).toBeLessThan(1)
      expect(Math.abs(menuBox.height - 128)).toBeLessThan(1)
      expect(Math.abs(triggerBox.y - (menuBox.y + menuBox.height) - 4)).toBeLessThan(1)
      for (const row of await menu.getByRole('menuitem').all()) {
        const rowBox = (await row.boundingBox())!
        expect(Math.abs(rowBox.height - 40)).toBeLessThan(1)
        expect(Math.abs(menuBox.width - rowBox.width - 8)).toBeLessThan(1)
        const glyph = (await row.locator('svg').first().boundingBox())!
        expect(Math.abs(glyph.width - 14)).toBeLessThan(1)
        expect(Math.abs(glyph.height - 14)).toBeLessThan(1)
      }
      const menuAria = await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(SIGNED_OUT_MENU_EXPECTED, menuAria, MODE)
      await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'detached' })
      expect(await page.getByRole('dialog', { name: '开始使用', exact: true }).count()).toBe(0)
      await openSettings(page, 'zh')
      const settings = page.getByRole('dialog', { name: '设置', exact: true })
      await settings.getByRole('button', { name: '模型', exact: true }).click()
      await settings.getByLabel('API 密钥', { exact: true }).waitFor()
      expect(await settings.getByRole('button', { name: '远程连接', exact: true }).count()).toBe(desktop ? 0 : 1)
      expect(await page.getByRole('dialog', { name: '添加一个 API Key 开始使用' }).count()).toBe(0)
      expect(await welcome.count()).toBe(0)
      expect(credentialWrites).toEqual([])
      expect(noticeVersion()).toBe(reload ? 'previous-copy-version' : undefined)
      const catalog = settings.getByRole('region', { name: '可用聊天模型', exact: true })
      await catalog.getByText('已读取 0 个模型', { exact: true }).waitFor()
      await catalog.getByText('云枢 的模型列表暂时无法读取，请重试', { exact: true }).waitFor()
      expect(await catalog.getByRole('button', { name: '重试', exact: true }).isEnabled()).toBe(true)
      const aria = await captureStableAria(page, '[role="dialog"]', scaffold.workspaceCwd)
      await compareOrRefreshGolden(join(SNAPSHOT_DIR, desktop ? 'models-desktop.expected.md' : 'models.expected.md'), aria, MODE)
      await page.keyboard.press('Escape')
    }
    expect(tripwire.warnings).toEqual([])
    expect(tripwire.pageErrors).toEqual([])
    expect(credentialWrites).toEqual([])
    expect(events.some(event => event.type === 'user/message' || event.type === 'turn/start'
      || event.type === 'request/header' || event.type === 'tool/call')).toBe(false)
    await assertFixtureInventory(SNAPSHOT_DIR, ['models-desktop.expected.md', 'models.expected.md', 'signed-out-menu.expected.md'])
  })
})
