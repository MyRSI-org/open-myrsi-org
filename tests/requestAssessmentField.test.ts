import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The request caution check as ONE viewer reads it (lib/db/requestCaution.ts)
// =============================================================================
// The rail's `riskVerdict` (the detail) and the window's `assessment`, run over the PostgREST-shaped fake that EVALUATES
// each query (tests/fixtures/intelReadsFake.ts: the ILIKE and its escapes, the marker anti-join, the logic trees), so
// what a viewer is sent is what the database would answer:
//   - only an intel:view holder, with Intelligence on, never the requester (by id or by their own handle), never a
//     viewer on the system Client ROLE (a Client role that cannot be placed fails closed): anyone else gets NO field;
//   - the client's subject is the database's case-insensitive match on the escaped handle (an `_` is a literal);
//   - the word is the subject's one row through the board mapping (CLEAR / TRUSTED read UNKNOWN off the board);
//   - the rail only for a subject the viewer may open (never a withheld count); a window row by the whole row it draws
//     on, else the same listing rule, read for every subject of the window (no cap);
//   - every failure (a read, the switch, a subject the lookup cannot place, no row yet) reads `not_checked`, never a
//     confident word;
//   - A client with no file and a client whose file the viewer may not see read ALIKE, on every row and in every
//     failure (the reads after the lookup run whatever it found).

const h = vi.hoisted(() => ({
    fake: null as null | { from: (t: string) => unknown; rpc: (fn: string, a: Record<string, unknown>) => unknown },
    roles: { client: { id: 1 } } as unknown,
    intelOn: true as boolean | null,
}));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => (h.fake as NonNullable<typeof h.fake>).from(t),
            rpc: (fn: string, a: Record<string, unknown>) => (h.fake as NonNullable<typeof h.fake>).rpc(fn, a),
        },
        getSystemRoles: async () => h.roles,
        moduleSwitchOf: async () => h.intelOn,
    };
});

import { readClientWords, readDetailCaution, readRiskVerdict, readWindowAssessments } from '../lib/db/requestCaution';
import { readListedSubjects, readSubjectSight } from '../lib/db/intel/reads/subject';
import { readBlockedSources } from '../lib/db/intel/reads/common';
import { intelReaderOf } from '../lib/intelReader';
import { makeIntelReadsFake, subject, record, advisory, standing, ORG, OTHER_ORG, NOW, type Row } from './fixtures/intelReadsFake';
import { heldFrom, inWaves } from './helpers/statementWaves';

const S1 = '5ab1ec70-0000-4000-8000-0000000000a1';
const DECOY = '5ab1ec70-0000-4000-8000-0000000000a2';

type Viewer = { id: number; roleId: number; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }>; rsiHandle?: string };
const viewer = (id: number, permissions: string[], over: Partial<Viewer> = {}): Viewer =>
    ({ id, roleId: 3, permissions, clearanceLevel: { level: 0 }, limitingMarkers: [], ...over });
const BOARD = viewer(5, ['intel:view', 'request:dispatch']);
const OFF_BOARD = viewer(6, ['intel:view']);
const NO_INTEL = viewer(7, ['request:dispatch', 'request:triage']);
const CLIENT_ROLE = viewer(8, ['intel:view', 'request:dispatch'], { roleId: 1 });

const WATCH_ROW = { decay_words: ['watch', 'unknown'], decay_at: ['2026-10-01T00:00:00.000Z', '2026-11-15T00:00:00.000Z'], confidence: 'single_source', reporters: 1, score: 2 };

function install(extra: Record<string, Row[]> = {}) {
    const f = makeIntelReadsFake({
        intel_subjects: [
            subject({ id: S1, handle: 'Red_Wake', handle_key: 'red_wake' }),
            // What an unescaped `_` would also match: the lookup must never place it.
            subject({ id: DECOY, handle: 'RedXWake', handle_key: 'redxwake' }),
        ],
        intel_reports: [record(S1, { target_id: 'Red_Wake', summary: 'Argued the price and left.' })],
        intel_report_limiting_markers: [],
        intel_standings: [standing(S1, WATCH_ROW)],
        warrants: [],
        warrant_limiting_markers: [],
        intel_source_tiers: [],
        trusted_intel_feeds: [],
        ...extra,
    });
    h.fake = f.client;
    return f;
}

