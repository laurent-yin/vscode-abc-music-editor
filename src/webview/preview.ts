import { PersonalControls } from './preferences.js';
import { sourceModel, inventories, filterSelections, resolveAuthoredSelections, createPlan, originalPlan, playbackVoices, renderModel, prepareAbcContent } from './renderer.js';
import { canRetainPlayback, installVoiceMixer, VoiceMixer } from './playback.js';
import type { PreviewPlan, MusicVoice, MusicSymbol, MusicFont, Model } from './renderer.js';
import type { RenderMessage } from '../shared/protocol.js';
import { refreshFileVoices } from 'abctools/preferences';
import { fitChordGridPage, loadChordGridFont, mountChordGrid } from './chordGridView.js';
import { highlightMeasure, mountMeasureHighlights } from './measureHighlight.js';

/**
 * This file handles the conversion of ABC notation to SVG graphics in the webview
 * Key steps in the process:
 * 1. Receive ABC content from the VS Code extension
 * 2. Parse the ABC content using abc2svg library
 * 3. Render the SVG graphics and add them to the DOM
 * 4. Handle user interactions like playback and selection
 */

// Define interfaces for the VS Code API and abc2svg
declare function acquireVsCodeApi(): {
    postMessage: (message: any) => void;
    getState: () => unknown;
    setState: (state: { documentId: string }) => void;
};

// Define interfaces for abc2svg
interface ABC2SVG {
    /**
     * Loads JavaScript modules needed by abc2svg during rendering
     * @param fn Filename of the module to load
     * @param relay Callback function on successful load
     * @param onerror Callback function on error
     */
    loadjs: (fn: string, relay?: (event?: any) => void, onerror?: (event?: any) => void) => void;

    abc_end: () => void; // Function to handle page formatting
    
    /** Constructor for the main ABC parsing/rendering instance */
    Abc: new (user: User) => AbcInstance;
    
    /** Module handling system for loading optional abc2svg modules */
    modules: {
        load: (content: string, callback: () => void, errorCallback: (error: any) => void) => boolean;
    };
    
    /** Constants used by abc2svg */
    C: any;
    play_next: Parameters<typeof installVoiceMixer>[0]['play_next'];
}

interface AbcInstance extends Pick<Model, 'get_font' | 'set_font' | 'strwh' | 'gch_build' | 'draw_gchord' | 'get_staff_tb' | 'y_get'> {
    get_font(name: string): MusicFont & { class?: string };
    tunhd(): void;
    info(): Record<string, string>;
    gch_tr1(text: string, interval: number): string;
    use_font(font: MusicFont): void;
    /**
     * Converts ABC notation to SVG
     * @param id Identifier for the tune
     * @param content ABC notation to convert
     * Output: Calls user.img_out() for each SVG section generated
     */
    tosvg: (id: string, content: string) => void;
    
    /**
     * Outputs raw SVG content
     * @param s SVG string to output
     * Output: Calls user.img_out() with the SVG string
     */
    out_svg: (s: string) => void;
    
    /**
     * Outputs SVG coordinates
     * @param x X coordinate
     * @param y String to insert between x and sy
     * @param sy Y coordinate
     * Output: Formats coordinates for SVG elements
     */
    out_sxsy: (x: number, y: string, sy: number) => void;
    
    /**
     * Adjusts height in the SVG coordinate system
     * @param h Height value to adjust
     * @returns Adjusted height value
     */
    sh: (h: number) => number;
    
    /** Gets the current formatting parameters */
    cfmt: any;
    
    /** Array of tunes in the ABC content */
    tunes: Array<any>;
}

interface User {
    get_abcmodel?: (first: MusicSymbol, voices: MusicVoice[], names: unknown, info: Record<string, string>) => void;
    /**
     * Callback to handle image output
     * @param s SVG string to append to the output
     * Output: Collects SVG content that will be added to the DOM
     */
    img_out: (s: string) => void;
    
    /** Image size attribute for SVG tags */
    imagesize: string;
    
    /**
     * Error message handler
     * @param msg Error message
     * @param line Line number where error occurred
     * @param col Column number where error occurred
     * Output: Sends error messages back to VS Code
     */
    errmsg: (msg: string, line?: number, col?: number) => void;
    
    /**
     * Annotation callback for creating interactive elements
     * Creates clickable rectangles around musical elements
     * Output: Generates SVG rectangles that can be used for selection
     */
    anno_stop?: (type: string, start: number, stop: number, x: number, y: number, w: number, h: number, s: any) => void;
    
    /** Controls if page formatting should be applied */
    page_format?: boolean;
}

interface PlayOptions {
    onend: (repv?: number) => void;
    onnote: (note: number, on: boolean) => void;
    voiceMixer: VoiceMixer;
}

interface AbcPlay {
    play: (si: any, ei: any, repv?: number) => void;
    stop: () => void;
    add: (start: any, voice: any, options?: any) => void;
    set_sfu: (url?: string) => string | void;
    set_speed: (speed: number) => void;
}

interface PlayState {
    abcplay?: AbcPlay;
    playing?: boolean;
    stop?: number;
    si?: any;
    ei?: any;
    loop?: boolean;
    repv?: number;
    click?: any;
    noteToResumeTo?: number;
    stopRequested?: boolean;
    pauseRequested?: boolean;
}

// Interface for SVGElement className
interface SVGElementWithClassName extends SVGElement {
    className: {
        baseVal: string;
    };
}

// Declare global variables needed by abc2svg
declare const abc2svg: ABC2SVG;
declare function AbcPlay(options: PlayOptions): AbcPlay;
declare const LZString: any;

// Initialize variables
const vscode = acquireVsCodeApi();
const personalControls = new PersonalControls(
    message => vscode.postMessage(message),
    (tempo, original) => play.abcplay?.set_speed((tempo ?? original) / original)
);
let renderGeneration = 0;
let currentMessage: RenderMessage | undefined;
let previewPlan: PreviewPlan | undefined;
let playbackModel: Model | undefined;
let displayTuneIndex = 0;
let playerGeneration = 0;
let voiceMixer: VoiceMixer | undefined;
let disposeGrids: (() => void)[] = [];
let refreshedChordSource: { documentId: string; id: string } | undefined;

function clearGrids(): void {
    for (const dispose of disposeGrids) dispose();
    disposeGrids = [];
    document.body.classList.remove('grid-only-preview');
}

