import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';

// =============================================================================
// The Legislation and Motions list bodies inside the Government shell.
//   - Bills and the Statute book never list the same bill: each reads its own server list (gov_bills: in passage or did
//     not pass; gov_statutes: what passed and what became of it), and its quick row offers only its own statuses;
//   - each list says it could not be read (never "nothing here"), and says "nothing here" only when the read succeeded;
//   - inside the shell a body draws no title row and no create verb of its own: it says its gate to the shell, and the
//     shell's verb opens the body's own dialog, only for a viewer the body lets through; the statute book never opens one.
// =============================================================================

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    positions: [] as unknown[],
    holders: [] as unknown[],
    subsets: {} as Record<string, unknown>,
    asked: [] as string[],
}));

vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => (iso ? `T(${iso})` : ''), { date: (iso?: string | null) => (iso ? `D(${iso})` : ''), time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 5 }, hasPermission: (p: string) => h.perms.has(p) }), useFormatDate: () => fmt };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn(async () => null), units: [] }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentPositions: h.positions, governmentPositionHolders: h.holders, governmentElections: [], refreshGovernment: vi.fn() }),
}));
vi.mock('../components/views/wiki/WikiEditor', () => ({ default: () => null }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.asked.push(subset);
            const key = Object.keys(h.subsets).find((k) => subset.startsWith(k));
            if (!key) throw Object.assign(new Error('not here'), { status: 500 });
            const v = h.subsets[key];
            if (v instanceof Error) throw v;
            return JSON.parse(JSON.stringify(v));
        },
    },
}));

import LegislationTab from '../components/views/government/LegislationTab';
import MotionsTab from '../components/views/government/MotionsTab';
import ElectionsTab from '../components/views/government/ElectionsTab';

const meta = (n: number) => ({ cap: 25, returned: n, saturated: false, oldestIncludedAt: null });
const bill = (id: number, status: string) => ({
    id, title: `${status} bill`, summary: null, status, author: { id: 9, name: 'Ada', avatarUrl: null }, sponsorOffice: null, isConstitutionalAmendment: false,
    votingStart: null, votingEnd: null, tally: { for: 0, against: 0, abstain: 0 }, stalled: false, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
});
const act = (id: number, status: string) => ({
    id, title: `${status} act`, summary: null, status, passedAt: '2026-09-01T00:00:00Z', repealedAt: status === 'Repealed' ? '2026-09-20T00:00:00Z' : null,
    repealedByBillId: null, parentBillId: null, parentAction: null, isConstitutionalAmendment: false, repealedBy: null, repealReason: null,
});
const quickLabels = (name: string) => within(screen.getAllByRole('group', { name })[0]).getAllByRole('button').map((r) => (r.textContent ?? '').trim());

beforeEach(() => {
    h.perms = new Set(['gov:view']);
    h.positions = [];
    h.holders = [];
    h.asked = [];
    h.subsets = {
        'gov_bills&': { govBills: ['Draft', 'Proposed', 'Voting', 'Failed'].map((s, i) => bill(i + 1, s)), govBillsMeta: meta(4), govBillsNext: null },
        'gov_statutes&': { govStatutes: ['Passed', 'Repealed', 'Amended'].map((s, i) => act(i + 10, s)), govStatutesMeta: meta(3), govStatutesNext: null },
        'gov_motions&': { govMotions: [], govMotionsMeta: meta(0), govMotionsNext: null },
        'gov_elections&': { govElections: [], govElectionsMeta: meta(0), govElectionsNext: null },
    };
});

