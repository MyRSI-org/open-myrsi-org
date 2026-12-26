import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import React from 'react';
import type { ReactNode } from 'react';

// =============================================================================
// =============================================================================
// Shape A: the 25 dialogs that passed `confirmDiscard={() => true}` (Esc, the backdrop and the X dropped what was typed with
// no question). Shape G: the three hand-made overlays, now on the kit Modal. Each is rendered REAL (tests/setup.ts stubs
// <dialog>.showModal/close) against mocked contexts and driven by behaviour: nothing typed, Esc closes at once; something
// typed or picked, Esc asks the dashboard's question and Keep leaves the dialog open with the text in it; the backdrop asks
// again and Discard runs onClose.

const h = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => []),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    financeRead: (_query: string | null): unknown => ({ read: { status: 'loading' }, retry: async () => undefined }),
}));

const member = { id: 5, name: 'Pilot Five', rsiHandle: 'pilot5', avatarUrl: '', role: 'Member', createdAt: '2026-01-01T00:00:00Z', rank: { id: 1, name: 'Ensign', sortOrder: 1 }, unit: null };

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpcAction, refreshMainState: vi.fn(async () => undefined), fetchDataSubset: vi.fn(), orgMeta: { features: {} }, units: [] }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true, refreshUser: vi.fn(async () => undefined) }),
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [member], allUsers: [member], units: [], ranks: [], roles: [] }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' }, serviceTypes: [] }) }));
vi.mock('../components/views/finances/useFinanceRead', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/finances/useFinanceRead')>()),
    useFinanceRead: (query: string | null) => h.financeRead(query),
}));
vi.mock('../components/views/fleet/useFleetRead', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/fleet/useFleetRead')>()),
    useFleetRead: () => ({ state: { status: 'loading' }, reload: vi.fn() }),
}));
vi.mock('../components/views/logistics/useRead', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/logistics/useRead')>()),
    useRead: () => ({ state: { status: 'loading' }, reload: vi.fn() }),
}));

const { default: BillOfMaterialsDialog } = await import('../components/views/blueprints/BillOfMaterialsDialog');
const { RegisterBlueprintDialog, RequestCraftDialog } = await import('../components/views/blueprints/BlueprintDialogs');
const { ClaimMaterialsDialog } = await import('../components/views/blueprints/CraftMaterials');
const { default: AccountDialog } = await import('../components/views/finances/accounts/AccountDialog');
const { default: AdjustmentDialog } = await import('../components/views/finances/accounts/AdjustmentDialog');
const { default: MoveFundsDialog } = await import('../components/views/finances/accounts/MoveFundsDialog');
const { default: RecordDepositDialog } = await import('../components/views/finances/claim/RecordDepositDialog');
const { default: RequestWithdrawalDialog } = await import('../components/views/finances/claim/RequestWithdrawalDialog');
const { default: ReverseDialog } = await import('../components/views/finances/ledger/ReverseDialog');
const { default: StatementSheet } = await import('../components/views/finances/treasury/StatementSheet');
const { RaiseRepairDialog } = await import('../components/views/fleet/hull/HullDialogs');
const { LendDialog } = await import('../components/views/fleet/loans/LoanDialogs');
const { default: BroadcastDialog } = await import('../components/views/operations/run/BroadcastDialog');
const { default: AskKitDialog } = await import('../components/views/quartermaster/dialogs/AskKitDialog');
const { default: QmDeclineDialog } = await import('../components/views/quartermaster/dialogs/DeclineDialog');
const { DeclineUnitAskDialog } = await import('../components/views/quartermaster/requests/UnitAskBlock');
const { default: WhWithdrawalRequestDialog } = await import('../components/views/warehouse/modals/WhWithdrawalRequestDialog');
const { ImportDialog } = await import('../components/views/wiki/WikiTools');
const { default: AdjustStockDialog } = await import('../components/views/quartermaster/AdjustStockDialog');
const { default: BulkDemoteModal } = await import('../components/ui/BulkDemoteModal');

