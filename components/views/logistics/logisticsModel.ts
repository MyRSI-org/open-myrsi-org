// The Logistics roof's pure rules: who sees which version of the hub and which panels, how a ledger line reads,
// and the small sums the panels show.

import type {
    BlueprintRequest, LogisticsMovementRow, LogisticsShortRow, LogisticsSupplyAsk, LogisticsSupplyList, LogisticsSupplyOwnOffer, LogisticsSupplyStore, LogisticsWorkKind, LogisticsWorkRow, QmIssuance,
    QmCondition, QmRecordCounts,
} from '../../../types';
import { csvCell, csvDocument } from '../../../lib/csv';
import type { CombCondition } from '../../shared/ui/surface/logisticsMeasure';
import type { LogisticsStore } from '../../../lib/navManifest';

export type { LogisticsStore };

/** What the hub needs to know about the viewer: the same facts the nav gates read (lib/navManifest.ts). */
export interface LogisticsViewer {
    has: (perm: string) => boolean;
    /** A module through `moduleOn` (a child is on only while Logistics is too). */
    on: (key: 'quartermaster' | 'warehouse' | 'blueprints') => boolean;
    isClient: boolean;
}

/** Which parts of Logistics this viewer reaches. Every flag is a permission AND its module. */
export interface LogisticsReach {
    /** The org version (1b) for anyone who manages one of the three; the member version (1c) for everyone else. */
    version: 'org' | 'member' | 'none';
    kitShort: boolean;
    commodityShort: boolean;
    kitQueue: boolean;
    overdue: boolean;
    craftBoard: boolean;
    builds: boolean;
    moving: boolean;
    work: boolean;
    /** Member: their own kit and Q-Record (no permission; Quartermaster on). */
    mine: boolean;
    myCrafts: boolean;
    askKit: boolean;
    browseKit: boolean;
    /** A member who reads the warehouse but cannot ask to withdraw: they can still browse it. */
    browseStock: boolean;
    requestCraft: boolean;
    withdraw: boolean;
    /**
     * Each store's door on the Overview; null when the viewer cannot open the store (its module off, or its
     * permission missing; the same gates as the store's section, lib/navManifest.ts LOGISTICS_PAGES), else 'org' for
     * whoever works the store (qm:manage; blueprint:craft or blueprint:manage) and 'member' for everyone else. A
     * door's version is its own: a warehouse manager sees Quartermaster's member door.
     */
    doors: Readonly<Record<LogisticsStore, DoorVersion | null>>;
    /** The reads only a door needs; the kit figures (qm:get_overview, qm:view), the warehouse (its bundle and aggregate), the craft registry. */
    qmFigures: boolean;
    stock: boolean;
    registry: boolean;
}

/** Logistics' three stores, in the section row's order (lib/navManifest.ts LogisticsStore: one glyph each, STORE_ICON). */
export const STORES: readonly LogisticsStore[] = ['quartermaster', 'warehouse', 'blueprints'];
export type DoorVersion = 'org' | 'member';

