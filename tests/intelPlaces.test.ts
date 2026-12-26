import { describe, it, expect, vi } from 'vitest';

// By place (`intel_places`), against the evaluating PostgREST fake (tests/fixtures/intelReadsFake.ts). Per catalogue place,
// the records the reader clears on a subject (any review state: the Index's place filter matches the same set), how many
// were seen in the last 7 days and how many subjects they name: here, and within (rolled up parent_id). The Index's gates:
// clearance and caveats in SQL legs, the reader's own filings, a blocked source in no leg, decision records never. No
// oracle: rows the reader may not read move no count. Strict: a failed read throws, never an empty answer.

const h = vi.hoisted(() => ({ fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown } }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (h.fake as NonNullable<typeof h.fake>).from(t),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
    };
});

import { readPlaceCounts } from '../lib/db/intel/reads/places';
import { intelReaderOf } from '../lib/intelReader';
import { makeIntelReadsFake, subject, record, user, ORG, OTHER_ORG, NOW, type Row } from './fixtures/intelReadsFake';

const place = (id: number, name: string, parent: number | null, kind: string): Row => ({ id, name, path: parent === null ? name : `Stanton > ${name}`, parent_id: parent, kind });
const PLACES = [
    place(1, 'Stanton', null, 'star_system'), place(2, 'Hurston', 1, 'planet'), place(3, 'Lorville', 2, 'city'), place(4, 'Crusader', 1, 'planet'),
    place(9, 'Pyro', null, 'star_system'),
];
const EMPTY: Record<string, Row[]> = {
    intel_subjects: [], intel_reports: [], intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [],
    intel_source_tiers: [], trusted_intel_feeds: [], users: [user(5)], intel_standings: [], organizations: [],
    security_limiting_markers: [], platform_locations: PLACES,
};
const install = (tables: Record<string, Row[]>) => {
    const f = makeIntelReadsFake({ ...EMPTY, ...tables });
    h.fake = f.client;
    return f.state;
};
const reader = (level = 1, perms: string[] = ['intel:view']) => intelReaderOf({ id: 5, permissions: perms, clearanceLevel: { level } });
const RECENT = '2026-10-12T09:00:00.000Z';
const OLD = '2026-09-20T09:00:00.000Z';

const a = subject({ handle: 'Marrow_Vex' });
const b = subject({ handle: 'GhostlineRuiz' });
const c = subject({ kind: 'org', handle: 'Nine-Tails' });
const PARTNER = '0000aaaa-0000-4000-8000-000000000009';

/** What the reader may read: two subjects at Lorville, one at Hurston itself, one old one at Crusader. */
const readable = (): Row[] => [
    record(a.id as string, { platform_location_id: 3, occurred_at: RECENT }),
    record(b.id as string, { platform_location_id: 3, occurred_at: OLD, review_state: 'unverified' }),
    record(a.id as string, { platform_location_id: 2, occurred_at: OLD }),
    record(c.id as string, { platform_location_id: 4, occurred_at: OLD }),
];

/** What the reader may NOT read, or what the Index never lists: none of it may move a count. */
const withheld = (): { reports: Row[]; links: Row[]; tiers: Row[] } => {
    const caveated = record(c.id as string, { platform_location_id: 3, occurred_at: RECENT });
    return {
        reports: [
            record(c.id as string, { platform_location_id: 3, occurred_at: RECENT, classification_level: 4 }),
            caveated,
            record(c.id as string, { platform_location_id: 3, occurred_at: RECENT, record_kind: 'decision' }),
            record(c.id as string, { platform_location_id: 9, occurred_at: RECENT, origin: 'ext', created_by_id: null, source_organization_id: PARTNER }),
            record(c.id as string, { platform_location_id: 9, occurred_at: RECENT, organization_id: OTHER_ORG }),
            record(c.id as string, { platform_location_id: null, occurred_at: RECENT }),
        ],
        links: [{ report_id: caveated.id, marker_id: 7, organization_id: ORG }],
        tiers: [{ id: '0000bbbb-0000-4000-8000-000000000001', organization_id: ORG, partner_organization_id: PARTNER, feed_id: null, tier: 'blocked' }],
    };
};

const byKey = (rows: Awaited<ReturnType<typeof readPlaceCounts>>) => Object.fromEntries(rows.map((r) => [r.key, r]));