const noop = () => undefined;
const account = { id: 1, name: 'General', type: 'general', gameHandle: 'alt_one', description: null, balanceCached: 5000, archivedAt: null, active: true };
const account2 = { ...account, id: 2, name: 'Operations', gameHandle: 'alt_two' };
const hull = { id: 7, name: 'Kestrel', loadoutNotes: '', isPrimary: false, orgOwned: true, ownerId: null, shipName: 'Cutlass Black', model: 'Cutlass Black', manufacturer: 'Drake', berthId: null, claimLevel: 'org', condition: 'flyable' };
const alt = { handle: 'alt_one', ledgerTotal: 1000, waiting: { entries: 0, amount: 0 }, last: null, accounts: [{ id: 1, name: 'General', type: 'general', isActive: true }] };
const statement = { id: 's1', gameHandle: 'alt_one', difference: 500, closedAt: null, ledgerTotal: 1000, entryCount: 3, typedTotal: 1500, filedBy: null, filedAt: '2026-11-01T00:00:00Z', reason: null, correctionAccountId: null, correctionEntryId: null, closedBy: null, closeNote: null };
const qmLine = { id: 31, catalog: { name: 'Medpen' }, customName: null, quantityOnHand: 5 };
const stock = { id: 41, minLevel: 10, quantity: 50, commodity: { name: 'Agricium' }, commodityName: 'Agricium', location: { name: 'Lorville' } };
const inventory = { id: 51, quantityOnHand: 8, catalog: { name: 'Medpen' }, customName: null, location: { name: 'Lorville' } };

/** The first field a person types into, inside the dialog (a search box is not one: its pick acts). */
const firstField = (dialog: HTMLElement): HTMLInputElement | HTMLTextAreaElement => {
    const el = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=search])');
    if (!el) throw new Error('no field in the dialog');
    return el;
};
const typeFirst = async (dialog: HTMLElement): Promise<() => void> => {
    const el = firstField(dialog);
    const typed = `${el.value}7`;
    fireEvent.change(el, { target: { value: typed } });
    return () => expect(el).toHaveValue(el.type === 'number' ? Number(typed) : typed);
};

type Case = [name: string, title: string | RegExp, draw: (close: () => void) => ReactNode, drive?: (dialog: HTMLElement) => Promise<() => void>];

const CASES: ReadonlyArray<Case> = [
    ['BillOfMaterialsDialog', /Bill of materials|materials/i, (close) => <BillOfMaterialsDialog blueprint={{ id: 'bp1', itemName: 'Arrow' } as never} onClose={close} />,
        async (d) => {
            const qty = await within(d).findByRole('textbox', { name: /Quantity|Agricium/i });
            fireEvent.change(qty, { target: { value: '12' } });
            return () => expect(qty).toHaveValue('12');
        }],
    ['RegisterBlueprintDialog', /blueprint/i, (close) => <RegisterBlueprintDialog onClose={close} onSaved={noop} />],
    ['RequestCraftDialog', /./, (close) => <RequestCraftDialog item={{ id: 'c1', itemName: 'Arrow', blueprintId: 'bp1', crafterId: 2, crafterName: 'Ann', offersCrafting: true } as never} onClose={close} onSaved={noop} />],
    ['ClaimMaterialsDialog', /./, (close) => <ClaimMaterialsDialog craft={{ id: 'r1', itemName: 'Arrow', quantity: 1 } as never} onClose={close} onReread={noop} />],
    ['AccountDialog', /account/i, (close) => <AccountDialog onClose={close} onDone={noop} />],
    ['AdjustmentDialog (adjust)', /./, (close) => <AdjustmentDialog accounts={[account] as never} onClose={close} onDone={noop} />],
    ['AdjustmentDialog (write off)', /./, (close) => <AdjustmentDialog accounts={[]} writeOff={{ ...account, archivedAt: '2026-10-01T00:00:00Z' } as never} held={5000} onClose={close} onDone={noop} />],
    ['MoveFundsDialog', /./, (close) => <MoveFundsDialog accounts={[account, account2] as never} held={null} onClose={close} onDone={noop} />],
    ['RecordDepositDialog', /./, (close) => <RecordDepositDialog onClose={close} onDone={noop} />],
    ['RequestWithdrawalDialog', /./, (close) => <RequestWithdrawalDialog available={5000} onClose={close} onDone={noop} />],
    ['ReverseDialog', /./, (close) => <ReverseDialog entry={{ id: 'e1', amount: 100, kind: 'deposit', createdAt: '2026-11-01T00:00:00Z', accountId: 1, sourceType: null, memo: null } as never} ctx={{} as never} onClose={close} onDone={noop} />],
    ['StatementSheet (file)', /File a statement/, (close) => <StatementSheet mode="file" alt={alt as never} onClose={close} onFiled={noop} onReread={async () => undefined} onOpenDesk={noop} onOpenAccounts={noop} />],
    ['StatementSheet (review)', /Statement/, (close) => <StatementSheet mode="review" statementId="s1" canClose accounts={[]} refreshKey={0} onClose={close} onClosed={noop} onOpenEntry={noop} />],
    ['RaiseRepairDialog', /Raise a repair/, (close) => <RaiseRepairDialog hull={hull as never} standing={0} busy={false} onClose={close} run={async () => true} staff />],
    ['LendDialog', /Lend/, (close) => <LendDialog hull={hull as never} busy={false} onClose={close} run={async () => true} />,
        async (d) => {
            const note = within(d).getByRole('textbox', { name: /Note/i });
            fireEvent.change(note, { target: { value: 'Back by Friday' } });
            return () => expect(note).toHaveValue('Back by Friday');
        }],
    ['BroadcastDialog', /./, (close) => <BroadcastDialog operation={{ id: 'op1', name: 'Convoy', participants: [], status: 'active' } as never} onClose={close} />],
    ['AskKitDialog', /Ask for Medpen/, (close) => <AskKitDialog line={qmLine as never} name="Medpen" onClose={close} onDone={noop} />,
        async (d) => {
            const note = within(d).getByTestId('ask-note');
            fireEvent.change(note, { target: { value: 'For the medic run' } });
            return () => expect(note).toHaveValue('For the medic run');
        }],
    ['DeclineDialog (Quartermaster)', /./, (close) => <QmDeclineDialog issuance={{ id: 'i1', quantity: 1, catalog: { name: 'Medpen' }, recipient: member } as never} onClose={close} onDone={noop} />],
    ['DeclineUnitAskDialog', /./, (close) => <DeclineUnitAskDialog ask={{ id: 'a1', unitName: 'Medics', lines: [], requesterName: 'Ann' } as never} onClose={close} onDone={noop} />],
    ['WhWithdrawalRequestDialog', /./, (close) => <WhWithdrawalRequestDialog isOpen stock={stock as never} onClose={close} onSubmitted={noop} />],
    ['ImportDialog (wiki)', /Import/, (close) => <ImportDialog onClose={close} />,
        async (d) => {
            const file = new File([JSON.stringify({ version: 2, pages: [{ id: 'p1', title: 'Home', slug: 'home' }] })], 'wiki.json', { type: 'application/json' });
            const input = d.querySelector<HTMLInputElement>('input[type=file]');
            if (!input) throw new Error('no file input');
            await act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
            await waitFor(() => expect(within(d).getByText('wiki.json')).toBeInTheDocument());
            return () => expect(within(d).getByText('wiki.json')).toBeInTheDocument();
        }],
    // Shape G: the hand-made overlays, now on the kit Modal.
    ['AdjustStockDialog (G)', /Medpen/, (close) => <AdjustStockDialog isOpen inventory={inventory as never} onClose={close} onSubmitted={noop} />],
    ['BulkDemoteModal (G)', /Demote members to Client/, (close) => <BulkDemoteModal memberCount={12} memberLimit={10} onClose={close} />,
        async (d) => {
            const pick = within(d).getByRole('checkbox', { name: 'Pick Pilot Five' });
            fireEvent.click(pick);
            return () => expect(pick).toBeChecked();
        }],
];

