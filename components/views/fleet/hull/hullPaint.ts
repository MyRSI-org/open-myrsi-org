import type { FleetBookingView, FleetHull, FleetHullRecordView } from '../../../../types';
import type { HullCondition } from '../../../../lib/fleet/condition';
import type { ClaimLevel } from '../../../../lib/fleet/claim';

/**
 * What a Fleet act paints over the hull record's or the hangar's read from the press until the read after the write lands
 * (the kit's `usePendingAct` holds it); a hull's condition, claim level, berth, cover, storage mark or star, and a booking's
 * answer. Each act paints under its own key (one hull, one field; one booking), so two acts on one field queue and acts on
 * different fields go side by side. An act with no paint here (a loan, a repair, a retirement, a create) waits for its
 * answer where it was made.
 */
export type HullPatch = Partial<Pick<FleetHull, 'condition' | 'claimLevel' | 'berthId' | 'coverUntil' | 'coverLti' | 'inStorage' | 'isPrimary'>>;

type RecordBerth = Extract<FleetHullRecordView['berth'], { status: 'ok' }>['berth'];

export interface HullPaint {
    hull?: { id: number; patch: HullPatch };
    /** The record's berth block as the move paints it (the berths read's row; null: Somewhere else). */
    berth?: RecordBerth;
    booking?: { id: string; to: 'held' | 'gone' };
}

export interface PaintedAct { key: string; paint: HullPaint }

const hullKey = (id: number, field: string) => `hull:${id}:${field}`;

/**
 * The key and the paint of an act as it is sent, or null for an act that paints nothing. The payload is the one the action
 * takes (the same object goes to the server), so the paint is never a guess at a different write.
 */
export function paintOfAct(action: string, payload: Record<string, unknown>, berth?: RecordBerth): PaintedAct | null {
    const id = typeof payload.userShipId === 'number' ? payload.userShipId : null;
    switch (action) {
        case 'fleet:set_claim_level':
            return id === null ? null : { key: hullKey(id, 'claim'), paint: { hull: { id, patch: { claimLevel: payload.level as ClaimLevel } } } };
        case 'fleet:set_condition':
            return id === null ? null : { key: hullKey(id, 'condition'), paint: { hull: { id, patch: { condition: payload.condition as HullCondition } } } };
        case 'fleet:move_berth': {
            if (id === null) return null;
            const berthId = typeof payload.berthId === 'number' ? payload.berthId : null;
            return { key: hullKey(id, 'berth'), paint: { hull: { id, patch: { berthId } }, ...(berth !== undefined ? { berth } : {}) } };
        }
        case 'fleet:set_cover':
            return id === null ? null : {
                key: hullKey(id, 'cover'),
                paint: { hull: { id, patch: { coverLti: payload.lti === true, coverUntil: typeof payload.coverUntil === 'string' ? payload.coverUntil : null } } },
            };
        case 'fleet:set_markers':
            return id === null || typeof payload.inStorage !== 'boolean' ? null : { key: hullKey(id, 'storage'), paint: { hull: { id, patch: { inStorage: payload.inStorage } } } };
        case 'fleet:update_hull': {
            const updates = payload.updates as Record<string, unknown> | undefined;
            // Only the star paints: a name or a note is its own field's draft, already on screen.
            return id === null || !updates || typeof updates.isPrimary !== 'boolean' || Object.keys(updates).length !== 1 ? null
                : { key: hullKey(id, 'primary'), paint: { hull: { id, patch: { isPrimary: updates.isPrimary } } } };
        }
        case 'fleet:answer_booking':
            return typeof payload.bookingId === 'string' ? { key: `booking:${payload.bookingId}`, paint: { booking: { id: payload.bookingId, to: payload.approve === true ? 'held' : 'gone' } } } : null;
        case 'fleet:cancel_booking':
            return typeof payload.bookingId === 'string' ? { key: `booking:${payload.bookingId}`, paint: { booking: { id: payload.bookingId, to: 'gone' } } } : null;
        default:
            return null;
    }
}

type Pending = ReadonlyMap<string, HullPaint | null>;

/** A hull with every patch painted on it (the read's own object when nothing is painted). */
export function paintHull(hull: FleetHull, pending: Pending): FleetHull {
    let out = hull;
    for (const p of pending.values()) if (p?.hull && p.hull.id === hull.id) out = { ...out, ...p.hull.patch };
    return out;
}

/** The read's own array when nothing is painted (a memo over it holds). */
export function paintHulls(rows: FleetHull[], pending: Pending): FleetHull[] {
    return [...pending.values()].some((p) => p?.hull) ? rows.map((h) => paintHull(h, pending)) : rows;
}

/**
 * Bookings with their answers painted: an approval holds; a decline or a cancel leaves the list, or with `gone: 'keep'` stays
 * for the screen to animate out (`goneBookings` names them). The read's own array when nothing is painted.
 */
export function paintBookings<B extends Pick<FleetBookingView, 'id' | 'state'>>(rows: B[], pending: Pending, gone: 'drop' | 'keep' = 'drop'): B[] {
    const to = new Map<string, 'held' | 'gone'>();
    for (const p of pending.values()) if (p?.booking) to.set(p.booking.id, p.booking.to);
    if (to.size === 0) return rows;
    return rows.flatMap((b) => {
        const t = to.get(b.id);
        return t === 'gone' ? (gone === 'keep' ? [b] : []) : t === 'held' ? [{ ...b, state: 'held' as B['state'] }] : [b];
    });
}

/** The bookings painted as leaving (declined or cancelled, the answer not yet read back). */
export function goneBookings(pending: Pending): ReadonlySet<string> {
    const out = new Set<string>();
    for (const p of pending.values()) if (p?.booking?.to === 'gone') out.add(p.booking.id);
    return out;
}

/** The record as the screen draws it: the read with its pending acts painted over. */
export function paintRecord(record: FleetHullRecordView, pending: Pending): FleetHullRecordView {
    if (pending.size === 0) return record;
    let berth = record.berth;
    for (const p of pending.values()) if (p && p.berth !== undefined && p.hull?.id === record.hull.id) berth = { status: 'ok', berth: p.berth };
    return {
        ...record,
        hull: paintHull(record.hull, pending),
        berth,
        committed: record.committed.status === 'ok' ? { ...record.committed, rows: paintBookings(record.committed.rows, pending) } : record.committed,
    };
}
