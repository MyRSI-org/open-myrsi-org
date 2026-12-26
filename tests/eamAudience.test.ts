// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Who an emergency message reaches: "everyone who gets them now", minus Clients by the system
// Client ROLE ID, minus the actively banned.
//   - lib/db/permissionHolders.ts rolesHoldingPermission is the role half of usersHoldingPermission,
//     exported: the Client role out by its id (a role that DRIFTED into the receive grant included),
//     a permissionless role merely NAMED "Commander" out, a custom role holding one staff view
//     permission in, the implication ladder honoured (academy:manage reaches academy:instruct);
//   - its answer agrees, role by role, with the client's own rule (lib/eam.ts canReceiveEam over the
//     role's grants), the Client role aside;
//   - a saturated walk or a failed read fails closed (eamAudienceRoles: nothing is sent on a guess);
//   - the snapshot is taken from role ids, so it has no 1,000-row or 2,000-holder cap: 1,500
//     members all get a row; past EAM_RECIPIENT_CAP the excess is counted, exactly, and said.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input) };
});
vi.mock('../lib/discord.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/discord.js')>();
    return { ...actual, sendDiscordChannelMessage: async () => ({ messageId: '300000000000000001' }), editDiscordChannelMessage: async () => ({ ok: true }), listGuildChannels: async () => h.x.guildChannels };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => 'bot-token' }));

const { rolesHoldingPermission, usersHoldingPermission, HolderLookupUnavailable } = await import('../lib/db/permissionHolders');
const { eamAudienceRoles, sendEam, EamAudienceUnavailable } = await import('../lib/db/eam');
const { EAM_RECEIVE_GRANTS, EAM_RECEIVE_PERMISSION, EAM_RECIPIENT_CAP, canReceiveEam } = await import('../lib/eam');
const { freshHarness, seedOrg, recipientsOf, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG, PERMISSIONS, member } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const anyOf = { anyOf: EAM_RECEIVE_GRANTS };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
});
afterEach(() => { vi.useRealTimers(); });

