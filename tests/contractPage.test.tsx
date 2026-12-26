import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import React from 'react';
import type { ContractPageView, ContractStageView } from '../lib/marketplaceReads';

// =============================================================================
// =============================================================================
// The rail: Proposed · Accepted · In progress (n of m stages) · Delivered · Complete, the step under way current, its pulse
// only while the trade is in progress (1o: the module's one loop). The money state of a stage is our own side's only: drawn
// for a viewer acting for an org side, never for a member side, whatever the answer carries. What happens next is one verb
// with its effect said before the click. The conversation is marked, written through post_message, closed once the contract
// has ended. Rate once complete, once a side.

const h = vi.hoisted(() => ({
    rpc: vi.fn(),
    openMarketplace: vi.fn(),
    toast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    view: null as unknown,
    perms: new Set<string>(),
    orgMeta: undefined as unknown,
    roleId: 4,
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc, orgMeta: h.orgMeta }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMarketplace: h.openMarketplace }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: "Jim's Rescue" } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: h.confirm }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: { id: 7, roleId: h.roleId }, hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ userId }: { userId?: number }) => <span data-testid="member-chip">{`member ${userId}`}</span>,
    MemberAvatar: () => null,
}));

import ContractPage from '../components/views/marketplace/contracts/ContractPage';
import ContractsPage from '../components/views/marketplace/contracts/ContractsPage';
import ContractRail from '../components/views/marketplace/contracts/ContractRail';
import { moneyOf, nextStepOf, railOf } from '../components/views/marketplace/contracts/contractModel';
import { CANCEL_OUTCOME_WORDS, MARKETPLACE_WORDS } from '../lib/marketplace';

const ID = 'c0000000-0000-4000-8000-0000000000c1';
const stage = (id: number, sort: number, over: Partial<ContractStageView> = {}): ContractStageView => ({
    id, sortOrder: sort, title: `Load ${sort + 1}`, quantity: 160, amountUec: 14080, deliveredAt: null, receivedAt: null, unwoundAt: null, ...over,
});
/** Our org sells to T. Vance (a member of another org): load 1 paid, load 2 delivered and awaiting payment, load 3 not yet. */
const view = (over: Partial<ContractPageView> = {}): ContractPageView => ({
    id: ID, reference: 'MKT-C0000000', title: 'Refined quantanium', kind: 'item', status: 'in_progress',
    rail: { status: over.status ?? 'in_progress', stages: { total: 3, delivered: 2, received: 0 } },
    standing: { side: 'seller', asOrg: true },
    seller: { kind: 'org', own: true },
    buyer: { kind: 'guest', label: { handle: 'T. Vance', orgCode: 'ARDNT' } },
    listingId: null,
    terms: { quantity: 480, totalUec: 42240, note: { text: 'Collected from Bay 3 in three loads. Buyer supplies the hauler.', capture: 'classified' }, considerations: [] },
    proposedAt: '2026-09-12T10:00:00Z', acceptedAt: '2026-09-12T12:00:00Z', deliveredAt: null, completedAt: null, cancelledAt: null,
    cancelReason: null,
    cancelOutcome: { outcome: 'delivered_stand', words: CANCEL_OUTCOME_WORDS.delivered_stand },
    deliveryBlocked: null,
    stages: [
        stage(1, 0, { deliveredAt: '2026-09-12T13:00:00Z', money: { state: 'line', status: 'collected' } }),
        stage(2, 1, { deliveredAt: '2026-09-14T13:00:00Z', money: { state: 'line', status: 'receivable' } }),
        stage(3, 2, { money: { state: 'not_yet' } }),
    ],
    milestones: [],
    acts: [
        { id: 1, act: 'proposed', side: 'buyer', asOrg: false, stageId: null, at: '2026-09-12T10:00:00Z', by: { kind: 'guest', label: { handle: 'T. Vance', orgCode: 'ARDNT' } } },
        { id: 2, act: 'accepted', side: 'seller', asOrg: true, stageId: null, at: '2026-09-12T12:00:00Z', by: { kind: 'member', memberId: 11 } },
    ],
    thread: {
        messages: [
            { id: 31, author: { kind: 'member', memberId: 11 }, mine: true, body: { text: "Second load's on the pad.", capture: 'classified' }, at: '2026-09-14T10:00:00Z' },
            { id: 32, author: { kind: 'guest', label: { handle: 'T. Vance', orgCode: 'ARDNT' } }, mine: false, body: { text: 'Got it. Sending the aUEC tonight.', capture: 'classified' }, at: '2026-09-14T11:00:00Z' },
        ],
        next: null,
    },
    ratings: [],
    ...over,
});
/** The same contract as the member buyer reads it (the wire never carries money to him; here it does, to prove the page). */
const BUYER = (over: Partial<ContractPageView> = {}) => view({ standing: { side: 'buyer', asOrg: false }, ...over });

