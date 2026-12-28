/** Native slices found at a materialized path relative to the application root. */
export interface MacOSRuntimeArchitectureFile {
  path: string
  architectures: string[]
}

/**
 * Require every packaged Mach-O to include the selected target CPU, without following framework links twice.
 * @param appPath Complete real application directory.
 * @param arch Target CPU, independent of the current host.
 * @returns Native file inventory; rejects foreign-only slices, malformed Mach-O and links escaping the app.
 */
export function verifyMacOSRuntimeArchitecture(appPath: string, arch: 'arm64' | 'x64'): {
  arch: 'arm64' | 'x64'
  files: MacOSRuntimeArchitectureFile[]
  count: number
}
