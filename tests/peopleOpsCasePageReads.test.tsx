import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, waitFor, screen, act } from '@testing-library/react';

// =============================================================================
// The case file's first load: People Ops' shell read Action required (and its officer count) while a case was the page, and again
// on every case event, though the case page draws neither. Now, while a case is the page, the shell reads neither; leaving the
// case for Action required reads it again. The hr bundle stays (once per mount): the case file draws from it (an application's
// row for Schedule, the interview protocols' names).
// =============================================================================

const CASE = '00000000-0000-4000-8000-000000000601';
const h = vi.hoisted(() => {
    const s = {
        nav: { peopleOpsPage: 'needs-you' as string | null, peopleOpsCase: null as string | null },
        needsReads: 0,
        officerReads: 0,
        hrReads: 0,
        fmt: Object.assign((w: string) => w, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
        refreshHR: async () => undefined as void,
    };
    // Stable, as the real one is (HRContext's registered callback): its effect runs once per mount.
    s.refreshHR = async () => { s.hrReads += 1; };
    return s;
});
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 30, name: 'Lead Thirty', role: 'Member', roleId: 2 }, hasPermission: (p: string) => p === 'hr:view' || p === 'hr:recruiter' }),
    useFormatDate: () => h.fmt,
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { features: { hr: { enabled: true } }, clientRoleId: 1 }, isFetching: {}, refreshHR: h.refreshHR }),
}));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: [], hrJobs: [], hrInterviews: [], hrTransfers: [], hrTemplates: [] }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openAddProspectModal: vi.fn(), openCreateJobModal: vi.fn() }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({
        peopleOpsPage: h.nav.peopleOpsPage, peopleOpsTab: null, peopleOpsAct: null, peopleOpsCase: h.nav.peopleOpsCase,
        openPeopleOps: vi.fn(), replacePeopleOps: vi.fn(), clearPeopleOpsAct: vi.fn(), openConsole: vi.fn(),
        setSelectedCaseFile: vi.fn(), setActiveView: vi.fn(),
    }),
}));
// The case page reads itself (tests/caseFileUi and the rest); here it only marks where it is drawn.
vi.mock('../components/views/peopleOps/caseFile/CaseFilePage', () => ({
    default: ({ caseId }: { caseId: string }) => <div data-testid="case-page-stub">{caseId}</div>,
}));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => {
    const client = await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>();
    // One unclaimed case: the officer count is asked only for a read that holds one (it decides whether that band folds).
    const unclaimed = {
        id: '00000000-0000-4000-8000-000000000602', withheld: false, level: 'full', canWrite: true, kind: 'conduct', tier: 'routine',
        subject: { userId: 41, name: 'Case subject', handle: null }, ladderStage: 'reported', stageId: null, ownerId: null, outcome: null,
        createdAt: '2026-10-10T00:00:00.000Z', stageDueAt: null, overdue: false,
    };
    return {
        ...client,
        readNeedsYou: async () => {
            h.needsReads += 1;
            const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
            return client.landNeedsYou({ peopleNeedsYou: { owed: band([]), interviews: band([]), owned: band([]), unclaimed: band([unclaimed]), month: null } });
        },
        readOfficerCount: async () => { h.officerReads += 1; return 3; },
    };
});

import PeopleOpsView from '../components/views/peopleOps/shell/PeopleOpsView';
import { PEOPLE_OPS_UPDATE_EVENT } from '../lib/peopleOpsRealtime';

afterEach(cleanup);
beforeEach(() => {
    h.nav = { peopleOpsPage: 'needs-you', peopleOpsCase: null };
    h.needsReads = 0;
    h.officerReads = 0;
    h.hrReads = 0;
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe('a case open as the page reads nothing for Action required', () => {
    it('opening a case from Action required reads neither Action required nor the hr bundle again; going back to Action required reads it', async () => {
        const { rerender } = render(<PeopleOpsView />);
        await waitFor(() => expect(h.needsReads).toBe(1));
        await waitFor(() => expect(h.officerReads).toBe(1));
        expect(h.hrReads).toBe(1);

        // A case opened from a row: the address names the case and no page.
        h.nav = { peopleOpsPage: null, peopleOpsCase: CASE };
        rerender(<PeopleOpsView />);
        expect(await screen.findByTestId('case-page-stub')).toHaveTextContent(CASE);
        await settle();
        expect(h.needsReads).toBe(1);
        expect(h.officerReads).toBe(1);
        expect(h.hrReads).toBe(1);

        // A case event while the case is the page: Action required is not read for it.
        act(() => { window.dispatchEvent(new Event(PEOPLE_OPS_UPDATE_EVENT)); });
        await settle();
        expect(h.needsReads).toBe(1);

        // Back to Action required: read again (and its officer count), drawn.
        h.nav = { peopleOpsPage: 'needs-you', peopleOpsCase: null };
        rerender(<PeopleOpsView />);
        await waitFor(() => expect(h.needsReads).toBe(2));
        await waitFor(() => expect(h.officerReads).toBe(2));
        expect(screen.queryByTestId('case-page-stub')).toBeNull();
        expect(h.hrReads).toBe(1);

        // On Action required, a case event still reads it.
        act(() => { window.dispatchEvent(new Event(PEOPLE_OPS_UPDATE_EVENT)); });
        await waitFor(() => expect(h.needsReads).toBe(3));
    });

    it('a case reached by its address alone: Action required and its officer count are not read; the hr bundle the case file draws from is', async () => {
        h.nav = { peopleOpsPage: null, peopleOpsCase: CASE };
        const { rerender } = render(<PeopleOpsView />);
        expect(await screen.findByTestId('case-page-stub')).toHaveTextContent(CASE);
        await settle();
        expect(h.needsReads).toBe(0);
        expect(h.officerReads).toBe(0);
        expect(h.hrReads).toBe(1);

        // Leaving it for Action required reads it there.
        h.nav = { peopleOpsPage: 'needs-you', peopleOpsCase: null };
        rerender(<PeopleOpsView />);
        await waitFor(() => expect(h.needsReads).toBe(1));
        await waitFor(() => expect(h.officerReads).toBe(1));
    });
});
