import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, configure } from '@testing-library/react';
import { timeBudget } from './helpers/timeBudget';
import { bootSettled } from './helpers/addressBoot';

// =============================================================================
// The v15 application file (`?view=case-file-detail`, UnifiedCaseFileView) is retired onto the case file, which runs every
// stage of an application in place. Nothing opens it, and every old way in lands somewhere honest.
//   - an old link or a reload of `?view=case-file-detail&case=<uuid>` is that case's own address: the case page opens in place
//     (the entry replaced, never a new one), and its own read decides (the ONE 404 for a case the reader may not open);
//   - the link is refused in words to a viewer People Ops is shut to (the module off), as any case link is; a member
//     without hr:view opens the case alone (a sponsor or a lead it waits on), its own read deciding.
//   - Back or Forward onto an old file entry is the case;
//   - the bare `?view=case-file-detail` is People Ops' landing, as the other four v15 case views are;
//   - the case page offers no "Open the application file".
// Driven through the real NavigationProvider, AddressableRecords and CaseFilePage (its view a stand-in that records what it
// is handed). DashboardApp's own mount of the key (LegacyCaseRedirect): tests/requestCaseRecordMoves.test.tsx.
// =============================================================================

const CASE = '0181aaaa-0000-4000-8000-000000000001';

const { addToast, gate, fmt, NONE, held, handed } = vi.hoisted(() => ({
    addToast: vi.fn(),
    gate: { perms: new Set<string>(), hrOn: true },
    fmt: Object.assign((s: string) => s, { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
    NONE: [] as unknown[],
    held: { applicants: [] as { id: string }[] },
    handed: { props: [] as Array<Record<string, unknown>> },
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast }) }));
vi.mock('../services/apiService', () => ({ default: { getServiceRequest: vi.fn(), getOperation: vi.fn(), rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 3, name: 'Pilot Three', role: 'Member', roleId: 2 }, hasPermission: (p: string) => gate.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { features: { hr: { enabled: gate.hrOn } }, clientRoleId: 1 }, isFetching: {} }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrApplicants: held.applicants, hrJobs: NONE, hrTemplates: NONE, hrInterviews: NONE, hrTransfers: NONE, refreshHR: vi.fn(), hrRead: { answered: true, applicants: true, interviews: true, transfers: true, failed: false } }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: NONE, allUsers: NONE, securityClearances: NONE, ranks: NONE, units: NONE }) }));
// The case file's own view is not under test: the stand-in records every prop CaseFilePage hands it.
vi.mock('../components/views/peopleOps/caseFile/CaseFileView', () => ({
    default: (props: { caseId: string } & Record<string, unknown>) => {
        handed.props.push(props);
        return <div data-testid={`case-${props.caseId}`} />;
    },
}));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import { formatAddress, heldHrCaseView, parseAddress } from '../lib/addressable';
import CaseFilePage from '../components/views/peopleOps/caseFile/CaseFilePage';

configure({ asyncUtilTimeout: timeBudget(15_000) });
vi.setConfig({ testTimeout: timeBudget(30_000) });
const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

/** A stand-in for DashboardApp's People Ops mount: the case page for the case open, the place in words. */
function Shell() {
    const nav = useNavigation();
    return (
        <div>
            <span data-testid="where">{`${nav.activeView}:${nav.peopleOpsPage ?? ''}:${nav.peopleOpsCase ?? ''}`}</span>
            {nav.activeView === 'people-ops' && nav.peopleOpsCase && <CaseFilePage caseId={nav.peopleOpsCase} />}
            <button type="button" onClick={() => nav.setActiveView('dashboard')}>go-dashboard</button>
        </div>
    );
}
function Authed() {
    return (
        <NavigationProvider>
            <AddressableRecords />
            <Shell />
        </NavigationProvider>
    );
}
const where = () => screen.getByTestId('where').textContent;
const click = async (label: string) => { await act(async () => { screen.getByText(label).click(); }); };
/** An entry the test walks onto with the browser's Back: pushed after the boot settled, then left for the dashboard. */
const backOnto = async (to: string) => {
    await act(async () => { window.history.pushState({}, '', to); });
    await act(async () => { window.history.pushState({}, '', '/?view=dashboard'); });
    await act(async () => { window.history.back(); });
};

beforeEach(() => {
    addToast.mockReset();
    sessionStorage.clear();
    setUrl('/');
    gate.perms = new Set(['hr:view', 'hr:recruiter']);
    gate.hrOn = true;
    held.applicants = [{ id: CASE }];
    handed.props = [];
});

