import { describe, it, expect } from 'vitest';
import { hexToOklch, oklchToHex, inGamut, gamutMapChroma, accentRampVars, accentRampCss, accentRampHexes, SKY_VAR_NAMES } from '../lib/orgTheme';

describe('hexToOklch', () => {
    it('black → L≈0, white → L≈1', () => {
        expect(hexToOklch('#000000')!.L).toBeCloseTo(0, 2);
        expect(hexToOklch('#ffffff')!.L).toBeCloseTo(1, 2);
    });
    it('recovers the sky hue (~237°) from sky-500 hex #0ea5e9', () => {
        const { H } = hexToOklch('#0ea5e9')!;
        expect(H).toBeGreaterThan(225);
        expect(H).toBeLessThan(250);
    });
    it('returns null for invalid input', () => {
        expect(hexToOklch('red')).toBeNull();
        expect(hexToOklch('#zzz')).toBeNull();
    });
});

describe('accentRampVars', () => {
    it('emits all 11 sky stops', () => {
        const vars = accentRampVars('#ef4444')!;
        expect(Object.keys(vars).sort()).toEqual([...SKY_VAR_NAMES].sort());
    });
    it('PINS lightness to the reference ramp regardless of hue (contrast preserved)', () => {
        const red = accentRampVars('#ef4444')!;
        const green = accentRampVars('#22c55e')!;
        expect(red['--color-sky-500']).toMatch(/^oklch\(68\.5% /);
        expect(green['--color-sky-500']).toMatch(/^oklch\(68\.5% /);
        expect(red['--color-sky-950']).toMatch(/^oklch\(29\.3% /);
        expect(red['--color-sky-50']).toMatch(/^oklch\(97\.7% /);
    });
    it('rotates hue to the accent hue', () => {
        const red = accentRampVars('#ef4444')!; // hue ~25°
        const hue = Number(red['--color-sky-500']!.match(/ ([\d.]+)\)$/)![1]);
        expect(hue).toBeGreaterThan(10);
        expect(hue).toBeLessThan(45);
    });
    it('returns null for an invalid accent', () => {
        expect(accentRampVars('nope')).toBeNull();
        expect(accentRampCss('nope')).toBeNull();
    });
    it('serialized CSS carries only safe characters (no metachar from input)', () => {
        const css = accentRampCss('#ef4444')!;
        expect(css).toMatch(/^[-a-z0-9%(). :;]+$/);
        expect(css).toContain('--color-sky-500:oklch(');
        expect(css).not.toContain('}');
        expect(css).not.toContain(';;');
    });
    it('emits only safe numeric tokens for pathological accents (no NaN/metachar)', () => {
        for (const accent of ['#000000', '#ffffff', '#808080', '#ff0000', '#00ff00', '#0000ff']) {
            const css = accentRampCss(accent)!;
            expect(css).toMatch(/^[-a-z0-9%(). :;]+$/);
            expect(css).not.toMatch(/nan|infinity/i);
        }
    });
});

describe('oklchToHex (inverse of hexToOklch)', () => {
    it('round-trips representative colors within ~1 sRGB step', () => {
        for (const hex of ['#0ea5e9', '#ef4444', '#22c55e', '#7c3aed', '#000000', '#ffffff', '#808080']) {
            const ok = hexToOklch(hex)!;
            const back = oklchToHex(ok.L, ok.C, ok.H);
            for (let i = 1; i < 7; i += 2) {
                expect(Math.abs(parseInt(hex.slice(i, i + 2), 16) - parseInt(back.slice(i, i + 2), 16))).toBeLessThanOrEqual(2);
            }
        }
    });
    it('emits a canonical #rrggbb', () => {
        expect(oklchToHex(0.685, 0.148, 237)).toMatch(/^#[0-9a-f]{6}$/);
    });
});

// The sRGB gamut test and the hue-preserving chroma map that the fit and the L-shifts use so
// oklchToHex's channel clamp never moves a hue. Killed by: `inGamut` returning true for a channel
// > 1 (the clamp masks it); `gamutMapChroma` returning C unchanged when out of gamut; or the
// bisection returning a C that is still out of gamut.
describe('inGamut / gamutMapChroma (hue-preserving sRGB gamut mapping)', () => {
    it('every valid hex round-trips as in-gamut (the float slack absorbs the ~1e-12 the transform loses)', () => {
        for (const hex of ['#000000', '#ffffff', '#808080', '#0ea5e9', '#f0b429', '#ff0000', '#00ff00', '#0000ff', '#d94f5c']) {
            const { L, C, H } = hexToOklch(hex)!;
            expect(inGamut(L, C, H), hex).toBe(true);
            expect(gamutMapChroma(L, C, H), hex).toBe(C);
        }
    });
    it('a saturated colour pushed to a lightness sRGB cannot hold is OUT of gamut, and the clamp would have moved its hue', () => {
        // Amber's hue (82.5°) at its own chroma (~0.157) darkened to L 0.5: linear blue is −0.037, below
        // sRGB's floor. Clamping it to 0 leaves a colour whose hue reads ~11° redder (golden → orange-brown).
        const { C, H } = hexToOklch('#f0b429')!;
        expect(inGamut(0.5, C, H)).toBe(false);
        const clamped = hexToOklch(oklchToHex(0.5, C, H))!;
        expect(Math.abs(clamped.H - H)).toBeGreaterThan(5);
    });
    it('gamutMapChroma returns the LARGEST in-gamut chroma at that L and H: in gamut itself, and a hair more is not', () => {
        const { C, H } = hexToOklch('#f0b429')!;
        for (const L of [0.3, 0.5, 0.62]) {
            const c = gamutMapChroma(L, C, H);
            expect(c).toBeGreaterThan(0);
            expect(c).toBeLessThan(C);
            expect(inGamut(L, c, H), `L=${L}`).toBe(true);
            expect(inGamut(L, c + 1e-3, H), `L=${L} just above`).toBe(false);
            // and the hex it renders keeps the hue within a degree
            expect(Math.abs(hexToOklch(oklchToHex(L, c, H))!.H - H), `L=${L} hue`).toBeLessThanOrEqual(1);
        }
    });
    it('is monotone in the sense the fit relies on: a colour in gamut at chroma c is in gamut at every smaller chroma', () => {
        const { C, H } = hexToOklch('#4cc3f5')!;
        const c = gamutMapChroma(0.9, C, H);
        for (let k = 0; k <= 1; k += 0.1) expect(inGamut(0.9, c * k, H), `k=${k}`).toBe(true);
    });
    it('a grey (C = 0) is in gamut at every L in [0, 1], so the map always has a floor to land on', () => {
        for (let L = 0; L <= 1.0001; L += 0.05) expect(inGamut(L, 0, 123), `L=${L}`).toBe(true);
        expect(inGamut(1.01, 0, 0)).toBe(false);
        expect(inGamut(-0.01, 0, 0)).toBe(false);
    });
});

describe('accentRampHexes', () => {
    it('preserves lightness ordering (light stop lighter than dark stop)', () => {
        const hexes = accentRampHexes('#ef4444')!;
        expect(hexes['400']).toMatch(/^#[0-9a-f]{6}$/);
        expect(hexToOklch(hexes['400'])!.L).toBeGreaterThan(hexToOklch(hexes['700'])!.L);
    });
    it('an achromatic accent (gray/white/black) yields a NEUTRAL ramp (chroma 0)', () => {
        for (const gray of ['#808080', '#ffffff', '#000000']) {
            for (const v of Object.values(accentRampVars(gray)!)) {
                expect(Number(v.match(/^oklch\([\d.]+% ([\d.]+) /)![1])).toBe(0);
            }
            const [r, g, b] = [1, 3, 5].map((i) => parseInt(accentRampHexes(gray)!['500'].slice(i, i + 2), 16));
            expect(Math.abs(r - g)).toBeLessThanOrEqual(2);
            expect(Math.abs(g - b)).toBeLessThanOrEqual(2);
        }
    });
    it('the DEFAULT accent (#0ea5e9) round-trips to ~full saturation (no desaturation)', () => {
        const chroma = Number(accentRampVars('#0ea5e9')!['--color-sky-500']!.match(/^oklch\([\d.]+% ([\d.]+) /)![1]);
        expect(chroma).toBeGreaterThan(0.16);
        expect(chroma).toBeLessThanOrEqual(0.169 * 1.15);
    });
});

// ---------------------------------------------------------------------------------------
// v16 — the surface token set for the tenant console root. `--sf-accent` is no longer the
// L-pinned 400 stop; the brand family carries the hex EXACTLY and the accent family is the
// hex FITTED per ground.
// ---------------------------------------------------------------------------------------
import {
    accentSurfaceVars, orgThemeCss, SURFACE_VAR_NAMES, fitAccentForGround, brandInk,
    INK_DARK, INK_LIGHT, TEXT_FLOOR, THEME_GROUNDS,
} from '../lib/orgTheme';
import { ACCENT_PRESETS } from '../lib/accentPresets';
import { contrastRatio, AA_BODY } from '../lib/a11y';

// The grounds the fit must clear (styles/surfaces.css): the dark console PANEL (stricter than
// its ground for a light mark) and the light console GROUND (stricter than its white panel for
// a dark mark). Measured here so the floor is proven, not assumed.
const DARK_PANEL = '#0a1120';
const DARK_GROUND = '#060a12';
const LIGHT_GROUND = '#eef1f6';
const LIGHT_PANEL = '#ffffff';

/** `oklch(L% C H[ / a])` → the sRGB hex it renders (via the module's own inverse). */
const oklchToRendered = (v: string): string => {
    const m = /^oklch\(([\d.]+)% ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(v);
    expect(m, `not an oklch() value: ${v}`).toBeTruthy();
    return oklchToHex(Number(m![1]) / 100, Number(m![2]), Number(m![3]));
};
const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** The same samples the old ramp test used. */
const SAMPLES: string[] = (() => {
    const out: string[] = [];
    for (let h = 0; h < 360; h += 15) {
        out.push(oklchToHex(0.65, 0.2, h));
        out.push(oklchToHex(0.65, 0.05, h));
        out.push(oklchToHex(0.3, 0.12, h));   // a DEEP brand — must be LIGHTENED on dark
        out.push(oklchToHex(0.9, 0.1, h));    // a PALE brand — must be DARKENED on light
    }
    out.push('#000000', '#ffffff', '#808080', '#4cc3f5', '#a78bfa', '#fbbf24', '#1a2a6c');
    return out;
})();

describe('accentSurfaceVars (v16 --sf-brand* / --sf-accent* bridge)', () => {
    it('emits exactly the thirteen surface tokens — brand ×5, accent ×8 — on both grounds', () => {
        expect(SURFACE_VAR_NAMES).toHaveLength(13);
        for (const ground of THEME_GROUNDS) {
            const vars = accentSurfaceVars('#0ea5e9', ground)!;
            expect(Object.keys(vars).sort()).toEqual([...SURFACE_VAR_NAMES].sort());
        }
    });
    it('returns null for an invalid accent, like the ramp does', () => {
        expect(accentSurfaceVars('nope', 'dark')).toBeNull();
        expect(accentSurfaceVars('#zzzzzz', 'light')).toBeNull();
        expect(orgThemeCss('nope')).toBeNull();
    });
    it('--sf-brand is the hex EXACTLY: every sample round-trips within 1/255 per channel, on both grounds', () => {
        for (const accent of SAMPLES) {
            for (const ground of THEME_GROUNDS) {
                const back = oklchToRendered(accentSurfaceVars(accent, ground)!['--sf-brand']);
                const [a, b] = [channels(accent), channels(back)];
                for (let i = 0; i < 3; i++) expect(Math.abs(a[i] - b[i]), `${accent} → ${back} on ${ground}`).toBeLessThanOrEqual(1);
            }
        }
    });
    it('--sf-accent clears 4.5:1 for EVERY hue — on the dark panel on dark, on the light ground on light', () => {
        for (const accent of SAMPLES) {
            const dark = oklchToRendered(accentSurfaceVars(accent, 'dark')!['--sf-accent']);
            expect(contrastRatio(dark, DARK_PANEL), `${accent} → ${dark} on the dark panel`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(dark, DARK_GROUND), `${accent} → ${dark} on the dark ground`).toBeGreaterThanOrEqual(AA_BODY);
            const light = oklchToRendered(accentSurfaceVars(accent, 'light')!['--sf-accent']);
            expect(contrastRatio(light, LIGHT_GROUND), `${accent} → ${light} on the light ground`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(light, LIGHT_PANEL), `${accent} → ${light} on the light panel`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
    // An accent word sits on the band, in a well, on its own wash (bg-accent/10, /15) and on the accent-soft wash (the
    // BRAND at .12, `bg-accent-soft text-accent`, 301 uses). Killed by: dropping the band, the well or the washes from the
    // light fit (lib/orgTheme.ts GROUND_SURFACES / OWN_WASHES).
    it('on light --sf-accent also clears the band, the well, its own washes and the brand\'s soft wash, for EVERY hue', () => {
        const over = (fg: string, bg: string, a: number): string => '#' + channels(fg).map((v, i) => Math.round(v * a + channels(bg)[i] * (1 - a)).toString(16).padStart(2, '0')).join('');
        const BAND = '#e4e9f0';
        const WELL = '#e8ecf2';
        for (const accent of SAMPLES) {
            const sf = accentSurfaceVars(accent, 'light')!;
            const fitted = oklchToRendered(sf['--sf-accent']);
            const brand = oklchToRendered(sf['--sf-brand']);
            const under: Array<[string, string]> = [
                ['the band', BAND], ['the well', WELL],
                ['its 10% wash on the page', over(fitted, LIGHT_GROUND, 0.1)], ['its 15% wash on the page', over(fitted, LIGHT_GROUND, 0.15)],
                ['its 15% wash on the panel', over(fitted, LIGHT_PANEL, 0.15)], ['its 12% wash on the band', over(fitted, BAND, 0.12)],
                ['accent-soft on the page', over(brand, LIGHT_GROUND, 0.12)], ['accent-soft on the band', over(brand, BAND, 0.12)],
            ];
            for (const [what, bg] of under) expect(contrastRatio(fitted, bg), `${accent} → ${fitted} on ${what}`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
    it('on-brand and on-accent are one of the two ink literals and clear 4.5:1 over what they sit on, for every hue', () => {
        for (const accent of SAMPLES) {
            for (const ground of THEME_GROUNDS) {
                const sf = accentSurfaceVars(accent, ground)!;
                expect([INK_DARK, INK_LIGHT]).toContain(sf['--sf-on-brand']);
                expect([INK_DARK, INK_LIGHT]).toContain(sf['--sf-on-accent']);
                expect(contrastRatio(sf['--sf-on-brand'], oklchToRendered(sf['--sf-brand'])), `on-brand over ${accent}`).toBeGreaterThanOrEqual(AA_BODY);
                expect(contrastRatio(sf['--sf-on-accent'], oklchToRendered(sf['--sf-accent'])), `on-accent over the fitted ${accent} (${ground})`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
    });
    it('the seven curated presets carry text AS-IS on dark: --sf-accent === --sf-brand, adjusted:false', () => {
        for (const { hex, name } of ACCENT_PRESETS) {
            const fit = fitAccentForGround(hex, 'dark')!;
            expect(fit.adjusted, name).toBe(false);
            expect(fit.direction, name).toBe('none');
            expect(fit.color, name).toBe(hex);
            const sf = accentSurfaceVars(hex, 'dark')!;
            expect(sf['--sf-accent'], name).toBe(sf['--sf-brand']);
            expect(sf['--sf-accent-line'], name).toBe(sf['--sf-brand'].replace(/\)$/, ' / 0.4)'));
        }
    });
    it('the fit is idempotent: fitting a fitted colour returns it unchanged', () => {
        for (const accent of SAMPLES) {
            for (const ground of THEME_GROUNDS) {
                const once = fitAccentForGround(accent, ground)!;
                const twice = fitAccentForGround(once.color, ground)!;
                expect(twice.color, `${accent} on ${ground}`).toBe(once.color);
                expect(twice.adjusted).toBe(false);
                expect(twice.ratio).toBeCloseTo(once.ratio, 6);
            }
        }
    });
    it('the fit moves AWAY from the ground and says which way: lightened on dark, darkened on light — never refused', () => {
        const navyDark = fitAccentForGround('#1a2a6c', 'dark')!;
        expect(navyDark.adjusted).toBe(true);
        expect(navyDark.direction).toBe('lightened');
        expect(navyDark.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
        expect(hexToOklch(navyDark.color)!.L).toBeGreaterThan(hexToOklch('#1a2a6c')!.L);
        const amberLight = fitAccentForGround('#f0b429', 'light')!;
        expect(amberLight.adjusted).toBe(true);
        expect(amberLight.direction).toBe('darkened');
        expect(hexToOklch(amberLight.color)!.L).toBeLessThan(hexToOklch('#f0b429')!.L);
        // hue is KEPT — gamut-mapped, not channel-clamped
        expect(Math.abs(hexToOklch(amberLight.color)!.H - hexToOklch('#f0b429')!.H)).toBeLessThan(3);
    });
    it('the wash and the glow are the BRAND at .12 / .90; the hairline is the FITTED accent at .40', () => {
        const sf = accentSurfaceVars('#1a2a6c', 'dark')!;   // a navy: brand ≠ fitted accent
        const brand = sf['--sf-brand'].replace(/\)$/, '');
        const accent = sf['--sf-accent'].replace(/\)$/, '');
        expect(brand).not.toBe(accent);
        expect(sf['--sf-accent-soft']).toBe(`${brand} / 0.12)`);
        expect(sf['--sf-accent-glow']).toBe(`${brand} / 0.9)`);
        expect(sf['--sf-accent-line']).toBe(`${accent} / 0.4)`);
    });
    it('Hover goes +0.05 on dark and −0.05 on light', () => {
        const hex = '#d94f5c';
        const L = hexToOklch(hex)!.L;
        const dark = accentSurfaceVars(hex, 'dark')!;
        const light = accentSurfaceVars(hex, 'light')!;
        expect(hexToOklch(oklchToRendered(dark['--sf-brand-2']))!.L).toBeCloseTo(L + 0.06, 2);
        expect(hexToOklch(oklchToRendered(dark['--sf-brand-deep']))!.L).toBeCloseTo(L - 0.14, 2);
        expect(hexToOklch(oklchToRendered(dark['--sf-brand-hover']))!.L).toBeCloseTo(L + 0.05, 2);
        expect(hexToOklch(oklchToRendered(light['--sf-brand-hover']))!.L).toBeCloseTo(L - 0.05, 2);
    });
    it('the console default (#4cc3f5) is unchanged on dark, so the org that picks "the default" sees the hand-authored hue', () => {
        const sf = accentSurfaceVars('#4cc3f5', 'dark')!;
        expect(oklchToRendered(sf['--sf-accent'])).toBe('#4cc3f5');
        expect(sf['--sf-on-accent']).toBe(INK_DARK);
        expect(brandInk('#4cc3f5')!.ink).toBe(INK_DARK);
    });
    it('orgThemeCss carries THREE rules, in the right order, and only safe characters', () => {
        const css = orgThemeCss('#7c3aed')!;
        expect(css.startsWith(':root{--color-sky-')).toBe(true);
        expect(css).toContain("}[data-surface='console']{--sf-brand:oklch(");
        expect(css).toContain("}[data-surface='console'][data-ground='light'],[data-surface='console'] [data-ground='light']{--sf-brand:oklch(");
        expect(css).toContain(`--sf-on-brand:${INK_LIGHT}`);   // violet takes light ink
        // Only the characters a computed rule needs: numbers, units, the selectors, the two inks.
        expect(css).toMatch(/^[-a-z0-9%(). :;{}='/[\],#]+$/);
        expect(css).not.toContain(';;');
        expect(css).not.toMatch(/nan|infinity/i);
        // exactly one of each block
        expect(css.split(':root{').length).toBe(2);
        expect(css.split("}[data-surface='console']{").length).toBe(2);
        expect(css.split("[data-ground='light']{").length).toBe(2);
        // the light rule's accent is the LIGHT fit, the dark rule's the DARK fit — they differ for violet
        const [, darkRule, lightRule] = css.split(/\}\[data-surface='console'\](?:\[data-ground='light'\],\[data-surface='console'\] \[data-ground='light'\])?\{/);
        expect(darkRule).toContain('--sf-accent:oklch(');
        expect(lightRule).toContain('--sf-accent:oklch(');
        expect(/--sf-accent:([^;]+)/.exec(darkRule)![1]).not.toBe(/--sf-accent:([^;]+)/.exec(lightRule)![1]);
    });
    it('the charset holds for pathological accents on both grounds (no NaN, no metachar)', () => {
        for (const accent of ['#000000', '#ffffff', '#808080', '#ff0000', '#00ff00', '#0000ff']) {
            const css = orgThemeCss(accent)!;
            expect(css).toMatch(/^[-a-z0-9%(). :;{}='/[\],#]+$/);
            expect(css).not.toMatch(/nan|infinity/i);
        }
    });
});
