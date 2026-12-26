// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearCapture, clickWords, installCapture, lastClicks, netEnvelopeLines, setCaptureView } from '../lib/capture/envelope';
import { CLASSIFIED_VIEW_KEYS } from '../lib/capture/classifiedViews';
import { buildNameNet } from '../lib/capture/frameNets';
import { pickEnvelope } from '../lib/support/envelope';

// =============================================================================
// Help 16.0.6: the click ring keeps nothing the picture would draw as a classified view's shapes
// =============================================================================
// A click on a classified view (a view key in CLASSIFIED_VIEW_KEYS, or a record marked data-capture-view="classified", its
// content area and any window over it: classifiedViews.ts shapeRootsOf, the picture's own rule) is kept as `[classified]`
// alone, never the control's name; and when the sheet opens, the clicks and the console lines go through the picture's nets
// (netEnvelopeLines: a classified title takes the whole line, a member's name or a token its kind). The server keeps it.
// =============================================================================

const TITLE = 'FLASH Hostile fleet staging at Yela belt, strike 2200 UTC 2h left SECRET // NOFORN';

let uninstall: (() => void) | null = null;
beforeEach(() => {
    clearCapture();
    setCaptureView(null);
    document.body.innerHTML = '';
});
afterEach(() => {
    uninstall?.();
    uninstall = null;
    clearCapture();
    setCaptureView(null);
});

const click = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
const byId = (id: string) => document.getElementById(id) as HTMLElement;

describe('a click on a classified view', () => {
    it('inside a record marked data-capture-view="classified" is [classified], and the server keeps it so', () => {
        document.body.innerHTML = `<div id="app"><nav data-capture-chrome><a id="nav" href="#">Wiki</a></nav><main data-capture-content><div data-capture-view="classified"><button id="b">${TITLE}</button></div></main></div>`;
        expect(clickWords(byId('b'), 'wiki')).toBe('[classified]');
        expect(pickEnvelope({ clicks: [clickWords(byId('b'), 'wiki')] }).clicks).toEqual(['[classified]']);
        // The app's own chrome beside it keeps its words.
        expect(clickWords(byId('nav'), 'wiki')).toBe('Wiki');
    });

    it.each([...CLASSIFIED_VIEW_KEYS])('on the %s view, with no record mark at all, is [classified]', (view) => {
        document.body.innerHTML = `<div id="app"><main data-capture-content><button id="b">${TITLE}</button></main></div>`;
        expect(clickWords(byId('b'), view)).toBe('[classified]');
        expect(clickWords(byId('b'), 'fleet')).toBe(TITLE.slice(0, 80).trim());
    });

    it('a window over a classified record belongs to it (a dialog outside the content area)', () => {
        document.body.innerHTML = `<div id="app"><main data-capture-content><article data-capture-view="classified">Body</article></main></div><div role="dialog"><button id="d">${TITLE}</button></div>`;
        expect(clickWords(byId('d'), 'wiki')).toBe('[classified]');
    });

    it('the ring reads the view the app last named (setCaptureView)', () => {
        document.body.innerHTML = `<div id="app"><main data-capture-content><button id="b">${TITLE}</button></main></div>`;
        uninstall = installCapture();
        setCaptureView('intel');
        click(byId('b'));
        setCaptureView('fleet');
        click(byId('b'));
        expect(lastClicks()).toEqual(['[classified]', TITLE.slice(0, 80).trim()]);
        expect(lastClicks().join(' ')).not.toContain('NOFORN');
    });
});

describe('the nets over the clicks and the console lines, as the sheet opens', () => {
    const net = buildNameNet([{ id: 4, names: ['Cora Vance', 'corav'] }], new Set(), ['Operation Nightglass']);

    it('a line holding a classified title the browser holds is [classified] whole', () => {
        expect(netEnvelopeLines(['Open Operation Nightglass L4 SECRET', 'Save'], net)).toEqual(['[classified]', 'Save']);
        expect(netEnvelopeLines(['TypeError: operation nightglass is undefined'], net)).toEqual(['[classified]']);
    });

    it('a member\'s name is its kind in place; a line the nets do not catch is kept as it was', () => {
        expect(netEnvelopeLines(['Message Cora Vance', 'Open profile'], net)).toEqual(['Message [name]', 'Open profile']);
    });

    it('with no titles or names held, nothing changes', () => {
        expect(netEnvelopeLines(['Open Operation Nightglass'], buildNameNet([], new Set(), []))).toEqual(['Open Operation Nightglass']);
    });
});
