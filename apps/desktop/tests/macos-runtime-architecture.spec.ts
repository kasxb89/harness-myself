import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { verifyMacOSRuntimeArchitecture } from '../scripts/macos-runtime-architecture.mjs'

const roots: string[] = []
function app(): string {
  const root = mkdtempSync(join(tmpdir(), 'desktop-mac-arch-'))
  roots.push(root)
  return root
}
function put(root: string, name: string, bytes: Buffer): void {
  const path = join(root, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
}
function thin(arch: 'arm64' | 'x64', littleEndian = true, wide = true): Buffer {
  const bytes = Buffer.alloc(wide ? 32 : 28)
  const magic = wide ? 0xfeedfacf : 0xfeedface
  const cpu = arch === 'arm64' ? 0x100000c : 0x1000007
  if (littleEndian) { bytes.writeUInt32LE(magic); bytes.writeUInt32LE(cpu, 4) }
  else { bytes.writeUInt32BE(magic); bytes.writeUInt32BE(cpu, 4) }
  return bytes
}
function fat(arches: ('arm64' | 'x64')[], littleEndian = false, wide = false): Buffer {
  const entryBytes = wide ? 32 : 20
  const tableEnd = 8 + entryBytes * arches.length
  const bytes = Buffer.alloc(tableEnd + 32 * arches.length)
  const write32 = (value: number, offset: number): void => {
    if (littleEndian) bytes.writeUInt32LE(value, offset)
    else bytes.writeUInt32BE(value, offset)
  }
  write32(wide ? 0xcafebabf : 0xcafebabe, 0)
  write32(arches.length, 4)
  for (const [index, arch] of arches.entries()) {
    const entry = 8 + index * entryBytes
    const offset = tableEnd + index * 32
    write32(arch === 'arm64' ? 0x100000c : 0x1000007, entry)
    if (wide) {
      if (littleEndian) { bytes.writeBigUInt64LE(BigInt(offset), entry + 8); bytes.writeBigUInt64LE(32n, entry + 16) }
      else { bytes.writeBigUInt64BE(BigInt(offset), entry + 8); bytes.writeBigUInt64BE(32n, entry + 16) }
    } else { write32(offset, entry + 8); write32(32, entry + 12) }
    thin(arch).copy(bytes, offset)
  }
  return bytes
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it.each(['arm64', 'x64'] as const)('accepts %s code and ignores non-Mach-O resources without filename assumptions', (arch) => {
  const root = app()
  for (const name of ['Contents/MacOS/云枢', 'Contents/Resources/runtime/addon.node', 'Contents/Frameworks/helper.app/Contents/MacOS/helper']) {
    put(root, name, thin(arch))
  }
  for (const [name, bytes] of [
    ['Contents/Resources/engine.wasm', Buffer.from('0061736d01000000', 'hex')],
    ['Contents/Resources/asset.dylib', Buffer.from('plain resource')],
    ['Contents/Resources/windows.dll', Buffer.from('4d5a0000', 'hex')],
    ['Contents/Resources/linux', Buffer.from('7f454c4602010100', 'hex')],
  ] as const) put(root, name, bytes)
  const result = verifyMacOSRuntimeArchitecture(root, arch)
  expect(result).toMatchObject({ arch, count: 3 })
  expect(result.files.every(file => file.architectures.length === 1 && file.architectures[0] === arch)).toBe(true)
})

it.each([
  [true, true], [false, true], [true, false], [false, false],
] as const)('reads thin headers with littleEndian=%s and wide=%s', (littleEndian, wide) => {
  const root = app()
  put(root, 'Contents/MacOS/云枢', thin('arm64', littleEndian, wide))
  expect(verifyMacOSRuntimeArchitecture(root, 'arm64').count).toBe(1)
})

it.each([
  [false, false], [true, false], [false, true], [true, true],
] as const)('accepts a selected universal slice with littleEndian=%s and wide=%s', (littleEndian, wide) => {
  const root = app()
  put(root, 'Contents/MacOS/云枢', fat(['x64', 'arm64'], littleEndian, wide))
  for (const arch of ['arm64', 'x64'] as const) {
    expect(verifyMacOSRuntimeArchitecture(root, arch).files).toEqual([
      { path: 'Contents/MacOS/云枢', architectures: ['arm64', 'x64'] },
    ])
  }
})

it.each([
  'Contents/Resources/app.asar.unpacked/dsh/node_modules/onnxruntime-node/bin/napi-v6/darwin/x64/onnxruntime_binding.node',
  'Contents/Resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-x64/generation/DSH Computer Use.app/Contents/MacOS/dsh-cua-native',
  'Contents/Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt',
])('rejects an Intel-only component in an ARM app: %s', (name) => {
  const root = app()
  put(root, 'Contents/MacOS/云枢', thin('arm64'))
  put(root, name, thin('x64'))
  expect(() => verifyMacOSRuntimeArchitecture(root, 'arm64')).toThrow(`${name} has x64, requires arm64`)
})

it('keeps Intel qualification independent and rejects an ARM-only nested helper in it', () => {
  const root = app()
  put(root, 'Contents/MacOS/云枢', thin('x64'))
  put(root, 'Contents/Resources/helper', fat(['arm64']))
  expect(() => verifyMacOSRuntimeArchitecture(root, 'x64')).toThrow('has arm64, requires x64')
})

it.each([
  ['thin-header', () => thin('arm64').subarray(0, 12), 'truncated Mach-O header'],
  ['thin-commands', () => { const bytes = thin('arm64'); bytes.writeUInt32LE(1, 16); bytes.writeUInt32LE(8, 20); return bytes }, 'load-command extent'],
  ['fat-header', () => Buffer.from('cafebabe', 'hex'), 'truncated fat header'],
  ['fat-table', () => Buffer.from('cafebabe00000002', 'hex'), 'fat architecture table'],
  ['fat-bounds', () => { const bytes = fat(['arm64']); bytes.writeUInt32BE(bytes.length + 1, 16); return bytes }, 'fat slice extent'],
  ['fat-truncated-slice', () => { const bytes = fat(['arm64']); bytes.writeUInt32BE(4, 20); return bytes }, 'truncated Mach-O header'],
  ['fat-cpu', () => { const bytes = fat(['arm64']); bytes.writeUInt32BE(0x1000007, 8); return bytes }, 'inconsistent fat slice CPU'],
  ['fat-offset64', () => { const bytes = fat(['arm64'], false, true); bytes.writeBigUInt64BE(1n << 60n, 16); return bytes }, 'oversized fat slice'],
] as const)('rejects malformed recognized Mach-O %s', (_name, bytes, diagnostic) => {
  const root = app()
  put(root, 'Contents/MacOS/云枢', bytes())
  expect(() => verifyMacOSRuntimeArchitecture(root, 'arm64')).toThrow(diagnostic)
})

it.skipIf(process.platform === 'win32')('handles internal framework aliases without counting or traversing them twice', () => {
  const root = app()
  put(root, 'Contents/Frameworks/Electron.framework/Versions/A/Electron', thin('arm64'))
  symlinkSync('A', join(root, 'Contents/Frameworks/Electron.framework/Versions/Current'))
  symlinkSync('Versions/Current/Electron', join(root, 'Contents/Frameworks/Electron.framework/Electron'))
  expect(verifyMacOSRuntimeArchitecture(root, 'arm64').files).toEqual([
    { path: 'Contents/Frameworks/Electron.framework/Versions/A/Electron', architectures: ['arm64'] },
  ])
})

it.skipIf(process.platform === 'win32')('rejects links outside the app even when their target is a matching binary', () => {
  const outside = app()
  put(outside, 'tool', thin('arm64'))
  const root = app()
  put(root, 'Contents/MacOS/云枢', thin('arm64'))
  symlinkSync(join(outside, 'tool'), join(root, 'Contents/MacOS/foreign'))
  expect(() => verifyMacOSRuntimeArchitecture(root, 'arm64')).toThrow('link escapes application')
})

it('rejects an empty or non-native app rather than passing an empty inventory', () => {
  const root = app()
  put(root, 'Contents/Resources/package.json', Buffer.from('{}'))
  expect(() => verifyMacOSRuntimeArchitecture(root, 'arm64')).toThrow('contains no Mach-O files')
})
