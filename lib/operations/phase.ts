/**
 * The operation's phases, its status moves and the rule every op-scoped action is held to. Pure (no
 * database, no I/O): the server's one write guard (lib/db/opPhase.ts) and the dispatcher's deputy
 * bypass read these tables, and the client reads the same words and limits.
 *
 * An operation is one record opened in three phases, PLAN, RUN and DEBRIEF, and its status decides
 * which one opens (never the clock or the seats). The order (situation, mission, schedule, place,
 * comms…) freezes at go-live: after it, a change is a logged order. The debrief locks at the org's
 * number of days after close.
 */
import { OperationStatus, type OperationsConfig } from '../../types.js';
import { hullAllowancePercentOf, seatRolesOf } from './splitBasis.js';

export type OperationPhaseKey = 'plan' | 'run' | 'debrief';

/** The phase a status opens (placement only, nothing derived from the clock or the seats). */
export function phaseOfStatus(status: string | null | undefined): OperationPhaseKey {
    if (status === OperationStatus.Active) return 'run';
    if (status === OperationStatus.Concluded) return 'debrief';
    return 'plan';
}

/**
 * The Operations rework: the page is tabs, S · M · E · A · C, then Live and Debrief. A notice's deep link names a tab
 * (`&tab=`), or none for the status's own; stored links that name `&phase=` are redirected by the client's parser. The
 * five order tabs are ORDER_SECTIONS.
 */
export const OPERATION_LINK_TABS = Object.freeze(['situation', 'mission', 'execution', 'admin', 'command', 'live', 'debrief'] as const);
export type OperationLinkTab = typeof OPERATION_LINK_TABS[number];

/** `?view=operation-detail&operation=<id>[&tab=<tab>]` — the one link builder the server's notices use. */
export function operationLink(operationId: string, tab: OperationLinkTab | null): string {
    return `?view=operation-detail&operation=${operationId}${tab ? `&tab=${tab}` : ''}`;
}

/** The tab a status opens on its own: Live while Active, Debrief once Concluded, else the order (no tab). */
export function tabOfStatus(status: string | null | undefined): OperationLinkTab | null {
    if (status === OperationStatus.Active) return 'live';
    if (status === OperationStatus.Concluded) return 'debrief';
    return null;
}

/** The five status moves. Each is a human act: nothing goes live or closes by the clock. */
export type OperationTransition = 'publish' | 'unpublish' | 'goLive' | 'close' | 'reopen';

export const OPERATION_TRANSITIONS: Readonly<Record<OperationTransition, { readonly from: readonly OperationStatus[]; readonly to: OperationStatus }>> = Object.freeze({
    publish: { from: [OperationStatus.Planning], to: OperationStatus.Scheduled },
    unpublish: { from: [OperationStatus.Scheduled], to: OperationStatus.Planning },
    goLive: { from: [OperationStatus.Planning, OperationStatus.Scheduled], to: OperationStatus.Active },
    close: { from: [OperationStatus.Active], to: OperationStatus.Concluded },
    reopen: { from: [OperationStatus.Concluded], to: OperationStatus.Active },
});

/** The move from one status to another, or null when there is none (the same status included). */
export function transitionBetween(from: string | null | undefined, to: string | null | undefined): OperationTransition | null {
    for (const [name, t] of Object.entries(OPERATION_TRANSITIONS) as Array<[OperationTransition, (typeof OPERATION_TRANSITIONS)[OperationTransition]]>) {
        if (t.to === to && (t.from as readonly string[]).includes(String(from))) return name;
    }
    return null;
}

/** A RUN deputy may go live and close, nothing else. */
export const DEPUTY_TRANSITIONS: readonly OperationTransition[] = Object.freeze(['goLive', 'close']);

/**
 * What an action may do, by the operation's status: plan the order: Planning or Scheduled; after
 * go-live it is frozen. live until the operation concludes. status the status moves
 * (OPERATION_TRANSITIONS decides). delete Planning or Scheduled only: an operation that ran stays on
 * the record. money any status until the debrief locks. debrief Concluded, and before the lock.
 * anytime no status rule (marking a debrief action done, the paid mark by hand). read a read: no
 * status rule, the projection decides what the caller gets. invite the invited org's own answer to a
 * joint-operation invite (not the host's guard).
 */
export type OperationActionClass = 'plan' | 'live' | 'status' | 'delete' | 'money' | 'debrief' | 'anytime' | 'read' | 'invite';

