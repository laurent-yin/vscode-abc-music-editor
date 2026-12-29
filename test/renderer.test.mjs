import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { resolvePreferences, resolveVoiceFilter } from 'abctools/preferences';
import { sourceModel, createPlan, originalPlan, inventories, maskAudio, playbackVoices, shiftInterval, compactKeyLabel, renderModel } from '../out/webview/renderer.js';
import { installVoiceMixer, VoiceMixer } from '../out/webview/playback.js';

const context = vm.createContext({ console });
for (const filename of ['abc2svg-1.js', 'snd-1.js', 'fit2box-1.js', 'MIDI-1.js']) {
    vm.runInContext(fs.readFileSync(new URL(`../out/lib/${filename}`, import.meta.url), 'utf8'), context);
}
globalThis.abc2svg = context.abc2svg;
installVoiceMixer(context.abc2svg);
const fixture = 'X:1\nT:Fixture\nM:2/4\nL:1/4\nV:lead name="Melodia"\nV:low name="Baixaria"\nK:C\n[V:lead] "C/G" C D | E F |]\n[V:low] C, D, | E, F, |]\n';
function planFor(choices = {}, source = fixture, defaults = {}) {
    const effective = resolvePreferences({ version: 1, defaults, files: { 'fixture.abc': choices } }, 'fixture.abc');
    const original = sourceModel(source);
    const selections = inventories(original).map(tune => ({
        display: resolveVoiceFilter(effective.display, tune.voices),
        playback: resolveVoiceFilter(effective.playback, tune.voices)
    }));
    return createPlan(source, effective, original, selections, choices);
}
function render(plan, setup = () => {}) {
    let svg = '';
    const models = [];
    const model = new context.abc2svg.Abc({
        img_out(text) { svg += text; },
        errmsg(message) { throw new Error(message); },
        get_abcmodel(first, voices, _names, info) {
            const index = plan.audio.tunes.findIndex(tune => tune[2].X === info.X);
            plan.prepareDisplay(model, voices, index);
            models[index] = voices;
        },
        anno_stop(type) {
            if (type === 'note') model.out_svg('<g data-music="true"></g>');
        }
    });
    setup(model);
    renderModel(model, 'fixture', plan.content);
    const labels = [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)]
        .map(match => match[1].replace(/<[^>]+>/g, ''));
    return { svg, labels, models, musicSystems: (svg.match(/<svg\b[\s\S]*?<\/svg>/g) ?? []).filter(block => /class="slW"|href="#stdef/.test(block)).length };
}
function notes(voice) {
    const result = [];
    for (let symbol = voice.sym; symbol; symbol = symbol.next) if (symbol.notes) result.push(...symbol.notes);
    return result;
}
const templateTune = 'X:1\nT:Unused template reproduction\nM:2/4\nL:1/16\nQ:1/4=120\n%%MIDI gchordon\nK:C\n"C"CDEF GzAB | c8 |]\n';
const template = (name, body) => `%%template ${name}\n${body}\n%%endtemplate\n`;
test('quoted percent signs preserve music and comments', () => {
    const music = 'X:1\nT:Percent fixture % ignored title\nM:2/4\nL:1/4\nK:C\n';
    for (const symbol of ['%', '^%', '\\%', '^\\%', '50%', '^a\\"%b']) {
        const source = `${music}"C"C D | "${symbol}"E F | "G"G A |] % "unterminated comment\n`;
        const plan = planFor({}, source);
        const result = render(plan);
        assert.ok(result.svg.includes('%'), symbol);
        const tune = plan.audio.tunes[0];
        assert.equal(notes(tune[1][0]).length, 6, symbol);
        assert.equal(tune[2].T, 'Percent fixture');
        assert.doesNotThrow(() => context.ToAudio().add(tune[0], tune[1], tune[3]), symbol);
    }
    const escaped = planFor({}, `${music}"^a\\\\"C D | E F |] % ignored\n`);
    assert.equal(notes(escaped.audio.tunes[0][1][0]).length, 4);
    assert.throws(() => planFor({}, `${music}"%C D |]\n`), /No end of chord/);
});
function templatePlayback(source) {
    const model = sourceModel(source);
    const programs = [];
    for (const voice of model.tunes[0][1]) {
        for (let symbol = voice.sym; symbol; symbol = symbol.next) {
            if (symbol.subtype === 'midiprog') programs.push([voice.id, symbol.time, symbol.instr]);
        }
    }
    return { events: scheduled(planFor({}, source)), programs };
}
test('unused rhythm and MIDI program templates do not change playback or engraving', () => {
    const normalizeFonts = svg => {
        const ids = new Map();
        return svg.replace(/\bf\d+\b/g, id => {
            if (!ids.has(id)) ids.set(id, `f${ids.size}`);
            return ids.get(id);
        });
    };
    const baseline = templatePlayback(templateTune);
    const baselineSvg = normalizeFonts(render(planFor({}, templateTune)).svg);
    const recoverySvg = normalizeFonts(render(originalPlan(templateTune, sourceModel(templateTune))).svg);
    for (const definition of [
        template('ritmo.polca', '%%MIDI gchord fzccfzcz'),
        template('instrument', '%%MIDI program 73'),
        template('ritmo.polca', '%%MIDI gchord fzccfzcz') + template('instrument', '%%MIDI program 73')
    ]) {
        for (const source of [definition + templateTune, templateTune.replace('K:C', definition + 'K:C')]) {
            assert.deepEqual(templatePlayback(source), baseline);
            assert.equal(normalizeFonts(render(planFor({}, source)).svg), baselineSvg);
            const recovery = originalPlan(source, sourceModel(source));
            assert.equal(normalizeFonts(render(recovery).svg), recoverySvg);
        }
    }
});
test('only invoked templates apply MIDI rhythm and program changes at their call sites', () => {
    const definitions = template('active', '%%MIDI gchord fzzz\n%%MIDI program 73')
        + template('unused', '%%MIDI gchord fzccfzcz\n%%MIDI program 25');
    const withCall = templateTune.replace('c8', '{{active}} c8');
    const explicit = templateTune.replace('c8', '[I:MIDI gchord fzzz] [I:MIDI program 73] c8');
    const actual = templatePlayback(definitions + withCall);
    assert.deepEqual(actual, templatePlayback(explicit));
    assert.notDeepEqual(actual.events, templatePlayback(templateTune).events);
    assert.ok(actual.programs.some(([, time, program]) => time === 768 && program === 73));
    assert.ok(actual.programs.every(([, , program]) => program !== 25));
    const standalone = templateTune.replace('K:C', '{{active}}\nK:C');
    assert.deepEqual(templatePlayback(definitions + standalone),
        templatePlayback(templateTune.replace('K:C', '%%MIDI gchord fzzz\n%%MIDI program 73\nK:C')));
});
test('invalid template input never reaches abc2svg, including direct recovery rendering', () => {
    let rendered = false;
    const model = { tosvg() { rendered = true; } };
    assert.throws(() => renderModel(model, 'invalid', '%%template unused\n%%MIDI program 73\n' + templateTune),
        /missing %%endtemplate/);
    assert.throws(() => renderModel(model, 'unknown', templateTune.replace('c8', '{{missing}} c8')),
        /Unknown template "missing"/);
    assert.equal(rendered, false);
});
test('measure identity spans voices, survives audio preparation and retained redraws, and separates tunes', () => {
    const source = fixture.replace('C D | E F', '{c}C D | E F') + '\n' + fixture.replace('X:1', 'X:2');
    const plan = planFor({}, source);
    const identities = [];
    for (const [index, tune] of plan.audio.tunes.entries()) {
        const voices = tune[1].slice(0, 2).map(voice => {
            const result = [];
            for (let symbol = voice.sym; symbol; symbol = symbol.next) {
                if (symbol.dur) result.push(symbol);
            }
            return result;
        });
        const keys = voices.map(voice => voice.map(symbol => plan.measureFor(symbol)));
        assert.deepEqual(keys[0], keys[1]);
        assert.equal(keys[0][0], `${index}:0:768`);
        assert.equal(keys[0][1], keys[0][0], 'all notes in a measure share a key');
        assert.notEqual(keys[0][2], keys[0][0]);
        for (const voice of voices) for (const symbol of voice) identities.push([symbol, plan.measureFor(symbol)]);
        context.ToAudio().add(tune[0], tune[1], tune[3]);
    }
    const choices = resolvePreferences({ version: 1 }, 'fixture.abc');
    const redraw = createPlan(source, choices, sourceModel(source), plan.selections, {}, plan.audio);
    for (const [symbol, key] of identities) assert.equal(redraw.measureFor(symbol), key);
    const recovery = originalPlan(fixture, sourceModel(fixture));
    assert.equal(recovery.measureFor(recovery.audio.tunes[0][1][0].sym), '0:0:768');
});
test('original recovery preserves unsupported layouts, authored pitches, chords and all playback voices', () => {
    const source = '%%MIDI gchordon\n' + fixture.replace('K:C', '%%score (lead low)\nK:C');
    const choices = { display: { selectedVoiceIds: ['lead'], chords: false }, playback: { selectedVoiceIds: [], chords: false }, transposition: { semitones: 2 } };
    const before = JSON.stringify(choices);
    assert.throws(() => planFor(choices, source), /layout operators/);
    let svg = '';
    const model = new context.abc2svg.Abc({
        img_out(text) { svg += text; },
        errmsg(message) { throw new Error(message); }
    });
    model.tosvg('original', source);
    model.tunes = Array.from(model.tunes);
    const plan = originalPlan(source, model);
    assert.equal(plan.fallback, true);
    assert.equal(plan.content, source);
    assert.match(svg, />C\/G</);
    assert.deepEqual(plan.selections[0].playback.ids, ['lead', 'low']);
    const tune = plan.audio.tunes[0];
    context.ToAudio().add(tune[0], tune[1], tune[3]);
    const pitches = voice => {
        const result = [];
        for (let symbol = voice.sym; symbol; symbol = symbol.next) {
            if (symbol.type === context.abc2svg.C.NOTE) result.push(...symbol.notes.map(note => note.midi));
        }
        return result;
    };
    assert.deepEqual(pitches(tune[1][0]), [60, 62, 64, 65]);
    assert.deepEqual(pitches(tune[1][1]), [48, 50, 52, 53]);
    assert.ok(tune[1].find(voice => voice.id === '_chord'));
    assert.equal(JSON.stringify(choices), before);
});
test('original recovery bypasses harmony projection failures during engraving', () => {
    const source = fixture.replace('[V:low] C,', '[V:low] "Dm" C,');
    assert.throws(() => render(planFor({}, source)), /Different authored harmonies/);
    let svg = '';
    const model = new context.abc2svg.Abc({ img_out(text) { svg += text; }, errmsg(message) { throw new Error(message); } });
    model.tosvg('original', source);
    model.tunes = Array.from(model.tunes);
    const plan = originalPlan(source, model);
    assert.match(svg, />C\/G</);
    assert.match(svg, />Dm</);
    assert.equal(plan.symbolFor(model.tunes[0][0]), model.tunes[0][0]);
});
test('editing recovery restores fitting after deleting and restoring a note', () => {
    const source = '%%fit2box * *\n%%pagescale 1\n%%gchordfont Helvetica-BoldItalic 10\nX:1\nT:Editing recovery\nM:2/4\nL:1/16\nP:ABC\nV:lead\nV:low\nK:C\nP:A\n[V:lead] "C" C4D4 |]\n[V:low] "C" x8 |]\nP:B\n[V:lead] "F" E7F |]\n[V:low] "F" x8 |]\nP:C\n[V:lead] "G7" G4A4 |]\n[V:low] "G7" x8 |]\n';
    const invalid = source.replace('E7F', 'E7');
    const geometry = svg => ({
        boxes: [...svg.matchAll(/viewBox="([^"]+)"/g)].map(match => match[1]),
        scales: [...svg.matchAll(/transform="scale\(([^)]+)\)"/g)].map(match => match[1])
    });
    for (const id of ['lead', 'low']) {
        const choices = { display: { selectedVoiceIds: [id] } };
        const baseline = render(planFor(choices, source));
        assert.ok(geometry(baseline.svg).scales.length);
        for (let attempt = 0; attempt < 2; attempt++) {
            assert.throws(() => render(planFor(choices, invalid)), /Cannot place a hidden staff's chord/);
            assert.equal(context.abc2svg.fit2box.on, 0, 'failed fitting must not disable later renders');
            assert.ok(!context.abc2svg.fit2box.otosvg, 'no aborted instance may remain saved globally');
            const recovery = render(originalPlan(invalid, sourceModel(invalid)));
            assert.ok(geometry(recovery.svg).scales.length, 'the original-sheet fallback must still fit');
            const restored = planFor(choices, source);
            const result = render(restored);
            assert.deepEqual(restored.selections[0].display.ids, [id]);
            assert.deepEqual(geometry(result.svg), geometry(baseline.svg));
            assert.match(result.svg, /font:700 italic 10\.0px sans-serif/);
        }
    }
});
test('source discovery precedes authored score selectors; names and all voices survive', () => {
    const source = fixture.replace('K:C', '%%score lead\nK:C');
    const plan = planFor({ display: { voiceIdFilter: ['low'] }, playback: { voiceIdFilter: ['lead'] } }, source);
    assert.deepEqual(inventories(plan.audio)[0].voices.map(voice => voice.id), ['lead', 'low']);
    assert.equal(plan.inventories[0].voices[0].name, 'Melodia');
    const rendered = render(plan);
    assert.ok(rendered.svg.includes('<svg'));
    assert.ok(rendered.models[0].find(voice => voice.id === 'low').sym);
});
test('authored score selection is the display and playback default without discarding hidden voices', () => {
    const source = 'X:1\nT:Authored overlay defaults\nM:2/4\nL:1/4\n%%score lead\nV:lead\nV:low clef=bass\nK:C\n[V:lead] C D |]\n[V:low] C, D, & E, F, & G, A, |]\n';
    const plan = planFor({}, source);
    assert.deepEqual(plan.selections[0].display.ids, ['lead']);
    assert.deepEqual(plan.selections[0].playback.ids, ['lead']);
    assert.deepEqual(plan.inventories[0].voices.map(voice => voice.id), ['lead', 'low']);
    const rendered = render(plan);
    assert.equal(rendered.musicSystems, 1);
    assert.equal(rendered.models[0].find(voice => voice.id === 'low').sym, undefined);
    const native = new context.abc2svg.Abc({ errmsg(message) { throw new Error(message); } });
    renderModel(native, 'native', source);
    native.tunes = Array.from(native.tunes);
    const expected = scheduled(originalPlan(source, native), false);
    assert.deepEqual(expected.map(event => [event.id, event.midi]), [['lead', 60], ['lead', 62]]);
    for (const live of [false, true]) {
        assert.deepEqual(scheduled(planFor({}, source), false, live), expected,
            'MIDI and live WebAudio playback follow the native authored selection');
    }
    const overridden = planFor({ display: { selectedVoiceIds: ['lead', 'low'] }, playback: { selectedVoiceIds: ['low'] } }, source);
    assert.deepEqual(overridden.selections[0].display.ids, ['lead', 'low']);
    assert.deepEqual(overridden.selections[0].playback.ids, ['low']);
    assert.ok(render(overridden).models[0].find(voice => voice.id === 'low').sym);
    const empty = planFor({ display: { selectedVoiceIds: [], chords: false }, playback: { selectedVoiceIds: [], chords: false } }, source);
    assert.deepEqual(empty.selections[0].display.ids, []);
    assert.deepEqual(empty.selections[0].playback.ids, []);
});
test('global filters cannot reveal omitted voices, but explicit file selections can override them', () => {
    const source = fixture.replace('K:C', '%%score lead\nK:C');
    const defaults = { display: { hideVoicesMatching: 'bass' }, playback: { hideVoicesMatching: '' } };
    const fresh = planFor({}, source, defaults);
    assert.deepEqual(fresh.selections[0].display.ids, ['lead']);
    assert.deepEqual(fresh.selections[0].playback.ids, ['lead']);
    const chordOnlyOverride = planFor({ display: { chords: false } }, source, defaults);
    assert.deepEqual(chordOnlyOverride.selections[0].display.ids, ['lead']);
    const explicit = planFor({
        display: { selectedVoiceIds: ['lead', 'low'] }, playback: { selectedVoiceIds: ['low'] }
    }, source, { display: { hideVoicesMatching: 'low' }, playback: { hideVoicesMatching: 'low' } });
    assert.deepEqual(explicit.selections[0].display.ids, ['lead', 'low']);
    assert.deepEqual(explicit.selections[0].playback.ids, ['low']);
    assert.ok(render(explicit).models[0].find(voice => voice.id === 'low').sym);
    assert.deepEqual(scheduled(explicit, false, true).map(event => [event.id, event.midi]),
        [['low', 48], ['low', 50], ['low', 52], ['low', 53]]);
});
test('blank filters inherit authored layouts per tune; nonempty personal defaults constrain them', () => {
    const source = '%%score lead\n' + fixture + '\n' + fixture.replace('X:1', 'X:2').replace('K:C', 'I:staves low\nK:C');
    const blank = planFor({ display: { hideVoicesMatching: ' ; ' }, playback: { chords: false } }, source);
    assert.deepEqual(blank.selections.map(selection => selection.display.ids), [['lead'], ['low']]);
    assert.deepEqual(blank.selections.map(selection => selection.playback.ids), [['lead'], ['low']]);
    const constrained = planFor({}, source, { display: { hideVoicesMatching: '*low*' } });
    assert.deepEqual(constrained.selections.map(selection => selection.display.ids), [['lead'], []]);
    assert.deepEqual(constrained.selections.map(selection => selection.playback.ids), [['lead'], ['low']]);
});
test('all 16 two-voice display/play combinations preserve canonical music and mask notes only', () => {
    const filters = [[], ['lead'], ['low'], ['lead', 'low']];
    for (const display of filters) for (const playback of filters) {
        const plan = planFor({ display: { voiceIdFilter: display }, playback: { voiceIdFilter: playback } });
        render(plan);
        const tune = plan.audio.tunes[0];
        context.ToAudio().add(tune[0], tune[1], tune[3]);
        const before = Array.from(tune[1]).filter(voice => !voice.id.startsWith('_')).map(voice => notes(voice).map(note => note.midi));
        maskAudio(plan.audio.tunes, plan.selections, false);
        assert.deepEqual(before, [[60, 62, 64, 65], [48, 50, 52, 53]]);
        for (const voice of tune[1].filter(voice => !voice.id.startsWith('_'))) {
            assert.equal(notes(voice).every(note => Boolean(note.noplay)), playback.length > 0 && !playback.includes(voice.id));
        }
    }
});
test('mixed Bb/C notation preserves audio, keys and per-context slash chords', () => {
    const plan = planFor({ notation: { instrumentKey: 'C', voices: { lead: { instrumentKey: 'Bb' } } } });
    const rendered = render(plan);
    const voices = rendered.models[0];
    assert.equal(voices.find(voice => voice.id === 'lead').key.k_sf, 2);
    assert.equal(voices.find(voice => voice.id === 'low').key.k_sf, 0);
    assert.ok(rendered.labels.includes('D/A'));
    assert.ok(rendered.labels.includes('C/G'));
    const tune = plan.audio.tunes[0];
    context.ToAudio().add(tune[0], tune[1], tune[3]);
    assert.deepEqual(notes(tune[1][0]).map(note => note.midi), [60, 62, 64, 65]);
});
test('positive/negative song shifts affect every voice independently of written views', () => {
    for (const shift of [-2, 0, 2, 10]) {
        const plan = planFor({ notation: { instrumentKey: 'Bb' }, transposition: { semitones: shift } });
        render(plan);
        const tune = plan.audio.tunes[0];
        context.ToAudio().add(tune[0], tune[1], tune[3]);
        assert.deepEqual(notes(tune[1][0]).map(note => note.midi), [60, 62, 64, 65].map(note => note + shift));
        assert.deepEqual(notes(tune[1][1]).map(note => note.midi), [48, 50, 52, 53].map(note => note + shift));
    }
    assert.equal(shiftInterval(-2), 'c_B');
    assert.equal(shiftInterval(10), 'c_b');
});
test('single-voice view inherits hidden harmony; combined equal views deduplicate', () => {
    const solo = render(planFor({ display: { voiceIdFilter: ['low'] } }));
    assert.ok(solo.labels.includes('C/G'));
    const combined = render(planFor());
    assert.equal(combined.labels.filter(label => label === 'C/G').length, 1);
    const conflicting = planFor({}, fixture.replace('[V:low] C,', '[V:low] "Dm" C,'));
    assert.throws(() => render(conflicting), /Different authored harmonies/);
});
test('hidden melody chords do not consume the visible lower staff chord label', () => {
    const source = fixture.replace('V:lead name=', 'V:lead pos=\"gch hidden\" name=')
        .replace('[V:low] C,', '[V:low] \"C/G\" \"^Rhythm annotation\" C,');
    const both = render(planFor({}, source));
    assert.equal(both.labels.filter(label => label === 'C/G').length, 1);
    assert.equal(both.models[0].find(voice => voice.id === 'low').sym.a_gch.find(chord => chord.type === 'g').pos, context.abc2svg.C.SL_ABOVE);
    for (const id of ['lead', 'low']) {
        const plan = planFor({ display: { selectedVoiceIds: [id] } }, source);
        assert.ok(render(plan).labels.includes('C/G'));
        let authored = plan.audio.tunes[0][1].find(voice => voice.id === 'lead').sym;
        while (authored && !authored.a_gch?.some(chord => chord.type === 'g')) authored = authored.next;
        assert.equal(authored.a_gch.find(chord => chord.type === 'g').pos, context.abc2svg.C.SL_HIDDEN);
    }
    const mixed = render(planFor({ notation: { instrumentKey: 'C', voices: { lead: { instrumentKey: 'Bb' } } } }, source));
    assert.ok(mixed.labels.includes('D/A'));
    assert.ok(mixed.labels.includes('C/G'));
    assert.match(mixed.svg, /Rhythm annotation/);
    const hidden = render(planFor({ display: { chords: false } }, source));
    assert.ok(!hidden.labels.includes('C/G'));
    assert.match(hidden.svg, /Rhythm annotation/);
});
test('chord placement preserves visible below-staff preferences', () => {
    const source = fixture.replace('V:lead name=', 'V:lead pos=\"gch hidden\" name=')
        .replace('V:low name=', 'V:low pos=\"gch below\" name=');
    const rendered = render(planFor({}, source));
    assert.ok(rendered.labels.includes('C/G'));
    assert.equal(rendered.models[0].find(voice => voice.id === 'low').sym.a_gch.find(chord => chord.type === 'g').pos, context.abc2svg.C.SL_BELOW);
});
test('projected custom chord fonts have matching SVG styles, including fit2box and hidden source voices', () => {
    const source = '%%gchordfont Helvetica-BoldItalic 10\n%%staffscale 1.2\n%%musicspace 0\n'
        + fixture.replace('C D | E F', 'C D | [I:gchordfont Times-Roman 8] "F" E F');
    for (const fitting of ['', '%%fit2box * *\n']) {
        const plan = planFor({ display: { selectedVoiceIds: ['low'] } }, fitting + source);
        const originalFonts = plan.audio.tunes[0][1].flatMap(voice => {
            const result = [];
            for (let symbol = voice.sym; symbol; symbol = symbol.next) {
                for (const chord of symbol.a_gch ?? []) if (chord.type === 'g') {
                    result.push([chord.font, chord.font.fid, chord.font.size, chord.font.name]);
                }
            }
            return result;
        });
        for (let pass = 0; pass < 2; pass++) {
            const rendered = render(plan);
            for (const [label, size, style] of [['C/G', 10, /700 italic/], ['F', 8, /serif/]]) {
                const match = rendered.svg.match(new RegExp(`<text class="([^"]+)"[^>]*>${label}</text>`));
                assert.ok(match, `${label} is visible on the selected staff`);
                const rule = rendered.svg.match(new RegExp(`\\.${match[1]}\\{([^}]+)\\}`));
                assert.ok(rule, `${label} must reference a font defined in the displayed SVG`);
                assert.match(rule[1], new RegExp(`${size}\\.0px`));
                assert.match(rule[1], style);
            }
            for (const [font, fid, size, name] of originalFonts) {
                assert.equal(font.fid, fid, 'display must not replace the canonical font ID');
                assert.equal(font.size, size);
                assert.equal(font.name, name);
            }
        }
    }
});
test('default score chords share grid typography without changing canonical harmony or audio', () => {
    const source = fixture.replace('C/G', 'Bm7b5/F#');
    const plan = planFor({ display: { selectedVoiceIds: ['low'] } }, '%%fit2box\n' + source);
    const sourceChord = plan.audio.tunes[0][1].flatMap(voice => {
        const chords = [];
        for (let symbol = voice.sym; symbol; symbol = symbol.next) chords.push(...symbol.a_gch ?? []);
        return chords;
    }).find(chord => chord.type === 'g');
    const before = scheduled(plan);
    const rendered = render(plan);
    assert.equal(plan.needsChordFont, true);
    assert.match(rendered.svg, /font:700 normal 12\.0px ABCGridChord/);
    assert.ok(rendered.labels.includes('Bm7(♭5)/F♯'));
    assert.match(rendered.svg, /class="score-chord-suffix" font-size="9" dy="-3\.750">m7\(<tspan[^>]+>♭<\/tspan>5\)/);
    assert.match(rendered.svg, /class="score-chord-bass" font-size="9\.75"/);
    assert.deepEqual(scheduled(plan), before, 'display formatting does not alter playback');
    assert.equal(sourceChord.text, 'Bm7b5/F#');
    const explicit = planFor({}, '%%gchordfont Helvetica 12\n' + source);
    assert.equal(explicit.needsChordFont, false);
    const custom = render(explicit);
    assert.doesNotMatch(custom.svg, /score-chord-/);
    assert.ok(custom.labels.includes('Bm7♭5/F♯'));
    const literal = render(planFor({}, fixture.replace('C/G', 'N.C.')));
    assert.ok(literal.labels.includes('N.C.'), 'unrecognized labels stay literal');
    assert.doesNotMatch(literal.svg, /score-chord-/);
    const mixed = render(planFor({}, source.replace('E F', '[I:gchordfont Helvetica-BoldItalic 10] "Dm7" E F')));
    assert.ok(mixed.labels.includes('Bm7(♭5)/F♯'));
    assert.match(mixed.svg, /<text class="[^"]+"[^>]*>Dm7<\/text>/,
        'inline custom fonts disable the default typography only from that point onward');
});
test('default chords use local clearance above and below instead of expanding a whole staff to one baseline', () => {
    for (const fitting of ['', '%%fit2box * *\n']) for (const position of ['above', 'below']) {
        const source = `${fitting}X:1\nT:Local chord clearance\nM:2/4\nL:1/4\nV:lead pos="gch ${position}"\nK:C\n"C"g'' "F"C,, |]\n`;
        const positions = [];
        const plan = planFor({}, source);
        const result = render(plan, model => {
            const draw = model.draw_gchord;
            model.draw_gchord = function(index, symbol, x, y) {
                positions.push({ pitch: symbol.notes[0].pit, y });
                draw.call(this, index, symbol, x, y);
            };
        });
        const [high, low] = positions.slice(-2);
        assert.ok(high.pitch > low.pitch);
        assert.ok(high.y > low.y + 12, `${position} ${fitting}: an unrelated high/low note must not move every chord: ${JSON.stringify(positions)}`);
        assert.equal(result.musicSystems, 1, 'fitting preserves the source system');
        assert.deepEqual(scheduled(plan), scheduled(planFor({ display: { chords: false } }, source)),
            'compact chord placement does not change note or accompaniment timing');
    }
});
test('display chord checkbox hides chord labels without changing canonical harmony or audio', () => {
    const plan = planFor({ display: { selectedVoiceIds: ['low'], chords: false } }, '%%MIDI gchordon\n' + fixture);
    const rendered = render(plan);
    assert.ok(!rendered.labels.includes('C/G'));
    const tune = plan.audio.tunes[0];
    context.ToAudio().add(tune[0], tune[1], tune[3]);
    assert.ok(tune[1].find(voice => voice.id === '_chord'));
    maskAudio(plan.audio.tunes, plan.selections, true);
    assert.ok(notes(tune[1].find(voice => voice.id === '_chord')).every(note => !note.noplay));
});
test('explicit empty playback selection mutes all authored voices independently of chords', () => {
    const plan = planFor({ playback: { selectedVoiceIds: [], chords: false } }, '%%MIDI gchordon\n' + fixture);
    const tune = plan.audio.tunes[0];
    context.ToAudio().add(tune[0], tune[1], tune[3]);
    maskAudio(plan.audio.tunes, plan.selections, false);
    for (const voice of tune[1]) assert.ok(notes(voice).every(note => Boolean(note.noplay)));
});
test('implicit single voice and multi-tune inventories work', () => {
    const source = 'X:1\nT:One\nM:2/4\nL:1/4\nK:C\nC D|]\n\nX:2\nT:Two\nM:2/4\nL:1/4\nK:Am\nA B|]\n';
    const plan = planFor({}, source);
    assert.equal(plan.inventories.length, 2);
    assert.equal(plan.inventories[0].voices.length, 1);
    assert.equal(plan.inventories[1].key, 'A minor');
    assert.equal(render(plan).models.length, 2);
    const repeatedHeaders = planFor({}, source.replace('X:2\nT:Two', 'X:1\nT:One'));
    assert.equal(render(repeatedHeaders).models.length, 2);
    assert.deepEqual(repeatedHeaders.audio.tunes.map(tune => tune[2].X), ['1', '2']);
});
test('first initial sounding key follows song shift, not notation or later key changes', () => {
    const source = 'X:1\nT:First\nM:2/4\nL:1/4\nK:Gm\nG A |\nK:D\nD E |]\n\nX:2\nT:Second\nM:2/4\nL:1/4\nK:C\nC D |]\n';
    for (const [shift, expected] of [[-2, 'Fm'], [0, 'Gm'], [2, 'Am']]) {
        const plan = planFor({ notation: { instrumentKey: 'Bb' }, transposition: { semitones: shift } }, source);
        assert.equal(compactKeyLabel(plan.inventories[0].key), expected);
        assert.notEqual(plan.inventories[0].key, plan.inventories[1].key);
    }
    assert.equal(compactKeyLabel(planFor({ transposition: { semitones: -2 } }, fixture).inventories[0].key), 'Bb');
    assert.equal(compactKeyLabel('D dorian'), 'D dorian');
    assert.equal(compactKeyLabel(planFor({}, source.replace('K:Gm', 'K:none')).inventories[0].key), 'No key');
});
test('tempo inventory uses each tune initial Q beat, named tempo or the 120 BPM default', () => {
    for (const [q, expected] of [['', 120], ['Q:1/4=90\n', 90], ['Q:3/8=60\n', 60], ['Q:"Allegro"\n', 130], ['Q:"Play gently"\n', 120]]) {
        const source = fixture.replace('K:C', `${q}K:C`);
        const plan = planFor({}, source);
        assert.equal(plan.inventories[0].tempo, expected);
        const tune = plan.audio.tunes[0];
        context.ToAudio().add(tune[0], tune[1], tune[3]);
        assert.equal(inventories(plan.audio)[0].tempo, expected, 'audio preparation must not change the displayed original tempo');
    }
    const source = fixture.replace('K:C', 'Q:1/4=90\nK:C') + '\n' + fixture.replace('X:1', 'X:2').replace('K:C', 'Q:1/8=72\nK:C');
    assert.deepEqual(planFor({}, source).inventories.map(tune => tune.tempo), [90, 72]);
    assert.equal(planFor({}, fixture.replace('K:C', 'Q:1/4=90\nK:C').replace('C D | E F', 'C D | [Q:1/4=240] E F')).inventories[0].tempo, 90);
});
test('fit2box keeps inventory unique and maps display symbols to canonical audio', () => {
    const plan = planFor({}, `%%fit2box * *\n%%pagescale 1\n${fixture}`);
    const rendered = render(plan);
    assert.equal(plan.inventories[0].voices.length, 2);
    assert.ok(rendered.svg.includes('<svg'));
    const voice = rendered.models[0].find(item => item.id === 'lead');
    const note = [...function* () { for (let s = voice.sym; s; s = s.next) if (s.notes) yield s; }()][0];
    assert.equal(plan.symbolFor(note, 0).time, note.time);
});
test('grace-note mapping preserves distinct same-time occurrences after fitting and voice filtering', () => {
    const source = fixture.replace('C D | E F', '{GAB}C D | E F');
    const plan = planFor({ display: { voiceIdFilter: ['lead'] }, playback: { voiceIdFilter: ['low'] } }, `%%fit2box * *\n%%pagescale 1\n${source}`);
    const rendered = render(plan);
    const voice = rendered.models[0].find(item => item.id === 'lead');
    const mapped = [];
    for (let symbol = voice.sym; symbol; symbol = symbol.next) {
        for (let grace = symbol.extra; grace; grace = grace.next) {
            const canonical = plan.symbolFor(grace, 0);
            assert.ok(canonical, 'every rendered grace has a canonical audio symbol');
            assert.equal(canonical.notes[0].pit, grace.notes[0].pit);
            mapped.push(canonical);
        }
    }
    assert.equal(mapped.length, 3);
    assert.equal(new Set(mapped).size, 3);
    assert.equal(new Set(mapped.map(symbol => symbol.istart)).size, 3);
});
test('redraws reuse generated audio and stable symbol mappings, including grace timing and count-in beats', () => {
    const source = '%%MIDI gchordon\n%%playbeats 1\n%%fit2box * *\n%%pagescale 1\n'
        + fixture.replace('C D | E F', '{GAB}C D | "F" E F');
    const initial = planFor({}, source);
    const originalTimes = new Map();
    for (const voice of initial.audio.tunes[0][1]) for (let symbol = voice.sym; symbol; symbol = symbol.next) originalTimes.set(symbol, symbol.time);
    const tune = initial.audio.tunes[0];
    context.ToAudio().add(tune[0], tune[1], tune[3]);
    const shifted = [...originalTimes].filter(([symbol, time]) => symbol.time !== time);
    assert.ok(shifted.length, 'the engine mutates engraving-time positions during audio generation');
    for (const selected of [[], ['lead'], ['low'], ['lead', 'low']]) {
        const choices = {
            display: { selectedVoiceIds: selected }, playback: { selectedVoiceIds: selected }
        };
        const effective = resolvePreferences({ version: 1, files: { 'fixture.abc': choices } }, 'fixture.abc');
        const original = sourceModel(source);
        const selections = inventories(original).map(tune => ({
            display: resolveVoiceFilter(effective.display, tune.voices),
            playback: resolveVoiceFilter(effective.playback, tune.voices)
        }));
        const updated = createPlan(source, effective, original, selections, choices, initial.audio);
        assert.equal(updated.audio, initial.audio);
        assert.deepEqual(updated.inventories[0].voices.map(voice => voice.id), ['lead', 'low']);
        const rendered = render(updated);
        for (const voice of rendered.models[0]) {
            for (let symbol = voice.sym; symbol; symbol = symbol.next) {
                if (symbol.type !== context.abc2svg.C.NOTE) continue;
                const canonical = updated.symbolFor(symbol, 0);
                assert.ok(canonical, `${voice.id} at ${symbol.time} must map to existing audio`);
                assert.equal(originalTimes.get(canonical), symbol.time);
            }
        }
        const enabled = playbackVoices(updated.audio.tunes, selections, false);
        for (const [voice, active] of enabled) {
            assert.equal(active, voice.id === '_beats' || selected.includes(voice.id));
            assert.ok(notes(voice).every(note => !note.noplay), 'live filtering must not mutate authored note flags');
        }
    }
});
test('live song transposition retains canonical audio but refreshes keys, harmony and notation from the original pitch basis', () => {
    const source = '%%MIDI gchordon\n%%playbeats 1\n%%fit2box * *\n%%pagescale 1\n'
        + fixture.replace('C D | E F', '{GAB}C D | "F" E F');
    const describe = voices => Array.from(voices, voice => {
        const symbols = [];
        for (let symbol = voice.sym; symbol; symbol = symbol.next) {
            symbols.push([symbol.time, symbol.notes?.map(note => note.pit),
                symbol.a_gch?.filter(chord => chord.type === 'g').map(chord => chord.text)]);
        }
        return { id: voice.id, key: voice.key.k_sf, symbols };
    });
    for (const base of [0, 2, -3]) {
        const initial = planFor({ transposition: { semitones: base } }, source);
        const tune = initial.audio.tunes[0];
        context.ToAudio().add(tune[0], tune[1], tune[3]);
        const audioNotes = tune[1].flatMap(notes).map(note => note.midi);
        for (const shift of [2, -2, 0, 24, -24, base]) {
            const choices = { transposition: { semitones: shift }, display: { selectedVoiceIds: ['lead'] },
                notation: { instrumentKey: 'Bb' } };
            const effective = resolvePreferences({ version: 1, files: { 'fixture.abc': choices } }, 'fixture.abc');
            const fresh = planFor(choices, source);
            const updated = createPlan(source, effective, sourceModel(source), fresh.selections, choices, initial.audio);
            assert.equal(updated.audio, initial.audio);
            assert.equal(updated.playbackTransposition, shift - base);
            assert.equal(updated.inventories[0].key, fresh.inventories[0].key);
            const rendered = render(updated);
            assert.deepEqual(describe(rendered.models[0]), describe(render(fresh).models[0]));
            for (const voice of rendered.models[0]) for (let symbol = voice.sym; symbol; symbol = symbol.next) {
                if (symbol.type === context.abc2svg.C.NOTE) {
                    assert.equal(updated.symbolFor(symbol, 0)?.p_v.id, voice.id);
                }
                for (let grace = symbol.extra; grace; grace = grace.next) {
                    assert.ok(updated.symbolFor(grace, 0), 'grace notes still map to the running audio');
                }
            }
            assert.deepEqual(tune[1].flatMap(notes).map(note => note.midi), audioNotes, 'canonical pitches are never rewritten');
        }
    }
});
test('reject unsupported source transforms and complex layout explicitly', () => {
    assert.throws(() => planFor({ notation: { instrumentKey: 'Bb' } }, fixture.replace('V:lead name=', 'V:lead transpose=-2 name=')), /source pitch basis/);
    for (const layout of ['(lead low)', 'lead | low', '{ [lead low] }']) {
        assert.throws(() => planFor({}, fixture.replace('K:C', `%%score ${layout}\nK:C`)), /not yet supported/);
    }
    assert.throws(() => planFor({}, fixture.replace('K:C', '%%score {lead low]\nK:C')), /Invalid staff grouping/);
    assert.throws(() => planFor({}, fixture.replace('K:C', '%%score lead low\n%%score low\nK:C')), /Changing staff layouts/);
    assert.throws(() => planFor({}, fixture.replace('K:C', 'K:C\n%%score lead low')), /after the initial K:/);
});
test('overlay branches follow parent voice playback and map back to canonical symbols', () => {
    const source = 'X:1\nT:Overlay fixture\nM:2/4\nL:1/4\n%%score {lead low}\nV:lead\nV:low clef=bass\nK:C\n[V:lead] C D | E F |]\n[V:low] C, D, & E, F, & G, A, | G, A, & C E & G B |]\n';
    const baselinePlan = planFor({}, source);
    assert.throws(() => sourceModel('X:1\nT:Invalid overlay\nM:2/4\nL:1/4\nK:C\nC D & E & F G |]\n'), /Wrong duration in voice overlay/);
    assert.deepEqual(baselinePlan.inventories[0].voices.map(voice => voice.id), ['lead', 'low']);
    const baseline = scheduled(baselinePlan);
    assert.ok(baseline.some(event => event.id === 'lowo'));
    assert.ok(baseline.some(event => event.id === 'lowoo'));
    for (const selected of [[], ['lead'], ['low'], ['lead', 'low']]) {
        const plan = planFor({ playback: { selectedVoiceIds: selected } }, source);
        const expected = baseline.filter(event => selected.includes(event.id === 'lead' ? 'lead' : 'low'));
        assert.deepEqual(scheduled(plan), expected);
    }
    for (const display of [['lead'], ['low'], ['lead', 'low']]) {
        const plan = planFor({ display: { selectedVoiceIds: display }, notation: { voices: { low: { instrumentKey: 'Bb' } } }, transposition: { semitones: 2 } }, source);
        const rendered = render(plan);
        assert.ok(rendered.svg.includes('<svg'));
        for (const voice of rendered.models[0]) {
            if (!display.includes(voice.id === 'lead' ? 'lead' : 'low')) continue;
            assert.equal(voice.time, plan.audio.tunes[0][1].find(canonical => canonical.id === voice.id).time);
            for (let symbol = voice.sym; symbol; symbol = symbol.next) {
                if (symbol.type !== context.abc2svg.C.NOTE) continue;
                const canonical = plan.symbolFor(symbol, 0);
                assert.ok(canonical, voice.id);
                assert.equal(canonical.p_v.id, voice.id);
                assert.equal(canonical.time, symbol.time);
            }
        }
        if (display.includes('low')) {
            const low = rendered.models[0].find(voice => voice.id === 'low');
            for (let overlay = low.voice_down; overlay; overlay = overlay.voice_down) assert.equal(overlay.tr_sco, low.tr_sco);
        }
        assert.deepEqual(scheduled(plan), baseline.map(event => ({ ...event, midi: event.midi + 2 })));
    }
});
test('hidden two-branch overlays do not append a filler measure to the visible voice', () => {
    const source = 'X:1\nT:Hidden overlay duration\nM:2/4\nL:1/4\nV:lead\nV:low clef=bass\nK:C\n[V:lead] C D |]\n[V:low] C, D, & E, F, |]\n';
    const plan = planFor({ display: { selectedVoiceIds: ['lead'] } }, source);
    const rendered = render(plan);
    const lead = rendered.models[0].find(voice => voice.id === 'lead');
    assert.equal(lead.time, plan.audio.tunes[0][1].find(voice => voice.id === 'lead').time);
    for (let symbol = lead.sym; symbol; symbol = symbol.next) {
        assert.notEqual(symbol.type, context.abc2svg.C.MREST, 'hidden overlays must not create a filler measure');
    }
    assert.equal(rendered.musicSystems, 1);
});
test('chords authored only in an overlay can be projected and muted with its parent', () => {
    const source = '%%MIDI gchordon\nX:1\nT:Overlay harmony fixture\nM:2/4\nL:1/4\nV:lead\nV:low\nK:C\n[V:lead] C D | E F |]\n[V:low] C, D, & \"C/G\" E, F, | G, A, & \"G7\" B, C |]\n';
    const plan = planFor({ display: { selectedVoiceIds: ['lead'] }, playback: { selectedVoiceIds: ['lead'] } }, source);
    assert.ok(render(plan).labels.includes('C/G'));
    const events = scheduled(plan, false);
    assert.ok(events.length);
    assert.ok(events.every(event => event.id === 'lead'));
});
test('static braces and brackets preserve grouping and collapse for a single selected staff', () => {
    for (const [command, open, close] of [['score', '{', '}'], ['score', '[', ']'], ['staves', '{', '}'], ['staves', '[', ']']]) {
        const source = fixture.replace('K:C', `%%${command} ${open} low lead ${close}\nK:C`);
        const both = planFor({}, source);
        assert.ok(both.content.includes(`%%${command} ${open} low lead ${close}\n`));
        assert.ok(render(both).svg.includes('<svg'));
        for (const id of ['lead', 'low']) {
            const plan = planFor({ display: { selectedVoiceIds: [id] }, playback: { selectedVoiceIds: [id] } }, source);
            assert.ok(plan.content.includes(`%%${command} ${id}\n`));
            const rendered = render(plan);
            assert.ok(rendered.svg.includes('<svg'));
            assert.equal(rendered.models[0].find(voice => voice.id === id).key.k_sf, 0);
            assert.deepEqual(inventories(plan.audio)[0].voices.map(voice => voice.id), ['lead', 'low']);
        }
        const mixed = planFor({ notation: { instrumentKey: 'C', voices: { lead: { instrumentKey: 'Bb' } } }, transposition: { semitones: 2 } }, source);
        const rendered = render(mixed);
        assert.ok(rendered.labels.includes('E/B'));
        assert.ok(rendered.labels.includes('D/A'));
        assert.equal(rendered.models[0].find(voice => voice.id === 'lead').key.k_sf, 4);
        assert.equal(rendered.models[0].find(voice => voice.id === 'low').key.k_sf, 2);
    }
});
test('inherited layout and per-tune layouts are projected independently', () => {
    const source = `%%score {lead low}\n${fixture}\n${fixture.replace('X:1', 'X:2').replace('K:C', '%%score [low lead]\nK:C')}`;
    const plan = planFor({ display: { selectedVoiceIds: ['lead', 'low'] } }, source);
    assert.ok(plan.content.includes('%%score { lead low }\n'));
    assert.ok(plan.content.includes('%%score [ low lead ]\n'));
    assert.equal(render(plan).models.length, 2);
});
test('braced melody/rhythm score retains rests, maps and canonical audio under voice filtering', () => {
    const source = '%%MIDI gchordon\n%%fit2box * *\n%%pagescale 1\nX:1\nT:Grouped rhythm fixture\nM:2/4\nL:1/4\n%%score { melody rhythm } % separate staves\nV:melody clef=treble name=\"Melody\" pos=\"gch hidden\"\nV:rhythm clef=bass name=\"Rhythm\" staffnonote=2\n%%map rhythm D, heads=x\nK:Dm\n[V:melody] \"Dm\" D E | \"A7\" F G | \"Dm\" A B | \"Gm\" c d |]\n[V:rhythm] [I:voicemap rhythm] \"Dm\" D, z | [I:voicemap] \"A7\" x2 | \"Dm\" Z | \"Gm\" Z |]\n';
    const baseline = scheduled(planFor({}, source));
    for (const display of [['melody', 'rhythm'], ['melody'], ['rhythm']]) {
        for (const semitones of [0, 2]) {
            const choices = {
                display: { selectedVoiceIds: display },
                notation: { instrumentKey: 'C', voices: { melody: { instrumentKey: 'Bb' } } },
                transposition: { semitones }
            };
            const plan = planFor(choices, source);
            assert.equal(render(plan).musicSystems, 1);
            assert.deepEqual(scheduled(plan), baseline.map(event => ({ ...event, midi: event.midi + semitones })));
        }
    }
});

function scheduled(plan, chords = true, live = false, speed = 1) {
    const tune = plan.audio.tunes[0];
    context.ToAudio().add(tune[0], tune[1], tune[3]);
    const mixer = live ? new VoiceMixer() : undefined;
    if (mixer) mixer.update(playbackVoices(plan.audio.tunes, plan.selections, chords));
    else maskAudio(plan.audio.tunes, plan.selections, chords);
    const events = [];
    const timers = [];
    let ended = false;
    let calls = 0;
    const onnote = () => {};
    const onend = () => { ended = true; };
    context.setTimeout = (fn, _delay, ...args) => {
        if (++calls > 100000) throw new Error('Scheduler exceeded timer budget');
        if (fn === onend) ended = true;
        else if (fn !== onnote) timers.push(() => fn(...args));
        return calls;
    };
    context.clearTimeout = () => {};
    const po = {
        s_cur: tune[0], s_end: null, conf: { speed: 1, new_speed: speed, voiceMixer: mixer }, tgen: 100000,
        ...(live ? {
            ac: { createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }) },
            gain: {}
        } : {}),
        get_time: () => 0, v_c: [], c_i: [], v_vol: [],
        midi_ctrl() {}, midi_prog() {}, onnote, onend,
        note_run(_po, symbol, midi, time, duration, volume) {
            if (live && !_po.gain.gain.value) return;
            events.push({ id: symbol.p_v.id, midi, time, duration, volume });
        }
    };
    context.abc2svg.play_next(po);
    while (timers.length && !ended) timers.shift()();
    assert.equal(ended, true);
    mixer?.clear();
    return events;
}
test('shared MIDI/WebAudio scheduler preserves repeats/ties/tuplets/graces and chord timing under masks', () => {
    const source = '%%MIDI gchordon\nX:1\nT:Navigation\nM:2/4\nL:1/8\nP:AABB\nV:lead\nV:low\nK:C\nP:A\n[V:lead] "C" {G}C2- C2 |]\n[V:low] C,2 E,2 |]\nP:B\n[V:lead] "G7" (3DEF G2 |]\n[V:low] G,2 B,2 |]\n';
    const baseline = scheduled(planFor({}, source));
    assert.ok(baseline.some(event => event.id === '_chord'));
    const shifted = scheduled(planFor({ notation: { instrumentKey: 'Bb' }, transposition: { semitones: 2 } }, source));
    assert.deepEqual(shifted, baseline.map(event => ({ ...event, midi: event.midi + 2 })));
    for (const selected of [[], ['lead'], ['low'], ['lead', 'low']]) {
        for (const chords of [true, false]) {
            const actual = scheduled(planFor({ playback: { voiceIdFilter: selected } }, source), chords);
            const expected = baseline.filter(event => event.id === '_chord' ? chords : !selected.length || selected.includes(event.id));
            assert.deepEqual(actual, expected);
        }
    }
});
test('extension live routing preserves the real scheduler timeline, overlays, grace notes, ties, repeats and chords', () => {
    const source = '%%MIDI gchordon\nX:1\nT:Live navigation\nM:2/4\nL:1/8\nP:AABB\nV:lead\nV:low\nK:C\nP:A\n[V:lead] "C" {G}C2- C2 |]\n[V:low] C,2 E,2 & E,2 G,2 |]\nP:B\n[V:lead] "G7" (3DEF G2 |]\n[V:low] G,2 B,2 |]\n';
    const baseline = scheduled(planFor({}, source));
    for (const selected of [[], ['lead'], ['low'], ['lead', 'low']]) for (const chords of [false, true]) {
        const plan = planFor({ playback: { selectedVoiceIds: selected } }, source);
        const actual = scheduled(plan, chords, true);
        const expected = baseline.filter(event => event.id === '_chord' ? chords : selected.includes(event.id === 'lowo' ? 'low' : event.id));
        assert.deepEqual(actual, expected);
        for (const voice of plan.audio.tunes[0][1]) assert.ok(notes(voice).every(note => !note.noplay));
    }
});
test('live routing preserves authored dynamics on notes and grace notes', () => {
    const source = 'X:1\nT:Dynamics\nM:2/4\nL:1/4\nK:C\n!p! C D | !f! {G}E F |]\n';
    const baseline = scheduled(planFor({}, source));
    assert.ok(baseline.every(event => Number.isFinite(event.volume) && event.volume > 0 && event.volume <= 127));
    assert.ok(new Set(baseline.map(event => event.volume)).size > 1, 'authored dynamics must change velocity');
    assert.deepEqual(scheduled(planFor({}, source), true, true), baseline);
});
test('live speed API scales all authored tempo changes and never changes pitch', () => {
    const source = fixture.replace('K:C', 'Q:1/4=120\nK:C').replace('C D | E F', 'C D | [Q:1/4=90] E F');
    const baseline = scheduled(planFor({}, source), false, true);
    const conf = {};
    context.navigator = { userAgent: 'test' };
    const player = context.AbcPlay(conf);
    assert.equal(typeof player.set_speed, 'function');
    for (const bpm of [1, 60, 120, 240, 100000]) {
        player.set_speed(bpm / 120);
        const events = scheduled(planFor({}, source), false, true, conf.new_speed);
        assert.equal(events.length, baseline.length);
        events.forEach((event, index) => {
            assert.equal(event.midi, baseline[index].midi);
            assert.equal(event.id, baseline[index].id);
            assert.ok(Math.abs(event.duration - baseline[index].duration * 120 / bpm) < 1e-9);
            assert.ok(Math.abs(event.time - (0.3 + (baseline[index].time - 0.3) * 120 / bpm)) < 1e-9);
        });
    }
    player.set_speed(1);
    assert.equal(conf.new_speed, 1, 'blank/original restores the authored timing');
});
test('source IDs may be arbitrary Unicode names, independent of duplicate labels', () => {
    const source = fixture.replaceAll('lead', 'alto.1').replaceAll('low', 'baixo-ç').replace('Baixaria', 'Melodia');
    const plan = planFor({ display: { voiceIdRegexFilter: ['Ç$'] } }, source);
    assert.deepEqual(plan.selections[0].display.ids, ['baixo-ç']);
    assert.ok(render(plan).svg.includes('<svg'));
});
test('song transposition and mixed notation retain keys through fit2box', () => {
    const plan = planFor({ notation: { instrumentKey: 'C', voices: { lead: { instrumentKey: 'Bb' } } }, transposition: { semitones: 2 } }, `%%fit2box * *\n%%pagescale 1\n${fixture}`);
    const rendered = render(plan);
    assert.equal(rendered.models[0].find(voice => voice.id === 'lead').key.k_sf, 4);
    assert.equal(rendered.models[0].find(voice => voice.id === 'low').key.k_sf, 2);
    assert.deepEqual(scheduled(plan).filter(event => event.id === 'lead').map(event => event.midi), [62, 64, 66, 67]);
});
test('Eb notation and its independent octave shift leave concert audio unchanged', () => {
    for (const octaveShift of [0, -1]) {
        const plan = planFor({ notation: { instrumentKey: 'Eb', octaveShift } });
        const rendered = render(plan);
        assert.equal(rendered.models[0].find(voice => voice.id === 'lead').key.k_sf, 3);
        assert.ok(rendered.labels.includes('A/E'));
        assert.deepEqual(scheduled(plan).filter(event => event.id === 'lead').map(event => event.midi), [60, 62, 64, 65]);
    }
});
test('intro plus two 32-bar parts retains exactly nine music systems in each display mode', () => {
    const section = label => {
        const lead = Array(4).fill(Array(8).fill('C2 D2').join(' | ') + ' |').join('\n');
        const low = lead.replaceAll('C2 D2', 'x4');
        return `P:${label}\n[V:lead] ${lead}]\n[V:low] ${low}]\n`;
    };
    const source = '%%fit2box * *\n%%pagescale 1\nX:1\nT:Layout fixture\nM:2/4\nL:1/8\nP:IABA\nV:lead\nV:low staffnonote=2\nK:C\nP:I\n[V:lead] C2 D2 |]\n[V:low] C,2 D,2 |]\n' + section('A') + section('B');
    for (const ids of [[], ['lead'], ['low']]) {
        const rendered = render(planFor({ display: { voiceIdFilter: ids } }, source));
        assert.equal(rendered.musicSystems, 9);
    }
});