describe('the role half (rolesHoldingPermission)', () => {
    it('the receive set: the Client role out by its id, a role merely named Commander out, a one-permission custom role and the ladder in', async () => {
        await expect(rolesHoldingPermission(ORG, EAM_RECEIVE_PERMISSION, { match: anyOf })).resolves.toEqual({ roleIds: [12, 13, 14, 15, 17], saturated: false });
        // The Client role (11) holds the grant by drift; only excludeClients: false brings it back.
        await expect(rolesHoldingPermission(ORG, EAM_RECEIVE_PERMISSION, { match: anyOf, excludeClients: false })).resolves.toEqual({ roleIds: [11, 12, 13, 14, 15, 17], saturated: false });
        await expect(eamAudienceRoles(ORG)).resolves.toEqual([12, 13, 14, 15, 17]);
    });

    it('agrees, role by role, with the client\'s own rule (canReceiveEam over the role\'s grants)', async () => {
        const nameOf = new Map(PERMISSIONS.map((p) => [p.id, String(p.name)]));
        const grants = (roleId: unknown) => h.db.tables.role_permissions.filter((g) => g.role_id === roleId).map((g) => nameOf.get(Number(g.permission_id)) ?? '');
        const walk = new Set(await eamAudienceRoles(ORG));
        for (const role of h.db.tables.roles.filter((r) => r.organization_id === ORG)) {
            const expected = role.id !== 11 && canReceiveEam(grants(role.id));
            expect(walk.has(Number(role.id)), String(role.name)).toBe(expected);
        }
    });

    it('never names another org\'s role', async () => {
        const ids = await eamAudienceRoles(ORG);
        const otherOrgRoles = h.db.tables.roles.filter((r) => r.organization_id === OTHER_ORG).map((r) => r.id);
        expect(ids.filter((id) => otherOrgRoles.includes(id))).toEqual([]);
        await expect(eamAudienceRoles(OTHER_ORG)).resolves.toEqual([21]);
    });

    it('the system Admin role is added only when asked, as usersHoldingPermission always did', async () => {
        const plain = await rolesHoldingPermission(ORG, 'radio:manage');
        expect(plain.roleIds).toEqual([13]);
        expect((await rolesHoldingPermission(ORG, 'radio:manage', { includeSystemAdminRole: true })).roleIds).toEqual([13, 14]);
    });

    it('usersHoldingPermission resolves its members from exactly this answer', async () => {
        const { ids } = await usersHoldingPermission(ORG, EAM_RECEIVE_PERMISSION, { match: anyOf });
        const roles = new Set((await rolesHoldingPermission(ORG, EAM_RECEIVE_PERMISSION, { match: anyOf })).roleIds);
        const expected = h.db.tables.users.filter((u) => u.organization_id === ORG && u.deleted_at === null && roles.has(Number(u.role_id))).map((u) => u.id);
        expect(ids).toEqual(expected);
    });

    it('a saturated walk (more roles than one read holds) says so, and the EAM fails closed on it', async () => {
        for (let i = 0; i < 500; i++) h.db.tables.roles.push({ id: 1000 + i, organization_id: ORG, name: `R${i}`, is_system: false });
        await expect(rolesHoldingPermission(ORG, EAM_RECEIVE_PERMISSION, { match: anyOf })).resolves.toMatchObject({ saturated: true });
        await expect(eamAudienceRoles(ORG)).rejects.toBeInstanceOf(EamAudienceUnavailable);
    });

    it('an org with 150 rank roles carrying the Member defaults still sends: the walk reads every grant (2,550 rows), never saturates on them', async () => {
        const { MEMBER_DEFAULT_PERMS } = await import('../lib/db/seeder');
        const receive = (MEMBER_DEFAULT_PERMS as readonly string[]).filter((p) => EAM_RECEIVE_GRANTS.includes(p));
        expect(receive.length).toBeGreaterThanOrEqual(15);
        const idOf = new Map(h.db.tables.permissions.map((p) => [String(p.name), Number(p.id)]));
        let next = 900;
        for (const name of receive) if (!idOf.has(name)) { h.db.tables.permissions.push({ id: next, name }); idOf.set(name, next++); }
        const ranks: number[] = [];
        for (let i = 0; i < 150; i++) {
            const roleId = 3000 + i;
            ranks.push(roleId);
            h.db.tables.roles.push({ id: roleId, organization_id: ORG, name: `Rank ${i}`, is_system: false });
            for (const name of receive) h.db.tables.role_permissions.push({ role_id: roleId, permission_id: idOf.get(name) });
        }
        h.db.tables.users.push(member(4_999, 3149, 'Last rank'));
        expect(150 * receive.length).toBeGreaterThan(2000);
        const roles = await eamAudienceRoles(ORG);
        expect(roles).toEqual(expect.arrayContaining(ranks));
        expect(roles).not.toContain(11);
        const out = await sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB.', requestId: rid(1) });
        expect(recipientsOf(h.db, out.eamId).map((r) => r.user_id)).toContain(4_999);
    });

    it('more satisfying names than one catalogue read returns (50) is saturated, never a silent cut', async () => {
        const many = { anyOf: Array.from({ length: 51 }, (_, i) => `x:perm_${i}`) };
        await expect(rolesHoldingPermission(ORG, 'x:perm_0', { match: many })).resolves.toMatchObject({ saturated: true });
        // The receive set itself sits well inside one read.
        expect(EAM_RECEIVE_GRANTS.length).toBeLessThanOrEqual(50);
    });

    it('a failed read throws, and the EAM fails closed on it', async () => {
        h.db.fail = (c) => (c.table === 'permissions' ? { code: 'PGRST000', message: 'x' } : null);
        await expect(rolesHoldingPermission(ORG, EAM_RECEIVE_PERMISSION, { match: anyOf })).rejects.toBeInstanceOf(HolderLookupUnavailable);
        await expect(eamAudienceRoles(ORG)).rejects.toThrow("Couldn't work out who gets it. Nothing was sent.");
    });

    it('a Client role that cannot be placed fails the EAM closed: nothing is sent to a drifted Client on a guess', async () => {
        // getSystemRoles' own two reads fail (it swallows them and places no Client); the walk's
        // reads of the same table work, so without the guard the drifted Client role (11) stays in.
        h.db.fail = (c) => (c.table === 'roles' && typeof c.columns === 'string' && c.columns.includes('is_system') ? { code: 'PGRST000', message: 'x' } : null);
        await expect(eamAudienceRoles(ORG)).rejects.toBeInstanceOf(EamAudienceUnavailable);
        await expect(sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB.', requestId: rid(1) })).rejects.toThrow("Couldn't work out who gets it. Nothing was sent.");
        expect(h.db.tables.eam_messages).toHaveLength(0);
        expect(h.x.notified).toHaveLength(0);
        // Every caller fails closed on it now, not the EAM alone.
        await expect(rolesHoldingPermission(ORG, EAM_RECEIVE_PERMISSION, { match: anyOf })).rejects.toBeInstanceOf(HolderLookupUnavailable);
        await expect(rolesHoldingPermission(ORG, EAM_RECEIVE_PERMISSION, { match: anyOf, excludeClients: false })).resolves.toMatchObject({ saturated: false });
    });

    it('throws without an org', async () => {
        await expect(rolesHoldingPermission('', EAM_RECEIVE_PERMISSION)).rejects.toThrow(/organizationId is required/);
        await expect(eamAudienceRoles('')).rejects.toThrow(/organizationId is required/);
    });
});

describe('the snapshot has no member cap below EAM_RECIPIENT_CAP', () => {
    it('1,500 members all get a row (no 1,000-row, no 2,000-holder cut)', async () => {
        for (let i = 100; i < 1600; i++) h.db.tables.users.push(member(i, 12, `M${i}`));
        const out = await sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB.', requestId: rid(1) });
        expect(out.recipients).toBe(10 + 1500);
        expect(out.overCap).toBe(0);
        expect(recipientsOf(h.db, out.eamId)).toHaveLength(10 + 1500 + 1);
    });

    it('past the cap the excess is counted exactly, and said', async () => {
        const extra = EAM_RECIPIENT_CAP - 10 + 7;
        for (let i = 0; i < extra; i++) h.db.tables.users.push(member(100_000 + i, 12, `M${i}`));
        const out = await sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB.', requestId: rid(1) });
        expect(out.recipients).toBe(EAM_RECIPIENT_CAP);
        expect(out.overCap).toBe(7);
        expect(recipientsOf(h.db, out.eamId)).toHaveLength(EAM_RECIPIENT_CAP + 1);
        // 200 a notify() call, all of them told.
        const told = h.x.notified.flatMap((c) => (c.input.to as { users: number[] }).users);
        expect(told).toHaveLength(EAM_RECIPIENT_CAP);
    }, timeBudget(30_000));
});
