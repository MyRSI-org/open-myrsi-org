import { useMemo } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useGovernment } from '../../../../contexts/GovernmentContext';
import { isClientTier } from '../../../../lib/clientTier';
import type { ViewGateContext } from '../../../../lib/viewGates';

/**
 * The deep-link gate's context (lib/viewGates.ts), built the way AddressableRecords and the bell
 * build it, so a rail row or a tab offers a place only when the sidebar would.
 */
export function useViewGate(): ViewGateContext {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { governmentsFeatureConfig } = useGovernment();
    const isClient = isClientTier(currentUser, orgMeta);
    const features = orgMeta?.features as ViewGateContext['features'];
    const governmentsEnabled = governmentsFeatureConfig?.enabled === true;
    return useMemo(() => ({ hasPermission, isClient, features, governmentsEnabled }), [hasPermission, isClient, features, governmentsEnabled]);
}
