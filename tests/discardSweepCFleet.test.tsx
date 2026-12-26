import { describe, it, vi, beforeEach } from 'vitest';
import { fireEvent, within } from '@testing-library/react';
import React from 'react';
import { expectClosesAtOnce, expectDiscardQuestion, expectSendClosesQuietly, pickAnother, pickSelect, setField, tickFirst, typeFirst, type DiscardCase } from './helpers/discardDriver';

// =============================================================================
// =============================================================================
// Every Fleet form dialog that holds something typed or picked, and set no `dirty`, closed on Esc, the backdrop or the X
// with no question. Each now passes its fields against what it opened with and the dashboard's question. Ask to pledge
// (both doors) holds nothing and still closes at once.

const h = vi.hoisted(() => ({
    confirm: vi.fn(async (_o?: unknown) => true),
    fleetRead: (_q: string): unknown => ({ state: { status: 'loading' }, reload: () => undefined }),
}));

const future = new Date(Date.now() + 86_400_000 * 3).toISOString();
const later = new Date(Date.now() + 86_400_000 * 3 + 7_200_000).toISOString();
const member = { id: 5, name: 'Pilot Five', rsiHandle: 'pilot5', avatarUrl: '', roleId: 2, departedAt: null, createdAt: '2026-01-01T00:00:00Z' };

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: vi.fn(async () => ({})), refreshOperations: vi.fn(async () => undefined), fetchDataSubset: vi.fn(), orgMeta: { features: {}, clientRoleId: 1 } }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true }),
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [member], allUsers: [member], usersMeta: { saturated: false }, units: [], ranks: [] }) }));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operations: [{ id: 'op1', name: 'Night Run', status: 'Scheduled', scheduledStart: future, scheduledEnd: later, ownerId: 1 }], operationsLoaded: true, operationsUnavailable: false }),
}));
vi.mock('../components/views/fleet/useFleetRead', async (orig) => ({
    ...(await orig<typeof import('../components/views/fleet/useFleetRead')>()),
    useFleetRead: (q: string) => h.fleetRead(q),
}));

const { ClaimDialog, ConditionDialog, BerthDialog, ReserveDialog, RequestDialog, BookDialog, AskDialog, RetireDialog } = await import('../components/views/fleet/hull/HullDialogs');
const { CellDialog } = await import('../components/views/fleet/bookings/BookingDialogs');
const { RenameDialog, SaveTemplateDialog, AttachDialog, AddGroupDialog } = await import('../components/views/fleet/diagrams/DiagramDialogs');
const { PickGroupDialog } = await import('../components/views/fleet/groups/GroupDialogs');
const { RetireSeveralDialog } = await import('../components/views/fleet/hangar/RetireSeveral');
const { ClaimTimerDialog } = await import('../components/views/fleet/setup/ClaimTimer');
const { ReturnDialog, ExtendDialog, NameBorrowerDialog } = await import('../components/views/fleet/loans/LoanDialogs');
const { AssignDialog, CloseDialog, PartsDialog } = await import('../components/views/fleet/maintenance/RepairDialogs');

const hull = {
    id: 7, name: 'Kestrel', loadoutNotes: '', isPrimary: false, orgOwned: true, mine: false, ownerId: null, ship: { name: 'Cutlass Black' },
    berthId: null, claimLevel: 'pledged', condition: 'flyable', coverLti: false, coverUntil: '2026-12-01',
} as never;
const run = vi.fn(async () => true);
const base = { hull, standing: 0, busy: false, run, can: { markFlyable: true, setPrivate: true } };
const diagram = { id: 'd1', name: 'Screen' };
const loan = { id: 'l1', borrowerId: 5, dueAt: future } as never;
const repair = { id: 'r1', hull, assigneeId: null, cost: 100, account: null, can: { setAccount: true } } as never;
const accounts = { status: 'ok', rows: [{ id: 1, name: 'General' }] } as never;
const write = vi.fn(async () => ({}));
const date = (d: HTMLElement) => d.querySelector<HTMLElement>('input[type=date]') as HTMLElement;
const stamp = (n: number) => (d: HTMLElement) => d.querySelectorAll<HTMLElement>('input[type=datetime-local]')[n];

