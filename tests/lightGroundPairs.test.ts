// @vitest-environment node
// The light ground's pairs, on the BUILT css (the member dashboard on light; the redesign's trap: a colour remap passes tsc,
// eslint, vitest and the build while drawing wrong, so the pairs are measured on what the compiler ships).
//
// The project's own Tailwind 4 compiler builds index.css (styles/surfaces.css inside it) with the utilities the dashboard
// writes; this file reads the tokens out of that output and measures every pair the dashboard puts words on:
//   - each word utility reads its surface token (`text-ok` is var(--sf-ok)) and each wash is that token at its alpha
//     (`bg-ok/10` is color-mix(in oklab, var(--sf-ok) 10%, transparent)), so the sums below are what the browser paints;
//   - on light, every text token (the ink ladder, the status ten, the accent) clears 4.5:1 bare on the page, the band, the
//     panel, panel-2 and the well;
//   - on light, every hue clears 4.5:1 on its own wash: 10% and 15% over the page and over the panel, 10% and 12% over the
//     band, 10% over the well (a chip, a tab's count, a rail, a timeline: 321 uses in 158 files); a soft partner also on its
//     parent's washes; the accent also on `accent-soft` (the brand at .12, 301 uses);
//   - The washes light does NOT carry a word on
//   - the News and wiki callouts and the wiki's selected cell keep their dark literals and draw the status tokens on light alone;
//   - a brand fill's edge and a picked mark's ink are the brand and the ground on dark, the accent and its ink on light;
//   - the scrim: `bg-scrim/NN` is `bg-ground/NN` with the token renamed, and on dark the token is the ground itself;
//   - the dark set is held VALUE FOR VALUE in the built output (the console root, the [data-surface] defaults and the dark
//     root nested in a light one): nothing on dark moved.
// Killed by: lifting any light hue, the accent or faint by one step; a wash utility that stops reading its token; the band
// or the well moved darker; any dark value moved.

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { timeBudget } from './helpers/timeBudget';

const ROOT = join(__dirname, '..');

const HUES = ['ok', 'warn', 'warn-soft', 'risk', 'risk-soft', 'alert', 'info', 'caution', 'caution-soft', 'actor', 'accent'] as const;
const INK = ['ink', 'ink-2', 'mute', 'dim', 'faint'] as const;
const SOFT_PARENT: Record<string, string> = { 'warn-soft': 'warn', 'risk-soft': 'risk', 'caution-soft': 'caution' };
/** The washes a word sits on: [alpha %, the surface under it]. */
const WASHES: ReadonlyArray<readonly [number, 'ground' | 'panel' | 'ground-2' | 'well']> = [
    [10, 'ground'], [15, 'ground'], [10, 'panel'], [15, 'panel'], [10, 'ground-2'], [12, 'ground-2'], [10, 'well'],
];
/** The washes light does not carry a word on: most hues fall under 4.5:1 on them, so none may. */
const WASHES_REFUSED: ReadonlyArray<readonly [number, 'ground-2' | 'well']> = [[15, 'ground-2'], [15, 'well']];
const BARE = ['ground', 'ground-2', 'panel', 'panel-2', 'well'] as const;

const CANDIDATES = [
    ...HUES.flatMap((h) => [`text-${h}`, ...[10, 12, 15].map((a) => `bg-${h}/${a}`)]),
    ...INK.map((t) => `text-${t}`),
    ...BARE.map((s) => `bg-${s}`),
    'bg-accent-soft', 'border-brand-edge', 'text-pick-ink', 'bg-scrim', 'bg-scrim/75', 'bg-scrim/80', 'bg-scrim/85', 'bg-ground/75', 'bg-ground/80', 'bg-ground/85',
];

const LIGHT = "[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']";
const NESTED_DARK = "[data-surface='console'] [data-ground='dark']";

/** The body of the block whose `{` is at `open`. */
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

let built = '';
let light: Record<string, string> = {};
const hex = (token: string): string => colourOf(light[`--sf-${token}`] ?? '')[0];

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
}, timeBudget(60_000));

