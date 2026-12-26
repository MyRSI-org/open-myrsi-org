// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync, readdirSync  } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render, cleanup, fireEvent, screen, act, within } from '@testing-library/react';
import postcss from 'postcss';
import RadioWidget, { DOCK_LINE_OFFSET } from '../components/ui/RadioWidget';
import RadioOverlay from '../components/ui/RadioOverlay';
import BoardHost from '../components/views/operations/board/BoardHost';
import ModelessSheet from '../components/shared/ui/surface/ModelessSheet';
import { DOCK_WORDS } from '../lib/voiceDock';
import { cssPx, arbitraryValue } from './helpers/cssLength';
import type { HydratedOperation } from '../types';

// =============================================================================
// One named layer scale, in @theme in styles/surfaces.css, read as `z-base` ... `z-outage`. The crash, outage and boot
// screens sit over every dialog (they shared z-9999 with the portal's dialogs and toasts before); a toast sits over a
// dialog's scrim. Rendered: the real crash screen, outage screen, a portal dialog and the toast stack, each layer's value
// read from the scale. On a phone the full-screen tactical board sits under the radio (the dock line, the speaking tell
// and the open-mic latch, rendered), and the latch over the phone drawer: it shows wherever the member is (it was z-80
// under 90, 100 and 110 before the scale).
//
// A RATCHET over components/** and the app roots: no `z-9999`, no arbitrary `z-[N]`, and no bare `z-N` above 50 (the
// small local steps z-0 to z-50 stay). The frozen sites are counted exactly per file (a missing file counts as fixed):
// fix one and lower its count.
// =============================================================================

// The outage screen asks /api/status on a timer; here it is never answered.
vi.mock('../services/platformStatus', () => ({ STATUS_POLL_MS: 30_000, fetchPlatformStatus: async () => null }));
// The radio as a member on a net with the mic latched open, the dock shut (its line shows); the board stands in empty.
vi.mock('../contexts/RadioContext', () => ({
    useRadio: () => ({
        latched: true, isEnabled: true, isConnected: true, orders: [], calls: [], transmitRoom: 'radio-command',
        nets: [{ room: 'radio-command', name: 'Command' }], activeSpeakers: [], localAudioLevel: 0, closeMic: () => undefined,
        micMuted: false, setMicMuted: () => undefined, setIsEnabled: () => undefined, talkRoom: 'radio-command', answerOrder: async () => undefined,
        notices: [], dismissCall: () => undefined, dismissNotice: () => undefined, leaseTrouble: null, micBlocked: false, voiceNets: null,
    }),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, name: 'Ann' } }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ radioConfig: { configured: true } }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: {} }) }));
// Whether the dock is open, held as NavigationContext holds it: the line's tap opens it.
const nav = vi.hoisted(() => ({ open: false, subs: new Set<() => void>() }));
vi.mock('../contexts/NavigationContext', async () => {
    const R = await import('react');
    return {
        useNavigation: () => {
            const isRadioOpen = R.useSyncExternalStore((cb: () => void) => { nav.subs.add(cb); return () => { nav.subs.delete(cb); }; }, () => nav.open);
            return { isRadioOpen, setIsRadioOpen: (v: boolean) => { nav.open = v; nav.subs.forEach((f) => f()); }, setActiveView: () => undefined };
        },
    };
});
// The line's bar: its net name is the button that opens the dock (DockBar's `onOpen`).
vi.mock('../components/ui/radio/DockBar', async () => {
    const R = await import('react');
    return {
        default: ({ onOpen }: { onOpen?: () => void }) => (onOpen ? R.createElement('button', { type: 'button', onClick: onOpen, 'data-testid': 'line-open' }, 'Command') : null),
        MuteToggle: () => null,
    };
});
vi.mock('../components/ui/radio/NetStack', () => ({ default: () => null, AddNet: () => null, AnswerHint: () => null }));
vi.mock('../components/ui/radio/PttSettings', () => ({ default: () => null }));
vi.mock('../components/views/operations/board/TacticalBoard', () => ({ default: () => null }));

