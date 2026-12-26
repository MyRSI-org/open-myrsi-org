import type { AwardRibbon } from '../../lib/awards';

// On the light ground every ribbon wears its hue's light value (styles/surfaces.css, the ribbon's light literals): the status
// three by their own tokens, the violet through `ground-light:` (a literal, so no org rule re-points it). A plate there is a deep
// fill under white ink, and keeps more of its hue at its foot (--sf-plate-foot, 55% on dark as drawn, 90% on light), so the
// name under the medal reads top to foot (tests/lightShell.test.ts).
const PLATE_INK = 'text-on-ribbon ground-light:text-on-ribbon-deep';

/** Canon 9h's five swatches as tokens: the org's accent, then four fixed hues (the org picks one per commendation). */
export const RIBBON_SKIN: Readonly<Record<AwardRibbon, { word: string; swatch: string; plate: string; ink: string; mark: string }>> = Object.freeze({
    accent: { word: 'Accent', swatch: 'bg-accent', plate: 'from-accent to-accent-deep', ink: 'text-on-accent', mark: 'text-accent' },
    ok: { word: 'Green', swatch: 'bg-ok', plate: 'from-ok to-ok/(--sf-plate-foot)', ink: PLATE_INK, mark: 'text-ok' },
    info: { word: 'Blue', swatch: 'bg-info', plate: 'from-info to-info/(--sf-plate-foot)', ink: PLATE_INK, mark: 'text-info' },
    risk: { word: 'Red', swatch: 'bg-risk', plate: 'from-risk to-risk/(--sf-plate-foot)', ink: PLATE_INK, mark: 'text-risk' },
    violet: {
        word: 'Violet',
        swatch: 'bg-ribbon-violet ground-light:bg-ribbon-violet-deep',
        plate: 'from-ribbon-violet to-ribbon-violet/(--sf-plate-foot) ground-light:from-ribbon-violet-deep ground-light:to-ribbon-violet-deep/(--sf-plate-foot)',
        ink: PLATE_INK,
        mark: 'text-ribbon-violet ground-light:text-ribbon-violet-deep',
    },
});

/** A ribbon's own mark in a list: a medal in its hue. An award whose ribbon could not be read takes the accent. */
export function ribbonText(ribbon: AwardRibbon | null | undefined): string {
    return RIBBON_SKIN[ribbon ?? 'accent'].mark;
}
