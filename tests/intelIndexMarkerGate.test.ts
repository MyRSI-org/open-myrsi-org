import { describe, it, expect, vi, beforeEach } from 'vitest';

// The Index's gate. The SQL holds the rules; this side's job is to ask it AS THE READER and nothing else.
//   - p_level is the reader's clearance, p_markers exactly the safe-integer markers they hold (never a NULL: a NULL in
//     p_markers holds nothing, and a forged entry could only narrow), p_viewer their id, p_bypass intel:manage ALONE
//     (admin:access and intel:verify never), p_board request:dispatch / triage alone;
//   - p_now is never sent: the database's clock (024 refuses a p_now more than two minutes off, 22023);
//   - CLEAR and TRUSTED are never asked for off the board;
//   - the cursor's `last` goes back EXACTLY as the SQL wrote it (microseconds kept: a JavaScript Date would drop them and
//     lose ties), and a cursor that is not ours is refused before any read;
//   - the answer is landed field by field and refused when it is not the shape (a row that tells an off-board reader CLEAR,
//     a confidence or next step to a reader who does not clear the row, a non-count `above`).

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

import { indexArgs, readIntelIndex } from '../lib/db/intel/reads/index';
import { intelReaderOf } from '../lib/intelReader';
import { decodeIndexCursor, encodeIndexCursor, parseIndexFilters, INTEL_FILTER_WORDS, type IntelIndexFilters } from '../lib/intelReads';
import { makeIntelReadsFake, ORG, type Row } from './fixtures/intelReadsFake';

const NONE: IntelIndexFilters = { q: null, words: null, kind: null, tag: null, advisory: null, decaying: null, source: null, place: null };
const FIGURES = { hostile: 0, underWatch: 0, goingStale: 0, total: 0, awaiting: 0, oldestAwaitingAt: null, filedWeek: 0, filedWeekMembers: 0, filedWeekSources: 0 };
const VOCAB = ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted', 'not_checked'];

/** The function's own refusals, as 024 writes them (the shape of the answer otherwise left to each case). */
function refusalsOf(args: Row): { code: string; message: string } | null {
    if (!args.p_org) return { code: '22004', message: 'intel_index_page: p_org is required' };
    if (args.p_now !== undefined && args.p_now !== null && Math.abs(Date.parse(String(args.p_now)) - Date.now()) > 120_000) return { code: '22023', message: 'intel_index_page: p_now is the server clock' };
    if (Array.isArray(args.p_words) && !(args.p_words as string[]).every((w) => VOCAB.includes(w))) return { code: '22023', message: 'unknown word' };
    if ((args.p_after_rank === undefined || args.p_after_rank === null) !== (args.p_after_id === undefined || args.p_after_id === null)) return { code: '22023', message: 'a cursor needs its rank and its id' };
    return null;
}

let fake: ReturnType<typeof makeIntelReadsFake>;
function install(answer: (args: Row) => Row) {
    fake = makeIntelReadsFake({ intel_source_tiers: [], trusted_intel_feeds: [], intel_reports: [] });
    fake.state.rpc.intel_index_page = (args) => {
        const refused = refusalsOf(args);
        return refused ? { data: null, error: refused } : { data: answer(args), error: null };
    };
    h.fake = fake.client;
}

const reader = (perms: string[], level: number | null = 0, markers: unknown[] = [], id = 11) =>
    intelReaderOf({ id, permissions: perms, clearanceLevel: level === null ? null : { level }, limitingMarkers: markers.map((m) => ({ id: m })) });

beforeEach(() => install(() => ({ rows: [], next: null, counts: {}, figures: FIGURES, above: 0 })));