beforeEach(() => {
    h.rpc.mockReset();
    h.openMarketplace.mockReset();
    h.toast.mockReset();
    h.perms = new Set();
    h.orgMeta = undefined;
    h.roleId = 4;
    h.view = view();
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'marketplace:contract_page') { if (h.view instanceof Error) throw h.view; return h.view; }
        return {};
    });
});

const mount = async () => {
    const r = render(<ContractPage id={ID} />);
    await waitFor(() => expect(screen.getByTestId('contract-title')).toBeInTheDocument());
    return r;
};
const sent = (action: string) => h.rpc.mock.calls.filter(([a]) => a === action);

// A party reports the contract (report_contract) while the Marketplace is on for them; hidden, never greyed, while it is off
// or without marketplace:contract; an ended contract keeps it; a refusal is said in the dialog.
describe('Report on the contract page', () => {
    const ON = { features: { marketplace: { enabled: true }, finances: { enabled: true } }, clientRoleId: 9 };
    beforeEach(() => {
        h.perms = new Set(['marketplace:view', 'marketplace:contract']);
        h.orgMeta = ON;
    });

    it('a party holding marketplace:contract reports it: report_contract by name, the reason and the words', async () => {
        h.view = BUYER({ status: 'cancelled', cancelOutcome: null, cancelledAt: '2026-09-20T10:00:00Z' });
        await mount();
        await act(async () => { fireEvent.click(screen.getByTestId('contract-report')); });
        const dialog = screen.getByRole('dialog', { name: 'Report this contract' });
        fireEvent.change(within(dialog).getByTestId('report-reason'), { target: { value: 'scam' } });
        fireEvent.change(within(dialog).getByRole('textbox', { name: /What happened/ }), { target: { value: 'Never paid for load 2.' } });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('report-send')); });
        expect(sent('marketplace:report_contract')).toEqual([['marketplace:report_contract', { contractId: ID, reasonCategory: 'scam', details: 'Never paid for load 2.' }]]);
        expect(sent('marketplace:report_listing')).toEqual([]);
    });

    it("a refusal is said in the dialog in the server's words while it stays open", async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'marketplace:contract_page') return h.view;
            if (action === 'marketplace:report_contract') throw new Error('That is no longer available.');
            return {};
        });
        await mount();
        await act(async () => { fireEvent.click(screen.getByTestId('contract-report')); });
        const dialog = screen.getByRole('dialog', { name: 'Report this contract' });
        fireEvent.change(within(dialog).getByTestId('report-reason'), { target: { value: 'scam' } });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('report-send')); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('That is no longer available.'));
        expect(dialog).toHaveAttribute('open');
    });

    it('hidden without marketplace:contract, while the Marketplace is off, and for a Client while it is off for Clients', async () => {
        h.perms = new Set(['marketplace:view']);
        const first = await mount();
        expect(screen.queryByTestId('contract-report')).toBeNull();
        first.unmount();

        h.perms = new Set(['marketplace:view', 'marketplace:contract']);
        h.orgMeta = { ...ON, features: { marketplace: { enabled: false }, finances: { enabled: true } } };
        const second = await mount();
        expect(screen.queryByTestId('contract-report')).toBeNull();
        second.unmount();

        h.orgMeta = { ...ON, features: { marketplace: { enabled: true, client_visible: false }, finances: { enabled: true } } };
        h.roleId = 9;
        const third = await mount();
        expect(screen.queryByTestId('contract-report')).toBeNull();
        third.unmount();

        h.roleId = 4;
        await mount();
        expect(screen.getByTestId('contract-report')).toBeInTheDocument();
    });
});

