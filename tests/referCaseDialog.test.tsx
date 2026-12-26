import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { permissionSatisfied } from '../lib/permissionImplications';
import { parseGovPageSize } from '../lib/governmentReads';

// =============================================================================
// Refer a case (24r as the form's copy), rendered. Step 1 offers only the kinds this referrer may bring (a dispute
// always; a challenge from a LIVE seat with a power; removal from office only while the court hears it); step 2 picks ids
// and takes the allegation and the attestation (with its route to People Ops); step 3 is the server's forecast or its
// refusal, in its words, and Refer the case is offered only on a forecast. The verb itself is offered only to a viewer
// the bundle's `mayRefer` names (lib/moduleNav.ts).
// =============================================================================

const h = vi.hoisted(() => ({
    rpc: vi.fn(async (_action: string, _payload: Record<string, unknown>): Promise<unknown> => null),
    toast: vi.fn(),
    positions: [] as unknown[],
    holders: [] as unknown[],
    hearsRemoval: null as boolean | null,
    bundle: true,
    refreshGovernment: vi.fn(async () => undefined),
    subset: vi.fn(async (_q: string): Promise<unknown> => null),
    confirm: vi.fn(async (_o: { title: string }): Promise<boolean> => true),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 5, name: 'T. Vance' }, hasPermission: () => true }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentConfig: h.bundle ? { justiceMode: 'court', justiceHearsRemoval: h.hearsRemoval } : null, refreshGovernment: h.refreshGovernment,
        governmentPositions: h.positions, governmentPositionHolders: h.holders,
    }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        members: [{ id: 5, name: 'T. Vance' }, { id: 30, name: 'Ens Park' }, { id: 31, name: 'Lt Okafor' }],
        usersMeta: { cap: 500, returned: 3, saturated: false },
    }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q) } }));

const ORDERS_PAGE = { govOrders: [], govOrdersMeta: { cap: 20, returned: 0, saturated: false }, govOrdersNext: null };
const ELECTIONS_PAGE = {
    govElections: [{ id: 4, title: 'Chancellor, autumn term', status: 'Concluded' }],
    govElectionsMeta: { cap: 20, returned: 1, saturated: false }, govElectionsNext: null,
};
/** The Government list readers' own page-size check (api/query.ts parseGovPageSize): any other size is a 400 before a reader runs. */
const refusedLimit = (q: string): boolean => parseGovPageSize(new URLSearchParams(q.slice(q.indexOf('&') + 1)).get('limit') ?? undefined) === null;
const answerSubset = async (q: string): Promise<unknown> => {
    if (refusedLimit(q)) throw new Error('Invalid limit');
    return q.startsWith('gov_elections') ? ELECTIONS_PAGE : ORDERS_PAGE;
};

import ReferCaseDialog from '../components/views/government/justice/ReferCaseDialog';
import { GOVERNMENT_NAV, visibleActions } from '../lib/moduleNav';
import type { ViewGateContext } from '../lib/navManifest';

const ISSUING = { id: 1, name: 'Quartermaster-General', canIssueOrders: true };
const TITLE_ONLY = { id: 2, name: 'Herald' };
const onClose = vi.fn();
const onReferred = vi.fn();
const mount = (onPeopleOps: (() => void) | null = null) => render(<ReferCaseDialog onClose={onClose} onReferred={onReferred} onPeopleOps={onPeopleOps} />);
const kindValues = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[name="refer-kind"]')).map((i) => i.value);
const FORECAST = '5 judges can sit; a bench of 1 will be drawn at random.';
const previewCalls = () => h.rpc.mock.calls.filter(([a]) => a === 'gov:preview_case');

/** Dispute with Ens Park, the allegation typed. */
async function pickDispute() {
    fireEvent.click(screen.getByLabelText(/A dispute between members/));
    fireEvent.click(within(screen.getByTestId('refer-member-pick')).getByRole('radio', { name: /Ens Park/ }));
    fireEvent.change(screen.getByTestId('refer-allegation'), { target: { value: 'He kept my share of the salvage run on 2 September.' } });
}

beforeEach(() => {
    h.bundle = true;
    h.refreshGovernment.mockClear();
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.positions = [];
    h.holders = [];
    h.hearsRemoval = null;
    h.subset.mockReset();
    h.subset.mockImplementation(answerSubset);
    h.toast.mockReset();
    onClose.mockReset();
    onReferred.mockReset();
    h.rpc.mockReset();
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'gov:preview_case') return { mode: 'court', basis: 'party', kind: 'member_dispute', kinds: ['member_dispute'], benchSize: 1, eligibleCount: 5, forecast: FORECAST, refusal: null };
        if (action === 'gov:refer_case') return { caseId: '6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293', ref: '2026-05', mode: 'court', benchSize: 1 };
        return null;
    });
});
afterEach(cleanup);

