import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import React, { useState } from 'react';
import type { ReactNode } from 'react';

// =============================================================================
// The last view dialogs that drew the v15 WindowFrame sit on the kit Modal
// =============================================================================
// Rendered REAL (tests/setup.ts stubs <dialog>.showModal/close) against mocked contexts. Each,
// opened from a button the way its screen opens it, is a native <dialog> in the open state, named
// by its title, holding focus, closed by Esc (the platform's `cancel`) with focus back on the
// button that opened it. Then the rules this move added.
//   - the catalogue search's Esc closes its list, never the dialog around it;
//   - a bulk run in progress holds the dialog (Esc asks, and is told keep);
//   - a return quantity out of range says its range and cannot be sent;
//   - a listing edit says its kind and direction as fixed words (no toggles to grey), and
//     Platform visibility is offered only while the org takes part across orgs.

const h = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => []),
    addToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

const member = { id: 2, name: 'Ann Vale', rsiHandle: 'ann_vale', avatarUrl: '', rank: { id: 1, name: 'Pilot', sortOrder: 1 }, unit: null, role: 'Member' };

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn() } }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, orgMeta: { features: {} } }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org' }, hasPermission: () => true }),
    useFormatDate: () => ({ date: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/WarehouseContext', () => ({ useWarehouse: () => ({ warehouseCatalog: [], warehouseStock: [], refreshWarehouse: vi.fn() }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' } }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [member], allUsers: [member], usersMeta: null, ranks: [{ id: 1, name: 'Pilot', sortOrder: 1 }, { id: 2, name: 'Sergeant', sortOrder: 2 }], units: [], certifications: [] }),
}));
vi.mock('../contexts/HRContext', () => ({ useHR: () => ({ hrPositions: [] }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openMemberRecord: vi.fn(), setActiveView: vi.fn() }) }));

const { default: CreateInventoryModal } = await import('../components/views/quartermaster/CreateInventoryModal');
const { default: IssueKitModal } = await import('../components/views/quartermaster/IssueKitModal');
const { default: ReturnIssuanceModal } = await import('../components/views/quartermaster/ReturnIssuanceModal');
const { default: ReturnManyModal } = await import('../components/views/quartermaster/ReturnManyModal');
const { default: WriteOffIssuanceModal } = await import('../components/views/quartermaster/WriteOffIssuanceModal');
const { default: WhAdjustStockDialog } = await import('../components/views/warehouse/modals/WhAdjustStockDialog');
const { default: WhCatalogEditDialog } = await import('../components/views/warehouse/modals/WhCatalogEditDialog');
const { default: WhCatalogImportExportModal } = await import('../components/views/warehouse/modals/WhCatalogImportExportModal');
const { default: WhStockCreateDialog } = await import('../components/views/warehouse/modals/WhStockCreateDialog');
const { default: WhTransferStockDialog } = await import('../components/views/warehouse/modals/WhTransferStockDialog');
const { default: BulkActionShell } = await import('../components/shared/BulkActionShell');
const { default: BulkAssignRankModal } = await import('../components/modals/BulkAssignRankModal');
const { default: BulkSetClientFlagModal } = await import('../components/modals/BulkSetClientFlagModal');

const noop = () => undefined;
const issuance = (id: number, quantity: number, name: string) => ({
    id, inventoryId: id + 100, quantity, isOverdue: false, notes: null, inventory: { catalog: { name, category: 'armour' }, customName: null },
}) as never;
const stock = { id: 10, catalogId: 110, quantityOnHand: 5, catalog: { name: 'Agricium', qualityLabel: null, unit: 'SCU' }, location: { id: 1, name: 'Main Hangar' } } as never;
const place = { id: 1, organizationId: 'org', name: 'Main Hangar', type: 'hangar', parentId: null, description: null, sortOrder: 0, createdAt: '', updatedAt: '', archivedAt: null } as never;

type Draw = (open: boolean, close: () => void) => ReactNode;

/** Opens its dialog from a button, as the screens do: mounted only while open. */
function Opener({ draw }: { draw: Draw }) {
    const [open, setOpen] = useState(false);
    const close = () => setOpen(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>Open it</button>
            {open && draw(open, close)}
        </>
    );
}