describe('Bills and the Statute book', () => {
    it('never list the same bill: each reads its own list and offers only its own stages', async () => {
        const a = render(<LegislationTab scope="bills" embedded onViewLegislation={() => {}} />);
        expect(await screen.findByText('Draft bill')).toBeInTheDocument();
        expect(h.asked.at(-1)).toMatch(/^gov_bills&limit=\d+$/);
        expect(screen.queryByText('Passed act')).toBeNull();
        // "Your drafts" is a proposer's pill: a member with no proposing seat drafts nothing new, so it is not offered.
        expect(quickLabels('Filter by stage')).toEqual(['All', 'On the floor', 'Voting', 'Did not pass']);
        a.unmount();
        h.positions = [{ id: 1, name: 'Assembly seat', canProposeLegislation: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 1, endedAt: null, termEndsAt: null }];
        const b = render(<LegislationTab scope="bills" embedded onViewLegislation={() => {}} />);
        await screen.findByText('Draft bill');
        expect(quickLabels('Filter by stage')).toEqual(['All', 'Your drafts', 'On the floor', 'Voting', 'Did not pass']);
        b.unmount();
        render(<LegislationTab scope="statute" embedded onViewLegislation={() => {}} />);
        expect(await screen.findByText('Passed act')).toBeInTheDocument();
        expect(h.asked.at(-1)).toMatch(/^gov_statutes&limit=\d+$/);
        expect(screen.queryByText('Draft bill')).toBeNull();
        expect(quickLabels('Filter by standing')).toEqual(['All', 'In force', 'Repealed']);
    });

    it('a repealed act is struck through on the statute book (on the title itself), with its reason or "No reason was recorded."', async () => {
        render(<LegislationTab scope="statute" embedded onViewLegislation={() => {}} />);
        const title = await screen.findByText('Repealed act');
        // The strike sits on the title's own button: an inline-block never takes its heading's decoration.
        expect(title.className).toMatch(/line-through/);
        expect(title.tagName).toBe('BUTTON');
        expect(screen.getByTestId('statute-repeal-reason')).toHaveTextContent('No reason was recorded.');
        expect(screen.getByText('Passed act').className).not.toMatch(/line-through/);
        // The book's own standing: a passed act reads In force, one dot chip, as its quick row says.
        const passed = screen.getAllByTestId('statute-row').find((r) => r.getAttribute('data-status') === 'Passed') as HTMLElement;
        expect(within(passed).getByText('In force')).toBeInTheDocument();
    });

    it('an act a passed bill repealed names that bill and claims no missing reason (023 writes none there)', async () => {
        h.subsets['gov_statutes&'] = {
            govStatutes: [{ ...act(10, 'Repealed'), repealedBy: { id: 11, title: 'Salvage Act 2' }, repealReason: null }, { ...act(12, 'Repealed'), repealReason: 'Obsolete.' }],
            govStatutesMeta: meta(2), govStatutesNext: null,
        };
        render(<LegislationTab scope="statute" embedded onViewLegislation={() => {}} />);
        const rows = await screen.findAllByTestId('statute-repealed');
        expect(rows[0]).toHaveTextContent('by Salvage Act 2.');
        expect(rows[0]).not.toHaveTextContent('No reason was recorded.');
        expect(within(rows[1]).getByTestId('statute-repeal-reason')).toHaveTextContent('“Obsolete.”');
    });

    it('a list that read nothing says so; one that could not be read says that instead, with Try again', async () => {
        h.subsets['gov_bills&'] = { govBills: [], govBillsMeta: meta(0), govBillsNext: null };
        const a = render(<LegislationTab scope="bills" embedded onViewLegislation={() => {}} />);
        expect(await screen.findByTestId('legislation-empty')).toHaveTextContent('No bills yet.');
        a.unmount();
        h.subsets['gov_bills&'] = Object.assign(new Error('down'), { status: 500 });
        render(<LegislationTab scope="bills" embedded onViewLegislation={() => {}} />);
        expect(await screen.findByTestId('legislation-unavailable')).toHaveTextContent("Couldn't read the bills.");
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(screen.queryByTestId('legislation-empty')).toBeNull();
    });

    it('a page answered in another shape is a failed read, never an empty list', async () => {
        h.subsets['gov_bills&'] = { govBills: [{ nope: true }], govBillsMeta: meta(1), govBillsNext: null };
        render(<LegislationTab scope="bills" embedded onViewLegislation={() => {}} />);
        expect(await screen.findByTestId('legislation-unavailable')).toBeInTheDocument();
    });
});

