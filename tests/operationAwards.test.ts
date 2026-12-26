import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    ALLY, CLIENT_ROLE, COMM, ID, OP, ORG, awards, dataOf, driver, nomination, nominations, participant, resetWorld, world,
} from './fixtures/opAwardsWorld';

// =============================================================================
// Awards from the debrief
// =============================================================================
// Through the REAL dispatcher, write guard and award writer (tests/fixtures/opAwardsWorld.ts). Issuing is the award permission
// (never op staff alone), a Client is refused by the role id whatever they hold, the debrief's window is the guard's, a guest
// is refused in words however they are named, a double press awards once, a catalogue line asks its own permission, and the
// value is stamped at award. The prefill never names a withheld operation on a record every roster reader sees.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/opAwardsWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/opAwardsWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/opAwardsWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/opAwardsWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/opAwardsWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/opAwardsWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/opAwardsWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/opAwardsWorld')).dbMock(await io<object>()));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { guestKeyOf } = await import('../lib/db/opGuests');
const { AWARD_WORDS } = await import('../lib/awards');
const { CITATION_REQUIRED } = await import('../lib/commendations');
const { as, read } = driver(services as never, query as never);

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
});

const ISSUE = (over: Record<string, unknown> = {}) => ({
    operationId: OP.done, commendationId: COMM.catalogue, memberIds: [ID.flew1, ID.flew2], citation: 'Held the screen under fire.', ...over,
});
const MAKE = (over: Record<string, unknown> = {}) => ({ name: 'Held the Screen', ribbon: 'violet', value: 5, catalogue: false, ...over });
const madeRows = (name = 'Held the Screen') => world.fake.tables.commendations.filter((c) => c.name === name);

describe('who issues', () => {
    it('a holder of the award permission issues, staff or not: each award names the operation and stamps the value', async () => {
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE());
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ awarded: 2, already: 0, skipped: 0, commendationId: COMM.catalogue });
        expect(awards().map((a) => [a.user_id, a.operation_uuid, a.reputation_value, a.awarded_by, a.reason])).toEqual([
            [ID.flew1, OP.done, 5, ID.awarder, 'Held the screen under fire.'],
            [ID.flew2, OP.done, 5, ID.awarder, 'Held the screen under fire.'],
        ]);
    });

    it('without the award permission: refused, nothing written. operations:manage is not it', async () => {
        for (const who of [ID.member, ID.managerNoAward, ID.cmdr]) {
            const res = await as(who, 'operation:issue_awards', ISSUE());
            expect(res.statusCode, String(who)).toBe(403);
        }
        const drop = await as(ID.managerNoAward, 'operation:drop_nomination', { operationId: OP.done, nominationId: nomination().id });
        expect(drop.statusCode).toBe(403);
        const reading = await as(ID.managerNoAward, 'operation:get_awards', { operationId: OP.done });
        expect(reading.statusCode).toBe(403);
        expect(awards()).toEqual([]);
    });

    it('the award permission does not open Operations: with no operations:view, no read, no press, no drop and no rail, on any operation', async () => {
        const N = '90000000-0000-4000-8000-0000000000e1';
        nominations().push(nomination({ id: N, why: 'Held the rear screen alone.' }));
        // The same answer whatever the operation's state: nothing about it is said before the permission (the guard never runs).
        for (const operationId of [OP.done, OP.locked, OP.live, OP.classified, '10000000-0000-4000-8000-00000000ffff']) {
            for (const [action, payload] of [
                ['operation:get_awards', { operationId }],
                ['operation:issue_awards', ISSUE({ operationId })],
                ['operation:drop_nomination', { operationId, nominationId: N }],
            ] as Array<[string, Record<string, unknown>]>) {
                const res = await as(ID.awardNoView, action, payload);
                expect(res.statusCode, `${action} ${operationId} ${JSON.stringify(res.body)}`).toBe(403);
                expect(res.body?.message).toBe('Insufficient permissions');
            }
        }
        const rail = await read(ID.awardNoView, { subset: 'ops_awards_pending' });
        expect(rail.statusCode).toBe(403);
        expect(JSON.stringify(rail.body)).not.toContain('Thresher');
        expect(awards()).toEqual([]);
        expect(nominations().map((n) => n.state)).toEqual(['open']);
        expect(world.audits.map((a) => a.event)).toContain('authz.permission_denied');
        // Give the role Operations back and the same member passes all of it.
        (world.users[ID.awardNoView].permissions as string[]).push('operations:view');
        expect((await as(ID.awardNoView, 'operation:get_awards', { operationId: OP.done })).statusCode).toBe(200);
        expect((await read(ID.awardNoView, { subset: 'ops_awards_pending' })).statusCode).toBe(200);
        expect((await as(ID.awardNoView, 'operation:issue_awards', ISSUE())).statusCode).toBe(200);
        expect((await as(ID.awardNoView, 'operation:drop_nomination', { operationId: OP.done, nominationId: N })).statusCode).toBe(200);
    });

    it('a Client is refused by the role id, whatever the role holds', async () => {
        const res = await as(ID.client, 'operation:issue_awards', ISSUE());
        expect(res.statusCode).toBe(403);
        expect((await as(ID.client, 'operation:get_awards', { operationId: OP.done })).statusCode).toBe(403);
        expect((await as(ID.client, 'admin:list_commendation_values')).statusCode).toBe(403);
        expect((await read(ID.client, { subset: 'ops_awards_pending' })).statusCode).toBe(403);
        expect(awards()).toEqual([]);
    });

    it("an accepted ally's officer holding the permission in their own org issues nothing on the host's operation", async () => {
        const res = await as(ID.allyOfficer, 'operation:issue_awards', ISSUE({ memberIds: [ID.allyMember] }));
        expect(res.statusCode).not.toBe(200);
        expect(res.body?.message).toBe('Only the host org can change that.');
        expect(awards()).toEqual([]);
    });

    it('a holder over the clearance or caveat of the operation, or off a PIN roster: the operation stays hidden from them', async () => {
        for (const op of [OP.classified, OP.marked, OP.pin]) {
            const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ operationId: op }));
            expect(res.statusCode, op).not.toBe(200);
            const reading = await as(ID.awarder, 'operation:get_awards', { operationId: op });
            expect(reading.statusCode, op).not.toBe(200);
        }
        expect(awards()).toEqual([]);
    });
});

