import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// The subject file says nothing of change rows its reader may not see. A commercial move (the board's alone) or a move whose
// cause is above the reader is dropped with no count, so the file is byte-identical with and without it, for a reader off the
// board whose path reads UNKNOWN throughout (who is told nothing of moves) and for a reader shown a word (who is told earlier
// moves are not shown whether or not any exist). Kept from the intelgov-1207 review's probe.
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
import { intelReaderOf, type IntelReader } from '../lib/intelReader';
import { makeIntelReadsFake, subject, record, standing, user, ORG, NOW, type Row } from './fixtures/intelReadsFake';

const EMPTY: Record<string, Row[]> = {
    intel_subjects: [], intel_reports: [], intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [], warrant_notes: [],
    intel_standings: [], intel_source_tiers: [], trusted_intel_feeds: [], users: [user(5), user(6), user(99)], intel_bulletins: [],
    intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [], intel_watch: [], intel_standing_changes: [],
    intel_ai_reads: [], intel_report_questions: [], security_limiting_markers: [{ id: 7, organization_id: ORG, name: 'NOFORN', code: 'NF' }],
    platform_locations: [], organizations: [],
};
const S = '5ab1ec70-0000-4000-8000-00000000c0a1';
/** One subject and one record, made once: a fresh `subject()` or `record()` takes a new handle, id and time, and the files must compare byte for byte. */
const SUBJ = subject({ id: S });
const REC = record(S);
const offBoard = intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] });
const onBoard = intelReaderOf({ id: 5, permissions: ['intel:view', 'request:triage'], clearanceLevel: { level: 0 }, limitingMarkers: [] });
const unknownThroughout = standing(S, { score: 0, decay_words: ['unknown'], decay_at: ['2026-10-01T00:00:00.000Z'] });
const commercial: Row = { id: 1, organization_id: ORG, subject_id: S, from_word: null, to_word: 'trusted', cause: 'commercial', cause_max_level: 0, cause_markers: [], at: '2026-10-05T00:00:00.000Z', by: null };
const above: Row = { id: 1, organization_id: ORG, subject_id: S, from_word: null, to_word: 'unknown', cause: 'accept', cause_max_level: 5, cause_markers: [], at: '2026-10-05T00:00:00.000Z', by: null };

async function fileOf(reader: IntelReader, standingRow: Row, changes: Row[]): Promise<string> {
    h.fake = makeIntelReadsFake({ ...EMPTY, intel_subjects: [SUBJ], intel_reports: [REC], intel_standings: [standingRow], intel_standing_changes: changes }).client;
    return JSON.stringify(await readSubjectFile(ORG, reader, S, NOW));
}

describe('the change log says nothing of moves the reader cannot see', () => {
    it('a commercial move is invisible off the board: the file is byte-identical with and without it, and says nothing of moves', async () => {
        const without = await fileOf(offBoard, unknownThroughout, []);
        expect(await fileOf(offBoard, unknownThroughout, [commercial])).toBe(without);
        expect(JSON.parse(without).changesCut).toBe(false);
    });

    it('a level-5 move is invisible to a level-0 reader: byte-identical off the board and on it', async () => {
        expect(await fileOf(offBoard, unknownThroughout, [above])).toBe(await fileOf(offBoard, unknownThroughout, []));
        const shownWord = standing(S);
        const without = await fileOf(onBoard, shownWord, []);
        expect(await fileOf(onBoard, shownWord, [above])).toBe(without);
        // Shown a word with no move sent: earlier moves are not shown, said alike whether or not any exist.
        expect(JSON.parse(without).changesCut).toBe(true);
    });
});