describe('the rail', () => {
    it('in progress: Proposed and Accepted done, In progress current with its stage count, and the pulse; the dates under the steps', async () => {
        await mount();
        const rail = screen.getByTestId('contract-rail');
        expect(rail).toHaveAttribute('data-rail-current', 'in_progress');
        expect(rail).toHaveAttribute('data-pulse', 'on');
        expect(screen.getByTestId('contract-pulse').firstElementChild?.className).toMatch(/animate-pulse-live/);
        expect(within(rail).getByTestId('passage-count')).toHaveTextContent('2 of 3');
        const items = within(rail).getAllByRole('listitem');
        expect(items.map((i) => i.getAttribute('data-state'))).toEqual(['done', 'done', 'current', 'pending', 'pending']);
        expect(items[0]).toHaveTextContent('12 Sep');
        expect(within(rail).getByRole('list')).toHaveAccessibleName('In progress, 2 of 3 stages delivered');
    });

    it('no pulse once delivered, complete or ended; a cancelled contract shows the steps it reached and where it ended', () => {
        const stages = { total: 3, delivered: 3, received: 0 };
        expect(railOf({ status: 'delivered', stages })).toMatchObject({ current: 'completed', pulse: false });
        expect(railOf({ status: 'completed', stages })).toMatchObject({ current: '', pulse: false, done: ['proposed', 'accepted', 'in_progress', 'delivered', 'completed'] });
        expect(railOf({ status: 'proposed', stages: { total: 1, delivered: 0, received: 0 } })).toMatchObject({ current: 'proposed', pulse: false });
        expect(railOf({ status: 'accepted', stages: { total: 2, delivered: 0, received: 0 } })).toMatchObject({ current: 'in_progress', pulse: true });
        const ended = railOf({ status: 'cancelled', stages: { total: 3, delivered: 1, received: 0 } }, { acceptedAt: '2026-09-12T12:00:00Z' });
        expect(ended.steps.map((s) => s.key)).toEqual(['proposed', 'accepted', 'in_progress', 'cancelled']);
        expect(ended.steps.at(-1)).toMatchObject({ label: 'Cancelled', tone: 'risk' });
        expect(ended.pulse).toBe(false);
    });
});

describe('the money state is our own side\'s only', () => {
    it('acting for the org: each stage\'s line in its words; a line not written offers Retry, which sends the stage', async () => {
        h.view = view({ stages: [stage(1, 0, { deliveredAt: '2026-09-12T13:00:00Z', money: { state: 'not_written', words: 'Payment line not written' } }), stage(2, 1, { money: { state: 'not_yet' } })] });
        await mount();
        const money = screen.getAllByTestId('stage-money');
        expect(money.map((m) => m.textContent)).toEqual(['Payment line not writtenRetry', 'Not yet']);
        fireEvent.click(within(money[0]).getByRole('button', { name: 'Retry' }));
        await waitFor(() => expect(sent('marketplace:retry_stage_money')).toEqual([['marketplace:retry_stage_money', { contractId: ID, stageId: 1 }]]));
    });

    it('acting for the org: the spine status in the treasury\'s words (paid, awaiting payment)', async () => {
        await mount();
        expect(screen.getAllByTestId('stage-money').map((m) => m.textContent)).toEqual(['Collected', 'Awaiting payment', 'Not yet']);
    });

    it('a member side never sees a money state, whatever the answer carries; the movement is drawn for both sides', async () => {
        h.view = BUYER();
        await mount();
        expect(screen.queryAllByTestId('stage-money')).toEqual([]);
        expect(screen.getAllByTestId('stage-movement').map((m) => m.textContent)).toEqual(['Delivered 12 Sep', 'Delivered 14 Sep', 'Not yet']);
        expect(moneyOf(stage(1, 0, { money: { state: 'line', status: 'confirmed' } }), { side: 'buyer', asOrg: false })).toBeNull();
        expect(moneyOf(stage(1, 0, { money: { state: 'line', status: 'confirmed' } }), { side: 'seller', asOrg: true })).toMatchObject({ word: 'Confirmed' });
    });
});