describe('an operation they cannot reach (the fault nominate had)', () => {
    it("another org's, or one that is not there: both presses and the panel's read answer 404 in the guard's words, one audit record, nothing written", async () => {
        const foreign = '10000000-0000-4000-8000-00000000f00d';
        world.fake.tables.operations.push({ ...world.fake.tables.operations[0], id: foreign, organization_id: 'cccccccc-0000-4000-8000-000000000003', allied_orgs: [] });
        const open = nomination();
        nominations().push(open);
        for (const operationId of [foreign, '10000000-0000-4000-8000-00000000ffff']) {
            for (const [action, payload] of [
                ['operation:issue_awards', ISSUE({ operationId })],
                ['operation:drop_nomination', { operationId, nominationId: open.id }],
                ['operation:get_awards', { operationId }],
            ] as Array<[string, Record<string, unknown>]>) {
                world.audits = [];
                const res = await as(ID.awarder, action, payload);
                expect(res.statusCode, `${action} ${operationId}`).toBe(404);
                expect(res.body?.message, action).toBe('Operation not found or access denied.');
                expect(world.audits, action).toHaveLength(1);
            }
        }
        expect(awards()).toEqual([]);
        expect(nominations().filter((n) => n.state === 'open')).toHaveLength(1);
    });
});

describe('no awarding yourself', () => {
    it('the record\'s door refuses your own id as a string too: a client\'s value is never trusted to be a number', async () => {
        world.fake.tables.commendations = [...(world.fake.tables.commendations ?? []), { id: 501, organization_id: ORG, name: 'Medal', reputation_value: 10 }];
        const before = (world.fake.tables.user_commendations ?? []).length;
        for (const targetUserId of [ID.awarder, String(ID.awarder), ` ${ID.awarder} `]) {
            const res = await as(ID.awarder, 'admin:award_commendation', { targetUserId, commendationId: 501, reason: 'For me' });
            expect(res.statusCode, JSON.stringify(targetUserId)).toBe(403);
            expect((res.body as { code?: string }).code).toBe('AWARD_SELF');
        }
        expect((world.fake.tables.user_commendations ?? []).length).toBe(before);
    });

    it('a press with your own name is refused in words, nothing written: no award, no made row, no notice', async () => {
        const self = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1, ID.catalogue] }));
        expect(self.statusCode).toBe(403);
        expect(self.body?.message).toBe(AWARD_WORDS.self);
        expect((self.body as { code?: string }).code).toBe('AWARD_SELF');
        const made = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE(), memberIds: [ID.catalogue] }));
        expect(made.statusCode).toBe(403);
        expect(madeRows()).toEqual([]);
        expect(awards()).toEqual([]);
        expect(world.notifies).toEqual([]);
        // Without their own name the same press lands.
        expect((await as(ID.catalogue, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1] }))).statusCode).toBe(200);
    });

    it('the record\'s two doors stamp a value as well, so they refuse the same way', async () => {
        const one = await as(ID.catalogue, 'admin:award_commendation', { targetUserId: ID.catalogue, commendationId: COMM.catalogue, reason: 'For me.' });
        expect(one.statusCode).toBe(403);
        expect(one.body?.message).toBe(AWARD_WORDS.self);
        const bulk = await as(ID.catalogue, 'admin:bulk_grant_commendation', { targetUserIds: [ID.flew1, ID.catalogue], commendationId: COMM.catalogue, reason: 'For us.' });
        expect(bulk.statusCode).toBe(403);
        expect(bulk.body?.message).toBe(AWARD_WORDS.self);
        expect(awards()).toEqual([]);
    });
});

describe('the debrief window', () => {
    it('after the lock: issue and drop refused in words, the read still answers, read only', async () => {
        world.fake.tables.operation_award_nominations.push(nomination({ operation_id: OP.locked }));
        const issue = await as(ID.awarder, 'operation:issue_awards', ISSUE({ operationId: OP.locked }));
        expect(issue.statusCode).toBe(409);
        expect(issue.body?.code ?? (issue.body as { clientCode?: string })?.clientCode).toBe('OP_DEBRIEF_LOCKED');
        const drop = await as(ID.awarder, 'operation:drop_nomination', { operationId: OP.locked, nominationId: nomination().id });
        expect(drop.statusCode).toBe(409);
        expect(nominations()[0].state).toBe('open');
        const reading = await as(ID.awarder, 'operation:get_awards', { operationId: OP.locked });
        expect(reading.statusCode, JSON.stringify(reading.body)).toBe(200);
        expect(dataOf(reading)).toMatchObject({ open: false });
        expect(awards()).toEqual([]);
    });

    it('before the close: issue and the read refused (The debrief opens when the operation closes)', async () => {
        const issue = await as(ID.awarder, 'operation:issue_awards', ISSUE({ operationId: OP.live }));
        expect(issue.statusCode).toBe(409);
        const reading = await as(ID.awarder, 'operation:get_awards', { operationId: OP.live });
        expect(reading.statusCode).toBe(409);
        expect(JSON.stringify(reading.body)).toContain('The debrief opens when the operation closes.');
    });
});

