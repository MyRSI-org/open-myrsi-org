import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A member gone, their CLAIMED crafting requests go back to the open board (lib/db/logisticsGone.ts, the hook every way a member
// leaves runs; lib/db/blueprints.ts releaseClaimsOf). Driven through logisticsMemberGone against a small table fake: the release
// itself is releaseBlueprintRequest's (tests/blueprintLifecycle.test.ts pins its CAS). Pinned here: which rows move, which stay,
// who is owed the build again and who is told.
// =============================================================================

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        notices: [] as Array<Record<string, unknown>>,
        failRead: false,
    };
    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        const nulls: string[] = [];
        let verb: 'select' | 'update' = 'select';
        let payload: unknown = null;
        const matched = () => (state.rows[table] || []).filter((r) =>
            preds.every(([c, v]) => String(r[c]) === String(v)) && nulls.every((c) => r[c] == null));
        const settle = () => {
            if (state.failRead && table === 'blueprint_requests' && verb === 'select') return { data: null, error: { code: 'XX000', message: 'down' } };
            if (verb === 'update') {
                const rows = matched();
                rows.forEach((r) => Object.assign(r, payload));
                return { data: rows.map((r) => ({ ...r })), error: null };
            }
            return { data: matched().map((r) => ({ ...r })), error: null };
        };
        const builder: Record<string, unknown> = {
            select: () => builder,
            update: (p: unknown) => { verb = 'update'; payload = p; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            is: (c: string, v: unknown) => { if (v === null) nulls.push(c); return builder; },
            in: () => builder, or: () => builder, order: () => builder, limit: () => builder, neq: () => builder, not: () => builder,
            maybeSingle: async () => { const { data, error } = settle(); return { data: data?.[0] ?? null, error }; },
            single: async () => { const { data, error } = settle(); return { data: data?.[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    }
    return { state, supabaseStub: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
}));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    notify: async (input: Record<string, unknown>) => { h.state.notices.push(input); return { recipientIds: [] }; },
    resolveNotifications: async () => undefined,
}));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    usersHoldingPermission: async (_org: string, _perm: string, opts?: { excludeUserIds?: number[] }) =>
        ({ ids: [GONE, OTHER_CRAFTER, REQUESTER].filter((id) => !(opts?.excludeUserIds ?? []).includes(id)) }),
}));
// The other two closes of the hook are tests/qmUnitAsk.test.ts's and tests/logisticsSupply.test.ts's.
vi.mock('../lib/db/qmUnitAsks', () => ({ closeUnitAsksOfMember: async () => ({ closed: [] }) }));
vi.mock('../lib/db/logisticsSupply', () => ({ closeSupplyOffersOfMember: async () => ({ offers: [] }) }));

const { logisticsMemberGone } = await import('../lib/db/logisticsGone');
const { CRAFT_CLAIM_RETURNED_WORDS, CRAFT_OWED_WORDS } = await import('../lib/db/blueprints');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const GONE = 7;
const OTHER_CRAFTER = 8;
const REQUESTER = 3;

const request = (id: number, over: Record<string, unknown>) => ({
    id, organization_id: ORG, requester_id: REQUESTER, crafter_id: GONE, status: 'claimed', item_name: 'Ballista', quantity: 1,
    blueprint_id: 5, qm_catalog_id: null, materials_note: null, offer_price_uec: null, marketplace_contract_id: null,
    claimed_at: 't', ready_at: null, delivered_at: null, completed_at: null, cancelled_at: null, cancel_reason: null,
    created_at: 't', updated_at: 't', ...over,
});
const rowOf = (id: number) => h.state.rows.blueprint_requests.find((r) => r.id === id)!;

beforeEach(() => {
    h.state.notices = [];
    h.state.failRead = false;
    h.state.rows = {
        blueprint_requests: [
            request(1, {}),
            request(2, { status: 'ready', ready_at: 't' }),
            request(3, { crafter_id: OTHER_CRAFTER }),
            request(4, { organization_id: OTHER_ORG }),
        ],
    };
});

describe('a member gone: their claimed crafting requests go back to the board', () => {
    it('their claim in this org opens again; a ready craft, another crafter\'s claim and another org\'s row stay', async () => {
        await logisticsMemberGone(ORG, GONE);
        expect(rowOf(1)).toMatchObject({ status: 'open', crafter_id: null, claimed_at: null, blueprint_id: null });
        expect(rowOf(2)).toMatchObject({ status: 'ready', crafter_id: GONE });
        expect(rowOf(3)).toMatchObject({ status: 'claimed', crafter_id: OTHER_CRAFTER });
        expect(rowOf(4)).toMatchObject({ status: 'claimed', crafter_id: GONE });
    });

    it('owed again to the crafters, never the gone member nor the requester; the requester told in fixed words', async () => {
        await logisticsMemberGone(ORG, GONE);
        const owed = h.state.notices.filter((n) => n.kind === 'action');
        expect(owed).toHaveLength(1);
        expect(owed[0]).toMatchObject({ organizationId: ORG, source: 'blueprint', sourceId: '1', title: CRAFT_OWED_WORDS.title, to: { users: [OTHER_CRAFTER] } });
        const told = h.state.notices.filter((n) => n.kind === 'fyi');
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({
            organizationId: ORG, to: { users: [REQUESTER] }, category: 'about_me', source: 'blueprint', sourceId: '1',
            title: CRAFT_CLAIM_RETURNED_WORDS.title, body: CRAFT_CLAIM_RETURNED_WORDS.body, excludeUserIds: [GONE],
        });
        expect(JSON.stringify(told[0])).not.toContain('Ballista');
    });

    it('a read that fails is the site\'s to log: the hook throws, and nothing moved', async () => {
        h.state.failRead = true;
        await expect(logisticsMemberGone(ORG, GONE)).rejects.toThrow();
        expect(rowOf(1).status).toBe('claimed');
    });
});