afterEach(() => { cleanup(); nav.open = false; });

const repoRoot = path.resolve(__dirname, '..');
const ORDER = ['base', 'sticky', 'dropdown', 'sheet', 'overlay', 'live', 'modal', 'toast', 'outage'] as const;

const scale: Record<string, number> = (() => {
    const out: Record<string, number> = {};
    postcss.parse(readFileSync(path.join(repoRoot, 'styles', 'surfaces.css'), 'utf8')).walkAtRules('theme', (at) => {
        at.walkDecls(/^--z-index-/, (d) => { out[d.prop.slice('--z-index-'.length)] = Number(d.value); });
    });
    return out;
})();

/** The layer an element's own z utility names, as a number from the scale. */
function layerOf(el: Element): number {
    const named = [...el.classList].map((c) => /^z-([a-z]+)$/.exec(c)?.[1]).find((n): n is string => n != null && n in scale);
    if (!named) throw new Error(`no named layer on ${el.outerHTML.slice(0, 120)}`);
    return scale[named];
}

/** The nearest element (itself or an ancestor inside the render) carrying a named layer. */
function layered(el: Element | null): Element {
    for (let at = el; at; at = at.parentElement) if ([...at.classList].some((c) => /^z-[a-z]+$/.test(c) && c.slice(2) in scale)) return at;
    throw new Error('no layered ancestor');
}

describe('the layer scale', () => {
    it('names nine layers, in order, each above the last', () => {
        expect(Object.keys(scale).sort()).toEqual([...ORDER].sort());
        for (let i = 1; i < ORDER.length; i++) expect(scale[ORDER[i]], `${ORDER[i]} over ${ORDER[i - 1]}`).toBeGreaterThan(scale[ORDER[i - 1]]);
    });

    it('on a phone the board sits under the dock line, the speaking tell and the open-mic latch; the latch is over the drawer', () => {
        const before = window.matchMedia;
        // A phone: under 640 (the board's sheet) and under 768 (the dock's line).
        window.matchMedia = ((q: string) => ({
            matches: q.includes('max-width'), media: q, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined,
            addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
        })) as unknown as typeof window.matchMedia;
        try {
            const radio = render(React.createElement('div', { 'data-shell-root': '' }, React.createElement(RadioOverlay), React.createElement(RadioWidget)));
            const line = layered(radio.getByTestId('dock-line'));
            const tell = layered(radio.getByTestId('radio-overlay'));
            const latch = layered(radio.getByTestId('latch-bar'));
            const op = { id: 'op-1', name: 'Lantern', boardElements: [] } as unknown as HydratedOperation;
            const host = render(React.createElement(BoardHost, { operation: op, abilities: { runStaff: false, host: true, concluded: false }, place: 'live' }));
            fireEvent.click(host.getByTestId('board-full'));
            const board = layered(screen.getByTestId('board-sheet'));
            for (const [name, el] of [['the dock line', line], ['the speaking tell', tell], ['the latch', latch]] as const) {
                expect(layerOf(el), `${name} over the board`).toBeGreaterThan(layerOf(board));
            }
            // The board still covers the page's menus and its header (a bare z-50), and the latch stays under a dialog.
            expect(layerOf(board)).toBeGreaterThan(Math.max(scale.dropdown, 50));
            expect(layerOf(latch)).toBeGreaterThan(drawerLayer());
            expect(layerOf(latch)).toBeLessThan(scale.modal);
        } finally {
            window.matchMedia = before;
        }
    });
});

