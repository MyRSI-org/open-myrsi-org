import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { INBOX_REFRESH_EVENT } from '../lib/inboxRefresh';
import { GOVERNMENT_UPDATE_EVENT } from '../lib/governmentRealtime';

// =============================================================================
// The record pages: a bill, a motion, a standing order, each read from its own strict record
// =============================================================================
//   - a bill: the division by seat with empty seats drawn, votes from seats since left said so; the honest limit; the
//     veto and the repeal with their reasons (023: "No reason was recorded" for a legacy repeal); the amend and repeal
//     chain, each act linked and struck when repealed; every verb on its own gate (veto 2: a Draft is proposed by its
//     AUTHOR alone, from a live proposing seat); casting resolves the owed vote quietly (the tab asks for its inbox).
//   - a motion: a secret one shows no tally and no choice until decided, whatever a response carried;
//   - an order: "Applies to" from its scope; revoke only for its author in the office, the office's issuing holder, or
//     gov:admin, never gov:manage; the revoke's reason on the record;
//   - each: ONE 404 leaves; any other failure is said in place; a failed re-read keeps the record and says so.
// =============================================================================

const h = vi.hoisted(() => ({
    me: 5,
    perms: new Set<string>(['gov:view', 'gov:participate']),
    positions: [] as unknown[],
    holders: [] as unknown[],
    subsets: {} as Record<string, unknown>,
    units: [] as Array<{ id: number; name: string; parentUnitId: number | null }>,
    rpc: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
    toast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown): Promise<boolean> => true),
}));

const fmt = Object.assign((iso?: string | null) => (iso ? `T(${iso.slice(0, 10)})` : ''), { date: (iso?: string | null) => (iso ? `D(${iso.slice(0, 10)})` : ''), time: () => '', prefs: {} });
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: h.me, name: 'Me' }, hasPermission: (p: string) => h.perms.has(p) }),
    useFormatDate: () => fmt,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, units: h.units }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({ governmentPositions: h.positions, governmentPositionHolders: h.holders, refreshGovernment: async () => undefined }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));
vi.mock('../components/views/wiki/WikiEditor', () => ({ default: () => null }));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            const key = Object.keys(h.subsets).find((k) => subset.startsWith(k));
            if (!key) throw Object.assign(new Error('not here'), { status: 500 });
            const v = h.subsets[key];
            if (v instanceof Error) throw v;
            if (v instanceof Promise) return v;
            return JSON.parse(JSON.stringify(v));
        },
    },
}));

const { default: BillRecordPage } = await import('../components/views/government/legislation/BillRecordPage');
const { default: MotionRecordPage } = await import('../components/views/government/motions/MotionRecordPage');
const { default: OrderRecordPage } = await import('../components/views/government/orders/OrderRecordPage');

const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const office = (id: number, name: string) => ({ id, name, abolished: false });
const SENATE = 10;
const PRESIDENT = 20;
const live = (positionId: number, userId = 5) => ({ id: positionId * 100 + userId, userId, positionId, startedAt: '2026-01-01T00:00:00Z', endedAt: null, termEndsAt: null });
const POSITIONS = [
    { id: SENATE, name: 'Assembly seat', canProposeLegislation: true, canVoteLegislation: true, canVetoLegislation: false, canIssueOrders: false },
    { id: PRESIDENT, name: 'Director', canProposeLegislation: false, canVoteLegislation: false, canVetoLegislation: true, canIssueOrders: true },
];

const billRecord = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    bill: {
        id: 7, title: 'Salvage Rights Bill', summary: 'How salvage is divided.', status: 'Voting', author: person(2, 'CPO Okonkwo'), sponsorOffice: office(SENATE, 'Assembly seat'),
        isConstitutionalAmendment: false, votingStart: '2026-09-30T00:00:00Z', votingEnd: null, tally: { for: 2, against: 1, abstain: 0 }, stalled: false,
        createdAt: '2026-09-20T00:00:00Z', updatedAt: '2026-09-30T00:00:00Z', body: { type: 'doc' }, parentBillId: null, parentAction: null,
        passedAt: null, vetoedAt: null, vetoedBy: null, vetoReason: null, repealedAt: null, repealedByBillId: null, stalledFlaggedAt: null,
        repealedBy: null, repealReason: null, ...over,
    },
    parent: null,
    children: { state: 'ok', data: [] },
    comments: { state: 'ok', data: { rows: [{ id: 1, person: person(3, 'A. Kraus'), content: 'Thirty is too low.', createdAt: '2026-09-25T00:00:00Z' }], meta: { cap: 200, returned: 1, saturated: false, oldestIncludedAt: null } } },
    division: {
        state: 'ok',
        data: {
            seats: [
                { office: office(SENATE, 'Assembly seat'), holder: person(2, 'CPO Okonkwo'), vote: 'for' },
                { office: office(SENATE, 'Assembly seat'), holder: person(5, 'Me'), vote: null },
                { office: office(SENATE, 'Assembly seat'), holder: null, vote: null },
            ],
            formerSeats: [{ office: office(SENATE, 'Assembly seat'), person: person(8, 'Gone Member'), vote: 'against' }],
        },
    },
    ...extra,
});
/** The kit Modal is a real form; a submit button submits it (jsdom does not submit on a click). */
const submit = (testId: string) => { const form = screen.getByTestId(testId).closest('form'); if (!form) throw new Error('no form'); fireEvent.submit(form); };
const billPage = (onGone = vi.fn()) => {
    render(<BillRecordPage billId={7} crumbs={[{ label: 'Government' }, { label: 'Bills' }]} icon="fa-landmark" bodyClassName="" onGone={onGone} onOpenBill={() => undefined} />);
    return onGone;
};

beforeEach(() => {
    h.me = 5;
    h.perms = new Set(['gov:view', 'gov:participate']);
    h.positions = POSITIONS;
    h.holders = [];
    h.subsets = {};
    h.units = [];
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => ({}));
    h.toast.mockReset();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
});
afterEach(cleanup);

