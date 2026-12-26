import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { accentSurfaceVars, oklchToHex, hexToOklch } from '../lib/orgTheme';

// =============================================================================
// The console's LIGHT ground and the per-surface status hues. These read the CSS RULES of
// styles/surfaces.css (comments stripped, CRLF-safe) and compute the contrast the tokens
// actually give, so a hand-edit that lowers a hue below the floor goes red here, not in a
// screenshot. What is pinned.
//   - the light block exists under BOTH selector shapes (the attribute on the console root, and
//     on a descendant root) and flips color-scheme to light;
//   - every text token on light (ink, ink-2, mute, dim, faint; the status five and the two soft
//     partners; the fitted accent and its ink) clears 4.5:1 on the light GROUND and on the PANEL;
//   - the dark defaults are the pack's values, VALUE FOR VALUE — nothing on dark changed when the
//     status hues became per-surface (the @theme aliases now read var(--sf-ok) …);
//   - each dark surface's brand five equal its accent five (brand = accent until an org themes);
//   - the light default brand is the console cyan EXACT and the light default accent is that cyan
//     as lib/orgTheme.ts fits it — the stylesheet and the bridge cannot disagree;
//   - --shadow-lift reads a per-surface token and the light ground's is not a black smear;
//   - the ink on a Discord fill is a GROUND-INDEPENDENT token that clears the floor on
//     blurple, which `text-ink` did on neither ground; and a DARK root beneath a light one
//     re-scopes the console dark set VALUE FOR VALUE.
// =============================================================================

