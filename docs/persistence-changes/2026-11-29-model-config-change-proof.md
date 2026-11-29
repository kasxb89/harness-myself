---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-29-model-config-change-proof

English | [中文](2026-11-29-model-config-change-proof.zh.md)

## Summary

Add optional detached modelConfigChange evidence to failed model attempts.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-model-config-change-proof
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-11-09-text-reselection-proof"
    after: "b95980df4a8f54532187229a67d595bf7758e5fca47c2f080f4133d66dfeef9d"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-11-09-text-reselection-proof"
    after: "5ec25365d5f767c95e5d2a0d30ad6fa25b85be15fae2eb7e67fc38fc25574238"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-11-09-text-reselection-proof"
    after: "f3c1ac79aeaea0245e5494dcd3eeaa07b24b66eaf4a251d8983bae898d4fa5ed"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-11-09-text-reselection-proof"
    after: "0693ee4acd18c4cb3ff26ab3fa010a4cb4aaa5ffa962300aaa5c3ca907d0f4ab"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing V4 records remain valid with the member absent; absence grants no automatic request permission. Older readers ignore optional facts and remain terminal, not retrying. New readers validate exact shape, status, request identity and configured origin; restoring a historical record never dispatches. Only the current live failed-attempt hook may spend one same-account and same-selection pre-billing recovery budget. No format version or accepted historical record changes.

<a id="verification"></a>
## Verification

Current V4 restore round-trip: 2 tests PASS, original human input and all four failure positions retained without fetch or synthetic retry. Captured Go strict rejection plus shipping Agent-loop recovery, timeout/no-proof/no-echo and owner/revision fences: 53 focused tests PASS after test setup correction.

<a id="dev-note"></a>
## Dev Note

None.
