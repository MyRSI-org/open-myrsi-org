// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The live relay's batched members read. The session read (getUserById) falls back to the list select when its select
// fails (the deploy-order case its comment names); the re-judging's read does the same, so a member the door admits is
// one re-judging can read: a member moved to the Client role is read as one and loses staff signals, instead of every
// org stream holding for ever. It still answers only this org's members, and a read that fails both ways throws (the
// pass holds).
//
// The members are read lean (lib/sessionUser.ts). A chunk of LIVE_RECHECK_ROLES_APART_AT members or more is read with no role
// embed and its roles' grants once per role, this org's alone, fresh in that chunk (a member whose role is not answered is left
// out, as roles!inner leaves them out); a smaller chunk is one read, the session select itself.
//
// Mutation-proved: the fallback removed (the lean select's failure throws: the fallback case goes red); the roles read's org
// scope removed; the roles!inner rule removed (the member on another org's role is answered).
// =============================================================================

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const h = vi.hoisted(() => ({
    selects: [] as string[],
    filters: [] as Array<[string, string, unknown]>,
    ins: [] as Array<[string, string, unknown[]]>,
    nulls: [] as string[],
    /** Whether a read fails: a lean members select, the list one (it names the commendations), the roles. */
    failLean: false,
    failList: false,
    failRoles: false,
    rows: [] as Array<Record<string, unknown>>,
    roles: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/db/clearanceLapse.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    lapseClearanceRows: async (rows: unknown[]) => rows,
}));
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const from = (table: string) => {
        let select = '';
        const eqs: Array<[string, unknown]> = [];
        const inn: Record<string, unknown[]> = {};
        const chain: any = {
            select: (sel: string) => { select = sel; h.selects.push(`${table}: ${sel}`); return chain; },
            eq: (col: string, v: unknown) => { eqs.push([col, v]); h.filters.push([table, col, v]); return chain; },
            is: (col: string, v: unknown) => { if (v === null) h.nulls.push(col); return chain; },
            in: (col: string, v: unknown[]) => { inn[col] = v; h.ins.push([table, col, v]); return chain; },
            order: () => chain,
            limit: () => chain,
            then: (resolve: (r: unknown) => void) => {
                const fail = { data: null, error: { code: '42703', message: 'column does not exist' } };
                if (table === 'roles') {
                    if (h.failRoles) return resolve(fail);
                    const org = eqs.find(([c]) => c === 'organization_id')?.[1];
                    return resolve({ data: h.roles.filter((r) => (org === undefined || r.organization_id === org) && (inn.id ?? []).includes(r.id)), error: null });
                }
                const list = select.includes('commendations');
                if ((list && h.failList) || (!list && h.failLean)) return resolve(fail);
                // `.is(col, null)` as PostgREST applies it, for the one column this file's rows carry; a select's roles!inner
                // embed answers only members whose role it finds.
                let rows = h.nulls.includes('deleted_at') ? h.rows.filter((r) => r.deleted_at === null) : h.rows;
                if (select.includes('role:roles!inner')) {
                    rows = rows.flatMap((r) => {
                        const role = h.roles.find((x) => x.id === r.role_id);
                        return role ? [{ ...r, role }] : [];
                    });
                }
                return resolve({ data: rows, error: null });
            },
        };
        return chain;
    };
    return { ...actual, supabase: { from } };
});

const { getMembersForLiveRecheck, LIVE_RECHECK_ROLES_APART_AT } = await import('../lib/db/users');

const row = (id: number, roleId: number, org = ORG) => ({
    id, organization_id: org, role_id: roleId, name: `m${id}`, discord_id: `30000000000000000${id}`, tokens_valid_from: null,
    deleted_at: null, departed_at: null,
});
const role = (id: number, perms: string[], org = ORG) => ({
    id, organization_id: org, name: id === 9 ? 'Client' : 'Member', description: null, role_permissions: perms.map(name => ({ permission: { name } })),
});

beforeEach(() => {
    h.selects = [];
    h.filters = [];
    h.ins = [];
    h.nulls = [];
    h.failLean = false;
    h.failList = false;
    h.failRoles = false;
    h.rows = [];
    h.roles = [];
});

