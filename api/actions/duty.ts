import * as db from '../../lib/db.js';

// Foundation 03 — duty as a shift.
//
// The member's OWN availability, and nothing else: every handler here acts on
// `userId`, which the dispatcher forces to the authed caller (ACTOR_ID_FIELDS), so
// no payload can name another member's row. Nobody may set another member's duty —
// is therefore structural in this namespace; the one thing an officer may do to
// somebody else (CLEAR, attributed) lives in admin.ts.
//
// `duty:` is a PROTECTED prefix mapped to the EXISTING `user:toggle_duty`
// permission string (a tier input — the name stays), and the namespace is
// Client-refused above the permission gate. The old `user:toggle_duty` ACTION sat
// under the unprotected `user:` prefix, so any authenticated session — a Client
// included — could flip its own flag; that hole closes with the move.

/** Actor-id fields the dispatcher injects on every payload. */
interface ActorPayload {
    userId: number;
    organizationId: string;
}

/**
 * What a member says they are up for: the role, and nothing else. The db layer bounds it. A
 * `channel` or `location` a stale tab still sends is not read here, so it is never stored.
 */
interface StartPayload extends ActorPayload {
    capability?: string | null;
    /** The watch the member holds; asserted in-org by the db layer before it is read through. */
    watchId?: unknown;
}

/** The rota's and the watch verbs' fields, each bounded by the db layer (lib/dutyWatch.ts). */
interface WatchPayload extends ActorPayload {
    watchId?: unknown;
    capability?: unknown;
    weekOf?: unknown;
    days?: unknown;
    start?: unknown;
    end?: unknown;
    weeks?: unknown;
    timeZone?: unknown;
}

/** The dispatcher-injected caller (payload.user): the crew's net is checked against what THEY hear. */
interface CrewPayload extends ActorPayload {
    user?: db.ElementViewer & { id: number; timezone?: string | null; dateFormat?: string | null };
    elementId?: unknown;
    callsign?: unknown;
    capability?: unknown;
    seat?: unknown;
    netKey?: unknown;
    userShipId?: unknown;
}

/** The viewer hearableNets reads: the caller, never a payload's word about them. */
const hearer = (p: CrewPayload) => (p.user ? { ...p.user, id: p.userId, permissions: p.user.permissions ?? [] } : undefined);

export const dutyActions = {
    // A start while a shift is live is a top-up (same row) — idempotent by design,
    // so a double-click or a retried request never opens a second row.
    'duty:start': ({ userId, organizationId, capability, watchId }: StartPayload) =>
        db.startShift({ organizationId, userId, capability, watchId }),
    'duty:top_up': ({ userId, organizationId }: ActorPayload) => db.topUpShift({ organizationId, userId }),
    // Resolves false when nothing was live: going off twice is not an error.
    'duty:end': ({ userId, organizationId }: ActorPayload) => db.endShift({ organizationId, userId }),

    // Crews (lib/db/dutyCrews.ts). Each acts on the caller's OWN live shift (userId forced); a crew id from the
    // wire is asserted in-org before anything is read through it. The officer's stand-down is admin.ts's.
    'duty:form_crew': (p: CrewPayload) => db.formCrew({
        organizationId: p.organizationId, userId: p.userId, callsign: p.callsign, capability: p.capability,
        seat: p.seat, netKey: p.netKey, viewer: hearer(p),
    }),
    'duty:join_crew': (p: CrewPayload) => db.joinCrew({ organizationId: p.organizationId, userId: p.userId, elementId: p.elementId, seat: p.seat }),
    'duty:leave_crew': ({ userId, organizationId }: ActorPayload) => db.leaveCrew({ organizationId, userId }),
    'duty:set_seat': (p: CrewPayload) => db.setSeat({ organizationId: p.organizationId, userId: p.userId, seat: p.seat }),
    'duty:set_crew': (p: CrewPayload) => db.setCrew({
        organizationId: p.organizationId, userId: p.userId, elementId: p.elementId,
        callsign: p.callsign, capability: p.capability, netKey: p.netKey, viewer: hearer(p),
    }),
    'duty:set_hull': (p: CrewPayload) => db.setElementHull({
        organizationId: p.organizationId, userId: p.userId, userShipId: p.userShipId,
        actor: {
            id: p.userId, permissions: p.user?.permissions ?? [], clearanceLevel: p.user?.clearanceLevel ?? null,
            limitingMarkers: p.user?.limitingMarkers ?? null, timezone: p.user?.timezone ?? null, dateFormat: p.user?.dateFormat ?? null,
        },
    }),
    // The lead's own stand-down (user:toggle_duty); a dispatcher's is `duty:stand_down_crew` (request:dispatch).
    'duty:stand_down': (p: CrewPayload) => db.standDownOwnCrew({ organizationId: p.organizationId, userId: p.userId, elementId: p.elementId }),

    // Watches (lib/db/dutyWatches.ts). The rota is the keeper's: add, repeat a week, remove; `userId` (forced) is the
    // keeper, written as `created_by` and the remover. Claim ("Take") and drop are the member's own (user:toggle_duty).
    // Every slot id is asserted in-org before it is read through.
    'duty:add_watches': (p: WatchPayload) => db.addWatches({
        organizationId: p.organizationId, createdBy: p.userId, capability: p.capability, weekOf: p.weekOf,
        days: p.days, start: p.start, end: p.end, weeks: p.weeks, timeZone: p.timeZone,
    }),
    'duty:repeat_week': (p: WatchPayload) => db.repeatWatchWeek({
        organizationId: p.organizationId, createdBy: p.userId, weekOf: p.weekOf, timeZone: p.timeZone,
    }),
    'duty:remove_watch': (p: WatchPayload) => db.removeWatch({ organizationId: p.organizationId, removedBy: p.userId, watchId: p.watchId }),
    'duty:claim_watch': (p: WatchPayload) => db.claimWatch({ organizationId: p.organizationId, userId: p.userId, watchId: p.watchId }),
    'duty:drop_watch': (p: WatchPayload) => db.dropWatch({ organizationId: p.organizationId, userId: p.userId, watchId: p.watchId }),
};