export interface OperationActionRule {
    readonly cls: OperationActionClass;
    /** Only the host org may do it: an accepted ally's managers run nothing on the host's operation. */
    readonly hostOnly: boolean;
    /** Only the operation's staff (host-org operations:manage, or its owner) — or a deputy where `deputy` is set. */
    readonly staffOnly: boolean;
    /** A live RUN grant may do it (RUN_SCOPE): the dispatcher's deputy bypass covers exactly these. */
    readonly deputy: boolean;
    /**
     * The Operations rework: an ACCEPTED ally's officer (operations:manage in their own org) passes the host-only and
     * staff-only steps — and the handler then requires the TARGET member to be of the caller's own org (lib/db/opPhase.ts
     * assertAllyOwnTarget: a cross-org target is a SecurityDenial). Host staff keep everything.
     */
    readonly allyOwn: boolean;
}

const rule = (cls: OperationActionClass, hostOnly: boolean, staffOnly: boolean, deputy = false, allyOwn = false): OperationActionRule =>
    Object.freeze({ cls, hostOnly, staffOnly, deputy, allyOwn });

/**
 * EVERY op-scoped action (one that names an operation) and its rule. tests/opPhaseRules.test.ts holds
 * this to the action map: an `operation:*` action that names an operation and is missing here is
 * refused by the write guard (no rule, no write).
 */