function createPlayer(): AbcPlay {
    const generation = ++playerGeneration;
    voiceMixer?.clear();
    voiceMixer = new VoiceMixer();
    const player = AbcPlay({
        voiceMixer,
        onend(repv) { if (generation === playerGeneration) endplay(repv); },
        onnote(note, on) {
            if (generation === playerGeneration && on && play.playing && !play.pauseRequested && !play.stopRequested) playNoteCallback(note);
        }
    });
    const tuneIndex = Number((document.getElementById('playback-tune') as HTMLSelectElement | null)?.value ?? 0);
    const original = previewPlan?.inventories[tuneIndex]?.tempo;
    if (original) player.set_speed((currentMessage?.preferences.tempo ?? original) / original);
    voiceMixer.update(new Map(), previewPlan?.playbackTransposition ?? 0);
    return player;
}
let abc: AbcInstance;
let currentAbcContent = ''; // Store the current ABC text to detect changes
let abc_images = ''; // Collects all SVG output generated during rendering. It will contain multiple SVG elements, typically one per staff/line of music
let user: User; // IMPORTANT: user needs to be in the global scope for some modules to work properly (e.g. page module)
let isMidiReady = false; // Tracks if the MIDI system is initialized

// Variables needed for playback
const play: PlayState = {};
let tunes: any[];
let syms: any[] = [];   // Music symbol at source index
const selx: [number, number] = [0, 0]; // (start, end) of the selection
const selx_sav: number[] = []; // (saved while playing/printing)

function indexPlaybackSymbols(model: Model): void {
    syms = [];
    for (const tune of model.tunes) for (const voice of tune[1]) {
        for (let symbol = voice.sym; symbol; symbol = symbol.next) {
            if (symbol.istart !== undefined) syms[symbol.istart] = symbol;
            // Selection of a grace note plays its complete timed grace group.
            for (let grace = symbol.extra; grace; grace = grace.next) {
                if (grace.istart !== undefined) syms[grace.istart] = symbol;
            }
        }
    }
}

// Disable the default context menu on right-click
document.addEventListener('contextmenu', (event) => {
    event.preventDefault(); // Prevent the default context menu from appearing
});

/**
 * Dynamic script loader used by abc2svg to load required modules
 * Output: Injects <script> tags into document.head to load additional functionality
 */
abc2svg.loadjs = function(fn: string, relay?: (event?: any) => void, onerror?: (event?: any) => void): void {
    const script = document.createElement('script');
    // Check if the URL is already absolute (external URL)
    if (fn.startsWith('http://') || fn.startsWith('https://')) {
        script.src = fn;
    } else {
        script.src = `${(window as any).baseUri}/out/lib/${fn}`;
    }
    script.type = 'text/javascript';
    script.onload = (event) => {
        console.log('loaded module ' + fn);
        if (relay) { relay(event); }
    }
    script.onerror = (event) => {
        if (onerror) { onerror(event); }
        console.log('error loading module ' + fn);
    }    
    document.head.appendChild(script);
}

let playbackReady: Promise<void> | undefined;
function ensurePlaybackReady(): Promise<void> {
    playbackReady ??= new Promise<void>((resolve, reject) => {
        abc2svg.loadjs("snd-1.js", () => resolve(),
            () => reject(new Error('Could not load the playback engine (snd-1.js).')));
    }).then(() => {
        installVoiceMixer(abc2svg);
        play.abcplay = createPlayer();
        isMidiReady = true;
    });
    return playbackReady;
}

abc2svg.abc_end = function() {}	// accept page formatting

// Process messages received from the extension
window.addEventListener('message', event => {
    if (event.data.command === 'render') {
        vscode.setState({ documentId: event.data.documentId });
        void renderPersonalPreview(event.data);
    }
    else if (event.data.command === 'preferenceError') {
        renderGeneration++;
        personalControls.error(event.data.message);
    }
});

function stopForChange(): void {
    play.loop = false;
    play.stopRequested = true;
    play.pauseRequested = false;
    play.abcplay?.stop();
    voiceMixer?.clear();
    play.playing = false;
    play.noteToResumeTo = 0;
    highlightGridNote();
    play.si = play.ei = null;
    setPlayPauseIcon(true);
}

