import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, type OfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// What offices carry, read for the console and for one member (lib/db/officeGrantReads.ts)
// =============================================================================
//   readOfficeGrantsEditor   (`gov_office_grants`)        the live offices by branch, what each names, the released list
//                                                          in the catalogue's words; this org only; strict
//   previewOfficeGrantChange (`gov:preview_office_grants`) one office's proposed list in named people: only live
//                                                          non-Client members seated in THAT office, what they would gain
//                                                          beyond their role and lose; ONE 404; validated as the writer
//                                                          is; the delegation rule said before the save; strict
//   readMemberOfficeGrants   (`member_office_grants`)      what reaches ONE member only through an office now; the same
//                                                          set the member's own session carries (resolveActingUser); ONE
//                                                          404 for another org's, departed or Client subject; strict
// The gates (gov:admin / admin:config:roles, the Client belt, Government) are pinned through the real router and
// dispatcher in tests/officeGrantReadsGate.test.ts.

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb,
    sys: {} as Record<string, { id: number; name: string } | undefined>,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async () => undefined,
        getSystemRoles: async () => h.sys,
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: { warn: () => undefined } }));

const { readOfficeGrantsEditor, previewOfficeGrantChange, readMemberOfficeGrants } = await import('../lib/db/officeGrantReads');
const { resolveActingUser } = await import('../lib/db/officeGrants');
const { RenderableDenial } = await import('../lib/errors');
const { GOV_GONE_WORDS } = await import('../lib/governmentReads');
const { OFFICE_GRANT_MAX } = await import('../lib/officeGrants');

const ORG = 'org-1';
const OTHER = 'org-2';
const ROLE = { client: 1, member: 2, officer: 3, admin: 4, other: 9 } as const;
const ADMIN = { id: 7, roleId: ROLE.admin };
const OFFICER = { id: 8, roleId: ROLE.officer };
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const SOON = iso(Date.now() + 30 * 24 * HOUR);

const CATALOGUE: Array<[string, string, string]> = [
    ['qm:manage', 'Run the armoury', 'Quartermaster'],
    ['warehouse:manage', 'Approve withdrawals', 'Warehouse'],
    ['intel:view', 'Read intelligence', 'Intelligence'],
    ['fleet:manage', 'Manage the fleet', 'Fleet'],
    ['admin:config:roles', 'Manage permission sets', 'People'],
    ['gov:elected_official', 'Elected official', 'Government'],
];