const CASES: ReadonlyArray<[string, string, Draw]> = [
    ['CreateInventoryModal', 'Add stock', (_o, close) => <CreateInventoryModal locations={[place]} onClose={close} onSubmitted={noop} />],
    ['IssueKitModal', 'Issue kit', (_o, close) => <IssueKitModal members={[member] as never} onClose={close} onSubmitted={noop} />],
    ['ReturnIssuanceModal', 'Return issuance', (_o, close) => <ReturnIssuanceModal issuance={issuance(1, 2, 'Helmet')} onClose={close} onSubmitted={noop} />],
    ['ReturnManyModal', 'Return from Ann Vale', (_o, close) => <ReturnManyModal member={member as never} issuances={[issuance(1, 2, 'Helmet')]} onClose={close} onSubmitted={noop} />],
    ['WriteOffIssuanceModal', 'Write off issuance', (_o, close) => <WriteOffIssuanceModal issuance={issuance(1, 2, 'Helmet')} onClose={close} onSubmitted={noop} />],
    ['WhAdjustStockDialog', 'Adjust stock', (open, close) => <WhAdjustStockDialog isOpen={open} stock={stock} onClose={close} onSubmitted={noop} />],
    // Lane 7: it only adds a commodity now (one that exists is edited in its row).
    ['WhCatalogEditDialog', 'Add a commodity to the catalogue', (open, close) => <WhCatalogEditDialog isOpen={open} target="new" onClose={close} onSubmitted={noop} />],
    ['WhCatalogImportExportModal', 'Import and export', (open, close) => <WhCatalogImportExportModal isOpen={open} onClose={close} />],
    ['WhStockCreateDialog', 'Add stock at a place', (open, close) => <WhStockCreateDialog isOpen={open} locations={[place]} onClose={close} onSubmitted={noop} />],
    ['WhTransferStockDialog', 'Transfer stock', (open, close) => <WhTransferStockDialog isOpen={open} fromStock={stock} onClose={close} onSubmitted={noop} />],
    ['BulkActionShell', 'Assign a position', (_o, close) => <BulkActionShell title="Assign a position" selectedUsers={[member] as never} onClose={close} onConfirm={noop}><p>Body</p></BulkActionShell>],
];

beforeEach(() => {
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async () => []);
    h.addToast.mockClear();
});

describe('The view dialogs that drew a WindowFrame are the kit Modal', () => {
    it.each(CASES)('%s opens as a dialog named by its title, closes on Esc and gives focus back', async (_name, title, draw) => {
        render(<Opener draw={draw} />);
        const opener = screen.getByRole('button', { name: 'Open it' });
        opener.focus();
        await act(async () => { fireEvent.click(opener); });

        const dialog = await screen.findByRole('dialog', { name: title });
        expect(dialog.tagName).toBe('DIALOG');
        expect(dialog).toHaveAttribute('open');
        expect(dialog.contains(document.activeElement)).toBe(true);

        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: title })).toBeNull());
        expect(document.activeElement).toBe(opener);
    });
});

describe('the catalogue search: Esc closes its list, not the dialog', () => {
    it('Esc with the list open is held and shuts the list; Esc with it shut passes to the dialog', () => {
        render(<CreateInventoryModal locations={[place]} onClose={noop} onSubmitted={noop} />);
        const search = screen.getByPlaceholderText("Search the org's and the game's catalogue");
        fireEvent.focus(search);
        expect(screen.getByText('Start typing to search…')).toBeInTheDocument();

        const held = !fireEvent.keyDown(search, { key: 'Escape' });
        expect(held).toBe(true);
        expect(screen.queryByText('Start typing to search…')).toBeNull();
        expect(screen.getByRole('dialog', { name: 'Add stock' })).toHaveAttribute('open');

        const passed = fireEvent.keyDown(search, { key: 'Escape' });
        expect(passed).toBe(true);
    });
});