export function logisticsReach(v: LogisticsViewer): LogisticsReach {
    const qm = v.on('quartermaster');
    const wh = v.on('warehouse');
    const bp = v.on('blueprints');
    const none: LogisticsReach = {
        version: 'none', kitShort: false, commodityShort: false, kitQueue: false, overdue: false,
        craftBoard: false, builds: false, moving: false, work: false, mine: false, myCrafts: false, askKit: false,
        browseKit: false, browseStock: false, requestCraft: false, withdraw: false,
        doors: { quartermaster: null, warehouse: null, blueprints: null }, qmFigures: false, stock: false, registry: false,
    };
    if (v.isClient || !(qm || wh || bp)) return none;
    const qmManage = qm && v.has('qm:manage');
    const whManage = wh && v.has('warehouse:manage');
    const bpManage = bp && v.has('blueprint:manage');
    const org = qmManage || whManage || bpManage;
    // The craft reads are blueprint:list_requests, which the server gates on blueprint:view (api/services.ts): a craft
    // panel without it would only ever say Unavailable, so it is not drawn.
    const bpRead = bp && v.has('blueprint:view');
    const bpWorks = bpRead && (v.has('blueprint:craft') || v.has('blueprint:manage'));
    // The doors stand on the stores' own section gates: Quartermaster opens for any member while it is on (your own
    // Q-Record), Warehouse on warehouse:view, Blueprints on blueprint:view.
    const doors: Record<LogisticsStore, DoorVersion | null> = {
        quartermaster: qm ? (qmManage ? 'org' : 'member') : null,
        warehouse: wh && v.has('warehouse:view') ? (whManage ? 'org' : 'member') : null,
        blueprints: bpRead ? (bpWorks ? 'org' : 'member') : null,
    };
    const reach: LogisticsReach = {
        version: org ? 'org' : 'member',
        kitShort: org && qm && v.has('qm:view'),
        commodityShort: org && wh && v.has('warehouse:view'),
        kitQueue: qmManage,
        overdue: qmManage,
        // The open board is the Blueprints door's work for whoever works the store, on either version of the page.
        craftBoard: bpWorks,
        builds: org && bpWorks,
        moving: org && (qmManage || (wh && v.has('warehouse:view')) || bpManage),
        work: org,
        mine: qm,
        myCrafts: bpRead,
        askKit: qm && v.has('qm:view') && v.has('qm:request'),
        browseKit: qm && v.has('qm:view'),
        browseStock: wh && v.has('warehouse:view') && !v.has('warehouse:request'),
        requestCraft: bpRead && v.has('blueprint:request'),
        withdraw: wh && v.has('warehouse:view') && v.has('warehouse:request'),
        doors,
        qmFigures: doors.quartermaster === 'org' && v.has('qm:view'),
        stock: doors.warehouse !== null,
        registry: doors.blueprints === 'member',
    };
    // A member with nothing to read or do here gets no hub (lib/navManifest.ts asks the same question for the nav).
    if (reach.version === 'member' && !memberHasPanel(reach)) return none;
    return reach;
}

/** Does the member hub have anything to draw for this reach? */
export function memberHasPanel(r: LogisticsReach): boolean {
    return r.mine || r.myCrafts || r.askKit || r.browseKit || r.browseStock || r.requestCraft || r.withdraw
        || STORES.some((s) => r.doors[s] !== null);
}

// ── Small figures ─────────────────────────────────────────────────────────────────────────────────────────────────

export const DAY_MS = 86_400_000;
export const grouped = (n: number): string => n.toLocaleString('en-GB');

/** Whole days from `iso` to `now` (never negative); null when the instant is unreadable. */
export function daysSince(iso: string | null | undefined, now: number): number | null {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return null;
    return Math.max(0, Math.floor((now - ms) / DAY_MS));
}

/** "today" · "1 day" · "9 days". */
export function dayWords(days: number): string {
    if (days <= 0) return 'today';
    return `${grouped(days)} ${days === 1 ? 'day' : 'days'}`;
}

/** How far below its level a short line is, worst first: held / level, then the bigger gap. */
export function shortness(row: Pick<LogisticsShortRow, 'held' | 'minLevel'>): number {
    return row.minLevel > 0 ? row.held / row.minLevel : 1;
}

export interface ShortLine extends LogisticsShortRow { kind: 'kit' | 'commodity' }

/** Kit and commodity rows in one list (1b: a shortage is a shortage, whatever its shape), worst first. */
export function mergeShort(kit: readonly LogisticsShortRow[], commodity: readonly LogisticsShortRow[]): ShortLine[] {
    const lines: ShortLine[] = [
        ...kit.map((r) => ({ ...r, kind: 'kit' as const })),
        ...commodity.map((r) => ({ ...r, kind: 'commodity' as const })),
    ];
    return lines.sort((a, b) => shortness(a) - shortness(b) || (b.minLevel - b.held) - (a.minLevel - a.held) || a.itemName.localeCompare(b.itemName));
}

// ── Members' supply (one list read two ways) ─────────────────────────────────────────────────────────

