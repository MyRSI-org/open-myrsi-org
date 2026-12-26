import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// The request board's rule held against INFERENCE. A member off the board must not be able to tell a subject that reads the
// positive half from the same subject reading UNKNOWN by the shape of what they are sent: no time fact present on one and
// withheld on the other, no line on one only, no override shown as a gap. The invariant: off the board, a CLEAR or TRUSTED
// subject projects EXACTLY as an otherwise-equal UNKNOWN one, byte for byte.
//
//   (a) a computed positive half: the real engine (computeStanding) is run on the same records with and without the clean
//       jobs, the rows projected for one reader off the board, and the two projections compared whole;
//   (b) an override: a subject overridden to TRUSTED (or CLEAR) and the same subject overridden to UNKNOWN, read through the
//       subject file over the PostgREST-shaped fake (the change log included), compared whole;
//   and on the board each pair still differs (the rule maps for the reader off it, never for the board).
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

import { computeStanding, type StandingInput, type StandingRecordInput } from '../lib/intelStanding';
import { projectAssessment, type StoredStanding } from '../lib/intelAssessment';
import { intelReaderOf } from '../lib/intelReader';
import { readSubjectFile } from '../lib/db/intel/reads/subject';
import { makeIntelReadsFake, subject, record, standing, user, ORG, NOW, type Row } from './fixtures/intelReadsFake';

const offBoard = (level = 0) => intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level }, limitingMarkers: [] });
const onBoard = (level = 0) => intelReaderOf({ id: 5, permissions: ['intel:view', 'request:dispatch'], clearanceLevel: { level }, limitingMarkers: [] });

const report = (reporterId: number, at: string): StandingRecordInput => ({
    kind: 'report', state: 'accepted', origin: 'local', weightless: false, carriedThreat: null, sureness: 'first_hand', reporterId,
    sourceKey: null, sourceTier: null, level: 0, markers: [], placeKey: null, occurredAt: at, createdAt: at, acceptedAt: at,
});

const COMPUTED_AT = '2026-10-14T12:00:00.000Z';
function stored(input: StandingInput): StoredStanding {
    const r = computeStanding(input);
    return {
        score: r.score, decayWords: r.decayWords, decayAt: r.decayAt, overrideWord: r.override, confidence: r.confidence,
        reporters: r.reporters, lines: JSON.parse(JSON.stringify(r.lines)) as unknown[], maxLevel: r.maxLevel, markers: r.markers,
        clockAt: r.clockAt, held: r.held, computedAt: COMPUTED_AT,
    };
}
const input = (over: Partial<StandingInput>): StandingInput => ({
    now: COMPUTED_AT, decayFloor: null, records: [], advisories: [], commercial: { cleanJobs: 0, lastCleanJobAt: null }, override: null, ...over,
});

/** The same subject with and without its clean jobs. */
function pair(records: StandingRecordInput[], cleanJobs: number, lastCleanJobAt: string) {
    return {
        positive: stored(input({ records, commercial: { cleanJobs, lastCleanJobAt } })),
        unknown: stored(input({ records, commercial: { cleanJobs: 0, lastCleanJobAt: null } })),
    };
}

describe('(a) a computed CLEAR or TRUSTED projects off the board exactly as the same subject reading UNKNOWN', () => {
    const cases: Array<[string, StandingRecordInput[], number, string, string[]]> = [
        ['one clean job and nothing else (CLEAR)', [], 1, '2026-10-10T00:00:00.000Z', [COMPUTED_AT, '2026-11-20T00:00:00.000Z', '2027-06-01T00:00:00.000Z']],
        ['five clean jobs and nothing else (TRUSTED)', [], 5, '2026-10-12T00:00:00.000Z', [COMPUTED_AT, '2027-01-01T00:00:00.000Z']],
        ['a sighting below WATCH, then a clean job', [report(11, '2026-10-01T00:00:00.000Z')], 1, '2026-10-11T00:00:00.000Z', [COMPUTED_AT, '2026-12-01T00:00:00.000Z']],
        ['a negative word that decays, then the positive half reads again',
            [report(11, '2026-10-09T00:00:00.000Z'), report(12, '2026-10-09T02:00:00.000Z'), report(13, '2026-10-09T04:00:00.000Z')],
            5, '2026-10-13T00:00:00.000Z', [COMPUTED_AT, '2026-11-20T00:00:00.000Z', '2027-02-01T00:00:00.000Z', '2027-09-01T00:00:00.000Z']],
    ];

    for (const [name, records, jobs, last, readAt] of cases) {
        it(name, () => {
            const { positive, unknown } = pair(records, jobs, last);
            // The pair is real: the engine put the positive half on one path and not the other.
            expect(positive.decayWords.some((w) => w === 'clear' || w === 'trusted')).toBe(true);
            expect(unknown.decayWords.some((w) => w === 'clear' || w === 'trusted')).toBe(false);
            for (const now of readAt) {
                for (const level of [0, 9]) {
                    const a = projectAssessment(positive, null, offBoard(level), now);
                    const b = projectAssessment(unknown, null, offBoard(level), now);
                    expect(JSON.stringify(a), `${name} at ${now}, level ${level}`).toBe(JSON.stringify(b));
                    expect(JSON.stringify(a)).not.toMatch(/"(clear|trusted|ledger)"/);
                }
            }
        });
    }

    it('a negative path still shows its own time facts off the board (the rule maps, it does not blank)', () => {
        const { positive } = pair([report(11, '2026-10-09T00:00:00.000Z'), report(12, '2026-10-09T02:00:00.000Z'), report(13, '2026-10-09T04:00:00.000Z')], 5, '2026-10-13T00:00:00.000Z');
        const a = projectAssessment(positive, null, offBoard(), COMPUTED_AT);
        if (a.state !== 'checked') throw new Error('checked expected');
        expect(a.word).toBe('watch');
        expect(a.path?.map((s) => s.word)).toEqual(['watch', 'unknown']);
        expect(a.clockAt).toBe('2026-10-09T04:00:00.000Z');
        expect(a.lines.filter((l) => l.kind === 'recency').map((l) => (l as { board: boolean; steps: number }).steps)).toEqual([0]);
    });

    it('on the board the pair differs: CLEAR is shown, with its clean job', () => {
        const { positive, unknown } = pair([], 1, '2026-10-10T00:00:00.000Z');
        const a = projectAssessment(positive, null, onBoard(), COMPUTED_AT);
        const b = projectAssessment(unknown, null, onBoard(), COMPUTED_AT);
        if (a.state !== 'checked' || b.state !== 'checked') throw new Error('checked expected');
        expect([a.word, b.word]).toEqual(['clear', 'unknown']);
        expect(a.lines.map((l) => l.kind)).toContain('ledger');
        expect(a.path?.map((s) => s.word)).toEqual(['clear', 'unknown']);
    });
});

