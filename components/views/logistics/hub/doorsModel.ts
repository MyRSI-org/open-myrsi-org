// The Overview's store doors, as plain rules (no React, no I/O); which figures each door shows from the reads the
// page already made (and where a figure opens), its line on the work waiting there, and its one act. A read still out
// is `loading`; a read that failed is `null` on its figure; a count from a list that stopped at its cap is a floor
// ("500+"), and a list that was cut never says "nothing". A door counts what its section counts (the section row, the
// sidebar), so the two always agree. tests/logisticsDoors.test.tsx pins every rule here.

import type { TallyItem } from '../../../shared/ui';
import type {
    Blueprint, BlueprintRequest, LogisticsShortList, QmIssuance, QmMine, QmOverdueList, QmOverview, QmQueue, WarehouseRequest,
    WarehouseStock,
} from '../../../../types';
import type { ReadState } from '../useRead';
import {
    craftBoardMeta, daysSince, dayWords, grouped, issuanceItem, kitQueueMeta, oldestDays, quantityItem, unchasedMeta, type DoorVersion,
    type LogisticsStore,
} from '../logisticsModel';
import { stockSummary } from '../../warehouse/warehouseModel';
import { onBench } from '../../blueprints/blueprintsModel';

/** Where a figure goes: a page of Logistics, opened on one of its bands where the page has them. */
export interface DoorTo {
    view: string;
    band?: string;
    /** Where it goes, as a screen reader hears it after the figure ("View overdue kit"). */
    words: string;
}

/** One line on a door: an optional lead in its status hue ("6 kit requests"), then the words after it, then a link. */
export interface DoorLine {
    lead?: string;
    tone?: 'risk' | 'warn' | 'ok' | 'ink';
    text: string;
    /** A way to the thing the line is about ("View Q-Record"), drawn after the words. */
    link?: { label: string; view: string };
}

/** A door's figure: the kit Tally's item, and where it opens (the door draws it as a target only when the viewer may go). */
export interface DoorFigure extends TallyItem {
    to?: DoorTo;
}

/** A door's one act: a page of the store, or a member's verb that opens its form on the Overview. */
export type DoorAct =
    | { kind: 'view'; view: string; label: string; count: number | null }
    | { kind: 'ask' | 'withdraw'; label: string };

export interface DoorSpec {
    store: LogisticsStore;
    version: DoorVersion;
    name: string;
    figures: DoorFigure[];
    loading: boolean;
    lines: DoorLine[];
    act: DoorAct | null;
}

/** The store's work as a section count, for whoever's door counts it (undefined: still reading; null: unknown). */
export type DoorCount = { n: number; urgent: boolean; word?: string; tone?: 'risk'; floor?: boolean } | null | undefined;

const NAME: Record<LogisticsStore, string> = { quartermaster: 'Quartermaster', warehouse: 'Warehouse', blueprints: 'Blueprints' };