describe('who is awarded', () => {
    it('an allied guest is refused in words, whether named by key or by id, and nothing is written', async () => {
        const byKey = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1, guestKeyOf(OP.done, ID.allyMember)] }));
        expect(byKey.statusCode).toBe(403);
        expect(byKey.body?.message).toBe(AWARD_WORDS.notOurs);
        const byId = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1, ID.allyMember] }));
        expect(byId.statusCode).toBe(403);
        expect(byId.body?.message).toBe(AWARD_WORDS.notOurs);
        expect(awards()).toEqual([]);
        expect(world.notifies).toEqual([]);
    });

    it('anything that is not a member id is the same sentence; an id of a stranger org too (no oracle)', async () => {
        for (const bad of ['7', 0, -1, null, { id: 7 }, ID.stranger]) {
            const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [bad] }));
            expect(res.statusCode, String(bad)).toBe(403);
            expect(res.body?.message).toBe(AWARD_WORDS.notOurs);
        }
        expect(awards()).toEqual([]);
    });

    it('off the roster, or gone from the org: left out and counted, never awarded; with nobody left, refused before a made award is stored', async () => {
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1, ID.offRoster, ID.gone] }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ awarded: 1, skipped: 2 });
        expect(awards().map((a) => a.user_id)).toEqual([ID.flew1]);
        const nobody = await as(ID.awarder, 'operation:issue_awards', ISSUE({ make: MAKE(), commendationId: undefined, memberIds: [ID.offRoster] }));
        expect(nobody.statusCode).toBe(400);
        expect(nobody.body?.message).toBe(AWARD_WORDS.pickMembers);
        expect(madeRows()).toEqual([]);
    });

    it('a member on the system Client role, by the role id: left out and counted among others; alone, refused before a made award is stored', async () => {
        world.fake.tables.operation_participants.push(participant(OP.done, ID.client));
        const among = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1, ID.client] }));
        expect(among.statusCode, JSON.stringify(among.body)).toBe(200);
        expect(dataOf(among)).toMatchObject({ awarded: 1, skipped: 1 });
        expect(awards().map((a) => a.user_id)).toEqual([ID.flew1]);
        expect(world.notifies.flatMap((n) => (n.to as { users: number[] }).users)).toEqual([ID.flew1]);
        const alone = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE(), memberIds: [ID.client] }));
        expect(alone.statusCode).toBe(400);
        expect(alone.body?.message).toBe(AWARD_WORDS.pickMembers);
        expect(madeRows()).toEqual([]);
    });

    it('a member demoted to Client after the nomination: out of the press, and their line reads as none here and on the rail', async () => {
        const row = world.fake.tables.users.find((u) => u.id === ID.flew1)!;
        nominations().push(nomination({ member_id: ID.flew1 }));
        expect((await read(ID.awarder, { subset: 'ops_awards_pending' })).body).toMatchObject({ rows: [{ nominations: 1 }] });
        cache.clear();
        row.role_id = CLIENT_ROLE;
        const reading = await as(ID.awarder, 'operation:get_awards', { operationId: OP.done });
        expect(dataOf<{ nominations: unknown[] }>(reading).nominations).toEqual([]);
        expect((await read(ID.awarder, { subset: 'ops_awards_pending' })).body).toEqual({ rows: [], more: false });
        const press = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1, ID.flew2] }));
        expect(dataOf(press)).toMatchObject({ awarded: 1, skipped: 1 });
        expect(awards().map((a) => a.user_id)).toEqual([ID.flew2]);
    });

    it('a Client role that cannot be placed: fails closed, nobody is awarded and nothing is stored', async () => {
        world.fake.tables.roles = world.fake.tables.roles.filter((r) => r.id !== CLIENT_ROLE);
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(res.statusCode).toBeGreaterThanOrEqual(400);
        expect(awards()).toEqual([]);
        expect(madeRows()).toEqual([]);
        nominations().push(nomination());
        expect((await as(ID.awarder, 'operation:get_awards', { operationId: OP.done })).statusCode).toBeGreaterThanOrEqual(400);
        expect((await read(ID.awarder, { subset: 'ops_awards_pending' })).statusCode).toBeGreaterThanOrEqual(400);
    });

    it('holds the cap of 100 in words, an empty list too, and a blank citation is refused before anything', async () => {
        const many = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: Array.from({ length: 101 }, (_, i) => i + 100) }));
        expect(many.statusCode).toBe(400);
        expect(many.body?.message).toBe(AWARD_WORDS.tooMany);
        const none = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [] }));
        expect(none.body?.message).toBe(AWARD_WORDS.pickMembers);
        const blank = await as(ID.awarder, 'operation:issue_awards', ISSUE({ citation: '   ' }));
        expect(blank.body?.message).toBe(CITATION_REQUIRED);
        expect(awards()).toEqual([]);
        // On a made award too, before its catalogue row could be stored for nobody.
        const blankMake = await as(ID.awarder, 'operation:issue_awards', ISSUE({ citation: '   ', commendationId: undefined, make: MAKE() }));
        expect(blankMake.body?.message).toBe(CITATION_REQUIRED);
        expect(madeRows()).toEqual([]);
    });
});

