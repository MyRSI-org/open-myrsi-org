import { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import type { GovElectionRecord } from '../../../../lib/governmentReads';
import { GOVERNMENT_UPDATE_EVENT, type GovernmentUpdateDetail } from '../../../../lib/governmentRealtime';

/**
 * One election's strict record (`gov_election?id=`, lib/db/government/reads/records.ts).
 *
 *   loading nothing has landed yet; gone the server's ONE 404 (missing, another org's, or never there):
 *   the page leaves for its list; error any other failure: the page says it could not be read, never
 *   "gone"; ok the record, kept on screen while a re-read runs (a realtime tick never flashes a
 *   skeleton).
 *
 * A RE-read that fails keeps the record on screen and says so: `stale` is true until a later read lands (the page
 * never passes off an older answer as the current one after a write it just made).
 *
 * It reads again on a Government relay that names this election (or its runoff), names nothing, or names the structure,
 * and on `reload()` after the page's own writes. A response that lands after a newer read began is dropped.
 */
export type ElectionRecordState =
    | { status: 'loading' }
    | { status: 'gone' }
    | { status: 'error' }
    | { status: 'ok'; record: GovElectionRecord };

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

/** The record, landed only when it has the shape the screens read (anything else is a failed read, never a record). */
export function landElectionRecord(raw: unknown, id: number): GovElectionRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Partial<GovElectionRecord>;
    const e = r.election;
    if (!e || typeof e !== 'object' || e.id !== id || typeof e.status !== 'string' || typeof e.title !== 'string') return null;
    if (!r.candidates || (r.candidates.state !== 'ok' && r.candidates.state !== 'unavailable')) return null;
    if (r.candidates.state === 'ok' && !Array.isArray(r.candidates.data)) return null;
    if (!r.me || typeof r.me.hasVoted !== 'boolean' || typeof r.me.sealed !== 'boolean' || typeof r.me.mayProject !== 'boolean') return null;
    if (!e.actors || typeof e.actors !== 'object') return null;
    return r as GovElectionRecord;
}

export function useElectionRecord(id: number): { state: ElectionRecordState; reloading: boolean; stale: boolean; reload: () => Promise<void> } {
    const [store, setStore] = useState<{ id: number; state: ElectionRecordState; stale: boolean }>({ id, state: { status: 'loading' }, stale: false });
    const [reloading, setReloading] = useState(false);
    const seq = useRef(0);
    const runoffRef = useRef<number | null>(null);

    // Lands a read unless a newer one began. A failed RE-read keeps the record on screen, marked stale; only a first read
    // lands an error.
    const land = useCallback((mine: number, next: ElectionRecordState) => {
        if (mine !== seq.current) return;
        setReloading(false);
        setStore((s) => (next.status === 'error' && s.id === id && s.state.status === 'ok' ? { ...s, stale: true } : { id, state: next, stale: false }));
    }, [id]);

    // A re-read the page says it is doing (a relay, a write); the first read is the page's own loading state.
    const read = useCallback(async () => {
        const mine = ++seq.current;
        setReloading(true);
        land(mine, await fetchElectionRecord(id));
    }, [id, land]);

    useEffect(() => {
        const mine = ++seq.current;
        void fetchElectionRecord(id).then((next) => land(mine, next));
    }, [id, land]);

    const runoff = store.state.status === 'ok' ? store.state.record.election.runoff?.id ?? null : null;
    useEffect(() => { runoffRef.current = runoff; }, [runoff]);

    useEffect(() => {
        const onUpdate = (ev: Event) => {
            const d = (ev as CustomEvent<GovernmentUpdateDetail>).detail ?? {};
            if (!d.kind || d.kind === 'structure' || (d.kind === 'election' && (d.id === undefined || d.id === id || d.id === runoffRef.current))) void read();
        };
        window.addEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
        return () => window.removeEventListener(GOVERNMENT_UPDATE_EVENT, onUpdate);
    }, [id, read]);

    const mine = store.id === id;
    return { state: mine ? store.state : { status: 'loading' }, reloading, stale: mine && store.stale, reload: read };
}

/** One read of the record, as the state it lands (never throws). */
async function fetchElectionRecord(id: number): Promise<ElectionRecordState> {
    try {
        const landed = landElectionRecord(await apiService.getStateSubset(`gov_election&id=${id}`), id);
        return landed ? { status: 'ok', record: landed } : { status: 'error' };
    } catch (err) {
        return statusOf(err) === 404 ? { status: 'gone' } : { status: 'error' };
    }
}
