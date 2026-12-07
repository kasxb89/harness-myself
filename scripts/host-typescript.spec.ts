import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveHostTypeScriptHeapMb } from './host-typescript.ts'

const GIB = 1024 ** 3
const root = resolve(import.meta.dirname, '..')

describe('Host compiler memory budget', () => {
  it.each([
    [8, 0, 6144],
    [12, 0, 6144],
    [16, 0, 6144],
    [24, 0, 8192],
    [64, 0, 8192],
    [64, 8, 6144],
    [8, 64, 6144],
  ])('selects %i GiB physical memory with a %i GiB limit as %i MiB heap', (physical, constrained, expected) => {
    expect(resolveHostTypeScriptHeapMb(physical * GIB, constrained * GIB)).toBe(expected)
  })

  it.each([
    [4, 2048],
    [6, 4096],
    [7, 5120],
  ])('reserves at least 2 GiB on a %i GiB machine', (physical, expected) => {
    expect(resolveHostTypeScriptHeapMb(physical * GIB, 0)).toBe(expected)
  })

  it('allows an explicit heap within the process memory budget', () => {
    expect(resolveHostTypeScriptHeapMb(16 * GIB, 0, '9216')).toBe(9216)
    expect(resolveHostTypeScriptHeapMb(64 * GIB, 8 * GIB, '6144')).toBe(6144)
  })

  it.each(['', '0', '-1', '6.5', '6144MiB', ' 6144', '999999999999999999999'])('rejects invalid heap override %j', (override) => {
    expect(() => resolveHostTypeScriptHeapMb(16 * GIB, 0, override)).toThrow('DSH_HOST_TSC_HEAP_MB')
  })

  it('rejects an override that would consume reserved system or container memory', () => {
    expect(() => resolveHostTypeScriptHeapMb(16 * GIB, 0, '12289')).toThrow('at most 12288')
    expect(() => resolveHostTypeScriptHeapMb(64 * GIB, 8 * GIB, '6145')).toThrow('at most 6144')
  })

  it('fails before launching the compiler when no heap remains after the system reserve', () => {
    expect(() => resolveHostTypeScriptHeapMb(2 * GIB, 0)).toThrow('use a larger build machine')
  })

  it('runs the installed compiler and preserves compiler failures', () => {
    const run = (args: string[]) => spawnSync(process.execPath, [
      '--import', 'tsx/esm', resolve(root, 'scripts/host-typescript.ts'), ...args,
    ], { cwd: root, env: { ...process.env, DSH_HOST_TSC_HEAP_MB: '256' }, encoding: 'utf8' })
    const version = run(['--version'])
    expect(version.status, version.stderr).toBe(0)
    expect(version.stdout).toContain('old-space budget 256 MiB')
    expect(version.stdout).toContain('Version ')
    const failure = run(['--dsh-invalid-compiler-option'])
    expect(failure.status).not.toBe(0)
    expect(failure.stdout).toContain("Unknown compiler option '--dsh-invalid-compiler-option'")
    expect(failure.stderr).toContain('compiler exited with')
  })
})
