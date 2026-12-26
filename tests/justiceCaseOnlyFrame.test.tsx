import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor, within } from '@testing-library/react';
import { permissionSatisfied } from '../lib/permissionImplications';

// =============================================================================
// The case-only frame: a Government address naming a court case or a judgment opens for any member who is not a Client while
// Government is on; for a viewer without gov:view the shell mounts ONLY that record (crumbs that open nothing, no sections,
// no bundle read), the record's own read decides, and its ONE 404 is said in place. Driven end to end: the address at boot
// (AddressableRecords and the one rule, lib/navManifest.ts canOpenGovernmentAddress), the real GovernmentView and the real
// record pages and lists, over a mocked read. Also the relay: a list re-reads page 1 on any case or judgment change; a
// record only on one naming its own id.
// =============================================================================

const CASE = '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293';
const JUDGMENT = '1d2e3f40-5a6b-4c7d-8e9f-a0b1c2d3e4f5';

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    client: false,
    enabled: true,
    mode: 'court' as 'off' | 'tribunal' | 'court' | null,
    toast: vi.fn(),
    refresh: vi.fn((): Promise<void> => Promise.resolve()),
    // Each read the screen asks for, and what the server answers for it (a record, a page, or a status to throw).
    reads: [] as string[],
    answer: (_subset: string): unknown => { throw Object.assign(new Error('no answer'), { status: 500 }); },
}));

vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => iso ?? '', { date: (iso?: string | null) => (iso ? iso.slice(0, 10) : ''), time: () => '', prefs: {} });
    return {
        useAuth: () => ({ currentUser: { id: 5, name: 'T. Vance', role: 'Member', roleId: h.client ? 1 : 2 }, hasPermission: (p: string) => permissionSatisfied([...h.perms], p) }),
        useFormatDate: () => fmt,
    };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ isFetching: {}, orgMeta: { features: {}, clientRoleId: 1 }, rpcAction: async () => null }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentsFeatureConfig: { enabled: h.enabled },
        governmentConfig: { id: 'g1', name: 'The Assembly', governmentType: 'westminster', justiceMode: h.mode },
        governmentBranches: [], governmentPositions: [], governmentPositionHolders: [], governmentElections: [],
        governmentFloor: { elections: null, bills: null, motions: null },
        governmentJustice: { involvedOpen: null, mayRefer: null },
        refreshGovernment: h.refresh,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: async () => true }) }));
vi.mock('../contexts/EamContext', () => ({ useOpenEam: () => vi.fn() }));
vi.mock('../services/apiService', () => ({
    default: {
        getServiceRequest: vi.fn(),
        getOperation: vi.fn(),
        getStateSubset: vi.fn(async (subset: string) => { h.reads.push(subset); return h.answer(subset); }),
    },
}));

import { NavigationProvider, useNavigation } from '../contexts/NavigationContext';
import AddressableRecords from '../components/layout/AddressableRecords';
import GovernmentView from '../components/views/government/GovernmentView';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

const gone = () => Object.assign(new Error('That case could not be opened.'), { status: 404 });
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const CASE_RECORD = {
    case: {
        id: CASE, ref: '2026-04', kind: 'contested_conduct', mode: 'court', state: 'hearing', stage: 'hearing', basis: 'hr',
        allegation: 'That on 2 September the member took a salvage contract without a second hull.', links: [],
        accused: person(5, 'T. Vance'), otherParty: null, referredBy: null, putter: person(7, 'CPO Okonkwo'), advocate: null, called: null,
        closed: false, openedAt: '2026-09-10T10:00:00Z', lapseDueAt: '2026-10-10T10:00:00Z', paused: false, endedAt: null, endReason: null,
        appealOfJudgmentId: null,
    },
    bench: [{ person: person(9, 'Lt Raghunathan'), office: { id: 3, name: 'Judge', abolished: false }, termEndsAt: '2027-03-01T00:00:00Z', seatedAt: '2026-09-10T10:00:00Z' }],
    benchChecks: ['Holds a seat that can judge cases', "Not in the member's chain of command"],
    draws: [{ drawNo: 1, reason: 'opening', eligibleCount: 5, drawn: [person(9, 'Lt Raghunathan')], drawnAt: '2026-09-10T10:00:00Z' }],
    statements: [{ id: 's1', role: 'case', turn: 1, author: person(7, 'CPO Okonkwo'), body: 'The order is unambiguous.', createdAt: '2026-09-12T10:00:00Z', editedAt: null }],
    plan: [], turn: { at: 2, dueAt: null, awaiting: "the member's answer" }, judgmentId: null, involved: true,
    may: { speak: true, proceed: false, callMember: true, nameAdvocate: false, answerAdvocacy: false, setHearingClosed: true, withdraw: false, enterJudgment: false },
};
const JUDGMENT_RECORD = {
    judgment: {
        id: JUDGMENT, caseId: CASE, ref: '2026-04', kind: 'contested_conduct', mode: 'court', finding: 'not_proven', appealOutcome: null,
        body: 'The order was not broken in the way alleged.', enteredAt: '2026-10-01T10:00:00Z', appealDueAt: null, accused: person(5, 'T. Vance'), otherParty: null,
    },
    signatures: [], actions: [], appeal: { lodged: null, replaced: false, replacedBy: null, appealOf: null }, may: { appeal: true },
};

