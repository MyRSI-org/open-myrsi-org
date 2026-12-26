import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeOfficeGrantsDb, type Row } from './fixtures/officeGrantsDb';

// =============================================================================
// The office-grant reads' edges, over the row store (lib/db/officeGrantReads.ts)
// =============================================================================
// The mutation prover's survivors, each now pinned, and the review's server findings: one office's preview says "could
// not tell" (seated null) when the Client role cannot be placed, never "nobody holds it"; a name the catalogue does not
// know is refused as the writer refuses it (400), before any seat is read; and the editor's read carries each office's
// own seat powers.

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

const ORG = 'org-1';
const OTHER = 'org-2';
const ROLE = { client: 1, member: 2, officer: 3, admin: 4, other: 9 } as const;
const ADMIN = { id: 7, roleId: ROLE.admin };
const OFFICER = { id: 8, roleId: ROLE.officer };
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

function seed(over: Record<string, Row[]> = {}, extraSeats: Row[] = []) {
    h.db = makeOfficeGrantsDb({
        permissions: [
            { id: 1, name: 'qm:manage', description: 'Run the armoury', category: 'Quartermaster' },
            { id: 2, name: 'warehouse:manage', description: 'Approve withdrawals', category: 'Warehouse' },
            { id: 3, name: 'intel:view', description: 'Read intelligence', category: 'Intelligence' },
        ],
        roles: [
            { id: ROLE.client, organization_id: ORG }, { id: ROLE.member, organization_id: ORG },
            { id: ROLE.officer, organization_id: ORG }, { id: ROLE.admin, organization_id: ORG }, { id: ROLE.other, organization_id: OTHER },
        ],
        role_permissions: [
            { role_id: ROLE.officer, permission_id: 1 }, { role_id: ROLE.officer, permission_id: 3 }, { role_id: ROLE.member, permission_id: 3 },
            // Another org's role holds qm:manage.
            { role_id: ROLE.other, permission_id: 1 },
        ],
        users: [
            { id: 41, organization_id: ORG, name: 'river', display_name: 'River', role_id: ROLE.member, deleted_at: null },
            { id: 45, organization_id: ORG, name: 'wren', display_name: 'Wren', role_id: ROLE.member, deleted_at: null },
            // A member of THIS org whose role id is another org's role (data that should not exist): never read through it.
            { id: 46, organization_id: ORG, name: 'odd', display_name: 'Odd Role', role_id: ROLE.other, deleted_at: null },
            // A live member with no role: an office gives them nothing (the resolver's rule).
            { id: 47, organization_id: ORG, name: 'none', display_name: 'No Role', role_id: null, deleted_at: null },
        ],
        government_branches: [{ id: 1, organization_id: ORG, name: 'Executive', sort_order: 1, archived_at: null }],
        government_positions: [
            { id: 10, organization_id: ORG, branch_id: 1, name: 'Quartermaster-General', icon: null, sort_order: 1, archived_at: null, permissions_granted: ['qm:manage'], fill_method: 'Appointed' },
            { id: 11, organization_id: ORG, branch_id: 1, name: 'Treasurer', icon: null, sort_order: 2, archived_at: null, permissions_granted: ['warehouse:manage'], fill_method: 'Appointed' },
            { id: 20, organization_id: OTHER, branch_id: null, name: 'Their office', icon: null, sort_order: 0, archived_at: null, permissions_granted: ['warehouse:manage'], fill_method: 'Appointed' },
        ],
        government_position_holders: [
            { id: 100, organization_id: ORG, position_id: 10, user_id: 41, ended_at: null, term_ends_at: null },
            { id: 101, organization_id: ORG, position_id: 10, user_id: 46, ended_at: null, term_ends_at: null },
            { id: 102, organization_id: ORG, position_id: 11, user_id: 47, ended_at: null, term_ends_at: null },
            // A seat row under THIS org that names ANOTHER org's office: never counted.
            { id: 103, organization_id: ORG, position_id: 20, user_id: 45, ended_at: null, term_ends_at: null },
            ...extraSeats,
        ],
        office_grant_policy: [
            { organization_id: ORG, grants_enabled: true, released: ['qm:manage', 'warehouse:manage', 'intel:view'], updated_at: '2026-10-01T00:00:00.000+00:00' },
        ],
        ...over,
    });
}

beforeEach(() => {
    h.sys = { client: { id: ROLE.client, name: 'Client' }, member: { id: ROLE.member, name: 'Member' }, admin: { id: ROLE.admin, name: 'Admin' } };
    seed();
});

