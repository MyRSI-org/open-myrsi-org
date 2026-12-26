// Warehouse's pure rules: the pages and their view keys, the stock page's figures, a withdrawal's facts and words.

import { isScu } from '../../../lib/logistics/haul';
import type {
    LogisticsMovementRow, WarehouseCatalogItem, WarehouseRequest, WarehouseRequestStatus, WarehouseStock, WithdrawalHaul,
} from '../../../types';
import type { ReadState } from '../logistics/useRead';

export type WarehousePage = 'stock' | 'withdrawals' | 'catalogue' | 'movements';
/** Each page is a view key of its own (lib/navManifest.ts LOGISTICS_PAGES gates them all on warehouse:view). */
export const WAREHOUSE_PAGE_VIEW: Record<WarehousePage, string> = {
    stock: 'warehouse',
    withdrawals: 'warehouse-withdrawals',
    catalogue: 'warehouse-catalogue',
    movements: 'warehouse-movements',
};

/** The bundle's stock read stops at PostgREST's ceiling (lib/db/warehouse.ts listWarehouseStock). */
export const STOCK_READ_CAP = 1000;

export const grouped = (n: number): string => Math.round(n).toLocaleString('en-GB');
export { isScu };
export const unitOf = (s: Pick<WarehouseStock, 'catalog'>): string => s.catalog?.unit?.trim() || 'units';

/** "1,240 SCU" · "12 units". */
export function amount(n: number, unit: string | null | undefined): string {
    return `${grouped(n)} ${unit?.trim() || 'units'}`;
}

// ── Stock (1h) ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** A line's value at the org's own price: held × price, only where a price is set. */
export function lineValue(s: Pick<WarehouseStock, 'quantityOnHand' | 'catalog'>): number | null {
    const price = s.catalog?.pricePerUnitUec;
    return price === null || price === undefined ? null : s.quantityOnHand * price;
}

export const isFlagged = (s: Pick<WarehouseStock, 'catalog' | 'quantityOnHand'>): boolean =>
    s.catalog?.catalogue?.illegal === true && s.quantityOnHand > 0;

/** What a line can still give: on hand less what asks and contracts already hold. Withdraw shows only above 0. */
export const available = (s: Pick<WarehouseStock, 'quantityOnHand' | 'quantityReserved'>): number =>
    Math.max(0, s.quantityOnHand - (s.quantityReserved ?? 0));

/** A row's subtitle (1h): "Refined · 500-600 · SCU", the category, the quality and the unit the line counts in. */
export function stockSub(s: Pick<WarehouseStock, 'catalog'>, categoryLabel: string | null): string {
    return [categoryLabel, s.catalog?.qualityLabel ?? null, s.catalog?.unit?.trim() || null].filter(Boolean).join(' · ');
}

/** Below the level the org set: a line with no level is never short. */
export const isBelowLevel = (s: Pick<WarehouseStock, 'minLevel' | 'quantityOnHand'>): boolean =>
    s.minLevel !== null && s.minLevel !== undefined && s.quantityOnHand < s.minLevel;

export interface StockSummary {
    /** SCU held, over SCU lines only. */
    heldScu: number;
    /** Commodities held (distinct catalogue lines with units on hand). */
    commodities: number;
    /** Of those, how many carry the org's price, and what the priced ones are worth. */
    priced: number;
    value: number;
    /** Lines holding something the catalogue marks illegal. */
    flagged: number;
    belowLevel: number;
    /** Lines with a level at all (so "every level met" is never said of an org that set none). */
    levelled: number;
    /** Places holding stock. */
    places: number;
}

export function stockSummary(stock: readonly WarehouseStock[]): StockSummary {
    const held = new Set<number>();
    const priced = new Set<number>();
    const places = new Set<number>();
    let heldScu = 0, value = 0, flagged = 0, belowLevel = 0, levelled = 0;
    for (const s of stock) {
        if (s.minLevel !== null && s.minLevel !== undefined) levelled += 1;
        if (isBelowLevel(s)) belowLevel += 1;
        if (s.quantityOnHand <= 0) continue;
        held.add(s.catalogId);
        places.add(s.locationId);
        if (isScu(s.catalog?.unit)) heldScu += s.quantityOnHand;
        const v = lineValue(s);
        if (v !== null) { value += v; priced.add(s.catalogId); }
        if (isFlagged(s)) flagged += 1;
    }
    return { heldScu, commodities: held.size, priced: priced.size, value, flagged, belowLevel, levelled, places: places.size };
}

