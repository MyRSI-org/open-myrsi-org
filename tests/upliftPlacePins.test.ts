// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
// These steps are 16.0's for ever; the build's release line moves on.
vi.mock('../lib/version.js', async (importOriginal) => ({ ...(await importOriginal<object>()), RELEASE_KEY: '16.0' }));
import { createClient } from '@supabase/supabase-js';
import {
    placePinsStep, derivePlacePins, writePlacePins, placePinsOutcome, PLACE_READ_CAP, PLACES_MIGRATION,
} from '../lib/db/uplift/steps/places';
import { commodityMatchesStep } from '../lib/db/uplift/steps/commodities';
import { governmentStep } from '../lib/db/uplift/steps/government';
import { UPLIFT_STEPS } from '../lib/db/uplift/registry';
import { guardDb } from '../lib/db/uplift/context';
import { runUplift, formatUpliftReport, upliftExitCode } from '../lib/db/uplift/runner';
import { UpliftStepError } from '../lib/db/uplift/types';
import type { UpliftDb, UpliftOrg } from '../lib/db/uplift/types';
import { releaseNoticeTagReach } from '../lib/releaseNotices';
import { makeRowStore, orgRow } from './fixtures/upliftRowStore';
import type { DbError, Row } from './fixtures/upliftRowStore';

// =============================================================================
// The place back-fill (lib/db/uplift/steps/places.ts). A place is pinned to a platform location
// only on exactly one exact name match; everything else is kept as typed and reported. Ship-type
// places are never attempted. Only `platform_location_id` is ever written, only on this org's
// live, unpinned places; a re-run pins nothing new. No notice.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000005a1';
const OTHER = '00000000-0000-4000-8000-0000000005a2';
const org: UpliftOrg = { id: ORG, slug: 'places-org', name: 'Places Org', suspended: false };
const STAMP = '2026-01-01T00:00:00.000Z';

const place = (id: number, organizationId: string, name: string, over: Row = {}): Row => ({
    id, organization_id: organizationId, name, type: 'custom', parent_id: null, description: 'kept', sort_order: id,
    platform_location_id: null, archived_at: null, archived_by_id: null, created_at: STAMP, updated_at: STAMP, ...over,
});
const cat = (id: number, name: string, over: Row = {}): Row => ({
    id, name, nickname: null, path: `Stanton > ${name}`, is_internal: false, is_hidden: false, is_decommissioned: false, ...over,
});

const CATALOGUE = (): Row[] => [
    cat(900, 'Area18'),
    cat(901, 'Port Olisar', { nickname: 'Olisar', is_decommissioned: true }),
    cat(902, 'Lorville', { nickname: 'Lorville' }),
    cat(903, 'Everus Harbor'),
    cat(904, 'Everus Harbor'),
    cat(905, 'Yela Orbit', { is_internal: true }),
    cat(906, 'Secret Base', { is_hidden: true }),
    cat(907, 'New Babbage'),
    cat(908, 'New Babbage', { is_hidden: true }),
];

/**
 * ORG's places: 1, 2 pin to Area18 (900 — case and outer spaces ignored); 3 pins through a
 * nickname to a decommissioned row (901); 4 hits one row by name and nickname (902); 13 pins to the
 * visible New Babbage beside a hidden twin (907). 5 matches two rows; 6, 7 (the fold is exact),
 * 8 (an internal row), 9 (a hidden row) and 14 (blank) match none; 10 is aboard a ship. 11 is
 * already pinned and 12 is archived: neither is read. OTHER's 20 is another org's.
 */
const seed = (): Record<string, Row[]> => ({
    organizations: [orgRow(ORG, 'places-org'), orgRow(OTHER, 'other-org')],
    platform_locations: CATALOGUE(),
    quartermaster_locations: [
        place(1, ORG, 'Area18', { type: 'hangar' }),
        place(2, ORG, '  area18  '),
        place(3, ORG, 'Olisar', { type: 'station' }),
        place(4, ORG, 'LORVILLE'),
        place(5, ORG, 'Everus Harbor'),
        place(6, ORG, 'Main Hangar', { type: 'hangar' }),
        place(7, ORG, 'Area 18'),
        place(8, ORG, 'Yela Orbit'),
        place(9, ORG, 'Secret Base'),
        place(10, ORG, 'Area18', { type: 'ship' }),
        place(11, ORG, 'Lorville', { platform_location_id: 902 }),
        place(12, ORG, 'Area18', { archived_at: STAMP, archived_by_id: 5 }),
        place(13, ORG, 'New Babbage'),
        place(14, ORG, '   '),
        place(20, OTHER, 'Area18'),
    ],
    release_notices: [],
    notifications: [],
    users: [],
});

