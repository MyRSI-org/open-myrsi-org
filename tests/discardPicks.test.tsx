import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import React from 'react';
import { esc, backdropClick, expectDiscardQuestion, type Drive } from './helpers/discardDriver';

// =============================================================================
// The five pick terms builder 1 left without a test. Each dialog is rendered real against mocked contexts: the pick alone
// makes it dirty, so Esc asks the dashboard's question, Keep leaves the pick in place and Discard closes.
// RegisterBlueprint's catalogue item, Lend's lend-to and due day, StatementSheet's reason and account, AskKit's line when
// opened without one, WhWithdrawal's picked stock.
// =============================================================================

const h = vi.hoisted(() => ({
    rpcAction: vi.fn(async (_a: string, _p?: Record<string, unknown>): Promise<unknown> => []),
    addToast: vi.fn(),
    confirm: vi.fn(async (_o?: unknown) => true),
    fleetRead: (): unknown => ({ state: { status: 'loading' }, reload: () => undefined }),
    logisticsRead: (): unknown => ({ state: { status: 'loading' }, reload: () => undefined }),
}));

const member = { id: 5, name: 'Pilot Five', rsiHandle: 'pilot5', avatarUrl: '', role: 'Member', createdAt: '2026-01-01T00:00:00Z', rank: { id: 1, name: 'Ensign', sortOrder: 1 }, unit: null };

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({
        rpcAction: h.rpcAction, refreshMainState: vi.fn(async () => undefined), fetchDataSubset: vi.fn(), units: [],
        orgMeta: { features: { quartermaster: { enabled: true }, logistics: { enabled: true } } },
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true, refreshUser: vi.fn(async () => undefined) }),
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [member], allUsers: [member], units: [], ranks: [], roles: [] }) }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ brandingConfig: { name: 'Org' }, serviceTypes: [] }) }));
vi.mock('../components/views/finances/useFinanceRead', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/finances/useFinanceRead')>()),
    useFinanceRead: () => ({ read: { status: 'loading' }, retry: async () => undefined }),
}));
vi.mock('../components/views/fleet/useFleetRead', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/fleet/useFleetRead')>()),
    useFleetRead: () => h.fleetRead(),
}));
vi.mock('../components/views/logistics/useRead', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../components/views/logistics/useRead')>()),
    useRead: () => h.logisticsRead(),
}));

const { RegisterBlueprintDialog } = await import('../components/views/blueprints/BlueprintDialogs');
const { default: StatementSheet } = await import('../components/views/finances/treasury/StatementSheet');
const { LendDialog } = await import('../components/views/fleet/loans/LoanDialogs');
const { default: AskKitDialog } = await import('../components/views/quartermaster/dialogs/AskKitDialog');
const { default: WhWithdrawalRequestDialog } = await import('../components/views/warehouse/modals/WhWithdrawalRequestDialog');

const noop = () => undefined;
const hull = { id: 7, name: 'Kestrel', loadoutNotes: '', isPrimary: false, orgOwned: true, ownerId: null, shipName: 'Cutlass Black', model: 'Cutlass Black', manufacturer: 'Drake', berthId: null, claimLevel: 'org', condition: 'flyable' };
const alt = {
    handle: 'alt_one', ledgerTotal: 1000, waiting: { entries: 0, amount: 0 }, last: null,
    accounts: [{ id: 1, name: 'General', type: 'general', isActive: true, balance: 50000 }, { id: 2, name: 'Operations', type: 'operations', isActive: true, balance: 50000 }],
};
const shelfLine = { id: 61, catalogId: 9, locationId: 3, quantityOnHand: 4, isArchived: false, condition: 'new', catalog: { name: 'Medpen' }, customName: null, location: { name: 'Lorville' } };
const pickable = { id: 41, minLevel: 10, quantity: 50, quantityOnHand: 50, quantityReserved: 0, commodity: { name: 'Agricium' }, commodityName: 'Agricium', location: { name: 'Lorville' }, catalog: { name: 'Agricium', unit: 'SCU' } };

beforeEach(() => {
    vi.clearAllMocks();
    h.confirm.mockImplementation(async () => true);
    h.rpcAction.mockImplementation(async () => []);
    h.fleetRead = () => ({ state: { status: 'loading' }, reload: () => undefined });
    h.logisticsRead = () => ({ state: { status: 'loading' }, reload: () => undefined });
});

const isChecked = (el: HTMLElement) => (el instanceof HTMLInputElement ? el.checked : el.getAttribute('aria-checked') === 'true');

