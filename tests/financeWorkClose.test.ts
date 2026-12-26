// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// What happens to the treasury's owed work when its rows go away or its module is switched off, and what
// deleting old records may delete (its operations rule moved there unchanged — and lib/db/organizations.ts
// updateOrgFeatures).
//
//   - switching Finances OFF closes the same two, after the switch is saved, on every save that
//     leaves it off; switching it on, or another module, closes nothing;
//   - the purge keeps an op that is ready to settle but not settled while it carries money: its
//     take or costs are not in the books. One with nothing recorded prunes, whatever its tracking
//     or the Finances switch; a settled op and an op concluded before v16 prune as before.
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
    resolves: [] as any[],
    resolveThrows: false,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? () => ({ httpSend: async () => ({ success: true }) })
            : k === 'from' ? withLogicTrees : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    createNotification: vi.fn(async () => null),
    resolveNotifications: vi.fn(async (input: unknown) => {
        if (h.resolveThrows) throw new Error('resolve blew up');
        h.resolves.push(input);
        return 3;
    }),
}));

import { makeTreasuryDb, ledgerRow, COLUMNS } from './fixtures/treasuryLedgerDb';
import { previewPurge, runPurge } from '../lib/db/purge';
import { updateOrgFeatures } from '../lib/db/organizations';
import { buildSettlementPlan } from '../lib/settlementPlan';

// PostgREST logic trees in `.or()` — `a.op.v,and(b.op.v,or(c.op.v,d.op.v))` — under SQL's
// three-valued logic. The shared fake reads only flat or() arms, so a nested filter is evaluated
// here, over the table's rows at the moment it is applied, and handed on as `.in('id', …)`. A term
// naming a column the table does not have throws, as PostgREST refuses it (42703).
type Tri = boolean | null;
function splitTopLevel(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const c of s) {
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
        cur += c;
    }
    out.push(cur);
    return out;
}
function logicTree(r: Row, table: string, body: string, joiner: 'and' | 'or'): Tri {
    const terms = splitTopLevel(body).map((t): Tri => {
        const group = /^(and|or)\((.*)\)$/.exec(t);
        if (group) return logicTree(r, table, group[2], group[1] as 'and' | 'or');
        const m = /^([a-z_][a-z0-9_]*)\.(not\.)?(eq|neq|gt|gte|lt|lte|is)\.(.+)$/.exec(t);
        if (!m) throw new Error(`unmodelled logic-tree term ${t}`);
        const [, col, not, op, raw] = m;
        if (!COLUMNS[table]?.has(col)) throw new Error(`column ${table}.${col} does not exist`);
        const v = r[col];
        let hit: Tri;
        if (op === 'is') {
            if (raw === 'null') hit = v === null || v === undefined;
            else if (raw === 'true' || raw === 'false') hit = v === (raw === 'true');
            else throw new Error(`unmodelled is.${raw}`);
        } else if (v === null || v === undefined) {
            hit = null;
        } else {
            const n = Number(raw);
            const c = typeof v === 'number' && Number.isFinite(n) ? v - n : String(v).localeCompare(raw);
            hit = ({ eq: c === 0, neq: c !== 0, gt: c > 0, gte: c >= 0, lt: c < 0, lte: c <= 0 } as Record<string, boolean>)[op];
        }
        return not && hit !== null ? !hit : hit;
    });
    if (joiner === 'or') return terms.includes(true) ? true : terms.includes(null) ? null : false;
    return terms.includes(false) ? false : terms.includes(null) ? null : true;
}
function withLogicTrees(table: string): unknown {
    const b = h.db.client.from(table) as Record<string, (...a: unknown[]) => unknown>;
    const flatOr = b.or;
    b.or = (expr: unknown) => {
        const text = String(expr);
        if (!/[()]/.test(text)) return flatOr(text);
        const ids = (h.db.tables[table] ?? []).filter((r) => logicTree(r, table, text, 'or') === true).map((r) => r.id);
        return b.in('id', ids);
    };
    return b;
}

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const T_OLD = '2025-01-01T00:00:00.000Z';
const CLOSED = { by: 'system', reason: 'closed' };
const TWO_CLOSES = [
    { organizationId: ORG, source: 'finance', scope: 'group', resolvedBy: CLOSED },
    { organizationId: ORG, source: 'operation', scope: 'group', resolvedBy: CLOSED, types: ['finance_payouts_owed'] },
];

