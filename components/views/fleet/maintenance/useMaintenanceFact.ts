import { useEffect } from 'react';
import type { FleetMaintenanceView } from '../../../../types';
import type { FleetShellApi } from '../shell/FleetShell';
import { maintenanceFact } from './repairModel';

/**
 * 1k's Maintenance header fact ("6 need work · 2 in repair · 1 claim open") on the tabs 1k draws (Repairs and Cover),
 * from the `fleet_maintenance` read the tab already holds; cleared when the tab goes.
 */
export function useMaintenanceFact(shell: FleetShellApi, view: FleetMaintenanceView | null): void {
    const setMeta = shell.setMeta;
    const fact = maintenanceFact(view);
    useEffect(() => { setMeta?.(fact); }, [setMeta, fact]);
    useEffect(() => () => setMeta?.(null), [setMeta]);
}