describe('the reader the SQL is asked as', () => {
    it('a member: their level, their safe-integer markers (sorted, once each), their id; no bypass, off the board', () => {
        const args = indexArgs(ORG, reader(['intel:view'], 2, [7, 3, 7, '7),id.not.is.null', 1.5, null, Number.NaN]), { filters: NONE, limit: 25, after: null });
        expect(args).toMatchObject({ p_org: ORG, p_viewer: 11, p_level: 2, p_markers: [3, 7], p_bypass: false, p_board: false, p_limit: 25 });
        expect(args).not.toHaveProperty('p_now');
    });

    it('intel:manage alone bypasses; admin:access and intel:verify do not', () => {
        expect(indexArgs(ORG, reader(['intel:manage']), { filters: NONE, limit: 25, after: null }).p_bypass).toBe(true);
        expect(indexArgs(ORG, reader(['intel:view', 'admin:access'], null), { filters: NONE, limit: 25, after: null })).toMatchObject({ p_bypass: false, p_level: 0 });
        expect(indexArgs(ORG, reader(['intel:view', 'intel:verify']), { filters: NONE, limit: 25, after: null }).p_bypass).toBe(false);
    });

    it('the request board is request:dispatch or request:triage, and nothing else', () => {
        expect(indexArgs(ORG, reader(['intel:view', 'request:dispatch']), { filters: NONE, limit: 25, after: null }).p_board).toBe(true);
        expect(indexArgs(ORG, reader(['intel:view', 'request:triage']), { filters: NONE, limit: 25, after: null }).p_board).toBe(true);
        expect(indexArgs(ORG, reader(['intel:view', 'request:accept', 'admin:access']), { filters: NONE, limit: 25, after: null }).p_board).toBe(false);
    });

    it('CLEAR and TRUSTED are never asked for off the board, even if a word list carries them', () => {
        const filters: IntelIndexFilters = { ...NONE, words: ['hostile', 'clear', 'trusted'] };
        expect(indexArgs(ORG, reader(['intel:view']), { filters, limit: 25, after: null }).p_words).toEqual(['hostile']);
        expect(indexArgs(ORG, reader(['intel:view', 'request:dispatch']), { filters, limit: 25, after: null }).p_words).toEqual(['hostile', 'clear', 'trusted']);
    });

    it('a page holds 25, 50 or 100; anything else, a missing org or a cursor that is not ours is refused before a read', () => {
        expect(() => indexArgs(ORG, reader(['intel:view']), { filters: NONE, limit: 30, after: null })).toThrow();
        expect(() => indexArgs('', reader(['intel:view']), { filters: NONE, limit: 25, after: null })).toThrow(/organizationId/);
        expect(() => indexArgs(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: 'not-a-cursor!' })).toThrow();
    });
});

describe('the cursor: `last` goes back exactly as the SQL wrote it', () => {
    const LAST = '2026-10-13T09:15:02.123456+00:00';
    const ID = '5ab1ec70-0000-4000-8000-0000000000f1';

    it('the next page asks with the SQL\'s own instant, microseconds and offset kept', async () => {
        install(() => ({ rows: [], next: { rank: 2, last: LAST, id: ID }, counts: {}, figures: FIGURES, above: 0 }));
        const first = await readIntelIndex(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: null });
        expect(first.intelIndexNext).not.toBeNull();
        expect(decodeIndexCursor(first.intelIndexNext)).toEqual({ rank: 2, last: LAST, id: ID });
        await readIntelIndex(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: first.intelIndexNext });
        const asked = fake.state.rpcCalls[1].args;
        expect(asked.p_after_last).toBe(LAST);
        expect(asked.p_after_rank).toBe(2);
        expect(asked.p_after_id).toBe(ID);
    });

    it('a last of null (a subject with nothing dated) asks with its rank and id alone', () => {
        const args = indexArgs(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: encodeIndexCursor({ rank: 6, last: null, id: ID }) });
        expect(args).toMatchObject({ p_after_rank: 6, p_after_id: ID });
        expect(args).not.toHaveProperty('p_after_last');
    });

    it('a cursor whose instant is not one Postgres wrote, or whose rank is off the scale, is not ours', () => {
        expect(decodeIndexCursor(encodeIndexCursor({ rank: 2, last: 'yesterday', id: ID }))).toBe('bad');
        expect(decodeIndexCursor(encodeIndexCursor({ rank: 9, last: LAST, id: ID }))).toBe('bad');
        expect(decodeIndexCursor(encodeIndexCursor({ rank: 2, last: LAST, id: 'not-a-uuid' }))).toBe('bad');
    });
});

