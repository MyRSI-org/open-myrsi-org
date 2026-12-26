import { describe, it, expect } from 'vitest';
import {
    fitAccentForGround, fitColourForGround, drawnColour, pickedColour, brandInk, describeFit, groundRootProps, accentSurfaceVars, hexToOklch, oklchToHex,
    INK_DARK, INK_LIGHT, TEXT_FLOOR, MARK_FLOOR, THEME_GROUNDS, SURFACE_VAR_NAMES,
    type AccentFit, type DoorTheme,
} from '../lib/orgTheme';
import { ACCENT_PRESETS, SURFACE_SWATCHES } from '../lib/accentPresets';
import { normalizeHexColor } from '../lib/color';
import { contrastRatio } from '../lib/a11y';

// =============================================================================
// The fit. What is pinned.
//   - the report's words follow the direction the fit moved, and the tone follows `adjusted`;
//   - the ink on a filled brand shape is the better of the two literals by ratio, never a var();
//   - what a public root spreads: `data-ground` = the ground, BOTH literals, the fitted set
//     inline, nothing for a null theme, and never a caller string in the attribute.
//   - the module's private contrast agrees with lib/a11y's (the same WCAG maths on both sides of
//     the SSR/client boundary), and the curated data is seven valid hexes with names;
//   - the fit and the L-shifts KEEP THE HUE: chroma is gamut-mapped, never channel- clamped,
//     so Amber fitted for light stays golden (it was drifting 11.7° to orange-brown).
// =============================================================================

/** Each ground's strictest surface for accent text: panel-2 on dark, the page on light. */
const GROUNDS: Record<'dark' | 'light', string> = { dark: '#0d1424', light: '#eef1f6' };
/**
 * What a word or a mark sits on bare (styles/surfaces.css): dark the page, the panel and panel-2; light also the band and
 * the well. Restated here so the fit is checked against the sheet, not itself.
 */