describe('a double press awards once', () => {
    it('the same press twice: one row each, one notice, the second press counted as already', async () => {
        const first = await as(ID.awarder, 'operation:issue_awards', ISSUE());
        expect(dataOf(first)).toMatchObject({ awarded: 2 });
        const second = await as(ID.awarder, 'operation:issue_awards', ISSUE());
        expect(second.statusCode, JSON.stringify(second.body)).toBe(200);
        expect(dataOf(second)).toMatchObject({ awarded: 0, already: 2, skipped: 0 });
        expect(awards()).toHaveLength(2);
        expect(world.notifies).toHaveLength(1);
        // Nothing written on the second press, nothing said about any member's row.
        expect(world.broadcasts.filter((b) => b.event === 'user_update')).toHaveLength(1);
    });

    it('two presses racing: the insert meets the partial index (23505, the row store writes nothing), and one at a time lands the rest', async () => {
        // The other press lands flew1 between this press's read of the holders and its insert: the fault's getter runs at the
        // moment of the insert, so the read has already found nobody, and the row store's index then answers 23505.
        let raced = false;
        Object.defineProperty(world.fake.faults, 'user_commendations:insert', {
            enumerable: true, configurable: true,
            get: () => {
                if (!raced) {
                    raced = true;
                    world.fake.tables.user_commendations.push({ id: 1, user_id: ID.flew1, commendation_id: COMM.catalogue, operation_uuid: OP.done, reason: 'The other press', reputation_value: 5 });
                }
                return undefined;
            },
        });
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE());
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ awarded: 1, already: 1, skipped: 0 });
        expect(awards().map((a) => [a.user_id, a.reason])).toEqual([[ID.flew1, 'The other press'], [ID.flew2, 'Held the screen under fire.']]);
        // The notice names only the one this press awarded.
        expect((world.notifies[0].to as { users: number[] }).users).toEqual([ID.flew2]);
    });

    it('never through upsert: PostgREST cannot name 043\'s partial index (proved 42P10 in the proof)', async () => {
        await as(ID.awarder, 'operation:issue_awards', ISSUE());
        expect(world.fake.calls.filter((c) => c.table === 'user_commendations' && c.verb === 'upsert')).toEqual([]);
    });

    it('a made award pressed twice lands on the same commendation and awards once', async () => {
        const first = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
        const second = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(second.statusCode, JSON.stringify(second.body)).toBe(200);
        expect(madeRows()).toHaveLength(1);
        expect(awards()).toHaveLength(2);
        expect(dataOf(second)).toMatchObject({ awarded: 0, already: 2 });
    });

    const fifty = (over: Record<string, unknown> = {}) => {
        for (let i = 0; i < 50; i++) {
            world.fake.tables.commendations.push({ id: 100 + i, organization_id: ORG, name: 'Held the Screen', description: null, icon: null, image_url: null, reputation_value: 5, ribbon: 'violet', catalogued: false, ...over });
        }
    };

    it('fifty earlier operations made one of that name: a second press still lands on this operation\'s own row', async () => {
        fifty();
        const first = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        const own = dataOf<{ commendationId: number }>(first).commendationId;
        expect(own).toBeGreaterThan(149);
        const second = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(dataOf(second)).toMatchObject({ awarded: 0, already: 2, commendationId: own });
        expect(awards()).toHaveLength(2);
        expect(madeRows()).toHaveLength(51);
    });

    it('another operation\'s row of the same make is not this operation\'s: the first press here makes its own', async () => {
        const there = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE(), operationId: OP.other }));
        const here = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(dataOf(here)).toMatchObject({ awarded: 2, already: 0 });
        expect(dataOf<{ commendationId: number }>(here).commendationId).not.toBe(dataOf<{ commendationId: number }>(there).commendationId);
    });

    it('an award of another name, value or ribbon on this operation is not this make', async () => {
        const first = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        const own = dataOf<{ commendationId: number }>(first).commendationId;
        for (const other of [MAKE({ name: 'Held the Line' }), MAKE({ value: 6 }), MAKE({ ribbon: 'ok' })]) {
            const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: other }));
            expect(dataOf(res)).toMatchObject({ awarded: 2, already: 0 });
            expect(dataOf<{ commendationId: number }>(res).commendationId).not.toBe(own);
        }
    });

    it('an operation holding more than a page of awards: the row past the first page is still found', async () => {
        const first = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        const own = dataOf<{ commendationId: number }>(first).commendationId;
        // A thousand awards of another commendation with lower ids, so the first page never reaches this make's row.
        for (let i = 0; i < 1000; i++) awards().push({ id: -2000 + i, user_id: 5000 + i, commendation_id: COMM.zero, reason: 'x', awarded_by: ID.awarder, reputation_value: 0, operation_uuid: OP.done });
        const second = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(dataOf(second)).toMatchObject({ awarded: 0, already: 2, commendationId: own });
    });

    it('a catalogue line awarded here under the same name, value and ribbon is not a THIS OP ONLY make: that makes its own row', async () => {
        const line = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ catalogue: true }) }));
        const here = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(dataOf(here)).toMatchObject({ awarded: 2, already: 0 });
        expect(dataOf<{ commendationId: number }>(here).commendationId).not.toBe(dataOf<{ commendationId: number }>(line).commendationId);
    });

    it('fifty THIS OP ONLY rows of that name: a catalogue line pressed twice is one line, and awards once', async () => {
        fifty();
        const first = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ catalogue: true }) }));
        expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
        const second = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ catalogue: true }) }));
        expect(dataOf(second)).toMatchObject({ awarded: 0, already: 2, commendationId: dataOf<{ commendationId: number }>(first).commendationId });
        expect(madeRows().filter((c) => c.catalogued === true)).toHaveLength(1);
        expect(awards()).toHaveLength(2);
    });
});

