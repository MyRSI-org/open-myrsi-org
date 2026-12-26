import { useCallback, useEffect, useState } from 'react';
import type { AskTarget } from '../../../lib/accessAsks';
import { holderNamesOf, readHolders, readMyAsks } from './accessAskClient';
import type { AsksRead, HoldersRead } from './heldRowModel';

/** A notice naming the viewer (relayed only when it targets them, contexts/DataCoreContext.tsx): their ask moved. */
const MY_NOTICES = 'app:realtime:notification-update';

/**
 * The two reads a held row draws from, sent once when it opens (one `permission_holders` for every name on screen, one
 * `my_access_asks`) and again on a notice naming the viewer or an act of theirs (`reread`). While a read is out the last
 * answer stays on screen. `enabled` false sends nothing at all (a Client: no read, no name, no button).
 */
export function useHeldAccess(targets: readonly AskTarget[], enabled: boolean): { holders: HoldersRead; asks: AsksRead; reread: () => void } {
    const namesKey = holderNamesOf(targets.flatMap((t) => t.names)).join(',');
    const [holders, setHolders] = useState<HoldersRead>({ status: 'loading' });
    const [asks, setAsks] = useState<AsksRead>({ status: 'loading' });
    const [tick, setTick] = useState(0);
    const reread = useCallback(() => setTick((t) => t + 1), []);

    useEffect(() => {
        if (!enabled || namesKey === '') return undefined;
        window.addEventListener(MY_NOTICES, reread);
        return () => window.removeEventListener(MY_NOTICES, reread);
    }, [enabled, namesKey, reread]);

    useEffect(() => {
        if (!enabled || namesKey === '') return undefined;
        let gone = false;
        const names = namesKey.split(',');
        void readHolders(names).then(
            (answer) => { if (!gone) setHolders({ status: 'ok', answer }); },
            () => { if (!gone) setHolders({ status: 'failed' }); },
        );
        void readMyAsks().then(
            (rows) => { if (!gone) setAsks({ status: 'ok', asks: rows }); },
            () => { if (!gone) setAsks({ status: 'failed' }); },
        );
        return () => { gone = true; };
    }, [enabled, namesKey, tick]);

    return { holders, asks, reread };
}
