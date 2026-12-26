import { useMemo } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { moduleOn } from '../../../../lib/modules';

/** One certificate a seat may ask for. */
export interface SeatCertificateOption { id: number; name: string }

/**
 * What a seat may ask for, for the pickers. Null while the Academy is off or the org has no certificate: the picker is not
 * drawn, never greyed. The catalogue is the org's own, as the bundle carries it.
 */
export function useSeatCertificates(): readonly SeatCertificateOption[] | null {
    const { certifications, orgMeta } = useData();
    const on = moduleOn(orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined, 'academy');
    return useMemo(() => {
        if (!on || !certifications?.length) return null;
        return certifications.map((c) => ({ id: c.id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name));
    }, [on, certifications]);
}
