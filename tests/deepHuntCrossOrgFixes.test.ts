import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Deep security hunt — client-supplied FK in-org asserts
// =============================================================================
// The service-role client bypasses RLS, so a write that persists a CLIENT-SUPPLIED
// foreign-key VALUE must confirm that id is in the caller's org BEFORE using it —
// otherwise a later to-one PostgREST embed (which resolves purely by FK) leaks the
// foreign org's row. These pin the in-org guards added for the confirmed findings:
//   qm-2   createInventoryItem    — catalogId / locationId (quartermaster_catalog/_locations)
//   qm-3   updateInventoryItem    — locationId (quartermaster_locations)
// Each refusal seeds the FK row in a FOREIGN org and asserts the helper throws AND
// performs no write (touched table == 0). Behaviour-true Supabase stub mirrors
// tests/bolaAuditFkFixes.test.ts.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
        inserted: [] as Array<{ table: string; row: Record<string, unknown> }>,
    };

    type Pred = { op: 'eq' | 'in' | 'is'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let insertRows: Array<Record<string, unknown>> = [];
        let countMode = false;

        const settle = (): Array<Record<string, unknown>> => {
            if (verb === 'insert') {
                state.touched[table] = (state.touched[table] || 0) + insertRows.length;
                for (const row of insertRows) state.inserted.push({ table, row });
                return insertRows.map((r, i) => ({ id: 1000 + i, created_at: '2026-01-01T00:00:00Z', ...r }));
            }
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update' || verb === 'delete') {
                state.touched[table] = (state.touched[table] || 0) + matched.length;
            }
            return matched;
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            or: () => builder,
            not: () => builder,
            ilike: () => builder,
            gte: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: Array<Record<string, unknown>> | null; count?: number; error: null }) => unknown) => {
                const data = settle();
                return resolve(countMode ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        // A line's writer takes the short lease first; it is granted here.
        rpc: async (name?: string) => ({ data: name === 'try_acquire_cron_lock' ? true : null, error: null }),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: () => undefined,
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: () => undefined,
    sendPushToStaff: () => undefined,
    sendPushToCommand: () => undefined,
}));

import { ANNOUNCEMENT_CHANNEL_NOT_DISCORD_WORDS, createOperation, updateOperationDetails } from '../lib/db/ops';
import { createInventoryItem, updateInventoryItem } from '../lib/db/quartermaster';

const ORG = 'org-caller';
const FOREIGN = 'org-victim';

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
    h.state.inserted = [];
});

describe('unit/location FKs must be in-org', () => {
    it('refuses a foreign unitId (no operation write)', async () => {
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        await expect(createOperation({ userId: 1, organizationId: ORG, name: 'X', type: 'PvP', unitId: 9 } as any))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operations || 0).toBe(0);
    });

    it('refuses a foreign locationId (no operation write)', async () => {
        h.state.rows.locations = [{ id: 9, organization_id: FOREIGN }];
        await expect(createOperation({ userId: 1, organizationId: ORG, name: 'X', type: 'PvP', locationId: 9 } as any))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operations || 0).toBe(0);
    });

    it('an announcement channel that is not a Discord id is stored as none and said in words; one that is, normalised', async () => {
        const draft = { userId: 1, organizationId: ORG, name: 'X', type: 'PvP', postDiscordAnnouncement: true };
        const opRows = () => h.state.inserted.filter((i) => i.table === 'operations').map((i) => i.row);
        for (const bad of ['general', '..', '../../guilds/1', '444444444444444444?x', 'chan-1']) {
            h.state.inserted = [];
            const made = await createOperation({ ...draft, discordAnnouncementChannelId: bad } as any) as { announcementNotice?: string };
            expect(opRows()).toHaveLength(1);
            expect(opRows()[0].discord_announcement_channel_id).toBeNull();
            expect(made.announcementNotice).toBe(ANNOUNCEMENT_CHANNEL_NOT_DISCORD_WORDS);
            expect(JSON.stringify(opRows()[0])).not.toContain(bad === 'general' ? 'general' : bad);
        }
        expect(ANNOUNCEMENT_CHANNEL_NOT_DISCORD_WORDS).toBe('The operation was created. The announcement channel is not a Discord channel, so nothing was posted.');
        h.state.inserted = [];
        const made = await createOperation({ ...draft, discordAnnouncementChannelId: ' 444444444444444444 ' } as any) as { announcementNotice?: string };
        expect(opRows()[0].discord_announcement_channel_id).toBe('444444444444444444');
        expect(made.announcementNotice).toBeUndefined();
        h.state.inserted = [];
        await createOperation({ ...draft, postDiscordAnnouncement: false, discordAnnouncementChannelId: 'general' } as any);
        expect(opRows()[0].discord_announcement_channel_id).toBeNull();
    });

    it('refuses a foreign unitId passed as a numeric STRING (PostgREST-coercion bypass)', async () => {
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        await expect(createOperation({ userId: 1, organizationId: ORG, name: 'X', type: 'PvP', unitId: '9' } as any))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operations || 0).toBe(0);
    });

    it('refuses a truthy-but-non-numeric unitId (fail-closed, no operation write)', async () => {
        await expect(createOperation({ userId: 1, organizationId: ORG, name: 'X', type: 'PvP', unitId: 'abc' } as any))
            .rejects.toThrow(/not valid for this organization/i);
        expect(h.state.touched.operations || 0).toBe(0);
    });

    it('refuses a foreign additionalLocationId (no operation write)', async () => {
        h.state.rows.locations = [{ id: 9, organization_id: FOREIGN }];
        await expect(createOperation({ userId: 1, organizationId: ORG, name: 'X', type: 'PvP', additionalLocationIds: [9] } as any))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operations || 0).toBe(0);
    });

    it('accepts an in-org unitId + locationId (the op insert runs)', async () => {
        h.state.rows.units = [{ id: 9, organization_id: ORG }];
        h.state.rows.locations = [{ id: 8, organization_id: ORG }];
        await createOperation({ userId: 1, organizationId: ORG, name: 'X', type: 'PvP', unitId: 9, locationId: 8 } as any).catch(() => {});
        expect(h.state.touched.operations).toBe(1);
    });
});

