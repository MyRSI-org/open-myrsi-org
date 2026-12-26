/**
 * The pure measures behind the passage rail, the quorum line, the division grid, the empty chair and the ranked ballot.
 * No React, so the parts and their tests read one rule each. Every figure is said in words beside its mark; nothing
 * here animates (results appear, they never count up).
 */

const grouped = (n: number): string => Math.max(0, Math.round(n)).toLocaleString('en-GB');

// -- The passage rail (StepRail variant="passage") ----------------------------------------------------------------------

export interface PassageCount {
    done: number;
    of: number;
}

/** How far the current segment fills: its count when it has one (clamped to the segment), else the whole segment. */
export function passageFill(count: PassageCount | undefined): number {
    if (!count) return 1;
    const { done, of } = count;
    if (!Number.isFinite(done) || !Number.isFinite(of) || of <= 0) return 0;
    return Math.min(1, Math.max(0, done / of));
}

/** The current segment's count, on its own line under the word ("3 of 7"); null with nothing to measure. */
export function passageCountWords(count: PassageCount | undefined): string | null {
    if (!count || !Number.isFinite(count.done) || !Number.isFinite(count.of) || count.of <= 0) return null;
    return `${grouped(count.done)} of ${grouped(count.of)}`;
}

/**
 * Which segments keep their words on a phone (under sm): the current one, the next and the last, so a five-stage rail at
 * 390px never runs its words together. Every word is still said to a screen reader.
 */
export function passageWordsShownNarrow(index: number, currentIndex: number, total: number): boolean {
    if (currentIndex < 0) return index === 0 || index === total - 1;
    return index === currentIndex || index === currentIndex + 1 || index === total - 1;
}

/**
 * The finished segments a narrow rail draws without their words, and where their one short note goes ("3 done", under the
 * first of them), so bare green bars still say what they are. A leading run of two or more finished stages (the last stage
 * aside, which keeps its words) folds into that one note whether or not its first word would have shown, so the note never
 * sits beside a finished stage's own word ("Nominations 2 done"). Null when no finished segment loses its words.
 */
export function passageDoneHiddenNarrow(done: readonly boolean[], currentIndex: number): { count: number; at: number; hidden: number[] } | null {
    let run = 0;
    while (run < done.length - 1 && done[run] && run !== currentIndex) run += 1;
    if (run >= 2) return { count: run, at: 0, hidden: Array.from({ length: run }, (_, i) => i) };
    const hidden = done.flatMap((isDone, i) => (isDone && i !== currentIndex && !passageWordsShownNarrow(i, currentIndex, done.length) ? [i] : []));
    return hidden.length > 0 ? { count: hidden.length, at: hidden[0], hidden } : null;
}

// -- The quorum line (LevelBar `marker`) --------------------------------------------------------------------------------

/** Where the hard marker sits along the bar, 0 to 100; null when there is nothing to measure against. */
export function markerPercent(marker: number | null | undefined, level: number | null | undefined): number | null {
    if (typeof marker !== 'number' || !Number.isFinite(marker)) return null;
    if (typeof level !== 'number' || !Number.isFinite(level) || level <= 0) return null;
    return Math.min(100, Math.max(0, (marker / level) * 100));
}

/** The line is reached at or over it: turnout below the line is the fact the bar exists to show. */
export const markerReached = (held: number, marker: number): boolean => Number.isFinite(held) && held >= marker;

// -- The division grid ----------------------------------------------------------------------------------------------------

export type DivisionVote = 'for' | 'against' | 'abstain';

export interface DivisionSeatLike {
    /** Who sits in it; null or absent is a vacant seat. */
    holder?: string | null;
    /** How the seat voted; null or absent is a seat that has not voted. */
    vote?: DivisionVote | null;
}

export type DivisionCell = DivisionVote | 'not_voted' | 'vacant';

/** A seat's cell: its vote, or not voted (a holder who has not voted), or vacant (nobody in it, so nobody can vote). */
export function divisionCell(seat: DivisionSeatLike): DivisionCell {
    if (seat.vote === 'for' || seat.vote === 'against' || seat.vote === 'abstain') return seat.vote;
    return seat.holder ? 'not_voted' : 'vacant';
}

export interface DivisionTally {
    for: number;
    against: number;
    abstain: number;
    notVoted: number;
    vacant: number;
    seats: number;
}

