/** Resolve a manual Windows build version and validate the selected machine preset. */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { desktopCiVersion as windowsCiVersion } from './desktop-ci-version.mjs'
export { desktopCiVersion as windowsCiVersion } from './desktop-ci-version.mjs'
import { loadDesktopPackageEnvironment, validateDesktopPackageEnvironment } from './desktop-package-environment.mjs'
import { resolveWindowsPackageSettings } from './windows-package-settings.mjs'
import { desktopBuildVersionPrefix, validateDesktopBuildVersion } from './desktop-build-version.mjs'

/**
 * Validate manual inputs without reading local credentials or querying release storage.
 * @param {NodeJS.ProcessEnv} environment Manual inputs and GitHub run identity.
 * @param {string} productVersion Version declared by the selected checkout.
 * @param {Date} now Time used for the UTC date segment.
 * @returns {{ version: string, settings: string }} Validated version and public dotenv content.
 */
export function windowsCiSettings(environment, productVersion, now = new Date()) {
  const requested = environment.PACKAGE_BUILD_VERSION?.trim()
  if (!requested) throw new Error('Build version is required; use auto or a full version')
  let candidate = requested
  if (requested === 'auto') {
    for (const name of ['GITHUB_RUN_NUMBER', 'GITHUB_RUN_ATTEMPT']) {
      if (!/^[1-9]\d*$/u.test(environment[name] ?? '')) throw new Error(`${name} must be a positive integer`)
    }
    const date = now.toISOString().slice(0, 10).replaceAll('-', '')
    candidate = `${desktopBuildVersionPrefix(productVersion)}${date}.${environment.GITHUB_RUN_NUMBER}.${environment.GITHUB_RUN_ATTEMPT}`
  }
  const version = validateDesktopBuildVersion(candidate, productVersion)
  const settings = 'DSH_DESKTOP_APP_ID=com.deepseek.harness\n'
  return { version, settings }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const appRoot = resolve(import.meta.dirname, '..')
  const product = JSON.parse(readFileSync(resolve(appRoot, 'package.json'), 'utf8'))
  if (process.env.PACKAGE_SIGNING === undefined && process.env.DSH_PACKAGING_PRESET === undefined) {
    const result = windowsCiSettings(process.env, product.version)
    if (!process.env.GITHUB_OUTPUT || !process.env.GITHUB_STEP_SUMMARY) throw new Error('Run this adapter from GitHub Actions')
    writeFileSync(resolve(appRoot, '.env.windows'), result.settings, { flag: 'wx' })
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${result.version}\n`)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Windows x64 unsigned installer\n\nVersion: ${result.version}\n\nCommit: ${process.env.GITHUB_SHA}\n`)
  } else {
    const version = windowsCiVersion(process.env, product.version)
    const mode = process.env.PACKAGE_SIGNING
    if (mode !== 'unsigned' && mode !== 'signed') throw new Error('Select unsigned or signed packaging')
    if (!process.env.DSH_PACKAGING_PRESET) throw new Error('Select a machine preset')
    const environment = loadDesktopPackageEnvironment('win32', process.env, appRoot, { unsigned: mode === 'unsigned' })
    // Machine-owned secrets are not automatically known to the Actions log masker.
    for (const [name, value] of Object.entries(environment)) {
      if (/TOKEN|PASSWORD|SECRET/iu.test(name) && value) {
        const escaped = value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
        process.stdout.write(`::add-mask::${escaped}\n`)
      }
    }
    validateDesktopPackageEnvironment(environment, { platform: 'win32', arch: 'x64' }, { unsigned: mode === 'unsigned' })
    console.log(`Windows installer compression level: ${resolveWindowsPackageSettings(environment).compressionLevel}`)
    if (!process.env.GITHUB_OUTPUT || !process.env.GITHUB_STEP_SUMMARY) throw new Error('Run this adapter from GitHub Actions')
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Windows x64 ${mode} installer\n\nVersion: ${version}\n\nCommit: ${execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}\n\nChannel: ${process.env.DSH_DESKTOP_UPDATE_CHANNEL}\n\nSource: ${process.env.PACKAGE_SOURCE_REF}\n\nPreset: ${process.env.DSH_PACKAGING_PRESET}\n`)
  }
}
