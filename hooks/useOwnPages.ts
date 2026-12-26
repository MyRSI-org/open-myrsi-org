import { useAuth } from '../contexts/AuthContext';
import { useDataField } from '../contexts/useDataField';
import { moduleOn } from '../lib/modules';
import { isClientTier } from '../lib/clientTier';

/**
 * The member's own pages that left the personnel record; their money (Finances' My money, `?view=finances&page=money`)
 * and their kit (the Q-Record page, `quartermaster-record`). Each opens for any non-Client member while its module is
 * on; the server decides the rest (a refused read is no money, no kit). The avatar menu, the record's rail and every
 * "your money" link ask these, so no surface offers a page the viewer cannot open.
 */
function useOwnPage(module: 'finances' | 'quartermaster'): boolean {
    const { currentUser } = useAuth();
    const orgMeta = useDataField('orgMeta');
    const features = orgMeta?.features as Parameters<typeof moduleOn>[0];
    return !!currentUser && moduleOn(features, module) && !isClientTier(currentUser, orgMeta);
}

/** Whether the viewer has money of their own in Finances (My money opens under either preset). */
export function useOwnMoneyOpen(): boolean {
    return useOwnPage('finances');
}

/** Whether the viewer has a Q-Record of their own (the Quartermaster's page, the nav's own gate). */
export function useOwnKitOpen(): boolean {
    return useOwnPage('quartermaster');
}