describe('the five pick terms: the pick alone asks, Keep keeps it, Discard closes', () => {
    it('RegisterBlueprint: the catalogue item picked (the item name cleared, so the link is all that is held)', async () => {
        h.rpcAction.mockImplementation(async (a: string) => (a === 'qm:search_catalog' ? [{ id: 9, name: 'Ballista Dunestalker', category: 'Weapon' }] : []));
        const drive: Drive = async (dialog) => {
            fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'Ballista' } });
            fireEvent.click(await within(dialog).findByRole('button', { name: /Ballista Dunestalker/ }, { timeout: 2000 }));
            const item = within(dialog).getByRole('textbox', { name: /Item/ });
            fireEvent.change(item, { target: { value: '' } });
            return () => expect(within(dialog).getByRole('button', { name: 'Unlink from the catalogue' })).toBeInTheDocument();
        };
        await expectDiscardQuestion(h.confirm, 'Register a blueprint', (close) => <RegisterBlueprintDialog onClose={close} onSaved={noop} />, drive);
    });

    it('Lend: the due day moved', async () => {
        const drive: Drive = (dialog) => {
            const due = within(dialog).getByTestId('loan-due') as HTMLInputElement;
            const moved = due.min && due.min !== due.value ? due.min : due.max;
            expect(moved).not.toBe(due.value);
            fireEvent.change(due, { target: { value: moved } });
            return () => expect(due).toHaveValue(moved);
        };
        await expectDiscardQuestion(h.confirm, /Lend/, (close) => <LendDialog hull={hull as never} busy={false} onClose={close} run={async () => true} />, drive);
    });

    it('StatementSheet (file): the reason and the account picked, the figure then cleared', async () => {
        const drive: Drive = (dialog) => {
            const figure = within(dialog).getAllByRole('textbox')[0] as HTMLInputElement;
            fireEvent.change(figure, { target: { value: '1500' } });
            const why = within(dialog).getByRole('radio', { name: "We don't know" });
            fireEvent.click(why);
            fireEvent.change(within(dialog).getByTestId('statement-account'), { target: { value: '2' } });
            fireEvent.change(figure, { target: { value: '' } });
            return () => {
                fireEvent.change(figure, { target: { value: '1500' } });
                expect(isChecked(within(dialog).getByRole('radio', { name: "We don't know" }))).toBe(true);
                expect(within(dialog).getByTestId('statement-account')).toHaveValue('2');
            };
        };
        await expectDiscardQuestion(h.confirm, /File a statement/, (close) => (
            <StatementSheet mode="file" alt={alt as never} onClose={close} onFiled={noop} onReread={async () => undefined} onOpenDesk={noop} onOpenAccounts={noop} />
        ), drive);
    });

    it('AskKit opened without a line: untouched, Esc closes; a line picked, Esc asks, Keep keeps it, Discard closes', async () => {
        h.logisticsRead = () => ({ state: { status: 'ok', data: [shelfLine] }, reload: () => undefined });
        const quiet = vi.fn();
        const first = render(<AskKitDialog line={null} onClose={quiet} onDone={noop} />);
        await esc(await screen.findByRole('dialog', { name: 'Ask for kit' }));
        expect(quiet).toHaveBeenCalledTimes(1);
        expect(h.confirm).not.toHaveBeenCalled();
        first.unmount();

        const onClose = vi.fn();
        render(<AskKitDialog line={null} onClose={onClose} onDone={noop} />);
        const picker = await screen.findByRole('dialog', { name: 'Ask for kit' });
        fireEvent.click(within(picker).getByRole('button', { name: /Medpen/ }));
        const form = await screen.findByRole('dialog', { name: 'Ask for Medpen' });
        h.confirm.mockImplementationOnce(async () => false);
        await esc(form);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog', { name: 'Ask for Medpen' })).toBe(form);
        await act(async () => { backdropClick(form); });
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('WhWithdrawal: the stock picked, nothing typed: Esc asks, Keep keeps the pick, Discard closes', async () => {
        const onClose = vi.fn();
        render(<WhWithdrawalRequestDialog isOpen stock={null} pickFrom={[pickable] as never} onClose={onClose} onSubmitted={noop} />);
        const picker = await screen.findByRole('dialog', { name: 'Withdraw commodities' });
        fireEvent.click(within(picker).getByText('Agricium'));
        const form = await screen.findByRole('dialog', { name: /Withdraw Agricium/ });
        h.confirm.mockImplementationOnce(async () => false);
        await esc(form);
        expect(h.confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog', { name: /Withdraw Agricium/ })).toBe(form);
        await act(async () => { backdropClick(form); });
        expect(h.confirm).toHaveBeenCalledTimes(2);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
