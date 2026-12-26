import { describe, it, expect, vi } from 'vitest';

// ONE threat word per subject for the whole org, read from the subject's ONE intel_standings row on every surface, so no two
// surfaces can disagree; the dossier (`intel_subject`), the peek (`intel_peek`), the watch board (`intel_watch_board`), the
// v15 adapters (the queue's chip, lib/intelLegacyFeed.ts) and the Index (intel_index_page, the same lookup in SQL; the
// override, else the last path entry whose time has passed, CLEAR and TRUSTED read UNKNOWN off the board, no row "not
// checked"). No read recomputes the word: the arithmetic is lib/intelStanding.ts computeStanding's, run by the store alone
// (mocked here to throw, so any read that reached for it fails).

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

vi.mock('../lib/intelStanding', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/intelStanding')>();
    return { ...actual, computeStanding: () => { throw new Error('a read recomputed the assessment'); } };
});

import { readSubjectFile, readPeek } from '../lib/db/intel/reads/subject';
import { readWatchBoard } from '../lib/db/intel/reads/watch';
import { shownWordOf, projectAssessment } from '../lib/intelAssessment';
import { intelReaderOf } from '../lib/intelReader';
import { toStoredStanding } from '../lib/db/intel/reads/subject';
import { makeIntelReadsFake, subject, record, standing, user, ORG, NOW, type Row } from './fixtures/intelReadsFake';

const SID = '5ab1ec70-0000-4000-8000-000000000b01';
const member = intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 0 } });
const boardReader = intelReaderOf({ id: 5, permissions: ['intel:view', 'request:triage'], clearanceLevel: { level: 0 } });

function install(row: Row | null) {
    const f = makeIntelReadsFake({
        intel_subjects: [subject({ id: SID, handle: 'OneRow' })],
        // Five first-hand reports from five members: computeStanding would read HOSTILE. The stored row says otherwise, and
        // every surface must say what the row says.
        intel_reports: [1, 2, 3, 4, 5].map((n) => record(SID, { created_by_id: 100 + n, summary: `report ${n}` })),
        intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [],
        intel_standings: row ? [row] : [],
        intel_watch: [{ subject_id: SID, organization_id: ORG, user_id: 5, created_at: '2026-10-01T00:00:00.000Z' }],
        intel_source_tiers: [], trusted_intel_feeds: [], users: [user(5), ...[1, 2, 3, 4, 5].map((n) => user(100 + n))],
        intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [],
        intel_standing_changes: [], intel_ai_reads: [], security_limiting_markers: [], platform_locations: [],
    });
    h.fake = f.client;
}

async function surfaces(reader: typeof member) {
    const file = await readSubjectFile(ORG, reader, SID, NOW);
    const peek = await readPeek(ORG, reader, SID, NOW);
    const board = await readWatchBoard(ORG, reader, ['intel:view'], NOW);
    return {
        dossier: file?.assessment.state === 'checked' ? file.assessment.word : null,
        peek: peek?.word ?? null,
        watch: board.watching.find((w) => w.id === SID)?.word ?? null,
    };
}

describe('every surface reads the one row', () => {
    it('the path\'s word at now (CAUTION), whatever the records would compute', async () => {
        const row = standing(SID, { decay_words: ['hostile', 'caution', 'watch', 'unknown'], decay_at: ['2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', '2026-11-15T00:00:00.000Z', '2027-01-14T00:00:00.000Z'] });
        install(row);
        expect(await surfaces(member)).toEqual({ dossier: 'caution', peek: 'caution', watch: 'caution' });
        // The Index's SQL is the same lookup; the shared reader of a stored row agrees.
        expect(shownWordOf(toStoredStanding(row as never), member, NOW)).toBe('caution');
    });

    it('an override is the word on every surface', async () => {
        install(standing(SID, { override_word: 'hostile', decay_words: ['watch', 'unknown'], decay_at: ['2026-10-01T00:00:00.000Z', '2026-11-30T00:00:00.000Z'] }));
        expect(await surfaces(member)).toEqual({ dossier: 'hostile', peek: 'hostile', watch: 'hostile' });
    });

    it('the board mapping is the same everywhere: CLEAR reads UNKNOWN off the board, CLEAR on it', async () => {
        const row = standing(SID, { score: 0, decay_words: ['clear', 'unknown'], decay_at: ['2026-10-01T00:00:00.000Z', '2026-12-30T00:00:00.000Z'] });
        install(row);
        expect(await surfaces(member)).toEqual({ dossier: 'unknown', peek: 'unknown', watch: 'unknown' });
        install(row);
        expect(await surfaces(boardReader)).toEqual({ dossier: 'clear', peek: 'clear', watch: 'clear' });
        expect(shownWordOf(toStoredStanding(row as never), member, NOW)).toBe('unknown');
    });

    it('no row: not checked (null) on every surface, never UNKNOWN', async () => {
        install(null);
        const file = await readSubjectFile(ORG, member, SID, NOW);
        expect(file?.assessment).toEqual({ state: 'not_checked' });
        expect(await surfaces(member)).toEqual({ dossier: null, peek: null, watch: null });
        expect(projectAssessment(null, null, member, NOW).state).toBe('not_checked');
    });

    it('the peek\'s evidence rows (the request rail\'s, 12d) carry each record\'s review state and filer, as the dossier\'s rows do', async () => {
        install(standing(SID, { decay_words: ['hostile', 'caution', 'watch', 'unknown'], decay_at: ['2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', '2026-11-15T00:00:00.000Z', '2027-01-14T00:00:00.000Z'] }));
        const peek = await readPeek(ORG, member, SID, NOW);
        expect(peek?.latest.length).toBe(2);
        for (const r of peek?.latest ?? []) {
            expect(r.state).toBe('accepted');
            expect(r.by).toMatch(/^Member 10[1-5]$/);
        }
    });

    it('a row the store wrote damaged (a word outside the six) is not checked, never a guessed word', async () => {
        install(standing(SID, { override_word: 'grim' }));
        expect(await surfaces(member)).toEqual({ dossier: null, peek: null, watch: null });
    });
});
