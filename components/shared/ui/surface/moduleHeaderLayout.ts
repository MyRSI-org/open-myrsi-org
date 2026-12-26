/**
 * ModuleHeader's plain helpers (no React, so the component files export only components); when its section row fits
 * on one line, and the mark a SectionSheet choice leaves for the next header.
 */

/** What the row's width depends on (a ModuleHeader section). */
export interface RowSection {
    readonly label: string;
    readonly count?: number | null;
    /** The word drawn in the count's pill ("1 overdue", "2 open"): it widens the pill, so it widens the row. */
    readonly countWord?: string;
    readonly countFloor?: boolean;
    readonly fix?: boolean;
    readonly unsaved?: boolean;
    readonly startsGroup?: boolean;
}

/**
 * A word's width in the kit's 14px sans, by letter shape: the narrow letters and the space, the two wide ones, the other
 * capitals, the rest. A flat per-letter guess ran 15% over on narrow words (Government's six sections hid on a 1280
 * laptop) and under on wide ones.
 */
const letterWidth = (ch: string): number => (/[fijlrtI ]/.test(ch) ? 4.7 : /[mwMW]/.test(ch) ? 13.4 : /[A-Z&]/.test(ch) ? 8.5 : 8.05);
export const labelWidth = (label: string): number => Array.from(label).reduce((n, ch) => n + letterWidth(ch), 0);

/**
 * The header width the section row needs, in px: each tab's padding, icon, word and marks (a count's pill with its word),
 * the group hairline and the row's own padding, with a 2% margin. Measured, not guessed: an estimate under the real row
 * wraps it onto two lines, one over it hides the row where it would fit.
 */
export function sectionRowWidth(sections: readonly RowSection[]): number {
    let w = 48;
    for (const s of sections) {
        w += 2 + 28 + 16 + 9 + labelWidth(s.label);
        if (s.count != null && s.count > 0) {
            w += 20 + String(s.count).length * 7 + (s.countFloor ? 7 : 0);
            if (s.countWord) w += 11 + s.countWord.length * 5.4;
        }
        if (s.fix) w += 9 + 30;
        if (s.unsaved) w += 9 + 6;
        if (s.startsGroup) w += 17;
    }
    return Math.ceil(w * 1.02);
}

// The header widths the row may switch at, smallest first, each with its three literal classes (Tailwind reads them from
// this source): the row from that width up, the section button below it, and the title row's foot from that width up (a
// two-section module's title row is the whole header below the break, a row of tabs sits under it above).
const ROW_AT: ReadonlyArray<readonly [number, string, string, string]> = [
    [512, '@min-[32rem]:block', '@min-[32rem]:hidden', '@min-[32rem]:pb-2.5'],
    [640, '@min-[40rem]:block', '@min-[40rem]:hidden', '@min-[40rem]:pb-2.5'],
    [768, '@min-[48rem]:block', '@min-[48rem]:hidden', '@min-[48rem]:pb-2.5'],
    [896, '@min-[56rem]:block', '@min-[56rem]:hidden', '@min-[56rem]:pb-2.5'],
    // A 1280 laptop beside the full sidebar has a 992px header, a 1024 window beside the collapsed one a 960px header.
    [960, '@min-[60rem]:block', '@min-[60rem]:hidden', '@min-[60rem]:pb-2.5'],
    [1024, '@min-[64rem]:block', '@min-[64rem]:hidden', '@min-[64rem]:pb-2.5'],
    [1152, '@min-[72rem]:block', '@min-[72rem]:hidden', '@min-[72rem]:pb-2.5'],
    [1280, '@min-[80rem]:block', '@min-[80rem]:hidden', '@min-[80rem]:pb-2.5'],
];
/** The row's, the button's and the title row's foot classes for these sections: the smallest width the whole row fits in on one line. */
export function rowBreak(sections: readonly RowSection[]): { row: string; button: string; pad: string } {
    const need = sectionRowWidth(sections);
    const at = ROW_AT.find(([px]) => px >= need) ?? ROW_AT[ROW_AT.length - 1];
    return { row: at[1], button: at[2], pad: at[3] };
}

/**
 * A choice in the sheet that leaves for a page with its own header: that header's title takes focus (ModuleHeader reads
 * this once, as it mounts), because the button the sheet would give focus back to is gone with the old page. The mark
 * lapses after the navigation's own render, so a header mounted later never takes focus for it.
 */
let sheetChoice = false;
export function markSheetChoice(): void {
    sheetChoice = true;
    setTimeout(() => { sheetChoice = false; }, 0);
}
export function takeSheetChoice(): boolean {
    const was = sheetChoice;
    sheetChoice = false;
    return was;
}
