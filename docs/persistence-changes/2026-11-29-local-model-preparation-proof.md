---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-29-local-model-preparation-proof

English | [中文](2026-11-29-local-model-preparation-proof.zh.md)

## Summary

Add optional local modelPreparationChange evidence for metadata rejected before HTTP dispatch.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-local-model-preparation-proof
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-11-29-model-config-change-proof"
    after: "779eb22af16b07be3671517474b7a2c9a1979834c9b6d07689852a4be9154b4e"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-11-29-model-config-change-proof"
    after: "24a41f273bd018bed722c744c1c08020eb972582fb1cc6cc64d6d491050ce17f"
    decision: same-version
  - root: "event:llm/retry"
    previous: "2026-11-29-model-config-change-proof"
    after: "d7ba59de6a02d87cd9858512e56a27e4628171f243c3f65da8a4739da565cb31"
    decision: same-version
  - root: "event:turn/end"
    previous: "2026-11-29-model-config-change-proof"
    after: "0beb6839dbbb894c3ec30dd6c4a705bf82781ec8f90bcb44f0d4455cddb2724f"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

V4 legacy failures remain valid with the member absent; absence grants no recovery. Older readers ignore optional facts and terminate rather than retry. New readers validate local modelPreparationChange evidence separately from serverHTTPproof, require no HTTPstatus/requestID, currentaccount/selection/input/capacity and one shared recovery budget. Historical restoration never dispatches. No formatversion or acceptedhistory is changed.

<a id="verification"></a>
## Verification

LLM276 focused cases passed with explicitstale/no-authority and serverproof separation; shippingAgent recovery and directoryclassification37 passed. RealLoader10cases passed including Aprepare/Brefresh/oldA0POST/freshB1POST, unavailable/currentmismatch/accountchange and typed503/429; tests use owned local synthetic inputs only.

<a id="dev-note"></a>
## Dev Note

None.