function seed(over: Record<string, Row[]> = {}): OfficeGrantsDb {
    h.db = makeOfficeGrantsDb({
        permissions: CATALOGUE.map(([name, description, category], i) => ({ id: i + 1, name, description, category })),
        roles: [
            { id: ROLE.client, organization_id: ORG }, { id: ROLE.member, organization_id: ORG },
            { id: ROLE.officer, organization_id: ORG }, { id: ROLE.admin, organization_id: ORG }, { id: ROLE.other, organization_id: OTHER },
        ],
        role_permissions: [
            { role_id: ROLE.officer, permission_id: 1 },   // qm:manage
            { role_id: ROLE.officer, permission_id: 3 },   // intel:view
            { role_id: ROLE.member, permission_id: 3 },    // intel:view
        ],
        users: [
            { id: 41, organization_id: ORG, name: 'river', display_name: 'River', role_id: ROLE.member, deleted_at: null },
            { id: 42, organization_id: ORG, name: 'sage', display_name: 'Sage', role_id: ROLE.officer, deleted_at: null },
            { id: 43, organization_id: ORG, name: 'client', display_name: 'A Client', role_id: ROLE.client, deleted_at: null },
            { id: 44, organization_id: ORG, name: 'gone', display_name: 'Gone', role_id: ROLE.member, deleted_at: iso(Date.now() - HOUR) },
            { id: 45, organization_id: ORG, name: 'wren', display_name: 'Wren', role_id: ROLE.member, deleted_at: null },
            { id: 90, organization_id: OTHER, name: 'far', display_name: 'Far Away', role_id: ROLE.other, deleted_at: null },
        ],
        government_branches: [
            { id: 1, organization_id: ORG, name: 'Executive', sort_order: 1, archived_at: null },
            { id: 2, organization_id: ORG, name: 'Old Branch', sort_order: 2, archived_at: iso(Date.now() - HOUR) },
            { id: 3, organization_id: OTHER, name: 'Their Branch', sort_order: 0, archived_at: null },
        ],
        government_positions: [
            { id: 10, organization_id: ORG, branch_id: 1, name: 'Quartermaster-General', icon: null, sort_order: 1, archived_at: null, permissions_granted: ['qm:manage', 'gov:elected_official'], fill_method: 'Appointed' },
            { id: 11, organization_id: ORG, branch_id: 1, name: 'Treasurer', icon: null, sort_order: 2, archived_at: null, permissions_granted: ['warehouse:manage'], fill_method: 'Appointed' },
            { id: 12, organization_id: ORG, branch_id: null, name: 'Herald', icon: null, sort_order: 3, archived_at: null, permissions_granted: [], fill_method: 'Elected' },
            { id: 13, organization_id: ORG, branch_id: 1, name: 'Abolished', icon: null, sort_order: 4, archived_at: iso(Date.now() - HOUR), permissions_granted: ['qm:manage'], fill_method: 'Appointed' },
            { id: 14, organization_id: ORG, branch_id: 2, name: 'In an old branch', icon: null, sort_order: 5, archived_at: null, permissions_granted: [], fill_method: 'Appointed' },
            { id: 20, organization_id: OTHER, branch_id: 3, name: 'Their office', icon: null, sort_order: 0, archived_at: null, permissions_granted: ['qm:manage'], fill_method: 'Appointed' },
        ],
        government_position_holders: [
            { id: 100, organization_id: ORG, position_id: 10, user_id: 41, ended_at: null, term_ends_at: SOON },
            { id: 101, organization_id: ORG, position_id: 10, user_id: 42, ended_at: null, term_ends_at: null },
            { id: 102, organization_id: ORG, position_id: 10, user_id: 43, ended_at: null, term_ends_at: null },
            { id: 103, organization_id: ORG, position_id: 10, user_id: 44, ended_at: null, term_ends_at: null },
            { id: 104, organization_id: ORG, position_id: 11, user_id: 41, ended_at: null, term_ends_at: null },
            { id: 105, organization_id: ORG, position_id: 13, user_id: 45, ended_at: null, term_ends_at: null },
            { id: 106, organization_id: ORG, position_id: 11, user_id: 45, ended_at: iso(Date.now() - HOUR), term_ends_at: null },
            { id: 107, organization_id: ORG, position_id: 10, user_id: 45, ended_at: null, term_ends_at: iso(Date.now() - HOUR) },
            { id: 200, organization_id: OTHER, position_id: 20, user_id: 90, ended_at: null, term_ends_at: null },
            // A seat row written under another org that names this org's office and member: never counted.
            { id: 300, organization_id: OTHER, position_id: 11, user_id: 42, ended_at: null, term_ends_at: null },
        ],
        office_grant_policy: [
            { organization_id: ORG, grants_enabled: true, released: ['qm:manage', 'warehouse:manage', 'intel:view'], updated_at: '2026-10-01T00:00:00.000+00:00' },
            { organization_id: OTHER, grants_enabled: true, released: ['fleet:manage'], updated_at: '2026-10-01T00:00:00.000+00:00' },
        ],
        ...over,
    });
    return h.db;
}

beforeEach(() => {
    h.sys = { client: { id: ROLE.client, name: 'Client' }, member: { id: ROLE.member, name: 'Member' }, admin: { id: ROLE.admin, name: 'Admin' } };
    seed();
});

const refusal = async (p: Promise<unknown>) => p.then(() => { throw new Error('expected a refusal'); }, (e: unknown) => e as InstanceType<typeof RenderableDenial>);
const preview = (positionId: unknown, permissions: unknown, actor: { id: number; roleId: number } = ADMIN) =>
    previewOfficeGrantChange({ organizationId: ORG, positionId, permissions, actor });

