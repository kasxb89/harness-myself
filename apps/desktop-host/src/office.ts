/** Bind the Web bundle's Desktop Office tools and Skill Hub to the same prepared runtime. */
import { existsSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { resolvePrimaryRuntime } from '@deepseek-ai/dsh-tool-workspace-dependencies'

/**
 * Publish validated paths before profile evaluation. Standalone Node development can
 * load the package's own skills when it has no prepared runtime. Installed Electron
 * must have a complete payload, including the CLI outside the application archive.
 * @param directory Primary runtime selected by Electron.
 * @param runtimeDir The Host's dsh directory, possibly inside app.asar.
 * @param environment Desktop Host launch environment.
 */
export async function configureDesktopRuntime(directory: string, runtimeDir: string, environment: NodeJS.ProcessEnv): Promise<void> {
  const archive = dirname(runtimeDir)
  const archived = basename(archive) === 'app.asar'
  const installed = archived || process.versions.electron !== undefined
  if (!installed && (!isAbsolute(directory) || !existsSync(join(directory, 'runtime.json')))) {
    delete environment.DSH_PRIMARY_RUNTIME
    delete environment.DSH_BUNDLED_PYTHON_EXECUTABLE
    return
  }
  if (!isAbsolute(directory)) throw new Error('Desktop primary runtime must be an absolute path')
  const { python, node } = await resolvePrimaryRuntime(directory)
  if (!node) throw new Error('Desktop primary runtime must include Node')
  const unpacked = archived ? join(archive + '.unpacked', basename(runtimeDir)) : runtimeDir
  const cli = join(unpacked, 'node_modules', '@deepseek-ai', 'libreoffice-kit', 'lib', 'cli.js')
  if (installed && !existsSync(cli)) throw new Error('Desktop Office CLI must be installed outside the application archive')
  environment.DSH_PRIMARY_RUNTIME = directory
  environment.DSH_BUNDLED_PYTHON_EXECUTABLE = python
  environment.DSH_BUNDLED_OFFICE_SKILLS = join(dirname(directory), 'office-skills')
  environment.DSH_BUNDLED_OFFICE_NODE = node
  if (existsSync(cli)) environment.DSH_BUNDLED_OFFICE_CLI = cli
  else delete environment.DSH_BUNDLED_OFFICE_CLI
}
