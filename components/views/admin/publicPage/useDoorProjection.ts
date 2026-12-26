import { useEffect, useState } from 'react';
import apiService from '../../../../services/apiService';
import { normalizeDoorPayload, type DoorPayload } from '../../../public/doorCopy';

/** The projection as read: still out, drawn, nothing to draw, or failed. */
export interface DoorProjection {
    payload: DoorPayload | null;
    status: 'loading' | 'ready' | 'none' | 'failed';
}

/**
 * The ONE read of the visitor projection: the public page editor holds it while the page is open, whether the preview is
 * drawn beside the controls or waits behind Preview, so opening the preview never reads it again. Re-read when `version`
 * moves (every saved config that lands).
 */
export function useDoorProjection(version: number): DoorProjection {
    const [payload, setPayload] = useState<DoorPayload | null>(null);
    const [status, setStatus] = useState<DoorProjection['status']>('loading');

    useEffect(() => {
        let cancelled = false;
        // IIFE so the setStates land after the fetch, never synchronously in the effect body.
        void (async () => {
            try {
                const raw: unknown = await apiService.getPublicPreview();
                if (cancelled) return;
                if (raw === null || typeof raw !== 'object') {
                    setPayload(null);
                    setStatus('none');
                    return;
                }
                // The server's projection, read the way the door reads it — nothing added here.
                const next = normalizeDoorPayload(raw);
                setPayload(next);
                setStatus(next ? 'ready' : 'none');
            } catch {
                if (cancelled) return;
                setPayload(null);
                setStatus('failed');
            }
        })();
        return () => { cancelled = true; };
    }, [version]);

    return { payload, status };
}
