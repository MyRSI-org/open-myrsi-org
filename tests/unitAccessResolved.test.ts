import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A unit's access, resolved ONCE
// =============================================================================
// A restricted unit admits its own members, its lead (even one who sits elsewhere) and holders of units:view_all; the
// permission is the resolver's set through permissionSatisfied (the gate's own rule), and the viewer is read in the
// org. lib/db/system.ts resolveUnitAccess is that one rule: the feed's actions (assertUnitAccess) and the unit page
// (lib/db/unitPage.ts getUnitPage) both read it. An OUTSIDER of a restricted unit reads a count and who to ask, never
// a name, a post, a hull or an operation; a Client reads nothing at all.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ units: [] as Row[], users: [] as Row[], posts: [] as Row[] }));

vi.mock('../lib/supabaseServer.js', () => {
    const builder = (table: string) => {
        const preds: Array<(r: Row) => boolean> = [];
        let head = false;
        let limit = Infinity;
        const source = () => (table === 'units' ? h.units : table === 'users' ? h.users : table === 'unit_posts' ? h.posts : []);
        const rows = () => source().filter((r) => preds.every((p) => p(r))).slice(0, limit);
        const b: Record<string, unknown> = {
            select: (_cols?: string, opts?: { head?: boolean }) => { head = !!opts?.head; return b; },
            eq: (c: string, v: unknown) => { preds.push((r) => String(r[c]) === String(v)); return b; },
            is: (c: string, v: unknown) => { preds.push((r) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v)); return b; },
            // The one or() these readers send: "not on the Client role" (role_id.is.null,role_id.neq.N).
            or: (f: string) => {
                const m = /^role_id\.is\.null,role_id\.neq\.(\d+)$/.exec(f);
                if (!m) throw new Error(`unmodelled or(): ${f}`);
                preds.push((r) => r.role_id === null || r.role_id === undefined || String(r.role_id) !== m[1]);
                return b;
            },
            order: () => b,
            limit: (n: number) => { limit = n; return b; },
            maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
            then: (resolve: (v: unknown) => unknown) => Promise.resolve(head
                ? { data: null, error: null, count: rows().length }
                : { data: rows(), error: null }).then(resolve),
        };
        return b;
    };
    return { supabase: { from: (t: string) => builder(t) }, handleSupabaseError: () => undefined };
});
// The two readers that are not the point here: the duty board (its own tests) and who is away (awayRecord).
vi.mock('../lib/db/duty.js', () => ({ getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 0, shifts: [] }) }));
vi.mock('../lib/db/absences.js', () => ({ readAwayUntil: async () => new Map<number, string>() }));

const { assertUnitAccess } = await import('../lib/db/system');
const { getUnitPage } = await import('../lib/db/unitPage');
const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION } = await import('../api/query');

const ORG = 'org-units';
const CLIENT_ROLE = 70;
const viewer = (id: number, org: string, unitId: number | null, perms: string[], extra: Row = {}): Row => ({
    id, organization_id: org, unit_id: unitId, role_id: 71, deleted_at: null, name: `Member ${id}`, display_name: null,
    position_id: null, secondary_position_id: null,
    role: { role_permissions: perms.map((name) => ({ permission: { name } })) },
    ...extra,
});
/** The dispatcher's resolved caller, as api/query.ts hands it to the reader. */
const caller = (id: number, permissions: string[], roleId = 71) => ({ id, organizationId: ORG, roleId, permissions } as never);

beforeEach(() => {
    h.units = [
        { id: 5, organization_id: ORG, name: 'Special Reconnaissance', is_restricted: true, leader_id: 6 },
        { id: 7, organization_id: ORG, name: 'Recovery Wing', is_restricted: false, leader_id: null },
    ];
    h.users = [
        viewer(1, ORG, 5, []),
        viewer(2, ORG, null, ['units:view_all']),
        viewer(3, ORG, null, ['operations:view']),
        viewer(4, 'org-else', null, ['units:view_all']),
        viewer(6, ORG, 7, [], { name: 'Raghunathan' }),
        viewer(8, ORG, 5, [], { name: 'Quiet Member' }),
        viewer(9, ORG, 5, [], { role_id: CLIENT_ROLE, name: 'Client Contact' }),
    ];
    h.posts = [{ id: 'p1', unit_id: 5, author_id: 1, content: 'Reclaimer is back.', created_at: '2026-10-16T10:00:00Z', pinned: false }];
});

