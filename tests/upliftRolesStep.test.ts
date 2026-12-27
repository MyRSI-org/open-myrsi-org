// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    rolesStep, countEmergencySenders, censusOffices, systemAdminRoleId, systemClientRoleId, emergencySendersNotice, officeCensusLines,
    emergencySendersTitle, EMERGENCY_SENDERS_BODY, EMERGENCY_PERMISSION, ROLES_AUDIENCE, ROLES_LINK_LABEL,
    ROLES_SETTING_PLACE, EAM_PERMISSION_LABEL,
} from '../lib/db/uplift/steps/roles';
import { readExactly, READ_PAGE_SIZE } from '../lib/db/uplift/reads';
import type { RoleRow } from '../lib/db/uplift/steps/roles';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift, formatUpliftReport } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg } from '../lib/db/uplift/types';
import {
    releaseNoticeDraftProblems, releaseNoticeTagReach, RELEASE_NOTICE_TITLE_MAX, RELEASE_NOTICE_BODY_MAX,
} from '../lib/releaseNotices';
import { grantsSatisfying } from '../lib/permissionHolders';
import { makeRowStore, orgRow, systemRoleRows } from './fixtures/upliftRowStore';
import type { Row } from './fixtures/upliftRowStore';

// =============================================================================
// The first-run report as an uplift step (lib/db/uplift/steps/roles.ts).
// =============================================================================
// Who could send the emergency alert when v16 arrived: live members whose ROLE holds
// admin:broadcast:eam, minus the actively banned — the gate's answer, frozen — written for the
// people who edit roles only when someone outside the system Admin role could send it. Plus the
// operator's office census in the report. FYI only; reads exact; never presence.

const ORG = '00000000-0000-4000-8000-0000000000e1';
const OTHER = '00000000-0000-4000-8000-0000000000e2';
const org: UpliftOrg = { id: ORG, slug: 'roles-org', name: 'Roles Org', suspended: false };

const EAM = 900;
const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2999-01-01T00:00:00.000Z';

const user = (id: number, organizationId: string, roleId: number, over: Row = {}): Row =>
    ({ id, organization_id: organizationId, role_id: roleId, deleted_at: null, ...over });
const ban = (id: number, organizationId: string, userId: number | null, over: Row = {}): Row =>
    ({ id, organization_id: organizationId, user_id: userId, discord_id: null, expires_at: null, lifted_at: null, ...over });

/**
 * ORG: Client 11 · Member 12 · Dispatcher 13 · Admin 14 (the seeded slots) + a custom 15.
 * Dispatcher and Admin hold the alert. Holders: 101 102 (live), 103 (deleted), 104 (banned for good),
 * 105 (ban expired), 106 (ban lifted), 109 (banned until later), 107 (Admin). 108 is a Member.
 * OTHER holds it too, with its own members and a ban naming ORG's 101 — none of it may count.
 */
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'roles-org')],
    permissions: [
        { id: EAM, name: EMERGENCY_PERMISSION },
        { id: 901, name: 'admin:config:roles' },
        { id: 902, name: 'gov:elected_official' },
        { id: 903, name: 'gov:manage' },
    ],
    roles: [
        ...systemRoleRows(ORG, 11),
        { id: 15, organization_id: ORG, name: 'Officer', is_system: false },
        ...systemRoleRows(OTHER, 21),
    ],
    role_permissions: [
        { role_id: 13, permission_id: EAM }, { role_id: 14, permission_id: EAM }, { role_id: 14, permission_id: 901 },
        { role_id: 23, permission_id: EAM }, { role_id: 24, permission_id: EAM },
    ],
    users: [
        user(101, ORG, 13), user(102, ORG, 13), user(103, ORG, 13, { deleted_at: PAST }), user(104, ORG, 13),
        user(105, ORG, 13), user(106, ORG, 13), user(107, ORG, 14), user(108, ORG, 12), user(109, ORG, 13),
        user(201, OTHER, 23), user(202, OTHER, 24),
    ],
    organization_bans: [
        ban(1, ORG, 104),
        ban(2, ORG, 105, { expires_at: PAST }),
        ban(3, ORG, 106, { lifted_at: PAST }),
        ban(4, ORG, 109, { expires_at: FUTURE }),
        ban(5, ORG, 108),
        ban(6, ORG, null, { discord_id: '123' }),
        ban(7, OTHER, 101),
    ],
    government_positions: [],
    government_position_holders: [],
    release_notices: [],
    notifications: [],
});