describe('step 1: the kinds this referrer may bring', () => {
    it('a member with no seat brings a dispute only; contested conduct is said to come from People Ops', () => {
        mount();
        expect(kindValues()).toEqual(['member_dispute']);
        expect(screen.queryByTestId('refer-offices-unread')).toBeNull();
        expect(screen.getByTestId('refer-conduct-from')).toHaveTextContent('Contested conduct comes to the court from People Ops');
    });

    it('with the offices not read it says so, with Try again: a dispute is not all a seat may bring', () => {
        mount().unmount();
        h.bundle = false;
        mount();
        expect(kindValues()).toEqual(['member_dispute']);
        expect(screen.getByTestId('refer-offices-unread')).toHaveTextContent("Couldn't read the offices.");
        fireEvent.click(within(screen.getByTestId('refer-offices-unread')).getByRole('button', { name: 'Try again' }));
        expect(h.refreshGovernment).toHaveBeenCalledTimes(1);
    });

    it('a live seat with a power adds the order or election challenge; removal only while the court hears it', () => {
        h.positions = [ISSUING];
        h.holders = [{ id: 11, userId: 5, positionId: 1 }];
        const a = mount();
        expect(kindValues()).toEqual(['member_dispute', 'order_or_election']);
        a.unmount();
        h.hearsRemoval = true;
        mount();
        expect(kindValues()).toEqual(['member_dispute', 'order_or_election', 'office_removal']);
    });

    it('a title-only seat, an ended seat, or another member\'s seat brings no challenge', () => {
        h.hearsRemoval = true;
        h.positions = [ISSUING, TITLE_ONLY];
        for (const holders of [
            [{ id: 12, userId: 5, positionId: 2 }],
            [{ id: 11, userId: 5, positionId: 1, endedAt: '2026-01-01T00:00:00Z' }],
            [{ id: 11, userId: 5, positionId: 1, termEndsAt: '2020-01-01T00:00:00Z' }],
            [{ id: 13, userId: 30, positionId: 1 }],
        ]) {
            h.holders = holders;
            const a = mount();
            expect(kindValues(), JSON.stringify(holders)).toEqual(['member_dispute']);
            a.unmount();
        }
    });
});

describe('step 3: the server\'s forecast or its refusal', () => {
    it('the choice is asked of the server in ids, and its forecast is said', async () => {
        mount();
        await pickDispute();
        expect(await screen.findByTestId('refer-forecast')).toHaveTextContent(FORECAST);
        expect(previewCalls().at(-1)?.[1]).toEqual({ basis: 'party', kind: 'member_dispute', targetUserId: 30 });
    });

    it('a refusal the forecast carries (NO_BENCH) is said in its words, and the case cannot be sent', async () => {
        h.rpc.mockImplementation(async (action: string) => (action === 'gov:preview_case'
            ? { forecast: null, refusal: { code: 'NO_BENCH', words: "Not enough judges without a conflict to hear this case. It can't be heard." } }
            : null));
        mount();
        await pickDispute();
        fireEvent.click(screen.getByTestId('refer-in-game'));
        expect(await screen.findByTestId('refer-refusal')).toHaveTextContent("Not enough judges without a conflict to hear this case. It can't be heard.");
        expect(screen.queryByTestId('refer-forecast')).toBeNull();
        expect(screen.getByTestId('refer-submit')).toBeDisabled();
    });

    it('a refusal the preview throws (CANT_BE_NAMED) is said in the server\'s words, with Check again', async () => {
        let n = 0;
        h.rpc.mockImplementation(async (action: string) => {
            if (action !== 'gov:preview_case') return null;
            n += 1;
            if (n === 1) throw new Error("That person can't be named in a case.");
            return { forecast: FORECAST, refusal: null };
        });
        mount();
        await pickDispute();
        expect(await screen.findByTestId('refer-refusal')).toHaveTextContent("That person can't be named in a case.");
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
        expect(await screen.findByTestId('refer-forecast')).toHaveTextContent(FORECAST);
    });
});

