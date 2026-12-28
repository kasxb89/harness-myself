/** Inspect every materialized Mach-O in a packaged Mac application before executing its smoke tests. */
import { closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const THIN_FORMATS = new Map([
  [0xfeedface, { littleEndian: false, bytes: 28 }],
  [0xfeedfacf, { littleEndian: false, bytes: 32 }],
  [0xcefaedfe, { littleEndian: true, bytes: 28 }],
  [0xcffaedfe, { littleEndian: true, bytes: 32 }],
])
const FAT_FORMATS = new Map([
  [0xcafebabe, { littleEndian: false, wide: false }],
  [0xbebafeca, { littleEndian: true, wide: false }],
  [0xcafebabf, { littleEndian: false, wide: true }],
  [0xbfbafeca, { littleEndian: true, wide: true }],
])
const CPU_NAMES = new Map([[7, 'x86'], [12, 'arm'], [0x1000007, 'x64'], [0x100000c, 'arm64'], [18, 'ppc'], [0x1000012, 'ppc64']])

/**
 * Read a bounded structural field without treating short reads as a different file format.
 * @param {number} fd - Open regular file descriptor.
 * @param {number} position - Absolute byte offset.
 * @param {number} length - Required byte count.
 * @param {string} path - Diagnostic path.
 * @returns {Buffer} The requested bytes; throws for a truncated Mach-O structure.
 */
function readExactly(fd, position, length, path) {
  const bytes = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const count = readSync(fd, bytes, offset, length - offset, position + offset)
    if (count === 0) throw new Error(`desktop macOS architecture: truncated Mach-O: ${path}`)
    offset += count
  }
  return bytes
}

/**
 * Decode one 32-bit field using the enclosing Mach-O structure's byte order.
 * @param {Buffer} bytes - Structural bytes.
 * @param {number} offset - Field offset.
 * @param {boolean} littleEndian - True for a swapped structure.
 * @returns {number} Unsigned field value.
 */
function uint32(bytes, offset, littleEndian) {
  if (littleEndian) return bytes.readUInt32LE(offset)
  return bytes.readUInt32BE(offset)
}

/**
 * Decode one 64-bit fat offset without rounding an invalid out-of-range value.
 * @param {Buffer} bytes - Structural bytes.
 * @param {number} offset - Field offset.
 * @param {boolean} littleEndian - True for a swapped structure.
 * @param {string} path - Diagnostic path.
 * @returns {number} Exactly representable byte count.
 */
function uint64(bytes, offset, littleEndian, path) {
  let value
  if (littleEndian) value = bytes.readBigUInt64LE(offset)
  else value = bytes.readBigUInt64BE(offset)
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`desktop macOS architecture: oversized fat slice: ${path}`)
  return Number(value)
}

/**
 * Read a thin slice's CPU after validating its complete header and load-command extent.
 * @param {number} fd - Open regular file descriptor.
 * @param {number} offset - Slice offset.
 * @param {number} size - Slice extent.
 * @param {string} path - Diagnostic path.
 * @returns {number} Mach CPU type.
 */
function thinCPU(fd, offset, size, path) {
  if (size < 4) throw new Error(`desktop macOS architecture: truncated Mach-O slice: ${path}`)
  const magic = readExactly(fd, offset, 4, path).readUInt32BE()
  const format = THIN_FORMATS.get(magic)
  if (format === undefined) throw new Error(`desktop macOS architecture: fat slice is not Mach-O: ${path}`)
  if (size < format.bytes) throw new Error(`desktop macOS architecture: truncated Mach-O header: ${path}`)
  const header = readExactly(fd, offset, format.bytes, path)
  const commandCount = uint32(header, 16, format.littleEndian)
  const commandBytes = uint32(header, 20, format.littleEndian)
  if (commandBytes > size - format.bytes || commandCount > Math.floor(commandBytes / 8)) {
    throw new Error(`desktop macOS architecture: invalid Mach-O load-command extent: ${path}`)
  }
  return uint32(header, 4, format.littleEndian)
}

/**
 * Inspect the native slices of one regular file by content, without loading the full binary.
 * @param {string} path - Materialized regular file.
 * @returns {string[] | undefined} Sorted architecture names; undefined for non-Mach-O data.
 */
