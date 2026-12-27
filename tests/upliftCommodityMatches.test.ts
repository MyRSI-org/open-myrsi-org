// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import {
    commodityMatchesStep, deriveCommodityMatches, commodityMatchesOutcome, CATALOGUE_LINE_READ_CAP,
} from '../lib/db/uplift/steps/commodities';
import { placePinsStep } from '../lib/db/uplift/steps/places';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift, formatUpliftReport } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeTagReach } from '../lib/releaseNotices';
import { makeRowStore, orgRow } from './fixtures/upliftRowStore';
import type { DbError, Row } from './fixtures/upliftRowStore';

const PROBE_COLUMNS = 'id, platform_commodity_id';
/** postgrest-js's error for a refused HEAD: no body, so `{ message: '' }` and no code. */
const HEAD_FAILURE = { message: '' } as unknown as DbError;

// =============================================================================
// The commodity census (lib/db/uplift/steps/commodities.ts). Canon Logistics 21n: an org's own
// catalogue lines are "untouched … never applied automatically". The step COUNTS the lines that
// name exactly one platform commodity, with the place back-fill's rule, and writes nothing in
// either mode.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000005c1';
const OTHER = '00000000-0000-4000-8000-0000000005c2';
const org: UpliftOrg = { id: ORG, slug: 'stores-org', name: 'Stores Org', suspended: false };
const STAMP = '2026-01-01T00:00:00.000Z';

const line = (id: number, organizationId: string, name: string, over: Row = {}): Row => ({
    id, organization_id: organizationId, name, category: 'ore', quality_label: null, unit: 'SCU', description: null,
    platform_commodity_id: null, archived_at: null, created_at: STAMP, updated_at: STAMP, ...over,
});
const commodity = (id: number, name: string): Row => ({ id, name, slug: name.toLowerCase(), kind: 'mineral', is_visible: true });

/**
 * ORG's lines: 1 and 2 (another quality, outer spaces, lower case) name Agricium; 3 and 7 name
 * nothing (the fold is exact); 4 names two commodities. 5 is archived and 6 already linked: neither
 * is read. OTHER's 20 is another org's.
 */
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'stores-org'), orgRow(OTHER, 'other-org')],
    warehouse_platform_commodities: [
        commodity(50, 'Agricium'), commodity(51, 'Laranite'), commodity(52, 'Quantanium'), commodity(53, 'quantanium'), commodity(54, 'Hadanite'),
    ],
    warehouse_catalog: [
        line(1, ORG, 'Agricium'),
        line(2, ORG, '  agricium ', { quality_label: 'A' }),
        line(3, ORG, 'Salvaged RMC', { category: 'misc' }),
        line(4, ORG, 'Quantanium'),
        line(5, ORG, 'Laranite', { archived_at: STAMP }),
        line(6, ORG, 'Hadanite', { platform_commodity_id: 54 }),
        line(7, ORG, 'Laran ite'),
        line(20, OTHER, 'Agricium'),
    ],
    release_notices: [],
    notifications: [],
    users: [],
});

const PLANNED = {
    notices: [],
    carried: 0,
    defaulted: [
        { what: '2 catalogue lines match exactly one commodity, left unlinked', rule: 'D-466' },
        { what: '2 catalogue lines match no commodity, kept as typed', rule: 'D-466' },
        { what: '1 catalogue line matches more than one, kept as typed', rule: 'D-466' },
    ],
    unmatched: { count: 3, ids: ['3', '4', '7'] },
};

type Store = ReturnType<typeof makeRowStore>;
const readDb = (store: Store) => guardDb(store.client, 'read', 't');

