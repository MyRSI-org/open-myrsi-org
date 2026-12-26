import { useEffect } from 'react';
import { useAllianceRead, type AllianceRead } from './useAllianceRead';

/** Operations changed somewhere (DataCoreContext relays the signal). */
const OPERATIONS_CHANGED = 'app:realtime:operation-detail-refresh';

const fieldOf = (raw: unknown, field: string): unknown => (raw as Record<string, unknown> | null)?.[field];
const landers = new Map<string, (raw: unknown) => never>();
/** One reader for each field, so a render never makes a new one. An answer without the field is a failed read. */
function landerOf(field: string): (raw: unknown) => never {
    const known = landers.get(field);
    if (known) return known;
    const made = (raw: unknown) => (fieldOf(raw, field) ?? null) as never;
    landers.set(field, made);
    return made;
}

/** One of the partner link's reads (lib/link/reads.ts). `operations` also asks again when an operation moved. */
export function useLinkRead<T>(subset: string | null, field: string, operations = false): AllianceRead<T> {
    const read = useAllianceRead<T>(subset, landerOf(field));
    const { reload } = read;
    useEffect(() => {
        if (!operations || subset === null) return undefined;
        window.addEventListener(OPERATIONS_CHANGED, reload);
        return () => window.removeEventListener(OPERATIONS_CHANGED, reload);
    }, [operations, subset, reload]);
    return read;
}