const backdropClick = (dialog: HTMLElement) => { fireEvent.pointerDown(dialog); fireEvent.click(dialog); };
const esc = async (dialog: HTMLElement) => { await act(async () => { fireEvent(dialog, new Event('cancel', { cancelable: true })); }); };

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (a: string) => (a === 'blueprint:get_materials'
        ? { lines: [{ lineId: 1, qmCatalogId: null, platformCommodityId: 9, name: 'Agricium', unit: 'SCU', quantity: 4, sortOrder: 0 }] }
        : []));
    h.financeRead = (query) => (query && query.includes('finance_statement_detail')
        ? { read: { status: 'ok', data: statement, refreshing: false }, retry: async () => undefined }
        : query && query.includes('finance_my')
            ? { read: { status: 'ok', refreshing: false, data: { depositTargets: { state: 'ok', data: [{ id: 1, name: 'General', gameHandle: 'alt_one', type: 'general' }] }, confirmers: { state: 'ok', data: 2 }, referenceSlug: 'ORG' } }, retry: async () => undefined }
            : { read: { status: 'loading' }, retry: async () => undefined });
});

describe('the discard sweep, shapes A and G: a dialog holding input asks before Esc or the backdrop drops it', () => {
    it.each(CASES)('%s: untouched, Esc closes at once; typed, Esc asks and Keep holds the text; the backdrop asks and Discard closes', async (_name, title, draw, drive = typeFirst) => {
        const untouched = vi.fn();
        const first = render(<>{draw(untouched)}</>);
        const quiet = await screen.findByRole('dialog', { name: title });
        await esc(quiet);
        expect(untouched).toHaveBeenCalledTimes(1);
        expect(h.confirm).not.toHaveBeenCalled();
        first.unmount();

        const onClose = vi.fn();
        render(<>{draw(onClose)}</>);
        const dialog = await screen.findByRole('dialog', { name: title });
        const stillThere = await drive(dialog);

        h.confirm.mockImplementationOnce(async () => false);
        await esc(dialog);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(h.confirm.mock.calls[0][0]).toMatchObject({ title: 'Discard your changes?', confirmText: 'Discard' });
        expect(onClose).not.toHaveBeenCalled();
        expect(dialog).toBeInTheDocument();
        stillThere();

        await act(async () => { backdropClick(dialog); });
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

/** Picks something other than what the dialog opened with: its first select's next option, or its first unchecked radio. */
const pickFirst = (dialog: HTMLElement) => {
    const select = dialog.querySelector('select');
    if (select && select.options.length > 1) {
        const next = [...select.options].find((o) => o.value !== select.value);
        fireEvent.change(select, { target: { value: next?.value } });
        return;
    }
    const radio = dialog.querySelector<HTMLInputElement>('input[type=radio]:not(:checked)');
    if (!radio) throw new Error('nothing to pick in the dialog');
    fireEvent.click(radio);
};

// Picking alone, nothing typed, asks before Esc drops it.
const PICKS: ReadonlyArray<[name: string, title: string | RegExp, draw: (close: () => void) => ReactNode]> = [
    ['AdjustmentDialog (adjust)', /./, (close) => <AdjustmentDialog accounts={[account, account2] as never} onClose={close} onDone={noop} />],
    ['MoveFundsDialog', /./, (close) => <MoveFundsDialog accounts={[account, account2] as never} held={null} onClose={close} onDone={noop} />],
    ['RequestWithdrawalDialog', /./, (close) => <RequestWithdrawalDialog available={5000} onClose={close} onDone={noop} />],
    ['RecordDepositDialog', /./, (close) => <RecordDepositDialog onClose={close} onDone={noop} />],
    ['AdjustStockDialog (G)', /Medpen/, (close) => <AdjustStockDialog isOpen inventory={inventory as never} onClose={close} onSubmitted={noop} />],
];

describe('the discard sweep: a pick counts as input', () => {
    it.each(PICKS)('%s: a pick alone, then Esc, asks and Keep holds', async (_name, title, draw) => {
        const onClose = vi.fn();
        render(<>{draw(onClose)}</>);
        const dialog = await screen.findByRole('dialog', { name: title });
        pickFirst(dialog);
        h.confirm.mockImplementationOnce(async () => false);
        await esc(dialog);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
    });
});

// The two pickers in these dialogs. Picking acts at once, so an empty pick closes at once; but what the dialog already
// holds (the lines asked for, the words typed for the last stock) is asked about first.
describe('a picker that stands over held input asks before Esc drops it', () => {
    const cancelOn = async (d: HTMLElement) => { await act(async () => { fireEvent(d, new Event('cancel', { cancelable: true })); }); };
    it('Ask for kit: adding another item while one is asked for, Esc asks and Keep holds the ask', async () => {
        const onClose = vi.fn();
        render(<AskKitDialog line={qmLine as never} name="Medpen" onClose={onClose} onDone={noop} />);
        fireEvent.click(await screen.findByTestId('ask-add'));
        const picker = await screen.findByRole('dialog', { name: 'Add an item' });
        h.confirm.mockImplementationOnce(async () => false);
        await cancelOn(picker);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(picker).toBeInTheDocument();
    });
    const pickable = { ...stock, quantityOnHand: 50, quantityReserved: 0, catalog: { name: 'Agricium', unit: 'SCU' } };
    it('Withdraw: back at the pick with a quantity typed, Esc asks; an untouched pick closes at once', async () => {
        const first = vi.fn();
        const quiet = render(<WhWithdrawalRequestDialog isOpen stock={null} pickFrom={[pickable] as never} onClose={first} onSubmitted={noop} />);
        await cancelOn(await screen.findByRole('dialog', { name: 'Withdraw commodities' }));
        expect(first).toHaveBeenCalledTimes(1);
        expect(h.confirm).not.toHaveBeenCalled();
        quiet.unmount();

        const onClose = vi.fn();
        render(<WhWithdrawalRequestDialog isOpen stock={null} pickFrom={[pickable] as never} onClose={onClose} onSubmitted={noop} />);
        const picker = await screen.findByRole('dialog', { name: 'Withdraw commodities' });
        fireEvent.click(within(picker).getByText('Agricium'));
        const form = await screen.findByRole('dialog');
        await typeFirst(form);
        fireEvent.click(within(form).getByTestId('withdraw-repick'));
        const back = await screen.findByRole('dialog', { name: 'Withdraw commodities' });
        h.confirm.mockImplementationOnce(async () => false);
        await cancelOn(back);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
    });
});
