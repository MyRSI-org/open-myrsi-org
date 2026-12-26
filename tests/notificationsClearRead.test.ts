import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// "Users need a way to clear/remove/delete read notifications in bulk". The bell's Clear read is ONE act,
// notifications:clear_read. Through the REAL dispatcher (api/services.ts), the REAL handler and the REAL
// lib/db/notifications.ts against a row store.
//   - it hides exactly the caller's READ notices (kind fyi) in the caller's org: another member's, another org's, an
//     unread notice, owed work and a done row are untouched, whatever member or org ids the payload names;
//   - hidden, never deleted. A cleared notice is stamped resolved system:cleared and leaves the inbox read, and the
//     'already told' checks that read these rows (a deputy's operation notice here) still see it, so nobody is told
//     twice.
//   - it answers how many went, and tells the caller's other tabs once, id-only (`{ targetUserIds: [caller] }`);
//     nothing gone tells nobody;
//   - any member, a Client too, clears their own (user:manage:self, as its siblings); a payload that is no object is
//     refused 400 before any gate, nothing deleted; a missing org fails closed before any query.
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/academyWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/academyWorld')).commonOverrides(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db', async () => (await import('./fixtures/academyReadsHarness')).dbMock());
vi.mock('../lib/context', async () => (await import('./fixtures/academyReadsHarness')).contextMock());
vi.mock('../lib/auth', async (importOriginal) => (await import('./fixtures/academyReadsHarness')).authMock(await importOriginal<object>()));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));

const services = (await import('../api/services')).default as unknown as (req: unknown, res: unknown) => Promise<unknown>;
const { fullPermissionMap } = await import('../api/services');
const { clearReadNotifications, getUserNotifications } = await import('../lib/db/notifications');
const { membersHoldingOperationNotice } = await import('../lib/db/ops');
const { world, U, ORG, resetAcademyWorld } = await import('./fixtures/academyWorld');
const { harness, OTHER_ORG } = await import('./fixtures/academyReadsHarness');

const ME = U.student;
const OTHER = U.student2;
const READ = '2026-11-29T10:00:00.000Z';
const member = (id: number, permissions: string[] = []) => ({ id, permissions });

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> } = { statusCode: 0, body: {} } as never;
    const headers: Record<string, unknown> = {};
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { headers[k] = v; return res; };
    res.getHeader = (k: string) => headers[k];
    return res;
}
async function act(as: { id: number; permissions: string[] }, payload: unknown) {
    harness.user = as;
    const res = mockRes();
    await services({ method: 'POST', body: { action: 'notifications:clear_read', payload }, headers: { cookie: 'myrsi_session=tok' } }, res);
    return res;
}

type Row = Record<string, unknown>;
const notice = (id: string, more: Row): Row => ({
    id, organization_id: ORG, user_id: ME, kind: 'fyi', read_at: READ, resolved_at: null, ...more,
});
const rows = () => (world.store.tables.notifications ?? []) as Row[];
const ids = () => rows().map((r) => r.id).sort();
/** The rows still shown: every row but a cleared notice (the store keeps a cleared one, stamped). */
const shown = () => rows().filter((r) => !(r.kind === 'fyi' && r.resolved_at != null)).map((r) => r.id).sort();
const cleared = () => rows().filter((r) => r.resolved_by === 'system:cleared').map((r) => r.id).sort();
const signals = () => world.broadcasts.filter((b) => b.event === 'notification_update');
const FORGED = { userId: OTHER, targetUserId: OTHER, memberId: OTHER, user_id: OTHER, organizationId: OTHER_ORG, organization_id: OTHER_ORG };

beforeEach(() => {
    resetAcademyWorld();
    harness.user = null;
    world.store.tables.notifications = [
        notice('mine-read', {}),
        notice('mine-read-2', { read_at: '2026-11-01T00:00:00.000Z' }),
        notice('mine-unread', { read_at: null }),
        notice('mine-owed', { kind: 'action' }),
        notice('mine-done', { kind: 'action', resolved_at: READ }),
        notice('other-read', { user_id: OTHER }),
        notice('foreign-org-read', { organization_id: OTHER_ORG }),
        notice('client-read', { user_id: U.client }),
    ];
});