const planWith = async (tables: Record<string, Row[]>) => {
    const store = makeRowStore(tables);
    const out = await rolesStep.plan({ org, db: guardDb(store.client, 'read', 'test') });
    return { out, store };
};

describe('who could send the emergency alert — the gate\'s answer, frozen', () => {
    it('counts live, not-actively-banned members whose role holds it: 5 here, and writes the notice', async () => {
        const { out } = await planWith(seed());
        expect(out.notices).toEqual([{
            module: 'roles', key: 'emergency_senders', priority: 5, audiencePermission: ROLES_AUDIENCE,
            title: '5 people could send an emergency message to every member',
            body: 'To narrow it, remove “Send an emergency message” from a permission set in Admin console › People › Permission sets.',
            link: 'admin', linkLabel: ROLES_LINK_LABEL,
        }]);
        expect(out.carried).toBe(0);
    });

    it('a deleted holder is not counted', async () => {
        const t = seed();
        const before = await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now());
        (t.users.find((u) => u.id === 101) as Row).deleted_at = PAST;
        const after = await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now());
        expect([before.count, after.count]).toEqual([5, 4]);
    });

    it('a Client role that cannot be placed refuses the count, never counted with its holders in', async () => {
        const t = seed();
        t.role_permissions.push({ role_id: 11, permission_id: EAM });
        t.users.push(user(110, ORG, 11));
        // The system Client renamed alone is still placed (by elimination): its drifted holder is left out.
        (t.roles.find((r) => r.id === 11) as Row).name = 'Customers';
        expect((await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now())).count).toBe(5);
        // Beside a renamed Member nothing places it: the census refuses.
        (t.roles.find((r) => r.id === 12) as Row).name = 'Crew';
        await expect(countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now())).rejects.toThrow(/Client role could not be placed/);
    });

    it('an ACTIVE ban (none, or a future expiry, and not lifted) subtracts; an expired or lifted one does not', async () => {
        const count = async (bans: Row[]) => (await countEmergencySenders(
            guardDb(makeRowStore({ ...seed(), organization_bans: bans }).client, 'read', 't'), ORG, Date.now())).count;
        expect(await count([])).toBe(7);
        expect(await count([ban(1, ORG, 101)])).toBe(6);
        expect(await count([ban(1, ORG, 101, { expires_at: FUTURE })])).toBe(6);
        expect(await count([ban(1, ORG, 101, { expires_at: PAST })])).toBe(7);
        expect(await count([ban(1, ORG, 101, { lifted_at: PAST })])).toBe(7);
        // Two ban rows for one member subtract one member.
        expect(await count([ban(1, ORG, 101), ban(2, ORG, 101, { expires_at: FUTURE })])).toBe(6);
        // A ban on someone who does not hold it changes nothing; so does a Discord-only ban.
        expect(await count([ban(1, ORG, 108), ban(2, ORG, null, { discord_id: '9' })])).toBe(7);
    });

    it('another org\'s roles, members and bans never count here', async () => {
        const t = seed();
        t.users.push(user(203, OTHER, 23), user(204, OTHER, 23));
        const r = await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now());
        expect(r).toEqual({ count: 5, outsideAdmin: 4 });
        // OTHER's own answer: its two holders, and the ORG ban naming 101 is not OTHER's.
        const o = await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), OTHER, Date.now());
        expect(o).toEqual({ count: 4, outsideAdmin: 3 });
    });

    it('a role that does not hold it adds nobody; a Client role that drifted into it is NOT counted (broadcast: is Client-denied by role id)', async () => {
        const t = seed();
        t.users.push(user(110, ORG, 11), user(111, ORG, 15));
        expect((await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now())).count).toBe(5);
        t.role_permissions.push({ role_id: 11, permission_id: EAM });
        expect((await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now())).count).toBe(5);
        // …while the same drift onto a role that is not the Client role is counted.
        t.role_permissions.push({ role_id: 15, permission_id: EAM });
        expect((await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now())).count).toBe(6);
    });

    it('one person: the singular words', async () => {
        const t = seed();
        t.users = [user(101, ORG, 13)];
        t.organization_bans = [];
        const { out } = await planWith(t);
        expect(out.notices[0]?.title).toBe('1 person could send an emergency message to every member');
        expect(out.notices[0]?.body).toBe('To narrow it, remove “Send an emergency message” from a permission set in Admin console › People › Permission sets.');
    });
});

