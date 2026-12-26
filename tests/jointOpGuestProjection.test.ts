import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The guest projection on every operation read path
// =============================================================================
// On a joint operation a member of ANOTHER org than the reader's is a guest. Never a name, avatar, rank, unit or user id.
// Walked on every reader that returns people, for the host reading the ally's members and the ally reading the host's:
// the list (getOperations), the by-id read (getOperationById: realtime hydration, the board channel, an alert's and an
// EAM's operation check), the detail (getFullOperationDetails: the roster, seats and asks, tasks, command roles, the log,
// the debrief's lines and actions, the answers, logistics, deputies), the pickers (guestIdsForReader), and a write naming
// a guest by key (withGuestTargets). The world: tests/fixtures/opGuestWorld.ts.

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

const { world, resetOpGuestWorld, HOST, ALLY, OP, U, LEAKS, idLeak, VIEWER } = await import('./fixtures/opGuestWorld');
const { getOperations, getOperationById, getFullOperationDetails } = await import('../lib/db/ops');
const { guestKeyOf, withGuestTargets, guestIdsForReader, NOT_NAMED_HERE_WORDS } = await import('../lib/db/opGuests');
import type { HydratedOperation, User } from '../types';

/** Every leak marker (name, avatar, rank, a member-id key holding their id) of these people found in `value`. */
function leaksOf(value: unknown, people: number[]): string[] {
    const json = JSON.stringify(value);
    return people.flatMap((id) => [...LEAKS[id].filter((s) => json.includes(s)), ...(idLeak(id).test(json) ? [`user id ${id}`] : [])]);
}

const host = VIEWER.hostStaff as unknown as User;
const ally = VIEWER.allyMember as unknown as User;
const KEY = { alice: () => guestKeyOf(OP, U.alice), bob: () => guestKeyOf(OP, U.bob), hana: () => guestKeyOf(OP, U.hana), hugo: () => guestKeyOf(OP, U.hugo) };

beforeEach(() => resetOpGuestWorld());

