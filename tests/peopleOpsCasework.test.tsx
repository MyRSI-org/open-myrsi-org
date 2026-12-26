import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// The header's fact counts what the page draws. Recruitment is the board over `people_recruitment`: "N open · N over 7 days"
// over the open applications it read, a floor while more exist. Its facts are the register's own first page, "N open · N
// overdue", so the number over the list is the number of rows under it. The real shell and the real registers, on fixtures.
// =============================================================================

const h = vi.hoisted(() => ({
    page: 'casework' as string,
    apps: [] as unknown[],
    casework: { rows: [] as unknown[], next: null as string | null },
    recruitment: { rows: [] as unknown[], next: null as string | null },
    fmt: Object.assign((s: string) => s, { date: (s: string) => s, prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    refreshHR: vi.fn(async () => undefined),
    openGeneric: vi.fn(),
    setActiveView: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2 }, hasPermission: (p: string) => ['hr:view', 'hr:recruiter'].includes(p) }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 1 }, isFetching: {}, refreshHR: h.refreshHR }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: h.apps, hrJobs: [], hrInterviews: [], hrTransfers: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openAddProspectModal: vi.fn(), openAddCaseFileModal: vi.fn(), openCreateJobModal: vi.fn(), openGenericCaseFileModal: h.openGeneric }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        peopleOpsPage: h.page, peopleOpsTab: null, peopleOpsAct: null,
        openPeopleOps: vi.fn(), replacePeopleOps: vi.fn(), clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setActiveView: h.setActiveView,
    }),
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    readNeedsYou: async () => { throw new Error('not under test'); },
    readCaseworkPage: async () => ({ rows: h.casework.rows, meta: { cap: 25, returned: h.casework.rows.length, saturated: false, oldestIncludedAt: null }, next: h.casework.next }),
    readRecruitment: async () => ({ rows: h.recruitment.rows, next: h.recruitment.next, stages: [{ id: STAGE, name: 'Applied', stageType: 'review', position: 0, dueDays: null }] }),
    readInterviews: async () => ({ rows: [], next: null }),
}));

import PeopleOpsView from '../components/views/peopleOps/shell/PeopleOpsView';
import { ApplicationStatus } from '../types';

const DAY = 86_400_000;
const app = (id: string, referralSource: string, ageDays: number) => ({
    id, applicantName: `Example ${id}`, rsiHandle: `example_${id}`, referralSource, status: ApplicationStatus.Screening,
    createdAt: new Date(Date.now() - ageDays * DAY).toISOString(), assignedRecruiterId: null, notes: '',
});
// 8 in flight: 4 applicants (one over a week), vetting, an internal case (over a week), a transfer, an internal job.
const FIXTURE = [
    app('r1', 'Discord', 1), app('r2', 'Public page', 2), app('r3', 'Referral', 9), app('r4', 'Discord', 3),
    app('v1', 'SECURITY_VETTING', 2), app('i1', 'INTERNAL_CASE', 10), app('t1', 'INTERNAL_TRANSFER', 1),
    app('j1', 'INTERNAL_JOB', 4),
];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STAGE = '00000000-0000-4000-8000-00000000aaaa';
const application = (n: number, waitedDays: number, outcome: string | null = null) => ({
    id: uuid(100 + n), withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine', subject: { userId: null, name: `Applicant ${n}`, handle: null },
    ladderStage: null, stageId: STAGE, ownerId: null, outcome, createdAt: new Date(Date.now() - waitedDays * DAY).toISOString(), stageDueAt: null, overdue: false,
    card: { source: 'discord', vacancyId: null, matchMet: null, matchTotal: null, sponsorship: 'none', stageEnteredAt: new Date(Date.now() - waitedDays * DAY).toISOString() },
});
const caseRow = (n: number, kind: string, overdue: boolean) => ({
    id: uuid(n), withheld: false, level: 'full', canWrite: true, kind, tier: 'routine', subject: { userId: 10 + n, name: `Example case ${n}`, handle: null },
    ladderStage: null, stageId: null, ownerId: null, outcome: null, createdAt: new Date(Date.now() - 3 * DAY).toISOString(),
    stageDueAt: overdue ? new Date(Date.now() - DAY).toISOString() : null, overdue,
});

const facts = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-fact]')).map((n) => n.textContent);
const tableRows = (container: HTMLElement) => Array.from(container.querySelectorAll('[role="rowgroup"]:last-of-type [role="row"]'));

beforeEach(() => { cleanup(); h.apps = FIXTURE; h.casework = { rows: [], next: null }; h.recruitment = { rows: [], next: null }; });

describe('People Ops: the header fact counts the rows the page draws', () => {
    it('Casework: the register\'s own first page, "3 open · 1 overdue" over its three rows', async () => {
        h.page = 'casework';
        h.casework = { rows: [caseRow(1, 'vetting', true), caseRow(2, 'conduct', false), caseRow(3, 'transfer', false)], next: null };
        const { container } = render(<PeopleOpsView />);
        expect(container.querySelector('[data-people-ops-body="casework/cases"]')).not.toBeNull();
        await waitFor(() => expect(facts(container)).toEqual(['3 open', '1 overdue']));
        expect(tableRows(container)).toHaveLength(3);
    });

    it('Casework: a register with a further page says a floor, never a total it did not read', async () => {
        h.page = 'casework';
        h.casework = { rows: [caseRow(1, 'vetting', true), caseRow(2, 'conduct', false)], next: `o|${new Date().toISOString()}|${uuid(2)}` };
        const { container } = render(<PeopleOpsView />);
        await waitFor(() => expect(facts(container)).toEqual(['2+ open']));
    });

    it('Recruitment: "4 open · 1 over 7 days" over the four open cards it draws (one on hold is an outcome, not open)', async () => {
        h.page = 'recruitment';
        h.recruitment = { rows: [application(1, 1), application(2, 2), application(3, 9), application(4, 3), application(5, 20, 'on_hold')], next: null };
        const { container } = render(<PeopleOpsView />);
        expect(container.querySelector('[data-people-ops-body="recruitment/board"]')).not.toBeNull();
        await waitFor(() => expect(facts(container)).toEqual(['4 open', '1 over 7 days']));
        expect(container.querySelectorAll('[data-stage-card]')).toHaveLength(4);
    });

    it('Recruitment: a board with a further page says a floor', async () => {
        h.page = 'recruitment';
        h.recruitment = { rows: [application(1, 1), application(2, 9)], next: `${new Date().toISOString()}|${uuid(102)}` };
        const { container } = render(<PeopleOpsView />);
        await waitFor(() => expect(facts(container)).toEqual(['2+ open', '1+ over 7 days']));
    });
});

