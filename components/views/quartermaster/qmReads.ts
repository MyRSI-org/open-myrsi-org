import apiService from '../../../services/apiService';
import type { QmInventoryItem, QmIssuance, QmQueue, QmShelf, QmUnitAskQueue, QRecord, QRecordCursor } from '../../../types';
import { subsetWith } from '../broadcasts/eamReads';
import { isObj } from '../logistics/logisticsModel';
import { LogisticsReadError } from '../logistics/logisticsReads';

/**
 * Quartermaster's reads. Every one is gated on the SERVER (api/query.ts: its permission, the module switch and the
 * Client denial; the dispatcher for the RPCs). A read that fails, or answers with something that is not what was asked
 * for, THROWS: the page says it could not load and never draws an empty shelf or a zero.
 */

type Rpc = (action: string, payload?: unknown) => Promise<unknown>;
const arr = (v: unknown): v is unknown[] => Array.isArray(v);

/** The most kit lines one armoury read holds (lib/db/quartermaster.ts listInventory's ceiling). */
export const ARMOURY_CAP = 1000;

/** The lines at a place (or at every place), newest first, up to the cap; `cut` says the list may be longer. */
export async function fetchInventory(rpc: Rpc, placeId: number | null): Promise<{ rows: QmInventoryItem[]; cut: boolean }> {
    const raw = await rpc('qm:list_inventory', { locationId: placeId, includeArchived: false, limit: ARMOURY_CAP, offset: 0 });
    if (!arr(raw)) throw new LogisticsReadError('the armoury');
    return { rows: raw as QmInventoryItem[], cut: raw.length >= ARMOURY_CAP };
}

/** The levels kept at a place, with what is held there (`qm_shelf`, qm:view). */
export async function fetchShelf(placeId: number): Promise<QmShelf> {
    const raw = await apiService.getStateSubset(subsetWith('qm_shelf', { place: String(placeId) }));
    if (!isObj(raw) || !arr(raw.lines) || !isObj(raw.meta)) throw new LogisticsReadError('the levels');
    return raw as unknown as QmShelf;
}

/** A member's Q-Record (`qm_record`: self, or qm:manage for anyone's); a page of older history with a cursor. */
export async function fetchRecord(memberId: number, cursor: QRecordCursor | null = null): Promise<QRecord> {
    const raw = await apiService.getStateSubset(subsetWith('qm_record', {
        member: String(memberId),
        before: cursor?.before ?? null,
        beforeId: cursor ? String(cursor.beforeId) : null,
    }));
    if (!isObj(raw) || !isObj(raw.subject) || !isObj(raw.counts) || !isObj(raw.holding) || !isObj(raw.history)) throw new LogisticsReadError('the Q-Record');
    return raw as unknown as QRecord;
}

/** How many issues one status list reads at most (`qm:list_issuances`, qm:manage; its server ceiling). */
export const ISSUE_LIST_CAP = 500;

/**
 * Issuances by status (`qm:list_issuances`, qm:manage), newest first. `closed` reads the four an issue ends in, so open
 * kit never fills History's window. `cut` says the list stopped at its cap, so a count from it is a floor.
 */
export async function fetchIssuances(rpc: Rpc, status: 'active' | 'closed'): Promise<{ rows: QmIssuance[]; cut: boolean }> {
    const raw = await rpc('qm:list_issuances', { status, limit: ISSUE_LIST_CAP });
    if (!arr(raw)) throw new LogisticsReadError('the issues');
    return { rows: raw as QmIssuance[], cut: raw.length >= ISSUE_LIST_CAP };
}

const isHistoryCursor = (v: unknown): v is QRecordCursor =>
    isObj(v) && typeof v.before === 'string' && typeof v.beforeId === 'number' && Number.isSafeInteger(v.beforeId);

/**
 * A page of Kit History (`qm:list_issuances` paged, qm:manage); the closed issues, newest first, `size` a page (the server
 * clamps it), after `cursor`, kept to a member or item `term` when one is typed. `next` null is the end.
 */
export async function fetchKitHistoryPage(rpc: Rpc, cursor: QRecordCursor | null, term: string, size: number): Promise<{ rows: QmIssuance[]; next: QRecordCursor | null }> {
    const raw = await rpc('qm:list_issuances', { paged: true, limit: size, ...(term ? { term } : {}), ...(cursor ? { cursor } : {}) });
    if (!isObj(raw) || !arr(raw.rows) || !(raw.next === null || isHistoryCursor(raw.next))) throw new LogisticsReadError('the history');
    return { rows: raw.rows as QmIssuance[], next: raw.next };
}

/** The open unit asks (`qm_unit_asks`, qm:manage), oldest first, their own read beside the queue's. */
export async function fetchUnitAsks(): Promise<QmUnitAskQueue> {
    const raw = await apiService.getStateSubset('qm_unit_asks');
    if (!isObj(raw) || !arr(raw.rows) || !isObj(raw.meta)) throw new LogisticsReadError('the unit requests');
    return raw as unknown as QmUnitAskQueue;
}

/** The queue from `from` on (`qm_queue&from=`, qm:manage): the page after the ones Needs you has, oldest first. */
export async function fetchQueuePage(from: number): Promise<QmQueue> {
    const raw = await apiService.getStateSubset(subsetWith('qm_queue', { from: String(Math.max(0, Math.floor(from))) }));
    if (!isObj(raw) || !arr(raw.rows) || typeof raw.total !== 'number') throw new LogisticsReadError('the kit requests');
    return raw as unknown as QmQueue;
}
