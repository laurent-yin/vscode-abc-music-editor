import { spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const buildFiles = new Set(['font.js', 'jsmin.js', 'build', 'build.ninja', '.ninja_log', '.ninja_deps', '.ninja_lock', '_FOSSIL_', '.fslckout', 'abc2svg.fossil', 'fossil.exe']);
const webFonts = ['abc2svg.woff', 'abc2svg.woff2'];

function relativeFile(filename) {
    if (!filename || path.isAbsolute(filename) || filename.includes('\\')
        || filename.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error(`Invalid abc2svg distribution path: ${filename}`);
    }
    return filename;
}

function command(executable, args, cwd, capture = false, env = process.env) {
    const result = spawnSync(executable, args, { cwd, env, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error(`${executable} failed (${result.signal ?? result.status})${capture ? `: ${result.stderr}` : ''}`);
    }
    return result.stdout;
}

async function previousManifest(filename) {
    let text;
    try {
        text = await readFile(filename, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return { files: [] };
    }
    const manifest = JSON.parse(text);
    if (!Array.isArray(manifest.files) || manifest.files.some(file => typeof file !== 'string')) {
        throw new Error(`Invalid abc2svg inventory: ${filename}`);
    }
    manifest.files.forEach(relativeFile);
    return manifest;
}

export async function synchronizeDistribution(source, destination, manifestFile, generatedFiles, revision, validate = () => {}) {
    const names = new Set([
        ...(await readFile(path.join(source, 'dist_bin'), 'utf8')).split(/\r?\n/).map(line => line.trim()).filter(Boolean),
        ...generatedFiles,
        'COPYING', 'COPYING.LESSER', 'MIT.txt', 'README.md', 'version.txt',
        ...webFonts
    ]);
    for (const entry of await readdir(source, { withFileTypes: true })) {
        if (entry.isFile() && !buildFiles.has(entry.name)
            && (/\.(?:js|css|xhtml|ttf|woff2?)$/.test(entry.name)
                || !entry.name.includes('.') && /^abc/.test(entry.name))) {
            names.add(entry.name);
        }
    }
    const files = new Map();
    const modes = new Map();
    const retained = [];
    async function collect(name) {
        name = relativeFile(name.replace(/\/$/, ''));
        if (buildFiles.has(name)) return;
        let stat;
        try {
            stat = await lstat(path.join(source, name));
        } catch (error) {
            if (error.code === 'ENOENT' && webFonts.includes(name)) {
                const originalFont = await readFile(path.join(destination, 'abc2svg.ttf'));
                const updatedFont = await readFile(path.join(source, 'abc2svg.ttf'));
                if (!originalFont.equals(updatedFont)) {
                    throw new Error(`Upstream ${name} is missing and abc2svg.ttf changed. Generate the web fonts upstream before updating.`);
                }
                files.set(name, await readFile(path.join(destination, name)));
                modes.set(name, (await lstat(path.join(destination, name))).mode & 0o777);
                retained.push(name);
                return;
            }
            throw error;
        }
        if (stat.isSymbolicLink()) throw new Error(`Unexpected symlink in abc2svg distribution: ${name}`);
        if (stat.isFile()) {
            files.set(name, await readFile(path.join(source, name)));
            modes.set(name, stat.mode & 0o777);
            return;
        }
        if (!stat.isDirectory()) throw new Error(`Unexpected abc2svg distribution entry: ${name}`);
        for (const entry of await readdir(path.join(source, name), { withFileTypes: true })) {
            await collect(`${name}/${entry.name}`);
        }
    }
    for (const name of [...names].sort()) await collect(name);
    const previous = await previousManifest(manifestFile);
    await validate(files);
    for (const [name, content] of files) {
        const target = path.join(destination, name);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content);
        await chmod(target, modes.get(name));
    }
    for (const name of new Set([...previous.files, ...buildFiles])) {
        if (!files.has(name)) await rm(path.join(destination, name), { force: true });
    }
    const manifest = { revision, files: [...files.keys()].sort(), retainedWebFonts: retained.sort() };
    await mkdir(path.dirname(manifestFile), { recursive: true });
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
}

function validateRuntime(files) {
    for (const [name, content] of files) {
        if (name.endsWith('.js')) new vm.Script(content.toString(), { filename: name });
    }
    const core = files.get('abc2svg-1.js');
    if (!core) throw new Error('abc2svg distribution is missing its core.');
    const context = vm.createContext({ console });
    vm.runInContext(core.toString(), context);
    if (typeof context.abc2svg?.Abc !== 'function') throw new Error('Generated abc2svg core has no renderer.');
    for (const [name, module] of Object.entries(context.abc2svg.modules)) {
        if (name !== 'loadjs' && module && typeof module === 'object') {
            const filename = `${module.fn ?? name}-1.js`;
            if (!files.has(filename)) throw new Error(`abc2svg module is missing from the distribution: ${filename}`);
        }
    }
    let rendered = false;
    new context.abc2svg.Abc({
        img_out(svg) { rendered ||= svg.includes('<svg'); },
        errmsg(message) { throw new Error(message); }
    }).tosvg('update-smoke', 'X:1\nM:2/4\nL:1/4\nK:C\nC D | E F |]\n');
    if (!rendered) throw new Error('Generated abc2svg core produced no SVG.');
}

async function main() {
    const source = path.resolve(root, '../abc2svg');
    command(path.resolve(root, '../update_abc2svg.sh'), [], root);
    const generated = ['jsc', 'jscu', 'edit', 'cp', 'cpm'].flatMap(rule =>
        command('ninja', ['-t', 'targets', 'rule', rule], source, true).trim().split(/\r?\n/).filter(Boolean));
    generated.forEach(relativeFile);
    command('ninja', ['-v', ...generated], source, false, { ...process.env, NOMIN: '1' });
    const info = command('fossil', ['info'], source, true);
    const revision = info.match(/^checkout:\s+([a-f0-9]+)\s/m)?.[1];
    if (!revision) throw new Error('Cannot identify the abc2svg Fossil checkout.');
    if (command('fossil', ['changes'], source, true).trim()) {
        throw new Error('The abc2svg checkout has local changes. Do not bundle unreported local patches.');
    }
    const manifest = await synchronizeDistribution(source, path.join(root, 'lib'),
        path.join(root, 'vendor/abc2svg-manifest.json'), generated, revision, validateRuntime);
    console.log(`Synchronized ${manifest.files.length} abc2svg files from ${revision}.`);
    if (manifest.retainedWebFonts.length) {
        console.log(`Retained existing web fonts for the unchanged abc2svg.ttf: ${manifest.retainedWebFonts.join(', ')}.`);
    }
    console.log('Extension-specific assets were preserved. Compatibility is checked by the following npm test step.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