/** The order the table reads in: what needs a look first (flagged, then furthest under its level), then by name. */
export function sortStock(stock: readonly WarehouseStock[]): WarehouseStock[] {
    const rank = (s: WarehouseStock): number => {
        if (isFlagged(s)) return -1;
        if (isBelowLevel(s)) return (s.minLevel ? s.quantityOnHand / s.minLevel : 0);
        return 2;
    };
    return [...stock].sort((a, b) => rank(a) - rank(b) || (a.catalog?.name ?? '').localeCompare(b.catalog?.name ?? '') || a.id - b.id);
}

/** "Sells 27,200 aUEC/SCU" is the money kit's; the words beside it: "refinable · legal" / "Illegal · volatile". */
export function catalogueWords(c: NonNullable<WarehouseCatalogItem['catalogue']>): string {
    const parts: string[] = [];
    if (c.illegal) parts.push('Illegal');
    if (c.volatile) parts.push(c.illegal ? 'volatile' : 'Volatile');
    if (c.refinable) parts.push(parts.length > 0 ? 'refinable' : 'Refinable');
    if (!c.illegal) parts.push(parts.length > 0 ? 'legal' : 'Legal');
    return parts.join(' · ');
}

/** Units held at each place, for the place pills (a place with no line is not a pill). */
export function placeCounts(stock: readonly WarehouseStock[]): Map<number, { name: string; lines: number }> {
    const m = new Map<number, { name: string; lines: number }>();
    for (const s of stock) {
        const cur = m.get(s.locationId) ?? { name: s.location?.name ?? 'A place', lines: 0 };
        cur.lines += 1;
        m.set(s.locationId, cur);
    }
    return m;
}

// ── Moved this week ──────────────────────────────────────────────────────────────────────────────────────────────

export interface WeekMoved { scu: number; movements: number; people: number; partial: boolean }

/**
 * SCU moved in the last 7 days from the ledger's first page (commodities): every movement but the era's entries, a
 * transfer counted once (its out half). `partial` when the page stopped at its size inside the week: a floor.
 */
export function weekMoved(rows: readonly LogisticsMovementRow[], now: number, pageSize: number): WeekMoved {
    const since = now - 7 * 86_400_000;
    let scu = 0, movements = 0;
    const people = new Set<number>();
    let oldest = Infinity;
    for (const r of rows) {
        const t = Date.parse(r.at);
        if (!Number.isNaN(t)) oldest = Math.min(oldest, t);
        if (r.kind !== 'commodity' || Number.isNaN(t) || t < since) continue;
        if (r.reason === 'era_wipe' || r.reason === 'era_restore' || r.reason === 'transfer_in') continue;
        movements += 1;
        if (isScu(r.unit) && r.delta !== null) scu += Math.abs(r.delta);
        if (r.actor) people.add(r.actor.id);
    }
    return { scu, movements, people: people.size, partial: rows.length >= pageSize && oldest >= since };
}

// ── Withdrawals (1i) ─────────────────────────────────────────────────────────────────────────────────────────────

export const WITHDRAWAL_WORD: Record<WarehouseRequestStatus, string> = {
    pending: 'Needs a decision',
    approved: 'Awaiting collection',
    fulfilled: 'Collected',
    denied: 'Declined',
    cancelled: 'Cancelled',
};

export const REASON_WORD: Record<string, string> = { sale: 'To sell', craft: 'To craft', transport: 'To haul', other: 'Other' };

export interface WithdrawalFacts {
    unit: string;
    /** On hand now (the request's own read), or null when unknown. */
    onHand: number | null;
    /** What approving all of it leaves on the shelf; null when on hand is unknown. */
    leaves: number | null;
    level: number | null;
    /** Approving all of it takes the line under its level (or below zero). */
    underLevel: boolean;
    /** The ask at the org's price; null when the line is not priced. */
    worth: number | null;
}

