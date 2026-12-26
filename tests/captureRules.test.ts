// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildNameNet, EMPTY_NAME_NET, type NameNet } from '../lib/capture/frameNets';
import { prepareFrame, takeSnapshot, type FrameSnapshot } from '../lib/capture/frameClone';
import { sweepFrame, sweepPseudoContent } from '../lib/capture/frameSweep';
import { frameSvg } from '../lib/capture/drawFrame';

// =============================================================================
// The frame's three rules. jsdom cannot paint, so each case reads the two things a leak would have to pass through: the
// copy the renderer is handed (prepareFrame) and the SVG the serialiser is handed (modern-screenshot's
// domToForeignObjectSvg with our last hook). A rule's marking AND its net removed: the case goes red.
// =============================================================================

const ROSTER = [
    { id: 7, names: ['Ghostlight', 'ghost_rsi'] },
    { id: 8, names: ['Kestrel'] },
    { id: 9, names: ['Mercer', 'MercerRSI'] },
];

/** The reporter is 7; 8 flies in their crew; 9 is somebody else. */
const net = (reveal: number[] = [7, 8]): NameNet => buildNameNet(ROSTER, new Set(reveal));

const serialise = (n: Node) => new XMLSerializer().serializeToString(n);

/** The page inside an app root: what the shell draws. A fixture that brings its own content area is put in the app as is. */
const inApp = (html: string) => (html.includes('data-capture-content') ? `<div>${html}</div>` : `<div><main data-capture-content="">${html}</main></div>`);

function snap(html: string, view: string | null = 'dispatch', names: NameNet = net()): FrameSnapshot {
    document.body.innerHTML = inApp(html);
    return takeSnapshot({ view, names });
}

const drawn = (s: FrameSnapshot, reveal = false) => serialise(prepareFrame(s, { reveal, brush: [] }));

async function svgOf(s: FrameSnapshot, reveal = false): Promise<string> {
    return serialise(await frameSvg({ snapshot: s, reveal, brush: [] }, { font: false }));
}

// jsdom has no canvas: the renderer only asks one whether it can write webp.
const realToDataUrl = HTMLCanvasElement.prototype.toDataURL;
beforeAll(() => { HTMLCanvasElement.prototype.toDataURL = () => 'data:,'; });
afterAll(() => { HTMLCanvasElement.prototype.toDataURL = realToDataUrl; });
beforeEach(() => { document.body.innerHTML = ''; });
afterEach(() => { document.body.innerHTML = ''; });

describe('rule 1, classified', () => {
    it('a classified node is a block: its words are in neither the copy nor the SVG', async () => {
        const s = snap('<section><h2>Board</h2><div data-capture="classified">Operation NIGHTFALL <b title="NIGHTFALL brief">at Yela</b></div></section>');
        expect(s.counts.classified).toBe(1);
        expect(drawn(s)).not.toMatch(/NIGHTFALL|Yela/);
        expect(drawn(s, true)).not.toMatch(/NIGHTFALL|Yela/);
        const svg = await svgOf(s, true);
        expect(svg).toContain('Board');
        expect(svg).not.toMatch(/NIGHTFALL|Yela/);
    });

    it('a classified view is drawn as shapes, the content area and its crumbs included; the shell stays', async () => {
        const html = '<header><span data-capture-chrome="">MyRSI</span></header><main data-capture-content=""><nav aria-label="Intel crumbs"><a href="/intel/77">Intelligence</a> / <span>Kestrel file</span></nav>'
            + '<h1>Subject DRAKEWOOD</h1><img src="data:image/png;base64,iVBORw0KGgo=" alt="Drakewood portrait"><input value="Drakewood alias"></main>';
        const s = snap(html, 'intel', EMPTY_NAME_NET);
        expect(s.counts.classified).toBeGreaterThanOrEqual(1);
        const copy = drawn(s, true);
        expect(copy).not.toMatch(/DRAKEWOOD|Drakewood|Kestrel|Intelligence|crumbs|\/intel\/77/);
        expect(copy).toContain('MyRSI');
        // The boxes stay: the heading and the crumbs are still there, as bars.
        expect(prepareFrame(s, { reveal: false, brush: [] }).querySelectorAll('main h1, main nav').length).toBe(2);
        const svg = await svgOf(s, true);
        expect(svg).not.toMatch(/DRAKEWOOD|Drakewood|Kestrel|Intelligence/);
    });

    it('a record that says it is classified makes any view shapes', () => {
        const s = snap('<main data-capture-content=""><article data-capture-view="classified"><p>Judgment against Vance</p></article><p>Around it</p></main>', 'government', EMPTY_NAME_NET);
        expect(drawn(s)).not.toMatch(/Vance|Around it/);
    });

    it('an unknown capture word is still a block', () => {
        const s = snap('<p data-capture="sensitive">Hidden thing</p>', 'dispatch', EMPTY_NAME_NET);
        expect(drawn(s)).not.toContain('Hidden thing');
    });
});

