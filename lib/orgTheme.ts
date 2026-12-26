// Per-org accent theme: generate an OKLCH shade ramp from a single accent hex by
// PINNING each stop's lightness (and scaling chroma) to the default Tailwind `sky` ramp
// and ROTATING only the hue. Because each stop's perceptual lightness is preserved, the
// existing UI's contrast is preserved too — with small, bounded drift (OKLCH L is not
// WCAG relative luminance, so a hue change moves measured contrast by up to ~±0.5:1). A
// garish accent shifts the hue but can't make body text unreadable: the dominant
// accent-as-light-text-on-dark usages stay ~7:1+ and ramp-on-ramp pairs stay ~5:1 for
// every hue. The generated `--color-sky-*` overrides re-tint accent usages authored with
// Tailwind utilities (solid AND opacity, via color-mix(var(...))). A handful of literal
// rgba(14,165,233,…) glows / data-viz colors in components are NOT covered in v1.
//
// Pure + dependency-free; shared by the SSR injector (api/index.ts) and the client apply
// (DashboardApp). Callers pass a canonical #rrggbb (normalizeHexColor); the CSS output is
// computed NUMBERS only, so it can never carry a CSS metacharacter.

import { normalizeHexColor } from './color.js';

// Default Tailwind v4 `sky` ramp in OKLCH as [stop, L%, C]. sky-50/800 are currently
// tree-shaken from the bundle (unused) but included so the override stays coherent if
// they are ever used. This is the reference lightness structure we preserve.
const SKY_RAMP: Array<[stop: number, L: number, C: number]> = [
    [50, 97.7, 0.013], [100, 95.1, 0.026], [200, 90.1, 0.058], [300, 82.8, 0.111],
    [400, 74.6, 0.16], [500, 68.5, 0.169], [600, 58.8, 0.158], [700, 50.0, 0.134],
    [800, 44.3, 0.11], [900, 39.1, 0.09], [950, 29.3, 0.066],
];

// Below this OKLCH chroma an accent is treated as achromatic (gray/white/black): its hue
// is meaningless, so we produce a true-neutral ramp rather than clamping up to a muddy
// tinted one.
const ACHROMATIC_C = 0.01;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** sRGB hex (#rrggbb) → OKLCH { L (0..1), C, H (deg 0..360) }. Pure; no deps. */
export function hexToOklch(hex: string): { L: number; C: number; H: number } | null {
    const c = normalizeHexColor(hex);
    if (!c) return null;
    const [r, g, b] = [c.slice(1, 3), c.slice(3, 5), c.slice(5, 7)]
        .map((h) => parseInt(h, 16) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    // linear sRGB → LMS → Oklab (Björn Ottosson's matrices)
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const okL = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    const okA = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const okB = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    const C = Math.sqrt(okA * okA + okB * okB);
    let H = Math.atan2(okB, okA) * (180 / Math.PI);
    if (H < 0) H += 360;
    return { L: okL, C, H };
}

/**
 * OKLCH (L 0..1, C, H deg) → sRGB #rrggbb, channel-clamped to gamut. Exact inverse of
 * hexToOklch. Used to measure a GENERATED stop's WCAG contrast (the a11y readout in the
 * editor) — the app renders the L-pinned stops, not the raw accent, so honest contrast
 * numbers must come from here. NOT a CSS sink (CSS output uses accentRampVars/Css).
 */
export function oklchToHex(L: number, C: number, H: number): string {
    return '#' + oklchToLinear(L, C, H).map((v) => {
        const srgb = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - 0.055;
        return Math.round(clamp(srgb, 0, 1) * 255).toString(16).padStart(2, '0');
    }).join('');
}

/** OKLCH → LINEAR sRGB [r, g, b], UNclamped — the shared front half of oklchToHex and inGamut. */
function oklchToLinear(L: number, C: number, H: number): [number, number, number] {
    const hr = H * (Math.PI / 180);
    const a = C * Math.cos(hr);
    const b = C * Math.sin(hr);
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;
    return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ];
}

/** Float slack for the in-gamut test: a valid hex round-tripped through hexToOklch lands ~1e-12 outside. */
const GAMUT_EPSILON = 1e-6;

/**
 * Whether an OKLCH colour lies inside the sRGB gamut — every linear channel within [0, 1] —
 * BEFORE oklchToHex's channel clamp. The clamp is not hue-safe: clamping one channel of a
 * saturated colour moves the rendered hue. Callers that walk L use `gamutMapChroma`.
 */
export function inGamut(L: number, C: number, H: number): boolean {
    return oklchToLinear(L, C, H).every((v) => v >= -GAMUT_EPSILON && v <= 1 + GAMUT_EPSILON);
}

/**
 * The largest chroma ≤ `C` at which (L, ·, H) is in sRGB gamut — CSS's hue-preserving gamut
 * mapping in miniature: hue and lightness are held, chroma alone gives way. Returns `C` itself
 * when it already fits. Bisection, 24 halvings (chroma resolution ≈ 2⁻²⁴ · C, far below one sRGB
 * step); C = 0 (a grey at any L in [0, 1]) is always in gamut, so the search always terminates
 * on a representable colour.
 */
export function gamutMapChroma(L: number, C: number, H: number): number {
    if (inGamut(L, C, H)) return C;
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 24; i++) {
        const mid = (lo + hi) / 2;
        if (inGamut(L, mid, H)) lo = mid; else hi = mid;
    }
    return lo;
}

