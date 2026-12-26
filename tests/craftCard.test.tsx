import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent, within, waitFor } from '@testing-library/react';

// =============================================================================
// The craft's materials checked against the warehouse and the armoury (`blueprint:craft_materials`), Blocked with what is short
// in the read's words, Request the Titanium for the lines the shelves cover (`blueprint:request_materials`; a withdrawal or kit
// request carrying the craft) while the craft is claimed and through a store the crafter may ask, and Claim the materials only
// on a build the org sells. The server's refusals in its words; a read that failed is Unavailable with Try again, never a
// confident Ready.
// =============================================================================

const h = vi.hoisted(() => ({ perms: new Set<string>(), rpc: vi.fn(), addToast: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));

import CraftMaterials from '../components/views/blueprints/CraftMaterials';
import { SKELETON_DELAY_MS } from '../components/shared/ui/surface/useShownAfter';
import { craftCardShown } from '../components/views/blueprints/craftCardModel';
import { BILL_RACE_WORDS, CLAIM_WORDS, type CraftMaterialLine, type CraftMaterials as View } from '../lib/blueprintMaterials';
import type { BlueprintRequest } from '../types';

const craft = (over: Partial<BlueprintRequest> = {}): BlueprintRequest => ({
    id: 41, requesterId: 8, crafterId: 7, blueprintId: 61, qmCatalogId: null, itemName: 'Quantum drive', quantity: 1, materialsNote: null,
    offerPriceUec: null, status: 'claimed', claimedAt: null, readyAt: null, deliveredAt: null, completedAt: null, cancelledAt: null,
    cancelReason: null, createdAt: '2026-10-20T00:00:00Z', updatedAt: '2026-10-21T00:00:00Z', ...over,
});
const line = (over: Partial<CraftMaterialLine>): CraftMaterialLine => ({
    lineId: 1, qmCatalogId: null, platformCommodityId: 300, name: 'Titanium', unit: 'SCU', quantity: 40, sortOrder: 0,
    need: 40, asked: 0, free: 0, short: 40, state: 'short', ...over,
});
const AGRICIUM = line({ lineId: 2, platformCommodityId: 301, name: 'Agricium', quantity: 120, need: 120, free: 1240, short: 0, state: 'enough', sortOrder: 1 });
const HOUSING = line({ lineId: 3, platformCommodityId: null, qmCatalogId: 400, name: 'Power plant housing', unit: null, quantity: 1, need: 1, free: null, short: 0, state: 'enough', sortOrder: 2 });
const view = (over: Partial<View> = {}): View => ({
    requestId: 41, blueprintId: 61, builds: 1, state: 'blocked', blockedLine: "Blocked: needs 40 SCU Titanium the org hasn't got",
    lines: [line({}), AGRICIUM, HOUSING], stores: { warehouse: 'read', armoury: 'read' }, orgBuild: false, claimable: false, ...over,
});

let answer: () => unknown;
beforeEach(() => {
    h.perms = new Set(['blueprint:craft', 'warehouse:request']);
    h.rpc.mockReset();
    h.addToast.mockReset();
    answer = () => view();
    h.rpc.mockImplementation(async (action: string) => {
        if (action === 'blueprint:craft_materials') return answer();
        throw new Error(`unexpected ${action}`);
    });
});
const mount = (c = craft()) => render(<CraftMaterials craft={c} />);

describe('the craft card: the materials checked against both stores, now', () => {
    it('is the claiming crafter\'s, on a craft on their bench, never anyone else\'s', () => {
        expect(craftCardShown(craft(), 7, true)).toBe(true);
        expect(craftCardShown(craft({ status: 'ready' }), 7, true)).toBe(true);
        expect(craftCardShown(craft({ status: 'delivered' }), 7, true)).toBe(true);
        expect(craftCardShown(craft({ status: 'open', crafterId: null }), 7, true)).toBe(false);
        expect(craftCardShown(craft({ status: 'completed' }), 7, true)).toBe(false);
        expect(craftCardShown(craft(), 9, true)).toBe(false);
        expect(craftCardShown(craft(), 7, false)).toBe(false);
    });

    it('draws each line and Blocked with what is short, under a header in the accent', async () => {
        mount();
        const card = await screen.findByTestId('craft-materials-41');
        expect(within(card).getByRole('heading', { name: 'Materials' }).className).toMatch(/\btext-accent\b/);
        expect(card).toHaveAttribute('data-materials-state', 'blocked');
        const rows = within(card).getAllByTestId('craft-material').map((r) => r.textContent);
        expect(rows).toEqual(['40 SCU TitaniumNone free', '120 SCU Agricium1,240 free', '1× Power plant housingEnough']);
        expect(screen.getByTestId('craft-blocked')).toHaveTextContent("Blocked: needs 40 SCU Titanium the org hasn't got");
        expect(within(card).getByText('Blocked')).toHaveAttribute('data-status', 'Blocked');
    });

    it('asks only for the lines the shelves cover, through a store the crafter may ask, never the short one', async () => {
        h.rpc.mockImplementation(async (action: string, p: { lineIds?: number[] }) => {
            if (action === 'blueprint:craft_materials') return answer();
            if (action === 'blueprint:request_materials') return { requestId: 41, asks: (p.lineIds ?? []).map((id) => ({ store: 'warehouse', id: `w-${id}`, lineId: id, quantity: 1 })) };
            throw new Error(`unexpected ${action}`);
        });
        const { unmount } = mount();
        const ask = await screen.findByTestId('craft-request-materials');
        // The armoury line needs qm:request, which this crafter lacks: only the Agricium.
        expect(ask).toHaveTextContent('Request the Agricium');
        await act(async () => { fireEvent.click(ask); });
        expect(h.rpc).toHaveBeenCalledWith('blueprint:request_materials', { requestId: 41, lineIds: [2] });
        unmount();
        h.perms.add('qm:request');
        h.rpc.mockClear();
        mount();
        const again = await screen.findByTestId('craft-request-materials');
        await act(async () => { fireEvent.click(again); });
        expect(h.rpc).toHaveBeenCalledWith('blueprint:request_materials', { requestId: 41, lineIds: [2, 3] });
    });

    it('says the server\'s refusal in its words, and asks nothing once the craft is past claimed', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'blueprint:craft_materials') return answer();
            throw new Error('Warehouse is switched off, so its stock cannot be asked for.');
        });
        const { unmount } = mount();
        const ask = await screen.findByTestId('craft-request-materials');
        await act(async () => { fireEvent.click(ask); });
        expect(await screen.findByTestId('craft-materials-refusal')).toHaveTextContent('Warehouse is switched off, so its stock cannot be asked for.');
        unmount();
        mount(craft({ status: 'ready' }));
        await screen.findByTestId('craft-materials-41');
        expect(screen.queryByTestId('craft-request-materials')).toBeNull();
    });

    it('a line gone since the card was read: the refusal\'s words, and the card is read again', async () => {
        let reads = 0;
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'blueprint:craft_materials') { reads += 1; return reads === 1 ? answer() : view({ lines: [AGRICIUM], state: 'ready', blockedLine: null }); }
            throw Object.assign(new Error(BILL_RACE_WORDS.CHANGED), { code: 'BILL_CHANGED' });
        });
        mount();
        const ask = await screen.findByTestId('craft-request-materials');
        await act(async () => { fireEvent.click(ask); });
        expect(await screen.findByTestId('craft-materials-refusal')).toHaveTextContent('The bill changed. Look again.');
        await waitFor(() => expect(screen.getAllByTestId('craft-material')).toHaveLength(1));
        expect(reads).toBe(2);
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('an ask is whole or refused: the toast has one success and no "some were asked for"', async () => {
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'blueprint:craft_materials') return answer();
            return { requestId: 41, asks: [{ store: 'warehouse', id: 'w-2', lineId: 2, quantity: 120 }] };
        });
        mount();
        const ask = await screen.findByTestId('craft-request-materials');
        await act(async () => { fireEvent.click(ask); });
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(h.addToast.mock.calls[0][0]).toBe('Materials asked for');
        expect(h.addToast.mock.calls[0][3]).toMatchObject({ variant: 'success' });
    });

    it('says the bill is frozen while the craft holds materials and is not finished; nothing asked for, or delivered, says nothing', async () => {
        answer = () => view({ lines: [{ ...AGRICIUM, asked: 40 }, HOUSING] });
        const { unmount } = mount();
        expect(await screen.findByTestId('craft-bill-frozen')).toHaveTextContent('The bill is frozen while these materials are asked for.');
        unmount();
        const ready = mount(craft({ status: 'ready' }));
        expect(await screen.findByTestId('craft-bill-frozen')).toBeInTheDocument();
        ready.unmount();
        const delivered = mount(craft({ status: 'delivered' }));
        await screen.findByTestId('craft-materials-41');
        expect(screen.queryByTestId('craft-bill-frozen')).toBeNull();
        delivered.unmount();
        answer = () => view();
        mount();
        await screen.findByTestId('craft-materials-41');
        expect(screen.queryByTestId('craft-bill-frozen')).toBeNull();
    });

    it('a store switched off or unreadable is said, never Ready; a read that failed is Unavailable with Try again', async () => {
        answer = () => view({ state: 'unknown', blockedLine: null, stores: { warehouse: 'off', armoury: 'read' }, lines: [line({ free: null, short: 0, state: 'unknown' }), HOUSING] });
        const { unmount } = mount();
        const card = await screen.findByTestId('craft-materials-41');
        expect(within(card).getAllByTestId('craft-material')[0]).toHaveTextContent('Warehouse is off');
        expect(within(card).getByText('Unavailable')).toBeInTheDocument();
        expect(within(card).queryByText('Ready')).toBeNull();
        unmount();
        answer = () => { throw new Error('down'); };
        mount();
        expect(await screen.findByTestId('craft-materials-41-unavailable')).toHaveTextContent("Couldn't check the materials.");
        answer = () => view({ state: 'ready', blockedLine: null, lines: [AGRICIUM] });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        expect(await screen.findByTestId('craft-materials-41')).toHaveAttribute('data-materials-state', 'ready');
    });
});