describe('what happens next: one verb, its effect said before the click', () => {
    it('the seller acting for the org: Mark stage 3 delivered, saying what it records and the money it raises on our desk; the click sends that stage', async () => {
        await mount();
        expect(screen.getByTestId('contract-next-effect')).toHaveTextContent('Load 3 (160) is recorded as delivered and the buyer is told. 14,080 aUEC goes on the org\'s treasury desk as money expected.');
        expect(sent('marketplace:deliver_stage')).toEqual([]);
        fireEvent.click(screen.getByTestId('contract-next-act'));
        expect(screen.getByTestId('contract-next-act')).toHaveTextContent('Mark stage 3 delivered');
        await waitFor(() => expect(sent('marketplace:deliver_stage')).toEqual([['marketplace:deliver_stage', { contractId: ID, stageId: 3 }]]));
    });

    it('the member buyer waits on the seller; once every stage is delivered he confirms, said first', async () => {
        h.view = BUYER();
        await mount();
        expect(screen.getByTestId('contract-next-wait')).toHaveTextContent('Waiting on the seller to deliver stage 3.');
        expect(screen.queryByTestId('contract-next-act')).toBeNull();
        const done = BUYER({ status: 'delivered', rail: { status: 'delivered', stages: { total: 3, delivered: 3, received: 0 } } });
        expect(nextStepOf(done)).toMatchObject({ kind: 'act', verb: 'Confirm received', action: 'marketplace:confirm_received', effect: 'The contract completes and both sides can rate it.' });
    });

    it('an org buying across orgs marks a delivered load Received, its payment said first; an offer is accepted by the side that did not make it', () => {
        const buying = view({
            standing: { side: 'buyer', asOrg: true }, seller: { kind: 'org', own: false, orgId: 'o2', name: 'Ardent Salvage', code: 'ARDNT' }, buyer: { kind: 'org', own: true },
            stages: [stage(1, 0, { deliveredAt: '2026-09-12T13:00:00Z', money: { state: 'not_yet' } }), stage(2, 1)],
        });
        expect(nextStepOf(buying)).toMatchObject({ kind: 'act', verb: 'Mark stage 1 received', action: 'marketplace:receive_stage', stageId: 1 });
        expect((nextStepOf(buying) as { effect: string }).effect).toContain('A 14,080 aUEC payment goes to our treasury desk to approve.');
        const offer = view({ status: 'proposed', rail: { status: 'proposed', stages: { total: 3, delivered: 0, received: 0 } } });
        expect(nextStepOf(offer)).toMatchObject({ kind: 'act', verb: 'Accept the offer', action: 'marketplace:accept_contract' });
        expect(nextStepOf(BUYER({ status: 'proposed' }))).toEqual({ kind: 'wait', words: 'Waiting on the other side to answer your offer.' });
    });

    it('a build held while the seller\'s Blueprints is off is said in the server\'s words, never offered', async () => {
        h.view = view({ deliveryBlocked: { code: 'BUILDS_OFF', words: MARKETPLACE_WORDS.BUILDS_OFF.words } });
        await mount();
        expect(screen.getByTestId('contract-next-blocked')).toHaveTextContent(MARKETPLACE_WORDS.BUILDS_OFF.words);
        expect(screen.queryByTestId('contract-next-act')).toBeNull();
    });
});

describe('ending it early: what survives, said before the click', () => {
    it('The dialog says them again and sends nothing until a reason is given and confirmed', async () => {
        await mount();
        expect(screen.getByTestId('contract-ending-words')).toHaveTextContent(CANCEL_OUTCOME_WORDS.delivered_stand);
        fireEvent.click(screen.getByTestId('contract-cancel'));
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent(CANCEL_OUTCOME_WORDS.delivered_stand);
        const confirm = within(dialog).getByTestId('contract-cancel-confirm');
        expect(confirm).toBeDisabled();
        fireEvent.click(confirm);
        expect(sent('marketplace:cancel_contract')).toEqual([]);
        fireEvent.change(within(dialog).getByTestId('contract-cancel-reason'), { target: { value: '  The hauler fell through.  ' } });
        expect(within(dialog).getByTestId('contract-cancel-reason')).toHaveAttribute('data-capture', 'classified');
        fireEvent.click(within(dialog).getByTestId('contract-cancel-confirm'));
        await waitFor(() => expect(sent('marketplace:cancel_contract')).toEqual([['marketplace:cancel_contract', { contractId: ID, reason: 'The hauler fell through.' }]]));
    });

    it('every delivered: taking each back is said; once ended, the reason is drawn marked and no cancel is offered', async () => {
        h.view = view({ status: 'delivered', cancelOutcome: { outcome: 'unwind', words: CANCEL_OUTCOME_WORDS.unwind } });
        const r = await mount();
        expect(screen.getByTestId('contract-ending-words')).toHaveTextContent(CANCEL_OUTCOME_WORDS.unwind);
        r.unmount();
        h.view = view({ status: 'cancelled', cancelOutcome: null, cancelledAt: '2026-09-15T00:00:00Z', cancelReason: { text: 'Buyer went quiet', capture: 'classified' } });
        await mount();
        expect(screen.queryByTestId('contract-cancel')).toBeNull();
        expect(within(screen.getByTestId('contract-ended')).getByText('Buyer went quiet')).toHaveAttribute('data-capture', 'classified');
    });
});