describe('lib/addressable: an old application-file address is the case', () => {
    it('reads as the case on People Ops and writes back as the case; the bare key is the landing; nothing reopens it', () => {
        const address = parseAddress(`?view=case-file-detail&case=${CASE}`);
        expect(address).toMatchObject({ view: 'people-ops', entity: { kind: 'case', id: CASE } });
        expect('caseApplication' in address).toBe(false);
        expect(formatAddress('/', address)).toBe(`/?view=people-ops&case=${CASE}`);
        expect(parseAddress('?view=case-file-detail')).toMatchObject({ view: 'people-ops', peopleOpsLegacy: 'case-file-detail' });
        // No record held in navigation state reopens the retired key; the vetting screen's held record still redirects to its case.
        expect(heldHrCaseView('case-file-detail', { applicant: true })).toBeNull();
        expect(heldHrCaseView('security-vetting', { applicant: true })).toBe('security-vetting');
    });
});

describe('every old way in lands on the case', () => {
    it('a reload or a shared link opens the case page in place: the entry replaced, no new one', async () => {
        setUrl(`/?view=case-file-detail&case=${CASE}`);
        const length = window.history.length;
        const settled = bootSettled();
        render(<Authed />);
        await waitFor(() => expect(where()).toBe(`people-ops::${CASE}`));
        await settled();
        expect(screen.getByTestId(`case-${CASE}`)).toBeInTheDocument();
        await waitFor(() => expect(here()).toBe(`/?view=people-ops&case=${CASE}`));
        expect(window.history.length).toBe(length);
        expect(addToast).not.toHaveBeenCalled();
    });

    it('a viewer who is no caseworker (hr:view alone) gets the case too: its own read decides what they see', async () => {
        gate.perms = new Set(['hr:view']);
        setUrl(`/?view=case-file-detail&case=${CASE}`);
        const settled = bootSettled();
        render(<Authed />);
        await settled();
        await waitFor(() => expect(where()).toBe(`people-ops::${CASE}`));
        await waitFor(() => expect(here()).toBe(`/?view=people-ops&case=${CASE}`));
        expect(addToast).not.toHaveBeenCalled();
    });

    it('a member without hr:view opens the case alone (the case-only frame): its own read decides', async () => {
        gate.perms = new Set();
        setUrl(`/?view=case-file-detail&case=${CASE}`);
        const settled = bootSettled();
        render(<Authed />);
        await settled();
        await waitFor(() => expect(where()).toBe(`people-ops::${CASE}`));
        expect(addToast).not.toHaveBeenCalled();
    });

    it('the link is refused in words to a viewer People Ops is shut to, as any case link is', async () => {
        gate.perms = new Set();
        gate.hrOn = false;
        setUrl(`/?view=case-file-detail&case=${CASE}`);
        const settled = bootSettled();
        render(<Authed />);
        await settled();
        await waitFor(() => expect(addToast).toHaveBeenCalled());
        expect(where()).not.toMatch(/case-file-detail/);
        expect(screen.queryByTestId(`case-${CASE}`)).toBeNull();
    });

    it('Back onto an old file entry opens the case', async () => {
        setUrl('/?view=dashboard');
        const settled = bootSettled();
        render(<Authed />);
        await settled();
        await backOnto(`/?view=case-file-detail&case=${CASE}`);
        await waitFor(() => expect(where()).toBe(`people-ops::${CASE}`));
        expect(screen.getByTestId(`case-${CASE}`)).toBeInTheDocument();
        await waitFor(() => expect(here()).toBe(`/?view=people-ops&case=${CASE}`));
    });

    it("Back onto the bare key is People Ops' landing, never the case open before it", async () => {
        setUrl(`/?view=people-ops&case=${CASE}`);
        const settled = bootSettled();
        render(<Authed />);
        await waitFor(() => expect(screen.getByTestId(`case-${CASE}`)).toBeInTheDocument());
        await settled();
        await click('go-dashboard');
        await backOnto('/?view=case-file-detail');
        await waitFor(() => expect(where()).toBe('people-ops::'));
    });
});

describe('the case page offers no way to the retired file', () => {
    it('a caseworker on an application the hr read holds is handed no application-file link', async () => {
        setUrl(`/?view=people-ops&case=${CASE}`);
        render(<Authed />);
        await waitFor(() => expect(screen.getByTestId(`case-${CASE}`)).toBeInTheDocument());
        expect(handed.props.length).toBeGreaterThan(0);
        for (const props of handed.props) expect(Object.keys(props)).not.toContain('onOpenApplicationFile');
    });
});