const CLIENT = { clientId: 42, handle: 'red_wake' };

beforeEach(() => {
    h.roles = { client: { id: 1 } };
    h.intelOn = true;
    install();
});

describe('the rail\'s verdict (riskVerdict)', () => {
    it('an intel:view holder reads the client\'s subject: matched case-insensitively, the `_` literal, the one row\'s word', async () => {
        expect(await readRiskVerdict(ORG, CLIENT, BOARD, NOW)).toEqual({
            state: 'checked', subject: { id: S1, kind: 'person', handle: 'Red_Wake' }, word: 'watch', confidence: 'single_source', records: 1,
        });
    });

    it.each([
        ['the requester by id, even holding intel:view', viewer(42, ['intel:view', 'request:dispatch'])],
        ['the requester by their own handle (a walk-in under it)', viewer(9, ['intel:view'], { rsiHandle: 'RED_WAKE' })],
        ['a viewer on the Client role holding intel:view', CLIENT_ROLE],
        ['a viewer without intel:view', NO_INTEL],
    ])('%s gets nothing at all', async (_l, v) => {
        const client = v.id === 9 ? { clientId: null, handle: 'Red_Wake' } : CLIENT;
        expect(await readRiskVerdict(ORG, client, v, NOW)).toBeUndefined();
    });

    it('a Client role that cannot be placed fails closed: nobody gets a field', async () => {
        h.roles = null;
        expect(await readRiskVerdict(ORG, CLIENT, BOARD, NOW)).toBeUndefined();
    });

    it('Intelligence off is no field; a switch that cannot be read is not checked', async () => {
        h.intelOn = false;
        expect(await readRiskVerdict(ORG, CLIENT, BOARD, NOW)).toBeUndefined();
        h.intelOn = null;
        expect(await readRiskVerdict(ORG, CLIENT, BOARD, NOW)).toEqual({ state: 'not_checked' });
    });

    it.each(['intel_subjects', 'intel_reports', 'intel_standings'])('a failed read of %s is not checked, never a word', async (table) => {
        const f = install();
        f.state.faults[table] = { code: '57014', message: 'canceling statement due to statement timeout' };
        expect(await readRiskVerdict(ORG, CLIENT, BOARD, NOW)).toEqual({ state: 'not_checked' });
    });

    it('a subject with no row yet is not checked, never UNKNOWN', async () => {
        install({ intel_standings: [] });
        expect(await readRiskVerdict(ORG, CLIENT, BOARD, NOW)).toEqual({ state: 'not_checked' });
    });

    it('a subject the viewer may not open (every record above them) is no field: no word and no withheld count', async () => {
        install({
            intel_reports: [record(S1, { target_id: 'Red_Wake', classification_level: 5 })],
            intel_standings: [standing(S1, { ...WATCH_ROW, max_level: 5 })],
        });
        expect(await readRiskVerdict(ORG, CLIENT, BOARD, NOW)).toBeUndefined();
        // The cleared officer reads it.
        expect((await readRiskVerdict(ORG, CLIENT, viewer(5, ['intel:view', 'request:dispatch'], { clearanceLevel: { level: 5 } }), NOW))?.state).toBe('checked');
    });

    it('no subject on file is no field; a handle the lookup cannot place is not checked', async () => {
        expect(await readRiskVerdict(ORG, { clientId: 42, handle: 'Nobody' }, BOARD, NOW)).toBeUndefined();
        expect(await readRiskVerdict(ORG, { clientId: 42, handle: '   ' }, BOARD, NOW)).toBeUndefined();
    });

    it('the board mapping: CLEAR to a request-board reader, UNKNOWN to anyone else', async () => {
        install({ intel_standings: [standing(S1, { decay_words: ['clear'], decay_at: ['2026-10-01T00:00:00.000Z'], score: 0, confidence: 'single_source' })] });
        expect((await readRiskVerdict(ORG, CLIENT, BOARD, NOW)) as { word: string }).toMatchObject({ word: 'clear' });
        expect((await readRiskVerdict(ORG, CLIENT, OFF_BOARD, NOW)) as { word: string }).toMatchObject({ word: 'unknown' });
    });
});