/** The decision card's facts: what it leaves, what it is worth (1i). The line comes from the stock bundle when held. */
export function withdrawalFacts(req: Pick<WarehouseRequest, 'requestedQuantity' | 'stock' | 'stockId'>, line?: Pick<WarehouseStock, 'quantityOnHand' | 'minLevel' | 'catalog'> | null): WithdrawalFacts {
    const unit = req.stock?.catalog?.unit?.trim() || line?.catalog?.unit?.trim() || 'units';
    const onHand = typeof req.stock?.quantityOnHand === 'number' ? req.stock.quantityOnHand : line ? line.quantityOnHand : null;
    const leaves = onHand === null ? null : onHand - req.requestedQuantity;
    const level = line?.minLevel ?? null;
    const price = line?.catalog?.pricePerUnitUec ?? null;
    return {
        unit, onHand, leaves, level,
        underLevel: leaves !== null && (leaves < 0 || (level !== null && leaves < level)),
        worth: price === null ? null : price * req.requestedQuantity,
    };
}

/**
 * An allied org's kit ask has no member of ours behind it: "Requested by <org>", the label the org asked under (its name
 * when it asked); an org withheld from the reader comes with `orgAsk` and no id or label, "an allied org". Null for a
 * member's own ask.
 */
export function orgAskWords(r: Pick<WarehouseRequest, 'orgAsk' | 'requesterOrgId' | 'requesterLabel'>): string | null {
    if (!r.orgAsk && !r.requesterOrgId) return null;
    return `Requested by ${r.requesterLabel?.trim() || 'an allied org'}`;
}

/** What the requester reads after a decision: the part approved and why, or why it was declined. */
export function decisionLine(r: Pick<WarehouseRequest, 'status' | 'approvedQuantity' | 'requestedQuantity' | 'approvalReason' | 'denialReason' | 'stock'>): string | null {
    const unit = r.stock?.catalog?.unit?.trim() || 'units';
    if (r.status === 'denied') return r.denialReason ? `Declined: ${r.denialReason}` : null;
    const part = r.approvedQuantity !== null && r.approvedQuantity !== undefined && r.approvedQuantity < r.requestedQuantity;
    if ((r.status === 'approved' || r.status === 'fulfilled') && part) {
        return `${amount(r.approvedQuantity as number, unit)} of ${grouped(r.requestedQuantity)} approved${r.approvalReason ? `: ${r.approvalReason}` : '.'}`;
    }
    return null;
}

/** The amount a decision moves: the approved part when there is one, else the ask. */
export const approvedAmount = (r: Pick<WarehouseRequest, 'approvedQuantity' | 'requestedQuantity'>): number =>
    r.approvedQuantity ?? r.requestedQuantity;

/** Waiting asks and how much they want, by unit ("3 waiting · 2,440 SCU requested"). */
export function waitingSummary(reqs: readonly WarehouseRequest[]): { count: number; words: string | null } {
    const waiting = reqs.filter((r) => r.status === 'pending');
    if (waiting.length === 0) return { count: 0, words: null };
    const units = new Map<string, number>();
    for (const r of waiting) {
        const u = r.stock?.catalog?.unit?.trim() || 'units';
        units.set(u, (units.get(u) ?? 0) + r.requestedQuantity);
    }
    const asked = [...units.entries()].map(([u, n]) => `${grouped(n)} ${u}`).join(' · ');
    return { count: waiting.length, words: `${grouped(waiting.length)} waiting · ${asked} requested` };
}

/**
 * A part approval's amount, checked the way the server checks it (lib/logistics/rules clampApproval): a whole number
 * from 1 to the ask. Anything else is null and the form says so; the server clamps again.
 */
export function partAmount(raw: string, requested: number): number | null {
    const t = raw.trim();
    if (!/^\d+$/.test(t)) return null;
    const n = Number(t);
    return n >= 1 && n <= requested ? n : null;
}

