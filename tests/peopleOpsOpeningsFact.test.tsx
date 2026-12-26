// Openings' header fact is the page's own read (people_openings), never the v15 bundle's vacancies. A vacancy the
// member's read does not return (closed by its date, advertised nowhere) is never counted over "No openings right
// now.".
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor, screen, fireEvent } from '@testing-library/react';
import { watchDialogCode } from './helpers/watchDialogCode';
const h = vi.hoisted(() => ({
    hrJobs: [] as unknown[],
    openings: null as unknown,
    perms: ['hr:view'],
    at: { page: 'openings', tab: null as string | null },
    formatDate: Object.assign((s: string) => s, { prefs: { timezone: 'UTC' } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2, rsiHandle: 'pilot3' }, hasPermission: (p: string) => h.perms.includes(p) }),
    useFormatDate: () => h.formatDate,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 1, memberCount: 1, memberLimit: 50 }, isFetching: {}, refreshHR: async () => undefined, units: [], ranks: [], certifications: [], specializationTags: [] }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => () => undefined }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined, confirm: async () => true }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [], hrJobs: h.hrJobs, hrInterviews: [], hrTransfers: [], hrTemplates: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openCreateJobModal: () => undefined, openScheduleInterviewModal: () => undefined, openEditInterviewModal: () => undefined, openGenericCaseFileModal: () => undefined }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        peopleOpsPage: h.at.page, peopleOpsTab: h.at.tab, peopleOpsAct: null, peopleOpsCase: null,
        openPeopleOps: () => undefined, replacePeopleOps: () => undefined, clearPeopleOpsAct: () => undefined, openConsole: () => undefined,
        setActiveView: () => undefined,
    }),
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: async () => { throw new Error('not under test'); },
    readOpenings: async () => h.openings,
    readMyApplications: async () => ({ rows: [], stages: new Map() }),
}));

import PeopleOpsView from '../components/views/peopleOps/shell/PeopleOpsView';

beforeEach(() => { cleanup(); h.perms = ['hr:view']; h.at = { page: 'openings', tab: null }; });

describe('Openings: the header counts what the read returned', () => {
    it('one Open vacancy in the v15 bundle that the read does not return: no "1 open" over "No openings right now."', async () => {
        h.hrJobs = [{ id: 'quiet-1', title: 'Quiet medic', status: 'Open', department: 'Medical', requirements: [] }];
        h.openings = { audience: 'member', rows: [], meta: { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null }, policy: { general: false, named: true, sponsorship: 'not_required' } };
        const { container } = render(<PeopleOpsView />);
        await screen.findByTestId('openings-none');
        await waitFor(() => expect(Array.from(container.querySelectorAll('[data-fact]')).map((n) => n.textContent)).toContain('0 open'));
        expect(Array.from(container.querySelectorAll('[data-fact]')).map((n) => n.textContent)).not.toContain('1 open');
    });
});

describe("People Ops starts a dialog's code when its control is about to be used", () => {
    it("Post a vacancy, for whoever may; the Interviews page's scheduling, for a recruiter alone", async () => {
        const started = watchDialogCode();
        h.perms = ['hr:view', 'hr:recruiter', 'hr:manager'];
        h.openings = { audience: 'staff', rows: [], meta: { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null }, policy: { general: false, named: true, sponsorship: 'not_required' } };
        const first = render(<PeopleOpsView />);
        fireEvent.pointerDown(await screen.findByTestId('people-ops-act-vacancy'));
        expect(started).toEqual(['create-job']);
        first.unmount();

        h.at = { page: 'recruitment', tab: 'interviews' };
        const body = (c: HTMLElement) => c.querySelector('[data-people-ops-body]')!;
        const second = render(<PeopleOpsView />);
        fireEvent.pointerDown(body(second.container));
        expect(started).toEqual(['create-job', 'interview']);
        second.unmount();

        h.perms = ['hr:view', 'hr:admin'];
        const third = render(<PeopleOpsView />);
        expect(body(third.container).getAttribute('data-people-ops-body')).toBe('recruitment/interviews');
        fireEvent.pointerDown(body(third.container));
        expect(started).toEqual(['create-job', 'interview']);
        third.unmount();
    });
});