const css = readFileSync(resolve(__dirname, '..', 'styles', 'surfaces.css'), 'utf8')
    .replace(/\r/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the FIRST rule whose selector list matches `selector` exactly (whitespace-collapsed). */
function block(selector: string): Record<string, string> {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
    const hit = rules.find(([, sel]) => sel.replace(/\s+/g, ' ').trim() === selector);
    expect(hit, `no rule for ${selector}`).toBeTruthy();
    const out: Record<string, string> = {};
    for (const decl of hit![2].split(';')) {
        const i = decl.indexOf(':');
        if (i < 0) continue;
        out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
    }
    return out;
}

/** Every declaration of every `[data-surface]` rule (there are several), merged. */
function surfaceDefaults(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (sel.replace(/\s+/g, ' ').trim() !== '[data-surface]') continue;
        for (const decl of body.split(';')) {
            const i = decl.indexOf(':');
            if (i >= 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
        }
    }
    return out;
}

const LIGHT_SELECTOR = "[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']";
const light = block(LIGHT_SELECTOR);
const consoleDark = block("[data-surface='console']");
const theme = block('@theme inline');
const defaults = surfaceDefaults();

/** `rgb(r g b / a)` or `#rrggbb` → the opaque hex (alpha ignored — a hairline is not text). */
const toHex = (v: string): string => {
    const m = /^rgb\((\d+) (\d+) (\d+)/.exec(v);
    if (m) return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
    return v;
};
/** OKLab distance between two hexes. */
const oklabDistance = (a: string, b: string): number => {
    const lab = (hex: string) => { const o = hexToOklch(hex)!; return [o.L, o.C * Math.cos((o.H * Math.PI) / 180), o.C * Math.sin((o.H * Math.PI) / 180)]; };
    const [x, y] = [lab(a), lab(b)];
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
const oklchToRendered = (v: string): string => {
    const m = /^oklch\(([\d.]+)% ([\d.]+) ([\d.]+)/.exec(v);
    return m ? oklchToHex(Number(m[1]) / 100, Number(m[2]), Number(m[3])) : v;
};

const TEXT_TOKENS = ['--sf-ink', '--sf-ink-2', '--sf-mute', '--sf-dim', '--sf-faint', '--sf-accent', '--sf-ok', '--sf-warn', '--sf-warn-soft', '--sf-risk', '--sf-risk-soft', '--sf-alert', '--sf-info', '--sf-caution', '--sf-caution-soft', '--sf-actor'];
// The org-as-actor cyan (Marketplace 1o, shared with Alliances) is a fixed hue that rides with them on every ground too,
// though it names no state (tests/kitMarketplace.test.tsx holds its contrast and its one wearer).
const STATUS = ['--sf-ok', '--sf-warn', '--sf-warn-soft', '--sf-risk', '--sf-risk-soft', '--sf-alert', '--sf-info', '--sf-caution', '--sf-caution-soft', '--sf-actor'];
// The step a word or a wash takes inside its own hue: on dark the opacity and the alpha the callers drew; none on light
// (tests/lightKitControls.test.ts holds the values and the pairs). With it, the fade of a record done and kept in view (the
// page frame on light): .7 on dark, none on light (tests/lightKitFrame.test.ts); and the strength of a hued step still to come
// on a decay path: 35% on dark, 50% on light (tests/lightKitMeasures.test.ts).
const HUE_STEP = ['--sf-hush', '--sf-second-wash', '--sf-fade', '--sf-step-track'];
// A small drawn object's light and shade (an award ribbon's sheen): the ink and the ground on dark, white and a navy on light
// (tests/lightKitModuleParts.test.ts holds the values and the ribbon).
const SHEEN = ['--sf-sheen', '--sf-shade'];
// A hued plate's foot and a row stepped back (an award ribbon's preview, an off-duty member in a picker): 55% and .6 on dark,
// 90% and none on light (tests/lightShell.test.ts holds the values and the pairs).
const SHELL_STEP = ['--sf-plate-foot', '--sf-recede'];
// A wash that other washes and inks stand on (an emergency message's band, its pills and the takeover's glow, the closed
// page's late box): times one on dark, half on light (tests/lightBanners.test.ts holds the pairs).
const BANNER_STEP = ['--sf-wash-scale'];
// An org's banner under words and a bar whose length is the reading (the band's veil at its open end, the week's free bars): 20% and
// 60% on dark, 90% and 70% on light (tests/lightHome.test.ts holds the values and the pairs).
const HOME_STEP = ['--sf-banner-veil', '--sf-bar-fill'];
// A brand fill's edge and a picked mark's ink (the rail's current dot, a chosen tick): the brand and the ground on dark, value for
// value, the fitted accent and its ink on light (tests/lightGroundPairs.test.ts holds the pairs).
const FILL_STEP = ['--sf-brand-edge', '--sf-pick-ink'];
// A drop shadow drawn black (a dropdown, a docked bar, the board's drawer): times one on dark, a fifth on light
// (tests/lightDropShadow.test.ts holds the values and the callers).
const DROP_STEP = ['--sf-drop-scale'];
const BRAND_TO_ACCENT: Array<[string, string]> = [
    ['--sf-brand', '--sf-accent'], ['--sf-brand-2', '--sf-accent-2'], ['--sf-brand-deep', '--sf-accent-deep'],
    ['--sf-brand-hover', '--sf-accent-hover'], ['--sf-on-brand', '--sf-on-accent'],
];

describe('the light console ground (styles/surfaces.css)', () => {
    it('is declared once, under both selector shapes, and flips color-scheme to light', () => {
        expect(css.split(LIGHT_SELECTOR.replace(', ', ',\n')).length).toBe(2);
        expect(light['color-scheme']).toBe('light');
        expect(light['--sf-ground']).toBe('#eef1f6');
        expect(light['--sf-panel']).toBe('#ffffff');
    });
    it('every text token clears 4.5:1 on the light GROUND and on the light PANEL', () => {
        for (const token of TEXT_TOKENS) {
            const hex = toHex(light[token]);
            expect(hex, token).toMatch(/^#[0-9a-f]{6}$/);
            expect(contrastRatio(hex, light['--sf-ground']), `${token} ${hex} on the ground`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(hex, light['--sf-panel']), `${token} ${hex} on the panel`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
    // Light Watch moved to #855d00 so it reads apart from light Caution (#a04d08 was 0.062 from it, both burnt orange). Warn and
    // its soft partner each keep at least 0.1 OKLab from caution on this ground. Warn deepened to clear its own wash on the band
    // and turned 2° toward yellow, caution deepened, and the 0.1 still holds.
    it('light warn is #7b5800, and warn and warn-soft each sit at least 0.1 OKLab from caution', () => {
        expect(light['--sf-warn']).toBe('#7b5800');
        for (const t of ['--sf-warn', '--sf-warn-soft']) {
            expect(oklabDistance(light[t], light['--sf-caution']), `${t} ${light[t]} against caution`).toBeGreaterThanOrEqual(0.1);
        }
    });
    it('the ink ladder keeps its order (ink > ink-2 > mute > dim > faint) so the tiers stay tiers', () => {
        const r = (t: string) => contrastRatio(light[t], light['--sf-ground']);
        expect(r('--sf-ink')).toBeGreaterThan(r('--sf-ink-2'));
        expect(r('--sf-ink-2')).toBeGreaterThan(r('--sf-mute'));
        expect(r('--sf-mute')).toBeGreaterThan(r('--sf-dim'));
        expect(r('--sf-dim')).toBeGreaterThan(r('--sf-faint'));
    });
    it('the ink on the light brand and on the light accent clears 4.5:1 over what it sits on', () => {
        expect(contrastRatio(light['--sf-on-brand'], light['--sf-brand'])).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(light['--sf-on-accent'], light['--sf-accent'])).toBeGreaterThanOrEqual(AA_BODY);
    });
    it('the default brand is the console cyan EXACT and the default accent is that cyan as lib/orgTheme.ts fits it for light', () => {
        expect(light['--sf-brand']).toBe(consoleDark['--sf-accent']);
        const bridge = accentSurfaceVars(consoleDark['--sf-accent'], 'light')!;
        for (const [k, v] of Object.entries(bridge)) {
            if (k === '--sf-on-brand' || k === '--sf-on-accent') { expect(light[k], k).toBe(v); continue; }
            // the stylesheet spells hex / rgb(); the bridge spells oklch() of the same sRGB colour
            expect(toHex(light[k]), k).toBe(oklchToRendered(v));
        }
        // the light hairline follows the FITTED accent, the wash and glow the brand
        expect(light['--sf-accent']).toBe('#006587');
        expect(light['--sf-accent-line']).toMatch(/^rgb\(0 101 135 \/ 0\.4\)$/);
        expect(light['--sf-accent-soft']).toMatch(/^rgb\(76 195 245 \/ 0\.12\)$/);
    });
    it('the lift shadow is per surface and the light one is not a black smear', () => {
        expect(theme['--shadow-lift']).toBe('var(--sf-shadow-lift)');
        expect(defaults['--sf-shadow-lift']).toBe('0 30px 70px -24px rgb(0 0 0 / 0.9)');
        expect(light['--sf-shadow-lift']).toMatch(/^0 30px 70px -24px rgb\(15 23 42 \/ 0\.1[0-9]*\)$/);
    });
});

describe('the status hues are per surface and nothing on dark changed', () => {
    it('the @theme aliases read the surface tokens, and the defaults are the pack values, VALUE FOR VALUE', () => {
        for (const [alias, token] of [['--color-ok', '--sf-ok'], ['--color-warn', '--sf-warn'], ['--color-warn-soft', '--sf-warn-soft'], ['--color-risk', '--sf-risk'], ['--color-risk-soft', '--sf-risk-soft'], ['--color-alert', '--sf-alert'], ['--color-info', '--sf-info'], ['--color-caution', '--sf-caution'], ['--color-caution-soft', '--sf-caution-soft']]) {
            expect(theme[alias], alias).toBe(`var(${token})`);
        }
        expect(defaults['--sf-ok']).toBe('#34d399');
        expect(defaults['--sf-warn']).toBe('#fbbf24');
        expect(defaults['--sf-warn-soft']).toBe('#fbd876');
        expect(defaults['--sf-risk']).toBe('#f87171');
        expect(defaults['--sf-risk-soft']).toBe('#fca5a5');
        expect(defaults['--sf-alert']).toBe('#fb7185');
        expect(defaults['--sf-info']).toBe('#60a5fa');
        expect(defaults['--sf-caution']).toBe('#fb923c');
        expect(defaults['--sf-caution-soft']).toBe('#fdba74');
    });
    it('the light status nine are re-tuned (not the dark literals) and none of them is the light accent', () => {
        for (const token of STATUS) {
            expect(light[token], token).not.toBe(defaults[token]);
            expect(light[token], token).not.toBe(light['--sf-accent']);
        }
    });
    it('the dark console set is untouched value for value and gains a brand five equal to its accent five', () => {
        const expected: Record<string, string> = {
            '--sf-ground': '#060a12', '--sf-ground-2': '#04070d', '--sf-chrome': '#080d18', '--sf-panel': '#0a1120', '--sf-panel-2': '#0d1424',
            '--sf-well': '#101a2c', '--sf-ghost': '#0b1220', '--sf-line': '#1a2740', '--sf-line-2': '#141f33', '--sf-line-strong': '#2a3d5c',
            '--sf-ink': '#e8eef9', '--sf-ink-2': '#c3cede', '--sf-mute': '#93a3bd', '--sf-dim': '#7086a8', '--sf-faint': '#5f7192', '--sf-trace': '#2c3d5c',
            '--sf-accent': '#4cc3f5', '--sf-accent-2': '#31b6ee', '--sf-accent-deep': '#1180c2', '--sf-accent-hover': '#7ad4f8', '--sf-on-accent': '#04121c',
            '--sf-accent-soft': 'rgb(41 168 224 / 0.12)', '--sf-accent-line': 'rgb(41 168 224 / 0.4)', '--sf-accent-glow': 'rgb(41 168 224 / 0.9)',
        };
        for (const [k, v] of Object.entries(expected)) expect(consoleDark[k], k).toBe(v);
        for (const kind of ['console', 'operator', 'landing']) {
            const surface = block(`[data-surface='${kind}']`);
            for (const [brand, accent] of BRAND_TO_ACCENT) {
                // the operator's accent is a step lighter than its brand for its lighter slate (tests/operatorGround.test.ts).
                if (kind === 'operator' && brand === '--sf-brand') continue;
                expect(surface[brand], `${kind} ${brand}`).toBe(surface[accent]);
            }
        }
    });
    it('the @theme inline block exposes the brand utilities', () => {
        for (const [alias, token] of [['--color-brand', '--sf-brand'], ['--color-brand-2', '--sf-brand-2'], ['--color-brand-deep', '--sf-brand-deep'], ['--color-brand-hover', '--sf-brand-hover'], ['--color-on-brand', '--sf-on-brand']]) {
            expect(theme[alias], alias).toBe(`var(${token})`);
        }
    });
});

// Killed by: dropping `--sf-on-discord` from [data-surface]; pointing it at var(--sf-ink) (the
// pre-fold pairing); re-tuning it in the light block; or lowering it below the floor on blurple.
describe('the ink on a Discord fill is its own, ground-independent token', () => {
    const discord = theme['--color-discord'];

    it('bg-discord is the one fixed brand literal, and text-on-discord reads a surface token declared on every [data-surface]', () => {
        expect(discord).toMatch(/^#[0-9a-f]{6}$/);
        expect(theme['--color-on-discord']).toBe('var(--sf-on-discord)');
        expect(defaults['--sf-on-discord']).toBe('#ffffff');
    });
    it('the ink clears 4.5:1 on the Discord fill, which text-ink does on NEITHER ground — the reason the token exists', () => {
        expect(contrastRatio(defaults['--sf-on-discord'], discord)).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(consoleDark['--sf-ink'], discord)).toBeLessThan(AA_BODY);   // 3.95 on dark
        expect(contrastRatio(light['--sf-ink'], discord)).toBeLessThan(AA_BODY);         // 3.79 on light
    });
    it('is ground-independent: the light block does not re-tune it (the fill it sits on never changes)', () => {
        expect(light['--sf-on-discord']).toBeUndefined();
    });
});

// Killed by: deleting the block; changing any one of its values (the console dark set, the
// status nine or the shadow) so a nested dark root differs from the console root; dropping the
// color-scheme flip; or adding a token the console root does not carry.
describe('a DARK root beneath a light one re-scopes the console dark set, value for value', () => {
    const NESTED_DARK_SELECTOR = "[data-surface='console'] [data-ground='dark']";
    // Looked up INSIDE the tests (not at collection time) so a deleted block fails a NAMED test
    // — `block()` asserts the rule exists, and a collection-time throw reads as a broken suite.
    const nestedDark = (): Record<string, string> => block(NESTED_DARK_SELECTOR);

    it('is declared once, in the descendant shape only (on the console root itself dark is the default), and flips color-scheme back to dark', () => {
        expect(css.split(NESTED_DARK_SELECTOR).length).toBe(2);
        expect(nestedDark()['color-scheme']).toBe('dark');
    });
    it('every token of [data-surface=console] — the 16 ground-side names and the brand/accent thirteen — is repeated VALUE FOR VALUE', () => {
        const consoleKeys = Object.keys(consoleDark);
        expect(consoleKeys.length).toBe(29);
        const nested = nestedDark();
        for (const k of consoleKeys) expect(nested[k], k).toBe(consoleDark[k]);
    });
    it('the status nine, the lift shadow, the scrim, the step inside a hue, the sheen, the plate foot, the recede, the wash scale, the banner veil and the bar fill are the [data-surface] defaults, value for value', () => {
        const nested = nestedDark();
        for (const k of [...STATUS, '--sf-shadow-lift', '--sf-scrim', ...HUE_STEP, ...SHEEN, ...SHELL_STEP, ...BANNER_STEP, ...HOME_STEP, ...FILL_STEP, ...DROP_STEP]) expect(nested[k], k).toBe(defaults[k]);
    });
    it('carries nothing else — exactly the console set + the status nine + the shadow + the scrim + the step + the sheen + the plate foot + the recede + the wash scale + the banner veil + the bar fill + color-scheme', () => {
        const expectedKeys = new Set([...Object.keys(consoleDark), ...STATUS, '--sf-shadow-lift', '--sf-scrim', ...HUE_STEP, ...SHEEN, ...SHELL_STEP, ...BANNER_STEP, ...HOME_STEP, ...FILL_STEP, ...DROP_STEP, 'color-scheme']);
        expect(new Set(Object.keys(nestedDark()))).toEqual(expectedKeys);
    });
    it('the light block and the nested dark block re-scope the SAME names (a token one flips and the other forgets would leak through)', () => {
        const lightKeys = new Set(Object.keys(light));
        const darkKeys = new Set(Object.keys(nestedDark()));
        expect(darkKeys).toEqual(lightKeys);
    });
});

// Killed by: dropping the scrim from @theme inline or from any ground; declaring the dark one as a literal (the landing's
// ground differs from the console's, so only the ground itself is value for value); making the light one opaque (a frost);
// or a light dim too faint to dim or too heavy to read the page behind.
describe('the scrim: the dim behind a dialog (2026-12-08)', () => {
    it('is a surface token: the ground itself on every dark root, so bg-scrim/75 draws what bg-ground/75 drew', () => {
        expect(theme['--color-scrim']).toBe('var(--sf-scrim)');
        expect(defaults['--sf-scrim']).toBe('var(--sf-ground)');
        expect(block("[data-surface='console'] [data-ground='dark']")['--sf-scrim']).toBe('var(--sf-ground)');
        // the dark console root declares no scrim of its own: the [data-surface] default reads ITS ground
        expect(consoleDark['--sf-scrim']).toBeUndefined();
    });
    it("on light is a translucent navy (the light shadow's), a dim at the callers' 75 to 85, never the white frost", () => {
        const m = /^rgb\((\d+) (\d+) (\d+) \/ (0?\.\d+)\)$/.exec(light['--sf-scrim']);
        expect(m, light['--sf-scrim']).toBeTruthy();
        expect(`rgb(${m![1]} ${m![2]} ${m![3]}`).toBe(/rgb\((\d+ \d+ \d+)/.exec(light['--sf-shadow-lift'])![0]);
        const alpha = Number(m![4]);
        // the callers write /75, /80 and /85: the dim lands between 0.4 and 0.55 of the navy
        for (const caller of [0.75, 0.8, 0.85]) {
            expect(alpha * caller, `bg-scrim/${caller * 100}`).toBeGreaterThanOrEqual(0.4);
            expect(alpha * caller, `bg-scrim/${caller * 100}`).toBeLessThanOrEqual(0.55);
        }
    });
});

// Killed by: putting the light well back above the page (#f0f3f8, 1.02:1: a skeleton on the page vanished), or past the band.
describe('the well is set off from the page and the panel on both grounds (a skeleton reads where it stands)', () => {
    const lum = (hex: string): number => contrastRatio(hex, '#000000');
    it('dark: the well is lighter than the page and the panel, as it always was', () => {
        expect(consoleDark['--sf-well']).toBe('#101a2c');
        expect(lum(consoleDark['--sf-well'])).toBeGreaterThan(lum(consoleDark['--sf-ground']));
        expect(lum(consoleDark['--sf-well'])).toBeGreaterThan(lum(consoleDark['--sf-panel']));
    });
    it('light: the well is darker than the page and lighter than the band, and reads against the page and the panel', () => {
        const [well, page, band, panel] = [light['--sf-well'], light['--sf-ground'], light['--sf-ground-2'], light['--sf-panel']];
        expect(lum(well)).toBeLessThan(lum(page));
        expect(lum(well)).toBeGreaterThan(lum(band));
        expect(contrastRatio(well, page)).toBeGreaterThanOrEqual(1.04);
        expect(contrastRatio(well, panel)).toBeGreaterThanOrEqual(1.15);
    });
});