describe('rule 2, names', () => {
    it('a name chip is a block until the one reveal, and then only for the reporter and their crew', async () => {
        const s = snap('<p>Lead <span data-capture="name" data-capture-member="7">Ghostlight</span> with <span data-capture="name" data-capture-member="8">Kestrel</span> and <span data-capture="name" data-capture-member="9">Mercer</span></p>');
        expect(s.counts.names).toBe(3);
        const hidden = drawn(s, false);
        expect(hidden).not.toMatch(/Ghostlight|Kestrel|Mercer/);
        const shown = drawn(s, true);
        expect(shown).toContain('Ghostlight');
        expect(shown).toContain('Kestrel');
        expect(shown).not.toContain('Mercer');
        expect(await svgOf(s, false)).not.toMatch(/Ghostlight|Kestrel|Mercer/);
        const svgShown = await svgOf(s, true);
        expect(svgShown).toContain('Ghostlight');
        expect(svgShown).not.toContain('Mercer');
    });

    it('the snapshot itself never holds a name, revealable or not', () => {
        const s = snap('<span data-capture="name" data-capture-member="7">Ghostlight</span><span>Kestrel flies</span>');
        expect(serialise(s.root)).not.toMatch(/Ghostlight|Kestrel/);
    });

    it('a chip with no member id (a guest, an org) is never revealable', () => {
        const s = snap('<span data-capture="name">Sparrow · CV</span>');
        expect(drawn(s, true)).not.toContain('Sparrow');
    });

    it('the roster net blocks an unmarked name in text, in an attribute, in a field and in SVG text', async () => {
        const html = '<p>Assigned to Mercer today</p><button title="Ask Mercer" aria-label="Message MercerRSI" data-who="Mercer">Go</button>'
            + '<input placeholder="Mercer" value=""><input value="mercer"><svg><text>Mercer</text><title>Mercer</title></svg>';
        const s = snap(html);
        expect(s.counts.names).toBeGreaterThanOrEqual(3);
        const copy = drawn(s, true);
        expect(copy).not.toMatch(/mercer/i);
        expect(copy).toContain('Assigned to');
        expect(await svgOf(s, true)).not.toMatch(/mercer/i);
    });

    it('an unmarked name of the reporter is revealable through the net; a name two members share is not', () => {
        const shared = buildNameNet([...ROSTER, { id: 10, names: ['Kestrel'] }], new Set([7, 8]));
        const s = snap('<p>Ghostlight and Kestrel</p>', 'dispatch', shared);
        const shown = drawn(s, true);
        expect(shown).toContain('Ghostlight');
        expect(shown).not.toContain('Kestrel');
        expect(drawn(s, false)).not.toMatch(/Ghostlight|Kestrel/);
    });

    it('a short word is not a name, and a name inside a longer word is not caught', () => {
        const s = snap('<p>Mercerised cotton</p>', 'dispatch', buildNameNet([{ id: 1, names: ['Al', 'Mercer'] }]));
        expect(drawn(s)).toContain('Mercerised cotton');
    });
});

describe('rule 3, secrets', () => {
    const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI3In0.c2lnbmF0dXJlLXZhbHVl';
    const HEX = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
    const B64 = 'QmFzZTY0U2VjcmV0S2V5VmFsdWUxMjM0NTY3ODkwYWJj';

    it('a secret node and every password field are blocks, never revealable', async () => {
        document.body.innerHTML = inApp('<p data-capture="secret">PIN 4471-ALPHA</p><input type="password" value="">');
        (document.querySelector('input') as HTMLInputElement).value = 'hunter2-live';
        const s = takeSnapshot({ view: 'dispatch', names: net() });
        expect(s.counts.secrets).toBe(2);
        expect(drawn(s, true)).not.toMatch(/4471|ALPHA|hunter2/);
        expect(await svgOf(s, true)).not.toMatch(/4471|ALPHA|hunter2/);
    });

    it('the token net blocks a JWT, a long hex run and a long base64 run in text, attributes and fields', async () => {
        document.body.innerHTML = inApp(`<p>Bearer ${JWT}</p><p>hash ${HEX}</p><code data-k="${B64}">${B64}</code><input value="">`);
        (document.querySelector('input') as HTMLInputElement).value = HEX;
        const s = takeSnapshot({ view: 'dispatch', names: EMPTY_NAME_NET });
        expect(s.counts.secrets).toBeGreaterThanOrEqual(4);
        const copy = drawn(s, true);
        for (const t of [JWT, HEX, B64, 'eyJhbGci', '9f86d081884c']) expect(copy).not.toContain(t);
        expect(copy).toContain('hash');
        const svg = await svgOf(s, true);
        for (const t of [JWT, HEX, B64]) expect(svg).not.toContain(t);
    });

    it('a UUID and an ordinary long word pass', () => {
        const s = snap('<p>ref 3f2504e0-4f89-11d3-9a0c-0305e82c3301 and Incomprehensibilities</p>', 'dispatch', EMPTY_NAME_NET);
        expect(drawn(s)).toContain('3f2504e0-4f89-11d3-9a0c-0305e82c3301');
        expect(drawn(s)).toContain('Incomprehensibilities');
    });
});

