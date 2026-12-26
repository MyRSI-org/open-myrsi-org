import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type RowStore } from './fixtures/upliftRowStore';
import { seedRolesOrg, ROLE, P, names } from './fixtures/rolesEditorOrg';

// =============================================================================
// The office line in the roles editor's Test it on someone
// =============================================================================
// The real lib/db/rolesEditor.ts testRoleChange over the roles fixture, with the office half (lib/db/officeGrantReads.ts
// readOfficeGrantSources, its own rule pinned in tests/officeGrantSources.test.ts) driven per case. For each permission
// the tested member holds through a live office grant, directly or by a rung, the row names the office and the grant's
// end; `before` / `after` stay the ROLE's answer. Offices off: no line. The office read failing: 'unavailable', never a
// confident "nothing", and the role's answer still stands.

const h = vi.hoisted(() => ({
    store: null as unknown as { client: { from: (t: string) => unknown } },
    sources: null as null | (() => Promise<{ on: boolean; grants: Map<string, Array<{ id: number; name: string; until: string | null }>> }>),
    asked: [] as Array<{ id: number; roleId: number | null }>,
    noClient: false,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...real,
        broadcastToOrg: () => Promise.resolve(),
        // A Client role that cannot be placed (getSystemRoles finds none), driven per case.
        getSystemRoles: async (org: string) => {
            const roles = await real.getSystemRoles(org);
            return h.noClient ? { ...roles, client: undefined } : roles;
        },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/db/officeGrantReads', () => ({
    readOfficeGrantSources: async (_org: string, member: { id: number; roleId: number | null }) => {
        h.asked.push(member);
        if (!h.sources) return { on: false, grants: new Map() };
        return h.sources();
    },
}));

const { testRoleChange } = await import('../lib/db/rolesEditor');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-ol-${++n}`;
    const store: RowStore = makeRowStore();
    seedRolesOrg(store, ORG);
    h.store = store as unknown as typeof h.store;
    h.sources = null;
    h.asked = [];
    h.noClient = false;
});

const UNTIL = '2026-12-01T00:00:00.000Z';
// Ana (201) is on Recruiters (hr:recruiter, academy:instruct, blueprint:craft); the change takes hr:recruiter away.
const withoutRecruiter = () => testRoleChange({ organizationId: ORG, roleId: ROLE.recruiters, permissionNames: names(P.academyInstruct, P.blueprintCraft), targetUserId: 201 });
const row = (r: Awaited<ReturnType<typeof testRoleChange>>, p: string) => r.results.find((x) => x.permission === p);

describe('Test it on someone: the office line', () => {
    it('names the office and until when on the permission an office still gives, through a rung too; the role answer stands', async () => {
        h.sources = async () => ({ on: true, grants: new Map([['hr:manager', [{ id: 9, name: 'People Office', until: UNTIL }]]]) });
        const r = await withoutRecruiter();
        expect(r.officeLine).toBe('on');
        // hr:manager satisfies hr:recruiter (the ladder): the office still gives what the role change takes away.
        expect(row(r, 'hr:recruiter')).toMatchObject({ before: true, after: false, offices: [{ id: 9, name: 'People Office', until: UNTIL }] });
        // Every row carries its line while it is on; a permission no office gives has an empty one.
        for (const x of r.results.filter((y) => y.permission !== 'hr:recruiter')) expect(x.offices, x.permission).toEqual([]);
        expect(h.asked).toEqual([{ id: 201, roleId: ROLE.recruiters }]);
    });

    it('two offices that give it are both named, each once', async () => {
        h.sources = async () => ({
            on: true,
            grants: new Map([
                ['hr:recruiter', [{ id: 9, name: 'People Office', until: UNTIL }, { id: 4, name: 'Chief of Staff', until: null }]],
                ['hr:admin', [{ id: 9, name: 'People Office', until: UNTIL }]],
            ]),
        });
        const r = await withoutRecruiter();
        expect(row(r, 'hr:recruiter')?.offices).toEqual([{ id: 9, name: 'People Office', until: UNTIL }, { id: 4, name: 'Chief of Staff', until: null }]);
    });

    it('offices off (the switch, Government, or nothing released): no line on any row', async () => {
        const r = await withoutRecruiter();
        expect(r.officeLine).toBe('off');
        for (const x of r.results) expect(x).not.toHaveProperty('offices');
    });

    it('the office read failing says Unavailable, never a confident empty, and the role\'s answer still stands', async () => {
        h.sources = async () => { throw new Error('boom'); };
        const r = await withoutRecruiter();
        expect(r.officeLine).toBe('unavailable');
        expect(row(r, 'hr:recruiter')).toMatchObject({ before: true, after: false });
        for (const x of r.results) expect(x).not.toHaveProperty('offices');
    });

    it('withheld where the office read withholds: a Client, a departed member or another org\'s is refused before it is asked', async () => {
        h.sources = async () => ({ on: true, grants: new Map([['hr:manager', [{ id: 9, name: 'People Office', until: UNTIL }]]]) });
        for (const target of [101, 203, 901]) {
            await expect(testRoleChange({ organizationId: ORG, roleId: ROLE.recruiters, permissionNames: [], targetUserId: target })).rejects.toThrow();
        }
        expect(h.asked).toEqual([]);
    });
});

// With no Client role to place, a target cannot be told from a Client, so Test it on someone refuses in
// member_office_grants' words (lib/db/officeGrantReads.ts) and nothing past it is read or named.
describe('Test it on someone: a Client role that cannot be placed', () => {
    it('refuses in words for any target, a Client among them, and never asks for their offices', async () => {
        h.sources = async () => ({ on: true, grants: new Map([['hr:manager', [{ id: 9, name: 'People Office', until: UNTIL }]]]) });
        h.noClient = true;
        for (const target of [201, 101]) {
            await expect(testRoleChange({ organizationId: ORG, roleId: ROLE.recruiters, permissionNames: names(P.academyInstruct, P.blueprintCraft), targetUserId: target }))
                .rejects.toThrow('Could not place the Client role.');
        }
        expect(h.asked).toEqual([]);
    });
});