/** Each store's namespace for its six supply acts: kit under qm:, commodities under warehouse:. */
export const SUPPLY_NAMESPACE: Readonly<Record<LogisticsSupplyStore, 'qm' | 'warehouse'>> = { kit: 'qm', commodity: 'warehouse' };

/** A kit line is its catalogue row at its place; a commodity its stock line. Null: a kit level under a custom name, which cannot be asked. */
export function lineAskKey(line: Pick<ShortLine, 'kind' | 'refId' | 'catalogId' | 'placeId'>): string | null {
    if (line.kind === 'commodity') return `commodity:${line.refId}`;
    return line.catalogId === null ? null : `kit:${line.catalogId}:${line.placeId}`;
}

const askKey = (a: Pick<LogisticsSupplyAsk, 'store' | 'catalogId' | 'placeId' | 'stockId'>): string =>
    (a.store === 'commodity' ? `commodity:${a.stockId}` : `kit:${a.catalogId}:${a.placeId}`);

/** The open asks by the line each one is on. */
export function asksByLine(asks: readonly LogisticsSupplyAsk[]): ReadonlyMap<string, LogisticsSupplyAsk> {
    return new Map(asks.map((a) => [askKey(a), a]));
}

/** The lines still to buy: every line with no open ask on it. */
export function buyLines(lines: readonly ShortLine[], asked: ReadonlyMap<string, LogisticsSupplyAsk>): ShortLine[] {
    return lines.filter((l) => { const k = lineAskKey(l); return k === null || !asked.has(k); });
}

/** The open asks with no line on this list: met since, or past its cut. Their offers still owe an answer, so they stay on screen. */
export function asksOffList(asks: readonly LogisticsSupplyAsk[], lines: readonly ShortLine[]): LogisticsSupplyAsk[] {
    const on = new Set(lines.flatMap((l) => { const k = lineAskKey(l); return k === null ? [] : [k]; }));
    return asks.filter((a) => !on.has(askKey(a)));
}

/** How long a member's decided offer stays on the hub: long enough to read a decline, not for ever. */
export const SUPPLY_DECIDED_DAYS = 30;

