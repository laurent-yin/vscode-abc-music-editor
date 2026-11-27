import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareAbcContent } from '../out/webview/renderer.js';

const execute = promisify(execFile);
const abctoolsCli = fileURLToPath(new URL('../bin/cli.mjs', import.meta.resolve('abctools')));

test('previews restore their saved source without an active editor and remain live', async t => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const directory = await mkdtemp(path.join(os.tmpdir(), 'abc-preview-restore-'));
    let workspaceRoot = directory;
    let selectedPreferences;
    const commands = new Map();
    const errors = [];
    let serializer;
    let changeDocument;
    let saveDocument;
    let openedDocument;
    let createdPanels = 0;
    const disposable = { dispose() {} };
    const uri = value => ({ scheme: new URL(value).protocol.slice(0, -1), fsPath: fileURLToPath(value), toString: () => value });
    const vscode = {
        Uri: {
            file: filename => uri(pathToFileURL(filename).href),
            parse: uri,
            joinPath: (base, ...parts) => uri(pathToFileURL(path.join(base.fsPath, ...parts)).href)
        },
        ViewColumn: { Beside: -2 },
        EndOfLine: { CRLF: 2 },
        commands: { registerCommand(name, callback) { commands.set(name, callback); return disposable; } },
        workspace: {
            getWorkspaceFolder: () => ({ uri: vscode.Uri.file(workspaceRoot) }),
            onDidChangeTextDocument(callback) { changeDocument = callback; return disposable; },
            onDidSaveTextDocument(callback) { saveDocument = callback; return disposable; },
            async openTextDocument(resource) {
                if (resource.toString() !== openedDocument.uri.toString()) throw new Error('Source file not found');
                return openedDocument;
            }
        },
        window: {
            registerWebviewPanelSerializer(type, value) {
                assert.equal(type, 'musicSheet');
                serializer = value;
                return disposable;
            },
            createWebviewPanel() { createdPanels++; return makePanel(); },
            showErrorMessage(message) { errors.push(message); }
        },
        languages: {
            createDiagnosticCollection: () => ({ set() {}, ...disposable }),
            registerCompletionItemProvider: () => disposable
        }
    };
    function makePanel() {
        let receive;
        let onDispose;
        let resolveRender;
        const rendered = new Promise(resolve => { resolveRender = resolve; });
        return {
            webview: {
                asWebviewUri: resource => resource,
                onDidReceiveMessage(callback) { receive = callback; return disposable; },
                postMessage(message) { resolveRender(message); return Promise.resolve(true); }
            },
            rendered,
            send(message) { receive(message); },
            onDidDispose(callback) { onDispose = callback; return disposable; },
            dispose() { this.disposed = true; onDispose?.(); },
            reveal() { this.revealed = true; }
        };
    }
    const require = createRequire(import.meta.url);
    const originalLoad = Module._load;
    let extension;
    try {
        Module._load = function (id, ...args) {
            return id === 'vscode' ? vscode : originalLoad.call(this, id, ...args);
        };
        extension = require('../out/extension/extension.js');
    } finally { Module._load = originalLoad; }
    try {
        const folder = path.join(directory, 'tunes');
        await mkdir(folder);
        const filename = path.join(folder, 'restored.raw.abc');
        let content = 'X:1\nT:Restored\nM:2/4\nL:1/4\nK:C\nC D|]\n';
        await writeFile(filename, content);
        openedDocument = {
            uri: vscode.Uri.file(filename), fileName: filename, languageId: 'abc',
            eol: 1, getText: () => content
        };
        extension.activate({
            extensionPath: root, extensionUri: vscode.Uri.file(root),
            globalStorageUri: vscode.Uri.file(path.join(directory, 'storage')),
            workspaceState: { get() { return selectedPreferences; } }, subscriptions: []
        });
        const restored = makePanel();
        await serializer.deserializeWebviewPanel(restored, { documentId: openedDocument.uri.toString() });
        assert.equal(createdPanels, 0, 'restore must reuse the panel and editor group supplied by VS Code');
        assert.equal(restored.title, 'ABC Preview: restored.raw.abc');
        assert.equal(restored.webview.options.enableScripts, true);
        assert.deepEqual(restored.webview.options.localResourceRoots.map(resource => resource.fsPath), [
            path.join(root, 'out', 'lib'), path.join(root, 'out', 'webview')
        ]);
        assert.match(restored.webview.html, /<html/);
        restored.send({ command: 'ready' });
        const message = await restored.rendered;
        assert.equal(message.command, 'render');
        assert.equal(message.documentId, openedDocument.uri.toString());
        assert.match(message.content, /T:Restored/);
        let updated;
        restored.webview.postMessage = async message => { updated = message; return true; };
        content = content.replace('T:Restored', 'T:Edited after restore');
        await changeDocument({ document: openedDocument });
        assert.match(updated.content, /T:Edited after restore/);
        assert.ok(updated.revision > message.revision);
        await t.test('templates inherit, override and refresh when library configuration is saved', async () => {
            const define = rhythm => `%%template rhythm\n%%MIDI gchordon\n%%MIDI gchord ${rhythm}\n%%endtemplate\n`;
            const parentConfig = path.join(directory, '.base.abcconfig');
            const childConfig = path.join(folder, '.tunes.abcconfig');
            const configDocument = fileName => ({ fileName, uri: vscode.Uri.file(fileName) });
            await writeFile(parentConfig, define('fzccfzcz'));
            content = 'X:1\nT:Templates\nM:2/4\nL:1/8\nK:C\n"C"C {{rhythm}} DEF |]\n';
            await changeDocument({ document: openedDocument });
            assert.match(updated.content, /"C"C \[I:MIDI gchordon\] \[I:MIDI gchord fzccfzcz\] DEF/);
            assert.doesNotMatch(updated.content, /%%(?:end)?template|\{\{rhythm\}\}/);

            await writeFile(childConfig, define('fzzz'));
            await saveDocument(configDocument(childConfig));
            assert.match(updated.content, /\[I:MIDI gchord fzzz\]/);
            assert.doesNotMatch(updated.content, /fzccfzcz/);

            await writeFile(parentConfig, define('fcfc'));
            await rm(childConfig);
            await saveDocument(configDocument(parentConfig));
            assert.match(updated.content, /\[I:MIDI gchord fcfc\]/);

            content = content.replace('K:C', `${define('fzcz')}K:C`);
            await changeDocument({ document: openedDocument });
            assert.match(updated.content, /\[I:MIDI gchord fzcz\]/);
            assert.doesNotMatch(updated.content, /fcfc|%%(?:end)?template/);

            const renderedRevision = updated.revision;
            await saveDocument(configDocument(path.join(directory, 'unrelated', '.other.abcconfig')));
            await saveDocument(configDocument(path.join(path.dirname(directory), '.outside.abcconfig')));
            await saveDocument(openedDocument);
            assert.equal(updated.revision, renderedRevision);
        });
        await t.test('invalid template calls report an error instead of sending unexpanded ABC', async () => {
            const originalError = console.error;
            console.error = () => {};
            try {
                content = content.replace('{{rhythm}}', '{{missing}}');
                await changeDocument({ document: openedDocument });
                assert.equal(updated.command, 'preferenceError');
                assert.match(updated.message, /restored\.raw\.abc:\d+: Unknown template "missing"/);
                assert.match(errors.pop(), /ABC preview:.*Unknown template "missing"/);
            } finally { console.error = originalError; }
            content = content.replace('{{missing}}', '{{rhythm}}');
            await changeDocument({ document: openedDocument });
            assert.equal(updated.command, 'render');
        });
        vscode.window.activeTextEditor = { document: openedDocument };
        commands.get('vscode-abc-music-editor.showMusicsheet')();
        assert.equal(createdPanels, 0, 'the preview command reuses the restored panel');
        assert.equal(restored.revealed, true);
        restored.dispose();
        assert.deepEqual(errors, []);

        await t.test('preview compilation matches the installed abctools CLI byte for byte', async t => {
            const server = spawn(process.execPath, ['test/preview-server.mjs'], {
                cwd: root, stdio: ['ignore', 'pipe', 'pipe']
            });
            t.after(async () => {
                if (server.exitCode !== null || server.signalCode !== null) return;
                const exited = once(server, 'exit');
                server.kill('SIGTERM');
                await exited;
            });
            const harnessUrl = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Preview harness did not start.')), 10000);
                server.once('error', error => { clearTimeout(timer); reject(error); });
                server.once('exit', code => { clearTimeout(timer); reject(new Error(`Preview harness exited: ${code}`)); });
                server.stdout.on('data', data => {
                    const match = String(data).match(/http:\/\/127\.0\.0\.1:\d+/);
                    if (match) { clearTimeout(timer); resolve(match[0]); }
                });
                server.stderr.on('data', data => process.stderr.write(data));
            });
            const tune = 'X:1\nT:Compilation parity\nM:2/4\nL:1/16\nQ:1/4=120\n%%MIDI gchordon\nK:C\n"C"CDEF GzAB | c8 |]\n';
            const define = (name, body) => `%%template ${name}\n${body}\n%%endtemplate\n`;
            const rhythm = define('ritmo.polca', '%%MIDI gchord fzccfzcz\n%%MIDI program 73');
            const unused = define('unused', '%%MIDI program 25\n%%MIDI gchord fzzz');
            const fixtures = [
                { name: 'ordinary ABC', source: tune },
                { name: 'ordinary directives and comments', source: '%%pagewidth 20cm\n% Source comment\n%%MIDI program 24\n' + tune },
                { name: 'unused local definitions', source: rhythm + unused + tune, raw: true },
                { name: 'local inline calls', source: rhythm + unused + tune.replace('c8', '{{ritmo.polca}} c8'), raw: true },
                { name: 'local standalone calls', source: rhythm + tune.replace('K:C', '{{ritmo.polca}}\nK:C'), raw: true },
                { name: 'definitions inside the tune header', source: tune.replace('K:C', rhythm + unused + 'K:C').replace('c8', '{{ritmo.polca}} c8'), raw: true },
                {
                    name: 'sorted configs and parent child file overrides',
                    configs: {
                        '.a.abcconfig': '%%pagewidth 18cm\n' + rhythm,
                        '.z.abcconfig': '%%pagewidth 19cm\n' + define('ritmo.polca', '%%MIDI gchord fcfc'),
                        'tunes/.child.abcconfig': '%%pagewidth 20cm\n' + define('ritmo.polca', '%%MIDI gchord fzzz') + unused
                    },
                    source: '%%pagewidth 21cm\n' + tune.replace('K:C', define('ritmo.polca', '%%MIDI gchord fzcz') + 'K:C')
                        .replace('c8', '{{ritmo.polca}} c8')
                },
                {
                    name: 'inherited calls and unused configuration definitions',
                    configs: { '.base.abcconfig': rhythm + unused },
                    source: tune.replace('c8', '{{ritmo.polca}} c8')
                },
                {
                    name: 'literal calls annotations metadata and blocks',
                    source: rhythm + tune.replace('T:Compilation parity', 'T:Literal {{unknown}}')
                        .replace('K:C', '%%begintext\n{{literal}}\n%%endtext\nK:C')
                        .replace('"C"CDEF', '"^{{annotation}}" "C"CDEF')
                        + '% {{comment}}\nw: {{lyrics}}\n',
                    raw: true
                },
                { name: 'Unicode names and CRLF', source: define('entrée finale', '%%MIDI program 73') + tune.replace('c8', '{{ entrée finale }} c8'), eol: '\r\n', raw: true },
                { name: 'no final newline', source: rhythm + tune.replace('c8', '{{ritmo.polca}} c8').trimEnd(), raw: true },
                { name: 'tunebook definitions do not leak to sibling files', source: rhythm + tune + '\n' + tune.replace('X:1', 'X:2').replace('c8', '{{ritmo.polca}} c8'), raw: true },
                { name: 'unsaved editor changes', source: rhythm + tune.replace('c8', '{{ritmo.polca}} c8'), saved: tune, raw: true },
                {
                    name: 'personal choices remain outside shared compilation',
                    source: tune,
                    preferences: {
                        version: 1,
                        defaults: { notation: { instrumentKey: 'Bb' } },
                        files: { 'tunes/parity.raw.abc': { tempo: 96, transposition: { semitones: 2 } } }
                    }
                },
                { name: 'unknown calls fail closed', source: tune.replace('c8', '{{missing}} c8'), error: /Unknown template "missing"/ },
                { name: 'unclosed definitions fail closed', source: '%%template unclosed\n%%MIDI program 73\n' + tune, error: /missing %%endtemplate/ },
                { name: 'duplicate definitions fail closed', source: rhythm + rhythm + tune, error: /defined twice/ },
                {
                    name: 'invalid inherited definitions fail closed',
                    configs: { '.base.abcconfig': '%%template unclosed\n%%MIDI program 73' },
                    source: tune,
                    error: /missing %%endtemplate/
                }
            ];
            for (const [index, fixture] of fixtures.entries()) await t.test(fixture.name, async () => {
                workspaceRoot = path.join(directory, `parity-${index}`);
                const folder = path.join(workspaceRoot, 'tunes');
                const output = path.join(directory, `export-${index}`);
                await mkdir(folder, { recursive: true });
                selectedPreferences = fixture.preferences ? path.join(workspaceRoot, 'preferences.json') : undefined;
                if (fixture.preferences) await writeFile(selectedPreferences, JSON.stringify(fixture.preferences));
                const eol = fixture.eol ?? '\n';
                for (const [relative, text] of Object.entries(fixture.configs ?? {})) {
                    await writeFile(path.join(workspaceRoot, relative), text.replaceAll('\n', eol));
                }
                const filename = path.join(folder, 'parity.raw.abc');
                const sibling = path.join(folder, 'sibling.raw.abc');
                content = fixture.source.replaceAll('\n', eol);
                await writeFile(filename, (fixture.saved ?? fixture.source).replaceAll('\n', eol));
                await writeFile(sibling, tune.replaceAll('\n', eol));
                openedDocument = {
                    uri: vscode.Uri.file(filename), fileName: filename, languageId: 'abc',
                    eol: eol === '\r\n' ? 2 : 1, getText: () => content
                };
                const preview = makePanel();
                try {
                    await serializer.deserializeWebviewPanel(preview, { documentId: openedDocument.uri.toString() });
                    let message;
                    const originalError = console.error;
                    try {
                        if (fixture.error) console.error = () => {};
                        preview.send({ command: 'ready' });
                        message = await preview.rendered;
                    } finally { console.error = originalError; }
                    // Export the same editor buffer, including changes not yet saved to disk.
                    await writeFile(filename, content);
                    if (fixture.error) {
                        assert.equal(message.command, 'preferenceError');
                        assert.match(message.message, fixture.error);
                        assert.equal(errors.pop(), `ABC preview: ${message.message}`);
                        await assert.rejects(execute(process.execPath, [abctoolsCli, 'export', workspaceRoot, output], { timeout: 10000 }), error => {
                            assert.ok(error.stderr.includes(message.message), error.stderr);
                            return true;
                        });
                        await assert.rejects(readFile(path.join(output, 'tunes/parity.abc')), { code: 'ENOENT' });
                        if (!fixture.configs) {
                            const response = await fetch(`${harnessUrl}/fixture`, {
                                method: 'POST', headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ content })
                            });
                            assert.equal(response.status, 500);
                            assert.match(await response.text(), fixture.error);
                        }
                        return;
                    }
                    assert.equal(message.command, 'render');
                    await execute(process.execPath, [abctoolsCli, 'export', workspaceRoot, output], { timeout: 10000 });
                    const exported = await readFile(path.join(output, 'tunes/parity.abc'), 'utf8');
                    assert.match(exported, /^% Generated by abctools on [^\r\n]+\r?\n/);
                    const compiled = exported.slice(exported.indexOf('\n') + 1);
                    assert.deepEqual(Buffer.from(message.content), Buffer.from(compiled));
                    assert.equal(prepareAbcContent(message.content), compiled, 'the renderer must not recompile or alter CLI-equivalent text');
                    if (fixture.raw) assert.equal(prepareAbcContent(content), compiled, 'direct raw renderer input must use the same compilation');
                    if (!fixture.configs) {
                        const response = await fetch(`${harnessUrl}/fixture`, {
                            method: 'POST', headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ content })
                        });
                        assert.equal(response.status, 200);
                        assert.equal((await response.json()).content, compiled, 'the browser harness must match the CLI as well');
                    }
                    if (fixture.preferences) {
                        assert.equal(message.preferences.tempo, 96);
                        assert.equal(message.preferences.transposition.semitones, 2);
                        assert.match(message.content, /Q:1\/4=120/);
                    }
                    const siblingOutput = await readFile(path.join(output, 'tunes/sibling.abc'), 'utf8');
                    assert.doesNotMatch(siblingOutput, /MIDI program (?:25|73)|%%template|fzccfzcz|fzzz|fzcz/);
                    assert.deepEqual(errors, []);
                } finally { preview.dispose(); }
            });
        });

        const originalError = console.error;
        console.error = () => {};
        try {
            for (const state of [undefined, {}, { documentId: 'file:///missing.abc' }]) {
                const invalid = makePanel();
                await serializer.deserializeWebviewPanel(invalid, state);
                assert.equal(invalid.disposed, true);
            }
        } finally { console.error = originalError; }
        assert.equal(errors.length, 3);
        assert.match(errors[0], /source file was not saved/);
        assert.match(errors[2], /Source file not found/);
    } finally { await rm(directory, { recursive: true, force: true }); }
});
