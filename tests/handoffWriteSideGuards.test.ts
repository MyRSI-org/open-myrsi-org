import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// =============================================================================
//
// Pins for four findings handed over from the open-source fork's security
// engagement, all on surfaces this branch already touches; addAAREntry
// authorship forgery; author_id came from the NESTED payload
//        blob (data.authorId), which the dispatcher's top-level-only actor-id overwrite never touches. Now an explicit
//        dispatcher-supplied param. updateUnit cross-org id VALUES: .eq('organization_id') scopes which row is matched,
//        not which foreign parent_unit_id/leader_id get stored. Now both refs must resolve inside the caller's org, and
//        the leader path (unit:update_details) is clamped to a cosmetic allow-list. getMarketplaceProfile and get_rep
//        retired with v15's trader profile; the trading record's relatedness gate replaces them
//        (tests/marketplaceTraderRecord.test.ts). intel:generate_summary trusted a client-supplied dossier blob (cache
//        poisoning + BYO-Gemini cost burn).
//
// Same behaviour-true stub style as tests/handlerBolaScoping.test.ts: seeded
// rows per table, accumulated .eq() preds applied as a WHERE, inserts/updates
// captured. .or() is a pass-through (PostgREST or-semantics are not under test
// — the gates are).

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: {} as Record<string, Array<Record<string, unknown>>>,
        updated: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
        // .or() expressions, per table, in call order. The stub cannot EVALUATE
        // PostgREST or-semantics, so a gate whose whole point is the SHAPE of the or
        // (party-scoped vs org-scoped) is unassertable from the returned rows — every
        // seeded row comes back either way. Capturing the expression is how that gate
        // gets pinned at all.
        ors: {} as Record<string, string[]>,
        // The column lists each table was read with, in call order.
        selects: {} as Record<string, string[]>,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: Record<string, unknown> | null = null;

        const matched = () =>
            (state.rows[table] || []).filter(r => preds.every(([c, v]) => String(r[c]) === String(v)));

        const settle = (): unknown => {
            if (verb === 'insert') {
                (state.inserted[table] = state.inserted[table] || []).push(payload || {});
                return [{ id: 1, ...(payload || {}) }];
            }
            if (verb === 'update') {
                const rows = matched();
                state.touched[table] = (state.touched[table] || 0) + rows.length;
                if (rows.length) (state.updated[table] = state.updated[table] || []).push(payload || {});
                rows.forEach(r => Object.assign(r, payload));
                return rows;
            }
            return matched();
        };

        const builder: any = {
            select: (cols?: unknown) => { (state.selects[table] = state.selects[table] || []).push(String(cols ?? '')); return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            or: (expr: string) => { (state.ors[table] = state.ors[table] || []).push(String(expr)); return builder; },
            in: () => builder,
            is: () => builder,
            ilike: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: (settle() as Array<Record<string, unknown>>)[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: (settle() as Array<Record<string, unknown>>)[0] ?? null, error: null }),
            then: (resolve: (v: { data: unknown; error: null }) => unknown) =>
                resolve({ data: settle(), error: null }),
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        channel: () => ({
            subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; },
            send: () => undefined,
        }),
        removeChannel: () => undefined,
    };

    const m9 = {
        aiReadArgs: null as unknown[] | null,
        viewer: { id: 5, permissions: ['intel:manage'] },
    };

    return { state, supabaseStub, m9 };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));

vi.mock('../lib/db/intelAiRead', () => ({
    generateAiRead: (...args: unknown[]) => {
        h.m9.aiReadArgs = args;
        return Promise.resolve({ generatedAt: '2026-10-11T00:00:00.000Z', model: 'gemini-2.5-flash' });
    },
}));
vi.mock('../lib/db', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    getUserById: () => Promise.resolve(h.m9.viewer),
    resolveActingUser: async (u: any) => u,
}));

// A debrief contribution (replaced addAAREntry) — the author is still the explicit param.
import { addContribution } from '../lib/db/opDebrief';
import { updateUnit } from '../lib/db/system';
import { intelActions } from '../api/actions/intel';
import { userActions } from '../api/actions/user';
import { fullPermissionMap } from '../api/services';

// requireUuid/requireIntId in marketplace.ts validate shapes — use real UUIDs.
const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
    h.state.rows = {};
    h.state.inserted = {};
    h.state.updated = {};
    h.state.touched = {};
    h.state.ors = {};
    h.state.selects = {};
    h.m9.aiReadArgs = null;
});

// -----------------------------------------------------------------------------
// AAR authorship comes only from the dispatcher-authenticated caller
// -----------------------------------------------------------------------------
describe('addContribution authorship', () => {
    it('ignores a forged nested data.authorId — author_id is the explicit param', async () => {
        await addContribution('op-1', { authorId: 999, userId: 998, category: 'observation', content: 'note' } as never, 42, false);
        const inserts = h.state.inserted.operation_aar_entries || [];
        expect(inserts).toHaveLength(1);
        expect(inserts[0].author_id).toBe(42);
    });

    it('fails closed (no insert) when the authenticated author id is missing', async () => {
        await expect(
            addContribution('op-1', { authorId: 999, content: 'note' } as never, undefined as unknown as number, false),
        ).rejects.toThrow(/authorUserId is required/);
        expect(h.state.inserted.operation_aar_entries || []).toHaveLength(0);
    });
});