describe('getMembersForLiveRecheck', () => {
    /** `n` members from id 1, on the roles given in turn. */
    const many = (n: number, roleIds: number[]) => Array.from({ length: n }, (_, i) => row(i + 1, roleIds[i % roleIds.length]));
    const apart = (n = LIVE_RECHECK_ROLES_APART_AT) => Array.from({ length: n }, (_, i) => i + 1);

    it('a few members: ONE read, the lean session select with its role embedded, none of the record\'s embeds', async () => {
        h.rows = [row(1, 2), row(2, 4)];
        h.roles = [role(2, ['hr:view']), role(4, ['operations:view'])];
        const out = await getMembersForLiveRecheck(ORG, [1, 2]);
        expect(h.selects).toHaveLength(1);
        expect(h.selects[0]).toContain('role:roles!inner');
        expect(h.selects[0]).not.toContain('conductRecord');
        expect(h.selects[0]).not.toContain('commendations');
        expect(h.selects[0]).toContain('limiting_markers');
        expect(out.get(1)?.permissions).toContain('hr:view');
        expect(out.get(2)?.permissions).toContain('operations:view');
    });

    it('a chunk of LIVE_RECHECK_ROLES_APART_AT or more: the members with no role, then their roles once per role, this org\'s', async () => {
        h.rows = many(LIVE_RECHECK_ROLES_APART_AT, [2, 2, 4]);
        h.roles = [role(2, ['hr:view']), role(4, ['operations:view'])];
        const out = await getMembersForLiveRecheck(ORG, apart());
        expect(h.selects).toHaveLength(2);
        const [members, roles] = h.selects;
        expect(members.startsWith('users: ')).toBe(true);
        expect(members).not.toContain('role:roles');
        expect(members).not.toContain('conductRecord');
        expect(members).not.toContain('certifications');
        expect(members).toContain('limiting_markers');
        expect(roles.startsWith('roles: ')).toBe(true);
        expect(roles).toContain('role_permissions(permission:permissions(name))');
        // Once per role: the two roles named, once each.
        expect(h.ins.filter(([t]) => t === 'roles')).toEqual([['roles', 'id', [2, 4]]]);
        // Org-scoped on both reads.
        expect(h.filters.filter(([, c]) => c === 'organization_id').map(([t, , v]) => [t, v])).toEqual([['users', ORG], ['roles', ORG]]);
        expect(out.size).toBe(LIVE_RECHECK_ROLES_APART_AT);
        expect(out.get(1)?.roleId).toBe(2);
        expect(out.get(1)?.permissions).toContain('hr:view');
        expect(out.get(3)?.permissions).toContain('operations:view');
        expect(out.get(3)?.permissions).not.toContain('hr:view');
        // The lean member: the record's own embeds are absent, never an empty list (tests/setup.ts arms a read of one to throw).
        expect(Object.keys(out.get(1)!)).not.toContain('certifications');
        expect(Object.keys(out.get(1)!)).not.toContain('conductRecord');
        expect(() => out.get(1)!.certifications).toThrow(/does not carry/);
    });

    it('read apart, a member whose role the org\'s roles read does not answer is left out, as roles!inner leaves them out', async () => {
        h.rows = [...many(LIVE_RECHECK_ROLES_APART_AT - 1, [2]), row(LIVE_RECHECK_ROLES_APART_AT, 7)];
        h.roles = [role(2, ['hr:view']), role(7, ['hr:view'], OTHER)];
        const out = await getMembersForLiveRecheck(ORG, apart());
        expect(out.size).toBe(LIVE_RECHECK_ROLES_APART_AT - 1);
        expect(out.has(LIVE_RECHECK_ROLES_APART_AT)).toBe(false);
    });

    it('a roles read that fails throws (the pass holds; "could not tell" never ends a stream)', async () => {
        h.rows = many(LIVE_RECHECK_ROLES_APART_AT, [2]);
        h.roles = [role(2, ['hr:view'])];
        h.failRoles = true;
        await expect(getMembersForLiveRecheck(ORG, apart())).rejects.toThrow(/could not read/);
    });

    it('falls back to the list select when the lean select fails, as the session read does: a Client is read as one', async () => {
        h.failLean = true;
        h.rows = [row(1, 9), row(2, 2)];
        h.roles = [role(9, ['hr:view']), role(2, ['hr:view'])];
        const out = await getMembersForLiveRecheck(ORG, [1, 2]);
        expect(h.selects).toHaveLength(2);
        expect(h.selects[0]).not.toContain('commendations');
        expect(h.selects[1]).toContain('commendations');
        expect(h.selects[1]).toContain('role:roles!inner');
        expect(out.get(1)?.roleId).toBe(9);
        expect(out.get(2)?.permissions).toContain('hr:view');
        // Org-scoped on both reads.
        expect(h.filters.filter(([, c]) => c === 'organization_id').map(([, , v]) => v)).toEqual([ORG, ORG]);
    });

    it('the fallback still answers only this org\'s members', async () => {
        h.failLean = true;
        h.rows = [row(1, 2), row(3, 2, OTHER)];
        h.roles = [role(2, [])];
        const out = await getMembersForLiveRecheck(ORG, [1, 3]);
        expect([...out.keys()]).toEqual([1]);
    });

    it('a read that fails both ways throws (the pass holds; "could not tell" never ends a stream)', async () => {
        h.failLean = true;
        h.failList = true;
        await expect(getMembersForLiveRecheck(ORG, [1])).rejects.toThrow(/could not read/);
    });

    // Security stage 3 LOW 7: the session read leaves a member carrying the deleted mark out (gone at every door), and re-judging
    // reads members as the session read does, so a member deleted without the cut-off stamp is absent at the next pass and the
    // stream ends (lib/live/recheck.ts judgeMember: absent is "end"), staff signals with it. Kill: drop the deleted_at filter.
    it('a member carrying the deleted mark is left out, on the lean select (both shapes) and on the fallback', async () => {
        h.rows = [...many(LIVE_RECHECK_ROLES_APART_AT - 1, [2]), { ...row(LIVE_RECHECK_ROLES_APART_AT, 2), deleted_at: '2026-11-28T09:00:00Z' }];
        h.roles = [role(2, ['hr:view'])];
        expect((await getMembersForLiveRecheck(ORG, apart())).has(LIVE_RECHECK_ROLES_APART_AT)).toBe(false);
        h.nulls = [];
        h.rows = [row(1, 2), { ...row(2, 2), deleted_at: '2026-11-28T09:00:00Z' }];
        expect([...(await getMembersForLiveRecheck(ORG, [1, 2])).keys()]).toEqual([1]);
        h.nulls = [];
        h.failLean = true;
        expect([...(await getMembersForLiveRecheck(ORG, [1, 2])).keys()]).toEqual([1]);
    });

    it('fails closed without an org', async () => {
        await expect(getMembersForLiveRecheck('', [1])).rejects.toThrow(/organizationId is required/);
    });
});
