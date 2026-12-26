import React, { useCallback, useMemo } from 'react';
import { useViewGateContext } from '../../hooks/useJumpTo';
import { useNavActions } from '../../contexts/useNavActions';
import { canOpenView } from '../../lib/viewGates';
import { subjectChipLinks } from '../shared/ui/surface/subjectChipGate';
import { ChipLinksContext, type ChipLinks } from '../shared/ui/surface/chipLinks';

/**
 * The shell's chip gate, computed once for every chip under it (`chipLinks.ts`). The same two questions each chip used to ask
 * for itself: may this viewer open a member's record (`canOpenView('member-record')`), and may they follow a subject to its file
 * (`subjectChipLinks`, on Intelligence's view gate). The movers are the navigation's own (`useNavActions`, one value for the
 * tree's life), so the value changes only when an answer does and a route change commits no chip.
 */
export const ChipLinksProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const gate = useViewGateContext();
    const { viewMemberProfile, openIntel } = useNavActions();
    const memberRecord = canOpenView('member-record', gate);
    const subjectFile = subjectChipLinks(gate, canOpenView('intel', gate));
    const openSubject = useCallback((id: string) => openIntel('index', { subject: id }), [openIntel]);
    const value = useMemo<ChipLinks>(
        () => ({ memberRecord, openMember: viewMemberProfile, subjectFile, openSubject }),
        [memberRecord, viewMemberProfile, subjectFile, openSubject],
    );
    return <ChipLinksContext value={value}>{children}</ChipLinksContext>;
};

export default ChipLinksProvider;
