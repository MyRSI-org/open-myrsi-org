// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CLIENT_ROLE, ID, KIT, ORG, OTHER_ORG, dataOf, driver, issuances, resetWorld, world } from './fixtures/qmUnitAskWorld';
import { historyLine, outcomeWord } from '../components/views/quartermaster/qmModel';
import type { QmIssuance } from '../types';

// =============================================================================
// A member takes back their own kit ask (qm:withdraw_issuance, qm:request)
// =============================================================================
// Through the REAL dispatcher (tests/fixtures/qmUnitAskWorld.ts) to the row store: one conditional UPDATE in the decline's shape closes the
// member's own requested ask as declined, "Withdrawn.", closed by them; anything else moves nothing and answers applied: false; the
// managers' owed row resolves once, only when a row moved; nobody is told. The record and the hub read it as Withdrawn, never Declined.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/qmUnitAskWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/qmUnitAskWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/qmUnitAskWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/qmUnitAskWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/qmUnitAskWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/qmUnitAskWorld')).dbMock(await io<object>()));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter, fullPermissionMap } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { as } = driver(services as never, query as never);

let nextId = 9000;
/** A kit ask as qm:request_issuance writes it: requested, for `to`, asked by `by`. */
const ask = (over: Record<string, unknown> = {}) => {
    const row = {
        id: ++nextId, organization_id: ORG, inventory_id: KIT.medkit, issued_to_user_id: ID.m1, requested_by_user_id: ID.m1, quantity: 1, status: 'requested',
        decline_reason: null, declined_at: null, closed_by_user_id: null, requested_at: '2026-11-30T10:00:00.000Z', updated_at: '2026-11-30T10:00:00.000Z', ...over,
    };
    world.fake.tables.quartermaster_issuances.push(row);
    return row;
};
const rowOf = (id: number) => issuances().find((r) => r.id === id)!;
const withdraw = (who: number, issuanceId: unknown) => as(who, 'qm:withdraw_issuance', { issuanceId });
const resolvesOf = (id: number) => world.resolves.filter((r) => r.source === 'qm' && r.sourceId === String(id));

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
});