describe('the conversation, and rating once complete', () => {
    it('each message marked; a message sent through post_message; closed once ended', async () => {
        const r = await mount();
        for (const m of screen.getAllByTestId('contract-message')) expect(m.querySelector('p')).toHaveAttribute('data-capture', 'classified');
        fireEvent.change(screen.getByTestId('contract-message-input'), { target: { value: '  Third load at 20:00.  ' } });
        fireEvent.click(screen.getByTestId('contract-message-send'));
        await waitFor(() => expect(sent('marketplace:post_message')).toEqual([['marketplace:post_message', { contractId: ID, body: 'Third load at 20:00.' }]]));
        r.unmount();
        h.view = view({ status: 'completed', cancelOutcome: null });
        await mount();
        expect(screen.queryByTestId('contract-compose')).toBeNull();
        expect(screen.getByTestId('contract-conversation-closed')).toHaveTextContent(MARKETPLACE_WORDS.CONVERSATION_CLOSED.words);
    });

    it('On a conversation longer than a page, the message just sent shows at the end without Show later messages', async () => {
        const long = { ...(h.view as ContractPageView).thread, next: 32 };
        h.view = view({ thread: long });
        const posted = { id: 40, author: { kind: 'member', memberId: 11 }, mine: true, body: { text: 'Third load at 20:00.', capture: 'classified' }, at: '2026-09-14T12:00:00Z' };
        const base = h.rpc.getMockImplementation()!;
        h.rpc.mockImplementation(async (action: string, p: Record<string, unknown>) => {
            if (action === 'marketplace:thread' && p.after === 32) return { messages: [{ id: 33, author: { kind: 'member', memberId: 11 }, mine: true, body: { text: 'Loaded.', capture: 'classified' }, at: '2026-09-14T11:30:00Z' }], next: 33 };
            if (action === 'marketplace:thread' && p.after === 33) return { messages: [posted], next: null };
            return base(action, p);
        });
        await mount();
        expect(screen.getByRole('button', { name: 'Show later messages' })).toBeInTheDocument();
        fireEvent.change(screen.getByTestId('contract-message-input'), { target: { value: 'Third load at 20:00.' } });
        fireEvent.click(screen.getByTestId('contract-message-send'));
        await waitFor(() => expect(screen.getAllByTestId('contract-message')).toHaveLength(4));
        const said = screen.getAllByTestId('contract-message').map((m) => m.textContent ?? '');
        expect(said[2]).toContain('Loaded.');
        expect(said[3]).toContain('Third load at 20:00.');
        expect(screen.queryByRole('button', { name: 'Show later messages' })).toBeNull();
    });

    it('complete and not yet rated by our side: Rate, sent with the stars; once our side rated, no form', async () => {
        h.view = view({ status: 'completed', cancelOutcome: null, ratings: [{ id: 5, raterSide: 'buyer', stars: 5, feedback: { text: 'Loaded in ten minutes', capture: 'classified' }, at: '2026-09-16T00:00:00Z' }] });
        const r = await mount();
        fireEvent.click(screen.getByRole('radio', { name: '4 stars' }));
        fireEvent.click(screen.getByTestId('contract-rate-send'));
        await waitFor(() => expect(sent('marketplace:rate_contract')).toEqual([['marketplace:rate_contract', { contractId: ID, stars: 4, feedback: null }]]));
        r.unmount();
        h.view = view({ status: 'completed', cancelOutcome: null, ratings: [{ id: 6, raterSide: 'seller', stars: 4, feedback: null, at: '2026-09-16T00:00:00Z' }] });
        await mount();
        expect(screen.queryByTestId('contract-rate')).toBeNull();
    });

    it('unseen is the server\'s ONE 404 in its words', async () => {
        h.view = Object.assign(new Error(MARKETPLACE_WORDS.RECORD_GONE.words), { status: 404 });
        render(<ContractPage id={ID} />);
        expect(await screen.findByTestId('contract-gone')).toHaveTextContent(MARKETPLACE_WORDS.RECORD_GONE.words);
    });
});

