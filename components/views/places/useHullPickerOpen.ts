import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { isClientTier } from '../../../lib/clientTier';
import { moduleOn } from '../../../lib/modules';

/** The hull picker is drawn only for a viewer who manages places and can read the register with Fleet on. Hidden for anyone else, never greyed. */
export function useHullPickerOpen(): boolean {
    const { hasPermission, currentUser } = useAuth();
    const { orgMeta } = useData();
    const features = orgMeta?.features as Record<string, { enabled?: boolean } | undefined> | undefined;
    return !isClientTier(currentUser, orgMeta) && hasPermission('org:places:manage') && hasPermission('fleet:view') && moduleOn(features, 'fleet');
}