async function renderPersonalPreview(message: RenderMessage): Promise<void> {
    const generation = ++renderGeneration;
    const div = document.getElementById('sheet')!;
    const status = document.getElementById('preview-status')!;
    status.hidden = true;
    status.replaceChildren();
    try {
        message = { ...message, content: prepareAbcContent(message.content) };
        const retainedAudio = canRetainPlayback(currentMessage, message, previewPlan) ? playbackModel : undefined;
        const redraw = !retainedAudio
            || JSON.stringify(currentMessage?.preferences.display) !== JSON.stringify(message.preferences.display)
            || JSON.stringify(currentMessage?.preferences.notation) !== JSON.stringify(message.preferences.notation)
            || currentMessage?.preferences.transposition.semitones !== message.preferences.transposition.semitones
            || currentMessage?.preferences.chordSourceVoiceId !== message.preferences.chordSourceVoiceId
            || JSON.stringify(currentMessage?.preferences.chordGrid) !== JSON.stringify(message.preferences.chordGrid);
        if (!retainedAudio) {
            stopForChange();
            playbackModel = undefined;
            previewPlan = undefined;
        }
        if (redraw) div.replaceChildren();
        // snd-1.js registers the chord/drum parser hooks, not just playback.
        await ensurePlaybackReady();
        if (generation !== renderGeneration) return;
        await new Promise<void>((resolve, reject) => {
            if (abc2svg.modules.load(message.content, resolve, error => reject(new Error(String(error))))) resolve();
        });
        if (generation !== renderGeneration) return;
        const original = sourceModel(message.content);
        const inventory = inventories(original);
        // Keep reset/filter controls available even if a saved regex times out
        // or is unsupported by this webview's JavaScript engine.
        personalControls.render(message, {
            inventories: inventory,
            selections: inventory.map(tune => ({
                display: { ids: tune.voices.map(voice => voice.id), notices: [] },
                playback: { ids: tune.voices.map(voice => voice.id), notices: [] }
            })),
            notices: []
        });
        const selections = resolveAuthoredSelections(message.content, message.fileChoices, original,
            await filterSelections(message.preferences, inventory.map(tune => tune.voices)));
        if (generation !== renderGeneration) return;
        const defaults = resolveAuthoredSelections(message.content, {}, original,
            await filterSelections(message.defaultChoices, inventory.map(tune => tune.voices)));
        if (generation !== renderGeneration) return;
        // Resolve legacy regex filters in the worker before refreshing portable IDs.
        const fileChoices = structuredClone(message.fileChoices);
        const defaultChoices = structuredClone(message.defaultChoices);
        for (const operation of ['display', 'playback'] as const) {
            if (fileChoices[operation]) fileChoices[operation]!.selectedVoiceIds = [...new Set(selections.flatMap(selection => selection[operation].ids))];
            defaultChoices[operation] = { selectedVoiceIds: [...new Set(defaults.flatMap(selection => selection[operation].ids))] };
        }
        const refreshed = refreshFileVoices(fileChoices, defaultChoices, inventory.flatMap(tune => tune.voices));
        if (JSON.stringify(refreshed) !== JSON.stringify(message.fileChoices)) {
            if (fileChoices.chordSourceVoiceId && !refreshed.chordSourceVoiceId) refreshedChordSource = { documentId: message.documentId, id: fileChoices.chordSourceVoiceId };
            personalControls.render(message, { inventories: inventory, selections, notices: [] });
            personalControls.refresh(refreshed);
            return;
        }
        personalControls.render(message, { inventories: inventory, selections, notices: [] });
        const plan = createPlan(message.content, message.preferences, original, selections, message.fileChoices, retainedAudio);
        if (redraw && plan.needsChordFont) {
            await loadChordGridFont();
            if (generation !== renderGeneration) return;
        }
        previewPlan = plan;
        playbackModel = plan.audio;
        currentMessage = message;
        if (!retainedAudio) {
            tunes = [];
            if (isMidiReady) play.abcplay = createPlayer();
            indexPlaybackSymbols(plan.audio);
            selx_sav[0] = selx_sav[1] = 0;
        }
        if (!plan.fallback) voiceMixer?.update(playbackVoices(plan.audio.tunes, selections, message.preferences.playback.chords), plan.playbackTransposition);
        currentAbcContent = message.content;
        if (redraw) renderAbcContent(plan.content, undefined, !!retainedAudio);
        else highlightGridNote(play.noteToResumeTo);
        personalControls.render(message, plan, plan.inventories[0]?.key);
        if (refreshedChordSource?.documentId === message.documentId) {
            status.textContent = `Chord source "${refreshedChordSource.id}" no longer exists. The saved source was reset to the first voice; choose another source if needed.`;
            status.className = 'warning';
            status.hidden = false;
        }
        refreshedChordSource = undefined;
    } catch (error) {
        if (generation === renderGeneration) {
            stopForChange();
            playbackModel = undefined;
            previewPlan = undefined;
            const reason = error instanceof Error ? error.message : String(error);
            console.error('Personal preview failed; retrying original sheet:', error);
            const diagnostics: string[] = [];
            try {
                await ensurePlaybackReady();
                if (generation !== renderGeneration) return;
                tunes = [];
                syms = [];
                if (isMidiReady) play.abcplay = createPlayer();
                selx_sav[0] = selx_sav[1] = 0;
                currentAbcContent = message.content;
                renderAbcContent(message.content, diagnostics);
                if (!div.querySelector('svg')) throw new Error('The original renderer produced no sheet.');
                const audio: Model = abc;
                audio.tunes = Array.from(audio.tunes);
                const plan = originalPlan(message.content, audio);
                previewPlan = plan;
                playbackModel = audio;
                currentMessage = message;
                indexPlaybackSymbols(audio);
                for (const marker of div.querySelectorAll<SVGElement>('.abcr, [data-playback-bar]')) {
                    const source = marker.dataset.playbackBar ?? marker.getAttribute('class')?.match(/_(\d+)_/)?.[1];
                    const symbol = source === undefined ? undefined : syms[Number(source)];
                    if (!symbol) continue;
                    const key = marker.hasAttribute('data-playback-bar') ? plan.boundaryFor(symbol) : plan.measureFor(symbol);
                    if (key) marker.setAttribute(marker.hasAttribute('data-playback-bar') ? 'data-playback-boundary' : 'data-playback-measure', key);
                }
                mountMeasureHighlights(div);
                personalControls.render(message, plan, plan.inventories[0]?.key);
                document.getElementById('display-toggle')!.textContent = 'Display: Original';
                document.getElementById('playback-toggle')!.textContent = 'Playback: Original';
                status.textContent = `Showing the original sheet. Personal voice filtering, chord choices, instrument notation and transposition were not applied. Playback uses the original unfiltered music. Saved preferences are unchanged.\nReason: ${reason}\nTry resetting this file's preferences or simplifying the staff layout/personal transforms as suggested by the reason above. If the source renders normally but personal filtering still fails, report this reason and the relevant layout/voice declarations.`;
                if (diagnostics.length) status.textContent += `\nOriginal renderer diagnostics (the sheet may be incomplete):\n${[...new Set(diagnostics)].join('\n')}`;
                status.className = 'warning';
            } catch (fallbackError) {
                playbackModel = undefined;
                previewPlan = undefined;
                div.replaceChildren();
                console.error('Original sheet recovery failed:', fallbackError);
                status.className = 'error';
                status.textContent = `The personal preview and original sheet both failed.\nPersonal preview: ${reason}\nOriginal renderer: ${String(fallbackError)}\n${[...new Set(diagnostics)].join('\n')}\nCheck the ABC source and configuration; report these errors if the original source should be valid.`;
                personalControls.error(status.textContent);
            }
            status.hidden = false;
        }
    }
}