// -----------------------------------------------------------------------------
// Unit writes validate referenced ids in-org; leader path is cosmetic-only
// -----------------------------------------------------------------------------
describe('updateUnit cross-org id values', () => {
    beforeEach(() => {
        h.state.rows.units = [
            { id: 10, organization_id: ORG_A, name: 'Alpha Squad', parent_unit_id: null, leader_id: null },
            { id: 20, organization_id: ORG_A, name: 'HQ' },
            { id: 30, organization_id: ORG_B, name: 'Foreign Unit' },
        ];
        h.state.rows.users = [
            { id: 1, organization_id: ORG_A },
            { id: 2, organization_id: ORG_B },
        ];
    });

    it("rejects a parentUnitId belonging to another org (no row touched)", async () => {
        await expect(
            updateUnit({ id: 10, parentUnitId: 30 }, ORG_A),
        ).rejects.toThrow(/parent unit not found/i);
        expect(h.state.touched.units || 0).toBe(0);
    });

    it("rejects a leaderId belonging to another org's user", async () => {
        await expect(
            updateUnit({ id: 10, leaderId: 2 }, ORG_A),
        ).rejects.toThrow(/leader not found/i);
        expect(h.state.touched.units || 0).toBe(0);
    });

    it('rejects a unit set as its own parent', async () => {
        await expect(
            updateUnit({ id: 10, parentUnitId: 10 }, ORG_A),
        ).rejects.toThrow(/own parent/i);
        expect(h.state.touched.units || 0).toBe(0);
    });

    it('accepts in-org parent + leader and updates the row', async () => {
        await updateUnit({ id: 10, parentUnitId: 20, leaderId: 1 }, ORG_A);
        expect(h.state.touched.units).toBe(1);
        const patch = (h.state.updated.units || [])[0];
        expect(patch.parent_unit_id).toBe(20);
        expect(patch.leader_id).toBe(1);
    });

    it('fails closed without an organization id', async () => {
        await expect(updateUnit({ id: 10, name: 'X' }, undefined)).rejects.toThrow(/organizationId is required/);
    });

    it('a cosmetic-only patch no longer clobbers radio wiring (regression guard)', async () => {
        await updateUnit({ id: 10, motto: 'Semper Fi' }, ORG_A);
        const patch = (h.state.updated.units || [])[0];
        expect(Object.keys(patch)).toEqual(['motto']);
        expect(patch).not.toHaveProperty('has_radio_channel');
        expect(patch).not.toHaveProperty('linked_channel_id');
    });

    it('the unit:update_details handler strips STRUCTURAL fields (leader path is cosmetic-only)', async () => {
        // The handler now asserts the caller owns the unit before anything else, so the caller is
        // given here — an admin:config:units holder, who may edit any unit — and this case still
        // pins only what it always pinned: the structural fields never reach the write. (Ownership
        // itself: tests/unitDetailsOwnership.test.ts.)
        await userActions['unit:update_details']({
            unitId: 10,
            updates: {
                name: 'Renamed', motto: 'New Motto',
                // structural — must NOT reach the write:
                parentUnitId: 20, leaderId: 1, isRestricted: true,
                sortOrder: 99, hasRadioChannel: false, linkedChannelId: 'chan-x',
            },
            organizationId: ORG_A,
            userId: 1,
            user: { permissions: ['admin:config:units'] },
        });
        const patch = (h.state.updated.units || [])[0];
        expect(patch).toBeDefined();
        expect(Object.keys(patch).sort()).toEqual(['motto', 'name']);
    });
});

// -----------------------------------------------------------------------------
// intel:generate_summary refetches the dossier server-side
// -----------------------------------------------------------------------------
describe('intel:generate_summary client-trust', () => {
    it('hands the writer the subject id ALONE: a client dossier blob, records or prompt text never reach it', async () => {
        const S = '5ab1ec70-0000-4000-8000-000000000001';
        const user = { id: 5, permissions: ['intel:manage'] } as never;
        const result = await intelActions['intel:generate_summary']({
            subjectId: S, dossier: { targetId: 'TargetGuy', reports: [{ summary: 'INJECTED-PROMPT-CONTENT' }] }, prompt: 'INJECTED', organizationId: ORG_A, userId: 5, user,
        } as never);
        expect(result).toEqual({ generatedAt: '2026-10-11T00:00:00.000Z', model: 'gemini-2.5-flash' });
        expect(h.m9.aiReadArgs).toEqual([ORG_A, user, { subjectId: S }]);
        expect(JSON.stringify(h.m9.aiReadArgs)).not.toContain('INJECTED');
    });

    it('fails closed without an org context or a resolved member; nothing reaches the writer', async () => {
        await expect(
            intelActions['intel:generate_summary']({ subjectId: 'x', userId: 5, user: { id: 5 } as never }),
        ).rejects.toThrow(/organizationId is required/);
        await expect(
            intelActions['intel:generate_summary']({ subjectId: 'x', organizationId: ORG_A, userId: 5 }),
        ).rejects.toThrow(/no resolved member/);
        expect(h.m9.aiReadArgs).toBeNull();
    });

    it('is gated intel:manage in the permission map (matches the cache READ gate)', () => {
        expect(fullPermissionMap['intel:generate_summary']).toBe('intel:manage');
    });
});
