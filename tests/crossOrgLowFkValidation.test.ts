import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Tier E — LOW cross-org FK leaks via read-back embeds
// =============================================================================
// Two by-id writes accepted a client FK that is later rendered through an embed,
// leaking another tenant's data to the caller's org:
//   - createFleetGroup / updateFleetGroup: commanderId → commander:users embed
//     (name/avatar/rsi_handle). parentId validated too (integrity).
//   - updateUserSpecializations: specializationIds → specialization_tags embed
//     (name/description/icon); the fn now requires + validates organizationId.
// (The QM/finance operationId and wiki parentPageId candidates were re-audited as
// non-issues — never embedded/read back — and are intentionally NOT changed.)

const h = vi.hoisted(() => {
    const state = { rows: {} as Record<string, Array<Record<string, unknown>>>, touched: {} as Record<string, number>, order: [] as string[], fail: null as string | null };
    type Pred = { op: 'eq' | 'in' | 'is' | 'notIn'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        if (p.op === 'notIn') return !(p.val as string[]).includes(String(r[p.col]));
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });
    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
        let insertRows: Array<Record<string, unknown>> = [];
        let conflict: string[] = [];
        const settle = (): Array<Record<string, unknown>> => {
            if (verb !== 'select') state.order.push(`${table}:${verb}`);
            if (verb === 'upsert') {
                state.touched[table] = (state.touched[table] || 0) + insertRows.length;
                const kept = state.rows[table] ||= [];
                const same = (a: Record<string, unknown>, b: Record<string, unknown>) => conflict.every(c => String(a[c]) === String(b[c]));
                for (const r of insertRows) if (!kept.some(k => same(k, r))) kept.push({ ...r });
                return [];
            }
            if (verb === 'insert') {
                state.touched[table] = (state.touched[table] || 0) + insertRows.length;
                return insertRows.map((r, i) => ({ id: 7000 + i, ...r }));
            }
            const m = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update' || verb === 'delete') state.touched[table] = (state.touched[table] || 0) + m.length;
            if (verb === 'delete') state.rows[table] = (state.rows[table] || []).filter(r => !m.includes(r));
            return m;
        };
        const builder: any = {
            select: () => builder,
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: any, opts: { onConflict: string }) => { verb = 'upsert'; insertRows = Array.isArray(rows) ? rows : [rows]; conflict = opts.onConflict.split(','); return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            order: () => builder, limit: () => builder,
            not: (col: string, _op: string, val: string) => { preds.push({ op: 'notIn', col, val: val.replace(/[()]/g, '').split(',') }); return builder; },
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: unknown; error: { code: string } | null }) => unknown) =>
                resolve(state.fail === `${table}:${verb}` ? { data: null, error: { code: '57014' } } : { data: settle(), error: null }),
        };
        return builder;
    }
    const supabaseStub = { from: (t: string) => makeBuilder(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabaseStub, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } }));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));

import { createFleetGroup, updateFleetGroup } from '../lib/db/fleet';
import { updateUserSpecializations, MEMBER_SPECIALIZATIONS_MAX, MEMBER_SPECIALIZATIONS_WORDS } from '../lib/db/users';

const ORG = 'org-caller';
const FOREIGN = 'org-victim';

beforeEach(() => { h.state.rows = {}; h.state.touched = {}; h.state.order = []; h.state.fail = null; });

describe('fleet groups — commanderId / parentId must be in-org', () => {
    it('createFleetGroup refuses a foreign commander (embed PII leak)', async () => {
        h.state.rows.users = [{ id: 42, organization_id: FOREIGN }];
        await expect(createFleetGroup({ name: 'G', commanderId: 42 } as any, ORG))
            .rejects.toThrow(/Commander does not belong/i);
        expect(h.state.touched.fleet_groups || 0).toBe(0);
    });

    it('createFleetGroup refuses a foreign parent group', async () => {
        h.state.rows.fleet_groups = [{ id: 5, organization_id: FOREIGN }];
        await expect(createFleetGroup({ name: 'G', parentId: 5 } as any, ORG))
            .rejects.toThrow(/Parent fleet group does not belong/i);
        expect(h.state.touched.fleet_groups || 0).toBe(0);
    });

    // The org's system roles, Client first (lib/db/common.ts getSystemRoles reads them in id order).
    const roles = () => [1, 2, 3, 4].map((id) => ({ id, name: ['Client', 'Member', 'Dispatcher', 'Admin'][id - 1], is_system: true, organization_id: ORG }));

    it('createFleetGroup accepts an in-org commander (writes the row)', async () => {
        h.state.rows.roles = roles();
        h.state.rows.users = [{ id: 42, organization_id: ORG, role_id: 2 }];
        await createFleetGroup({ name: 'G', commanderId: 42 } as any, ORG);
        expect(h.state.touched.fleet_groups).toBe(1);
    });

    it('a Client never commands a fleet group (create or update): refused before any write', async () => {
        h.state.rows.roles = roles();
        h.state.rows.users = [{ id: 42, organization_id: ORG, role_id: 1 }];
        await expect(createFleetGroup({ name: 'G', commanderId: 42 } as any, ORG)).rejects.toThrow(/A Client cannot command a fleet group/);
        await expect(updateFleetGroup(1, { commanderId: 42 } as any, ORG)).rejects.toThrow(/A Client cannot command a fleet group/);
        expect(h.state.touched.fleet_groups || 0).toBe(0);
    });

    it('updateFleetGroup refuses a foreign commander', async () => {
        h.state.rows.users = [{ id: 42, organization_id: FOREIGN }];
        await expect(updateFleetGroup(1, { commanderId: 42 } as any, ORG))
            .rejects.toThrow(/Commander does not belong/i);
        expect(h.state.touched.fleet_groups || 0).toBe(0);
    });
});