export const OPERATION_ACTION_RULES: Readonly<Record<string, OperationActionRule>> = Object.freeze({
    // Reads: the projection decides what comes back.
    'operation:get_details': rule('read', false, false),
    // The board stream's admission: a read of the board, any full reader's.
    'operation:board_admit': rule('read', false, false),
    'operation:get_participant_ships': rule('read', false, false),
    'operation:template:from_operation': rule('read', false, false),
    // Who the seat and deputy pickers may offer: the handler admits the staff and a live deputy (host), and an accepted
    // ally's officer (allyOwn) — who is sent their OWN org's members only, the ones their add and seat may name.
    'operation:get_eligible_members': rule('read', true, false, false, true),
    // The fill panel's sortie counts; the handler admits the host's staff and a live deputy only.
    'operation:get_seat_sorties': rule('read', true, false),
    'operation:get_seat_holdings': rule('read', true, false),

    // The record's own life.
    'operation:update': rule('plan', true, true), // settings-only edits run as 'live' (updateClassOf)
    'operation:update_status': rule('status', true, true, true),
    'operation:delete': rule('delete', true, true),
    'operation:repost_announcement': rule('live', true, true),
    // Its acts carry their own status rules (make once published, remove once concluded).
    'operation:discord_channel': rule('anytime', true, true),
    'operation:get_discord_channel': rule('read', false, false),
    'operation:invite_ally': rule('live', true, true),
    'operation:remove_ally': rule('live', false, false), // the host removes any ally; an ally removes only itself
    'operation:grant_run': rule('live', true, true),
    'operation:revoke_run': rule('live', true, true),

    // The roster and the seats. Joining needs no seat: set_intent is "I'm in" (the roster), Maybe or Can't (021's
    // operation_intents, never a roster row).
    'operation:join': rule('live', false, false),
    'operation:set_intent': rule('live', false, false),
    // Self before go-live; an officer until settled — host staff anyone, an accepted ally's officer their own org's
    // until the close (the guard holds allyOwn to an operation that has not concluded).
    'operation:leave': rule('anytime', false, false, false, true),
    'operation:claim_seat': rule('live', false, false),
    'operation:release_seat': rule('live', false, false),
    // An "Ask first" seat (021's ask_first): a member asks, command answers. The answer is owed work.
    'operation:request_seat': rule('live', false, false),
    'operation:withdraw_seat_request': rule('live', false, false),
    'operation:answer_seat_request': rule('live', true, true, true, true),
    'operation:assign_slot': rule('live', true, true, true, true),
    'operation:remove_slot_assignment': rule('live', true, true, true, true),
    'operation:add_participant': rule('money', true, true, true, true),
    'operation:update_participant': rule('money', true, true),
    'operation:toggle_ready': rule('live', false, false),
    'operation:update_participant_live_status': rule('live', false, false),
    'operation:reset_readiness': rule('live', true, true, true),
    'operation:bring_hull': rule('live', true, false),
    'operation:withdraw_hull': rule('live', true, false),

    // The order (PLAN): frozen at go-live.
    'operation:add_phase': rule('plan', true, true),
    'operation:update_phase': rule('plan', true, true),
    'operation:delete_phase': rule('plan', true, true),
    'operation:add_schedule_entry': rule('plan', true, true),
    'operation:update_schedule_entry': rule('plan', true, true),
    'operation:delete_schedule_entry': rule('plan', true, true),
    'operation:add_task': rule('plan', true, true),
    'operation:update_task': rule('plan', true, true),
    'operation:delete_task': rule('plan', true, true),
    // Built while it runs too: command roles, seats and logistics are added and edited after go-live, each live
    // change a log line; a deputy builds the command list and the seats. Deletes stay PLAN (a seat that ran stays
    // on the record: empty it instead).
    'operation:add_command_node': rule('live', true, true, true),
    'operation:update_command_node': rule('live', true, true, true),
    'operation:delete_command_node': rule('plan', true, true),
    'operation:add_ship_slot': rule('live', true, true, true),
    'operation:update_ship_slot': rule('live', true, true, true),
    'operation:delete_ship_slot': rule('plan', true, true),
    'operation:add_logistics': rule('live', true, true),
    'operation:update_logistics': rule('live', true, true),
    'operation:delete_logistics': rule('plan', true, true),

    // RUN.
    'operation:update_live_status': rule('live', true, true, true),
    'operation:set_element_status': rule('live', true, true, true),
    'operation:advance_phase': rule('live', true, true, true),
    'operation:nudge': rule('live', true, true, true),
    'operation:issue_order': rule('live', true, true, true),
    'operation:broadcast_alert': rule('live', true, true, true),
    'operation:timeline_add': rule('live', false, false),
    'operation:fulfill_logistics': rule('live', false, false),
    // The board: the staff and the deputies draw on it; members and allies read it.
    'operation:add_board_element': rule('live', true, true, true),
    'operation:update_board_element': rule('live', true, true, true),
    'operation:delete_board_element': rule('live', true, true, true),

    'operation:add_uec': rule('money', true, true),
    'operation:add_cost': rule('money', true, true),
    'operation:set_payout_mode': rule('money', true, true),
    'operation:set_payout_splits': rule('money', true, true),
    // The paid mark by hand: no status rule, so a Concluded operation and one past the debrief lock are marked too; the
    // writer refuses a settled one and any while Finances is on.
    'operation:set_payout_paid': rule('anytime', true, true),

    // DEBRIEF.
    'operation:add_aar_entry': rule('debrief', false, false),
    'operation:delete_aar_entry': rule('debrief', false, false), // its author or the staff
    'operation:generate_aar_summary': rule('debrief', true, true),
    'operation:save_debrief': rule('debrief', true, true),
    'operation:add_action': rule('debrief', true, true),
    'operation:complete_action': rule('anytime', false, false), // its assignee or the staff

    // awards. Nominate on the wall: the handler's staff-or-deputy line (a commander without the award permission nominates).
    // Issue in the debrief: the award permission alone, staff or not. The read also after the lock, read only then (the
    // handler holds it to a Concluded operation).
    'operation:nominate_award': rule('live', true, false),
    'operation:drop_nomination': rule('debrief', true, false),
    'operation:issue_awards': rule('debrief', true, false),
    'operation:get_awards': rule('read', true, false),

    // A repeating operation: each names an instance, in the order's own class. The handler holds them to operations:manage itself,
    // past the owner's door: a creator who lost the permission does not take their series back.
    'operation:make_series': rule('plan', true, true),
    'operation:update_series': rule('plan', true, true),
    'operation:stop_series': rule('plan', true, true),
});

/**
 * The actions the dispatcher's op-owner door reaches; the op-scoped actions above (each names the operation its owner is
 * judged on), never an invite's answer (the guest org's act) nor a template's (keyed on the template, not the operation). An
 * action outside it (operation:create, operation:get_eligible_deputies: neither is about the operation named) is its
 * permission's alone, whatever operation the payload names.
 */
export const OWNER_DOOR_ACTIONS: ReadonlySet<string> = new Set(
    Object.keys(OPERATION_ACTION_RULES).filter((action) =>
        !action.startsWith('operation:template:')),
);

/**
 * RUN_SCOPE: the actions a live RUN grant reaches. The dispatcher's deputy bypass covers these and
 * nothing else, and only while the operation is Scheduled or Active (lib/db/opGrants.ts).
 */
export const RUN_SCOPE: readonly string[] = Object.freeze(
    Object.entries(OPERATION_ACTION_RULES).filter(([, r]) => r.deputy).map(([action]) => action).sort(),
);