/** A level typed in the set-level form: a whole number from 1 to 100,000,000, or empty (No level). */
export function levelInput(raw: string): { ok: true; value: number | null } | { ok: false } {
    const t = raw.replace(/[,\s]/g, '');
    if (t === '') return { ok: true, value: null };
    if (!/^\d+$/.test(t)) return { ok: false };
    const n = Number(t);
    return n >= 1 && n <= 100_000_000 ? { ok: true, value: n } : { ok: false };
}

/** An ask that is done: collected, declined or cancelled (History's rows). */
export const isClosed = (r: Pick<WarehouseRequest, 'status'>): boolean =>
    r.status === 'fulfilled' || r.status === 'denied' || r.status === 'cancelled';

/** A member's page leads with their own figure (1i): what waits on a decision, else what waits to be collected. */
export function memberHead(mine: readonly Pick<WarehouseRequest, 'status'>[]): { n: number; words: string } {
    const waiting = mine.filter((r) => r.status === 'pending').length;
    if (waiting > 0) return { n: waiting, words: 'waiting on a decision' };
    const ready = mine.filter((r) => r.status === 'approved').length;
    if (ready > 0) return { n: ready, words: 'approved, awaiting collection' };
    return { n: 0, words: 'open asks' };
}

// ── Hauling and crew ───────────────────────────────────────────────────────────────────────────────────

/** One figure of the decision card. A cell the viewer is not to see is null, never one of these. */
export type HaulCell = { state: 'loading' } | { state: 'unavailable' } | { state: 'ok'; words: string; tone: 'ink' | 'risk' | 'mute' };

/**
 * NEEDS HAULING and ORG CAN CREW, each obeying the server's answer (`warehouse:get_haul`): a key absent draws nothing, `unavailable`
 * says Unavailable, and neither ever says 0 for "could not tell". With Fleet off the load stands alone: its SCU, no class, no crew.
 * Until there is an answer, or when the read itself failed, the client's own switch and permission stand in for it, so the crew cell
 * never appears for a module that is off or a reader it is not for.
 */
export function haulCells(state: ReadState<WithdrawalHaul>, requestId: string, viewer: { fleetOn: boolean; mayCrew: boolean }): { hauling: HaulCell; crew: HaulCell | null } {
    if (state.status !== 'ok') {
        const cell: HaulCell = { state: state.status === 'loading' ? 'loading' : 'unavailable' };
        return { hauling: cell, crew: viewer.fleetOn && viewer.mayCrew ? cell : null };
    }
    const { rows, haulClass, crew } = state.data;
    const row = rows.find((r) => r.requestId === requestId);
    const name = haulClass?.state === 'ok' ? haulClass.data?.name ?? null : null;
    let hauling: HaulCell;
    if (!row || haulClass?.state === 'unavailable') hauling = { state: 'unavailable' };
    else if (row.scu === null) hauling = { state: 'ok', words: 'Weight unknown', tone: 'mute' };
    else if (name !== null && row.runs !== null) hauling = { state: 'ok', words: `${row.runs.toLocaleString('en-GB')} ${name} ${row.runs === 1 ? 'run' : 'runs'}`, tone: 'ink' };
    else if (haulClass?.state === 'ok' && haulClass.data === null) hauling = { state: 'ok', words: `${row.scu.toLocaleString('en-GB')} SCU · no cargo hull`, tone: 'ink' };
    else hauling = { state: 'ok', words: `${row.scu.toLocaleString('en-GB')} SCU`, tone: 'ink' };
    if (!crew) return { hauling, crew: null };
    if (crew.state === 'unavailable') return { hauling, crew: { state: 'unavailable' } };
    const { flyable } = crew.data;
    return { hauling, crew: { state: 'ok', words: `${flyable.toLocaleString('en-GB')}${name !== null ? ` ${name}` : ''} flyable`, tone: flyable === 0 ? 'risk' : 'ink' } };
}

/**
 * The decision RPCs answer `{ applied: false }` when the ask had already moved (another manager decided it first, or
 * its owner cancelled): nothing changed, and the page must not say it did.
 */
export const notApplied = (res: unknown): boolean =>
    typeof res === 'object' && res !== null && (res as { applied?: unknown }).applied === false;