const PLANNED = {
    notices: [],
    carried: 5,
    defaulted: [
        { what: '5 places pinned to a catalogue location by an exact name match', rule: 'D-452' },
        { what: '5 places match no catalogue location, kept as typed', rule: 'D-452' },
        { what: '1 place matches more than one, kept as typed', rule: 'D-452' },
        { what: '1 place aboard a ship, left for Fleet', rule: 'D-452' },
    ],
    unmatched: { count: 7, ids: ['5', '6', '7', '8', '9', '10', '14'] },
};

const PROBE_COLUMNS = 'id, platform_location_id, archived_at';
/**
 * What postgrest-js reports for a HEAD request PostgREST refused: a HEAD response has no body, so
 * the error is `{ message: '' }` with no code (postgrest-js processResponse). The row store's type
 * insists on a code; real PostgREST does not send one here.
 */
const HEAD_FAILURE = { message: '' } as unknown as DbError;

type Store = ReturnType<typeof makeRowStore>;
const readDb = (store: Store) => guardDb(store.client, 'read', 't');
const writeDb = (store: Store) => guardDb(store.client, 'step', 't');
const byId = (store: Store, id: number) => store.tables.quartermaster_locations.find((r) => r.id === id) as Row;
const pinOf = (store: Store, id: number) => byId(store, id).platform_location_id;
const derive = async (t: Record<string, Row[]>) => {
    const store = makeRowStore(t);
    return { store, d: await derivePlacePins(readDb(store), ORG) };
};