describe("the host reads an ally's members as guests, on every read path", () => {
    it('the list (getOperations): the guest label, seat answer and hull, never the name, avatar, rank or id', async () => {
        const op = (await getOperations(host)).find((o) => o.id === OP) as HydratedOperation;
        expect(op).toBeTruthy();
        expect(leaksOf(op, [U.alice, U.bob])).toEqual([]);
        const alice = op.participants.find((p) => p.userId === KEY.alice());
        expect(alice?.guest).toEqual({ handle: 'Sparrow', orgCode: 'ALLIEDWING', certifications: [{ id: 70, name: 'Field Medic' }] });
        expect(alice?.user.name).toBe('Sparrow · ALLIEDWING');
        expect(alice?.user.avatarUrl).toBe('');
        // The hull is the seat's own words: no read carries a participant's ship embed.
        expect(alice).toMatchObject({ roleRequested: 'Medic', shipUtilized: 'Cutlass Red', rsvpStatus: 'Accepted' });
        expect(Object.keys(alice ?? {})).not.toContain('ship');
        // Their own fleet record never travels; the share is the host's own payout record (jointOpPayoutsHostOnly).
        expect(Object.keys(alice ?? {})).not.toContain('userShipId');
        expect(alice?.payoutSharePercent).toBe(50);
        // The host's own people are read as before.
        expect(JSON.stringify(op)).toContain('Hana Host');
        expect(op.participants.find((p) => p.userId === U.hana)?.user.name).toBe('Hana Host');
    });

    it('the by-id read (getOperationById: realtime, the board channel, an alert and an EAM check read through it)', async () => {
        const op = await getOperationById(OP, host) as HydratedOperation;
        expect(leaksOf(op, [U.alice, U.bob])).toEqual([]);
        expect(op.participants.map((p) => p.userId).sort((a, b) => a - b)).toEqual([KEY.alice(), U.hana].sort((a, b) => a - b));
        expect(op.log.find((l) => l.id === 3)?.author).toEqual({ id: KEY.alice(), name: 'Sparrow · ALLIEDWING' });
    });

    it('the detail (getFullOperationDetails): seats and asks, tasks, command roles, the log, debrief lines and actions, answers, logistics', async () => {
        const op = await getFullOperationDetails(OP, HOST, host) as HydratedOperation;
        expect(leaksOf(op, [U.alice, U.bob])).toEqual([]);
        const holders = op.shipSlots?.[0].assignments ?? [];
        expect(holders.map((a) => a.userId).sort((a, b) => a - b)).toEqual([KEY.alice(), KEY.bob()].sort((a, b) => a - b));
        expect(holders.find((a) => a.status === 'applied')?.applicant?.name).toBe('BobRSI · ALLIEDWING');
        expect(holders.find((a) => a.status === 'assigned')).not.toHaveProperty('userShipId');
        expect(op.tasks?.[0]).toMatchObject({ assignedUserId: KEY.alice(), assignedUser: { name: 'Sparrow · ALLIEDWING' } });
        expect(op.commandNodes?.[0]).toMatchObject({ assignedUserId: KEY.alice(), assignedUser: { name: 'Sparrow · ALLIEDWING' } });
        expect(op.aarEntries?.find((e) => e.id === 90)).toMatchObject({ authorId: KEY.alice(), author: { name: 'Sparrow · ALLIEDWING' } });
        expect(op.aarEntries?.find((e) => e.id === 92)).toMatchObject({ authorId: U.hana, assigneeId: KEY.alice() });
        expect(op.intents?.people).toEqual([{ userId: KEY.bob(), intent: 'maybe', name: 'BobRSI · ALLIEDWING', avatarUrl: null }]);
        expect(op.logistics?.[0].fulfilledByUserId).toBe(KEY.alice());
        // The host's deputy is the host's own: named.
        expect(op.runDeputies).toEqual([{ userId: U.hugo, name: 'Hugo Host', avatarUrl: 'https://cdn.example/host-2.png' }]);
    });

    it('a guest key is the same person on every read of the operation, never a user id, and another on another operation', async () => {
        const list = (await getOperations(host)).find((o) => o.id === OP) as HydratedOperation;
        const detail = await getFullOperationDetails(OP, HOST, host) as HydratedOperation;
        const key = KEY.alice();
        expect(key).toBeLessThan(0);
        expect(list.participants.some((p) => p.userId === key)).toBe(true);
        expect(detail.participants.some((p) => p.userId === key)).toBe(true);
        expect(guestKeyOf('d0000000-0000-4000-8000-0000000000ff', U.alice)).not.toBe(key);
        expect(guestKeyOf(OP, U.bob)).not.toBe(key);
    });
});

describe("the ally reads the host's members as guests (and they of the host's)", () => {
    it("the detail: the host's owner, deputy and roster by label; their own member in full", async () => {
        const op = await getFullOperationDetails(OP, HOST, ally) as HydratedOperation;
        expect(leaksOf(op, [U.hana, U.hugo])).toEqual([]);
        expect(op.ownerId).toBe(KEY.hana());
        expect(op.owner.name).toBe('HanaRSI · HOSTWORKS');
        expect(op.runDeputies).toEqual([{ userId: KEY.hugo(), name: 'HugoRSI · HOSTWORKS' }]);
        expect(op.participants.find((p) => p.userId === KEY.hana())?.guest).toEqual({ handle: 'HanaRSI', orgCode: 'HOSTWORKS', certifications: null });
        const own = op.participants.find((p) => p.userId === U.alice);
        expect(own?.user.name).toBe('Alice Ally');
        expect(own?.guest).toBeUndefined();
    });

    it('the list and the by-id read', async () => {
        for (const op of [(await getOperations(ally)).find((o) => o.id === OP), await getOperationById(OP, ally)]) {
            expect(op).toBeTruthy();
            expect(leaksOf(op, [U.hana, U.hugo])).toEqual([]);
            expect((op as HydratedOperation).owner.name).toBe('HanaRSI · HOSTWORKS');
        }
    });
});

