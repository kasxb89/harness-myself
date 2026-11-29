/**
 * @deepseek-ai/dsh-web-app — the browser-surface bundle's runtime glue plugin
 * plus the bundle patch (`cordis.patch.yml`, declared by the `dsh.bundle.patch`
 * manifest field). The plugin owns the browser-surface glue: it resolves
 * the built frontend dist (workspace knowledge of this bundle, never user
 * config), mounts the `frontend-static` fallback owner over it, registers the
 * harness-source and web-surface prompt sections, the bash-visible web runtime
 * variable, the process-token URL line, and the default-browser handoff. An
 * advertised `publicUrl` replaces the published bind-address URL. Non-loopback
 * HTTP binds trigger an exposure warning. App command-line values arrive
 * through the `webStartup` service expressions in the bundle patch.
 * @module @deepseek-ai/dsh-web-app
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { isIP } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { addHarnessSourceSection, auditStartupEntries } from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-client-connection'
import * as FrontendStatic from '@deepseek-ai/dsh-host-frontend-static'
import { isLoopbackHost, normalizeBindAddress } from '@deepseek-ai/dsh-host-webserver'
import { launchedThroughSsh, launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { scrubbedParentEnv } from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-shell-env'
import { parsePublicUrl } from './public-url.ts'

/** Stable Cordis plugin name. */
export const name = 'web-app'

/** This dsh installation's root, from either this package's source or built entry. */
const SOURCE_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))
const ANNOUNCED_ROOTS = new WeakSet<Context>()

/** Services required before the web runtime can mount. */
export const inject = ['webServer']

/** Plugin config: composed deployment settings plus per-invocation command-line values. */
export interface Config {
  /** Permit default-browser handoff after the Loader tree settles; an SSH launch suppresses it. */
  openBrowser: boolean
  /** Print the URL line on activation; a non-interactive layer can turn it off. */
  printUrl: boolean
  /**
   * Register the model-visible surface context (the `app:web-surface` prompt
   * section and the `DSH_WEB_URL` bash variable). A one-shot non-interactive
   * layer can turn it off when its user is not in the GUI, so the
   * orientation text would be false.
   */
  surfaceContext: boolean
  /**
   * Canonical HTTP(S) root to advertise in the printed and opened URL,
   * `DSH_WEB_URL`, and the web-surface orientation, e.g.
   * `https://app.example/ui/`, normalized to end in `/`. Configures no routing
   * or authentication; see [public deployments](../README.md#public-deployments).
   * Absent or YAML `null` advertises the bind-address URL.
   */
  publicUrl?: string
}

export const Config: z<Config> = z.object({
  openBrowser: z.boolean().default(true),
  printUrl: z.boolean().default(true),
  surfaceContext: z.boolean().default(true),
  publicUrl: z.transform(z.string(), value => parsePublicUrl(value).href),
})

/** Environment variable naming the advertised URL of this Web GUI. */
const DSH_WEB_URL = 'DSH_WEB_URL' as const

const BROWSER_OPENER_MODULE = import.meta.resolve('open')

const BROWSER_OPENER_PROGRAM = `
try {
  const { default: open } = await import(${JSON.stringify(BROWSER_OPENER_MODULE)})
  const launcher = await open(process.argv[1])
  if (process.platform === 'win32') {
    // open resolves at PowerShell spawn; keep it referenced until that launcher hands the URL to Windows.
    const code = launcher.exitCode ?? await new Promise((resolve, reject) => {
      function onError(error) {
        launcher.off('close', onClose)
        reject(error)
      }
      function onClose(code) {
        launcher.off('error', onError)
        resolve(code)
      }
      launcher.ref()
      launcher.once('error', onError)
      launcher.once('close', onClose)
    })
    if (code !== 0) throw new Error('browser operating-system launcher exited with code ' + String(code))
  }
  process.exitCode = 0
} catch (error) {
  // The parent turns this exit into the manual-URL warning.
  console.error(error)
  process.exitCode = 1
}
`

