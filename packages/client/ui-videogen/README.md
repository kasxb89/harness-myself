---
description: "Prepare video prompts and model-supported references, use published scripts or AI writing, and generate, play or download saved clips."
kind: "package-reference"
---

# Video creation

English | [中文](README.zh.md)

## Summary

Create video clips from an editable brief and the selected model's supported image, video or audio references. Published scripts and optional AI writing help prepare the brief before generation. Play and download saved clips while retaining drafts across mode switches. Generation uses the current account, and a failed connection can leave its outcome unknown.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

**Reference remix** separates the source video from optional product/person images, with local playback, image preview and removal. Keep/change notes, optional target specifications and a positive output count (default one) become an ordinary unsent chat draft through the [shared draft owner](../ui-conversation/README.md). Host account/login scope and window account epoch changes during target connection refuse acceptance and retain the page contents, as do handoff failures; an existing target draft is never overwritten. Analysis uses normal chat billing. The request invokes the reference-replica skill, identifies files by ordinal and role, and requires analysis and plan confirmation before model-native parameter validation, pricing and generation in the same chat. Video sample frames do not establish full motion or audio analysis.

The Audio tab appears only when the account media catalog includes audio models; selecting it opens the audio workspace without generating media.

Standard creation reports an empty video list only after a successful catalog read. **Models and processing** opens a separate catalog. A failed refresh keeps the same account's last list visible and pauses generation. **Retry** reloads the list without submitting the draft. Switching accounts discards the previous list and ignores late responses.

When a model publishes complete specifications, the settings show only those whole combinations, including quality, size, ratio and duration. Selecting one updates and submits its parameters together; the panel does not combine values from different specifications. Explicit text, image, video and reference input modes follow the active workflow and its media; unrelated vendor modes such as `std` and `pro` remain selectable. Switching workflows preserves the other specification parameters when a matching combination exists. Otherwise, only a single available combination is selected automatically; multiple different combinations require an explicit selection. An empty compatible list pauses generation. Models without complete specifications retain independent controls, including quality when declared. Explicit live reference restrictions clear unsupported frame, video and audio selections; retained image materials remain available for AI writing.

