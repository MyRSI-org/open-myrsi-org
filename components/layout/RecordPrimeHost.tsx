import { useEffect } from 'react';
import { setRecordPrimeHost } from '../../hooks/personnelRecordPrime';
import { setPagePrimeHost } from '../../hooks/pagePrime';
import { canOpenView, type ViewGateContext } from '../../lib/viewGates';

/**
 * The signed-in shell's half of hooks/personnelRecordPrime.ts and hooks/pagePrime.ts: who the viewer is and the manifest's gate,
 * so a press that opens a record, or a navigation into a module page, starts its read only for a viewer who may open that place
 * (a Client may open neither `me` nor `member-record`). Drawn before the address bar, so an address applied at boot has it.
 * Unmounted (signed out): nothing starts.
 */
export default function RecordPrimeHost({ selfId, gate }: { selfId: number; gate: ViewGateContext }) {
    useEffect(() => {
        const mayOpen = (view: string) => canOpenView(view, gate);
        setRecordPrimeHost({ selfId, mayOpen });
        setPagePrimeHost({ selfId, gate, mayOpen });
        return () => {
            setRecordPrimeHost(null);
            setPagePrimeHost(null);
        };
    }, [selfId, gate]);
    return null;
}