// The milestones are the seller's to tick (toggle_milestone refuses anyone else as a security denial); each side opens its
// Trading record (the other side by this contract, never a member id); the page is two columns from lg; My contracts' rows
// say the step they stand at with its n of m, and who they are with where the With column is not drawn.
const GUEST = { kind: 'guest' as const, label: { handle: 'T. Vance', orgCode: 'ARDNT' } };
const MILESTONES = [{ id: 41, sortOrder: 0, title: 'Hauler at the bay', description: null, completedAt: null }];

describe('milestones, the sides\' records and the columns', () => {
    it('a member buyer reads the plain milestones but is never offered Done', async () => {
        h.view = BUYER({ milestones: MILESTONES, seller: GUEST, buyer: { kind: 'member', memberId: 7 } });
        await mount();
        const card = screen.getByTestId('contract-milestones');
        expect(card).toHaveTextContent('Hauler at the bay');
        expect(within(card).queryByRole('button')).toBeNull();
    });

    it('the seller ticks one: Done sends toggle_milestone for it', async () => {
        h.view = view({ milestones: MILESTONES });
        await mount();
        fireEvent.click(within(screen.getByTestId('contract-milestones')).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(sent('marketplace:toggle_milestone')).toEqual([['marketplace:toggle_milestone', { contractId: ID, milestoneId: 41 }]]));
    });

    it('the other side\'s record opens by this contract; our own side, as a member, opens our own record', async () => {
        h.view = BUYER({ seller: GUEST, buyer: { kind: 'member', memberId: 7 } });
        await mount();
        fireEvent.click(screen.getByTestId('contract-seller-record'));
        expect(h.openMarketplace).toHaveBeenCalledWith(null, { record: { kind: 'counterparty', id: ID } });
        fireEvent.click(screen.getByTestId('contract-buyer-record'));
        expect(h.openMarketplace).toHaveBeenCalledWith('record');
    });

    it('acting for the org our own side offers no link; a side whose org has left offers none', async () => {
        h.view = view({ buyer: { kind: 'gone', name: 'Old Co' } });
        await mount();
        expect(screen.queryByTestId('contract-seller-record')).toBeNull();
        expect(screen.queryByTestId('contract-buyer-record')).toBeNull();
    });

    it('one h1, the contract\'s title: the bar\'s last crumb is plain text (as on a listing)', async () => {
        await mount();
        const h1s = screen.getAllByRole('heading', { level: 1 });
        expect(h1s).toHaveLength(1);
        expect(h1s[0]).toBe(screen.getByTestId('contract-title'));
    });

    it('What happens next, the conversation and Ending it early sit beside the rail, the terms and the stages', async () => {
        await mount();
        const side = screen.getByTestId('contract-side');
        const main = screen.getByTestId('contract-main');
        for (const id of ['contract-next', 'contract-conversation', 'contract-ending']) expect(side).toContainElement(screen.getByTestId(id));
        for (const id of ['contract-rail', 'contract-terms', 'contract-parties', 'contract-stages']) expect(main).toContainElement(screen.getByTestId(id));
    });
});

describe('review: My contracts\' rows', () => {
    it('the compact rail says only the step it stands at, with its n of m', () => {
        const stages = { total: 3, delivered: 1, received: 0 };
        expect(railOf({ status: 'in_progress', stages }).short).toBe('In progress · 1 of 3');
        expect(railOf({ status: 'proposed', stages }).short).toBe('Offer waiting');
        expect(railOf({ status: 'delivered', stages }).short).toBe('Delivered');
        expect(railOf({ status: 'completed', stages }).short).toBe('Complete');
        expect(railOf({ status: 'cancelled', stages }).short).toBe('Cancelled');
        render(<ContractRail rail={{ status: 'in_progress', stages }} compact />);
        expect(screen.getByTestId('contract-rail-short')).toHaveTextContent('In progress · 1 of 3');
        expect(screen.getByRole('list')).toHaveAccessibleName('In progress, 1 of 3 stages delivered');
    });

    it('each row names who it is with in the row itself too, for a reader without the With column', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'marketplace:contracts') {
                return {
                    scope: 'mine', band: null, next: null, meta: { cap: 25, returned: 1, saturated: false, oldestIncludedAt: null },
                    counts: { state: 'ok', data: { offered: 0, live: 1, completed: 0, cancelled: 0 } },
                    rows: [{ id: ID, reference: 'MKT-C0000000', title: 'Refined quantanium', kind: 'item', status: 'in_progress',
                        rail: { status: 'in_progress', stages: { total: 3, delivered: 1, received: 0 } }, standing: { side: 'buyer', asOrg: false },
                        counterparty: GUEST, quantity: 480, totalUec: 42240, proposedAt: '2026-09-12T10:00:00Z', updatedAt: '2026-09-14T10:00:00Z' }],
                };
            }
            return {};
        });
        render(<ContractsPage />);
        const withLines = await screen.findAllByTestId('contract-row-with');
        expect(withLines[0]).toHaveTextContent('T. Vance');
        expect(screen.getAllByTestId('contract-rail-short')[0]).toHaveTextContent('In progress · 1 of 3');
    });
});