// Reference mid-tone chroma for scaling the org's saturation — the TRUE sRGB chroma of
// sky-500 (#0ea5e9 ≈ 0.148), NOT Tailwind's wide-gamut authored 0.169. Measuring the
// numerator (accent) and denominator (reference) in the same space makes the DEFAULT
// accent round-trip to a chromaScale of 1.0 (reproduces the stock theme) instead of
// desaturating it to ~87%.
const SKY_REF_C = hexToOklch('#0ea5e9')!.C;

/** Per-stop {L%, C, H} the ramp renders — shared by the CSS (vars) and a11y (hex) paths. */
function rampComponents(accentHex: string): Array<{ stop: number; L: number; C: number; H: number }> | null {
    const ok = hexToOklch(accentHex);
    if (!ok) return null;
    const chromaScale = ok.C < ACHROMATIC_C ? 0 : clamp(ok.C / SKY_REF_C, 0.4, 1.15);
    return SKY_RAMP.map(([stop, L, C]) => ({ stop, L, C: C * chromaScale, H: ok.H }));
}

/**
 * Build the per-org `--color-sky-*` overrides from an accent hex → map of CSS var name →
 * `oklch(L% C H)`. Lightness pinned to the reference ramp; chroma scaled by the accent's
 * saturation (clamped so a muted brand stays muted, a vivid one stays vivid — or zeroed to
 * a true-neutral ramp for an achromatic accent); hue set to the accent's. Browsers
 * gamut-map any out-of-sRGB oklch, so no explicit clamp is required. Null for an invalid accent.
 */
export function accentRampVars(accentHex: string): Record<string, string> | null {
    const comps = rampComponents(accentHex);
    if (!comps) return null;
    const out: Record<string, string> = {};
    for (const { stop, L, C, H } of comps) {
        out[`--color-sky-${stop}`] = `oklch(${L}% ${C.toFixed(4)} ${H.toFixed(2)})`;
    }
    return out;
}

/**
 * The generated ramp as sRGB hex per stop (keyed by stop, e.g. '400'). For measuring what
 * ACTUALLY renders (a11y contrast readout) — NOT a CSS sink (CSS uses accentRampVars/Css).
 */
