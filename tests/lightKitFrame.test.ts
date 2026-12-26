// @vitest-environment node
// The kit's page frame, lists, chips and states on the light ground, on the BUILT css: the project's own Tailwind 4 compiler
// builds index.css with the utilities these parts write, and the pairs below are measured on what it ships (the redesign's trap:
// a colour remap passes tsc, eslint, vitest and the build while drawing wrong). Each part is rendered (react-dom/server) so the
// pair measured is the pair it draws.
//   - Chip's platform tone: MyRSI's word is the dark violet on dark and, on light, the deeper violet through `ground-light:` (a
//     literal on both grounds), where the dark one is under 3:1 on its own wash;
//   - a tab pill's count (TabStrip `pills`): a word one step back in the pill's hue, .8 on dark as drawn, none on light (the
//     hush, held at .8 by max()), where .8 takes it under 4.5:1;
//   - a resolved notice's fade (OwedRow): the `fade` token, .7 on dark as drawn, none on light, where .7 takes its title, detail
//     and the line that names who acted under 4.5:1;
//   - a hot queue row's tile (QueueRow) and a chip stand on the well and panel-2: each hue on its own wash there clears 4.5:1.
// Killed by: the platform word back on the dark violet alone, or the variant before its base in the sheet; a light hush under 1
// or a dark pill count other than .8; a light fade under 1 or a dark one other than .7; a tile or chip moved off its token wash.

import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { timeBudget } from './helpers/timeBudget';
import Chip from '../components/shared/ui/surface/Chip';
import TabStrip from '../components/shared/ui/surface/TabStrip';
import OwedRow from '../components/shared/ui/surface/OwedRow';
import QueueRow from '../components/shared/ui/surface/QueueRow';

const ROOT = join(__dirname, '..');
const PILL_COUNT = 'opacity-[max(0.8,var(--sf-hush))]';
const FADE = 'opacity-(--sf-fade)';

const CANDIDATES = [
    'text-platform', 'ground-light:text-platform-deep', 'bg-platform-soft',
    PILL_COUNT, 'opacity-80', FADE, 'opacity-70',
];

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
/** Where a class's rule starts in the built sheet (its selector, variants included), -1 when it built nothing. */
const ruleAt = (built: string, cls: string): number => built.search(new RegExp(`\\.${regexEscape(cssEscape(cls))}[ :{]`));
/** The rule a class compiles to (nested blocks flattened), '' when it built nothing. */
function ruleFor(built: string, cls: string): string {
    const at = ruleAt(built, cls);
    return at < 0 ? '' : blockAt(built, built.indexOf('{', at)).replace(/\s+/g, ' ').trim();
}
/** The selector a class's rule is written under, whitespace collapsed. */
const selectorOf = (built: string, cls: string): string => {
    const at = ruleAt(built, cls);
    return at < 0 ? '' : built.slice(at, built.indexOf('{', at)).replace(/\s+/g, ' ').trim();
};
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
/** The class list of the first element in `html` that carries `marker` (an attribute or a class). */
function classesAt(html: string, marker: RegExp): string[] {
    const tag = [...html.matchAll(/<[a-z]+\b[^>]*>/g)].map((m) => m[0]).find((t) => marker.test(t));
    expect(tag, `no element matching ${marker}`).toBeTruthy();
    const cls = /class="([^"]*)"/.exec(tag!);
    return (cls?.[1] ?? '').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean);
}

let built = '';
let light: Record<string, string> = {};
let defaults: Record<string, string> = {};
let nestedDark: Record<string, string> = {};
const hex = (token: string): string => colourOf(light[`--sf-${token}`] ?? '')[0];
const lightNumber = (token: string): number => Number(light[`--sf-${token}`]);

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
    defaults = tokensOf(built, '[data-surface]');
    nestedDark = tokensOf(built, NESTED_DARK);
}, timeBudget(60_000));

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