// ── (b) an override, through the subject file ───────────────────────────────────────────────────────────────────────────

const S = '5ab1ec70-0000-4000-8000-00000000b001';
function install(extra: Record<string, Row[]>) {
    const f = makeIntelReadsFake({
        intel_subjects: [], intel_reports: [record(S, { summary: 'open', created_by_id: 99 })], intel_report_limiting_markers: [],
        warrants: [], warrant_limiting_markers: [], intel_standings: [], intel_source_tiers: [], trusted_intel_feeds: [],
        users: [user(99), user(5)], intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [],
        intel_task_takers: [], intel_watch: [], intel_standing_changes: [], intel_ai_reads: [], intel_report_questions: [],
        security_limiting_markers: [], platform_locations: [],
        ...extra,
    });
    h.fake = f.client;
}
const change = (id: number, from: string | null, to: string, cause: string, at: string) =>
    ({ id, organization_id: ORG, subject_id: S, from_word: from, to_word: to, cause, cause_max_level: 0, cause_markers: [], at, by: null });

/** The same subject overridden to `word`: the same reason, level, signer and time; the store's change lines as it writes them. */
function overridden(word: string): Record<string, Row[]> {
    return {
        intel_subjects: [subject({ id: S, handle: 'Probe', override_word: word, override_reason: 'Escorts our haulers', override_level: 0, override_by: 99, override_at: '2026-10-12T00:00:00.000Z' })],
        intel_standings: [standing(S, { override_word: word, lines: [{ kind: 'override', value: 0, word, maxLevel: 0, markers: [] }] })],
        intel_standing_changes: [
            change(1, null, 'hostile', 'record', '2026-10-01T00:00:00.000Z'),
            change(2, 'hostile', word, 'override', '2026-10-12T00:00:00.000Z'),
        ],
    };
}

describe('(b) an override to TRUSTED or CLEAR reads off the board exactly as one to UNKNOWN', () => {
    for (const word of ['trusted', 'clear']) {
        for (const level of [0, 2]) {
            it(`${word}, a reader at level ${level}`, async () => {
                install(overridden(word));
                const positive = await readSubjectFile(ORG, offBoard(level), S, NOW);
                install(overridden('unknown'));
                const unknown = await readSubjectFile(ORG, offBoard(level), S, NOW);
                expect(positive).not.toBeNull();
                expect(JSON.stringify(positive)).toBe(JSON.stringify(unknown));
                const wire = JSON.stringify(positive);
                expect(wire).not.toContain(`"${word}"`);
                expect(wire).not.toContain('Escorts');
            });
        }
    }

    it('the three read as an override to UNKNOWN: its line, its signer and time, never its reason', async () => {
        install(overridden('trusted'));
        const file = await readSubjectFile(ORG, offBoard(), S, NOW);
        if (file?.assessment.state !== 'checked') throw new Error('checked expected');
        expect(file.assessment.word).toBe('unknown');
        expect(file.assessment.override).toEqual({ word: 'unknown', reason: null, at: '2026-10-12T00:00:00.000Z', byId: 99 });
        expect(file.assessment.lines.filter((l) => l.kind === 'override').map((l) => (l as { word: string }).word)).toEqual(['unknown']);
        expect(file.changes.map((c) => [c.from, c.to, c.cause])).toEqual([['hostile', 'unknown', 'override'], [null, 'hostile', 'record']]);
    });

    it('an override to a threat word keeps its reason off the board', async () => {
        install(overridden('caution'));
        const file = await readSubjectFile(ORG, offBoard(), S, NOW);
        if (file?.assessment.state !== 'checked') throw new Error('checked expected');
        expect(file.assessment.override).toMatchObject({ word: 'caution', reason: 'Escorts our haulers' });
    });

    it('on the board each is shown as set, with its reason', async () => {
        install(overridden('trusted'));
        const file = await readSubjectFile(ORG, onBoard(), S, NOW);
        if (file?.assessment.state !== 'checked') throw new Error('checked expected');
        expect(file.assessment.override).toMatchObject({ word: 'trusted', reason: 'Escorts our haulers' });
        install(overridden('unknown'));
        const reset = await readSubjectFile(ORG, onBoard(), S, NOW);
        if (reset?.assessment.state !== 'checked') throw new Error('checked expected');
        expect(reset.assessment.override).toMatchObject({ word: 'unknown', reason: 'Escorts our haulers' });
    });
});