describe('unit/location FKs must be in-org', () => {
    it('refuses a foreign unitId (no operation update)', async () => {
        h.state.rows.operations = [{ id: 'op-1', organization_id: ORG }];
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        await expect(updateOperationDetails('op-1', { unitId: 9 } as any, 1, ORG))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operations || 0).toBe(0);
    });

    it('refuses a foreign locationId (no operation update)', async () => {
        h.state.rows.operations = [{ id: 'op-1', organization_id: ORG }];
        h.state.rows.locations = [{ id: 9, organization_id: FOREIGN }];
        await expect(updateOperationDetails('op-1', { locationId: 9 } as any, 1, ORG))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operations || 0).toBe(0);
    });

    it('refuses a foreign unitId passed as a numeric STRING (coercion bypass)', async () => {
        h.state.rows.operations = [{ id: 'op-1', organization_id: ORG }];
        h.state.rows.units = [{ id: 9, organization_id: FOREIGN }];
        await expect(updateOperationDetails('op-1', { unitId: '9' } as any, 1, ORG))
            .rejects.toThrow(/not in this operation's organization/i);
        expect(h.state.touched.operations || 0).toBe(0);
    });
});

describe('markerIds must be in-org', () => {
    it('refuses a foreign markerId (no limiting-marker write)', async () => {
        h.state.rows.operations = [{ id: 'op-1', organization_id: ORG }];
        h.state.rows.security_limiting_markers = [{ id: 9, organization_id: FOREIGN }];
        await expect(updateOperationDetails('op-1', { markerIds: [9] } as any, 1, ORG))
            .rejects.toThrow(/not valid for this organization/i);
        expect(h.state.touched.operation_limiting_markers || 0).toBe(0);
    });
});

describe('qm-2 createInventoryItem — catalog/location FKs must be in-org', () => {
    it('refuses a foreign (custom) catalogId (no inventory write)', async () => {
        h.state.rows.quartermaster_catalog = [{ id: 5, organization_id: FOREIGN }];
        await expect(createInventoryItem(ORG, 1, { catalogId: 5, initialQuantity: 1 } as any))
            .rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.touched.quartermaster_inventory || 0).toBe(0);
    });

    it('refuses a foreign locationId (no inventory write)', async () => {
        h.state.rows.quartermaster_locations = [{ id: 5, organization_id: FOREIGN }];
        await expect(createInventoryItem(ORG, 1, { customName: 'Custom', locationId: 5, initialQuantity: 1 } as any))
            .rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.touched.quartermaster_inventory || 0).toBe(0);
    });

    it('accepts a PLATFORM catalog row (organization_id IS NULL) — the insert runs', async () => {
        h.state.rows.quartermaster_catalog = [{ id: 5, organization_id: null }];
        await createInventoryItem(ORG, 1, { catalogId: 5, initialQuantity: 0 } as any).catch(() => {});
        expect(h.state.touched.quartermaster_inventory).toBe(1);
    });
});

describe('qm-3 updateInventoryItem — locationId must be in-org', () => {
    it('refuses a foreign locationId (no inventory update)', async () => {
        h.state.rows.quartermaster_locations = [{ id: 5, organization_id: FOREIGN }];
        await expect(updateInventoryItem(ORG, { id: 1, locationId: 5 } as any))
            .rejects.toThrow(/does not belong to this organization/i);
        expect(h.state.touched.quartermaster_inventory || 0).toBe(0);
    });
});
