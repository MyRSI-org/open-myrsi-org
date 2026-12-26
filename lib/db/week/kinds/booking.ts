// The week's `booking`: the held and requested bookings that overlap the week, never a loan's hold. Mine through My hangar's
// own path (subset `fleet_hangar`: fleet:manage_own, the Fleet switch, never a Client): the bookings on the viewer's own live
// hulls, never a private one (lib/db/fleetReads.ts readWeekHangarBookings). The org through the calendar's read (subset
// `fleet_calendar`: fleet:manage): the bookings on the shared hulls it shows this viewer (lib/db/fleetReadiness.ts
// readWeekCalendarBookings). Both read exactly (past BOOKING_READ_MAX the kind is `failed`, never a part). One row: the hull as
// projectHull gives it, the window, the holder in words, Requested. Never a private hull, a loan's hold, an operation's name
// the viewer cannot read, or who asked.

import { readWeekHangarBookings, type WeekBooking } from '../../fleetReads.js';
import { readWeekCalendarBookings } from '../../fleetReadiness.js';
import type { WeekAdapter } from '../registry.js';
import type { WeekRow, WeekScope } from '../../../week/kinds.js';
import type { FleetHull } from '../../../../types.js';

/** Fleet's own words for a booking's holder (components/views/fleet/fleetModel.ts opLabel, opName). */
export const BOOKING_WEEK_WORDS = Object.freeze({
    forOp: (name: string) => `For Op ${name}`,
    forAnOp: 'For an operation',
    yours: 'Your reservation',
    owners: 'Reserved by the owner',
    crew: 'A crew',
    requested: 'Requested',
});

/** A hull's record (lib/addressable.ts ENTITY_VIEWS.hull). */
export const hullWeekLink = (userShipId: number): string => `?view=fleet&hull=${userShipId}`;
/** The hull's name as projectHull gives it, else its model's. */
export const hullWeekName = (h: FleetHull): string => (typeof h.name === 'string' && h.name.trim() !== '' ? h.name : h.ship?.name ?? 'Ship');

function holderWords(w: WeekBooking): string {
    const b = w.booking;
    if (b.holderKind === 'operation') return b.operation && b.operation.visible ? BOOKING_WEEK_WORDS.forOp(b.operation.name) : BOOKING_WEEK_WORDS.forAnOp;
    if (b.holderKind === 'owner_reserved') return w.hull.mine ? BOOKING_WEEK_WORDS.yours : BOOKING_WEEK_WORDS.owners;
    return BOOKING_WEEK_WORDS.crew;
}

/** A week row of one booking, field by field. */
export function bookingWeekRow(w: WeekBooking): WeekRow {
    const row: WeekRow = {
        kind: 'booking',
        id: w.booking.id,
        title: hullWeekName(w.hull),
        sub: holderWords(w),
        at: w.booking.startsAt,
        endsAt: w.booking.endsAt,
        link: hullWeekLink(w.hull.id),
        mine: w.hull.mine,
    };
    if (w.booking.state === 'requested') row.status = BOOKING_WEEK_WORDS.requested;
    return row;
}

const MINE: readonly WeekScope[] = ['mine'];
const ORG: readonly WeekScope[] = ['org'];

export const bookingWeekAdapter: WeekAdapter = {
    kind: 'booking',
    parts: [
        { key: 'hangar', mirrors: { subset: 'fleet_hangar' }, scopes: MINE },
        { key: 'calendar', mirrors: { subset: 'fleet_calendar' }, scopes: ORG },
    ],
    scopes: ['mine', 'org'],
    statements: 1,
    async read({ organizationId, viewer, scope, window, parts, clientRoleId }) {
        const ask = { from: window.from, to: window.to, clientRoleId };
        const read = scope === 'mine'
            ? (parts.includes('hangar') ? await readWeekHangarBookings(organizationId, viewer, ask) : [])
            : (parts.includes('calendar') ? await readWeekCalendarBookings(organizationId, viewer, ask) : []);
        return { rows: read.filter((w) => w.booking.holderKind !== 'loan').map(bookingWeekRow), more: false, partial: false };
    },
};
