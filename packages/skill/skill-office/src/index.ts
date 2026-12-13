/** Bundled Office workflows and filesystem resources for document authoring and operations. */

import { statSync } from 'node:fs'
import { isSea } from 'node:sea'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@deepseek-ai/dsh-skill'
import { parse as parseYaml } from 'yaml'
import { registerOfficeCreation } from './creation-tools.ts'
import type { OfficeCreationConfig } from './types.ts'

export { renderOfficeBatch, invalidateOfficeRenderCache } from './render-cache.ts'

const SKILL_NAMES = ['office', 'office-docx', 'office-pptx', 'office-xlsx'] as const

/**
 * Python source for Office scripts: `'workspace-dependencies'` directs the model to the bundled interpreter and libraries
 * returned by `load_workspace_dependencies`; `'user'` directs it to an existing project or user Python.
 */
export type PythonEnvironment = 'workspace-dependencies' | 'user'

const PYTHON_ENVIRONMENT_SECTIONS: Readonly<Record<PythonEnvironment, string>> = {
  'workspace-dependencies': 'Follow an explicit user or applicable AGENTS.md requirement for a Python environment. Otherwise call `load_workspace_dependencies` and run scripts with its Python executable and bundled libraries. Do not install packages or search for a system Python for the default workflow. If the tool is unavailable, use an already configured environment and report a missing dependency only when it prevents the requested operation.',
  user: 'Follow an explicit user or applicable AGENTS.md requirement for a Python environment. Otherwise use the project\'s or user\'s existing Python, such as `python3` or `python` on PATH. Before the first script, check that this Python can import the libraries the workflow needs. If Python or a library is missing, tell the user which packages to install; do not install packages into a global environment without the user\'s agreement.',
}

/** Office skill resources and Python environment. */
export interface Config {
  /** Absolute assets directory containing the `office` skill folder; defaults to packaged assets. */
  assetRoot?: string
  /** Standalone Node executable; defaults to the current executable outside Electron and SEA. */
  node?: string
  /** Absolute LibreOffice Kit CLI entry; false explicitly disables CLI access. */
  cli?: string | false
  /** Standalone render-cache module outside application archives; defaults to the packaged public entry. */
  renderApi?: string
  /** Optional structured creation tools; Desktop supplies its bundled runtime. */
  creation?: false | (Pick<OfficeCreationConfig, 'source'> & Partial<Omit<OfficeCreationConfig, 'source'>>)
  /** Python environment named at the end of the `office` skill. @default 'workspace-dependencies' */
  pythonEnvironment?: PythonEnvironment
}

/** Configuration after schema defaults apply. */
export interface ResolvedConfig extends Config {
  /** Python environment named at the end of the `office` skill. */
  pythonEnvironment: PythonEnvironment
}

const CreationConfig: z<Pick<OfficeCreationConfig, 'source'> & Partial<Omit<OfficeCreationConfig, 'source'>>, OfficeCreationConfig> = z.object({
  source: z.string().min(1).required(), root: z.string().min(1), enabled: z.boolean().default(true),
  timeoutMs: z.number().min(1).default(120_000), maxInputBytes: z.natural().min(1).default(2_097_152),
  maxItems: z.natural().min(1).default(1_000_000), maxOutputBytes: z.natural().min(1).default(131_072),
  maxCells: z.natural().min(1).default(1_000_000),
  maxFileBytes: z.natural().min(1).default(52_428_800), maxArchiveEntries: z.natural().min(1).default(10_000),
  maxUncompressedBytes: z.natural().min(1).default(262_144_000),
  maxInspectItems: z.natural().min(1).default(200), maxPreviewChars: z.natural().min(1).default(1000),
})

/** Validated resource configuration. */
export const Config: z<Config, ResolvedConfig> = z.object({
  assetRoot: z.string().min(1),
  node: z.string().min(1),
  cli: z.union([z.string().min(1), z.const(false)]),
  renderApi: z.string().min(1),
  creation: z.union([z.const(false), CreationConfig]).default(false),
  pythonEnvironment: z.union([z.const('workspace-dependencies'), z.const('user')]).default('workspace-dependencies'),
})

/** Cordis plugin identity. */
export const name = 'skill-office'
/** Registry used by the bundled provider. */
export const inject = ['skills']

function parseSkill(raw: string, path: string): { description: string; content: string } {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (frontmatter?.[1] === undefined) throw new Error(`skill-office: ${path} has no YAML frontmatter`)
  const metadata: unknown = parseYaml(frontmatter[1])
  const description = typeof metadata === 'object' && metadata !== null && 'description' in metadata
    ? metadata.description : undefined
  if (typeof description !== 'string' || description.length === 0) throw new Error(`skill-office: ${path} has no description`)
  return { description, content: raw.slice(frontmatter[0].length).trim() }
}

