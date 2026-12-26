import { useMemo } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNow } from '../../../../hooks/useNow';
import { useOwnKitOpen, useOwnMoneyOpen } from '../../../../hooks/useOwnPages';
import { LEASE_TICK_MS } from '../../../shared/ui/surface/Lease';
import type { PersonnelRecord } from '../../../../types';
import { manageBlocksOf, profileFieldActs, type ManageBlocks } from './manageVerdict';

/**
 * The facts `manageBlocksOf` (manageVerdict.ts) reads, from the viewer's session, the roster and the org, for one record. The
 * Manage panel draws from it and the record's mount asks it whether the Manage tab exists, the same answer from the same facts.
 */
export function useManageBlocks(record: PersonnelRecord | null): ManageBlocks {
    const { hasPermission, currentUser } = useAuth();
    const { orgMeta, governmentsFeatureConfig } = useData();
    const { units, dutyMode, shiftFor, allUsers } = useMembers();
    // Finances and the Q-Record open for this viewer at all (module on, not a Client); the member's money and kit are
    // those modules' pages, never a card on the record.
    const moneyOpen = useOwnMoneyOpen();
    const kitOpen = useOwnKitOpen();
    const now = useNow(LEASE_TICK_MS).getTime();
    const subjectId = record?.subject.id ?? null;
    const profileFields = useMemo(() => profileFieldActs(record?.profile), [record?.profile]);
    return manageBlocksOf({
        has: hasPermission,
        record,
        viewerId: currentUser?.id,
        units,
        subjectRow: subjectId === null ? null : allUsers.find((u) => u.id === subjectId) ?? null,
        orgMeta,
        moneyOpen,
        kitOpen,
        governmentsEnabled: governmentsFeatureConfig?.enabled === true,
        shift: subjectId !== null && dutyMode !== 'off' ? shiftFor(subjectId) : null,
        now,
    }, profileFields);
}
