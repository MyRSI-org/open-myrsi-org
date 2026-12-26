import { useCallback, useEffect, useState } from 'react';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import type { IntelIndexFigures, IntelIndexRow } from '../../../../lib/intelReads';
import type { FiguresRead } from '../hub/HubPanels';
import { readIntel, useIntelRefresh } from '../intelClient';

/** The Index's smallest page: the figures ride every page of it. */
const FIGURES_QUERY = 'intel_index&word=hostile,caution,watch&limit=25';
const WAITING: FiguresRead = Object.freeze({ status: 'loading', figures: null });

/**
 * The Index's own figures, read once for the shell: the header's two facts (the records this reader clears, the HOSTILE
 * subjects) and the hub's This week. Read when Intelligence opens and again as it changes or the stream comes back, never at
 * sign-in. A read again keeps the figures shown until it answers; a read that failed, or that could not count the records,
 * holds none (no figure is claimed that a read does not vouch for).
 */
export function useIndexFigures(on: boolean): FiguresRead {
    const [read, setRead] = useState<FiguresRead>(WAITING);
    const [nonce, setNonce] = useState(0);
    const again = useCallback(() => setNonce((n) => n + 1), []);
    useIntelRefresh(again, 'intel');
    useEffect(() => {
        window.addEventListener(REALTIME_RECONNECTED_EVENT, again);
        return () => window.removeEventListener(REALTIME_RECONNECTED_EVENT, again);
    }, [again]);
    useEffect(() => {
        if (!on) return undefined;
        let live = true;
        readIntel<{ intelIndex?: IntelIndexRow[]; intelIndexFigures?: IntelIndexFigures | null }>(FIGURES_QUERY).then((d) => {
            if (!live) return;
            const f = Array.isArray(d.intelIndex) && d.intelIndexFigures && typeof d.intelIndexFigures.records === 'number' ? d.intelIndexFigures : null;
            setRead(f ? { status: 'ready', figures: f } : { status: 'error', figures: null });
        }).catch(() => { if (live) setRead({ status: 'error', figures: null }); });
        return () => { live = false; };
    }, [on, nonce]);
    return on ? read : WAITING;
}
