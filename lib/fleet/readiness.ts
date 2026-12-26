/**
 * readiness. Pure.
 *
 * Readiness is worked out when it is read, never on a timer, and it ADVISES: it refuses nobody a booking. Four
 * tests for a window: 1 Shared the claim level is Visible or better (a private hull is not assessed at all, and is
 * counted apart); 2 Sound condition Flyable, and cover not lapsed on the window's first day (LTI never lapses;
 * cover not
 *              Recorded passes, with its note; 3 Free no held booking overlapping the window, not lent out, and a hull
 *              in long-term storage fails Free for a window starting within STORAGE_NOTICE_HOURS. For a window tied to
 *              an operation the reader leaves out the hull's own booking for it, while the viewer reads it; 4 Crewable
 *              for a window tied to an operation: the operation's seats on the hull, as the reader's projection gives
 *              them; each open seat named by seat, each seated member lacking a certificate the seat asks for named, an
 *              ally's member by guest label and never assessed (their certificates are another org's). Otherwise not
 *              assessed, with its reason; a read that failed is unavailable. Never a percentage, never a score. A failed
 *              test 4 counts against "clear" like the other three (a hull passes or names the test it failed); a test
 *              not assessed or unavailable counts neither way. All of it advises. A member's hull is OWNER-GATED: any
 *              booking of it asks its owner. Org-owned hulls are not.
 */
import type { ClaimLevel } from './claim.js';
import type { HullCondition } from './condition.js';
import { coverStateOn } from './condition.js';

export const READINESS_DEFAULT_HOURS = 3;
export const READINESS_MAX_HOURS = 24;
/** A hull in long-term storage is not "tonight": it fails Free for a window that starts within this many hours. */
export const STORAGE_NOTICE_HOURS = 12;
/** How far ahead a readiness window may start. */
export const READINESS_MAX_AHEAD_DAYS = 60;

export type ReadinessFailure = 'needs_work' | 'in_repair' | 'destroyed' | 'cover_lapsed' | 'booked' | 'lent' | 'in_storage' | 'crew_short';

export const FAILURE_WORDS: Readonly<Record<ReadinessFailure, string>> = Object.freeze({
    needs_work: 'Needs work',
    in_repair: 'In repair',
    destroyed: 'Destroyed',
    cover_lapsed: 'Cover lapsed',
    booked: 'Booked',
    lent: 'Lent out',
    in_storage: 'In storage',
    crew_short: 'Crew short',
});

// ── Test 4: crew ──────────────────────────────────────────────────────────────────────────────────

/** Why test 4 was not assessed for a hull (the reason is said, never a pass or a zero). */
export type CrewNotAssessedReason = 'no_operation' | 'not_on_operation' | 'op_withheld' | 'operations_off' | 'academy_off';

export const CREW_REASON_WORDS: Readonly<Record<CrewNotAssessedReason, string>> = Object.freeze({
    no_operation: 'no operation chosen',
    not_on_operation: 'not on this operation',
    op_withheld: 'the operation is withheld from you',
    // Operations switched off is not a withholding: said as it is.
    operations_off: 'Operations is off',
    academy_off: 'the Academy is off',
});

/** A certificate a seat asks for. */
export interface CrewCertificate { id: number; name: string }

/** Who holds a seat, as the reader's projection gives them. `unnamed`: held and never named (a Client, by role id). */
export type CrewHolder =
    | { kind: 'member'; userId: number }
    | { kind: 'guest'; handle: string; orgCode: string }
    | { kind: 'unnamed' };

/** One seat of the operation on the hull: its name ("Seat 2 · Turret"), places, what it asks for and who holds it. */
export interface CrewSeat {
    slotId: number;
    label: string;
    capacity: number;
    wants: readonly CrewCertificate[];
    holders: readonly CrewHolder[];
}

/** What the Academy's reader says the seated members hold: held, and of those the stale ones (past the refresh). */
export interface CrewHoldings {
    held: ReadonlyMap<number, ReadonlySet<number>>;
    stale: ReadonlyMap<number, ReadonlySet<number>>;
}

export type CrewVerdict =
    | { state: 'not_assessed'; reason: CrewNotAssessedReason }
    | { state: 'unavailable' }
    | {
        state: 'assessed';
        /** Every seat held and no seated member lacking a certificate (allied and unnamed crew count neither way). */
        met: boolean;
        /** The hull is on the operation with no seat planned on it. */
        seatless: boolean;
        open: Array<{ slotId: number; label: string; open: number }>;
        lacking: Array<{ slotId: number; label: string; userId: number; certificates: Array<CrewCertificate & { stale: boolean }> }>;
        allied: Array<{ slotId: number; label: string; handle: string; orgCode: string }>;
        /** The Academy is off: only open places were counted, and no seat's certificate was asked about. */
        certificatesUnchecked?: true;
    };

export type CrewAssessed = Extract<CrewVerdict, { state: 'assessed' }>;

export const crewNotAssessed = (reason: CrewNotAssessedReason): CrewVerdict => ({ state: 'not_assessed', reason });

/**
 * Test 4 for one hull on an operation, from its seats. A certificate the seat asks for is met by holding it; held but
 * stale it is a gap (`stale: true`), unmet, as the shared checker counts it. An ally's member is drawn by their label
 * and never assessed: nothing of theirs is looked up. `holdings` null (the read failed, or was not made) with a member
 * on a seat that asks for a certificate is unavailable, never met.
 */
