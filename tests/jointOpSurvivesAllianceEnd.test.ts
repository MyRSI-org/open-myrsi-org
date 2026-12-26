import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A joint operation survives the alliance's end
// =============================================================================
// Invites need joint operations in force both ways (jointOpTermGate); a JOINED operation is never re-checked before its
// close: an end (a dissolve, a reclassify off Alliance, the term dropped) leaves the ally reading it, acting on it and its
// members seated, and the host reading them as guests. Once the operation has closed, an org that is not its host reads it,
// and adds its debrief lines, only while the debrief is open (the lock, 14 days by default) AND the two orgs are still an
// Active Alliance (lib/db/opGuests.ts allyKeepsClosedOp: every read path through projectOperationsForReader, every act
// through the write guard). The host's own reads never change. A failed read of the alliance fails the read.

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, liveAlliance, HOST, OP, U, VIEWER } = await import('./fixtures/opGuestWorld');
const { getOperations, getOperationById, getFullOperationDetails } = await import('../lib/db/ops');
const { guestKeyOf } = await import('../lib/db/opGuests');
const { loadOpForWrite } = await import('../lib/db/opPhase');
const { SecurityDenial } = await import('../lib/errors');
import type { HydratedOperation, User } from '../types';

const ally = VIEWER.allyMember as unknown as User;
const host = VIEWER.hostStaff as unknown as User;
const DAY = 24 * 60 * 60 * 1000;

/** The alliance ends (a dissolve: the pair no longer Active, every live term ended). */
function endAlliance(): void {
    world.rows.org_alliances[0].status = 'Dissolved';
    for (const t of world.rows.alliance_terms) t.state = 'ended';
}
/** The operation closes; its debrief locks `locksInMs` from now. */
function close(locksInMs: number): void {
    const op = world.rows.operations[0];
    op.status = 'Concluded';
    op.active_end_time = new Date(Date.now() - 60_000).toISOString();
    op.debrief_locks_at = new Date(Date.now() + locksInMs).toISOString();
    op.aar_summary = '';
}

async function allyReads(): Promise<{ list: boolean; byId: HydratedOperation | null; detail: HydratedOperation | null }> {
    return {
        list: (await getOperations(ally)).some((o) => o.id === OP),
        byId: await getOperationById(OP, ally) as HydratedOperation | null,
        detail: await getFullOperationDetails(OP, HOST, ally) as HydratedOperation | null,
    };
}
const allyActs = (action: string) => loadOpForWrite({ operationId: OP, callerOrg: VIEWER.allyMember.organizationId, viewer: VIEWER.allyMember, action });
const refusalOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);
const expectNotFound = (e: unknown): void => {
    expect(e).toBeInstanceOf(SecurityDenial);
    expect(e).toMatchObject({ message: 'Operation not found or access denied.', auditEvent: 'authz.not_found.denied' });
};

beforeEach(() => {
    resetOpGuestWorld();
    liveAlliance();
});

describe('an end leaves a joined operation running to its close', () => {
    it('the ally still reads its mirror and acts on it, its link stays, and the host still reads its members as guests', async () => {
        endAlliance();
        const r = await allyReads();
        expect(r.list).toBe(true);
        expect(r.byId).toMatchObject({ id: OP, mirror: true });
        expect(r.detail).toMatchObject({ id: OP, mirror: true });
        await expect(allyActs('operation:claim_seat')).resolves.toMatchObject({ hostOrgId: HOST });
        await expect(allyActs('operation:set_intent')).resolves.toMatchObject({ hostOrgId: HOST });
        expect(world.rows.operation_allied_orgs).toEqual([expect.objectContaining({ organization_id: VIEWER.allyMember.organizationId, accepted: true })]);
        const seen = await getOperationById(OP, host) as HydratedOperation;
        expect(seen.participants.map((p) => p.userId)).toContain(guestKeyOf(OP, U.alice));
        expect(JSON.stringify(seen)).not.toContain('Alice Ally');
    });
});

describe('after the close, while the alliance lives', () => {
    it('the ally reads it and adds its debrief lines while the debrief is open', async () => {
        close(3 * DAY);
        const r = await allyReads();
        expect(r.list).toBe(true);
        expect(r.byId).toMatchObject({ id: OP, mirror: true });
        expect(r.detail).toMatchObject({ id: OP, mirror: true });
        await expect(allyActs('operation:add_aar_entry')).resolves.toMatchObject({ hostOrgId: HOST });
    });

    it('once the debrief has locked the ally reads nothing of it and acts on nothing; the host reads it as before', async () => {
        close(-60_000);
        expect(await allyReads()).toEqual({ list: false, byId: null, detail: null });
        expectNotFound(await refusalOf(allyActs('operation:add_aar_entry')));
        expectNotFound(await refusalOf(allyActs('operation:get_details')));
        expect((await getOperationById(OP, host))?.id).toBe(OP);
        expect((await getOperations(host)).some((o) => o.id === OP)).toBe(true);
    });
});

describe('after the close, the alliance gone', () => {
    for (const [what, end] of [
        ['dissolved', endAlliance],
        ['reclassified to Neutral', () => { world.rows.org_alliances[0].type = 'Neutral'; }],
    ] as const) {
        it(`${what}: the ally reads nothing of it and acts on nothing, its debrief open all the same; the host reads it as before`, async () => {
            end();
            close(3 * DAY);
            expect(await allyReads()).toEqual({ list: false, byId: null, detail: null });
            expectNotFound(await refusalOf(allyActs('operation:add_aar_entry')));
            expectNotFound(await refusalOf(allyActs('operation:get_details')));
            const seen = await getFullOperationDetails(OP, HOST, host) as HydratedOperation;
            expect(seen?.id).toBe(OP);
            expect(seen.participants.map((p) => p.userId)).toContain(guestKeyOf(OP, U.alice));
        });
    }

    it('an alliance that cannot be read fails the read, never a guess', async () => {
        close(3 * DAY);
        world.failTables.add('org_alliances');
        await expect(getOperationById(OP, ally)).rejects.toThrow();
        await expect(allyActs('operation:add_aar_entry')).rejects.toThrow();
        // The host's own read never asks.
        expect((await getOperationById(OP, host))?.id).toBe(OP);
    });
});