describe('plan() — the match rule', () => {
    it('one org, every case: what pins, what is kept as typed, and why — and nothing is written', async () => {
        const store = makeRowStore(seed());
        expect(await placePinsStep.plan({ org, db: readDb(store) })).toEqual(PLANNED);
        expect(await derivePlacePins(readDb(store), ORG)).toEqual({
            pins: [[900, [1, 2]], [901, [3]], [902, [4]], [907, [13]]],
            none: [6, 7, 8, 9, 14],
            many: [5],
            ship: [10],
        });
        expect(store.writes()).toEqual([]);
    });

    it('case and the spaces around a name are ignored; the spaces inside it are not', async () => {
        const t = seed();
        t.quartermaster_locations = [place(1, ORG, ' AREA18'), place(2, ORG, 'Area 18'), place(3, ORG, 'area 18')];
        expect((await derive(t)).d).toMatchObject({ pins: [[900, [1]]], none: [2, 3] });
    });

    it('a nickname pins; a row hit by its name and its nickname counts once', async () => {
        const t = seed();
        t.quartermaster_locations = [place(1, ORG, 'olisar'), place(2, ORG, 'Lorville')];
        expect((await derive(t)).d).toMatchObject({ pins: [[901, [1]], [902, [2]]], none: [], many: [] });
    });

    it('two catalogue rows answering to one name is ambiguous: kept as typed, never a guess', async () => {
        const t = seed();
        t.quartermaster_locations = [place(1, ORG, 'everus harbor')];
        expect((await derive(t)).d).toMatchObject({ pins: [], many: [1] });
    });

    it('internal and hidden catalogue rows never match, and never make a visible row ambiguous', async () => {
        const t = seed();
        t.quartermaster_locations = [place(1, ORG, 'Yela Orbit'), place(2, ORG, 'Secret Base'), place(3, ORG, 'New Babbage')];
        const { d } = await derive(t);
        expect(d).toMatchObject({ pins: [[907, [3]]], none: [1, 2], many: [] });
    });

    it('a decommissioned catalogue row is still a match', async () => {
        const t = seed();
        t.quartermaster_locations = [place(1, ORG, 'Port Olisar')];
        expect((await derive(t)).d.pins).toEqual([[901, [1]]]);
    });

    it('a ship-type place is never attempted — and with nothing else to try, the catalogue is not read', async () => {
        const t = seed();
        t.quartermaster_locations = [place(1, ORG, 'Area18', { type: 'ship' })];
        const { store, d } = await derive(t);
        expect(d).toEqual({ pins: [], none: [], many: [], ship: [1] });
        expect(store.calls.some((c) => c.table === 'platform_locations')).toBe(false);
    });

    it('a blank name matches nothing', async () => {
        const t = seed();
        t.platform_locations.push(cat(950, '   ', { nickname: '' }));
        t.quartermaster_locations = [place(1, ORG, ''), place(2, ORG, '   ')];
        expect((await derive(t)).d).toMatchObject({ pins: [], none: [1, 2] });
    });

    it('already-pinned and archived places are not read, and another org\'s places never are', async () => {
        const { store, d } = await derive(seed());
        const seen = [...d.pins.flatMap(([, ids]) => ids), ...d.none, ...d.many, ...d.ship];
        for (const id of [11, 12, 20]) expect(seen).not.toContain(id);
        const reads = store.calls.filter((c) => c.table === 'quartermaster_locations' && c.columns !== PROBE_COLUMNS);
        expect(reads.length).toBeGreaterThan(0);
        for (const c of reads) {
            expect(c.preds).toEqual([
                { op: 'eq', col: 'organization_id', val: ORG },
                { op: 'is', col: 'platform_location_id', val: null },
                { op: 'is', col: 'archived_at', val: null },
            ]);
        }
        // The column probe reads one row of THIS org's places.
        expect(store.calls.filter((c) => c.columns === PROBE_COLUMNS).map((c) => ({ table: c.table, head: c.head, preds: c.preds, limit: c.limit }))).toEqual([
            { table: 'quartermaster_locations', head: false, preds: [{ op: 'eq', col: 'organization_id', val: ORG }], limit: 1 },
        ]);
    });

    it('no place at all ⇒ the column probe and one head count, and the catalogue is never read', async () => {
        const t = seed();
        t.quartermaster_locations = [place(20, OTHER, 'Area18')];
        const { store, d } = await derive(t);
        expect(d).toEqual({ pins: [], none: [], many: [], ship: [] });
        expect(store.calls.map((c) => [c.table, c.head])).toEqual([['quartermaster_locations', false], ['quartermaster_locations', true]]);
    });

    it('an unsynced catalogue fails the step rather than report every place unmatched', async () => {
        for (const rows of [[], [cat(905, 'Yela Orbit', { is_internal: true }), cat(906, 'Secret Base', { is_hidden: true })]]) {
            const t = seed();
            t.platform_locations = rows;
            const p = placePinsStep.plan({ org, db: readDb(makeRowStore(t)) });
            await expect(p).rejects.toBeInstanceOf(UpliftStepError);
            await expect(p).rejects.toThrow('the location catalogue has no rows a tenant can pick — fetch it in the Admin console, under Data & maintenance; nothing was pinned');
        }
    });

    it('refuses a missing org before reading anything', async () => {
        const store = makeRowStore(seed());
        await expect(derivePlacePins(readDb(store), '')).rejects.toThrow(/organizationId is required/);
        await expect(writePlacePins(writeDb(store), '', [[900, [1]]])).rejects.toThrow(/organizationId is required/);
        await expect(placePinsStep.plan({ org: { ...org, id: '' }, db: readDb(store) })).rejects.toThrow(/organizationId is required/);
        expect(store.calls).toEqual([]);
    });
});