describe('plan() — counts, never writes', () => {
    it('one org, every case', async () => {
        const store = makeRowStore(seed());
        expect(await commodityMatchesStep.plan({ org, db: readDb(store) })).toEqual(PLANNED);
        expect(await deriveCommodityMatches(readDb(store), ORG)).toEqual({ one: [1, 2], none: [3, 7], many: [4] });
        expect(store.writes()).toEqual([]);
    });

    it('archived and already-linked lines are not read, and another org\'s lines never are', async () => {
        const store = makeRowStore(seed());
        const m = await deriveCommodityMatches(readDb(store), ORG);
        for (const id of [5, 6, 20]) expect([...m.one, ...m.none, ...m.many]).not.toContain(id);
        const reads = store.calls.filter((c) => c.table === 'warehouse_catalog' && c.columns !== PROBE_COLUMNS);
        expect(reads.length).toBeGreaterThan(0);
        for (const c of reads) {
            expect(c.preds).toEqual([
                { op: 'eq', col: 'organization_id', val: ORG },
                { op: 'is', col: 'platform_commodity_id', val: null },
                { op: 'is', col: 'archived_at', val: null },
            ]);
        }
        // The column probe reads one row of THIS org's lines.
        expect(store.calls.filter((c) => c.columns === PROBE_COLUMNS).map((c) => ({ table: c.table, head: c.head, preds: c.preds, limit: c.limit }))).toEqual([
            { table: 'warehouse_catalog', head: false, preds: [{ op: 'eq', col: 'organization_id', val: ORG }], limit: 1 },
        ]);
    });

    it('no line to try ⇒ the column probe and one head count, and the commodity catalogue is never read', async () => {
        const t = seed();
        t.warehouse_catalog = [line(20, OTHER, 'Agricium'), line(6, ORG, 'Hadanite', { platform_commodity_id: 54 })];
        const store = makeRowStore(t);
        expect(await deriveCommodityMatches(readDb(store), ORG)).toEqual({ one: [], none: [], many: [] });
        expect(store.calls.map((c) => [c.table, c.head])).toEqual([['warehouse_catalog', false], ['warehouse_catalog', true]]);
    });

    it('an empty commodity catalogue fails the step rather than report every line unmatched', async () => {
        const t = seed();
        t.warehouse_platform_commodities = [];
        const p = commodityMatchesStep.plan({ org, db: readDb(makeRowStore(t)) });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow('the commodity catalogue is empty — fetch it in the Admin console, under Data & maintenance; nothing was matched');
    });

    it('reads are exact: a server row limit below the rows is paged past, the same answer', async () => {
        const store = makeRowStore(seed());
        store.maxRows = 2;
        expect(await commodityMatchesStep.plan({ org, db: readDb(store) })).toEqual(PLANNED);
        const pages = (table: string) => store.calls.filter((c) => c.table === table && c.range !== null).map((c) => c.range);
        expect(pages('warehouse_catalog')).toEqual([[0, 4], [2, 4], [4, 4]]);
        expect(pages('warehouse_platform_commodities')).toEqual([[0, 4], [2, 4], [4, 4]]);
    });

    it('more lines than the cap fails the step with nothing counted', async () => {
        const t = seed();
        t.warehouse_catalog = Array.from({ length: CATALOGUE_LINE_READ_CAP + 1 }, (_, i) => line(i + 1, ORG, 'Agricium'));
        const store = makeRowStore(t);
        await expect(commodityMatchesStep.plan({ org, db: readDb(store) })).rejects.toThrow(/more than the 5000 this step reads/);
        expect(store.calls.filter((c) => c.range !== null)).toEqual([]);
    });

    it('name their columns, and read no presence and no last-seen', async () => {
        const store = makeRowStore(seed());
        await commodityMatchesStep.plan({ org, db: readDb(store) });
        expect(store.calls.map((c) => `${c.table}:${c.columns}${c.head ? ' (head)' : ''}`)).toEqual([
            `warehouse_catalog:${PROBE_COLUMNS}`,
            'warehouse_catalog:id (head)',
            'warehouse_catalog:id, name',
            'warehouse_platform_commodities:id (head)',
            'warehouse_platform_commodities:id, name',
        ]);
        for (const c of store.calls) {
            expect(`${c.table} ${c.columns} ${c.orders.join(' ')} ${c.preds.map((p) => p.col).join(' ')}`).not.toMatch(/last_active_at|release_seen_version|user_presence/);
        }
    });

    it('A failed HEAD count carries no code, so the GET probe is what tells', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table !== 'warehouse_catalog' ? null
            : c.head ? HEAD_FAILURE
                : { code: '42703', message: 'column warehouse_catalog.platform_commodity_id does not exist' });
        await expect(commodityMatchesStep.plan({ org, db: readDb(store) }))
            .rejects.toThrow('the catalogue key columns are missing — run v16-upgrade.sql first');
    });

    it('refuses a missing org before reading anything', async () => {
        const store = makeRowStore(seed());
        await expect(deriveCommodityMatches(readDb(store), '')).rejects.toThrow(/organizationId is required/);
        await expect(commodityMatchesStep.plan({ org: { ...org, id: '' }, db: readDb(store) })).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });

    it('the report lines, singular and plural; nothing to say ⇒ no line', () => {
        expect(commodityMatchesOutcome({ one: [1], none: [2], many: [3] }).defaulted.map((d) => d.what)).toEqual([
            '1 catalogue line matches exactly one commodity, left unlinked',
            '1 catalogue line matches no commodity, kept as typed',
            '1 catalogue line matches more than one, kept as typed',
        ]);
        expect(commodityMatchesOutcome({ one: [], none: [], many: [] })).toEqual({ notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } });
    });
});

