/**
 * The chamber's pure half (v16 design wave, the government chamber): where each seat sits in each of the four layouts,
 * the order seats take for a colouring, and the tally a chamber says in words. No React, no imports but the division's
 * own cell rule, so the geometry is tested on its own.
 */
import { CHAMBER_LAYOUTS, isChamberLayout, type ChamberLayout } from '../../../../lib/governmentSwitch';
import { divisionCell, type DivisionCell, type DivisionVote } from './governmentMeasure';

/** The four arrangements a chamber is drawn in (chosen per chamber in the console; hemicycle by default). */
export { CHAMBER_LAYOUTS, isChamberLayout, type ChamberLayout };
export const DEFAULT_CHAMBER_LAYOUT: ChamberLayout = 'hemicycle';
export const CHAMBER_LAYOUT_WORDS: Readonly<Record<ChamberLayout, string>> = Object.freeze({
    benches: 'Facing benches', hemicycle: 'Hemicycle', horseshoe: 'Horseshoe', round: 'Round table',
});


/** What the seats are coloured by: the live division, who sits in each, or the office each belongs to. */
export type ChamberColouring = 'vote' | 'holder' | 'office';

export interface ChamberSeatLike {
    key: string;
    office: string;
    holder?: string | null;
    vote?: DivisionVote | null;
}

/** The drawing's box; every layout fits its seats inside it. */
export const CHAMBER_BOX = Object.freeze({ w: 320, h: 200 });

export interface SeatPoint { x: number; y: number }

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Rows a chamber of n seats is drawn in. */
function rowsFor(n: number, perRow: number): number {
    return Math.max(1, Math.min(6, Math.ceil(n / perRow)));
}

/** Split n seats over rows in proportion to each row's length (longest last), every row at least one seat. */
function spread(n: number, lengths: readonly number[]): number[] {
    const total = lengths.reduce((a, b) => a + b, 0);
    const counts = lengths.map((l) => Math.max(1, Math.floor((n * l) / total)));
    let given = counts.reduce((a, b) => a + b, 0);
    for (let i = counts.length - 1; given < n; i = (i - 1 + counts.length) % counts.length) { counts[i] += 1; given += 1; }
    for (let i = counts.length - 1; given > n; i = (i - 1 + counts.length) % counts.length) { if (counts[i] > 1) { counts[i] -= 1; given -= 1; } }
    return counts;
}

/** Rows of a half circle facing the chair at the foot; seats run from the left end to the right. */
function hemicycle(n: number): SeatPoint[] {
    const { w, h } = CHAMBER_BOX;
    const cx = w / 2;
    const cy = h - 16;
    const rows = rowsFor(n, 14);
    const outer = Math.min(w / 2 - 14, h - 30);
    const inner = rows === 1 ? outer : outer * 0.45;
    const radii = Array.from({ length: rows }, (_, i) => (rows === 1 ? outer : inner + ((outer - inner) * i) / (rows - 1)));
    const counts = spread(n, radii);
    const pts: Array<SeatPoint & { a: number }> = [];
    radii.forEach((r, ri) => {
        const c = counts[ri];
        for (let i = 0; i < c; i++) {
            const a = c === 1 ? Math.PI / 2 : Math.PI - (Math.PI * i) / (c - 1);
            pts.push({ x: cx + r * Math.cos(a), y: cy - r * Math.sin(a), a });
        }
    });
    // Left to right across every row, so a colouring's groups sit together as wedges.
    return pts.sort((p, q) => q.a - p.a).map(({ x, y }) => ({ x: round2(x), y: round2(y) }));
}

/** Two benches facing across the floor: the first half of the seats on the far bench, the rest on the near one. */
function benches(n: number): SeatPoint[] {
    const { w, h } = CHAMBER_BOX;
    const far = Math.ceil(n / 2);
    const near = n - far;
    const rowsPerSide = Math.max(1, Math.min(3, Math.ceil(far / 12)));
    const pts: SeatPoint[] = [];
    const side = (count: number, top: boolean) => {
        const perRow = Math.ceil(count / rowsPerSide);
        for (let i = 0; i < count; i++) {
            const row = Math.floor(i / perRow);
            const col = i % perRow;
            const inRow = Math.min(perRow, count - row * perRow);
            const span = w - 80;
            const x = 40 + (inRow === 1 ? span / 2 : (span * col) / (perRow - 1 || 1));
            const y = top ? h / 2 - 26 - row * 22 : h / 2 + 26 + row * 22;
            pts.push({ x: round2(x), y: round2(y) });
        }
    };
    side(far, true);
    side(near, false);
    return pts;
}

/** Rows on three sides, open to the chair: down the left, across the foot, up the right. */
function horseshoe(n: number): SeatPoint[] {
    const { w, h } = CHAMBER_BOX;
    const rows = rowsFor(n, 20);
    const pts: SeatPoint[] = [];
    const lengths = Array.from({ length: rows }, (_, r) => {
        const inset = r * 20;
        const sideLen = h - 40 - inset;
        const footLen = w - 80 - 2 * inset;
        return 2 * sideLen + footLen;
    }).reverse();
    const counts = spread(n, lengths).reverse();
    for (let r = 0; r < rows; r++) {
        const inset = r * 20;
        const left = 30 + inset;
        const right = w - 30 - inset;
        const top = 20;
        const bottom = h - 20 - inset;
        const sideLen = bottom - top;
        const footLen = right - left;
        const total = 2 * sideLen + footLen;
        const c = counts[r];
        for (let i = 0; i < c; i++) {
            const d = c === 1 ? total / 2 : (total * i) / (c - 1);
            let x: number; let y: number;
            if (d <= sideLen) { x = left; y = top + d; }
            else if (d <= sideLen + footLen) { x = left + (d - sideLen); y = bottom; }
            else { x = right; y = bottom - (d - sideLen - footLen); }
            pts.push({ x: round2(x), y: round2(y) });
        }
    }
    return pts;
}