function renderAbcContent(abcContent: string, recoveryDiagnostics?: string[], preserveSelection = false): void {
        const div = document.getElementById('sheet') as HTMLDivElement;
        clearGrids();
        const gridOnly = !recoveryDiagnostics && !!previewPlan?.grids?.some(Boolean)
            && !previewPlan.selections.some(selection => selection.display.ids.length);
        document.body.classList.toggle('grid-only-preview', gridOnly);
        div.innerHTML = '';
        abc_images = ''; // Reset accumulated SVG content
        const insertedGrids = new Set<number>();
        const headings: { X: string; T: string }[] = [];

        if (abc2svg) {            
            // Configure the user object with callbacks that abc2svg will use during rendering
            user = {
                get_abcmodel(_first, voices, _names, info) {
                    if (recoveryDiagnostics) return;
                    displayTuneIndex = playbackModel?.tunes.findIndex(tune => tune[2].X === info.X && tune[2].T === info.T) ?? -1;
                    if (displayTuneIndex < 0 || !previewPlan) throw new Error('Cannot associate fitted display with its source tune.');
                    previewPlan.prepareDisplay(abc, voices, displayTuneIndex);
                },
                // img_out is called by abc2svg for each SVG snippet it generates
                // These snippets are accumulated in abc_images and later inserted into the DOM
                img_out: (s: string) => {
                    if (recoveryDiagnostics || previewPlan?.selections[displayTuneIndex]?.display.ids.length) abc_images += s;
                    else if (previewPlan?.grids?.[displayTuneIndex] && !insertedGrids.has(displayTuneIndex)) {
                        abc_images += `<section data-grid-index="${displayTuneIndex}"></section>`;
                        insertedGrids.add(displayTuneIndex);
                    }
                },
                
                // Set SVG image size to be responsive
                imagesize: 'width="100%"',
                
                // Forward error messages to VS Code
                errmsg: (message: string) => {
                    if (recoveryDiagnostics) recoveryDiagnostics.push(message);
                    else throw new Error(message);
                },
                
                // anno_stop creates interactive rectangles for each musical element
                // Output: Generates invisible SVG rectangles that can be used for selection/interaction
                anno_stop: function(type: string, start: number, stop: number, x: number, y: number, w: number, h: number, s: any) {
                    // Skip certain element types
                    
                    if (["beam", "slur", "tuplet"].indexOf(type) >= 0)
                        return;
                    const canonical = recoveryDiagnostics ? s : previewPlan?.symbolFor(s, displayTuneIndex);
                    if (type === 'bar' && canonical) {
                        const boundary = previewPlan?.boundaryFor(canonical);
                        if (canonical.istart !== undefined) {
                            abc.out_svg(`<rect fill="none" pointer-events="none" data-playback-bar="${canonical.istart}"${boundary ? ` data-playback-boundary="${boundary}"` : ''} x="`);
                            abc.out_sxsy(x + w / 2, '" y="', y);
                            abc.out_svg(`" width="0" height="${abc.sh(h).toFixed(2)}"/>\n`);
                        }
                        return;
                    }
                    if (["note", "rest", "Zrest"].indexOf(type) == -1)
                        return;
                    if (canonical?.istart === undefined) return;
                    start = canonical.istart;
            
                    // Create a rectangle element for this musical symbol
                    // This rectangle will be invisible initially but can be highlighted when selected
                    const measure = previewPlan?.measureFor(canonical);
                    abc.out_svg('<rect class="abcr _' + start +
                        '_"' + (measure ? ` data-playback-measure="${measure}"` : '') + ' x="');
                    // Position the rectangle using the symbol's coordinates
                    abc.out_sxsy(x, '" y="', y);
                    // Set the rectangle's dimensions
                    abc.out_svg('" width="' + w.toFixed(2) +
                        '" height="' + abc.sh(h).toFixed(2) + '"/>\n');
                },
                
                // Enable page formatting
                page_format: true
            };

            function addBordersIfNeeded(abcContent: string, div: HTMLDivElement): void {
                // Check if the ABC content has both %%pageheight and %%pagewidth defined and capture their values
                const pageHeightMatch = abcContent.match(/\n%%pageheight\s+(\d+)/);
                const pageWidthMatch = abcContent.match(/\n%%pagewidth\s+(\d+)/);
                if (pageHeightMatch && pageWidthMatch && !gridOnly) {
                    const pageHeight = parseInt(pageHeightMatch[1], 10);
                    const pageWidth = parseInt(pageWidthMatch[1], 10);

                    // set the style of the div to match the page dimensions
                    div.style.width = `${pageWidth}px`;
                    div.style.height = `${pageHeight}px`;
                    div.style.border = '1px solid black'; // Add a border to the div
                    div.style.padding = '0px';
                    div.classList.add('showbox');
                }
                else {
                    // reset the style if no page dimensions are found
                    div.style.width = '';
                    div.style.height = '';
                    div.style.border = '';
                    div.style.padding = '';
                    div.classList.remove('showbox');
                }
            }
            
            /**
             * Renders ABC notation to SVG
             * @param abcContent ABC notation string to render
             * @param div DOM element to insert the resulting SVG into
             * 
             * Workflow:
             * 1. abc.tosvg() parses the ABC content and generates SVG
             * 2. During parsing, it calls user.img_out() for each SVG element
             * 3. These elements are collected in abc_images
             * 4. The collected SVG content is then inserted into the DOM
             */
            function renderAbc(abcContent: string, div: HTMLDivElement): void {
                console.log('rendering ABC content');

                addBordersIfNeeded(abcContent, div);

                // This is the main call that starts the rendering process
                // It will call user.img_out() multiple times with SVG content
                renderModel(abc, 'abc', abcContent);
                
                // Update soundfont URL if specified in ABC content via %%soundfont directive
                const soundfont = abc.cfmt()?.soundfont;
                if (soundfont && play.abcplay) {
                    console.log("setting soundfont to", soundfont);
                    play.abcplay.set_sfu(soundfont);
                }
                
                // Insert all the collected SVG content into the DOM
                console.log('inserting SVG content into the DOM, length:', abc_images.length);
                div.innerHTML = abc_images;
                mountMeasureHighlights(div);
                div.querySelectorAll<HTMLElement>('[data-grid-index]').forEach(host => {
                    const grid = previewPlan?.grids?.[Number(host.dataset.gridIndex)];
                    if (grid && currentMessage) disposeGrids.push(mountChordGrid(host, grid, currentMessage.preferences.chordGrid, () => {
                        selectionManager.update();
                        highlightGridNote(play.noteToResumeTo);
                    }));
                });
                headings.forEach((info, headingIndex) => {
                    const model = recoveryDiagnostics ? abc : playbackModel;
                    const index = model?.tunes.findIndex(tune => tune[2].X === info.X && tune[2].T === info.T) ?? -1;
                    if (index < 0) throw new Error('Cannot associate a tune title with its playback model.');
                    for (const title of div.querySelectorAll(`.playback-heading-${headingIndex}`)) setupTuneTitle(title, index);
                });
                for (const host of div.querySelectorAll<HTMLElement>('[data-grid-index]')) {
                    const title = host.querySelector('h2');
                    if (title) setupTuneTitle(title, Number(host.dataset.gridIndex));
                }
                if (gridOnly) disposeGrids.push(fitChordGridPage(div, () => {
                    selectionManager.update();
                    highlightGridNote(play.noteToResumeTo);
                }));
                highlightGridNote(play.noteToResumeTo);
                if (preserveSelection) selectionManager.update();
                else selectionManager.clear();
                
                // Set up selection overlay after rendering
                setupSelectionOverlay();
                
                if (abc_images === '') {
                    console.log('no images generated');
                }
            }

            // Reset selection and symbols before re-render
            if (!preserveSelection) selx[0] = selx[1] = 0;
            
            // Create a new ABC instance with our user callbacks
            abc = new abc2svg.Abc(user);
            const interactiveHeading = (heading: AbcInstance['tunhd']): AbcInstance['tunhd'] => () => {
                const info = abc.info();
                let index = headings.findIndex(item => item.X === info.X && item.T === info.T);
                if (index < 0) index = headings.push({ X: info.X, T: info.T }) - 1;
                const fonts = [...new Set([abc.get_font('title'), abc.get_font('subtitle')])];
                const classes = fonts.map(font => font.class);
                for (const font of fonts) font.class = `${font.class ?? ''} playback-heading-${index}`.trim();
                try {
                    heading.call(abc);
                } finally {
                    fonts.forEach((font, index) => {
                        if (classes[index] === undefined) delete font.class;
                        else font.class = classes[index];
                    });
                }
            };
            let heading = interactiveHeading(abc.tunhd);
            // abc2svg installs custom title-format hooks lazily during parsing.
            Object.defineProperty(abc, 'tunhd', {
                get: () => heading,
                set: (renderHeading: AbcInstance['tunhd']) => { heading = interactiveHeading(renderHeading); }
            });
            
            // Modules were awaited by renderPersonalPreview before model creation.
            renderAbc(abcContent, div);
        }
}