describe('plan() — the reads', () => {
    it('are exact: a server row limit below the rows is paged past, the same answer', async () => {
        const store = makeRowStore(seed());
        store.maxRows = 2;
        expect(await placePinsStep.plan({ org, db: readDb(store) })).toEqual(PLANNED);
        const pages = (table: string) => store.calls.filter((c) => c.table === table && c.range !== null).map((c) => c.range);
        expect(pages('quartermaster_locations')).toEqual([[0, 11], [2, 11], [4, 11], [6, 11], [8, 11], [10, 11]]);
        // Six rows a tenant can pick (905 is internal; 906 and 908 are hidden).
        expect(pages('platform_locations')).toEqual([[0, 5], [2, 5], [4, 5]]);
    });

    it('past 1,000 places (the default server limit) and under the cap: every place is matched', async () => {
        const t = seed();
        t.quartermaster_locations = Array.from({ length: 1_200 }, (_, i) => place(1_000 + i, ORG, i % 2 === 0 ? 'Area18' : `Bay ${i}`));
        const store = makeRowStore(t);
        store.maxRows = 1_000;
        const d = await derivePlacePins(readDb(store), ORG);
        expect(d.pins).toEqual([[900, Array.from({ length: 600 }, (_, i) => 1_000 + 2 * i)]]);
        expect(d.none).toHaveLength(600);
        expect(d.none.at(-1)).toBe(1_000 + 1_199);
    });

    it('more places than the cap fails the step with nothing counted', async () => {
        const t = seed();
        t.quartermaster_locations = Array.from({ length: PLACE_READ_CAP + 1 }, (_, i) => place(i + 1, ORG, 'Area18'));
        const store = makeRowStore(t);
        const p = placePinsStep.plan({ org, db: readDb(store) });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(`the org's unpinned places: ${PLACE_READ_CAP + 1} rows, more than the ${PLACE_READ_CAP} this step reads`);
        expect(store.calls.filter((c) => c.range !== null)).toEqual([]);
    });

    it('places that change mid-read fail the step rather than count part', async () => {
        const store = makeRowStore(seed());
        store.maxRows = 2;
        let pages = 0;
        store.fail = (c) => {
            if (c.table === 'quartermaster_locations' && c.range !== null && ++pages === 2) {
                store.tables.quartermaster_locations = store.tables.quartermaster_locations.filter((r) => r.id !== 1);
            }
            return null;
        };
        const p = placePinsStep.plan({ org, db: readDb(store) });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(/rows of the org's unpinned places — the rows changed while they were read/);
    });

    it('name their columns, and read no presence and no last-seen', async () => {
        const store = makeRowStore(seed());
        await placePinsStep.plan({ org, db: readDb(store) });
        expect(store.calls.map((c) => `${c.table}:${c.columns}${c.head ? ' (head)' : ''}`).filter((v, i, a) => a.indexOf(v) === i)).toEqual([
            `quartermaster_locations:${PROBE_COLUMNS}`,
            'quartermaster_locations:id (head)',
            'quartermaster_locations:id, name, type',
            'platform_locations:id (head)',
            'platform_locations:id, name, nickname',
        ]);
        for (const c of store.calls) {
            expect(`${c.table} ${c.columns} ${c.orders.join(' ')} ${c.preds.map((p) => p.col).join(' ')}`).not.toMatch(/last_active_at|release_seen_version|user_presence/);
        }
        const catalogueReads = store.calls.filter((c) => c.table === 'platform_locations');
        for (const c of catalogueReads) {
            expect(c.preds).toEqual([{ op: 'eq', col: 'is_internal', val: false }, { op: 'eq', col: 'is_hidden', val: false }]);
        }
    });

    it('A failed HEAD count carries no code, so the GET probe is what tells', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table !== 'quartermaster_locations' ? null
            : c.head ? HEAD_FAILURE
                : { code: '42703', message: 'column quartermaster_locations.platform_location_id does not exist' });
        const p = placePinsStep.plan({ org, db: readDb(store) });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(`the catalogue key columns are missing — run ${PLACES_MIGRATION} first`);
        const report = await runUplift({ mode: 'dry-run', client: store.client, notify: vi.fn(), now: () => new Date(0), steps: [placePinsStep], orgFilter: 'places-org' });
        expect(report.orgs[0].steps[0]).toMatchObject({
            status: 'failed',
            error: 'the catalogue key columns are missing — run v16-upgrade.sql first (42703)',
        });
    });

    it('any other read failure keeps its own words', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.table === 'platform_locations' && !c.head ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        await expect(placePinsStep.plan({ org, db: readDb(store) })).rejects.toThrow('could not read the location catalogue');
        store.fail = (c) => (c.columns === PROBE_COLUMNS ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const p = placePinsStep.plan({ org, db: readDb(store) });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow("could not read the org's places");
    });
});