describe('with a key on (organization_id, name): a THIS OP ONLY name is not spent on its first operation', () => {
    // Without it (every test above) each operation mints its own row, and none of this runs.
    const NAME_KEY = (r: Record<string, unknown>) => `${String(r.organization_id)}|${String(r.name)}`;
    const onOp = (op: string) => awards().filter((a) => a.operation_uuid === op);
    beforeEach(() => { world.commendationKey = NAME_KEY; });

    it('a second operation\'s identical make lands on that row, each award naming its own operation, and pressed twice awards once', async () => {
        const there = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE(), operationId: OP.other }));
        expect(there.statusCode, JSON.stringify(there.body)).toBe(200);
        const here = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(here.statusCode, JSON.stringify(here.body)).toBe(200);
        const row = dataOf<{ commendationId: number }>(there).commendationId;
        expect(dataOf(here)).toMatchObject({ awarded: 2, already: 0, commendationId: row });
        expect(madeRows()).toHaveLength(1);
        expect(onOp(OP.other).map((a) => a.user_id).sort()).toEqual([ID.flew1, ID.flew2].sort());
        expect(onOp(OP.done).map((a) => a.user_id).sort()).toEqual([ID.flew1, ID.flew2].sort());
        expect(awards().every((a) => a.reputation_value === 5)).toBe(true);
        const again = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(dataOf(again)).toMatchObject({ awarded: 0, already: 2, commendationId: row });
        expect(awards()).toHaveLength(4);
    });

    it('a make exactly like a catalogue line lands on the line, and pressed twice awards once', async () => {
        const rescue = MAKE({ name: 'Rescue Star', ribbon: 'ok', value: 5 });
        const first = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: rescue }));
        expect(first.statusCode, JSON.stringify(first.body)).toBe(200);
        expect(dataOf(first)).toMatchObject({ awarded: 2, commendationId: COMM.catalogue });
        const again = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: rescue }));
        expect(dataOf(again)).toMatchObject({ awarded: 0, already: 2, commendationId: COMM.catalogue });
        expect(madeRows('Rescue Star')).toHaveLength(1);
    });

    it('another value or another ribbon is the sentence, in a refusal, and nothing is awarded', async () => {
        await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE(), operationId: OP.other }));
        const before = awards().length;
        for (const other of [MAKE({ value: 6 }), MAKE({ ribbon: 'ok' })]) {
            const taken = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: other }));
            expect(taken.statusCode).toBe(409);
            expect(taken.body?.message).toBe(AWARD_WORDS.nameTaken);
        }
        expect(awards()).toHaveLength(before);
        expect(madeRows()).toHaveLength(1);
    });

    it('a catalogue make is not handed a hidden row: it stays hidden and nothing is awarded', async () => {
        const made = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE(), operationId: OP.other }));
        const before = awards().length;
        const line = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ catalogue: true }) }));
        expect(line.statusCode).toBe(409);
        expect(awards()).toHaveLength(before);
        expect(madeRows()).toEqual([expect.objectContaining({ id: dataOf<{ commendationId: number }>(made).commendationId, catalogued: false })]);
    });

    it('the key answered and this org holds no row of the name (gone in the same instant): a plain failure, not the sentence, and never another org\'s row', async () => {
        world.commendationKey = (r) => String(r.name);
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ name: 'Their Star', ribbon: 'ok', value: 50 }) }));
        expect(res.statusCode).toBe(500);
        expect(res.body?.message).toBe('The commendations were not awarded.');
        expect(awards()).toEqual([]);
    });
});

describe('a catalogue line needs its own permission', () => {
    it('THIS OP ONLY under the award permission alone: catalogued false, the value and ribbon stored and stamped', async () => {
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(madeRows()).toEqual([expect.objectContaining({ organization_id: ORG, catalogued: false, reputation_value: 5, ribbon: 'violet' })]);
        expect(awards().every((a) => a.reputation_value === 5)).toBe(true);
    });

    it('Add to the catalogue without admin:config:commendations: refused, nothing stored, nothing awarded', async () => {
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ catalogue: true }) }));
        expect(res.statusCode).not.toBe(200);
        expect(res.body?.message).toBe(AWARD_WORDS.catalogue);
        expect(madeRows()).toEqual([]);
        expect(awards()).toEqual([]);
    });

    it('with it: a catalogue line. A name taken at another value is refused in words; the same one is reused', async () => {
        const res = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ catalogue: true }) }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(madeRows()).toEqual([expect.objectContaining({ catalogued: true })]);
        const taken = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ commendationId: undefined, operationId: OP.other, make: MAKE({ catalogue: true, value: 99 }) }));
        expect(taken.statusCode).toBe(409);
        expect(taken.body?.message).toBe(AWARD_WORDS.nameTaken);
        const again = await as(ID.catalogue, 'operation:issue_awards', ISSUE({ commendationId: undefined, operationId: OP.other, make: MAKE({ catalogue: true }) }));
        expect(again.statusCode).toBe(200);
        expect(madeRows()).toHaveLength(1);
    });

    it('the panel is told whether to offer the catalogue: the permission decides it, on the server', async () => {
        expect(dataOf<{ mayCatalogue: boolean }>(await as(ID.awarder, 'operation:get_awards', { operationId: OP.done })).mayCatalogue).toBe(false);
        expect(dataOf<{ mayCatalogue: boolean }>(await as(ID.catalogue, 'operation:get_awards', { operationId: OP.done })).mayCatalogue).toBe(true);
    });

    it('A value or ribbon out of shape is refused in words; a large whole number is not', async () => {
        const neg = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ value: -1 }) }));
        expect(neg.body?.message).toBe(AWARD_WORDS.value);
        const frac = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ value: 1.5 }) }));
        expect(frac.body?.message).toBe(AWARD_WORDS.value);
        const gold = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ ribbon: 'gold' }) }));
        expect(gold.body?.message).toBe(AWARD_WORDS.ribbon);
        const big = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ value: 1_000_001 }) }));
        expect(big.statusCode, JSON.stringify(big.body)).toBe(200);
    });

    it('both or neither of a pick and a make: refused in words', async () => {
        const both = await as(ID.awarder, 'operation:issue_awards', ISSUE({ make: MAKE() }));
        expect(both.body?.message).toBe(AWARD_WORDS.pickAward);
        const neither = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined }));
        expect(neither.body?.message).toBe(AWARD_WORDS.pickAward);
    });
});

