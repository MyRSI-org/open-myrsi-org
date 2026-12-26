import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

// =============================================================================
// The org listing's stock picker says how a cut list is ordered in its store's own order. The warehouse's
// `warehouse:list_stock` reads by the line's last change (updated_at), the armoury's `qm:list_inventory` newest first
// (created_at); the footnote never claims an order the read does not keep.
// =============================================================================

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));

const { StockPicker } = await import('../components/views/marketplace/listings/OrgListingFields');
const { PICK_LINES_MAX } = await import('../components/views/marketplace/listings/listSomethingModel');

const full = (n: number) => Array.from({ length: n }, (_, i) => ({ id: i + 1, quantityOnHand: 5, quantityReserved: 0, quantityHeld: 0, catalog: { name: `Line ${i + 1}` } }));

beforeEach(() => {
    h.rpc.mockReset();
    h.rpc.mockImplementation(async () => full(PICK_LINES_MAX));
});

describe('the cut list says its own order', () => {
    it('the warehouse: most recently changed first', async () => {
        render(<StockPicker source="stock" value={null} onPick={() => undefined} />);
        await waitFor(() => expect(screen.getByTestId('org-stock-cut')).toBeInTheDocument());
        expect(h.rpc).toHaveBeenCalledWith('warehouse:list_stock', { limit: PICK_LINES_MAX });
        expect(screen.getByTestId('org-stock-cut')).toHaveTextContent(`The first ${PICK_LINES_MAX} lines, most recently changed first.`);
    });

    it('the armoury: newest first', async () => {
        render(<StockPicker source="armoury" value={null} onPick={() => undefined} />);
        await waitFor(() => expect(screen.getByTestId('org-stock-cut')).toBeInTheDocument());
        expect(h.rpc).toHaveBeenCalledWith('qm:list_inventory', { limit: PICK_LINES_MAX });
        expect(screen.getByTestId('org-stock-cut')).toHaveTextContent(`The first ${PICK_LINES_MAX} lines, newest first.`);
    });

    it('a list under the cut says nothing of an order', async () => {
        h.rpc.mockImplementation(async () => full(3));
        render(<StockPicker source="armoury" value={null} onPick={() => undefined} />);
        await waitFor(() => expect(screen.getAllByText(/Line \d/).length).toBeGreaterThan(0));
        expect(screen.queryByTestId('org-stock-cut')).toBeNull();
    });
});
