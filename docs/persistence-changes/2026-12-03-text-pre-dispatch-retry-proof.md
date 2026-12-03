---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-03-text-pre-dispatch-retry-proof

English | [中文](2026-12-03-text-pre-dispatch-retry-proof.zh.md)

## Summary

Add optional request-bound textRetry evidence for host refusals before dispatch or billing reservation.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-03-text-pre-dispatch-retry-proof
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-11-29-local-model-preparation-proof"
    after: "c36fa3f232a622723893672773932ccddc30b0e53930ae88c61ef1bf15b75acc"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-11-29-local-model-preparation-proof"
    after: "ff5d5d017bf7a88ed523da10c3bb4697ad2a7930001b212d12252c6541af9fe2"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-11-29-local-model-preparation-proof"
    after: "92053c7c23cfbd1477327f2e39f6e196fa23ab14273d8a9dc889b91df20a0808"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-11-29-local-model-preparation-proof"
    after: "b5e6d7e297a24d40b3bc986e8598a9071462d9fbd9adfb5e6d7e3956efd9c5b8"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing failures without textRetry remain valid and confer no retry permission. Older managed clients ignore the optional evidence and stop on the unfamiliar REQUEST_NOT_SUBMITTED code. New readers accept only complete adapter-normalized evidence with matching status and request identity; historical restoration never dispatches a request. The live account owner alone can use one shared per-human recovery budget before any output. No format version, original task, tool result or financial history is changed.

<a id="verification"></a>
## Verification

Focused LLM/transport 29 cases passed. Exact Go middleware captures and related controls 168 cases passed, including legacy/new failure restoration without network dispatch. Loader-owned live Agent tests passed for tools-before-refusal, one recovery, repeated refusal, partial/EOF/timeout, account/selection/capacity changes and cancellation/disposal.

<a id="dev-note"></a>
## Dev Note

None.
