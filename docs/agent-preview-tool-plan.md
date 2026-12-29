# Plan: expose the ABC preview to coding agents

## Goal and scope

Let an agent open a local ABC document in ABC Notation Support and inspect the
result produced by the actual VS Code preview, including its effective personal
preferences. Do not introduce another ABC compiler, renderer or headless preview
as a substitute for the editor.

The first release provides one inspection tool, `abc_preview`. It does not edit
or save scores, start audio playback, change voice selections, reset preferences,
or claim to verify musical fidelity against a source score. Existing automated
notation/playback checks remain complementary.

Native VS Code agent access and access from a Copilot SDK host are separate
acceptance checks. Do not advertise SDK support until a real tool invocation
through the intended host succeeds.

## Existing implementation to reuse

- [Extension activation and preview lifecycle](../src/extension/extension.ts):
  one shared `musicSheet` webview panel, `previewDocument`, readiness and revision
  tracking. `postAbcToWebview` compiles the current editor buffer with inherited
  abctools configuration and resolves personal preferences.
- [Shared protocol](../src/shared/protocol.ts): render messages already carry
  `documentId` and `revision`, but not document version or completion results.
- [Webview controller](../src/webview/preview.ts): `renderPersonalPreview` owns
  asynchronous module loading, filtering, fonts, normal rendering and recovery.
  `renderGeneration` prevents older work from replacing newer renders.
- [Renderer](../src/webview/renderer.ts): inventories, effective selections,
  notices, recovery plans and display/playback separation already exist.
- [Webview styles](../src/webview/webview.html) and
  [grid fitting](../src/webview/chordGridView.ts): the final view depends on CSS,
  bundled fonts and layout, not just abc2svg's raw `img_out` strings.
- [Development workflow](development.md): runtime assets must come from
  `out/lib/`. Never modify `lib/`, duplicate abctools expansion or bypass the
  existing compilation-parity contract.

The preview is a `WebviewPanel`, not a custom editor provider. Extend its existing
lifecycle rather than introducing a second editor implementation.

## Tool contract

Proposed input:

```ts
interface PreviewInput {
    uri: string;
    expectedDocumentVersion?: number;
}
```

`uri` must identify an ABC file inside an open local workspace, including
`.raw.abc`. Use the open document's unsaved buffer when present. An optional
expected version rejects an already-outdated request.

The MVP uses the preview's current effective preferences. Defer a `voices`
override: merely inspecting a score must not silently persist different display
or playback settings.

Return structured metadata containing:

- Document URI/version, render revision and compiled-content fingerprint.
- Extension and bundled renderer versions, upstream bundle revision and a
  fingerprint covering the prepared runtime assets, including build-only patches.
- Actual display mode: score, chord grid, intentionally hidden, or recovery.
- Per-tune voice inventory and actual effective display/playback selections,
  notation/transposition choices, warnings and diagnostics.
- Captured viewport dimensions, SVG block count, snapshot byte size and a local
  snapshot URI. SVG blocks include headings; do not label this count as measures
  or music systems.

Return small metadata by default, not an entire score's SVG in chat. Store the
inert snapshot in workspace-scoped extension storage, outside maintained source
files and Git. Initially cap a snapshot at 20 MiB and metadata at 64 KiB; return
an explicit size-limit error rather than silently truncating output. Retain at
most five completed snapshots per workspace and clean only those owned artifacts.

An intentionally hidden score is a valid, explicitly labelled result. Recovery
must identify that personal transforms were not applied and include the reason.
Compilation/render failure must return an explicit failure, never an old snapshot
presented as current success. Do not invent raw-source diagnostic offsets: the
existing composed source-map limitation still applies.

## Implementation sequence

### 1. Prove host access before building a second transport

- Contribute `abc_preview` using `contributes.languageModelTools` in the
  [extension manifest](../package.json), with a descriptive schema, prompt
  reference and invocation confirmation explaining that the preview may open
  or switch to the requested document.
- Register it with `vscode.lm.registerTool`; use the existing VS Code API floor
  unless a demonstrated API requirement makes a change necessary.
- Verify discovery in native VS Code agent mode and separately in the intended
  SDK host. A temporary connectivity probe must be removed before shipping.
- If the host forwards native tools, use that route. Otherwise connect the same
  preview service through an explicit host adapter or a local MCP transport.
  Select one supported SDK route; do not ship multiple speculative bridges.
  SDK-host forwarding/configuration may require a change outside this repository.
- If MCP is necessary, keep it opt-in and window/workspace-scoped, use loopback
  with authentication and origin validation, and dispose it on deactivation.
  Do not assume VS Code's MCP settings are automatically inherited by an SDK host.

Acceptance: a harmless invocation reaches the activated extension through the
target host, without uploading a score or requesting unrestricted command access.

### 2. Add correlated completion and snapshot messages

Extend the shared protocol with typed render outcomes and snapshot requests/
responses. Correlate each operation with a request ID, document URI/version and
render revision; associate webview work with its render generation.

- Carry the source document version alongside each render message.
- Report completion after the current render and controls are committed, required
  fonts are ready and layout has settled. Include grid resize/fitting work.
