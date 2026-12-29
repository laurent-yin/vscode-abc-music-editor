# Development and validation

[Overview](../README.md) | [Preview guide](preview-guide.md)

The extension uses the published `abctools@0.3.0` npm package, including its
portable preferences, configuration APIs and named template expansion.
No sibling checkout is required, and no template parser is duplicated in the
extension.

Development tooling requires Node.js 20.19+, 22.13+, or 24+. This does not
change the extension's VS Code runtime requirement. ESLint and TypeScript-ESLint
use a patched minimatch 11 override because their declared minimatch 10
dependencies are covered by GHSA-g3hv-75wg-m249. Revisit the override when
upstream dependencies adopt the fix. Asset copying uses Node's filesystem APIs
rather than the legacy copyfiles/glob dependency chain.

```sh
npm install
npm test
npm run test:host
```

The test suite covers the portable store and bundled renderer. `test:host`
requires the installed `code` executable and a display; it uses an isolated
profile for activation/preview/bridge smoke tests.

## Debugging with F5

Select **Run Extension** and press F5. Its pre-launch task runs the complete
`npm run build` and waits for it to finish: extension and webview compilation,
resource copying, and build-only abc2svg patches. No manual build is needed
before launching or restarting a debugging session. **Extension Tests** uses
the same pre-launch task.

The folder-open watcher remains available for continuous extension compilation;
it does not replace the complete pre-launch build.

## Updating abc2svg

Never manually edit or patch files in `lib/`: an abc2svg update can overwrite
local modifications at any time. Replace bundled files only through the update
workflow. Report abc2svg defects upstream rather than fixing the bundled copy.

Run the complete update workflow from the extension directory:

```sh
npm run update:abc2svg
```

This invokes the sibling `../update_abc2svg.sh` to pull/update the upstream Fossil
checkout and rebuild it. It also builds all distributable Ninja targets,
including optional targets not included in the default build.

Keep the bundled JavaScript unminified for inspection and useful stack traces.
The updater cleans Ninja's generated JavaScript targets and runs
`NOMIN=1 ninja -v`; setting `NOMIN` alone does not invalidate existing outputs.
The synchronization uses upstream `dist_bin`, generated targets and top-level
distributable scripts/resources, rather than copying the checkout. It includes
all modules, conversion tools, the editor, licenses and the full `Scc1t2/`
soundfont directory. Sources, minifiers, build files and Fossil files are excluded.

The script checks JavaScript syntax, module availability and a minimal SVG render
before replacing files. `vendor/abc2svg-manifest.json` records the exact Fossil
revision and upstream-owned files; later updates remove retired files from that
inventory without deleting extension-specific fonts or other custom assets.
Local changes in the upstream checkout are rejected, not bundled.

If upstream web fonts are absent, existing WOFF/WOFF2 files are retained only when
the upstream TTF is byte-identical to the bundled TTF, with an explicit message.
If the TTF changes, generate its web fonts upstream before retrying.

Finally, `npm test` refreshes preview assets and checks compatibility. A test
failure makes the update command fail; the synchronized files remain available
for investigating and reporting upstream regressions.

## Temporary abc2svg patches and runtime assets

`lib/` remains the pristine upstream distribution. `npm run copy-assets` copies
the complete tree, including soundfonts and extension-specific fonts, into a
temporary build directory, adds browser dependencies, and applies the sorted
`patches/abc2svg/*.patch` files with `git apply --check` followed by `git apply`.
Only a successfully prepared copy replaces `out/lib/`; failed patches do not
replace the previous runtime copy or modify upstream originals.

The preview, dynamic module/soundfont loader and renderer tests all consume
`out/lib/`. Original `lib/` files and patch sources are excluded from VSIX
packages; the packaged extension contains the prepared runtime resources and
their licenses. The browser harness also refuses to serve original `lib/` files.

