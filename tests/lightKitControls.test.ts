// @vitest-environment node
// The kit's controls, fields and overlays on the light ground, on the BUILT css: the project's own Tailwind 4 compiler builds
// index.css with the utilities the controls write, and the pairs below are measured on what it ships (the redesign's trap: a
// colour remap passes tsc, eslint, vitest and the build while drawing wrong).
//   - the step inside a hue (styles/surfaces.css, `--sf-hush` and `--sf-second-wash`): on dark the opacity and the alpha the
//     callers drew before, value for value (`opacity-75`, `bg-ok/15`), on the dark console and on a dark root nested in a light
//     one; on light none, and the reason: a set filter's key word (FacetMenu, ActiveChips) hushed, or a pressed status chip's
//     count (CountedFilter) on a second wash, falls under 4.5:1 there, and without the step each clears it;
//   - the dim behind a dialog (Modal, and SectionSheet through it) reads the scrim, so on dark it is what bg-ground/NN drew;
//   - the current step's ring (StepRail) is the fitted accent: a thin mark, where the exact brand is under 3:1 on the light page.
// Killed by: a light hush under 1 or a light second wash over 0%; a dark value moved; a nested dark root that forgets either;
// a utility that stops reading its token; the ring back on the brand.

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { timeBudget } from './helpers/timeBudget';

const ROOT = join(__dirname, '..');
const HUES = ['ok', 'warn', 'risk', 'alert', 'info'] as const;
const MARK = 3;

const CANDIDATES = [
    'opacity-(--sf-hush)', 'opacity-75', 'bg-ok/15',
    ...HUES.map((h) => `bg-${h}/(--sf-second-wash)`),
    'backdrop:bg-scrim/75', 'backdrop:bg-scrim/85', 'backdrop:bg-ground/75', 'backdrop:bg-ground/85',
    'border-accent', 'border-brand',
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
/** The rule a class compiles to (nested @supports included), '' when it built nothing. */
function ruleFor(built: string, cls: string): string {
    const esc = cls.replace(/[/:()]/g, (m) => `\\${m}`);
    const at = built.search(new RegExp(`\\.${esc.replace(/[\\()]/g, (m) => `\\${m}`)}(::backdrop)? \\{`));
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
const percent = (v: string): number => {
    const m = /^([\d.]+)%$/.exec(v);
    expect(m, `not a percentage: ${v}`).toBeTruthy();
    return Number(m![1]) / 100;
};

let built = '';
let light: Record<string, string> = {};
let defaults: Record<string, string> = {};
const hex = (token: string): string => colourOf(light[`--sf-${token}`] ?? '')[0];

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
    defaults = tokensOf(built, '[data-surface]');
}, timeBudget(60_000));

describe('the step inside a hue: on dark what the callers drew, value for value', () => {
    it('the utilities read the tokens', () => {
        expect(ruleFor(built, 'opacity-(--sf-hush)')).toBe('opacity: var(--sf-hush);');
        for (const h of HUES) {
            expect(ruleFor(built, `bg-${h}/(--sf-second-wash)`), h).toContain(`color-mix(in oklab, var(--sf-${h}) var(--sf-second-wash), transparent)`);
        }
    });
    it('the dark defaults and a dark root nested in a light one are the opacity and the alpha the callers wrote', () => {
        const nested = tokensOf(built, NESTED_DARK);
        for (const scope of [defaults, nested]) {
            expect(scope['--sf-hush']).toBe('0.75');
            expect(scope['--sf-second-wash']).toBe('15%');
        }
        // opacity-75 is 75%, the hush 0.75: the same opacity.
        expect(ruleFor(built, 'opacity-75')).toBe('opacity: 75%;');
        // bg-ok/(--sf-second-wash) with the dark 15% written in is bg-ok/15, rule for rule.
        expect(ruleFor(built, 'bg-ok/(--sf-second-wash)').replace('var(--sf-second-wash)', defaults['--sf-second-wash'])).toBe(ruleFor(built, 'bg-ok/15'));
    });
    it('the console root itself declares neither: the [data-surface] default stands on every dark surface', () => {
        const consoleRoot = tokensOf(built, "[data-surface='console']");
        expect(consoleRoot['--sf-hush']).toBeUndefined();
        expect(consoleRoot['--sf-second-wash']).toBeUndefined();
    });
});

