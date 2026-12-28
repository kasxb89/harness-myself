/** Validate the assembled application, including native Office conversion outside ASAR. */
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { desktopArtifactOutput, resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths, unpackedDesktopPaths } from './desktop-build-paths.mjs'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { resolveDesktopPackageTarget } from './package-target.ts'
import { verifyMacOSRuntimeArchitecture } from './macos-runtime-architecture.mjs'

const paths = resolveDesktopTargetBuildPaths()
const { values } = parseArgs({ options: { unsigned: { type: 'boolean', default: false }, 'skip-notarization': { type: 'boolean', default: false } }, allowPositionals: false })
const target = resolveDesktopBuildTarget()
const windows = target === 'win-x64'
const artifacts = desktopArtifactOutput(paths, { unsigned: values.unsigned, skipNotarization: values['skip-notarization'] }).directory
const { executable, resources } = unpackedDesktopPaths(artifacts, target)
const descriptor = await verifyDesktopRuntime(paths.dsh, readDesktopRuntime(paths.dsh).release.version,
  resolveDesktopPackageTarget(target))
if (windows && !values.unsigned) await verifyWindowsCode(dirname(executable))
if (target === 'mac-arm64' || target === 'mac-x64') {
  const arch = target === 'mac-arm64' ? 'arm64' : 'x64'
  // smokePreparedRuntime verifies the archived dsh inventory against this exact materialized tree.
  const prepared = verifyMacOSRuntimeArchitecture(paths.dsh, arch)
  const inventory = verifyMacOSRuntimeArchitecture(resolve(resources, '../..'), arch)
  console.log(`desktop macOS architecture: prepared=${prepared.count}, assembled=${inventory.count}, arch=${inventory.arch}`)
}
await smokePreparedRuntime(join(resources, 'app.asar', 'dsh'), executable, join(resources, 'runtime'), descriptor)
