/** One cell a seat up to this many seats; above it the strip is a bar with a tick every `SEAT_TICK_EVERY` seats. */
export const SEAT_CELLS_MAX = 24;
/**
 * A list row's strip (`sm`) shares a 132px slot with its "12 of 16": past this many seats its cells fall under 3px and run
 * into each other, so from here it is the bar.
 */
export const SEAT_CELLS_MAX_ROW = 12;
export const SEAT_TICK_EVERY = 4;

/** A whole count of seats: anything not a positive number is none. */
export const wholeSeats = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** "7 of 8 seats crewed, one of them yours": what the kit SeatStrip shows, for a screen reader and a title. */
export function seatStripWords(total: number, claimed: number, mine: boolean): string {
    const t = wholeSeats(total);
    const c = Math.min(wholeSeats(claimed), t);
    return `${c} of ${t} seat${t === 1 ? '' : 's'} crewed${mine && c > 0 ? ', one of them yours' : ''}`;
}

/** "Medic, Cutlass Red": the seat, then the element it sits on. */
export const mySeatLine = (mine: { label: string; element?: string | null }): string =>
    mine.element ? `${mine.label}, ${mine.element}` : mine.label;
