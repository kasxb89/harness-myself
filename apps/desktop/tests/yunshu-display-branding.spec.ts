/** Product copy uses Yunshu while installed identities remain compatible with existing user data. */
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { expect, it } from 'vitest'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'

const languages = ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'] as const
const introductionOwners = {
  zh: 'onboardingZh', en: 'onboardingEn', ja: 'onboardingJa', es: 'onboardingEs',
  fr: 'onboardingFr', de: 'onboardingDe', ru: 'onboardingRu', pt: 'onboardingPt',
}
const desktopSource = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

// Inspect declaration-owned text without importing Client programs into the Host test face.
function clientCopy(path: string, owner: string): Record<string, string> {
  const text = readFileSync(new URL(`../../../packages/client/${path}`, import.meta.url), 'utf8')
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const declaration = source.statements.filter(ts.isVariableStatement)
    .flatMap(statement => statement.declarationList.declarations)
    .find(item => ts.isIdentifier(item.name) && item.name.text === owner)
  let initializer = declaration?.initializer
  while (initializer !== undefined && (ts.isAsExpression(initializer)
    || ts.isSatisfiesExpression(initializer) || ts.isParenthesizedExpression(initializer))) initializer = initializer.expression
  if (initializer === undefined || !ts.isObjectLiteralExpression(initializer)) {
    throw new Error(`${path}: ${owner} has no locale object literal`)
  }
  const copy: Record<string, string> = {}
  for (const property of initializer.properties) {
    if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
      && ts.isStringLiteralLike(property.initializer)) copy[property.name.text] = property.initializer.text
  }
  return copy
}

it.each(languages)('uses Yunshu in account and service guidance in %s', (language) => {
  const brand = language === 'zh' ? '云枢' : 'Yunshu'
  const remote = clientCopy('remote-connection/src/client/locales.ts', language)
  const pairing = clientCopy('remote-connection/src/client/pairing-locales.ts', language)
  const account = clientCopy('ui-settings-account/src/client/locales.ts', language)
  const office = clientCopy('ui-sidebar-documentpreview/src/client/office/locales.ts', language)
  const plugins = clientCopy('ui-plugin-manager/src/client/locales.ts', language)
  const introduction = clientCopy('ui-settings-account/src/client/locales/onboarding.ts', introductionOwners[language])
  expect(remote.addressDescription).toContain(brand)
  expect(account.settingsSignedOutTitle).toContain(brand)
  expect(office.unavailable).toContain(brand)
  expect(introduction.onboardingBrand).toBe(brand)
  for (const dictionary of [remote, pairing, account, office, plugins, introduction]) {
    for (const value of Object.values(dictionary)) expect(value).not.toContain('DeepSeek Harness')
  }
})

it('labels native update windows and uninstall reports with the product name', () => {
  expect(desktopSource('installer/restart-banner.h')).toContain(String.raw`SetWindowTextW(title, L"\u4e91\u67a2");`)
  expect(desktopSource('installer/restart-status.h')).toContain(String.raw`SetWindowTextW(window, L"\u4e91\u67a2");`)
  const report = desktopSource('installer/uninstall-report.h')
  expect(report).toContain('Yunshu uninstall report')
  expect(report).toContain('Yunshu-uninstall-report.txt')
  expect(desktopSource('installer/uninstall.nsh')).toContain(String.raw`$TEMP\Yunshu-uninstall-$0.txt`)
  for (const file of ['installer/restart-banner.h', 'installer/restart-status.h', 'installer/uninstall-report.h']) {
    expect(desktopSource(file)).not.toContain('DeepSeek Harness')
  }
})

it('retains the application, protocol, command and historical executable identities', () => {
  const config = createElectronBuilderConfig({ DSH_DESKTOP_APP_ID: 'com.deepseek.harness', DSH_DESKTOP_UNSIGNED: '1' }, 'win32', 'x64')
  expect(config.appId).toBe('com.deepseek.harness')
  expect(config.productName).toBe('云枢')
  expect(config.protocols).toEqual([{ name: '云枢', schemes: ['dsh'] }])
  expect(config.win.executableName).toBe('Yunshu')
  expect(config.extraMetadata).not.toHaveProperty('name')
  const uninstall = desktopSource('installer/uninstall.nsh')
  expect(uninstall).toContain('ReadEnvStr $UnHome DSH_HOME')
  expect(uninstall).toContain(String.raw`"Software\DeepSeekHarness\Command"`)
  expect(uninstall).toContain(String.raw`"Software\Classes\dsh"`)
  expect(desktopSource('scripts/uninstall-registration.ps1')).toContain("$ExecutableName = 'DeepSeek Harness.exe'")
})
