import React from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import type { QmInventoryItem } from '../types';

// =============================================================================
// Adjust stock and the armoury's floor (076): units come off a line only down to zero, and a line that is already below zero is
// still restocked by part or counted. The dialog says so before the press; the server's refusal is drawn in its own words.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: (async () => undefined) as (a: string, p: Record<string, unknown>) => Promise<unknown>, calls: [] as Array<Record<string, unknown>> }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: (a: string, p: Record<string, unknown>) => { h.calls.push(p); return h.rpc(a, p); } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: () => undefined, confirm: async () => true }) }));

const { default: AdjustStockDialog } = await import('../components/views/quartermaster/AdjustStockDialog');

const open = (onHand: number) => render(
    <AdjustStockDialog isOpen inventory={{ id: 5, quantityOnHand: onHand, isArchived: false, customName: 'Medkit' } as unknown as QmInventoryItem} onClose={() => undefined} onSubmitted={() => undefined} />,
);
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const apply = () => screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement;

beforeEach(() => { h.calls = []; h.rpc = async () => undefined; });
afterEach(cleanup);

describe('Adjust stock', () => {
    it('a line two below zero takes a restock of one', async () => {
        open(-2);
        type('Change by', '1');
        expect(screen.getByTestId('adjust-projection').textContent).toContain('-2 → -1');
        fireEvent.click(apply());
        await waitFor(() => expect(h.calls).toEqual([expect.objectContaining({ inventoryId: 5, delta: 1 })]));
    });

    it('it is counted to none, and never to a total below zero', () => {
        open(-2);
        fireEvent.click(screen.getByText('Set new total'));
        type('New total', '-1');
        expect(apply().disabled).toBe(true);
        type('New total', '0');
        expect(apply().disabled).toBe(false);
    });

    it('taking off more than is on hand is not offered; the server\'s refusal is drawn as it is', async () => {
        open(3);
        fireEvent.click(screen.getByText('Loss / shrinkage'));
        type('Change by', '-4');
        expect(screen.getByText(/Would take stock below zero \(current 3\)/)).toBeTruthy();
        expect(apply().disabled).toBe(true);
        type('Change by', '-3');
        fireEvent.change(screen.getByPlaceholderText('What happened?'), { target: { value: 'Lost in transit' } });
        h.rpc = async () => { throw new Error('Fewer are on hand now than this shows. Close this and open the line again.'); };
        fireEvent.click(apply());
        expect(await screen.findByText('Fewer are on hand now than this shows. Close this and open the line again.')).toBeTruthy();
    });
});
