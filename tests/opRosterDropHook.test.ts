import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { opsClient } from './fixtures/opsRowStoreClient';

// =============================================================================
// The operation's own writer (updateOperationDetails, which the series edit and its fill also save through) runs the roster drop on
// every clearance or marker save, with the removal path (leaveOperation) and the acting officer, and answers how many were taken off
// in words for whoever raised it. Any other save runs no drop.
// =============================================================================

const h = vi.hoisted(() => ({
    client: null as unknown as { from: (t: string) => unknown },
    drop: vi.fn(async () => ({ dropped: 2, unchecked: 0 })),
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
    isModuleOn: async () => true,
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined }));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => ({ id, name: 'Kell' }),
}));
vi.mock('../lib/db/opRosterDrop', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opRosterDrop')>()),
    dropRosterWhoNoLongerSee: h.drop,
}));

const { updateOperationDetails, leaveOperation } = await import('../lib/db/ops');

const ORG = 'org-a';
const OP = '11111111-1111-4111-8111-111111111111';
const ADMIN = 1;

let store: RowStore;
beforeEach(() => {
    store = makeRowStore({
        operations: [{ id: OP, organization_id: ORG, name: 'RUSTED CROWN', status: 'Scheduled', is_joint: false, clearance_level: 0 }],
        operation_limiting_markers: [],
        security_limiting_markers: [{ id: 7, organization_id: ORG }],
        operation_log_entries: [],
        operation_participants: [],
    });
    h.client = opsClient(store);
    h.drop.mockClear();
});

describe('the operation\'s writer runs the roster drop on a raise', () => {
    it('a clearance save drops through leaveOperation as the officer, and says how many', async () => {
        const answer = await updateOperationDetails(OP, { clearanceLevel: 3 }, ADMIN, ORG);
        expect(h.drop).toHaveBeenCalledTimes(1);
        expect(h.drop).toHaveBeenCalledWith(ORG, OP, ADMIN, leaveOperation);
        expect(answer).toEqual({ rosterDropped: 2, rosterUnchecked: 0, rosterAnswersCleared: 0, rosterDeputiesRevoked: 0, rosterAsksWithdrawn: 0, rosterDropWords: '2 members no longer cleared were taken off the roster.' });
    });

    it('a marker save does too; a save that touches neither runs no drop and answers nothing new', async () => {
        await updateOperationDetails(OP, { markerIds: [7] }, ADMIN, ORG);
        expect(h.drop).toHaveBeenCalledTimes(1);
        h.drop.mockClear();
        const renamed = await updateOperationDetails(OP, { name: 'IRON CROWN' }, ADMIN, ORG);
        expect(h.drop).not.toHaveBeenCalled();
        expect(renamed).toBeUndefined();
    });
});