export function assessCrew(seats: readonly CrewSeat[], holdings: CrewHoldings | null): CrewVerdict {
    const open: CrewAssessed['open'] = [];
    const lacking: CrewAssessed['lacking'] = [];
    const allied: CrewAssessed['allied'] = [];
    for (const seat of seats) {
        const places = Math.max(1, Math.floor(Number(seat.capacity) || 1));
        if (seat.holders.length < places) open.push({ slotId: seat.slotId, label: seat.label, open: places - seat.holders.length });
        for (const who of seat.holders) {
            if (who.kind === 'guest') { allied.push({ slotId: seat.slotId, label: seat.label, handle: who.handle, orgCode: who.orgCode }); continue; }
            if (who.kind !== 'member' || seat.wants.length === 0) continue;
            if (!holdings) return { state: 'unavailable' };
            const held = holdings.held.get(who.userId);
            const stale = holdings.stale.get(who.userId);
            const gaps = seat.wants.flatMap((c) => (!held?.has(c.id) ? [{ ...c, stale: false }] : stale?.has(c.id) ? [{ ...c, stale: true }] : []));
            if (gaps.length > 0) lacking.push({ slotId: seat.slotId, label: seat.label, userId: who.userId, certificates: gaps });
        }
    }
    const seatless = seats.length === 0;
    return { state: 'assessed', met: !seatless && open.length === 0 && lacking.length === 0, seatless, open, lacking, allied };
}

export interface ReadinessHull {
    claimLevel: ClaimLevel;
    orgOwned: boolean;
    condition: HullCondition;
    coverUntil: string | null;
    coverLti: boolean;
    lentOut: boolean;
    inStorage: boolean;
    /** This hull's HELD bookings (any window; the test picks the overlapping ones). */
    held: ReadonlyArray<{ startsAt: string; endsAt: string }>;
    /** Test 4, from assessCrew or not assessed with its reason. Absent: not assessed, no operation chosen. */
    crew?: CrewVerdict;
}

export interface ReadinessWindow { startMs: number; endMs: number }

export interface ReadinessVerdict {
    sound: boolean;
    free: boolean;
    crew: CrewVerdict;
    /** No test failed: shared, sound, free, and crew not short (test 4 not assessed or unavailable counts neither way). */
    clear: boolean;
    failures: ReadinessFailure[];
    /** 'not_recorded' when Sound passed with no cover on record (said, not hidden). */
    coverNote: 'not_recorded' | null;
    ownerGated: boolean;
    /** The first held booking overlapping the window (the "Booked for …" sentence). */
    clash: { startsAt: string; endsAt: string } | null;
}

/** The verdict for a shared hull; null for a private one (not assessed — counted apart). */
export function assessHull(h: ReadinessHull, w: ReadinessWindow, nowMs: number): ReadinessVerdict | null {
    if (h.claimLevel === 'private' && !h.orgOwned) return null;
    const failures: ReadinessFailure[] = [];
    if (h.condition !== 'flyable') failures.push(h.condition);
    const day = new Date(w.startMs).toISOString().slice(0, 10);
    const cover = coverStateOn({ coverUntil: h.coverUntil, coverLti: h.coverLti }, day);
    if (cover === 'lapsed') failures.push('cover_lapsed');
    const sound = failures.length === 0;
    const clash = h.held.find((b) => Date.parse(b.startsAt) < w.endMs && Date.parse(b.endsAt) > w.startMs) ?? null;
    if (clash) failures.push('booked');
    if (h.lentOut) failures.push('lent');
    if (h.inStorage && w.startMs - nowMs < STORAGE_NOTICE_HOURS * 3_600_000) failures.push('in_storage');
    const free = !failures.some((f) => f === 'booked' || f === 'lent' || f === 'in_storage');
    const crew = h.crew ?? crewNotAssessed('no_operation');
    const crewShort = crew.state === 'assessed' && !crew.met;
    if (crewShort) failures.push('crew_short');
    return {
        sound, free, crew, clear: sound && free && !crewShort, failures,
        coverNote: cover === 'not_recorded' ? 'not_recorded' : null,
        ownerGated: !h.orgOwned,
        clash: clash ? { startsAt: clash.startsAt, endsAt: clash.endsAt } : null,
    };
}

/** Worst first: the most failed tests first, then the clear ones; ties by name (stable for the caller's key). */
export const worstFirst = (a: { failures: readonly unknown[] }, b: { failures: readonly unknown[] }): number => b.failures.length - a.failures.length;

/** The operation a window is tied to, off the wire (`op=`): a uuid, else refused (the handler answers 400). */
export const isOperationIdParam = (v: unknown): v is string =>
    typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/**
 * The window off the wire: `from` an ISO instant (absent = now), `hours` 1–24 (absent = 3). Null when either is
 * malformed or the start is more than READINESS_MAX_AHEAD_DAYS ahead or a day behind.
 */
export function readinessWindow(fromRaw: unknown, hoursRaw: unknown, nowMs: number): ReadinessWindow | null {
    let startMs = nowMs;
    if (fromRaw !== undefined && fromRaw !== null && fromRaw !== '') {
        if (typeof fromRaw !== 'string' || fromRaw.length > 40) return null;
        const ms = Date.parse(fromRaw);
        if (!Number.isFinite(ms)) return null;
        startMs = ms;
    }
    let hours = READINESS_DEFAULT_HOURS;
    if (hoursRaw !== undefined && hoursRaw !== null && hoursRaw !== '') {
        const n = typeof hoursRaw === 'number' ? hoursRaw : (typeof hoursRaw === 'string' && /^\d{1,2}$/.test(hoursRaw) ? Number(hoursRaw) : NaN);
        if (!Number.isInteger(n) || n < 1 || n > READINESS_MAX_HOURS) return null;
        hours = n;
    }
    if (startMs > nowMs + READINESS_MAX_AHEAD_DAYS * 86_400_000 || startMs < nowMs - 86_400_000) return null;
    return { startMs, endMs: startMs + hours * 3_600_000 };
}