describe('a bill\'s record (1i)', () => {
    it('the division draws every seat, the empty one included, and lists a vote counted from a seat since left', async () => {
        h.subsets = { 'gov_bill&': billRecord() };
        billPage();
        const division = await screen.findByTestId('bill-division');
        const cells = [...division.querySelectorAll('[data-cell]')].map((c) => c.getAttribute('data-cell'));
        expect(cells).toEqual(['for', 'not_voted', 'vacant']);
        expect(within(division).getByText('Nobody in the seat')).toBeInTheDocument();
        expect(within(screen.getByTestId('bill-former-seats')).getByText('Gone Member')).toBeInTheDocument();
        expect(within(division).getByText('By seat, in public')).toBeInTheDocument();
    });

    it('the division runs across the page above the bill and the rail; on a phone it follows Your vote (GovChamberVote)', async () => {
        h.holders = [live(SENATE)];
        h.subsets = { 'gov_bill&': billRecord() };
        billPage();
        const division = await screen.findByTestId('bill-division');
        const record = screen.getByTestId('bill-record');
        const lead = await screen.findByTestId('bill-lead');
        // Its own row of the record's grid, both columns wide: never inside the bill's column beside the rail.
        expect(record).toHaveAttribute('data-rail');
        expect(division.parentElement).toBe(record);
        expect(division.className.split(/\s+/)).toEqual(expect.arrayContaining(['lg:col-span-2', 'lg:row-start-1']));
        expect(lead.className.split(/\s+/)).toContain('lg:row-start-2');
        // In the page's order: Your vote, then the division, then the bill's text.
        expect(lead.compareDocumentPosition(division) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(division.compareDocumentPosition(screen.getByTestId('bill-title')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('says the honest limit: the app keeps the act on the record and does not enforce it', async () => {
        h.subsets = { 'gov_bill&': billRecord() };
        billPage();
        expect(await screen.findByTestId('bill-limit')).toHaveTextContent('The app keeps this act on the record and does not enforce it.');
    });

    it('says the limit only of an act or a bill that may become one: never of one that fell or was repealed', async () => {
        h.subsets = { 'gov_bill&': billRecord({ status: 'Failed' }, { division: { state: 'ok', data: { seats: [], formerSeats: [] } } }) };
        billPage();
        await screen.findByTestId('bill-record');
        expect(screen.queryByTestId('bill-limit')).toBeNull();
        // Nothing sits in the rail for this reader, so the record is one column.
        expect(screen.getByTestId('bill-record')).not.toHaveAttribute('data-rail');
    });

    it('a bill that can still pass says, in one line, who may veto it; a decided one does not', async () => {
        h.positions = [...POSITIONS];
        h.subsets = { 'gov_bill&': billRecord() };
        const a = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
        expect(await screen.findByTestId('bill-veto-line')).toHaveTextContent('If it passes, Director may veto it.');
        a.unmount();
        h.subsets = { 'gov_bill&': billRecord({ status: 'Passed' }) };
        billPage();
        await screen.findByTestId('bill-record');
        expect(screen.queryByTestId('bill-veto-line')).toBeNull();
    });

    it('a stalled vote is ONE chip on the bar with its real days ("Voting · stalled 16 days"), and the record says the same days', async () => {
        const start = new Date(Date.now() - 16 * 86_400_000 - 3_600_000).toISOString();
        h.subsets = { 'gov_bill&': billRecord({ stalled: true, votingStart: start }) };
        billPage();
        const chip = await screen.findByTestId('government-record-status');
        expect(chip).toHaveAttribute('data-status', 'Voting');
        expect(screen.getByTestId('bill-stalled')).toHaveTextContent('· stalled 16 days');
        expect(screen.getByTestId('bill-stalled-line')).toHaveTextContent('In voting for 16 days.');
    });

    it('a record page has ONE status chip, the bar\'s, a registered word; the passage rail counts the seats that have voted', async () => {
        h.subsets = { 'gov_bill&': billRecord() };
        billPage();
        const chip = await screen.findByTestId('government-record-status');
        expect(chip).toHaveAttribute('data-status', 'Voting');
        expect(screen.getAllByTestId('government-record-status')).toHaveLength(1);
        expect(screen.getByTestId('bill-passage')).toHaveTextContent('1 of 3');
    });

    it('a veto carries its reason, signed', async () => {
        h.subsets = { 'gov_bill&': billRecord({ status: 'Vetoed', vetoedAt: '2026-10-01T00:00:00Z', vetoedBy: person(6, 'Cdr Vale'), vetoReason: 'Thirty is too generous.' }, { division: { state: 'ok', data: { seats: [], formerSeats: [] } } }) };
        billPage();
        const veto = await screen.findByTestId('bill-veto');
        expect(veto).toHaveTextContent('Vetoed by');
        expect(veto).toHaveTextContent('Cdr Vale');
        expect(screen.getByTestId('bill-veto-reason')).toHaveTextContent('“Thirty is too generous.”');
    });

    it('a repeal names its act and its reason; a legacy repeal reads "No reason was recorded."; an unread reason says nothing', async () => {
        h.subsets = { 'gov_bill&': billRecord({ status: 'Repealed', repealedAt: '2026-10-02T00:00:00Z', repealedBy: { id: 9, title: 'Salvage Act 2' }, repealReason: 'Replaced.' }) };
        const a = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
        expect(await screen.findByTestId('bill-repeal')).toHaveTextContent('Repealed D(2026-10-02) by Salvage Act 2');
        expect(screen.getByTestId('bill-repeal-reason')).toHaveTextContent('“Replaced.”');
        expect(screen.getByTestId('bill-title').className).toMatch(/line-through/);
        a.unmount();
        h.subsets = { 'gov_bill&': billRecord({ status: 'Repealed', repealedAt: '2026-10-02T00:00:00Z', repealReason: null }) };
        const b = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
        expect(await screen.findByTestId('bill-repeal-reason')).toHaveTextContent('No reason was recorded.');
        expect(screen.getByTestId('bill-repeal')).not.toHaveTextContent('struck through');
        b.unmount();
        // Repealed by a passed bill: the bill is named and is the reason (023 writes none there): no "No reason was recorded."
        h.subsets = { 'gov_bill&': billRecord({ status: 'Repealed', repealedAt: '2026-10-02T00:00:00Z', repealedBy: { id: 9, title: 'Salvage Act 2' }, repealReason: null }) };
        const c = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
        expect(await screen.findByTestId('bill-repeal')).toHaveTextContent('by Salvage Act 2.');
        expect(screen.queryByTestId('bill-repeal-reason')).toBeNull();
        c.unmount();
        const { repealReason: _r, ...noReason } = billRecord({ status: 'Repealed', repealedAt: '2026-10-02T00:00:00Z' }).bill;
        h.subsets = { 'gov_bill&': { ...billRecord(), bill: noReason } };
        render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
        await screen.findByTestId('bill-repeal');
        expect(screen.queryByTestId('bill-repeal-reason')).toBeNull();
    });

    it('the chain: the act it names and the bills that name it, each linked, a repealed one struck with its reason', async () => {
        const onOpenBill = vi.fn();
        h.subsets = {
            'gov_bill&': billRecord({ status: 'Passed', parentBillId: 3, parentAction: 'repeals' }, {
                parent: { id: 3, title: 'Old Tax Act', status: 'Repealed', repealedAt: '2026-10-02T00:00:00Z', repealReason: null },
                children: { state: 'ok', data: [{ id: 11, title: 'Salvage Amendment', status: 'Passed', action: 'amends', repealedAt: null, repealReason: null }] },
            }),
        };
        render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={onOpenBill} />);
        const parent = await screen.findByTestId('bill-chain-parent');
        expect(parent).toHaveTextContent('Repeals');
        expect(within(parent).getByRole('button', { name: 'Old Tax Act' }).className).toMatch(/line-through/);
        // This bill repealed it by passing: it is the reason, so no "No reason was recorded." is claimed.
        expect(screen.getByTestId('bill-chain-parent-repeal')).toHaveTextContent('Repealed D(2026-10-02).');
        expect(screen.getByTestId('bill-chain-parent-repeal')).not.toHaveTextContent('No reason was recorded.');
        const child = screen.getByTestId('bill-chain-child');
        expect(child).toHaveTextContent('Amended by');
        fireEvent.click(within(child).getByRole('button', { name: 'Salvage Amendment' }));
        expect(onOpenBill).toHaveBeenCalledWith(11);
    });

    it('the chain never says "No reason was recorded." beside an act a bill repealed (a child, or a parent another bill repealed)', async () => {
        const repealedOn = '2026-09-20T00:00:00Z';
        h.subsets = {
            'gov_bill&': billRecord({ status: 'Passed', parentBillId: 3, parentAction: 'amends' }, {
                // The parent was repealed by ANOTHER bill (this one only amends it): 023 keeps no reason there.
                parent: { id: 3, title: 'Old Tax Act', status: 'Repealed', repealedAt: repealedOn, repealedByBill: true, repealReason: null },
                children: {
                    state: 'ok',
                    data: [
                        // A child act a later bill repealed: no reason by design.
                        { id: 11, title: 'Salvage Amendment', status: 'Repealed', action: 'amends', repealedAt: repealedOn, repealedByBill: true, repealReason: null },
                        // None was recorded, and it says so.
                        { id: 12, title: 'Dock Amendment', status: 'Repealed', action: 'amends', repealedAt: repealedOn, repealedByBill: false, repealReason: null },
                    ],
                },
            }),
        };
        billPage();
        const parentLine = await screen.findByTestId('bill-chain-parent-repeal');
        expect(parentLine).toHaveTextContent('Repealed D(2026-09-20).');
        expect(parentLine).not.toHaveTextContent('No reason was recorded.');
        const [byBill, direct] = screen.getAllByTestId('bill-chain-child-repeal');
        expect(byBill).toHaveTextContent('Repealed D(2026-09-20).');
        expect(byBill).not.toHaveTextContent('No reason was recorded.');
        expect(direct).toHaveTextContent('No reason was recorded.');
    });

    it('the parent\'s word follows the bill: would while in passage, sought once it fell, done once it passed', async () => {
        const parent = { id: 3, title: 'Old Tax Act', status: 'Passed', repealedAt: null, repealReason: null };
        for (const [status, word] of [['Voting', 'Would amend'], ['Vetoed', 'Sought to amend'], ['Failed', 'Sought to amend'], ['Passed', 'Amends']] as const) {
            h.subsets = { 'gov_bill&': billRecord({ status, parentBillId: 3, parentAction: 'amends' }, { parent }) };
            const r = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
            expect(await screen.findByTestId('bill-chain-parent')).toHaveTextContent(word);
            r.unmount();
        }
    });

    it('a chain that could not be read says so; an act with no chain draws none', async () => {
        h.subsets = { 'gov_bill&': billRecord({}, { children: { state: 'unavailable' } }) };
        billPage();
        expect(await screen.findByTestId('bill-chain')).toHaveTextContent("couldn't be read");
    });

    describe('the verbs, each on its own gate (hidden, never greyed)', () => {
        const draft = () => billRecord({ status: 'Draft', author: person(5, 'Me'), votingStart: null }, { division: null });

        it('the author of a Draft in a live proposing seat edits and proposes it', async () => {
            h.holders = [live(SENATE)];
            h.subsets = { 'gov_bill&': draft() };
            billPage();
            expect(await screen.findByTestId('bill-propose')).toBeInTheDocument();
            expect(screen.getByTestId('bill-edit')).toBeInTheDocument();
            fireEvent.click(screen.getByTestId('bill-propose'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:propose_legislation', { legislationId: 7 }));
        });

        it('an edit sends the sponsor ONLY when changed: a draft whose sponsor its author no longer holds still saves, and can be cleared', async () => {
            // The author's term ended: no live seat, the draft still names Assembly seat. The server checks a NAMED sponsor
            // against the author's live seats, so resending the stored one would refuse every save (a 403).
            h.subsets = { 'gov_bill&': draft() };
            billPage();
            fireEvent.click(await screen.findByTestId('bill-edit'));
            const sponsor = await screen.findByTestId('bill-editor-sponsor');
            expect((sponsor as HTMLSelectElement).value).toBe(String(SENATE));
            expect(within(sponsor).getAllByRole('option').map((o) => o.textContent)).toEqual(['None', 'Assembly seat']);
            submit('bill-editor');
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:update_legislation', expect.anything()));
            const sent = (h.rpc.mock.calls.find((c) => c[0] === 'gov:update_legislation')?.[1] as { updates: Record<string, unknown> }).updates;
            expect(sent).not.toHaveProperty('sponsorPositionId');
            expect(sent).toMatchObject({ title: 'Salvage Rights Bill' });
            // Cleared: sent as null (the writer clears it with no seat check).
            h.rpc.mockClear();
            fireEvent.click(await screen.findByTestId('bill-edit'));
            fireEvent.change(await screen.findByTestId('bill-editor-sponsor'), { target: { value: '' } });
            submit('bill-editor');
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:update_legislation', expect.objectContaining({ updates: expect.objectContaining({ sponsorPositionId: null }) })));
        });

        it('an author who still holds the sponsor sends no sponsor unless they pick another of their offices', async () => {
            h.positions = [...POSITIONS, { id: 30, name: 'Senate seat', canProposeLegislation: true, canVoteLegislation: true, canVetoLegislation: false, canIssueOrders: false }];
            h.holders = [live(SENATE), live(30)];
            h.subsets = { 'gov_bill&': draft() };
            billPage();
            fireEvent.click(await screen.findByTestId('bill-edit'));
            fireEvent.change(await screen.findByTestId('bill-editor-sponsor'), { target: { value: '30' } });
            submit('bill-editor');
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:update_legislation', expect.objectContaining({ updates: expect.objectContaining({ sponsorPositionId: 30 }) })));
        });

        it('the author with no proposing seat edits but cannot propose', async () => {
            h.subsets = { 'gov_bill&': draft() };
            billPage();
            expect(await screen.findByTestId('bill-edit')).toBeInTheDocument();
            expect(screen.queryByTestId('bill-propose')).toBeNull();
        });

        // The author's own Draft discarded, behind a confirm; the page leaves for the list.
        it('the author discards their Draft behind a confirm, seat or none; the page leaves for the list with a toast', async () => {
            h.subsets = { 'gov_bill&': draft() };
            const onClosed = vi.fn();
            render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} onClosed={onClosed} />);
            h.confirm.mockResolvedValueOnce(false);
            fireEvent.click(await screen.findByTestId('bill-discard'));
            await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard this draft?', confirmText: 'Discard draft', variant: 'danger' })));
            expect(h.rpc).not.toHaveBeenCalledWith('gov:discard_legislation', expect.anything());
            fireEvent.click(screen.getByTestId('bill-discard'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:discard_legislation', { legislationId: 7 }));
            await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1));
            expect(h.toast).toHaveBeenCalledWith('Draft discarded', expect.anything(), '', expect.objectContaining({ variant: 'success' }));
        });

        it('a refused discard says the server words and stays on the record', async () => {
            h.subsets = { 'gov_bill&': draft() };
            const onClosed = vi.fn();
            h.rpc.mockImplementation(async (action: string) => {
                if (action === 'gov:discard_legislation') throw new Error('Only a draft can be discarded. Once a bill is proposed it stays on the record.');
                return null;
            });
            render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} onClosed={onClosed} />);
            fireEvent.click(await screen.findByTestId('bill-discard'));
            await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Nothing changed', expect.anything(), '', expect.objectContaining({ description: 'Only a draft can be discarded. Once a bill is proposed it stays on the record.' })));
            expect(onClosed).not.toHaveBeenCalled();
        });

        it('no Discard draft on a proposed bill of their own, nor on another member’s Draft', async () => {
            h.subsets = { 'gov_bill&': billRecord({ status: 'Proposed', author: person(5, 'Me'), votingStart: null }, { division: null }) };
            const a = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
            await screen.findByTestId('bill-record');
            expect(screen.queryByTestId('bill-discard')).toBeNull();
            a.unmount();
            h.subsets = { 'gov_bill&': billRecord({ status: 'Draft', author: person(2, 'CPO Okonkwo'), votingStart: null }, { division: null }) };
            render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
            await screen.findByTestId('bill-record');
            expect(screen.queryByTestId('bill-discard')).toBeNull();
        });

        it('another member in a proposing seat sees neither Propose nor Edit on someone else\'s Draft (veto 2)', async () => {
            h.holders = [live(SENATE)];
            h.subsets = { 'gov_bill&': billRecord({ status: 'Draft', author: person(2, 'CPO Okonkwo'), votingStart: null }, { division: null }) };
            billPage();
            await screen.findByTestId('bill-record');
            expect(screen.queryByTestId('bill-propose')).toBeNull();
            expect(screen.queryByTestId('bill-edit')).toBeNull();
            expect(screen.queryByTestId('bill-actions')).toBeNull();
        });

        // The author's own Proposed bill withdrawn, behind a confirm; it stays on the record.
        it('the author withdraws their Proposed bill behind a confirm; the record reads again and says Withdrawn', async () => {
            h.subsets = { 'gov_bill&': billRecord({ status: 'Proposed', author: person(5, 'Me'), votingStart: null }, { division: null }) };
            render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
            h.confirm.mockResolvedValueOnce(false);
            fireEvent.click(await screen.findByTestId('bill-withdraw'));
            await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Withdraw this bill?', confirmText: 'Withdraw bill', variant: 'danger' })));
            expect(h.rpc).not.toHaveBeenCalledWith('gov:withdraw_legislation', expect.anything());
            h.subsets = { 'gov_bill&': billRecord({ status: 'Withdrawn', author: person(5, 'Me'), votingStart: null }, { division: null }) };
            fireEvent.click(screen.getByTestId('bill-withdraw'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:withdraw_legislation', { legislationId: 7 }));
            await waitFor(() => expect(screen.queryByTestId('bill-withdraw')).toBeNull());
            expect(screen.getByTestId('bill-record')).toHaveTextContent('Withdrawn');
        });

        it('no Withdraw bill on another member’s Proposed bill, on their own Draft, or once the debate has opened', async () => {
            for (const over of [{ status: 'Proposed', author: person(2, 'CPO Okonkwo') }, { status: 'Draft', author: person(5, 'Me') }, { status: 'Debate', author: person(5, 'Me') }]) {
                h.subsets = { 'gov_bill&': billRecord({ ...over, votingStart: null }, { division: null }) };
                const r = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
                await screen.findByTestId('bill-record');
                expect(screen.queryByTestId('bill-withdraw')).toBeNull();
                r.unmount();
            }
        });

        it('a member with gov:participate only has no verb at all on a passed act, and no Remove on a comment', async () => {
            h.subsets = { 'gov_bill&': billRecord({ status: 'Passed', passedAt: '2026-10-01T00:00:00Z' }) };
            billPage();
            await screen.findByTestId('bill-record');
            expect(screen.queryByTestId('bill-actions')).toBeNull();
            expect(screen.queryByTestId('bill-comment-delete')).toBeNull();
            // Once decided the debate is history: adding to it is one link away, never gone.
            expect(screen.queryByTestId('bill-comment-form')).toBeNull();
            fireEvent.click(screen.getByTestId('bill-comment-add'));
            fireEvent.change(within(screen.getByTestId('bill-comment-form')).getByRole('textbox'), { target: { value: 'Late, but on the record.' } });
            fireEvent.submit(screen.getByTestId('bill-comment-form'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:add_legislation_comment', { legislationId: 7, content: 'Late, but on the record.' }));
        });

        it('a bill still in passage keeps the debate open in place', async () => {
            h.subsets = { 'gov_bill&': billRecord() };
            billPage();
            expect(await screen.findByTestId('bill-comment-form')).toBeInTheDocument();
            expect(screen.queryByTestId('bill-comment-add')).toBeNull();
        });

        it('gov:manage repeals an act in force (a required reason, sent with the repealing act) and removes a comment', async () => {
            h.perms = new Set(['gov:view', 'gov:participate', 'gov:manage']);
            h.subsets = {
                'gov_bill&': billRecord({ status: 'Passed', passedAt: '2026-10-01T00:00:00Z' }),
                'gov_statutes&': { govStatutes: [{ id: 9, title: 'Salvage Act 2', status: 'Passed' }], govStatutesMeta: { cap: 100, returned: 1, saturated: false, oldestIncludedAt: null }, govStatutesNext: null },
            };
            billPage();
            fireEvent.click(await screen.findByTestId('bill-repeal-open'));
            const dialog = await screen.findByTestId('bill-repeal-dialog');
            submit('bill-repeal-dialog');
            expect(await within(dialog).findByText(/Give a reason./)).toBeInTheDocument();
            expect(h.rpc).not.toHaveBeenCalledWith('gov:repeal_legislation', expect.anything());
            fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: '9' } });
            fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '  The lane is quiet.  ' } });
            submit('bill-repeal-dialog');
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:repeal_legislation', { legislationId: 7, reason: 'The lane is quiet.', repealingLegislationId: 9 }));
            fireEvent.click(screen.getByTestId('bill-comment-delete'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:delete_legislation_comment', { commentId: 1 }));
            // The record shows both results, so neither fires a success toast.
            expect(h.toast).not.toHaveBeenCalled();
        });

        it('a refused repeal says the server\'s words in the dialog and stays open', async () => {
            h.perms = new Set(['gov:view', 'gov:manage']);
            h.subsets = { 'gov_bill&': billRecord({ status: 'Passed' }), 'gov_statutes&': { govStatutes: [], govStatutesMeta: { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null }, govStatutesNext: null } };
            h.rpc.mockImplementation(async (a: string) => { if (a === 'gov:repeal_legislation') throw new Error('The repealing act must be an act in force.'); return {}; });
            billPage();
            fireEvent.click(await screen.findByTestId('bill-repeal-open'));
            const dialog = await screen.findByTestId('bill-repeal-dialog');
            fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Why' } });
            submit('bill-repeal-dialog');
            expect(await within(dialog).findByText('The repealing act must be an act in force.')).toBeInTheDocument();
        });

        it('the repeal\'s act list says when it was cut, and that it could not be read (never an empty list), and never offers the act itself', async () => {
            h.perms = new Set(['gov:view', 'gov:manage']);
            h.subsets = {
                'gov_bill&': billRecord({ status: 'Passed' }),
                'gov_statutes&': { govStatutes: [{ id: 7, title: 'Itself', status: 'Passed' }, { id: 9, title: 'Salvage Act 2', status: 'Passed' }], govStatutesMeta: { cap: 100, returned: 100, saturated: true, oldestIncludedAt: null }, govStatutesNext: 9 },
            };
            const a = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
            fireEvent.click(await screen.findByTestId('bill-repeal-open'));
            const dialog = await screen.findByTestId('bill-repeal-dialog');
            expect(await within(dialog).findByText('The 100 newest acts in force are listed.')).toBeInTheDocument();
            expect(within(dialog).getAllByRole('option').map((o) => o.textContent)).toEqual(['None', 'Salvage Act 2']);
            a.unmount();
            h.subsets = { 'gov_bill&': billRecord({ status: 'Passed' }), 'gov_statutes&': { govStatutes: 'nope' } };
            billPage();
            fireEvent.click(await screen.findByTestId('bill-repeal-open'));
            expect(await screen.findByTestId('bill-repeal-acts-unavailable')).toBeInTheDocument();
        });

        it('a passed act\'s verbs are "This act"; the veto dialog speaks of an act', async () => {
            h.holders = [live(PRESIDENT)];
            h.subsets = { 'gov_bill&': billRecord({ status: 'Passed' }) };
            billPage();
            expect(await screen.findByTestId('bill-actions')).toHaveTextContent('This act');
            fireEvent.click(screen.getByTestId('bill-veto-open'));
            expect(await screen.findByRole('dialog', { name: 'Veto this act' })).toBeInTheDocument();
        });

        it('The veto needs a reason on the screen; with one it is sent trimmed', async () => {
            h.holders = [live(PRESIDENT)];
            h.subsets = { 'gov_bill&': billRecord({ status: 'Passed' }) };
            billPage();
            fireEvent.click(await screen.findByTestId('bill-veto-open'));
            const dialog = await screen.findByTestId('bill-veto-dialog');
            expect(within(dialog).queryByText(/optional/)).toBeNull();
            submit('bill-veto-dialog');
            expect(await within(dialog).findByText(/Give a reason./)).toBeInTheDocument();
            expect(h.rpc).not.toHaveBeenCalledWith('gov:veto_legislation', expect.anything());
            fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '  Too soon.  ' } });
            submit('bill-veto-dialog');
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:veto_legislation', { legislationId: 7, reason: 'Too soon.' }));
        });

        it('a reason past 500 characters is refused in words, never cut: the field has no maxlength and nothing is sent', async () => {
            h.holders = [live(PRESIDENT)];
            h.subsets = { 'gov_bill&': billRecord({ status: 'Passed' }) };
            billPage();
            fireEvent.click(await screen.findByTestId('bill-veto-open'));
            const dialog = await screen.findByTestId('bill-veto-dialog');
            const field = within(dialog).getByRole('textbox');
            // A browser stops typing at a maxlength and cuts a paste to it, so the dialog's own refusal could never fire.
            expect(field).not.toHaveAttribute('maxlength');
            fireEvent.change(field, { target: { value: 'x'.repeat(501) } });
            submit('bill-veto-dialog');
            expect(await within(dialog).findByText('Keep the reason to 500 characters.')).toBeInTheDocument();
            expect(h.rpc).not.toHaveBeenCalledWith('gov:veto_legislation', expect.anything());
        });

        it('on a phone the viewer\'s verbs come before the text: the lead block is first in the page', async () => {
            h.holders = [live(SENATE)];
            h.subsets = { 'gov_bill&': billRecord({ status: 'Draft', author: person(5, 'Me'), votingStart: null }, { division: null }) };
            billPage();
            const lead = await screen.findByTestId('bill-lead');
            expect(within(lead).getByTestId('bill-actions')).toBeInTheDocument();
            const record = screen.getByTestId('bill-record');
            expect(record.firstElementChild).toBe(lead);
        });

        it('a live veto seat vetoes a passed bill; gov:manage alone never does', async () => {
            h.holders = [live(PRESIDENT)];
            h.subsets = { 'gov_bill&': billRecord({ status: 'Passed' }) };
            const a = render(<BillRecordPage billId={7} crumbs={[{ label: 'Bills' }]} icon="x" bodyClassName="" onGone={() => undefined} onOpenBill={() => undefined} />);
            expect(await screen.findByTestId('bill-veto-open')).toBeInTheDocument();
            a.unmount();
            h.holders = [];
            h.perms = new Set(['gov:view', 'gov:manage']);
            billPage();
            await screen.findByTestId('bill-record');
            expect(screen.queryByTestId('bill-veto-open')).toBeNull();
        });

        it('a live voting seat casts once, from its office; the tab asks for its own inbox (the owed vote resolves quietly)', async () => {
            h.holders = [live(SENATE)];
            h.subsets = { 'gov_bill&': billRecord() };
            // The re-read after the cast carries it in the division (the seat now voted against).
            h.rpc.mockImplementation(async (a: string) => {
                if (a === 'gov:cast_legislation_vote') {
                    const next = billRecord();
                    (next.division.data.seats[1] as { vote: string | null }).vote = 'against';
                    h.subsets = { 'gov_bill&': next };
                }
                return {};
            });
            const asked = vi.fn();
            window.addEventListener(INBOX_REFRESH_EVENT, asked);
            billPage();
            fireEvent.click(await screen.findByTestId('bill-vote-against'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:cast_legislation_vote', { legislationId: 7, positionId: SENATE, vote: 'against' }));
            await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
            window.removeEventListener(INBOX_REFRESH_EVENT, asked);
            // The cast stands as cast (a re-read may fail): no second ballot is offered.
            expect(screen.queryAllByTestId('bill-vote-for')).toHaveLength(0);
            expect(screen.getAllByTestId('bill-my-vote')[0]).toHaveTextContent('You voted against.');
        });

        it('an abstention reads "You abstained."', async () => {
            h.holders = [live(SENATE)];
            const r = billRecord();
            (r.division.data.seats[1] as { vote: string | null }).vote = 'abstain';
            h.subsets = { 'gov_bill&': r };
            billPage();
            expect(await screen.findByTestId('bill-my-vote')).toHaveTextContent('You abstained.');
        });

        it('a member with no voting seat is offered no ballot', async () => {
            h.subsets = { 'gov_bill&': billRecord() };
            billPage();
            await screen.findByTestId('bill-record');
            expect(screen.queryByTestId('bill-your-vote')).toBeNull();
        });
    });

    it('the ONE 404 leaves; any other failure is said in place; a failed re-read keeps the record and says so', async () => {
        h.subsets = { 'gov_bill&': Object.assign(new Error('gone'), { status: 404 }) };
        const onGone = billPage();
        await waitFor(() => expect(onGone).toHaveBeenCalledTimes(1));
        cleanup();
        h.subsets = { 'gov_bill&': Object.assign(new Error('down'), { status: 500 }) };
        const notGone = billPage();
        expect(await screen.findByTestId('bill-unavailable')).toHaveTextContent("This bill couldn't be read.");
        expect(notGone).not.toHaveBeenCalled();
        cleanup();
        h.subsets = { 'gov_bill&': billRecord() };
        billPage();
        await screen.findByTestId('bill-record');
        h.subsets = { 'gov_bill&': Object.assign(new Error('down'), { status: 500 }) };
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'bill', id: 7 } })); });
        expect(await screen.findByTestId('bill-stale')).toBeInTheDocument();
        expect(screen.getByTestId('bill-record')).toBeInTheDocument();
    });
});

