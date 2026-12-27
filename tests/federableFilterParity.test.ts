// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// 16.0.6 perf: the scheduled pull's "anything newer?" probes are the serve's own filters
// =============================================================================
// An idle pull skips the partner's three list reads on the word of three probes (lib/db/sweeps/federationFacts.ts). A probe
// narrower than the serve would skip a record for good, so both apply ONE definition per list (FEDERABLE_REPORT_FILTERS,
// FEDERABLE_WARRANT_FILTERS, federableBulletinFilters, lib/db/system.ts). Held two ways:
//   - the statements: each probe carries exactly the serve's filters, the org and cursor apart (its `.or()` tree instead);
//   - the rows: for every row that varies each filter column (and the org and the instant), the probe names the partner
//     exactly when the serve would send that row, from the same cursor. Mutant: drop or change one filter in either place and
//     a row goes red here.

const h = vi.hoisted(() => ({ store: null as unknown as RowStore }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeRowStore } = await import('./fixtures/upliftRowStore');
    h.store = makeRowStore();
    return {
        supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { makeRowStore } = await import('./fixtures/upliftRowStore');
const { getPublicFeedData } = await import('../lib/db/system');
const { FederationRunFacts } = await import('../lib/db/sweeps/federationFacts');

const SRC = '11111111-1111-4111-8111-111111111111';
const OTHER = '33333333-3333-4333-8333-333333333333';
const IMPORTER = '22222222-2222-4222-8222-222222222222';
const SINCE = '2026-12-01T00:00:00.000Z';
const BEFORE = '2026-11-30T23:59:59.000Z';
const AFTER = '2026-12-01T00:00:01.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2026-01-01T00:00:00.000Z';

function seed(tables: Record<string, Row[]> = {}) {
    h.store = makeRowStore({
        // A permissive source: the ceiling at the top, no caveat, no member to protect, so the serve sends every row its lists read.
        settings: [{ organization_id: SRC, key: 'intelSharingConfig', value: { maxShareableClearance: 5 } }],
        security_limiting_markers: [], intel_report_limiting_markers: [], intel_bulletin_limiting_markers: [], warrant_limiting_markers: [],
        intel_subjects: [], users: [], intel_reports: [], warrants: [], intel_bulletins: [],
        ...tables,
    });
}

/** Does the probe say the partner may have something newer than SINCE (null: it cannot say it is idle)? */
async function probeBusy(): Promise<boolean> {
    const facts = new FederationRunFacts([IMPORTER], new Map([[IMPORTER, [{ id: 'f1', organization_id: IMPORTER, partner_organization_id: SRC, last_synced_at: SINCE }]]]));
    return (await facts.forOrg(IMPORTER)!.pull.idleWindow(SRC, SINCE)) === null;
}

/** Every combination of the given columns' values, as rows. */
function combos(base: Row, axes: Record<string, unknown[]>): Row[] {
    let out: Row[] = [base];
    for (const [col, vals] of Object.entries(axes)) out = out.flatMap((r) => vals.map((v) => ({ ...r, [col]: v })));
    return out.map((r, i) => ({ ...r, id: `${String(base.kind)}-${i}` }));
}

const reportRows = combos({ kind: 'r', target_id: 'Raider', subject_id: null, subject_type: 'Organization', threat_level: 'High', tags: [], summary: 's', affiliated_org: null, classification_level: 0 }, {
    organization_id: [SRC, OTHER], created_at: [BEFORE, AFTER], source_feed_id: [null, 'feed-1'], created_by_id: [null, 7],
    record_kind: ['report', 'encounter'], review_state: ['accepted', 'unverified'], request_id: [null, 'SR-1'],
    external_id: [null, 'x-1'], origin: ['local', 'ext'],
});
const warrantRows = combos({ kind: 'w', target_rsi_handle: null, reason: 'r', action: 'a', uec_reward: 0 }, {
    organization_id: [SRC, OTHER], created_at: [BEFORE, AFTER], status: ['Active', 'Standing', 'Revoked'], source_feed_id: [null, 'feed-1'],
    external_id: [null, 'x-1'], source_label: [null, 'Ally'],
    closed_at: [null, PAST], classification_level: [0, 1], severity: [null, 'notice', 'high'],
});
const bulletinRows = combos({ kind: 'b', title: 't', body: 'b', threat_level: 'High', location: null, classification_level: 0, subject_id: null, subject_kind: null, subject_handle: null }, {
    organization_id: [SRC, OTHER], created_at: [BEFORE, AFTER], expires_at: [FUTURE, PAST], source_bulletin_id: [null, 'b-0'], source_organization_name: [null, 'Ally'],
    shared_with_allies: [true, false, null],
});

describe('the probe names the partner exactly when the serve would send a row (the same cursor)', () => {
    it.each([
        ['reports', 'intel_reports', reportRows, 'reports'],
        ['advisories', 'warrants', warrantRows, 'warrants'],
        ['bulletins', 'intel_bulletins', bulletinRows, 'bulletins'],
    ] as const)('%s: every combination of the filter columns', async (_l, table, rows, key) => {
        let sent = 0;
        for (const row of rows) {
            seed({ [table]: [{ ...row }] });
            const served = (await getPublicFeedData(SINCE, SRC))[key].length > 0;
            seed({ [table]: [{ ...row }] });
            expect({ row: row.id, busy: await probeBusy() }).toEqual({ row: row.id, busy: served });
            if (served) sent += 1;
        }
        // Each list has rows on both sides of the line.
        expect(sent).toBeGreaterThan(0);
        expect(sent).toBeLessThan(rows.length);
    });
});

describe('the statements: each probe carries the serve\'s filters, its org and cursor as one `.or()` tree', () => {
    beforeEach(() => seed());
    const strip = (c: RowStore['calls'][number]) => ({
        preds: c.preds.filter((p) => p.col !== 'organization_id' && !(p.col === 'created_at' && p.op === 'gt'))
            .map((p) => (p.col === 'expires_at' ? { op: p.op, col: p.col } : p)),
        ors: c.ors.filter((o) => !o.startsWith('and(organization_id.eq.')),
    });
    it('reports, advisories and bulletins', async () => {
        await getPublicFeedData(SINCE, SRC);
        const serve = h.store.calls.filter((c) => ['intel_reports', 'warrants', 'intel_bulletins'].includes(c.table));
        h.store.calls.length = 0;
        await probeBusy();
        const probes = h.store.calls.filter((c) => ['intel_reports', 'warrants', 'intel_bulletins'].includes(c.table));
        expect(probes.map((c) => c.table).sort()).toEqual(serve.map((c) => c.table).sort());
        for (const p of probes) {
            const s = serve.find((c) => c.table === p.table)!;
            expect(strip(p)).toEqual(strip(s));
            // The serve's org and cursor, as the probe's tree.
            expect(s.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: SRC });
            expect(s.preds).toContainEqual({ op: 'gt', col: 'created_at', val: SINCE });
            expect(p.ors).toContain(`and(organization_id.eq."${SRC}",created_at.gt."${SINCE}")`);
            expect(p.columns).toBe('organization_id');
        }
    });
});
