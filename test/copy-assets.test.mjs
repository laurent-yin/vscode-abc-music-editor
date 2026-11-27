import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { applyPatches } from '../scripts/copy-assets.mjs';

test('build copies the complete library, applies declared patches and preserves upstream originals', async t => {
    const root = new URL('../', import.meta.url);
    const expected = await mkdtemp(path.join(os.tmpdir(), 'abc-assets-'));
    t.after(() => rm(expected, { recursive: true, force: true }));
    const core = await readFile(new URL('lib/abc2svg-1.js', root));
    await cp(fileURLToPath(new URL('lib/', root)), expected, { recursive: true });
    await applyPatches(expected, fileURLToPath(new URL('patches/abc2svg/', root)));
    async function checkDirectory(relative = '') {
        for (const entry of await readdir(path.join(expected, relative), { withFileTypes: true })) {
            const filename = path.join(relative, entry.name);
            if (entry.isDirectory()) await checkDirectory(filename);
            else assert.deepEqual(await readFile(new URL(`out/lib/${filename}`, root)), await readFile(path.join(expected, filename)), filename);
        }
    }
    await checkDirectory();
    assert.deepEqual(await readFile(new URL('lib/abc2svg-1.js', root)), core);
    const assets = [
        ['node_modules/lz-string/libs/lz-string.min.js', 'out/lib/lz-string.min.js'],
        ['node_modules/abctools/dist/preferences.js', 'out/lib/preferences.js'],
        ['node_modules/abctools/dist/chordGrid.js', 'out/lib/chordGrid.js'],
        ['node_modules/abctools/dist/configText.js', 'out/lib/configText.js'],
        ['node_modules/abctools/dist/templates.js', 'out/lib/templates.js'],
        ['src/webview/webview.html', 'out/webview/webview.html'],
        ['src/webview/package.json', 'out/webview/package.json']
    ];
    await Promise.all(assets.map(async ([source, destination]) => {
        assert.deepEqual(await readFile(new URL(destination, root)), await readFile(new URL(source, root)), destination);
    }));
});

async function patchFixture(t) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'abc-patches-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const patches = path.join(directory, 'patches');
    const output = path.join(directory, 'output');
    await mkdir(patches);
    await mkdir(output);
    await writeFile(path.join(patches, 'fix.patch'), 'diff --git a/engine.js b/engine.js\n--- a/engine.js\n+++ b/engine.js\n@@ -1 +1 @@\n-var answer = 1;\n+var answer = 2;\n');
    return { directory, patches, output };
}

test('patches apply to fresh build copies without changing the original or accumulating across builds', async t => {
    const { directory, patches, output } = await patchFixture(t);
    const original = path.join(directory, 'engine.js');
    await writeFile(original, 'var answer = 1;\n');
    for (let build = 0; build < 2; build++) {
        await copyFile(original, path.join(output, 'engine.js'));
        await applyPatches(output, patches);
        assert.equal(await readFile(path.join(output, 'engine.js'), 'utf8'), 'var answer = 2;\n');
        assert.equal(await readFile(original, 'utf8'), 'var answer = 1;\n');
    }
});

test('changed upstream context and already-fixed code block patching rather than silently skipping it', async t => {
    const { patches, output } = await patchFixture(t);
    const filename = path.join(output, 'engine.js');
    await writeFile(filename, 'var answer = 3;\n');
    await assert.rejects(applyPatches(output, patches), /Upstream context changed/);
    assert.equal(await readFile(filename, 'utf8'), 'var answer = 3;\n');
    await writeFile(filename, 'var answer = 2;\n');
    await assert.rejects(applyPatches(output, patches), /already present upstream/);
    assert.equal(await readFile(filename, 'utf8'), 'var answer = 2;\n');
});
