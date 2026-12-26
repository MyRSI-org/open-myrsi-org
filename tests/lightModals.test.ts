// @vitest-environment node
// The shared dialogs on the light ground, on the BUILT css: the project's own Tailwind 4 compiler builds index.css with the
// utilities these dialogs write, and the pairs below are measured on what it ships (the redesign's trap: a colour remap passes
// tsc, eslint, vitest and the build while drawing wrong). The alert window and the rating ask are rendered (react-dom/server) so
// the pair measured is the pair each draws.
//   - the operation alert's own dim (it is no kit Modal) is the scrim: rule for rule what bg-ground/80 drew on dark, a dim on
//     light where the light ground at 80% was a white frost;
//   - every word the alert draws reads on both grounds: its header on the warn wash, the message, the stamp on the chrome, and
//     the ground on the warn fill (Acknowledge, hovered too; the beacon's glyph);
//   - the rating ask: its live word reads on the panel, and a lit star stands apart from an unlit one on both grounds (the
//     unlit star is the trace, under the mark floor on both grounds by design: each star says its count and the word says
//     the rating);
//   - the import and export dialog's and the bulk dialogs' tints: each word on the well, the well at 40% over the panel, the
//     risk at 5%, a marker's warn on its own 10% and the accent's soft wash at full and half strength.
// Killed by: the alert's dim back on the ground (a frost on light); a scrim that is not the ground on dark; a light hue, the
// well or the trace moved so a pair below falls under its floor.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { MARK_FLOOR } from '../lib/orgTheme';
import { timeBudget } from './helpers/timeBudget';