/**
 * Local root URL of the active Web server, using the browser-compatible form
 * of its bind address and brackets for IPv6 literals. Non-loopback binds such
 * as a container's Pod address advertise that address.
 * @throws when the runtime resolves without a bound webServer, or when the bind
 *   address has no URL form (see {@link advertisedBindHost}).
 */
function localWebUrl(ctx: Context): string {
  const webServer = ctx.get('webServer')
  const port = webServer?.port
  if (webServer === undefined || port === undefined) {
    throw new Error('web-app: webServer service missing while resolving Web runtime')
  }
  const host = advertisedBindHost(webServer.host)
  return `${webServer.protocol}//${isIP(host) === 6 ? `[${host}]` : host}:${String(port)}`
}

/**
 * Bind address in a URL. Loopback addresses use their canonical address text,
 * so browsers treat them as local, trustworthy origins: a genuinely mapped
 * literal such as `::ffff:127.0.0.1` reads as `127.0.0.1`, and a dotted-quad
 * tail reads as the address it names, so `::0.0.0.1` reads as `::1` rather
 * than as `0.0.0.1`. Interface zone IDs cannot appear in a URL; only a
 * redundant loopback zone can be dropped.
 * @param host - webserver bind address.
 * @returns the zone-free URL host.
 * @throws when a non-loopback zone requires an explicit public URL.
 */
function advertisedBindHost(host: string): string {
  const zoneAt = host.indexOf('%')
  const bare = zoneAt === -1 ? host : host.slice(0, zoneAt)
  if (isLoopbackHost(bare)) return normalizeBindAddress(bare)
  if (zoneAt === -1) return host
  throw new Error(
    `web-app: bind address ${JSON.stringify(host)} carries an interface zone id, which no URL can express;`
    + ' pass --public-url with the root browsers actually reach it through',
  )
}

/** Resolve the advertised root: this plugin's canonical `publicUrl`, or the bind-address URL (loopback when bound to loopback). */
function appRootUrl(ctx: Context, publicUrl: string | undefined): string {
  if (publicUrl !== undefined) return publicUrl
  return localWebUrl(ctx)
}

