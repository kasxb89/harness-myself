/** Build-time smoke budgets distinguish translated Intel macOS from native execution. */

import { describe, expect, it } from 'vitest'
import { resolveRuntimeSmokeBudgets } from '../scripts/runtime-smoke-budget.ts'

describe('runtime smoke budgets', () => {
  it('bounds the complete translated Intel payload and Host readiness separately', () => {
    expect(resolveRuntimeSmokeBudgets(
      { platform: 'darwin', arch: 'x64' }, { platform: 'darwin', arch: 'arm64' },
    )).toEqual({ hostReadinessMs: 240_000, payloadMs: 360_000 })
  })

  it.each([
    { name: 'native Apple Silicon', host: { platform: 'darwin', arch: 'arm64' }, target: { platform: 'darwin', arch: 'arm64' } },
    { name: 'native Intel macOS', host: { platform: 'darwin', arch: 'x64' }, target: { platform: 'darwin', arch: 'x64' } },
    { name: 'Windows x64', host: { platform: 'win32', arch: 'x64' }, target: { platform: 'win32', arch: 'x64' } },
    { name: 'Windows ARM preparing x64', host: { platform: 'win32', arch: 'arm64' }, target: { platform: 'win32', arch: 'x64' } },
    { name: 'Linux x64', host: { platform: 'linux', arch: 'x64' }, target: { platform: 'linux', arch: 'x64' } },
    { name: 'Linux ARM preparing x64', host: { platform: 'linux', arch: 'arm64' }, target: { platform: 'linux', arch: 'x64' } },
    { name: 'non-macOS ARM parent with macOS target', host: { platform: 'linux', arch: 'arm64' }, target: { platform: 'darwin', arch: 'x64' } },
    { name: 'Apple Silicon parent with Windows target', host: { platform: 'darwin', arch: 'arm64' }, target: { platform: 'win32', arch: 'x64' } },
    { name: 'Apple Silicon parent with Linux target', host: { platform: 'darwin', arch: 'arm64' }, target: { platform: 'linux', arch: 'x64' } },
  ] as const)('retains original budgets for $name', ({ host, target }) => {
    expect(resolveRuntimeSmokeBudgets(target, host)).toEqual({ hostReadinessMs: 120_000, payloadMs: 120_000 })
  })

  it('uses the real executing process when the parent is omitted', () => {
    const target = { platform: 'darwin' as const, arch: 'x64' }
    expect(resolveRuntimeSmokeBudgets(target)).toEqual(resolveRuntimeSmokeBudgets(target, {
      platform: process.platform, arch: process.arch,
    }))
    expect(resolveRuntimeSmokeBudgets({ platform: process.platform, arch: process.arch }))
      .toEqual({ hostReadinessMs: 120_000, payloadMs: 120_000 })
  })
})