/**
 * The retired actions: their callers are gone, and the dispatcher no longer knows them. The paid tick went
 * last (without it the mark by hand is the new operation:set_payout_paid). The Operations rework brings back
 * what three of them meant under NEW names — the RSVP and the role request as operation:set_intent, the seat
 * application as an Ask-first seat's request_seat / answer_seat_request / withdraw_seat_request — so a stale
 * tab sending an old name is refused, never given old semantics.
 */
export const RETIRED_OPERATION_ACTIONS: readonly string[] = Object.freeze([
    'operation:rsvp', 'operation:join_with_role', 'operation:apply_for_slot', 'operation:decide_slot_application',
    'operation:withdraw_slot', 'operation:submit_aar', 'operation:reopen_aar', 'operation:toggle_payout_paid',
]);

/**
 * operation:update's two kinds of field. The ORDER freezes at go-live: after it, a change is a logged
 * order (operation:issue_order). The SETTINGS are the staff's until the operation concludes. Anything
 * else in an update is not written (status has its own action; money and the debrief too).
 */
export const ORDER_FIELDS: readonly string[] = Object.freeze([
    'name', 'type', 'description', 'situation', 'roe', 'commsPlan',
    'scheduledStart', 'scheduledEnd', 'locationText', 'locationId', 'unitId', 'tracksUec', 'additionalLocationTexts',
]);
/** `maxParticipants` is "Room for N" (the rework): the roster's own cap, 1–ROOM_FOR_MAX or none; seats stay the database's. */
export const SETTINGS_FIELDS: readonly string[] = Object.freeze([
    'commanderNotes', 'isSpecial', 'joinCode', 'clearanceLevel', 'markerIds', 'discordStartNotice', 'maxParticipants',
]);
/**
 * The brief a series keeps and an edit of it reaches: the order without its times, plus clearance and markers. The same list
 * detaches an instance edited by hand, so a clearance raised on one instance is never lowered by the next series edit.
 */
export const SERIES_BRIEF_FIELDS: readonly string[] = Object.freeze([
    ...ORDER_FIELDS.filter((f) => f !== 'scheduledStart' && f !== 'scheduledEnd'), 'clearanceLevel', 'markerIds',
]);

/** "Room for N": the most a roster may hold when the staff set a cap. */
export const ROOM_FOR_MAX = 500;
/** The most additional places an operation lists beside its primary one. */
export const ADDITIONAL_PLACES_MAX = 10;

/** An update that touches the order is a PLAN write; one that only touches settings runs until the end. */
export function updateClassOf(updates: Record<string, unknown> | null | undefined): 'plan' | 'live' {
    const keys = Object.keys(updates ?? {}).filter((k) => (updates as Record<string, unknown>)[k] !== undefined);
    return keys.some((k) => ORDER_FIELDS.includes(k)) ? 'plan' : 'live';
}

/** The debrief window in days: the org's number, 7-60, default 14. */
export const DEBRIEF_LOCK_DAYS = Object.freeze({ min: 7, max: 60, default: 14 });

/** The org's stored window, or the default for anything that is not a whole number in range. */
export function debriefLockDaysOf(stored: unknown): number {
    const n = typeof stored === 'number' ? stored : NaN;
    return Number.isInteger(n) && n >= DEBRIEF_LOCK_DAYS.min && n <= DEBRIEF_LOCK_DAYS.max ? n : DEBRIEF_LOCK_DAYS.default;
}

/**
 * The org's operations settings as their readers hand them on (getOperationsConfig, the bundle's rebuild in api/query.ts):
 * exactly the three keys, nothing else the stored blob holds. `stored` is settings.value (undefined: no row). The window
 * falls back to the default; the seat roles and the allowance are left OUT when the stored value fails its shape (the
 * reader then says it couldn't read them, never an empty list or an allowance of 0), and are none and off with no row.
 */