describe('the office editor’s read (gov_office_grants)', () => {
    it('the live branches and offices of THIS org only, each with what it names (retired names left out), and the released list in the catalogue’s words', async () => {
        const e = await readOfficeGrantsEditor(ORG);
        expect(e.grantsEnabled).toBe(true);
        expect(e.governmentOn).toBe(true);
        expect(e.released).toEqual([
            { name: 'qm:manage', label: 'Run the armoury', category: 'Quartermaster' },
            { name: 'warehouse:manage', label: 'Approve withdrawals', category: 'Warehouse' },
            { name: 'intel:view', label: 'Read intelligence', category: 'Intelligence' },
        ]);
        expect(e.branches.map((b) => b.name)).toEqual(['Executive']);
        expect(e.branches[0].offices.map((o) => [o.id, o.named])).toEqual([[10, ['qm:manage']], [11, ['warehouse:manage']]]);
        expect(e.unbranched.map((o) => o.id)).toEqual([12]);
        // Abolished (13), in an abolished branch (14) and another org's (20) are never listed.
        const all = [...e.branches.flatMap((b) => b.offices), ...e.unbranched].map((o) => o.id);
        expect(all).not.toContain(13);
        expect(all).not.toContain(14);
        expect(all).not.toContain(20);
        expect(e.labels).toEqual({ 'qm:manage': 'Run the armoury', 'warehouse:manage': 'Approve withdrawals' });
        // Every read is this org's.
        for (const c of h.db.reads().filter((r) => ['government_positions', 'government_branches', 'office_grant_policy'].includes(r.table))) {
            expect(c.preds.some((p) => p.col === 'organization_id' && p.val === ORG), c.table).toBe(true);
        }
    });

    it('marks a seat with power: naming a permission makes one (the apex ceiling), an Elected office is one by its powers', async () => {
        const e = await readOfficeGrantsEditor(ORG);
        const by = new Map([...e.branches.flatMap((b) => b.offices), ...e.unbranched].map((o) => [o.id, o]));
        expect([by.get(10)?.apex, by.get(10)?.apexByPowers]).toEqual([true, false]);
        expect([by.get(12)?.apex, by.get(12)?.apexByPowers]).toEqual([true, true]);
    });

    it('a failed read throws (never an empty list for "could not tell")', async () => {
        h.db.fail = (c) => (c.table === 'government_positions' ? { code: '57014', message: 'timeout' } : null);
        await expect(readOfficeGrantsEditor(ORG)).rejects.toThrow();
        h.db.fail = (c) => (c.table === 'permissions' ? { code: '57014', message: 'timeout' } : null);
        await expect(readOfficeGrantsEditor(ORG)).rejects.toThrow();
    });

    it('fails closed with no org', async () => {
        await expect(readOfficeGrantsEditor('')).rejects.toThrow('organizationId is required');
    });
});