describe('a bulk run in progress holds its dialog', () => {
    it('busy: Esc and the X do not close it; idle: Esc closes it', async () => {
        const onClose = vi.fn();
        const { rerender } = render(
            <BulkActionShell title="Assign a rank" selectedUsers={[member] as never} onClose={onClose} onConfirm={noop} busy><p>Running</p></BulkActionShell>,
        );
        const dialog = screen.getByRole('dialog', { name: 'Assign a rank' });
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Close' })); });
        expect(onClose).not.toHaveBeenCalled();
        expect(dialog).toHaveAttribute('open');

        rerender(<BulkActionShell title="Assign a rank" selectedUsers={[member] as never} onClose={onClose} onConfirm={noop}><p>Done</p></BulkActionShell>);
        await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('the selected members are listed by MemberChip, never by the derived role tier', () => {
        render(<BulkActionShell title="Assign a rank" selectedUsers={[member] as never} onClose={noop} onConfirm={noop}><p>Body</p></BulkActionShell>);
        const list = screen.getByRole('list', { name: 'Selected members' });
        expect(within(list).getByText('Ann Vale')).toBeInTheDocument();
        expect(within(list).queryByText('Member')).toBeNull();
    });
});

describe('the bulk changes draw their fields through the kit', () => {
    it('a bulk rank: the dialog is named by its act, the rank field by its label', () => {
        render(<BulkAssignRankModal selectedUsers={[member] as never} onClose={noop} />);
        const dialog = screen.getByRole('dialog', { name: 'Assign a rank' });
        expect(within(dialog).getByRole('combobox', { name: 'Rank' })).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Assign' })).toBeDisabled();
    });

    // 066: the bulk rank change says why, as the single one does.
    it('a bulk rank asks why once a rank is chosen, required while a selected member holds another rank, and sends it trimmed', async () => {
        const rpc = (await import('../services/apiService')).default.rpc as unknown as ReturnType<typeof vi.fn>;
        rpc.mockClear();
        render(<BulkAssignRankModal selectedUsers={[member] as never} onClose={noop} />);
        const dialog = screen.getByRole('dialog', { name: 'Assign a rank' });
        expect(within(dialog).queryByRole('textbox', { name: /Reason for the rank change/ })).toBeNull();
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Rank' }), { target: { value: '2' } });
        const reason = within(dialog).getByRole('textbox', { name: /Reason for the rank change/ });
        expect(within(dialog).getByRole('button', { name: 'Assign' })).toBeDisabled();
        fireEvent.change(reason, { target: { value: '   ' } });
        expect(within(dialog).getByRole('button', { name: 'Assign' })).toBeDisabled();
        fireEvent.change(reason, { target: { value: '  Passed the board.  ' } });
        expect(within(dialog).getByTestId('bulk-rank-reason-count')).toHaveTextContent('21 / 500');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Assign' }));
        await waitFor(() => expect(rpc).toHaveBeenCalledWith('admin:bulk_assign_rank', { targetUserIds: [2], rankId: 2, rankReason: 'Passed the board.' }));
    });

    it('a bulk rank to members with no rank, or to the rank they hold, asks why but needs no answer', () => {
        render(<BulkAssignRankModal selectedUsers={[{ ...member, rank: undefined }] as never} onClose={noop} />);
        const dialog = screen.getByRole('dialog', { name: 'Assign a rank' });
        fireEvent.change(within(dialog).getByRole('combobox', { name: 'Rank' }), { target: { value: '2' } });
        expect(within(dialog).getByRole('textbox', { name: /Reason for the rank change/ })).toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Assign' })).toBeEnabled();
    });

    it('a client flag: Enable and Disable are one choice, and the act follows it', () => {
        render(<BulkSetClientFlagModal flag="is_vip" selectedUsers={[member] as never} onClose={noop} />);
        const group = screen.getByRole('radiogroup', { name: 'Set VIP to' });
        expect(within(group).getByRole('radio', { name: 'Enable' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(within(group).getByRole('radio', { name: 'Disable' }));
        expect(screen.getByRole('button', { name: 'Disable VIP' })).toBeEnabled();
    });
});

describe('a return quantity out of range says its range and cannot be sent', () => {
    it('one issuance: above the issued quantity is refused in words', () => {
        render(<ReturnIssuanceModal issuance={issuance(1, 2, 'Helmet')} onClose={noop} onSubmitted={noop} />);
        fireEvent.change(screen.getByRole('spinbutton', { name: 'Returned quantity' }), { target: { value: '3' } });
        expect(screen.getByRole('alert')).toHaveTextContent('Between 0 and 2.');
        expect(screen.getByRole('button', { name: 'Close issuance' })).toBeDisabled();
    });

    it('many: the line out of range says so beside it', () => {
        render(<ReturnManyModal member={member as never} issuances={[issuance(1, 2, 'Helmet'), issuance(2, 4, 'Rifle')]} onClose={noop} onSubmitted={noop} />);
        expect(screen.queryByText('Between 0 and 4.')).toBeNull();
        fireEvent.change(screen.getByRole('spinbutton', { name: 'Returned quantity of Rifle' }), { target: { value: '9' } });
        expect(screen.getByText('Between 0 and 4.')).toBeInTheDocument();
        expect(screen.queryByText('Between 0 and 2.')).toBeNull();
        // ui-lows: one good line does not send a batch the server refuses over the other.
        expect(screen.getByRole('button', { name: 'Close 2' })).toBeDisabled();
        fireEvent.change(screen.getByRole('spinbutton', { name: 'Returned quantity of Rifle' }), { target: { value: '4' } });
        expect(screen.getByRole('button', { name: 'Close 2' })).toBeEnabled();
    });
});