describe('the window\'s assessment', () => {
    const ids = (n: number, at: number) => Array.from({ length: n }, (_, i) => `5ab1ec70-0000-4000-8000-000000000${at}${String(i).padStart(2, '0')}`);
    const rows = [
        { id: 'SR-AAAAA1', clientId: 42, handle: 'Red_Wake' },
        { id: 'SR-AAAAA2', clientId: 5, handle: 'Red_Wake' },      // the board viewer's own request
        { id: 'SR-AAAAA3', clientId: null, handle: 'Nobody' },
        { id: 'SR-AAAAA4', clientId: 43, handle: '' },
    ];

    it('carries the viewer\'s word on rows whose client has a file; never on their own request; nothing where there is nothing', async () => {
        const out = await readWindowAssessments(ORG, rows, BOARD, NOW);
        expect(Object.fromEntries(out)).toEqual({ 'SR-AAAAA1': 'watch' });
    });

    it.each([['no intel:view', NO_INTEL], ['the Client role', CLIENT_ROLE]])('%s: no row carries anything', async (_l, v) => {
        expect((await readWindowAssessments(ORG, rows, v, NOW)).size).toBe(0);
    });

    it.each(['intel_subjects', 'intel_standings', 'intel_reports', 'warrants', 'intel_source_tiers'])(
        'a failed read of %s is not checked on EVERY eligible row, the client with no file too, never a word', async (table) => {
            const f = install();
            f.state.faults[table] = { code: '57014', message: 'timeout' };
            expect(Object.fromEntries(await readWindowAssessments(ORG, rows, BOARD, NOW))).toEqual({ 'SR-AAAAA1': 'not_checked', 'SR-AAAAA3': 'not_checked' });
        });

    it('the reads after the lookup run when it found nothing, so a failure there is no sign of a file', async () => {
        const f = install({ intel_subjects: [], intel_reports: [], intel_standings: [] });
        f.state.faults.intel_standings = { code: '57014', message: 'timeout' };
        expect(Object.fromEntries(await readWindowAssessments(ORG, [rows[2]], BOARD, NOW))).toEqual({ 'SR-AAAAA3': 'not_checked' });
        expect(await readRiskVerdict(ORG, { clientId: null, handle: 'Nobody' }, BOARD, NOW)).toEqual({ state: 'not_checked' });
        // Without the fault the same client reads nothing at all.
        f.state.faults = {};
        expect((await readWindowAssessments(ORG, [rows[2]], BOARD, NOW)).size).toBe(0);
        expect(await readRiskVerdict(ORG, { clientId: null, handle: 'Nobody' }, BOARD, NOW)).toBeUndefined();
    });

    it('an UNKNOWN the viewer wholly clears says nothing; CLEAR is the board\'s', async () => {
        install({ intel_standings: [standing(S1, { decay_words: ['unknown'], decay_at: ['2026-10-01T00:00:00.000Z'], score: 0 })] });
        expect((await readWindowAssessments(ORG, rows, BOARD, NOW)).size).toBe(0);
        install({ intel_standings: [standing(S1, { decay_words: ['clear'], decay_at: ['2026-10-01T00:00:00.000Z'], score: 0 })] });
        expect(Object.fromEntries(await readWindowAssessments(ORG, rows, BOARD, NOW))).toEqual({ 'SR-AAAAA1': 'clear' });
        expect((await readWindowAssessments(ORG, rows, OFF_BOARD, NOW)).size).toBe(0);
    });

    it('a row drawing on what the viewer does not clear: the word only when they may open the subject', async () => {
        // Something above them weighs, and a record they clear is on file: they may open it, so the word.
        install({ intel_standings: [standing(S1, { ...WATCH_ROW, max_level: 5 })] });
        expect(Object.fromEntries(await readWindowAssessments(ORG, rows, BOARD, NOW))).toEqual({ 'SR-AAAAA1': 'watch' });
        // Everything on file is above them: no word and no sign of a file.
        install({
            intel_reports: [record(S1, { target_id: 'Red_Wake', classification_level: 5 })],
            intel_standings: [standing(S1, { ...WATCH_ROW, max_level: 5 })],
        });
        expect((await readWindowAssessments(ORG, rows, BOARD, NOW)).size).toBe(0);
    });

    it('reads the listing rule for every subject of the window, with no cap: each row its word', async () => {
        const open = ids(30, 1);
        install({
            intel_subjects: open.map((id, i) => subject({ id, handle: `Client${i}`, handle_key: `client${i}` })),
            intel_reports: open.map((id, i) => record(id, { target_id: `Client${i}` })),
            intel_standings: open.map((id) => standing(id, { ...WATCH_ROW, max_level: 5 })),
        });
        const many = open.map((_, i) => ({ id: `SR-M${String(i).padStart(5, '0')}`, clientId: 100 + i, handle: `Client${i}` }));
        const out = [...(await readWindowAssessments(ORG, many, BOARD, NOW)).values()];
        expect(out).toHaveLength(open.length);
        expect(out.every((a) => a === 'watch')).toBe(true);
    });

    it('however many files are withheld, a withheld client reads exactly as a client with no file: nothing', async () => {
        const hidden = ids(12, 2);
        const files = {
            intel_subjects: hidden.map((id, i) => subject({ id, handle: `Hidden${i}`, handle_key: `hidden${i}` })),
            // Every record on each file is above the viewer (level 5 > 0): they may open none of them.
            intel_reports: hidden.map((id, i) => record(id, { target_id: `Hidden${i}`, classification_level: 5 })),
            intel_standings: hidden.map((id) => standing(id, { ...WATCH_ROW, max_level: 5 })),
        };
        install(files);
        const window = [
            ...hidden.map((_, i) => ({ id: `SR-H${String(i).padStart(5, '0')}`, clientId: 100 + i, handle: `Hidden${i}` })),
            { id: 'SR-NOFILE', clientId: 999, handle: 'NobodyOnFile' },
        ];
        expect((await readWindowAssessments(ORG, window, BOARD, NOW)).size).toBe(0);
        // A handle the lookup cannot place (two subjects answer it): then no row reads "nothing", every row alike.
        install({ ...files, intel_subjects: [...files.intel_subjects, subject({ handle: 'Twin', handle_key: 'twin' }), subject({ handle: 'TWIN', handle_key: 'twin2' })] });
        const out = await readWindowAssessments(ORG, [...window, { id: 'SR-TWIN', clientId: 998, handle: 'twin' }], BOARD, NOW);
        expect(out.size).toBe(window.length + 1);
        expect([...out.values()].every((a) => a === 'not_checked')).toBe(true);
    });
});

