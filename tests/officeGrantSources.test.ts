import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// readOfficeGrantSources (lib/db/officeGrantReads.ts), the office half of Test it on someone
// =============================================================================
// The resolver's rule and member_office_grants' own withholding, over the row store: nothing while the org's switch is
// off, Government is off, nothing is released or the member has no role; only a LIVE seat of a live office of THIS org,
// ∩ the released list, never a never-grantable or retired name. Unlike member_office_grants the role is NOT subtracted
// (the test asks what still gives a permission once the role changes).

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/officeGrantsDb').OfficeGrantsDb }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: async () => undefined,
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' } }),
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: { warn: () => undefined } }));

const { readOfficeGrantSources, readMemberOfficeGrants } = await import('../lib/db/officeGrantReads');

const ORG = 'org-1';
const OTHER = 'org-2';
const UNTIL = '2099-01-01T00:00:00.000Z';
const POLICY = { organization_id: ORG, grants_enabled: true, released: ['qm:manage', 'intel:view', 'gov:admin'], updated_at: '2026-10-01T00:00:00.000+00:00' };

function seed(over: Record<string, Row[]> = {}) {
    h.db = makeOfficeGrantsDb({
        permissions: [
            { id: 1, name: 'qm:manage', description: 'Run the armoury', category: 'Quartermaster' },
            { id: 3, name: 'intel:view', description: 'Read intelligence', category: 'Intelligence' },
        ],
        roles: [{ id: 1, organization_id: ORG }, { id: 2, organization_id: ORG }],
        role_permissions: [{ role_id: 2, permission_id: 3 }],
        users: [
            { id: 41, organization_id: ORG, name: 'river', display_name: 'River', role_id: 2, deleted_at: null },
            { id: 47, organization_id: ORG, name: 'none', display_name: 'No Role', role_id: null, deleted_at: null },
        ],
        government_branches: [],
        government_positions: [
            // gov:admin is never office-grantable: named, released, still never given.
            { id: 10, organization_id: ORG, branch_id: null, name: 'Quartermaster-General', archived_at: null, permissions_granted: ['qm:manage', 'intel:view', 'gov:admin', 'gov:elected_official'] },
            { id: 12, organization_id: ORG, branch_id: null, name: 'Abolished', archived_at: '2026-01-01T00:00:00Z', permissions_granted: ['qm:manage'] },
            { id: 20, organization_id: OTHER, branch_id: null, name: 'Their office', archived_at: null, permissions_granted: ['qm:manage'] },
        ],
        government_position_holders: [
            { id: 100, organization_id: ORG, position_id: 10, user_id: 41, ended_at: null, term_ends_at: UNTIL },
            { id: 101, organization_id: ORG, position_id: 12, user_id: 41, ended_at: null, term_ends_at: null },
            { id: 102, organization_id: ORG, position_id: 20, user_id: 41, ended_at: null, term_ends_at: null },
            { id: 103, organization_id: ORG, position_id: 10, user_id: 41, ended_at: '2026-01-01T00:00:00Z', term_ends_at: null },
            { id: 104, organization_id: ORG, position_id: 10, user_id: 47, ended_at: null, term_ends_at: null },
        ],
        office_grant_policy: [POLICY],
        ...over,
    });
}

beforeEach(() => seed());

describe('readOfficeGrantSources', () => {
    it('a live seat of a live office of this org, ∩ released, never a never-grantable or retired name; the role NOT subtracted', async () => {
        const read = await readOfficeGrantSources(ORG, { id: 41, roleId: 2 });
        expect(read.on).toBe(true);
        expect([...read.grants.entries()]).toEqual([
            ['qm:manage', [{ id: 10, name: 'Quartermaster-General', until: UNTIL }]],
            // River's role already holds intel:view: still named here (member_office_grants leaves it out).
            ['intel:view', [{ id: 10, name: 'Quartermaster-General', until: UNTIL }]],
        ]);
        expect((await readMemberOfficeGrants(ORG, 41))?.grants.map((g) => g.permission)).toEqual(['qm:manage']);
    });

    it('withheld as member_office_grants withholds: the switch off, Government off, nothing released, no role', async () => {
        seed({ office_grant_policy: [{ ...POLICY, grants_enabled: false }] });
        expect(await readOfficeGrantSources(ORG, { id: 41, roleId: 2 })).toEqual({ on: false, grants: new Map() });
        seed();
        h.db.governmentOn = false;
        expect(await readOfficeGrantSources(ORG, { id: 41, roleId: 2 })).toEqual({ on: false, grants: new Map() });
        seed({ office_grant_policy: [{ ...POLICY, released: [] }] });
        expect(await readOfficeGrantSources(ORG, { id: 41, roleId: 2 })).toEqual({ on: false, grants: new Map() });
        seed();
        expect(await readOfficeGrantSources(ORG, { id: 47, roleId: null })).toEqual({ on: false, grants: new Map() });
    });

    it('a failed seat read throws (the editor says Unavailable), never an empty answer', async () => {
        h.db.fail = (call: { table: string }) => (call.table === 'government_position_holders' ? { code: 'XX000', message: 'boom' } : null);
        await expect(readOfficeGrantSources(ORG, { id: 41, roleId: 2 })).rejects.toThrow();
        await expect(readOfficeGrantSources('', { id: 41, roleId: 2 })).rejects.toThrow('readOfficeGrantSources: organizationId is required');
    });
});
