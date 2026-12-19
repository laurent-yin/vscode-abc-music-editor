import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

const server = spawn(process.execPath, ['test/preview-server.mjs'], { stdio: ['ignore', 'pipe', 'pipe'] });
let browser;
try {
    const url = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Preview harness did not start.')), 10000);
        server.once('error', reject);
        server.once('exit', code => reject(new Error(`Preview harness exited: ${code}`)));
        server.stdout.on('data', data => {
            const match = String(data).match(/http:\/\/127\.0\.0\.1:\d+/);
            if (match) { clearTimeout(timer); resolve(match[0]); }
        });
        server.stderr.on('data', data => process.stderr.write(data));
    });
    browser = await chromium.launch({
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
        args: ['--no-sandbox']
    });
    const initialFixture = await (await fetch(`${url}/message`)).json();
    const startupFixture = 'X:1\nT:Chord playback startup\nM:2/4\nL:1/4\n'
        + '%%chordkit instr=24\n%%chord 1 c\nV:lead\nK:C\n"C" C D | "F" E F |]\n';
    const startupResponse = await fetch(`${url}/fixture`, {
        method: 'POST', body: JSON.stringify({ content: startupFixture })
    });
    assert.equal(startupResponse.ok, true, await startupResponse.text());
    const startupPage = await browser.newPage();
    const startupErrors = [];
    startupPage.on('pageerror', error => startupErrors.push(error.message));
    let releaseSound;
    const soundGate = new Promise(resolve => { releaseSound = resolve; });
    try {
        await startupPage.addInitScript(() => {
            window.addEventListener('message', event => {
                if (event.data.command === 'render') window.testStartupRenderReceived = true;
            });
        });
        await startupPage.route('**/snd-1.js', async route => {
            const response = await route.fetch();
            await soundGate;
            await route.fulfill({ response, body: await response.text() + `
                window.testStartupNotes = [];
                let currentNote;
                const startSource = AudioBufferSourceNode.prototype.start;
                AudioBufferSourceNode.prototype.start = function(...args) {
                    if (currentNote) currentNote.started = true;
                    return startSource.apply(this, args);
                };
                const schedule = abc2svg.play_next;
                abc2svg.play_next = function(output) {
                    if (!output.observingStartup) {
                        output.observingStartup = true;
                        const noteRun = output.note_run;
                        output.note_run = function(po, symbol, ...args) {
                            const note = {
                                voice: symbol.p_v.id,
                                instrument: po.c_i[po.v_c[symbol.v]], started: false
                            };
                            window.testStartupNotes.push(note);
                            currentNote = note;
                            try { return noteRun.call(this, po, symbol, ...args); }
                            finally { currentNote = undefined; }
                        };
                    }
                    return schedule.call(this, output);
                };
            ` });
        });
        await startupPage.goto(url, { waitUntil: 'domcontentloaded' });
        await startupPage.waitForFunction(() => window.testStartupRenderReceived);
        const renderedBeforeAudio = await startupPage.locator('#display-voices .voice-row').count();
        releaseSound();
        await startupPage.waitForFunction(() => window.testStartupNotes && document.querySelectorAll('[data-playback-measure]').length);
        await startupPage.getByRole('button', { name: 'Play', exact: true }).click();
        await startupPage.waitForFunction(() => window.testStartupNotes.some(note => note.voice === 'lead' && note.started));
        assert.ok(await startupPage.evaluate(() => window.testStartupNotes.some(note =>
            note.voice === '_chord' && note.instrument === 24 && note.started)),
        'chordkit accompaniment is synthesized on first playback without any MIDI directive, even when snd-1.js loads late');
        assert.equal(renderedBeforeAudio, 0, 'ABC models are not parsed before the audio directive hooks are ready');
        await startupPage.locator('#stop-btn').click();
        await startupPage.unroute('**/snd-1.js');
        await startupPage.route('**/snd-1.js', route => route.abort());
        await startupPage.reload();
        await startupPage.waitForFunction(() => !document.getElementById('preview-status').hidden
            && document.getElementById('preview-status').className === 'error');
        assert.match(await startupPage.locator('#preview-status').textContent(), /Could not load the playback engine.*snd-1\.js/);
        assert.equal(await startupPage.locator('#sheet svg').count(), 0, 'audio initialization failures do not silently render an incomplete playback model');
        assert.deepEqual(startupErrors, [], 'audio loading failures are handled without unhandled promise rejections');
    } finally {
        releaseSound();
        await startupPage.close();
    }
    const restoreResponse = await fetch(`${url}/fixture`, {
        method: 'POST', body: JSON.stringify({ content: initialFixture.content })
    });
    assert.equal(restoreResponse.ok, true, await restoreResponse.text());
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    const errors = [];
    const originalAssetRequests = [];
    const failedAssetRequests = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname.startsWith('/lib/')) originalAssetRequests.push(request.url());
    });
    page.on('response', response => {
        if (new URL(response.url()).pathname.startsWith('/out/lib/') && response.status() >= 400) failedAssetRequests.push(response.url());
    });
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/snd-1.js', async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: await response.text() + `
            const realAbcPlay = AbcPlay;
            AbcPlay = function(options) {
                window.testPlaybackCallbacks = options;
                const player = realAbcPlay(options);
                let play = player.play;
                Object.defineProperty(player, 'play', {
                    get() {
                        return function(first, ...args) {
                            let note = first;
                            while (note && (!note.dur || note.istart === undefined)) note = note.ts_next;
                            window.testPlaybackStart = note?.istart;
                            return play.call(player, first, ...args);
                        };
                    },
                    set(value) { play = value; }
                });
                return player;
            };
        ` });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.testPlaybackCallbacks && document.querySelectorAll('[data-measure-highlight]').length === 2);
    assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem('abcPreviewState'))),
        { documentId: 'fixture.abc' }, 'the webview saves its source for VS Code session restoration');
    const sheetBeforeTemplates = await page.locator('#sheet').textContent();
    await page.evaluate(async () => {
        const current = await (await fetch('/message')).json();
        const response = await fetch('/fixture', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                content: '%%template unused.rhythm\n%%MIDI gchord fzccfzcz\n%%endtemplate\n'
                    + '%%template unused.program\n%%MIDI program 73\n%%endtemplate\n' + current.content
            })
        });
        if (!response.ok) throw new Error(await response.text());
    });
    await page.reload();
    await page.waitForFunction(() => window.testPlaybackCallbacks && document.querySelectorAll('[data-measure-highlight]').length === 2);
    assert.equal(await page.locator('#sheet').textContent(), sheetBeforeTemplates,
        'browser-harness raw inputs remove unused definitions before personal rendering');
    assert.equal(await page.locator('#preview-status').isVisible(), false, 'template preprocessing does not require original-sheet recovery');
    const markers = await page.locator('[data-playback-measure]').evaluateAll(nodes => nodes.map(node => ({
        key: node.dataset.playbackMeasure,
        source: Number(node.getAttribute('class').match(/_(\d+)_/)[1])
    })));
    const first = markers[0];
    const same = markers.find(marker => marker.key === first.key && marker.source !== first.source);
    const next = markers.find(marker => marker.key !== first.key);
    const currentKey = () => page.locator('[data-measure-highlight].measure-playing').getAttribute('data-measure-highlight');
    const event = (source, on = true) => page.evaluate(({ source, on }) => window.testPlaybackCallbacks.onnote(source, on), { source, on });
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await event(first.source);
    assert.equal(await currentKey(), first.key);
    await event(same.source);
    assert.equal(await currentKey(), first.key, 'the background does not move within a measure');
    await event(next.source);
    await event(first.source, false);
    assert.equal(await currentKey(), next.key, 'a previous voice/note ending must not move playback backwards');
    await event(first.source);
    assert.equal(await currentKey(), first.key, 'repeats can move playback back to an earlier measure');
    const geometry = await page.locator('.measure-highlight.measure-playing').evaluate(rect => {
        const svg = rect.ownerSVGElement;
        const box = rect.getBoundingClientRect();
        const notes = [...svg.querySelectorAll('[data-playback-measure]')]
            .filter(note => note.dataset.playbackMeasure === rect.dataset.measureHighlight);
        return {
            behind: svg.firstElementChild === rect.parentElement,
            opacity: getComputedStyle(rect).fillOpacity,
            pointerEvents: getComputedStyle(rect).pointerEvents,
            contains: notes.every(note => {
                const noteBox = note.getBoundingClientRect();
                return noteBox.left >= box.left && noteBox.right <= box.right + 1
                    && noteBox.top >= box.top - 1 && noteBox.bottom <= box.bottom + 1;
            })
        };
    });
    assert.equal(geometry.behind, true, 'background is behind all notation rather than tinting notes');
    assert.equal(geometry.pointerEvents, 'none', 'background does not block selection');
    assert.equal(geometry.contains, true, 'background covers the complete measure across both staves');
    assert.equal(geometry.opacity, '0.14', 'highlight stays subtle');
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    assert.equal(await page.locator('.measure-playing').count(), 0, 'pause clears the background immediately');
    await page.waitForFunction(() => document.getElementById('play-pause-btn').getAttribute('aria-label') === 'Play');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await event(first.source);
    await page.locator('#preferences-toggle').click();
    assert.equal(await page.locator('#highlight-current-measure').isChecked(), true);
    await page.locator('#highlight-current-measure').uncheck();
    await page.waitForFunction(() => !document.getElementById('highlight-current-measure').disabled);
    assert.equal(await page.locator('.measure-playing').count(), 0);
    assert.equal(await page.locator('#play-pause-btn').getAttribute('aria-label'), 'Pause', 'global setting does not stop playback');
    await event(next.source);
    assert.equal(await page.locator('.measure-playing').count(), 0, 'disabled also suppresses future callbacks');
    await page.getByRole('button', { name: 'Save default instrument key', exact: true }).click();
    await page.waitForFunction(() => !document.getElementById('highlight-current-measure').disabled);
    assert.equal(await page.locator('#highlight-current-measure').isChecked(), false, 'other default saves preserve the option');
    await page.keyboard.press('Escape');
    await page.locator('#stop-btn').click();
    await page.reload();
    await page.waitForFunction(() => document.querySelector('[data-measure-highlight]'));
    assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem('abcPreviewState'))),
        { documentId: 'fixture.abc' }, 'restoration state survives a webview reload');
    const saved = await page.evaluate(async () => (await (await fetch('/message')).json()));
    assert.equal(saved.preferences.highlightCurrentMeasure, false, 'option survives disk round trip and reload');
    await page.locator('#preferences-toggle').click();
    assert.equal(await page.locator('#highlight-current-measure').isChecked(), false);
    await page.locator('#highlight-current-measure').check();
    await page.waitForFunction(() => !document.getElementById('highlight-current-measure').disabled);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await event(next.source);
    await page.locator('#display-toggle').click();
    await page.locator('#display-voices input[value=lead]').uncheck();
    await page.waitForFunction(() => document.getElementById('display-toggle').textContent === 'Display: Counterpoint, Chords');
    assert.equal(await currentKey(), next.key, 'live voice redraw restores the current measure');
    await page.keyboard.press('Escape');
    await page.locator('#stop-btn').click();
    assert.equal(await page.locator('.measure-playing').count(), 0);
    await event(first.source);
    assert.equal(await page.locator('.measure-playing').count(), 0, 'late callbacks after stop cannot restore a highlight');
    await page.locator('#display-toggle').click();
    await page.locator('#display-voices input[value=low]').uncheck();
    await page.waitForFunction(() => document.querySelectorAll('.grid-cell').length === 2);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await event(first.source);
    assert.equal(await page.locator('.chord-grid .abcr.measure-playing').count(), 1);
    assert.equal(await page.locator('.grid-cell').first().evaluate(cell => cell.firstElementChild.classList.contains('abcr')), true,
        'grid background is also behind the chord labels');
    await event(next.source);
    await event(first.source, false);
    assert.equal(await page.locator('.grid-cell').nth(1).locator('.measure-playing').count(), 1);
    await page.setViewportSize({ width: 360, height: 600 });
    await page.waitForFunction(() => document.querySelector('.grid-cell:nth-child(2) .measure-playing'));
    assert.equal(await page.locator('.measure-playing').count(), 1, 'responsive grid redraw retains only the current measure');
    await page.evaluate(() => window.testPlaybackCallbacks.onend());
    assert.equal(await page.locator('.measure-playing').count(), 0, 'natural completion clears highlighting');
    await page.evaluate(async () => {
        await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
        const content = '%%fit2box * *\nX:1\nT:Multiple systems without chords\nM:2/4\nL:1/4\nK:C\nC D | E F |\nG A | B c |]\n';
        const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
        window.postMessage(await response.json(), location.origin);
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-measure-highlight]').length === 4);
    const systemGeometry = await page.locator('[data-measure-highlight]').evaluateAll(rects => rects.map(rect => ({
        height: rect.getBoundingClientRect().height,
        svgHeight: rect.ownerSVGElement.getBoundingClientRect().height
    })));
    assert.ok(systemGeometry.every(rect => rect.height > 0 && rect.height <= rect.svgHeight),
        'multi-system, chordless scores get measure-sized rather than page-sized backgrounds');
    await page.emulateMedia({ media: 'print' });
    assert.equal(await page.locator('.measure-backgrounds').first().evaluate(layer => getComputedStyle(layer).display), 'none');
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(async () => {
        await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'file', choices: {
            display: { selectedVoiceIds: ['lead'] }, transposition: { semitones: 2 }
        } }) });
        const content = '%%score (lead low)\nX:1\nT:Recovery\nM:2/4\nL:1/4\nV:lead\nV:low\nK:C\n[V:lead] C D | E F |]\n[V:low] C, D, | E, F, |]\n';
        const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
        window.postMessage(await response.json(), location.origin);
    });
    await page.waitForFunction(() => document.getElementById('display-toggle').textContent === 'Display: Original');
    assert.equal(await page.locator('[data-measure-highlight]').count(), 2, 'recovery mode also retains measure backgrounds');
    const recoverySource = await page.locator('[data-playback-measure]').first().evaluate(rect =>
        Number(rect.getAttribute('class').match(/_(\d+)_/)[1]));
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await event(recoverySource);
    assert.equal(await page.locator('[data-measure-highlight].measure-playing').count(), 1);
    await page.locator('#stop-btn').click();
    const fontFixture = '%%gchordfont Helvetica-BoldItalic 10\n%%musicspace 0\n%%staffscale 1.2\n%%fit2box\n'
        + 'X:1\nT:Custom chord fonts\nM:2/4\nL:1/8\nV:lead name="Melody"\nV:low name="Counterpoint"\nK:C\n'
        + '[V:lead] "C/G"CDEF | [I:gchordfont Times-Roman 8] "Fm7"GABc |\n"C/G"dcBA | "Fm7"GFED |]\n'
        + '[V:low] C,4 | F,4 |\nC,4 | F,4 |]\n';
    await page.evaluate(async content => {
        await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
        const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
        window.postMessage(await response.json(), location.origin);
    }, fontFixture);
    await page.waitForFunction(() => document.getElementById('sheet').textContent.includes('Custom chord fonts'));
    const checkChordFonts = async () => {
        const labels = await page.locator('#sheet svg text').evaluateAll(nodes => nodes
            .filter(node => ['C/G', 'Fm7'].includes(node.textContent))
            .map(node => {
                const style = getComputedStyle(node);
                const box = node.getBoundingClientRect();
                const svg = node.ownerSVGElement.getBoundingClientRect();
                return {
                    text: node.textContent, size: style.fontSize, weight: style.fontWeight,
                    style: style.fontStyle, family: style.fontFamily,
                    contained: box.top >= svg.top - 1 && box.bottom <= svg.bottom + 1
                        && box.left >= svg.left - 1 && box.right <= svg.right + 1
                };
            }));
        assert.equal(labels.length, 4);
        assert.deepEqual(labels.map(label => label.size), ['10px', '8px', '8px', '8px'],
            'authored font sizes, including inline changes, are applied in the browser');
        assert.equal(labels[0].weight, '700');
        assert.equal(labels[0].style, 'italic');
        assert.ok(labels.every(label => label.contained), 'chord labels are not clipped by their system SVG');
    };
    await checkChordFonts();
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.locator('#display-toggle').click();
    await page.locator('#display-voices input[value=lead]').uncheck();
    await page.waitForFunction(() => document.getElementById('display-toggle').textContent === 'Display: Counterpoint, Chords');
    await page.keyboard.press('Escape');
    await checkChordFonts();
    const serifFixture = fontFixture.replace('%%gchordfont Helvetica-BoldItalic 10\n', '')
        .replace('[I:gchordfont Times-Roman 8] ', '').replaceAll('C/G', 'Bbm7b5/F#').replaceAll('Fm7', 'Bb°');
    await page.evaluate(async content => {
        const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
        window.postMessage(await response.json(), location.origin);
    }, serifFixture);
    await page.waitForFunction(() => document.querySelectorAll('.score-chord').length === 4);
    const serif = await page.locator('.score-chord').evaluateAll(nodes => nodes.map(node => {
        const label = node.parentElement;
        const style = getComputedStyle(label);
        const box = label.getBoundingClientRect();
        const svg = node.ownerSVGElement.getBoundingClientRect();
        return {
            text: node.textContent, font: style.fontFamily, size: style.fontSize,
            weight: style.fontWeight, style: style.fontStyle,
            components: [...node.children].map(span => ({
                role: span.classList[0], size: getComputedStyle(span).fontSize, dy: Number(span.getAttribute('dy'))
            })),
            accidentals: [...node.querySelectorAll('.chord-accidental')].map(span => ({
                size: parseFloat(getComputedStyle(span).fontSize),
                parentSize: parseFloat(getComputedStyle(span.parentElement).fontSize),
                dx: Number(span.getAttribute('dx'))
            })),
            flatSpacing: [...node.querySelectorAll('tspan[letter-spacing]')].filter(span => span.textContent === '♭').map(span => {
                const preceding = document.createRange();
                preceding.selectNodeContents(label);
                preceding.setEndBefore(span);
                const index = preceding.toString().length;
                const adjusted = label.getStartPositionOfChar(index + 1).x;
                const spacing = span.getAttribute('letter-spacing');
                span.setAttribute('letter-spacing', '0');
                const unadjusted = label.getStartPositionOfChar(index + 1).x;
                span.setAttribute('letter-spacing', spacing);
                return unadjusted - adjusted;
            }),
            contained: box.top >= svg.top - 1 && box.bottom <= svg.bottom + 1
                && box.left >= svg.left - 1 && box.right <= svg.right + 1
        };
    }));
    assert.deepEqual(serif.map(label => label.text), ['B♭m7(♭5)/F♯', 'B♭°', 'B♭m7(♭5)/F♯', 'B♭°']);
    assert.ok(serif.every(label => label.font === 'ABCGridChord' && label.size === '12px'
        && label.weight === '700' && label.style === 'normal'));
    assert.ok(serif.every(label => label.contained), 'raised extensions and lowered basses remain inside fitted system bounds');
    assert.deepEqual(serif[0].components.map(part => [part.role, part.size]), [
        ['score-chord-root', '12px'], ['score-chord-suffix', '9px'],
        ['score-chord-slash', '9.75px'], ['score-chord-bass', '9.75px']
    ]);
    assert.ok(serif[0].components[1].dy < 0 && serif[0].components[2].dy > 0 && serif[0].components[3].dy > 0);
    assert.ok(serif.every((label, index) => label.accidentals.length === (index % 2 ? 1 : 2) && label.accidentals.every(mark =>
        Math.abs(mark.size / mark.parentSize - .8) < .001 && Math.abs(mark.dx / mark.parentSize + .05) < .001)),
    'score root and bass accidentals are smaller and closer without shrinking the raised chord quality');
    assert.ok(serif.every((label, index) => label.flatSpacing.length === (index % 2 ? 1 : 2)
        && label.flatSpacing.every(reduction => reduction > .4)),
    'the glyph after a flat moves closer in both flat-five extensions and diminished chords');
    for (const [declaration, body, names, ids] of [
        ['', 'C D | E F |]', ['Main voice'], ['1']],
        ['V:solo\n', 'C D | E F |]', ['Main voice'], ['solo']],
        ['V:solo name="Melody"\n', 'C D | E F |]', ['Melody'], ['solo']],
        ['V:solo snm="Lead"\n', 'C D | E F |]', ['Lead'], ['solo']],
        ['V:upper\nV:lower\n', '[V:upper] C D | E F |]\n[V:lower] C, D, | E, F, |]', ['upper', 'lower'], ['upper', 'lower']]
    ]) {
        await page.evaluate(async content => {
            await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
            const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
            window.postMessage(await response.json(), location.origin);
        }, `X:1\nT:Voice labels\nM:2/4\nL:1/4\n${declaration}K:C\n${body}\n`);
        await page.waitForFunction(expected => document.getElementById('display-toggle').textContent === `Display: ${expected}, Chords`,
            names.join(', '));
        for (const operation of ['display', 'playback']) {
            assert.equal(await page.locator(`#${operation}-toggle`).textContent(), `${operation === 'display' ? 'Display' : 'Playback'}: ${names.join(', ')}, Chords`);
            const labels = await page.locator(`#${operation}-voices .voice-row > label:first-child`).allTextContents();
            assert.ok(labels.every((label, index) => label.trim() === `${names[index]}${names[index] !== ids[index] ? ` (${ids[index]})` : ''}`));
            assert.deepEqual(await page.locator(`#${operation}-voices .voice-row input[type=checkbox]`).evaluateAll(inputs =>
                inputs.map(input => input.value)), ids, 'friendly labels do not change voice selection IDs');
        }
    }
    for (const overlays of ['C, D, & E, F,', 'C, D, & E, F, & G, A,']) {
        await page.evaluate(async body => {
            await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'file', choices: {
                display: { selectedVoiceIds: ['lead'] }
            } }) });
            const content = `X:1\nT:Hidden overlays\nM:2/4\nL:1/4\nV:lead\nV:low clef=bass\nK:C\n[V:lead] C D |]\n[V:low] ${body} |]\n`;
            const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
            window.postMessage(await response.json(), location.origin);
        }, overlays);
        await page.waitForFunction(() => document.getElementById('sheet').textContent.includes('Hidden overlays')
            && document.getElementById('preview-status').hidden);
        assert.equal(await page.locator('[data-measure-highlight]').count(), 1, 'hidden overlays do not add a rest measure');
        assert.equal(await page.locator('#display-toggle').textContent(), 'Display: lead, Chords');
    }
    await page.evaluate(async () => {
        await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
        await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'defaults', choices: {
            display: { hideVoicesMatching: 'bass', chords: true },
            playback: { hideVoicesMatching: '', chords: true }
        } }) });
        const content = 'X:1\nT:Authored voice defaults\nM:2/4\nL:1/4\n%%score lead\nV:lead\nV:low clef=bass\nK:C\n[V:lead] C D |]\n[V:low] C, D, & E, F, & G, A, |]\n';
        const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
        window.postMessage(await response.json(), location.origin);
    });
    await page.waitForFunction(() => document.getElementById('sheet').textContent.includes('Authored voice defaults')
        && document.getElementById('preview-status').hidden);
    for (const operation of ['display', 'playback']) {
        assert.equal(await page.locator(`#${operation}-toggle`).textContent(), `${operation === 'display' ? 'Display' : 'Playback'}: lead, Chords`);
        assert.equal(await page.locator(`#${operation}-voices input[value=low]`).isChecked(), false);
    }
    assert.deepEqual(await page.evaluate(async () => (await (await fetch('/message')).json()).fileChoices), {},
        'opening a file does not save the authored defaults as personal overrides');
    await page.locator('#display-toggle').click();
    await page.locator('#display-voices input[value=low]').check();
    await page.waitForFunction(() => document.getElementById('display-toggle').textContent === 'Display: lead, low, Chords');
    await page.keyboard.press('Escape');
    await page.reload();
    await page.waitForFunction(() => document.getElementById('display-toggle').textContent === 'Display: lead, low, Chords'
        && document.getElementById('preview-status').hidden);
    assert.equal(await page.locator('#playback-toggle').textContent(), 'Playback: lead, Chords',
        'saved display choices do not change the authored playback default');
    await page.locator('#playback-toggle').click();
    await page.locator('#playback-voices input[value=low]').check();
    await page.waitForFunction(() => document.getElementById('playback-toggle').textContent === 'Playback: lead, low, Chords');
    await page.keyboard.press('Escape');
    await page.reload();
    await page.waitForFunction(() => document.getElementById('playback-toggle').textContent === 'Playback: lead, low, Chords'
        && document.getElementById('preview-status').hidden);
    await page.evaluate(async () => {
        const response = await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
        window.postMessage(await response.json(), location.origin);
    });
    await page.waitForFunction(() => document.getElementById('display-toggle').textContent === 'Display: lead, Chords'
        && document.getElementById('playback-toggle').textContent === 'Playback: lead, Chords'
        && document.getElementById('preview-status').hidden);
    const tunebook = '%%fit2box * *\nX:1\nT:Same title\nC:Not a title\nM:2/4\nL:1/4\nQ:1/4=90\nK:C\n"C"C D | E F |]\n\n'
        + 'X:2\nT:Same title\nT:Second subtitle\n%%titlefont Helvetica-Bold 22\nM:2/4\nL:1/4\nQ:1/4=140\nK:C\n"G"G A | B c |]\n';
    await page.evaluate(async content => {
        await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
        const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
        window.postMessage(await response.json(), location.origin);
    }, tunebook);
    await page.waitForFunction(() => document.querySelectorAll('[data-playback-tune]').length === 3);
    assert.equal(await page.locator('#sheet text').filter({ hasText: 'Not a title' }).getAttribute('role'), null);
    const firstTitle = page.locator('[data-playback-tune="0"]').first();
    const secondTitle = page.locator('[data-playback-tune="1"]').first();
    const secondStart = await page.locator('.abcr[data-playback-measure^="1:"]').first().evaluate(rect =>
        Number(rect.getAttribute('class').match(/_(\d+)_/)[1]));
    await page.locator('.abcr[data-playback-measure^="0:"]').first().click();
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await secondTitle.click();
    assert.equal(await page.locator('#playback-tune').inputValue(), '1', 'duplicate titles still select their own tune');
    assert.equal(await page.locator('#play-pause-btn').getAttribute('aria-label'), 'Play', 'title selection stops playback without autoplay');
    assert.equal(await page.locator('#original-tempo').textContent(), 'Original: 140 BPM', 'title selection uses the normal tune-change tempo update');
    assert.equal(await page.locator('.selected-area').count(), 0, 'title selection clears a passage from another tune');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    assert.equal(await page.evaluate(() => window.testPlaybackStart), secondStart, 'Play starts the second tune, not the old passage');
    await firstTitle.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#playback-tune').inputValue(), '0');
    await page.locator('[data-playback-tune="1"]').last().focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('#playback-tune').inputValue(), '1', 'subtitles also support keyboard activation');
    assert.equal(await page.locator('#play-pause-btn').getAttribute('aria-label'), 'Play', 'Space on a title does not trigger playback');
    await page.locator('#display-toggle').click();
    await page.locator('#display-voices input[type=checkbox]').first().uncheck();
    await page.waitForFunction(() => document.querySelectorAll('.chord-grid h2[data-playback-tune]').length === 2);
    await page.keyboard.press('Escape');
    await page.locator('.chord-grid h2[data-playback-tune="0"]').click();
    assert.equal(await page.locator('#playback-tune').inputValue(), '0');
    await page.locator('.chord-grid h2[data-playback-tune="1"]').click();
    assert.equal(await page.locator('#playback-tune').inputValue(), '1', 'grid titles select the corresponding tune after a live redraw');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    assert.equal(await page.evaluate(() => window.testPlaybackStart), secondStart);
    await page.locator('#stop-btn').click();
    await page.evaluate(async () => {
        await fetch('/message', { method: 'POST', body: JSON.stringify({ action: 'reset' }) });
        const content = '%%titleformat R-Q- T C1\n%%titlespace 0\n%%fit2box * *\n'
            + 'X:1\nT:Formatted first\nC:Composer only\nM:2/4\nL:1/16\nQ:1/4=40\nR:Choro\nK:D\n"D"z8 | "Em"z8 |]\n\n'
            + 'X:2\nT:Formatted second\nM:2/4\nL:1/16\nQ:1/4=40\nR:Choro\nK:D\na2f dB2A | "D"z8 | "Em"z8 |]\n';
        const response = await fetch('/fixture', { method: 'POST', body: JSON.stringify({ content }) });
        window.postMessage(await response.json(), location.origin);
    });
    await page.waitForFunction(() => document.getElementById('sheet').textContent.includes('Formatted second'));
    assert.equal(await page.locator('[data-playback-tune]').count(), 2, 'custom titleformat titles remain clickable');
    assert.equal(await page.locator('#sheet [role=button]').filter({ hasText: 'Composer only' }).count(), 0);
    const formattedSecond = page.getByRole('button', { name: 'Select tune for playback: Formatted second', exact: true });
    await formattedSecond.hover();
    assert.equal(await formattedSecond.evaluate(title => getComputedStyle(title).cursor), 'pointer');
    await formattedSecond.click();
    assert.equal(await page.locator('#playback-tune').inputValue(), '1');
    const formattedStart = await page.locator('.abcr[data-playback-measure^="1:"]').first().evaluate(rect =>
        Number(rect.getAttribute('class').match(/_(\d+)_/)[1]));
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    assert.equal(await page.evaluate(() => window.testPlaybackStart), formattedStart);
    await page.locator('#stop-btn').click();
    await page.evaluate(() => new Promise((resolve, reject) => window.abc2svg.loadjs('Scc1t2/0.js', resolve, reject)));
    assert.deepEqual(originalAssetRequests, [], 'the webview never loads the unpatched source library');
    assert.deepEqual(failedAssetRequests, [], 'runtime modules, fonts and nested soundfonts are available from out/lib');
    assert.deepEqual(errors, []);
    console.log('Measure backgrounds and score fonts: timing, voices, repeats, pause/stop/end, live redraws, grids, persistent settings and unclipped custom chords passed.');
} finally {
    await browser?.close();
    server.kill('SIGTERM');
    await once(server, 'exit');
}
