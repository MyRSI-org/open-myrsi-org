import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A member who leaves stops offering to craft
// =============================================================================
// Removal is a SOFT delete (deleteUser stamps deleted_at), and the Blueprint
// Manager keeps the departed member's registry rows on purpose — a blueprint is
// org history. `offers_crafting` is not history though: it is the live consent
// flag that publishes an item to the CLIENT-visible craftable list
// (listCraftableItems) and the only thing that admits a new crafting request
// (resolveCraftableItemName). Left set, a member who has left the org keeps
// advertising work nobody can do, and Clients keep raising requests against it.
//
// The fix is on the WRITE path by necessity. Filtering the departed owner out of
// the read would mean joining `users` from the Client query, and that
// owner-bearing join is exactly what the two-read split in lib/db/blueprints.ts
// exists to make impossible — the Client learns WHAT the org can craft, never
// WHO owns the blueprint.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** Force the next query against this table to resolve with an error. */
        errorOn: null as null | { table: string; error: { code?: string; message?: string } },
        /** Tables an UPDATE actually touched, for asserting scope. */
        updates: [] as Array<{ table: string; payload: Record<string, unknown>; preds: Array<[string, unknown]> }>,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'insert' | 'delete' = 'select';
        let payload: Record<string, unknown> = {};

        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([c, v]) => (v === null ? r[c] == null : String(r[c]) === String(v))));

        const settle = (): { data: Array<Record<string, unknown>> | null; error: unknown } => {
            if (state.errorOn && state.errorOn.table === table) {
                const { error } = state.errorOn;
                state.errorOn = null;
                return { data: null, error };
            }
            if (verb === 'update') {
                const rows = matched();
                if (rows.length) state.updates.push({ table, payload, preds: [...preds] });
                rows.forEach(r => Object.assign(r, payload));
                return { data: rows.map(r => ({ ...r })), error: null };
            }
            return { data: matched().map(r => ({ ...r })), error: null };
        };

        const builder: Record<string, unknown> = {
            select: () => builder,
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: () => { verb = 'insert'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            is: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            in: () => builder, or: () => builder, ilike: () => builder, gt: () => builder,
            order: () => builder, limit: () => builder,
            single: async () => { const { data, error } = settle(); return { data: data?.[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: data?.[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    }

    return {
        state,
        common: {
            supabase: { from: (t: string) => makeBuilder(t) },
            handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
            broadcastToOrg: vi.fn(),
            getSystemRoles: vi.fn(async () => []),
            // Real shape: swallow the error and hand back the fallback.
            safeFetch: async (q: PromiseLike<{ data: unknown; error: unknown }>, fallback: unknown) => {
                const { data, error } = await q;
                return error ? fallback : (data ?? fallback);
            },
        },
    };
});

vi.mock('../lib/db/common.js', () => h.common);
vi.mock('../lib/db/organizations.js', () => ({
    updateOrgMemberCount: vi.fn(async () => undefined),
    canAddMember: vi.fn(async () => true),
    calculateMemberCount: vi.fn(async () => 0),
    getTierLimits: vi.fn(async () => ({})),
}));
vi.mock('../lib/discord.js', () => ({
    getDiscordMember: vi.fn(async () => null),
    pushDiscordRolesForUser: vi.fn(async () => undefined),
    getDiscordUserById: vi.fn(async () => null),
    buildGlobalAvatarUrl: vi.fn(() => null),
}));

const { withdrawCraftingOffers, listCraftableItems } = await import('../lib/db/blueprints');
const { deleteUser } = await import('../lib/db/users');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const LEAVER = 7;
const STAYER = 8;

beforeEach(() => {
    h.state.errorOn = null;
    h.state.updates = [];
    h.state.rows = {
        users: [
            { id: LEAVER, organization_id: ORG, deleted_at: null },
            { id: STAYER, organization_id: ORG, deleted_at: null },
        ],
        blueprints: [
            { id: 1, organization_id: ORG, owner_id: LEAVER, item_name: 'Ballista', category: 'weapon', qm_catalog_id: null, offers_crafting: true },
            { id: 2, organization_id: ORG, owner_id: LEAVER, item_name: 'Prototype', category: null, qm_catalog_id: null, offers_crafting: false },
            { id: 3, organization_id: ORG, owner_id: STAYER, item_name: 'Scalpel', category: 'medical', qm_catalog_id: null, offers_crafting: true },
            // Same numeric owner id, different tenant. The service-role client
            // bypasses RLS, so org scope here is the only boundary.
            { id: 4, organization_id: OTHER_ORG, owner_id: LEAVER, item_name: 'Foreign', category: null, qm_catalog_id: null, offers_crafting: true },
        ],
    };
});

const bp = (id: number) => h.state.rows.blueprints.find(r => r.id === id)!;

describe('withdrawCraftingOffers', () => {
    it('withdraws only that member’s live offers', async () => {
        const n = await withdrawCraftingOffers(LEAVER, ORG);
        expect(n).toBe(1);
        expect(bp(1).offers_crafting).toBe(false);
        // Untouched: already off, and someone else’s.
        expect(bp(2).offers_crafting).toBe(false);
        expect(bp(3).offers_crafting).toBe(true);
    });

    it('does NOT delete the registry rows — a blueprint is org history', async () => {
        await withdrawCraftingOffers(LEAVER, ORG);
        expect(h.state.rows.blueprints).toHaveLength(4);
        expect(bp(1).item_name).toBe('Ballista');
    });

    it('is org-scoped: the same owner id in another tenant is untouched', async () => {
        await withdrawCraftingOffers(LEAVER, ORG);
        expect(bp(4).offers_crafting).toBe(true);
        const write = h.state.updates.find(u => u.table === 'blueprints');
        expect(write!.preds).toContainEqual(['organization_id', ORG]);
        // requireIntId hands PostgREST a validated digits-only string, never the
        // raw value — so the filter cannot carry filter syntax.
        expect(write!.preds).toContainEqual(['owner_id', String(LEAVER)]);
    });

    it('refuses a non-integer owner id rather than building a filter from it', async () => {
        await expect(withdrawCraftingOffers('7,offers_crafting.neq.x' as unknown as number, ORG)).rejects.toThrow();
        expect(bp(3).offers_crafting).toBe(true);
    });

    it('fails closed on a missing organizationId rather than sweeping every tenant', async () => {
        await expect(withdrawCraftingOffers(LEAVER, '')).rejects.toThrow(/organizationId is required/);
        expect(bp(4).offers_crafting).toBe(true);
    });

    // The Blueprint Manager is an optional module: an org that has never run the
    // migration has no table, and that must not be reported as a failure.
    it('treats a missing table as nothing-to-do, not an error', async () => {
        h.state.errorOn = { table: 'blueprints', error: { code: '42P01', message: 'relation does not exist' } };
        await expect(withdrawCraftingOffers(LEAVER, ORG)).resolves.toBe(0);
    });

    it('still surfaces a real database failure to its caller', async () => {
        h.state.errorOn = { table: 'blueprints', error: { code: '08006', message: 'connection failure' } };
        await expect(withdrawCraftingOffers(LEAVER, ORG)).rejects.toThrow();
    });
});

describe('deleteUser — the departed member drops off the craftable list', () => {
    it('withdraws their offers as part of the removal', async () => {
        await deleteUser(LEAVER, ORG);
        expect(bp(1).offers_crafting).toBe(false);
        expect(bp(3).offers_crafting).toBe(true);   // the member who stayed
    });

    // End-to-end on the read a Client actually sees: their item is gone, and the
    // remaining member's is not — proving the withdrawal, not an empty list.
    it('their item disappears from the Client-visible craftable list', async () => {
        const before = (await listCraftableItems(ORG)).map(i => i.itemName);
        expect(before).toContain('Ballista');
        await deleteUser(LEAVER, ORG);
        const after = (await listCraftableItems(ORG)).map(i => i.itemName);
        expect(after).not.toContain('Ballista');
        expect(after).toContain('Scalpel');
    });

    // The removal is the important operation; the optional module is not allowed
    // to block it. The user must still end up soft-deleted and session-revoked.
    it('completes the removal even when the blueprint write fails', async () => {
        h.state.errorOn = { table: 'blueprints', error: { code: '08006', message: 'connection failure' } };
        await expect(deleteUser(LEAVER, ORG)).resolves.toBeUndefined();
        const user = h.state.rows.users.find(u => u.id === LEAVER)!;
        expect(user.deleted_at).not.toBeNull();
        expect(user.tokens_valid_from).toBeTruthy();
    });

    it('refuses a cross-org target before touching anything', async () => {
        await expect(deleteUser(LEAVER, OTHER_ORG)).rejects.toThrow(/not found in this organization/);
        expect(bp(4).offers_crafting).toBe(true);
    });
});
