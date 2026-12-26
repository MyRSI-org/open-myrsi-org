import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from './AuthContext';
import { useConfig } from './ConfigContext';
import { useData } from './DataContext';
import { LIVE_SIGNAL_EVENT, LIVE_STATE_EVENT } from './DataCoreContext';
import apiService from '../services/apiService';
import { liveState } from '../lib/liveClient';
import { joinsStaffChannel } from '../lib/liveWire';
import { createReadMemory, memoryScopeOf, READ_MEMORY_RESETS } from '../lib/readMemory';
import { ReadMemoryContext, type ReadMemoryValue } from '../hooks/useReadMemory';

/**
 * The tab's one read memory (lib/readMemory.ts). The scope is computed as it renders, above every page, so a page that mounts in
 * the same commit as a role, permission or modules change already finds nothing under the new one. While the platform is closed, as
 * DashboardApp reads it (a boot, the heartbeat's status or a refusal; the operator who passes included), it is nobody's, so nothing
 * from before the close outlives it. It keeps and draws only while the tab's live stream is open, as each change of the
 * stream's state arrives; and a query moved by staff signals alone only for a viewer whose stream carries them.
 */
export function ReadMemoryProvider({ children }: { children: React.ReactNode }) {
    const { currentUser } = useAuth();
    const { orgMeta, platformSettings } = useData();
    const { maintenance } = useConfig();
    const [memory] = useState(() => createReadMemory());
    const closed = maintenance ? maintenance.on : platformSettings?.maintenance_mode === true;
    const scope = useMemo(() => (closed ? null : memoryScopeOf(currentUser, orgMeta?.features)), [closed, currentUser, orgMeta]);
    const staff = !!currentUser && joinsStaffChannel(currentUser.permissions, { roleId: currentUser.roleId ?? null, clientRoleId: orgMeta?.clientRoleId ?? null });
    useEffect(() => { memory.enter(scope); }, [memory, scope]);

    useEffect(() => {
        // Each live event as it arrives, never its relay: a relay waits for the cooldown its reads are bound by.
        const heard = (e: Event) => memory.heard(String((e as CustomEvent).detail));
        const moved = () => memory.clear();
        // The stream's state as it changes: not open, nothing is heard, so nothing is kept or drawn.
        const stream = (e: Event) => memory.live((e as CustomEvent).detail === 'open');
        memory.live(liveState() === 'open');
        window.addEventListener(LIVE_STATE_EVENT, stream);
        window.addEventListener(LIVE_SIGNAL_EVENT, heard);
        for (const name of READ_MEMORY_RESETS) window.addEventListener(name, moved);
        const stopActs = apiService.onAct((action) => memory.acted(action));
        const stopStanding = apiService.onStandingLost(moved);
        const stopPlatform = apiService.onPlatformSignal((signal) => { if (signal.kind === 'closed') memory.clear(); });
        return () => {
            window.removeEventListener(LIVE_STATE_EVENT, stream);
            window.removeEventListener(LIVE_SIGNAL_EVENT, heard);
            for (const name of READ_MEMORY_RESETS) window.removeEventListener(name, moved);
            stopActs();
            stopStanding();
            stopPlatform();
            memory.clear();
        };
    }, [memory]);

    const value = useMemo<ReadMemoryValue>(() => ({ memory, scope, staff }), [memory, scope, staff]);
    return <ReadMemoryContext value={value}>{children}</ReadMemoryContext>;
}