describe('the lookup with the subjects\' rows, one statement (the performance pass)', () => {
    const CLEARED = { id: 'SR-AAAAA1', clientId: 42, handle: 'Red_Wake' };
    const NO_FILE = { id: 'SR-AAAAA3', clientId: null, handle: 'Nobody' };
    const asked = (f: ReturnType<typeof install>) => f.state.requests.map((r) => r.table).sort();
    const waved = async (f: ReturnType<typeof install>, rows: Parameters<typeof readWindowAssessments>[1]) => {
        h.fake = { ...f.client, from: heldFrom(f.client.from) } as typeof h.fake;
        return inWaves(() => readWindowAssessments(ORG, rows, BOARD, NOW));
    };

    it('the blocked sources beside it, then the listing rule: two round trips, and the rows are asked nowhere else', async () => {
        const f = install();
        const { answer, waves } = await waved(f, [CLEARED, NO_FILE]);
        expect(waves[0]).toEqual(['intel_source_tiers', 'intel_subjects']);
        expect(waves).toHaveLength(2);
        expect(new Set(waves[1])).toEqual(new Set(['intel_reports', 'warrants']));
        expect(Object.fromEntries(answer)).toEqual({ 'SR-AAAAA1': 'watch' });
        expect(asked(f)).not.toContain('intel_standings');
    });

    it('a client with no file asks exactly what one with a file asks', async () => {
        const withFile = install();
        await readWindowAssessments(ORG, [CLEARED], BOARD, NOW);
        const without = install({ intel_subjects: [], intel_reports: [], intel_standings: [] });
        await readWindowAssessments(ORG, [NO_FILE], BOARD, NOW);
        expect(asked(without)).toEqual(asked(withFile));
    });

    it('another org\'s row under the same subject id never stands in, and a subject with no row reads not checked', async () => {
        install({ intel_standings: [standing(S1, { ...WATCH_ROW, organization_id: OTHER_ORG })] });
        expect(Object.fromEntries(await readWindowAssessments(ORG, [CLEARED], BOARD, NOW))).toEqual({ 'SR-AAAAA1': 'not_checked' });
    });

    it.each(['PGRST200', '42703'])('a database that cannot embed it (%s) reads them apart: the same answers, the rows asked whatever the lookup found', async (code) => {
        for (const [rows, files] of [[[CLEARED], {}], [[NO_FILE], { intel_subjects: [], intel_reports: [], intel_standings: [] }]] as const) {
            install(files as Record<string, Row[]>);
            const whole = Object.fromEntries(await readWindowAssessments(ORG, rows, BOARD, NOW));
            const f = install(files as Record<string, Row[]>);
            // Refused for the embed alone (the check and the answer), never for the table read by itself.
            let left = 2;
            Object.defineProperty(f.state.faults, 'intel_standings', { configurable: true, get: () => (left-- > 0 ? { code, message: 'no relationship' } : undefined) });
            expect(Object.fromEntries(await readWindowAssessments(ORG, rows, BOARD, NOW))).toEqual(whole);
            expect(asked(f)).toEqual(expect.arrayContaining(['intel_standings', 'intel_subjects', 'intel_subjects']));
        }
    });

    it('any other failure of it is not read around: not checked, and nothing after it is asked', async () => {
        const f = install();
        f.state.faults.intel_subjects = { code: '57014', message: 'timeout' };
        expect(Object.fromEntries(await readWindowAssessments(ORG, [CLEARED, NO_FILE], BOARD, NOW))).toEqual({ 'SR-AAAAA1': 'not_checked', 'SR-AAAAA3': 'not_checked' });
        expect(asked(f)).toEqual(['intel_source_tiers', 'intel_subjects']);
    });
});