describe('every client-supplied key is asserted in org', () => {
    it("another org's commendation: the cross-org denial, audited, nothing written", async () => {
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: COMM.foreign }));
        expect(res.statusCode).not.toBe(200);
        expect(res.body?.message).toBe('Commendation does not belong to this organization.');
        expect(awards()).toEqual([]);
        expect(world.audits.some((a) => a.event === 'authz.cross_org.denied')).toBe(true);
    });

    it("another operation's nomination, or another org's: denied before anything is written", async () => {
        world.fake.tables.operation_award_nominations.push(
            nomination({ id: '90000000-0000-4000-8000-0000000000a1', operation_id: OP.other }),
            nomination({ id: '90000000-0000-4000-8000-0000000000a2', organization_id: ALLY }),
        );
        for (const id of ['90000000-0000-4000-8000-0000000000a1', '90000000-0000-4000-8000-0000000000a2', 'not-a-uuid']) {
            const issue = await as(ID.awarder, 'operation:issue_awards', ISSUE({ nominationIds: [id] }));
            expect(issue.statusCode, id).not.toBe(200);
            expect(issue.body?.message).toBe(AWARD_WORDS.nominationGone);
        }
        expect(awards()).toEqual([]);
        expect(nominations().every((n) => n.state === 'open')).toBe(true);
    });
});

describe('nominations close after the award', () => {
    const A = '90000000-0000-4000-8000-0000000000b1';
    const B = '90000000-0000-4000-8000-0000000000b2';
    beforeEach(() => {
        world.fake.tables.operation_award_nominations.push(
            nomination({ id: A, member_id: ID.flew1 }),
            nomination({ id: B, member_id: ID.flew2 }),
        );
    });

    it('the ones this press answered close as issued, by the presser; one for a member not awarded stays open', async () => {
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1], nominationIds: [A, B] }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ awarded: 1, nominationsClosed: 1, nominationsLeftOpen: false });
        const byId = Object.fromEntries(nominations().map((n) => [n.id, n]));
        expect(byId[A]).toMatchObject({ state: 'issued', decided_by: ID.awarder });
        expect(byId[A].decided_at).toBeTruthy();
        expect(byId[B]).toMatchObject({ state: 'open', decided_by: null });
    });

    it('a failed close leaves them droppable and the award stands, said in the answer', async () => {
        world.fake.faults['operation_award_nominations:update'] = { code: 'XX000', message: 'boom' };
        const res = await as(ID.awarder, 'operation:issue_awards', ISSUE({ memberIds: [ID.flew1], nominationIds: [A] }));
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(dataOf(res)).toMatchObject({ awarded: 1, nominationsClosed: 0, nominationsLeftOpen: true });
        expect(awards()).toHaveLength(1);
        delete world.fake.faults['operation_award_nominations:update'];
        const drop = await as(ID.awarder, 'operation:drop_nomination', { operationId: OP.done, nominationId: A });
        expect(dataOf(drop)).toEqual({ dropped: true });
    });
});

