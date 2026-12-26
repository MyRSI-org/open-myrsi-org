// @vitest-environment node
// The kit's measures, charts and rails on the light ground, on the BUILT css: the project's own Tailwind 4 compiler builds
// index.css with the utilities these parts write, and the pairs below are measured on what it ships (the redesign's trap: a
// colour remap passes tsc, eslint, vitest and the build while drawing wrong). Each part is rendered (react-dom/server) so
// the pair measured is the pair it draws.
//   - a decay path's hued track (WindowRail `decay`): the step-track token, 35% on dark as drawn, 50% on light, where
//     Caution's track at 35% over the near-white well sits under the 0.045 OKLab from Watch's and Hostile's that the dark
//     grounds hold (tests/standingPalette.test.tsx holds the six on every ground);
//   - the parts that put a word on a hue's wash read on light through area 2's tokens, as they draw it: Timeline's node at
//     rest, on the row's hover and under an entry's highlight, and its time; CoverGrid's cells; WeekGrid's requested block on
//     today's column, a held block and a withheld one; Tally's open cell on its hover; CrewCard's and DivisionGrid's washes;
//   - the dark marks (a pip, a scale's score, a dial's needle) are the ink, a dark mark on light and a light one on dark: 3:1
//     against what they sit on, on both grounds.
// Killed by: a decay track back on a bare /35, the light step-track under 50% or the dark one other than 35%; a node, cell or
// block moved to a stronger wash than measured, or a word on one moved to a quieter ink; a pip, score or needle off the ink.

import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { hexToOklch } from '../lib/orgTheme';
import { timeBudget } from './helpers/timeBudget';
import WindowRail from '../components/shared/ui/surface/WindowRail';
import Timeline, { TimelineItem, type TimelineTone } from '../components/shared/ui/surface/Timeline';
import CoverGrid from '../components/shared/ui/surface/CoverGrid';
import WeekGrid from '../components/shared/ui/surface/WeekGrid';
import Tally from '../components/shared/ui/surface/Tally';
import CrewCard from '../components/shared/ui/surface/CrewCard';
import DivisionGrid from '../components/shared/ui/surface/DivisionGrid';
import ConfidencePips from '../components/shared/ui/surface/ConfidencePips';
import StandingScale from '../components/shared/ui/surface/StandingScale';

const ROOT = join(__dirname, '..');
const DECAY_HUES = ['risk', 'caution', 'warn', 'info', 'ok'] as const;
const STEP = (h: string) => `bg-${h}/(--sf-step-track)`;

const CANDIDATES = DECAY_HUES.flatMap((h) => [STEP(h), `bg-${h}/35`]);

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
/** A class as the sheet's selector writes it (Tailwind escapes these with a backslash). */
const cssEscape = (cls: string): string => cls.replace(/[/:()[\],.]/g, (m) => `\\${m}`);
const regexEscape = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** The rule a class compiles to (nested blocks flattened), '' when it built nothing. */
function ruleFor(built: string, cls: string): string {
    const at = built.search(new RegExp(`\\.${regexEscape(cssEscape(cls))}[ :{]`));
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
const deltaE = (a: string, b: string): number => {
    const lab = (h: string) => { const o = hexToOklch(h)!; return [o.L, o.C * Math.cos((o.H * Math.PI) / 180), o.C * Math.sin((o.H * Math.PI) / 180)]; };
    const [x, y] = [lab(a), lab(b)];
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
/** Every opening tag in `html` whose attributes match `marker`, as its class list. */
function classesOf(html: string, marker: RegExp): string[][] {
    return [...html.matchAll(/<[a-z]+\b[^>]*>/g)].map((m) => m[0]).filter((t) => marker.test(t))
        .map((t) => (/class="([^"]*)"/.exec(t)?.[1] ?? '').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean));
}
function classesAt(html: string, marker: RegExp): string[] {
    const all = classesOf(html, marker);
    expect(all.length, `no element matching ${marker}`).toBeGreaterThan(0);
    return all[0];
}
/** The `<prefix><token>[/<n>]` utility in a class list, as [token, alpha]; null when there is none. */
function washOf(cls: readonly string[], prefix = 'bg-'): [string, number] | null {
    for (const c of cls) {
        const m = new RegExp(`^${regexEscape(prefix)}([a-z-]+?)(?:/(\\d+))?$`).exec(c);
        if (m && m[1] !== 'transparent' && m[1] !== 'linear-to-r' && !m[1].startsWith('linear')) return [m[1], m[2] ? Number(m[2]) / 100 : 1];
    }
    return null;
}

type Ground = { name: string; tok: Record<string, string> };
let built = '';
let light: Record<string, string> = {};
let defaults: Record<string, string> = {};
let nestedDark: Record<string, string> = {};
let consoleDark: Record<string, string> = {};
let GROUNDS: Ground[] = [];

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
    defaults = tokensOf(built, '[data-surface]');
    nestedDark = tokensOf(built, NESTED_DARK);
    consoleDark = tokensOf(built, "[data-surface='console']");
    GROUNDS = [
        { name: 'dark', tok: { ...defaults, ...consoleDark } },
        { name: 'light', tok: { ...defaults, ...consoleDark, ...light } },
    ];
}, timeBudget(60_000));