// The answers are theirs, viewer by viewer and failure by failure (one shared decision each: verdictOf, assessmentsOf), and the
// statements half.
describe('the detail reads the caution check once (readDetailCaution)', () => {
    const ROW = { id: 'SR-AAAAA1', clientId: 42, handle: 'Red_Wake' };
    const apart = async (row: typeof ROW | { id: string; clientId: number | null; handle: string }, v: Viewer) => ({
        verdict: await readRiskVerdict(ORG, row, v, NOW),
        assessment: (await readWindowAssessments(ORG, [row], v, NOW)).get(row.id),
    });
    const worlds: Array<[string, () => void]> = [
        ['a file the viewer opens', () => install()],
        ['a file above them', () => install({ intel_reports: [record(S1, { target_id: 'Red_Wake', classification_level: 5 })], intel_standings: [standing(S1, { ...WATCH_ROW, max_level: 5 })] })],
        ['a row drawing on what they do not clear, a record they do', () => install({ intel_standings: [standing(S1, { ...WATCH_ROW, max_level: 5 })] })],
        ['an UNKNOWN they clear', () => install({ intel_standings: [standing(S1, { decay_words: ['unknown'], decay_at: ['2026-10-01T00:00:00.000Z'], score: 0 })] })],
        ['CLEAR', () => install({ intel_standings: [standing(S1, { decay_words: ['clear'], decay_at: ['2026-10-01T00:00:00.000Z'], score: 0 })] })],
        ['no file', () => install({ intel_subjects: [], intel_reports: [], intel_standings: [] })],
        ['no row yet', () => install({ intel_standings: [] })],
        ['a handle the lookup cannot place', () => install({ intel_subjects: [subject({ handle: 'Red_Wake', handle_key: 'a' }), subject({ handle: 'RED_WAKE', handle_key: 'b' })] })],
        ...(['intel_subjects', 'intel_standings', 'intel_reports', 'warrants', 'intel_source_tiers'] as const).map((t): [string, () => void] =>
            [`a failed read of ${t}`, () => { install().state.faults[t] = { code: '57014', message: 'timeout' }; }]),
        ['Intelligence off', () => { install(); h.intelOn = false; }],
        ['the switch unread', () => { install(); h.intelOn = null; }],
        ['the Client role unplaced', () => { install(); h.roles = null; }],
    ];
    const viewers: Array<[string, Viewer]> = [
        ['the board officer', BOARD], ['an officer off the board', OFF_BOARD], ['no intel:view', NO_INTEL], ['the Client role', CLIENT_ROLE],
        ['the requester', viewer(42, ['intel:view', 'request:dispatch'])], ['the requester by handle', viewer(9, ['intel:view'], { rsiHandle: 'RED_WAKE' })],
    ];

    it.each(worlds)('%s: every viewer reads the verdict and the word the two readers give apart', async (_w, world) => {
        for (const [label, v] of viewers) {
            for (const row of [ROW, { id: 'SR-WALKIN', clientId: null, handle: 'Red_Wake' }, { id: 'SR-BLANK1', clientId: 43, handle: '  ' }]) {
                h.roles = { client: { id: 1 } };
                h.intelOn = true;
                world();
                const want = await apart(row, v);
                world();
                expect(await readDetailCaution(ORG, row, v, NOW), `${label} on ${row.id}`).toEqual(want);
            }
        }
    });

    it('the facts are read once: half the statements of the two readers apart, in as many round trips', async () => {
        const f = install();
        h.fake = { ...f.client, from: heldFrom(f.client.from) } as typeof h.fake;
        const once = await inWaves(() => readDetailCaution(ORG, ROW, BOARD, NOW));
        const g = install();
        h.fake = { ...g.client, from: heldFrom(g.client.from) } as typeof h.fake;
        const twice = await inWaves(() => Promise.all([readRiskVerdict(ORG, ROW, BOARD, NOW), readWindowAssessments(ORG, [ROW], BOARD, NOW)]));
        expect(once.answer).toEqual({ verdict: twice.answer[0], assessment: twice.answer[1].get(ROW.id) });
        // Before: 2 blocked-sources reads, 2 lookups, 2 listings (4 statements) and the subject's sight.
        expect(twice.waves.flat().filter((t) => t === 'intel_subjects')).toHaveLength(2);
        expect(once.waves.flat().filter((t) => t === 'intel_subjects')).toHaveLength(1);
        expect(once.waves.flat().filter((t) => t === 'intel_source_tiers')).toHaveLength(1);
        expect(once.waves.flat().length).toBeLessThan(twice.waves.flat().length);
        expect(once.waves.length).toBe(twice.waves.length);
    });
});

