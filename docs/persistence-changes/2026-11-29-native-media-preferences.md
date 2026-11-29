---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-29-native-media-preferences

English | [中文](2026-11-29-native-media-preferences.zh.md)

## Summary

Adds complete native static preferences and version-2 per-request snapshots while retaining version-1 scalar choices.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-native-media-preferences
baseline: false
changes:
  - root: "event:media/request-selection"
    previous: "2026-11-01-chat-media-preferences"
    after: "4d821b09a29cb8d8d51c271afeac6a04a0520651a15bb5847d887a10f53e20ac"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The current request-selection projection accepts old version-1 snapshots and the version-2 snapshots that retain native model version, intent and bounded static JSON. The existing event name, human request identity and original accepted-task recovery stay unchanged. Older projections restricted to snapshot version 1 do not accept version-2 native selections; this does not establish compatibility for every older Session decoder. New private preference saves use a complete version-2 successor while preserving the released version-1 file. Readers use version 1 only when the successor is absent and never merge both generations or fall back after successor corruption. Older applications do not read the successor and their later scalar saves do not synchronize into it. No committed Session generation or historical acknowledgement is rewritten.

<a id="verification"></a>
## Verification

The exact released prior projection stateSchema and the current stateSchema both accepted a version-1 snapshot. The prior stateSchema rejected a native version-2 snapshot and the current stateSchema accepted it; the original JSON bytes and prior source bytes remained unchanged. This checks the projection validator, not every older Session decoder or an installed-client downgrade. The request-selection suite passed 49 tests, three preference unit suites passed 28 tests, and two native preference integration suites passed 62 tests; these overlapping runs are not combined. These local checks cover native snapshot retention, legacy execution refusal, unchanged original snapshots after later edits, successor-file handling and preference rendering. The prior-projection compatibility check performed no HTTP, login, task or paid generation. The other cited results are focused local tests, not live supplier qualification. A normal build is not claimed by this acknowledgement.

<a id="dev-note"></a>
## Dev Note

None.
