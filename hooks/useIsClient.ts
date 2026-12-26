import { useAuth } from '../contexts/AuthContext';
import { useDataField } from '../contexts/useDataField';
import { isClientTier } from '../lib/clientTier';

/**
 * The one place the shell asks "is this viewer a Client?". Reads the server's fact — the
 * system Client role id the boot bundle carries — through `isClientTier`; the Sidebar, the
 * Header, DashboardApp, the palette's gate context and the address bar all take their
 * answer from here so they can never disagree.
 */
export function useIsClient(): boolean {
    const { currentUser } = useAuth();
    const orgMeta = useDataField('orgMeta');
    return isClientTier(currentUser, orgMeta);
}