describe('one office’s preview (gov:preview_office_grants)', () => {
    it('names the live, non-Client members seated in THAT office whom the change moves, with what they gain and lose', async () => {
        // Adding warehouse:manage to the Quartermaster-General: River already has it through the Treasurer (no gain); Sage gains it.
        const p = await preview(10, ['qm:manage', 'warehouse:manage']);
        expect(p.live).toBe(true);
        expect(p.seated).toBe(2); // River and Sage: never the Client (43), the departed (44) or a lapsed term (45).
        expect(p.members).toEqual([{ userId: 42, name: 'Sage', gains: ['warehouse:manage'], loses: [] }]);
    });

    it('taking a name off: a member whose ROLE holds it loses nothing; one who held it only through this office loses it', async () => {
        const p = await preview(10, []);
        // Sage's role holds qm:manage: nothing moves for Sage. River held it only through this office.
        expect(p.members).toEqual([{ userId: 41, name: 'River', gains: [], loses: ['qm:manage'] }]);
    });

    it('a name not released gives nothing, so it moves nobody', async () => {
        expect((await preview(10, ['qm:manage', 'fleet:manage'])).members).toEqual([]);
    });

    it('offices that grant nothing right now (the switch off, or Government off) move nobody, and say so', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: ['qm:manage', 'warehouse:manage'], updated_at: '2026-10-01T00:00:00.000+00:00' }] });
        expect(await preview(10, ['warehouse:manage'])).toMatchObject({ live: false, members: [] });
        seed();
        h.db.governmentOn = false;
        expect(await preview(10, ['warehouse:manage'])).toMatchObject({ live: false, members: [] });
    });

    it('an office nobody holds says seated 0', async () => {
        expect(await preview(12, ['qm:manage'])).toMatchObject({ seated: 0, members: [] });
    });

    it('ONE 404 in the same words for a missing, another org’s, an abolished office and an id that is not one; nothing else read', async () => {
        for (const id of [999, 20, 13, '10', 0, -1, null]) {
            const e = await refusal(preview(id, ['qm:manage']));
            expect(e).toBeInstanceOf(RenderableDenial);
            expect({ status: e.httpStatus, words: e.message }, String(id)).toEqual({ status: 404, words: GOV_GONE_WORDS.office });
        }
        expect(h.db.reads('government_position_holders')).toEqual([]);
        expect(h.db.reads('users')).toEqual([]);
    });

    it('validated as the office writer validates: a never-grantable name 403, too many or a malformed list 400, a retired name stripped', async () => {
        const never = await refusal(preview(10, ['qm:manage', 'admin:config:roles']));
        expect({ status: never.httpStatus, code: never.clientCode }).toEqual({ status: 403, code: 'OFFICE_GRANT_REFUSED' });
        expect(never.message).toBe("A position can't grant Manage permission sets.");
        const many = await refusal(preview(10, Array.from({ length: OFFICE_GRANT_MAX + 1 }, (_, i) => `x:y${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`)));
        expect(many.httpStatus).toBe(400);
        for (const bad of ['qm:manage', [42], ['NOT A NAME'], null]) expect((await refusal(preview(10, bad))).httpStatus).toBe(400);
        expect((await preview(10, ['qm:manage', 'gov:elected_official'])).members).toEqual([]);
    });

    it('the delegation rule, said before the save: a name the proposal ADDS that the actor’s role lacks is a 403; keeping or removing one is open; the system Admin role passes', async () => {
        const e = await refusal(preview(10, ['qm:manage', 'warehouse:manage'], OFFICER));
        expect({ status: e.httpStatus, code: e.clientCode }).toEqual({ status: 403, code: 'OFFICE_GRANT_REFUSED' });
        expect(e.message).toBe("You can't give an office a permission your role doesn't have: Approve withdrawals.");
        // The Treasurer names warehouse:manage already: the officer may keep it, or take it off.
        await expect(preview(11, ['warehouse:manage'], OFFICER)).resolves.toMatchObject({ officeId: 11 });
        await expect(preview(11, [], OFFICER)).resolves.toMatchObject({ officeId: 11 });
        await expect(preview(10, ['qm:manage', 'warehouse:manage'], ADMIN)).resolves.toMatchObject({ officeId: 10 });
    });

    it('a Client role that cannot be placed names nobody and says the answer is not whole', async () => {
        h.sys = { admin: { id: ROLE.admin, name: 'Admin' } };
        expect(await preview(10, ['qm:manage', 'warehouse:manage'])).toMatchObject({ members: [], saturated: true });
    });

    it('a failed read throws (never a confident "nobody")', async () => {
        h.db.fail = (c) => (c.table === 'government_position_holders' ? { code: '57014', message: 'timeout' } : null);
        await expect(preview(10, ['qm:manage', 'warehouse:manage'])).rejects.toThrow();
        h.db.fail = (c) => (c.table === 'office_grant_policy' ? { code: '57014', message: 'timeout' } : null);
        await expect(preview(10, ['qm:manage', 'warehouse:manage'])).rejects.toThrow();
    });

    it('every read is this org’s', async () => {
        await preview(10, ['qm:manage', 'warehouse:manage']);
        for (const c of h.db.reads().filter((r) => ['government_positions', 'government_position_holders', 'users', 'roles', 'office_grant_policy'].includes(r.table))) {
            expect(c.preds.some((p) => (p.col === 'organization_id' && p.val === ORG) || (p.col === 'id' && c.table === 'roles')), c.table).toBe(true);
            expect(c.preds.some((p) => p.col === 'organization_id' && p.val === OTHER), c.table).toBe(false);
        }
    });
});

