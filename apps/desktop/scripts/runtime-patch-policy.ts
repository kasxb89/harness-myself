/** Desktop-specific selection of workspace and runtime-only dependency patches. */

/** A patch shared with the workspace, excluded from runtime installation, or supplied only to Desktop. */
export type DesktopRuntimePatch =
  | { scope: 'shared'; reason: string }
  | { scope: 'workspace-only'; reason: string }
  | { scope: 'runtime-only'; path: string; reason: string }

/** Every workspace patch requires an explicit Desktop decision; runtime-only entries may add or replace a patch. */
export const DESKTOP_RUNTIME_PATCHES: Readonly<Record<string, DesktopRuntimePatch>> = {
  '@botiverse/oar@0.67.0': { scope: 'workspace-only', reason: 'Patched OAR adapters are embedded in the provider bundle.' },
  '@earendil-works/pi-ai@1.9.0': { scope: 'shared', reason: 'Runtime providers need Gemini tool-call signatures replayed over Chat Completions.' },
  '@electron/osx-sign@1.3.3': { scope: 'workspace-only', reason: 'Signing executes on the build host.' },
  '@fortune-sheet/core@1.0.4': { scope: 'workspace-only', reason: 'Patched spreadsheet code is embedded in the client bundle.' },
  '@fortune-sheet/react@1.0.4': { scope: 'workspace-only', reason: 'Patched spreadsheet code is embedded in the client bundle.' },
  '@yao-pkg/pkg@6.21.0': { scope: 'workspace-only', reason: 'The executable packer executes on the build host.' },
  'app-builder-lib@26.17.0': { scope: 'workspace-only', reason: 'DMG format validation executes on the build host.' },
  'exceljs@4.4.0': { scope: 'workspace-only', reason: 'The patched parser is embedded in the client bundle and worker.' },
  'lexical@0.49.0': { scope: 'workspace-only', reason: 'The patched editor is embedded in the client bundle.' },
  'mdast-util-gfm-autolink-literal@2.0.1': { scope: 'workspace-only', reason: 'The patched Markdown parser is embedded in the client bundle.' },
  'micromark-extension-gfm-autolink-literal@2.1.0': { scope: 'workspace-only', reason: 'The patched Markdown parser is embedded in the client bundle.' },
  'node-pty@1.2.0-beta.15': { scope: 'shared', reason: 'Runtime terminals need helper resolution and Windows worker cleanup.' },
  'dsh-skin-market@0.1.57': { scope: 'shared', reason: 'Runtime skin registration needs current client injections and the matching Cordis peer.' },
  '@xmanrui/dsh-im@4.38.2': { scope: 'shared', reason: 'Runtime IM activation requires the Cordis root, Workspace Controller, the connection peer, current gateway contracts and Yunshu display names.' },
  'deepseek-ivideo@0.5.0': { scope: 'shared', reason: 'Runtime video editing needs current client injections and matching Harness peers.' },
  'dshmarket@1.66.20': { scope: 'shared', reason: 'Runtime market activation needs matching Cordis, settings and schema peers.' },
  'dsh-find-plugin@0.4.0': { scope: 'shared', reason: 'Runtime plugin discovery needs matching Cordis and tools peers.' },
  'dsh-univer-office@0.3.7': { scope: 'shared', reason: 'Runtime office integration needs matching Harness service and schema peers.' },
  'dsh-custom-mode@2.2.5': { scope: 'shared', reason: 'The bundled assistant editor must use its patched entry and preserve Agent defaults.' },
}

/** Reviewed Desktop dependency constraints, independent of patch selection. */
export const DESKTOP_RUNTIME_DEPENDENCY_OVERRIDES: Readonly<Record<string, string>> = {
  // The provider declares ^1.9.0; its patch is qualified against 1.9.0.
  '@earendil-works/pi-ai@^1.9.0': '1.9.0',
  // The editor uses the installed Host APIs and must not install a second Harness runtime for its optional peer.
  'dsh-custom-mode@2.2.5>@deepseek-ai/dsh': '-',
  // Video uses the shared client injection, not the removed pre-0.3 runtime package.
  'deepseek-ivideo@0.5.0>@deepseek-ai/dsh-client-runtime': '-',
}