export function operationsConfigOf(stored: unknown): Partial<OperationsConfig> {
    if (stored === undefined) return { debriefLockDays: DEBRIEF_LOCK_DAYS.default, seatRoles: [], hullAllowancePercent: 0 };
    const v = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored as Record<string, unknown> : null;
    const out: Partial<OperationsConfig> = { debriefLockDays: debriefLockDaysOf(v?.debriefLockDays) };
    if (!v) return out;
    const seatRoles = seatRolesOf(v.seatRoles);
    if (seatRoles !== null) out.seatRoles = seatRoles;
    const percent = hullAllowancePercentOf(v.hullAllowancePercent);
    if (percent !== null) out.hullAllowancePercent = percent;
    return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** When a debrief opened at `closedAt` locks under a window of `days`. */
export function debriefLocksAtFrom(closedAt: string | number | Date, days: number): string {
    const at = closedAt instanceof Date ? closedAt.getTime() : typeof closedAt === 'number' ? closedAt : Date.parse(closedAt);
    return new Date(at + days * DAY_MS).toISOString();
}

export interface DebriefLockSource {
    status?: string | null;
    debriefLocksAt?: string | null;
    activeEndTime?: string | null;
}

/**
 * The debrief's lock, as the record reads it. Only a Concluded operation has one. Its stamp, else its
 * end + 14 days. A Concluded operation with neither is read as locked: nobody can say when its window
 * ran, so it is not reopened by default (fail closed).
 */
export function debriefLock(op: DebriefLockSource, nowMs: number = Date.now()): { locksAt: string | null; locked: boolean } {
    if (op.status !== OperationStatus.Concluded) return { locksAt: null, locked: false };
    const stamp = op.debriefLocksAt ? Date.parse(op.debriefLocksAt) : NaN;
    const ended = op.activeEndTime ? Date.parse(op.activeEndTime) : NaN;
    const at = Number.isFinite(stamp) ? stamp : Number.isFinite(ended) ? ended + DEBRIEF_LOCK_DAYS.default * DAY_MS : NaN;
    if (!Number.isFinite(at)) return { locksAt: null, locked: true };
    return { locksAt: new Date(at).toISOString(), locked: nowMs >= at };
}

/** The refusals, in the member's words. One place, so the server and the client say the same thing. */
export const OPERATION_PHASE_WORDS = Object.freeze({
    orderFrozen: 'The order froze at go-live. Issue an order instead.',
    concluded: 'That operation has concluded.',
    /** The words the 010 trigger's refusal and every roster / split guard give (lib/db/ops.ts re-exports). */
    settled: 'This operation is settled. Its money is on the treasury desk.',
    ran: 'An operation that ran stays on the record.',
    debriefNotOpen: 'The debrief opens when the operation closes.',
    debriefLockedNoDate: 'The debrief is locked.',
    hostOnly: 'Only the host org can change that.',
    staffOnly: "You can't change that on this operation.",
    changed: 'This operation changed while you were saving. Try again.',
    lastPhase: "That was the last phase. Close the operation when you're done.",
    notLive: 'That works only while the operation is live.',
    deputyMove: 'A deputy can go live and close, nothing else.',
    /** An accepted ally's officer acting on someone outside their own org. */
    allyOwn: "You can do that only for your own org's members.",
});

/** "The debrief locked on 17 Oct 2026." — `date` is already formatted for the reader. */
export const debriefLockedWords = (date: string | null): string =>
    date ? `The debrief locked on ${date}.` : OPERATION_PHASE_WORDS.debriefLockedNoDate;

/** The status words of a move that does not exist. */
export function noTransitionWords(from: string, to: string): string {
    return `An operation can't move from ${from} to ${to}.`;
}

/** An element's or a member's status on the live wall (types.ts OperationLiveStatus; 015's element CHECK). */
export const OPERATION_LIVE_STATUSES: readonly string[] = Object.freeze(['Holding', 'Engaged', 'Regrouping', 'Disengaging', 'RTB', 'Standby']);

/** A logged order's heading. */
export const ORDER_SECTIONS = Object.freeze(['situation', 'mission', 'execution', 'admin', 'command'] as const);
export type OrderSection = typeof ORDER_SECTIONS[number];
export const isOrderSection = (v: unknown): v is OrderSection => typeof v === 'string' && (ORDER_SECTIONS as readonly string[]).includes(v);

/** The text limits the writers hold (and the client's counters show). */
export const OPERATION_TEXT_LIMITS = Object.freeze({
    situation: 4000,
    order: 1000,
    debrief: 8000,
    action: 300,
    contribution: 1000,
    /** A NOTE line on the log (operation:timeline_add), as an order. */
    note: 1000,
    /** NOTE lines one member may post to one operation's log in a minute. */
    notesPerMinute: 20,
    /** An operation alert (operation:broadcast_alert): the push, the alert row and its ALERT log line carry it. */
    alert: 500,
    nudgeTargets: 50,
    runDeputies: 5,
    elements: 30,
    seatsPerElement: 30,
});

/** A nudge reaches one member of one operation at most once in this window. */
export const NUDGE_COOLDOWN_MS = 2 * 60 * 1000;
