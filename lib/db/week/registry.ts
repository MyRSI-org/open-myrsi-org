// =============================================================================
// The week: the kinds it reads, and what it never reads.
// =============================================================================
// Adding a kind: name it in WEEK_READ_KINDS (lib/week/kinds.ts) with its id shape, write `kinds/<kind>.ts` (its parts with
// their mirrors, its scopes, one statement, `read`), put its reader legs in its module's own file, register it here, and add
// its rows to every parity suite. A kind declared in kinds.ts with null here is absent from every answer.

import type { WeekKind, WeekReadKind, WeekRow, WeekScope } from '../../week/kinds.js';
import type { SearchMirror } from '../search/gates.js';
import type { DutyMode, User } from '../../../types.js';
import type { WeekUnit } from './scope.js';
import { operationWeekAdapter } from './kinds/operation.js';
import { eventWeekAdapter } from './kinds/event.js';
import { watchWeekAdapter } from './kinds/watch.js';
import { shiftWeekAdapter } from './kinds/shift.js';
import { governmentWeekAdapter } from './kinds/government.js';
import { eraWeekAdapter } from './kinds/era.js';
import { bookingWeekAdapter } from './kinds/booking.js';
import { loanWeekAdapter } from './kinds/loan.js';
import { runWeekAdapter } from './kinds/run.js';
import { interviewWeekAdapter } from './kinds/interview.js';
import { onboardingWeekAdapter } from './kinds/onboarding.js';
import { milestoneWeekAdapter } from './kinds/milestone.js';

/** The week asked, on the zone's wall clock: Monday 00:00 to the next Monday 00:00. */
export interface WeekWindow {
    zone: string;
    /** ISO instants of the window's ends. */
    from: string;
    to: string;
    startsMs: number;
    endsMs: number;
}

/**
 * One part of a kind: a read it mirrors, gated on its own from the maps at call time (lib/db/search/gates.ts gateParts,
 * imported, never copied), in the scopes it answers. An "else" part (`otherwise`) is read only when no earlier part is held.
 */
export interface WeekPart {
    /** Its name in the kind (`board`, `joint`, `mine`, `all`). Unique within the kind. */
    readonly key: string;
    readonly mirrors: SearchMirror;
    readonly otherwise?: true;
    /** The scopes this part answers in; a scope no part answers in leaves the kind absent there. */
    readonly scopes: readonly WeekScope[];
}

/** What every adapter is handed. */
export interface WeekReadArgs {
    organizationId: string;
    /** The resolved acting member (payload.user): their resolved permissions and clearance as it reads. */
    viewer: User;
    scope: WeekScope;
    window: WeekWindow;
    /** My unit's tree (scope.ts), null in Mine and The org. */
    unit: WeekUnit | null;
    /** The keys of the parts this viewer holds, open (the gate ran first). */
    parts: readonly string[];
    /** Rows the kind answers; the adapter reads at least one more to prove `more`. */
    cap: number;
    nowMs: number;
    /** The org's system Client ROLE ID, placed (a leg leaves a Client's rows out by it). */
    clientRoleId: number;
    /**
     * The org's duty mode, read strictly (readWeekDutyMode) at most once a call: the first kind that asks reads it inside its
     * own slot, a later one waits on that read, and nothing is read when no kind asks. A failed read rejects every kind that
     * asks (each `failed`).
     */
    dutyMode: () => Promise<DutyMode>;
}

/**
 * A kind's answer: rows this viewer may read inside the window. `more`: a further readable row lies past the cap. `partial`:
 * the rows are real but the read could not prove it saw every one (a bounded sub-read cut, one part unread).
 */
export interface WeekKindRead {
    rows: WeekRow[];
    more: boolean;
    partial: boolean;
    /**
     * The module's own mode leaves the kind out (Duty below the kind's floor: Watches for `watch`, any but Off for `shift`), or
     * the module refuses this viewer the scope (`milestone`'s The org to a member who may not act for the org): the kind is
     * ABSENT, as a switch off is. A mode that cannot be read is a throw (`failed`), never this.
     */
    absent?: true;
}

export interface WeekAdapter {
    readonly kind: WeekKind;
    readonly parts: readonly WeekPart[];
    /** The scopes it answers in (lib/week/kinds.ts declares the same). */
    readonly scopes: readonly WeekScope[];
    /** Every adapter holds one statement at a time (its reads SEQUENCED, lib/db/readPace.ts): one slot of the week's lane. */
    readonly statements: 1;
    read(args: WeekReadArgs): Promise<WeekKindRead>;
}

/** An adapter for each kind in WEEK_READ_KINDS, null for every other: registering a kind not named there fails the build. */
export type WeekAdapterRegistry = {
    readonly [K in WeekKind]: K extends WeekReadKind ? WeekAdapter : null;
};

/** One line a kind. */
export const WEEK_ADAPTERS: WeekAdapterRegistry = Object.freeze({
    operation: operationWeekAdapter,
    event: eventWeekAdapter,
    watch: watchWeekAdapter,
    shift: shiftWeekAdapter,
    government: governmentWeekAdapter,
    era: eraWeekAdapter,
    booking: bookingWeekAdapter,
    loan: loanWeekAdapter,
    run: runWeekAdapter,
    interview: interviewWeekAdapter,
    onboarding: onboardingWeekAdapter,
    milestone: milestoneWeekAdapter,
});

export const registeredWeekKinds = (adapters: Readonly<Record<WeekKind, WeekAdapter | null>> = WEEK_ADAPTERS): WeekKind[] =>
    (Object.keys(adapters) as WeekKind[]).filter((k) => adapters[k] !== null);

/** What the week never reads, each with its reason (`modules`: the optional modules it accounts for, weekGateParity). */
export interface WeekUncoveredLine { readonly what: string; readonly reason: string; readonly modules?: readonly string[] }

export const WEEK_UNCOVERED: readonly WeekUncoveredLine[] = Object.freeze([
    { what: 'Intelligence', reason: "A bulletin's expiry is a sweep's clock, not a member's date, and nothing classified rides the week.", modules: ['intel'] },
    { what: 'Wiki', reason: 'A page is written, not scheduled.', modules: ['wiki'] },
    { what: 'Finances', reason: 'Statements are filed, not scheduled.', modules: ['finances'] },
    { what: 'Alliances', reason: "A request's expiry is owed work, the spine's; allies' events stay on the Events tab.", modules: ['alliances'] },
    { what: 'Comms', reason: 'A voice lease lasts minutes, and the dock shows it.' },
    { what: 'Star Comms', reason: "A shard's net status is live, not dated.", modules: ['starcomms'] },
    { what: 'Blueprints', reason: 'A crafting request carries no date a member keeps.', modules: ['blueprints'] },
    { what: 'Quartermaster and Warehouse', reason: "The era is Logistics', read by its own kind.", modules: ['quartermaster', 'warehouse'] },
    { what: 'Justice', reason: 'Sealed: each case answers its ONE 404 to anyone outside it.' },
    { what: 'Help', reason: 'A report is support work, not a date.' },
    { what: 'Broadcasts', reason: 'An emergency message is now, not dated.' },
    { what: "Personnel's away spells", reason: 'Presence, never a row.' },
    { what: 'External Tools', reason: 'A list of outbound links, not dated.', modules: ['externalTools'] },
]);