export function accentRampHexes(accentHex: string): Record<string, string> | null {
    const comps = rampComponents(accentHex);
    if (!comps) return null;
    const out: Record<string, string> = {};
    for (const { stop, L, C, H } of comps) out[String(stop)] = oklchToHex(L / 100, C, H);
    return out;
}

/** CSS variable names this module manages (for client-side teardown). */
export const SKY_VAR_NAMES = SKY_RAMP.map(([stop]) => `--color-sky-${stop}`);

/** Serialize the ramp to a `:root{…}` declaration body for the SSR `<style>` block. */
export function accentRampCss(accentHex: string): string | null {
    const vars = accentRampVars(accentHex);
    if (!vars) return null;
    return Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';');
}

// ---------------------------------------------------------------------------------------
// v16 — the surface token set for the tenant console root.
//
// TWO FAMILIES from ONE hex. The org's colour is EXACT where it is a filled shape and FITTED
// where it is a thin mark:
//
//   --sf-brand         the hex exactly, emitted as oklch()  ─ the plate, the band, the hero and
//   --sf-brand-deep    OKLCH L −0.14 (gradient / pressed)   │ carries COMPUTED ink and so needs
//   --sf-brand-hover   L +0.05 on dark · L −0.05 on light   │ no ratio of its own.
//   --sf-on-brand      INK_DARK or INK_LIGHT — whichever clears more against the brand
//
//   --sf-accent        the brand FITTED for thin marks on THIS ground (text, borders, outlines,
//                      rings): unchanged when it already clears TEXT_FLOOR against the strictest
//                      of the ground's surfaces (on light also the band, the well and its own
//                      washes: GROUND_SURFACES, OWN_WASHES); else OKLCH L is moved AWAY from the
//                      ground — lightened on dark, darkened on light — with C and H kept, until it does.
//   --sf-accent-2 / -deep / -hover   as the brand's, from the FITTED accent
//   --sf-on-accent     ink on the fitted accent, the on-brand rule again
//   --sf-accent-soft   brand @ .12 (the wash)
//   --sf-accent-line   FITTED accent @ .40 (a navy hairline on navy must stay visible)
//   --sf-accent-glow   brand @ .90
//
// styles/surfaces.css declares these ON `[data-surface='console']`, the light set on a
// `[data-ground='light']` root beneath it, and the dark set again on a `[data-ground='dark']`
// root beneath it, so an override must land on the same element or on a descendant root: inline
// on <body> by TenantSurface (the fit for the ground the body wears: the member's own, else the
// org's — lib/ground.ts), inline on a public surface's root by groundRootProps (that root's
// ground), and as THREE rules by the SSR injector (orgThemeCss). Custom properties inherit, so a
// descendant root re-scopes every var(--sf-*) beneath it.
//
// Every walked or L-shifted colour is GAMUT-MAPPED, not channel-clamped: at a lightness sRGB
// cannot hold at the brand's chroma, chroma alone gives way (gamutMapChroma) so the hue is
// genuinely kept — the clamp had turned Amber's fitted text 11.7° toward orange-brown.
//
// It was written against the light ground. On dark a navy brand must be LIGHTENED, so this fit
// records the direction and the picker says which way (the ratio is REPORTED, a colour is never
// refused). All seven curated presets clear the floor on dark unchanged, so for a dark org on
// the curated set --sf-accent === --sf-brand.
//
// Output charset: computed numbers, the two fixed ink literals and fixed names — never a caller
// string. normalizeHexColor remains the only CSS-injection barrier; every function here returns
// null for a hex it refuses.
// ---------------------------------------------------------------------------------------

export type ThemeGround = 'dark' | 'light';
export const THEME_GROUNDS: readonly ThemeGround[] = ['dark', 'light'] as const;

/**
 * What a public surface's root needs to wear the org: the accent hex (null: the console's own colours for that ground) and the
 * ground it sits on.
 */
export interface DoorTheme { accent: string | null; surface: ThemeGround }

