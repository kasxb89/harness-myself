---
kind: upgrade-guide
description: "Native media choices use version-2 preference files and request snapshots that older clients cannot consume."
---

# Keep native media preferences with an updated reader

English | [中文](guide.zh.md)

## Change

Image and video preferences can retain a native model version, optional generation or processing intent, and static recursive JSON parameters. Prompts, reference files, upload identities, private URLs and credentials remain outside saved preferences. Legacy scalar choices do not grant native execution permission.

New saves write a complete `<scope>.v2.json` in the existing private `media-preferences` directory. The released `<scope>.json` remains unchanged. New readers use the successor when present and read the predecessor only when it is absent; a damaged or unreadable successor never causes fallback. Older clients continue to see their old scalar preferences, but writes in those clients do not synchronize into version 2.

Native choices are frozen in required `media/request-selection` snapshots with `schema_version: 2`. Current readers also accept existing version-1 snapshots. Older readers do not understand native snapshots; preserving a predecessor preference file does not make affected chats safe to open in them. Accepted tasks and their original UUIDs retain their existing recovery paths. The Session format authority remains the [version/status reference](../../../session-format-status.md); the [persistence acknowledgement](../../../persistence-changes/2026-11-29-native-media-preferences.md) states the projection compatibility evidence.

## Migration

1. Keep existing account files, Session directories and both preference generations. No credential reset, file copying or manual JSON conversion is required. Do not delete a successor to make an older preference take effect.
2. Use the updated client to edit native preferences and read chats containing native snapshots. If an older client changed the scalar file, review and explicitly save the desired settings in the new editor; no automatic merge occurs.
3. Open Creation preferences, select an authorized image or video model, and review its current intent and static controls. Supply prompts and reference material for each work. Compatible catalog or price updates preserve the preference. The saved version records the original selection and is not rewritten automatically. Only incompatible parameters need adjustment; the client must not automatically change the model or remove material. New quotes use the current catalog version and require confirmation; accepted work retains its original frozen quote and UUID.
4. Save both choices and reopen the editor to confirm the acknowledgement. A conflict requires rechecking current settings. An unavailable successor requires diagnosis while preserving the original files; do not replace it with an older document. Saving preferences starts no upload, quote or generation.
5. Keep an updated reader available for affected chats. Use the original operation UUID to inspect or recover accepted work; changing preferences does not authorize repeating a generation. See the [Host reference](../../../../packages/host/credits-index/README.md) for storage and execution rules.
