---
name: office-pptx
description: Create, read, edit, and check PowerPoint presentations (.pptx), including text, tables, images, and charts. Use slides_create directly for ordinary new decks when available. Load this skill for custom layouts, existing-deck edits, or visual checks. Use only bundled LibreOffice unless the user explicitly opts out; do not search for another LibreOffice executable.
---

# PowerPoint presentations

For an ordinary new editable deck, use `slides_create` directly when available, unless the user or applicable AGENTS.md selects another authoring environment or library. Supply the complete deck once; the tool locates its runtime and performs structural checks. Do not call `load_workspace_dependencies`, write an authoring script, or run another structural checker for this path. Complete the visual checks below, then present the file. Custom layouts, templates, unsupported features, and large local datasets use the programmable workflow.

For the programmable workflow, follow an explicit user or applicable AGENTS.md requirement for an environment or library. Otherwise call `load_workspace_dependencies` once and reuse its Python executable and bundled presentation libraries throughout the task. Do not install npm or pip packages or locate a system interpreter for the default workflow. If the tool is unavailable, use an already configured environment and report a missing dependency only when it prevents the requested operation.

Keep scripts and output files in the task workspace. The runtime and skill directory contain shared read-only resources. Match the requested slide language and the supplied presentation's design when editing it.

For supported existing-file edits, use `office_inspect` then `office_patch` with its exact `source_sha256`. It preserves unrelated package parts and publishes a new file. A compatibility warning or unsupported operation means continue the programmable workflow below rather than refuse the user’s request. A changed source requires a fresh inspection; do not overwrite or blindly retry against stale indices.

Use the supplied brief and content to prepare the complete deck before checking it. Batch related edits in one tool call or script rather than stopping after each slide to inspect, render, or redesign. Do not add outline approval or a separate design review unless the user asks or essential information is missing.

## Create and edit

Use `python-pptx` to inspect or modify an existing presentation. Inspect slide layouts, text runs, images, tables, and charts before editing. Change only the requested content, preserve mixed text formatting, and save to a new file unless the user requests an in-place edit. Rebuilding slides can discard unsupported animation, SmartArt, or other extension content.

For a new deck, use `python-pptx` with editable text, tables, and charts. Use local image assets rather than network-dependent image URLs. Set slide dimensions, text sizes, and chart data explicitly.

Reuse local images supplied for this task first. Prefer editable text, tables, charts, and shapes for information that does not need a photograph. Gather the needed assets together before authoring instead of interrupting each slide for another search or generation. Source photographs through available tools only when the brief needs them, save them locally, and retain their returned source information. Create AI illustrations only when the user requests them or the brief requires them; an ordinary deck does not need a generated image for every slide.

A minimal editable deck, run with the selected Python executable:

```python
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches, Pt

presentation = Presentation()
presentation.slide_width = Inches(13.333)
presentation.slide_height = Inches(7.5)
slide = presentation.slides.add_slide(presentation.slide_layouts[6])
title = slide.shapes.add_textbox(Inches(0.6), Inches(0.4), Inches(12), Inches(0.8))
run = title.text_frame.paragraphs[0].add_run()
run.text = "Quarterly report"
run.font.size = Pt(30)
data = CategoryChartData()
data.categories = ["Q1", "Q2"]
data.add_series("Revenue", [12, 18])
slide.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED,
                       Inches(0.8), Inches(1.6), Inches(11.5), Inches(4.8), data)
presentation.save("report.pptx")
```

Use `Inches` or `Cm` for positions and sizes and `Pt` for font sizes. To edit a generated title while retaining its other slides and charts:

```python
from pptx import Presentation

presentation = Presentation("report.pptx")
for shape in presentation.slides[0].shapes:
    if shape.has_text_frame and shape.text == "Quarterly report":
        shape.text_frame.paragraphs[0].runs[0].text = "Quarterly results"
presentation.save("report-edited.pptx")
```

Check that text and images fit the slide dimensions, titles form a useful sequence, and chart labels agree with source values. A native chart's embedded workbook is part of the deliverable and must contain the intended data. Library support for writing PPTX is not a rendering engine or a guarantee that every PowerPoint feature survives editing.

## Check and deliver

After a custom script finishes the complete edit batch, run the shared checker once with the selected Python executable; `<skill-directory>` is this loaded skill's resource base. `slides_create` and `office_patch` already perform this check:

```text
<python> <skill-directory>/../scripts/check_office.py <presentation.pptx> --out <checks.json>
```

It checks ZIP/XML integrity and internal relationships and reports slide count and extracted text. Use repeated `--contains TEXT` arguments for required slide text and `--count N` for a requested slide count; `--contains` excludes chart text and speaker notes. Reopen the file to check the requested edits, chart data, and notes. Structural success does not establish text fit, alignment, readable contrast, or rendering fidelity.

Render for requested images/PDFs or an actionable layout check. Before generating images only for inspection, establish that the current model accepts images. If it does not, finish structural and content checks and state that visual layout was not inspected; do not rasterize slides the model cannot read, retry `read_image`, or choose a second model.

Use the bundled LibreOffice binaries unless the user explicitly asks not to use them. Without that explicit opt-out, never search for or invoke system LibreOffice, `soffice`, an application-installed binary, or a downloaded replacement. If the bundled CLI is unavailable or fails, report that failure instead of substituting another executable.

Use the `libreofficeKit.node` and `libreofficeKit.cli` absolute paths supplied in the loaded skill's **Installed LibreOffice Kit** section. Run Node with the CLI entry as its first argument, then `capabilities --json` once. For the bundled runtime, these paths work from the task directory; do not search PATH, guess a package directory, use `npx`, or install a renderer. Quote each path separately; PowerShell also requires the `&` invocation operator. The examples below use `<node>`, `<cli>`, `<render-wrapper>`, and `<render-api>` for the returned absolute paths. Rendering uses the fixed wrapper with `--api`, batches the selected pages or range into one converter call, and reuses a preview only when saved bytes, engine settings, and a verified complete font inventory match. Without that verified inventory it still renders once and does not persistently reuse images. Render slides directly:

```sh
"<node>" "<render-wrapper>" --api "<render-api>" --cli "<cli>" --input report.pptx --output-dir preview-v1 --pages 1,3,4 --dpi 144
```

Only for a user-requested PDF deliverable, run `"<node>" "<cli>" convert --input report.pptx --output report.pdf`. Visual inspection alone does not require PDF conversion.

After the complete deck or edit batch is saved, render its required slides together and inspect them once. A new deck or whole-deck design review still requires every slide. Read the manifest, selected images, and missing-font diagnostics; check clipping, alignment, contrast, and chart labels. Fix concrete defects together, then recheck only changed slides and any related content affected by those fixes. Outputs must be new directories/files. Reuse successful previews of unchanged saved content; do not repeat successful exports, replace visual evidence with guessed geometry, or start another aesthetic review after the brief and required checks pass.

If this deployment explicitly disables the CLI but `render_document` is provided, call it without `pages` first and inspect images only on a ready result; `status: "skipped"` ends visual checking. If rendering is unavailable or fails, retain the usable source and report the inspection limit. Do not search for COM automation, install conversion packages, or build another renderer for routine QA. LibreOffice previews do not certify pixel-identical PowerPoint or Keynote output, animation, or media playback. Deliver once the requested content and applicable checks pass.

Call `present({"files":[{"path":"report-edited.pptx"}]})` with the actual final PPTX path. It exposes the current source file without copying or preserving its bytes, so keep that file in place and leave intermediate images and reports out of delivery unless requested. If `present` is unavailable, use the session's supported file delivery method.