describe('certificates only where both halves of hold', () => {
    const certsOf = async () => ((await getFullOperationDetails(OP, HOST, host)) as HydratedOperation)
        .participants.find((p) => p.userId === KEY.alice())?.guest?.certifications;

    it("picked by the host, shared by the ally and held: Field Medic; never Heavy Pilot (not picked) or Turret Gunner (not shared)", async () => {
        expect(await certsOf()).toEqual([{ id: 70, name: 'Field Medic' }]);
    });

    it('the ally withdrawing it from its list takes it off the guest; a certificate the guest does not hold never shows', async () => {
        world.rows.alliance_shared_certifications = world.rows.alliance_shared_certifications.filter((r) => r.certification_id !== 70);
        expect(await certsOf()).toEqual([]);
        resetOpGuestWorld();
        world.rows.user_certifications = world.rows.user_certifications.filter((r) => r.certification_id !== 70);
        expect(await certsOf()).toEqual([]);
    });

    it('the host picking nothing shows none; picks that could not be read are unknown (null), never none', async () => {
        world.rows.operation_guest_certifications = [];
        expect(await certsOf()).toEqual([]);
        world.failTables.add('operation_guest_certifications');
        expect(await certsOf()).toBeNull();
    });
});

describe('a write names a guest by key: the member it names on THIS operation', () => {
    it("a target, a list of targets, an assignee and a task assignee resolve; the caller's own member's id passes untouched", async () => {
        const out = await withGuestTargets(OP, HOST, HOST, {
            targetUserId: KEY.alice(), targetUserIds: [KEY.bob(), U.hana], assigneeId: KEY.alice(), data: { assignedUserId: KEY.alice(), title: 'x' },
        });
        expect(out).toEqual({ targetUserId: U.alice, targetUserIds: [U.bob, U.hana], assigneeId: U.alice, data: { assignedUserId: U.alice, title: 'x' } });
    });

    it("a key of another operation names nobody here; a payload with no key and no id reads nothing", async () => {
        const stranger = guestKeyOf('d0000000-0000-4000-8000-0000000000ff', U.alice);
        expect((await withGuestTargets(OP, HOST, HOST, { targetUserId: stranger })).targetUserId).toBe(stranger);
        expect(await withGuestTargets(OP, HOST, HOST, { targetUserId: U.hana })).toEqual({ targetUserId: U.hana });
        world.reads = [];
        expect(await withGuestTargets(OP, HOST, HOST, { title: 'x' })).toEqual({ title: 'x' });
        expect(world.reads).toEqual([]);
    });

    it("another org's member by raw id (a number or a numeric string) is refused, whoever the caller; never resolved to a key", async () => {
        for (const p of [{ targetUserId: U.alice }, { targetUserIds: [U.hana, U.alice] }, { data: { assignedUserId: String(U.alice) } }, { splits: [{ userId: ` ${U.bob} ` }] }]) {
            await expect(withGuestTargets(OP, HOST, HOST, p), JSON.stringify(p)).rejects.toThrow(NOT_NAMED_HERE_WORDS);
        }
        // The ally's caller: the host's member by raw id is another org's member to them.
        await expect(withGuestTargets(OP, HOST, ALLY, { targetUserId: U.hana })).rejects.toThrow(NOT_NAMED_HERE_WORDS);
        expect(await withGuestTargets(OP, HOST, ALLY, { targetUserId: U.alice })).toEqual({ targetUserId: U.alice });
    });

    it("the pickers send an ally's member by key and the host's own by id", async () => {
        expect(await guestIdsForReader(OP, HOST, [U.hana, U.alice])).toEqual([U.hana, KEY.alice()]);
        expect(await guestIdsForReader(OP, ALLY, [U.hana, U.alice])).toEqual([KEY.hana(), U.alice]);
    });
});
