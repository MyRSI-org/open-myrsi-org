/**
 * v16 kit — a ribbon's stripes from an award's NAME (RibbonRack). Pure, so a test can pin it: the same award wears the
 * same ribbon on every record, in the surface's own palette. Each stripe is a token background CLASS (the design law
 * admits no colour literal, and the token layer is read through its utilities, never its variables). Canon tones only: the
 * hash picks them, not the org, so no retired hue rides along.
 */
export const RIBBON_HUES = [
    'bg-risk', 'bg-warn', 'bg-ok', 'bg-ink-2', 'bg-accent', 'bg-info', 'bg-accent-deep', 'bg-alert',
] as const;
export type RibbonHue = (typeof RIBBON_HUES)[number];

/** One stripe: its token class and its share of the ribbon's width, in percent. */
export interface RibbonStripe { hue: RibbonHue; width: number }

/** FNV-1a over the name: stable, cheap, no dependency. */
function hashOf(name: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < name.length; i += 1) {
        h ^= name.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** A symmetric pattern (edge, field, pinstripe, centre, pinstripe, field, edge) picked from the name's hash. */
export function ribbonStripes(name: string): RibbonStripe[] {
    const h = hashOf(name.trim().toLowerCase());
    const pick = (shift: number): RibbonHue => RIBBON_HUES[(h >>> shift) % RIBBON_HUES.length];
    const edge = pick(0);
    let field = pick(4);
    if (field === edge) field = RIBBON_HUES[(RIBBON_HUES.indexOf(edge) + 3) % RIBBON_HUES.length];
    const pin = pick(8);
    const centre = (h >>> 12) % 3 === 0 ? field : pick(16);
    return [
        { hue: edge, width: 10 }, { hue: field, width: 24 }, { hue: pin, width: 6 }, { hue: centre, width: 20 },
        { hue: pin, width: 6 }, { hue: field, width: 24 }, { hue: edge, width: 10 },
    ];
}