describe('written only when someone outside the system Admin role could send it', () => {
    it('only Admins hold it ⇒ no notice', async () => {
        const t = seed();
        t.role_permissions = t.role_permissions.filter((g) => g.role_id !== 13);
        const { out } = await planWith(t);
        expect(out.notices).toEqual([]);
        expect((await countEmergencySenders(guardDb(makeRowStore(t).client, 'read', 't'), ORG, Date.now())))
            .toEqual({ count: 1, outsideAdmin: 0 });
    });

    it('the only outsiders are banned or deleted ⇒ no notice', async () => {
        const t = seed();
        t.users = [user(101, ORG, 13, { deleted_at: PAST }), user(104, ORG, 13), user(107, ORG, 14)];
        t.organization_bans = [ban(1, ORG, 104)];
        const { out } = await planWith(t);
        expect(out.notices).toEqual([]);
    });

    it('nobody holds it, the permission is missing, or the tables are empty ⇒ no notice, no failure', async () => {
        const noGrants = seed();
        noGrants.role_permissions = [];
        expect((await planWith(noGrants)).out.notices).toEqual([]);
        const noPermission = seed();
        noPermission.permissions = noPermission.permissions.filter((p) => p.id !== EAM);
        expect((await planWith(noPermission)).out.notices).toEqual([]);
        const empty = await planWith({});
        expect(empty.out).toEqual({ notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } });
    });

    it('the Admin role is found the way getSystemRoles finds it: by name first, the seed order only beside a placed Client', () => {
        const r = (id: number, name: string, is_system: boolean): RoleRow => ({ id, name, is_system });
        expect(systemAdminRoleId([r(1, 'Client', true), r(2, 'Member', true), r(3, 'Dispatcher', true), r(4, 'Boss', true), r(5, 'Admin', false)])).toBe(4);
        expect(systemAdminRoleId([r(1, 'Client', false), r(2, ' admin ', false), r(3, 'x', false), r(4, 'y', false)])).toBe(2);
        // No Client can be placed and no role is named Admin: no slot, never the fourth role on a guess.
        expect(systemAdminRoleId([r(1, 'a', false), r(2, 'b', false), r(3, 'c', false), r(4, 'd', false)])).toBeNull();
        expect(systemAdminRoleId([r(1, 'a', false), r(2, 'b', false)])).toBeNull();
    });

    it('the seeded four out of id order: the Admin is the role named Admin, never the Client in the fourth slot', () => {
        const r = (id: number, name: string): RoleRow => ({ id, name, is_system: true });
        expect(systemAdminRoleId([r(1, 'Admin'), r(2, 'Member'), r(3, 'Dispatcher'), r(4, 'Client')])).toBe(1);
        expect(systemAdminRoleId([r(1, 'Member'), r(2, 'Dispatcher'), r(3, 'Admin'), r(23, 'Client')])).toBe(3);
    });

    it('the Client role is placed the way getSystemRoles places it: the flag (a renamed one by elimination), never the first role', () => {
        const r = (id: number, name: string, is_system: boolean): RoleRow => ({ id, name, is_system });
        expect(systemClientRoleId([r(1, 'Customers', true), r(2, 'Member', true), r(3, 'Dispatcher', true), r(4, 'Admin', true), r(5, 'Client', false)])).toBe(1);
        // Before the flag a name is no proof beside a set that may be the Client renamed; with only seeded names it is.
        expect(systemClientRoleId([r(1, 'Boss', false), r(2, ' client ', false), r(3, 'x', false)])).toBeNull();
        expect(systemClientRoleId([r(1, 'Admin', false), r(2, ' client ', false), r(3, 'member', false)])).toBe(2);
        expect(systemClientRoleId([r(7, 'a', false), r(8, 'b', false)])).toBeNull();
        expect(systemClientRoleId([r(1, 'Admin', true), r(2, 'Member', true), r(3, 'Customers', true), r(4, 'Dispatcher', true)])).toBe(3);
        expect(systemClientRoleId([r(1, 'Customers', true), r(2, 'Crew', true), r(3, 'Dispatcher', true), r(4, 'Admin', true)])).toBeNull();
        expect(systemClientRoleId([])).toBeNull();
    });

    it('an org whose Admin role cannot be identified: every sender is "outside" it', async () => {
        const t = seed();
        // A Client role by name beside only seeded names (the gate's Client role: getSystemRoles' name fallback), and no Admin.
        t.roles = [{ id: 30, organization_id: ORG, name: 'Client', is_system: false }, { id: 31, organization_id: ORG, name: 'Member', is_system: false }, { id: 32, organization_id: ORG, name: 'Dispatcher', is_system: false }];
        t.role_permissions = [{ role_id: 31, permission_id: EAM }];
        t.users = [user(101, ORG, 31)];
        t.organization_bans = [];
        expect((await planWith(t)).out.notices.map((n) => n.title)).toEqual(['1 person could send an emergency message to every member']);
    });

    it('an Admin role found by NAME (fewer than four system roles) still counts as the Admin role', async () => {
        const t = seed();
        t.roles = [
            { id: 31, organization_id: ORG, name: 'Client', is_system: false },
            { id: 32, organization_id: ORG, name: 'Admin', is_system: false },
            { id: 33, organization_id: ORG, name: 'Member', is_system: false },
        ];
        t.role_permissions = [{ role_id: 32, permission_id: EAM }];
        t.users = [user(101, ORG, 32)];
        t.organization_bans = [];
        expect((await planWith(t)).out.notices).toEqual([]);
    });
});

