/**
 * Seat time from the seat log. Pure.
 *
 * A member's time in a seat runs from a claim to the next release or claim of theirs (a move writes
 * a release then a claim), or to the operation's close. Every interval is clipped to the run,
 * [go-live, close]: a seat claimed while the operation was planned counts from go-live, and nothing
 * counts after the close. "Late" is the first seat more than ten minutes after go-live. A lapsed
 * duty shift keeps the seat: nothing here reads duty, so nothing but a release ends an interval
 * before the close.
 *
 * A reopened operation stood closed between each close and its reopen (025: operations.closed_spans, written by the
 * operation's guard trigger). None of that time is seat time or By-time: every interval and every roster span has the
 * closed spans taken out (openPieces), however many times it was reopened.
 */

/** Reading 19. */
export const LATE_AFTER_MS = 10 * 60 * 1000;

/** One span the operation stood closed, from its recorded close to its reopen (operations.closed_spans, 025). */
export interface ClosedSpan {
    fromMs: number;
    toMs: number;
}

/** A closed span as the database writes it (jsonb { from, to }, ISO times). */
export interface ClosedSpanWire {
    from: string;
    to: string;
}

/** operations.closed_spans as read: the well-formed spans, in the order written. Anything else is dropped. */
export function closedSpansWire(raw: unknown): ClosedSpanWire[] {
    if (!Array.isArray(raw)) return [];
    return raw.filter((s): s is ClosedSpanWire => typeof s === 'object' && s !== null
        && typeof (s as ClosedSpanWire).from === 'string' && typeof (s as ClosedSpanWire).to === 'string'
        && Number.isFinite(Date.parse((s as ClosedSpanWire).from)) && Number.isFinite(Date.parse((s as ClosedSpanWire).to)))
        .map((s) => ({ from: s.from, to: s.to }));
}

/** The closed spans in ms, from the wire (or the raw column): empty ones dropped. */
export function closedSpansOf(raw: unknown): ClosedSpan[] {
    return closedSpansWire(raw)
        .map((s) => ({ fromMs: Date.parse(s.from), toMs: Date.parse(s.to) }))
        .filter((s) => s.toMs > s.fromMs);
}

/** [fromMs, toMs] with every closed span taken out: the open pieces left, in order (none when nothing is left). */
export function openPieces(fromMs: number, toMs: number, closed: readonly ClosedSpan[] = []): Array<{ fromMs: number; toMs: number }> {
    if (!(toMs > fromMs)) return [];
    let pieces = [{ fromMs, toMs }];
    for (const c of closed) {
        const next: Array<{ fromMs: number; toMs: number }> = [];
        for (const p of pieces) {
            if (c.toMs <= p.fromMs || c.fromMs >= p.toMs) { next.push(p); continue; }
            if (c.fromMs > p.fromMs) next.push({ fromMs: p.fromMs, toMs: c.fromMs });
            if (c.toMs < p.toMs) next.push({ fromMs: c.toMs, toMs: p.toMs });
        }
        pieces = next;
    }
    return pieces;
}

/** How long [fromMs, toMs] was open: its length less every closed span inside it. */
export function openMs(fromMs: number, toMs: number, closed: readonly ClosedSpan[] = []): number {
    return openPieces(fromMs, toMs, closed).reduce((t, p) => t + (p.toMs - p.fromMs), 0);
}

export interface SeatEventInput {
    id: number;
    kind: 'claim' | 'release';
    /** NULL once the member row is gone: the event is skipped (nobody to credit). */
    userId: number | null;
    /** NULL once the seat is deleted. */
    slotId: number | null;
    /** ISO time. */
    at: string;
}

export interface SeatInterval {
    userId: number;
    slotId: number | null;
    fromMs: number;
    toMs: number;
}

export interface MemberSeatTime {
    userId: number;
    /** Whole minutes, rounded down, across every seat. */
    minutes: number;
    /** The start of the first clipped interval; null when the member never sat during the run. */
    firstSeatMs: number | null;
    late: boolean;
    /** The seat held longest (ms), for "who flew"; null when the seat is gone. */
    mainSlotId: number | null;
}

const byTime = (a: SeatEventInput, b: SeatEventInput): number => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    return ta !== tb ? ta - tb : a.id - b.id;
};

