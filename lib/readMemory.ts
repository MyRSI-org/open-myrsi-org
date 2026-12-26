// Going back to a page: the last accepted answer of a query ruled in below is drawn at once, marked Refreshing, while the read
// that always goes is out. Everything else draws as it did: a query, and a hook, is out until it is placed by name
// (tests/readMemoryPlaces.test.ts).
//
// What is kept: in this tab's memory alone, 200 answers, five minutes each (an older one goes at the next keep or recall), under one
// member, org, role, permission set and set of modules (`scope`), and only while the tab's live stream is open (`live`: a stream not
// open hears nothing, and its opening or closing empties the memory). A query whose signals reach the staff stream alone (`staff`)
// has no place for a viewer whose stream does not carry them (a Client, by the role id). A change of
// scope empties it, and so do a session the tab is told is over (a live stream's end, a forced logout, Sign out as it is pressed,
// a boot with no member, a ban or a suspension), a 401 or a 403, a closed platform, a live stream
// that came back (its signals were missed) and the live events of `FORGET_ALL`. One query's answers go with its own live event, with
// an act of this member's that may have moved it (as it is sent, and again as it is answered), and with a read of it that failed, on
// screen or not. What is forgotten leaves the screen too: a page draws a remembered answer only while it `stands`. An answer with
// nothing in it is never kept: it draws as loading, as today. The events are heard as they arrive, before any relay's cooldown:
// forgetting reads nothing. Pure: no provider, no window; the caller brings the clock, the events and the acts.

export const READ_MEMORY_ENTRIES = 200;
export const READ_MEMORY_MS = 5 * 60_000;

const FLEET_EVENTS = ['fleet_update'] as const;
const KIT_EVENTS = ['qm:inventory_update', 'qm:issuance_update'] as const;

interface Ruling {
    /** The live events that say this query's answer moved. */
    signals: readonly string[];
    /** The namespaces whose acts may move it. */
    acts: readonly string[];
    /** Its signals reach the staff stream alone (lib/db/common.ts STAFF_EVENTS): a viewer whose stream does not carry them
     *  never hears it move, so it is not remembered for them (hooks/useReadMemory.ts). */
    staff: boolean;
    /** Whole and not empty: every block read, rows to draw, nothing in it that says it is live. Anything else is not kept. */
    draws: (answer: unknown) => boolean;
}

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? v as Record<string, unknown> : {});
const some = (v: unknown): boolean => Array.isArray(v) && v.length > 0;
const isRead = (block: unknown): boolean => obj(block).status === 'ok';
const hasRows = (block: unknown): boolean => isRead(block) && some(obj(block).rows);

// A departure takes a member's hulls off every list, and a loan names who flies one; a trade's stage moves stock and kit.
const FLEET_ACTS = ['fleet', 'operation', 'admin', 'org', 'personnel', 'hr', 'alliance'] as const;
const KIT_ACTS = ['qm', 'quartermaster', 'blueprint', 'marketplace', 'admin', 'org'] as const;