// The board is portalled to <body>, out of the shell root, so what the radio asks of the page must reach it there. On a
// phone with voice on the board's foot clears the dock line (its zoom box and the selected mark's card sit at that foot);
// tapping the line over the board opens the dock over the board; where the browser holds the board full screen, the
// open-mic latch is drawn inside it and its Close mic is among the sheet's Tab stops.
const PHONE = ((q: string) => ({
    matches: q.includes('max-width'), media: q, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
const DESKTOP = ((q: string) => ({ ...PHONE(q), matches: false })) as unknown as typeof window.matchMedia;
const OP = { id: 'op-1', name: 'Lantern', boardElements: [] } as unknown as HydratedOperation;
const openBoard = () => {
    const host = render(React.createElement(BoardHost, { operation: OP, abilities: { runStaff: false, host: true, concluded: false }, place: 'live' }));
    fireEvent.click(host.getByTestId('board-full'));
    return screen.getByTestId('board-sheet');
};
const renderRadio = () => render(React.createElement('div', { 'data-shell-root': '', 'data-testid': 'shell-root' }, React.createElement(RadioWidget)));

/** Every custom property styles/surfaces.css declares in a plain rule, by selector, in source order. */
const SURFACE_RULES: Array<{ selector: string; prop: string; value: string }> = (() => {
    const out: Array<{ selector: string; prop: string; value: string }> = [];
    postcss.parse(readFileSync(path.join(repoRoot, 'styles', 'surfaces.css'), 'utf8')).walkDecls(/^--/, (d) => {
        const selector = (d.parent as { selector?: string }).selector;
        if (selector) for (const one of selector.split(',')) out.push({ selector: one.trim(), prop: d.prop, value: d.value });
    });
    return out;
})();
/** A custom property's value where `el` reads it: the nearest element (it or an ancestor) declaring it inline or by a matching
 *  rule in styles/surfaces.css (inline first, then the last matching rule); null when nothing does. */
function readVar(el: Element, prop: string): string | null {
    for (let at: Element | null = el; at; at = at.parentElement) {
        const inline = (at as HTMLElement).style?.getPropertyValue(prop);
        if (inline) return inline.trim();
        const hit = SURFACE_RULES.filter((r) => r.prop === prop && (() => { try { return at.matches(r.selector); } catch { return false; } })()).pop();
        if (hit) return hit.value;
    }
    return null;
}
/** A length in px, as `el` resolves it (calc, max and min over custom properties, each read where `el` reads it), with the
 *  home indicator's inset at `inset`. */
function px(el: Element, value: string, inset: number): number {
    const vars: Record<string, number> = { '--shell-inset-bottom': inset };
    for (const [, name] of value.matchAll(/var\((--[\w-]+)/g)) {
        if (name in vars) continue;
        const read = readVar(el, name);
        if (read !== null) vars[name] = px(el, read, inset);
    }
    return cssPx(value, vars);
}
/** The foot room an element pads by (its unprefixed `pb-[…]` class), in px over the screen's foot. */
function footRoom(el: Element, inset: number): number {
    const pads = [...el.classList].map((c) => /^pb-\[(.+)\]$/.exec(c)?.[1]).filter((v): v is string => v != null);
    expect(pads, el.className).toHaveLength(1);
    return px(el, pads[0], inset);
}
/** Where the phone's dock line's top sits over the screen's foot: its own `bottom-[…]` offset, as it resolves, plus its height. */
function lineTop(line: Element, height: number, inset: number): number {
    const bottom = arbitraryValue(line, 'bottom-');
    expect(bottom, line.className).not.toBeNull();
    return px(line, bottom!, inset) + height;
}
/** The phone's bottom bar in the document, as PhoneNavBar marks itself (the room styles/surfaces.css raises keys on it). */
function mountPhoneBar(): Element {
    const bar = document.createElement('nav');
    bar.setAttribute('data-shell-bottom-nav', '');
    return document.body.appendChild(bar);
}

describe('the board, portalled out of the shell, and the radio over it', () => {
    it('on a phone with voice on, the board\'s foot (its zoom box and the mark\'s card) clears the dock line at every inset and height', () => {
        const before = window.matchMedia;
        const BeforeRO = (window as unknown as { ResizeObserver?: unknown }).ResizeObserver;
        let height = 85;
        const watchers: Array<() => void> = [];
        (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
            cb: () => void;
            constructor(cb: () => void) { this.cb = cb; }
            observe() { watchers.push(this.cb); }
            disconnect() { watchers.splice(watchers.indexOf(this.cb), 1); }
            unobserve() { /* unused */ }
        };
        const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const h = this.hasAttribute('data-dock-line') ? height : 0;
            return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: h, width: 0, height: h, toJSON: () => ({}) } as DOMRect;
        });
        // The board's controls at its foot, read off TacticalBoard's classes: the zoom box `bottom-N` over the canvas's foot
        // (its lowest button starts its border and p-1 above that), and the card running the board's full height.
        const tb = readFileSync(path.join(repoRoot, 'components', 'views', 'operations', 'board', 'TacticalBoard.tsx'), 'utf8');
        const box = /className="absolute bottom-(\d+(?:\.\d+)?) right-3 [^"]*\bborder\b[^"]*\bp-1\b[^"]*z-10"/.exec(tb);
        expect(box, 'the zoom box anchor').not.toBeNull();
        const boxFoot = Number(box![1]) * 4 + 1 + 4;
        expect(tb).toContain('className="absolute inset-y-0 right-0 z-20');
        // The line's top read off its own offset, with the phone's bottom bar out of the document and in it.
        const clears = (body: Element, h: number) => {
            const line = screen.getByTestId('dock-line');
            for (const withBar of [false, true]) {
                const bar = withBar ? mountPhoneBar() : null;
                try {
                    for (const inset of [0, 12, 20, 34]) {
                        const top = lineTop(line, h, inset);
                        if (withBar) expect(top - h, `the line over the bar, inset ${inset}`).toBeGreaterThanOrEqual(64 + inset + offset());
                        const foot = footRoom(body, inset);
                        expect(foot, `the mark's card, inset ${inset}, line ${h}px, bar ${withBar}`).toBeGreaterThanOrEqual(top);
                        expect(foot + boxFoot, `Reset the view, inset ${inset}, line ${h}px, bar ${withBar}`).toBeGreaterThanOrEqual(top);
                    }
                } finally {
                    bar?.remove();
                }
            }
        };
        try {
            window.matchMedia = PHONE;
            renderRadio();
            const body = within(openBoard()).getByTestId('board-sheet-body');
            expect(screen.getByTestId('dock-line')).toBeInTheDocument();
            clears(body, height);
            // A second net and an EAM band grow the line; the board's foot follows.
            for (const grown of [108, 196]) {
                height = grown;
                act(() => { for (const w of [...watchers]) w(); });
                clears(body, height);
            }
            // Before the line has measured itself (no ResizeObserver), the CSS's two-net room reaches the board too.
            cleanup();
            (window as unknown as { ResizeObserver?: unknown }).ResizeObserver = undefined;
            renderRadio();
            clears(within(openBoard()).getByTestId('board-sheet-body'), 108);
        } finally {
            rect.mockRestore();
            window.matchMedia = before;
            (window as unknown as { ResizeObserver?: unknown }).ResizeObserver = BeforeRO;
        }
    });

    it('tapping the dock line over the board opens the dock over the board; the board then pads only the home indicator', () => {
        const before = window.matchMedia;
        try {
            window.matchMedia = PHONE;
            renderRadio();
            const board = openBoard();
            expect(layerOf(layered(screen.getByTestId('dock-line')))).toBeGreaterThan(layerOf(board));
            act(() => { fireEvent.click(screen.getByTestId('line-open')); });
            expect(screen.queryByTestId('dock-line')).toBeNull();
            // The dock sheet is the kit Modal's: a native <dialog> opened modally (the top layer, over the board and every
            // stacking layer), with nothing of a z layer of its own.
            const dialog = screen.getByTestId('dock-sheet').closest('dialog');
            expect(dialog, 'the dock sheet\'s dialog').not.toBeNull();
            expect(dialog).toHaveAttribute('open');
            expect(dialog!.className).not.toMatch(/(^|\s)z-/);
            // The line has gone, and its room with it.
            expect(footRoom(within(board).getByTestId('board-sheet-body'), 34)).toBe(34);
        } finally {
            window.matchMedia = before;
        }
    });

    it('where the browser holds the board full screen, the latch is drawn inside it, Tab reaches its Close mic, and it comes back after', async () => {
        const before = window.matchMedia;
        const request = vi.fn(async function (this: HTMLElement) {
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => this });
            document.dispatchEvent(new Event('fullscreenchange'));
        });
        (HTMLElement.prototype as unknown as { requestFullscreen: unknown }).requestFullscreen = request;
        try {
            window.matchMedia = DESKTOP;
            const shell = renderRadio().getByTestId('shell-root');
            expect(shell).toContainElement(screen.getByTestId('latch-bar'));
            const sheet = openBoard();
            await act(async () => { await Promise.resolve(); });
            expect(request).toHaveBeenCalledTimes(1);
            const latch = screen.getByTestId('latch-bar');
            expect(sheet).toContainElement(latch);
            expect(screen.getAllByTestId('latch-bar')).toHaveLength(1);
            // The sheet's Tab stops: its Close first, the latch's Close mic last; Tab wraps both ways.
            const close = within(sheet).getByTestId('board-sheet-close');
            const closeMic = within(latch).getByRole('button', { name: DOCK_WORDS.closeMic });
            close.focus();
            fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
            expect(document.activeElement).toBe(closeMic);
            fireEvent.keyDown(closeMic, { key: 'Tab' });
            expect(document.activeElement).toBe(close);
            // Leaving the browser's full screen closes the sheet and the latch is back in the shell.
            await act(async () => {
                Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
                document.dispatchEvent(new Event('fullscreenchange'));
            });
            expect(screen.queryByTestId('board-sheet')).toBeNull();
            expect(shell).toContainElement(screen.getByTestId('latch-bar'));
        } finally {
            window.matchMedia = before;
            delete (HTMLElement.prototype as unknown as { requestFullscreen?: unknown }).requestFullscreen;
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
        }
    });

    // v16.0.1: on a phone the board never asks for the browser's full screen (Android Chrome drew the dock, the speaking tell
    // and the toasts under it), and its sheet is modal, so the dock line (push-to-talk) and the latch (Close mic) are drawn
    // inside it: in the sheet's Tab stops and a screen reader's reach (an iPhone's VoiceOver kept them out), back in the shell
    // once it closes.
    it('on a phone the board stays a fixed sheet, and the dock line and the latch are drawn inside it while it is open', async () => {
        const before = window.matchMedia;
        const request = vi.fn(async function (this: HTMLElement) {
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => this });
            document.dispatchEvent(new Event('fullscreenchange'));
        });
        (HTMLElement.prototype as unknown as { requestFullscreen: unknown }).requestFullscreen = request;
        try {
            window.matchMedia = PHONE;
            const shell = renderRadio().getByTestId('shell-root');
            expect(shell).toContainElement(screen.getByTestId('dock-line'));
            expect(shell).toContainElement(screen.getByTestId('latch-bar'));
            const sheet = openBoard();
            await act(async () => { await Promise.resolve(); });
            expect(request).not.toHaveBeenCalled();
            const line = screen.getByTestId('dock-line');
            const latch = screen.getByTestId('latch-bar');
            expect(sheet).toContainElement(line);
            expect(sheet).toContainElement(latch);
            expect(screen.getAllByTestId('dock-line')).toHaveLength(1);
            expect(screen.getAllByTestId('latch-bar')).toHaveLength(1);
            // Still over the board's own layer, inside it.
            expect(layerOf(line)).toBeGreaterThan(layerOf(sheet));
            // The sheet's Tab stops reach push-to-talk and Close mic; Tab wraps from the last back to the sheet's Close.
            const close = within(sheet).getByTestId('board-sheet-close');
            const ptt = within(line).getByTestId('line-open');
            const closeMic = within(latch).getByRole('button', { name: DOCK_WORDS.closeMic });
            close.focus();
            fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
            expect([ptt, closeMic]).toContain(document.activeElement);
            fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Tab' });
            expect(document.activeElement).toBe(close);
            // Closed: both are back in the shell.
            fireEvent.click(close);
            expect(screen.queryByTestId('board-sheet')).toBeNull();
            expect(shell).toContainElement(screen.getByTestId('dock-line'));
            expect(shell).toContainElement(screen.getByTestId('latch-bar'));
        } finally {
            window.matchMedia = before;
            delete (HTMLElement.prototype as unknown as { requestFullscreen?: unknown }).requestFullscreen;
            Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
        }
    });

    it('a bottom sheet\'s content clears the dock line over it (the modeless Help sheet) and the home indicator, with the phone\'s bar under both', () => {
        const before = window.matchMedia;
        let bar: Element | null = null;
        try {
            window.matchMedia = PHONE;
            const radio = renderRadio();
            render(React.createElement(ModelessSheet, { onClose: () => undefined, title: 'Help here', children: React.createElement('p', null, 'Answer') }));
            document.documentElement.style.setProperty('--dock-line-h', 'calc(85px + 0.75rem)');
            // The radio draws its own (shut) dock sheet too; this is Help here's.
            const content = screen.getByText('Answer').closest('[data-testid="modeless-sheet-content"]')!;
            const line = screen.getByTestId('dock-line');
            for (const withBar of [false, true]) {
                bar = withBar ? mountPhoneBar() : null;
                for (const inset of [0, 34]) {
                    const top = lineTop(line, 85, inset);
                    if (withBar) expect(top - 85, `the line over the bar, inset ${inset}`).toBeGreaterThanOrEqual(64 + inset + offset());
                    expect(footRoom(content, inset), `inset ${inset}, bar ${withBar}`).toBeGreaterThanOrEqual(top);
                }
            }
            // With no line over it, the sheet keeps the home indicator's room alone, not the bar's it covers.
            radio.unmount();
            document.documentElement.style.removeProperty('--dock-line-h');
            for (const inset of [0, 34]) expect(footRoom(content, inset), `no line, inset ${inset}`).toBe(inset);
        } finally {
            bar?.remove();
            window.matchMedia = before;
            document.documentElement.style.removeProperty('--dock-line-h');
        }
    });
});
const offset = () => Number(/^([\d.]+)rem$/.exec(DOCK_LINE_OFFSET)![1]) * 16;