// The quick row's counts are the server's exact head counts from the first page; a pill sums its statuses, a count that
// could not be read draws no number (never a 0), and a page with none draws none.
describe('the quick-row counts', () => {
    const pill = (group: string, label: string) => within(screen.getAllByRole('group', { name: group })[0]).getByRole('button', { name: new RegExp(`^${label}`) });
    const countOf = (group: string, label: string) => (pill(group, label).textContent ?? '').replace(label, '').trim();

    it('Bills: All, each pill the sum of its stages; a stage unread leaves its pill without a number', async () => {
        h.positions = [{ id: 3, canProposeLegislation: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 3, startedAt: '2026-01-01T00:00:00Z', endedAt: null, termEndsAt: null }];
        h.subsets['gov_bills&'] = {
            ...(h.subsets['gov_bills&'] as object),
            govBillsCounts: { all: 12, byStatus: { Draft: 1, Proposed: 2, Debate: 3, Voting: 4, Failed: null, Vetoed: 1 } },
        };
        render(<LegislationTab scope="bills" embedded onViewLegislation={() => {}} />);
        await screen.findByText('Voting bill');
        expect(countOf('Filter by stage', 'All')).toBe('12');
        expect(countOf('Filter by stage', 'Your drafts')).toBe('1');
        expect(countOf('Filter by stage', 'On the floor')).toBe('5');
        expect(countOf('Filter by stage', 'Voting')).toBe('4');
        expect(countOf('Filter by stage', 'Did not pass')).toBe('');
    });

    it('Elections: the stage row counted the same way; a first page with no counts draws none', async () => {
        h.subsets['gov_elections&'] = { govElections: [], govElectionsMeta: meta(0), govElectionsNext: null, govElectionsCounts: { all: 9, byStatus: { Draft: 1, Candidacy: 1, Voting: 2, Counting: 0, Counted: 1, Concluded: 3, Void: 0, Cancelled: 1, Runoff: 0 } } };
        const a = render(<ElectionsTab embedded onViewElection={() => {}} />);
        await waitFor(() => expect(countOf('Filter by stage', 'All')).toBe('9'));
        expect(countOf('Filter by stage', 'Nominations')).toBe('2');
        expect(countOf('Filter by stage', 'To certify')).toBe('1');
        expect(countOf('Filter by stage', 'Decided')).toBe('4');
        a.unmount();
        h.subsets['gov_elections&'] = { govElections: [], govElectionsMeta: meta(0), govElectionsNext: null };
        render(<ElectionsTab embedded onViewElection={() => {}} />);
        await screen.findByTestId('elections-empty');
        expect(countOf('Filter by stage', 'All')).toBe('');
    });
});

describe('inside the shell', () => {
    it('a body draws no title row and no verb of its own, and says its gate', async () => {
        h.perms = new Set(['gov:view', 'gov:manage', 'gov:electoral_officer']);
        const motions = vi.fn();
        const a = render(<MotionsTab embedded onCanCreate={motions} />);
        await waitFor(() => expect(motions).toHaveBeenLastCalledWith(true));
        expect(screen.queryByRole('heading', { name: 'Motions' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Raise a motion' })).toBeNull();
        a.unmount();
        const elections = vi.fn();
        render(<ElectionsTab embedded onViewElection={() => {}} onCanCreate={elections} />);
        await waitFor(() => expect(elections).toHaveBeenLastCalledWith(true));
        expect(screen.queryByRole('heading', { name: 'Elections' })).toBeNull();
    });

    it('the shell\'s verb opens the body\'s own dialog, only for a viewer the body lets through', async () => {
        h.perms = new Set(['gov:view']);
        const gate = vi.fn();
        const a = render(<MotionsTab embedded createOpen onCanCreate={gate} />);
        await waitFor(() => expect(gate).toHaveBeenLastCalledWith(false));
        expect(screen.queryByTestId('motion-editor')).toBeNull();
        a.unmount();
        h.perms = new Set(['gov:view', 'gov:manage']);
        render(<MotionsTab embedded createOpen />);
        expect(await screen.findByTestId('motion-editor')).toBeInTheDocument();
    });

    it('a proposing seat drafts a bill from Bills; the statute book never opens the editor', async () => {
        h.positions = [{ id: 3, name: 'Senate', canProposeLegislation: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 3, startedAt: '2026-01-01T00:00:00Z', endedAt: null, termEndsAt: null }];
        const bills = vi.fn();
        const a = render(<LegislationTab scope="bills" embedded createOpen onViewLegislation={() => {}} onCanCreate={bills} />);
        await waitFor(() => expect(bills).toHaveBeenLastCalledWith(true));
        expect(await screen.findByTestId('bill-editor')).toBeInTheDocument();
        a.unmount();
        const statute = vi.fn();
        render(<LegislationTab scope="statute" embedded createOpen onViewLegislation={() => {}} onCanCreate={statute} />);
        await waitFor(() => expect(statute).toHaveBeenLastCalledWith(false));
        expect(screen.queryByTestId('bill-editor')).toBeNull();
    });

    it('a member with no live proposing seat (a lapsed one included) is never offered the editor', async () => {
        h.positions = [{ id: 3, name: 'Senate', canProposeLegislation: true }];
        h.holders = [{ id: 1, userId: 5, positionId: 3, startedAt: '2026-01-01T00:00:00Z', endedAt: null, termEndsAt: '2026-02-01T00:00:00Z' }];
        const bills = vi.fn();
        render(<LegislationTab scope="bills" embedded createOpen onViewLegislation={() => {}} onCanCreate={bills} />);
        await waitFor(() => expect(bills).toHaveBeenLastCalledWith(false));
        expect(screen.queryByTestId('bill-editor')).toBeNull();
    });
});