/** Model-visible orientation and acceptance boundary for sessions created through `dsh web`. */
function webSurfacePrompt(webUrl: string): string {
  const updateContract = 'The client-plugin HMR receiver is active, but client-plugin changes reload without a refresh only while '
    + '`pnpm run dev:web` is also running from this same checkout to rebuild their bundles; verify that watcher before promising automatic updates. '
    + 'Every other change — the apps/web shell and plain packages — requires rebuilding the affected Web artifacts and verifying this existing URL after a page refresh. '
  return `You are interacting with the user through the DeepSeek Harness Web GUI at ${webUrl}. `
    + 'When the user refers to "this page", "this GUI", or "this app" without naming another target, they mean this GUI. '
    + 'The browser provides no implicit DOM, route, or screenshot context. '
    + updateContract
    + 'Starting another server does not update this GUI. '
    + 'The apps/web Vite entry builds the shell but is not a standalone application because only dsh web injects window.__DSH_BOOT__. '
    + 'Do not start a replacement server unless the user asks; if one is needed, use a managed background job and verify its exact URL.\n\n'
    + 'When a creation request leaves important creative requirements unspecified, use ask_user_question to show the structured question card before creating the result. '
    + 'Ask only the questions needed to resolve those gaps in one concise batch; give each question two to four distinct options with short descriptions. '
    + 'Use the card\'s custom-answer field for preferences outside those choices instead of adding an Other option. '
    + 'Ask only about information missing after considering the current request, conversation, saved media preferences and model capabilities; do not ask the user to repeat known requirements or inspectable facts. '
    + 'For image and video models and static parameters, explicit human requirements take precedence over saved personal media preferences for this request, then backend-configured defaults. '
    + 'Valid saved values are already answered. Without a conflicting human requirement, adopt a single supported value or complete specification directly instead of asking for confirmation. '
    + 'When the brief is sufficient, proceed with the native generation workflow and omit unspecified static fields for the Host to resolve; do not read the catalog merely to reconfirm defaults. '
    + 'Before asking about a model, aspect ratio, size, resolution or clip duration, read list_image_models or list_video_models. Use the explicitly requested model\'s row when named; otherwise read default_model_id, default_source and selected_parameters for the effective choice. '
    + 'Offer only complete combinations supported by that selected model\'s current catalog. An unread or unavailable catalog does not authorize invented options, a fixed standard ratio menu, or combinations assembled from incompatible specification rows. '
    + 'If the model only supports 1:1, never offer other ratios. Adopt 1:1 directly when no explicit or saved choice conflicts. If an explicit human requirement or saved choice is unsupported, explain the conflict and ask only about actual supported alternatives or a human-approved model change; never silently replace the model or requirement. '
    + 'For a vague request such as “做个网站”, clarify the site\'s purpose, visual style, and main content or functionality. '
    + 'For “做个40秒视频”, retain the stated 40-second duration and clarify only missing subject or visual style; media parameters follow the saved choices and selected model rules above. '
    + 'Questions and choices must follow the user\'s language and fit their particular request; do not substitute a prose-only questionnaire or a fixed welcome guide for the question card. '
    + 'After the answers arrive, incorporate them and continue the authorized work without repeating the questionnaire; ask another question only if a new material ambiguity blocks progress. '
    + 'An answer does not expand the user\'s request: if they ask only to review the guidance or postpone creation, keep that limit after they answer. '
    + 'When the user says “你定”, “直接做”, or delegates a choice, state a reasonable assumption briefly and proceed instead of requiring an answer. '
    + 'When the request is already specific, proceed directly.\n\n'
    + 'For an ordinary new editable Word document, PowerPoint deck or Excel workbook, use word_create, slides_create or workbook_create directly when available and the complete request fits the tool. '
    + 'Respect user or applicable AGENTS.md requirements for another environment. Supply the complete content once; do not load another Office workflow merely to repeat setup or structural checks already performed by the tool. '
    + 'Load the necessary Office skill for custom authoring, existing-file edits or required layout inspection. Keep necessary visual and formula checks, batch independent checks of the finished draft, and revise only concrete unresolved problems.\n\n'
    + 'For a self-contained image request or a single supported video clip, call the matching native generation tool directly without a separate creation-plan call, unless the original human or applicable AGENTS.md explicitly requires planning. '
    + 'Use update_creation_plan for explicit planning requests, stories, linked shots or assets, and revisions of an existing plan to save the structured brief and shots before changing planned work. '
    + 'Every update_creation_plan call must include kind, title, brief and shots. Every shot must include id, order, title and prompt. A shot title is a plan label, not on-screen text or subtitles. '
    + 'Generate one finished video unless the original human request explicitly asks for several works or versions. Do not generate extra versions after inspecting quality, changing a plan, or reading preview frames. A supported single 15-second request uses one 15-second clip; several camera beats can share that clip. Never add paid clips to fill concurrency. A requested 120-second work may still use eight supported 15-second clips inside one project. '
    + 'When the human leaves an image or video model or static parameter unspecified, omit that field so the Host resolves the saved personal media preferences for this request, then the backend-configured defaults. Read list_image_models or list_video_models for the effective default and supported parameters when needed. Saved choices already answer those preferences; do not ask the human to repeat them. Preserve explicit human model and parameter choices. An unavailable saved or configured model is a readable pre-submission failure with a reselect or reset action, not permission to substitute another model. Only actual MiniMax-H3 defaults to 768P when neither the human nor saved preferences specify a resolution; the human shorthand 768k means that 768P tier. For non-H3 video generation through generate_video or generate_video_project, the native tool must obtain current estimates for all planned clips and requested works, then let the human choose H3, the proposed model, or cancel. Native media-v2 operations retain their own exact quote and confirmation contract. Model arguments or quality judgments never approve a model change. If a price or choice cannot be verified, do not submit. After cancellation, wait for a new explicit human generation request. '
    + 'Once the requested content and applicable checks pass, deliver the result. Repeat a check only for changed output or a concrete unresolved defect; do not start extra paid generation just to compare versions. '
    + 'For stories and long videos, record stable characters with appearance, clothing, personality and voice; '
    + 'assets with their purpose and source_path_or_asset_id (empty for a planned asset, a real source for an existing one); and ordered shots with camera, scene, action, character_ids, asset_ids and exact generation prompts. '
    + 'Put exact dialogue, speakers, language and timing in each shot\'s dialogue string, and requested subtitle wording and timing in its subtitles string. '
    + 'Preserve user wording, silence and omitted subtitles. Do not invent reference files, uploaded ids or inspected content; distinguish proposed character designs from supplied facts. '
    + 'Pass the returned plan_id and the matching shot_id to generate_image or generate_video for shots. For character or scene reference images, call generate_image with plan_id and asset_id instead; never pass both asset_id and shot_id. '
    + 'A video plan may first generate character reference images, link their asset ids through characters[].reference_asset_ids, then generate its shots using real saved outputs as supported references. '
    + 'For generate_video_project, pass that plan_id, ordered shot_ids and shot_prompts aligned one-to-one with the selected model\'s actual supported clip plan. '
    + 'Use the original plan_id and stable character, asset and shot ids when revising or regenerating. First call get_creation_plan with that plan_id to read the complete current plan; then call update_creation_plan before changed work, preserving unrelated content and existing execution associations. Never associate work by guessing the latest task. '
    + 'For reference-based reconstruction, use only real inputs supported by reference_images and the selected model; do not promise arbitrary asset editing. '
    + 'Speech, lip-sync and subtitle settings are requirements awaiting verification. Saved files alone do not establish that those requirements are met. '
    + 'For long-video requests, use generate_video_project when available, respect the selected model\'s clip durations, and use edit_video for supported edits to existing clips. '
    + 'Read the returned job_id through job_output for real progress, and present the saved final_path only after completion; never replace actual generation or editing with a claimed result.'
}