/** The phone drawer's layer: the highest z its file names outside a breakpoint (the drawer over its scrim; components/layout/
 *  Sidebar.tsx is the ux-shell lane's, read as the ratchet below reads every file). */
function drawerLayer(): number {
    const src = masked(readFileSync(path.join(repoRoot, 'components', 'layout', 'Sidebar.tsx'), 'utf8'));
    const values = [...src.matchAll(/(?<![\w:-])z-(\d+|[a-z]+)(?![\w-])/g)].map((m) => (/^\d+$/.test(m[1]) ? Number(m[1]) : scale[m[1]] ?? -Infinity));
    expect(values.length).toBeGreaterThan(0);
    return Math.max(...values);
}

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...walk(p));
        else if (/\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
}
const masked = (src: string) => src.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
const Z = /(?<![\w-])(?:[\w-]+:)*-?z-(\[[^\]\s]+\]|\d+)(?![\w-])/g;

/** The z utilities in a source that are off the scale. */
function offScale(src: string): string[] {
    const out: string[] = [];
    for (const m of masked(src).matchAll(Z)) {
        const v = m[1];
        if (v.startsWith('[') || Number(v) > 50) out.push(m[0]);
    }
    return out;
}

describe('every stacking layer takes a name from the scale', () => {
    it('the scanner bites', () => {
        expect(offScale('className="fixed inset-0 z-9999"')).toEqual(['z-9999']);
        expect(offScale('cx("md:z-[1] relative z-[80]")')).toEqual(['md:z-[1]', 'z-[80]']);
        expect(offScale('className="z-10 z-50 z-modal md:z-base lg:z-auto"')).toEqual([]);
    });
});
