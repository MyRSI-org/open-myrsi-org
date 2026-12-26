// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// The floor in bulk (lib/db/commsHear.ts hearableNets) is the floor for one room (lib/radio.ts
// authorizeRoomForUser; authorizeChannelFor and the operation gate), for every member and every net the
// board can list; standing channels, unit nets (radio on, not linked), request nets and operation nets,
// both live. A row the bulk lists is a room the minter would grant that member, and a room the minter would
// grant is a row — so the board never offers a net its own Listen button would be refused, nor hides one
// the member could join. Run over the constraint-true fake with the real code on both sides.
//
// The listing domain leaves out what the board never lists by design: a unit LINKED to a standing channel
// (its net is that channel, as the dock always read it), the legacy `unit-…` channel id, a room no minter
// makes. The dock lists only the member's OWN requests (a manager's too); that half is pinned in
// tests/commsVoiceSubsets.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb, platformBannedIds: new Set<string>() }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
// The platform's Discord ban list (tests/setup.ts answers "nobody"); here it bans the one account the suite names.
vi.mock('../lib/db/platformBanList.js', () => ({
    platformBanned: async (discordId: string | null | undefined) => !!discordId && h.platformBannedIds.has(discordId),
    forgetPlatformBans: () => undefined,
}));

const { hearableNets } = await import('../lib/db/commsHear');
const { authorizeRoomForUser } = await import('../lib/radio');
const { getUserById } = await import('../lib/db/users');
const { cache } = await import('../lib/cache');
const { hearsDiscordNet } = await import('../lib/commsBot/moves');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, OP_SECRET, OP_DONE, M, seedWorld } = W;
const { member } = await import('./fixtures/commsVoiceDb');

/** Staff in unit 10 like M.banned, whose Discord account the platform bans (no org ban row). */
const PLATFORM_BANNED = 16;

const DOMAIN = [
    'radio-dispatch', 'radio-ops',
    'radio-unit-10', 'radio-unit-20', 'radio-unit-30',
    'radio-req-SR-OPEN01', 'radio-req-SR-OPEN02', 'radio-req-SR-SHUT01',
    `op-radio-${OP_LIVE}`, `op-radio-${OP_SECRET}`, `op-radio-${OP_DONE}`,
];
// The removed member and the banned one are in the matrix: each hears nothing, from either side. So is the member
// the platform bans.
const VIEWERS = [M.dispatcher, M.onDuty, M.client, M.offDuty, M.unit20, M.lead, M.commsOnly, M.driftedClient, M.adminAccess, M.noUnit, M.cleared, M.removed, M.banned, PLATFORM_BANNED];

async function single(viewer: number, room: string): Promise<boolean> {
    try {
        await authorizeRoomForUser(ORG, viewer, room);
        return true;
    } catch {
        return false;
    }
}

async function compare(label: string): Promise<{ granted: number; refused: number }> {
    let granted = 0;
    let refused = 0;
    for (const viewer of VIEWERS) {
        const user = await getUserById(viewer, ORG);
        const bulk = new Set((await hearableNets(ORG, user!, { for: 'board', liveRooms: new Set(DOMAIN) })).nets.map(n => n.room));
        for (const room of DOMAIN) {
            const one = await single(viewer, room);
            expect(bulk.has(room), `${label}: member ${viewer} on ${room} — bulk ${bulk.has(room)}, single ${one}`).toBe(one);
            if (one) granted++; else refused++;
        }
    }
    return { granted, refused };
}

beforeEach(() => {
    seedWorld(h.db);
    const row = member(h.db, { id: PLATFORM_BANNED, org: ORG, roleId: W.R.member, perms: W.STAFF, unitId: 10, name: 'Oro' });
    h.db.tables.users.push(row);
    h.platformBannedIds.clear();
    h.platformBannedIds.add(String(row.discord_id));
    cache.clear();
});