vi.mock('../contexts/AuthContext', () => ({
    useFormatDate: () => ({ prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    useAuth: () => ({ currentUser: { id: 7, roleId: 2 } }),
}));
vi.mock('../lib/audioCache', () => ({ playCachedSound: () => undefined }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => ({ rateRequest: async () => undefined, dismissRatingAsk: async () => undefined }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Jim’s Rescue' } }) }));
vi.mock('../components/shared/useDiscardQuestion', () => ({ useDiscardQuestion: () => async () => true }));

const { default: OperationAlertModal, ALERT_DIM } = await import('../components/modals/OperationAlertModal');
const { default: RateRequestModal } = await import('../components/modals/RateRequestModal');

const ROOT = join(__dirname, '..');
const CANDIDATES = ['bg-scrim/80', 'bg-ground/80', 'bg-warn/10', 'bg-warn', 'text-warn', 'text-trace', 'text-ground', 'bg-chrome'];
const LIGHT = "[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']";
const NESTED_DARK = "[data-surface='console'] [data-ground='dark']";

function blockAt(s: string, open: number): string {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === '{') depth++;
        if (s[i] === '}' && --depth === 0) return s.slice(open + 1, i);
    }
    throw new Error('unbalanced braces');
}
/** The rule a class compiles to (nested @supports included), '' when it built nothing. */
function ruleFor(built: string, cls: string): string {
    const at = built.indexOf(`.${cls.replace(/[/:]/g, (m) => `\\${m}`)} {`);
    return at < 0 ? '' : blockAt(built, built.indexOf('{', at)).replace(/\s+/g, ' ').trim();
}
/** Every innermost rule whose selector list (whitespace collapsed) is `selector`, merged in order. */
function tokensOf(built: string, selector: string): Record<string, string> {
    const out: Record<string, string> = {};
    let hits = 0;
    for (const [, sel, body] of built.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (sel.replace(/\s+/g, ' ').trim() !== selector) continue;
        hits++;
        for (const decl of body.split(';')) {
            const i = decl.indexOf(':');
            if (i >= 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
        }
    }
    expect(hits, `no rule for ${selector} in the built css`).toBeGreaterThan(0);
    return out;
}
/** `#rrggbb` or `rgb(r g b[ / a])` → [hex, alpha]. */
function colourOf(v: string): [string, number] {
    if (/^#[0-9a-f]{6}$/i.test(v)) return [v.toLowerCase(), 1];
    const m = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)$/.exec(v);
    expect(m, `not a colour: ${v}`).toBeTruthy();
    return ['#' + [m![1], m![2], m![3]].map((n) => Number(n).toString(16).padStart(2, '0')).join(''), m![4] ? Number(m![4]) : 1];
}
/** `fg` at `alpha` over the opaque `bg`, as the opaque hex the browser paints. */
function over(fg: string, bg: string, alpha: number): string {
    const ch = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [x, y] = [ch(fg), ch(bg)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}
/** CSS brightness(k) on an sRGB colour (a hovered Acknowledge brightens its fill and its word alike). */
const brighten = (h: string, k: number): string =>
    '#' + [1, 3, 5].map((i) => Math.min(255, Math.round(parseInt(h.slice(i, i + 2), 16) * k)).toString(16).padStart(2, '0')).join('');
/** Every element in `html` that carries `marker`, as its class list. */
function classesOfAll(html: string, marker: RegExp): string[][] {
    return [...html.matchAll(/<[a-z][a-z0-9]*\b[^>]*>/g)].map((m) => m[0]).filter((t) => marker.test(t))
        .map((tag) => ((/class="([^"]*)"/.exec(tag))?.[1] ?? '').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean));
}
function classesAt(html: string, marker: RegExp): string[] {
    const all = classesOfAll(html, marker);
    expect(all.length, `no element matching ${marker}`).toBeGreaterThan(0);
    return all[0];
}

type Ground = 'light' | 'dark';
let built = '';
let light: Record<string, string> = {};
let defaults: Record<string, string> = {};
let consoleDark: Record<string, string> = {};
let nestedDark: Record<string, string> = {};
/** A token on a ground as [hex, alpha] (the dark one is the console root's, else the [data-surface] default's). */
const raw = (g: Ground, token: string): [string, number] => {
    const v = g === 'light' ? light[`--sf-${token}`] : consoleDark[`--sf-${token}`] ?? defaults[`--sf-${token}`];
    return colourOf(v ?? '');
};
const hex = (g: Ground, token: string): string => raw(g, token)[0];
/** A token as painted over an opaque surface (a translucent token, the light chrome or a soft wash, laid on it). */
const on = (g: Ground, token: string, under: string, k = 1): string => {
    const [c, a] = raw(g, token);
    return over(c, under, a * k);
};
const GROUNDS: Ground[] = ['dark', 'light'];

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
    defaults = tokensOf(built, '[data-surface]');
    consoleDark = tokensOf(built, "[data-surface='console']");
    nestedDark = tokensOf(built, NESTED_DARK);
}, timeBudget(60_000));

const alert = () => renderToStaticMarkup(React.createElement(OperationAlertModal, {
    message: 'Rally at the gate.', senderName: 'Rhea', sentAt: '2026-12-08T09:30:00.000Z', onClose: () => undefined,
}));

describe('the operation alert\'s own dim is the scrim', () => {
    it('draws the scrim at 80%, never the ground: no bg-ground/NN anywhere in the window', () => {
        expect(ALERT_DIM).toBe('bg-scrim/80 backdrop-blur-xs');
        const html = alert();
        // Before it shows (the first frame) the window has no dim; it fades to ALERT_DIM (tests/opAlertModalFocus.test.tsx).
        expect(classesAt(html, /role="alertdialog"/)).toContain('bg-transparent');
        expect(html).not.toMatch(/bg-ground\/\d+/);
    });
    it('on dark it is rule for rule what bg-ground/80 drew (the scrim is the ground on every dark root)', () => {
        const scrim = ruleFor(built, 'bg-scrim/80');
        expect(scrim).toContain('color-mix(in oklab, var(--sf-scrim) 80%, transparent)');
        expect(scrim.replace(/--sf-scrim/g, '--sf-ground')).toBe(ruleFor(built, 'bg-ground/80'));
        for (const dark of [defaults, nestedDark]) expect(dark['--sf-scrim']).toBe('var(--sf-ground)');
    });
    it('on light it is a dim, not a frost: the page and a white card under it darken by more than 3:1', () => {
        const [navy, alpha] = raw('light', 'scrim');
        expect(alpha).toBeLessThan(1);
        for (const under of ['ground', 'panel']) {
            const at = hex('light', under);
            expect(contrastRatio(over(navy, at, alpha * 0.8), at), `the dim over the ${under}`).toBeGreaterThan(3);
            // the light ground at 80% (the frost the window drew) left a white card within 1.15:1 of itself
            if (under === 'panel') expect(contrastRatio(over(hex('light', 'ground'), at, 0.8), at)).toBeLessThan(1.15);
        }
    });
});

describe('every word the alert draws reads on both grounds', () => {
    it('the header\'s words on the warn wash over the panel, the message, and the stamp on the chrome', () => {
        const html = alert();
        const header = classesAt(html, /class="bg-warn\/10 /);
        expect(header).toContain('bg-warn/10');
        expect(classesAt(html, /id="operation-alert-title"/)).toContain('text-ink');
        expect(classesAt(html, /class="m-0 mt-0\.5 text-\[12px\] text-warn"/)).toContain('text-warn');
        expect(classesAt(html, /aria-label="Close"/)).toContain('text-mute');
        expect(classesAt(html, /class="m-0 text-ink text-base/)).toContain('text-ink');
        expect(classesAt(html, /class="bg-chrome /)).toContain('bg-chrome');
        expect(classesAt(html, /class="m-0 font-mono text-\[11px\] text-mute"/)).toContain('text-mute');
        for (const g of GROUNDS) {
            const panel = hex(g, 'panel');
            const head = over(hex(g, 'warn'), panel, 0.1);
            for (const w of ['ink', 'warn']) expect(contrastRatio(hex(g, w), head), `${g}: ${w} on the header`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(hex(g, 'mute'), head), `${g}: the close glyph`).toBeGreaterThanOrEqual(MARK_FLOOR);
            expect(contrastRatio(hex(g, 'ink'), panel), `${g}: the message`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(hex(g, 'mute'), on(g, 'chrome', panel)), `${g}: the stamp on the chrome`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
    it('the ground on the warn fill: Acknowledge at rest and hovered (4.5:1), the beacon\'s glyph (3:1)', () => {
        const html = alert();
        const ack = classesOfAll(html, /<button /).find((c) => c.includes('bg-warn'));
        expect(ack).toEqual(expect.arrayContaining(['bg-warn', 'text-ground', 'hover:brightness-110']));
        const beacon = classesOfAll(html, /<i /).find((c) => c.includes('fa-tower-broadcast'));
        expect(beacon).toContain('text-ground');
        for (const g of GROUNDS) {
            const [ink, fill] = [hex(g, 'ground'), hex(g, 'warn')];
            expect(contrastRatio(ink, fill), `${g}: Acknowledge`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(brighten(ink, 1.1), brighten(fill, 1.1)), `${g}: Acknowledge hovered`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(ink, fill), `${g}: the beacon`).toBeGreaterThanOrEqual(MARK_FLOOR);
        }
    });
});

describe('the rating ask: the word reads, and a lit star stands apart from an unlit one', () => {
    const ask = () => renderToStaticMarkup(React.createElement(RateRequestModal, {
        isOpen: true, onClose: () => undefined,
        request: { id: 'req-1a2b3c', serviceType: 'Medical' } as never,
    }));
    it('five named stars, unlit at the start, and the live word in the warn', () => {
        const html = ask();
        const stars = classesOfAll(html, /fa-star/);
        expect(stars).toHaveLength(5);
        for (const s of stars) expect(s).toContain('text-trace');
        for (const n of [1, 2, 3, 4, 5]) expect(html).toContain(`aria-label="${n} star${n === 1 ? '' : 's'}"`);
        expect(classesAt(html, /aria-live="polite"/)).toContain('text-warn');
    });
    it.each(GROUNDS)('%s: the word clears 4.5:1 on the panel; lit and unlit stars are 3:1 apart; an unlit star still shows', (g) => {
        const panel = hex(g, 'panel');
        expect(contrastRatio(hex(g, 'warn'), panel)).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(hex(g, 'warn'), hex(g, 'trace'))).toBeGreaterThanOrEqual(MARK_FLOOR);
        // the unlit star is the trace, under the mark floor on both grounds by design (1.7:1 dark, 1.5:1 light)
        expect(contrastRatio(hex(g, 'trace'), panel)).toBeGreaterThan(1.4);
    });
});

describe('the import and export dialog\'s and the bulk dialogs\' tints read on both grounds', () => {
    it.each(GROUNDS)('%s', (g) => {
        const panel = hex(g, 'panel');
        const well = hex(g, 'well');
        const well40 = over(well, panel, 0.4);
        const pair = (w: string, bg: string, what: string, floor = AA_BODY) =>
            expect(contrastRatio(hex(g, w), bg), `${g}: ${w} ${what}`).toBeGreaterThanOrEqual(floor);
        // the import's tallies and the rows of what changes, on the well
        for (const w of ['ink', 'ink-2', 'mute', 'ok', 'warn', 'risk']) pair(w, well, 'on the well');
        // the file contents, the preview and the progress boxes: the well at 40% over the panel
        for (const w of ['accent', 'ink', 'ink-2', 'mute', 'warn']) pair(w, well40, 'on the well at 40%');
        // the bulk dialogs' refusal box (the risk at 5%) and a picked marker (its warn on its own 10%)
        pair('ink', over(hex(g, 'risk'), panel, 0.05), 'on the risk at 5%');
        pair('warn', over(hex(g, 'warn'), panel, 0.1), 'on a picked marker');
        // the interview's ad hoc subject (the soft wash at half) and its panel chips (the soft wash)
        for (const w of ['mute', 'ink']) pair(w, on(g, 'accent-soft', panel, 0.5), 'on the soft wash at half');
        pair('ink', on(g, 'accent-soft', panel), 'on the soft wash');
        pair('accent', on(g, 'accent-soft', panel), 'on the soft wash (a glyph)', MARK_FLOOR);
    });
    it('light: the field labels (faint) read on the ad hoc subject\'s soft wash at half', () => {
        expect(contrastRatio(hex('light', 'faint'), on('light', 'accent-soft', hex('light', 'panel'), 0.5))).toBeGreaterThanOrEqual(AA_BODY);
    });
});