const here = () => window.location.pathname + window.location.search;
const setUrl = (to: string) => window.history.replaceState({}, '', to);

function Screen() {
    const nav = useNavigation();
    return (
        <>
            <span data-testid="where">{`${nav.activeView}|${nav.govPage}|${nav.govRecord ? `${nav.govRecord.kind}=${nav.govRecord.id}` : ''}`}</span>
            {nav.activeView === 'government' ? <GovernmentView /> : <div data-testid="elsewhere" />}
        </>
    );
}
function boot(url: string) {
    setUrl(url);
    return render(
        <NavigationProvider>
            <AddressableRecords />
            <Screen />
        </NavigationProvider>,
    );
}
const where = () => screen.getByTestId('where').textContent;
const crumbsBar = () => screen.getByTestId('government-view');
const relay = async (detail: Record<string, unknown>) => {
    await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail })); });
};

beforeEach(() => {
    h.perms = new Set();
    h.client = false;
    h.enabled = true;
    h.mode = 'court';
    h.toast.mockReset();
    h.refresh = vi.fn((): Promise<void> => Promise.resolve());
    h.reads = [];
    h.answer = (subset: string) => {
        if (subset.startsWith(`gov_case&id=${CASE}`)) return CASE_RECORD;
        if (subset.startsWith(`gov_judgment&id=${JUDGMENT}`)) return JUDGMENT_RECORD;
        throw Object.assign(new Error('unexpected'), { status: 500 });
    };
    sessionStorage.clear();
    Reflect.deleteProperty(document as unknown as { startViewTransition?: unknown }, 'startViewTransition');
});