describe('step 2: the attestation and its route', () => {
    it('nothing is sent until "This is about conduct in the game" is ticked; then the case goes with inGame and the allegation', async () => {
        mount();
        await pickDispute();
        await screen.findByTestId('refer-forecast');
        expect(screen.getByTestId('refer-submit')).toBeDisabled();
        fireEvent.click(screen.getByTestId('refer-in-game'));
        expect(screen.getByTestId('refer-submit')).toBeEnabled();
        fireEvent.click(screen.getByTestId('refer-submit'));
        await waitFor(() => expect(onReferred).toHaveBeenCalledWith('6a7b8c9d-0e1f-4a2b-9c3d-4e5f60718293'));
        const sent = h.rpc.mock.calls.find(([a]) => a === 'gov:refer_case')?.[1];
        expect(sent).toEqual({ basis: 'party', kind: 'member_dispute', targetUserId: 30, allegation: 'He kept my share of the salvage run on 2 September.', inGame: true });
        expect(h.toast).toHaveBeenCalledWith('Case 2026-05 opened', expect.anything(), '', expect.objectContaining({ variant: 'success' }));
    });

    it('a refusal at sending is said in the server\'s words and the dialog stays open', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'gov:preview_case') return { forecast: FORECAST, refusal: null };
            throw new Error('The court hears conduct in the game only. Take anything else to People Ops.');
        });
        mount();
        await pickDispute();
        fireEvent.click(screen.getByTestId('refer-in-game'));
        await screen.findByTestId('refer-forecast');
        fireEvent.click(screen.getByTestId('refer-submit'));
        expect(await screen.findByTestId('refer-error')).toHaveTextContent('The court hears conduct in the game only.');
        expect(onReferred).not.toHaveBeenCalled();
    });

    it('something outside the game: a People Ops officer is sent to open a case there; anyone else is told whom to tell', () => {
        const toPeopleOps = vi.fn();
        const a = mount(toPeopleOps);
        fireEvent.click(screen.getByLabelText(/A dispute between members/));
        fireEvent.click(within(screen.getByTestId('refer-outside')).getByRole('button', { name: 'Open a People Ops case' }));
        expect(toPeopleOps).toHaveBeenCalledTimes(1);
        a.unmount();
        mount(null);
        fireEvent.click(screen.getByLabelText(/A dispute between members/));
        expect(screen.getByTestId('refer-outside')).toHaveTextContent('Tell a People Ops officer.');
        expect(within(screen.getByTestId('refer-outside')).queryByRole('button')).toBeNull();
    });

    it('the four things the court may never do are stated', () => {
        mount();
        const never = screen.getByTestId('refer-never');
        for (const t of ['Ban anyone', 'Touch anything outside the game', 'Reach another org', 'Overrule the owner']) expect(never).toHaveTextContent(t);
    });

    // Below lg the rail falls under the steps, after the box, so step 2 says them above it there and the rail is drawn
    // from lg only. jsdom applies no media query: the display classes are the breakpoint, and the document order is what a
    // phone reads.
    it('below lg the four lines come inside step 2, before the attestation; the rail is drawn from lg only', () => {
        mount();
        expect(screen.getByTestId('refer-never')).toHaveClass('hidden', 'lg:flex');
        fireEvent.click(screen.getByLabelText(/A dispute between members/));
        const inStep = screen.getByTestId('refer-never-step');
        expect(inStep).toHaveClass('flex', 'lg:hidden');
        for (const t of ['Ban anyone', 'Touch anything outside the game', 'Reach another org', 'Overrule the owner']) expect(inStep).toHaveTextContent(t);
        const attest = screen.getByTestId('refer-attest');
        expect(inStep.compareDocumentPosition(attest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByTestId('refer-allegation').compareDocumentPosition(inStep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(within(inStep).getByRole('heading', { name: 'The court may never' })).toBeInTheDocument();
    });
});

describe('the verb', () => {
    const ctx = (mayRefer: boolean | null, extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
        hasPermission: (p) => permissionSatisfied(['gov:view'], p), isClient: false, features: {}, governmentsEnabled: true,
        government: { justice: { mode: 'court', involvedOpen: null, mayRefer } }, ...extra,
    });
    const offered = (c: ViewGateContext) => visibleActions(GOVERNMENT_NAV, c).some((a) => a.key === 'refer');

    it('is offered only to a viewer mayRefer names: never on false or not known, never to a Client', () => {
        expect(offered(ctx(true))).toBe(true);
        expect(offered(ctx(false))).toBe(false);
        expect(offered(ctx(null))).toBe(false);
        expect(offered(ctx(true, { isClient: true }))).toBe(false);
        expect(offered(ctx(true, { governmentsEnabled: false }))).toBe(false);
    });
});

