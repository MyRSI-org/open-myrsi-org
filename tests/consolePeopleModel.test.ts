// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
    BAN_LENGTHS, banInForce, banLengthWords, banRemainingWords, byStanding, clientBand, clientRequestStats, confirmWordOf,
    grantDiff, mayGrant, namesSentence, promoteConsequence, requestScopeOf, rosterGroups, setsInOrder, spareSeats, splitPeople,
    standingSentence, systemSetIds, testWords, typedMatches, unitTreeOrder, categoriesOf,
} from '../components/views/admin/console/people/peopleModel';
import { ServiceRequestStatus, type HydratedServiceRequest, type User } from '../types';

// =============================================================================
// The People area's rules, pure (components/views/admin/console/people/peopleModel.ts)
// =============================================================================
// What the roster, the client register, the permission-set editor and the ban panel compute from what the viewer holds:
// the Client by its ROLE ID, figures only as far as they are known, the escalation guard's offer, the ban words.

const u = (id: number, over: Partial<User> = {}): User => ({ id, name: `P${id}`, rsiHandle: `p${id}`, roleId: 2, ...over } as User);
const DAY = 86_400_000;

describe('seatWords — the register\'s seat line', () => {
    it('says the drawing\'s words only while the selection fits, and the truth past it', async () => {
        const { seatWords } = await import('../components/views/admin/console/people/peopleModel');
        expect(seatWords(2, 88)).toBe('Promoting uses 2 of your 88 spare seats');
        expect(seatWords(1, 1)).toBe('Promoting uses 1 of your 1 spare seat');
        expect(seatWords(3, 1)).toBe('Promoting needs 3 seats. You have 1 spare');
        expect(seatWords(2, 0)).toBe('No spare seats. Free one before promoting');
    });
});

describe('splitPeople — the Client is the system Client ROLE ID, never a role name', () => {
    it('splits by the id: a member on a permission-light set (derived tier Client) stays a member', () => {
        const people = [u(1, { roleId: 1, role: 'Client' as never }), u(2, { roleId: 7, role: 'Client' as never }), u(3, { roleId: 2 })];
        const split = splitPeople(people, 1);
        expect(split?.members.map((m) => m.id)).toEqual([2, 3]);
        expect(split?.clients.map((m) => m.id)).toEqual([1]);
    });

    it('an unknown Client role id cannot split anybody: null, never a guess from the tier', () => {
        expect(splitPeople([u(1, { role: 'Client' as never })], null)).toBeNull();
        expect(splitPeople([u(1)], undefined)).toBeNull();
    });

    it('a departed row is in neither list', () => {
        const split = splitPeople([u(1), { ...u(2), deletedAt: '2026-01-01' } as unknown as User], 1);
        expect(split?.members.map((m) => m.id)).toEqual([1]);
    });
});

describe('the roster by unit (1d)', () => {
    const units = [
        { id: 30, name: 'Salvage', sortOrder: 30 },
        { id: 10, name: 'Command', sortOrder: 10 },
        { id: 11, name: 'Rescue 3', sortOrder: 5, parentUnitId: 10 },
        { id: 12, name: 'Reserve', sortOrder: 20 },
    ];

    it('tree order: a parent, then its children; siblings by order then name; cycles never loop', () => {
        expect(unitTreeOrder(units).map((x) => `${x.unit.name}@${x.depth}`)).toEqual(['Command@0', 'Rescue 3@1', 'Reserve@0', 'Salvage@0']);
        const loop = [{ id: 1, name: 'A', parentUnitId: 2 }, { id: 2, name: 'B', parentUnitId: 1 }];
        expect(unitTreeOrder(loop)).toHaveLength(2);
    });

    it('members by precedence under their unit, Unassigned last; an empty unit keeps its place unfiltered', () => {
        const rank = (sortOrder: number) => ({ id: sortOrder, name: `R${sortOrder}`, iconUrl: '', sortOrder });
        const members = [
            u(1, { unit: { id: 10, name: 'Command' }, rank: rank(30), name: 'Zed' }),
            u(2, { unit: { id: 10, name: 'Command' }, rank: rank(10), name: 'Amy' }),
            u(3, { name: 'Loose' }),
        ];
        const groups = rosterGroups(members, units, () => true, false);
        expect(groups.map((g) => g.key)).toEqual(['unit-10', 'unit-11', 'unit-12', 'unit-30', 'unassigned']);
        expect(groups[0].shown.map((m) => m.name)).toEqual(['Amy', 'Zed']);
        expect(groups[4]).toMatchObject({ unit: null, total: 1 });
        // Filtered, only the units with a match keep their place.
        const filtered = rosterGroups(members, units, (m) => m.id === 3, true);
        expect(filtered.map((g) => g.key)).toEqual(['unassigned']);
    });

    it('a member whose unit is not in the list keeps a group of its own (never vanishes)', () => {
        const groups = rosterGroups([u(1, { unit: { id: 99, name: 'Ghost unit' } })], units, () => true, false);
        expect(groups.find((g) => g.key === 'unit-99')?.shown.map((m) => m.id)).toEqual([1]);
    });
});