export function divisionTally(seats: readonly DivisionSeatLike[]): DivisionTally {
    const t: DivisionTally = { for: 0, against: 0, abstain: 0, notVoted: 0, vacant: 0, seats: seats.length };
    for (const seat of seats) {
        const cell = divisionCell(seat);
        if (cell === 'not_voted') t.notVoted += 1;
        else if (cell === 'vacant') t.vacant += 1;
        else t[cell] += 1;
    }
    return t;
}

/** One part of the tally line; `waiting` is the seats that have not voted (the one part drawn in warn). */
export interface DivisionPart {
    key: 'for' | 'against' | 'abstain' | 'not_voted' | 'vacant';
    text: string;
}

/** The tally's parts in order, a zero part left out. */
export function divisionParts(t: DivisionTally): DivisionPart[] {
    const parts: Array<DivisionPart | false> = [
        t.for > 0 && { key: 'for', text: `${grouped(t.for)} for` },
        t.against > 0 && { key: 'against', text: `${grouped(t.against)} against` },
        t.abstain > 0 && { key: 'abstain', text: `${grouped(t.abstain)} abstained` },
        t.notVoted > 0 && { key: 'not_voted', text: `${grouped(t.notVoted)} ${t.notVoted === 1 ? 'has' : 'have'} not voted` },
        t.vacant > 0 && { key: 'vacant', text: `${grouped(t.vacant)} vacant` },
    ];
    return parts.filter((p): p is DivisionPart => p !== false);
}

/** "2 for · 1 against · 4 have not voted · 1 vacant": every seat accounted for, a zero part left out. */
export function divisionWords(t: DivisionTally): string {
    const parts = divisionParts(t);
    return parts.length > 0 ? parts.map((p) => p.text).join(' · ') : 'No seats';
}

// -- The empty chair ------------------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/** Whole days a seat has been empty since `since`; null when the start is not known (never a guessed 0). */
export function emptyDays(since: string | number | Date | null | undefined, nowMs: number): number | null {
    if (since === null || since === undefined) return null;
    const at = since instanceof Date ? since.getTime() : typeof since === 'number' ? since : Date.parse(since);
    if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return null;
    return Math.max(0, Math.floor((nowMs - at) / DAY_MS));
}

/** "13 days", "1 day", "Today"; null days (start not known) says nothing more than the seat is vacant. */
export function emptyChairDays(days: number | null | undefined): string | null {
    if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) return null;
    if (days < 1) return 'Today';
    const n = Math.floor(days);
    return `${grouped(n)} ${n === 1 ? 'day' : 'days'}`;
}

/** A vacancy gets worse with time: warn while it is young, risk from the threshold (13 days by default, as 1d draws it). */
export function emptyChairTone(days: number | null | undefined, riskFrom = 13): 'warn' | 'risk' {
    return typeof days === 'number' && days >= riskFrom ? 'risk' : 'warn';
}

// -- The ranked ballot ----------------------------------------------------------------------------------------------------

/** The order with the item at `from` moved to `to` (both clamped); the same array back when nothing moves. */
export function moveRank<T>(order: readonly T[], from: number, to: number): readonly T[] {
    if (from < 0 || from >= order.length) return order;
    const target = Math.min(order.length - 1, Math.max(0, to));
    if (target === from) return order;
    const next = order.slice();
    const [item] = next.splice(from, 1);
    next.splice(target, 0, item);
    return next;
}

/** "1st", "2nd", "3rd", "11th", "22nd". */
export function ordinal(n: number): string {
    const k = Math.floor(n);
    const tens = k % 100;
    if (tens >= 11 && tens <= 13) return `${k}th`;
    switch (k % 10) {
        case 1: return `${k}st`;
        case 2: return `${k}nd`;
        case 3: return `${k}rd`;
        default: return `${k}th`;
    }
}

/** "Drawn at random from 5 judges who can sit", the count alone. */
export function drawLineWords(eligibleCount: number): string {
    return `Drawn at random from ${grouped(eligibleCount)} ${eligibleCount === 1 ? 'judge' : 'judges'} who can sit`;
}

/** What a screen reader hears after a move: "Ander Kraus is now your 2nd choice of 3." */
export function rankAnnouncement(name: string, position: number, total: number): string {
    return `${name} is now your ${ordinal(position)} choice of ${grouped(total)}.`;
}