const op = (id: string, org: string, over: Row = {}): Row => ({
    id, organization_id: org, name: id, status: 'Concluded', created_at: T_OLD, settle_ready_at: null, settled_at: null, settled_by: null,
    tracks_uec: false, total_uec: null, total_costs: 0, ...over,
});

beforeEach(() => {
    h.db = makeTreasuryDb({
        organizations: [
            { id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } },
            { id: OTHER, name: 'Other', slug: 'other', features: { finances: { enabled: true } } },
        ],
        users: [{ id: 7, organization_id: ORG, name: 'T', deleted_at: null }],
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 10, is_active: true },
            { id: 9, organization_id: OTHER, name: 'Theirs', type: 'general', balance_cached: 10, is_active: true },
        ],
        treasury_ledger_entries: [
            ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 10, status: 'confirmed', created_by_user_id: 7 }),
            ledgerRow({ organization_id: OTHER, account_id: 9, entry_type: 'deposit', amount: 10, status: 'confirmed', created_by_user_id: 7 }),
        ],
        operations: [
            op('settled', ORG, { settle_ready_at: T_OLD, settled_at: T_OLD, settled_by: 7, tracks_uec: true, total_uec: 500 }),
            op('ready', ORG, { settle_ready_at: T_OLD, tracks_uec: true, total_uec: 500 }),
            op('legacy', ORG),
            op('theirs', OTHER),
        ],
    });
    h.resolves = [];
    h.resolveThrows = false;
});

// ---------------------------------------------------------------------------
// resetFinancesData is RETIRED with admin:db:reset_finances (the ledger is append-only); tests/financeDispatch.test.ts
// holds that nothing can reach a treasury reset any more.

