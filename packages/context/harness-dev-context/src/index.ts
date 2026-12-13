/**
 * @deepseek-ai/dsh-harness-dev-context — model context for an agent that can
 * inspect and extend the DeepSeek Harness serving its Web GUI. It registers
 * path- and URL-free prompt sections and states the current implementation
 * checkout and Web GUI URL as runtime context, so a process started from
 * another checkout, port, or installation leaves the system prompt unchanged.
 * A Session whose admitted prompt holds the paragraphs that embedded those
 * values keeps them verbatim, so resuming it never rewrites its logged prompt.
 * @module @deepseek-ai/dsh-harness-dev-context
 */

import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { z as zod } from 'zod'
import type {} from '@deepseek-ai/dsh-agent'
import type { TextBlock } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-web-app'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tool-exec-host'
import type {} from '@deepseek-ai/dsh-working-directory'

/** Stable Cordis plugin name. */
export const name = 'harness-dev-context'

/** Prompt registries, the projection registry, and the Web GUI whose URL the model learns. */
export const inject = ['systemPrompt', 'sessionProjections', 'webApp']

/** This installation's root, four directories above this package's source or built entry. */
const SOURCE_ROOT = fileURLToPath(new URL('../../../..', import.meta.url))

/** Prompt-section and runtime-context name for the implementation checkout. */
const HARNESS_SOURCE = 'harness:source'

/** Prompt-section and runtime-context name for the Web GUI orientation and its URL. */
const WEB_SURFACE = 'app:web-surface'

const HARNESS_SOURCE_GUIDANCE = 'The checkout location and current working directory are separate values and may differ; '
  + 'never infer the working directory from the checkout path. Use pwd to determine the current working directory. '
  + 'Use this checkout only to inspect or extend DSH itself.'

const HARNESS_SOURCE_PROMPT = `The runtime context names the DeepSeek Harness implementation checkout. ${HARNESS_SOURCE_GUIDANCE}`

const WEB_SURFACE_GUIDANCE = 'When the user refers to "this page", "this GUI", or "this app" without naming another target, they mean this GUI. '
  + 'The browser provides no implicit DOM, route, or screenshot context. '
  + 'The client-plugin HMR receiver is active, but client-plugin changes reload without a refresh only while '
  + '`pnpm run dev:web` is also running from this same checkout to rebuild their bundles; verify that watcher before promising automatic updates. '
  + 'Every other change — the apps/web shell and plain packages — requires rebuilding the affected Web artifacts and verifying this existing URL after a page refresh. '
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

const WEB_SURFACE_PROMPT = `You are interacting with the user through the DeepSeek Harness Web GUI whose URL the runtime context names. ${WEB_SURFACE_GUIDANCE}`

/**
 * Fixed text around the value in each paragraph that embedded it, frozen as
 * those releases rendered it: never edit these together with the current
 * guidance, or Sessions holding the earlier paragraphs stop matching and
 * rewrite their logged prompt.
 */
const LEGACY_SOURCE = {
  prefix: 'The DeepSeek Harness implementation checkout is at ',
  suffix: '. The checkout location and current working directory are separate values and may differ; '
    + 'never infer the working directory from this path. Use pwd to determine the current working directory. '
    + 'Use this checkout only to inspect or extend DSH itself.',
}
// The frozen copy repeats today's guidance on purpose; the two may diverge.
/* jscpd:ignore-start */
const LEGACY_WEB_SURFACE = {
  prefix: 'You are interacting with the user through the DeepSeek Harness Web GUI at ',
  suffix: '. When the user refers to "this page", "this GUI", or "this app" without naming another target, they mean this GUI. '
    + 'The browser provides no implicit DOM, route, or screenshot context. '
    + 'The client-plugin HMR receiver is active, but client-plugin changes reload without a refresh only while '
    + '`pnpm run dev:web` is also running from this same checkout to rebuild their bundles; verify that watcher before promising automatic updates. '
    + 'Every other change — the apps/web shell and plain packages — requires rebuilding the affected Web artifacts and verifying this existing URL after a page refresh. '
    + 'Starting another server does not update this GUI. '
    + 'The apps/web Vite entry builds the shell but is not a standalone application because only dsh web injects window.__DSH_BOOT__. '
    + 'Do not start a replacement server unless the user asks; if one is needed, use a managed background job and verify its exact URL.',
}
/* jscpd:ignore-end */

/** Host-only projection key of the value-bearing paragraphs a Session admitted. */
const LEGACY_PROMPT = 'harnessDevLegacyPrompt'

const legacyPromptSchema = zod.object({ source: zod.string().nullable(), web: zod.string().nullable() })