describe('the listing rule, batched (readListedSubjects)', () => {
    const ids = (n: number, at: number) => Array.from({ length: n }, (_, i) => `5ab1ec70-0000-4000-8000-000000000${at}${String(i).padStart(2, '0')}`);

    it('lists exactly the subjects readSubjectSight lists: the legs, decision records and blocked feeds out', async () => {
        const all = ids(8, 3);
        const [cleared, above, own, decisionOnly, advisoryOnly, advisoryAbove, caveated, blockedFeed] = all;
        const FEED = 'feed0000-0000-4000-8000-000000000001';
        const CAVEATED = '4ec04d00-0000-4000-8000-0000000c0001';
        install({
            intel_subjects: all.map((id, i) => subject({ id, handle: `S${i}`, handle_key: `s${i}` })),
            intel_reports: [
                record(cleared),
                record(above, { classification_level: 5 }),
                record(own, { classification_level: 5, created_by_id: BOARD.id }),
                record(decisionOnly, { record_kind: 'decision' }),
                record(caveated, { id: CAVEATED }),
                record(blockedFeed, { source_feed_id: FEED, origin: 'ext', created_by_id: null }),
            ],
            intel_report_limiting_markers: [{ report_id: CAVEATED, marker_id: 77 }],
            warrants: [advisory(advisoryOnly), advisory(advisoryAbove, { classification_level: 5 })],
            intel_source_tiers: [{ id: 'a1100000-0000-4000-8000-000000000001', organization_id: ORG, tier: 'blocked', feed_id: FEED, partner_organization_id: null }],
        });
        const reader = intelReaderOf(BOARD);
        const blocked = await readBlockedSources(ORG);
        const listed = await readListedSubjects(ORG, reader, blocked, all);
        expect([...listed].sort()).toEqual([cleared, own, advisoryOnly].sort());
        for (const id of all) expect(listed.has(id)).toBe((await readSubjectSight(ORG, reader, blocked, id)).listing > 0);
    });

    it('a full page drops what it found and asks again: a subject past a thousand rows of another is still read', async () => {
        const [heavy, light] = ids(2, 4);
        install({
            intel_subjects: [subject({ id: heavy, handle: 'Heavy', handle_key: 'heavy' }), subject({ id: light, handle: 'Light', handle_key: 'light' })],
            intel_reports: [...Array.from({ length: 1000 }, () => record(heavy)), record(light)],
        });
        const listed = await readListedSubjects(ORG, intelReaderOf(BOARD), await readBlockedSources(ORG), [heavy, light]);
        expect([...listed].sort()).toEqual([heavy, light].sort());
    });
});

