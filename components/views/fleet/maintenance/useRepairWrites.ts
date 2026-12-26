import { useCallback, useRef, useState } from 'react';
import type { FleetRepairJobRow } from '../../../../types';
import { useFleetAct } from '../useFleetAct';
import type { RepairRun, RepairWrite } from './RepairDialogs';

/** The version a write answered with, when it carries one. */
const versionIn = (res: unknown): number | null => {
    const v = res && typeof res === 'object' ? (res as { version?: unknown }).version : undefined;
    return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
};

/**
 * A page's repair writes (Maintenance › Repairs; the ship's page, for the job's holder), each re-reading the page
 * (`reload`) whether it landed or was refused. `inPlace`: the server's words come back as `refusal`, for the page to say
 * on the card or in the open dialog, until the member's next act or `clearRefusal` (never cleared by a write already
 * queued behind the refused one); else a refusal is a toast.
 */
export function useRepairWrites(reload: () => void, inPlace = false) {
    const [refusal, setRefusal] = useState<string | null>(null);
    const { act, busy } = useFleetAct(inPlace ? setRefusal : undefined);
    // The last version each repair's writes from this page answered with, and each repair's writes in the order made.
    const versionsRef = useRef(new Map<string, number>());
    const queuesRef = useRef(new Map<string, Promise<unknown>>());
    const send: RepairRun = async <T,>(key: string, action: string, payload: Record<string, unknown>, done?: string | ((res: T) => string | null)) => {
        const res = await act<T>(key, action, payload, done);
        const id = payload.repairId;
        const v = versionIn(res);
        if (typeof id === 'string' && v !== null) versionsRef.current.set(id, Math.max(v, versionsRef.current.get(id) ?? v));
        reload();
        return res;
    };
    const run: RepairRun = (key, action, payload, done) => {
        setRefusal(null);
        return send(key, action, payload, done);
    };
    const write: RepairWrite = <T,>(row: FleetRepairJobRow, key: string, action: string, payload: (version: number) => Record<string, unknown>, done?: string | ((res: T) => string | null)) => {
        setRefusal(null);
        const go = () => send<T>(key, action, payload(Math.max(row.version, versionsRef.current.get(row.id) ?? row.version)), done);
        const next = (queuesRef.current.get(row.id) ?? Promise.resolve()).then(go, go);
        queuesRef.current.set(row.id, next);
        return next;
    };
    const clearRefusal = useCallback(() => setRefusal(null), []);
    return { busy, run, write, refusal, clearRefusal };
}
