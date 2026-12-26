import { describe, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { expectDiscardQuestion, pickAnother, pickSelect, setField, typeFirst, type DiscardCase } from './helpers/discardDriver';

// =============================================================================
// The console, Finances, People Ops and the member record
// =============================================================================
// Each form dialog here that holds something typed or picked, and set no `dirty`, closed on Esc, the backdrop or the X
// with no question. Each now passes its fields against what it opened with and the dashboard's question.

// Every context answers one stable object: a fresh array per render would re-run the dialogs' effects without end.
const h = vi.hoisted(() => {
    const confirm = vi.fn(async (_o?: unknown) => true);
    const rpcAction = vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({}));
    return {
        confirm,
        rpcAction,
        notification: { addToast: () => undefined, confirm: (o: unknown) => confirm(o) },
        data: { rpcAction: (a: string, p?: unknown) => rpcAction(a, p), fetchDataSubset: () => undefined, orgMeta: { features: {}, clientRoleId: 1 } },
        auth: { currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true },
        members: { members: [], allUsers: [], units: [], ranks: [], dutyMode: 'off', addRole: async () => undefined, updateRole: async () => undefined },
    };
});

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => h.data }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => h.auth,
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));

const { default: SetDetailsDialog } = await import('../components/views/admin/console/people/SetDetailsDialog');
const { default: RankForm } = await import('../components/views/admin/console/structure/RankForm');
const { default: UnitForm } = await import('../components/views/admin/console/structure/UnitForm');
const { unitFormValues } = await import('../components/views/admin/console/structure/unitFormModel');
const { default: DeclineDialog } = await import('../components/views/finances/desk/DeclineDialog');
const { SponsorDialog } = await import('../components/views/peopleOps/onboarding/OnboardingDialogs');
const { AcceptDialog } = await import('../components/views/peopleOps/recruitment/RecruitmentDialogs');
const { default: AwayDialog } = await import('../components/views/personnel/record/AwayDialog');
const { DepartureDialog } = await import('../components/views/personnel/record/PeopleOpsManage');

const applicant = { id: 9, name: 'Ann', caseId: 'c1', stageId: 1, internal: true, hasAccount: true, positions: [{ id: 2, name: 'Quartermaster' }] } as never;
const dates = (n: number) => (d: HTMLElement) => d.querySelectorAll<HTMLElement>('input[type=date]')[n];

const CASES: ReadonlyArray<DiscardCase> = [
    ['SetDetailsDialog', 'New permission set', (close) => <SetDetailsDialog set={null} onClose={close} />],
    ['RankForm', 'New rank', (close) => <RankForm onClose={close} onCreate={async () => undefined} />],
    ['UnitForm', 'New unit', (close) => <UnitForm mode="create" initial={unitFormValues(null, null)} units={[]} members={[]} radioChannels={[]} onClose={close} onSave={async () => undefined} />],
    ['DeclineDialog (Finances desk)', 'Decline the claim', (close) => <DeclineDialog title="Decline the claim" subtitle="A claim" amount={100} placeholder="Why" action="Decline" onClose={close} onSubmit={async () => true} />],
    ['SponsorDialog', 'Assign a sponsor for Ann', (close) => <SponsorDialog trackId="t1" memberName="Ann" current={null} candidates={[{ id: 5, name: 'Bo' }]} onClose={close} onDone={() => undefined} />, pickAnother],
    ['AcceptDialog, the position left', 'Accept Ann?', (close) => <AcceptDialog open applicant={applicant} memberCount={null} memberLimit={null} act={async () => ({})} onDone={() => undefined} onClose={close} />, pickSelect()],
    ['AwayDialog', 'Set away', (close) => <AwayDialog current={null} onClose={close} onChanged={() => undefined} />, setField(dates(1), '2030-01-02')],
    ['DepartureDialog', "Record Ann's departure", (close) => <DepartureDialog memberId={9} memberName="Ann" onClose={close} onDone={() => undefined} />, typeFirst, 'x'],
];

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async (a: string) => (a === 'finance:list_accounts'
        ? [{ id: 1, name: 'General', isActive: true, balanceCached: 100 }, { id: 2, name: 'Operations', isActive: true, balanceCached: 50 }]
        : a === 'finance:preview_settlement' ? new Promise(() => undefined) : {}));
});

describe('the discard sweep, shape C (console, Finances, People Ops, the record): a form holding input asks the kit question before Esc or the backdrop drops it', () => {
    it.each(CASES)('%s', async (_name, title, draw, drive, second) => {
        await expectDiscardQuestion(h.confirm, title, draw, drive, second);
    });
});