Each temporary patch must explain its upstream revision, source location, bug
and regression test. Context changes fail the build and require review; no fuzzy
or whitespace-ignoring application is enabled. If reverse checking shows the
patch is already present upstream, the build fails with an obsolete-patch
message: verify the regression test and remove the patch explicitly. A different
upstream implementation also requires review rather than automatic skipping.
Continue reporting defects upstream; these build-only patches are temporary
workarounds, not modifications to the upstream checkout.

The temporary [quoted-percent patch](../patches/abc2svg/quoted-percent.patch)
preserves ASCII `%` inside quoted chord symbols and annotations on music lines.
Unquoted `%` still starts a comment, and information-field comment handling is
unchanged. The renderer regression checks engraving, retained notes, audio
preparation, escaped quotes and percent signs, and trailing comments.
This fixes parsing only, not harmonic measure repetition.

Upstream revision
`2ef8159a5e80c3be65ca8d0388f9494f488cf8c7` fixes first-measure overlay timing,
replacing the hidden-overlay patch. Two- and three-branch overlay tests continue
to cover both extra filler rests and false duration errors.

## Compilation parity contract

Before personal display/playback preferences are applied, the extension's render
message must contain exactly the ABC produced by the installed
`abctools export <sourceDir> <outDir>` CLI. Only the CLI's first
`% Generated by abctools on ...` line is excluded: its timestamp is not part of
the musical content. Whitespace, directive ordering and LF/CRLF are compared
without normalization.

The parity cases in [preview-restore.test.mjs](../test/preview-restore.test.mjs)
run the real CLI against temporary libraries and compare its output with messages
from the activated extension, the browser harness and direct template
preprocessing. They cover configuration inheritance and ordering, file-local
overrides, unused/invoked templates, literal text, Unicode, tunebooks, line
endings, unsaved editor buffers and errors. The same invalid input must fail
compilation rather than reach abc2svg or produce a successful export. Already
compiled input must remain byte-identical through renderer preprocessing.

Personal notation, transposition, tempo, voice selection, fitting and chord
typography are separate preview features; their visual output is intentionally
not identical to an unmodified CLI export. Renderer/playback tests cover their
musical behavior and the unused-template regressions, including recovery mode.

Run `npm test` after changes to compilation or an abctools dependency upgrade.
Add a parity case whenever a shared ABC/configuration feature is added; keep
parsing and expansion in abctools, not a second extension implementation.
[GitHub Actions](../.github/workflows/test.yml) runs build, lint, all tests and
the real-webview browser regressions on pushes and pull requests. VSCE packaging
and publishing also run `npm test` through `vscode:prepublish`, so a failing parity
test prevents creating or publishing a new package through the normal release
command. These checks detect covered regressions; they are not a guarantee for
every possible ABC input.

## Debugging

Press F5 to launch the Extension Development Host. The workspace disables
`debug.javascript.enableNetworkView` to avoid an intermittent debugger startup
crash in VS Code 1.146.0 / JavaScript Debugger 1.140.1
([vscode-js-debug#2462](https://github.com/microsoft/vscode-js-debug/issues/2462)).
The affected host exits with code 134 before extension activation. This disables
the debugger's network inspector only; breakpoints, ABC preview restoration and
playback remain enabled. Retry several F5 launches to check whether this
workaround resolves a local startup crash.

## Browser tests

```sh
npx playwright install chromium
npm run test:grid-browser
npm run test:measure-browser
```

An existing Chrome executable can instead be selected with
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`.

The measure-browser suite also delays audio-engine loading to verify first-play
chord accompaniment without MIDI directives, and checks that loading failures
produce an explicit error rather than an incomplete playback model.

For a local browser harness running the actual webview scripts with an invented
tune:

```sh
node test/preview-server.mjs
```

Open the printed loopback URL. The harness uses temporary personal storage and
does not load library material. It is not an extension-host integration test.

## Shared ABC configuration

Store frequently used `%%` directives in per-folder `.abcconfig` files, managed
through [abctools](https://github.com/laurent-yin/abctools).
See [choro-abc](https://github.com/laurent-yin/choro-abc) for a real-world
library using abctools to manage and export ABC notation.
