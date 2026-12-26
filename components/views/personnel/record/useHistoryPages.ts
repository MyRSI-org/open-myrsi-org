import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import { pickHistoryPage, recordCursorProblem, sameCursor } from '../../../../lib/recordHistory';
import type {
    PersonnelRecord, RecordCursor, RecordHistoryPage, RecordHistorySection, RecordOperationRow, RecordRequestRow,
} from '../../../../types';

/**
 * The record's history pages back to its end.
 *
 * `personnel_record` carries the first window of the member's operations and requests and, beside
 * each, where the next page starts (`operationsNext` / `requestsNext`). This hook appends older pages
 * from `personnel_history_page`, which answers under the record's own gates.
 *
 * Where a list stands is three-state, as the server says it:
 *   - the key ABSENT: not known complete (no paging; the capped Provenance line stays);
 *   - `null`: complete;
 *   - a cursor: more on the server.
 * A page is landed through `pickHistoryPage`. A malformed answer, `{ state: 'unavailable' }`, a 404, a
 * `next` that repeats the cursor asked, or an empty page that still claims more is a FAILURE, never
 * the end of the list, and Try again asks for the same cursor.
 *
 * A new record object (a realtime re-read, another member) starts over at its own first window, so
 * the band's count and the list are always one read. In-flight pages are aborted and a late answer
 * for an old record is dropped.
 */

export type HistoryPageStatus = 'idle' | 'loading' | 'failed';

export interface HistoryMore {
    next: RecordCursor | null;
    status: HistoryPageStatus;
}

/** Per paged list the viewer reads rows of: absent when the server sent no cursor key for it. */
export type HistoryMoreMap = Partial<Record<RecordHistorySection, HistoryMore>>;

export interface HistoryPaging {
    /** The record with every loaded page appended (the band and cards keep the original). */
    record: PersonnelRecord | null;
    more: HistoryMoreMap;
    /** Asks for the next page of each list named. A no-op for a list that is loading or has no next page. */
    loadMore: (sections: readonly RecordHistorySection[]) => void;
}

interface Pages {
    /** The record these pages extend. */
    base: PersonnelRecord | null;
    operations: RecordOperationRow[];
    requests: RecordRequestRow[];
    more: HistoryMoreMap;
}

type Landed =
    | { section: 'operations'; page: RecordHistoryPage<RecordOperationRow> }
    | { section: 'requests'; page: RecordHistoryPage<RecordRequestRow> };

interface InFlight {
    base: PersonnelRecord;
    controller: AbortController;
}

/**
 * A cursor key as the record carried it: null (complete), a cursor, or undefined (absent, or not a
 * place to continue from, which is "not known complete" too). A cursor that could never be sent
 * back, or one beside an empty first window, cannot page.
 */
function seedNext(section: RecordHistorySection, v: RecordCursor | null | undefined, rows: number): RecordCursor | null | undefined {
    if (v === null) return null;
    if (v === undefined || typeof v !== 'object' || rows === 0) return undefined;
    return recordCursorProblem(section, v.before, v.beforeId) === null ? { before: v.before, beforeId: v.beforeId } : undefined;
}

function seed(record: PersonnelRecord | null): Pages {
    const more: HistoryMoreMap = {};
    if (record) {
        // Only lists whose ROWS this viewer reads page: a peer's request count never asks for rows.
        if (record.operations?.state === 'ok') {
            const next = seedNext('operations', record.operationsNext, record.operations.data.length);
            if (next !== undefined) more.operations = { next, status: 'idle' };
        }
        if (record.requests.state === 'ok' && record.requests.data !== null) {
            const next = seedNext('requests', record.requestsNext, record.requests.data.length);
            if (next !== undefined) more.requests = { next, status: 'idle' };
        }
    }
    return { base: record, operations: [], requests: [], more };
}

/** One page, landed through the shape check; null for anything that is not a page. */
async function fetchPage(userId: number, section: RecordHistorySection, cursor: RecordCursor, signal: AbortSignal): Promise<Landed | null> {
    const body: unknown = await apiService.getPersonnelHistoryPage(userId, section, cursor, signal);
    if (section === 'operations') {
        const page = pickHistoryPage(body, 'operations');
        return page ? { section, page } : null;
    }
    const page = pickHistoryPage(body, 'requests');
    return page ? { section, page } : null;
}

