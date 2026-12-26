import { useCallback, useEffect, useMemo } from 'react';
import apiService from '../../../services/apiService';
import { holdIntelRead } from '../../../lib/capture/heldClassified';
import { useAuth } from '../../../contexts/AuthContext';
import { useMembers } from '../../../contexts/MembersContext';
import { intelReaderOf, type IntelReader } from '../../../lib/intelReader';
import { BULLETIN_UPDATE_EVENT, INTEL_UPDATE_EVENT } from '../../../lib/intelRealtime';
import type { LevelDef, MarkerDef } from './flowsModel';

/**
 * How the Intelligence pages talk to the server. A failed read throws; a refused write carries the server's words, which
 * the page shows as they are.
 */

/** One Intelligence subset, as the server answered it (query is `subset&param=value`). */
export async function readIntel<T = Record<string, unknown>>(query: string): Promise<T> {
    const data = await apiService.getStateSubset(query);
    if (!data || typeof data !== 'object') throw new Error(`${query.split('&')[0]} unreadable`);
    // The handles and titles it answered join the report picture's classified net.
    holdIntelRead(query, data);
    return data as T;
}

/**
 * One write: its handler's result, never the dispatcher's whole answer (`{ success: true, data }`, api/services.ts; nothing
 * when the handler returned nothing). The server's own words come back on the error.
 */
export async function intelAct<T = unknown>(action: string, payload: Record<string, unknown>): Promise<T> {
    const answer: unknown = await apiService.rpc(action, payload);
    return (answer as { data?: unknown } | null | undefined)?.data as T;
}

/** The status a failed read or write carried (a 400 "your filter", a 404 "gone", a 409 "look again"). */
export function statusOf(err: unknown): number | null {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === 'number' ? s : null;
}

/** The server's words for a refused write, or ours when it said none we can show. */
export function wordsOf(err: unknown, fallback: string): string {
    const m = err instanceof Error ? err.message : '';
    return m && !/^Failed to fetch|^RPC action/.test(m) ? m : fallback;
}

/** Re-read on the module's realtime signals (intel_update, bulletin_update), id-only relays of what changed. */
export function useIntelRefresh(refresh: () => void, which: 'intel' | 'bulletin' | 'both' = 'both'): void {
    useEffect(() => {
        const on = () => refresh();
        if (which !== 'bulletin') window.addEventListener(INTEL_UPDATE_EVENT, on);
        if (which !== 'intel') window.addEventListener(BULLETIN_UPDATE_EVENT, on);
        return () => {
            window.removeEventListener(INTEL_UPDATE_EVENT, on);
            window.removeEventListener(BULLETIN_UPDATE_EVENT, on);
        };
    }, [refresh, which]);
}

/** The reader this member is (lib/intelReader.ts, the server's own rule) and the org's ladder and caveats, named. */
export function useIntelReader(): { reader: IntelReader; ladder: LevelDef[]; markers: MarkerDef[]; can: (p: string) => boolean; ownHandle: string | null } {
    const { currentUser, hasPermission } = useAuth();
    const { securityClearances, limitingMarkers } = useMembers();
    const reader = useMemo(() => intelReaderOf(currentUser), [currentUser]);
    const ladder = useMemo<LevelDef[]>(() => (securityClearances ?? []).map((c) => ({ level: c.level, name: c.name })), [securityClearances]);
    const markers = useMemo<MarkerDef[]>(() => (limitingMarkers ?? []).map((m) => ({ id: m.id, name: m.name, code: m.code ?? '', blocksShare: m.syncRestricted === true })), [limitingMarkers]);
    const can = useCallback((p: string) => hasPermission(p), [hasPermission]);
    return { reader, ladder, markers, can, ownHandle: currentUser?.rsiHandle || null };
}
