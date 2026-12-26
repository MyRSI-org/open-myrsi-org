import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A Client never holds a guest seat
// =============================================================================
// Checked by the GUEST org's system Client ROLE ID, whatever that role holds, and failing closed: an ally whose Client
// role cannot be placed refuses every one of its members. On every door: the write guard (an ally's Client acts on
// nothing of the host's operation: claim, ask, join, ready up), the seating check (no officer seats or adds an ally's
// Client: assign_slot, add_participant, an ask's approval) and the reads (the list, the by-id read and the detail send
// an ally's Client nothing). GUEST_IS_CLIENT is 403 in words. The host's own members are held by the host's own rules.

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
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async () => true,
}));

const { world, resetOpGuestWorld, HOST, ALLY, OP, U, VIEWER } = await import('./fixtures/opGuestWorld');
const { getOperations, getOperationById, getFullOperationDetails } = await import('../lib/db/ops');
const { loadOpForWrite } = await import('../lib/db/opPhase');
const { assertSeatableMember } = await import('../lib/db/opSeats');
const { RenderableDenial } = await import('../lib/errors');
const { ALLIANCE_WORDS } = await import('../lib/alliances');
import type { User } from '../types';

const refusalOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);
const expectGuestIsClient = (e: unknown): void => {
    expect(e).toBeInstanceOf(RenderableDenial);
    expect(e).toMatchObject({ clientCode: 'GUEST_IS_CLIENT', httpStatus: 403, message: ALLIANCE_WORDS.GUEST_IS_CLIENT.words });
};
const noAllyRoles = (): void => { world.rows.roles = world.rows.roles.filter((r) => r.organization_id !== ALLY); };
const sees = async () => true;

beforeEach(() => resetOpGuestWorld());

describe("the write guard: an ally's Client acts on nothing of the host's operation", () => {
    for (const action of ['operation:claim_seat', 'operation:request_seat', 'operation:set_intent', 'operation:toggle_ready', 'operation:timeline_add']) {
        it(`${action} is refused GUEST_IS_CLIENT, by the ally's Client ROLE ID`, async () => {
            expectGuestIsClient(await refusalOf(loadOpForWrite({ operationId: OP, callerOrg: ALLY, viewer: VIEWER.allyClient, action })));
        });
    }

    it("whatever the Client role holds: operations:manage on it changes nothing", async () => {
        const officerClient = { ...VIEWER.allyClient, permissions: ['operations:view', 'operations:manage'] };
        expectGuestIsClient(await refusalOf(loadOpForWrite({ operationId: OP, callerOrg: ALLY, viewer: officerClient, action: 'operation:assign_slot' })));
    });

    it("an ally whose Client role cannot be placed refuses every one of its members (fail closed)", async () => {
        noAllyRoles();
        expectGuestIsClient(await refusalOf(loadOpForWrite({ operationId: OP, callerOrg: ALLY, viewer: VIEWER.allyMember, action: 'operation:claim_seat' })));
    });

    it("the ally's member passes; the host's own members are not held to it", async () => {
        await expect(loadOpForWrite({ operationId: OP, callerOrg: ALLY, viewer: VIEWER.allyMember, action: 'operation:claim_seat' })).resolves.toMatchObject({ hostOrgId: HOST });
        noAllyRoles();
        await expect(loadOpForWrite({ operationId: OP, callerOrg: HOST, viewer: VIEWER.hostStaff, action: 'operation:claim_seat' })).resolves.toMatchObject({ hostOrgId: HOST });
    });
});

describe("no officer seats or adds an ally's Client (assign_slot, add_participant, an ask's approval)", () => {
    it("the ally's Client is refused GUEST_IS_CLIENT; its member is seatable", async () => {
        expectGuestIsClient(await refusalOf(assertSeatableMember(OP, HOST, U.cleo, sees)));
        expectGuestIsClient(await refusalOf(assertSeatableMember(OP, HOST, U.cleo, sees, 'roster')));
        await expect(assertSeatableMember(OP, HOST, U.alice, sees)).resolves.toEqual({ userId: U.alice, organizationId: ALLY });
    });

    it('an ally whose Client role cannot be placed: none of its members is seated', async () => {
        noAllyRoles();
        expectGuestIsClient(await refusalOf(assertSeatableMember(OP, HOST, U.alice, sees)));
        // The host's own member is the host's rules' to decide.
        await expect(assertSeatableMember(OP, HOST, U.hugo, sees)).resolves.toEqual({ userId: U.hugo, organizationId: HOST });
    });
});

describe("the reads send an ally's Client nothing", () => {
    const client = VIEWER.allyClient as unknown as User;

    it('not the list, the by-id read or the detail', async () => {
        world.rows.operation_participants.push({ operation_id: OP, user_id: U.cleo });
        expect((await getOperations(client)).map((o) => o.id)).not.toContain(OP);
        expect(await getOperationById(OP, client)).toBeNull();
        expect(await getFullOperationDetails(OP, HOST, client)).toBeNull();
    });

    it("an ally whose Client role cannot be placed reads nothing of it; the host's own reads are unchanged", async () => {
        noAllyRoles();
        const member = VIEWER.allyMember as unknown as User;
        expect(await getOperationById(OP, member)).toBeNull();
        expect(await getFullOperationDetails(OP, HOST, member)).toBeNull();
        expect((await getOperationById(OP, VIEWER.hostStaff as unknown as User))?.id).toBe(OP);
    });
});
