import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { contrastRatio, AA_BODY, AA_UI } from '../lib/a11y';
import { hexToOklch } from '../lib/orgTheme';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The caution hue. Intelligence's six threat words are six hues; Caution, between Hostile (risk) and Watch (warn), wears a
// new STATUS hue, an orange, that no other screen wears. These read the RULES of styles/surfaces.css (comments stripped,
// CRLF-safe) and measure what the tokens give, so a value that drifts below a floor, onto warn or onto risk goes red here.
//   - the token and its soft partner are on every ground (the [data-surface] defaults, the light console ground, a dark
//     root under a light one) and exposed to Tailwind through @theme inline as var(--sf-caution*), like warn's pair;
//   - text in it clears 4.5:1 on every surface's ground and panel, light and dark, and on its own soft ground (the 10%
//     wash a chip or a rail track draws); its dot and line clear 3:1;
//   - it reads apart from warn (amber) and from risk (rose) on each ground: an OKLab distance at least the floor below, and
//     a hue angle between theirs (the step between Hostile and Watch, as 1a and 12a draw it);
//   - the dial maps tone="caution" to it;
//   - only the Intelligence kit wears it (an inventory of the caution utilities, which shrinks or stays).
// =============================================================================

const ROOT = resolve(__dirname, '..');
const css = readFileSync(join(ROOT, 'styles', 'surfaces.css'), 'utf8').replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.replace(/\s+/g, ' ').trim(), body }));
const declsOf = (body: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const decl of body.split(';')) {
        const i = decl.indexOf(':');
        if (i >= 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
    }
    return out;
};
/** Every rule with exactly this selector, merged in order. */
const block = (selector: string): Record<string, string> => {
    const hits = rules.filter((r) => r.sel === selector);
    expect(hits.length, `no rule for ${selector}`).toBeGreaterThan(0);
    return Object.assign({}, ...hits.map((r) => declsOf(r.body)));
};

const theme = block('@theme inline');
const defaults = block('[data-surface]');
const light = block("[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']");
const nestedDark = block("[data-surface='console'] [data-ground='dark']");

