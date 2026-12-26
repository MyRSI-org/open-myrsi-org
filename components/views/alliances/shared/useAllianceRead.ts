import { useCallback, useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';
import { ALLIANCE_UPDATE_KINDS, type AllianceUpdateKind } from '../../../../lib/alliances';

/**
 * One strict Alliances read for a screen (lib/db/alliances/reads/, the subsets in api/query.ts): `loading`, then `ready`
 * with what `land` made of the answer, `gone` for the ONE 404 (a stranger, another pair's record, a partner above the
 * reader's clearance, a record that never existed: the same bytes), or `unavailable` for a read that failed or an answer
 * `land` refused. Never an empty board or a 0 for "could not tell". The last answer stays on screen while a re-read runs; a
 * re-read that fails is Unavailable, never the stale answer passed off as current.
 *
 * It reads again on `reload()` and on the Alliances relay (`alliance_update` / `diplomacy_update`, id-only, relayed by
 * DataCoreContext as ALLIANCES_UPDATE_EVENT with the signal's `kind` when it names one): `hears` says which kinds move
 * this read (a signal with no kind always does).
 */
export const ALLIANCES_UPDATE_EVENT = 'app:realtime:alliances-update';

export type AllianceReadStatus = 'loading' | 'ready' | 'gone' | 'unavailable';

export interface AllianceRead<T> {
    status: AllianceReadStatus;
    data: T | null;
    /** When the answer on screen landed: the screen's clock (a render never reads the time itself). */
    at: Date | null;
    reload: () => void;
}

const kindOf = (detail: unknown): AllianceUpdateKind | null => {
    const k = (detail as { kind?: unknown } | null)?.kind;
    return typeof k === 'string' && (ALLIANCE_UPDATE_KINDS as readonly string[]).includes(k) ? (k as AllianceUpdateKind) : null;
};

const statusOf = (err: unknown): number | null => {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
};

interface Settled<T> { subset: string; status: 'ready' | 'gone' | 'unavailable'; data: T | null; at: Date }

export function useAllianceRead<T>(
    subset: string | null,
    land: (raw: unknown) => T | null,
    hears: (kind: AllianceUpdateKind) => boolean = () => true,
    /** A refusal in words (403: a term not in force, or not this viewer's) is `gone` too: the read holds nothing to show. */
    refusalIsGone = false,
): AllianceRead<T> {
    const [nonce, setNonce] = useState(0);
    const [settled, setSettled] = useState<Settled<T> | null>(null);
    useEffect(() => {
        if (subset === null) return undefined;
        let live = true;
        apiService.getStateSubset(subset).then(
            (raw: unknown) => {
                if (!live) return;
                const data = land(raw);
                setSettled({ subset, status: data === null ? 'unavailable' : 'ready', data, at: new Date() });
            },
            (err: unknown) => {
                const s = statusOf(err);
                if (live) setSettled({ subset, status: s === 404 || (refusalIsGone && s === 403) ? 'gone' : 'unavailable', data: null, at: new Date() });
            },
        );
        return () => { live = false; };
    }, [subset, nonce, land, refusalIsGone]);
    const reload = useCallback(() => setNonce((n) => n + 1), []);
    useEffect(() => {
        if (subset === null) return undefined;
        const on = (e: Event) => {
            const kind = kindOf((e as CustomEvent).detail);
            if (kind === null || hears(kind)) setNonce((n) => n + 1);
        };
        window.addEventListener(ALLIANCES_UPDATE_EVENT, on);
        return () => window.removeEventListener(ALLIANCES_UPDATE_EVENT, on);
    }, [subset, hears]);
    if (subset === null || settled === null || settled.subset !== subset) return { status: 'loading', data: null, at: null, reload };
    return { status: settled.status, data: settled.data, at: settled.at, reload };
}