describe('the case-only frame', () => {
    it("a challenge's respondent without gov:view follows their owed row to the record and answers in the composer, with no other act", async () => {
        h.answer = () => ({
            ...CASE_RECORD,
            case: { ...CASE_RECORD.case, kind: 'order_or_election', basis: 'seat', accused: null, closed: true },
            plan: [{ turn: 1, holder: 'putter' }, { turn: 2, holder: 'respondent' }, { turn: 3, holder: 'putter' }, { turn: 4, holder: 'bench' }],
            turn: { at: 2, dueAt: null, awaiting: 'the other side' },
            may: { ...CASE_RECORD.may, callMember: false, setHearingClosed: false },
        });
        boot(`/?view=government&page=cases&case=${CASE}`);
        await screen.findByTestId('case-record');
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        const composer = screen.getByTestId('case-composer');
        expect(within(composer).getByText('Your turn: your answer')).toBeInTheDocument();
        expect(within(composer).queryByText(/the other side/)).toBeNull();
        expect(screen.queryByTestId('case-call')).toBeNull();
        expect(screen.queryByTestId('case-advocate')).toBeNull();
        expect(screen.queryByTestId('case-acts')).toBeNull();
    });

    it('a Client is refused, whatever it holds: nothing opens and nothing is read', async () => {
        h.client = true;
        h.perms = new Set(['gov:view', 'gov:admin']);
        boot(`/?view=government&page=cases&case=${CASE}`);
        await waitFor(() => expect(here()).not.toMatch(/government/));
        expect(screen.getByTestId('elsewhere')).toBeInTheDocument();
        expect(h.reads).toEqual([]);
    });

    it('a member in the case without gov:view opens the record: crumbs that open nothing, no sections, no bundle read', async () => {
        boot(`/?view=government&page=cases&case=${CASE}`);
        await screen.findByTestId('case-record');
        expect(where()).toBe(`government|cases|case=${CASE}`);
        expect(h.reads).toEqual([`gov_case&id=${CASE}`]);
        expect(h.refresh).not.toHaveBeenCalled();
        // The crumbs name where it lives and open nothing; no module sections are drawn.
        const bar = crumbsBar();
        expect(within(bar).getByText('Government')).toBeInTheDocument();
        expect(within(bar).getByText('Cases')).toBeInTheDocument();
        expect(within(bar).getByRole('heading', { name: 'Case 2026-04' })).toBeInTheDocument();
        expect(within(bar).queryByRole('button', { name: 'Government' })).toBeNull();
        expect(within(bar).queryByRole('button', { name: 'Cases' })).toBeNull();
        expect(document.querySelector('[data-module-sections]')).toBeNull();
        expect(screen.queryByRole('navigation', { name: 'Government' })).toBeNull();
        // The record's body is the kit's: the statement in turn, the awaiting row, the bench with its count.
        expect(screen.getByText('The order is unambiguous.')).toBeInTheDocument();
        expect(screen.getByText("Awaiting: the member's answer")).toBeInTheDocument();
        expect(screen.getByText('Drawn at random from 5 judges who can sit')).toBeInTheDocument();
    });

    it('a judgment opens the same way for a member without gov:view', async () => {
        boot(`/?view=government&page=judgments&judgment=${JUDGMENT}`);
        await screen.findByTestId('judgment-record');
        expect(screen.getByText('The order was not broken in the way alleged.')).toBeInTheDocument();
        expect(within(crumbsBar()).getByRole('heading', { name: 'Judgment 2026-04' })).toBeInTheDocument();
        expect(h.reads).toEqual([`gov_judgment&id=${JUDGMENT}`]);
    });

    it('nobody else: the read\'s ONE 404 is said in place, with no record and nowhere it sends them', async () => {
        h.answer = () => { throw gone(); };
        boot(`/?view=government&page=cases&case=${CASE}`);
        await screen.findByTestId('case-gone');
        expect(screen.getByText('That case could not be opened.')).toBeInTheDocument();
        expect(screen.queryByTestId('case-record')).toBeNull();
        expect(screen.queryByText(/salvage contract/)).toBeNull();
        expect(where()).toBe(`government|cases|case=${CASE}`);
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('without gov:view a Government address that names no case is refused; with Government off a case is too, unread', async () => {
        const first = boot('/?view=government&page=cases');
        await waitFor(() => expect(here()).not.toMatch(/government/));
        expect(screen.getByTestId('elsewhere')).toBeInTheDocument();
        first.unmount();
        h.enabled = false;
        boot(`/?view=government&page=cases&case=${CASE}`);
        await waitFor(() => expect(here()).not.toMatch(/government/));
        expect(screen.getByTestId('elsewhere')).toBeInTheDocument();
        expect(h.reads).toEqual([]);
    });
});

describe('a gov:view reader', () => {
    it('a case that is not there leaves for Cases with the notice, replaced; Cases says "none" only on a read that succeeded', async () => {
        h.perms = new Set(['gov:view']);
        h.answer = (subset: string) => {
            if (subset.startsWith('gov_case&')) throw gone();
            if (subset.startsWith('gov_cases&')) return { govCases: [], govCasesMeta: { complete: true }, govCasesNext: null, govCasesCounts: {} };
            throw Object.assign(new Error('unexpected'), { status: 500 });
        };
        boot(`/?view=government&page=cases&case=${CASE}`);
        await waitFor(() => expect(where()).toBe('government|cases|'));
        await waitFor(() => expect(here()).toBe('/?view=government&page=cases'));
        expect(h.toast).toHaveBeenCalledWith('That case could not be opened', expect.anything(), '', expect.objectContaining({ variant: 'warning' }));
        expect(await screen.findByTestId('justice-cases-empty')).toHaveTextContent('No cases have been heard yet.');
    });

    it('a list that could not be read says so (never "none"), with Try again', async () => {
        h.perms = new Set(['gov:view']);
        h.answer = () => { throw Object.assign(new Error('down'), { status: 503 }); };
        boot('/?view=government&page=judgments');
        await screen.findByTestId('justice-judgments-unavailable');
        expect(screen.queryByTestId('justice-judgments-empty')).toBeNull();
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });

    it('the relay: a list re-reads page 1 on any case or judgment change, ids or none', async () => {
        h.perms = new Set(['gov:view']);
        h.answer = (subset: string) => {
            if (subset.startsWith('gov_cases&')) return { govCases: [], govCasesMeta: { complete: true }, govCasesNext: null, govCasesCounts: {} };
            throw Object.assign(new Error('unexpected'), { status: 500 });
        };
        boot('/?view=government&page=cases');
        await screen.findByTestId('justice-cases-empty');
        const listReads = () => h.reads.filter((r) => r.startsWith('gov_cases&')).length;
        const before = listReads();
        await relay({ kind: 'case' });
        await waitFor(() => expect(listReads()).toBe(before + 1));
        await relay({ kind: 'judgment', id: JUDGMENT });
        await waitFor(() => expect(listReads()).toBe(before + 2));
        await relay({ kind: 'election', id: 3 });
        expect(listReads()).toBe(before + 2);
    });

    // A closed hearing's write relays no id, so a case record re-reads on that too (one read per open record).
    it('the relay: a record re-reads on a change naming its own id and on a case relay with no id, never on another case\'s', async () => {
        boot(`/?view=government&page=cases&case=${CASE}`);
        await screen.findByTestId('case-record');
        const recordReads = () => h.reads.filter((r) => r.startsWith(`gov_case&id=${CASE}`)).length;
        expect(recordReads()).toBe(1);
        await relay({ kind: 'case', id: '00000000-0000-4000-8000-000000000000' });
        expect(recordReads()).toBe(1);
        await relay({ kind: 'case' });
        await waitFor(() => expect(recordReads()).toBe(2));
        await relay({ kind: 'case', id: CASE });
        await waitFor(() => expect(recordReads()).toBe(3));
    });
});