const CASES: ReadonlyArray<DiscardCase> = [
    ['ClaimDialog', 'Change claim level', (close) => <ClaimDialog {...base} onClose={close} />, pickAnother],
    ['ConditionDialog', 'Report damage', (close) => <ConditionDialog {...base} onClose={close} />, pickAnother],
    ['BerthDialog', 'Move berth', (close) => <BerthDialog {...base} onClose={close} />, pickAnother],
    ['ReserveDialog', 'Reserve it for yourself', (close) => <ReserveDialog {...base} onClose={close} />, setField(stamp(1), '2030-01-01T10:00')],
    ['RequestDialog', 'Request Kestrel', (close) => <RequestDialog {...base} onClose={close} />, pickSelect()],
    ['BookDialog', 'Book Kestrel', (close) => <BookDialog {...base} onClose={close} />, pickSelect()],
    ['RetireDialog', 'Retire Kestrel', (close) => <RetireDialog {...base} onClose={close} />, pickAnother, 'x'],
    ['CellDialog', 'Book Kestrel', (close) => <CellDialog hull={hull} day={new Date(future)} busy={false} onClose={close} onRequest={async () => true} onAskPledge={async () => true} />, pickSelect()],
    ['RenameDialog', 'Rename Screen', (close) => <RenameDialog diagram={diagram} busy={false} run={run as never} onClose={close} />],
    ['SaveTemplateDialog', 'Save Screen as a template', (close) => <SaveTemplateDialog diagram={diagram} busy={false} run={run as never} onClose={close} />],
    ['AttachDialog', "Make Screen an operation's ORBAT", (close) => <AttachDialog diagram={diagram} runsAll meId={1} busy={false} run={run as never} onClose={close} />, pickSelect()],
    ['AddGroupDialog', 'Add a group', (close) => <AddGroupDialog diagram={diagram} area={{ col: 0, row: 0, cols: 8, rows: 2 }} busy={false} run={run as never} onClose={close} />],
    ['PickGroupDialog', 'Move under', (close) => <PickGroupDialog title="Move under" top choices={[{ id: 3, name: 'Wing', depth: 0 }]} busy={false} onClose={close} onPick={() => undefined} />, pickSelect()],
    ['RetireSeveralDialog', 'Retire several', (close) => <RetireSeveralDialog hulls={[hull]} busy={false} onClose={close} send={async () => null} />, tickFirst, 'x'],
    ['ClaimTimerDialog', 'Insurance claims', (close) => <ClaimTimerDialog days={10} busy={false} onClose={close} onSave={() => undefined} />, typeFirst],
    ['ReturnDialog (loan)', 'Record the return of Kestrel', (close) => <ReturnDialog loan={loan} hull={hull} busy={false} run={run} onClose={close} />, pickAnother],
    ['ExtendDialog', 'Extend the loan of Kestrel', (close) => <ExtendDialog loan={loan} hull={hull} busy={false} run={run} onClose={close} />, setField(date, new Date(Date.now() + 86_400_000 * 20).toISOString().slice(0, 10))],
    ['NameBorrowerDialog', 'Who has this, and when is it due?', (close) => <NameBorrowerDialog loan={loan} hull={hull} busy={false} run={run} onClose={close} />, pickAnother],
    ['AssignDialog', 'Assign the repair on Kestrel', (close) => <AssignDialog row={repair} busy={false} run={run as never} onClose={close} />, pickAnother],
    ['CloseDialog', 'Close the repair on Kestrel', (close) => <CloseDialog row={repair} accounts={accounts} financesOn busy={false} write={write as never} onClose={close} onClosed={() => 'Closed.'} />, pickSelect()],
    ['PartsDialog', 'Ask Logistics for parts for Kestrel', (close) => <PartsDialog row={repair} busy={false} run={run as never} onClose={close} />,
        (d) => {
            fireEvent.click(within(d).getByRole('button', { name: /Agricium/ }));
            return typeFirst(d);
        }],
];

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.fleetRead = (q: string) => (q === 'fleet_berths'
        ? { state: { status: 'ok', data: { berths: { status: 'ok', rows: [{ id: 1, name: 'Bay One', site: null, occupants: 0, capacity: 2 }] } } }, reload: () => undefined }
        : q === 'warehouse_stock'
            ? { state: { status: 'ok', data: [{ id: 41, quantityOnHand: 50, quantityReserved: 0, catalog: { name: 'Agricium', unit: 'SCU' }, location: { name: 'Lorville' } }] }, reload: () => undefined }
            : { state: { status: 'loading' }, reload: () => undefined });
});

describe("the discard sweep, shape C (Fleet): a form holding input asks the kit question before Esc or the backdrop drops it", () => {
    it.each(CASES)('%s', async (_name, title, draw, drive, second) => {
        await expectDiscardQuestion(h.confirm, title, draw, drive, second);
    });

    it('Ask to pledge holds nothing: Esc closes it at once', async () => {
        await expectClosesAtOnce(h.confirm, 'Ask to pledge', (close) => <AskDialog {...base} onClose={close} />);
    });

    it('a sent form closes without the question', async () => {
        await expectSendClosesQuietly(h.confirm, 'Rename Screen', (close) => <RenameDialog diagram={diagram} busy={false} run={run as never} onClose={close} />, typeFirst, /^Rename$/);
    });
});