const lightTok = (): Record<string, string> => GROUNDS[1].tok;
/** A token's opaque value and its own alpha on a ground. */
const tone = (tok: Record<string, string>, token: string): [string, number] => colourOf(tok[`--sf-${token}`] ?? '');
/** A token at the caller's alpha (times its own) over an opaque colour. */
const lay = (tok: Record<string, string>, token: string, alpha: number, under: string): string => {
    const [hex, own] = tone(tok, token);
    return over(hex, under, alpha * own);
};
const hexOf = (tok: Record<string, string>, token: string): string => tone(tok, token)[0];
const percent = (v: string): number => {
    expect(v, 'a percentage').toMatch(/^\d+%$/);
    return Number(v.slice(0, -1)) / 100;
};

const T0 = Date.UTC(2026, 9, 13, 10, 0, 0);
const H = 3_600_000;
const at = (ms: number) => new Date(ms).toISOString();

describe('WindowRail: a decay path\'s hued track is the step-track, 35% on dark as drawn, 50% on light', () => {
    const decay = () => renderToStaticMarkup(React.createElement(WindowRail, {
        variant: 'decay', startsAt: at(T0 + H), now: T0, label: 'x', prefs: { timezone: 'UTC' },
        segments: DECAY_HUES.map((h, i) => ({ key: `s-${h}`, label: h, endsAt: at(T0 + (i + 2) * H), tone: h })),
    }));
    it('every hued track still to come wears the token, never a bare alpha; a window\'s quiet track is as it was', () => {
        const html = decay();
        for (const h of DECAY_HUES) {
            const cls = classesAt(html, new RegExp(`data-rail-part="s-${h}"`));
            expect(cls).toContain(STEP(h));
            expect(cls.filter((c) => /^bg-[a-z]+\/\d+$/.test(c))).toEqual([]);
        }
        const windowHtml = renderToStaticMarkup(React.createElement(WindowRail, {
            startsAt: at(T0 + H), now: T0, label: 'y', segments: [{ key: 'w', label: 'Live', endsAt: at(T0 + 2 * H), tone: 'risk' }],
        }));
        expect(classesAt(windowHtml, /data-rail-part="w"/)).toContain('bg-risk/20');
    });
    it('the rule reads the token, and with the dark 35% written in it is bg-<hue>/35 rule for rule', () => {
        for (const h of DECAY_HUES) {
            const rule = ruleFor(built, STEP(h));
            expect(rule, h).toContain(`color-mix(in oklab, var(--sf-${h}) var(--sf-step-track), transparent)`);
            expect(rule.replace('var(--sf-step-track)', defaults['--sf-step-track']), h).toBe(ruleFor(built, `bg-${h}/35`));
        }
    });
    it('35% on every dark root (the defaults, the dark root nested in a light one), 50% on light; the console root declares none', () => {
        expect(defaults['--sf-step-track']).toBe('35%');
        expect(nestedDark['--sf-step-track']).toBe('35%');
        expect(consoleDark['--sf-step-track']).toBeUndefined();
        expect(light['--sf-step-track']).toBe('50%');
    });
    it('on light Caution\'s track reads apart from Watch\'s and Hostile\'s as the dark grounds hold them; at 35% it would not', () => {
        const tok = lightTok();
        const well = hexOf(tok, 'well');
        const track = (h: string, a: number) => lay(tok, h, a, well);
        const step = percent(tok['--sf-step-track']);
        expect(deltaE(track('caution', step), track('warn', step))).toBeGreaterThanOrEqual(0.045);
        expect(deltaE(track('caution', step), track('risk', step))).toBeGreaterThanOrEqual(0.045);
        expect(Math.min(deltaE(track('caution', 0.35), track('warn', 0.35)), deltaE(track('caution', 0.35), track('risk', 0.35)))).toBeLessThan(0.045);
        // and on dark the 35% holds it, as it always has
        const dark = GROUNDS[0].tok;
        const darkTrack = (h: string) => lay(dark, h, percent(dark['--sf-step-track']), hexOf(dark, 'well'));
        expect(deltaE(darkTrack('caution'), darkTrack('warn'))).toBeGreaterThanOrEqual(0.045);
        expect(deltaE(darkTrack('caution'), darkTrack('risk'))).toBeGreaterThanOrEqual(0.045);
    });
    it('a running step still stands off its own track on light (2:1 and up; the now mark draws the edge too)', () => {
        const tok = lightTok();
        const well = hexOf(tok, 'well');
        const step = percent(tok['--sf-step-track']);
        for (const h of DECAY_HUES) {
            const r = contrastRatio(hexOf(tok, h), lay(tok, h, step, well));
            expect(r, `${h} run against its track: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(2);
        }
        expect(classesAt(renderToStaticMarkup(React.createElement(WindowRail, {
            variant: 'decay', startsAt: at(T0 - H), now: T0, label: 'z', segments: [{ key: 'caution', label: 'Caution', endsAt: at(T0 + H) }],
        })), /data-rail-now/)).toContain('bg-ink');
    });
});

describe('Timeline: a node\'s word on its wash, and the time, read on light at rest, on hover and under a highlight', () => {
    const TONES: TimelineTone[] = ['neutral', 'accent', 'ok', 'warn', 'risk', 'info', 'alert'];
    const item = (t: TimelineTone) => renderToStaticMarkup(React.createElement(Timeline, {
        label: 'History',
        children: React.createElement(TimelineItem, { icon: 'fa-solid fa-medal', tone: t, time: '12 Oct', highlight: true, edge: true, children: 'An entry' }),
    }));
    it('each node, over the panel, the row\'s hover, the highlight\'s strong end and panel-2', () => {
        const tok = lightTok();
        const panel = hexOf(tok, 'panel');
        for (const t of TONES) {
            const html = item(t);
            const row = classesAt(html, /<li\b/);
            const hover = washOf(row, 'hover:bg-')!;
            const highlight = washOf(row, 'from-')!;
            expect(hover, 'the row\'s hover').toEqual(['ghost', 0.6]);
            expect(highlight, 'the highlight\'s strong end').toEqual(['warn', 0.1]);
            const node = classesAt(html, /data-timeline-node=/);
            const word = (node.find((c) => /^text-[a-z]/.test(c)) ?? '').slice(5);
            expect(word, `${t}: the node's word`).toMatch(/^[a-z]/);
            const [wash, alpha] = washOf(node)!;
            const unders: Array<[string, string]> = [
                ['panel', panel],
                ['hover', lay(tok, hover[0], hover[1], panel)],
                ['highlight', lay(tok, highlight[0], highlight[1], panel)],
                ['panel-2', hexOf(tok, 'panel-2')],
            ];
            for (const [name, under] of unders) {
                const r = contrastRatio(hexOf(tok, word), lay(tok, wash, alpha, under));
                expect(r, `${t}: ${word} on ${wash}/${alpha} over ${name}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
    });
    it('the time (faint) over the panel, the hover and the highlight', () => {
        const tok = lightTok();
        const panel = hexOf(tok, 'panel');
        const time = classesOf(item('ok'), /class="[^"]*text-faint/);
        expect(time.length).toBe(1);
        for (const under of [panel, lay(tok, 'ghost', 0.6, panel), lay(tok, 'warn', 0.1, panel)]) {
            expect(contrastRatio(hexOf(tok, 'faint'), under)).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
});

describe('CoverGrid: a cell\'s word on its wash reads on light, in its panel and on the page', () => {
    const html = () => renderToStaticMarkup(React.createElement(CoverGrid, {
        days: ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25'],
        zone: 'Europe/London', caption: 'Cover',
        lines: [{ key: 'med', label: 'Medical', window: '19:00 to 23:00', cells: [
            { state: 'gap', onTake: () => undefined }, { state: 'gap' },
            { state: 'covered', you: true, onDrop: () => undefined }, { state: 'covered', you: true },
            { state: 'covered', holder: 'Mara Voss' }, { state: 'not-run' }, { state: 'not-run' },
        ] }],
    }));
    it('Nobody yet (risk on its wash and its hover), You (warn), a holder (ink-2 on ok)', () => {
        const tok = lightTok();
        const out = html();
        const take = classesAt(out, /aria-label="Take /);
        const drop = classesAt(out, /aria-label="Drop /);
        const held = classesOf(out, /class="[^"]*bg-ok\/10/);
        expect(held.length).toBe(1);
        const pairs: Array<[string, [string, number]]> = [
            ['risk', washOf(take)!], ['risk', washOf(take, 'hover:bg-')!], ['warn', washOf(drop)!], ['ink-2', washOf(held[0])!],
        ];
        expect(pairs.map(([, w]) => w)).toEqual([['risk', 0.1], ['risk', 0.15], ['warn', 0.1], ['ok', 0.1]]);
        for (const under of ['panel', 'ground']) {
            for (const [word, [wash, alpha]] of pairs) {
                const r = contrastRatio(hexOf(tok, word), lay(tok, wash, alpha, hexOf(tok, under)));
                expect(r, `${word} on ${wash}/${alpha} over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
    });
});

describe('WeekGrid: a requested block on today\'s column, a held block and a withheld one read on light', () => {
    const html = () => renderToStaticMarkup(React.createElement(WeekGrid, {
        weekStart: new Date(2026, 9, 12), caption: 'Hull bookings', todayIndex: 0,
        rows: [{ key: 'r', label: 'Rusted Crown', name: 'Rusted Crown' }],
        blocks: (['requested', 'held', 'withheld'] as const).map((state, i) => ({
            key: state, row: 'r', state, label: state,
            startsAt: new Date(2026, 9, 12 + i * 2, 9).toISOString(), endsAt: new Date(2026, 9, 12 + i * 2, 18).toISOString(),
        })),
    }));
    it('each block\'s word on its own fill, today\'s wash under the requested one', () => {
        const tok = lightTok();
        const out = html();
        const panel = hexOf(tok, 'panel');
        const today = classesOf(out, /role="gridcell"/).find((c) => c.includes('bg-accent-soft/25'));
        expect(today, 'today\'s column').toBeTruthy();
        const todayUnder = lay(tok, 'accent-soft', 0.25, panel);
        const requested = classesAt(out, /data-block-state="requested"/);
        expect(requested).toEqual(expect.arrayContaining(['bg-accent-soft', 'text-accent']));
        expect(contrastRatio(hexOf(tok, 'accent'), lay(tok, 'accent-soft', 1, todayUnder))).toBeGreaterThanOrEqual(AA_BODY);
        expect(classesAt(out, /data-block-state="held"/)).toEqual(expect.arrayContaining(['bg-accent', 'text-on-accent']));
        expect(contrastRatio(hexOf(tok, 'on-accent'), hexOf(tok, 'accent'))).toBeGreaterThanOrEqual(AA_BODY);
        // withheld: faint on the well (its hatch is a 1px line in seven: 4.0:1 under the word on light, 3.0:1 on dark)
        expect(classesAt(out, /data-block-state="withheld"/)).toEqual(expect.arrayContaining(['bg-well', 'text-faint']));
        expect(contrastRatio(hexOf(tok, 'faint'), hexOf(tok, 'well'))).toBeGreaterThanOrEqual(AA_BODY);
    });
});

describe('Tally, CrewCard and DivisionGrid: words on their washes read on light, in the panel they stand in', () => {
    it('Tally\'s open cell on its hover: the label (faint) and the figure in its hue', () => {
        const tok = lightTok();
        const out = renderToStaticMarkup(React.createElement(Tally, {
            layout: 'cells', items: [{ key: 'late', label: 'Late', value: 2, tone: 'warn', onSelect: () => undefined }, { key: 'ok', label: 'On time', value: 9, tone: 'ok' }],
        }));
        const cell = classesOf(out, /class="[^"]*hover:bg-well\/50/);
        expect(cell.length).toBe(1);
        const under = lay(tok, 'well', 0.5, hexOf(tok, 'panel'));
        for (const word of ['faint', 'warn', 'ok', 'risk', 'mute', 'ink']) expect(contrastRatio(hexOf(tok, word), under), word).toBeGreaterThanOrEqual(AA_BODY);
    });
    it('CrewCard tasked and free: the name, its facts (dim) and its state word on the card\'s wash', () => {
        const tok = lightTok();
        const panel = hexOf(tok, 'panel');
        for (const [state, word] of [['tasked', 'warn'], ['free', 'ok']] as const) {
            const out = renderToStaticMarkup(React.createElement(CrewCard, { kind: 'crew', name: 'Medic 1', crewCount: 3, hull: 'Cutlass', state, taskedOn: 'Req #4471' }));
            const [wash, alpha] = washOf(classesAt(out, /data-crew-card=/))!;
            expect(wash).toBe(word);
            const under = lay(tok, wash, alpha, panel);
            for (const ink of ['ink', 'ink-2', 'dim', word]) {
                const r = contrastRatio(hexOf(tok, ink), under);
                expect(r, `${state}: ${ink} on ${wash}/${alpha}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
    });
    it('DivisionGrid For and Against: the office, the holder (faint) and the word on the cell\'s wash', () => {
        const tok = lightTok();
        const out = renderToStaticMarkup(React.createElement(DivisionGrid, { label: 'The division', summary: false, seats: [
            { key: 'a', office: 'Seat 1', holder: 'Mara Voss', vote: 'for' }, { key: 'b', office: 'Seat 2', holder: 'Ade Kim', vote: 'against' },
        ] }));
        for (const [cell, word] of [['for', 'ok'], ['against', 'risk']] as const) {
            const [wash, alpha] = washOf(classesAt(out, new RegExp(`data-cell="${cell}"`)))!;
            expect(wash).toBe(word);
            const under = lay(tok, wash, alpha, hexOf(tok, 'panel'));
            for (const ink of ['ink', 'faint', word]) {
                const r = contrastRatio(hexOf(tok, ink), under);
                expect(r, `${cell}: ${ink} on ${wash}/${alpha}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
    });
});

describe('the dark marks: a pip, a scale\'s score and a dial\'s needle are the ink, 3:1 against what they sit on, both grounds', () => {
    it('a pip on against off, a score on the scale\'s rule, a needle on the panel', () => {
        const pips = renderToStaticMarkup(React.createElement(ConfidencePips, { step: 'single_source' }));
        expect(classesAt(pips, /data-pip="on"/)).toContain('bg-ink');
        expect(classesAt(pips, /data-pip="off"/)).toContain('bg-line-strong');
        const scale = renderToStaticMarkup(React.createElement(StandingScale, { score: 4 }));
        expect(classesAt(scale, /data-scale-score/)).toContain('bg-ink');
        expect(built.replace(/\s+/g, ' ')).toMatch(/\.sf-dial-needle::after \{[^}]*background: var\(--sf-ink\)/);
        for (const g of GROUNDS) {
            expect(contrastRatio(hexOf(g.tok, 'ink'), hexOf(g.tok, 'line-strong')), `${g.name}: ink on line-strong`).toBeGreaterThanOrEqual(3);
            expect(contrastRatio(hexOf(g.tok, 'ink'), hexOf(g.tok, 'panel')), `${g.name}: ink on the panel`).toBeGreaterThanOrEqual(3);
        }
    });
});
