import { describe, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { expectDiscardQuestion, expectSendClosesQuietly, pickSelect, type DiscardCase } from './helpers/discardDriver';

// =============================================================================
// =============================================================================
// Every Operations form dialog that holds something typed or picked, and set no `dirty`, closed on Esc, the backdrop or
// the X with no question. Each now passes its fields against what it opened with and the dashboard's question.

const h = vi.hoisted(() => ({ confirm: vi.fn(async (_o?: unknown) => true) }));

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn(async () => ({})), fetchDataSubset: vi.fn(), orgMeta: { features: {}, clientRoleId: 1 } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true }),
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [], units: [{ id: 3, name: 'Wing' }], ranks: [] }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({ operations: [], joinOperation: vi.fn(async () => true), updateOperationDetails: vi.fn(async () => ({})) }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: vi.fn() }) }));

const { default: JoinCodeDialog } = await import('../components/views/operations/centre/JoinCodeDialog');
const { NodeDialog } = await import('../components/views/operations/plan/CommandSection');
const { StandDownModal } = await import('../components/views/operations/ServiceRequestDetailView');

const operation = {
    id: 'op1', name: 'Night Run', type: 'Combat', scheduledStart: null, scheduledEnd: null, unitId: null, tracksUec: false, locationText: '', location: null,
    commandNodes: [], participants: [], tasks: [], scheduleEntries: [], commsPlan: [],
} as never;
const request = { id: 'r1', status: 'Pending', serviceType: 'Medical' } as never;

const CASES: ReadonlyArray<DiscardCase> = [
    ['JoinCodeDialog', 'Code required', (close) => <JoinCodeDialog operation={operation} open onClose={close} />],
    ['NodeDialog', 'Add element or position', (close) => <NodeDialog operation={operation} node={null} parentId={null} live={false} canRemove={false} host onClose={close} />],
    ['StandDownModal', 'Stand this request down', (close) => <StandDownModal request={request} onClose={close} onSubmit={async () => undefined} />],
];

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
});

describe('the discard sweep, shape C (Operations): a form holding input asks the kit question before Esc or the backdrop drops it', () => {
    it.each(CASES)('%s', async (_name, title, draw, drive, second) => {
        await expectDiscardQuestion(h.confirm, title, draw, drive, second);
    });

    it('a reassignment sent closes without the question', async () => {
        const live = { ...(operation as object), status: 'Active', commandNodes: [{ id: 9, operationId: 'op1', label: 'Lead', nodeType: 'position', posX: 0, posY: 0, sortOrder: 0, createdAt: '' }],
            participants: [{ userId: 4, user: { id: 4, name: 'Mira Sovik' } }] } as never;
        const node = (live as { commandNodes: unknown[] }).commandNodes[0] as never;
        await expectSendClosesQuietly(h.confirm, 'Reassign Lead', (close) => <NodeDialog operation={live} node={node} parentId={null} live canRemove={false} host onClose={close} />, pickSelect(), /^Reassign/);
    });
});
