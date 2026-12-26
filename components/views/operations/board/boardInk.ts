import type { Ground } from '../../../../lib/ground';
import { drawnColour, MARK_FLOOR, pickedColour, TEXT_FLOOR } from '../../../../lib/orgTheme';

// The tactical board's ink on each ground. Konva paints on a <canvas>, which reads no CSS variable, so the board's own marks
// are literals here and follow the ground through this table; a mark's SAVED colour is data, drawn through lib/orgTheme.ts
// pickedColour at draw time (the saved value never changes). Dark is the board as it always was, value for value, save a saved
// colour that cannot be seen there at all (boardColour).

/* eslint-disable myrsi/no-colour-literals -- the board's own marks: Konva paints on a <canvas>, which reads no CSS variable */
/** The selection, the grid and the marquee on dark: the console sky. */
const SKY = '#38bdf8';
/** What a mark is drawn in when its saved colour cannot be drawn on light (no hex): the Line tool's grey. */
export const BOARD_NEUTRAL = '#94a3b8';

export interface BoardInk {
    /** The grid, the selection ring, the marquee's edge and the transformer's border. */
    mark: string;
    /** The marquee's fill. */
    markWash: string;
    /** A marker's label plate, and the plate of the marker picked. */
    plate: string;
    platePicked: string;
    /** The label's word on either plate. */
    labelInk: string;
}

/** Light's selection sky: the console sky fitted for a mark on every light surface (3:1). */
const LIGHT_MARK = drawnColour(SKY, 'light', MARK_FLOOR) ?? SKY;

export const BOARD_INK: Readonly<Record<Ground, BoardInk>> = {
    dark: { mark: SKY, markWash: '#38bdf820', plate: 'rgba(0,0,0,0.6)', platePicked: '#0c4a6e', labelInk: '#ffffff' },
    // The plate takes the light scrim's navy, not black: a grey tag on the light page reads as a hole.
    light: { mark: LIGHT_MARK, markWash: `${LIGHT_MARK}20`, plate: 'rgba(15,23,42,0.75)', platePicked: '#0c4a6e', labelInk: '#ffffff' },
};
/* eslint-enable myrsi/no-colour-literals */

/**
 * A saved mark colour as the board draws it on `ground` (lib/orgTheme.ts pickedColour: a member on either ground picks it, and
 * members on both see it): a stroke or a fill at the mark floor (3:1), a word (a Text mark, a zone's or a line's label) at the
 * text floor (4.5:1), so a white Text mark reads on light and a navy one picked on light reads on dark. A marker's symbol sits
 * on its own glow (the mark at 0x20), which on light takes a mark-floor colour under 3:1; on light it is drawn at the text
 * floor, which clears 3:1 on the glow over every light surface, and on dark at the mark floor. Dark draws every colour as
 * saved, value for value, as a mark and as a word, save one under 3:1 even on the board's own ground (a navy picked on light,
 * unseen there), which is lifted. Always a colour: a value light cannot read falls to the
 * board's neutral grey, fitted the same way.
 */
export function boardColour(saved: string | null | undefined, ground: Ground, as: 'mark' | 'symbol' | 'word' = 'mark'): string {
    const floor = as === 'word' || (as === 'symbol' && ground === 'light') ? TEXT_FLOOR : MARK_FLOOR;
    return pickedColour(saved, ground, floor) ?? pickedColour(BOARD_NEUTRAL, ground, floor) ?? BOARD_NEUTRAL;
}