vscode.postMessage({ command: 'ready' });

function setupTuneTitle(title: Element, index: number): void {
    title.classList.add('playback-title');
    title.setAttribute('data-playback-tune', String(index));
    title.setAttribute('role', 'button');
    title.setAttribute('tabindex', '0');
    const label = `Select tune for playback: ${title.textContent}`;
    title.setAttribute('aria-label', label);
    if (title instanceof HTMLElement) title.title = label;
}

function selectTuneTitle(event: MouseEvent | KeyboardEvent): void {
    if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') return;
    const title = event.target instanceof Element ? event.target.closest('[data-playback-tune]') : null;
    if (!title) return;
    event.preventDefault();
    event.stopPropagation();
    const selector = document.getElementById('playback-tune') as HTMLSelectElement;
    selx_sav[0] = selx_sav[1] = 0;
    selector.value = title.getAttribute('data-playback-tune')!;
    selector.dispatchEvent(new Event('change', { bubbles: true }));
    selectionManager.clear();
}

document.getElementById('sheet')!.addEventListener('click', selectTuneTitle);
document.getElementById('sheet')!.addEventListener('keydown', selectTuneTitle);

/**
 * Add necessary SVG overlay elements for selection
 * This should be called once after the ABC content is rendered
 */
function setupSelectionOverlay(): void {    // Add CSS to the document for selection styling
    if (!document.getElementById('selection-styles')) {        const style = document.createElement('style');
        style.id = 'selection-styles';
        style.textContent = `
              .selected-area {
                fill: transparent;
                pointer-events: none;
                stroke: #0078d7;
                stroke-width: 2;
                stroke-opacity: 0.8;
                transition: all 0.1s ease-out;
            }
            
            /* Make selected notes more visible by increasing opacity */
            .abcr {
                transition: opacity 0.1s ease-in-out;
            }
            
            /* Ensure selection highlights span full height */
            svg {
                position: relative;
            }

            /* Uncomment for debugging selection issues: Visual indicator for selected notes */
            /*.abcr.selected {
                opacity: 1 !important;
                stroke: #ff0000;
                stroke-width: 1.5;
                stroke-opacity: 1;
                fill: rgba(255, 0, 0, 0.1) !important; /* Light red highlighting for selected notes */
            }*/
        `;
        document.head.appendChild(style);
    }
}

/**
 * Manages the visual representation of selected notes using continuous blocks
 */