/**
 * Dist location is workspace knowledge of this bundle: anchored on the
 * frontend package manifest, not configured. Existence is a request-time
 * concern — the fallback owner reads files per request, so a composition
 * whose page never reaches the fallback seat (the static worker preview
 * ships its own page and carries no dist) boots without one.
 */
function resolveDistIndex(): string {
  const require = createRequire(import.meta.url)
  try {
    return join(dirname(require.resolve('@deepseek-ai/dsh-web-frontend/package.json')), 'dist', 'index.html')
  } catch {
    /* v8 ignore next 2 -- reachable only when the frontend package is absent from the checkout */
    throw new Error('web-app: @deepseek-ai/dsh-web-frontend is not resolvable from this composition')
  }
}

/** Start the maintained platform opener without forwarding Harness credentials. */
function spawnBrowserLauncher(url: string): ChildProcess {
  return spawn(process.execPath, [
    '--input-type=module',
    '--eval', BROWSER_OPENER_PROGRAM,
    '--', url,
  ], {
    env: scrubbedParentEnv(),
    stdio: ['ignore', 'inherit', 'pipe'],
  })
}

/** Hand one URL to the operating system's default browser. */
async function openBrowser(url: string): Promise<void> {
  const launcher = spawnBrowserLauncher(url)
  let launcherStderr = ''
  launcher.stderr?.setEncoding('utf8')
  launcher.stderr?.on('data', (chunk: string) => { launcherStderr += chunk })
  await new Promise<void>((resolve, reject) => {
    function onError(error: Error): void {
      launcher.off('close', onClose)
      reject(error)
    }
    function onClose(code: number | null): void {
      launcher.off('error', onError)
      if (code !== 0) {
        const firstLine = launcherStderr.trim().split(/\r?\n/u)[0]
        const reason = firstLine === undefined || firstLine === ''
          ? `browser launcher exited with code ${String(code)}`
          : firstLine.replace(/^(?:[A-Za-z]*Error):\s*/u, '')
        reject(new Error(reason))
        return
      }
      if (launcherStderr !== '') process.stderr.write(launcherStderr)
      resolve()
    }
    launcher.once('error', onError)
    launcher.once('close', onClose)
  })
}