describe('apply() — writes the pin and nothing else', () => {
    it('pins exactly the matched places of this org; every other column and row is untouched', async () => {
        const store = makeRowStore(seed());
        const before = JSON.parse(JSON.stringify(store.tables.quartermaster_locations)) as Row[];
        const out = await placePinsStep.apply?.({ org, db: readDb(store), write: writeDb(store) }, PLANNED);
        expect(out).toEqual(PLANNED);
        const pinned: Record<number, number> = { 1: 900, 2: 900, 3: 901, 4: 902, 13: 907 };
        for (const row of store.tables.quartermaster_locations) {
            const was = before.find((r) => r.id === row.id) as Row;
            const id = Number(row.id);
            if (id in pinned) expect(row).toEqual({ ...was, platform_location_id: pinned[id] });
            else expect(row).toEqual(was);
        }
        const updates = store.writes();
        expect(updates.map((c) => c.verb)).toEqual(['update', 'update', 'update', 'update']);
        for (const u of updates) {
            expect(u).toMatchObject({ table: 'quartermaster_locations', columns: 'id' });
            expect(Object.keys(u.rows?.[0] ?? {})).toEqual(['platform_location_id']);
            expect(u.preds).toEqual([
                { op: 'eq', col: 'organization_id', val: ORG },
                { op: 'in', col: 'id', val: expect.any(Array) },
                { op: 'is', col: 'platform_location_id', val: null },
                { op: 'is', col: 'archived_at', val: null },
            ]);
        }
        expect(updates.map((u) => [u.rows?.[0]?.platform_location_id, u.preds[1].val])).toEqual([[900, [1, 2]], [901, [3]], [902, [4]], [907, [13]]]);
    });

    it('apply()\'s count is what the write changed, not what the read planned', async () => {
        const store = makeRowStore(seed());
        let first = true;
        store.fail = (c) => {
            // Someone pins place 2 by hand just as the first write goes out.
            if (c.verb === 'update' && first) { first = false; byId(store, 2).platform_location_id = 907; }
            return null;
        };
        const out = await placePinsStep.apply?.({ org, db: readDb(store), write: writeDb(store) }, PLANNED);
        expect(out?.carried).toBe(4);
        expect(out?.defaulted[0]).toEqual({ what: '4 places pinned to a catalogue location by an exact name match', rule: 'D-452' });
        expect(pinOf(store, 2)).toBe(907);
    });

    it('a place pinned between the read and the write keeps its own pin', async () => {
        const store = makeRowStore(seed());
        byId(store, 1).platform_location_id = 907;
        expect(await writePlacePins(writeDb(store), ORG, [[900, [1, 2]]])).toBe(1);
        expect(pinOf(store, 1)).toBe(907);
        expect(pinOf(store, 2)).toBe(900);
    });

    it('a place archived between the read and the write is not pinned', async () => {
        const store = makeRowStore(seed());
        byId(store, 2).archived_at = STAMP;
        expect(await writePlacePins(writeDb(store), ORG, [[900, [1, 2]]])).toBe(1);
        expect(pinOf(store, 1)).toBe(900);
        expect(pinOf(store, 2)).toBeNull();
    });

    it('an id of another org in the list is never written', async () => {
        const store = makeRowStore(seed());
        expect(await writePlacePins(writeDb(store), ORG, [[900, [1, 20]]])).toBe(1);
        expect(pinOf(store, 20)).toBeNull();
    });

    it('nothing to pin ⇒ no write at all', async () => {
        const store = makeRowStore(seed());
        expect(await writePlacePins(writeDb(store), ORG, [])).toBe(0);
        const t = seed();
        t.quartermaster_locations = [place(6, ORG, 'Main Hangar'), place(10, ORG, 'Area18', { type: 'ship' })];
        const other = makeRowStore(t);
        const out = await placePinsStep.apply?.({ org, db: readDb(other), write: writeDb(other) }, PLANNED);
        expect(out).toMatchObject({ carried: 0, unmatched: { count: 2, ids: ['6', '10'] } });
        expect([...store.writes(), ...other.writes()]).toEqual([]);
    });

    it('long id lists go in chunks of 100', async () => {
        const t = seed();
        t.quartermaster_locations = Array.from({ length: 150 }, (_, i) => place(i + 1, ORG, 'Area18'));
        const store = makeRowStore(t);
        const out = await placePinsStep.apply?.({ org, db: readDb(store), write: writeDb(store) }, PLANNED);
        expect(out?.carried).toBe(150);
        expect(store.writes().map((c) => (c.preds[1].val as number[]).length)).toEqual([100, 50]);
        expect(store.tables.quartermaster_locations.every((r) => r.platform_location_id === 900)).toBe(true);
    });

    it('a failed write is the step\'s own error', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.verb === 'update' ? { code: '40001', message: 'could not serialize access' } : null);
        const p = writePlacePins(writeDb(store), ORG, [[900, [1]]]);
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow("could not pin the org's places to the location catalogue");
    });
});