const selectionManager = {
    active: false,
    startIdx: 0,
    endIdx: 0,
    selectedAreas: [] as SVGElement[], // Stores references to selected area elements
    
    /**
     * Starts a new selection
     * @param idx Index of the first element to select
     */
    start(idx: number): void {
        if (!idx) return;
        
        this.clear(); // Clear any existing selection
        this.active = true;
        this.startIdx = idx;
        this.endIdx = idx;
        this.update();
        
        // Update selx array to maintain compatibility with playback
        setsel(0, idx);
        setsel(1, idx);
        
        // Send selection info to VS Code
        vscode.postMessage({ 
            command: 'selection', 
            start: idx, 
            stop: idx 
        });
    },
    
    /**
     * Updates the end of the selection
     * @param idx Index of the last element to select
     */
    end(idx: number): void {
        if (!this.active || !idx) return;
        
        this.endIdx = idx;
        this.update();
        
        // Update selx array
        setsel(1, idx);
        
        // Send updated selection to VS Code
        vscode.postMessage({ 
            command: 'selection', 
            start: this.startIdx, 
            stop: this.endIdx
        });
    },
    
    /**
     * Clears the current selection
     */    clear(): void {
        // Only proceed if there's an active selection
        if (!this.active) return;
        
        this.active = false;
        
        // Remove selection-active class from body to hide dimming overlays
        document.body.classList.remove('selection-active');
        
        // Remove any created selected area elements
        this.selectedAreas.forEach(element => {
            if (element && element.parentNode) {
                element.parentNode.removeChild(element);
            }
        });
        this.selectedAreas = [];
        
        document.querySelectorAll('.abcr.selected').forEach(element => element.classList.remove('selected'));
        
        // Reset selection state
        this.startIdx = 0;
        this.endIdx = 0;
        
        // Clear selx array
        selx[0] = 0;
        selx[1] = 0;
        
        // Show all dimming overlays (they'll be hidden since selection is inactive)
        document.querySelectorAll('.staff-dimming-overlay').forEach(overlay => {
            overlay.setAttribute('fill-opacity', '0');
        });
    },
    
    /**
     * Updates the visual representation of the selection
     * Creates vertical lines at the start and end of the selection
     */ update(): void {
        if (!this.active) return;

        // Clear previous selection visuals
        this.selectedAreas.forEach(element => {
            if (element && element.parentNode) {
                element.parentNode.removeChild(element);
            }
        });
        this.selectedAreas = [];

        const minIdx = Math.min(this.startIdx, this.endIdx);
        const maxIdx = Math.max(this.startIdx, this.endIdx);

        // Remove 'selected' class from all notes first
        document.querySelectorAll('.abcr').forEach(element => {
            element.classList.remove('selected');
        });

        let firstNoteElement: SVGRectElement | null;
        let lastNoteElement: SVGRectElement | null;
        const gridMarkers = [...document.querySelectorAll<SVGRectElement>('[data-grid-ids]')];
        const gridStart = gridMarkers.findIndex(marker => marker.classList.contains(`_${this.startIdx}_`));
        const gridEnd = gridMarkers.findIndex(marker => marker.classList.contains(`_${this.endIdx}_`));
        if (gridStart >= 0 && gridEnd >= 0) {
            // A measure's IDs span multiple voices, whose source offsets may be interleaved.
            const selected = gridMarkers.slice(Math.min(gridStart, gridEnd), Math.max(gridStart, gridEnd) + 1);
            selected.forEach(marker => marker.classList.add('selected'));
            firstNoteElement = selected[0];
            lastNoteElement = selected[selected.length - 1];
        } else {
            for (let i = minIdx; i <= maxIdx; i++) {
                const elements = document.getElementsByClassName('_' + i + '_');
                for (let j = 0; j < elements.length; j++) {
                    elements[j].classList.add('selected');
                }
            }
            firstNoteElement = document.querySelector<SVGRectElement>(`._${minIdx}_`);
            lastNoteElement = document.querySelector<SVGRectElement>(`._${maxIdx}_`);
        }

        if (!firstNoteElement || !lastNoteElement) return;

        // Helper function to find parent SVG
        const findParentSvg = (element: Element): SVGSVGElement | null => {
            let parent = element.parentElement;
            while (parent && parent.tagName !== 'svg') {
                parent = parent.parentElement;
            }
            return parent as SVGSVGElement | null;
        };

        const firstSvg = findParentSvg(firstNoteElement);
        const lastSvg = findParentSvg(lastNoteElement);

        if (!firstSvg || !lastSvg) return;

        // Helper function to compute cumulative scale
        const recursiveComputeXScale = (element: Element | null): number => {
            if (!element || element.tagName !== 'g') return 1;
            let xScale = 1;
            const transform = element.getAttribute('transform');
            if (transform) {
                const match = transform.match(/scale\(\s*([0-9.]+)\s*(,\s*([0-9.]+)\s*)?\)/);
                if (match) {
                    xScale = parseFloat(match[1]);
                }
            }
            return recursiveComputeXScale(element.parentElement) * xScale;
        };

        // Compute positions for vertical lines
        const computeXPosition = (noteElement: SVGRectElement): number => {
            const x = parseFloat(noteElement.getAttribute('x') || '0');
            const scaleX = recursiveComputeXScale(noteElement.parentElement);
            return x * scaleX;
        };

        const firstX = computeXPosition(firstNoteElement);
        const lastX = computeXPosition(lastNoteElement) + parseFloat(lastNoteElement.getAttribute('width') || '0') * recursiveComputeXScale(lastNoteElement.parentElement);

        // Create vertical line function
        const createVerticalLine = (svg: SVGSVGElement, xPos: number): SVGLineElement => {
            const viewBox = svg.getAttribute('viewBox');
            if (!viewBox) throw new Error('SVG missing viewBox');
            const [, , , height] = viewBox.split(' ').map(parseFloat);

            const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
            line.setAttribute('class', 'selected-area');
            line.setAttribute('x1', xPos.toString());
            line.setAttribute('y1', '0');
            line.setAttribute('x2', xPos.toString());
            line.setAttribute('y2', height.toString());
            svg.insertBefore(line, svg.firstChild);
            return line;
        };

        // Add vertical lines
        const firstLine = createVerticalLine(firstSvg, firstX);
        const lastLine = createVerticalLine(lastSvg, lastX);

        this.selectedAreas.push(firstLine, lastLine);
    }
};

// Track mouse state for selection
const mouseState = {
    isSelecting: false,
    lastIdx: 0
};

// Mouse down handler to start selection
document.addEventListener('mousedown', event => {
    const target = event.target as Element;
    
    // Handle SVG and HTML elements differently for className
    let cls = '';
    if (target instanceof SVGElement) {
        cls = (target as SVGElementWithClassName)?.className?.baseVal || '';
    } else {
        cls = String(target?.className || '');
    }
    
    // If a selection marker rectangle was clicked
    if (cls.startsWith('abcr')) {
        const match = cls.match(/_(\d+)_/);
        if (match) {
            const idx = +match[1];
            mouseState.isSelecting = true;
            mouseState.lastIdx = idx;
            selectionManager.start(idx);          
            play.noteToResumeTo = 0; // Reset last played note
            event.preventDefault();
        }
    } else if (selectionManager.active) {
        // Only clear selection if clicking on the music sheet area but not on a note
        // Check if the click is inside the sheet element but not on a button/control
        const sheetElement = document.getElementById('sheet');
        const isClickInsideSheet = sheetElement && sheetElement.contains(target);
        const isClickOnControl = target.tagName === 'BUTTON' || target.closest('button');

        if (isClickInsideSheet && !isClickOnControl && !cls.includes('selected-area')) {
            selectionManager.clear();
        }
    }
});