const BARE: Record<'dark' | 'light', string[]> = {
    dark: ['#060a12', '#0a1120', '#0d1424'],
    light: ['#eef1f6', '#ffffff', '#f6f8fb', '#e4e9f0', '#e8ecf2'],
};
/** `fg` at `alpha` over the opaque `bg`, as the opaque hex the browser paints. */
const over = (fg: string, bg: string, alpha: number): string => {
    const ch = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [x, y] = [ch(fg), ch(bg)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
};
/** A word's own washes on light: 10% and 15% over the page and the panel, 12% over the band (a chip, a count, a rail). */
const ownWashes = (hex: string): string[] => [
    over(hex, '#eef1f6', 0.1), over(hex, '#eef1f6', 0.15), over(hex, '#ffffff', 0.1), over(hex, '#ffffff', 0.15), over(hex, '#e4e9f0', 0.12),
];

/** The shorter way round the hue circle between two OKLCH hues, in degrees. */
const hueDelta = (a: number, b: number): number => {
    const d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
};
/** `oklch(L% C H[ / a])` → the sRGB hex it renders (alpha ignored). */
const rendered = (v: string): string => {
    const m = /^oklch\(([\d.]+)% ([\d.]+) ([\d.]+)/.exec(v);
    expect(m, `not an oklch() value: ${v}`).toBeTruthy();
    return oklchToHex(Number(m![1]) / 100, Number(m![2]), Number(m![3]));
};
/** The fold's hue budget: within this the eye reads the same colour, and the old clamp's Amber (11.7°) is far outside it. */
const HUE_BUDGET_DEG = 3;

describe('fitAccentForGround — the report', () => {
    it('a colour that clears the floor is returned as-is: ratio measured, adjusted:false, direction none', () => {
        const fit = fitAccentForGround('#f0b429', 'dark')!;
        expect(fit).toEqual({ color: '#f0b429', ratio: expect.any(Number), adjusted: false, direction: 'none' });
        expect(fit.ratio).toBeCloseTo(contrastRatio('#f0b429', GROUNDS.dark), 6);
        expect(fit.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
    });
    it('a navy on DARK is LIGHTENED, the ratio just clears the floor', () => {
        const fit = fitAccentForGround('#1a2a6c', 'dark')!;
        expect(fit.adjusted).toBe(true);
        expect(fit.direction).toBe('lightened');
        expect(fit.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
        expect(fit.ratio).toBeLessThan(TEXT_FLOOR + 0.35);   // moved the LEAST that clears
        expect(fit.color).toMatch(/^#[0-9a-f]{6}$/);
        expect(hexToOklch(fit.color)!.L).toBeGreaterThan(hexToOklch('#1a2a6c')!.L);
    });
    it('an amber on LIGHT is DARKENED, hue kept, the ratio just clears the floor on the light ground', () => {
        const fit = fitAccentForGround('#f0b429', 'light')!;
        expect(fit.adjusted).toBe(true);
        expect(fit.direction).toBe('darkened');
        expect(fit.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
        expect(fit.ratio).toBeLessThan(TEXT_FLOOR + 0.35);
        expect(contrastRatio(fit.color, GROUNDS.light)).toBeGreaterThanOrEqual(TEXT_FLOOR);
        // Golden stays golden. The channel-clamped walk landed on #9a6200 (hue 82.5° → 70.8°).
        expect(hueDelta(hexToOklch(fit.color)!.H, hexToOklch('#f0b429')!.H)).toBeLessThanOrEqual(1);
    });
    it('accepts the #rgb short form and is null for anything normalizeHexColor refuses — never a throw, never a refusal of a valid colour', () => {
        expect(fitAccentForGround('#fff', 'dark')!.color).toBe('#ffffff');
        expect(fitAccentForGround('red', 'dark')).toBeNull();
        expect(fitAccentForGround('#zzzzzz', 'light')).toBeNull();
        expect(fitAccentForGround('#000; }body{display:none}', 'light')).toBeNull();
        // black on dark and white on light are the far ends — still fitted, never refused
        expect(fitAccentForGround('#000000', 'dark')!.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
        expect(fitAccentForGround('#ffffff', 'light')!.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
    });
    it('the private contrast agrees with lib/a11y for every preset on both grounds (light: the band, the well and its own washes too)', () => {
        for (const { hex } of ACCENT_PRESETS) {
            for (const ground of THEME_GROUNDS) {
                const fit = fitAccentForGround(hex, ground)!;
                const under = ground === 'dark' ? BARE.dark : [...BARE.light, ...ownWashes(fit.color)];
                expect(fit.ratio).toBeCloseTo(Math.min(...under.map((s) => contrastRatio(fit.color, s))), 6);
            }
        }
    });
    it('a card on panel-2 is a ground too: an accent that clears the page and the panel but not panel-2 is lightened until it does', () => {
        // #d64c59: 4.52:1 on the dark panel, 4.41:1 on panel-2 (a card's ground, where its header sits).
        expect(contrastRatio('#d64c59', '#0a1120')).toBeGreaterThanOrEqual(TEXT_FLOOR);
        const fit = fitAccentForGround('#d64c59', 'dark')!;
        expect(fit).toMatchObject({ adjusted: true, direction: 'lightened' });
        expect(contrastRatio(fit.color, '#0d1424')).toBeGreaterThanOrEqual(TEXT_FLOOR);
        // The seven presets still carry text as-is on dark (Crimson, the tightest, is 4.57:1 on panel-2).
        expect(fitAccentForGround('#d94f5c', 'dark')!.adjusted).toBe(false);
    });
});

// Killed by: swapping `huePreservingHex` back to a bare `oklchToHex` in the fit loop or in
// shiftL.
describe('the fit keeps the hue — chroma is gamut-mapped, never channel-clamped', () => {
    it.each(ACCENT_PRESETS.map((p) => [p.name, p.hex] as const))('%s fitted for LIGHT: |ΔH| between the brand and its fitted text accent ≤ 3°', (_name, hex) => {
        const fit = fitAccentForGround(hex, 'light')!;
        expect(fit.adjusted).toBe(true);   // every preset moves on light — the drift is measurable, not vacuous
        expect(hueDelta(hexToOklch(fit.color)!.H, hexToOklch(hex)!.H)).toBeLessThanOrEqual(HUE_BUDGET_DEG);
        // and the floor still holds — hue was not bought with contrast
        expect(fit.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
        // …and it moved the LEAST that clears. The walk's step is fine enough that no preset overshoots
        // the floor by a tenth of a ratio point (the tightest, Crimson, lands at 4.552). Killed by:
        // coarsening FIT_STEP (0.02 puts Amber at 4.82).
        expect(fit.ratio).toBeLessThan(TEXT_FLOOR + 0.1);
    });
    it.each(ACCENT_PRESETS.map((p) => [p.name, p.hex] as const))('%s: / brand-deep / hover and accent-2 / accent-deep / hover stay within 3° of the brand on BOTH grounds', (_name, hex) => {
        const H = hexToOklch(hex)!.H;
        for (const ground of THEME_GROUNDS) {
            const sf = accentSurfaceVars(hex, ground)!;
            for (const k of ['--sf-brand-2', '--sf-brand-deep', '--sf-brand-hover', '--sf-accent-2', '--sf-accent-deep', '--sf-accent-hover']) {
                expect(hueDelta(hexToOklch(rendered(sf[k]))!.H, H), `${hex} ${k} on ${ground}`).toBeLessThanOrEqual(HUE_BUDGET_DEG);
            }
        }
    });
    it('the fitted amber is a deep gold, not the clamp’s orange-brown, and every floor the seven clear on light is still ≥ 4.5:1', () => {
        const amber = fitAccentForGround('#f0b429', 'light')!;
        expect(amber.color).not.toBe('#9a6200');
        expect(hexToOklch(amber.color)!.H).toBeGreaterThan(80);
        for (const { hex } of ACCENT_PRESETS) {
            const light = rendered(accentSurfaceVars(hex, 'light')!['--sf-accent']);
            expect(Math.min(contrastRatio(light, '#eef1f6'), contrastRatio(light, '#ffffff'))).toBeGreaterThanOrEqual(TEXT_FLOOR);
        }
    });
});

describe('brandInk — the ink is computed, not picked', () => {
    it('dark ink on a pale brand, light ink on a deep one, and always the higher ratio of the two', () => {
        expect(brandInk('#f0b429')).toEqual({ ink: INK_DARK, ratio: expect.any(Number) });
        expect(brandInk('#7c3aed')).toEqual({ ink: INK_LIGHT, ratio: expect.any(Number) });
        for (const hex of ['#f0b429', '#7c3aed', '#808080', '#d94f5c', '#000000', '#ffffff']) {
            const ink = brandInk(hex)!;
            expect(ink.ratio).toBeCloseTo(Math.max(contrastRatio(INK_DARK, hex), contrastRatio(INK_LIGHT, hex)), 6);
        }
    });
    it('is null for an invalid hex and the two inks are canonical hex literals (never a var())', () => {
        expect(brandInk('nope')).toBeNull();
        expect(INK_DARK).toMatch(/^#[0-9a-f]{6}$/);
        expect(INK_LIGHT).toBe('#ffffff');
    });
});

describe('describeFit — the picker says what it did', () => {
    const fit = (over: Partial<AccentFit>): AccentFit => ({ color: '#000000', ratio: 4.56, adjusted: true, direction: 'darkened', ...over });

    it('as-is: the canvas word with the ratio, tone ok', () => {
        const d = describeFit(fit({ adjusted: false, direction: 'none', ratio: 9.36 }));
        expect(d.word).toBe('YOUR COLOUR CARRIES TEXT AS-IS · 9.4:1');
        expect(d.tone).toBe('ok');
        expect(d.note).toContain('exactly as picked');
        expect(d.note).toContain('Nothing is adjusted.');
    });
    it('darkened: the canvas word, tone info, the note names the deeper shade', () => {
        const d = describeFit(fit({ direction: 'darkened', ratio: 4.57 }));
        expect(d.word).toBe('TEXT DARKENED TO 4.6:1 ON THIS SURFACE');
        expect(d.tone).toBe('info');
        expect(d.note).toContain('darkened to clear 4.5:1');
        expect(d.note).toContain('a deeper shade');
        expect(d.note).not.toContain('lightened');
    });
    it('lightened: the generalised word (a navy on dark), the note names the lighter shade', () => {
        const d = describeFit(fit({ direction: 'lightened', ratio: 4.61 }));
        expect(d.word).toBe('TEXT LIGHTENED TO 4.6:1 ON THIS SURFACE');
        expect(d.tone).toBe('info');
        expect(d.note).toContain('lightened to clear 4.5:1');
        expect(d.note).toContain('a lighter shade');
        expect(d.note).not.toContain('darkened');
    });
    it('reads end to end: a navy on dark is reported LIGHTENED, on light AS-IS', () => {
        expect(describeFit(fitAccentForGround('#1a2a6c', 'dark')!).word).toMatch(/^TEXT LIGHTENED TO /);
        expect(describeFit(fitAccentForGround('#1a2a6c', 'light')!).word).toMatch(/^YOUR COLOUR CARRIES TEXT AS-IS/);
    });
});

describe('groundRootProps — what a public root spreads', () => {
    it('a null theme spreads nothing (the root inherits the body)', () => {
        expect(groundRootProps(null)).toEqual({});
    });
    // CHANGED DELIBERATELY: dark used to spread NO data-ground, so a dark door drafted inside a
    // light wizard inherited the light ground/panel/ink under dark-fitted accents. Killed by
    // restoring the `if (ground === 'light')` guard.
    it('a DARK theme spreads the dark fit inline AND data-ground="dark" — a dark root beneath a light one re-scopes the ground', () => {
        const props = groundRootProps({ accent: '#7c3aed', surface: 'dark' });
        expect(props['data-ground']).toBe('dark');
        expect(props.style).toEqual(accentSurfaceVars('#7c3aed', 'dark'));
        expect(Object.keys(props.style!).sort()).toEqual([...SURFACE_VAR_NAMES].sort());
    });
    it('a LIGHT theme spreads data-ground="light" and the LIGHT fit inline — a different accent from the dark fit', () => {
        const props = groundRootProps({ accent: '#7c3aed', surface: 'light' });
        expect(props['data-ground']).toBe('light');
        expect(props.style).toEqual(accentSurfaceVars('#7c3aed', 'light'));
        expect(props.style!['--sf-accent']).not.toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-accent']);
        expect(props.style!['--sf-brand']).toBe(accentSurfaceVars('#7c3aed', 'dark')!['--sf-brand']);   // the brand is exact on both
    });
    it('an invalid accent still sets the ground (the console default set for that ground) and sets no vars', () => {
        const props = groundRootProps({ accent: 'red;}body{display:none}', surface: 'light' });
        expect(props).toEqual({ 'data-ground': 'light' });
        expect(groundRootProps({ accent: 'nope', surface: 'dark' })).toEqual({ 'data-ground': 'dark' });
    });
    it('never writes a caller string into the attribute: anything but the light literal is the dark literal', () => {
        const forged = { accent: '#7c3aed', surface: "light'] , body { display: none } [x='" } as unknown as DoorTheme;
        const props = groundRootProps(forged);
        expect(props['data-ground']).toBe('dark');
        expect(props.style).toEqual(accentSurfaceVars('#7c3aed', 'dark'));
        // and the inline values themselves carry no metacharacter from the input
        for (const v of Object.values(props.style!)) expect(v).toMatch(/^(oklch\([-0-9. %/]+\)|#[0-9a-f]{6})$/);
    });
    it('the attribute is always one of the two ground literals, whatever the surface string', () => {
        for (const surface of ['dark', 'light', '', 'DARK', 'Light', 'light ', "x'", undefined]) {
            const props = groundRootProps({ accent: '#7c3aed', surface } as unknown as DoorTheme);
            expect(THEME_GROUNDS, `surface=${JSON.stringify(surface)}`).toContain(props['data-ground']);
        }
    });
});

describe('the curated data', () => {
    it('seven presets, in the canvas order, each a canonical hex with a name; two surface swatches', () => {
        expect(ACCENT_PRESETS.map((p) => p.name)).toEqual(['Amber', 'Rust', 'Crimson', 'Violet', 'Cyan', 'Teal', 'Steel']);
        for (const { hex } of ACCENT_PRESETS) expect(normalizeHexColor(hex)).toBe(hex);
        expect(new Set(ACCENT_PRESETS.map((p) => p.hex)).size).toBe(7);
        expect(Object.keys(SURFACE_SWATCHES).sort()).toEqual(['dark', 'light']);
        expect(normalizeHexColor(SURFACE_SWATCHES.dark)).toBe(SURFACE_SWATCHES.dark);
        expect(normalizeHexColor(SURFACE_SWATCHES.light)).toBe(SURFACE_SWATCHES.light);
    });
    it('every preset carries text as-is on dark (crimson is the tightest, just over the floor) and is darkened on light', () => {
        const ratios = ACCENT_PRESETS.map(({ hex }) => fitAccentForGround(hex, 'dark')!);
        expect(ratios.every((f) => !f.adjusted)).toBe(true);
        const tightest = ratios.reduce((a, b) => (a.ratio < b.ratio ? a : b));
        expect(tightest.color).toBe('#d94f5c');
        expect(tightest.ratio).toBeGreaterThanOrEqual(TEXT_FLOOR);
        expect(tightest.ratio).toBeLessThan(5);
        for (const { hex } of ACCENT_PRESETS) expect(fitAccentForGround(hex, 'light')!.direction).toBe('darkened');
    });
});

// The fit for a DATA colour drawn in code (a service type's icon, a comms net's dot, a Discord role's dot, a board's mark):
// the accent's walk with a floor of the caller's (3:1 for a mark, 4.5:1 for a word) on the ground's bare surfaces.
// Killed by: dropping the band or the well from the light surfaces; walking toward the ground; a coarser step; moving a
// colour that already clears (the dark look of every legible data colour); or a hue that drifts.
describe('fitColourForGround: a data colour fitted at paint time, the stored value untouched', () => {
    const SEEDED = ['#38bdf8', '#f87171', '#fb923c', '#94a3b8'];   // the seeded service types, the default, the neutral net grey
    it('a colour that clears is returned as stored: every seeded colour on dark, at the mark floor and the text floor', () => {
        for (const hex of SEEDED) {
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) {
                expect(fitColourForGround(hex, 'dark', floor), `${hex} @ ${floor}`).toMatchObject({ color: hex, adjusted: false, direction: 'none' });
            }
        }
        expect(fitColourForGround('#004c99', 'light', MARK_FLOOR)!.adjusted).toBe(false);
    });
    it('on light, a colour picked on dark is darkened the least that clears the floor on every bare surface, hue kept', () => {
        for (const hex of [...SEEDED, '#e2e8f0', '#ffffff', '#fbbf24', '#34d399']) {
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) {
                const fit = fitColourForGround(hex, 'light', floor)!;
                expect(fit.adjusted, `${hex} @ ${floor}`).toBe(true);
                expect(fit.direction).toBe('darkened');
                const worst = Math.min(...BARE.light.map((s) => contrastRatio(fit.color, s)));
                expect(worst, `${hex} -> ${fit.color} @ ${floor}`).toBeGreaterThanOrEqual(floor);
                expect(worst, `${hex} -> ${fit.color} moved the least`).toBeLessThan(floor + 0.15);
                expect(fit.ratio).toBeCloseTo(worst, 6);
                const H = hexToOklch(hex)!;
                if (H.C > 0.02) expect(hueDelta(hexToOklch(fit.color)!.H, H.H), `${hex} hue`).toBeLessThanOrEqual(HUE_BUDGET_DEG);
            }
        }
    });
    it('the mark floor is 3:1 and the default floor is the text floor; a mark moves less than a word', () => {
        expect(MARK_FLOOR).toBe(3);
        expect(fitColourForGround('#38bdf8', 'light')!.color).toBe(fitColourForGround('#38bdf8', 'light', TEXT_FLOOR)!.color);
        const mark = hexToOklch(fitColourForGround('#38bdf8', 'light', MARK_FLOOR)!.color)!.L;
        const word = hexToOklch(fitColourForGround('#38bdf8', 'light', TEXT_FLOOR)!.color)!.L;
        expect(mark).toBeGreaterThan(word);
    });
    it('a dark colour on dark is lightened (the walk goes away from either ground), and the fit is idempotent', () => {
        const navy = fitColourForGround('#1f2a44', 'dark', MARK_FLOOR)!;
        expect(navy).toMatchObject({ adjusted: true, direction: 'lightened' });
        expect(Math.min(...BARE.dark.map((s) => contrastRatio(navy.color, s)))).toBeGreaterThanOrEqual(MARK_FLOOR);
        for (const ground of THEME_GROUNDS) {
            for (const hex of [...SEEDED, '#1f2a44', '#e2e8f0']) {
                const once = fitColourForGround(hex, ground, MARK_FLOOR)!;
                expect(fitColourForGround(once.color, ground, MARK_FLOOR)!.color, `${hex} on ${ground}`).toBe(once.color);
            }
        }
    });
    it('accepts the short form and is null for anything normalizeHexColor refuses', () => {
        expect(fitColourForGround('#fff', 'dark', MARK_FLOOR)!.color).toBe('#ffffff');
        expect(fitColourForGround('blue', 'light', MARK_FLOOR)).toBeNull();
        expect(fitColourForGround('#38bdf8; }body{', 'light')).toBeNull();
    });
});

// The paint-time rule for a data colour picked in Discord: a comms net's Discord role dot and a Discord role's dot draw through drawnColour (a board mark
// and a service type's icon through pickedColour, below). Killed by: fitting on dark (the dark look moves: the navy below would be lifted); drawing the
// stored value on light (the sky stands 2.1:1 on the panel); a floor that is not the caller's; or a non-hex drawn raw on light.
describe('drawnColour: dark as stored, light fitted at the caller\'s floor, never the stored value changed', () => {
    it('dark draws the stored value as stored, even one the dark fit would lift; nothing stored is null', () => {
        for (const hex of ['#38bdf8', '#1f2a44', '#e2e8f0', '#fff', 'red']) {
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) expect(drawnColour(hex, 'dark', floor), `${hex} @ ${floor}`).toBe(hex);
        }
        expect(drawnColour('  #38bdf8 ', 'dark')).toBe('#38bdf8');
        for (const nothing of [null, undefined, '', '   ']) {
            expect(drawnColour(nothing, 'dark')).toBeNull();
            expect(drawnColour(nothing, 'light')).toBeNull();
        }
    });
    it('light draws the fit at the floor asked (a mark by default), clearing it on every light surface; a non-hex is null', () => {
        for (const hex of ['#38bdf8', '#e2e8f0', '#ffffff', '#94a3b8', '#f59e0b']) {
            expect(drawnColour(hex, 'light'), hex).toBe(fitColourForGround(hex, 'light', MARK_FLOOR)!.color);
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) {
                const drawn = drawnColour(hex, 'light', floor)!;
                expect(drawn, `${hex} @ ${floor}`).toBe(fitColourForGround(hex, 'light', floor)!.color);
                expect(Math.min(...BARE.light.map((s) => contrastRatio(drawn, s))), `${hex} @ ${floor}`).toBeGreaterThanOrEqual(floor);
            }
        }
        expect(drawnColour('#38bdf8', 'light', TEXT_FLOOR)).not.toBe(drawnColour('#38bdf8', 'light', MARK_FLOOR));
        // a colour that already clears on light is drawn as stored there too
        expect(drawnColour('#1f2a44', 'light')).toBe('#1f2a44');
        expect(drawnColour('red', 'light')).toBeNull();
        expect(drawnColour('#38bdf8; }body{', 'light')).toBeNull();
    });
});

// A colour a member picks in a picker of ours: with light live a member on Light can pick a navy Text mark, which reads there
// unchanged and stood 1.11:1 on dark, unseen by every member on Dark. pickedColour fits it on dark too; every colour that clears
// on dark draws as stored, value for value, which is the board's whole palette and every seeded service type at both floors.
// Killed by: drawing it as stored on dark (the navy stands 1.1:1); fitting a colour that clears (the palette moves); or drawing
// a Discord colour through it (drawnColour above still draws #1f2a44 as stored on dark).
describe('pickedColour: the fit on both grounds, dark as stored for every colour that clears there', () => {
    const PALETTE = ['#3b82f6', '#f59e0b', '#60a5fa', '#22c55e', '#94a3b8', '#e2e8f0', '#fb7185', '#38bdf8', '#f87171', '#fb923c'];
    it('dark draws the board palette and the seeded service types as stored at both floors, and a non-hex as stored', () => {
        for (const hex of PALETTE) {
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) {
                expect(fitColourForGround(hex, 'dark', floor)!.adjusted, `${hex} @ ${floor}`).toBe(false);
                expect(pickedColour(hex, 'dark', floor), `${hex} @ ${floor}`).toBe(hex);
            }
        }
        expect(pickedColour('#fff', 'dark', TEXT_FLOOR)).toBe('#fff');
        expect(pickedColour('red', 'dark')).toBe('red');
        for (const nothing of [null, undefined, '', '   ']) expect(pickedColour(nothing, 'dark')).toBeNull();
    });
    it('dark lifts a colour picked on light that cannot be read there, clearing the floor asked on every dark surface', () => {
        for (const hex of ['#0f172a', '#000000', '#1e293b', '#1f2a44']) {
            expect(Math.min(...BARE.dark.map((s) => contrastRatio(hex, s))), hex).toBeLessThan(MARK_FLOOR);
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) {
                const drawn = pickedColour(hex, 'dark', floor)!;
                expect(drawn, `${hex} @ ${floor}`).toBe(fitColourForGround(hex, 'dark', floor)!.color);
                expect(Math.min(...BARE.dark.map((s) => contrastRatio(drawn, s))), `${hex} @ ${floor}`).toBeGreaterThanOrEqual(floor);
            }
            // the Discord rule is unchanged: drawnColour draws it as stored on dark
            expect(drawnColour(hex, 'dark'), hex).toBe(hex);
        }
    });
    // Verify 2: the dark branch fitted at the caller's floor against panel-2, so a blue-600 Text mark a member on Dark picked and
    // read (3.83:1 on the board's ground) drew as #3676ff. Killed by fitting on dark any colour that stands 3:1 on the darkest dark
    // surface, at either floor.
    it('dark draws as stored, at both floors, every colour that stands 3:1 on the darkest dark surface; only the unseen rest is lifted', () => {
        for (const hex of ['#2563eb', '#dc2626', '#7c3aed', '#9333ea', '#15803d', '#64748b', '#e11d48', '#6366f1', '#008000', '#3366cc', '#4f46e5', '#b91c1c']) {
            expect(fitColourForGround(hex, 'dark', TEXT_FLOOR)!.adjusted, hex).toBe(true);
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) expect(pickedColour(hex, 'dark', floor), `${hex} @ ${floor}`).toBe(hex);
        }
        const step = [0, 17, 34, 51, 68, 85, 102, 119, 136, 153, 170, 187, 204, 221, 238, 255].map((v) => v.toString(16).padStart(2, '0'));
        let lifted = 0;
        for (const r of step) for (const g of step) for (const b of step) {
            const hex = `#${r}${g}${b}`;
            const seen = contrastRatio(hex, BARE.dark[0]) >= MARK_FLOOR;
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) {
                const drawn = pickedColour(hex, 'dark', floor);
                if (seen) expect(drawn, `${hex} @ ${floor}`).toBe(hex);
                else expect(drawn, `${hex} @ ${floor}`).toBe(fitColourForGround(hex, 'dark', floor)!.color);
            }
            if (!seen) lifted += 1;
        }
        expect(lifted).toBeGreaterThan(0);
    });
    it('light is the drawnColour fit', () => {
        for (const hex of [...PALETTE, '#0f172a', '#ffffff', 'red']) {
            for (const floor of [MARK_FLOOR, TEXT_FLOOR]) expect(pickedColour(hex, 'light', floor), `${hex} @ ${floor}`).toBe(drawnColour(hex, 'light', floor));
        }
    });
});