/** A colour `a` washed over `bg` at `alpha` (what bg-caution/10 paints), as an opaque hex. */
const wash = (a: string, bg: string, alpha: number): string => {
    const ch = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [x, y] = [ch(a), ch(bg)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
};
/** OKLab distance between two hexes. */
const deltaE = (a: string, b: string): number => {
    const [p, q] = [hexToOklch(a)!, hexToOklch(b)!];
    const lab = (o: { L: number; C: number; H: number }) => [o.L, o.C * Math.cos((o.H * Math.PI) / 180), o.C * Math.sin((o.H * Math.PI) / 180)];
    const [x, y] = [lab(p), lab(q)];
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
const hueOf = (hex: string): number => hexToOklch(hex)!.H;

/** Each ground the hue is drawn on: its own status tokens and its ground and panel. */
const GROUNDS: Array<{ name: string; tokens: Record<string, string>; ground: string; panel: string }> = [
    ...(['console', 'operator', 'landing'] as const).map((kind) => {
        const surface = block(`[data-surface='${kind}']`);
        return { name: `${kind} (dark)`, tokens: defaults, ground: surface['--sf-ground'], panel: surface['--sf-panel'] };
    }),
    { name: 'console light', tokens: light, ground: light['--sf-ground'], panel: light['--sf-panel'] },
    { name: 'dark under light', tokens: nestedDark, ground: nestedDark['--sf-ground'], panel: nestedDark['--sf-panel'] },
];

/** The least OKLab distance the orange keeps from warn and from risk on a ground. */
const APART = 0.055;

describe('the caution token (styles/surfaces.css)', () => {
    it('is exposed to Tailwind like warn\'s pair: @theme inline reads the surface tokens, never a literal', () => {
        expect(theme['--color-caution']).toBe('var(--sf-caution)');
        expect(theme['--color-caution-soft']).toBe('var(--sf-caution-soft)');
        expect(theme['--color-warn-soft']).toBe('var(--sf-warn-soft)');
    });

    it('is declared on every ground, as hex, beside warn: the dark defaults, the light console, a dark root under a light one', () => {
        for (const [where, t] of [['defaults', defaults], ['light', light], ['nested dark', nestedDark]] as const) {
            for (const k of ['--sf-caution', '--sf-caution-soft']) expect(t[k], `${where} ${k}`).toMatch(/^#[0-9a-f]{6}$/);
        }
        expect(defaults['--sf-caution']).toBe('#fb923c');
        expect(nestedDark['--sf-caution']).toBe(defaults['--sf-caution']);
        expect(nestedDark['--sf-caution-soft']).toBe(defaults['--sf-caution-soft']);
        expect(light['--sf-caution']).not.toBe(defaults['--sf-caution']);
    });

    it('text in it clears 4.5:1 on every ground and panel and on its own soft ground; its dot and line clear 3:1', () => {
        for (const g of GROUNDS) {
            const c = g.tokens['--sf-caution'];
            for (const [what, bg] of [['ground', g.ground], ['panel', g.panel], ['soft ground', wash(c, g.panel, 0.1)]] as const) {
                expect(contrastRatio(c, bg), `${g.name}: text on its ${what}`).toBeGreaterThanOrEqual(AA_BODY);
                expect(contrastRatio(c, bg), `${g.name}: a dot or line on its ${what}`).toBeGreaterThanOrEqual(AA_UI);
            }
            const soft = g.tokens['--sf-caution-soft'];
            expect(contrastRatio(soft, g.ground), `${g.name}: caution-soft on the ground`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(soft, g.panel), `${g.name}: caution-soft on the panel`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });

    it('reads apart from warn and from risk on each ground, and sits between them on the hue wheel', () => {
        for (const g of GROUNDS) {
            const [c, warn, risk] = [g.tokens['--sf-caution'], g.tokens['--sf-warn'], g.tokens['--sf-risk']];
            expect(deltaE(c, warn), `${g.name}: caution against warn`).toBeGreaterThanOrEqual(APART);
            expect(deltaE(c, risk), `${g.name}: caution against risk`).toBeGreaterThanOrEqual(APART);
            // Hostile, Caution, Watch: the orange is the step between the rose and the amber, never past either.
            expect(hueOf(c), `${g.name}: hue past risk`).toBeGreaterThan(hueOf(risk));
            expect(hueOf(c), `${g.name}: hue past warn`).toBeLessThan(hueOf(warn));
            // Not alert's rose and not the org accent.
            expect(c, g.name).not.toBe(g.tokens['--sf-alert']);
        }
    });

    it('the dial maps tone="caution" to it', () => {
        expect(block(".sf-dial[data-tone='caution']")['--sf-dial-tone']).toBe('var(--sf-caution)');
    });
});

// The orange has ONE wearer (a status hue, never a module's colour): Intelligence's Caution. Its utilities appear only in
// the Intelligence kit and Intelligence's own screens; a new file that draws with it goes red here. Killed by: adding
// `text-caution` (or bg-, border-, a dial tone="caution") to any other component.
describe('only Intelligence wears the caution hue', () => {
    const ALLOWED = new Set([
        'styles/surfaces.css',
        'components/shared/ui/surface/intelMeasure.ts',
        'components/shared/ui/surface/StandingMark.tsx',
        'components/shared/ui/surface/WindowRail.tsx',
        'components/shared/ui/surface/IntelligenceKitPreview.tsx',
        // The Intelligence directions: an advisory in the peek is Intelligence's caution; the scale's Caution band.
        'components/shared/ui/surface/SubjectChip.tsx',
        'components/shared/ui/surface/StandingScale.tsx',
        // Intelligence's word on the request surfaces (the rail's verdict panel, the CAD subject strip).
        'components/views/operations/requests/requestCautionModel.ts',
        'components/views/operations/dispatch/SubjectStrip.tsx',
    ]);
    const ALLOWED_DIRS = ['components/views/intel/'];
    const USE = /(?:^|[^\w-])(?:[\w-]+:)*(?:text|bg|border|ring|fill|stroke|outline|decoration|from|via|to|shadow|divide|caret)-caution(?:-soft)?(?![\w-])|--(?:sf|color)-caution\b|\btone=\{?["']caution["']/;
    const walk = (dir: string, out: string[]): string[] => {
        for (const name of readdirSync(dir)) {
            if (name === 'node_modules' || name.startsWith('.')) continue;
            const p = join(dir, name);
            if (statSync(p).isDirectory()) walk(p, out);
            else if (/\.(tsx?|css)$/.test(name)) out.push(p);
        }
        return out;
    };
    it('no other file draws with it', () => {
        const files = ['components', 'contexts', 'hooks', 'lib', 'styles', 'utils', 'services'].flatMap((d) => {
            try { return walk(join(ROOT, d), []); } catch { return []; }
        });
        files.push(join(ROOT, 'index.css'), join(ROOT, 'App.tsx'));
        const wearers = files
            .map((p) => relative(ROOT, p).replace(/\\/g, '/'))
            .filter((rel) => { try { return USE.test(readFileSync(join(ROOT, rel), 'utf8')); } catch { return false; } });
        const strays = wearers.filter((rel) => !ALLOWED.has(rel) && !ALLOWED_DIRS.some((d) => rel.startsWith(d)));
        expect(strays).toEqual([]);
        // The kit really wears it (the inventory is not vacuous).
        expect(wearers).toEqual(expect.arrayContaining(['styles/surfaces.css', 'components/shared/ui/surface/StandingMark.tsx', 'components/shared/ui/surface/WindowRail.tsx']));
    }, timeBudget(60_000));
});
