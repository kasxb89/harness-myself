/** Run Host TypeScript checks with a shared, memory-aware Node heap budget. */

import { spawnSync } from 'node:child_process'
import { totalmem } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MIB = 1024 ** 2
const VERIFIED_HEAP_MB = 6144

/**
 * Select a Host compiler heap while reserving at least 2 GiB and one quarter of effective memory.
 * @param physicalBytes - Physical system memory reported by Node.
 * @param constrainedBytes - Process memory limit, or zero when Node reports no limit.
 * @param override - Optional DSH_HOST_TSC_HEAP_MB value in whole MiB.
 * @returns The permitted old-space size in MiB; budgets below 8 GiB can select less than 6144 MiB.
 * @throws If memory cannot reserve 2 GiB or the explicit heap exceeds the safe budget.
 */
export function resolveHostTypeScriptHeapMb(
  physicalBytes: number,
  constrainedBytes: number,
  override?: string,
): number {
  const budgetMb = Math.floor(Math.min(physicalBytes, constrainedBytes > 0 ? constrainedBytes : physicalBytes) / MIB)
  const maximumMb = Math.floor(Math.min(budgetMb * 0.75, budgetMb - 2048) / 256) * 256
  if (maximumMb < 256) {
    throw new Error(`host-typescript: ${String(budgetMb)} MiB effective memory cannot reserve 2048 MiB for the system; use a larger build machine`)
  }
  if (override !== undefined) {
    const heapMb = Number(override)
    if (!/^[1-9]\d*$/.test(override) || !Number.isSafeInteger(heapMb) || heapMb > maximumMb) {
      throw new Error(`host-typescript: DSH_HOST_TSC_HEAP_MB must be a positive whole MiB value at most ${String(maximumMb)}`)
    }
    return heapMb
  }
  return Math.min(maximumMb, 8192, Math.max(VERIFIED_HEAP_MB, Math.floor(budgetMb * 3 / 8 / 256) * 256))
}

/**
 * Build a shell-free Node invocation for the Host compiler with the current memory policy.
 * @param args - TypeScript compiler arguments, including the intended project selection.
 * @returns Node arguments containing the selected heap, the installed compiler, and the supplied arguments.
 * @throws If the current memory budget or DSH_HOST_TSC_HEAP_MB is invalid.
 */
export function hostTypeScriptArguments(args: readonly string[]): string[] {
  const heapMb = resolveHostTypeScriptHeapMb(totalmem(), process.constrainedMemory(), process.env.DSH_HOST_TSC_HEAP_MB)
  console.log(`host-typescript: old-space budget ${String(heapMb)} MiB`)
  if (heapMb < VERIFIED_HEAP_MB) {
    console.warn(`host-typescript: this budget is below the ${String(VERIFIED_HEAP_MB)} MiB used for the full Host check; use a larger build machine if compilation runs out of memory`)
  }
  return [`--max-old-space-size=${String(heapMb)}`, fileURLToPath(import.meta.resolve('typescript/bin/tsc')), ...args]
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--print-heap') {
    console.log(resolveHostTypeScriptHeapMb(totalmem(), process.constrainedMemory(), process.env.DSH_HOST_TSC_HEAP_MB))
  } else {
    const result = spawnSync(process.execPath, hostTypeScriptArguments(args), {
      cwd: resolve(import.meta.dirname, '..'),
      stdio: 'inherit',
    })
    if (result.error !== undefined) throw result.error
    if (result.status !== 0) throw new Error(`host-typescript: compiler exited with ${String(result.status ?? result.signal)}`)
  }
}