describe('what cannot be drawn', () => {
    it('a canvas, a video and an iframe are a hatch; a labelled element is one hatch with its name', async () => {
        const s = snap('<div data-capture-label="Fleet chart"><canvas></canvas><canvas></canvas></div><video src="x.mp4"></video><iframe srcdoc="<p>Inner Mercer</p>"></iframe><p>After</p>');
        expect(s.counts.hatched).toBe(3);
        const copy = drawn(s);
        expect(copy).toContain('Fleet chart');
        expect(copy).not.toMatch(/<canvas|<video|<iframe|Inner|srcdoc/);
        const hatches = prepareFrame(s, { reveal: false, brush: [] }).querySelectorAll('[data-capture-hatch]');
        expect(hatches.length).toBe(3);
        const svg = await svgOf(s);
        expect(svg).toContain('Fleet chart');
        expect(svg).toContain('After');
    });

    it('a failed image is a hatch', () => {
        document.body.innerHTML = inApp('<img src="https://example.invalid/a.png">');
        const img = document.querySelector('img') as HTMLImageElement;
        Object.defineProperty(img, 'complete', { value: true });
        Object.defineProperty(img, 'naturalWidth', { value: 0 });
        const s = takeSnapshot({ view: 'dispatch', names: EMPTY_NAME_NET });
        expect(s.counts.hatched).toBe(1);
        expect(drawn(s)).not.toContain('example.invalid');
    });

    it('the report sheet is never in its own picture', () => {
        const s = snap('<p>Page</p><dialog open data-report-sheet="bug"><textarea>What went wrong</textarea></dialog>', 'dispatch', EMPTY_NAME_NET);
        expect(drawn(s)).not.toContain('What went wrong');
    });
});

describe('the last pass over the SVG', () => {
    it('empties ::before/::after words and keeps an icon glyph', () => {
        const css = '.a::before { content: \'Mercer\'; color: red; }\n.b::after { content: \'\'; }\n.c::before { content: \'/\'; }';
        const { css: out, caught } = sweepPseudoContent(css);
        expect(caught).toBe(1);
        expect(out).not.toContain('Mercer');
        expect(out).toContain('');
        expect(out).toContain("content: '/'");
    });

    it('a marked block holds nothing, a caught word and an address are taken out, whatever built the tree', () => {
        const root = document.createElement('div');
        root.innerHTML = '<span data-capture="classified">Leaked text</span><p title="Mercer">Hi Mercer</p><img src="https://cdn.example/a.png"><style>.x::before{content:"Mercer"}</style>';
        const caught = sweepFrame(root, { net: net(), reveal: false });
        expect(caught).toBeGreaterThanOrEqual(4);
        expect(serialise(root)).not.toMatch(/Leaked|Mercer|cdn\.example/);
    });

    it('runs inside the renderer, on the SVG it hands the serialiser: a copy that slipped still leaves nothing', async () => {
        // A copy built knowing no names, drawn with nets that know one: only the renderer's last hook can catch it.
        const s = snap('<p title="x">Hi Mercer</p>', 'dispatch', EMPTY_NAME_NET);
        expect(drawn(s)).toContain('Mercer');
        const svg = await svgOf({ ...s, net: net() });
        expect(svg).toContain('Hi');
        expect(svg).not.toContain('Mercer');
    });

    it('takes nothing out of a clone the rules built', async () => {
        const s = snap('<p>Lead <span data-capture="name" data-capture-member="7">Ghostlight</span></p><p data-capture="secret">x</p>');
        const content = prepareFrame(s, { reveal: true, brush: [] });
        expect(sweepFrame(content, { net: s.net, reveal: true })).toBe(0);
    });
});

describe('the brush, as drawn', () => {
    it('each stroke is a solid bar over the page in the copy the renderer draws', () => {
        const s = snap('<p>Free prose about a raid</p>', 'dispatch', EMPTY_NAME_NET);
        const copy = prepareFrame(s, { reveal: false, brush: [{ x: 10, y: 20, w: 100, h: 18 }] });
        const bars = copy.querySelectorAll('[data-capture-brush] .sf-capture-brush');
        expect(bars.length).toBe(1);
        expect((bars[0] as HTMLElement).style.left).toBe('10px');
    });
});
