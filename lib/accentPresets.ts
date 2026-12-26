// The identity step's curated accents and the two surface swatches.
//
// WHY THE HEXES LIVE HERE. Every component that draws them (`components/views/onboarding/**`,
// `components/views/admin/appearance/**`, `components/public/**`, the surface kit) sits inside
// the colour-literal lint (eslint.config.js COLOUR_LITERAL_GUARDED_PATHS), which refuses a hex
// in a .tsx. These are DATA, not style — a picker's choices, painted via `style={{ background }}`
// from this import — and `lib/**` is outside the guard, so this is the one place they may be
// spelled. The rendered colour never comes from here: an org's choice is written to
// themeConfig.accent, re-validated by normalizeHexColor (the only CSS-injection barrier) and
// turned into tokens by lib/orgTheme.ts. Anything the picker types by hand goes through the
// same barrier.
//
// All seven clear the 4.5:1 text floor on the dark console panel unchanged (crimson, at 4.69,
// is the tightest) — tests/themeFit.test.ts pins it — so on dark the fitted accent IS the brand.

export const ACCENT_PRESETS = [
    { hex: '#f0b429', name: 'Amber' },
    { hex: '#e2703a', name: 'Rust' },
    { hex: '#d94f5c', name: 'Crimson' },
    { hex: '#8b7ff0', name: 'Violet' },
    { hex: '#4cc3f5', name: 'Cyan' },
    { hex: '#2fb3a0', name: 'Teal' },
    { hex: '#7f93b0', name: 'Steel' },
] as const;

export type AccentPreset = (typeof ACCENT_PRESETS)[number];

/** The Dark / Light cards' swatches: the console ground of each surface. */
export const SURFACE_SWATCHES = { dark: '#06090f', light: '#eef1f6' } as const;
