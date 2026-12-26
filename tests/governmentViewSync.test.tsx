import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { ElectionStatus, ElectionType, type GovernmentElection } from '../types';
import { toLocalDatetimeValue } from '../lib/time';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

// =============================================================================
// A background refetch never unmounts the Government tab
// =============================================================================
// Every ballot cast broadcasts `government_update`, and each member's view refetches. The view used
// to swap its whole content for a spinner while `isFetching.government` was true, which closed any
// open dialog, form or voting booth and threw away its input. The spinner is now for the first load
// only; a refetch shows in the header ("Syncing"; on a record page, its crumbs bar). This mounts the real GovernmentView and flips the
// fetch flag under an open dialog.

const h = vi.hoisted(() => ({
    fetching: {} as Record<string, boolean>,
    config: null as unknown,
    elections: [] as unknown[],
    perms: [] as string[],
    refresh: { fn: (): Promise<void> => Promise.resolve() },
    toast: vi.fn(),
    reads: [] as string[],
    row: null as unknown,
    record: null as unknown,
    hold: false,
    // The strict Overview read (the only one that may say "no government yet"); 'fail' answers a 500.
    overview: null as unknown,
}));

/** A gov_overview answer whose every block read, with this government (null: none). */
const META = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };
const overviewWith = (government: Record<string, unknown> | null, structure: unknown = undefined) => ({
    vacancies: { state: 'ok', data: { rows: [], meta: META } },
    termsEnding: { state: 'ok', data: { rows: [], meta: META } },
    stalledBills: { state: 'ok', data: { rows: [], meta: META } },
    elections: { state: 'ok', data: { awaitingCertification: { rows: [], meta: META }, flagged: { rows: [], meta: META } } },
    floor: { bills: { state: 'ok', data: 0 }, motions: { state: 'ok', data: 0 }, orders: { state: 'ok', data: 0 } },
    decided: { state: 'ok', data: [] },
    structure: structure ?? { state: 'ok', data: { government, branches: [], unbranched: [] } },
});

vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => (iso ? `T(${iso})` : '—'), {
        date: (iso?: string | null) => (iso ? `D(${iso})` : '—'),
        time: (iso?: string | null) => (iso ? `H(${iso})` : '—'),
        prefs: {},
    });
    return {
        useAuth: () => ({ currentUser: { id: 5, name: 'Officer Ada' }, hasPermission: (p: string) => h.perms.includes(p) }),
        useFormatDate: () => fmt,
    };
});
// The page's Syncing flag is its own read (contexts/useIsFetching), apart from useData().
vi.mock('../contexts/useIsFetching', () => ({ useIsFetching: (subset: string) => h.fetching[subset] === true }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ allUsers: [], rpcAction: async () => null }),
}));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentConfig: h.config,
        // The view's gate (Government's own switch): its sections are drawn for a viewer who may open it.
        governmentsFeatureConfig: { enabled: true },
        governmentBranches: [],
        governmentPositions: [],
        governmentPositionHolders: [],
        governmentElections: h.elections,
        governmentFloor: { elections: null, bills: null, motions: null },
        refreshGovernment: h.refresh.fn,
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: h.toast, confirm: async () => true }),
}));
// The Elections page reads its own list and an election its own strict record (gov_elections, gov_election).
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            if (subset.startsWith('gov_elections')) return { govElections: [h.row], govElectionsMeta: { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null }, govElectionsNext: null };
            if (subset.startsWith('gov_election&')) return h.hold ? new Promise(() => {}) : structuredClone(h.record);
            if (subset === 'gov_overview') {
                if (h.overview === 'fail') throw Object.assign(new Error('down'), { status: 500 });
                return structuredClone(h.overview);
            }
            throw Object.assign(new Error('unexpected'), { status: 500 });
        },
    },
}));
// The other tabs and the editor are not under test; they only need to mount.
vi.mock('../components/views/wiki/WikiEditor', () => ({ default: () => null }));
vi.mock('../components/views/government/GovernmentSetupWizard', () => ({ default: () => <div data-testid="setup-wizard" /> }));
vi.mock('../components/views/government/LegislationTab', () => ({ default: () => null }));
vi.mock('../components/views/government/LegislationDetailView', () => ({ default: () => null }));
vi.mock('../components/views/government/MotionsTab', () => ({ default: () => null }));
vi.mock('../components/views/government/OrdersTab', () => ({ default: () => null }));

const { default: GovernmentViewBody } = await import('../components/views/government/GovernmentView');
const { NavigationProvider } = await import('../contexts/NavigationContext');
const { SubsetWatchContext } = await import('../contexts/useWatchSubset');
// The view reads its page and record from the navigation (the address), so it mounts inside the provider.
const GovernmentView = () => <NavigationProvider><GovernmentViewBody /></NavigationProvider>;