describe('on light the step is none, because with it the word falls under 4.5:1', () => {
    it('the light values', () => {
        expect(light['--sf-hush']).toBe('1');
        expect(light['--sf-second-wash']).toBe('0%');
    });

    // FacetMenu and ActiveChips: a set filter is `text-accent` on `bg-accent-soft` (the brand at .12), its key word hushed.
    it('a set filter\'s key word, the fitted accent on accent-soft over the page, the panel and the band', () => {
        const [soft, alpha] = colourOf(light['--sf-accent-soft']);
        const hush = Number(light['--sf-hush']);
        for (const under of ['ground', 'panel', 'ground-2']) {
            const bg = over(soft, hex(under), alpha);
            const word = contrastRatio(over(hex('accent'), bg, hush), bg);
            expect(word, `key word over ${under}: ${word.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            const hushed = contrastRatio(over(hex('accent'), bg, 0.75), bg);
            expect(hushed, `the dark hush on light over ${under}: ${hushed.toFixed(2)}`).toBeLessThan(AA_BODY);
        }
    });

    // CountedFilter: a pressed status chip is `text-<hue>` on `bg-<hue>/15`; its count adds `bg-<hue>/(--sf-second-wash)`.
    it.each(HUES)('a pressed %s chip\'s count, on its second wash over the chip over the page and the panel', (h) => {
        const second = percent(light['--sf-second-wash']);
        for (const under of ['ground', 'panel']) {
            const chip = over(hex(h), hex(under), 0.15);
            const count = contrastRatio(hex(h), over(hex(h), chip, second));
            expect(count, `${h} count over ${under}: ${count.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            const stacked = contrastRatio(hex(h), over(hex(h), chip, 0.15));
            expect(stacked, `the dark second wash on light over ${under}: ${stacked.toFixed(2)}`).toBeLessThan(AA_BODY);
        }
    });
});

describe('the dim behind a dialog reads the scrim', () => {
    it('backdrop:bg-scrim/NN is backdrop:bg-ground/NN with the token renamed, so on dark (the scrim is the ground) nothing moved', () => {
        for (const a of [75, 85]) {
            const scrim = ruleFor(built, `backdrop:bg-scrim/${a}`);
            expect(scrim, `backdrop:bg-scrim/${a}`).toContain(`color-mix(in oklab, var(--sf-scrim) ${a}%, transparent)`);
            expect(scrim.replace(/--sf-scrim/g, '--sf-ground')).toBe(ruleFor(built, `backdrop:bg-ground/${a}`));
        }
        expect(defaults['--sf-scrim']).toBe('var(--sf-ground)');
    });
    it('on light a dialog\'s panel stands off the dimmed page, where the frost left the page as it was (1.13:1)', () => {
        const [navy, alpha] = colourOf(light['--sf-scrim']);
        for (const a of [0.75, 0.85]) {
            const dimmed = over(navy, hex('ground'), alpha * a);
            expect(contrastRatio(hex('panel'), dimmed), `/${a * 100}`).toBeGreaterThan(3);
        }
        expect(over(hex('ground'), hex('ground'), 0.75)).toBe(hex('ground'));
        expect(contrastRatio(hex('panel'), hex('ground'))).toBeLessThan(1.2);
    });
});

describe('the current step\'s ring is the fitted accent (StepRail)', () => {
    it('reads as a mark on the light page and panel, where the exact brand does not', () => {
        expect(ruleFor(built, 'border-accent')).toBe('border-color: var(--sf-accent);');
        for (const under of ['ground', 'panel']) {
            expect(contrastRatio(hex('accent'), hex(under)), `accent on ${under}`).toBeGreaterThanOrEqual(MARK);
            expect(contrastRatio(hex('brand'), hex(under)), `brand on ${under}`).toBeLessThan(MARK);
        }
    });
    it('on dark the console\'s accent is its brand, so the ring did not move there', () => {
        const consoleRoot = tokensOf(built, "[data-surface='console']");
        expect(consoleRoot['--sf-accent']).toBe(consoleRoot['--sf-brand']);
    });
});