/** Value-bearing paragraphs of the latest nonempty system prompt a Session committed; `null` where it has none. */
type LegacyPrompt = zod.infer<typeof legacyPromptSchema>

/** The complete single-line paragraph between `prefix` and `suffix`, or `null` when the prompt has none. */
function legacyParagraph(prompt: string, { prefix, suffix }: { prefix: string; suffix: string }): string | null {
  const start = prompt.indexOf(prefix)
  if (start < 0) return null
  const end = prompt.indexOf(suffix, start + prefix.length)
  if (end < 0) return null
  const paragraph = prompt.slice(start, end + suffix.length)
  return paragraph.includes('\n') ? null : paragraph
}

/** Preserve legacy paragraphs until that section explicitly changes or retires. */
function foldLegacyPrompt(state: LegacyPrompt, event: SessionEvent): LegacyPrompt {
  if (event.type !== 'system/message') return state
  const { content, source: metadata } = event.data.message
  if (metadata.sections === undefined) {
    const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
    if (text === '') return state
    const source = legacyParagraph(text, LEGACY_SOURCE)
    const web = legacyParagraph(text, LEGACY_WEB_SURFACE)
    return source === state.source && web === state.web ? state : { source, web }
  }

  let source = metadata.reset === true ? null : state.source
  let web = metadata.reset === true ? null : state.web
  for (const section of metadata.sections) {
    if (section.name !== HARNESS_SOURCE && section.name !== WEB_SURFACE) continue
    if (section.state === 'retired') {
      if (section.name === HARNESS_SOURCE) source = null
      else web = null
      continue
    }
    const text = (content[section.contentIndex] as TextBlock).text
    if (section.name === HARNESS_SOURCE) source = legacyParagraph(text, LEGACY_SOURCE)
    else web = legacyParagraph(text, LEGACY_WEB_SURFACE)
  }
  return source === state.source && web === state.web ? state : { source, web }
}

const ADMITS_NOTHING: LegacyPrompt = { source: null, web: null }

/**
 * Register the two sections, their runtime-context values, and the
 * projection that keeps a Session's admitted paragraphs. An Agent whose only
 * machine is a selected execution host, because `ctx.toolExecHosts` reports
 * that the model cannot switch hosts, receives neither value: both name this
 * machine.
 * @param ctx - plugin context with every {@link inject} service.
 * @returns after the projection reader and prompt registrations are ready.
 */
export async function apply(ctx: Context): Promise<void> {
  const legacyPromptProjectionHandle = await ctx.sessionProjections.register({
    key: LEGACY_PROMPT,
    stateVersion: 2,
    stateSchema: legacyPromptSchema,
    init: () => ADMITS_NOTHING,
    apply: foldLegacyPrompt,
  })
  const admitted = (context: AssembleContext): LegacyPrompt => {
    const session = context.agent?.session
    return session === undefined ? ADMITS_NOTHING : legacyPromptProjectionHandle.stateOf(session)
  }
  // The checkout and the Web GUI are on this machine, which an Agent whose only machine is a selected execution host
  // does not reach.
  const onThisMachine = ({ agent }: AssembleContext): boolean => {
    if (agent === undefined || ctx.get('toolExecHosts')?.allowHostSwitch !== false) return true
    return ctx.get('workingDirectory')?.host(agent.session) === undefined
  }
  ctx.systemPrompt.section({
    name: HARNESS_SOURCE,
    order: ctx.systemPrompt.getSectionOrder('HARNESS_SOURCE'),
    interpolate: false,
    text: context => admitted(context).source ?? HARNESS_SOURCE_PROMPT,
    retirement: 'The harness-development instructions no longer apply.',
  })
  ctx.systemPrompt.context({
    name: HARNESS_SOURCE,
    order: ctx.systemPrompt.getContextOrder('HARNESS_SOURCE'),
    interpolate: false,
    text: (context) => {
      if (!onThisMachine(context)) return ''
      return `Current DeepSeek Harness implementation checkout: ${JSON.stringify(SOURCE_ROOT)}.`
    },
  })
  ctx.systemPrompt.section({
    name: WEB_SURFACE,
    order: ctx.systemPrompt.getSectionOrder('WEB_SURFACE'),
    interpolate: false,
    text: context => admitted(context).web ?? WEB_SURFACE_PROMPT,
    retirement: 'The Web-client development instructions no longer apply.',
  })
  ctx.systemPrompt.context({
    name: WEB_SURFACE,
    order: ctx.systemPrompt.getContextOrder('WEB_SURFACE'),
    interpolate: false,
    text: (context) => {
      if (!onThisMachine(context)) return ''
      return `Current DeepSeek Harness Web GUI URL: ${JSON.stringify(ctx.webApp.getAdvertisedUrl())}.`
    },
  })
}
