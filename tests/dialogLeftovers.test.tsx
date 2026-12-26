import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';

// =============================================================================
// ui-lows: the dialogs' small leftovers.
//   - New stock opens with focus in the catalogue search but its list SHUT; a click, typing or ArrowDown opens it.
//   - An import file that is not JSON is said in our words, never the engine's "Unexpected token ... is not valid JSON".
// =============================================================================

vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Lyra Org' } }) }));

const member = { id: 2, name: 'Ann Vale', rsiHandle: 'ann_vale', avatarUrl: '', rank: { id: 1, name: 'Pilot', sortOrder: 1 }, unit: null, role: 'Member' };

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({ items: [] })) } }));
const kit = vi.hoisted(() => ({ rpc: vi.fn(async (..._a: unknown[]): Promise<unknown> => 'OK') }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: kit.rpc, refreshMainState: vi.fn(), orgMeta: { features: {} } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org' }, hasPermission: () => true }),
    useFormatDate: () => (d: unknown) => String(d),
}));
vi.mock('../contexts/WarehouseContext', () => ({
    useWarehouse: () => ({ warehouseCatalog: [{ id: 7, name: 'Agricium', qualityLabel: null, unit: 'SCU', archivedAt: null, category: 'refined' }], warehouseStock: [], refreshWarehouse: vi.fn() }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [member], allUsers: [member], securityClearances: [], limitingMarkers: [] }),
}));

const { default: WhStockCreateDialog } = await import('../components/views/warehouse/modals/WhStockCreateDialog');

describe('New stock', () => {
    it('opens with focus in the search and its list shut; a click opens it', () => {
        render(<WhStockCreateDialog isOpen locations={[]} onClose={() => undefined} onSubmitted={() => undefined} />);
        const search = screen.getByPlaceholderText("Search the org's and the game's commodities");
        expect(document.activeElement).toBe(search);
        expect(screen.queryByText(/Your org commodities/)).toBeNull();
        fireEvent.click(search);
        expect(screen.getByText(/Your org commodities/)).toBeInTheDocument();
    });

    it('ArrowDown opens the list from the keyboard', () => {
        render(<WhStockCreateDialog isOpen locations={[]} onClose={() => undefined} onSubmitted={() => undefined} />);
        const search = screen.getByPlaceholderText("Search the org's and the game's commodities");
        fireEvent.keyDown(search, { key: 'ArrowDown' });
        expect(screen.getByText(/Your org commodities/)).toBeInTheDocument();
    });
});

const { default: WhCatalogImportExportModal } = await import('../components/views/warehouse/modals/WhCatalogImportExportModal');

describe('an import file that is not JSON', () => {
    it('is refused in our words, not the engine message', async () => {
        render(<WhCatalogImportExportModal isOpen onClose={() => undefined} />);
        fireEvent.click(screen.getByRole('tab', { name: 'Import' }));
        const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
        fireEvent.change(input, { target: { files: [new File(['{not json'], 'stock.json', { type: 'application/json' })] } });
        await waitFor(() => expect(screen.getByText('Could not read the file as JSON.')).toBeInTheDocument());
        expect(document.body.textContent).not.toMatch(/Unexpected token|not valid JSON|Expected property/);
    });
});

const { default: IssueKitModal } = await import('../components/views/quartermaster/IssueKitModal');

describe('Issue kit: a stock read that failed', () => {
    it('says it could not read the stock, with Try again, never "No inventory matches"; Try again reads again', async () => {
        let fail = true;
        kit.rpc.mockImplementation(async (action: unknown) => {
            if (action === 'qm:list_inventory') { if (fail) throw new Error('down'); return [{ id: 11, name: 'Medpen', quantityOnHand: 3, isArchived: false }]; }
            return 'OK';
        });
        render(<IssueKitModal members={[member] as never} onClose={() => undefined} onSubmitted={() => undefined} />);
        expect(await screen.findByTestId('kit-stock-unread')).toHaveTextContent("Couldn't read the stock.");
        expect(screen.queryByText(/No inventory matches/)).toBeNull();
        fail = false;
        fireEvent.click(within(screen.getByTestId('kit-stock-unread')).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(screen.queryByTestId('kit-stock-unread')).toBeNull());
        expect(kit.rpc.mock.calls.filter((c) => c[0] === 'qm:list_inventory')).toHaveLength(2);
    });
});