/** The platform's own accent (the Cyan preset, lib/accentPresets; the console's "Reset to the default"). */
export const PLATFORM_ACCENT = '#4cc3f5';

/**
 * The theme the door, the sign-in pages and the setup wear from the saved `themeConfig`. The ground is the org's choice whether
 * or not it uses its own accent: Light with the accent switched off is the light door on the platform accent. Dark with no
 * accent of its own is the dark ground on the console's own colours (accent null): the root still declares the org's ground,
 * because the body may wear a member's own (lib/ground.ts), and a public surface is the org's, never the member's.
 */
export function doorThemeOf(theme: { enabled?: unknown; accent?: unknown; surface?: unknown } | null | undefined): DoorTheme {
    const surface: ThemeGround = theme?.surface === 'light' ? 'light' : 'dark';
    const own = theme?.enabled === true ? normalizeHexColor(theme.accent) : null;
    if (own) return { accent: own, surface };
    return { accent: surface === 'light' ? PLATFORM_ACCENT : null, surface };
}

/** The platform's own dark ground, no org colour: an unclaimed org's setup (it has no theme yet). */
export const PLATFORM_DOOR_THEME: DoorTheme = { accent: null, surface: 'dark' };

/** WCAG AA for body text — what the accent must clear wherever it carries text. */
export const TEXT_FLOOR = 4.5;
/** WCAG 1.4.11 for a mark that carries no words (a dot, a line, an icon, a board's stroke): what a data colour must clear. */
export const MARK_FLOOR = 3;
/** The two inks a filled brand shape may carry; the better one by ratio is chosen. */
export const INK_DARK = '#04070d';
export const INK_LIGHT = '#ffffff';

/**
 * Each ground's surfaces a mark or a word sits on bare (styles/surfaces.css, the console set); a fit must clear the STRICTEST
 * of them. Dark: the page, the panel and panel-2 (a card and its header sit on panel-2 as often as on the panel; panel-2 is
 * the lighter, so it decides). Light: the page, the panel, panel-2, the band (ground-2, a section's alternate stripe: the
 * darkest, so it decides) and the well (a field, a chip's inset). Dark keeps its three: its band and well never decide a
 * light mark's ratio, and the dark look does not move.
 */
const GROUND_SURFACES: Record<ThemeGround, readonly string[]> = {
    dark: ['#060a12', '#0a1120', '#0d1424'],
    light: ['#eef1f6', '#ffffff', '#f6f8fb', '#e4e9f0', '#e8ecf2'],
};

/**
 * Light only: the hue's OWN tinted washes its words sit on (a chip, a tab's count, a rail, a timeline: `text-ok bg-ok/10`),
 * as [alpha, the surface under the wash]: 10% and 15% over the page and the panel, and 12% over the band. A word on its own
 * wash is the dashboard's commonest pairing, and on light the wash darkens what the word must clear. Dark carries none, so
 * the dark fit is the fit it always was (tests/lightGroundPairs.test.ts proves every light hue on these, and the default
 * accent's wash, `accent-soft`, the brand at .12, which is never darker than the fitted accent's own).
 */
const OWN_WASHES: Record<ThemeGround, ReadonlyArray<readonly [alpha: number, under: string]>> = {
    dark: [],
    light: [[0.1, '#eef1f6'], [0.15, '#eef1f6'], [0.1, '#ffffff'], [0.15, '#ffffff'], [0.12, '#e4e9f0']],
};

export interface AccentFit {
    /** The colour the fit settled on, canonical #rrggbb. */
    color: string;
    /** Its ratio against the ground — the lowest of its page, panel and panel-2. */
    ratio: number;
    adjusted: boolean;
    direction: 'none' | 'lightened' | 'darkened';
}

