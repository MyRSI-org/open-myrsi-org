import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

// =============================================================================
// Minimising goes, and so do the five dialogs nothing opened
// =============================================================================
// The registry the dashboard reads carries no minimise state or acts (WindowTaskbar is deleted: nothing called
// minimizeWindow) and no state or opener for the rank, role, team, position or bulk clearance dialogs (their v16 homes:
// the console's Structure and a member's record). The live dialogs' openers stay.

vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => new Proxy({}, { get: () => vi.fn() }) }));

const { ModalRegistryProvider, useModalRegistry } = await import('../contexts/ModalRegistryContext');

const GONE = [
    'minimizedWindows', 'minimizeWindow', 'restoreWindow', 'closeMinimizedWindow',
    'isRankModalOpen', 'setIsRankModalOpen', 'openRankModal',
    'isRoleModalOpen', 'setIsRoleModalOpen', 'openRoleModal',
    'isTeamModalOpen', 'setIsTeamModalOpen', 'isPositionModalOpen', 'setIsPositionModalOpen',
    'isBulkAssignClearanceModalOpen', 'setIsBulkAssignClearanceModalOpen', 'openBulkAssignClearanceModal',
];

describe('the modal registry', () => {
    it('holds no minimise plumbing and nothing for the five dead dialogs; the live openers stay', () => {
        let seen: Record<string, unknown> = {};
        const Probe = () => { seen = useModalRegistry() as unknown as Record<string, unknown>; return null; };
        render(<ModalRegistryProvider><Probe /></ModalRegistryProvider>);
        expect(GONE.filter((k) => k in seen)).toEqual([]);
        for (const live of ['openUnitModal', 'openNoticeModal', 'openExternalToolModal', 'openIssueEamModal', 'openWindow']) {
            expect(typeof seen[live], live).toBe('function');
        }
    });
});