describe('the value is stamped at award by every writer, through one helper', () => {
    it('admin:award_commendation and admin:bulk_grant_commendation stamp the catalogue value too; a later catalogue edit never re-values the past', async () => {
        const one = await as(ID.catalogue, 'admin:award_commendation', { targetUserId: ID.flew1, commendationId: COMM.catalogue, reason: 'Single.' });
        expect(one.statusCode, JSON.stringify(one.body)).toBe(200);
        const bulk = await as(ID.catalogue, 'admin:bulk_grant_commendation', { targetUserIds: [ID.flew2], commendationId: COMM.catalogue, reason: 'Bulk.' });
        expect(bulk.statusCode, JSON.stringify(bulk.body)).toBe(200);
        expect(awards().map((a) => [a.user_id, a.reputation_value, a.operation_uuid ?? null])).toEqual([[ID.flew1, 5, null], [ID.flew2, 5, null]]);
        const edit = await as(ID.catalogue, 'admin:update_commendation', { commendData: { id: COMM.catalogue, name: 'Rescue Star', reputationValue: 50, ribbon: 'info' } });
        expect(edit.statusCode, JSON.stringify(edit.body)).toBe(200);
        expect(world.fake.tables.commendations.find((c) => c.id === COMM.catalogue)).toMatchObject({ reputation_value: 50, ribbon: 'info' });
        expect(awards().map((a) => a.reputation_value)).toEqual([5, 5]);
    });

    it('the catalogue writers refuse a bad value or ribbon in words, and leave the stored ones when the keys are absent', async () => {
        const bad = await as(ID.catalogue, 'admin:update_commendation', { commendData: { id: COMM.catalogue, name: 'Rescue Star', reputationValue: -5 } });
        expect(bad.body?.message).toBe(AWARD_WORDS.value);
        const gold = await as(ID.catalogue, 'admin:add_commendation', { commendData: { name: 'New', ribbon: 'gold' } });
        expect(gold.body?.message).toBe(AWARD_WORDS.ribbon);
        const plain = await as(ID.catalogue, 'admin:update_commendation', { commendData: { id: COMM.catalogue, name: 'Renamed' } });
        expect(plain.statusCode).toBe(200);
        expect(world.fake.tables.commendations.find((c) => c.id === COMM.catalogue)).toMatchObject({ name: 'Renamed', reputation_value: 5, ribbon: 'ok' });
    });

    it('admin:list_commendation_values: the config permission alone reads it, with what each is worth', async () => {
        expect((await as(ID.awarder, 'admin:list_commendation_values')).statusCode).toBe(403);
        const res = await as(ID.catalogue, 'admin:list_commendation_values');
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const rows = dataOf<Array<Record<string, unknown>>>(res);
        expect(rows.find((r) => r.id === COMM.catalogue)).toEqual({ id: COMM.catalogue, name: 'Rescue Star', reputationValue: 5, ribbon: 'ok', catalogued: true });
        expect(rows.some((r) => r.id === COMM.foreign)).toBe(false);
    });
});

describe('one notice path', () => {
    it('one notify() for one press, to those awarded, generic: no amount, no citation, no operation', async () => {
        await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ value: 73317331 }) }));
        expect(world.notifies).toHaveLength(1);
        const n = world.notifies[0];
        expect((n.to as { users: number[] }).users.sort()).toEqual([ID.flew1, ID.flew2].sort());
        const text = JSON.stringify(n);
        expect(text).not.toContain('73317331');
        expect(text).not.toContain('Held the screen under fire');
        expect(text).not.toContain(OP.done);
        expect(n.type).toBe('commendation');
    });

    it('the awards signal is id-only: one operation_update for the act, no value', async () => {
        await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE({ value: 73317331 }) }));
        const signals = world.broadcasts.filter((b) => b.event === 'operation_update');
        expect(signals.length).toBeGreaterThan(0);
        expect(JSON.stringify(world.broadcasts)).not.toContain('73317331');
    });
});

describe('the prefill never names a withheld operation', () => {
    const LINE = 'Held the screen.';
    it('a plain operation offers the nomination\'s words, else its name', async () => {
        world.fake.tables.operation_award_nominations.push(nomination({ member_id: ID.flew1, why: LINE }));
        const res = await as(ID.awarder, 'operation:get_awards', { operationId: OP.done });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const got = dataOf<{ citationPrefill: string; nominations: Array<{ citationPrefill: string; why: string }> }>(res);
        expect(got.citationPrefill).toBe('Operation Thresher.');
        expect(got.nominations[0]).toMatchObject({ why: LINE, citationPrefill: LINE });
    });

    it('a clearance, a marker or a PIN: nothing offered, the operation\'s name nowhere in a prefill, the why still readable', async () => {
        for (const [op, name] of [[OP.classified, 'Black Sky'], [OP.marked, 'Marked Ground'], [OP.pin, 'Hidden Door']] as const) {
            world.fake.tables.operation_award_nominations.push(nomination({ id: `90000000-0000-4000-8000-${op.slice(-12)}`, operation_id: op, member_id: ID.flew1, why: LINE }));
            const res = await as(ID.cleared, 'operation:get_awards', { operationId: op });
            expect(res.statusCode, `${name}: ${JSON.stringify(res.body)}`).toBe(200);
            const got = dataOf<{ citationPrefill: string | null; nominations: Array<{ citationPrefill: string | null; why: string }> }>(res);
            expect(got.citationPrefill, name).toBeNull();
            expect(got.nominations.map((n) => [n.why, n.citationPrefill])).toEqual([[LINE, null]]);
        }
    });

    it("the answer's award rows carry the commendation's name, and a THIS OP ONLY award reads though the catalogue leaves it out", async () => {
        await as(ID.awarder, 'operation:issue_awards', ISSUE({ commendationId: undefined, make: MAKE() }));
        const got = dataOf<{ catalogue: Array<{ id: number; name: string }>; awards: Array<{ name: string; reputationValue: number }> }>(await as(ID.awarder, 'operation:get_awards', { operationId: OP.done }));
        expect(got.catalogue.map((c) => c.name)).toEqual(['Plain Thanks', 'Rescue Star']);
        expect(got.awards.map((a) => [a.name, a.reputationValue])).toEqual([['Held the Screen', 5], ['Held the Screen', 5]]);
    });
});

describe('Operations switched off', () => {
    it('all four actions and the rail refuse, for a holder of every permission involved', async () => {
        world.opsOn = false;
        for (const [action, payload] of [
            ['operation:issue_awards', ISSUE()],
            ['operation:nominate_award', { operationId: OP.live, targetUserId: ID.flew1, why: 'x' }],
            ['operation:drop_nomination', { operationId: OP.done, nominationId: nomination().id }],
            ['operation:get_awards', { operationId: OP.done }],
        ] as const) {
            const res = await as(ID.cleared, action, payload);
            expect(res.statusCode, action).not.toBe(200);
        }
        expect((await read(ID.catalogue, { subset: 'ops_awards_pending' })).statusCode).not.toBe(200);
        expect(awards()).toEqual([]);
        expect(nominations()).toEqual([]);
    });
});