describe('The election picker reads the elections itself, and a failed read is said', () => {
    async function openElections() {
        h.positions = [ISSUING];
        h.holders = [{ id: 11, userId: 5, positionId: 1 }];
        mount();
        fireEvent.click(screen.getByLabelText(/Whether an order or election was proper/));
        fireEvent.click(screen.getByLabelText('An election'));
        return screen.getByTestId('refer-election-pick');
    }

    it('a read that failed says it could not read them with Try again, never "no election"; Try again lists them', async () => {
        let fail = true;
        h.subset.mockImplementation(async (q: string) => {
            if (q.startsWith('gov_elections') && fail) throw new Error('timeout');
            return answerSubset(q);
        });
        const pick = await openElections();
        expect(await within(pick).findByText("Couldn't read the elections.")).toBeInTheDocument();
        expect(within(pick).queryByText(/No election/)).toBeNull();
        expect(within(pick).queryByRole('radio')).toBeNull();
        fail = false;
        fireEvent.click(within(pick).getByRole('button', { name: 'Try again' }));
        expect(await within(pick).findByRole('radio', { name: /Chancellor, autumn term/ })).toBeInTheDocument();
        expect(within(pick).queryByText("Couldn't read the elections.")).toBeNull();
    });

    it('it asks the server for every status but Draft, in SQL, and only a read that answered empty says none was called', async () => {
        h.subset.mockImplementation(async (q: string) => (q.startsWith('gov_elections')
            ? { govElections: [], govElectionsMeta: { cap: 20, returned: 0, saturated: false }, govElectionsNext: null }
            : ORDERS_PAGE));
        const pick = await openElections();
        expect(await within(pick).findByText('No election has been called.')).toBeInTheDocument();
        const asked = h.subset.mock.calls.map(([q]) => q).filter((q) => q.startsWith('gov_elections'));
        const status = new URLSearchParams(asked[0].slice('gov_elections&'.length)).get('status')?.split(',') ?? [];
        expect(status).not.toContain('Draft');
        expect(status).toEqual(expect.arrayContaining(['Candidacy', 'Voting', 'Counting', 'Counted', 'Concluded', 'Void', 'Cancelled', 'Runoff']));
    });

    it('both pickers ask for a page size the readers accept, so the elections and the orders list (a refused size could only ever fail)', async () => {
        const pick = await openElections();
        expect(await within(pick).findByRole('radio', { name: /Chancellor, autumn term/ })).toBeInTheDocument();
        fireEvent.click(screen.getByLabelText('An order'));
        const orders = screen.getByTestId('refer-order-pick');
        expect(await within(orders).findByText('No order has been issued.')).toBeInTheDocument();
        expect(within(orders).queryByText("Couldn't read the orders.")).toBeNull();
        const asked = h.subset.mock.calls.map(([q]) => q);
        expect(asked.some((q) => q.startsWith('gov_elections'))).toBe(true);
        expect(asked.some((q) => q.startsWith('gov_orders'))).toBe(true);
        for (const q of asked) expect(refusedLimit(q), q).toBe(false);
    });

    it('an answer not in the elections page shape is a failed read, not an empty one', async () => {
        h.subset.mockImplementation(async (q: string) => (q.startsWith('gov_elections') ? { govElections: [] } : ORDERS_PAGE));
        const pick = await openElections();
        expect(await within(pick).findByText("Couldn't read the elections.")).toBeInTheDocument();
        expect(within(pick).queryByText(/No election/)).toBeNull();
    });
});

// Refer a case is a page of its own (shell/GovFormPage.tsx), and leaving it keeps the dialog's question.
describe('a page of its own', () => {
    it('Cancel and a crumb ask before dropping what was written: Keep stays with the text, Discard goes where the crumb goes', async () => {
        const toCases = vi.fn();
        render(<ReferCaseDialog onClose={onClose} onReferred={onReferred} onPeopleOps={null} crumbs={[{ label: 'Government' }, { label: 'Cases', onClick: toCases }]} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Refer a case' })).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).toBeNull();
        // Nothing written: Cancel leaves at once.
        fireEvent.click(screen.getByTestId('refer-cancel'));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(h.confirm).not.toHaveBeenCalled();
        await pickDispute();
        h.confirm.mockResolvedValueOnce(false);
        fireEvent.click(screen.getByTestId('refer-cancel'));
        await waitFor(() => expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard this case?' })));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('refer-allegation')).toHaveValue('He kept my share of the salvage run on 2 September.');
        fireEvent.click(screen.getByRole('button', { name: 'Cases' }));
        await waitFor(() => expect(toCases).toHaveBeenCalledTimes(1));
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