- Report normal, recovery, hidden and failed states explicitly. Preserve notices
  from filtering and recovery, not just thrown parser errors.
- Handle compilation failures before posting to the webview, rejected message
  delivery, missing readiness and disposed panels as terminal request outcomes.
- Reject mismatched or superseded results. Saved configuration or preference
  changes must invalidate an in-flight capture even if source version is unchanged.
- Bound waiting to 15 seconds, honor cancellation and clear listeners/timers on
  every outcome. This timeout bounds host waiting; it is not a promise to interrupt
  synchronous abc2svg execution inside the webview.

### 3. Capture the displayed result, not a reconstruction

In the webview, capture the committed `#sheet` DOM and preview status for the
matching render, including generated chord grids. Do not return `abc_images`
alone: it can omit mounted grid content and does not include all styling.

- Clone the displayed result without changing the live DOM or playback state.
- Preserve styles, effective colors, fitted transforms, viewport dimensions and
  required bundled fonts. A snapshot opened outside the webview must not depend
  on inaccessible webview-resource URLs or silently substitute different fonts.
- Make the exported artifact inert: remove executable handlers/scripts, disallow
  network access and include only allowlisted extension-owned resources. Never
  fetch arbitrary URLs from the ABC or copy personal preference stores.
- Verify the render/generation is still current immediately before responding.
  Treat resize or state changes during capture as invalidation, not partial success.

A local viewer may display this captured result, but must not parse or render ABC
again. The extension preview remains the source of truth.

### 4. Implement a small host-side preview service and tool adapter

Keep orchestration separate from the tool transport, for example in a new
`src/extension/previewTool.ts`, with only the lifecycle hooks needed in the existing
extension controller.

- Resolve the explicit URI rather than relying on the active text editor.
  Validate language, workspace membership, canonical paths and symlink boundaries.
- Reuse a matching live panel and completed render where possible. If needed,
  open/reveal the normal preview and await the correlated result.
- Support one agent request at a time initially; reject concurrent requests with
  a clear busy error rather than racing the singleton panel between documents.
- Cancel on document/configuration changes, panel replacement/disposal or shutdown.
- Serialize bounded metadata and snapshots, then return a `LanguageModelToolResult`.
  Reuse this service unchanged from any required SDK/MCP adapter.
- Do not add preference writes. Allow the existing preview's automatic preference
  refresh to settle and report the resulting revision/state. Capturing an unchanged
  preview must not save preferences or stop/restart its ongoing playback.

Opening a different source can follow normal preview-switching behavior; disclose
that UI effect rather than describing the tool as having no side effects.

### 5. Add focused regression and real-host tests

Use invented music and temporary workspaces, never repository scans or private
transcriptions.

- Extend [preview lifecycle tests](../test/preview-restore.test.mjs), including
  their VS Code mocks, for tool registration, explicit URI selection, unsaved
  buffers and correlated completion.
- Cover stale document/revision responses, configuration changes, concurrent
  requests, cancellation, timeout, disposal, invalid URI/symlink escapes and
  artifact size limits.
- Extend the [real-webview harness](../test/preview-server.mjs) and browser tests
  to capture actual completion messages. Test score, multi-tune, selected voices,
  hidden music, chord grids, transposition, font loading, resize and recovery.
- Compare the exported snapshot with the live preview at the recorded viewport:
  notation, chord typography, colors and fitted dimensions must match, without
  missing glyphs, external requests or executable content.
- Extend [extension-host tests](../test/extension-host.cjs) to invoke the registered
  tool and inspect the returned current-version snapshot. Replace fixed waits for
  this path with the new completion signal.
- Assert source text and saved valid preferences remain unchanged. Preserve
  playback during capture of an unchanged preview; do not claim acoustic playback
  was tested by inspecting SVG.
- Finish with a real invocation from the intended Copilot SDK host. Native agent
  success, a mocked tool call or browser-harness success alone is insufficient.

Validation commands: targeted Node tests while implementing, then `npm test`,
`npm run test:host`, `npm run test:grid-browser` and
`npm run test:measure-browser` for the integrated change. Report unavailable
display/browser prerequisites instead of silently claiming those checks passed.

### 6. Document and release only the verified integration

Update the [preview guide](preview-guide.md), [development guide](development.md)
and [README](../README.md) with the tool's input/output, permissions, actual host
setup, local artifact lifetime and known limitations.

Document separately:

- Native VS Code tool availability.
- The SDK host/adapter actually tested and any required configuration/reload.
- Snapshot inspection versus notation validation, source comparison and audio.

Do not publish an extension update or modify another repository's configuration
as part of implementing this plan unless requested.

## Definition of done

An agent in the intended host can invoke `abc_preview` for an unsaved ABC document,
open/reuse the real preview, and inspect a faithful, current-version snapshot with
the actual effective preferences and explicit diagnostics. Rapid edits cannot
produce stale success. Sources are not saved, audio does not start, snapshots
remain local and bounded, and the existing compilation, preview and playback
regressions pass.