describe('the office census — operator only, never a notice', () => {
    const withOffices = (): Record<string, Row[]> => ({
        ...seed(),
        government_positions: [
            { id: 501, organization_id: ORG, permissions_granted: ['gov:manage'] },
            { id: 502, organization_id: ORG, permissions_granted: ['gov:elected_official'] },
            { id: 503, organization_id: ORG, permissions_granted: ['nope:missing', 'gov:elected_official'] },
            { id: 504, organization_id: ORG, permissions_granted: [] },
            { id: 601, organization_id: OTHER, permissions_granted: ['gov:admin', 'nope:other'] },
        ],
        government_position_holders: [
            { id: 1, organization_id: ORG, position_id: 501, user_id: 101, ended_at: null },
            { id: 2, organization_id: ORG, position_id: 502, user_id: 102, ended_at: null },
            { id: 3, organization_id: ORG, position_id: 502, user_id: 103, ended_at: null },   // holder deleted
            { id: 4, organization_id: ORG, position_id: 502, user_id: 108, ended_at: PAST },   // seat ended
            { id: 5, organization_id: ORG, position_id: 504, user_id: 107, ended_at: null },
            { id: 6, organization_id: ORG, position_id: 504, user_id: 107, ended_at: null },   // a duplicate open row
            { id: 7, organization_id: OTHER, position_id: 601, user_id: 201, ended_at: null },
        ],
    });

    it('counts filled offices with a live holder, offices naming a denylisted permission, and offices naming a missing one', async () => {
        const census = await censusOffices(guardDb(makeRowStore(withOffices()).client, 'read', 't'), ORG);
        expect(census).toEqual({ filled: 3, denylisted: 1, unmatched: ['503'] });
        const { out } = await planWith(withOffices());
        expect(out.defaulted).toEqual([
            { what: 'office grants off: 3 filled offices grant nothing', rule: 'D-20' },
            { what: '1 office names a permission no office may grant', rule: 'D-21' },
        ]);
        expect(out.unmatched).toEqual({ count: 1, ids: ['503'] });
        // The census never becomes a notice: the one notice is the emergency alert's.
        expect(out.notices.map((n) => n.key)).toEqual(['emergency_senders']);
    });

    it('no offices ⇒ nothing reported, and the seats are never read', async () => {
        const { out, store } = await planWith(seed());
        expect(out.defaulted).toEqual([]);
        expect(out.unmatched).toEqual({ count: 0, ids: [] });
        expect(store.calls.some((c) => c.table === 'government_position_holders')).toBe(false);
    });

    it('singular words, and the unmatched ids capped at 20 for the report', () => {
        expect(officeCensusLines({ filled: 1, denylisted: 2, unmatched: [] }).defaulted).toEqual([
            { what: 'office grants off: 1 filled office grants nothing', rule: 'D-20' },
            { what: '2 offices name a permission no office may grant', rule: 'D-21' },
        ]);
        const many = Array.from({ length: 25 }, (_, i) => String(i));
        expect(officeCensusLines({ filled: 0, denylisted: 0, unmatched: many }).unmatched).toEqual({ count: 25, ids: many.slice(0, 20) });
    });
});