describe('one member’s office grants (member_office_grants)', () => {
    it('what reaches them only through an office: each permission with its words, every office and its term end', async () => {
        const g = await readMemberOfficeGrants(ORG, 41);
        expect(g).toEqual({
            userId: 41, grantsEnabled: true, governmentOn: true,
            grants: [
                { permission: 'qm:manage', label: 'Run the armoury', offices: [{ id: 10, name: 'Quartermaster-General', until: SOON }] },
                { permission: 'warehouse:manage', label: 'Approve withdrawals', offices: [{ id: 11, name: 'Treasurer', until: null }] },
            ],
        });
    });

    it('what their role already gives is never listed as an office grant; a seat row under another org never counts', async () => {
        expect((await readMemberOfficeGrants(ORG, 42))?.grants).toEqual([]);
    });

    it('an abolished office, an ended seat and a term past its end give nothing', async () => {
        expect((await readMemberOfficeGrants(ORG, 45))?.grants).toEqual([]);
    });

    it('names exactly what the member’s own session carries (resolveActingUser’s officePermissions)', async () => {
        for (const id of [41, 42, 45]) {
            const u = h.db.tables.users.find((r) => r.id === id) as Row;
            const roleGrants = id === 42 ? ['qm:manage', 'intel:view'] : ['intel:view'];
            const acting = await resolveActingUser({ id, organizationId: ORG, roleId: u.role_id as number, permissions: roleGrants } as never) as unknown as { officePermissions: string[] };
            const read = await readMemberOfficeGrants(ORG, id);
            expect(read?.grants.map((x) => x.permission).sort(), String(id)).toEqual([...acting.officePermissions].sort());
        }
    });

    it('offices that grant nothing right now: nothing, and the flags say why', async () => {
        h.db.governmentOn = false;
        expect(await readMemberOfficeGrants(ORG, 41)).toEqual({ userId: 41, grantsEnabled: true, governmentOn: false, grants: [] });
        seed({ office_grant_policy: [] });
        expect(await readMemberOfficeGrants(ORG, 41)).toEqual({ userId: 41, grantsEnabled: false, governmentOn: true, grants: [] });
    });

    it('ONE 404 (null) for another org’s member, a departed one, a Client and an id that is not one', async () => {
        for (const id of [90, 44, 43, 999, 0, -3]) expect(await readMemberOfficeGrants(ORG, id), String(id)).toBeNull();
    });

    it('a Client role that cannot be placed throws (who is a Client cannot be told), as does a failed read', async () => {
        h.sys = {};
        await expect(readMemberOfficeGrants(ORG, 41)).rejects.toThrow();
        h.sys = { client: { id: ROLE.client, name: 'Client' }, admin: { id: ROLE.admin, name: 'Admin' } };
        h.db.fail = (c) => (c.table === 'government_position_holders' ? { code: '57014', message: 'timeout' } : null);
        await expect(readMemberOfficeGrants(ORG, 41)).rejects.toThrow();
        h.db.fail = (c) => (c.table === 'users' ? { code: '57014', message: 'timeout' } : null);
        await expect(readMemberOfficeGrants(ORG, 41)).rejects.toThrow();
    });

    it('fails closed with no org', async () => {
        await expect(readMemberOfficeGrants('', 41)).rejects.toThrow('organizationId is required');
    });
});
