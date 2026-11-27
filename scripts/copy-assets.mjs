import { spawnSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));

function gitApply(directory, args, patch) {
    // Keep patch paths relative to staging, not the enclosing Git repository.
    const result = spawnSync('git', ['apply', ...args, patch], {
        cwd: directory, encoding: 'utf8',
        env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(directory) }
    });
    if (result.error) throw result.error;
    if (result.signal) throw new Error(`git apply interrupted by ${result.signal}: ${patch}`);
    return result;
}

export async function applyPatches(directory, patchDirectory) {
    const patches = (await readdir(patchDirectory)).filter(name => name.endsWith('.patch')).sort();
    for (const name of patches) {
        const patch = path.resolve(patchDirectory, name);
        const inventory = gitApply(directory, ['--numstat'], patch);
        if (inventory.status !== 0) throw new Error(`Invalid abc2svg patch ${name}: ${inventory.stderr}`);
        const targets = inventory.stdout.trim().split('\n').map(line => line.split('\t')[2]);
        for (const target of targets) {
            if (!target || !/^[\w./-]+$/.test(target) || path.isAbsolute(target)
                || target.split('/').some(part => !part || part === '.' || part === '..')) {
                throw new Error(`Invalid abc2svg patch target in ${name}: ${target}`);
            }
        }
        const check = gitApply(directory, ['--check'], patch);
        if (check.status !== 0) {
            if (gitApply(directory, ['--reverse', '--check'], patch).status === 0) {
                throw new Error(`abc2svg patch ${name} is already present upstream. Verify its regression test and remove the obsolete patch.`);
            }
            throw new Error(`Cannot apply abc2svg patch ${name}. Upstream context changed; review the patch instead of skipping it.\n${check.stderr}`);
        }
        const applied = gitApply(directory, [], patch);
        if (applied.status !== 0) throw new Error(`Cannot apply abc2svg patch ${name}: ${applied.stderr}`);
        for (const target of targets) {
            if (target.endsWith('.js')) new vm.Script(await readFile(path.join(directory, target), 'utf8'), { filename: target });
        }
        console.log(`Applied abc2svg build patch: ${name}`);
    }
}

async function main() {
    const output = path.join(root, 'out');
    await mkdir(output, { recursive: true });
    const staging = await mkdtemp(path.join(output, '.lib-stage-'));
    try {
        await cp(path.join(root, 'lib'), staging, { recursive: true });
        const dependencies = ['node_modules/lz-string/libs/lz-string.min.js', 'node_modules/abctools/dist/preferences.js',
            'node_modules/abctools/dist/chordGrid.js', 'node_modules/abctools/dist/configText.js', 'node_modules/abctools/dist/templates.js'];
        await Promise.all(dependencies.map(source => copyFile(path.join(root, source), path.join(staging, path.basename(source)))));
        await applyPatches(staging, path.join(root, 'patches/abc2svg'));
        await rm(path.join(output, 'lib'), { recursive: true, force: true });
        await rename(staging, path.join(output, 'lib'));
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
    const webview = path.join(output, 'webview');
    await mkdir(webview, { recursive: true });
    await Promise.all(['webview.html', 'package.json'].map(name =>
        copyFile(path.join(root, 'src/webview', name), path.join(webview, name))));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
