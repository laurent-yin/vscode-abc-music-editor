# Change Log

All notable changes to the "vscode-abc-music-editor" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

## [0.4.17] - 2026-12-19

### Changed

- Update abc2svg to upstream revision `d58c6209b0` (2026-12-18), adding the
  `%%pickup` playback command and fixing lost
  `P:` part labels, transposition with different clefs on the same staff,
  chord accompaniment on/off handling and playback of advanced notes.

### Fixed

- Wait for the audio engine's parser hooks before analyzing ABC, so `%%chordkit`
  and `%%chord` accompaniment plays on the first preview without needing an
  unrelated `%%MIDI program` directive. Report audio-engine loading failures
  instead of silently ignoring playback directives.

## [0.4.16] - 2026-12-13

### Changed

- Update abc2svg to upstream revision `c08b9dd671` (2026-12-11), adding playback
  dynamics and chord accompaniment note envelopes, plus playback and SF2 fixes.

### Fixed

- Fix an abc2svg crash when `Q:` appears in a secondary voice without a symbol
  at the corresponding time in the top voice.
- Fix abc2svg playback freezing on repeats when notes have shifted playback times.
- Refine SF2 note envelopes, including release timing and notes ending during decay.
- Preserve the updated abc2svg scheduler's note velocities through live WebAudio
  and MIDI voice mixing, including queued notes and resumed MIDI notes.

## [0.4.15] - 2026-12-01

### Added

- Select a tune for playback by clicking its title in the score or chord grid,
  including custom title formats. Titles also support keyboard activation.
- Byte-for-byte compilation parity tests against the installed abctools CLI for
  preview messages, browser-harness messages and direct template preprocessing.
  Cover inherited configurations, templates, LF/CRLF, unsaved input and matching
  compilation errors, excluding only the generated timestamp header.
- Run build, lint, unit/integration tests and browser regressions automatically
  on GitHub pushes and pull requests.
- Gate normal VSCE packaging and publication on the complete `npm test` suite,
  including compilation parity.

### Changed

- Default score chords keep a compact 12-unit root size and use local clearance
  above or below the staff instead of a shared staff-wide baseline. Preserve
  collision spacing, page fitting and explicitly authored chord fonts.

### Fixed

- Apply global voice filters as restrictions on authored score selections;
  a nonmatching default filter no longer reveals voices omitted by the ABC.
- Respect authored `%%score`/`%%staves` voice selections by default for display
  and playback, while preserving independent saved personal overrides.
- Load abc2svg, its modules, fonts and soundfonts from the prepared `out/lib`
  distribution in previews and packaged extensions. Apply versioned temporary
  patches only to build copies, leaving upstream files untouched.
- Update abc2svg to upstream revision `2ef8159a5e` (2026-11-27), fixing
  first-measure overlay timing and replacing the temporary build-only patch.
  This prevents false duration errors and extra filler rest measures.
- Preprocess templates in direct renderer and browser-harness inputs as well as
  extension-host inputs. Unused definitions no longer apply MIDI rhythm or
  program changes; only template calls reach abc2svg, including in recovery mode.
- Preserve CLI-equivalent separators and leave already compiled text unchanged
  through renderer preprocessing, including literal template-like text.

## [0.4.14] - 2026-11-18

### Added

- Expand abctools named templates from inherited `.abcconfig` files and local
  `.raw.abc` definitions for preview and playback, including inline calls.
- Refresh the open preview when an applicable `.abcconfig` file is saved.
- Highlight template definitions, names and `{{name}}` calls in ABC and
  `.abcconfig` files, preserving literal text and comments.

### Fixed

- Template names and calls use keyword colors as a fallback in classic themes
  such as Visual Studio Light, which do not define function colors.

## [0.4.13] - 2026-11-14

### Fixed

- Restore open ABC previews in their editor groups when reopening a workspace
  or reloading VS Code. Reload the source and saved preferences without restarting
  playback; report unavailable source files explicitly.

## [0.4.12] - 2026-11-14

### Added

- Display and Playback label a tune's only unnamed voice "Main voice" instead
  of showing just its numeric or internal ID.
- Score chords use the chord grids' bundled FreeSerif Bold and compact raised
  extensions/lowered slash basses by default. Explicit `%%gchordfont` settings
  retain their authored font and styling.

### Changed

- Shorter Marketplace description and README with refreshed preview, playback
  and chord grid screenshots; detailed guides are now under `docs/`.
- Score and grid chords use upright FreeSerif Bold for readability at small
  sizes. Regular FreeSerif and both FreeSans Bold variants remain bundled for
  future font choices.
- Root and slash-bass accidentals are smaller and closer to their note letters
  on scores and grids, without shrinking alterations in raised extensions.
- Tighten spacing after flats, including before diminished symbols and extension
  numbers, on scores and grids.

### Fixed

- Cross-row chord grid selections follow measure order even when voices are
  interleaved in the ABC source, without highlighting earlier unselected measures.
- Preserve custom chord fonts in personal score previews, including fitted
  layouts and chords projected from hidden voices, avoiding oversized or clipped labels.

## [0.4.11] - 2026-11-14

### Added

- Playback follows the complete current measure with a subtle grey background
  on scores and chord grids, without recoloring notes or chords. The general
  preferences can disable it; pause, stop and completion clear the highlight.
- Chord-only Display now shows a compact chord grid with a saved source-voice
  picker, inherited instrument notation and song transposition.
- General preferences offer source-line/automatic-wrap layouts and optional
  whole-measure `%` repetition, enabled by default. Grids preserve structural
  marks, selection playback and live playback during display changes.
- Chord source is confined to the Display menu when only Chords is selected.
  Chord-only grids fit the available width and height without scrollbars.
- Grid chords use a uniform font/size and shared page scaling. Internal ornament
  names such as `[uppermordent]` are no longer shown; authored tempo text remains.
- Chord grids use bundled FreeSerif, with compact raised extensions, musical
  accidentals and lowered slash basses. Roots keep a consistent size, and layout
  measures the complete composed labels before wrapping. Normal scores and audio
  are unchanged.
- General grid preferences can show authored text instructions (hidden by default).
  Fermatas and each part's incomplete pickup are omitted. Part labels and repeat
  starts are retained on the following measure, without changing audio playback.

## [0.4.10] - 2026-10-18

### Fixed

- Updated bundled abc2svg JavaScript to upstream trunk revision
  `429f935b53769471ea49f00804e50b0fcff1b606` (2026-10-17, based on
  `v1.23.6`). This fixes premature termination of header-directed part playback
  at the final section in the verified two-staff `AABBACCA` case.

## [0.4.9] - 2026-02-05

### Added

- Support for loading external soundfonts as .js files from any URL

- Initial release