describe('Claim the materials: only on a build the org sells', () => {
    it('is not offered on a member\'s own craft', async () => {
        answer = () => view({ orgBuild: false });
        mount(craft({ status: 'ready' }));
        await screen.findByTestId('craft-materials-41');
        expect(screen.queryByTestId('craft-claim-materials')).toBeNull();
    });

    it('is not offered on an org build the claim would refuse (claimed already, Finances off), as the read answers it', async () => {
        answer = () => view({ orgBuild: true, claimable: false });
        mount(craft({ status: 'ready' }));
        await screen.findByTestId('craft-materials-41');
        expect(screen.queryByTestId('craft-claim-materials')).toBeNull();
    });

    it('once the claim is sent the card is read again, and the claim is no longer offered', async () => {
        let claimed = false;
        answer = () => view({ orgBuild: true, claimable: !claimed });
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'blueprint:craft_materials') return answer();
            if (action === 'blueprint:claim_materials') { claimed = true; return { requestId: 41, entryId: 'e-1', amountUec: 5_000, accountId: 7, status: 'pending' }; }
            throw new Error(`unexpected ${action}`);
        });
        mount(craft({ status: 'ready' }));
        fireEvent.click(await screen.findByTestId('craft-claim-materials'));
        const dialog = screen.getByTestId('claim-materials');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '5000' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send the claim' })); });
        expect(screen.queryByTestId('claim-materials')).toBeNull();
        await screen.findByTestId('craft-materials-41');
        expect(h.rpc.mock.calls.filter(([a]) => a === 'blueprint:craft_materials')).toHaveLength(2);
        expect(screen.queryByTestId('craft-claim-materials')).toBeNull();
    });

    it('sends the amount in whole aUEC on an org build, and says the server\'s refusal in its words', async () => {
        answer = () => view({ orgBuild: true, claimable: true, state: 'no_bill', lines: [], blockedLine: null });
        let refuse = false;
        h.rpc.mockImplementation(async (action: string) => {
            if (action === 'blueprint:craft_materials') return answer();
            if (action === 'blueprint:claim_materials') {
                if (refuse) throw new Error(CLAIM_WORDS.ALREADY);
                return { requestId: 41, entryId: 'e-1', amountUec: 340_000, accountId: 7, status: 'pending' };
            }
            throw new Error(`unexpected ${action}`);
        });
        mount(craft({ status: 'ready' }));
        fireEvent.click(await screen.findByTestId('craft-claim-materials'));
        const dialog = screen.getByTestId('claim-materials');
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '0' } });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send the claim' })); });
        expect(within(dialog).getByText('Whole aUEC, from 1 to 100,000,000.')).toBeInTheDocument();
        expect(h.rpc).not.toHaveBeenCalledWith('blueprint:claim_materials', expect.anything());
        fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '340,000' } });
        refuse = true;
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Send the claim' })); });
        expect(h.rpc).toHaveBeenCalledWith('blueprint:claim_materials', { requestId: 41, amountUec: 340_000 });
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(CLAIM_WORDS.ALREADY);
        // Closed after the refusal, the card is read again (it now answers what the writer would say).
        answer = () => view({ orgBuild: true, claimable: false, state: 'no_bill', lines: [], blockedLine: null });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' })); });
        // A craft with no bill and nothing to claim draws no card at all.
        await waitFor(() => expect(h.rpc.mock.calls.filter(([a]) => a === 'blueprint:craft_materials')).toHaveLength(2));
        // Past the wait's delay: a read still out would draw its skeleton by now, so none drawn means it has landed.
        await act(async () => { await new Promise((r) => setTimeout(r, SKELETON_DELAY_MS + 50)); });
        expect(screen.queryByTestId('craft-materials-41-loading')).toBeNull();
        expect(screen.queryByTestId('craft-claim-materials')).toBeNull();
    });
});
