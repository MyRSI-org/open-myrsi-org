// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_VERSION } from '../lib/version';
import {
    clearCapture, clickWords, collectEnvelope, consoleErrors, installCapture, lastClicks, recordConsoleError,
} from '../lib/capture/envelope';

// =============================================================================
// The browser's half of the envelope (lib/capture/envelope.ts). The ring keeps the last five console errors, oldest first,
// scrubbed as they are kept (the stripSecrets net, query strings dropped); the clicks are the last three, by the control's
// accessible name, and a click inside a data-capture region is kept as its kind alone.
// =============================================================================

let uninstall: (() => void) | null = null;
beforeEach(() => {
    clearCapture();
    document.body.innerHTML = '';
});
afterEach(() => {
    uninstall?.();
    uninstall = null;
    clearCapture();
});

const click = (el: Element) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

describe('the console ring', () => {
    it('keeps the last five errors, oldest first, and the original console.error still runs', () => {
        const seen: unknown[][] = [];
        const original = console.error;
        const stub = (...a: unknown[]) => { seen.push(a); };
        console.error = stub;
        try {
            uninstall = installCapture();
            for (let i = 1; i <= 7; i++) console.error(`error number ${i}`);
            expect(consoleErrors()).toEqual(['error number 3', 'error number 4', 'error number 5', 'error number 6', 'error number 7']);
            expect(seen).toHaveLength(7);
            uninstall();
            uninstall = null;
            expect(console.error).toBe(stub);
            console.error('after');
            expect(consoleErrors()).not.toContain('after');
        } finally {
            console.error = original;
        }
    });

    it('scrubs as it keeps: a secret-named value, a bearer token and every query string never reach the ring', () => {
        recordConsoleError('403 POST /api/services?token=abc&code=987654 api_key=sk_live_123456 Authorization: Bearer abcdefghijklmnop');
        const [line] = consoleErrors();
        expect(line).toContain('403 POST /api/services');
        expect(line).not.toMatch(/token=abc|code=987654|\?/);
        expect(line).not.toContain('sk_live_123456');
        expect(line).not.toContain('abcdefghijklmnop');
    });

    it('an uncaught error and an Error argument are kept by their name and message', () => {
        uninstall = installCapture();
        window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('x is undefined'), message: 'x is undefined' }));
        expect(consoleErrors()).toEqual(['TypeError: x is undefined']);
    });
});

describe('the clicks', () => {
    it('are the last three, by accessible name, and a click on no control is not kept', () => {
        document.body.innerHTML = `
            <button id="a" aria-label="Refuse request"><i></i></button>
            <button id="b"><span id="b-inner">Manage team</span></button>
            <a id="c" href="#x">Open SR-4471</a>
            <div role="tab" id="d">Incidents</div>
            <div id="plain">Just text</div>`;
        uninstall = installCapture();
        expect(clickWords(document.getElementById('a'))).toBe('Refuse request');
        click(document.getElementById('a')!);
        click(document.getElementById('b-inner')!);
        click(document.getElementById('plain')!);
        click(document.getElementById('c')!);
        click(document.getElementById('d')!);
        expect(lastClicks()).toEqual(['Manage team', 'Open SR-4471', 'Incidents']);
    });

    it('a control that stops its own click is still read, in the capture phase', () => {
        document.body.innerHTML = '<button id="stops">Save page</button>';
        document.getElementById('stops')!.addEventListener('click', (e) => e.stopPropagation());
        uninstall = installCapture();
        click(document.getElementById('stops')!);
        expect(lastClicks()).toEqual(['Save page']);
    });

    it('a click inside a data-capture region is kept as its kind alone, and a marked name inside a control is left out of its name', () => {
        document.body.innerHTML = `
            <div data-capture="name"><button id="chip">Mercer</button></div>
            <div data-capture="classified"><button id="intel">Subject file: Kestrel</button></div>
            <button id="join">Join <span data-capture="name">Holland</span></button>`;
        expect(clickWords(document.getElementById('chip'))).toBe('[name]');
        expect(clickWords(document.getElementById('intel'))).toBe('[classified]');
        expect(clickWords(document.getElementById('join'))).toBe('Join');
    });
});

describe('collecting the nine lines', () => {
    it('names the screen, the build and its deploy, the viewport and zoom, the network, and the two rings as they stand', () => {
        (window as unknown as { __BUILD_ID__?: string }).__BUILD_ID__ = 'd4a91f2c9e';
        recordConsoleError('boom');
        const d = collectEnvelope({ view: 'dispatch', record: 'SR-4471', role: { name: 'Responder', clearance: null, onDuty: true }, realtime: 'connected', now: new Date('2026-09-14T20:41:00.000Z') });
        delete (window as unknown as { __BUILD_ID__?: string }).__BUILD_ID__;
        expect(d.screen).toEqual({ view: 'dispatch', record: 'SR-4471' });
        expect(d.build).toEqual({ version: APP_VERSION, deploy: 'd4a91f2c9e' });
        expect(d.when?.at).toBe('2026-09-14T20:41:00.000Z');
        expect(d.viewport?.zoom).toBeGreaterThanOrEqual(10);
        expect(d.network).toEqual({ online: true, realtime: 'connected' });
        expect(d.role).toEqual({ name: 'Responder', clearance: null, onDuty: true });
        expect(d.console).toEqual(['boom']);
        expect(d.clicks).toEqual([]);
    });
});