describe("the console client register's word", () => {
    const USERS = [
        { id: 42, organization_id: ORG, role_id: 1, rsi_handle: 'Red_Wake' },
        // A member under the same handle, and another org's client under it: neither is looked at.
        { id: 50, organization_id: ORG, role_id: 3, rsi_handle: 'Red_Wake' },
        { id: 60, organization_id: 'another-org', role_id: 1, rsi_handle: 'Red_Wake' },
    ];

    it("the window's rule, keyed by the client's id: only this org's Client-role members among the ids, their handles read here", async () => {
        install({ users: USERS });
        expect(await readClientWords(ORG, [42, 50, 60, 404], BOARD, NOW)).toEqual({ 42: 'watch' });
        // The same who: without intel:view, nothing at all.
        expect(await readClientWords(ORG, [42], NO_INTEL, NOW)).toEqual({});
    });

    it('a client lookup that failed throws (the page says it could not check), and a Client role that cannot be placed too', async () => {
        const f = install({ users: USERS });
        f.state.faults.users = { code: '57014', message: 'canceling statement due to statement timeout' };
        await expect(readClientWords(ORG, [42], BOARD, NOW)).rejects.toThrow();
        install({ users: USERS });
        h.roles = null;
        await expect(readClientWords(ORG, [42], BOARD, NOW)).rejects.toThrow();
    });
});