describe('a restricted unit (the feed\'s gate)', () => {
    it('admits its own member', async () => {
        await expect(assertUnitAccess(5, 1, ORG)).resolves.toBeUndefined();
    });

    it('admits a holder of units:view_all', async () => {
        await expect(assertUnitAccess(5, 2, ORG)).resolves.toBeUndefined();
    });

    it('admits its lead, who sits in another unit', async () => {
        await expect(assertUnitAccess(5, 6, ORG)).resolves.toBeUndefined();
    });

    it('refuses anyone else', async () => {
        await expect(assertUnitAccess(5, 3, ORG)).rejects.toThrow('This unit is restricted to its members.');
    });

    it('reads the viewer in the unit\'s org — a viewer elsewhere holds nothing here', async () => {
        await expect(assertUnitAccess(5, 4, ORG)).rejects.toThrow('This unit is restricted to its members.');
    });
});

describe('the unit page', () => {
    const opts = { clientRoleId: CLIENT_ROLE };

    it('an outsider reads the head, the lead and the count: no names, no feed, no hulls, no operations', async () => {
        const page = await getUnitPage(ORG, 5, caller(3, ['user:view:roster', 'operations:view', 'fleet:view']), opts);
        expect(page?.access).toBe('outsider');
        expect(Object.keys(page ?? {}).sort()).toEqual(['access', 'lead', 'memberCount', 'unit']);
        // The Client contact sitting in the unit is not a member: two, not three.
        expect(page?.memberCount).toEqual({ state: 'ok', data: 2 });
        expect(page?.lead).toEqual({ state: 'ok', data: expect.objectContaining({ id: 6, name: 'Raghunathan' }) });
        const wire = JSON.stringify(page);
        for (const secret of ['Member 1', 'Quiet Member', 'Reclaimer']) expect(wire).not.toContain(secret);
    });

    it('a member reads who is in it, the feed, and may post; no lead\'s view', async () => {
        const page = await getUnitPage(ORG, 5, caller(1, ['user:view:roster']), opts);
        expect(page?.access).toBe('member');
        expect(page?.members).toEqual({ state: 'ok', data: [expect.objectContaining({ id: 1 }), expect.objectContaining({ id: 8, name: 'Quiet Member' })] });
        expect(page?.membersMeta).toMatchObject({ returned: 2, saturated: false });
        expect(page?.feed).toEqual({ state: 'ok', data: [expect.objectContaining({ content: 'Reclaimer is back.' })] });
        expect(page?.may).toEqual({ post: true, moderate: false, edit: false });
        expect(page).not.toHaveProperty('owes');
        expect(JSON.stringify(page)).not.toContain('Client Contact');
    });

    it('the lead, sitting in another unit, reads it all, moderates, edits and gets the lead\'s view', async () => {
        const page = await getUnitPage(ORG, 5, caller(6, ['user:view:roster']), opts);
        expect(page?.access).toBe('lead');
        expect(page?.members).toMatchObject({ state: 'ok' });
        expect(page?.may).toEqual({ post: true, moderate: true, edit: true });
        expect(page?.owes).toEqual({ state: 'ok', data: [] });
    });

    it('a units:view_all holder reads the names (an overseer)', async () => {
        const page = await getUnitPage(ORG, 5, caller(2, ['user:view:roster', 'units:view_all']), opts);
        expect(page?.access).toBe('overseer');
        expect(page?.members).toMatchObject({ state: 'ok', data: expect.arrayContaining([expect.objectContaining({ id: 8 })]) });
    });

    it('a Client reads nothing: refused by ROLE ID at the subset, and the reader answers null as a belt', async () => {
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('unit_page');
        expect(SUBSET_REQUIRED_PERMISSION.unit_page).toBe('user:view:roster');
        await expect(getUnitPage(ORG, 5, caller(9, ['user:view:roster', 'units:view_all'], CLIENT_ROLE), opts)).resolves.toBeNull();
    });

    it('a Client role that cannot be placed answers null to everyone, an overseer and the lead included (fail closed)', async () => {
        for (const id of [1, 2, 6]) {
            await expect(getUnitPage(ORG, 5, caller(id, ['user:view:roster', 'units:view_all']), { clientRoleId: null })).resolves.toBeNull();
        }
    });

    it("another org's unit is one 404 (null), whoever asks", async () => {
        h.units.push({ id: 11, organization_id: 'org-else', name: 'Theirs', is_restricted: false, leader_id: null });
        await expect(getUnitPage(ORG, 11, caller(2, ['user:view:roster', 'units:view_all']), opts)).resolves.toBeNull();
    });

    it('an unrestricted unit is open to any member of the org', async () => {
        const page = await getUnitPage(ORG, 7, caller(3, ['user:view:roster']), opts);
        expect(page?.access).toBe('open');
        expect(page?.members).toEqual({ state: 'ok', data: [expect.objectContaining({ id: 6 })] });
    });
});