/** One table, every seat level: one ring, two for a large board. */
function roundTable(n: number): SeatPoint[] {
    const { w, h } = CHAMBER_BOX;
    const cx = w / 2;
    const cy = h / 2;
    const rings = n > 24 ? 2 : 1;
    const radii = rings === 1 ? [h / 2 - 22] : [h / 2 - 48, h / 2 - 18];
    const counts = spread(n, radii);
    const pts: SeatPoint[] = [];
    radii.forEach((r, ri) => {
        const c = counts[ri];
        for (let i = 0; i < c; i++) {
            const a = -Math.PI / 2 + (2 * Math.PI * i) / c;
            pts.push({ x: round2(cx + r * Math.cos(a)), y: round2(cy + r * Math.sin(a)) });
        }
    });
    return pts;
}

/** Where each of n seats sits in a layout: exactly n points, inside the box. */
export function chamberSeatPoints(layout: ChamberLayout, n: number): SeatPoint[] {
    const count = Math.max(0, Math.floor(n));
    if (count === 0) return [];
    if (layout === 'benches') return benches(count);
    if (layout === 'horseshoe') return horseshoe(count);
    if (layout === 'round') return roundTable(count);
    return hemicycle(count);
}

/** A seat's radius for n seats in a layout: smaller as the chamber fills, never under 3.5. */
export function chamberSeatRadius(layout: ChamberLayout, n: number): number {
    const base = layout === 'round' ? 13 : 11;
    if (n <= 8) return base;
    return Math.max(3.5, round2(base * Math.sqrt(8 / n)));
}

const VOTE_ORDER: Readonly<Record<DivisionCell, number>> = Object.freeze({ for: 0, abstain: 1, not_voted: 2, vacant: 3, against: 4 });

/**
 * The order seats are drawn in for a colouring: by the vote (for at one end, against at the other, so the sides read as
 * blocks), by who sits (held, then vacant), or by office (each office together). The caller's order breaks ties.
 */
export function orderSeats<S extends ChamberSeatLike>(seats: readonly S[], colouring: ChamberColouring): S[] {
    const indexed = seats.map((s, i) => ({ s, i }));
    const rank = (s: S): string | number => {
        if (colouring === 'vote') return VOTE_ORDER[divisionCell(s)];
        if (colouring === 'holder') return s.holder ? 0 : 1;
        return s.office;
    };
    indexed.sort((a, b) => {
        const ra = rank(a.s); const rb = rank(b.s);
        if (ra < rb) return -1;
        if (ra > rb) return 1;
        return a.i - b.i;
    });
    return indexed.map((x) => x.s);
}

/** The offices in a chamber, in their first seat's order, each with its seats and how many are held. */
export function officesOf(seats: readonly ChamberSeatLike[]): Array<{ office: string; seats: number; held: number }> {
    const by = new Map<string, { office: string; seats: number; held: number }>();
    for (const s of seats) {
        const o = by.get(s.office) ?? { office: s.office, seats: 0, held: 0 };
        o.seats += 1;
        if (s.holder) o.held += 1;
        by.set(s.office, o);
    }
    return [...by.values()];
}

export interface ChamberCount { for: number; against: number; abstain: number }

/** "9 for, 4 against, 2 abstained": a tally in words. */
export function tallyWords(t: ChamberCount): string {
    return `${t.for} for, ${t.against} against, ${t.abstain} abstained`;
}

/**
 * The offices over EVERY seat drawn beside one key, in their first seat's order. Office i takes the i-th office hue in each
 * chamber and in the key alike, so the callers number them once over all their chambers and pass the order to each.
 */
export function officeOrderOf(seats: readonly ChamberSeatLike[]): string[] {
    return officesOf(seats).map((o) => o.office);
}

/** Each office's place: the order given, then any office of these seats it does not name, in their first seat's order. */
export function officeIndexOf(order: readonly string[] | undefined, seats: readonly ChamberSeatLike[]): Map<string, number> {
    const index = new Map<string, number>();
    for (const o of order ?? []) if (!index.has(o)) index.set(o, index.size);
    for (const o of officeOrderOf(seats)) if (!index.has(o)) index.set(o, index.size);
    return index;
}

/**
 * Office hues, in the offices' order. Never ok or risk (the vote's), warn, caution (Intelligence's alone), trace (an empty
 * seat's line), actor (the org-as-actor mark) or a retired violet. A seat's fill and its key swatch are one entry, so the two
 * cannot drift.
 */
export const OFFICE_HUES: ReadonlyArray<{ token: string; fill: string; swatch: string }> = Object.freeze([
    { token: 'accent', fill: 'fill-accent stroke-accent', swatch: 'bg-accent' },
    { token: 'ink', fill: 'fill-ink stroke-ink', swatch: 'bg-ink' },
    { token: 'info', fill: 'fill-info stroke-info', swatch: 'bg-info' },
    { token: 'mute', fill: 'fill-mute stroke-mute', swatch: 'bg-mute' },
    { token: 'ink-2', fill: 'fill-ink-2 stroke-ink-2', swatch: 'bg-ink-2' },
    { token: 'faint', fill: 'fill-faint stroke-faint', swatch: 'bg-faint' },
]);
export const officeHue = (i: number) => OFFICE_HUES[i % OFFICE_HUES.length];