/** What a read says for one figure: its value, null when the read failed, undefined while it is out. */
function figure<T>(state: ReadState<T> | null | undefined, pick: (d: T) => number): number | null | undefined {
    if (!state || state.status === 'loading') return undefined;
    if (state.status === 'unavailable') return null;
    return pick(state.data);
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
const isLoading = (...xs: Array<number | null | undefined>): boolean => xs.some((x) => x === undefined);
const tally = (key: string, label: string, value: number | null | undefined, extra: Partial<DoorFigure> = {}): DoorFigure =>
    ({ key, label, value: value === undefined ? null : value, ...extra });

/** The member's own kit page (their Q-Record), where their overdue kit and their asks are. */
const RECORD = 'quartermaster-record';
/** Quartermaster › Requests, opened on one of its bands. */
const REQUESTS = 'quartermaster-requests';

// ── Quartermaster ───────────────────────────────────────────────────────────────────────────────────────────────────

/** A quartermaster's door: the shelf, what is signed out, overdue; the request queue is the work. */
/**
 * What waits on a quartermaster: the queue's total, or the overview's figure where that is higher, since it counts each open unit
 * ask as one and the queue never carries them. Without the overview (no qm:view) the queue is all that was read.
 */
function kitWaiting(queue: QmQueue, figures: ReadState<QmOverview> | null | undefined): number {
    return figures?.status === 'ok' ? Math.max(queue.total, figures.data.pendingRequests) : queue.total;
}

export function qmOrgDoor(r: {
    /** `qm:get_overview`; null when the viewer cannot read it (no qm:view): the two figures are left out, not Unavailable. */
    figures: ReadState<QmOverview> | null;
    queue: ReadState<QmQueue>;
    overdue: ReadState<QmOverdueList>;
    now: number;
}): DoorSpec {
    const shelf = r.figures ? figure(r.figures, (d) => d.totalItems) : null;
    const out = r.figures ? figure(r.figures, (d) => d.itemsOnIssue) : null;
    const overdue = figure(r.overdue, (d) => d.total);
    const queued = figure(r.queue, (d) => kitWaiting(d, r.figures));
    const figures: DoorFigure[] = [
        ...(r.figures ? [
            tally('shelf', 'In stock', shelf),
            tally('out', 'On issue', out, { to: { view: REQUESTS, band: 'onissue', words: 'View kit on issue' } }),
        ] : []),
        tally('overdue', 'Overdue', overdue, { tone: (overdue ?? 0) > 0 ? 'risk' : 'ink', to: { view: REQUESTS, band: 'chasing', words: 'View overdue kit' } }),
    ];
    const lines: DoorLine[] = [];
    if (r.queue.status === 'ok') {
        const n = kitWaiting(r.queue.data, r.figures);
        const meta = kitQueueMeta(r.queue.data.rows.map((x) => x.issuance), r.now);
        lines.push(n > 0
            ? { lead: `${grouped(n)} kit ${plural(n, 'request', 'requests')}`, tone: 'warn', text: ` pending.${meta ? ` ${meta}.` : ''}` }
            : { text: 'No pending requests' });
    } else if (r.queue.status === 'unavailable') lines.push({ text: "Couldn't load kit requests" });
    if (r.overdue.status === 'ok') {
        // The overdue read stops at its cap (lib/db/quartermaster.ts QM_OVERDUE_CAP): past it the unchased count is a floor.
        const cut = r.overdue.data.rows.length < r.overdue.data.total;
        const o = unchasedMeta(r.overdue.data.rows, r.now);
        if (o.count > 0) lines.push({ lead: `${grouped(o.count)}${cut ? '+' : ''} overdue, no reminder sent`, tone: 'risk', text: o.meta ? `. ${o.meta}.` : '.' });
    } else if (r.overdue.status === 'unavailable') lines.push({ text: "Couldn't load overdue kit" });
    return {
        store: 'quartermaster', version: 'org', name: NAME.quartermaster,
        figures, loading: isLoading(r.figures ? shelf : 0, r.figures ? out : 0, overdue, queued), lines,
        act: { kind: 'view', view: 'quartermaster-requests', label: 'View requests', count: queued ?? null },
    };
}

const overdueNow = (i: QmIssuance, now: number): boolean => {
    if (i.isOverdue) return true;
    const due = i.dueBackAt ? Date.parse(i.dueBackAt) : NaN;
    return !Number.isNaN(due) && due < now;
};

/** A member's door: what is with them, overdue, asked for; their verb is Request kit. */
export function qmMemberDoor(r: { mine: ReadState<QmMine>; canAsk: boolean; now: number }): DoorSpec {
    // The record's counts and the issuances are two parts of one read: each says Unavailable on its own.
    const reading = r.mine.status === 'loading';
    const counts = r.mine.status === 'ok' && r.mine.data.counts.state === 'ok' ? r.mine.data.counts.data.lifetime : null;
    const issued = r.mine.status === 'ok' && r.mine.data.issuances.state === 'ok' ? r.mine.data.issuances.data : null;
    const holding = counts ? counts.holding : reading ? undefined : null;
    const overdue = counts ? counts.overdue : reading ? undefined : null;
    // A unit's ask is one of your asks; that part failing leaves the count on what was read, as the armoury's head does.
    const unitAsks = r.mine.status === 'ok' && r.mine.data.unitAsks.state === 'ok' ? r.mine.data.unitAsks.data.filter((a) => a.status === 'requested').length : 0;
    const waiting = issued ? issued.filter((x) => x.status === 'requested').length + unitAsks : reading ? undefined : null;
    const lines: DoorLine[] = [];
    const late = (issued ?? []).filter((x) => x.status === 'active' && overdueNow(x, r.now))
        .sort((a, b) => Date.parse(a.dueBackAt ?? '') - Date.parse(b.dueBackAt ?? ''));
    const toRecord = { label: 'View Q-Record', view: RECORD };
    if (r.mine.status === 'unavailable') lines.push({ text: "Couldn't load your kit" });
    else if (late.length > 0) {
        const days = daysSince(late[0].dueBackAt, r.now);
        lines.push({ lead: issuanceItem(late[0]), tone: 'risk', text: `${days && days > 0 ? ` is ${dayWords(days)} over` : ' is overdue'}. Return it to a quartermaster.`, link: toRecord });
        if (late.length > 1) lines.push({ text: `${grouped(late.length - 1)} more overdue.` });
    } else if (r.mine.status === 'ok' && issued === null) {
        // The issuances could not be read: the record's counts still say what is overdue, never "nothing waiting".
        if (overdue != null && overdue > 0) lines.push({ lead: `${grouped(overdue)} overdue`, tone: 'risk', text: '. Return it to a quartermaster.', link: toRecord });
        else lines.push({ text: "Couldn't load your kit" });
    } else if (waiting != null && waiting > 0) lines.push({ lead: `${grouped(waiting)} ${plural(waiting, 'request', 'requests')}`, text: ' pending.' });
    else if (r.mine.status === 'ok') lines.push({ text: 'No open requests' });
    const record = (words: string): Partial<DoorFigure> => ({ to: { view: RECORD, words } });
    return {
        store: 'quartermaster', version: 'member', name: NAME.quartermaster,
       
        figures: [
            tally('with', 'On issue', holding, record('View kit on issue')),
            tally('overdue', 'Overdue', overdue, { tone: (overdue ?? 0) > 0 ? 'risk' : 'ink', ...record('View overdue kit') }),
            tally('waiting', 'Pending', waiting, record('View my requests')),
        ],
        loading: isLoading(holding, overdue, waiting), lines,
        act: r.canAsk ? { kind: 'ask', label: 'Request kit' } : null,
    };
}

// ── Warehouse ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The warehouse read as the doors take it (components/views/warehouse/useWarehouseData.ts). */
export interface StockRead {
    status: 'loading' | 'ok' | 'unavailable';
    stock: readonly WarehouseStock[];
    requests: readonly WarehouseRequest[];
    /** The stock read stopped at its cap: held and places are floors. */
    stockCut: boolean;
}

function held(w: StockRead): { scu: number | null | undefined; places: number | null | undefined } {
    if (w.status === 'loading') return { scu: undefined, places: undefined };
    if (w.status === 'unavailable') return { scu: null, places: null };
    const s = stockSummary(w.stock);
    return { scu: s.heldScu, places: s.places };
}

/** "2,400 SCU" (by unit, joined): what the waiting withdrawals ask for. */
function askedAmount(rows: readonly WarehouseRequest[]): string {
    const units = new Map<string, number>();
    for (const x of rows) {
        const u = x.stock?.catalog?.unit?.trim() || 'units';
        units.set(u, (units.get(u) ?? 0) + x.requestedQuantity);
    }
    return [...units.entries()].map(([u, n]) => `${grouped(n)} ${u}`).join(' · ');
}

/** A warehouse manager's door: SCU held, places, below level; the withdrawals waiting are the work. */
export function whOrgDoor(r: { stock: StockRead; short: ReadState<LogisticsShortList> | null; now: number }): DoorSpec {
    const h = held(r.stock);
    const below = r.short ? figure(r.short, (d) => d.total) : null;
    const pending = r.stock.status === 'ok' ? r.stock.requests.filter((x) => x.status === 'pending') : null;
    const lines: DoorLine[] = [];
    if (r.stock.status === 'unavailable') lines.push({ text: "Couldn't load the warehouse" });
    else if (pending && pending.length > 0) {
        const oldest = oldestDays(pending.map((x) => x.createdAt), r.now);
        const age = oldest === null ? '' : oldest === 0 ? ' Oldest: today.' : ` Oldest: ${dayWords(oldest)}.`;
        lines.push({ lead: `${grouped(pending.length)} ${plural(pending.length, 'withdrawal', 'withdrawals')}`, tone: 'warn', text: ` pending, ${askedAmount(pending)} total.${age}` });
    } else if (pending) lines.push({ text: 'No pending withdrawals' });
    return {
        store: 'warehouse', version: 'org', name: NAME.warehouse,
        figures: [
            tally('held', 'SCU held', h.scu, { floor: r.stock.stockCut }),
            tally('places', 'Places', h.places, { floor: r.stock.stockCut }),
            ...(r.short ? [tally('below', 'Below level', below, { tone: (below ?? 0) > 0 ? 'warn' : 'ink', to: { view: 'logistics-short', words: 'View stock below level' } })] : []),
        ],
        loading: isLoading(h.scu, h.places, r.short ? below : 0), lines,
        act: { kind: 'view', view: 'warehouse-withdrawals', label: 'View withdrawals', count: pending ? pending.length : null },
    };
}

/** A member's door: SCU held, places, their own asks; their verb is Withdraw commodities. */
export function whMemberDoor(r: { stock: StockRead; meId: number | null; canWithdraw: boolean }): DoorSpec {
    const h = held(r.stock);
    const mine = r.stock.status === 'ok' ? r.stock.requests.filter((x) => r.meId !== null && x.requestedByUserId === r.meId) : null;
    const lines: DoorLine[] = [];
    if (r.stock.status === 'unavailable') lines.push({ text: "Couldn't load the warehouse" });
    else if (mine) {
        const approved = mine.filter((x) => x.status === 'approved').length;
        const pending = mine.filter((x) => x.status === 'pending').length;
        if (approved > 0) lines.push({ lead: `${grouped(approved)} approved`, tone: 'ok', text: ', awaiting collection.' });
        if (pending > 0) lines.push({ lead: `${grouped(pending)} ${plural(pending, 'request', 'requests')}`, text: ' pending.' });
        // "Nothing waiting" only for someone who can ask: a viewer with no verb has no asks to be waiting on.
        if (approved === 0 && pending === 0 && r.canWithdraw) lines.push({ text: 'No open requests' });
    }
    return {
        store: 'warehouse', version: 'member', name: NAME.warehouse,
       
        figures: [
            tally('held', 'SCU held', h.scu, { floor: r.stock.stockCut }),
            tally('places', 'Places', h.places, { floor: r.stock.stockCut }),
            // My requests only beside the verb that makes them (never a figure about a verb the viewer does not have).
            ...(r.canWithdraw ? [tally('asks', 'My requests', mine ? mine.length : r.stock.status === 'loading' ? undefined : null)] : []),
        ],
        loading: isLoading(h.scu, h.places), lines,
        act: r.canWithdraw ? { kind: 'withdraw', label: 'Withdraw commodities' } : null,
    };
}

// ── Blueprints ──────────────────────────────────────────────────────────────────────────────────────────────────────

const OPEN_CRAFT: ReadonlyArray<BlueprintRequest['status']> = ['open', 'claimed', 'ready', 'delivered'];

/**
 * A crafter's or a Blueprints manager's door: the board's unclaimed asks, your bench (what you claimed and have not
 * finished: the section's own count, so the door and the section row say one number) and what on it is ready to hand
 * over. The button fills on the bench, as the section count lights.
 */
export function bpOrgDoor(r: { board: ReadState<{ rows: BlueprintRequest[]; capped: boolean }>; crafts: ReadState<BlueprintRequest[]>; craftsCap: number; meId: number | null; now: number }): DoorSpec {
    const open = figure(r.board, (d) => d.rows.filter((x) => x.status === 'open').length);
    const bench = figure(r.crafts, (d) => d.filter((x) => onBench(x, r.meId)).length);
    const ready = figure(r.crafts, (d) => d.filter((x) => onBench(x, r.meId) && x.status === 'ready').length);
    const boardCut = r.board.status === 'ok' && r.board.data.capped;
    const craftsCut = r.crafts.status === 'ok' && r.crafts.data.length >= r.craftsCap;
    const lines: DoorLine[] = [];
    const n = (x: number, cut: boolean) => `${grouped(x)}${cut ? '+' : ''}`;
    if (r.crafts.status === 'unavailable') lines.push({ text: "Couldn't load your crafts" });
    else if (bench != null && bench > 0) {
        lines.push({ lead: `${n(bench, craftsCut)} claimed by you`, tone: 'warn', text: ready != null && ready > 0 ? `, ${n(ready, craftsCut)} ready for delivery.` : '.' });
    }
    if (r.board.status === 'unavailable') lines.push({ text: "Couldn't load craft requests" });
    else if (r.board.status === 'ok' && open != null && open > 0) {
        const meta = craftBoardMeta(r.board.data.rows, r.now).meta;
        lines.push({ lead: `${n(open, boardCut)} unclaimed`, text: meta ? `. ${meta}.` : '.' });
    }
    if (lines.length === 0 && r.board.status === 'ok' && r.crafts.status === 'ok') lines.push({ text: 'No open craft requests' });
    const board = { to: { view: 'blueprints', words: 'View craft requests' } };
    return {
        store: 'blueprints', version: 'org', name: NAME.blueprints,
        figures: [
            tally('open', 'Unclaimed', open, { floor: boardCut, ...board }),
            tally('bench', 'Claimed by you', bench, { floor: craftsCut, tone: (bench ?? 0) > 0 ? 'warn' : 'ink', ...board }),
            tally('ready', 'Ready', ready, { floor: craftsCut, tone: (ready ?? 0) > 0 ? 'ok' : 'ink' }),
        ],
        loading: isLoading(open, bench, ready), lines,
        act: { kind: 'view', view: 'blueprints', label: 'View requests', count: bench ?? null },
    };
}

/** Things on offer and the members who offer them, from the registry (a name offered twice is one thing). */
export function registryCounts(rows: readonly Pick<Blueprint, 'itemName' | 'ownerId' | 'offersCrafting'>[]): { craftable: number; crafters: number } {
    const items = new Set<string>();
    const owners = new Set<number>();
    for (const b of rows) {
        if (!b.offersCrafting) continue;
        items.add(b.itemName.trim().toLowerCase());
        owners.add(b.ownerId);
    }
    return { craftable: items.size, crafters: owners.size };
}

/** A member's door: what can be crafted, by how many, their own asks; their verb is Request craft. */
export function bpMemberDoor(r: { registry: ReadState<{ rows: Blueprint[]; capped: boolean }>; crafts: ReadState<BlueprintRequest[]>; craftsCap: number; meId: number | null; canRequest: boolean }): DoorSpec {
    const counts = r.registry.status === 'ok' ? registryCounts(r.registry.data.rows) : null;
    const cut = r.registry.status === 'ok' && r.registry.data.capped;
    const regValue = (pick: (c: { craftable: number; crafters: number }) => number) => (counts ? pick(counts) : r.registry.status === 'loading' ? undefined : null);
    const mine = r.crafts.status === 'ok' ? r.crafts.data.filter((x) => r.meId !== null && x.requesterId === r.meId && OPEN_CRAFT.includes(x.status)) : null;
    // The craft requests read stops at its size: past it your own asks may be unread, so it never says "nothing".
    const craftsCut = r.crafts.status === 'ok' && r.crafts.data.length >= r.craftsCap;
    const lines: DoorLine[] = [];
    if (r.crafts.status === 'unavailable') lines.push({ text: "Couldn't load your craft requests" });
    else if (mine) {
        const first = (s: BlueprintRequest['status']) => mine.find((x) => x.status === s);
        const ready = first('ready');
        const delivered = first('delivered');
        const claimed = first('claimed');
        const open = mine.filter((x) => x.status === 'open').length;
        if (ready) lines.push({ lead: quantityItem(ready.quantity, ready.itemName), tone: 'ok', text: ' is ready for collection.' });
        else if (delivered) lines.push({ lead: quantityItem(delivered.quantity, delivered.itemName), tone: 'warn', text: ' was delivered. Confirm receipt.' });
        else if (claimed) lines.push({ lead: quantityItem(claimed.quantity, claimed.itemName), text: ` claimed by ${claimed.crafter?.name ?? 'a crafter'}.` });
        else if (open > 0) lines.push({ lead: `${grouped(open)}${craftsCut ? '+' : ''} ${plural(open, 'request', 'requests')}`, text: ' open.' });
        else if (!craftsCut && r.canRequest) lines.push({ text: 'No open requests' });
    }
    return {
        store: 'blueprints', version: 'member', name: NAME.blueprints,
       
        figures: [
            tally('craftable', 'Craftable', regValue((c) => c.craftable), { floor: cut }),
            tally('crafters', 'Crafters', regValue((c) => c.crafters), { floor: cut }),
            ...(r.canRequest ? [tally('asks', 'My requests', mine ? mine.length : r.crafts.status === 'loading' ? undefined : null, { floor: craftsCut })] : []),
        ],
        loading: isLoading(regValue((c) => c.craftable), mine ? mine.length : r.crafts.status === 'loading' ? undefined : 0), lines,
        act: r.canRequest ? { kind: 'view', view: 'blueprints-craftable', label: 'Request craft', count: null } : null,
    };
}

// ── The section counts the Overview publishes ───────────────────────────────────────────────────────────────────────

/** Quartermaster: the request queue for a quartermaster, anyone else's overdue kit. */
export function qmCount(version: DoorVersion, queue: ReadState<QmQueue>, mine: ReadState<QmMine>, figures?: ReadState<QmOverview> | null): DoorCount {
    if (version === 'org') return queue.status === 'ok' ? { n: kitWaiting(queue.data, figures), urgent: true } : queue.status === 'loading' ? undefined : null;
    if (mine.status === 'loading') return undefined;
    if (mine.status === 'ok' && mine.data.counts.state === 'ok') return { n: mine.data.counts.data.lifetime.overdue, urgent: true, word: 'overdue', tone: 'risk' };
    return null;
}

/** Warehouse: the withdrawals waiting, for a warehouse manager. */
export function whCount(stock: StockRead): DoorCount {
    if (stock.status === 'loading') return undefined;
    if (stock.status === 'unavailable') return null;
    return { n: stock.requests.filter((x) => x.status === 'pending').length, urgent: true };
}

/** Blueprints: your bench (crafts you claimed, still moving); a floor when the read stopped at its size. */
export function bpCount(crafts: ReadState<BlueprintRequest[]>, meId: number | null, cap: number): DoorCount {
    if (crafts.status === 'loading') return undefined;
    if (crafts.status === 'unavailable') return null;
    return { n: crafts.data.filter((x) => onBench(x, meId)).length, urgent: true, ...(crafts.data.length >= cap ? { floor: true } : {}) };
}