export const RULED_IN = {
    // lib/db/fleetReads.ts readRegister: every hull through projectHull (its owner's claim level alone), the funnel counts hulls;
    // no clearance, no caveat, no booking's holder (bookedNowIds are ids of hulls on the list), no money. A booking ends by time alone,
    // so the page says of nothing remembered that it is booked or clear now.
    fleet_register: { signals: FLEET_EVENTS, acts: FLEET_ACTS, staff: true, draws: (a) => hasRows(obj(a).hulls) && isRead(obj(a).funnel) && isRead(obj(a).privateByCapability) },
    // lib/db/fleetBerths.ts readBerths: the org's berths and how many hulls each holds, the same for every reader.
    fleet_berths: { signals: FLEET_EVENTS, acts: FLEET_ACTS, staff: true, draws: (a) => hasRows(obj(a).berths) && isRead(obj(a).unplaced) },
    // lib/db/fleetReads.ts readGroups: the chain's names and its hulls through projectHull; a private hull is counted, never named.
    fleet_groups: { signals: FLEET_EVENTS, acts: FLEET_ACTS, staff: true, draws: (a) => hasRows(obj(a).groups) && isRead(obj(a).unplaced) },
    // lib/db/stockLevels.ts readShortList: the lines under their level (item, place, held, level), one SQL function, the same for
    // every reader of the store; nobody is named and nothing is priced. "Every level is met" (no rows) is never kept.
    logistics_short: { signals: [...KIT_EVENTS, 'warehouse:stock_update', 'warehouse:catalog_update'], acts: [...KIT_ACTS, 'warehouse', 'fleet'], staff: true, draws: (a) => some(obj(a).rows) },
    // lib/db/quartermaster.ts listInventory: the armoury's stock lines (item, place, condition, counts); no holder, no issuance,
    // no operation, no price.
    qm_inventory: { signals: KIT_EVENTS, acts: KIT_ACTS, staff: true, draws: (a) => some(obj(a).rows) },
    // lib/db/blueprints.ts listCraftableItems: what the org will make, by name; no owner, no count of owners, no price. Its signal
    // is staff-routed, so a Client's Craftable (the seeded Client role holds blueprint:view) is never remembered.
    blueprint_craftable: { signals: ['blueprint_update'], acts: KIT_ACTS, staff: true, draws: some },
    // lib/db/academy/reads/courses.ts readAcademyCourses: title, stage, delivery, access, award and date; its reach is the status
    // and who instructs, in SQL. No member's record and no required reading (the catalogue counts both, and is out).
    academy_courses: { signals: ['academy_update'], acts: ['academy', 'admin'], staff: true, draws: (a) => some(obj(a).rows) },
    // lib/db/academy/reads/runs.ts readAcademyRuns: the runs and how many seats are taken; nobody on one is named.
    academy_runs: { signals: ['academy_update'], acts: ['academy', 'admin'], staff: true, draws: (a) => some(obj(a).rows) },
    // lib/db/eam.ts listEamLog: the org's own threads, the same for every admin:broadcast:eam holder. A page holding a live
    // message is never kept: a remembered message is never called live.
    eam_log: { signals: ['eam_update'], acts: ['broadcast'], staff: false, draws: (a) => some(obj(a).rows) && !(obj(a).rows as unknown[]).some((r) => obj(r).live === true) },
} as const satisfies Record<string, Ruling>;

export type RememberedQuery = keyof typeof RULED_IN;

/** One read as its screen asks for it: a query ruled in, and whatever else decides its answer (a filter, a size, a kind). */
export interface RememberAsk {
    query: RememberedQuery;
    params?: string;
}

export interface Remembered<T = unknown> {
    data: T;
    /** When it landed. */
    at: number;
    /** What had been forgotten by the time it was recalled (`stands`). */
    epoch: string;
}

/** A read that began: whose it is, what it asked, and what had moved by then. */
export interface ReadTicket {
    readonly scope: string;
    readonly ask: RememberAsk;
    readonly epoch: string;
}