/** WCAG relative luminance of an #rrggbb — duplicated from lib/a11y.ts to keep this module dependency-free. */
function relativeLuminance(hex: string): number {
    const c = normalizeHexColor(hex);
    if (!c) return 0;
    const [r, g, b] = [c.slice(1, 3), c.slice(3, 5), c.slice(5, 7)]
        .map((h) => parseInt(h, 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
    const x = relativeLuminance(a);
    const y = relativeLuminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * `hex` at `alpha` over the opaque `under`, as the opaque #rrggbb the browser paints (a `bg-ok/10` over the page: the
 * translucent colour composited per sRGB channel, rounded to a byte as the screen holds it).
 */
export function washOver(hex: string, under: string, alpha: number): string {
    const a = normalizeHexColor(hex);
    const b = normalizeHexColor(under);
    if (!a || !b) return '#000000';
    const ch = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    const [x, y] = [ch(a), ch(b)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}

/** A colour's ratio on a ground bare: the lowest of its ratios against that ground's surfaces. */
function surfaceRatio(hex: string, ground: ThemeGround): number {
    return Math.min(...GROUND_SURFACES[ground].map((surface) => contrast(hex, surface)));
}

/** A colour's ratio as WORDS on a ground: bare on its surfaces, and on its own washes there (light). */
function groundRatio(hex: string, ground: ThemeGround): number {
    const washes = OWN_WASHES[ground].map(([alpha, under]) => contrast(hex, washOver(hex, under, alpha)));
    return Math.min(surfaceRatio(hex, ground), ...washes);
}

/** The lightness step the fit walks in — fine enough that "moved" means "moved the least". */
const FIT_STEP = 0.0025;

/**
 * The walk both fits share: unchanged when `ratioOf` already clears `floor`; otherwise OKLCH L is walked AWAY from the ground
 * (up on dark, down on light), hue kept and chroma gamut-mapped, until it does. The ground's far end always clears (white on
 * the dark panel ≈ 18.7:1, black on the light band ≈ 17.2:1), so the walk terminates; the fallback is only for arithmetic
 * edge cases.
 */
function walkFit(c: string, ground: ThemeGround, floor: number, ratioOf: (hex: string) => number): AccentFit | null {
    const ok = hexToOklch(c);
    if (!ok) return null;
    const start = ratioOf(c);
    if (start >= floor) return { color: c, ratio: start, adjusted: false, direction: 'none' };
    const sign = ground === 'dark' ? 1 : -1;
    let color = sign > 0 ? INK_LIGHT : '#000000';
    for (let L = ok.L + sign * FIT_STEP; L >= 0 && L <= 1; L += sign * FIT_STEP) {
        const cand = huePreservingHex(L, ok.C, ok.H);
        if (ratioOf(cand) >= floor) { color = cand; break; }
    }
    return { color, ratio: ratioOf(color), adjusted: true, direction: sign > 0 ? 'lightened' : 'darkened' };
}

/**
 * (L, C, H) → the sRGB hex of the nearest IN-GAMUT colour with that L and H: chroma is gamut-
 * mapped first (gamutMapChroma) so oklchToHex's channel clamp never fires and the hue is
 * genuinely kept. Every walked or shifted colour in this module goes through here.
 */
function huePreservingHex(L: number, C: number, H: number): string {
    return oklchToHex(L, gamutMapChroma(L, C, H), H);
}

/**
 * Fit an accent for thin marks on a ground. Unchanged when it already clears TEXT_FLOOR; otherwise OKLCH
 * L is walked AWAY from the ground — up on dark, down on light — with hue kept and chroma kept as far as
 * the sRGB gamut allows at that lightness, until the result clears. On light it clears the band and the
 * well as well as the page and the panels, and its own washes (OWN_WASHES), so an org's accent reads as a
 * word on a chip and on the band like the status hues. Idempotent: fitting the result again returns it
 * unchanged (the washes are the colour's own). Null for a hex normalizeHexColor refuses.
 */
export function fitAccentForGround(hex: string, ground: ThemeGround): AccentFit | null {
    const c = normalizeHexColor(hex);
    if (!c) return null;
    return walkFit(c, ground, TEXT_FLOOR, (h) => groundRatio(h, ground));
}

/**
 * The accent fit generalised for a DATA colour drawn in code (a service type's icon, a comms net's dot, a Discord role's dot,
 * a tactical board's mark): the colour as stored, moved the least in OKLCH L, hue kept, until it clears `floor` against
 * every surface of the ground it is drawn on (MARK_FLOOR, 3:1, for a mark; TEXT_FLOOR, 4.5:1, for a word in that colour).
 * Bare surfaces only: a data colour is never drawn as a word on its own wash. Fit at paint time and draw the result; the
 * stored value never changes, and a field that shows the stored colour itself (the colour picker) shows it as stored.
 * A colour that clears is returned unchanged, so on dark, where these colours were picked, every legible one draws as it
 * always did. Null for a hex normalizeHexColor refuses (draw the caller's own fallback).
 */
export function fitColourForGround(hex: string, ground: ThemeGround, floor: number = TEXT_FLOOR): AccentFit | null {
    const c = normalizeHexColor(hex);
    if (!c) return null;
    return walkFit(c, ground, floor, (h) => surfaceRatio(h, ground));
}

/** drawnColour's and pickedColour's memo: a board redraws every mark on every pointer move, and the walk is hundreds of steps. Bounded. */
const DRAWN_MEMO = new Map<string, string | null>();
const DRAWN_MEMO_CAP = 512;

/**
 * The paint-time rule for a DATA colour drawn in code that is picked in Discord (a comms net's Discord role dot, a Discord
 * role's dot): the colour as DRAWN on the ground the page wears; a colour a member picks in a picker of ours (a service type's
 * icon, every tactical board mark) draws through pickedColour below. Dark draws the stored value as
 * stored, value for value (the colours were picked there, and the dark look does not move). Light draws it fitted
 * (fitColourForGround at `floor`: MARK_FLOOR for a dot, a stroke or an icon, TEXT_FLOOR for a word in that colour). Null for
 * nothing stored, and on light for a value the fit cannot read (no hex): the caller draws its own fallback. The stored value
 * never changes, and a colour picker shows it as stored.
 */
export function drawnColour(stored: string | null | undefined, ground: ThemeGround, floor: number = MARK_FLOOR): string | null {
    const s = typeof stored === 'string' ? stored.trim() : '';
    if (!s) return null;
    if (ground !== 'light') return s;
    return memoDrawn(`light|${floor}|${s}`, () => fitColourForGround(s, 'light', floor)?.color ?? null);
}

function memoDrawn(key: string, draw: () => string | null): string | null {
    const hit = DRAWN_MEMO.get(key);
    if (hit !== undefined) return hit;
    const drawn = draw();
    if (DRAWN_MEMO.size >= DRAWN_MEMO_CAP) DRAWN_MEMO.clear();
    DRAWN_MEMO.set(key, drawn);
    return drawn;
}

/**
 * drawnColour for a colour a member picks in a colour picker of ours (a tactical board mark, a service type's icon), which a
 * member on either ground may pick and members on both grounds see. Light is drawnColour's fit. Dark draws the stored value
 * as stored, value for value, at every floor, unless the colour cannot be seen anywhere on dark: under the mark floor even on
 * the darkest dark surface (the page, which is the board's own ground), as a navy picked on light is. Only that colour is
 * lifted, to the caller's floor on every dark surface, rather than drawn unseen. A value the fit cannot read (no hex) is drawn
 * as stored on dark. Discord's colours (a role's dot, a comms net's dot) are picked in Discord, never on our light ground,
 * and stay with drawnColour.
 */
export function pickedColour(stored: string | null | undefined, ground: ThemeGround, floor: number = MARK_FLOOR): string | null {
    if (ground === 'light') return drawnColour(stored, ground, floor);
    const s = typeof stored === 'string' ? stored.trim() : '';
    if (!s) return null;
    return memoDrawn(`dark|${floor}|${s}`, () => (seenOnDark(s) ? s : fitColourForGround(s, 'dark', floor)?.color ?? s));
}

/** True when a colour stands at the mark floor on at least one dark surface (the darkest decides), or is no hex the fit reads. */
function seenOnDark(stored: string): boolean {
    const c = normalizeHexColor(stored);
    if (!c) return true;
    return Math.max(...GROUND_SURFACES.dark.map((surface) => contrast(c, surface))) >= MARK_FLOOR;
}

/** The ink a filled brand shape carries: the better of INK_DARK / INK_LIGHT by WCAG ratio. */
export function brandInk(hex: string): { ink: string; ratio: number } | null {
    const c = normalizeHexColor(hex);
    if (!c) return null;
    const dark = contrast(INK_DARK, c);
    const light = contrast(INK_LIGHT, c);
    return dark >= light ? { ink: INK_DARK, ratio: dark } : { ink: INK_LIGHT, ratio: light };
}

/**
 * The picker's report. `tone` is the chip's hue: ok when the colour carries text as picked,
 * info when it had to move.
 */
export function describeFit(fit: AccentFit): { word: string; note: string; tone: 'ok' | 'info' } {
    const ratio = fit.ratio.toFixed(1);
    if (!fit.adjusted) {
        return {
            word: `YOUR COLOUR CARRIES TEXT AS-IS · ${ratio}:1`,
            note: `This colour clears the ${TEXT_FLOOR}:1 text floor on the selected ground unchanged, so the tagline, section headers and links are the brand colour exactly as picked. Nothing is adjusted.`,
            tone: 'ok',
        };
    }
    const lightened = fit.direction === 'lightened';
    return {
        word: `TEXT ${lightened ? 'LIGHTENED' : 'DARKENED'} TO ${ratio}:1 ON THIS SURFACE`,
        note: `Your brand colour stays exactly as picked on the plate, the band and the hero. Those carry computed ink, so they need no ratio of their own. Where the accent has to carry text on this ground it is ${lightened ? 'lightened' : 'darkened'} to clear ${TEXT_FLOOR}:1, which is why the tagline in the preview is ${lightened ? 'a lighter' : 'a deeper'} shade than the plate behind it.`,
        tone: 'info',
    };
}

/** The thirteen surface tokens this module manages — brand ×5, accent ×8 (for client teardown). */
export const SURFACE_VAR_NAMES = [
    '--sf-brand', '--sf-brand-2', '--sf-brand-deep', '--sf-brand-hover', '--sf-on-brand',
    '--sf-accent', '--sf-accent-2', '--sf-accent-deep', '--sf-accent-hover',
    '--sf-accent-soft', '--sf-accent-line', '--sf-accent-glow', '--sf-on-accent',
] as const;

/** A canonical hex as `oklch(L% C H[ / a])` — precise enough to round-trip within one sRGB step. */
function oklchCss(hex: string, alpha?: number): string {
    const ok = hexToOklch(hex) ?? { L: 0, C: 0, H: 0 };
    const body = `${(ok.L * 100).toFixed(4)}% ${ok.C.toFixed(5)} ${ok.H.toFixed(3)}`;
    return alpha === undefined ? `oklch(${body})` : `oklch(${body} / ${alpha})`;
}

/** The hex with its OKLCH lightness moved by `dL` (clamped to [0, 1]), hue kept, chroma gamut-mapped. */
function shiftL(hex: string, dL: number): string {
    const ok = hexToOklch(hex) ?? { L: 0, C: 0, H: 0 };
    const L = clamp(ok.L + dL, 0, 1);
    return huePreservingHex(L, ok.C, ok.H);
}

/**
 * The thirteen `--sf-*` tokens for a brand hex on a ground → map of CSS var name → value (the
 * table in the block comment above). Every colour is emitted as the oklch() of a concrete sRGB
 * hex, so what renders is exactly what was measured. Null for an invalid hex.
 */
export function accentSurfaceVars(hex: string, ground: ThemeGround): Record<string, string> | null {
    const brand = normalizeHexColor(hex);
    if (!brand) return null;
    const fit = fitAccentForGround(brand, ground);
    const onBrand = brandInk(brand);
    const onAccent = fit ? brandInk(fit.color) : null;
    if (!fit || !onBrand || !onAccent) return null;
    const hover = ground === 'dark' ? 0.05 : -0.05;
    return {
        '--sf-brand': oklchCss(brand),
        '--sf-brand-2': oklchCss(shiftL(brand, 0.06)),
        '--sf-brand-deep': oklchCss(shiftL(brand, -0.14)),
        '--sf-brand-hover': oklchCss(shiftL(brand, hover)),
        '--sf-on-brand': onBrand.ink,
        '--sf-accent': oklchCss(fit.color),
        '--sf-accent-2': oklchCss(shiftL(fit.color, 0.06)),
        '--sf-accent-deep': oklchCss(shiftL(fit.color, -0.14)),
        '--sf-accent-hover': oklchCss(shiftL(fit.color, hover)),
        '--sf-accent-soft': oklchCss(brand, 0.12),
        '--sf-accent-line': oklchCss(fit.color, 0.4),
        '--sf-accent-glow': oklchCss(brand, 0.9),
        '--sf-on-accent': onAccent.ink,
    };
}

/**
 * What a PUBLIC surface's root spreads to wear the org: `data-ground` = the ground it sits on — one of the two literals, never any other caller string; the body's own is
 * TenantSurface's alone (tests/tenantSurfaceRoot pins the one body root) — and the ground's fitted set inline so the root re-scopes every token beneath it (none for a null
 * accent: the ground's own defaults). DARK is emitted too, not only light: custom properties inherit, so a dark root drafted INSIDE a light one (the identity step's live
 * door under a wizard whose saved theme is Light) would otherwise paint dark-fitted accents on the ancestor's light ground/panel/ink — a door no visitor gets.
 * `[data-surface='console'] [data-ground='dark']` in styles/surfaces.css re-scopes the console dark set under it, value for value. A null theme spreads nothing and the
 * root inherits the body's ground (the member's own onboarding and handle change).
 */
export function groundRootProps(theme: DoorTheme | null): { 'data-ground'?: ThemeGround; style?: Record<string, string> } {
    if (!theme) return {};
    const ground: ThemeGround = theme.surface === 'light' ? 'light' : 'dark';
    const out: { 'data-ground'?: ThemeGround; style?: Record<string, string> } = { 'data-ground': ground };
    const vars = theme.accent ? accentSurfaceVars(theme.accent, ground) : null;
    if (vars) out.style = vars;
    return out;
}

const declarations = (vars: Record<string, string>): string => Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';');

/**
 * The complete SSR `<style>` body for an org accent — THREE rules: the legacy `:root{--color-sky-*}`
 * override (read by the views not yet on the token layer), the `[data-surface='console']{…}` DARK
 * fit (the body root), and the light fit under `[data-surface='console'][data-ground='light'],
 * [data-surface='console'] [data-ground='light']` (the body root on the light ground, and a light
 * public root). Injected after the
 * bundled stylesheet, so each wins over surfaces.css by source order at equal specificity. Null
 * for an invalid accent.
 */
export function orgThemeCss(hex: string): string | null {
    const ramp = accentRampCss(hex);
    const dark = accentSurfaceVars(hex, 'dark');
    const light = accentSurfaceVars(hex, 'light');
    if (!ramp || !dark || !light) return null;
    return `:root{${ramp}}[data-surface='console']{${declarations(dark)}}[data-surface='console'][data-ground='light'],[data-surface='console'] [data-ground='light']{${declarations(light)}}`;
}