describe('the mutation prover’s survivors', () => {
    it('The editor read fails closed on a missing org with ITS OWN guard, before any read', async () => {
        await expect(readOfficeGrantsEditor('')).rejects.toThrow('readOfficeGrantsEditor: organizationId is required');
        expect(h.db.calls).toEqual([]);
    });

    it('The office preview fails closed on a missing org, before any read', async () => {
        await expect(previewOfficeGrantChange({ organizationId: '', positionId: 10, permissions: ['qm:manage'], actor: ADMIN }))
            .rejects.toThrow('previewOfficeGrantChange: organizationId is required');
        expect(h.db.calls).toEqual([]);
    });

    it('A retired name in the proposal is stripped as the writer strips it, never a delegation 403', async () => {
        await expect(previewOfficeGrantChange({ organizationId: ORG, positionId: 11, permissions: ['warehouse:manage', 'gov:elected_official'], actor: OFFICER }))
            .resolves.toMatchObject({ officeId: 11 });
    });

    it('The switch off with a released list: nothing listed', async () => {
        seed({ office_grant_policy: [{ organization_id: ORG, grants_enabled: false, released: ['qm:manage', 'warehouse:manage'], updated_at: '2026-10-01T00:00:00.000+00:00' }] });
        expect(await readMemberOfficeGrants(ORG, 41)).toEqual({ userId: 41, grantsEnabled: false, governmentOn: true, grants: [] });
    });

    it('A live member with no role is given nothing by an office (as the resolver)', async () => {
        expect((await readMemberOfficeGrants(ORG, 47))?.grants).toEqual([]);
    });

    it('A seat row in this org naming another org\'s office gives nothing', async () => {
        expect((await readMemberOfficeGrants(ORG, 45))?.grants).toEqual([]);
    });

    it('More seats than the cap is refused, never trusted', async () => {
        const many = Array.from({ length: 101 }, (_, i) => ({ id: 1000 + i, organization_id: ORG, position_id: 11, user_id: 41, ended_at: null, term_ends_at: null }));
        seed({}, many);
        await expect(readMemberOfficeGrants(ORG, 41)).rejects.toThrow();
    });

    it('A member whose role id is another org\'s role is never judged through that role', async () => {
        // Taking qm:manage off the Quartermaster-General: River (member role) loses it; Odd Role must not be named by
        // reading another org's role grants.
        const p = await previewOfficeGrantChange({ organizationId: ORG, positionId: 10, permissions: [], actor: ADMIN });
        expect(p.members.map((m) => m.userId)).toEqual([41]);
        for (const c of h.db.reads('role_permissions')) expect(c.preds.some((x) => x.col === 'role_id' && x.val === ROLE.other)).toBe(false);
    });
});


describe('holds', () => {
    it('one office’s preview: with the Client role unplaced, who holds it is "could not tell" (null), never 0', async () => {
        h.sys = { member: { id: ROLE.member, name: 'Member' }, admin: { id: ROLE.admin, name: 'Admin' } };
        const p = await previewOfficeGrantChange({ organizationId: ORG, positionId: 10, permissions: [], actor: ADMIN });
        expect(p).toMatchObject({ officeId: 10, seated: null, members: [], saturated: true });
    });

    it('a name the catalogue does not know is refused in the writer’s words (400) before any seat is read', async () => {
        const e = await previewOfficeGrantChange({ organizationId: ORG, positionId: 10, permissions: ['qm:manage', 'made:up'], actor: ADMIN }).then(() => null, (x: unknown) => x as { httpStatus?: number; clientCode?: string; message: string });
        expect({ status: e?.httpStatus, code: e?.clientCode, message: e?.message }).toEqual({ status: 400, code: 'OFFICE_GRANT_REFUSED', message: 'Unknown permission: made:up.' });
        expect(h.db.reads('government_position_holders')).toEqual([]);
        expect(h.db.reads('government_positions')).toEqual([]);
    });

    it('the editor’s read carries each office’s own seat powers (and whether it is filled by election)', async () => {
        seed({
            government_positions: [
                { id: 10, organization_id: ORG, branch_id: 1, name: 'Quartermaster-General', icon: null, sort_order: 1, archived_at: null, permissions_granted: ['qm:manage'], fill_method: 'Appointed', can_issue_orders: true },
                { id: 11, organization_id: ORG, branch_id: 1, name: 'Senator', icon: null, sort_order: 2, archived_at: null, permissions_granted: [], fill_method: 'Elected', can_vote_legislation: true, can_propose_legislation: true },
            ],
        });
        const r = await readOfficeGrantsEditor(ORG);
        const [qm, senator] = r.branches[0].offices;
        expect(qm.powers).toEqual({ elected: false, propose: false, vote: false, veto: false, call: false, issue: true });
        expect(senator.powers).toEqual({ elected: true, propose: true, vote: true, veto: false, call: false, issue: false });
    });
});