API calls, template media and artifact previews retain the application public mount through [`appPath`](../ui-primitives/README.md#use-this-package); local blob previews retain their original URLs.

Use the video mode of the shared desktop AI creation entry to prepare a clip and explicitly submit generation.

The composer offers text, image, first/last-frame and reference workflows according to the media catalog. Hidden workflow media stays in the draft and is excluded from generation requests. First/last-frame mode requires both images. Model changes and live capability updates retain materials, their uses and the selected workflow. An unsupported workflow or excess generation references blocks submission until the user chooses compatible inputs or another model; it never falls back to text generation or truncates materials. Explicitly choosing text mode sends no reference media. The injected creation-content catalog supplies published script cards, category labels, preset instructions, headings and prompt placeholders from the administration backend. Categories and scripts follow their configured order; draft scripts and disabled categories stay hidden. English content falls back to its Chinese text. Covers and optional demo videos use real creation assets, with no invented image or storyboard when absent. Loading, empty and failed catalogs show their actual state; failures offer retry without bundled business-content fallback. Script cards have category filters and a preview; applying a script appends editable text and does not submit a request. My clips lists real saved video artifacts, with playback and download.

The unified material entry accepts images and the selected model's declared MP4/MOV video and MP3/WAV audio inputs, including mixed batches. Missing browser MIME values use supported extensions, and the Host verifies actual bytes. Adding images from text mode selects reference mode where supported, otherwise, where frame input is supported, image mode with the first image as its first frame. Users can explicitly choose first and last frames from retained images. Images uploaded only for AI writing retain that use across model changes and panel remounts; they join generation only when explicitly selected as frames or reference images. The image pool allows at least nine writing references independently of smaller generation limits; larger model-declared pools remain available. Original images accept up to 32 MiB; the Host normalizes supported formats, including HEIC, into PNG/JPEG previews and inputs, within 6 MiB per image and 12 MiB total. Animation and multipage inputs use their first frame. Video inputs accept 32 MiB each; audio inputs accept 15 MiB each and support playback. Active generation references total at most 48 MiB. Failed batches retain successful files, continue later files and name each failure. One upload or generation runs at a time. Generation executes once; uncertain outcomes retain the draft and previous result with an instruction to check saved clips. Previews remain valid while any retained material or frame owns them. Removing an image material also removes its frame bindings.

One compact Add media control above the prompt owns uploads in every workflow. Its visible model-specific guidance lists image limits and supported video/audio formats, counts and file sizes before any upload. Reference videos support inline playback; retained video and audio stay available to review or remove in every workflow, including after a model change or live capability update. Uploaded materials appear in the same area as a compact thumbnail grid with truncated names and active first/last-frame badges. Frame modes expose only their required role selectors, drawing from that same material pool without separate uploaders or repeated selection actions on each card. Models with reference inputs and no frame slots expose one reference workflow instead of duplicate image and reference modes. Entering image or endpoint-frame mode selects a retained image as the first frame when none is selected; explicitly clearing or deleting it is respected across panel remounts. Automatic selection records its visit in the retained window draft and checks the current account owner and epoch before using live images. First/last-frame badges and role selectors indicate only frames sent by the active workflow; reference mode keeps cached selections without marking them active. A visible summary states which materials the current generation will send. The generation action explains missing input or an active writing/upload operation. Upload failures distinguish the image count, converted per-image size and combined image size; combined-size failures report the retained and incoming MiB values.

The prompt editor hosts the shared [AI prompt assistant](../ui-prompt-assist/README.md). It receives the current prompt, video settings and all deduplicated first/last-frame and reference images, including images retained from another workflow. A visible notice explains that video and audio references are used for generation only. More than nine images disables writing without truncation. Successful explicit writing updates the main prompt directly and focuses it; feedback rewrites that text without starting video generation. While writing runs, upload, generation, workflow and settings controls are locked; the main prompt remains editable. A final comparison of prompt, account epoch, materials, settings and media-operation state rejects late results after intervening changes.

The window draft retains the reference account and upload epoch across panel remounts. Parent images reach AI writing only after the live account matches the reference account. Switching accounts or signing out clears first/last frames and all image/video/audio references, and releases their preview URLs. Late uploads from an earlier account cannot restore media or overwrite the current upload's feedback or lock, even after switching back to that account. Generation with reference media rechecks the live account before sending the paid request; changed accounts require the user to review the cleared media first.

The always-visible Video settings group shows every declared ratio, resolution, duration, tier, seed and audio control, with the current aspect ratio, resolution and duration together; exact pixel-size models show size and duration without an unsupported aspect-ratio control. A model-declared default duration is used when the prior duration is unavailable. Its panel groups supported ratio cards, resolution choices, duration choices and declared audio state; models with fixed audio explain that constraint instead of offering a toggle. Duration choices use the selected resolution's declared menu when supplied; an absent entry cannot fall back to global durations. A 30-second option appears only after the model declares it. Switching models, resolutions or workflows visibly corrects incompatible selections before generation. A declared tier is selected initially and replaces a retained tier that the new model does not accept. Seedance 2.5 frame workflows show only their declared adaptive ratio; the required choice remains visible before a frame is added. Explicit live ratio menus restrict this choice, and an empty intersection blocks generation with a configuration notice. Adaptive aspect ratio requires an image or video actually sent by the active workflow; retained hidden media and audio alone do not enable it. Excess generation references remain in the draft and block generation with a removal instruction rather than being silently truncated.

A model's declared initial duration is selected only when it belongs to the current menu and no retained valid choice exists. The BlackRxAI models therefore start at their declared 30 or 15 seconds and offer actual width-by-height request sizes without inferring pixels from a route name. Pending or unknown submissions keep uncertainty feedback even when the local wait was cancelled. The chat's Creation task card can query the retained original task; it does not repeat paid generation. The video composer also restores and queries its account-owned original receipt after a remount; reference-image and asset tasks inside a video plan do not lock ordinary video generation. Missing or unreadable receipts keep the conservative lock, and queries never submit generation again.

Without retained project/operation coordinates, the composer restores invocations marked `source: 'ai-creation'` by the Host. Confirmed chat invocations do not lock the form; source-less legacy work remains protected unless a retained video-project id or tool-call origin establishes chat ownership. Once captured, exact original coordinates remain authoritative: missing records, failed reads and unknown outcomes retain protection; another pending task cannot replace the original, and only its confirmed terminal result releases the lock.

A nonblank seed must be a safe integer when the selected model exposes a seed control. Invalid values retain the draft and stop generation with a field error instead of sending a request without the chosen seed.

Original-task checks govern paid submission only. Missing chat selection, an unresolved original submission or a failed receipt read does not disable model selection, editable parameters or published-script previews. Actual uploads, generation and AI writing still protect mutable inputs. Audio output marked unknown is explained as provider-dependent, without claiming a silent result or exposing an unsupported audio switch.

A disabled generation action explains its current blocker beside the button, including a pending or failed original-task check with a filled prompt. The button references this explanation for assistive technology. Original-task feedback and its check or query action stay directly below the composer; a successful check releases submission without losing the prompt or sending generation automatically.

Saved works come from the artifact index across current and retained output roots, including custom directories and Windows paths. Manage their directory, names and recoverable deletion in the [Artifacts page](../ui-artifacts/README.md); the creation grid does not rewrite previous chat links.

Select a workspace chat before generating. Requests retain the initiating chat and account even if the user switches chats while waiting. AI creation includes image and video tabs and shows Audio when the account media catalog publishes an audio model; open [Creation](../ui-creative/README.md) in that chat's right sidebar for the timeline, characters, materials, retained tasks and saved outputs. History playback and downloads preserve each artifact's workspace identity, including identical paths in different mounts.

Accepted image and video tasks keep their original receipt and show generating status while queued or processing. A temporary status-read, download or save failure preserves the task and earlier outputs. **Query original task** reads and saves that existing task without submitting generation again. Pending or unknown submissions keep generation locked across page remounts; a confirmed terminal rejection releases the lock. A submission without a task id remains unconfirmed and cannot be blindly resubmitted.

Generation, model-catalog and material failures use observed error codes to distinguish connection failures, timeouts, invalid inputs, permission, local processing, model-service failures and confirmed service failures; only explicit busy or rate-limit codes use busy copy. An unconfirmed cause uses neutral copy, and raw messages or codes stay hidden. HTTP status survives transport handling, while malformed JSON remains a response failure instead of a connection diagnosis. Sign-in, product-credit, cancellation, file validation and unknown paid outcomes retain their safe next steps. Upload failures still name the affected material, and no failed generation request is automatically repeated.

Generated videos, reference clips and template demos use the [shared video player](../ui-primitives/README.md#video-playback) with a visible seek timeline.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The [client entry](src/client/index.ts) provides the video mode in the desktop renderer. The image/video tabs select the existing keyed panels; the declared window-scoped [draft store](src/client/draft-store.ts) retains the video prompt, parameter picks, reference previews, result and busy state across panel remounts. It does not persist drafts to disk.

</details>

A Host-confirmed original-source return is shown separately from generation uncertainty. The page preserves original coordinates, selected specifications and ordered materials, ends automatic waiting and retains explicit original recovery. It never substitutes a model or starts a replacement. Later original delivery retains all saved output paths and the returned-credit notice.

<a id="further-exploration"></a>
## Further Exploration

- [Creation content](../creation-content/README.md): published script cards and presets.
- [AI prompt writing](../ui-prompt-assist/README.md): writing and revision behavior.
- [Credits host](../../host/credits-index/README.md): media requests and local editing.
- [Web Client](../../../docs/subsystems/web-client.md): client composition.

<a id="model-experience"></a>
## Model Experience

### Video submission and prompt assistance

#### What the model sees

This plugin adds no tool or Session event. Explicit video generation submits the visible `prompt`, selected model settings and active workflow references to the media endpoint. AI prompt assistance is a separate explicit text/vision request using the current draft and all retained images.

#### Token effect

Generation follows the selected media model's accounting. The [shared assistant](../ui-prompt-assist/README.md) documents prompt-assistance accounting. Script previews and category filters use no model tokens.

#### KV Cache effect

The client owns no provider cache or model conversation. Script previews and category filters do not affect KV cache; explicit generation and prompt assistance use their respective provider-owned requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The clip endpoint waits for a final artifact path; it has no client-side generation cancellation or publication action. Creation projects supplies the chat sidebar's editable timeline and retained task list, while earlier unassociated artifacts lack project metadata. The works grid does not restore composer settings automatically. Audio references and switches follow declared model support. Drafts survive mode changes within a window, but a reload resets them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