/** The viewer's decided offers still worth their hub, newest first. An instant that cannot be read stays: the words are never lost to a guess. */
export function recentOffers(mine: readonly LogisticsSupplyOwnOffer[], now: number): LogisticsSupplyOwnOffer[] {
    return mine
        .filter((o) => { const days = daysSince(o.updatedAt, now); return days === null || days <= SUPPLY_DECIDED_DAYS; })
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Whether the hub's panel stands: a read still going or failed keeps it (never a confident nothing); an answer of nothing takes it away. */
export function supplyPanelStands(kit: { status: string; data?: LogisticsSupplyList } | null, stock: { status: string; data?: LogisticsSupplyList } | null, now: number): boolean {
    return [kit, stock].some((r) => {
        if (r === null) return false;
        if (r.status !== 'ok' || !r.data) return true;
        return r.data.asks.length > 0 || recentOffers(r.data.mine, now).length > 0;
    });
}

/** What asking for a line asks for: the gap, in the whole units the server takes. */
export const askQuantity = (line: Pick<ShortLine, 'held' | 'minLevel'>): number => Math.ceil(Math.max(0, line.minLevel - line.held));

/** "5 SCU" for a commodity, "5" for kit. */
export const supplyAmount = (quantity: number, unit: string | null): string => (unit ? `${grouped(quantity)} ${unit}` : grouped(quantity));

/** "5 SCU Agricium" for a commodity, "5× cure pack" for kit. */
export const supplyItem = (quantity: number, unit: string | null, item: string): string => (unit ? `${grouped(quantity)} ${unit} ${item}` : `${grouped(quantity)}× ${item}`);

/** "12× Medkit, 2× Comms unit", "200 SCU Agricium", and how many lines were left unsaid. */
export function heldWords(lines: ReadonlyArray<{ name: string; quantity: number; unit: string | null }>, more = 0): string {
    const said = lines.map((l) => supplyItem(l.quantity, l.unit, l.name)).join(', ');
    return more > 0 ? `${said}, and ${grouped(more)} more` : said;
}

/** The item a kit issuance is for: the catalogue name, else the line's own name. */
export function issuanceItem(i: Pick<QmIssuance, 'inventory'>): string {
    return i.inventory?.catalog?.name ?? i.inventory?.customName ?? 'An item';
}

/** "1× medium armour". */
export function quantityItem(quantity: number, item: string): string {
    return `${grouped(quantity)}× ${item}`;
}

export function isConsumable(i: Pick<QmIssuance, 'inventory'>): boolean {
    return i.inventory?.catalog?.category === 'consumable';
}

/** The pending panel's kit line: "Oldest waiting 2 days · M. Sovik ×2" (the member who asked most, when it is more than once). */
export function kitQueueMeta(rows: ReadonlyArray<Pick<QmIssuance, 'requestedAt' | 'createdAt' | 'issuedTo'>>, now: number): string | null {
    if (rows.length === 0) return null;
    let oldest: number | null = null;
    const by = new Map<string, number>();
    for (const r of rows) {
        const d = daysSince(r.requestedAt ?? r.createdAt, now);
        if (d !== null) oldest = oldest === null ? d : Math.max(oldest, d);
        const name = r.issuedTo?.name;
        if (name) by.set(name, (by.get(name) ?? 0) + 1);
    }
    const parts: string[] = [];
    if (oldest !== null) parts.push(oldest === 0 ? 'Oldest asked today' : `Oldest waiting ${dayWords(oldest)}`);
    const top = [...by.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (top && top[1] > 1) parts.push(`${top[0]} ×${top[1]}`);
    return parts.length > 0 ? parts.join(' · ') : null;
}

/** Overdue kit nobody has chased yet, and the longest one out ("One 9 days out"). */
export function unchasedMeta(rows: ReadonlyArray<Pick<QmIssuance, 'chaseCount' | 'dueBackAt'>>, now: number): { count: number; meta: string | null } {
    const unchased = rows.filter((r) => (r.chaseCount ?? 0) === 0);
    if (unchased.length === 0) return { count: 0, meta: null };
    const worst = Math.max(0, ...unchased.map((r) => daysSince(r.dueBackAt, now) ?? 0));
    const lead = unchased.length === 1 ? 'One' : 'Longest';
    return { count: unchased.length, meta: worst > 0 ? `${lead} ${dayWords(worst)} over` : null };
}

/** The craft board: open and unclaimed, and how long they have sat there on average. */
export function craftBoardMeta(rows: ReadonlyArray<Pick<BlueprintRequest, 'status' | 'createdAt'>>, now: number): { count: number; meta: string | null } {
    const open = rows.filter((r) => r.status === 'open');
    if (open.length === 0) return { count: 0, meta: null };
    const ages = open.map((r) => daysSince(r.createdAt, now)).filter((d): d is number => d !== null);
    const avg = ages.length > 0 ? Math.round(ages.reduce((a, b) => a + b, 0) / ages.length) : null;
    return { count: open.length, meta: avg !== null && avg > 0 ? `On the board ${dayWords(avg)} on average` : 'Posted today' };
}

// ── The record ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Back = every closed outcome the member answers for (019 qm_record_counts): on time, late, damaged, written off. */
export function recordBack(c: QmRecordCounts): number {
    return c.onTime + c.late + c.damaged + c.writtenOff;
}

/** "29 of 31 back on time, 1 late, 1 damaged." Counts, never a score; parts with none are left out. */
export function recordSentence(c: QmRecordCounts): string {
    const back = recordBack(c);
    if (back === 0) return c.holding > 0 ? 'Nothing returned yet.' : 'Nothing drawn yet.';
    const parts = [`${grouped(c.onTime)} of ${grouped(back)} back on time`];
    if (c.late > 0) parts.push(`${grouped(c.late)} late`);
    if (c.damaged > 0) parts.push(`${grouped(c.damaged)} damaged`);
    if (c.writtenOff > 0) parts.push(`${grouped(c.writtenOff)} written off`);
    return `${parts.join(', ')}.`;
}

// ── The ledger ───────────────────────────────────────────────────────────────────────────────────────────────────

const KIT_VERB: Record<string, string> = {
    initial: 'Added', issue: 'Issued', return: 'Returned', adjust: 'Counted', loss: 'Loss', destruction: 'Destroyed',
    era_wipe: 'Zeroed for the new era', era_restore: 'Back after the era undo', supply: 'Supplied', transfer: 'Moved',
};
const STOCK_VERB: Record<string, string> = {
    initial: 'Added', adjust: 'Counted', restock: 'Restocked', withdraw_sale: 'Withdrawn to sell', withdraw_craft: 'Withdrawn to craft',
    withdraw_transport: 'Withdrawn to haul', withdraw_other: 'Withdrawn', transfer_in: 'Transferred in', transfer_out: 'Transferred out',
    loss: 'Loss', destruction: 'Destroyed', era_wipe: 'Zeroed for the new era', era_restore: 'Back after the era undo', supply: 'Supplied',
};

export const isLoss = (r: Pick<LogisticsMovementRow, 'reason'>): boolean => r.reason === 'loss' || r.reason === 'destruction';
export const isEraEntry = (r: Pick<LogisticsMovementRow, 'reason'>): boolean => r.reason === 'era_wipe' || r.reason === 'era_restore';

/** "800 SCU Agricium" · "4× cure pack" · "2× shield generator". */
export function movementAmount(r: Pick<LogisticsMovementRow, 'delta' | 'unit' | 'itemName' | 'kind'>): string {
    const n = r.delta === null ? null : Math.abs(r.delta);
    if (n === null || n === 0) return r.itemName;
    return r.unit ? `${grouped(n)} ${r.unit} ${r.itemName}` : `${grouped(n)}× ${r.itemName}`;
}

/** What happened, in one plain line: "Issued 1× medium armour". */
export function movementWhat(r: LedgerLine): string {
    if (r.kind === 'craft') return `Delivered ${movementAmount(r)}`;
    const verb = (r.kind === 'kit' ? KIT_VERB : STOCK_VERB)[r.reason] ?? 'Moved';
    if (isEraEntry(r)) return `${r.itemName}: ${verb.toLowerCase()}`;
    if (r.kind === 'kit' && isJoinedTransfer(r)) {
        // A kit move that changed the line's condition says so; one that stayed put is a regrade.
        const now = r.toCondition && r.toCondition !== r.condition ? KIT_CONDITION_WORD[r.toCondition as QmCondition] ?? null : null;
        if (now && isKitRegrade(r)) return `Set ${movementAmount(r)} to ${now}`;
        return now ? `Moved ${movementAmount(r)}, set to ${now}` : `Moved ${movementAmount(r)}`;
    }
    if (isJoinedTransfer(r) && r.reason === 'transfer_out') return `Transferred ${movementAmount(r)}`;
    return `${verb} ${movementAmount(r)}`;
}

/** Who: "D. Okonkwo → M. Sovik" for an issue, a return or a delivery; the signer alone otherwise. */
export function movementWho(r: LogisticsMovementRow): { from: string | null; to: string | null } {
    const actor = r.actor?.name ?? null;
    const party = r.party?.name ?? null;
    if (r.kind === 'kit' && r.reason === 'return' && party) return { from: party, to: actor };
    if (party && party !== actor) return { from: actor, to: party };
    return { from: actor, to: null };
}

/** The hub's one-line form: "M. Sovik drew 1× medium armour" style, actor first. */
export function movementLine(r: LedgerLine): { who: string | null; text: string; lead?: string } {
    const who = movementWho(r);
    const amount = movementAmount(r);
    if (isLoss(r)) return { who: null, lead: r.reason === 'loss' ? 'Loss recorded' : 'Destroyed', text: `${amount}${r.actor ? `, signed by ${r.actor.name}` : ''}` };
    if (isEraEntry(r)) return { who: null, text: movementWhat(r) };
    if (r.kind === 'kit' && r.reason === 'issue') return { who: who.to ?? who.from, text: `drew ${amount}${who.to && who.from ? ` from ${who.from}` : ''}` };
    if (r.kind === 'kit' && r.reason === 'return') return { who: who.from, text: `returned ${amount}` };
    if (r.kind === 'craft') return { who: who.from, text: `delivered ${amount}${who.to ? ` to ${who.to}` : ''}` };
    if (r.kind === 'kit' && isJoinedTransfer(r)) {
        const what = movementWhat(r);
        return { who: who.from, text: `${what.charAt(0).toLowerCase()}${what.slice(1)}` };
    }
    if (isJoinedTransfer(r) && r.reason === 'transfer_out') return { who: who.from, text: `transferred ${amount}` };
    return { who: who.from, text: `${((r.kind === 'kit' ? KIT_VERB : STOCK_VERB)[r.reason] ?? 'Moved').toLowerCase()} ${amount}` };
}

/**
 * A ledger line, with a transfer's two halves joined: Warehouse writes a transfer as a transfer_out and a
 * transfer_in in one transaction, so the pair reads as one line "from → to". A half whose partner is not loaded
 * stays as it is.
 */
export interface LedgerLine extends LogisticsMovementRow {
    /** The place a transfer arrived at (the transfer_in half), when it was joined to this transfer_out; null for no place. */
    to?: { id: number; name: string } | null;
    /** True when this leaving half was joined to its arrival: `to` alone cannot say so, since the arrival may have no place. */
    joined?: boolean;
    /** The arrival half's stock line, so the Line filter finds a transfer from either end. */
    toLineId?: number | null;
    /** The arrival half's quality (the destination line's label in the Line filter). */
    toQuality?: string | null;
    /** A kit move's arrival line's condition: a move that changed it says so. */
    toCondition?: string | null;
}

/** The armoury's condition words (the Quartermaster pages' CONDITION_WORD is this map). */
export const KIT_CONDITION_WORD: Readonly<Record<QmCondition, CombCondition>> = { pristine: 'good', used: 'worn', damaged: 'damaged', broken: 'broken' };

/** A transfer whose two halves were joined (a line with no place is a place too, so `to` may be null). */
export const isJoinedTransfer = (r: LedgerLine): boolean => r.joined === true || r.to != null;

/** A kit move that stayed at its place (or with no place) and changed only the line's condition: a regrade, never "X → X". */
export const isKitRegrade = (r: LedgerLine): boolean => r.kind === 'kit' && isJoinedTransfer(r) && (r.place?.id ?? null) === (r.to?.id ?? null);

/** The words for a line with no place, wherever a ledger line names one. */
export const NO_PLACE = 'No place';

/**
 * Where a ledger line happened: one place (null: none), or a joined transfer's two ends (null: no place). A regrade in
 * place is its one place.
 */
export function ledgerWhere(r: LedgerLine): { pair: false; place: string | null } | { pair: true; from: string | null; to: string | null } {
    if (isJoinedTransfer(r) && !isKitRegrade(r)) return { pair: true, from: r.place?.name ?? null, to: r.to?.name ?? null };
    return { pair: false, place: r.place?.name ?? null };
}

/** The Reason filter: a joined transfer answers to both of its halves' reasons. */
export function matchesReason(r: LedgerLine, reason: string): boolean {
    if (r.reason === reason) return true;
    return isJoinedTransfer(r) && r.reason === 'transfer_out' && reason === 'transfer_in';
}

/** The Line filter: a joined transfer belongs to the line it left and the line it reached (v15 listed both halves). */
export function matchesLine(r: LedgerLine, line: string): boolean {
    return String(r.lineId ?? '') === line || (r.toLineId != null && String(r.toLineId) === line);
}

/** A kit move's arrival half (068 qm_transfer_inventory: the same `transfer` reason, a plus). */
const isKitArrival = (r: LogisticsMovementRow): boolean => r.kind === 'kit' && r.reason === 'transfer' && (r.delta ?? 0) > 0;

export function pairTransfers(rows: readonly LogisticsMovementRow[]): LedgerLine[] {
    const ins = rows.filter((r) => (r.kind === 'commodity' && r.reason === 'transfer_in') || isKitArrival(r));
    // Each leaving half claims its arrival first, so an arrival listed before its partner (one instant: the order between the
    // halves is the ids', and a kit movement's id is a uuid) is never drawn on its own as well.
    const used = new Set<string>();
    const partnerOf = new Map<string, LogisticsMovementRow>();
    for (const r of rows) {
        // The armoury writes part of a line moved the same way (068; a minus and a plus, one instant, one actor).
        const kitOut = r.kind === 'kit' && r.reason === 'transfer' && (r.delta ?? 0) < 0;
        if (!(r.kind === 'commodity' && r.reason === 'transfer_out') && !kitOut) continue;
        const partner = ins.find((i) => !used.has(i.id) && i.kind === r.kind && i.at === r.at && i.itemName === r.itemName
            && (i.actor?.id ?? null) === (r.actor?.id ?? null) && Math.abs(i.delta ?? 0) === Math.abs(r.delta ?? 0));
        if (partner) {
            used.add(partner.id);
            partnerOf.set(r.id, partner);
        }
    }
    const out: LedgerLine[] = [];
    for (const r of rows) {
        if (used.has(r.id)) continue;
        const partner = partnerOf.get(r.id);
        out.push(partner ? {
            ...r, to: partner.place, joined: true, toLineId: partner.lineId ?? null, toQuality: partner.quality ?? null, toCondition: partner.condition ?? null,
        } : r);
    }
    return out;
}

export const KIND_WORD: Record<LogisticsMovementRow['kind'], string> = { kit: 'Kit', commodity: 'Commodity', craft: 'Craft' };
/** The store a line belongs to, as the Overview's What's short and What's moving rows name it. */
export const STORE_WORD: Record<LogisticsMovementRow['kind'], string> = { kit: 'Quartermaster', commodity: 'Warehouse', craft: 'Blueprints' };

// ── Warehouse › Movements (the ledger read for commodities) ─────────────────────────────────────────────────────

/** What a commodity movement answered: a withdrawal request or a marketplace contract. */
export const SOURCE_WORD: Record<'request' | 'contract', string> = { request: 'Withdrawal', contract: 'Contract' };

/** A commodity movement's reason in words ("Restocked", "Withdrawn to sell"), the Reason filter's labels. */
export function stockReasonWord(reason: string): string {
    return STOCK_VERB[reason] ?? 'Moved';
}

/** One stock line as the Line filter names it: "Agricium · 500-600 · Bay 3". */
export function stockLineLabel(r: Pick<LogisticsMovementRow, 'itemName' | 'quality' | 'place'>): string {
    return [r.itemName, r.quality ?? null, r.place?.name ?? null].filter(Boolean).join(' · ');
}

/** The reasons and the lines present in what is loaded, for the two filters (a filter never offers an empty pick). */
export function ledgerFilterOptions(rows: readonly LedgerLine[]): { reasons: { key: string; label: string }[]; lines: { key: string; label: string }[] } {
    const reasons = new Map<string, string>();
    const lines = new Map<string, string>();
    for (const r of rows) {
        if (r.kind !== 'commodity') continue;
        reasons.set(r.reason, stockReasonWord(r.reason));
        if (r.lineId != null) lines.set(String(r.lineId), stockLineLabel(r));
        // A joined transfer offers its arrival too: the reason and the line it reached.
        if (isJoinedTransfer(r) && r.reason === 'transfer_out') {
            reasons.set('transfer_in', stockReasonWord('transfer_in'));
            if (r.toLineId != null) lines.set(String(r.toLineId), stockLineLabel({ itemName: r.itemName, quality: r.toQuality ?? null, place: r.to ?? null }));
        }
    }
    const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
    return {
        reasons: [...reasons.entries()].map(([key, label]) => ({ key, label })).sort(byLabel),
        lines: [...lines.entries()].map(([key, label]) => ({ key, label })).sort(byLabel),
    };
}

/** The ledger as CSV (lib/csv: every cell defused), the window it covers said in its first row (a cut list says so). */
export function movementsCsv(rows: readonly LedgerLine[], window: string): string {
    // The note and the source Warehouse › Movements exported ride on the end.
    const head = ['When (UTC)', 'Kind', 'What happened', 'Units', 'From', 'To', 'Where', 'Note', 'Source'];
    const body = rows.map((r) => {
        const who = movementWho(r);
        const where = ledgerWhere(r);
        return [
            r.at, KIND_WORD[r.kind], movementWhat(r), r.delta ?? '', who.from ?? '', who.to ?? '',
            where.pair ? `${where.from ?? NO_PLACE} → ${where.to ?? NO_PLACE}` : where.place ?? '', r.note ?? '', r.source ? SOURCE_WORD[r.source] : '',
        ];
    });
    return `${csvCell(window)}\r\n${csvDocument(head, body)}`;
}

/** The short list as CSV: the buy list. */
export function shortCsv(lines: readonly ShortLine[], window: string): string {
    const head = ['Item', 'Kind', 'Place', 'Held', 'Level', 'Short by', 'Unit'];
    const body = lines.map((l) => [l.itemName, l.kind === 'kit' ? 'Kit' : 'Commodity', l.placeName, l.held, l.minLevel, Math.max(0, l.minLevel - l.held), l.unit ?? '']);
    return `${csvCell(window)}\r\n${csvDocument(head, body)}`;
}

// ── The work ─────────────────────────────────────────────────────────────────────────────────────────────────────

const WORK_WORDS: Record<LogisticsWorkKind, [string, string]> = {
    kit_issued: ['issue', 'issues'],
    kit_returned: ['return', 'returns'],
    kit_written_off: ['write-off', 'write-offs'],
    kit_declined: ['decline', 'declines'],
    kit_counted: ['count', 'counts'],
    stock_moved: ['movement', 'movements'],
    withdrawal_decided: ['approval', 'approvals'],
    craft_delivered: ['craft delivered', 'crafts delivered'],
};

export function workTotal(row: LogisticsWorkRow): number {
    return Object.values(row.acts).reduce<number>((a, b) => a + (b ?? 0), 0);
}

/** "84 issues · 12 write-offs": the two largest kinds, by count. */
export function workWords(row: LogisticsWorkRow): string {
    const parts = (Object.entries(row.acts) as Array<[LogisticsWorkKind, number | undefined]>)
        .filter(([, n]) => (n ?? 0) > 0)
        .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
        .slice(0, 2)
        .map(([k, n]) => `${grouped(n ?? 0)} ${WORK_WORDS[k][(n ?? 0) === 1 ? 0 : 1]}`);
    return parts.join(' · ');
}

// ── Landing what the server sent ──────────────────────

/** The Logistics pages, as their view keys (lib/navManifest.ts LOGISTICS_PAGES). */
export type LogisticsPage = 'hub' | 'short' | 'places' | 'movements' | 'era';
export const PAGE_VIEW: Record<LogisticsPage, string> = {
    hub: 'logistics',
    short: 'logistics-short',
    places: 'logistics-places',
    movements: 'logistics-movements',
    era: 'logistics-era',
};

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The longest wait among these instants, in whole days; null when none is readable (the ageing stain's figure). */
export function oldestDays(isos: ReadonlyArray<string | null | undefined>, now: number): number | null {
    let worst: number | null = null;
    for (const iso of isos) {
        const d = daysSince(iso, now);
        if (d !== null) worst = worst === null ? d : Math.max(worst, d);
    }
    return worst;
}

/** "18" or "18+": a count read from a list that stopped at its cap is a floor, and says so. */
export const floorCount = (n: number, partial: boolean): string => `${grouped(n)}${partial ? '+' : ''}`;

/** The act a short line offers: Restock for kit to a qm:manage holder, else Open; Buy list for a commodity. */
export function shortAct(line: Pick<ShortLine, 'kind'>, canRestock: boolean): 'Restock' | 'Open' | 'Buy list' {
    if (line.kind === 'commodity') return 'Buy list';
    return canRestock ? 'Restock' : 'Open';
}
