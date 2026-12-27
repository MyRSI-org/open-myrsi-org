import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import type { QmLocation } from '../types';

/**
 * Add Stock's place field tells a failed places load from an empty list. A failed load used to
 * look like "no places": the field quietly offered only "— unassigned —", so a manager whose org
 * has ten places filed stock as unassigned.
 *   - a failed load says "Places didn't load." with Try again (the view's refreshPlaces), and the
 *     form cannot be sent until the list is known;
 *   - a real empty list keeps the plain field (unassigned is a real answer there);
 *   - once a retry lands, the field defaults to the first ACTIVE place, as it does on a good load.
 */

const h = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_action: string, _payload?: Record<string, unknown>): Promise<unknown> => ({})),
    addToast: vi.fn(),
}));

vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));

const CreateInventoryModal = (await import('../components/views/quartermaster/CreateInventoryModal')).default;

const loc = (id: number, name: string, archivedAt: string | null = null): QmLocation => ({
    id, organizationId: 'org-1', name, type: 'hangar', parentId: null, description: null,
    sortOrder: 0, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', archivedAt,
});

const noop = () => {};
const addButton = () => screen.getByRole('button', { name: 'Add stock' });
const typeCustomName = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Custom name' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Custom name' }), { target: { value: 'Medpen' } });
};

beforeEach(() => {
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async () => ({}));
    h.addToast.mockClear();
});

describe('Add Stock — the place field', () => {
    it('a failed load says so, offers Try again, and the form cannot be sent', async () => {
        const retry = vi.fn(async () => {});
        render(<CreateInventoryModal hasOrgCatalogItems={false} locations={[]} placesStatus="error" onRetryPlaces={retry} onClose={noop} onSubmitted={noop} />);
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent("Couldn't load places");
        expect(screen.queryByRole('combobox', { name: 'Place' })).not.toBeInTheDocument();
        expect(screen.queryByText('unassigned')).not.toBeInTheDocument();

        typeCustomName();
        expect(addButton()).toBeDisabled();
        fireEvent.click(addButton());
        expect(h.rpcAction).not.toHaveBeenCalled();

        fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    });

    it('a real empty list keeps the plain field, and unassigned stock can be added', async () => {
        render(<CreateInventoryModal hasOrgCatalogItems={false} locations={[]} placesStatus="ready" onRetryPlaces={noop} onClose={noop} onSubmitted={noop} />);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        const select = screen.getByRole('combobox', { name: 'Place' });
        expect(within(select).getAllByRole('option').map(o => o.textContent)).toEqual(['unassigned']);
        typeCustomName();
        fireEvent.click(addButton());
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('qm:create_inventory', expect.objectContaining({ locationId: null })));
    });

    it('once the retry lands, the field defaults to the first ACTIVE place', async () => {
        const { rerender } = render(<CreateInventoryModal hasOrgCatalogItems={false} locations={[]} placesStatus="error" onRetryPlaces={noop} onClose={noop} onSubmitted={noop} />);
        rerender(<CreateInventoryModal hasOrgCatalogItems={false} locations={[loc(9, 'Old Depot', '2026-09-10T00:00:00Z'), loc(1, 'Main Hangar')]} placesStatus="ready" onRetryPlaces={noop} onClose={noop} onSubmitted={noop} />);
        const select = screen.getByRole('combobox', { name: 'Place' }) as HTMLSelectElement;
        expect(select.value).toBe('1');
        typeCustomName();
        fireEvent.click(addButton());
        await waitFor(() => expect(h.rpcAction).toHaveBeenCalledWith('qm:create_inventory', expect.objectContaining({ locationId: 1 })));
    });

    it('a place the member picked, unassigned included, stays picked when the list changes', () => {
        const { rerender } = render(<CreateInventoryModal hasOrgCatalogItems={false} locations={[loc(1, 'Main Hangar'), loc(2, 'Bay 2')]} onClose={noop} onSubmitted={noop} />);
        const select = () => screen.getByRole('combobox', { name: 'Place' }) as HTMLSelectElement;
        fireEvent.change(select(), { target: { value: '' } });
        rerender(<CreateInventoryModal hasOrgCatalogItems={false} locations={[loc(2, 'Bay 2'), loc(1, 'Main Hangar')]} onClose={noop} onSubmitted={noop} />);
        expect(select().value).toBe('');
    });

    it('while the list is loading the field says so and the form waits', () => {
        render(<CreateInventoryModal hasOrgCatalogItems={false} locations={[]} placesStatus="idle" onClose={noop} onSubmitted={noop} />);
        const select = screen.getByRole('combobox', { name: 'Place' });
        expect(select).toBeDisabled();
        expect(within(select).getAllByRole('option').map(o => o.textContent)).toEqual(['Loading…']);
        typeCustomName();
        expect(addButton()).toBeDisabled();
    });
});