// Mouse move handler for extending selection
document.addEventListener('mousemove', event => {
    if (!mouseState.isSelecting) return;
    
    // Find element under the pointer
    const element = document.elementFromPoint(event.clientX, event.clientY);
    if (!element) return;
    
    let cls = '';
    if (element instanceof SVGElement) {
        cls = (element as SVGElementWithClassName)?.className?.baseVal || '';
    } else {
        cls = String(element?.className || '');
    }
    
    if (cls.startsWith('abcr')) {
        const match = cls.match(/_(\d+)_/);
        if (match) {
            const idx = +match[1];
            if (idx !== mouseState.lastIdx) {
                mouseState.lastIdx = idx;
                selectionManager.end(idx);
            }
        }
    } else {
        // If moving over non-note element but still within selection area
        // Try to find the closest note element in the direction of movement
        
        // Get all note elements
        const noteElements = document.querySelectorAll('[class*="abcr"]');
        if (noteElements.length === 0) return;
        
        // Find closest note by comparing positions
        let closestElement = null;
        let closestDistance = Infinity;
        
        for (let i = 0; i < noteElements.length; i++) {
            const rect = noteElements[i].getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            
            // Calculate distance to mouse position
            const distance = Math.sqrt(
                Math.pow(centerX - event.clientX, 2) + 
                Math.pow(centerY - event.clientY, 2)
            );
            
            if (distance < closestDistance) {
                closestDistance = distance;
                closestElement = noteElements[i];
            }
        }
        
        // If we found a close note and it's reasonably near (within 100px)
        if (closestElement && closestDistance < 100) {
            cls = closestElement instanceof SVGElement 
                ? (closestElement as SVGElementWithClassName)?.className?.baseVal || ''
                : String(closestElement?.className || '');
                
            const match = cls.match(/_(\d+)_/);
            if (match) {
                const idx = +match[1];
                if (idx !== mouseState.lastIdx) {
                    mouseState.lastIdx = idx;
                    selectionManager.end(idx);
                }
            }
        }
    }
});

// Mouse up handler to complete selection
document.addEventListener('mouseup', () => {
    mouseState.isSelecting = false;
});

// Keyboard shortcuts for selection
document.addEventListener('keydown', (event) => {    
    // Let native controls own their keys (checkbox Space, text entry, buttons).
    if (event.target instanceof Element && event.target.closest('input, textarea, select, button, summary, [contenteditable="true"]')) return;
    // Space key triggers play if sheet is focused
    if (event.key === ' ' || event.code === 'Space') {
        event.preventDefault();
        const playBtn = document.getElementById('play-pause-btn');
        if (playBtn) {
            playBtn.click();
        } else if (isMidiReady) {
            play_tune(3);
        }
    }
    // Escape key clears selection
    if (event.key === 'Escape' && selectionManager.active) {
        selectionManager.clear();
    }
});

/**
 * Event handler for the "Open in Web Editor" button
 * Compresses the current ABC content and opens it in Michael Eskin's online editor
 */
document.getElementById('open-web')?.addEventListener('click', () => {
    // Dynamically construct the URL
    const baseUrl = "https://michaeleskin.com/abctools/abctools.html";
    // Using LZString from the imported library to compress the ABC content
    const abcContent = LZString.compressToEncodedURIComponent(currentAbcContent);
    const queryParams = new URLSearchParams({
        lzw: abcContent,
        editor: "1"
    });
    const url = `${baseUrl}?${queryParams.toString()}`;

    // Send a message to VS Code to open the URL
    vscode.postMessage({
        command: "openLink",
        url: url
    });
});

/** PLAYBACK IMPLEMENTATION, WORK IN PROGRESS **/

/**
 * Event handler for the Play button
 * Initiates playback of the current ABC tune
 */
document.getElementById('play-pause-btn')?.addEventListener('click', (event) => {
    console.log('clicked on play/pause');
    // Prevent the click from triggering document click handler
    event.stopPropagation();

    if (play?.playing) {
        play.pauseRequested = true;
        highlightGridNote();
        play_tune(3); // Continue/stop playback

        setPlayPauseIcon(true);
        console.log('paused play. play.noteToResumeTo=', play.noteToResumeTo);
        return;
    }
    
    if (isMidiReady && playbackModel && previewPlan) {
        setPlayPauseIcon(false);
        console.log('launching play. play.noteToResumeTo=', play.noteToResumeTo);
        // If there's an active selection, play that, otherwise play the whole tune
        play_tune(3);
    }
});

document.getElementById('stop-btn')?.addEventListener('click', (event) => {
    // Prevent the click from triggering document click handler
    event.stopPropagation();
    
    stopForChange();
});

function setPlayPauseIcon(play: boolean): void {
    const playPauseBtn = document.getElementById('play-pause-btn')!;
    const iconPlay = document.getElementById('icon-play')!;
    const iconPause = document.getElementById('icon-pause')!;

    if (play) {
        iconPlay.style.display = '';
        iconPause.style.display = 'none';
        playPauseBtn.setAttribute('aria-label', 'Play');
    } else {
        iconPlay.style.display = 'none';
        iconPause.style.display = '';
        playPauseBtn.setAttribute('aria-label', 'Pause');
    }
}

/**
 * Start playing the ABC tune
 * @param what Playback mode: 0=Whole tune, 1=Selection, 2=Loop, 3=Continue
 * 
 * Workflow:
 * 1. Determine which musical symbols to play based on the mode and selection
 * 2. Configure the playback state
 * 3. Call play.abcplay.play() with the start and end symbols
 */