describe('reads are exact — never a frozen undercount', () => {
    it('more rows than the cap ⇒ the step fails (UpliftStepError), nothing is drafted', async () => {
        const t = seed();
        t.roles = Array.from({ length: 501 }, (_, i) => ({ id: 1000 + i, organization_id: ORG, name: `r${i}`, is_system: false }));
        const p = rolesStep.plan({ org, db: guardDb(makeRowStore(t).client, 'read', 't') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(/the org's roles: 501 rows, more than the 500/);
    });

    it('a server row limit below the rows is paged past: the same answer, read whole', async () => {
        const withOffices = {
            ...seed(),
            government_positions: [
                { id: 501, organization_id: ORG, permissions_granted: ['gov:manage'] },
                { id: 502, organization_id: ORG, permissions_granted: ['gov:elected_official', 'nope:gone'] },
                { id: 503, organization_id: ORG, permissions_granted: [] },
            ],
            government_position_holders: [
                { id: 1, organization_id: ORG, position_id: 501, user_id: 101, ended_at: null },
                { id: 2, organization_id: ORG, position_id: 502, user_id: 102, ended_at: null },
                { id: 3, organization_id: ORG, position_id: 503, user_id: 107, ended_at: null },
            ],
        };
        const whole = await planWith(withOffices);
        const store = makeRowStore(withOffices);
        store.maxRows = 2;   // PostgREST max-rows: trims the response, not the count
        const trimmed = await rolesStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(trimmed).toEqual(whole.out);
        expect(trimmed.notices.map((n) => n.title)).toEqual(['5 people could send an emergency message to every member']);
        expect(trimmed.defaulted.map((d) => d.rule)).toEqual(['D-20', 'D-21']);
        // The roles took three pages of two, each asked by offset.
        expect(store.calls.filter((c) => c.table === 'roles' && !c.head).map((c) => c.range)).toEqual([[0, 4], [2, 4], [4, 4]]);
    });

    it('past 1,000 rows (the default server limit) and under the cap: read whole, never refused', async () => {
        const t = seed();
        // 1,200 active bans on members who do not hold the alert, then one on a holder, last by id.
        for (let i = 0; i < 1_200; i++) {
            t.users.push(user(10_000 + i, ORG, 12));
            t.organization_bans.push(ban(1_000 + i, ORG, 10_000 + i));
        }
        t.organization_bans.push(ban(9_999, ORG, 101));
        const store = makeRowStore(t);
        store.maxRows = 1_000;
        expect(await countEmergencySenders(guardDb(store.client, 'read', 't'), ORG, Date.now())).toEqual({ count: 4, outsideAdmin: 3 });
        for (const c of store.calls.filter((x) => !x.head && x.range)) {
            expect((c.range?.[1] ?? 0) - (c.range?.[0] ?? 0) + 1).toBeLessThanOrEqual(READ_PAGE_SIZE);
        }
    });

    it('rows that go away mid-read fail the step: the pages run out before the count', async () => {
        const store = makeRowStore(seed());
        store.maxRows = 2;
        let pages = 0;
        store.fail = (c) => {
            if (c.table === 'roles' && !c.head && ++pages === 2) store.tables.roles = store.tables.roles.filter((r) => r.id !== 11);
            return null;
        };
        const p = rolesStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(/read 4 of 5 rows of the org's roles — the rows changed while they were read/);
    });

    it('a row added mid-read (the offsets shift, a row comes twice) fails the step: counted again at the end', async () => {
        const store = makeRowStore(seed());
        store.maxRows = 2;
        let pages = 0;
        store.fail = (c) => {
            if (c.table === 'roles' && !c.head && ++pages === 2) store.tables.roles.push({ id: 10, organization_id: ORG, name: 'New', is_system: false });
            return null;
        };
        const p = rolesStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        await expect(p).rejects.toThrow(/read 5 of 5 rows of the org's roles — the rows changed while they were read/);
    });

    it('readExactly on its own: pages by offset under the server limit; one page is not counted twice', async () => {
        const rows = Array.from({ length: 1_234 }, (_, i) => ({ id: i + 1 }));
        const count = vi.fn(async () => ({ count: rows.length, error: null }));
        const asked: Array<[number, number]> = [];
        const page = async (from: number, to: number) => {
            asked.push([from, to]);
            return { data: rows.slice(from, Math.min(to + 1, from + 1_000)), error: null };   // a 1,000-row server limit
        };
        expect(READ_PAGE_SIZE).toBeLessThanOrEqual(1_000);
        expect(await readExactly('the rows', 2_000, count, page)).toEqual(rows);
        expect(asked).toEqual([[0, 499], [500, 999], [1_000, 1_233]]);
        expect(count).toHaveBeenCalledTimes(2);   // once before, once after a read that took more than one page
        count.mockClear();
        expect(await readExactly('the rows', 2_000, async () => ({ count: 3, error: null }), async () => ({ data: rows.slice(0, 3), error: null }))).toHaveLength(3);
        await expect(readExactly('the rows', 1_000, count, page)).rejects.toThrow('the rows: 1234 rows, more than the 1000 this step reads');
        // One page, so no second count: the length alone must refuse a page that came back empty or too long.
        const three = async () => ({ count: 3, error: null });
        await expect(readExactly('the rows', 10, three, async () => ({ data: [], error: null }))).rejects.toThrow('read 0 of 3 rows of the rows');
        await expect(readExactly('the rows', 10, three, async () => ({ data: rows.slice(0, 4), error: null }))).rejects.toThrow('read 4 of 3 rows of the rows');
    });

    it('a read error is the step\'s own failure, with the database error kept as its cause', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'organization_bans' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const p = rolesStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow("could not count the org's active bans");
    });

    it('every helper refuses a missing org before reading anything', async () => {
        const store = makeRowStore(seed());
        const db = guardDb(store.client, 'read', 't');
        await expect(countEmergencySenders(db, '', Date.now())).rejects.toThrow(/organizationId is required/);
        await expect(censusOffices(db, '')).rejects.toThrow(/organizationId is required/);
        await expect(rolesStep.plan({ org: { ...org, id: '' }, db })).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });
});

describe('only ACTIVE bans are read: the server is asked, so expired bans nobody lifted never pile into the read', () => {
    it('more expired, un-lifted bans than the cap: still counted, and none of them read', async () => {
        const t = seed();
        for (let i = 0; i < 2_001; i++) t.organization_bans.push(ban(10_000 + i, ORG, 101, { expires_at: PAST }));
        const store = makeRowStore(t);
        expect(await countEmergencySenders(guardDb(store.client, 'read', 't'), ORG, Date.now())).toEqual({ count: 5, outsideAdmin: 4 });
        const banReads = store.calls.filter((c) => c.table === 'organization_bans');
        expect(banReads.length).toBeGreaterThan(0);
        for (const c of banReads) {
            expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
            expect(c.preds).toContainEqual({ op: 'is', col: 'lifted_at', val: null });
            const active = c.preds.filter((q) => q.col === 'expires_at');
            expect(active.length === 1 && (active[0].op === 'is' ? active[0].val === null : active[0].op === 'gt'), JSON.stringify(c.preds)).toBe(true);
        }
    });

    it('a ban that runs out later still subtracts, one that ran out does not — judged at the step\'s own clock', async () => {
        const now = Date.parse('2026-09-23T12:00:00.000Z');
        const at = (ms: number) => new Date(now + ms).toISOString();
        const count = async (bans: Row[]) => (await countEmergencySenders(
            guardDb(makeRowStore({ ...seed(), organization_bans: bans }).client, 'read', 't'), ORG, now)).count;
        expect(await count([])).toBe(7);
        expect(await count([ban(1, ORG, 101, { expires_at: at(60_000) })])).toBe(6);
        expect(await count([ban(1, ORG, 101, { expires_at: at(-60_000) })])).toBe(7);
        expect(await count([ban(1, ORG, 101, { expires_at: at(0) })])).toBe(7);
    });
});

describe('what it reads', () => {
    it('reads the alert\'s catalogue rows by the ladder\'s names; members only as head counts; no presence, no last-seen; no write', async () => {
        const store = makeRowStore({
            ...seed(),
            government_positions: [{ id: 501, organization_id: ORG, permissions_granted: [] }],
            government_position_holders: [{ id: 1, organization_id: ORG, position_id: 501, user_id: 101, ended_at: null }],
        });
        await rolesStep.plan({ org, db: guardDb(store.client, 'read', 't') });
        expect(store.writes()).toEqual([]);
        const perm = store.calls.find((c) => c.table === 'permissions');
        expect(perm?.preds).toEqual([{ op: 'in', col: 'name', val: grantsSatisfying(EMERGENCY_PERMISSION) }]);
        // Members: the alert's count is head counts only; the census reads ids of office holders, nothing else.
        const users = store.calls.filter((c) => c.table === 'users');
        expect(users.length).toBeGreaterThan(0);
        for (const c of users) expect(c.head || c.columns === 'id', JSON.stringify(c)).toBe(true);
        for (const c of store.calls) {
            expect(`${c.columns} ${c.orders.join(' ')} ${c.preds.map((p) => p.col).join(' ')}`).not.toMatch(/last_active_at|release_seen_version|user_presence/);
            expect(c.table).not.toBe('user_presence');
            if (!c.head) {
                // Every row read is a bounded page, never more than a server's default max-rows.
                const size = c.range ? c.range[1] - c.range[0] + 1 : c.limit;
                expect(size, `${c.table} read has no bound`).not.toBeNull();
                expect(size ?? Infinity, `${c.table} page`).toBeLessThanOrEqual(READ_PAGE_SIZE);
            }
        }
        // Every org-scoped table is read with this org's id.
        for (const c of store.calls.filter((x) => ['roles', 'users', 'organization_bans', 'government_positions', 'government_position_holders'].includes(x.table))) {
            expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        }
    });

    it('owes nobody anything and has no apply()', () => {
        expect(rolesStep.owedSources).toEqual([]);
        expect(rolesStep.apply).toBeUndefined();
        expect(rolesStep).toMatchObject({ id: 'roles.emergency_senders', release: '16.0', module: 'roles', rule: 'D-1042' });
        expect(releaseNoticeTagReach(rolesStep.module)).toEqual({ kind: 'always' });
    });
});

describe('the words', () => {
    it.each([1, 2, 12, 1999])('%i: a valid draft, within the caps, plain, no names; the body is only the action', (n) => {
        const d = emergencySendersNotice({ count: n, outsideAdmin: 1 });
        expect(d).not.toBeNull();
        if (!d) return;
        expect(releaseNoticeDraftProblems(d)).toEqual([]);
        expect(d.title.length).toBeLessThanOrEqual(RELEASE_NOTICE_TITLE_MAX);
        expect(d.body.length).toBeLessThanOrEqual(RELEASE_NOTICE_BODY_MAX);
        expect(d.title).toBe(emergencySendersTitle(n));
        // The title says who and how many; the body does not say it again.
        expect(d.body).toBe(EMERGENCY_SENDERS_BODY);
        expect(d.body).not.toMatch(/\d|could send|v16/);
        expect(`${d.title} ${d.body} ${d.linkLabel ?? ''}`).not.toMatch(/\blease\b|\bspine\b|resolver|\bmodule\b|platform|—|honest|genuinely|simply|\bjust\b/i);
        expect(d.body).toContain(ROLES_SETTING_PLACE);
        expect(d.body).toContain(EAM_PERMISSION_LABEL);
        expect(d.action ?? null).toBeNull();
    });

    it('no notice without a sender outside the Admin role', () => {
        expect(emergencySendersNotice({ count: 0, outsideAdmin: 0 })).toBeNull();
        expect(emergencySendersNotice({ count: 3, outsideAdmin: 0 })).toBeNull();
        expect(emergencySendersTitle(2)).toBe('2 people could send an emergency message to every member');
        expect(EMERGENCY_SENDERS_BODY).toBe('To narrow it, remove “Send an emergency message” from a permission set in Admin console › People › Permission sets.');
    });
});

describe('through the runner', () => {
    it('dry-run shows it, apply writes it once, a re-run writes nothing and reports a changed count as drift', async () => {
        const store = makeRowStore(seed());
        const notify = vi.fn();
        const dry = await runUplift({ mode: 'dry-run', client: store.client, notify, now: () => new Date(0), steps: [rolesStep] });
        expect(dry.orgs[0].steps[0]).toMatchObject({ status: 'ok', notices: { wouldWrite: 1 } });
        expect(store.writes()).toEqual([]);

        await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [rolesStep] });
        expect(store.tables.release_notices.map((r) => [r.module, r.key, r.priority, r.audience_permission, r.title])).toEqual([
            ['roles', 'emergency_senders', 5, 'admin:config:roles', '5 people could send an emergency message to every member'],
        ]);

        // Somebody is banned after release day: the frozen row stands; the difference is drift.
        store.tables.organization_bans.push(ban(99, ORG, 101));
        const again = await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [rolesStep] });
        const s = again.orgs[0].steps[0];
        expect(s.notices).toMatchObject({ written: 0, alreadyPresent: 1 });
        // Only the title carries the count, so only the title drifts.
        expect(s.notices.drift).toEqual([{ module: 'roles', key: 'emergency_senders', fields: ['title'] }]);
        expect(store.tables.release_notices).toHaveLength(1);
        expect(store.tables.release_notices[0].title).toBe('5 people could send an emergency message to every member');
        expect(notify).not.toHaveBeenCalled();
    });

    it('the census reaches the operator\'s report', async () => {
        const store = makeRowStore({
            ...seed(),
            government_positions: [{ id: 501, organization_id: ORG, permissions_granted: ['gov:manage', 'nope:gone'] }],
            government_position_holders: [{ id: 1, organization_id: ORG, position_id: 501, user_id: 101, ended_at: null }],
        });
        const report = await runUplift({ mode: 'dry-run', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [rolesStep] });
        const text = formatUpliftReport(report);
        expect(text).toContain('roles.emergency_senders: ok');
        expect(text).toContain('carried 0 · unmatched 1: 501');
        expect(text).toContain('defaulted: office grants off: 1 filled office grants nothing (D-20); 1 office names a permission no office may grant (D-21)');
    });

    it('a read failure fails this step alone, generically', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'role_permissions' ? { code: '42501', message: 'permission denied for table role_permissions' } : null);
        const report = await runUplift({ mode: 'apply', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [rolesStep] });
        const s = report.orgs[0].steps[0];
        expect(s.status).toBe('failed');
        expect(s.error).toBe("could not count the roles' grants of it (42501)");
        expect(store.tables.release_notices).toEqual([]);
    });
});
