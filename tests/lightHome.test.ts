// @vitest-environment node
// Home and the week on the light ground, on the BUILT css: the project's own Tailwind 4 compiler builds index.css with the
// utilities these screens write, and the pairs below are measured on what it ships (the redesign's trap: a colour remap passes
// tsc, eslint, vitest and the build while drawing wrong). Home's band and the week's strip are rendered (react-dom/server) so the
// pair measured is the pair each draws.
//   - the band's veil over an org's banner is the banner-veil at its open end (20% on dark, as drawn: rule for rule what
//     to-ground/20 drew, and the stop before it 85% as drawn), 90% on light, where every word the band and Tonight draw over a
//     dark banner (the common one: space art drawn for the dark site) reads; and every org accent's light fit with it;
//   - Tonight's track and its past shade stay the page's ground (the past recedes into the page on both grounds, lighter on
//     light, darker on dark), drawn under every mark;
//   - the week's free bars are the bar-fill (60% on dark, as drawn), 70% on light, 3:1 from the well; its cells' module fills
//     stand apart from an empty cell on light as on dark (unchanged);
//   - the service icon's stored colour is fitted for a mark on light (the default sky is 2.1:1 on the white panel), as stored on
//     dark;
//   - the pairs Home, the week, Action required, Status and My reports draw on light, measured and left as they are.
// Killed by: the band's veil back on to-ground/20 or via-ground/85 (a dark banner under dark words on light); a light veil under
// 90% or a dark one other than 20%; the free bar back on bg-ok/60 or a light bar-fill under 70%; the service icon drawn as stored
// on light; a light hue, the well or the accent fit moved so a pair below falls under its floor.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { fitAccentForGround, fitColourForGround, MARK_FLOOR } from '../lib/orgTheme';
import { ACCENT_PRESETS } from '../lib/accentPresets';
import { OperationStatus, type HydratedOperation, type ServiceTypeConfig } from '../types';
import { timeBudget } from './helpers/timeBudget';

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 16, 18, 50);
const at = (hh: number, m = 0) => new Date(Date.UTC(2026, 10, 16, 0, 0) + hh * HOUR + m * 60_000).toISOString();

const h = vi.hoisted(() => ({ banner: '' as string, operations: [] as unknown[], myWatch: null as unknown }));
const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), {
    date: (iso?: string | null) => String(iso ?? '').slice(0, 10),
    time: (iso?: string | null) => String(iso ?? '').slice(11, 16),
    prefs: { timezone: 'UTC', dateFormat: 'iso_24h' },
});
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 5, name: 'Kestrel Vane', organizationId: 'org-1' }, hasPermission: () => true }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: { name: 'Lyra Org', iconUrl: '' }, publicPageConfig: { heroImageUrl: h.banner, motto: 'Always ready' } }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ myShift: null, onDutyCount: 3, dutyMode: 'watches', dutyUnknown: false, myWatch: h.myWatch, myWatchUnknown: false, refreshDuty: async () => undefined }),
}));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: h.operations }) }));
vi.mock('../hooks/useOperationsRead', () => ({ useOperationsRead: () => ({ state: 'ok' }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ viewOperationDetails: () => undefined, openWeek: () => undefined, openGovernment: () => undefined }),
}));

const { default: HomeStrip, BANNER_VEIL } = await import('../components/views/home/HomeStrip');
const { default: CommitmentsStrip, FREE_BAR } = await import('../components/views/week/CommitmentsStrip');
const { cellFillOf } = await import('../components/views/week/weekWords');
const { WEEK_KINDS } = await import('../lib/week/kinds');
const { serviceGlyph } = await import('../components/views/home/widgets/rowHelpers');