const motionRecord = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    motion: {
        id: 4, title: 'That the Assembly approves a second Reclaimer', status: 'Voting', isSecretBallot: true, restrictedToOfficeIds: [SENATE], restrictedOffices: [office(SENATE, 'Assembly seat')],
        createdBy: person(3, 'A. Kraus'), votingStart: '2026-10-01T00:00:00Z', closesAt: new Date(Date.now() + 86_400_000).toISOString(), concludedAt: null, flaggedAt: null,
        tally: null, createdAt: '2026-09-14T00:00:00Z', description: null, concludedBy: null, ...over,
    },
    voted: { state: 'ok', data: { count: 5, of: 7 } },
    me: { hasVoted: false },
    ...extra,
});
const motionPage = () => render(<MotionRecordPage motionId={4} crumbs={[{ label: 'Motions' }]} icon="x" bodyClassName="" onGone={() => undefined} />);

describe('a motion\'s record (1j)', () => {
    it('a secret motion in Voting shows who has voted, never a tally and never the viewer\'s choice, whatever the response carried', async () => {
        h.holders = [live(SENATE)];
        h.subsets = { 'gov_motion&': motionRecord({ tally: { for: 4, against: 1, abstain: 0 } }, { me: { hasVoted: true, myVote: 'for' } }) };
        motionPage();
        expect(await screen.findByTestId('motion-turnout-words')).toHaveTextContent('5 of 7');
        expect(screen.getByTestId('motion-hidden')).toHaveTextContent('Result hidden until the vote closes');
        expect(screen.queryByTestId('motion-tally')).toBeNull();
        expect(screen.getByTestId('motion-my-vote')).toHaveTextContent("You've voted.");
        expect(screen.getByTestId('motion-my-vote')).not.toHaveTextContent(/for/i);
        expect(screen.getByTestId('motion-secret-chip')).toHaveTextContent('Secret ballot');
        // The motion card's header row: its head is the org's accent, as in the Constitution and the booth.
        const motionHead = screen.getByTestId('motion-secret-chip').parentElement?.firstElementChild;
        expect(motionHead).toHaveTextContent(/^Motion/);
        expect(motionHead?.className).toMatch(/\btext-accent\b/);
    });

    it('says the turnout ONCE: the box carries "5 of 7" and its one bar (1j), the rail no count', async () => {
        h.subsets = { 'gov_motion&': motionRecord() };
        motionPage();
        expect(await screen.findByTestId('motion-turnout-words')).toHaveTextContent('5 of 7');
        expect(screen.queryByTestId('passage-count')).toBeNull();
        // F review: the box draws the turnout as 1j does, one bar beside its words (who has voted, never how).
        const fills = screen.getByTestId('motion-turnout').querySelectorAll('[style*="width"]');
        expect(fills).toHaveLength(1);
        // A percentage reads back to six significant digits, as a browser's CSSOM gives it.
        expect((fills[0] as HTMLElement).style.width).toMatch(/%$/);
        expect(parseFloat((fills[0] as HTMLElement).style.width)).toBeCloseTo((5 / 7) * 100, 3);
        // Verify round: the bar is the kit LevelBar as a share (1j's accent bar, as the election turnout draws one with no
        // quorum), never a hand-rolled span; it carries no level tone (a low turnout is not a shortfall).
        const bar = screen.getByTestId('motion-turnout-bar');
        expect(bar).toHaveAttribute('data-tone', 'share');
        expect(within(bar).getByTestId('level-fill')).toHaveClass('bg-accent');
    });

    it('no bar where the electorate could not be counted (a count with no "of" draws words alone)', async () => {
        h.subsets = { 'gov_motion&': motionRecord({}, { voted: { state: 'ok', data: { count: 5, of: null } } }) };
        motionPage();
        expect(await screen.findByTestId('motion-turnout-words')).toHaveTextContent('5');
        expect(screen.queryByTestId('motion-turnout-bar')).toBeNull();
    });

    it('a raised motion reads Raised (the chip, the rail), never Open', async () => {
        h.subsets = { 'gov_motion&': motionRecord({ status: 'Open', votingStart: null, closesAt: null }, { voted: null }) };
        motionPage();
        expect(await screen.findByTestId('government-record-status')).toHaveAttribute('data-status', 'Raised');
        expect(screen.getByTestId('motion-record')).not.toHaveTextContent(/\bOpen\b/);
    });

    it('a reader with no vote and nothing to run gets one column; a voter\'s booth leads the page (first on a phone)', async () => {
        h.subsets = { 'gov_motion&': motionRecord() };
        const a = motionPage();
        await screen.findByTestId('motion-record');
        expect(screen.getByTestId('motion-record')).not.toHaveAttribute('data-rail');
        a.unmount();
        h.holders = [live(SENATE)];
        motionPage();
        const booth = await screen.findByTestId('motion-booth');
        expect(screen.getByTestId('motion-record')).toHaveAttribute('data-rail');
        expect(screen.getByTestId('motion-record').firstElementChild?.contains(booth)).toBe(true);
    });

    it('its booth, for an eligible voter, says the honest secrecy line and casts once', async () => {
        h.holders = [live(SENATE)];
        h.subsets = { 'gov_motion&': motionRecord() };
        const asked = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, asked);
        motionPage();
        expect(await screen.findByTestId('motion-booth')).toHaveTextContent('Your vote · Assembly seat');
        // The booth's card header is the org's accent (the card-header rule).
        expect(screen.getByRole('heading', { name: 'Your vote · Assembly seat' }).className).toMatch(/\btext-accent\b/);
        expect(screen.getByTestId('motion-secrecy')).toHaveTextContent('Nobody in the app can see how you voted.');
        fireEvent.click(screen.getByTestId('motion-vote-for'));
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:cast_motion_vote', { motionId: 4, vote: 'for' }));
        await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
        window.removeEventListener(INBOX_REFRESH_EVENT, asked);
        // The booth says the vote is in: no toast.
        expect(h.toast).not.toHaveBeenCalled();
    });

    it('a member outside the restricted offices is offered no booth', async () => {
        h.subsets = { 'gov_motion&': motionRecord() };
        motionPage();
        await screen.findByTestId('motion-record');
        expect(screen.queryByTestId('motion-booth')).toBeNull();
    });

    it('once decided the result appears, a secret motion\'s included', async () => {
        h.subsets = { 'gov_motion&': motionRecord({ status: 'Passed', concludedAt: '2026-10-02T00:00:00Z', tally: { for: 5, against: 1, abstain: 1 } }, { voted: null }) };
        motionPage();
        expect(await screen.findByTestId('motion-result')).toHaveTextContent('The motion passed');
        expect(screen.getByTestId('motion-tally')).toHaveTextContent('5');
    });

    it('an open (not secret) motion shows its running tally and the viewer\'s own choice', async () => {
        h.subsets = { 'gov_motion&': motionRecord({ isSecretBallot: false, restrictedToOfficeIds: [], restrictedOffices: [], tally: { for: 3, against: 2, abstain: 0 } }, { me: { hasVoted: true, myVote: 'against' } }) };
        motionPage();
        expect(await screen.findByTestId('motion-tally')).toHaveTextContent('3 for · 2 against · 0 abstained');
        expect(screen.getByTestId('motion-my-vote')).toHaveTextContent('You voted against.');
    });

    describe('Withdraw motion: the mover\'s, before voting opens', () => {
        const mine = (over: Record<string, unknown> = {}) => motionRecord({ status: 'Open', createdBy: person(5, 'Me'), votingStart: null, closesAt: null, ...over }, { voted: null });

        it('the mover withdraws it behind a confirm; the record reads again and says Withdrawn', async () => {
            h.subsets = { 'gov_motion&': mine() };
            motionPage();
            h.confirm.mockResolvedValueOnce(false);
            fireEvent.click(await screen.findByTestId('motion-withdraw'));
            expect(screen.getByTestId('motion-manage')).toHaveTextContent('Your motion');
            expect(screen.queryByTestId('motion-cancel')).toBeNull();
            await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Withdraw this motion?', confirmText: 'Withdraw motion', variant: 'danger' })));
            expect(h.rpc).not.toHaveBeenCalledWith('gov:withdraw_motion', expect.anything());
            h.subsets = { 'gov_motion&': mine({ status: 'Withdrawn', concludedBy: 'user:5' }) };
            fireEvent.click(screen.getByTestId('motion-withdraw'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:withdraw_motion', { motionId: 4 }));
            expect(await screen.findByTestId('motion-withdrawn')).toHaveTextContent('The member who raised this motion withdrew it before voting opened.');
            expect(screen.getByTestId('government-record-status')).toHaveTextContent('Withdrawn');
            expect(screen.queryByTestId('motion-withdraw')).toBeNull();
            expect(screen.queryByTestId('motion-cancelled')).toBeNull();
        });

        it('a refusal because voting opened reads the motion again, so the button goes', async () => {
            h.subsets = { 'gov_motion&': mine() };
            motionPage();
            await screen.findByTestId('motion-withdraw');
            h.rpc.mockRejectedValueOnce(new Error('A motion can only be withdrawn before voting opens. This one has moved on.'));
            h.subsets = { 'gov_motion&': mine({ status: 'Voting' }) };
            fireEvent.click(screen.getByTestId('motion-withdraw'));
            await waitFor(() => expect(screen.queryByTestId('motion-withdraw')).toBeNull());
            expect(h.toast).toHaveBeenCalledWith('Nothing changed', expect.anything(), '', expect.objectContaining({ variant: 'error' }));
        });

        it('not on another member\'s motion, and not once voting opened', async () => {
            for (const over of [{ createdBy: person(2, 'CPO Okonkwo') }, { createdBy: null }, { status: 'Voting' }, { status: 'Passed' }]) {
                h.subsets = { 'gov_motion&': mine(over) };
                const r = motionPage();
                await screen.findByTestId('motion-record');
                expect(screen.queryByTestId('motion-withdraw'), JSON.stringify(over)).toBeNull();
                r.unmount();
            }
        });
    });

    it('an open motion\'s abstention reads "You abstained."', async () => {
        h.subsets = { 'gov_motion&': motionRecord({ isSecretBallot: false, restrictedToOfficeIds: [], restrictedOffices: [], tally: { for: 3, against: 2, abstain: 1 } }, { me: { hasVoted: true, myVote: 'abstain' } }) };
        motionPage();
        expect(await screen.findByTestId('motion-my-vote')).toHaveTextContent('You abstained.');
    });
});

const ORDER = '0b6c2d4e-1f3a-4b5c-8d7e-9f0a1b2c3d4e';
const orderRecord = (over: Record<string, unknown> = {}) => ({
    order: {
        id: ORDER, number: 'EO-2026-04', title: 'No solo salvage runs in Pyro', status: 'active', effectiveAt: '2026-08-04T00:00:00Z', expiresAt: null,
        issuedAt: '2026-08-04T00:00:00Z', revokedAt: null, createdAt: '2026-08-04T00:00:00Z', issuer: person(2, 'CPO Okonkwo'), issuerOffice: office(PRESIDENT, 'Director'),
        appliesToAll: true, appliesTo: [], preamble: 'Minimum two hulls, one armed.', revokedReason: null, body: 'No member flies salvage in Pyro alone.',
        rationale: null, revokedBy: null, revokedByOffice: null, relatedBill: null, ...over,
    },
});
const orderPage = () => render(<OrderRecordPage orderId={ORDER} crumbs={[{ label: 'Orders' }]} icon="x" bodyClassName="" onGone={() => undefined} onClosed={() => undefined} onOpenBill={() => undefined} />);

describe('an order\'s record (1k)', () => {
    it('applies to everyone, or to its units by their snapshot labels', async () => {
        h.subsets = { 'gov_order&': orderRecord() };
        const a = orderPage();
        expect(await screen.findByTestId('order-applies-to')).toHaveTextContent('Everyone');
        a.unmount();
        h.subsets = { 'gov_order&': orderRecord({ appliesToAll: false, appliesTo: [{ unitId: 4, label: 'Medical det.' }, { unitId: null, label: 'Old wing' }] }) };
        orderPage();
        expect(await screen.findByTestId('order-applies-to')).toHaveTextContent('Medical det. and Old wing');
    });

    it('An order issued with the units under it names each of them', async () => {
        h.subsets = { 'gov_order&': orderRecord({ appliesToAll: false, appliesTo: [{ unitId: 4, label: 'Medical det.' }, { unitId: 5, label: 'Field medics' }, { unitId: 6, label: 'Triage' }] }) };
        orderPage();
        expect(await screen.findByTestId('order-applies-to')).toHaveTextContent('Medical det., Field medics and 1 more');
        expect(Array.from(screen.getByTestId('order-applies-units').querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Medical det.', 'Field medics', 'Triage']);
    });

    // A draft saved naming Wing and Squadron, then Flight added under Squadron. The record's Issue offers the units under
    // it (an explicit tick); ticked, the publish carries includeSubUnits so the server's walk names Flight.
    describe('The record\'s Issue and the units under it', () => {
        const draft = () => orderRecord({
            status: 'draft', issuedAt: null, effectiveAt: null, issuer: person(5, 'Me'),
            appliesToAll: false, appliesTo: [{ unitId: 50, label: 'Wing' }, { unitId: 51, label: 'Squadron' }],
        });
        const tree = [
            { id: 50, name: 'Wing', parentUnitId: null },
            { id: 51, name: 'Squadron', parentUnitId: 50 },
            { id: 70, name: 'Logistics', parentUnitId: null },
        ];
        beforeEach(() => {
            h.holders = [live(PRESIDENT)];
            h.subsets = { 'gov_order&': draft() };
        });

        it('a unit under it the draft does not name: the confirm offers it, and a tick sends includeSubUnits with the publish', async () => {
            h.units = [...tree, { id: 52, name: 'Flight', parentUnitId: 51 }];
            orderPage();
            fireEvent.click(await screen.findByTestId('order-publish'));
            const dialog = await screen.findByTestId('order-issue-dialog');
            expect(within(dialog).getByTestId('order-issue-under')).toHaveTextContent('And the units under them');
            expect(within(dialog).getByTestId('order-issue-under-names')).toHaveTextContent('It also binds Flight, each named on the order as you issue it.');
            fireEvent.click(within(dialog).getByTestId('order-issue-under-check'));
            submit('order-issue-dialog');
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:update_order', { orderId: ORDER, patch: { status: 'active', includeSubUnits: true } }));
            await waitFor(() => expect(screen.queryByTestId('order-issue-dialog')).toBeNull());
            // The record says In force: no toast.
            expect(h.toast).not.toHaveBeenCalled();
        });

        it('a draft deleted leaves the page, so it alone is told in a toast', async () => {
            orderPage();
            fireEvent.click(await screen.findByTestId('order-delete'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:delete_order', { orderId: ORDER }));
            await waitFor(() => expect(h.toast).toHaveBeenCalledWith('Draft deleted', expect.anything(), '', expect.objectContaining({ variant: 'success' })));
        });

        it('left unticked, the order goes into force as saved (nothing widens by itself)', async () => {
            h.units = [...tree, { id: 52, name: 'Flight', parentUnitId: 51 }];
            orderPage();
            fireEvent.click(await screen.findByTestId('order-publish'));
            await screen.findByTestId('order-issue-dialog');
            submit('order-issue-dialog');
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:update_order', { orderId: ORDER, patch: { status: 'active' } }));
        });

        it('a refusal is said in the dialog, in the server\'s words, and it stays open', async () => {
            h.units = [...tree, { id: 52, name: 'Flight', parentUnitId: 51 }];
            h.rpc.mockImplementation(async () => { throw new Error('With the units under them, that is more than 50 units. Name fewer.'); });
            orderPage();
            fireEvent.click(await screen.findByTestId('order-publish'));
            const dialog = await screen.findByTestId('order-issue-dialog');
            fireEvent.click(within(dialog).getByTestId('order-issue-under-check'));
            submit('order-issue-dialog');
            expect(await within(dialog).findByTestId('order-issue-error')).toHaveTextContent('more than 50 units');
            expect(screen.getByTestId('order-issue-dialog')).toBeInTheDocument();
        });

        it('every unit under the draft\'s already named: the plain confirm, the publish as saved', async () => {
            h.units = tree;
            orderPage();
            fireEvent.click(await screen.findByTestId('order-publish'));
            await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:update_order', { orderId: ORDER, patch: { status: 'active' } }));
            expect(screen.queryByTestId('order-issue-dialog')).toBeNull();
        });
    });

    it.each([
        ['gov:admin from outside the office', ['gov:view', 'gov:admin'], [], true],
        ['the office\'s current issuing holder', ['gov:view'], [PRESIDENT], true],
        ['gov:manage alone (never)', ['gov:view', 'gov:manage'], [], false],
        ['a member with gov:view only', ['gov:view'], [], false],
    ] as const)('revoke: %s', async (_label, perms, seats, shown) => {
        h.perms = new Set(perms);
        h.holders = seats.map((s) => live(s));
        h.subsets = { 'gov_order&': orderRecord() };
        orderPage();
        await screen.findByTestId('order-record');
        if (shown) expect(screen.getByTestId('order-revoke-open')).toBeInTheDocument();
        else expect(screen.queryByTestId('order-revoke-open')).toBeNull();
    });

    it('a revoke needs a reason and sends it; a revoked order shows it, signed, struck through', async () => {
        h.perms = new Set(['gov:view', 'gov:admin']);
        h.subsets = { 'gov_order&': orderRecord() };
        const a = orderPage();
        fireEvent.click(await screen.findByTestId('order-revoke-open'));
        const dialog = await screen.findByTestId('order-revoke-dialog');
        submit('order-revoke-dialog');
        expect(await within(dialog).findByText(/Give a reason./)).toBeInTheDocument();
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'The lane has been quiet for two months.' } });
        submit('order-revoke-dialog');
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:revoke_order', { orderId: ORDER, reason: 'The lane has been quiet for two months.' }));
        a.unmount();
        h.subsets = { 'gov_order&': orderRecord({ status: 'revoked', revokedAt: '2026-09-02T00:00:00Z', revokedReason: 'The lane has been quiet for two months.', revokedBy: person(6, 'Cdr Vale'), revokedByOffice: office(PRESIDENT, 'Director') }) };
        orderPage();
        expect(await screen.findByTestId('order-revoke')).toHaveTextContent('Cdr Vale, Director');
        expect(screen.getByTestId('order-revoke-reason')).toHaveTextContent('“The lane has been quiet for two months.”');
        expect(screen.getByTestId('order-record-title').className).toMatch(/line-through/);
        expect(screen.queryByTestId('order-revoke-open')).toBeNull();
        // A revoked order runs to no end: no "Expires: Until revoked" beside its revoke.
        expect(screen.getByTestId('order-facts')).not.toHaveTextContent('Expires');
        expect(screen.getByTestId('order-facts')).not.toHaveTextContent('Until revoked');
    });

    it('names the act it carries out, and says nothing of one the server did not name', async () => {
        h.subsets = { 'gov_order&': orderRecord({ relatedBill: { id: 9, title: 'Salvage Act' } }) };
        const a = orderPage();
        expect(await screen.findByTestId('order-related-bill')).toHaveTextContent('Carries out Salvage Act');
        a.unmount();
        h.subsets = { 'gov_order&': orderRecord() };
        orderPage();
        await screen.findByTestId('order-record');
        expect(screen.queryByTestId('order-related-bill')).toBeNull();
    });
});

// A draft's editor is its record's own page in edit mode (`form=edit` on its address), never a dialog; the document keeps its
// explicit Save and leaving keeps the discard question.
describe("a draft's editor is its record's own page", () => {
    const billDraft = () => billRecord({ status: 'Draft', author: person(5, 'Me'), votingStart: null }, { division: null });
    const crumbs = [{ label: 'Government' }, { label: 'Bills' }];

    it('Edit names the form (onEdit); the address naming it draws the bill in edit mode in place of the record, and Save sends and leaves', async () => {
        h.holders = [live(SENATE)];
        h.subsets = { 'gov_bill&': billDraft() };
        const onEdit = vi.fn();
        const a = render(<BillRecordPage billId={7} crumbs={crumbs} icon="fa-landmark" bodyClassName="" onGone={vi.fn()} onOpenBill={vi.fn()} onEdit={onEdit} />);
        fireEvent.click(await screen.findByTestId('bill-edit'));
        expect(onEdit).toHaveBeenCalledWith(true);
        expect(screen.queryByTestId('bill-editor')).toBeNull();
        a.unmount();
        render(<BillRecordPage billId={7} crumbs={crumbs} icon="fa-landmark" bodyClassName="" onGone={vi.fn()} onOpenBill={vi.fn()} editing onEdit={onEdit} />);
        expect(await screen.findByTestId('bill-editor-page')).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('heading', { level: 1, name: 'Edit your draft' })).toBeInTheDocument();
        onEdit.mockReset();
        // The crumb back to the record: nothing changed, so it leaves without a question.
        fireEvent.click(screen.getByRole('button', { name: 'Salvage Rights Bill' }));
        await waitFor(() => expect(onEdit).toHaveBeenCalledWith(false));
        expect(h.confirm).not.toHaveBeenCalled();
        onEdit.mockReset();
        submit('bill-editor');
        await waitFor(() => expect(h.rpc).toHaveBeenCalledWith('gov:update_legislation', expect.objectContaining({ legislationId: 7 })));
        await waitFor(() => expect(onEdit).toHaveBeenCalledWith(false));
    });

    it("an address naming Edit on a bill that is not the viewer's draft draws the record and takes the form off", async () => {
        h.subsets = { 'gov_bill&': billRecord() };
        const onEditRefused = vi.fn();
        render(<BillRecordPage billId={7} crumbs={crumbs} icon="fa-landmark" bodyClassName="" onGone={vi.fn()} onOpenBill={vi.fn()} editing onEdit={vi.fn()} onEditRefused={onEditRefused} />);
        await waitFor(() => expect(onEditRefused).toHaveBeenCalled());
        expect(screen.queryByTestId('bill-editor-page')).toBeNull();
    });

    it("an order's draft opens in edit mode as a page; Cancel with a change asks first, Keep stays, Discard leaves", async () => {
        h.holders = [live(PRESIDENT)];
        h.subsets = { 'gov_order&': orderRecord({ status: 'draft', issuedAt: null, effectiveAt: null, issuer: person(5, 'Me') }) };
        const onEdit = vi.fn();
        render(<OrderRecordPage orderId={ORDER} crumbs={[{ label: 'Orders' }]} icon="x" bodyClassName="" onGone={vi.fn()} onClosed={vi.fn()} onOpenBill={vi.fn()} editing onEdit={onEdit} />);
        expect(await screen.findByTestId('order-editor-page')).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('heading', { level: 1, name: 'Edit your draft order' })).toBeInTheDocument();
        fireEvent.change(screen.getByDisplayValue('No solo salvage runs in Pyro'), { target: { value: 'No solo runs anywhere' } });
        h.confirm.mockResolvedValueOnce(false);
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1));
        expect(onEdit).not.toHaveBeenCalled();
        expect(screen.getByDisplayValue('No solo runs anywhere')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(onEdit).toHaveBeenCalledWith(false));
        expect(h.confirm).toHaveBeenCalledTimes(2);
    });

    it("an order's editor, once drawn, stays with what was typed when a later bundle read loses the seat; the server's refusal is said in the form; a fresh open is gated again", async () => {
        h.holders = [live(PRESIDENT)];
        h.subsets = { 'gov_order&': orderRecord({ status: 'draft', issuedAt: null, effectiveAt: null, issuer: person(5, 'Me') }) };
        const onEdit = vi.fn();
        const onEditRefused = vi.fn();
        const page = (editing: boolean) => <OrderRecordPage orderId={ORDER} crumbs={[{ label: 'Orders' }]} icon="x" bodyClassName="" onGone={vi.fn()} onClosed={vi.fn()} onOpenBill={vi.fn()} editing={editing} onEdit={onEdit} onEditRefused={onEditRefused} />;
        const view = render(page(true));
        expect(await screen.findByTestId('order-editor-page')).toBeInTheDocument();
        fireEvent.change(screen.getByDisplayValue('No solo salvage runs in Pyro'), { target: { value: 'No solo runs anywhere' } });
        // The next government_update's bundle read shows no live issuing seat (a fallback, a term passed, a seat removed).
        h.holders = [];
        view.rerender(page(true));
        await act(async () => { await Promise.resolve(); });
        expect(screen.getByTestId('order-editor-page')).toBeInTheDocument();
        expect(screen.getByDisplayValue('No solo runs anywhere')).toBeInTheDocument();
        expect(onEditRefused).not.toHaveBeenCalled();
        expect(h.confirm).not.toHaveBeenCalled();
        h.rpc.mockRejectedValueOnce(new Error('You no longer hold an office that issues orders.'));
        fireEvent.click(screen.getByTestId('order-editor-draft'));
        expect(await screen.findByTestId('order-editor-error')).toHaveTextContent('You no longer hold an office that issues orders.');
        expect(screen.getByDisplayValue('No solo runs anywhere')).toBeInTheDocument();
        expect(onEdit).not.toHaveBeenCalled();
        // Left and opened again: the gate is asked afresh, and the address naming Edit comes off before the editor draws.
        view.rerender(page(false));
        expect(await screen.findByTestId('order-record')).toBeInTheDocument();
        view.rerender(page(true));
        await waitFor(() => expect(onEditRefused).toHaveBeenCalledTimes(1));
        expect(screen.queryByTestId('order-editor-page')).toBeNull();
    });
});