describe('qm:withdraw_issuance', () => {
    it('is qm:request in the map, beside its siblings', () => {
        expect(fullPermissionMap['qm:withdraw_issuance']).toBe('qm:request');
    });

    it('closes the member\'s own requested ask as declined, "Withdrawn.", closed by them; the owed row resolves once; one id-only signal; nobody told', async () => {
        const a = ask();
        const res = await withdraw(ID.m1, a.id);
        expect(res.statusCode).toBe(200);
        expect(dataOf(res)).toEqual({ applied: true });
        expect(rowOf(a.id)).toMatchObject({ status: 'declined', decline_reason: 'Withdrawn.', closed_by_user_id: ID.m1 });
        expect(rowOf(a.id).declined_at).toEqual(expect.any(String));
        expect(resolvesOf(a.id)).toEqual([expect.objectContaining({ organizationId: ORG, source: 'qm', sourceId: String(a.id), scope: 'group', resolvedBy: { by: 'user', userId: ID.m1 } })]);
        expect(world.broadcasts).toEqual([{ org: ORG, event: 'qm:issuance_update', payload: { issuanceId: a.id } }]);
        expect(world.notifies).toEqual([]);
    });

    it('a repeat, or a press after a quartermaster issued it, moves nothing and resolves nothing: applied false', async () => {
        const a = ask();
        await withdraw(ID.m1, a.id);
        const again = await withdraw(ID.m1, a.id);
        expect(dataOf(again)).toEqual({ applied: false });
        expect(resolvesOf(a.id)).toHaveLength(1);

        // A quartermaster issued it first (qm_fulfil_issuance's own write: requested to active).
        const b = ask({ status: 'active', issued_by_user_id: ID.qm });
        const late = await withdraw(ID.m1, b.id);
        expect(dataOf(late)).toEqual({ applied: false });
        expect(rowOf(b.id).status).toBe('active');
        expect(resolvesOf(b.id)).toEqual([]);
    });

    it('another member\'s ask, another org\'s and none answer alike, applied false, with nothing written', async () => {
        const theirs = ask({ issued_to_user_id: ID.m2, requested_by_user_id: ID.m2 });
        // Another org's ask that names this very member (issued_to_user_id's FK is users(id) alone, so nothing else stops such a row):
        // only the org filter refuses it.
        const foreign = ask({ organization_id: OTHER_ORG, issued_to_user_id: ID.m1, requested_by_user_id: ID.m1, inventory_id: KIT.theirs });
        for (const id of [theirs.id, foreign.id, 987654]) {
            const res = await withdraw(ID.m1, id);
            expect(res.statusCode).toBe(200);
            expect(dataOf(res)).toEqual({ applied: false });
        }
        expect(rowOf(theirs.id)).toMatchObject({ status: 'requested', decline_reason: null, closed_by_user_id: null });
        expect(rowOf(foreign.id)).toMatchObject({ status: 'requested', decline_reason: null, declined_at: null, closed_by_user_id: null });
        expect(world.resolves).toEqual([]);
        expect(world.broadcasts).toEqual([]);
    });

    it('whoever asked for the member may take it back too; the member it is for may as well', async () => {
        const forM2 = ask({ issued_to_user_id: ID.m2, requested_by_user_id: ID.qm });
        expect(dataOf(await withdraw(ID.qm, forM2.id))).toEqual({ applied: true });
        expect(rowOf(forM2.id)).toMatchObject({ status: 'declined', closed_by_user_id: ID.qm });
        const forM1 = ask({ issued_to_user_id: ID.m1, requested_by_user_id: ID.qm });
        expect(dataOf(await withdraw(ID.m1, forM1.id))).toEqual({ applied: true });
    });

    it('refused before any write without qm:request, and to a Client by the role id whatever it holds', async () => {
        const a = ask({ issued_to_user_id: ID.viewOnly, requested_by_user_id: ID.viewOnly });
        expect((await withdraw(ID.viewOnly, a.id)).statusCode).toBe(403);
        const c = ask({ issued_to_user_id: ID.client, requested_by_user_id: ID.client });
        expect(world.users[ID.client].roleId).toBe(CLIENT_ROLE);
        expect((await withdraw(ID.client, c.id)).statusCode).toBe(403);
        expect([rowOf(a.id).status, rowOf(c.id).status]).toEqual(['requested', 'requested']);
    });

    it('a payload that names no kit request is refused in words, nothing written', async () => {
        const a = ask();
        for (const bad of [undefined, 'x', -1, 1.5]) {
            const res = await withdraw(ID.m1, bad);
            expect(res.statusCode).toBeGreaterThanOrEqual(400);
        }
        expect(rowOf(a.id).status).toBe('requested');
    });
});

describe('the record and the hub read it as Withdrawn', () => {
    const declined = (x: Partial<QmIssuance>): QmIssuance => ({
        id: 1, organizationId: ORG, inventoryId: KIT.medkit, inventory: { id: KIT.medkit, customName: null, catalog: { name: 'Medkit', category: 'medical' } }, issuedToUserId: ID.m1,
        quantity: 1, status: 'declined', requestedAt: null, issuedAt: null, dueBackAt: null, returnedAt: null, returnedQuantity: null, outcome: null, requestedByUserId: ID.m1,
        issuedByUserId: null, closedByUserId: ID.m1, notes: null, operationId: null, declineReason: 'Withdrawn.', declinedAt: '2026-11-30T11:00:00.000Z', wipedEraId: null,
        lastChasedAt: null, chaseCount: 0, isOverdue: false, createdAt: '', updatedAt: '', ...x,
    } as QmIssuance);
    it('closed by the member with the fixed words: Withdrawn, no quoted reason; a quartermaster\'s decline stays Declined with its words', () => {
        expect(historyLine(declined({}))).toMatchObject({ what: 'Asked for 1× Medkit', word: 'Withdrawn', note: null });
        expect(outcomeWord(declined({ closedByUserId: ID.qm }))).toBe('Declined');
        expect(historyLine(declined({ closedByUserId: ID.qm, declineReason: 'Heavy team only.' }))).toMatchObject({ word: 'Declined', note: 'Heavy team only.' });
        // A member's own decline words that are not the fixed ones stay a decline (a quartermaster declining their own ask).
        expect(outcomeWord(declined({ declineReason: 'Not needed after all.' }))).toBe('Declined');
        // Whoever asked for them, taking it back.
        expect(outcomeWord(declined({ requestedByUserId: ID.qm, closedByUserId: ID.qm }))).toBe('Withdrawn');
    });
});