describe('updateUserSpecializations — tags must be in-org', () => {
    it('refuses a foreign specialization tag (no write)', async () => {
        h.state.rows.specialization_tags = [{ id: 9, organization_id: FOREIGN }];
        await expect(updateUserSpecializations(7, [9], ORG))
            .rejects.toThrow(/do not belong to this organization/i);
        expect(h.state.touched.user_specializations || 0).toBe(0);
    });

    it('accepts in-org tags (writes them)', async () => {
        h.state.rows.specialization_tags = [{ id: 9, organization_id: ORG }, { id: 10, organization_id: ORG }];
        await updateUserSpecializations(7, [9, 10], ORG);
        expect(h.state.touched.user_specializations).toBe(2);
    });

    const held = () => (h.state.rows.user_specializations || []).map(r => [r.user_id, r.specialization_id]);
    const orgTags = (...ids: number[]) => { h.state.rows.specialization_tags = ids.map(id => ({ id, organization_id: ORG })); };

    it('the list sent is the list held: what is new added, what is gone taken off, another member untouched', async () => {
        orgTags(9, 10, 11);
        h.state.rows.user_specializations = [{ user_id: 7, specialization_id: 9 }, { user_id: 7, specialization_id: 10 }, { user_id: 8, specialization_id: 9 }];
        await updateUserSpecializations(7, [10, 11], ORG);
        expect(held()).toEqual([[7, 10], [8, 9], [7, 11]]);
        await updateUserSpecializations(7, [], ORG);
        expect(held()).toEqual([[8, 9]]);
    });

    it('one id sent many times is one row', async () => {
        orgTags(9);
        await updateUserSpecializations(7, Array(MEMBER_SPECIALIZATIONS_MAX).fill(9), ORG);
        expect(h.state.touched.user_specializations).toBe(1);
        expect(held()).toEqual([[7, 9]]);
    });

    it('a list past the bound, or no list, is refused in words before any read or write', async () => {
        orgTags(9);
        h.state.rows.user_specializations = [{ user_id: 7, specialization_id: 9 }];
        for (const bad of [Array(MEMBER_SPECIALIZATIONS_MAX + 1).fill(9), 'all', 9, null, undefined, { length: 2 }]) {
            await expect(updateUserSpecializations(7, bad, ORG)).rejects.toMatchObject({ name: 'BadRequest', message: MEMBER_SPECIALIZATIONS_WORDS });
        }
        for (const bad of [['9'], [9.5], [0], [-1], [null], [[9]], [Number.MAX_SAFE_INTEGER + 1]]) {
            await expect(updateUserSpecializations(7, bad, ORG)).rejects.toMatchObject({ name: 'BadRequest', message: 'Choose one from the list.' });
        }
        expect(h.state.order).toEqual([]);
        expect(held()).toEqual([[7, 9]]);
    });

    it('a write that fails never leaves the member with none', async () => {
        orgTags(9, 10);
        h.state.rows.user_specializations = [{ user_id: 7, specialization_id: 9 }];
        h.state.fail = 'user_specializations:upsert';
        await expect(updateUserSpecializations(7, [10], ORG)).rejects.toThrow('Failed to add specializations');
        expect(held()).toEqual([[7, 9]]);
        // The new one is on and the old one still there when only the last write fails, and it is said.
        h.state.fail = 'user_specializations:delete';
        await expect(updateUserSpecializations(7, [10], ORG)).rejects.toThrow('Failed to clear specializations');
        expect(held()).toEqual([[7, 9], [7, 10]]);
        h.state.fail = null;
        h.state.order = [];
        await updateUserSpecializations(7, [10], ORG);
        expect(h.state.order).toEqual(['user_specializations:upsert', 'user_specializations:delete']);
        expect(held()).toEqual([[7, 10]]);
    });

    it('a check of the tags that failed is not a foreign tag, and writes nothing', async () => {
        orgTags(9);
        h.state.fail = 'specialization_tags:select';
        await expect(updateUserSpecializations(7, [9], ORG)).rejects.toThrow('Failed to check the specializations');
        expect(h.state.order).toEqual([]);
    });

    it('fails closed when organizationId is missing', async () => {
        await expect(updateUserSpecializations(7, [9])).rejects.toThrow(/organizationId is required/i);
    });
});
