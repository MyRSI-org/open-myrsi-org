// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// The radio minter reads the member AS the gate does
// =============================================================================
// The dock lists the nets the member may hear from the RESOLVED caller (voice_nets: their live office grants included),
// and radio:lease refuses the whole set when one room is refused. So the minter (lib/radio.ts loadRadioCaller, the op
// net's caller, a move's actor and target, an all-stations sender) resolves the member the same way
// (lib/db/officeGrants.ts resolveActingUser), or a net the dock offered is refused and the whole lease with it. The
// resolver is stubbed here to give one member comms:manage through an office; the rest is the constraint-true world.

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    /** member id → what an office gives them (the stubbed resolver's answer). */
    office: {} as Record<number, string[]>,
    resolved: [] as number[],
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/db/officeGrants.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/officeGrants')>()),
    resolveActingUser: async <T>(u: T): Promise<T> => {
        const user = u as unknown as { id: number; permissions: string[] } | null;
        if (!user) return u;
        h.resolved.push(user.id);
        const extra = h.office[user.id] ?? [];
        return { ...user, permissions: [...user.permissions, ...extra], officePermissions: extra } as unknown as T;
    },
}));

const { hearableNets } = await import('../lib/db/commsHear');
const { authorizeRoomForUser } = await import('../lib/radio');
const { getUserById } = await import('../lib/db/users');
const { resolveActingUser } = await import('../lib/db/officeGrants');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, seedWorld } = W;

async function minterGrants(viewer: number, room: string): Promise<boolean> {
    try {
        await authorizeRoomForUser(ORG, viewer, room);
        return true;
    } catch {
        return false;
    }
}

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    h.office = {};
    h.resolved = [];
});

describe('the minter resolves office grants', () => {
    it('a unit net another unit owns: refused on the role alone, granted once an office gives comms:manage', async () => {
        // The lead of unit 10 (request:dispatch, no comms:manage) and unit 20's net.
        expect(await minterGrants(M.lead, 'radio-unit-20')).toBe(false);
        h.office[M.lead] = ['comms:manage'];
        expect(await minterGrants(M.lead, 'radio-unit-20')).toBe(true);
        expect(h.resolved).toContain(M.lead);
    });

    it('the dock (resolved caller) and the minter agree: every net the dock lists, the minter grants', async () => {
        h.office[M.lead] = ['comms:manage'];
        const user = await resolveActingUser(await getUserById(M.lead, ORG));
        // The voice nets (a written carrier's net has no room to mint).
        const listed = (await hearableNets(ORG, user!, { for: 'dock' })).nets.map((n) => n.room).filter((r): r is string => typeof r === 'string');
        expect(listed).toContain('radio-unit-20');
        const refused: string[] = [];
        for (const room of listed) if (!(await minterGrants(M.lead, room))) refused.push(room);
        expect(refused).toEqual([]);
    });
});