describe('the report', () => {
    it('ids only, ascending, the first 20 — with the full count', () => {
        const none = Array.from({ length: 25 }, (_, i) => 100 - i);
        const out = placePinsOutcome(0, { none: [...none].sort((a, b) => a - b), many: [], ship: [] });
        expect(out.unmatched).toEqual({ count: 25, ids: Array.from({ length: 20 }, (_, i) => String(76 + i)) });
        expect(out.defaulted).toEqual([{ what: '25 places match no catalogue location, kept as typed', rule: 'D-452' }]);
    });

    it('one of each, in the singular; nothing to say ⇒ no line', () => {
        expect(placePinsOutcome(1, { none: [2], many: [3], ship: [4] }).defaulted.map((d) => d.what)).toEqual([
            '1 place pinned to a catalogue location by an exact name match',
            '1 place matches no catalogue location, kept as typed',
            '1 place matches more than one, kept as typed',
            '1 place aboard a ship, left for Fleet',
        ]);
        expect(placePinsOutcome(0, { none: [], many: [], ship: [] })).toEqual({
            notices: [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] },
        });
    });
});

describe('the step', () => {
    it('belongs to 16.0, speaks for the quartermaster tag, owes nothing, and runs after government, before the commodity census', () => {
        expect(placePinsStep).toMatchObject({ id: 'quartermaster.place_pins', release: '16.0', module: 'quartermaster', rule: 'D-452' });
        expect(placePinsStep.owedSources).toEqual([]);
        expect(typeof placePinsStep.apply).toBe('function');
        expect(releaseNoticeTagReach(placePinsStep.module)).toEqual({ kind: 'module', moduleKey: 'quartermaster' });
        const at = UPLIFT_STEPS.indexOf(placePinsStep);
        expect(at).toBeGreaterThan(UPLIFT_STEPS.indexOf(governmentStep));
        expect(UPLIFT_STEPS.indexOf(governmentStep)).toBeGreaterThanOrEqual(0);
        expect(UPLIFT_STEPS[at + 1]).toBe(commodityMatchesStep);
    });
});

describe('through the runner — idempotent, and no names in the report', () => {
    const run = (store: Store, mode: 'dry-run' | 'apply', notify = vi.fn()) =>
        runUplift({ mode, client: store.client, notify, now: () => new Date(0), steps: [placePinsStep], orgFilter: 'places-org' });

    it('dry-run counts and writes nothing; apply pins five; a second apply pins none and reports the same leftovers', async () => {
        const store = makeRowStore(seed());
        const notify = vi.fn();

        const dry = await run(store, 'dry-run', notify);
        expect(dry.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 5, unmatched: PLANNED.unmatched, notices: { wouldWrite: 0 } });
        expect(store.writes()).toEqual([]);

        const first = await run(store, 'apply', notify);
        expect(first.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 5, defaulted: PLANNED.defaulted, unmatched: PLANNED.unmatched });
        expect([1, 2, 3, 4, 13].map((id) => pinOf(store, id))).toEqual([900, 900, 901, 902, 907]);
        const writes = store.writes().length;

        const second = await run(store, 'apply', notify);
        expect(second.orgs[0].steps[0]).toMatchObject({
            status: 'ok', carried: 0, defaulted: PLANNED.defaulted.slice(1), unmatched: PLANNED.unmatched,
        });
        expect(store.writes()).toHaveLength(writes);
        expect(pinOf(store, 20)).toBeNull();

        expect(store.tables.release_notices).toEqual([]);
        expect(notify).not.toHaveBeenCalled();
    });

    it('the printed report carries counts and place ids, never a place or catalogue name', async () => {
        const store = makeRowStore(seed());
        const text = formatUpliftReport(await run(store, 'apply'));
        expect(text).toContain('quartermaster.place_pins: ok');
        expect(text).toContain('carried 5 · unmatched 7: 5, 6, 7, 8, 9, 10, 14');
        expect(text).toContain('defaulted: 5 places pinned to a catalogue location by an exact name match (D-452); 5 places match no catalogue location, kept as typed (D-452)');
        for (const name of ['Area18', 'Area 18', 'Olisar', 'Lorville', 'Everus', 'Main Hangar', 'Yela', 'Secret Base', 'Babbage', 'Stanton']) {
            expect(text.toLowerCase()).not.toContain(name.toLowerCase());
        }
    });

    it('an unsynced catalogue fails this step in the report (exit 1), and pins nothing', async () => {
        const t = seed();
        t.platform_locations = [];
        const store = makeRowStore(t);
        const report = await run(store, 'apply');
        expect(report.orgs[0].steps[0]).toMatchObject({ status: 'failed', carried: 0 });
        expect(report.orgs[0].steps[0].error).toMatch(/the location catalogue has no rows a tenant can pick/);
        expect(upliftExitCode(report)).toBe(1);
        expect(store.writes()).toEqual([]);
    });

    it('a write failure fails the step (exit 1) and a re-run finishes the job', async () => {
        const store = makeRowStore(seed());
        store.fail = (c) => (c.verb === 'update' ? { code: '40001', message: 'could not serialize access' } : null);
        const failed = await run(store, 'apply');
        expect(failed.orgs[0].steps[0]).toMatchObject({ status: 'failed', error: "could not pin the org's places to the location catalogue (40001)" });
        expect(pinOf(store, 1)).toBeNull();
        store.fail = () => null;
        const retry = await run(store, 'apply');
        expect(retry.orgs[0].steps[0]).toMatchObject({ status: 'ok', carried: 5 });
        expect(pinOf(store, 1)).toBe(900);
    });
});