describe('bulk floor == single floor', () => {
    it('for every member and every listable net in the world', async () => {
        const { granted, refused } = await compare('as seeded');
        // Vacuity: the matrix both grants and refuses, plenty of each.
        expect(granted).toBeGreaterThan(20);
        expect(refused).toBeGreaterThan(20);
    });

    it('with a restricted unit, a cleared operation behind a marker, and Operations switched off', async () => {
        h.db.tables.units.find(u => u.id === 10)!.is_restricted = true;
        h.db.tables.operation_limiting_markers = [{ operation_id: OP_LIVE, marker_id: 7 }];
        h.db.clearance.set(`${ORG}:${M.cleared}`, { level: 5, markers: [7] });
        await compare('restricted + marker');
        h.db.tables.organizations = [W.org(ORG, { features: { operations: { enabled: false } } }), W.org(W.OTHER)];
        cache.clear();
        await compare('operations off');
    });

    it('a Client still on a responder list: both sides refuse that request, both give their own', async () => {
        h.db.tables.request_responders.push({ request_id: 'SR-OPEN02', user_id: M.client, created_at: W.isoIn(-1000) });
        await compare('a Client responder');
        const user = await getUserById(M.client, ORG);
        const board = (await hearableNets(ORG, user!, { for: 'board', liveRooms: new Set(DOMAIN) })).nets.map(n => n.room);
        expect(board).toContain('radio-req-SR-OPEN01');
        expect(board).not.toContain('radio-req-SR-OPEN02');
        const dock = (await hearableNets(ORG, user!, { for: 'dock' })).nets.map(n => n.room);
        expect(dock).toContain('radio-req-SR-OPEN01');
        expect(dock).not.toContain('radio-req-SR-OPEN02');
        expect(await single(M.client, 'radio-req-SR-OPEN02')).toBe(false);
    });

    it('a member banned or removed after this list opened: nothing, from either side, and a dock too', async () => {
        for (const viewer of [M.removed, M.banned, PLATFORM_BANNED]) {
            const user = await getUserById(viewer, ORG);
            expect((await hearableNets(ORG, user!, { for: 'board', liveRooms: new Set(DOMAIN) })).nets, `board ${viewer}`).toEqual([]);
            expect((await hearableNets(ORG, user!, { for: 'dock' })).nets, `dock ${viewer}`).toEqual([]);
            for (const room of DOMAIN) expect(await single(viewer, room), `${viewer} on ${room}`).toBe(false);
        }
    });

    it('a suspended org: nothing, from either side', async () => {
        h.db.tables.organizations.find(o => o.id === ORG)!.suspended_at = W.isoIn(-1000);
        cache.clear();
        const { granted } = await compare('suspended');
        expect(granted).toBe(0);
    });

    it('a platform ban alone holds every net from the bulk floor, as from the single one', async () => {
        const user = await getUserById(PLATFORM_BANNED, ORG);
        h.platformBannedIds.clear();
        const before = (await hearableNets(ORG, user!, { for: 'dock' })).nets;
        const unitNet = before.find(n => n.room === 'radio-unit-10');
        const unitKey = unitNet?.key;
        expect(unitKey).toBeTruthy();
        // The Discord arm of the cut, moves and hails ask this (lib/commsBot/moves.ts): it rides the bulk floor.
        expect(await hearsDiscordNet(ORG, PLATFORM_BANNED, unitKey!)).toBe(true);
        h.platformBannedIds.add(String(user!.discordId));
        expect((await hearableNets(ORG, user!, { for: 'dock' })).nets).toEqual([]);
        expect(await hearsDiscordNet(ORG, PLATFORM_BANNED, unitKey!)).toBe(false);
        expect(await single(PLATFORM_BANNED, 'radio-unit-10')).toBe(false);
    });

    it('a failed read of the standing is an error, never an empty list', async () => {
        const user = await getUserById(M.onDuty, ORG);
        h.db.failNext.push({ table: 'organization_bans', verb: 'select' });
        await expect(hearableNets(ORG, user!, { for: 'dock' })).rejects.toThrow(/couldn't read the nets/);
    });

    it('the linked unit is the one net the single floor grants and the board leaves out, by design', async () => {
        const user = await getUserById(M.dispatcher, ORG);
        const bulk = (await hearableNets(ORG, user!, { for: 'board', liveRooms: new Set(['radio-unit-40']) })).nets.map(n => n.room);
        expect(bulk).not.toContain('radio-unit-40');
        expect(await single(M.dispatcher, 'radio-unit-40')).toBe(true);
    });
});
