import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';

// =============================================================================
// People Ops' Open a case offers Conduct and Vetting to a caseworker (the org's levels are passed), and Transfer only to
// hr:manager (the units are passed for them alone). The member record's Casework > Open a case offers Vetting too.
// openCaseKinds.test.tsx holds the sheet with its props given.
// =============================================================================

const LEVELS = [{ id: 1, level: 1, name: 'Official' }, { id: 3, level: 3, name: 'Secret' }];
const UNITS = [{ id: 7, name: 'Wing' }, { id: 8, name: 'Flight' }];
const MEMBERS = [{ id: 11, name: 'Alpha', roleId: 2 }, { id: 12, name: 'Bravo', roleId: 2 }];

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    fmt: Object.assign((s: string) => s, { date: (s: string) => s, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2 }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 1 }, isFetching: {}, refreshHR: vi.fn(async () => undefined), units: UNITS }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [], hrJobs: [], hrInterviews: [], hrTransfers: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: MEMBERS, securityClearances: LEVELS, usersMeta: { saturated: false }, rosterState: 'ready' }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openAddProspectModal: vi.fn(), openAddCaseFileModal: vi.fn(), openCreateJobModal: vi.fn(), openGenericCaseFileModal: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        peopleOpsPage: 'casework', peopleOpsTab: null, peopleOpsAct: null,
        openPeopleOps: vi.fn(), replacePeopleOps: vi.fn(), clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setActiveView: vi.fn(),
    }),
}));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: async () => { throw new Error('not under test'); },
    readCaseworkPage: async () => ({ rows: [], meta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, next: null }),
    readRecruitment: async () => ({ rows: [], next: null, stages: [] }),
    readInterviews: async () => ({ rows: [], next: null }),
}));

import PeopleOpsView from '../components/views/peopleOps/shell/PeopleOpsView';

beforeEach(() => { cleanup(); });

describe("People Ops' Open a case: the kinds at the call site", () => {
    it('a caseworker gets Conduct and Vetting; adding hr:manager adds Transfer', async () => {
        h.perms = new Set(['hr:view', 'hr:recruiter']);
        render(<PeopleOpsView />);
        fireEvent.click(await screen.findByRole('button', { name: 'Open a case' }));
        await screen.findByTestId('people-open-case-kind');
        expect(within(screen.getByTestId('people-open-case-kind')).queryByRole('radio', { name: 'Vetting' })).not.toBeNull();
        expect(within(screen.getByTestId('people-open-case-kind')).queryByRole('radio', { name: 'Transfer' })).toBeNull();
        expect(within(screen.getByTestId('people-open-case-kind')).getAllByRole('radio')).toHaveLength(2);
        cleanup();

        h.perms = new Set(['hr:view', 'hr:recruiter', 'hr:manager']);
        render(<PeopleOpsView />);
        fireEvent.click(await screen.findByRole('button', { name: 'Open a case' }));
        await screen.findByTestId('people-open-case-kind');
        const kinds = within(screen.getByTestId('people-open-case-kind'));
        expect(['Conduct', 'Vetting', 'Transfer'].map((name) => kinds.queryByRole('radio', { name }) !== null)).toEqual([true, true, true]);
    });
});
