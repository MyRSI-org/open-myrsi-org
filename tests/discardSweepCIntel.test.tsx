import { describe, it, vi, beforeEach } from 'vitest';
import React from 'react';
import { expectDiscardQuestion, pickAnother, typeFirst, type DiscardCase } from './helpers/discardDriver';

// =============================================================================
// =============================================================================
// Every Intelligence form dialog that holds something typed or picked, and set no `dirty`, closed on Esc, the backdrop or
// the X with no question. Each now passes its fields against what it opened with and the dashboard's question.

const h = vi.hoisted(() => ({ confirm: vi.fn(async (_o?: unknown) => true) }));

vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(async () => ({})), getStateSubset: vi.fn(() => new Promise(() => undefined)) } }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: h.confirm }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn(async () => ({})), fetchDataSubset: vi.fn(), orgMeta: { features: {}, clientRoleId: 1 } }) }));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: { id: 1, name: 'Me', organizationId: 'org', permissions: [], clearanceLevel: 2 }, hasPermission: () => true }),
    useFormatDate: () => ({ date: (d: unknown) => String(d), dateTime: (d: unknown) => String(d), time: (d: unknown) => String(d) }),
}));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: [], allUsers: [], units: [], ranks: [], securityClearances: [{ id: 1, level: 0, name: 'Open' }, { id: 2, level: 1, name: 'Restricted' }], limitingMarkers: [] }),
}));
vi.mock('../components/views/intel/intelClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/intel/intelClient')>()),
    readIntel: vi.fn(() => new Promise(() => undefined)),
    intelAct: vi.fn(async () => ({})),
}));
vi.mock('../components/views/logistics/places/CatalogueSearch', () => ({ default: () => <div data-testid="catalogue-search" /> }));

const { default: AdvisoryModal } = await import('../components/views/intel/advisories/AdvisoryModal');
const { default: RaiseBulletinModal } = await import('../components/views/intel/bulletins/RaiseBulletinModal');
const { default: LogSightingModal } = await import('../components/views/intel/collection/LogSightingModal');
const { default: PostTaskModal } = await import('../components/views/intel/collection/PostTaskModal');
const { default: EditReportModal } = await import('../components/views/intel/file/EditReportModal');
const { default: FileReportModal } = await import('../components/views/intel/file/FileReportModal');
const { AskEyesModal } = await import('../components/views/intel/collection/CollectionPage');

const record = {
    id: 'r1', kind: 'report', own: true, state: 'unverified', summary: 'Seen at Lorville', place: null, occurredAt: null, sureness: null, tags: [], evidenceUrls: [],
    subject: { id: 's1', handle: 'raider' }, level: 0, markers: [],
} as never;

const CASES: ReadonlyArray<DiscardCase> = [
    ['AdvisoryModal', 'Issue an advisory', (close) => <AdvisoryModal open onClose={close} />, typeFirst],
    ['RaiseBulletinModal', 'Raise a bulletin', (close) => <RaiseBulletinModal open onClose={close} />, typeFirst],
    ['LogSightingModal', 'Log an encounter', (close) => <LogSightingModal open onClose={close} />, typeFirst],
    ['PostTaskModal', 'Post a task', (close) => <PostTaskModal open onClose={close} />, typeFirst],
    ['PostTaskModal, the priority alone', 'Post a task', (close) => <PostTaskModal open onClose={close} />, pickAnother],
    ['EditReportModal', 'Edit this report', (close) => <EditReportModal record={record} subject={{ id: 's1', kind: 'person', handle: 'raider' }} manage onClose={close} onSaved={() => undefined} />, typeFirst],
    ['EditReportModal, how sure alone', 'Edit this report', (close) => <EditReportModal record={record} subject={{ id: 's1', kind: 'person', handle: 'raider' }} manage onClose={close} onSaved={() => undefined} />, pickAnother],
    ['FileReportModal', 'File a report', (close) => <FileReportModal open onClose={close} />, typeFirst],
    ['AskEyesModal', 'Ask for eyes', (close) => <AskEyesModal open onClose={close} />, typeFirst],
];

beforeEach(() => {
    h.confirm.mockReset();
    h.confirm.mockImplementation(async () => true);
});

describe('the discard sweep, shape C (Intelligence): a form holding input asks the kit question before Esc or the backdrop drops it', () => {
    it.each(CASES)('%s', async (_name, title, draw, drive, second) => {
        await expectDiscardQuestion(h.confirm, title, draw, drive, second);
    });
});