describe('Chip: the platform tone\'s word on the light ground (MyRSI\'s voice, a literal on both)', () => {
    it('every shape draws the dark violet and, inside a light root, the deeper one', () => {
        for (const ui of [
            React.createElement(Chip, { tone: 'platform' }, 'Platform'),
            React.createElement(Chip, { tone: 'platform', dot: true }, 'Platform'),
            React.createElement(Chip, { tone: 'platform', dot: true, boxed: true }, 'Platform'),
        ]) {
            const cls = classesAt(renderToStaticMarkup(ui), /class="/);
            expect(cls).toEqual(expect.arrayContaining(['text-platform', 'ground-light:text-platform-deep']));
        }
    });
    it('the built rules: a literal each, the deep one only inside the nearest light root and after its base, so it wins there', () => {
        expect(ruleFor(built, 'text-platform')).toBe('color: #a78bfa;');
        expect(ruleFor(built, 'ground-light:text-platform-deep')).toBe('color: #6d28d9;');
        expect(selectorOf(built, 'ground-light:text-platform-deep')).toContain(":where([data-ground='light'], [data-ground='light'] *):not(:where([data-ground='light'] [data-ground='dark'], [data-ground='light'] [data-ground='dark'] *))");
        expect(ruleAt(built, 'text-platform')).toBeGreaterThan(-1);
        expect(ruleAt(built, 'text-platform')).toBeLessThan(ruleAt(built, 'ground-light:text-platform-deep'));
    });
    it('on light the deep violet clears 4.5:1 on the platform\'s own wash over the page, the panel and the band; the dark one is under 3:1', () => {
        const [soft, alpha] = colourOf(/background-color: (.+);/.exec(ruleFor(built, 'bg-platform-soft'))![1]);
        for (const under of ['ground', 'panel', 'ground-2']) {
            const bg = over(soft, hex(under), alpha);
            expect(contrastRatio('#6d28d9', bg), `deep on soft over ${under}`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio('#a78bfa', bg), `dark violet on soft over ${under}`).toBeLessThan(3);
        }
    });
});

describe('TabStrip: a pill\'s count is the hush, held at .8 on dark', () => {
    const pills = (value: string) => renderToStaticMarkup(React.createElement(TabStrip, {
        'aria-label': 'Filter', variant: 'pills', value, onChange: () => undefined,
        items: [{ key: 'a', label: 'All', badge: 12 }, { key: 'b', label: 'Open', badge: 3, tone: 'ok' }],
    }));
    it('each pill\'s count wears the step, never a bare opacity', () => {
        const html = pills('a');
        const counts = [...html.matchAll(/<span class="([^"]*)">(12|3)<\/span>/g)].map((m) => m[1].split(/\s+/));
        expect(counts).toHaveLength(2);
        for (const cls of counts) {
            expect(cls).toContain(PILL_COUNT);
            expect(cls.filter((c) => /^opacity-\d+$/.test(c))).toEqual([]);
        }
    });
    it('the rule reads the hush; on dark (the hush .75) it is the .8 opacity-80 drew, on light (the hush 1) none', () => {
        const rule = ruleFor(built, PILL_COUNT);
        expect(rule.replace(/\s/g, '')).toBe('opacity:max(0.8,var(--sf-hush));');
        expect(ruleFor(built, 'opacity-80')).toBe('opacity: 80%;');
        for (const dark of [defaults, nestedDark]) expect(Math.max(0.8, Number(dark['--sf-hush']))).toBe(0.8);
        expect(Math.max(0.8, lightNumber('hush'))).toBe(1);
    });
    it('on light every pill\'s count clears 4.5:1 over the page and the panel, where .8 would not', () => {
        const step = Math.max(0.8, lightNumber('hush'));
        for (const word of ['mute', 'ok', 'warn', 'risk', 'accent']) {
            for (const under of ['ground', 'panel']) {
                const r = contrastRatio(over(hex(word), hex(under), step), hex(under));
                expect(r, `${word} count over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
        expect(contrastRatio(over(hex('ok'), hex('ground'), 0.8), hex('ground'))).toBeLessThan(AA_BODY);
        // the pressed pill: its count is the on-accent ink on the accent-2 fill
        expect(contrastRatio(over(hex('on-accent'), hex('accent-2'), step), hex('accent-2'))).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(over(hex('on-accent'), hex('accent-2'), 0.8), hex('accent-2'))).toBeLessThan(AA_BODY);
    });
});

describe('OwedRow: a resolved notice fades by the fade token, .7 on dark, none on light', () => {
    it('the resolved row wears the token; an action row is not faded', () => {
        const resolved = renderToStaticMarkup(React.createElement(OwedRow, { kind: 'resolved', title: 'A kit request', at: NOW - 3_600_000, now: NOW, resolvedBy: { name: 'Mara Voss' }, className: 'probe-row' }));
        expect(classesAt(resolved, /probe-row/)).toContain(FADE);
        expect(classesAt(resolved, /probe-row/).filter((c) => /^opacity-\d+$/.test(c))).toEqual([]);
        const action = renderToStaticMarkup(React.createElement(OwedRow, { kind: 'action', title: 'A kit request', at: NOW - 3_600_000, now: NOW, className: 'probe-row' }));
        expect(classesAt(action, /probe-row/).filter((c) => c.startsWith('opacity-'))).toEqual([]);
    });
    it('the rule reads the token; on dark it is the .7 opacity-70 drew, on every dark root; on light none', () => {
        expect(ruleFor(built, FADE)).toBe('opacity: var(--sf-fade);');
        expect(ruleFor(built, 'opacity-70')).toBe('opacity: 70%;');
        expect(defaults['--sf-fade']).toBe('0.7');
        expect(nestedDark['--sf-fade']).toBe('0.7');
        expect(tokensOf(built, "[data-surface='console']")['--sf-fade']).toBeUndefined();
        expect(light['--sf-fade']).toBe('1');
    });
    it('on light every word of a resolved row clears 4.5:1 over the page and the panel, where .7 takes them under', () => {
        const fade = lightNumber('fade');
        for (const under of ['ground', 'panel']) {
            // the title (ink-2), the detail (mute), the line that names who acted (ok), the age and NOT DELETED (faint)
            for (const word of ['ink-2', 'mute', 'ok', 'faint']) {
                const r = contrastRatio(over(hex(word), hex(under), fade), hex(under));
                expect(r, `${word} over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
            // the tile's glyph or count on its own 10% wash
            for (const hue of ['ok', 'warn', 'risk', 'info']) {
                const wash = over(hex(hue), hex(under), 0.1);
                const r = contrastRatio(over(hex(hue), hex(under), fade), over(wash, hex(under), fade));
                expect(r, `${hue} tile over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
        for (const word of ['ink-2', 'mute', 'ok']) expect(contrastRatio(over(hex(word), hex('ground'), 0.7), hex('ground')), word).toBeLessThan(AA_BODY);
    });
});

describe('a hot queue row\'s tile and a chip stand on the well and panel-2: each hue on its own wash clears 4.5:1 on light', () => {
    it('the hot row is the well and its tile the tone on its 10% wash (accent on accent-soft)', () => {
        for (const tone of ['warn', 'risk', 'info', 'accent'] as const) {
            const html = renderToStaticMarkup(React.createElement(QueueRow, { count: 4, title: 'Kit requests', tone, hot: true }));
            expect(classesAt(html, /<button/)).toContain('bg-well');
            const tile = classesAt(html, /rounded-\[9px\]/);
            expect(tile).toEqual(expect.arrayContaining(tone === 'accent' ? ['text-accent', 'bg-accent-soft'] : [`text-${tone}`, `bg-${tone}/10`]));
        }
    });
    it('each pair, measured over the well (and a chip over panel-2)', () => {
        for (const hue of ['ok', 'warn', 'risk', 'alert', 'info']) {
            for (const under of ['well', 'panel-2']) {
                const r = contrastRatio(hex(hue), over(hex(hue), hex(under), 0.1));
                expect(r, `${hue} on its 10% wash over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
        const [soft, alpha] = colourOf(light['--sf-accent-soft']);
        expect(contrastRatio(hex('accent'), over(soft, hex('well'), alpha))).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(hex('ink'), hex('well'))).toBeGreaterThanOrEqual(AA_BODY);
    });
    it('the chip\'s tone is that wash', () => {
        for (const tone of ['ok', 'warn', 'risk', 'alert', 'info'] as const) {
            expect(classesAt(renderToStaticMarkup(React.createElement(Chip, { tone }, 'Word')), /class="/)).toEqual(expect.arrayContaining([`text-${tone}`, `bg-${tone}/10`]));
        }
    });
});