/** A seat held now (operation_slot_assignments, status 'assigned'). */
export interface HeldSeatInput {
    userId: number | null;
    slotId: number | null;
}

/**
 * Can the seat log vouch for who sat during the run? Under 015 every hold writes a claim (a member
 * taking a seat, an officer seating them, the go-live snapshot of the seats taken before it), so the log
 * saw every seat held during the run from its start. An operation that was live across the upgrade
 * breaks that in two visible ways: a seat held now that the log never saw claimed, and a release during
 * the run (a member leaving or moving) of a seat the log never saw claimed. Either one means seats were
 * taken before the log existed, so its facts would miss them ("nobody took a seat" when people did): it
 * does not vouch. `goLiveMs` NaN (unknown) counts every such release.
 */
export function seatLogVouches(events: readonly SeatEventInput[], holds: readonly HeldSeatInput[], goLiveMs: number): boolean {
    const claimed = new Set<number>();
    for (const e of [...events].sort(byTime)) {
        if (e.userId === null) continue;
        if (e.kind === 'claim') {
            claimed.add(e.userId);
            continue;
        }
        const at = Date.parse(e.at);
        const beforeTheRun = Number.isFinite(goLiveMs) && Number.isFinite(at) && at < goLiveMs;
        if (!claimed.has(e.userId) && !beforeTheRun) return false;
    }
    return holds.every((h) => h.userId === null || claimed.has(h.userId));
}

/** The run: go-live to close, and the spans it stood closed between (a reopened operation's). */
export interface RunWindow {
    startMs: number;
    endMs: number;
    closed?: readonly ClosedSpan[];
}

/** Every member's intervals, in the log's order, clipped to [startMs, endMs] with the closed spans taken out; empty ones dropped. */
export function seatIntervals(events: readonly SeatEventInput[], window: RunWindow): SeatInterval[] {
    if (!(window.endMs > window.startMs)) return [];
    const open = new Map<number, { slotId: number | null; fromMs: number }>();
    const raw: SeatInterval[] = [];
    for (const e of [...events].sort(byTime)) {
        if (e.userId === null || !Number.isFinite(Date.parse(e.at))) continue;
        const at = Date.parse(e.at);
        const current = open.get(e.userId);
        if (current) {
            raw.push({ userId: e.userId, slotId: current.slotId, fromMs: current.fromMs, toMs: at });
            open.delete(e.userId);
        }
        if (e.kind === 'claim') open.set(e.userId, { slotId: e.slotId, fromMs: at });
    }
    for (const [userId, o] of open) raw.push({ userId, slotId: o.slotId, fromMs: o.fromMs, toMs: window.endMs });
    const out: SeatInterval[] = [];
    for (const r of raw) {
        for (const piece of openPieces(Math.max(r.fromMs, window.startMs), Math.min(r.toMs, window.endMs), window.closed)) {
            out.push({ ...r, fromMs: piece.fromMs, toMs: piece.toMs });
        }
    }
    return out;
}

/** Seat time per member over the run. A member with no positive interval is absent. */
export function seatTimeByMember(events: readonly SeatEventInput[], window: RunWindow): Map<number, MemberSeatTime> {
    const intervals = seatIntervals(events, window);
    const acc = new Map<number, { ms: number; first: number; bySlot: Map<number | null, number> }>();
    for (const i of intervals) {
        const a = acc.get(i.userId) ?? { ms: 0, first: Number.POSITIVE_INFINITY, bySlot: new Map<number | null, number>() };
        a.ms += i.toMs - i.fromMs;
        a.first = Math.min(a.first, i.fromMs);
        a.bySlot.set(i.slotId, (a.bySlot.get(i.slotId) ?? 0) + (i.toMs - i.fromMs));
        acc.set(i.userId, a);
    }
    const out = new Map<number, MemberSeatTime>();
    for (const [userId, a] of acc) {
        let mainSlotId: number | null = null;
        let best = -1;
        for (const [slot, ms] of a.bySlot) {
            if (ms > best) { best = ms; mainSlotId = slot; }
        }
        out.set(userId, {
            userId,
            minutes: Math.floor(a.ms / 60000),
            firstSeatMs: Number.isFinite(a.first) ? a.first : null,
            late: Number.isFinite(a.first) && a.first > window.startMs + LATE_AFTER_MS,
            mainSlotId,
        });
    }
    return out;
}