/** The rows of `page` not already held (by id), in page order. */
function fresh<T extends { id: string }>(held: readonly T[], appended: readonly T[], page: readonly T[]): T[] {
    const ids = new Set<string>();
    for (const r of held) ids.add(r.id);
    for (const r of appended) ids.add(r.id);
    const out: T[] = [];
    for (const r of page) {
        if (ids.has(r.id)) continue;
        ids.add(r.id);
        out.push(r);
    }
    return out;
}

/** The page cannot move the list on: nothing came back, or it points where it started. */
function stalls(page: { rows: readonly unknown[]; next: RecordCursor | null }, asked: RecordCursor): boolean {
    return sameCursor(page.next, asked) || (page.rows.length === 0 && page.next !== null);
}

export function useHistoryPages(userId: number, record: PersonnelRecord | null): HistoryPaging {
    const [state, setState] = useState<Pages>(() => seed(record));
    // A new record starts over at its own first window (previous-value sync, the usePersonnelRecord idiom).
    const current = state.base === record ? state : seed(record);
    if (state.base !== record) setState(current);

    // One page in flight per list, per record: a second click while one is out asks for nothing.
    const inflight = useRef(new Map<RecordHistorySection, InFlight>());
    // A record that is replaced or closes stops waiting on its pages.
    useEffect(() => {
        const mine = record;
        const map = inflight.current;
        return () => {
            for (const f of map.values()) if (f.base === mine) f.controller.abort();
        };
    }, [record]);

    const loadMore = useCallback((sections: readonly RecordHistorySection[]) => {
        const base = current.base;
        if (!base) return;
        for (const section of sections) {
            const cursor = current.more[section]?.next;
            if (!cursor || inflight.current.get(section)?.base === base) continue;
            const controller = new AbortController();
            inflight.current.set(section, { base, controller });
            const withEntry = (s: Pages, entry: HistoryMore): HistoryMoreMap => ({ ...s.more, [section]: entry });
            setState((s) => (s.base !== base ? s : { ...s, more: withEntry(s, { next: cursor, status: 'loading' }) }));

            const land = (landed: Landed | null) => {
                if (inflight.current.get(section)?.controller === controller) inflight.current.delete(section);
                setState((s) => {
                    // The record was read again (or closed) meanwhile: this answer belongs to the old one.
                    if (s.base !== base) return s;
                    if (!landed || stalls(landed.page, cursor)) return { ...s, more: withEntry(s, { next: cursor, status: 'failed' }) };
                    const more = withEntry(s, { next: landed.page.next, status: 'idle' });
                    if (landed.section === 'operations') {
                        const held = base.operations?.state === 'ok' ? base.operations.data : [];
                        return { ...s, more, operations: [...s.operations, ...fresh(held, s.operations, landed.page.rows)] };
                    }
                    const held = base.requests.state === 'ok' && base.requests.data ? base.requests.data : [];
                    return { ...s, more, requests: [...s.requests, ...fresh(held, s.requests, landed.page.rows)] };
                });
            };
            fetchPage(userId, section, cursor, controller.signal).then(land, () => land(null));
        }
    }, [current, userId]);

    const merged = useMemo<PersonnelRecord | null>(() => {
        const base = current.base;
        if (!base) return null;
        const out: PersonnelRecord = { ...base };
        if (base.operations?.state === 'ok' && current.operations.length > 0) {
            out.operations = { state: 'ok', data: [...base.operations.data, ...current.operations] };
        }
        if (base.requests.state === 'ok' && base.requests.data && current.requests.length > 0) {
            out.requests = { state: 'ok', data: [...base.requests.data, ...current.requests] };
        }
        if (current.more.operations) out.operationsNext = current.more.operations.next;
        if (current.more.requests) out.requestsNext = current.more.requests.next;
        return out;
    }, [current]);

    return { record: merged, more: current.more, loadMore };
}