function fileArchitectures(path) {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    if (size < 4) return undefined
    const magic = readExactly(fd, 0, 4, path).readUInt32BE()
    if (THIN_FORMATS.has(magic)) return [cpuName(thinCPU(fd, 0, size, path))]
    const format = FAT_FORMATS.get(magic)
    if (format === undefined) return undefined
    if (size < 8) throw new Error(`desktop macOS architecture: truncated fat header: ${path}`)
    const count = uint32(readExactly(fd, 0, 8, path), 4, format.littleEndian)
    const entryBytes = format.wide ? 32 : 20
    // The CPU families represented by Mach-O are finite; cap an untrusted table before iterating it.
    if (count === 0 || count > 64 || count > Math.floor((size - 8) / entryBytes)) {
      throw new Error(`desktop macOS architecture: invalid fat architecture table: ${path}`)
    }
    const tableEnd = 8 + count * entryBytes
    const cpus = new Set()
    /** @type {[number, number][]} */
    const extents = []
    for (let index = 0; index < count; index++) {
      const entry = readExactly(fd, 8 + index * entryBytes, entryBytes, path)
      const declaredCPU = uint32(entry, 0, format.littleEndian)
      let offset
      let sliceSize
      if (format.wide) {
        offset = uint64(entry, 8, format.littleEndian, path)
        sliceSize = uint64(entry, 16, format.littleEndian, path)
      } else {
        offset = uint32(entry, 8, format.littleEndian)
        sliceSize = uint32(entry, 12, format.littleEndian)
      }
      if (offset < tableEnd || offset > size || sliceSize > size - offset || sliceSize < 4
        || extents.some(([start, end]) => offset < end && offset + sliceSize > start)) {
        throw new Error(`desktop macOS architecture: invalid fat slice extent: ${path}`)
      }
      if (thinCPU(fd, offset, sliceSize, path) !== declaredCPU || cpus.has(declaredCPU)) {
        throw new Error(`desktop macOS architecture: inconsistent fat slice CPU: ${path}`)
      }
      cpus.add(declaredCPU)
      extents.push([offset, offset + sliceSize])
    }
    return [...cpus].map(cpuName).sort()
  } finally {
    closeSync(fd)
  }
}

/**
 * Name a Mach CPU while preserving unknown values in rejection diagnostics.
 * @param {number} cpu - CPU type from a header.
 * @returns {string} Recognized architecture or hexadecimal CPU label.
 */
function cpuName(cpu) {
  const name = CPU_NAMES.get(cpu)
  if (name !== undefined) return name
  return `cpu-0x${cpu.toString(16)}`
}

/**
 * Require every packaged native binary to include the requested Mac architecture.
 * Framework links must resolve inside the app and are not followed a second time. Non-Mach-O resources are retained.
 * @param {string} appPath - Complete assembled application root, including Electron and nested helper apps.
 * @param {'arm64' | 'x64'} arch - Target CPU, independent of the machine running this check.
 * @returns {{ arch: 'arm64' | 'x64', files: { path: string, architectures: string[] }[], count: number }} Native inventory.
 */
export function verifyMacOSRuntimeArchitecture(appPath, arch) {
  if (arch !== 'arm64' && arch !== 'x64') throw new Error(`desktop macOS architecture: unsupported target: ${arch}`)
  const root = resolve(appPath)
  if (!lstatSync(root).isDirectory()) throw new Error('desktop macOS architecture: application root must be a real directory')
  const canonicalRoot = realpathSync(root)
  /** @type {{ path: string, architectures: string[] }[]} */
  const files = []
  /** @param {string} directory - Real directory inside the app. */
  function visit(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name)
      const local = relative(root, path).split(sep).join('/')
      if (entry.isSymbolicLink()) {
        const destination = relative(canonicalRoot, realpathSync(path))
        if (isAbsolute(destination) || destination === '..' || destination.startsWith(`..${sep}`)) {
          throw new Error(`desktop macOS architecture: link escapes application: ${local}`)
        }
      } else if (entry.isDirectory()) visit(path)
      else if (entry.isFile()) {
        const architectures = fileArchitectures(path)
        if (architectures === undefined) continue
        if (!architectures.includes(arch)) {
          throw new Error(`desktop macOS architecture: ${local} has ${architectures.join(', ')}, requires ${arch}`)
        }
        files.push({ path: local, architectures })
      } else throw new Error(`desktop macOS architecture: unsupported filesystem entry: ${local}`)
    }
  }
  visit(root)
  if (files.length === 0) throw new Error('desktop macOS architecture: application contains no Mach-O files')
  return { arch, files, count: files.length }
}
