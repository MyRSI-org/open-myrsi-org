import { describe, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { expectDiscardQuestion, expectSendClosesQuietly, pickAnother, pickSelect, tickFirst, typeFirst, typeInto, type DiscardCase } from './helpers/discardDriver';

// =============================================================================
// =============================================================================
// Every Government form dialog that holds something typed or picked, and set no `dirty`, closed on Esc, the backdrop or
// the X with no question. Each now passes its fields against what it opened with and the dashboard's question; a body in
// the rich editor counts once something is written in it, and the repeal's act (a child of the reason dialog) counts.

const h = vi.hoisted(() => ({
    confirm: vi.fn(async (_o?: unknown) => true),
    rpcAction: vi.fn(async (_a: string, _p?: unknown): Promise<unknown> => ({})),
}));

const member = { id: 5, name: 'Pilot Five', rsiHandle: 'pilot5', avatarUrl: '', roleId: 2, departedAt: null, createdAt: '2026-01-01T00:00:00Z' };

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpcAction, fetchDataSubset: vi.fn(), orgMeta: { features: {}, clientRoleId: 1 } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [] }, hasPermission: () => true }),
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [member], allUsers: [member], usersMeta: { saturated: false }, units: [], ranks: [] }) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentPositions: [{ id: 4, name: 'Speaker' }] }) }));
// The rich editor stands in as a plain area reporting a doc, as the real one does on a person's edit.
vi.mock('../components/views/wiki/WikiEditor', () => ({
    default: ({ onChange }: { onChange?: (json: unknown) => void }) => (
        <textarea aria-label="Body" onChange={(e) => onChange?.({ type: 'doc', content: [{ type: 'paragraph', content: e.target.value ? [{ type: 'text', text: e.target.value }] : undefined }] })} />
    ),
}));
vi.mock('../components/views/government/legislation/useActsInForce', async (orig) => ({
    ...(await orig<typeof import('../components/views/government/legislation/useActsInForce')>()),
    useActsInForce: () => ({ state: 'ok', rows: [{ id: 3, title: 'The Salvage Act' }], cut: false }),
}));

const { default: ReasonDialog } = await import('../components/views/government/shell/ReasonDialog');
const { RepealDialog } = await import('../components/views/government/LegislationDetailView');
const { default: ElectionReasonModal } = await import('../components/views/government/ElectionReasonModal');
const { default: CallElectionModal } = await import('../components/views/government/CallElectionModal');
const { PersonDialog, ReasonDialog: CaseReasonDialog } = await import('../components/views/government/justice/CaseRecordPage');
const { DisputeDialog } = await import('../components/views/government/justice/CourtSlots');
const { default: BillEditor } = await import('../components/views/government/legislation/BillEditor');
const { default: MotionEditor } = await import('../components/views/government/motions/MotionEditor');
const { default: AppointDialog } = await import('../components/views/government/office/AppointDialog');
const { IssueDialog } = await import('../components/views/government/orders/OrderRecordPage');

const send = async () => undefined;

const CASES: ReadonlyArray<DiscardCase> = [
    ['ReasonDialog (a veto)', 'Veto it', (close) => <ReasonDialog title="Veto it" consequence="It goes back." act="Veto" required onClose={close} onSubmit={send} />],
    ['ReasonDialog, a held child alone (the repeal)', 'Repeal this act', (close) => <RepealDialog billId={9} onClose={close} onDone={send} />, pickSelect()],
    ['ElectionReasonModal', 'Cancel this election', (close) => <ElectionReasonModal mode="cancel" onClose={close} onSubmit={send} />],
    ['CallElectionModal', 'Call an election', (close) => <CallElectionModal positions={[]} onClose={close} onSubmit={send} />, typeFirst],
    ['PersonDialog (Justice)', 'Call a member', (close) => <PersonDialog kind="call" asAccused={false} exclude={[]} onClose={close} onSend={send} />, pickAnother],
    ['ReasonDialog (Justice)', 'Withdraw the case', (close) => <CaseReasonDialog kind="withdraw" onClose={close} onSend={send} />],
    ['DisputeDialog', 'Dispute this finding', (close) => <DisputeDialog named={{ hrCaseId: 'c1' }} forecast="A bench of three" onClose={close} onOpened={() => undefined} />, tickFirst],
    ['BillEditor', 'Draft a bill', (close) => <BillEditor offices={[]} onClose={close} onSaved={() => undefined} />],
    ['BillEditor, the body alone', 'Draft a bill', (close) => <BillEditor offices={[]} onClose={close} onSaved={() => undefined} />, typeInto(/Body/, 'Be it enacted')],
    ['MotionEditor', 'Raise a motion', (close) => <MotionEditor onClose={close} onSaved={() => undefined} />],
    ['MotionEditor, the description alone', 'Raise a motion', (close) => <MotionEditor onClose={close} onSaved={() => undefined} />, typeInto(/Body/, 'Why it matters')],
    ['AppointDialog', 'Appoint to Speaker', (close) => <AppointDialog office={{ id: 4, name: 'Speaker' } as never} holderIds={[]} onClose={close} onDone={() => undefined} />, pickAnother],
    ['IssueDialog (an order)', 'Put this order in force?', (close) => <IssueDialog consequence="It binds." under={[{ id: 2, name: 'Wing' }] as never} several={false} onClose={close} onSubmit={send} />, tickFirst],
];

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
    h.rpcAction.mockReset();
    h.rpcAction.mockImplementation(async () => ({}));
});

describe('the discard sweep, shape C (Government): a form holding input asks the kit question before Esc or the backdrop drops it', () => {
    it.each(CASES)('%s', async (_name, title, draw, drive, second) => {
        await expectDiscardQuestion(h.confirm, title, draw, drive, second);
    });

    it('a sent reason closes without the question', async () => {
        await expectSendClosesQuietly(h.confirm, 'Withdraw the case', (close) => <CaseReasonDialog kind="withdraw" onClose={close} onSend={async () => { close(); }} />, typeFirst, /Withdraw/);
    });
});