// The cancel's reason is input; Esc asks the kit question, and a discard empties it.
describe('the cancel dialog holds its reason', () => {
    it('typed, Esc asks and Keep holds the words; Discard closes, and the dialog opens empty again', async () => {
        h.confirm.mockReset();
        h.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await mount();
        fireEvent.click(screen.getByTestId('contract-cancel'));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByTestId('contract-cancel-reason'), { target: { value: 'The hauler fell through.' } });
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard your changes?', confirmText: 'Discard' }));
        expect(within(dialog).getByTestId('contract-cancel-reason')).toHaveValue('The hauler fell through.');
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        fireEvent.click(screen.getByTestId('contract-cancel'));
        expect(within(await screen.findByRole('dialog')).getByTestId('contract-cancel-reason')).toHaveValue('');
        expect(sent('marketplace:cancel_contract')).toEqual([]);
    });
});

// =============================================================================
// A message is in the conversation from the press; the page's reads are ordered.
// =============================================================================
describe('a message paints, then settles', () => {
    const held = () => { let yes: (v?: unknown) => void = () => undefined; let no: (e: Error) => void = () => undefined; const p = new Promise<unknown>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };
    const said = () => screen.getAllByTestId('contract-message').map((m) => m.querySelector('p')?.textContent);
    const type = (w: string) => fireEvent.change(screen.getByTestId('contract-message-input'), { target: { value: w } });
    const box = () => screen.getByTestId('contract-message-input') as HTMLTextAreaElement;
    const withMine = (w: string) => view({ thread: { messages: [...view().thread.messages, { id: 33, author: { kind: 'member', memberId: 11 }, mine: true, body: { text: w, capture: 'classified' }, at: '2026-09-14T12:00:00Z' }], next: null } });

    it('it stands last, marked and Sending, the box free at the answer; the read after it takes the line, once', async () => {
        const post = held(); const read = held();
        await mount();
        h.rpc.mockImplementation((action: string) => (action === 'marketplace:post_message' ? post.p : read.p));
        type('  Third load at 20:00. ');
        fireEvent.click(screen.getByTestId('contract-message-send'));
        expect(said().at(-1)).toBe('Third load at 20:00.');
        const line = screen.getAllByTestId('contract-message').at(-1)!;
        expect(line).toHaveTextContent('Sending');
        expect(line.querySelector('p')).toHaveAttribute('data-capture', 'classified');
        expect(box().value).toBe('');
        expect(box().readOnly).toBe(true);
        await act(async () => { post.yes({}); });
        expect(box().readOnly).toBe(false);
        expect(said().filter((w) => w === 'Third load at 20:00.')).toHaveLength(1);
        await act(async () => { read.yes(withMine('Third load at 20:00.')); });
        expect(said().filter((w) => w === 'Third load at 20:00.')).toHaveLength(1);
        expect(screen.getAllByTestId('contract-message')).toHaveLength(3);
    });

    it('a page read that began before the answer never lands after the message\'s own', async () => {
        const post = held(); const focus = held(); const after = held();
        await mount();
        const queue = [focus, after];
        h.rpc.mockImplementation((action: string) => (action === 'marketplace:post_message' ? post.p : queue.shift()!.p));
        type('Loaded.');
        fireEvent.click(screen.getByTestId('contract-message-send'));
        act(() => { window.dispatchEvent(new Event('focus')); });
        await act(async () => { post.yes({}); });
        await act(async () => { after.yes(withMine('Loaded.')); });
        expect(said().at(-1)).toBe('Loaded.');
        await act(async () => { focus.yes(view()); });
        expect(said().at(-1)).toBe('Loaded.');
    });

    it('with later messages not shown, it stands after Show later messages, never before it', async () => {
        h.view = view({ thread: { ...view().thread, next: 32 } });
        await mount();
        h.rpc.mockImplementation(() => new Promise(() => undefined));
        type('Third load at 20:00.');
        fireEvent.click(screen.getByTestId('contract-message-send'));
        const line = screen.getAllByTestId('contract-message').at(-1)!;
        expect(line).toHaveTextContent('Third load at 20:00.');
        expect(screen.getByRole('button', { name: 'Show later messages' }).compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(said().filter((w) => w === 'Third load at 20:00.')).toHaveLength(1);
    });

    it('a refusal takes it back to the box, in the server\'s words', async () => {
        await mount();
        h.rpc.mockImplementation(async (action: string) => { if (action === 'marketplace:post_message') throw new Error(MARKETPLACE_WORDS.CONVERSATION_CLOSED.words); return h.view; });
        type('Too late.');
        await act(async () => { fireEvent.click(screen.getByTestId('contract-message-send')); });
        expect(said()).not.toContain('Too late.');
        expect(box().value).toBe('Too late.');
        expect(h.toast.mock.calls[0][0]).toBe(MARKETPLACE_WORDS.CONVERSATION_CLOSED.words);
    });
});

// The cancel says its failure in its dialog, so while it runs Keep it waits (a dialog shut mid-act would lose the refusal
// that lands after) and Esc keeps it.
describe('the cancel dialog while its act runs', () => {
    it('Keep it waits and Esc keeps it, so the refusal that lands is said in it', async () => {
        let land: () => void = () => undefined;
        const gate = new Promise<void>((r) => { land = r; });
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'marketplace:contract_page') return h.view;
            if (action === 'marketplace:cancel_contract') { await gate; throw new Error('This contract has already ended.'); }
            return {};
        });
        await mount();
        fireEvent.click(screen.getByTestId('contract-cancel'));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByTestId('contract-cancel-reason'), { target: { value: 'The hauler fell through.' } });
        await act(async () => { fireEvent.click(within(dialog).getByTestId('contract-cancel-confirm')); });
        const keep = within(dialog).getByRole('button', { name: 'Keep it' });
        expect(keep).toBeDisabled();
        await act(async () => { fireEvent.click(keep); });
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(dialog).toHaveAttribute('open');
        await act(async () => { land(); });
        await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('This contract has already ended.'));
        expect(dialog).toHaveAttribute('open');
        expect(h.toast).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.objectContaining({ variant: 'error' }));
    });
});

