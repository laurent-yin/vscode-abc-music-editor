# ABC Notation Support

ABC sheet music, chord grids and playback in VS Code.

## Features

### 🎼 Instant ABC Music Notation Preview

Open an `.abc` file and click the note icon to see your sheet music.

![Preview](resources/readme/click_note.png)

### ⚡ Live Updates

Your sheet music updates as you edit.

### 📝 Syntax Highlighting

Clear, colorful highlighting for ABC notation.

![Syntax highlighting](resources/readme/syntax_highlight.png)

### ▶️ Play Your Tunes

Listen with live tempo and voice controls, and subtle measure tracking.
In files containing several tunes, click a score or chord-grid title to choose
the tune for playback, then press Play.

![Playback controls](resources/readme/playback.png)

### 🔍 Selection-Based Playback

Click and drag across notes or measures to play just that passage.

![Play selection](resources/readme/select_play.png)

### Chord Grids

Switch to a compact chord-only view with optional repeated-measure symbols.
On sheet music, default chord labels use compact typography and local spacing
above or below the staff.

![Chord grid](resources/readme/chordgrid.png)

### Personal Preferences

Save voice choices, transposition and instrument notation without changing your ABC source.

### 🗂️ Shared ABC Settings

Reuse your library's notation settings with `.abcconfig` files and [abctools](https://github.com/laurent-yin/abctools).
Define reusable templates in `.abcconfig` or `.raw.abc` files and insert them
with `{{name}}` for preview and playback. See [Named templates](docs/preview-guide.md#named-templates).

### 📦 Integrated with abc2svg

Powered by abc2svg for music engraving and playback.

## Learn more

[Preview & preferences](docs/preview-guide.md) ·
[Development](docs/development.md) ·
[Release notes](CHANGELOG.md)
