import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// The subject file's moves are whole only back to the first assessment. The real `intel_subject` read on the evaluating
// PostgREST fake (tests/fixtures/intelReadsFake.ts), then the timeline's rule (`withMoves`): when changes the reader does not
// clear fill the read's window, fewer than the most are sent and older moves the reader does clear are not, so a page in that
// stretch says earlier moves are not shown; when the read reaches the first assessment, nothing is said on any page.
// =============================================================================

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

import { readSubjectFile } from '../lib/db/intel/reads/subject';
import { intelReaderOf } from '../lib/intelReader';
import { INTEL_CHANGES_SHOWN, INTEL_CHANGES_WALK_MAX, type IntelRecordRow } from '../lib/intelReads';
import { chronology } from '../components/views/intel/intelScreensModel';
import { pageLower, withMoves } from '../components/views/intel/subjectFileModel';
import { makeIntelReadsFake, subject, record, standing, user, ORG, NOW, type Row } from './fixtures/intelReadsFake';

const EMPTY: Record<string, Row[]> = {
    intel_subjects: [], intel_reports: [], intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [], warrant_notes: [],
    intel_standings: [], intel_source_tiers: [], trusted_intel_feeds: [], users: [user(5), user(6), user(99)], intel_bulletins: [],
    intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [], intel_watch: [], intel_standing_changes: [],
    intel_ai_reads: [], intel_report_questions: [], security_limiting_markers: [{ id: 7, organization_id: ORG, name: 'NOFORN', code: 'NF' }],
    platform_locations: [], organizations: [],
};
const S = '5ab1ec70-0000-4000-8000-00000000c001';
/** One subject and one record, made once: a fresh `subject()` or `record()` takes a new handle, id and time, and the files must compare byte for byte. */
const SUBJ = subject({ id: S });
const REC = record(S);
const member = intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 1 }, limitingMarkers: [] });
const day = (n: number) => new Date(Date.parse('2026-10-14T00:00:00.000Z') - n * 86_400_000).toISOString();
/** `n` changes, i = 0 the newest (a day old); `level(i)` above 1 is above the member; `first` makes the oldest the first assessment. */
const changes = (n: number, level: (i: number) => number, first: boolean): Row[] => Array.from({ length: n }, (_, i) => ({
    id: i + 1, organization_id: ORG, subject_id: S,
    from_word: first && i === n - 1 ? null : i % 2 ? 'caution' : 'watch', to_word: i % 2 ? 'watch' : 'caution', cause: 'accept',
    cause_max_level: level(i), cause_markers: [], at: day(i + 1), by: null,
}));
async function fileOf(rows: Row[]) {
    h.fake = makeIntelReadsFake({ ...EMPTY, intel_subjects: [SUBJ], intel_reports: [REC], intel_standings: [standing(S)], intel_standing_changes: rows }).client;
    return (await readSubjectFile(ORG, member, S, NOW))!;
}
async function sent(rows: Row[]) {
    return (await fileOf(rows)).changes;
}
const row = (id: string, at: string) => ({ id, occurredAt: at, createdAt: at } as unknown as IntelRecordRow);
/** The kinds on an older, last page of the record holding two records 52 and 54 days old, below a page that ended 40 days back. */
const olderPage = (moves: Awaited<ReturnType<typeof sent>>) => {
    const rows = [row('r52', day(52)), row('r54', day(54))];
    return withMoves(chronology(rows, [], { upper: day(40), last: true }), moves, { upper: day(40), lower: pageLower(rows), last: true }).map((e) => e.kind);
};

describe('the subject file\'s moves, whole only back to the first assessment', () => {
    it('changes above the reader never cut the older moves they clear: the log is paged on, and an older page still says earlier moves are not shown', async () => {
        // 55 changes; of the newest 50, rows 10 to 49 are above the member; the oldest 5 (which they clear) are on the next page.
        const moves = await sent(changes(55, (i) => (i >= 10 && i < 50 ? 5 : 0), false));
        expect(moves.length).toBe(15);
        expect(moves.length).toBeLessThan(INTEL_CHANGES_SHOWN);
        // The five older moves land on the older page; the oldest starts from a word, so the cut is said below it.
        expect(olderPage(moves)).toEqual(['move', 'move', 'record', 'move', 'move', 'record', 'move', 'moves-cut']);
    });

    it('no move sent beside a word the reader is shown: the newest page says earlier moves are not shown, the same whether or not the log holds moves above them', async () => {
        const above = await fileOf(changes(12, () => 5, true));
        expect([above.changes, above.changesCut]).toEqual([[], true]);
        // No change at all reads the same: the cut is decided from what the reader is shown, never from rows they may not see.
        const none = await fileOf([]);
        expect(JSON.stringify(none)).toBe(JSON.stringify(above));
        const rows = [row('r1', day(1)), row('r2', day(2))];
        const newest = (cut: boolean) => withMoves(chronology(rows, [], { upper: null, last: true }), [], { upper: null, lower: pageLower(rows), last: true, cut }).map((e) => e.kind);
        expect(newest(true)).toEqual(['moves-cut', 'record', 'record']);
        expect(newest(false)).toEqual(['record', 'record']);
        // Past the walk: the newest 500 above the reader, an older one they clear unread; said, never a still word.
        const past = await fileOf(changes(INTEL_CHANGES_WALK_MAX + 1, (i) => (i < INTEL_CHANGES_WALK_MAX ? 5 : 0), true));
        expect([past.changes, past.changesCut]).toEqual([[], true]);
    });

    it('no word shown (not checked), or off the board a path that reads UNKNOWN throughout: nothing is said of moves', async () => {
        h.fake = makeIntelReadsFake({ ...EMPTY, intel_subjects: [SUBJ], intel_reports: [REC], intel_standing_changes: changes(3, () => 5, true) }).client;
        const unchecked = (await readSubjectFile(ORG, member, S, NOW))!;
        expect([unchecked.assessment.state, unchecked.changes, unchecked.changesCut]).toEqual(['not_checked', [], false]);
        const unknownThroughout = standing(S, { score: 0, decay_words: ['unknown'], decay_at: ['2026-10-01T00:00:00.000Z'] });
        h.fake = makeIntelReadsFake({ ...EMPTY, intel_subjects: [SUBJ], intel_reports: [REC], intel_standings: [unknownThroughout], intel_standing_changes: [] }).client;
        const quiet = (await readSubjectFile(ORG, member, S, NOW))!;
        expect([quiet.assessment.state, quiet.changesCut]).toEqual(['checked', false]);
    });

    it('the first assessment above the reader: the oldest move sent starts from a word, and the words are said', async () => {
        const moves = await sent(changes(12, (i) => (i === 11 ? 5 : 0), true));
        expect(moves.length).toBe(11);
        expect(moves.some((c) => c.from === null)).toBe(false);
        expect(olderPage(moves)).toEqual(['moves-cut', 'record', 'record']);
    });

    it('the read reaches the first assessment: the history the reader clears is whole, and no page says anything', async () => {
        const moves = await sent(changes(12, (i) => (i === 4 ? 5 : 0), true));
        expect(moves.length).toBe(11);
        expect(moves[moves.length - 1].from).toBeNull();
        expect(olderPage(moves)).toEqual(['record', 'record']);
    });
});