// =============================================================================
// Your vote and your comment show from the press, and settle on this record's own read. What is painted is your own line
// alone: never a seat of the division, the passage's count, a turnout or a tally.
// =============================================================================
const held = () => { let yes: (v?: unknown) => void = () => undefined; let no: (e: Error) => void = () => undefined; const p = new Promise<unknown>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };
const cells = () => [...screen.getByTestId('bill-division').querySelectorAll('[data-cell]')].map((c) => c.getAttribute('data-cell'));
const voted = (vote: string | null) => billRecord({}, { division: { state: 'ok', data: { seats: [
    { office: office(SENATE, 'Assembly seat'), holder: person(2, 'CPO Okonkwo'), vote: 'for' },
    { office: office(SENATE, 'Assembly seat'), holder: person(5, 'Me'), vote },
], formerSeats: [] } } });

describe('a bill: your vote and your comment paint, then settle', () => {
    beforeEach(() => { h.holders = [live(SENATE)]; h.subsets = { 'gov_bill&': voted(null) }; });

    it('your vote reads as cast from the press and the buttons are gone; the division and the passage wait for the read', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        const asked = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, asked);
        billPage();
        fireEvent.click(await screen.findByTestId('bill-vote-for'));
        expect(screen.getByTestId('bill-my-vote')).toHaveTextContent('You voted for.');
        expect(screen.queryByTestId('bill-vote-against')).toBeNull();
        expect(cells()).toEqual(['for', 'not_voted']);
        expect(asked).not.toHaveBeenCalled();
        h.subsets = { 'gov_bill&': voted('for') };
        await act(async () => { gate.yes({}); });
        await waitFor(() => expect(cells()).toEqual(['for', 'for']));
        expect(screen.getByTestId('bill-my-vote')).toHaveTextContent('You voted for.');
        expect(asked).toHaveBeenCalledTimes(1);
        window.removeEventListener(INBOX_REFRESH_EVENT, asked);
    });

    it('a refusal gives the buttons back with the server\'s words, and asks for no inbox', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('The vote has closed.'); });
        const asked = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, asked);
        billPage();
        await screen.findByTestId('bill-vote-for');
        await act(async () => { fireEvent.click(screen.getByTestId('bill-vote-for')); });
        expect(screen.getByTestId('bill-vote-for')).toBeInTheDocument();
        expect(screen.queryByTestId('bill-my-vote')).toBeNull();
        expect(h.toast.mock.calls[0][3]).toMatchObject({ description: 'The vote has closed.' });
        expect(asked).not.toHaveBeenCalled();
        window.removeEventListener(INBOX_REFRESH_EVENT, asked);
    });

    it('a re-read that fails, and one whose division could not be read, never offer the vote again', async () => {
        billPage();
        await screen.findByTestId('bill-vote-for');
        h.subsets = { 'gov_bill&': new Error('down') };
        await act(async () => { fireEvent.click(screen.getByTestId('bill-vote-for')); });
        await screen.findByTestId('bill-stale');
        expect(screen.getByTestId('bill-my-vote')).toHaveTextContent('You voted for.');
        h.subsets = { 'gov_bill&': billRecord({}, { division: { state: 'unavailable' } }) };
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'bill', id: 7 } })); });
        await screen.findByTestId('bill-division-unavailable');
        expect(screen.getByTestId('bill-my-vote')).toHaveTextContent('You voted for.');
        expect(screen.queryByTestId('bill-vote-for')).toBeNull();
    });

    describe('the stage verbs wait for your own vote', () => {
        const conclude = () => screen.getByTestId('bill-conclude');
        const casting = (...gates: Array<ReturnType<typeof held>>) => {
            h.perms = new Set(['gov:view', 'gov:participate', 'gov:manage']);
            h.rpc.mockImplementation((a: string) => (a === 'gov:cast_legislation_vote' ? gates.shift()!.p : Promise.resolve({})));
        };
        const sent = () => h.rpc.mock.calls.map((c) => c[0]);

        it('no Conclude over a vote the server has not taken, nor before the read behind it ends', async () => {
            const gate = held(); const read = held();
            casting(gate);
            billPage();
            fireEvent.click(await screen.findByTestId('bill-vote-against'));
            expect(screen.getByTestId('bill-my-vote')).toHaveTextContent('You voted against.');
            fireEvent.click(conclude());
            await act(async () => undefined);
            expect(conclude()).toBeDisabled();
            expect(h.confirm).not.toHaveBeenCalled();
            h.subsets = { 'gov_bill&': read.p };
            await act(async () => { gate.yes({}); });
            expect(conclude()).toBeDisabled();
            await act(async () => { read.yes(voted('against')); });
            expect(conclude()).toBeEnabled();
            expect(sent()).toEqual(['gov:cast_legislation_vote']);
            await act(async () => { fireEvent.click(conclude()); });
            expect(sent()).toEqual(['gov:cast_legislation_vote', 'gov:conclude_legislation_vote']);
        });

        it('a vote refused, then cast again: the first one\'s read never frees the verbs under the second', async () => {
            const first = held(); const second = held(); const read = held();
            casting(first, second);
            billPage();
            fireEvent.click(await screen.findByTestId('bill-vote-against'));
            h.subsets = { 'gov_bill&': read.p };
            await act(async () => { first.no(new Error('Try later.')); });
            expect(screen.getByTestId('bill-vote-for')).toBeEnabled();
            expect(conclude()).toBeDisabled();
            fireEvent.click(screen.getByTestId('bill-vote-for'));
            await act(async () => { read.yes(voted(null)); });
            expect(conclude()).toBeDisabled();
            h.subsets = { 'gov_bill&': voted('for') };
            await act(async () => { second.yes({}); });
            await waitFor(() => expect(conclude()).toBeEnabled());
        });

        it('a read that fails behind the vote gives them back: the vote is cast', async () => {
            const gate = held();
            casting(gate);
            billPage();
            fireEvent.click(await screen.findByTestId('bill-vote-for'));
            h.subsets = { 'gov_bill&': new Error('down') };
            await act(async () => { gate.yes({}); });
            await screen.findByTestId('bill-stale');
            expect(conclude()).toBeEnabled();
        });
    });

    it('a comment is in the debate from the press, once, whichever read shows it first; the box is free at the answer, not the read', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        billPage();
        const box = () => screen.getByLabelText('Add to the debate') as HTMLTextAreaElement;
        fireEvent.change(await screen.findByLabelText('Add to the debate'), { target: { value: '  Too low by half. ' } });
        fireEvent.submit(screen.getByTestId('bill-comment-form'));
        const mine = () => screen.getAllByTestId('bill-comment').filter((c) => c.textContent?.includes('Too low by half.'));
        expect(mine()).toHaveLength(1);
        expect(mine()[0]).toHaveTextContent('Sending');
        expect(box().value).toBe('');
        expect(box().readOnly).toBe(true);
        // Its own signal's read lands before the answer: one line, not two.
        h.subsets = { 'gov_bill&': billRecord({}, { comments: { state: 'ok', data: { rows: [{ id: 2, person: person(5, 'Me'), content: 'Too low by half.', createdAt: '2026-09-26T00:00:00Z' }], meta: { cap: 200, returned: 1, saturated: false, oldestIncludedAt: null } } } }) };
        await act(async () => { window.dispatchEvent(new CustomEvent(GOVERNMENT_UPDATE_EVENT, { detail: { kind: 'bill', id: 7 } })); });
        expect(mine()).toHaveLength(1);
        expect(mine()[0]).not.toHaveTextContent('Sending');
        // The read after the answer never answers here: the box is free all the same.
        h.subsets = { 'gov_bill&': new Error('down') };
        await act(async () => { gate.yes({ id: 2 }); });
        expect(box().readOnly).toBe(false);
        expect(mine()).toHaveLength(1);
        expect(h.rpc).toHaveBeenCalledWith('gov:add_legislation_comment', { legislationId: 7, content: 'Too low by half.' });
    });

    it('a refused comment leaves the debate and comes back to the box', async () => {
        h.rpc.mockImplementation(async () => { throw new Error('This bill is not on the floor.'); });
        billPage();
        fireEvent.change(await screen.findByLabelText('Add to the debate'), { target: { value: 'Too low.' } });
        await act(async () => { fireEvent.submit(screen.getByTestId('bill-comment-form')); });
        expect(screen.getAllByTestId('bill-comment').some((c) => c.textContent?.includes('Too low.'))).toBe(false);
        expect((screen.getByLabelText('Add to the debate') as HTMLTextAreaElement).value).toBe('Too low.');
        expect(h.toast.mock.calls[0][3]).toMatchObject({ description: 'This bill is not on the floor.' });
    });
});