describe('switching Finances off', () => {
    it('closes both kinds of treasury owed work, after the switch is saved', async () => {
        h.db.beforeWrite = () => { expect(h.resolves).toEqual([]); };
        await updateOrgFeatures({ finances: { enabled: false } }, ORG);
        expect((h.db.tables.organizations[0].features as Record<string, unknown>).finances).toEqual({ enabled: false });
        expect(h.resolves).toEqual(TWO_CLOSES);
    });

    it('closes again on a save that leaves it off (finishing a close that failed half-way)', async () => {
        await updateOrgFeatures({ finances: { enabled: false } }, ORG);
        await updateOrgFeatures({ finances: { enabled: false } }, ORG);
        expect(h.resolves).toEqual([...TWO_CLOSES, ...TWO_CLOSES]);
    });

    it.each([
        ['switching it on', { finances: { enabled: true } }],
        ['another module off', { marketplace: { enabled: false } }],
    ])('%s closes nothing', async (_l, patch) => {
        await updateOrgFeatures(patch, ORG);
        expect(h.resolves).toEqual([]);
    });

    it('a failed close is said in words, and the switch stays saved', async () => {
        h.resolveThrows = true;
        // What happened, and nothing more: the Features tab has no Save to press again.
        const err = await updateOrgFeatures({ finances: { enabled: false } }, ORG).catch((e: unknown) => e);
        expect((err as Error).message).toBe('Finances was switched off, but its open review items could not be cleared.');
        expect((h.db.tables.organizations[0].features as Record<string, unknown>).finances).toEqual({ enabled: false });
    });

    it('a refused save closes nothing', async () => {
        h.db.fail = (c) => (c.verb === 'update' && c.table === 'organizations' ? { code: '40001', message: 'serialization failure' } : null);
        await expect(updateOrgFeatures({ finances: { enabled: false } }, ORG)).rejects.toThrow();
        expect(h.resolves).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
/** Delete old concluded operations the way the console does: preview, then confirm with the phrase it gave. */
async function purgeOps(): Promise<{ confirmed: number; deleted: number }> {
    const preview = await previewPurge(ORG, 'operations', 30);
    const out = await runPurge(ORG, 7, 'operations', 30, preview.phrase);
    return { confirmed: out.confirmed, deleted: out.deleted };
}

describe('deleting old concluded operations', () => {
    it('keeps an op that is ready but not settled; prunes a settled op and an op concluded before v16', async () => {
        const out = await purgeOps();
        expect(out).toEqual({ confirmed: 2, deleted: 2 });
        expect(h.db.tables.operations.map((o) => o.id).sort()).toEqual(['ready', 'theirs']);
    });

    it('prunes a ready, unsettled op with no money on it, whatever its tracking; keeps one that carries a take or costs', async () => {
        const ready = { settle_ready_at: T_OLD };
        h.db.tables.operations.push(
            op('untracked-empty', ORG, { ...ready, tracks_uec: false }),
            op('untracked-null-tracking', ORG, { ...ready, tracks_uec: null }),
            op('tracked-zero', ORG, { ...ready, tracks_uec: true, total_uec: 0 }),
            op('tracked-null-take', ORG, { ...ready, tracks_uec: true, total_uec: null }),
            // Tracking switched off after the take was recorded: the take is still the only record of it.
            op('untracked-with-take', ORG, { ...ready, tracks_uec: false, total_uec: 50_000 }),
            op('costs-only', ORG, { ...ready, tracks_uec: true, total_uec: 0, total_costs: 12_000 }),
            op('costs-only-null-take', ORG, { ...ready, tracks_uec: true, total_uec: null, total_costs: 12_000 }),
        );

        const out = await purgeOps();

        expect(out).toEqual({ confirmed: 6, deleted: 6 });
        expect(h.db.tables.operations.map((o) => o.id).sort()).toEqual(['costs-only', 'costs-only-null-take', 'ready', 'theirs', 'untracked-with-take']);
    });

    it('with Finances off the same rule holds: nothing recorded prunes, a take is kept for when it is switched back on', async () => {
        (h.db.tables.organizations[0] as Row).features = { finances: { enabled: false } };
        h.db.tables.operations.push(op('empty', ORG, { settle_ready_at: T_OLD }));

        await purgeOps();

        expect(h.db.tables.operations.map((o) => o.id).sort()).toEqual(['ready', 'theirs']);
    });

    it('keeps exactly the ready, unsettled ops the settlement would not call nothing_to_settle', async () => {
        const grid: Row[] = [];
        for (const tracks of [true, false, null]) {
            for (const uec of [null, 0, 1, 500]) {
                for (const costs of [0, 1, 200]) grid.push(op(`g-${String(tracks)}-${String(uec)}-${costs}`, ORG, { settle_ready_at: T_OLD, tracks_uec: tracks, total_uec: uec, total_costs: costs }));
            }
        }
        h.db.tables.operations = grid.map((r) => ({ ...r }));

        await purgeOps();

        const kept = new Set(h.db.tables.operations.map((o) => o.id));
        for (const r of grid) {
            const plan = buildSettlementPlan({
                organizationId: ORG,
                op: {
                    id: String(r.id), status: 'Concluded', tracksUec: r.tracks_uec as boolean | null, totalUec: r.total_uec as number | null,
                    totalCosts: r.total_costs as number, payoutMode: 'equal', activeStartTime: null, activeEndTime: null, settleReadyAt: T_OLD, settledAt: null,
                },
                participants: [],
                costLog: [],
                basis: { state: 'live', basis: { v: 1, mode: 'equal', percent: 0, per_hull: 0, weights: [], hulls: [] } },
                nowMs: 0,
            });
            expect(kept.has(r.id), String(r.id)).toBe(!plan.blockers.includes('nothing_to_settle'));
        }
    });
});