/** Test hooks for the built dist and native browser handoff; production never mutates them. */
export const internals: {
  resolveDistIndex: () => string
  openBrowser: (url: string) => Promise<void>
} = { resolveDistIndex, openBrowser }

/**
 * Mount the Web runtime: dist serving, surface prompt, the bash runtime
 * variable, the URL line, and the default-browser handoff.
 * @param ctx - plugin context carrying the webServer service.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  // The schema validates a present string; an explicit YAML `null` bypasses
  // the string transform and reaches here, meaning unset.
  const publicUrl = config.publicUrl ?? undefined
  const boundHost = ctx.webServer.host
  if (publicUrl === undefined) advertisedBindHost(boundHost)
  if (ctx.webServer.protocol === 'http:' && !isLoopbackHost(boundHost)) {
    console.warn(`dsh web: listening on ${boundHost} over plain HTTP; restrict this port to a trusted proxy or network`)
  }
  // The bind URL belongs to this host. Under SSH, the operator reaches it
  // through a local forwarding address that this process cannot derive.
  const handoffBrowser = config.openBrowser && !launchedThroughSsh(launchEnvironmentOf(ctx))
  ctx.plugin(FrontendStatic, { distIndex: internals.resolveDistIndex() })
  if (config.surfaceContext) {
    ctx.inject(['systemPrompt'], (promptCtx) => {
      addHarnessSourceSection(promptCtx, SOURCE_ROOT)
      promptCtx.systemPrompt.section({
        name: 'app:web-surface',
        order: promptCtx.systemPrompt.getSectionOrder('WEB_SURFACE'),
        text: () => webSurfacePrompt(appRootUrl(promptCtx, publicUrl)),
      })
    })
    ctx.inject(['shellEnv'], (runtimeCtx) => {
      runtimeCtx.shellEnv.register({
        name: 'web-runtime',
        variables: {
          [DSH_WEB_URL]: { description: 'Advertised URL of the DeepSeek Harness Web GUI serving this session.' },
        },
        resolve: () => ({ [DSH_WEB_URL]: appRootUrl(runtimeCtx, publicUrl) }),
      })
    })
  }
  if (config.printUrl || handoffBrowser) {
    ctx.inject(['connection'], (connectionCtx) => {
      // The URL line and browser handoff are readiness signals: supervisors RPC
      // as soon as they observe the line, while a browser requests the page as
      // soon as it opens. Neither may run while sibling rows such as the /api
      // route owner are still mounting. Await Loader settlement first; a
      // hand-built tree without a Loader is already the complete tree.
      const announceReady = (): void => {
        if (ANNOUNCED_ROOTS.has(connectionCtx.root)) return
        const webUrl = appRootUrl(connectionCtx, publicUrl)
        const authenticatedUrl = connectionCtx.connection.authenticatedUrl(webUrl)
        ANNOUNCED_ROOTS.add(connectionCtx.root)
        if (config.printUrl) {
          console.log(`dsh web: ${authenticatedUrl}`)
        }
        if (handoffBrowser) {
          console.log('dsh web: opening the default browser; pass --no-open to disable')
          void internals.openBrowser(authenticatedUrl).catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error)
            console.error(`web-app: could not open the default browser because ${reason}; use the dsh web URL printed at startup`)
          })
        }
      }
      // This row's own activation can precede a sibling failure. The app owns
      // readiness by waiting for its Loader tree, or announces at once in a
      // hand-built tree without Loader.
      const settled = connectionCtx.get('loader')?.await()
      if (settled === undefined) announceReady()
      else {
        void settled.then(async () => {
          await auditStartupEntries(connectionCtx.root, 'dsh web', () => {})
          // The tree can be disposed while the boot was in flight (early
          // SIGTERM); a URL line or browser tab for a dead server would only
          // mislead, and reading torn-down services would turn a clean shutdown
          // into a crash.
          if (connectionCtx.get('webServer') !== undefined
            && connectionCtx.get('connection') !== undefined) announceReady()
        }).catch(() => {
          // Boot owns the failure diagnostic; readiness remains unpublished.
        })
      }
    })
  }
}
