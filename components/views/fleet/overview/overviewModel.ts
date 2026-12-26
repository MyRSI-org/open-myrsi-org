import type { FleetBookingView, FleetConditionMark, FleetHull, FleetLoanListRow, FleetLoansView, FleetMaintenanceView } from '../../../../types';
import type { FleetListQuery } from '../../../../lib/addressable';
import type { ReadinessFailure } from '../../../../lib/fleet/readiness';
import { isOpenRequest } from '../fleetModel';
import { needsWorkRows } from '../maintenance/maintenanceModel';
import type { ReadinessWindowChoice } from '../readiness/readinessModel';

/**
 * The officer's Overview as rules, without a screen. Pure.
 *
 * "Needs you" is one list in the order an officer works it; an open insurance claim, oldest first, from
 * `fleet_maintenance`), what needs work or is in repair (the one marked longest ago first; the maintenance read's own
 * order), then cover lapsed and lapsing within 30 days. Each part comes from its own read; a read that failed is said
 * once in the list, never an empty part.
 */
export type NeedItem =
    | { kind: 'answer'; key: string; booking: FleetBookingView }
    | { kind: 'waiting'; key: string; booking: FleetBookingView }
    | { kind: 'loan'; key: string; hull: FleetHull; row: FleetLoanListRow }
    | { kind: 'claim'; key: string; hull: FleetHull; claim: Extract<NonNullable<FleetMaintenanceView['claims']>, { status: 'ok' }>['rows'][number] }
    | { kind: 'repair'; key: string; hull: FleetHull; mark: FleetConditionMark | null; unread: boolean; markFlyable: boolean }
    | { kind: 'lapsed'; key: string; hull: FleetHull }
    | { kind: 'lapsing'; key: string; hull: FleetHull; told: number };

const lapseAt = (b: FleetBookingView) => Date.parse(b.requestedUntil ?? b.startsAt);

/**
 * The list. `bookings` null: the week's read failed (no request part); `maintenance` null: that read failed; `loans`
 * null: the loans read failed (no loan part). A request on the viewer's own hull is only theirs to answer with
 * fleet:manage_own (the dispatcher's key), so without it the request is drawn as waiting.
 */
export function needsYou(bookings: readonly FleetBookingView[] | null, maintenance: FleetMaintenanceView | null, nowMs: number, canAnswer: boolean, loans: FleetLoansView | null = null): NeedItem[] {
    const open = (bookings ?? []).filter((b) => isOpenRequest(b, nowMs) && b.userShipId !== null).sort((a, b) => lapseAt(a) - lapseAt(b));
    const out: NeedItem[] = [
        ...open.filter((b) => b.mineToAnswer && canAnswer).map((b) => ({ kind: 'answer' as const, key: `a-${b.id}`, booking: b })),
        ...open.filter((b) => !(b.mineToAnswer && canAnswer)).map((b) => ({ kind: 'waiting' as const, key: `w-${b.id}`, booking: b })),
    ];
    if (loans && loans.open.status === 'ok') {
        for (const r of loans.open.rows) if (r.loan.state === 'overdue') out.push({ kind: 'loan', key: `o-${r.loan.id}`, hull: r.hull, row: r });
    }
    if (maintenance?.claims?.status === 'ok') {
        for (const c of maintenance.claims.rows) out.push({ kind: 'claim', key: `c-${c.hull.id}`, hull: c.hull, claim: c });
    }
    if (maintenance) {
        for (const r of needsWorkRows(maintenance.needsWork)) {
            if (r.hull.condition === 'destroyed') continue;
            out.push({ kind: 'repair', key: `r-${r.hull.id}`, hull: r.hull, mark: r.mark, unread: r.unread, markFlyable: r.markFlyable });
        }
        if (maintenance.cover.status === 'ok') {
            for (const h of maintenance.cover.lapsed) out.push({ kind: 'lapsed', key: `l-${h.id}`, hull: h });
            for (const { hull, told } of maintenance.cover.lapsingSoon) out.push({ kind: 'lapsing', key: `s-${hull.id}`, hull, told });
        }
    }
    return out;
}

export type NeedKind = NeedItem['kind'];

/** A line in Needs you: a thing to do, or "N more" for a kind that passed a few (it opens in place: nothing is lost). */
export type NeedLine = NeedItem | { kind: 'more'; key: string; of: NeedKind; n: number };

/** How many of one kind show before the rest fold into one "N more" line. A request on the viewer's own hull never folds. */
export const NEED_FOLD = 3;

/**
 * The lines Needs you draws: each kind past NEED_FOLD shows its first few (the order it is worked) and one line for the
 * rest, until the reader opens that kind. The answers asked of the viewer always show whole.
 */
export function needLines(items: readonly NeedItem[], opened: ReadonlySet<NeedKind>): NeedLine[] {
    const out: NeedLine[] = [];
    const seen = new Map<NeedKind, number>();
    const total = new Map<NeedKind, number>();
    for (const it of items) total.set(it.kind, (total.get(it.kind) ?? 0) + 1);
    for (const it of items) {
        const n = (seen.get(it.kind) ?? 0) + 1;
        seen.set(it.kind, n);
        const all = total.get(it.kind) ?? 0;
        const folds = it.kind !== 'answer' && !opened.has(it.kind) && all > NEED_FOLD + 1;
        if (!folds || n <= NEED_FOLD) out.push(it);
        else if (n === NEED_FOLD + 1) out.push({ kind: 'more', key: `more-${it.kind}`, of: it.kind, n: all - NEED_FOLD });
    }
    return out;
}

/** What each operation coming up already holds: held hulls and open requests, from the week's read (null: outside it). */
export function opTally(bookings: readonly FleetBookingView[] | null, window: { startsAt: string; endsAt: string } | null, op: { id: string; scheduledStart?: string | null }, nowMs: number): { booked: number; asked: number } | null {
    if (!bookings || !window || !op.scheduledStart) return null;
    const s = Date.parse(op.scheduledStart);
    // The week's read holds only what overlaps its seven days: an operation past it would read "none", which is not known.
    if (s >= Date.parse(window.endsAt)) return null;
    let booked = 0;
    let asked = 0;
    for (const b of bookings) {
        if (!b.operation || !b.operation.visible || b.operation.id !== op.id) continue;
        if (b.state === 'held') booked += 1;
        else if (isOpenRequest(b, nowMs)) asked += 1;
    }
    return { booked, asked };
}

/** The Hulls address a shortfall count opens: the same window, showing just those hulls. */
export function shortfallQuery(win: ReadinessWindowChoice, state: ReadinessFailure | 'clear'): FleetListQuery {
    const base: FleetListQuery = win.kind === 'next' ? { ready: 'next' } : win.kind === 'op' ? { op: win.id } : { at: new Date(win.startsAt).toISOString().replace(/\.\d{3}Z$/, 'Z'), hours: win.hours };
    return { ...base, state };
}