const ROOT = join(__dirname, '..');
const VIA = 'via-ground/[max(85%,var(--sf-banner-veil))]';
const TO = 'to-ground/(--sf-banner-veil)';
const CANDIDATES = [VIA, TO, 'via-ground/85', 'to-ground/20', FREE_BAR, 'bg-ok/60', 'bg-ground/75', 'bg-ground/85'];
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
    const at = built.indexOf(`.${cls.replace(/[/:[\]().,%]/g, (m) => `\\${m}`)} {`);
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
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** `fg` at `alpha` over the opaque `bg`, as the opaque hex the browser paints. */
function over(fg: string, bg: string, alpha: number): string {
    const [x, y] = [channels(fg), channels(bg)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}
/** The OKLab distance between two opaque colours (how far apart two fills read, the measure the kit's hue tests use). */
function oklabDistance(a: string, b: string): number {
    const lab = (hex: string) => {
        const [r, g, bl] = channels(hex).map((c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
        const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
        const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
        return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
    };
    const [x, y] = [lab(a), lab(b)];
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}
const percent = (v: string): number => {
    const m = /^(\d+(?:\.\d+)?)%$/.exec(v ?? '');
    expect(m, `not a percentage: ${v}`).toBeTruthy();
    return Number(m![1]) / 100;
};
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
const tokenSet = (g: Ground): Record<string, string> => (g === 'light' ? light : { ...defaults, ...consoleDark });
/** A token on a ground as [hex, alpha] (the dark one is the console root's, else the [data-surface] default's). */
const raw = (g: Ground, token: string): [string, number] => colourOf(tokenSet(g)[`--sf-${token}`] ?? '');
const hex = (g: Ground, token: string): string => raw(g, token)[0];
/** A token as painted over an opaque surface, at `k` of its own strength (a wash: `bg-ok/10` is k .1). */
const on = (g: Ground, token: string, under: string, k = 1): string => {
    const [c, a] = raw(g, token);
    return over(c, under, a * k);
};
const GROUNDS: Ground[] = ['dark', 'light'];
/** The surfaces a data colour is drawn on bare: the page, the band, the panels and the well. */
const BARE = ['ground', 'ground-2', 'panel', 'panel-2', 'well'];
const BLACK = '#000000';

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
    defaults = tokensOf(built, '[data-surface]');
    consoleDark = tokensOf(built, "[data-surface='console']");
    nestedDark = tokensOf(built, NESTED_DARK);
}, timeBudget(60_000));

const op = (over: Partial<HydratedOperation> = {}): HydratedOperation => ({
    id: 'op-1', name: 'Lantern', status: OperationStatus.Scheduled, scheduledStart: at(21), scheduledEnd: at(23, 30),
    seatSummary: { total: 8, claimed: 6, mine: null }, ...over,
} as unknown as HydratedOperation);
const vote = { key: 'bill-7', title: 'Charter amendment 7', closesAt: at(20, 50), target: { page: 'bills', record: { kind: 'bill', id: '7' } } } as unknown as Parameters<typeof HomeStrip>[0]['vote'];
const band = (banner: string) => {
    h.banner = banner;
    h.operations = [op()];
    h.myWatch = { id: 'w-1', capability: 'Dispatch', startsAt: at(22, 30), endsAt: at(25), before: null, after: null };
    return renderToStaticMarkup(React.createElement(HomeStrip, { now: NOW, vote }));
};

describe('the two tokens: the banner veil and the bar fill', () => {
    it('are what the band and the bar drew on every dark root, and 90% and 70% on light', () => {
        for (const dark of [defaults, nestedDark]) {
            expect(dark['--sf-banner-veil']).toBe('20%');
            expect(dark['--sf-bar-fill']).toBe('60%');
        }
        // the dark console root declares neither: the [data-surface] defaults stand under it
        expect(consoleDark['--sf-banner-veil']).toBeUndefined();
        expect(consoleDark['--sf-bar-fill']).toBeUndefined();
        expect(light['--sf-banner-veil']).toBe('90%');
        expect(light['--sf-bar-fill']).toBe('70%');
    });
});

describe('Home\'s band over an org\'s banner: the veil at its open end', () => {
    it('draws the banner-veil, never the dark-only stops', () => {
        expect(BANNER_VEIL).toBe(`bg-linear-to-r from-ground ${VIA} ${TO}`);
        const html = band('https://cdn.example/banner.jpg');
        expect(classesAt(html, /data-testid="band-veil"/)).toEqual(expect.arrayContaining(BANNER_VEIL.split(' ')));
        expect(html).not.toMatch(/via-ground\/85|to-ground\/20/);
    });
    it('on dark it is rule for rule what via-ground/85 and to-ground/20 drew', () => {
        const to = ruleFor(built, TO);
        expect(to).toContain('color-mix(in oklab, var(--sf-ground) var(--sf-banner-veil), transparent)');
        for (const dark of [defaults, nestedDark]) {
            expect(to.replace(/var\(--sf-banner-veil\)/g, dark['--sf-banner-veil'])).toBe(ruleFor(built, 'to-ground/20'));
            const via = ruleFor(built, VIA);
            const held = /max\(85%, var\(--sf-banner-veil\)\)/;
            expect(via).toMatch(held);
            // max(85%, 20%) is 85%: the stop as drawn
            expect(Math.max(0.85, percent(dark['--sf-banner-veil']))).toBe(0.85);
            expect(via.replace(held, '85%')).toBe(ruleFor(built, 'via-ground/85'));
        }
    });
    it('on light every word the band and Tonight draw reads over a black banner under the veil (the least, at the open end)', () => {
        const veil = percent(light['--sf-banner-veil']);
        expect(Math.max(0.85, veil)).toBe(veil);   // the stop before the open end is the veil too on light
        const under = on('light', 'ground', BLACK, veil);
        const html = band('https://cdn.example/banner.jpg');
        // The words the band draws: the org's name and the greeting (ink), the motto and the live line (ink-2), the next
        // operation's link, Tonight and Your week (the accent), the vote's close (warn), the hour labels (mute).
        for (const t of ['ink', 'ink-2', 'accent', 'warn', 'mute']) {
            expect(html, `the band draws text-${t}`).toMatch(new RegExp(`\\btext-${t}\\b`));
            expect(contrastRatio(hex('light', t), under), `${t} on a black banner under the light veil`).toBeGreaterThanOrEqual(AA_BODY);
        }
        // the separator between the live line's parts is a mark
        expect(contrastRatio(hex('light', 'dim'), under)).toBeGreaterThanOrEqual(MARK_FLOOR);
        // the duty pill (live: ink on ok at 10%; off: ink-2 on the panel at 80%)
        expect(contrastRatio(hex('light', 'ink'), on('light', 'ok', under, 0.1))).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(hex('light', 'ink-2'), on('light', 'panel', under, 0.8))).toBeGreaterThanOrEqual(AA_BODY);
        // Tonight's watch block: its words on the accent at 12% over the track (the ground at 85%) over the veil
        const watch = on('light', 'accent', on('light', 'ground', under, 0.85), 0.12);
        for (const t of ['ink', 'ink-2', 'accent']) expect(contrastRatio(hex('light', t), watch), `watch ${t}`).toBeGreaterThanOrEqual(AA_BODY);
        // without the veil (the dark stop at the open end) the same words did not read
        const bare = on('light', 'ground', BLACK, percent(defaults['--sf-banner-veil']));
        for (const t of ['ink-2', 'accent', 'warn']) expect(contrastRatio(hex('light', t), bare), t).toBeLessThan(AA_BODY);
    });
    it('every org accent\'s light fit reads over a black banner under the light veil too', () => {
        const under = on('light', 'ground', BLACK, percent(light['--sf-banner-veil']));
        for (const { hex: preset, name } of ACCENT_PRESETS) {
            const fit = fitAccentForGround(preset, 'light')!;
            expect(contrastRatio(fit.color, under), `${name} ${preset} -> ${fit.color}`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
    it('with no banner the band is the accent at 15% over the ground, and its words read on both grounds', () => {
        const html = band('');
        expect(classesAt(html, /data-testid="band-plain"/)).toEqual(expect.arrayContaining(['from-accent/15', 'via-ground', 'to-ground']));
        for (const g of GROUNDS) {
            const plain = on(g, 'accent', hex(g, 'ground'), 0.15);
            for (const t of ['ink', 'ink-2', 'accent', 'mute']) expect(contrastRatio(hex(g, t), plain), `${g} ${t}`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
});

describe('Tonight: the track and its past shade are the page\'s ground on both grounds', () => {
    it('the past is drawn first in the track, so every mark (the hour lines, the vote line, the blocks, the needle) is over it', () => {
        const html = band('https://cdn.example/banner.jpg');
        const track = html.slice(html.indexOf('data-testid="tonight-track"'));
        expect(classesAt(html, /data-testid="tonight-track"/)).toContain('bg-ground/85');
        expect(classesAt(html, /data-testid="tonight-past"/)).toContain('bg-ground/75');
        const past = track.indexOf('data-testid="tonight-past"');
        expect(past).toBeGreaterThan(0);
        for (const mark of ['data-testid="tonight-op"', 'data-testid="tonight-watch"', 'data-testid="tonight-needle"', 'bg-line-2', 'bg-warn']) {
            expect(track.indexOf(mark), mark).toBeGreaterThan(past);
        }
    });
    it('the past recedes toward the page on both grounds (darker on dark, lighter on light), never away from it', () => {
        for (const g of GROUNDS) {
            const veil = percent(tokenSet(g)['--sf-banner-veil']);
            for (const image of ['#000000', '#808080', '#ffffff']) {
                const trackOver = on(g, 'ground', on(g, 'ground', image, veil), 0.85);
                const past = on(g, 'ground', trackOver, 0.75);
                expect(oklabDistance(past, hex(g, 'ground')), `${g} ${image}`).toBeLessThanOrEqual(oklabDistance(trackOver, hex(g, 'ground')));
            }
        }
    });
});

describe('the week: the free bars and the cells', () => {
    const days = Array.from({ length: 7 }, (_, i) => ({ day: `2026-12-${String(7 + i).padStart(2, '0')}`, index: i, startsMs: Date.UTC(2026, 11, 7 + i), endsMs: Date.UTC(2026, 11, 8 + i) }));
    const cells = days.map((d, i) => ({ day: d.day, index: i, state: (i < 5 ? 'filled' : i === 5 ? 'empty' : 'unknown') as 'filled' | 'empty' | 'unknown', kind: i < 5 ? WEEK_KINDS[i] : null }));
    const strip = () => renderToStaticMarkup(React.createElement(CommitmentsStrip, {
        days, cells, zone: 'UTC', chosen: 0, today: 0, onChoose: () => undefined, free: [1, 2, 0, 1, 2, 0, 0],
    }));
    it('a declared day\'s bar is the bar-fill, never bg-ok/60', () => {
        expect(FREE_BAR).toBe('bg-ok/(--sf-bar-fill)');
        const html = strip();
        // four declared days (usually, sometimes, usually, sometimes), each one bar in the bar-fill
        expect(classesOfAll(html, /data-free-day="[12]"/).length).toBe(4);
        expect(classesOfAll(html, /class="[^"]*bg-ok\/\(--sf-bar-fill\)/).length).toBe(4);
        expect(html).not.toMatch(/bg-ok\/60/);
    });
    it('on dark it is rule for rule what bg-ok/60 drew; on both grounds the bar stands 3:1 from its well', () => {
        const rule = ruleFor(built, FREE_BAR);
        expect(rule).toContain('color-mix(in oklab, var(--sf-ok) var(--sf-bar-fill), transparent)');
        for (const dark of [defaults, nestedDark]) expect(rule.replace(/var\(--sf-bar-fill\)/g, dark['--sf-bar-fill'])).toBe(ruleFor(built, 'bg-ok/60'));
        for (const g of GROUNDS) {
            const well = hex(g, 'well');
            expect(contrastRatio(on(g, 'ok', well, percent(tokenSet(g)['--sf-bar-fill'])), well), g).toBeGreaterThanOrEqual(MARK_FLOOR);
        }
        // at the dark 60% the light bar did not
        expect(contrastRatio(on('light', 'ok', hex('light', 'well'), 0.6), hex('light', 'well'))).toBeLessThan(MARK_FLOOR);
    });
    it('a filled cell\'s module fill stands apart from an empty cell and the page on light as on dark (unchanged)', () => {
        const fills = new Set(WEEK_KINDS.map((k) => cellFillOf(k)));
        for (const fill of fills) expect(['bg-accent/40', 'bg-alert/40', 'bg-info/40', 'bg-ok/40', 'bg-warn/45']).toContain(fill);
        const least: Record<Ground, number> = { dark: Infinity, light: Infinity };
        for (const g of GROUNDS) {
            for (const fill of fills) {
                const [, hue, pct] = /^bg-([a-z]+)\/(\d+)$/.exec(fill)!;
                const cell = on(g, hue, hex(g, 'ground'), Number(pct) / 100);
                least[g] = Math.min(least[g], oklabDistance(cell, hex(g, 'well')), oklabDistance(cell, hex(g, 'ground')));
            }
        }
        // the dark ground holds them 0.18 OKLab from an empty cell at the least; light holds at least as much
        expect(least.dark).toBeGreaterThanOrEqual(0.18);
        expect(least.light).toBeGreaterThanOrEqual(0.18);
    });
});

describe('the service icon on Home\'s queue and assigned work: the stored colour fitted for a mark on light', () => {
    const types = (color: string): ServiceTypeConfig[] => [{ id: 1, name: 'Medical Evac', icon: 'fa-kit-medical', color, isActive: true } as ServiceTypeConfig];
    it('the default sky (2.1:1 on the white panel as stored) and the seeded colours clear 3:1 on every light surface', () => {
        expect(contrastRatio('#38bdf8', hex('light', 'panel'))).toBeLessThan(MARK_FLOOR);
        for (const stored of ['#38bdf8', '#f87171', '#fb923c', '#e2e8f0']) {
            const drawn = serviceGlyph(types(stored), 'Medical Evac', 'light').style?.color as string;
            for (const s of BARE) expect(contrastRatio(drawn, hex('light', s)), `${stored} -> ${drawn} on ${s}`).toBeGreaterThanOrEqual(MARK_FLOOR);
        }
    });
    it('on dark a stored colour that clears is drawn as stored, value for value; a navy picked on light is lifted', () => {
        for (const stored of ['#38bdf8', '#f87171', '#fb923c']) expect(serviceGlyph(types(stored), 'Medical Evac', 'dark')).toEqual({ icon: 'fa-kit-medical', style: { color: stored } });
        expect(serviceGlyph(types('#38bdf8'), 'Medical Evac')).toEqual({ icon: 'fa-kit-medical', style: { color: '#38bdf8' } });
        const lifted = fitColourForGround('#1f2a44', 'dark', MARK_FLOOR)!;
        expect(lifted.adjusted).toBe(true);
        expect(serviceGlyph(types('#1f2a44'), 'Medical Evac', 'dark')).toEqual({ icon: 'fa-kit-medical', style: { color: lifted.color } });
    });
});

// Measured and left as they are: each pair as the screen draws it, on light. On dark they stand where they stood (the token
// values did not move), two of them under 4.5:1 there by design: the tray's faint label (3.8:1) and an owed row's dim count (4.3:1).
describe('the pairs Home, the week, Action required, Status and My reports draw read on light', () => {
    const PAIRS: Array<[string, string, (g: Ground) => string]> = [
        // My reports: a report's glyph on its 15% tile over a warn row's 5% wash over the card; the state word on the row
        ['ok', 'a report tile over a warn row', (g) => on(g, 'ok', on(g, 'warn', hex(g, 'panel'), 0.05), 0.15)],
        ['warn', 'a report tile over a warn row', (g) => on(g, 'warn', on(g, 'warn', hex(g, 'panel'), 0.05), 0.15)],
        ['info', 'a report tile over a warn row', (g) => on(g, 'info', on(g, 'warn', hex(g, 'panel'), 0.05), 0.15)],
        ['accent', 'a report tile (accent-soft) over a warn row', (g) => on(g, 'accent-soft', on(g, 'warn', hex(g, 'panel'), 0.05))],
        ['warn', 'a warn row', (g) => on(g, 'warn', hex(g, 'panel'), 0.05)],
        ['mute', 'a warn row', (g) => on(g, 'warn', hex(g, 'panel'), 0.05)],
        // Status: a part's state word on its own row's wash
        ['warn', 'a warn part\'s row', (g) => on(g, 'warn', hex(g, 'panel'), 0.05)],
        ['risk', 'a risk part\'s row', (g) => on(g, 'risk', hex(g, 'panel'), 0.06)],
        ['dim', 'the status card\'s chrome', (g) => on(g, 'chrome', hex(g, 'panel'))],
        // The week's day card: an owed row on the accent-soft wash
        ['dim', 'an owed row', (g) => on(g, 'accent-soft', hex(g, 'panel'))],
        ['accent', 'an owed row', (g) => on(g, 'accent-soft', hex(g, 'panel'))],
        ['warn', 'an owed row (a module glyph)', (g) => on(g, 'accent-soft', hex(g, 'panel'))],
        // Home: the layout tray on the accent-soft at 40%; Start here on the accent-soft; Action required's more tile and its hover
        ['faint', 'the layout tray', (g) => on(g, 'accent-soft', hex(g, 'ground'), 0.4)],
        ['ok', 'the layout tray', (g) => on(g, 'accent-soft', hex(g, 'ground'), 0.4)],
        ['accent', 'Start here', (g) => on(g, 'accent-soft', hex(g, 'ground'))],
        ['accent', 'Action required\'s more tile', (g) => on(g, 'panel', hex(g, 'ground'), 0.6)],
        ['accent', 'Action required\'s more tile hovered', (g) => hex(g, 'ghost')],
        // A widget's hide control hovered
        ['risk', 'a widget\'s hide control hovered', (g) => on(g, 'risk', hex(g, 'panel'), 0.1)],
    ];
    it('every word clears 4.5:1 on what it stands on', () => {
        for (const [word, where, under] of PAIRS) expect(contrastRatio(hex('light', word), under('light')), `${word} on ${where}`).toBeGreaterThanOrEqual(AA_BODY);
    });
});