describe('an offer on a negotiable listing, weighed before Accept', () => {
    const OFFER = (over: Partial<ContractPageView> = {}) => view({
        status: 'proposed', acceptedAt: null, stages: [], acts: view().acts.slice(0, 1), guide: { uec: 50000 }, ...over,
    });

    it('the side answering reads Offered beside Your guide', async () => {
        h.view = OFFER();
        await mount();
        const terms = screen.getByTestId('contract-terms');
        expect(terms).toHaveTextContent('Offered42,240 aUEC');
        expect(terms).toHaveTextContent('Your guide50,000 aUEC');
        expect(screen.getByTestId('contract-next-act')).toHaveTextContent('Accept the offer');
    });

    it('no figure and no guide are said, and so is what accepting then agrees', async () => {
        h.view = OFFER({ guide: { uec: null }, terms: { quantity: 1, totalUec: null, note: null, considerations: [] } });
        await mount();
        expect(screen.getByTestId('contract-total')).toHaveTextContent('No figure named');
        expect(screen.getByTestId('contract-guide')).toHaveTextContent('None set');
        expect(screen.getByTestId('contract-next-effect')).toHaveTextContent('This offer names no aUEC. The trade starts on these terms');
    });

    it('without a guide on the answer it is the plain Total', async () => {
        h.view = OFFER({ guide: undefined });
        await mount();
        expect(screen.queryByTestId('contract-guide')).toBeNull();
        expect(screen.getByTestId('contract-terms')).toHaveTextContent('Total42,240 aUEC');
    });
});