describe('the answer is landed field by field', () => {
    const row = (over: Row = {}) => ({
        id: '5ab1ec70-0000-4000-8000-000000000101', kind: 'person', handle: 'Pilot', word: 'caution', rank: 2, confidence: 'confirmed',
        clearsAll: true, records: 3, lastAt: '2026-10-10T10:00:00+00:00', openAdvisory: true, nextStepAt: '2026-11-01T00:00:00+00:00', ...over,
    });

    it('a cleared row keeps its confidence and next step; a row the reader does not clear never carries them', async () => {
        install(() => ({ rows: [row(), row({ id: '5ab1ec70-0000-4000-8000-000000000102', clearsAll: false })], next: null, counts: { caution: 2 }, figures: FIGURES, above: 1 }));
        const page = await readIntelIndex(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: null });
        expect(page.intelIndex.map((r) => [r.confidence, r.nextStepAt])).toEqual([['confirmed', '2026-11-01T00:00:00+00:00'], [null, null]]);
    });

    it('a subject not yet checked reads null (Not checked), never UNKNOWN', async () => {
        install(() => ({ rows: [row({ word: null, confidence: null, nextStepAt: null })], next: null, counts: { not_checked: 1 }, figures: FIGURES, above: 0 }));
        const page = await readIntelIndex(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: null });
        expect(page.intelIndex[0].word).toBeNull();
    });

    it('an answer that would tell an off-board reader CLEAR, or a count that is not a count, is refused', async () => {
        install(() => ({ rows: [row({ word: 'clear' })], next: null, counts: {}, figures: FIGURES, above: 0 }));
        await expect(readIntelIndex(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: null })).rejects.toThrow();
        install(() => ({ rows: [], next: null, counts: {}, figures: FIGURES, above: -1 }));
        await expect(readIntelIndex(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: null })).rejects.toThrow();
        install(() => ({ rows: [], next: null, counts: { clear: 4 }, figures: FIGURES, above: 0 }));
        const page = await readIntelIndex(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: null });
        expect(page.intelIndexCounts).toEqual({});
    });

    it('page 1 says how many records the reader clears (the legs, exact); a later page does not ask', async () => {
        fake.state.tables.intel_reports = [
            { id: '4ec04d00-0000-4000-8000-000000000301', organization_id: ORG, subject_id: null, record_kind: 'report', origin: 'local', classification_level: 0, created_by_id: 1 },
            { id: '4ec04d00-0000-4000-8000-000000000302', organization_id: ORG, subject_id: null, record_kind: 'report', origin: 'local', classification_level: 4, created_by_id: 1 },
            { id: '4ec04d00-0000-4000-8000-000000000303', organization_id: ORG, subject_id: null, record_kind: 'report', origin: 'local', classification_level: 4, created_by_id: 11 },
        ];
        const page = await readIntelIndex(ORG, reader(['intel:view'], 1), { filters: NONE, limit: 25, after: null });
        expect(page.intelIndexFigures.records).toBe(2);
        const later = await readIntelIndex(ORG, reader(['intel:view'], 1), { filters: NONE, limit: 25, after: encodeIndexCursor({ rank: 1, last: null, id: '5ab1ec70-0000-4000-8000-000000000101' }) });
        expect(later.intelIndexFigures.records).toBeNull();
    });

    it('the function\'s own refusal is a failed read, never an empty Index', async () => {
        install(() => ({ rows: [], next: null, counts: {}, figures: FIGURES, above: 0 }));
        fake.state.rpc.intel_index_page = () => ({ data: null, error: { code: '22023', message: 'intel_index_page: p_now is the server clock' } });
        await expect(readIntelIndex(ORG, reader(['intel:view']), { filters: NONE, limit: 25, after: null })).rejects.toThrow(/could not read the Index/);
    });
});

describe('the filters are checked before they reach the SQL (a 400 in words, never a silent drop)', () => {
    const get = (q: Record<string, string>) => (n: string) => q[n];

    it('CLEAR and TRUSTED are the board\'s words to filter by', () => {
        expect(parseIndexFilters(get({ word: 'clear' }), false)).toEqual({ problem: INTEL_FILTER_WORDS.words });
        expect(parseIndexFilters(get({ word: 'clear,hostile' }), true)).toMatchObject({ words: ['clear', 'hostile'] });
    });

    it('each value is one of its own', () => {
        expect(parseIndexFilters(get({ word: 'bogus' }), true)).toEqual({ problem: INTEL_FILTER_WORDS.words });
        expect(parseIndexFilters(get({ kind: 'ship' }), true)).toEqual({ problem: INTEL_FILTER_WORDS.kind });
        expect(parseIndexFilters(get({ advisory: 'maybe' }), true)).toEqual({ problem: INTEL_FILTER_WORDS.yesNo });
        expect(parseIndexFilters(get({ source: 'theirs' }), true)).toEqual({ problem: INTEL_FILTER_WORDS.source });
        expect(parseIndexFilters(get({ place: '0' }), true)).toEqual({ problem: INTEL_FILTER_WORDS.place });
        expect(parseIndexFilters(get({ q: 'a'.repeat(81) }), true)).toEqual({ problem: INTEL_FILTER_WORDS.q });
        expect(parseIndexFilters(get({ q: 'line break' }), true)).toEqual({ problem: INTEL_FILTER_WORDS.q });
        expect(parseIndexFilters(get({ q: '  Kestrel  ', kind: 'org', advisory: 'yes', decaying: 'no', source: 'foreign', place: '42', tag: 'pirate' }), false))
            .toEqual({ q: 'Kestrel', words: null, kind: 'org', tag: 'pirate', advisory: true, decaying: false, source: 'foreign', place: 42 });
    });
});