describe('a motion: your vote paints, then settles', () => {
    const open = (over: Record<string, unknown> = {}) => motionRecord({ isSecretBallot: false, restrictedToOfficeIds: [], restrictedOffices: [], tally: { for: 3, against: 2, abstain: 0 }, ...over });

    it('an open motion says your choice from the press; the turnout and the tally are the read\'s', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        h.subsets = { 'gov_motion&': open() };
        motionPage();
        const turnout = (await screen.findByTestId('motion-turnout-words')).textContent;
        fireEvent.click(screen.getByTestId('motion-vote-against'));
        expect(screen.getByTestId('motion-my-vote')).toHaveTextContent('You voted against.');
        expect(screen.queryByTestId('motion-vote-for')).toBeNull();
        expect(screen.getByTestId('motion-turnout-words').textContent).toBe(turnout);
        expect(screen.getByTestId('motion-tally')).toHaveTextContent('3 for · 2 against · 0 abstained');
        await act(async () => { gate.no(new Error('Voting has closed.')); });
        expect(screen.queryByTestId('motion-my-vote')).toBeNull();
        expect(screen.getByTestId('motion-vote-for')).toBeInTheDocument();
        expect(h.toast.mock.calls[0][3]).toMatchObject({ description: 'Voting has closed.' });
    });

    it('the stage verbs wait for your own vote: no Conclude and no Cancel over one the server has not taken', async () => {
        h.perms = new Set(['gov:view', 'gov:participate', 'gov:manage']);
        const gate = held(); const read = held();
        h.rpc.mockImplementation((a: string) => (a === 'gov:cast_motion_vote' ? gate.p : Promise.resolve({})));
        h.subsets = { 'gov_motion&': open() };
        motionPage();
        fireEvent.click(await screen.findByTestId('motion-vote-against'));
        fireEvent.click(screen.getByTestId('motion-conclude'));
        await act(async () => undefined);
        expect(screen.getByTestId('motion-conclude')).toBeDisabled();
        expect(screen.getByTestId('motion-cancel')).toBeDisabled();
        expect(h.rpc.mock.calls.map((c) => c[0])).toEqual(['gov:cast_motion_vote']);
        h.subsets = { 'gov_motion&': read.p };
        await act(async () => { gate.yes({}); });
        expect(screen.getByTestId('motion-conclude')).toBeDisabled();
        await act(async () => { read.yes(open()); });
        expect(screen.getByTestId('motion-conclude')).toBeEnabled();
    });

    it('a secret motion paints that you voted and nothing of how, before the answer and after it', async () => {
        const gate = held();
        h.rpc.mockImplementation(() => gate.p);
        h.subsets = { 'gov_motion&': motionRecord({ restrictedToOfficeIds: [], restrictedOffices: [] }) };
        motionPage();
        fireEvent.click(await screen.findByTestId('motion-vote-for'));
        expect(screen.getByTestId('motion-my-vote').textContent).toBe("You've voted.");
        h.subsets = { 'gov_motion&': new Error('down') };
        await act(async () => { gate.yes({}); });
        await screen.findByTestId('motion-stale');
        expect(screen.getByTestId('motion-my-vote').textContent).toBe("You've voted.");
        expect(screen.queryByTestId('motion-tally')).toBeNull();
    });
});
