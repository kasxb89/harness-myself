import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { desktopRuntimeFileExclusion } from '../scripts/runtime-file-policy.ts'
import { verifyDesktopRuntime, writeDesktopRuntime } from '../src/runtime-tree.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const windows = { platform: 'win32' as const, arch: 'x64' }

it.each(['sharp', '@img/sharp-linux-x64', 'plugin/node_modules/@img/sharp-libvips-linux-x64'])('replaces %s only in the Linux x64 payload', (path) => {
  expect(desktopRuntimeFileExclusion(path, { platform: 'linux', arch: 'x64' }, 'linux-x64-glibc')).toBeDefined()
  expect(desktopRuntimeFileExclusion(path, windows, 'win32-x64')).toBeUndefined()
})

it('omits development artifacts while preserving executable modules, assets and license files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-file-policy-'))
  const source = join(root, 'source')
  const output = join(root, 'output')
  const removed = [
    '.gitkeep', 'example/.gitkeep',
    '@xmanrui/dsh-im/node_modules/undici/lib/llhttp/.gitkeep',
    'dshmarket/node_modules/undici/lib/llhttp/.gitkeep',
    'example/index.d.ts', 'example/index.d.mts', 'example/index.d.cts',
    'example/index.js.map', 'example/index.mjs.map', 'example/index.cjs.map',
    'example/style.css.map', 'example/index.d.ts.map', 'example/index.d.mts.map',
    'example/index.d.cts.map', 'example/tsconfig.tsbuildinfo',
    'fs-ext/build/Release/obj/fs_ext/native.obj', 'fs-ext/build/Release/fs_ext.pdb',
    'fs-ext/build/Release/fs_ext.lib', 'fs-ext/build/Release/fs_ext.exp',
    'fs-ext/build/Release/fs_ext.iobj', 'fs-ext/build/Release/fs_ext.ipdb',
    'fs-ext/build/binding.sln', 'fs-ext/build/config.gypi',
    'fs-ext/build/fs_ext.vcxproj', 'fs-ext/build/fs_ext.vcxproj.filters',
    'node-pty/prebuilds/win32-arm64/conpty.node',
    'node-pty/prebuilds/linux-x64/pty.node', 'node-pty/prebuilds/darwin-x64/pty.node',
    'node-pty/prebuilds/win32-x64/conpty.pdb',
    '@koromix/koffi-win32-x64/win32_x64/koffi.lib',
    '@mixmark-io/domino/test/entities.html',
    '@mixmark-io/domino/.yarn/plugins/@yarnpkg/plugin-version.cjs',
    '@mixmark-io/domino/.yarn/versions/release.yml',
    '@deepseek-ai/libreoffice-kit-wasm/assets/soffice.data',
    '@deepseek-ai/libreoffice-kit-darwin-arm64/bin/dsoffice',
    '.modules.yaml', '.pnpm-workspace-state-v1.json', '.bin/tool', '.pnpm/cache',
  ]
  const retained = [
    'example/index.js', 'example/index.cjs', 'example/index.mjs', 'example/worker.js',
    'example/source.ts', 'example/src/entry.ts', 'example/test/runtime-fixture.json',
    'example/locale.json', 'example/data.map', 'example/module.wasm',
    'example/package.json', 'example/LICENSE', 'example/NOTICE', 'example/README.md',
    'example/gitkeep', 'example/.gitkeep.json',
    'example/native.lib', 'example/native.obj', 'example/symbols.pdb',
    'fs-ext/build/Release/fs_ext.node', 'fs-ext/build/Release/runtime.dll',
    'node-pty/prebuilds/win32-x64/conpty.node',
    'node-pty/prebuilds/win32-x64/conpty_console_list.node',
    'node-pty/prebuilds/win32-x64/conpty/conpty.dll',
    'node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
    'node-pty/third_party/conpty/win10-x64/OpenConsole.exe',
    '@koromix/koffi-win32-x64/win32_x64/koffi.node',
    '@mixmark-io/domino/lib/HTMLParser.js', '@mixmark-io/domino/lib/EntityParser.js',
    '@mixmark-io/domino/LICENSE', '@mixmark-io/domino/package.json',
    'example/.yarn/runtime.cjs', '@mixmark-io/domino/.yarn-data.json',
    '@img/sharp-win32-x64/lib/libvips-42.dll',
    '@deepseek-ai/libreoffice-kit-win32-x64/bin/dsoffice.exe',
    '@deepseek-ai/libreoffice-kit-win32-x64/sources/core-source.json',
    '@deepseek-ai/libreoffice-kit-win32-x64/licenses/MPL-2.0.txt',
    '@deepseek-ai/dsh/lib/index.js', '@deepseek-ai/dsh/lib/bin.js',
    '@deepseek-ai/dsh-session/lib/index.js',
    '@deepseek-ai/dsh/src/bin.ts', '@deepseek-ai/dsh/docs/architecture.md',
    '@deepseek-ai/dsh/docs/upgrade-guide/v0.2.0/example/guide.md',
    '@deepseek-ai/dsh-session/src/index.ts',
    '@deepseek-ai/dsh-client-ui-chat/src/client/Page.tsx',
  ]
  try {
    const runtime = runtimeFixture(source)
    const modules = join(source, 'node_modules')
    for (const path of [...removed, ...retained]) {
      mkdirSync(join(modules, path, '..'), { recursive: true })
      writeFileSync(join(modules, path), `payload:${path}`)
    }
    cpSync(modules, join(output, 'node_modules'), {
      recursive: true, dereference: true,
      filter: path => desktopRuntimeFileExclusion(relative(modules, path), windows, 'win32-x64') === undefined,
    })
    for (const path of removed) expect(existsSync(join(output, 'node_modules', path)), path).toBe(false)
    for (const path of retained) expect(readFileSync(join(output, 'node_modules', path), 'utf8'), path).toBe(`payload:${path}`)
    const sealed = writeDesktopRuntime(output, runtime.release, runtime.sharedPackages.map(entry => entry.name))
    expect(await verifyDesktopRuntime(output, runtime.release.version)).toEqual(sealed)
    expect(readFileSync(join(modules, removed[0]!), 'utf8')).toBe(`payload:${removed[0]}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('applies package-specific rules inside scoped and nested dependency containers', () => {
  expect(desktopRuntimeFileExclusion('outer/node_modules/@mixmark-io/domino/test/data.html', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('outer/node_modules/@mixmark-io/domino/.yarn/plugin.cjs', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('@mixmark-io/domino/.yarn', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('outer\\node_modules\\node-pty\\prebuilds\\win32-arm64\\conpty.node', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('outer/node_modules/unrelated/test/data.html', windows, 'win32-x64')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('outer/fs-ext/build/Release/fs_ext.lib', windows, 'win32-x64')).toBeUndefined()
})

it('retains native prebuilds for the selected macOS architecture', () => {
  const mac = { platform: 'darwin' as const, arch: 'arm64' }
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/darwin-arm64/pty.node', mac, 'darwin-arm64')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/darwin-x64/pty.node', mac, 'darwin-arm64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/win32-x64/conpty.node', mac, 'darwin-arm64')).toBeDefined()
})

it.each(['arm64', 'x64'])('copies the whole %s Computer Use application without the other architecture', (arch) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-cua-target-'))
  const source = join(root, 'source')
  const output = join(root, 'output')
  const target = { platform: 'darwin' as const, arch }
  const provider = '@deepseek-ai/dsh-cua-macos'
  const bundleFiles = [
    'current.json',
    'generation/DSH Computer Use.app/Contents/Info.plist',
    'generation/DSH Computer Use.app/Contents/_CodeSignature/CodeResources',
    'generation/DSH Computer Use.app/Contents/Resources/DSHComputerUse.icns',
    'generation/DSH Computer Use.app/Contents/MacOS/dsh-cua-native',
    'generation/DSH Computer Use.app/Contents/Helpers/dsh-app-cast-helper',
    'generation/DSH Computer Use.app/Contents/ticket',
  ]
  const originals = new Map<string, Buffer>()
  try {
    for (const prefix of ['', 'outer/node_modules/']) {
      for (const cpu of ['arm64', 'x64']) {
        for (const file of bundleFiles) {
          const path = `${prefix}${provider}/native/bin/darwin-${cpu}/${file}`
          const bytes = Buffer.from(`immutable:${path}`)
          mkdirSync(join(source, path, '..'), { recursive: true })
          writeFileSync(join(source, path), bytes)
          if (file.includes('/MacOS/') || file.includes('/Helpers/')) chmodSync(join(source, path), 0o755)
          originals.set(path, bytes)
        }
      }
      const manifest = `${prefix}${provider}/cua-helper.json`
      const bytes = Buffer.from('{"applications":["arm64","x64"]}')
      writeFileSync(join(source, manifest), bytes)
      originals.set(manifest, bytes)
    }
    cpSync(source, output, {
      recursive: true, dereference: true,
      filter: path => desktopRuntimeFileExclusion(relative(source, path), target, `darwin-${arch}`) === undefined,
    })
    for (const [path, bytes] of originals) {
      const omitted = /\/native\/bin\/darwin-(arm64|x64)\//u.exec(path)?.[1]
      expect(existsSync(join(output, path)), path).toBe(omitted === undefined || omitted === arch)
      expect(readFileSync(join(source, path)), path).toEqual(bytes)
      if (omitted === undefined || omitted === arch) {
        expect(readFileSync(join(output, path)), path).toEqual(bytes)
        expect(statSync(join(output, path)).mode & 0o777, path).toBe(statSync(join(source, path)).mode & 0o777)
      }
    }
    expect(desktopRuntimeFileExclusion(`${provider}/native/bin/darwin-notes/README.md`, target, `darwin-${arch}`)).toBeUndefined()
    expect(desktopRuntimeFileExclusion('other/native/bin/darwin-x64/example', target, `darwin-${arch}`)).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each(['arm64', 'x64'])('retains only %s macOS ONNX binaries and keeps the loader and data', (arch) => {
  const target = { platform: 'darwin' as const, arch }
  for (const prefix of ['', 'outer/node_modules/']) {
    for (const platform of ['darwin', 'linux', 'win32']) {
      for (const cpu of ['arm64', 'x64']) {
        for (const file of ['onnxruntime_binding.node', 'libonnxruntime.1.23.2.dylib', 'onnxruntime.dll']) {
          const path = `${prefix}onnxruntime-node/bin/napi-v6/${platform}/${cpu}/${file}`
          expect(desktopRuntimeFileExclusion(path.replaceAll('/', '\\'), target, `darwin-${arch}`) === undefined, path)
            .toBe(platform === 'darwin' && cpu === arch)
        }
      }
    }
    for (const file of ['bin', 'bin/napi-v6', 'bin/napi-v6/darwin', 'dist/binding.js', 'dist/index.js', 'package.json', 'LICENSE', 'data/model.onnx']) {
      expect(desktopRuntimeFileExclusion(`${prefix}onnxruntime-node/${file}`, target, `darwin-${arch}`), file).toBeUndefined()
    }
  }
  expect(desktopRuntimeFileExclusion('other/bin/napi-v6/linux/x64/runtime.node', target, `darwin-${arch}`)).toBeUndefined()
})

it.each(['arm64', 'x64'])('copies the %s Office frame-forwarding target and retains its loader and SDK sources', (arch) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-office-frame-target-'))
  const source = join(root, 'source')
  const output = join(root, 'output')
  const target = { platform: 'darwin' as const, arch }
  const kit = '@deepseek-ai/libreoffice-kit'
  const files = ['frame-forwarding.node', 'libdsh_frame_forwarding_sdk.a', 'manifest.json', 'webgpu/libwebgpu_dawn.a']
  const targets = ['darwin-arm64', 'darwin-x64', 'win32-arm64', 'win32-x64']
  const common = ['index.mjs', 'verify.mjs', 'sdk.json', 'receipt.json', 'LICENSE', 'src/transport.cc', 'include/dsh_frame_forwarding.h']
  const originals = new Map<string, Buffer>()
  try {
    for (const prefix of ['', 'outer/node_modules/']) {
      const directory = `${prefix}${kit}/frame-forwarding`
      const paths = [
        ...common.map(file => `${directory}/${file}`),
        ...targets.flatMap(cpu => files.map(file => `${directory}/prebuilds/${cpu}/${file}`)),
      ]
      for (const path of paths) {
        const bytes = Buffer.from(`immutable:${path}`)
        mkdirSync(join(source, path, '..'), { recursive: true })
        writeFileSync(join(source, path), bytes)
        originals.set(path, bytes)
      }
    }
    cpSync(source, output, {
      recursive: true, dereference: true,
      filter: path => desktopRuntimeFileExclusion(relative(source, path).replaceAll('/', '\\'), target, `darwin-${arch}`) === undefined,
    })
    for (const [path, bytes] of originals) {
      const prebuild = /\/frame-forwarding\/prebuilds\/([^/]+)\//u.exec(path)?.[1]
      expect(existsSync(join(output, path)), path).toBe(prebuild === undefined || prebuild === `darwin-${arch}`)
      expect(readFileSync(join(source, path)), path).toEqual(bytes)
      if (prebuild === undefined || prebuild === `darwin-${arch}`) expect(readFileSync(join(output, path)), path).toEqual(bytes)
    }
    for (const path of [
      `${kit}/frame-forwarding/prebuilds/README.md`,
      `${kit}/other/prebuilds/darwin-x64/example.node`,
      'other/frame-forwarding/prebuilds/darwin-x64/example.node',
    ]) expect(desktopRuntimeFileExclusion(path, target, `darwin-${arch}`), path).toBeUndefined()
    expect(desktopRuntimeFileExclusion(`${kit}/frame-forwarding/prebuilds/darwin-arm64/frame-forwarding.node`, windows, 'win32-x64')).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('retains Linux glibc binaries and removes unused musl and other ONNX architectures', () => {
  const linux = { platform: 'linux' as const, arch: 'x64' }
  expect(desktopRuntimeFileExclusion('onnxruntime-node/bin/napi-v6/linux/arm64/onnxruntime_binding.node', linux, 'wasm')).toBeDefined()
  expect(desktopRuntimeFileExclusion('onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node', linux, 'wasm')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('@koromix/koffi-linux-x64/musl_x64/koffi.node', linux, 'wasm')).toBeDefined()
  expect(desktopRuntimeFileExclusion('@koromix/koffi-linux-x64/linux_x64/koffi.node', linux, 'wasm')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('onnxruntime-node/bin/napi-v6/linux/arm64/onnxruntime_binding.node', windows, 'win32-x64')).toBeUndefined()
})

it.each([
  ['darwin', 'arm64'], ['darwin', 'x64'],
  ['linux', 'arm64'], ['linux', 'x64'],
  ['win32', 'arm64'], ['win32', 'x64'],
] as const)('copies ConPTY sources only for Windows targets (%s/%s)', (platform, arch) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-conpty-policy-'))
  try {
    const source = join(root, 'source')
    const output = join(root, 'output')
    const prefixes = ['', '@example/outer/node_modules/']
    const conpty = ['arm64', 'x64'].flatMap(cpu => ['conpty.dll', 'OpenConsole.exe'].map(
      file => `node-pty/third_party/conpty/1.25.260303002/win10-${cpu}/${file}`,
    ))
    const native = platform === 'win32'
      ? ['conpty.node', 'conpty_console_list.node', 'conpty/conpty.dll', 'conpty/OpenConsole.exe']
      : ['pty.node', 'spawn-helper']
    const retained = [
      ...native.map(file => `node-pty/prebuilds/${platform}-${arch}/${file}`),
      ...native.map(file => `node-pty/build/Release/${file}`),
      'node-pty/lib/index.js', 'node-pty/LICENSE',
      'node-pty/third_party/conpty-notes/README.md', 'node-pty/third_party/conpty.dll',
      'other/third_party/conpty/conpty.dll',
    ]
    for (const prefix of prefixes) {
      for (const path of [...conpty, ...retained]) {
        mkdirSync(join(source, prefix, path, '..'), { recursive: true })
        writeFileSync(join(source, prefix, path), `payload:${prefix}${path}`)
      }
    }
    cpSync(source, output, {
      recursive: true, dereference: true,
      filter: (path) => {
        const entry = relative(source, path)
        return desktopRuntimeFileExclusion(
          platform === 'win32' ? entry.replaceAll('/', '\\') : entry,
          { platform, arch }, `${platform}-${arch}`,
        ) === undefined
      },
    })
    for (const prefix of prefixes) {
      expect(existsSync(join(output, prefix, 'node-pty/third_party/conpty'))).toBe(platform === 'win32')
      for (const path of conpty) {
        expect(existsSync(join(output, prefix, path)), `${prefix}${path}`).toBe(platform === 'win32')
      }
      for (const path of [...retained, ...(platform === 'win32' ? conpty : [])]) {
        expect(readFileSync(join(output, prefix, path), 'utf8')).toBe(`payload:${prefix}${path}`)
      }
      for (const path of conpty) {
        expect(readFileSync(join(source, prefix, path), 'utf8')).toBe(`payload:${prefix}${path}`)
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.each([
  ['linux', 'x64', 'linux-x64'],
  ['linux', 'arm64', 'wasm'],
  ['freebsd', 'x64', 'wasm'],
] as const)('retains only the selected Office engine for %s/%s', (platform, arch, engine) => {
  for (const candidate of ['linux-x64', 'darwin-arm64', 'wasm']) {
    const omitted = desktopRuntimeFileExclusion(
      `@deepseek-ai/libreoffice-kit-${candidate}/prebuilds.json`, { platform, arch }, engine,
    )
    expect(omitted === undefined).toBe(candidate === engine)
  }
})
