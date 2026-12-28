---
description: "Manage projects in the chat sidebar with editable storyboard timing, character references, materials, tasks and saved media."
kind: "package-reference"
---

# Creation projects

English | [中文](README.zh.md)

## Summary

Manage image and video projects in the chat's right sidebar, including works initiated from AI creation. Edit storyboard timing and order, maintain characters and reference materials, and inspect retained tasks and actual outputs. Planning changes save without a model request. Generation and revisions use ordinary chat drafts and existing native workflows. A saved video remains separate from unverified speech, lip and subtitle synchronization.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

API calls and rendered media retain the application public mount through [`appPath`](../ui-primitives/README.md#use-this-package); ownership checks still validate the canonical Host paths.

When public model discovery declares speech models, **Audio** is available in the main AI creation modes. Choose a model-specific voice and file format, enter the text and supported optional voice direction or speed, then request a free estimate. Generation requires a second click displaying the quoted amount. Editing parameters, changing the account or chat, and quote expiry discard the estimate. Each confirmation creates one independent audio task; pending work does not block another request. Original-task checks never submit generation again. Saved files play with ordinary audio controls and can be downloaded. When the audio is retained but output-directory saving is pending, playback and download remain available, and **Save to the output directory again** saves that original file without a provider request, generation or additional charge.

Open **Creation** in the chat's existing right sidebar. Each chat retains its selected project and shot, including projects associated with that chat by AI creation. The first actual project opens its sidebar tab once; later progress does not reopen a tab you closed. Characters, materials, shots and tasks have separate sections, with longer directions folded into details.

The thumbnail timeline shows planned start and end times. Select a shot to inspect it, move it earlier or later, and edit its title, duration, camera, scene, action, prompt, dialogue, subtitles and character/material associations. Character and material cards support search, creation and editing; material uploads retain a real local reference identifier. Saving is free and checks the plan revision. A conflicting edit preserves the form and asks for refresh; running linked items cannot be rewritten. Requested timing and the latest submitted duration are separate facts.

Material uploads accept common image formats, including HEIC, TIFF and animated GIF. The host converts images to model-supported PNG/JPEG and returns the converted size and authorized preview; animated or multipage sources use their first frame. The editor identifies a failed file and its reason while retaining the previous material, and permits choosing the same file again. The upload action is visible on material cards and at the top of their editor. Each material editor uploads one source at a time. Character cards and editors offer multi-image reference uploads with previews and automatic selection. Saving registers the images as materials and binds them to the character in one revision-checked write; shots using the character receive those actual references through the native workflow. A later failed upload preserves earlier selections, and closing the editor cancels its remaining queue.

The task section filters retained invocation states and output kinds, shows completed shot counts and opens real saved reference images, clips and final files. Failed and unknown work remains visible beside earlier usable outputs. Counts describe committed local records, not estimated upstream rendering percentages.

Image tasks retain their submission receipt. **Query original task** retrieves an existing task identifier when the Host authorizes it, without submitting generation again; an accepted query resumes visible progress reads. For a synchronous result already retained privately by the Host, the card instead offers **Continue saving images**, even when the provider returned no task identifier. This action saves the original result and reuses verified saved-file checkpoints without another generation or provider task query. Receipt details show retained task and request identifiers; they do not expose credentials, backend addresses, signed result URLs or inline image data.

Save recovery remains available after restarting only when the Host committed the owned original result. Missing private results, interrupted retention or expired signed URLs keep a visible recovery failure and never start another generation. Older calls without an owned retained result still require checking the original task and billing. Saved checkpoints cover already registered files; they do not make artifact publication and private records one transaction or guarantee a single physical file at every crash point. The Host's configurable response and per-image byte budgets can also reject a result before it becomes recoverable; see [image retention limits](../../host/credits-index/README.md#use-this-package).

Only owner-authorized files appear as previews. Video frame grids contain extracted frames with actual timestamps; missing or failed frame extraction stays visible while the original file remains downloadable. File completion and synchronization verification are independent: saved videos display speech, lip and subtitle timing as unverified.

**Edit character**, **Rework asset** and **Edit shot** share a dialog for your directions. **Redo shot** inserts the existing project and shot identities into an editable chat draft. Every action preserves the normal send step and adds no paid request itself; sending the draft can execute generation and use credits. Character and material revisions preserve their plan identities and check real references and model support. An image material with no source can first be generated from its description; an unreadable or non-image source requires an input or workflow check. Material cards show actual saved outputs, and character cards preview only the images of their registered reference materials. A busy or changed draft refuses insertion without replacing the user’s text. Image projects label their output section **Images**.

The shipped Web application composes this browser plugin. Its Loader configuration controls visible active-project supervision:

| Field | Default | Meaning |
|---|---|---|
| `pollIntervalMs` | `2000` | Active-project read interval, from 500 to 60000 milliseconds. |

Read failures preserve the last available project data with a retry action. Hiding an opened tab or application stops its polling. Before the first project exists, a logged media call supervises reads until an actual record becomes available; empty responses do not invent a plan or progress. Tool results and turn completion stop empty supervision. Session tool transitions, reopening and connection resets request the current full listing. Signing out clears every retained project snapshot immediately; results from the earlier account cannot repopulate it.

Known accepted tasks keep generating status through queueing or temporary read/save failures. Task cards offer **Query original task** for a queryable receipt or **Continue saving images** for an original image result retained by the Host; both recover the same work without another generation. Unconfirmed submissions remain visibly uncertain and cannot be automatically resubmitted. Failed task cards show localized busy copy and guidance to inspect existing results before resubmission; task diagnostics are not rendered as codes. A saved file that could not enter the artifact library keeps its separate local-storage recovery message and remains previewable.

Saved video outputs use the [shared video player](../ui-primitives/README.md#video-playback) with a visible seek timeline.

Confirmed original-source returns appear separately from the retained generation status in task cards. Complete same-task/model/kind facts, or original-segment-bound project facts, show paid and gift funding sources without exposing internal balances or credentials. Unknown and failed work retain their original state and explicit original-task recovery, while later saved outputs remain accessible. A code-only or malformed optional fact cannot establish a return. This display performs no generation, refund or retry.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The plugin registers one ordinary right-sidebar tab. A registration-owned [controller](src/client/controller.ts) supervises cancellable, session-addressed reads, free revision-checked saves and reference uploads. Framework-bound hooks supply its observable to the tab. The [transport parser](src/client/api.ts) validates project, task and media ownership; the tab does not scan conversation prose to invent state.

The authoritative Credits account observable owns sign-in state. Account changes, conversation switches and application visibility cancel superseded reads; account epochs contain late responses. Tab lifetimes own visibility holds, while the controller owns polling and waits for its reads during unload. Draft outcomes render through a shell toast that outlives the requesting tab.

</details>

<a id="further-exploration"></a>
## Further Exploration

- [Credits Host](../../host/credits-index/README.md): retained creation plans and authorized generated media.
- [Right sidebar](../ui-sidebar-right/README.md): navigation, tab ownership and docking.
- [Conversation](../ui-conversation/README.md): current-chat input and standard Session hooks.
- [Artifacts](../ui-artifacts/README.md): saved-file management and workspace browsing.

<a id="model-experience"></a>
## Model Experience

### Creation revision drafts

#### What the model sees

Viewing, refreshing, querying an original image task, free field edits, uploads and downloading files make no model request. Explicit audio generation sends only the entered speech text and supported voice parameters to the chosen speech model after price confirmation; it does not include chat history or create a hidden chat message. AI revisions and shot redo insert localized text, exact plan/member identifiers and the user's directions into the normal chat draft. The model sees these after the user sends them; the draft requests `get_creation_plan`, preservation of unrelated members and existing native generation/editing tools. Timeline and reference changes become model input through the logged plan read rather than a hidden message.

#### Token effect

The next user-submitted message includes the staged directions. This package adds no hidden conversation messages or background model calls.

#### KV Cache effect

The ordinary conversation submission owns caching. Reading progress and previewing files do not change conversation context.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The sidebar displays retained project facts and real files, with these limits:

- Speech generation stays unavailable until the public model declares verified voices, formats, text limits and the speech execution/quote protocol. Catalog names or private administrator previews alone do not enable it. An unknown result does not establish a refund, and a missing original task id prevents recovery without another authorized source.
- Earlier conversations without registered creation plans show no reconstructed storyboard; prose is not parsed to invent one.
- An unknown image submission without a retained task identifier or complete owned image result cannot be recovered here; a request identifier alone does not authorize resubmission.
- Reference directions do not guarantee that a provider preserves character appearance, spoken dialogue or lip timing.
- Synchronization remains unverified until the resulting video is inspected; a saved file is not a verification receipt.
- Preview extraction can fail independently of generation. The original saved output remains available.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