function play_tune(what: number): void {
    if (!playbackModel || !previewPlan)
        return;			// No generation yet
    
    const C = abc2svg.C;

    if (play.playing) {
        play.abcplay?.stop();
        return;
    }

    play.stopRequested = false;
    play.pauseRequested = false;

    // Search a symbol to play
    function gnrn(sym: any, loop?: boolean): any {	// Go to the next real note (not tied)
        let i: number;
        while (true) {
            switch (sym.type) {
                case C.NOTE:
                    i = sym.nhd + 1;
                    while (--i >= 0) {
                        if (sym.notes[i].ti2)
                            break;
                    }
                    if (i < 0)
                        return sym;
                    break;
                case C.REST:
                case C.GRACE:
                    return sym;
                case C.BLOCK:
                    switch (sym.subtype) {
                        case "midictl":
                        case "midiprog":
                            return sym;
                    }
                    break;
            }
            if (!sym.ts_next) {
                if (!loop)
                    return gprn(sym, true);
                return sym;
            }
            sym = sym.ts_next;
        }
    }

    function gprn(sym: any, loop?: boolean): any {	// Go to the previous real note (not tied)
        let i: number;
        while (true) {
            switch (sym.type) {
                case C.NOTE:
                    i = sym.nhd + 1;
                    while (--i >= 0) {
                        if (sym.notes[i].ti2)
                            break;
                    }
                    if (i < 0)
                        return sym;
                    break;
                case C.REST:
                case C.GRACE:
                    return sym;
                case C.BLOCK:
                    switch (sym.subtype) {
                        case "midictl":
                        case "midiprog":
                            return sym;
                    }
                    break;
            }
            if (!sym.ts_prev) {
                if (!loop)
                    return gnrn(sym, true);
                return sym;
            }
            sym = sym.ts_prev;
        }
    }

    function gsot(si: number): any {		// Go to the first symbol of a tune
        let sym = syms[si].p_v.sym;

        while (!sym.seqst)
            sym = sym.ts_prev;
        return sym;
    }

    function get_se(si: number): any {			// Get the starting symbol
        let sym = syms[si];

        while (!sym.seqst)
            sym = sym.ts_prev;
        return sym;
    }

	function get_ee(si: number) {			// get the ending symbol
	    var	sym = syms[si].ts_next

		while (sym && !sym.seqst)
			sym = sym.ts_next
		return sym
	} // get_ee()

    /**
     * Start playback with the given start and end symbols
     * @param si Start symbol
     * @param ei End symbol
     * Output: Initiates MIDI playback through the AbcPlay instance
     */
    function play_start(si: any, ei: any): void {
        if (!si)
            return;
        selx_sav[0] = selx[0];		// Save current selection
        selx_sav[1] = selx[1];
        setsel(0, 0);               // Clear selection during playback
        setsel(1, 0);
        
        // Call the AbcPlay instance to start playback
        play.abcplay?.play(si, ei, play.repv);
    }

    play.playing = true;
    if (tunes != playbackModel.tunes) {
        tunes = playbackModel.tunes;

        // Generate the play data of all tunes
        for (let i = 0; i < tunes.length; i++) {
            const elt = tunes[i];
            play.abcplay?.add(elt[0], elt[1], elt[3]);
        }
        if (!previewPlan.fallback) voiceMixer?.update(playbackVoices(playbackModel.tunes, previewPlan.selections, currentMessage?.preferences.playback.chords));

        play.si = play.ei = null;
        play.noteToResumeTo = 0;
        play.loop = false;
    }

    // If loop again
    if (what == 2 && play.loop) {
        play_start(play.si, play.ei);
        return;
    }    // Get the starting and ending play indexes, and start playing
    let si, ei;

    if (what == 3 && play.noteToResumeTo && play.noteToResumeTo > 0) {	// If stopped and continue
        play_start(get_se(play.noteToResumeTo), play.ei);
        return;
    }
    
    // Priority to the current selection if there is one
    if (selectionManager.active) {
        // Get the min and max indices for selection
        const minIdx = Math.min(selectionManager.startIdx, selectionManager.endIdx);
        const maxIdx = Math.max(selectionManager.startIdx, selectionManager.endIdx);
        
        // Update selx array based on the selection manager
        selx[0] = minIdx;
        selx[1] = maxIdx;
        
        const gridRange = previewPlan.gridSelection?.(selectionManager.startIdx, selectionManager.endIdx);
        si = get_se(gridRange?.start ?? minIdx);
        ei = get_ee(gridRange?.end ?? maxIdx);
        what = 1; // Always use selection mode if there's an active selection
    } else if (selx[0] && selx[1]) {
        si = get_se(selx[0]);
        ei = get_ee(selx[1]);
        what = 1; // Use selection mode
    } else if (what != 0 && selx[0]) {	// If selection without end
        si = get_se(selx[0]);
        ei = null;
    } else if (what != 0 && selx[1]) {	// If selection without start
        si = gsot(selx[1]);
        ei = get_ee(selx[1]);
    } else {				// No selection => tune
        // TODO: use the class name of the clicked element to get the tune number
        /* elt = play.click.svg		// (dummy)
        si = elt.getAttribute('class') */

        const tuneSelect = document.getElementById('playback-tune') as HTMLSelectElement | null;
        si = `tune${tuneSelect?.value ?? '0'}`;
        const siMatch = /tune(\d*)/.exec(si);
        if (!siMatch) {
            play.playing = false;
            return;			// No tune here
        }
        si = tunes[parseInt(siMatch[1], 10)][0];		// First symbol of the tune
        ei = si;
        while (ei && !ei.dur)
            ei = ei.ts_next;
        if (!ei) {
            play.playing = false;
            return;			// Nothing to play
        }
        ei = null;
    }

    if (what != 3) {		// If not continue
        play.si = si;
        play.ei = ei;
        play.loop = what == 2;
        play.repv = 0;
    }

    play_start(si, ei);
}

function playNoteCallback(i: any) {
    play.noteToResumeTo = play.stopRequested ? 0 : i;
    highlightGridNote(play.noteToResumeTo);
    console.log('updated noteToResumeTo');
}

function highlightGridNote(index?: number): void {
    const active = play.playing && currentMessage?.preferences.highlightCurrentMeasure !== false;
    const symbol = index === undefined ? undefined : syms[index];
    highlightMeasure(document.getElementById('sheet')!,
        active && symbol ? previewPlan?.measureFor(symbol) : undefined,
        active ? index : undefined);
}
/**
 * Set or clear a selection highlight
 * @param idx Selection index (0=start, 1=end)
 * @param v Element index to select, or 0 to clear
 * 
 * Output: Changes the fillOpacity of SVG elements to highlight/unhighlight
 */
function setsel(idx: number, v: number): void {
    const old_v = selx[idx];

    if (v == old_v)
        return;

    selx[idx] = v;
}

/**
 * Callback when playback is finished
 * @param repv Repeat variant number
 * 
 * Output: Updates UI state and restores previous selection
 */
function endplay(repv?: number): void {
    if (play.loop && play.abcplay) {
        play.abcplay.play(play.si, play.ei);
        return;
    }
    
    setPlayPauseIcon(true);
    highlightGridNote();
    play.playing = false;
    if (!play.pauseRequested) {
        // If we reached the end, reset the resume point
        // so that next play starts from the beginning
        play.noteToResumeTo = 0;
    }
    play.repv = repv || 0;		// Repeat variant number for continue

    // Redisplay the selection
    selx[0] = selx[1] = 0;
    
    // If we had a selection manager active before playing, restore it
    if (selx_sav[0] && selx_sav[1]) {
        if (!selectionManager.active) {
            selectionManager.start(selx_sav[0]);
            selectionManager.end(selx_sav[1]);
        }
    } else {
        // Otherwise, just restore the old selection highlights
        setsel(0, selx_sav[0]);
        setsel(1, selx_sav[1]);
    }
}