describe('the nominated are told nothing: a holder nominated by another officer', () => {
    const OWN = '90000000-0000-4000-8000-000000000777';
    const seedOwn = () => {
        world.fake.tables.operation_participants.push(participant(OP.other, ID.awarder));
        world.fake.tables.operation_award_nominations.push(nomination({ id: OWN, operation_id: OP.other, member_id: ID.awarder, why: 'Carried the whole wing.' }));
    };

    it('their own line is not in their debrief read: no words, no nominator. Another holder reads it', async () => {
        seedOwn();
        const own = await as(ID.awarder, 'operation:get_awards', { operationId: OP.other });
        expect(own.statusCode, JSON.stringify(own.body)).toBe(200);
        expect(dataOf<{ nominations: unknown[] }>(own).nominations).toEqual([]);
        expect(JSON.stringify(own.body)).not.toContain('Carried the whole wing.');
        const other = await as(ID.cleared, 'operation:get_awards', { operationId: OP.other });
        expect(dataOf<{ nominations: Array<{ id: string; memberId: number }> }>(other).nominations.map((n) => [n.id, n.memberId])).toEqual([[OWN, ID.awarder]]);
    });

    it('AWARDS PENDING neither lists nor counts it for them: nothing there is theirs to act on. Another holder is counted it', async () => {
        seedOwn();
        expect((await read(ID.awarder, { subset: 'ops_awards_pending' })).body).toEqual({ rows: [], more: false });
        const other = (await read(ID.cleared, { subset: 'ops_awards_pending' })).body as unknown as { rows: Array<{ operationId: string; nominations: number }> };
        expect(other.rows.map((r) => [r.operationId, r.nominations])).toEqual([[OP.other, 1]]);
    });

    it('beside someone else\'s, only theirs is left out, of the list and of the count', async () => {
        seedOwn();
        world.fake.tables.operation_participants.push(participant(OP.other, ID.flew1));
        world.fake.tables.operation_award_nominations.push(nomination({ id: '90000000-0000-4000-8000-000000000778', operation_id: OP.other, member_id: ID.flew1 }));
        const read1 = dataOf<{ nominations: Array<{ memberId: number }> }>(await as(ID.awarder, 'operation:get_awards', { operationId: OP.other }));
        expect(read1.nominations.map((n) => n.memberId)).toEqual([ID.flew1]);
        const rail = (await read(ID.awarder, { subset: 'ops_awards_pending' })).body as unknown as { rows: Array<{ operationId: string; nominations: number }> };
        expect(rail.rows.map((r) => [r.operationId, r.nominations])).toEqual([[OP.other, 1]]);
    });
});

describe('ops_awards_pending: the centre rail', () => {
    const seedOpen = () => world.fake.tables.operation_award_nominations.push(
        nomination({ id: '90000000-0000-4000-8000-0000000000c1', operation_id: OP.done, member_id: ID.flew1 }),
        nomination({ id: '90000000-0000-4000-8000-0000000000c2', operation_id: OP.done, member_id: ID.flew2 }),
        nomination({ id: '90000000-0000-4000-8000-0000000000c3', operation_id: OP.done, member_id: ID.gone }),
        nomination({ id: '90000000-0000-4000-8000-0000000000c4', operation_id: OP.locked, member_id: ID.flew1 }),
        nomination({ id: '90000000-0000-4000-8000-0000000000c5', operation_id: OP.classified, member_id: ID.flew1 }),
        nomination({ id: '90000000-0000-4000-8000-0000000000c6', operation_id: OP.other, member_id: ID.flew1, state: 'dropped', decided_at: 'x' }),
    );

    it('names each open debrief with its live nominations; never a locked one, a closed line or a member gone', async () => {
        seedOpen();
        const res = await read(ID.awarder, { subset: 'ops_awards_pending' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const body = res.body as unknown as { rows: Array<{ operationId: string; nominations: number; name: string }>; more: boolean };
        expect(body.rows.map((r) => [r.operationId, r.nominations, r.name])).toEqual([[OP.done, 2, 'Thresher']]);
        expect(body.more).toBe(false);
    });

    it('an operation the reader may not open is simply absent: the cleared holder reads it', async () => {
        seedOpen();
        const cleared = await read(ID.cleared, { subset: 'ops_awards_pending' });
        const rows = (cleared.body as unknown as { rows: Array<{ operationId: string }> }).rows.map((r) => r.operationId);
        expect(rows.sort()).toEqual([OP.done, OP.classified].sort());
    });

    it('the award permission gates it; a failed read is no list, never an empty one', async () => {
        seedOpen();
        expect((await read(ID.member, { subset: 'ops_awards_pending' })).statusCode).toBe(403);
        expect((await read(ID.managerNoAward, { subset: 'ops_awards_pending' })).statusCode).toBe(403);
        world.fake.faults['operation_award_nominations:select'] = { code: 'XX000', message: 'boom' };
        const failed = await read(ID.awarder, { subset: 'ops_awards_pending' });
        expect(failed.statusCode).toBe(500);
        expect(JSON.stringify(failed.body)).not.toContain('"rows"');
    });
});
