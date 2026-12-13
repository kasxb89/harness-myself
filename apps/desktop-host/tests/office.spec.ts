/** Host selection and lifetime of the payload consumed by the shared Web Office bundle. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { configureDesktopRuntime } from '../src/office.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'desktop-office-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'runtime', 'primary-runtime')
  const host = join(root, 'app.asar', 'dsh')
  const cli = join(root, 'app.asar.unpacked', 'dsh', 'node_modules', '@deepseek-ai', 'libreoffice-kit', 'lib', 'cli.js')
  const windows = process.platform === 'win32'
  const python = join(source, 'dependencies', 'python', windows ? 'python.exe' : 'bin/python3')
  const node = join(source, 'dependencies', 'node', 'bin', windows ? 'node.exe' : 'node')
  for (const path of [python, node]) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'fixture interpreter')
  }
  await mkdir(join(source, 'dependencies', 'node', 'node_modules'))
  await mkdir(join(source, 'dependencies', 'python', windows ? 'Lib' : 'lib/python3.12', 'site-packages'), { recursive: true })
  await writeFile(join(source, 'runtime.json'), JSON.stringify({ desktopVersion: '1.2.3', platform: process.platform,
    arch: process.arch, python: '3.12.14', node: process.versions.node, pythonPackages: {} }))
  return { source, host, cli, node, python }
}

it('binds standalone Office CLI, skill, Node and Python paths for one launch without changing the parent environment', async () => {
  const { source, host, cli, node, python } = await fixture()
  const environment = { DSH_BUNDLED_OFFICE_CLI: 'untrusted', DSH_BUNDLED_OFFICE_SKILLS: 'untrusted' }
  const before = process.env.DSH_PRIMARY_RUNTIME
  await expect(configureDesktopRuntime(source, host, environment)).rejects.toThrow('outside the application archive')
  expect(environment).not.toHaveProperty('DSH_PRIMARY_RUNTIME')
  await mkdir(dirname(cli), { recursive: true })
  await writeFile(cli, 'export {}')
  await configureDesktopRuntime(source, host, environment)
  expect(environment).toEqual({ DSH_PRIMARY_RUNTIME: source, DSH_BUNDLED_PYTHON_EXECUTABLE: python,
    DSH_BUNDLED_OFFICE_CLI: cli, DSH_BUNDLED_OFFICE_SKILLS: join(dirname(source), 'office-skills'), DSH_BUNDLED_OFFICE_NODE: node })
  expect(process.env.DSH_PRIMARY_RUNTIME).toBe(before)
})

it('rejects a missing installed payload but lets standalone development use the packaged skills', async () => {
  const environment = { DSH_PRIMARY_RUNTIME: '/untrusted', DSH_BUNDLED_PYTHON_EXECUTABLE: '/untrusted' }
  await expect(configureDesktopRuntime('relative', join('app.asar', 'dsh'), environment)).rejects.toThrow('absolute path')
  await configureDesktopRuntime('relative', 'dsh', environment)
  expect(environment).toEqual({})
})
