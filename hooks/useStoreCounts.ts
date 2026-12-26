import { useEffect, useSyncExternalStore } from 'react';
import type { LogisticsStore } from '../lib/navManifest';

/**
 * What waits on the viewer in each Logistics store, as the module header's section row, its phone sheet and the
 * sidebar's Logistics row draw it. Counts come only from reads a Logistics page already made (the Overview's doors, a
 * store's own page tabs): a page PUBLISHES what it read and every count reader follows. Nothing here reads the server.
 *
 * Honest: a store whose read failed is taken out (no count, never a 0 for "could not tell"); a count lives ten
 * minutes after the read that made it and then goes, so a figure the app no longer knows is never drawn; and the
 * counts belong to the viewer who read them (another sign-in in the same tab starts empty).
 */
export interface StoreCount {
    /** How many. 0 draws nothing. */
    n: number;
    /** Work waiting on the viewer: drawn amber. */
    urgent: boolean;
    /** What it counts, drawn after the figure ("1 overdue"); "waiting" (to a screen reader) when left out. */
    word?: string;
    /** 'risk': something overdue, drawn red. */
    tone?: 'risk';
    /** Counted from a list cut at its size: a floor, drawn "3+". */
    floor?: boolean;
}

export type StoreCounts = Readonly<Partial<Record<LogisticsStore, StoreCount>>>;

/** How long a count stays drawn after the read that made it. */
export const STORE_COUNT_FRESH_MS = 10 * 60_000;

interface Entry extends StoreCount { at: number }

let owner = '';
let entries: Partial<Record<LogisticsStore, Entry>> = {};
let snapshot: StoreCounts = {};
const listeners = new Set<() => void>();
const timers = new Map<LogisticsStore, ReturnType<typeof setTimeout>>();

/** The count's own fields, the optional ones only when set (so a count reads the same however it was made). */
function countOf(c: StoreCount): StoreCount {
    return { n: c.n, urgent: c.urgent, ...(c.word ? { word: c.word } : {}), ...(c.tone ? { tone: c.tone } : {}), ...(c.floor ? { floor: true } : {}) };
}

const sameCount = (a: StoreCount, b: StoreCount): boolean =>
    a.n === b.n && a.urgent === b.urgent && a.word === b.word && a.tone === b.tone && !!a.floor === !!b.floor;

function commit(): void {
    const next: Partial<Record<LogisticsStore, StoreCount>> = {};
    for (const [k, e] of Object.entries(entries) as Array<[LogisticsStore, Entry]>) next[k] = countOf(e);
    snapshot = next;
    for (const l of listeners) l();
}

function own(viewer: string): void {
    if (viewer === owner) return;
    owner = viewer;
    entries = {};
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
}

/**
 * A page's read of one store landed (`count`), or failed (`null`: the store's count is taken out). A count equal to the
 * one held only renews its ten minutes.
 */
export function publishStoreCount(viewer: string, store: LogisticsStore, count: StoreCount | null): void {
    if (!viewer) return;
    const was = owner;
    own(viewer);
    const prev = entries[store];
    const t = timers.get(store);
    if (t) clearTimeout(t);
    timers.delete(store);
    if (count === null) {
        if (prev || was !== viewer) { delete entries[store]; commit(); }
        return;
    }
    const at = Date.now();
    entries[store] = { ...countOf(count), at };
    timers.set(store, setTimeout(() => {
        if (entries[store]?.at !== at) return;
        delete entries[store];
        timers.delete(store);
        commit();
    }, STORE_COUNT_FRESH_MS));
    if (!prev || !sameCount(prev, count) || was !== viewer) commit();
}

/** The counts this viewer's pages have read (only theirs; a stale one is already gone). */
export function readStoreCounts(viewer: string): StoreCounts {
    return viewer && viewer === owner ? snapshot : EMPTY;
}

const EMPTY: StoreCounts = Object.freeze({});
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** Follow the counts (the section row, its sheet, the sidebar). */
export function useStoreCounts(viewer: string): StoreCounts {
    return useSyncExternalStore(subscribe, () => readStoreCounts(viewer), () => EMPTY);
}

/**
 * Publish one store's count from a page's read: `undefined` while the read is still out (nothing changes), `null` when
 * it failed, else the count. Skipped entirely when `enabled` is false (the page does not count this store).
 */
export function usePublishStoreCount(viewer: string, store: LogisticsStore, count: StoreCount | null | undefined, enabled = true): void {
    const n = count?.n;
    const urgent = count?.urgent;
    const word = count?.word;
    const tone = count?.tone;
    const floor = count?.floor;
    const known = count === undefined ? 'loading' : count === null ? 'failed' : 'ok';
    useEffect(() => {
        if (!enabled || known === 'loading') return;
        publishStoreCount(viewer, store, known === 'failed' ? null : { n: n ?? 0, urgent: urgent ?? false, word, tone, floor });
    }, [viewer, store, enabled, known, n, urgent, word, tone, floor]);
}

/** Whose counts: the signed-in member (one org per page load, so the member's id is enough). */
export const viewerKey = (id: number | null | undefined): string => (id == null ? '' : String(id));

/** The sidebar's Logistics count, and what each store adds to it. */
export interface LogisticsTotal {
    n: number;
    /** A store that counts had no count read, or a part is a floor: drawn "3+". */
    floor: boolean;
    /** Every part is overdue kit: the total is drawn red and read "overdue". */
    overdueOnly: boolean;
    /** Each store that counts, in order: its count, or null when it was not read. */
    parts: ReadonlyArray<{ store: LogisticsStore; count: StoreCount | null }>;
}

/**
 * The sidebar's Logistics count: what waits on the viewer across the stores that count for them
 * (lib/navManifest.ts logisticsCountingStores), summed. Null when nothing is known to wait; a floor ("3+") while a
 * store that counts has no count read, so a sum is never claimed whole when it is not.
 */
export function logisticsTotal(counts: StoreCounts, counting: readonly LogisticsStore[]): LogisticsTotal | null {
    let n = 0;
    let floor = false;
    const parts = counting.map((store) => ({ store, count: counts[store] ?? null }));
    for (const { count } of parts) {
        if (count) { n += count.n; if (count.floor && count.n > 0) floor = true; } else floor = true;
    }
    const lit = parts.filter((p) => p.count && p.count.n > 0);
    return n > 0 ? { n, floor, overdueOnly: lit.every((p) => p.count?.tone === 'risk'), parts } : null;
}

const STORE_NAME: Readonly<Record<LogisticsStore, string>> = { quartermaster: 'Quartermaster', warehouse: 'Warehouse', blueprints: 'Blueprints' };

/** The total in words, store by store, as the sidebar's row says it on hover and to a screen reader. */
export function logisticsTotalWords(t: LogisticsTotal): string {
    return t.parts.map(({ store, count }) => {
        if (!count) return `${STORE_NAME[store]} not counted yet`;
        const n = `${count.n.toLocaleString('en-GB')}${count.floor ? '+' : ''}`;
        return `${STORE_NAME[store]} ${count.n > 0 ? `${n} ${count.word ?? 'waiting'}` : 'nothing waiting'}`;
    }).join(', ');
}

/** Tests only: forget every count. */
export function resetStoreCounts(): void {
    owner = '';
    entries = {};
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    snapshot = {};
    for (const l of listeners) l();
}