function officeRuntime(config: Config, assetRoot: string): string {
  if (config.cli === false) return '\n\nLibreOffice Kit is disabled in this deployment.'
  const packagedApplication = isSea() || process.versions.electron !== undefined
  if (config.node === undefined && packagedApplication) {
    throw new Error('skill-office: packaged applications must supply a standalone Node executable')
  }
  if (config.renderApi === undefined && packagedApplication) {
    throw new Error('skill-office: packaged applications must supply a standalone renderApi outside application archives')
  }
  const node = config.node ?? process.execPath
  let cli = config.cli
  if (cli === undefined) {
    const manifestPath = fileURLToPath(import.meta.resolve('@deepseek-ai/libreoffice-kit/package.json'))
    cli = join(dirname(manifestPath), 'lib', 'cli.js')
  }
  for (const path of [node, cli]) {
    if (!isAbsolute(path) || !statSync(path).isFile()) throw new Error(`skill-office: expected an absolute executable file: ${path}`)
  }
  const renderWrapper = join(assetRoot, 'scripts', 'render_office.mjs')
  const renderApi = config.renderApi ?? fileURLToPath(new URL('../lib/render-cache.js', import.meta.url))
  if (!isAbsolute(renderApi)) throw new Error('skill-office: renderApi must be an absolute file path')
  if (config.renderApi !== undefined && !statSync(renderApi).isFile()) throw new Error('skill-office: renderApi must be a standalone file')
  return `\n\n## Installed LibreOffice Kit\n\nUse these absolute paths for every LibreOffice Kit command. For rendering, pass renderWrapper to Node and renderApi with --api; other operations use the CLI entry.\n\n${JSON.stringify({ libreofficeKit: { node, cli, renderWrapper, renderApi } }, undefined, 2)}`
}

/** Outcome of reading one skill file: parsed metadata, or a failure that may clear on a later read. */
type SkillRead =
  | { readonly kind: 'loaded'; readonly description: string; readonly content: string }
  | { readonly kind: 'failed'; readonly error: unknown; readonly persistent: boolean }

/** Missing paths persist until the file appears; other read errors, such as locks, may clear. */
function persistentReadFailure(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Register the `office` skill whose `office/SKILL.md` the provider reads from `assetRoot` during catalog discovery and
 * loading; each distinct failure is reported once as a warning. A missing or invalid skill file omits the skill from a
 * complete catalog, and its failed load returns `undefined` and invalidates the catalog. Any other read error leaves
 * discovery incomplete, so the registry retries it, and rejects a load.
 * @param ctx - Context carrying the skill registry.
 * @param config - Resolved configuration; `assetRoot` falls back to the packaged assets.
 * @throws When `assetRoot` is not absolute.
 */
export function apply(ctx: Context, config: ResolvedConfig): void {
  const assetRoot = config.assetRoot ?? fileURLToPath(new URL('../assets/', import.meta.url))
  if (!isAbsolute(assetRoot)) throw new Error('skill-office: assetRoot must be an absolute directory')
  if (!statSync(join(assetRoot, 'scripts', 'check_office.py')).isFile()) {
    throw new Error('skill-office: assets must contain scripts/check_office.py')
  }
  const runtime = officeRuntime(config, assetRoot)
  const reportedFailures = new Map<string, string>()
  async function readSkill(skillName: string, signal: AbortSignal | undefined): Promise<SkillRead> {
    const path = join(assetRoot, skillName, 'SKILL.md')
    let raw: string
    try {
      raw = await readFile(path, { encoding: 'utf8', signal })
    } catch (error) {
      if (signal?.aborted === true) throw error
      return failed(skillName, error, persistentReadFailure(error))
    }
    let skill: { description: string; content: string }
    try {
      skill = parseSkill(raw, path)
    } catch (error) {
      // Invalid metadata, including YAML errors that carry their own codes, persists until the file changes.
      return failed(skillName, error, true)
    }
    reportedFailures.delete(skillName)
    return { kind: 'loaded', ...skill }
  }
  if (config.creation !== undefined && config.creation !== false) {
    const creation = CreationConfig(config.creation)
    if (!isAbsolute(creation.source) || (creation.root !== undefined && !isAbsolute(creation.root))) throw new Error('Office creation runtime paths must be absolute')
    if (creation.enabled) ctx.inject(['tools', 'shell', 'workingDirectory', 'sandboxPolicy'], (scope) => {
      const node = config.node ?? process.execPath
      const cli = config.cli === false ? undefined : config.cli ?? join(dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/libreoffice-kit/package.json'))), 'lib', 'cli.js')
      registerOfficeCreation(scope, creation, assetRoot, { node, ...cli === undefined ? {} : { cli } })
    })
  }
  function failed(skillName: string, error: unknown, persistent: boolean): SkillRead {
    const failure = String(error)
    if (reportedFailures.get(skillName) !== failure) {
      reportedFailures.set(skillName, failure)
      ctx.logger.warn(`skill-office: skill "${skillName}" is unavailable: ${failure}`)
    }
    return { kind: 'failed', error, persistent }
  }
  ctx.skills.registerProvider(control => ({
    name: 'dsh-office',
    async list(options) {
      const reads = await Promise.all(SKILL_NAMES.map(async skillName => ({ skillName, read: await readSkill(skillName, options.signal) })))
      const candidates: SkillCandidate[] = []
      for (const { skillName, read } of reads) {
        if (read.kind === 'failed') continue
        const directory = join(assetRoot, skillName)
        candidates.push({
          name: skillName, description: read.description,
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'dsh-office', source: 'bundled', rank: BUNDLED_SKILL_RANK,
          resourceBase: { kind: 'directory', path: directory.split(sep).join('/') }, locator: join(directory, 'SKILL.md'),
        })
      }
      return { candidates, complete: reads.every(({ read }) => read.kind === 'loaded' || read.persistent) }
    },
    async get(candidate, options) {
      const { rank: _rank, locator: _locator, ...summary } = candidate
      const read = await readSkill(candidate.name, options.signal)
      if (read.kind === 'failed') {
        if (!read.persistent) throw read.error
        control.invalidate()
        return undefined
      }
      const content = candidate.name === 'office'
        ? `${read.content}\n\n## Python environment\n\n${PYTHON_ENVIRONMENT_SECTIONS[config.pythonEnvironment]}`
        : read.content + runtime
      return { ...summary, content }
    },
  }))
}