describe('By place: the reader\'s records per catalogue place, here and within', () => {
    it('counts each place here and rolls it up the catalogue tree, most records within first', async () => {
        install({ intel_subjects: [a, b, c], intel_reports: readable() });
        const rows = await readPlaceCounts(ORG, reader(), NOW);
        expect(rows.map((r) => r.key)).toEqual([1, 2, 3, 4]);
        const k = byKey(rows);
        expect(k[3]).toMatchObject({ name: 'Lorville', kind: 'city', parentKey: 2, here: { records: 2, recent: 1, subjects: 2 }, within: { records: 2, recent: 1, subjects: 2 } });
        // Each place carries the catalogue's kind (By place draws by it), and nothing else of the catalogue's.
        expect(k[1].kind).toBe('star_system');
        expect(Object.keys(k[3]).sort()).toEqual(['here', 'key', 'kind', 'name', 'parentKey', 'path', 'within']);
        expect(k[2]).toMatchObject({ parentKey: 1, here: { records: 1, recent: 0, subjects: 1 }, within: { records: 3, recent: 1, subjects: 2 } });
        expect(k[4]).toMatchObject({ parentKey: 1, here: { records: 1, recent: 0, subjects: 1 }, within: { records: 1, recent: 0, subjects: 1 } });
        // Stanton holds no record of its own: listed for the places within it, with nothing here.
        expect(k[1]).toMatchObject({ parentKey: null, here: { records: 0, recent: 0, subjects: 0 }, within: { records: 4, recent: 1, subjects: 3 } });
        // A place nobody filed at, or under, is not listed.
        expect(k[9]).toBeUndefined();
    });

    it("counts the Index's own record set: a rejected or withdrawn record there counts, as the place filter lists its subject", async () => {
        install({ intel_subjects: [a, b, c], intel_reports: [
            ...readable(),
            record(c.id as string, { platform_location_id: 3, occurred_at: RECENT, review_state: 'rejected' }),
            record(c.id as string, { platform_location_id: 3, occurred_at: OLD, review_state: 'withdrawn' }),
        ] });
        expect(byKey(await readPlaceCounts(ORG, reader(), NOW))[3]).toMatchObject({ here: { records: 4, recent: 2, subjects: 3 }, within: { records: 4, recent: 2, subjects: 3 } });
    });

    it('no oracle: rows above the reader, behind a caveat, from a blocked source, another org\'s, and decision records move nothing', async () => {
        install({ intel_subjects: [a, b, c], intel_reports: readable() });
        const plain = JSON.stringify(await readPlaceCounts(ORG, reader(), NOW));
        const w = withheld();
        install({ intel_subjects: [a, b, c], intel_reports: [...readable(), ...w.reports], intel_report_limiting_markers: w.links, intel_source_tiers: w.tiers });
        expect(JSON.stringify(await readPlaceCounts(ORG, reader(), NOW))).toBe(plain);
    });

    it("the reader's own filing counts whatever its level (the own leg), and intel:manage reads every level and caveat", async () => {
        const mine = record(c.id as string, { platform_location_id: 9, occurred_at: RECENT, classification_level: 6, created_by_id: 5 });
        install({ intel_subjects: [a, b, c], intel_reports: [...readable(), mine] });
        expect(byKey(await readPlaceCounts(ORG, reader(), NOW))[9]).toMatchObject({ here: { records: 1, recent: 1, subjects: 1 } });

        const w = withheld();
        install({ intel_subjects: [a, b, c], intel_reports: [...readable(), ...w.reports], intel_report_limiting_markers: w.links, intel_source_tiers: w.tiers });
        // Above the level and behind the caveat count for the bypass; the decision, blocked and foreign never do.
        expect(byKey(await readPlaceCounts(ORG, reader(1, ['intel:manage']), NOW))[3]).toMatchObject({ here: { records: 4, recent: 3, subjects: 3 } });
    });

    it('is strict: a failed records or catalogue read throws, never an empty or partial answer', async () => {
        const state = install({ intel_subjects: [a, b, c], intel_reports: readable() });
        state.faults.platform_locations = { code: '57014', message: 'statement timeout' };
        await expect(readPlaceCounts(ORG, reader(), NOW)).rejects.toThrow(/could not read the places/);
        const again = install({ intel_subjects: [a, b, c], intel_reports: readable() });
        again.faults.intel_reports = { code: '57014', message: 'statement timeout' };
        await expect(readPlaceCounts(ORG, reader(), NOW)).rejects.toThrow(/could not read the records by place/);
    });

    it('fails closed on a missing org', async () => {
        install({});
        await expect(readPlaceCounts('', reader(), NOW)).rejects.toThrow(/organizationId is required/);
    });
});

describe("the Index's place filter names the place it asked for", () => {
    const FIGURES = { hostile: 0, underWatch: 0, goingStale: 0, total: 0, awaiting: 0, oldestAwaitingAt: null, filedWeek: 0, filedWeekMembers: 0, filedWeekSources: 0 };
    const filters = { q: null, words: null, kind: null, tag: null, advisory: null, decaying: null, source: null };
    it('asks the SQL for the exact place and adds the catalogue name, only under a place filter', async () => {
        const state = install({});
        const asked: Array<Record<string, unknown>> = [];
        state.rpc.intel_index_page = (args: Row) => { asked.push(args); return { data: { rows: [], next: null, counts: {}, figures: FIGURES, above: 0 }, error: null }; };
        const { readIntelIndex } = await import('../lib/db/intel/reads/index');
        const at = await readIntelIndex(ORG, reader(), { filters: { ...filters, place: 3 }, limit: 25, after: null });
        expect(asked[0].p_place).toBe(3);
        expect(at.intelIndexPlace).toEqual({ key: 3, name: 'Lorville', path: 'Stanton > Lorville' });
        const anywhere = await readIntelIndex(ORG, reader(), { filters: { ...filters, place: null }, limit: 25, after: null });
        expect('intelIndexPlace' in anywhere).toBe(false);
        // A key the catalogue no longer holds is named as nothing, never guessed.
        expect((await readIntelIndex(ORG, reader(), { filters: { ...filters, place: 77 }, limit: 25, after: null })).intelIndexPlace).toEqual({ key: 77, name: null, path: null });
    });
});