describe('the built utilities read the surface tokens, so the sums below are what the browser paints', () => {
    it('each word utility is its token, each wash is its token at its alpha', () => {
        for (const h of HUES) {
            expect(ruleFor(built, `text-${h}`), `text-${h}`).toContain(`color: var(--sf-${h});`);
            for (const a of [10, 12, 15]) expect(ruleFor(built, `bg-${h}/${a}`), `bg-${h}/${a}`).toContain(`color-mix(in oklab, var(--sf-${h}) ${a}%, transparent)`);
        }
        for (const t of INK) expect(ruleFor(built, `text-${t}`), `text-${t}`).toContain(`color: var(--sf-${t});`);
        for (const s of BARE) expect(ruleFor(built, `bg-${s}`), `bg-${s}`).toContain(`background-color: var(--sf-${s});`);
        expect(ruleFor(built, 'bg-accent-soft')).toContain('background-color: var(--sf-accent-soft);');
    });
    it('every light value a pair below reads is a concrete colour in the built light block', () => {
        for (const t of [...INK, ...HUES, ...BARE, 'accent-soft']) expect(light[`--sf-${t}`], t).toMatch(/^(#[0-9a-f]{6}|rgb\(\d+ \d+ \d+( \/ [\d.]+)?\))$/);
    });
});

describe('light: every text token clears 4.5:1 bare where the dashboard puts words', () => {
    it.each([...INK, ...HUES])('%s on the page, the band, the panel, panel-2 and the well', (token) => {
        for (const s of BARE) {
            const r = contrastRatio(hex(token), hex(s));
            expect(r, `${token} ${hex(token)} on ${s} ${hex(s)}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
    it('the ink ladder keeps its order on the band, its strictest ground', () => {
        const r = (t: string) => contrastRatio(hex(t), hex('ground-2'));
        for (let i = 1; i < INK.length; i++) expect(r(INK[i - 1]), `${INK[i - 1]} over ${INK[i]}`).toBeGreaterThan(r(INK[i]));
    });
});

describe('light: every hue clears 4.5:1 on its own wash (10% and 15% over the page and the panel, 10% and 12% over the band, 10% over the well)', () => {
    it.each(HUES)('%s', (token) => {
        const washers = [token, ...(SOFT_PARENT[token] ? [SOFT_PARENT[token]] : [])];
        for (const w of washers) {
            for (const [alpha, under] of WASHES) {
                const bg = over(hex(w), hex(under), alpha / 100);
                const r = contrastRatio(hex(token), bg);
                expect(r, `${token} on bg-${w}/${alpha} over ${under} (${bg}): ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
    });
    it('the accent on accent-soft (the brand at .12) over the page, the panel and the band', () => {
        const [soft, alpha] = colourOf(light['--sf-accent-soft']);
        expect(alpha).toBe(0.12);
        for (const under of ['ground', 'panel', 'ground-2']) {
            const r = contrastRatio(hex('accent'), over(soft, hex(under), alpha));
            expect(r, `accent on accent-soft over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
    it('the light ink on the fitted accent fill clears 4.5:1 too (bg-accent text-on-accent)', () => {
        expect(contrastRatio(hex('on-accent'), hex('accent'))).toBeGreaterThanOrEqual(AA_BODY);
    });
});

// A hue word on its own 15% wash over the band or the well. On light every hue but caution (and info on the well) falls under
// 4.5:1 there, so the rule is that none stands there: 12% or less on the band or the well. Measured, not assumed: a retune that
// clears them all turns this red, and the rule may then be lifted.
describe('light: the washes no hue word stands on (15% over the band and the well)', () => {
    it('on each, the status hues and the accent fall under 4.5:1 (caution alone clears both, info the well)', () => {
        for (const [alpha, under] of WASHES_REFUSED) {
            const short = HUES.filter((h) => contrastRatio(hex(h), over(hex(h), hex(under), alpha / 100)) < AA_BODY);
            const clears: readonly string[] = under === 'well' ? ['info', 'caution', 'caution-soft'] : ['caution', 'caution-soft'];
            expect(short, `${alpha}% over ${under}`).toEqual(HUES.filter((h) => !clears.includes(h)));
        }
    });
});

describe('a brand fill\'s edge and a picked mark\'s ink', () => {
    it('on light, the fitted accent and its ink, so the ring clears 3:1 off the page and the panel and the tick 4.5:1 on its fill', () => {
        expect(light['--sf-brand-edge']).toBe('var(--sf-accent)');
        expect(light['--sf-pick-ink']).toBe('var(--sf-on-accent)');
        for (const s of ['ground', 'panel']) expect(contrastRatio(hex('accent'), hex(s))).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(hex('on-accent'), hex('accent'))).toBeGreaterThanOrEqual(AA_BODY);
        // the exact console cyan the ring used to be on every ground: under 3:1 off the light page
        expect(contrastRatio(hex('brand'), hex('ground'))).toBeLessThan(3);
    });
    it('the utilities read the tokens', () => {
        expect(ruleFor(built, 'border-brand-edge')).toContain('border-color: var(--sf-brand-edge);');
        expect(ruleFor(built, 'text-pick-ink')).toContain('color: var(--sf-pick-ink);');
    });
});

// The News and wiki callouts and the wiki's selected cell: the dark look is the literal each always drew (and the landing page's
// News, which is never light, the same), the status tokens fitted for light drawing them on a light ground alone.
describe('the prose washes: dark literals held, the light ground on the tokens', () => {
    const LIGHT_SCOPE = ":where([data-ground='light'], [data-ground='light'] *):not(:where([data-ground='light'] [data-ground='dark'], [data-ground='light'] [data-ground='dark'] *))";
    /** The first rule whose selector starts at `selector` (exactly, then a space and `{`). */
    const ruleAt = (selector: string): string => {
        const at = built.indexOf(`${selector} {`);
        expect(at, `no rule for ${selector}`).toBeGreaterThan(-1);
        return blockAt(built, built.indexOf('{', at)).replace(/\s+/g, ' ').trim();
    };
    const CALLOUTS: ReadonlyArray<readonly [string, string, string]> = [
        ['callout-success', 'rgba(34, 197, 94, 0.08)', 'rgba(34, 197, 94, 0.35)'],
        ['callout-warning', 'rgba(245, 158, 11, 0.08)', 'rgba(245, 158, 11, 0.35)'],
        ['callout-danger', 'rgba(239, 68, 68, 0.08)', 'rgba(239, 68, 68, 0.35)'],
    ];
    const TOKEN: Record<string, string> = { 'callout-success': 'ok', 'callout-warning': 'warn', 'callout-danger': 'risk' };
    it.each(CALLOUTS)('.%s: the dark literal as it always drew, the token on light', (cls, wash, edge) => {
        expect(ruleAt(`.${cls}`)).toBe(`background: ${wash}; border-color: ${edge};`);
        const lit = ruleAt(`.${cls}${LIGHT_SCOPE}`);
        expect(lit).toContain(`background: color-mix(in oklab, var(--sf-${TOKEN[cls]}) 8%, transparent);`);
        expect(lit).toContain(`border-color: color-mix(in oklab, var(--sf-${TOKEN[cls]}) 35%, transparent);`);
        expect(lit).not.toContain('rgba(');
    });
    it("the wiki's selected cell: the amber literal on dark, the warn token on light", () => {
        const cell = ruleAt('.wiki-editor-content .ProseMirror-selectednode, .wiki-editor-content td.selectedCell, .wiki-editor-content th.selectedCell');
        expect(cell).toContain('background: rgba(245, 158, 11, 0.18); box-shadow: inset 0 0 0 2px rgba(245, 158, 11, 0.55);');
        expect(cell).toContain(`&${LIGHT_SCOPE} {`);
        expect(cell).toContain('background: color-mix(in oklab, var(--sf-warn) 18%, transparent);');
        expect(cell).toContain('box-shadow: inset 0 0 0 2px color-mix(in oklab, var(--sf-warn) 55%, transparent);');
    });
});

describe('the scrim', () => {
    it('bg-scrim/NN is bg-ground/NN with the token renamed, so on dark (the scrim is the ground) nothing moved', () => {
        for (const a of [75, 80, 85]) {
            const scrim = ruleFor(built, `bg-scrim/${a}`);
            expect(scrim, `bg-scrim/${a}`).toContain(`color-mix(in oklab, var(--sf-scrim) ${a}%, transparent)`);
            expect(scrim.replace(/--sf-scrim/g, '--sf-ground')).toBe(ruleFor(built, `bg-ground/${a}`));
        }
        expect(tokensOf(built, '[data-surface]')['--sf-scrim']).toBe('var(--sf-ground)');
        expect(tokensOf(built, NESTED_DARK)['--sf-scrim']).toBe('var(--sf-ground)');
    });
    it('on light it is a dim, not a frost: the page under bg-scrim/75 is darker than the page by more than 2:1', () => {
        const [navy, alpha] = colourOf(light['--sf-scrim']);
        expect(alpha).toBeLessThan(1);
        const dimmed = over(navy, hex('ground'), alpha * 0.75);
        expect(contrastRatio(dimmed, hex('ground'))).toBeGreaterThan(2);
        // a white card under it dims as well, where the old frost (the light page at 75%) left it within 1.1:1 of itself
        expect(contrastRatio(over(navy, hex('panel'), alpha * 0.75), hex('panel'))).toBeGreaterThan(2);
        expect(contrastRatio(over(hex('ground'), hex('panel'), 0.75), hex('panel'))).toBeLessThan(1.1);
    });
});

// The dark set as it shipped before the member dashboard went light, VALUE FOR VALUE, read from the built output.
describe('the dark set is held value for value in the built css', () => {
    const DARK_CONSOLE: Record<string, string> = {
        '--sf-ground': '#060a12', '--sf-ground-2': '#04070d', '--sf-chrome': '#080d18', '--sf-panel': '#0a1120', '--sf-panel-2': '#0d1424',
        '--sf-well': '#101a2c', '--sf-ghost': '#0b1220', '--sf-line': '#1a2740', '--sf-line-2': '#141f33', '--sf-line-strong': '#2a3d5c',
        '--sf-ink': '#e8eef9', '--sf-ink-2': '#c3cede', '--sf-mute': '#93a3bd', '--sf-dim': '#7086a8', '--sf-faint': '#5f7192', '--sf-trace': '#2c3d5c',
        '--sf-brand': '#4cc3f5', '--sf-brand-2': '#31b6ee', '--sf-brand-deep': '#1180c2', '--sf-brand-hover': '#7ad4f8', '--sf-on-brand': '#04121c',
        '--sf-accent': '#4cc3f5', '--sf-accent-2': '#31b6ee', '--sf-accent-deep': '#1180c2', '--sf-accent-hover': '#7ad4f8', '--sf-on-accent': '#04121c',
        '--sf-accent-soft': 'rgb(41 168 224 / 0.12)', '--sf-accent-line': 'rgb(41 168 224 / 0.4)', '--sf-accent-glow': 'rgb(41 168 224 / 0.9)',
    };
    const DARK_DEFAULTS: Record<string, string> = {
        '--sf-ok': '#34d399', '--sf-warn': '#fbbf24', '--sf-warn-soft': '#fbd876', '--sf-risk': '#f87171', '--sf-risk-soft': '#fca5a5',
        '--sf-alert': '#fb7185', '--sf-info': '#60a5fa', '--sf-caution': '#fb923c', '--sf-caution-soft': '#fdba74', '--sf-actor': '#38bdf8',
        '--sf-shadow-lift': '0 30px 70px -24px rgb(0 0 0 / 0.9)', '--sf-scrim': 'var(--sf-ground)', '--sf-on-discord': '#ffffff',
        '--sf-hush': '0.75', '--sf-second-wash': '15%', '--sf-fade': '0.7', '--sf-step-track': '35%',
        '--sf-sheen': 'var(--sf-ink)', '--sf-shade': 'var(--sf-ground)', '--sf-plate-foot': '55%', '--sf-recede': '0.6', '--sf-wash-scale': '1',
        '--sf-banner-veil': '20%', '--sf-bar-fill': '60%', '--sf-brand-edge': 'var(--sf-brand)', '--sf-pick-ink': 'var(--sf-ground)',
    };
    it('the console root', () => {
        const got = tokensOf(built, "[data-surface='console']");
        for (const [k, v] of Object.entries(DARK_CONSOLE)) expect(got[k], k).toBe(v);
    });
    it('the [data-surface] defaults', () => {
        const got = tokensOf(built, '[data-surface]');
        for (const [k, v] of Object.entries(DARK_DEFAULTS)) expect(got[k], k).toBe(v);
    });
    it('a dark root nested in a light one', () => {
        const got = tokensOf(built, NESTED_DARK);
        for (const [k, v] of Object.entries({ ...DARK_CONSOLE, ...DARK_DEFAULTS })) {
            if (k === '--sf-on-discord') continue;   // ground-independent: declared once on [data-surface]
            expect(got[k], k).toBe(v);
        }
    });
});
