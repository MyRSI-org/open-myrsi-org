import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import postcss from 'postcss';
import { contrastRatio, AA_BODY } from '../lib/a11y';

// the operator's ground: a blue slate under a sky accent, on [data-surface='operator'] alone. The values are the owner's, held
// one by one; a token the owner did not list takes the console's sky, and trace sits at line-strong as the console's does.
// MyRSI's own violet is not this block's (tests/platformVoiceToken.test.ts).

const root = postcss.parse(readFileSync(join(resolve(__dirname, '..'), 'styles', 'surfaces.css'), 'utf8'));
const block = (selector: string): Record<string, string> => {
    const out: Record<string, string> = {};
    root.walkRules((r) => { if (r.selector === selector) r.walkDecls((d) => { out[d.prop] = d.value; }); });
    return out;
};
const operator = block("[data-surface='operator']");
const consoleDark = block("[data-surface='console']");
const defaults = block('[data-surface]');

const OWNERS: Record<string, string> = {
    '--sf-ground-2': '#0a1423', '--sf-chrome': '#101d30', '--sf-ground': '#15243a', '--sf-panel': '#1c2f49', '--sf-panel-2': '#192a43',
    '--sf-well': '#263e5e', '--sf-ghost': '#1f3450', '--sf-line': '#2d4767', '--sf-line-2': '#243b58', '--sf-line-strong': '#44638b',
    '--sf-ink': '#f1f6fd', '--sf-ink-2': '#d0dcec', '--sf-mute': '#a9bbd4', '--sf-dim': '#93a8c6', '--sf-faint': '#93a8c6',
    '--sf-accent': '#63ccf7', '--sf-accent-soft': 'rgb(76 195 245 / 0.16)',
};
const FROM_CONSOLE = [
    '--sf-brand', '--sf-brand-2', '--sf-brand-deep', '--sf-brand-hover', '--sf-on-brand',
    '--sf-accent-2', '--sf-accent-deep', '--sf-accent-hover', '--sf-on-accent', '--sf-accent-line', '--sf-accent-glow',
];

describe("the operator's ground", () => {
    it('is the owner\'s values, the console\'s sky for the rest of the accent and brand, and declares nothing else', () => {
        for (const [k, v] of Object.entries(OWNERS)) expect(operator[k], k).toBe(v);
        for (const k of FROM_CONSOLE) expect(operator[k], k).toBe(consoleDark[k]);
        expect(operator['--sf-trace']).toBe(operator['--sf-line-strong']);
        expect(Object.keys(operator).sort()).toEqual([...Object.keys(OWNERS), ...FROM_CONSOLE, '--sf-trace'].sort());
    });

    it('text clears 4.5:1 on the page, the band, the chrome and both panels, and so does the ink on an accent or brand fill', () => {
        const words = {
            ...Object.fromEntries(['ink', 'ink-2', 'mute', 'dim', 'faint', 'accent', 'accent-hover'].map((n) => [n, operator[`--sf-${n}`]])),
            ...Object.fromEntries(['ok', 'warn', 'warn-soft', 'risk', 'risk-soft', 'alert', 'info'].map((n) => [n, defaults[`--sf-${n}`]])),
        };
        for (const [name, fg] of Object.entries(words)) {
            for (const bg of ['ground', 'ground-2', 'chrome', 'panel', 'panel-2']) {
                expect(contrastRatio(fg, operator[`--sf-${bg}`]), `${name} on ${bg}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
        for (const fill of ['accent', 'accent-2', 'accent-hover', 'brand', 'brand-2', 'brand-hover']) {
            expect(contrastRatio(operator['--sf-on-accent'], operator[`--sf-${fill}`]), `ink on ${fill}`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });

    it('draws an empty tick box in the slate, its edge clear on every ground a list has', () => {
        const box = block("[data-surface='operator'] input[type='checkbox']:not(:checked, :indeterminate)");
        expect([box.appearance, box.background, box.border]).toEqual(['none', 'var(--sf-well)', '1px solid var(--sf-dim)']);
        for (const bg of ['ground', 'panel', 'panel-2', 'well']) expect(contrastRatio(operator['--sf-dim'], operator[`--sf-${bg}`]), bg).toBeGreaterThanOrEqual(3);
    });
});