describe('notifications:clear_read: the caller\'s own read notices, in the caller\'s org', () => {
    it('hides exactly those, whatever ids the payload names, answers the count and tells the caller once, id-only', async () => {
        const res = await act(member(ME), FORGED);
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ success: true, cleared: 2 });
        expect(cleared()).toEqual(['mine-read', 'mine-read-2']);
        expect(shown()).toEqual(['client-read', 'foreign-org-read', 'mine-done', 'mine-owed', 'mine-unread', 'other-read']);
        expect(signals()).toEqual([{ event: 'notification_update', payload: { targetUserIds: [ME] } }]);
    });

    it('A cleared notice stays as the told record and leaves the inbox; a second Clear read hides nothing more', async () => {
        world.store.tables.notifications = [
            notice('deputy-told', { source: 'operation', source_id: 'op-1', type: 'operation_deputy_added', created_at: READ }),
            notice('kept-unread', { read_at: null, created_at: READ }),
        ];
        expect([...await membersHoldingOperationNotice(ORG, 'op-1', 'operation_deputy_added', [ME])]).toEqual([ME]);
        const res = await act(member(ME), {});
        expect(res.body.data).toEqual({ success: true, cleared: 1 });
        // The told check still finds the cleared row (a delete would tell the deputy again on the next publish).
        expect([...await membersHoldingOperationNotice(ORG, 'op-1', 'operation_deputy_added', [ME])]).toEqual([ME]);
        expect(ids()).toEqual(['deputy-told', 'kept-unread']);
        expect((await getUserNotifications(ORG, ME)).map((n) => n.id)).toEqual(['kept-unread']);
        world.broadcasts.length = 0;
        const again = await act(member(ME), {});
        expect(again.body.data).toEqual({ success: true, cleared: 0 });
        expect(signals()).toEqual([]);
    });

    it('owed work and a done row stay even when read: an action row is never a member\'s to clear', async () => {
        await act(member(ME), {});
        expect(rows().filter((r) => r.kind === 'action').map((r) => r.id).sort()).toEqual(['mine-done', 'mine-owed']);
        expect(rows().find((r) => r.id === 'mine-owed')?.resolved_at).toBeNull();
        expect(rows().find((r) => r.id === 'mine-done')?.resolved_by).toBeUndefined();
    });

    it('nothing read to clear: answers 0 and tells nobody', async () => {
        world.store.tables.notifications = rows().filter((r) => !(r.user_id === ME && r.organization_id === ORG && r.kind === 'fyi' && r.read_at !== null));
        const before = ids();
        const res = await act(member(ME), {});
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ success: true, cleared: 0 });
        expect(ids()).toEqual(before);
        expect(signals()).toEqual([]);
    });

    it('a Client clears their own, as with every notifications act (no permission, feature or Client gate)', async () => {
        const res = await act(member(U.client), {});
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ success: true, cleared: 1 });
        expect(cleared()).toEqual(['client-read']);
    });

    it('a payload that is no object is refused 400 before any gate, nothing deleted and nobody told', async () => {
        for (const payload of ['all', [ME], null, 7]) {
            const res = await act(member(ME), payload);
            expect(res.statusCode).toBe(400);
        }
        expect(rows()).toHaveLength(8);
        expect(cleared()).toEqual([]);
        expect(signals()).toEqual([]);
    });

    it('is mapped as its siblings: user:manage:self', () => {
        expect(fullPermissionMap['notifications:clear_read']).toBe('user:manage:self');
        expect(fullPermissionMap['notifications:clear_read']).toBe(fullPermissionMap['notifications:delete']);
    });

    it('fails closed before any query on a missing org or member', async () => {
        const calls = world.store.calls.length;
        await expect(clearReadNotifications('', ME)).rejects.toThrow('organizationId is required');
        await expect(clearReadNotifications(ORG, 0)).rejects.toThrow('userId is required');
        expect(world.store.calls.length).toBe(calls);
        expect(rows()).toHaveLength(8);
    });
});
