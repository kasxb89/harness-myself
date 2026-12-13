import { parseEnv } from 'node:util'
import { validateDesktopPackageEnvironment } from '../scripts/desktop-package-environment.mjs'
import { describe, expect, it } from 'vitest'
import { windowsCiVersion, windowsCiSettings } from '../scripts/prepare-windows-ci.mjs'

const inputs = { PACKAGE_BUILD_VERSION: 'auto', GITHUB_RUN_NUMBER: '42', GITHUB_RUN_ATTEMPT: '2' }
const now = new Date('2026-10-09T01:02:03Z')

describe('manual Windows CI version', () => {
  it('uses the selected product prefix and UTC run identity', () => {
    expect(windowsCiVersion(inputs, '0.2.1-alpha.1', now)).toBe('0.2.1-alpha.1.20261009.42.2')
    expect(windowsCiVersion(inputs, '0.2.1', now)).toBe('0.2.1-test.20261009.42.2')
  })
  it.each(['0.2.1-alpha.1', '0.2.1-alpha.1.20261009.7'])('accepts explicit version %s without run identity', (version) => {
    expect(windowsCiVersion({ PACKAGE_BUILD_VERSION: version }, '0.2.1-alpha.1', now)).toBe(version)
  })
  it.each(['', 'bad', '0.3.0'])('reports checkout-specific guidance for %s', (version) => {
    expect(() => windowsCiVersion({ PACKAGE_BUILD_VERSION: version }, '0.2.1-alpha.1', now))
      .toThrow(/version_mode=build-number, or use 0\.2\.1-alpha\.1, or e\.g\. 0\.2\.1-alpha\.1\.20261009\.1/u)
  })
  it.each([{ GITHUB_RUN_NUMBER: '0' }, { GITHUB_RUN_ATTEMPT: '1\nINJECTED=value' }])('rejects invalid run identity %j', (override) => {
    expect(() => windowsCiVersion({ ...inputs, ...override }, '0.2.1', now)).toThrow(/positive integer/u)
  })
})


it('resolves the selected version policy independently of the update channel', () => {
  expect(windowsCiVersion({ ...inputs, PACKAGE_VERSION_MODE: 'default', DSH_PACKAGING_PRESET: 'production' }, '1.2.3', now)).toBe('1.2.3')
  expect(windowsCiVersion({ ...inputs, PACKAGE_VERSION_MODE: 'default', DSH_PACKAGING_PRESET: 'test' }, '1.2.3', now)).toBe('1.2.3-test.20261009.42.2')
  expect(windowsCiVersion({ PACKAGE_VERSION_MODE: 'follow-dsh' }, '1.2.3-alpha.1', now)).toBe('1.2.3-alpha.1')
  expect(() => windowsCiVersion({ PACKAGE_VERSION_MODE: 'manual', PACKAGE_BUILD_VERSION: 'auto' }, '1.2.3', now)).toThrow(/explicit version/u)
  expect(() => windowsCiVersion({ PACKAGE_VERSION_MODE: 'invalid' }, '1.2.3', now)).toThrow(/version mode/u)
})

describe('isolated package environment', () => {
  const inputs = {
    PACKAGE_BUILD_VERSION: 'auto',
    GITHUB_RUN_NUMBER: '42',
    GITHUB_RUN_ATTEMPT: '2',
  }
  const productVersion = '0.2.1-alpha.1'
  const now = new Date('2026-10-08T23:59:59Z')

  describe('manual Windows package inputs', () => {
    it('numbers fresh runners and reruns without storage credentials', () => {
      const result = windowsCiSettings(inputs, productVersion, now)
      expect(result.version).toBe('0.2.1-alpha.1.20261008.42.2')
      const settings = parseEnv(result.settings)
      expect(() => { validateDesktopPackageEnvironment(settings, { platform: 'win32', arch: 'x64' }, { unsigned: true }) }).not.toThrow()
      expect(settings).toEqual({ DSH_DESKTOP_APP_ID: 'com.deepseek.harness' })
    })

    it('accepts an explicit version without a GitHub run identity', () => {
      const result = windowsCiSettings({ ...inputs, PACKAGE_BUILD_VERSION: '0.2.1-alpha.1.20261008.7',
        GITHUB_RUN_NUMBER: undefined, GITHUB_RUN_ATTEMPT: undefined }, productVersion, now)
      expect(result.version).toBe('0.2.1-alpha.1.20261008.7')
    })

    it('uses the stable product test prefix without policy inputs', () => {
      const result = windowsCiSettings(inputs, '0.2.1', now)
      expect(result.version).toBe('0.2.1-test.20261008.42.2')
      expect(() => { validateDesktopPackageEnvironment(parseEnv(result.settings), { platform: 'win32', arch: 'x64' }, { unsigned: true }) }).not.toThrow()
    })

    it('ignores obsolete policy inputs and exposes only the public app identity', () => {
      const result = windowsCiSettings({ ...inputs, PACKAGE_DEPLOYMENT: 'invalid',
        PACKAGE_POLICY_ORIGIN: 'not-an-origin', PACKAGE_LOGIN_ORIGINS: 'not-an-origin',
      }, productVersion, now)
      expect(parseEnv(result.settings)).toEqual({ DSH_DESKTOP_APP_ID: 'com.deepseek.harness' })
    })

    it.each([
      { PACKAGE_BUILD_VERSION: '' },
      { PACKAGE_BUILD_VERSION: '0.3.0' },
      { GITHUB_RUN_NUMBER: '0' },
      { GITHUB_RUN_ATTEMPT: '1\nINJECTED=value' },
    ])('rejects invalid manual settings %j', (override) => {
      expect(() => windowsCiSettings({ ...inputs, ...override }, productVersion, now)).toThrow()
    })
  })
})