export interface ReadMemory {
    /** The memory is this scope's from here on (null: nobody's); another scope's answers are gone. */
    enter(scope: string | null): void;
    /** The last accepted answer of exactly this, or null. Asked as a page renders: it forgets nothing that stands, and tells nobody. */
    recall(scope: string, ask: RememberAsk): Remembered | null;
    /** Whether an answer recalled for this may still be drawn: nothing since has forgotten it, its five minutes are not up, and
     *  the live stream is open. */
    stands(ask: RememberAsk, answer: Remembered): boolean;
    /** Tells the listener each time something is forgotten. Returns the unsubscribe. */
    subscribe(listener: () => void): () => void;
    /** A read goes out. */
    began(scope: string, ask: RememberAsk): ReadTicket;
    /** It landed and the page accepted it. Not kept (and the one before it goes) when there is nothing in it to draw; nothing at
     *  all when the scope, a signal or an act overtook the read. */
    keep(ticket: ReadTicket, data: unknown): void;
    /** It failed, wherever the page is by then: that answer is gone; a 404 takes the query's every answer. A 401, a 403 (a ban, a
     *  suspension, a role or a module gone: the member is not who the memory is of) or a closed platform takes everything. */
    failed(ticket: ReadTicket, error: unknown): void;
    /** A live event arrived, whatever it carries. */
    heard(event: string): void;
    /** This member's act went out, or was answered (or lost on the way). */
    acted(action: string): void;
    /** Whether the tab's live stream is open (lib/liveClient.ts state 'open'), as it changes. Not open (connecting, backing off,
     *  degraded, closed), nothing is heard, so nothing is kept or recalled; either change empties the memory. Not open until told. */
    live(open: boolean): void;
    clear(): void;
    size(): number;
}

const RULINGS = Object.entries(RULED_IN) as ReadonlyArray<readonly [string, Ruling]>;

/** Whether a query is ruled in, by its name alone (one with params of its own is another query). */
export const isRuledIn = (query: string): query is RememberedQuery => Object.prototype.hasOwnProperty.call(RULED_IN, query);

/** Whether a query ruled in moves on staff signals alone (`staff`), so only a viewer whose stream carries them may remember it. */
export const heardByStaffAlone = (query: RememberedQuery): boolean => (RULED_IN[query] as Ruling).staff;

/** Live events after which nothing remembered stands: a member, this one or any other (who left, was made a Client or is no longer
 *  named), was changed; a module, a setting or the org's own lists were. */
const FORGET_ALL: readonly string[] = ['user_update', 'features_update', 'settings_update', 'reference_update'];

/** Every live event the memory forgets on. */
export const READ_MEMORY_SIGNALS: readonly string[] = [...new Set([...FORGET_ALL, ...RULINGS.flatMap(([, r]) => r.signals)])];

/** Window events after which nothing remembered stands: this member's own record is being read again (an office seat's end tells it
 *  with no live event), or the stream came back and its signals were missed. */
export const READ_MEMORY_RESETS: readonly string[] = ['app:realtime:user-update', 'app:realtime:reconnected'];

/** An action that only reads (`qm:list_inventory`, `operation:get_details`); `qm:count_inventory` writes the count. One misread as
 *  an act costs a skeleton, no more. */
const READS = /^(list|get|search|preview)_/;

/** The Marketplace's reads are named for what they read (api/actions/marketplace.ts), and Home's widget sends two of them a visit. */
const MARKETPLACE_READS: readonly string[] = [
    'shelf', 'listing', 'my_listings', 'trader_record', 'contracts', 'contract_page', 'thread', 'org_trades', 'my_reports', 'report_desk',
    'report_contract_view',
];
const onlyReads = (ns: string, verb: string): boolean => READS.test(verb) || (ns === 'marketplace' && MARKETPLACE_READS.includes(verb));