/**
 * As on the wire, a HEAD response carries no body; a GET's carries Postgres's own error. Nothing
 * else is modelled: every request the two steps send names such a column.
 */
function postgrestWithout007() {
    const added: Record<string, readonly string[]> = {
        quartermaster_locations: ['platform_location_id', 'archived_at', 'archived_by_id'],
        warehouse_catalog: ['platform_commodity_id'],
    };
    const sent: Array<{ method: string; table: string }> = [];
    const fetchImpl = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        const method = init.method ?? 'GET';
        const table = url.pathname.replace('/rest/v1/', '');
        sent.push({ method, table });
        const named = [...url.searchParams.entries()].flatMap(([k, v]) => (k === 'select' ? v.split(',') : [k]));
        const missing = (added[table] ?? []).find((c) => named.includes(c));
        if (!missing) throw new Error(`postgrestWithout007: unmodelled ${method} ${url.pathname}${url.search}`);
        if (method === 'HEAD') return new Response(null, { status: 400 });
        return new Response(
            JSON.stringify({ code: '42703', details: null, hint: null, message: `column ${table}.${missing} does not exist` }),
            { status: 400, headers: { 'content-type': 'application/json' } },
        );
    };
    const client = createClient('https://example.supabase.co', 'service-role-key-for-tests', {
        global: { fetch: fetchImpl as typeof fetch },
        auth: { persistSession: false, autoRefreshToken: false },
    });
    return { client: client as unknown as UpliftDb, sent };
}

describe('over the real client, the report says to run it', () => {
    it('the premise: a HEAD count PostgREST refuses reaches the step with no code at all', async () => {
        const pg = postgrestWithout007();
        const r = await pg.client.from('quartermaster_locations').select('id', { count: 'exact', head: true }).is('platform_location_id', null);
        expect(r.error).toMatchObject({ message: '' });
        expect((r.error as { code?: unknown }).code).toBeUndefined();
    });

    it.each([
        ['quartermaster.place_pins', placePinsStep, 'quartermaster_locations'],
        ['warehouse.commodity_matches', commodityMatchesStep, 'warehouse_catalog'],
    ] as const)('%s: "run ", from a GET sent before any count', async (_id, step, table) => {
        const pg = postgrestWithout007();
        const p = step.plan({ org, db: guardDb(pg.client, 'read', 't') });
        await expect(p).rejects.toBeInstanceOf(UpliftStepError);
        await expect(p).rejects.toThrow(`the catalogue key columns are missing — run ${PLACES_MIGRATION} first`);
        expect(pg.sent[0]).toEqual({ method: 'GET', table });
        expect(pg.sent.filter((s) => s.method === 'HEAD')).toEqual([]);
    });

    it('the runner prints it, with the code, for the org', async () => {
        const pg = postgrestWithout007();
        const store = makeRowStore({ organizations: [orgRow(ORG, 'places-org')] });
        // The runner's own reads (the org list) come from the row store; the step's from PostgREST.
        const client = { from: (t: string) => (t === 'quartermaster_locations' ? pg.client.from(t) : store.client.from(t)) } as unknown as UpliftDb;
        const report = await runUplift({ mode: 'dry-run', client, notify: vi.fn(), now: () => new Date(0), steps: [placePinsStep], orgFilter: 'places-org' });
        expect(report.orgs[0].steps[0]).toMatchObject({
            status: 'failed',
            error: 'the catalogue key columns are missing — run v16-upgrade.sql first (42703)',
        });
    });
});
