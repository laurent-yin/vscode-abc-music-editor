import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { synchronizeDistribution } from '../scripts/update-abc2svg.mjs';

async function fixture(t) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'abc2svg-update-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const source = path.join(directory, 'source');
    const destination = path.join(directory, 'lib');
    const manifest = path.join(directory, 'vendor/abc2svg-manifest.json');
    await mkdir(source);
    await mkdir(destination);
    for (const filename of ['COPYING', 'COPYING.LESSER', 'MIT.txt', 'README.md', 'version.txt', 'abc2svg.ttf', 'abc2svg.woff', 'abc2svg.woff2']) {
        await writeFile(path.join(source, filename), filename);
    }
    await writeFile(path.join(source, 'dist_bin'), 'abc2svg-1.js\nScc1t2/\n');
    await writeFile(path.join(source, 'abc2svg-1.js'), 'var abc2svg = {};');
    await mkdir(path.join(source, 'Scc1t2'));
    await writeFile(path.join(source, 'Scc1t2/0.js'), 'instrument');
    return { source, destination, manifest };
}

test('distribution sync includes new modules and nested resources while preserving custom assets', async t => {
    const { source, destination, manifest } = await fixture(t);
    await writeFile(path.join(source, 'newmodule-1.js'), 'module');
    await writeFile(path.join(source, 'jsmin.js'), 'build helper');
    await writeFile(path.join(destination, 'FreeSerif-chords.woff2'), 'custom font');
    await writeFile(path.join(destination, 'jsmin.js'), 'old build helper');
    await writeFile(path.join(destination, 'retired-1.js'), 'retired');
    await mkdir(path.dirname(manifest));
    await writeFile(manifest, JSON.stringify({ files: ['retired-1.js'] }));
    const result = await synchronizeDistribution(source, destination, manifest, ['newmodule-1.js'], 'revision');
    assert.equal(await readFile(path.join(destination, 'newmodule-1.js'), 'utf8'), 'module');
    assert.equal(await readFile(path.join(destination, 'Scc1t2/0.js'), 'utf8'), 'instrument');
    assert.equal(await readFile(path.join(destination, 'FreeSerif-chords.woff2'), 'utf8'), 'custom font');
    await assert.rejects(readFile(path.join(destination, 'jsmin.js')), { code: 'ENOENT' });
    await assert.rejects(readFile(path.join(destination, 'retired-1.js')), { code: 'ENOENT' });
    assert.ok(result.files.includes('newmodule-1.js'));
    assert.ok(!result.files.includes('FreeSerif-chords.woff2'));
});

test('missing build artifacts and unsafe manifest paths fail before replacing the bundle', async t => {
    const { source, destination, manifest } = await fixture(t);
    await writeFile(path.join(destination, 'abc2svg-1.js'), 'old core');
    await assert.rejects(synchronizeDistribution(source, destination, manifest, ['missing-1.js'], 'revision'), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(destination, 'abc2svg-1.js'), 'utf8'), 'old core');
    await writeFile(path.join(source, 'dist_bin'), '../outside.js\n');
    await assert.rejects(synchronizeDistribution(source, destination, manifest, [], 'revision'), /Invalid abc2svg distribution path/);
    assert.equal(await readFile(path.join(destination, 'abc2svg-1.js'), 'utf8'), 'old core');
});

test('missing upstream web fonts can only be retained when the underlying TTF is unchanged', async t => {
    const { source, destination, manifest } = await fixture(t);
    for (const filename of ['abc2svg.ttf', 'abc2svg.woff', 'abc2svg.woff2']) {
        await writeFile(path.join(destination, filename), await readFile(path.join(source, filename)));
    }
    await rm(path.join(source, 'abc2svg.woff'));
    await rm(path.join(source, 'abc2svg.woff2'));
    const result = await synchronizeDistribution(source, destination, manifest, [], 'revision');
    assert.deepEqual(result.retainedWebFonts, ['abc2svg.woff', 'abc2svg.woff2']);
    await writeFile(path.join(source, 'abc2svg.ttf'), 'changed font');
    await assert.rejects(synchronizeDistribution(source, destination, manifest, [], 'revision'), /abc2svg.ttf changed/);
    assert.equal(await readFile(path.join(destination, 'abc2svg.ttf'), 'utf8'), 'abc2svg.ttf');
});