const DAY = 24 * 3_600_000;
const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();

const election = (over: Partial<GovernmentElection> = {}): GovernmentElection => ({
    id: 1, organizationId: 'org-1', positionId: 3, title: 'Speaker election', electionType: ElectionType.SimpleMajority,
    status: ElectionStatus.Voting, minCandidates: 2, maxWinners: 1, allowRunoff: false, runoffTopN: 2,
    isByElection: false, createdById: 1, createdAt: inFuture(-10 * DAY), updatedAt: inFuture(-DAY),
    votingEnd: inFuture(DAY), candidates: [],
    ...over,
});

beforeEach(() => {
    const votingEnd = inFuture(DAY);
    h.reads = [];
    h.hold = false;
    h.row = { id: 1, title: 'Speaker election', status: 'Voting', electionType: 'SimpleMajority', office: null, isByElection: false, parentElectionId: null, candidacyStart: null, candidacyEnd: null, votingStart: null, votingEnd, countOutcome: null, flagReason: null, createdAt: inFuture(-DAY) };
    h.record = {
        election: { ...(h.row as object), description: null, minCandidates: 2, maxWinners: 1, minVoterTurnoutPct: null, minVoteThresholdPct: null, allowRunoff: false, runoffTopN: 2, remainingTermDays: null, createdBy: null, concludedAt: null, conclusionReason: null, certifiedAt: null, certifiedBy: null, countedAt: null, pollsClosedAt: null, votingOpenedAt: null, nominationsClosedAt: null, flaggedAt: null, candidacyOpenedAt: null, actors: { candidacyOpened: null, nominationsClosed: null, votingOpened: null, pollsClosed: null, ended: null }, parent: null, runoff: null },
        candidates: { state: 'ok', data: [] }, turnout: null, me: { hasVoted: false, sealed: false, mayProject: false },
    };
    h.fetching = {};
    h.config = { id: 1, name: 'The Assembly', governmentType: 'westminster' };
    h.elections = [election()];
    h.perms = ['gov:view', 'gov:electoral_officer'];
    h.refresh.fn = vi.fn(() => Promise.resolve());
    h.toast.mockReset();
});