export function createReadMemory(now: () => number = () => Date.now()): ReadMemory {
    let owner: string | null = null;
    const held = new Map<string, { data: unknown; at: number; query: string }>();
    // What has been forgotten so far: everything, a query, one answer. A read that began before one of the first two keeps nothing
    // after it, and an answer recalled before any of the three no longer stands.
    let all = 0;
    let open = false;
    const moved = new Map<string, number>();
    const lost = new Map<string, number>();
    const listeners = new Set<() => void>();

    const keyOf = (ask: RememberAsk) => `${ask.query}\n${ask.params ?? ''}`;
    const epochOf = (query: string) => `${all}:${moved.get(query) ?? 0}`;
    const answerEpoch = (ask: RememberAsk) => `${epochOf(ask.query)}:${lost.get(keyOf(ask)) ?? 0}`;
    const tell = () => { for (const listener of [...listeners]) listener(); };
    const clear = () => {
        all += 1;
        held.clear();
        moved.clear();
        lost.clear();
        tell();
    };
    const drop = (query: string) => {
        moved.set(query, (moved.get(query) ?? 0) + 1);
        for (const [key, e] of held) if (e.query === query) held.delete(key);
        tell();
    };
    const lose = (key: string) => {
        lost.set(key, (lost.get(key) ?? 0) + 1);
        held.delete(key);
        tell();
    };
    // An answer past its five minutes is never drawn, and is not held past the next keep or recall either.
    const sweep = () => {
        const t = now();
        for (const [key, e] of held) if (t - e.at > READ_MEMORY_MS) held.delete(key);
    };
    const enter = (scope: string | null) => {
        if (scope === owner) return;
        owner = scope;
        clear();
    };

    return {
        enter,
        recall(scope, ask) {
            sweep();
            const e = open && scope === owner ? held.get(keyOf(ask)) : undefined;
            return e ? { data: e.data, at: e.at, epoch: answerEpoch(ask) } : null;
        },
        stands: (ask, answer) => open && answer.epoch === answerEpoch(ask) && now() - answer.at <= READ_MEMORY_MS,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        began(scope, ask) {
            enter(scope);
            return { scope, ask, epoch: epochOf(ask.query) };
        },
        keep(ticket, data) {
            const { query } = ticket.ask;
            // Every keep sweeps first, whatever it then refuses: an aged answer never outlives the next keep.
            sweep();
            // A change of scope moved the epoch too (it cleared everything).
            if (!open || ticket.epoch !== epochOf(query) || !isRuledIn(query)) return;
            const key = keyOf(ticket.ask);
            held.delete(key);
            if (!(RULED_IN[query] as Ruling).draws(data)) return;
            held.set(key, { query, data, at: now() });
            for (const oldest of held.keys()) {
                if (held.size <= READ_MEMORY_ENTRIES) break;
                held.delete(oldest);
            }
        },
        failed(ticket, error) {
            const { status, closed } = obj(error);
            if (status === 401 || status === 403 || closed === true) clear();
            else if (status === 404) drop(ticket.ask.query);
            else if (ticket.scope === owner) lose(keyOf(ticket.ask));
        },
        heard(event) {
            if (FORGET_ALL.includes(event)) clear();
            else for (const [query, r] of RULINGS) if (r.signals.includes(event)) drop(query);
        },
        acted(action) {
            const [ns, verb = ''] = action.split(':', 2);
            if (onlyReads(ns, verb)) return;
            for (const [query, r] of RULINGS) if (r.acts.includes(ns)) drop(query);
        },
        live(isOpen) {
            if (isOpen === open) return;
            open = isOpen;
            clear();
        },
        clear,
        size: () => held.size,
    };
}

/** The member as the scope reads them: everything a reader may judge by. */
export interface ScopeViewer {
    id: number;
    organizationId?: string | null;
    role?: unknown;
    roleId?: number | null;
    permissions?: readonly string[];
    unit?: { id?: number | string } | null;
    clearanceLevel?: { id?: number; level?: number } | null;
    limitingMarkers?: ReadonlyArray<{ id: number }>;
}

/** Whose answers these are: the member, the org, the role, what they hold and what is switched on. Null: nobody's. */
export function memoryScopeOf(viewer: ScopeViewer | null | undefined, features: unknown): string | null {
    if (!viewer || !viewer.organizationId) return null;
    return JSON.stringify([
        viewer.organizationId, viewer.id, viewer.roleId ?? null, viewer.role ?? null, [...(viewer.permissions ?? [])].sort(),
        viewer.unit?.id ?? null, viewer.clearanceLevel?.id ?? viewer.clearanceLevel?.level ?? null,
        (viewer.limitingMarkers ?? []).map((m) => m.id).sort((a, b) => a - b), features ?? null,
    ]);
}
