import { describe, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { expectClosesAtOnce, expectDiscardQuestion, pickSelect, setField, type DiscardCase } from './helpers/discardDriver';

// =============================================================================
// =============================================================================
// Every shared form modal that holds something typed or picked, and set no `dirty`, closed on Esc, the backdrop or the X
// with no question. Each now passes its fields against what it opened with and the dashboard's question. Delete your
// account holds only a typed confirm phrase: closing loses nothing, so it still closes at once.

// Every context answers one stable object: a fresh array per render would re-run the dialogs' effects without end.
const h = vi.hoisted(() => {
    const fn = () => () => undefined;
    const confirm = vi.fn(async (_o?: unknown) => true);
    return {
        confirm,
        notification: { addToast: fn(), confirm: (o: unknown) => confirm(o) },
        data: { rpcAction: async () => [], refreshHR: fn(), fetchDataSubset: fn(), orgMeta: { features: {}, clientRoleId: 1 } },
        auth: { currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true },
        members: { members: [], allUsers: [], units: [], ranks: [], updateUnitDetails: async () => undefined },
        ops: { addOperationCost: fn(), addOperationUec: fn(), updateOperationParticipant: fn() },
        config: { addExternalTool: fn(), updateExternalTool: fn(), externalTools: [], listToolAudiences: () => new Promise(() => undefined) },
        hr: { hrPositions: [], setHrJobs: fn(), hrTemplates: [], hrApplicants: [] },
    };
});

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => h.notification }));
vi.mock('../contexts/DataContext', () => ({ useData: () => h.data }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => h.auth,
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/SessionContext', () => ({ useSession: () => ({ currentUser: { id: 1, name: 'Me' }, deleteCurrentUser: vi.fn(), checkDeleteSelf: vi.fn(async () => ({})), logout: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.ops }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => h.config }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => h.hr }));

const { default: AddCostModal } = await import('../components/modals/AddCostModal');
const { default: AddUecModal } = await import('../components/modals/AddUecModal');
const { default: ExternalToolModal } = await import('../components/modals/ExternalToolModal');
const { default: CreateJobModal } = await import('../components/modals/hr/CreateJobModal');
const { default: ScheduleInterviewModal } = await import('../components/modals/hr/ScheduleInterviewModal');
const { default: ManageParticipantModal } = await import('../components/modals/ManageParticipantModal');
const { default: DeleteAccountModal } = await import('../components/modals/DeleteAccountModal');

const operation = { id: 'op1', name: 'Night Run' } as never;
const participant = { userId: 5, attendanceStatus: 'Registered', user: { id: 5, name: 'Pilot Five' } } as never;

const CASES: ReadonlyArray<DiscardCase> = [
    ['AddCostModal', 'Record cost', (close) => <AddCostModal isOpen onClose={close} operation={operation} />],
    ['AddCostModal, the category alone', 'Record cost', (close) => <AddCostModal isOpen onClose={close} operation={operation} />, pickSelect()],
    ['AddUecModal', 'Record take', (close) => <AddUecModal isOpen onClose={close} operation={operation} />],
    ['ExternalToolModal', 'New link', (close) => <ExternalToolModal isOpen onClose={close} />],
    ['CreateJobModal', 'Post a vacancy', (close) => <CreateJobModal isOpen onClose={close} />],
    ['ScheduleInterviewModal', 'Schedule interview', (close) => <ScheduleInterviewModal isOpen onClose={close} applicant={null as never} />, setField((d) => d.querySelector<HTMLElement>('input[type=datetime-local]') as HTMLElement, '2030-01-01T10:00')],
    ['ManageParticipantModal', 'Attendance', (close) => <ManageParticipantModal isOpen onClose={close} operationId="op1" participant={participant} />, pickSelect()],
];

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
});

describe('the discard sweep, shape C (shared modals): a form holding input asks the kit question before Esc or the backdrop drops it', () => {
    it.each(CASES)('%s', async (_name, title, draw, drive, second) => {
        await expectDiscardQuestion(h.confirm, title, draw, drive, second);
    });

    it('Delete your account holds a typed confirm phrase only: Esc closes it at once', async () => {
        await expectClosesAtOnce(h.confirm, 'Delete your account', (close) => <DeleteAccountModal isOpen onClose={close} />);
    });
});