describe('GovernmentView keeps its content mounted through a background refetch', () => {
    it('an officer\'s schedule field keeps the time typed (not yet sent) while the government data, and the record, are read again', async () => {
        const view = render(<GovernmentView />);
        // A section is a real link (its own address), so it opens in a new tab too.
        fireEvent.click(within(document.querySelector('[data-module-sections]') as HTMLElement).getByRole('link', { name: /Elections/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Speaker election' }));
        await screen.findByLabelText('Voting closes');
        const later = toLocalDatetimeValue(inFuture(3 * DAY));
        fireEvent.change(screen.getByLabelText('Voting closes'), { target: { value: later } });

        // The bundle refetches: the record page is not the bundle's, and keeps the field as typed.
        h.fetching = { government: true };
        view.rerender(<GovernmentView />);
        expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
        expect(screen.getByLabelText('Voting closes')).toHaveValue(later);

        // A change to this election: the record is read again in place ("Syncing" on its bar), the field untouched.
        h.hold = true;
        act(() => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'election', id: 1 } })); });
        expect(await screen.findByText('Syncing')).toBeInTheDocument();
        expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
        expect(screen.getByLabelText('Voting closes')).toHaveValue(later);

        h.fetching = { government: false };
        view.rerender(<GovernmentView />);
        expect(screen.getByLabelText('Voting closes')).toHaveValue(later);
    });

    it('a re-read that lands without the open election (a failed elections read is []) never ejects it', async () => {
        const view = render(<GovernmentView />);
        fireEvent.click(within(document.querySelector('[data-module-sections]') as HTMLElement).getByRole('link', { name: /Elections/ }));
        fireEvent.click(await screen.findByRole('button', { name: 'Speaker election' }));
        await screen.findByLabelText('Voting closes');
        const later = toLocalDatetimeValue(inFuture(3 * DAY));
        fireEvent.change(screen.getByLabelText('Voting closes'), { target: { value: later } });

        // The bundle's elections read failed: it lands as an empty list (getGovernmentState catches it to []).
        h.fetching = { government: true };
        view.rerender(<GovernmentView />);
        h.elections = [];
        h.fetching = { government: false };
        view.rerender(<GovernmentView />);
        await act(async () => { await Promise.resolve(); });

        // Still the record page and the field as typed; no "could not be opened" and no correction.
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Speaker election');
        expect(screen.getByLabelText('Voting closes')).toHaveValue(later);
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('the first load, before any government is known, shows the spinner and nothing else', () => {
        h.config = null;
        h.fetching = { government: true };
        render(<GovernmentView />);
        expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
        expect(screen.queryByTestId('setup-wizard')).toBeNull();
        expect(screen.queryByText('No government yet.')).toBeNull();
    });

    it('once the first load finds no government, the member is told so, in the module frame and with no pointer elsewhere', async () => {
        h.config = null;
        h.fetching = { government: false };
        h.perms = ['gov:view'];
        h.overview = overviewWith(null);
        render(<GovernmentView />);
        expect(await screen.findByTestId('government-none')).toHaveTextContent(/^No government yet\.\s*A government administrator sets it up\./);
        // The page still says where you are (the crumbs-only bar), and sends nobody to the admin panel: founding is here.
        expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Government')).toBeInTheDocument();
        expect(screen.queryByText(/admin panel/i)).toBeNull();
        expect(screen.queryByTestId('setup-wizard')).toBeNull();
    });

    it('gov:admin founds the government here, in the same frame', async () => {
        h.config = null;
        h.fetching = { government: false };
        h.perms = ['gov:view', 'gov:admin'];
        h.overview = overviewWith(null);
        render(<GovernmentView />);
        expect(await screen.findByTestId('setup-wizard')).toBeInTheDocument();
        expect(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByText('Government')).toBeInTheDocument();
    });

    it('A bundle that found nothing is not "no government": a strict read that failed says so, never the wizard', async () => {
        h.config = null;
        h.fetching = { government: false };
        h.perms = ['gov:view', 'gov:admin'];
        for (const failure of ['fail', overviewWith(null, { state: 'unavailable' })]) {
            h.overview = failure;
            const { unmount } = render(<GovernmentView />);
            expect(await screen.findByTestId('government-unreadable')).toHaveTextContent("Government couldn't be read.");
            expect(screen.queryByTestId('setup-wizard')).toBeNull();
            expect(screen.queryByTestId('government-none')).toBeNull();
            unmount();
        }
    });

    it('When the bundle found nothing but the strict read finds a government, the module opens as usual', async () => {
        h.config = null;
        h.fetching = { government: false };
        h.perms = ['gov:view', 'gov:admin'];
        h.overview = overviewWith({ name: 'The Assembly', description: null, type: 'westminster', foundedAt: '2025-03-01T00:00:00Z' });
        render(<GovernmentView />);
        expect(await screen.findByTestId('government-identity')).toHaveTextContent('The Assembly');
        expect(screen.queryByTestId('setup-wizard')).toBeNull();
        expect(document.querySelector('[data-module-sections]')).not.toBeNull();
    });

    it('The strict read decides only once the bundle\'s own read has settled, and asks once (sent beside the bundle)', async () => {
        h.config = null;
        h.fetching = { government: false };
        h.perms = ['gov:view'];
        h.overview = overviewWith(null);
        let settle: () => void = () => undefined;
        h.refresh.fn = vi.fn(() => new Promise<void>((resolve) => { settle = resolve; }));
        render(<GovernmentView />);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        // The Overview's read goes out with the bundle's (one wave), but nothing is drawn from it until the bundle has
        // settled.
        expect(h.refresh.fn).toHaveBeenCalledTimes(1);
        expect(h.reads.filter((s) => s === 'gov_overview')).toHaveLength(1);
        expect(screen.queryByTestId('government-none')).toBeNull();
        await act(async () => { settle(); });
        expect(await screen.findByTestId('government-none')).toBeInTheDocument();
        // The none-check took the read already sent: asked once.
        expect(h.reads.filter((s) => s === 'gov_overview')).toHaveLength(1);
    });

    it('A viewer who cannot open Government never asks the strict read (no refused read behind the refusal)', async () => {
        h.config = null;
        h.fetching = { government: false };
        h.perms = [];
        h.overview = overviewWith(null);
        render(<GovernmentView />);
        expect(await screen.findByTestId('government-refused')).toHaveTextContent("You can't open Government.");
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(h.reads).not.toContain('gov_overview');
    });
});

// The page holds a watch on the government bundle while it is open, so a signal re-reads it only then.
describe('GovernmentView watches the government bundle while open', () => {
    it('holds the watch while mounted and lets it go when it leaves', async () => {
        const held = new Map<string, number>();
        const watch = vi.fn((subset: string) => {
            held.set(subset, (held.get(subset) ?? 0) + 1);
            return () => { held.set(subset, (held.get(subset) ?? 0) - 1); };
        });
        const heldNow = () => [...held].filter(([, n]) => n > 0).map(([k]) => k).sort();
        const view = render(<SubsetWatchContext value={watch}><GovernmentView /></SubsetWatchContext>);
        await waitFor(() => expect(heldNow()).toEqual(['government']));
        view.unmount();
        expect(heldNow()).toEqual([]);
    });
});