describe('the step', () => {
    it('has no apply(), belongs to 16.0, speaks for the warehouse tag, owes nothing, and runs right after the place pins', () => {
        expect(commodityMatchesStep).toMatchObject({ id: 'warehouse.commodity_matches', release: '16.0', module: 'warehouse', rule: 'D-466' });
        expect(commodityMatchesStep.apply).toBeUndefined();
        expect(commodityMatchesStep.owedSources).toEqual([]);
        expect(releaseNoticeTagReach(commodityMatchesStep.module)).toEqual({ kind: 'module', moduleKey: 'warehouse' });
        expect(UPLIFT_STEPS.indexOf(commodityMatchesStep)).toBe(UPLIFT_STEPS.indexOf(placePinsStep) + 1);
        // The run order is APPEND-ONLY (registry.ts), so every step shipped before this one keeps its order.
        // Later modules append after it, which must not break this pin.
        const at = UPLIFT_STEPS.indexOf(commodityMatchesStep);
        expect(UPLIFT_STEPS.slice(0, at + 1).map((s) => s.id), 'the steps shipped before it keep their order').toEqual([
            // government.v16 runs before roles by the plan (the roles census reads the offices it leaves); nothing had run
            // when it was inserted (v16.0 unreleased), so the steps that shipped before keep their relative order.
            'duty.shift_clock', 'government.v16', 'roles.emergency_senders', 'government.vacate_departed', 'government.past_windows',
            'quartermaster.place_pins', 'warehouse.commodity_matches',
        ]);
    });

    it('--apply writes nothing anywhere, twice, and the report carries counts and line ids only', async () => {
        const store = makeRowStore(seed());
        const before = JSON.parse(JSON.stringify(store.tables.warehouse_catalog)) as Row[];
        const notify = vi.fn();
        for (let i = 0; i < 2; i++) {
            const report = await runUplift({ mode: 'apply', client: store.client, notify, now: () => new Date(0), steps: [commodityMatchesStep], orgFilter: 'stores-org' });
            expect(report.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 0, defaulted: PLANNED.defaulted, unmatched: PLANNED.unmatched });
            const text = formatUpliftReport(report);
            expect(text).toContain('warehouse.commodity_matches: ok');
            expect(text).toContain('carried 0 · unmatched 3: 3, 4, 7');
            for (const name of ['Agricium', 'Salvaged', 'RMC', 'Quantanium', 'Laranite', 'Laran ite', 'Hadanite']) {
                expect(text.toLowerCase()).not.toContain(name.toLowerCase());
            }
        }
        expect(store.writes()).toEqual([]);
        expect(store.tables.warehouse_catalog).toEqual(before);
        expect(notify).not.toHaveBeenCalled();
    });
});