describe('clients — figures only as far as they are known', () => {
    it('the request scope: no board → none; a window not cut → complete; cut or unknown → partial', () => {
        expect(requestScopeOf(false, { saturated: false })).toBe('none');
        expect(requestScopeOf(true, { saturated: false })).toBe('complete');
        expect(requestScopeOf(true, { saturated: true })).toBe('partial');
        expect(requestScopeOf(true, null)).toBe('partial');
    });

    it('per-client counts: filed, completed (Success), refused, closed, newest first', () => {
        const r = (id: string, clientId: number, status: ServiceRequestStatus, at: string) => ({ id, clientId, status, createdAt: at } as HydratedServiceRequest);
        const stats = clientRequestStats([
            r('a', 5, ServiceRequestStatus.Success, '2026-01-01'),
            r('b', 5, ServiceRequestStatus.Refused, '2026-03-01'),
            r('c', 5, ServiceRequestStatus.Submitted, '2026-02-01'),
            r('d', 6, ServiceRequestStatus.Aborted, '2026-02-01'),
        ]);
        expect(stats.get(5)).toMatchObject({ filed: 3, completed: 1, refused: 1, closed: 2 });
        expect(stats.get(5)?.recent.map((x) => x.id)).toEqual(['b', 'c', 'a']);
    });

    it('the band: NEW only when no history is KNOWN; a cut window keeps the score’s band; no score → none', () => {
        expect(clientBand(50, 0, 'complete')).toBe('NEW');
        expect(clientBand(50, 0, 'partial')).toBe('NEUTRAL');
        expect(clientBand(50, 2, 'complete')).toBe('NEUTRAL');
        expect(clientBand(6, 0, 'complete')).toBe('POOR');
        expect(clientBand(undefined, 3, 'complete')).toBeNull();
    });

    it('the standing sentence is what the rules do today: the request floor at 10, the band beside every request', () => {
        expect(standingSentence(10, 'POOR')).toMatch(/can't send a new request/);
        expect(standingSentence(11, 'POOR')).toBe('Dispatch sees POOR beside every request they file.');
        expect(standingSentence(50, 'NEW')).toMatch(/NEW/);
    });

    it('lowest reputation first, no score last', () => {
        const order = [u(1, { reputation: 40 }), u(2), u(3, { reputation: 6 })].sort(byStanding).map((x) => x.id);
        expect(order).toEqual([3, 1, 2]);
    });

    it('spare seats are a fact under a cap, and unknown without one', () => {
        expect(spareSeats(412, 500)).toBe(88);
        expect(spareSeats(510, 500)).toBe(0);
        expect(spareSeats(412, null)).toBeNull();
        expect(spareSeats(undefined, 500)).toBeNull();
    });

    it('promoting says the seat as a fact — never a tier — and that a full org refuses it', () => {
        expect(promoteConsequence({ name: 'Vex' }, 88)).toBe('Vex moves to the Member permission set and gets a service record. They take one of your 88 spare seats. Their requests stay attached.');
        expect(promoteConsequence({ name: 'Vex' }, 0)).toMatch(/no spare seats, so it is refused/);
        expect(promoteConsequence({ name: 'Vex' }, null)).not.toMatch(/tier|upgrade/i);
    });
});

describe('permission sets', () => {
    it('the system Admin and Client sets as the server places them (the Client by the flag, the Admin fourth by id), else by name', () => {
        const four = [{ id: 9, name: 'Client', is_system: false }, { id: 4, name: 'Admin', is_system: true }, { id: 1, name: 'Customers', is_system: true }, { id: 2, name: 'Member', is_system: true }, { id: 3, name: 'Dispatcher', is_system: true }];
        expect(systemSetIds(four)).toEqual({ client: 1, admin: 4 });
        // Four system sets none of which can be told for the Client: no Client set offered, never the lowest id.
        const untold = [{ id: 4, name: 'Boss', is_system: true }, { id: 1, name: 'C', is_system: true }, { id: 2, name: 'M', is_system: true }, { id: 3, name: 'D', is_system: true }];
        expect(systemSetIds(untold)).toEqual({ client: null, admin: null });
        // The seeded four out of id order: the Admin set is the one named Admin, never the Client in the fourth slot.
        const shuffled = [{ id: 1, name: 'Member', is_system: true }, { id: 2, name: 'Dispatcher', is_system: true }, { id: 3, name: 'Admin', is_system: true }, { id: 23, name: 'Client', is_system: true }];
        expect(systemSetIds(shuffled)).toEqual({ client: 23, admin: 3 });
        expect(systemSetIds([{ id: 5, name: 'Admin' }, { id: 6, name: 'client' }])).toEqual({ client: 6, admin: 5 });
    });

    it('the escalation guard’s offer: a set’s own grant is always the editor’s to keep or remove; a new one only if the editor’s own set holds it exactly, or they hold Admin', () => {
        const own = new Set(['a', 'b']);
        expect(mayGrant('z', { onSet: true, editorIsAdmin: false, editorGrants: own })).toBe(true);
        expect(mayGrant('a', { onSet: false, editorIsAdmin: false, editorGrants: own })).toBe(true);
        expect(mayGrant('c', { onSet: false, editorIsAdmin: false, editorGrants: own })).toBe(false);
        expect(mayGrant('c', { onSet: false, editorIsAdmin: true, editorGrants: null })).toBe(true);
        // Own grants not read: nothing new is offered (fail closed).
        expect(mayGrant('a', { onSet: false, editorIsAdmin: false, editorGrants: null })).toBe(false);
    });

    it('the diff, the list order (Admin, the org’s own sets, the other built-in ones, Client last) and the catalogue by category', () => {
        expect(grantDiff(new Set(['a', 'b']), new Set(['b', 'c']))).toEqual({ added: ['c'], removed: ['a'] });
        const sets = [
            { id: 1, name: 'Client', grantCount: 6, lock: 'client' as const, isSystem: true },
            { id: 2, name: 'Member', grantCount: 8, lock: null, isSystem: true },
            { id: 3, name: 'Dispatcher', grantCount: 11, lock: null, isSystem: true },
            { id: 4, name: 'Admin', grantCount: 47, lock: null, isSystem: true },
            { id: 5, name: 'Deputy', grantCount: 39, lock: null, isSystem: false },
            { id: 6, name: 'Comms Officer', grantCount: 3, lock: null, isSystem: false },
        ];
        // 1h: a custom set smaller than a built-in one still sits with the org's own, above the built-ins.
        expect(setsInOrder(sets, 4).map((s) => s.name)).toEqual(['Admin', 'Deputy', 'Comms Officer', 'Dispatcher', 'Member', 'Client']);
        const cats = categoriesOf([
            { id: 3, name: 'z:y', description: 'Zed', category: 'B' },
            { id: 1, name: 'a:b', description: 'Ay', category: 'B' },
            { id: 2, name: 'c:d', description: null, category: null },
        ], '');
        expect(cats.map((c) => [c.label, c.perms.map((p) => p.id)])).toEqual([['B', [1, 3]], ['General', [2]]]);
        expect(categoriesOf([{ id: 1, name: 'a:b', description: 'Ban members', category: 'People' }], 'ban')).toHaveLength(1);
        expect(categoriesOf([{ id: 1, name: 'a:b', description: 'Ban members', category: 'People' }], 'zzz')).toHaveLength(0);
    });

    it('the test’s words (1h): after save · was yes · never · kept', () => {
        expect([testWords(false, true), testWords(true, false), testWords(false, false), testWords(true, true)]).toEqual(['after save', 'was yes', 'never', 'kept']);
    });

    it('named people, "and {n} more"', () => {
        expect(namesSentence(['A'])).toBe('A');
        expect(namesSentence(['A', 'B'])).toBe('A and B');
        expect(namesSentence(['A', 'B'], 4)).toBe('A, B and 4 more');
    });
});

describe('bans (1i)', () => {
    const now = Date.parse('2026-10-03T12:00:00Z');
    it('in force: not lifted, and no expiry or one still ahead', () => {
        expect(banInForce({ liftedAt: null, expiresAt: null }, now)).toBe(true);
        expect(banInForce({ liftedAt: null, expiresAt: new Date(now + 1000).toISOString() }, now)).toBe(true);
        expect(banInForce({ liftedAt: null, expiresAt: new Date(now - 1000).toISOString() }, now)).toBe(false);
        expect(banInForce({ liftedAt: '2026-10-01', expiresAt: null }, now)).toBe(false);
    });

    it('the length it was issued at, and what is left — "expires in" only under a day', () => {
        const placed = now - 5 * DAY;
        expect(banLengthWords({ bannedAt: new Date(placed).toISOString(), expiresAt: new Date(placed + 30 * DAY + 2000).toISOString() })).toBe('30 days');
        expect(banLengthWords({ bannedAt: new Date(placed).toISOString(), expiresAt: new Date(placed + 24 * 3_600_000).toISOString() })).toBe('24 hours');
        expect(banLengthWords({ bannedAt: new Date(placed).toISOString(), expiresAt: null })).toBe('permanent');
        expect(banRemainingWords({ expiresAt: new Date(now + 25 * DAY).toISOString() }, now)).toEqual({ words: '25 days remaining', soon: false });
        expect(banRemainingWords({ expiresAt: new Date(now + 6 * 3_600_000).toISOString() }, now)).toEqual({ words: 'expires in 6 hours', soon: true });
        expect(banRemainingWords({ expiresAt: null }, now)).toBeNull();
    });

    it('the five lengths, Permanent last; the confirm word is the handle (else the name), matched without case', () => {
        expect(BAN_LENGTHS.map((l) => l.label)).toEqual(['24 hours', '7 days', '30 days', '90 days', 'Permanent']);
        expect(confirmWordOf({ name: 'Tam Boyle', rsiHandle: 'tamb' })).toBe('tamb');
        expect(confirmWordOf({ name: 'Tam Boyle', rsiHandle: '' })).toBe('Tam Boyle');
        expect(typedMatches(' TAMB ', 'tamb')).toBe(true);
        expect(typedMatches('tam', 'tamb')).toBe(false);
        expect(typedMatches('', '')).toBe(false);
    });
});
