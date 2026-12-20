/** Build-time runtime smoke deadlines for the verified target and executing parent. */

/** Platform facts shared by the verified runtime descriptor and executing parent. */
interface RuntimePlatform {
  readonly platform: NodeJS.Platform
  readonly arch: string
}

/**
 * Resolve the whole-payload and Host-readiness budgets without changing product or child-operation limits.
 * @param target - Verified runtime platform and architecture.
 * @param host - Executing parent; omitted uses the current process.
 * @returns Fixed budgets in milliseconds.
 */
export function resolveRuntimeSmokeBudgets(
  target: RuntimePlatform, host: RuntimePlatform = process,
): { readonly hostReadinessMs: number; readonly payloadMs: number } {
  if (host.platform === 'darwin' && host.arch === 'arm64' && target.platform === 'darwin' && target.arch === 'x64') {
    return { hostReadinessMs: 240_000, payloadMs: 360_000 }
  }
  return { hostReadinessMs: 120_000, payloadMs: 120_000 }
}
