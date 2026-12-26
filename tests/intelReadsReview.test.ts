import { describe, it, expect, vi } from 'vitest';

// =============================================================================
// Every case runs the real reader over the PostgREST-shaped fake (tests/fixtures/intelReadsFake.ts), which evaluates each
// query (columns from the schema, the anti-join, logic trees, microsecond instants), so each asserts what the database
// would answer, never the shape of a call.
//
//   - an override TO the positive half (CLEAR, TRUSTED) is the request board's: off it no line, no override and no
//     reason say what the word was.
//   - when the row was computed goes with the score.
//   - the row union holds its LEVEL and a NULL marker holds nothing.
//   - the change log maps the board's words both ways.
//   - "above" counts what the hatched rows show, never a decision record or a blocked source.
//   - a record's questions never reach admin:access.
//   - every keyset cursor hands back the stored instant to the microsecond, and paging through the fake proves no row
//     is skipped.
//   - an imported advisory is nobody's own, whoever synced the feed (the review's 7);
//   - a cut list says it was cut: the subject's bulletins and tasks carry their metas, the watch board says when it
//     has more pins than it read.
//   - a bulletin a feed imported from a blocked partner is hidden.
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
import { readRecord, readSubjectRecordsPage, readQueuePage } from '../lib/db/intel/reads/records';
import { readAdvisoriesPage } from '../lib/db/intel/reads/advisories';
import { readBulletinsPage } from '../lib/db/intel/reads/bulletins';
import { readTasksPage } from '../lib/db/intel/reads/tasks';
import { readWatchBoard, WATCH_SHOWN } from '../lib/db/intel/reads/watch';
import { intelReaderOf } from '../lib/intelReader';
import { decodeKeyset } from '../lib/intelReads';
import { projectAssessment, type StoredStanding } from '../lib/intelAssessment';
import { makeIntelReadsFake, subject, record, advisory, standing, user, ORG, NOW, type Row } from './fixtures/intelReadsFake';

const S = '5ab1ec70-0000-4000-8000-00000000f001';
const FEED = 'feed0000-0000-4000-8000-00000000f001';
const PARTNER = 'a11e0000-0000-4000-8000-00000000f001';

function install(extra: Record<string, Row[]> = {}) {
    const f = makeIntelReadsFake({
        intel_subjects: [subject({ id: S, handle: 'Probe' })],
        intel_reports: [record(S, { summary: 'open', created_by_id: 99 })],
        intel_report_limiting_markers: [],
        warrants: [],
        warrant_limiting_markers: [],
        intel_standings: [standing(S)],
        intel_source_tiers: [],
        trusted_intel_feeds: [{ id: FEED, organization_id: ORG, partner_organization_id: null, label: 'Partner' }],
        users: [user(99), user(5)],
        intel_bulletins: [], intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [], intel_watch: [],
        intel_standing_changes: [], intel_ai_reads: [], intel_report_questions: [], security_limiting_markers: [], platform_locations: [],
        ...extra,
    });
    h.fake = f.client;
    return f;
}

const BLOCKED_FEED = { id: 'f1e1e1e1-0000-4000-8000-00000000f001', organization_id: ORG, partner_organization_id: null, feed_id: FEED, tier: 'blocked' };
const offBoard = (level = 0, markers: number[] = [], perms: string[] = ['intel:view']) =>
    intelReaderOf({ id: 5, permissions: perms, clearanceLevel: { level }, limitingMarkers: markers.map((id) => ({ id })) });
const onBoard = (level = 0) => intelReaderOf({ id: 5, permissions: ['intel:view', 'request:dispatch'], clearanceLevel: { level }, limitingMarkers: [] });

const TRUSTED_OVERRIDE = {
    intel_subjects: [subject({ id: S, handle: 'Probe', override_word: 'trusted', override_reason: 'Escorts our haulers', override_level: 0, override_by: 99, override_at: '2026-10-12T00:00:00.000Z' })],
    intel_standings: [standing(S, { override_word: 'trusted', lines: [{ kind: 'override', value: 0, word: 'trusted', maxLevel: 0, markers: [] }] })],
};

describe('an override to the positive half is the request board\'s', () => {
    // Verify round: it reads as an override to UNKNOWN would (its line and signer, never its reason), so its shape says
    // nothing either (tests/intelBoardInference.test.ts compares the two whole).
    it('off the board: the word reads UNKNOWN and nothing (line, override, reason) says otherwise', async () => {
        install(TRUSTED_OVERRIDE);
        const file = await readSubjectFile(ORG, offBoard(2), S, NOW);
        if (file?.assessment.state !== 'checked') throw new Error('checked expected');
        expect(file.assessment.word).toBe('unknown');
        expect(file.assessment.override).toEqual({ word: 'unknown', reason: null, at: '2026-10-12T00:00:00.000Z', byId: 99 });
        expect(file.assessment.lines.filter((l) => l.kind === 'override').map((l) => (l as { word: string }).word)).toEqual(['unknown']);
        const wire = JSON.stringify(file);
        expect(wire).not.toContain('"trusted"');
        expect(wire).not.toContain('Escorts');
    });

    it('on the board: the override, its reason and its line are shown as set', async () => {
        install(TRUSTED_OVERRIDE);
        const file = await readSubjectFile(ORG, onBoard(0), S, NOW);
        if (file?.assessment.state !== 'checked') throw new Error('checked expected');
        expect(file.assessment.word).toBe('trusted');
        expect(file.assessment.override).toMatchObject({ word: 'trusted', reason: 'Escorts our haulers' });
        expect(file.assessment.lines.filter((l) => l.kind === 'override').map((l) => (l as { word: string }).word)).toEqual(['trusted']);
    });

    it('an override to a threat word still goes to a reader off the board who clears its level', async () => {
        install({
            intel_subjects: [subject({ id: S, handle: 'Probe', override_word: 'hostile', override_reason: 'Fired on us', override_level: 0, override_by: 99, override_at: '2026-10-12T00:00:00.000Z' })],
            intel_standings: [standing(S, { override_word: 'hostile', lines: [{ kind: 'override', value: 6, word: 'hostile', maxLevel: 0, markers: [] }] })],
        });
        const file = await readSubjectFile(ORG, offBoard(0), S, NOW);
        if (file?.assessment.state !== 'checked') throw new Error('checked expected');
        expect(file.assessment.override).toMatchObject({ word: 'hostile', reason: 'Fired on us' });
        expect(file.assessment.lines.map((l) => l.kind)).toEqual(['override']);
    });
});

const ROW: StoredStanding = {
    score: 9, decayWords: ['hostile', 'unknown'], decayAt: ['2026-10-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'], overrideWord: null,
    confidence: 'corroborated', reporters: 2, lines: [], maxLevel: 3, markers: [1], clockAt: '2026-10-01T00:00:00.000Z', held: false,
    computedAt: '2026-10-13T08:00:00.000Z',
};

describe('the row union: its level, its markers, and when it was computed', () => {
    it('A reader who holds every marker but is below the row\'s level clears nothing of the union', () => {
        const a = projectAssessment(ROW, null, offBoard(2, [1]), NOW);
        if (a.state !== 'checked') throw new Error('checked expected');
        expect([a.clearsAll, a.score, a.confidence, a.reporters, a.nextStepAt, a.clockAt, a.held, a.path, a.computedAt])
            .toEqual([false, null, null, null, null, null, null, null, null]);
        expect(a.word).toBe('hostile');
    });

    it('when the row was computed goes only with the score (a record above the reader moves it)', () => {
        const below = projectAssessment(ROW, null, offBoard(3, []), NOW);
        const cleared = projectAssessment(ROW, null, offBoard(3, [1]), NOW);
        if (below.state !== 'checked' || cleared.state !== 'checked') throw new Error('checked expected');
        expect([below.score, below.computedAt]).toEqual([null, null]);
        expect([cleared.score, cleared.computedAt]).toEqual([9, '2026-10-13T08:00:00.000Z']);
    });

    it('A NULL in the stored row\'s markers holds nothing, for a level-9 reader holding markers too', async () => {
        install({ intel_standings: [standing(S, { markers: [null] })] });
        const file = await readSubjectFile(ORG, offBoard(9, [1, 2, 3]), S, NOW);
        if (file?.assessment.state !== 'checked') throw new Error('checked expected');
        expect([file.assessment.clearsAll, file.assessment.score, file.assessment.computedAt]).toEqual([false, null, null]);
    });
});

describe('The change log maps CLEAR and TRUSTED off the board, both ways', () => {
    const change = (from: string | null, to: string, cause: string) =>
        ({ id: 1, organization_id: ORG, subject_id: S, from_word: from, to_word: to, cause, cause_max_level: 0, cause_markers: [], at: '2026-10-05T00:00:00.000Z', by: null });
    it('a move into CLEAR reads as a move into UNKNOWN', async () => {
        install({ intel_standing_changes: [change('watch', 'clear', 'decay')] });
        const file = await readSubjectFile(ORG, offBoard(), S, NOW);
        expect(file?.changes).toEqual([{ from: 'watch', to: 'unknown', cause: 'decay', at: '2026-10-05T00:00:00.000Z' }]);
    });
    it('a move out of TRUSTED reads as a move out of UNKNOWN', async () => {
        install({ intel_standing_changes: [change('trusted', 'watch', 'record')] });
        const file = await readSubjectFile(ORG, offBoard(), S, NOW);
        expect(file?.changes).toEqual([{ from: 'unknown', to: 'watch', cause: 'record', at: '2026-10-05T00:00:00.000Z' }]);
    });
});

describe('"above" counts exactly what the hatched rows show (no decision record, no blocked source)', () => {
    it('A cleared decision record adds nothing above, for a board reader', async () => {
        install({ intel_reports: [record(S, { summary: 'open', created_by_id: 99 }), record(S, { summary: 'decided', record_kind: 'decision', created_by_id: 99 })] });
        expect((await readSubjectFile(ORG, onBoard(0), S, NOW))?.above).toBe(0);
    });
    it('One record above and a cleared decision record is one above, never zero', async () => {
        install({ intel_reports: [
            record(S, { summary: 'open', created_by_id: 99 }),
            record(S, { summary: 'decided', record_kind: 'decision', created_by_id: 99 }),
            record(S, { summary: 'SECRET', classification_level: 5, created_by_id: 99 }),
        ] });
        expect((await readSubjectFile(ORG, onBoard(0), S, NOW))?.above).toBe(1);
    });
    it('A blocked partner\'s record is hidden from everyone, so it is not counted above either', async () => {
        install({
            intel_reports: [record(S, { summary: 'open', created_by_id: 99 }), record(S, { summary: 'from a blocked partner', classification_level: 5, origin: 'ext', source_feed_id: FEED, created_by_id: null })],
            intel_source_tiers: [BLOCKED_FEED],
        });
        const file = await readSubjectFile(ORG, offBoard(0), S, NOW);
        expect([file?.above, file?.withheld]).toEqual([0, []]);
    });
    it('A blocked feed\'s advisory is not counted above', async () => {
        install({ warrants: [advisory(S, { reason: 'imported', classification_level: 5, source_feed_id: FEED, issued_by: 99 })], intel_source_tiers: [BLOCKED_FEED] });
        const file = await readSubjectFile(ORG, offBoard(0), S, NOW);
        expect([file?.above, file?.withheld]).toEqual([0, []]);
    });
    it('An above-clearance decision record is neither counted nor hatched for a board reader', async () => {
        install({ intel_reports: [
            record(S, { summary: 'open', created_by_id: 99 }),
            record(S, { summary: 'decided', record_kind: 'decision', classification_level: 5, created_by_id: 99 }),
            record(S, { summary: 'SECRET', classification_level: 5, created_by_id: 99 }),
        ] });
        const file = await readSubjectFile(ORG, onBoard(0), S, NOW);
        expect([file?.above, file?.withheld.map((r) => r.kind)]).toEqual([1, ['report']]);
    });
    it('A record exactly one level above the reader is counted AND hatched', async () => {
        install({ intel_reports: [record(S, { summary: 'open', created_by_id: 99 }), record(S, { summary: 'one up', classification_level: 2, created_by_id: 99 })] });
        const file = await readSubjectFile(ORG, offBoard(1), S, NOW);
        expect([file?.above, file?.withheld.map((r) => r.level)]).toEqual([1, [2]]);
    });
    it('the invariant: hatched rows and the count agree (a board reader, decision records and a blocked source present)', async () => {
        install({
            intel_reports: [
                record(S, { summary: 'open', created_by_id: 99 }),
                record(S, { summary: 'decided up', record_kind: 'decision', classification_level: 4, created_by_id: 99 }),
                record(S, { summary: 'caveated', classification_level: 0, created_by_id: 99, id: '4ec04d00-0000-4000-8000-00000000f0c1' }),
                record(S, { summary: 'up', classification_level: 3, created_by_id: 99 }),
                record(S, { summary: 'blocked up', classification_level: 3, origin: 'ext', source_feed_id: FEED, created_by_id: null }),
            ],
            intel_report_limiting_markers: [{ report_id: '4ec04d00-0000-4000-8000-00000000f0c1', marker_id: 7 }],
            warrants: [advisory(S, { classification_level: 2, issued_by: 99 }), advisory(S, { classification_level: 2, source_feed_id: FEED, issued_by: 99 })],
            intel_source_tiers: [BLOCKED_FEED],
        });
        const file = await readSubjectFile(ORG, onBoard(1), S, NOW);
        expect(file?.above).toBe(3);
        expect(file?.withheld.length).toBe(file?.above);
        expect(file?.withheld.map((r) => [r.kind, r.reason]).sort()).toEqual([['advisory', 'clearance'], ['report', 'caveat'], ['report', 'clearance']]);
    });
});

describe('A record\'s questions go to its filer and verifiers, never to admin:access', () => {
    it('admin:access (not the filer, not a verifier) reads no questions', async () => {
        const RID = '4ec04d00-0000-4000-8000-00000000f0a1';
        install({
            intel_reports: [record(S, { id: RID, summary: 'open', created_by_id: 99 })],
            intel_report_questions: [{ id: 1, organization_id: ORG, report_id: RID, question: 'Where?', asked_at: '2026-10-02T00:00:00.000Z', asked_by: 200, answer: null, answered_at: null, answered_by: null }],
        });
        const perms = ['intel:view', 'admin:access'];
        const res = await readRecord(ORG, offBoard(0, [], perms), perms, RID);
        expect(res).not.toBeNull();
        expect(res?.questions).toBeNull();
        expect(JSON.stringify(res)).not.toContain('Where?');
    });
});

// Two rows inside one millisecond: a cursor that went through a JavaScript Date would say .123Z and skip the second.
const A_AT = '2026-10-05T10:00:00.123456+00:00';
const B_AT = '2026-10-05T10:00:00.123200+00:00';
const keyAt = (next: string | null): string | null => {
    const k = decodeKeyset(next);
    return k && k !== 'bad' ? k.at : null;
};

describe('every keyset cursor keeps the stored instant to the microsecond, and paging skips nothing', () => {
    it('The chronology', async () => {
        install({ intel_reports: [record(S, { summary: 'a', created_by_id: 99, created_at: A_AT }), record(S, { summary: 'b', created_by_id: 99, created_at: B_AT })] });
        const one = await readSubjectRecordsPage(ORG, offBoard(0), S, { before: null, limit: 1 });
        expect(keyAt(one.next)).toBe(A_AT);
        const k = decodeKeyset(one.next);
        const two = await readSubjectRecordsPage(ORG, offBoard(0), S, { before: k && k !== 'bad' ? k : null, limit: 1 });
        expect([...one.rows, ...two.rows].map((r) => r.summary)).toEqual(['a', 'b']);
    });
    it('The advisories', async () => {
        install({ warrants: [advisory(S, { reason: 'a', issued_by: 99, created_at: A_AT }), advisory(S, { reason: 'b', issued_by: 99, created_at: B_AT })] });
        const one = await readAdvisoriesPage(ORG, offBoard(0), { state: 'all', search: null, before: null, limit: 1 });
        expect(keyAt(one.next)).toBe(A_AT);
        const k = decodeKeyset(one.next);
        const two = await readAdvisoriesPage(ORG, offBoard(0), { state: 'all', search: null, before: k && k !== 'bad' ? k : null, limit: 1 });
        expect([...one.rows, ...two.rows].map((r) => r.reason)).toEqual(['a', 'b']);
    });
    it('The bulletins', async () => {
        const base = { organization_id: ORG, body: 'b', location: null, classification_level: 0, created_by_id: 99, duration_minutes: 60, filed_at: null, renewals: 0,
            last_renewed_at: null, subject_id: null, shared_with_allies: false, source_organization_id: null, source_organization_name: null, source_bulletin_id: null,
            threat_level: 'High', expires_at: '2026-10-14T13:00:00.000Z' };
        install({ intel_bulletins: [
            { ...base, id: 'b0000000-0000-4000-8000-00000000f001', title: 'a', created_at: A_AT },
            { ...base, id: 'b0000000-0000-4000-8000-00000000f002', title: 'b', created_at: B_AT },
        ] });
        const one = await readBulletinsPage(ORG, offBoard(0), { state: 'any', before: null, limit: 1, now: NOW });
        expect(keyAt(one.next)).toBe(A_AT);
        const k = decodeKeyset(one.next);
        const two = await readBulletinsPage(ORG, offBoard(0), { state: 'any', before: k && k !== 'bad' ? k : null, limit: 1, now: NOW });
        expect([...one.rows, ...two.rows].map((r) => r.title)).toEqual(['a', 'b']);
    });
    it('The review queue (oldest first)', async () => {
        const rows = Array.from({ length: 51 }, (_, i) => record(S, { review_state: 'unverified', created_by_id: 99, created_at: `2026-10-05T10:00:00.${String(100000 + i).padStart(6, '0')}+00:00` }));
        install({ intel_reports: rows });
        const verifier = intelReaderOf({ id: 5, permissions: ['intel:view', 'intel:verify'], clearanceLevel: { level: 0 }, limitingMarkers: [] });
        const page = await readQueuePage(ORG, verifier, null);
        expect(keyAt(page.next)).toBe('2026-10-05T10:00:00.100049+00:00');
        const k = decodeKeyset(page.next);
        const rest = await readQueuePage(ORG, verifier, k && k !== 'bad' ? k : null);
        expect(page.rows.length + rest.rows.length).toBe(51);
    });
    it('The collection tasks', async () => {
        const base = { organization_id: ORG, detail: null, subject_id: null, platform_location_id: null, priority: 'priority', window_starts_at: '2026-10-14T00:00:00.000Z',
            window_ends_at: '2026-10-15T00:00:00.000Z', closed_at: null, closed_by: null, closed_reason: null, classification_level: 0, posted_by: 99 };
        install({ intel_collection_tasks: [
            { ...base, id: '7a5c0000-0000-4000-8000-00000000f001', question: 'a', posted_at: A_AT },
            { ...base, id: '7a5c0000-0000-4000-8000-00000000f002', question: 'b', posted_at: B_AT },
        ] });
        const one = await readTasksPage(ORG, offBoard(0), { state: 'open', before: null, limit: 1 });
        expect(keyAt(one.next)).toBe(A_AT);
        const k = decodeKeyset(one.next);
        const two = await readTasksPage(ORG, offBoard(0), { state: 'open', before: k && k !== 'bad' ? k : null, limit: 1 });
        expect([...one.rows, ...two.rows].map((r) => r.question)).toEqual(['a', 'b']);
    });
});

describe('an imported advisory is nobody\'s own, whoever synced the feed', () => {
    it('a partner\'s classified advisory never reaches the member who synced it below its level; it is counted above', async () => {
        install({ warrants: [advisory(S, { reason: 'PARTNER-SECRET', classification_level: 3, source_feed_id: FEED, issued_by: 5 })] });
        const page = await readAdvisoriesPage(ORG, offBoard(0), { state: 'all', search: null, before: null, limit: 25 });
        expect(page.rows).toEqual([]);
        const file = await readSubjectFile(ORG, offBoard(0), S, NOW);
        expect(JSON.stringify(file)).not.toContain('PARTNER-SECRET');
        expect([file?.above, file?.withheld.map((r) => r.kind)]).toEqual([1, ['advisory']]);
    });
    it('an unclassified import the member synced reads as the partner\'s, not theirs', async () => {
        install({ warrants: [advisory(S, { reason: 'shared', classification_level: 0, source_feed_id: FEED, issued_by: 5 })] });
        const page = await readAdvisoriesPage(ORG, offBoard(0), { state: 'all', search: null, before: null, limit: 25 });
        expect(page.rows.map((r) => [r.reason, r.own, r.foreign, r.issuedBy])).toEqual([['shared', false, true, null]]);
    });
    it('the member\'s own advisory stays theirs above their level', async () => {
        install({ warrants: [advisory(S, { reason: 'MINE', classification_level: 3, source_feed_id: null, issued_by: 5 })] });
        const page = await readAdvisoriesPage(ORG, offBoard(0), { state: 'all', search: null, before: null, limit: 25 });
        expect(page.rows.map((r) => [r.reason, r.own])).toEqual([['MINE', true]]);
    });
});

describe('a cut list says it was cut', () => {
    const bulletinBase = { organization_id: ORG, body: 'b', location: null, classification_level: 0, created_by_id: 99, duration_minutes: 60, filed_at: null, renewals: 0,
        last_renewed_at: null, shared_with_allies: false, source_organization_id: null, source_organization_name: null, source_bulletin_id: null,
        threat_level: 'High', expires_at: '2026-10-14T13:00:00.000Z' };
    const taskBase = { organization_id: ORG, detail: null, platform_location_id: null, priority: 'priority', window_starts_at: '2026-10-14T00:00:00.000Z',
        window_ends_at: '2026-10-15T00:00:00.000Z', closed_at: null, closed_by: null, closed_reason: null, classification_level: 0, posted_by: 99 };
    const many = (n: number) => ({
        intel_bulletins: Array.from({ length: n }, (_, i) => ({ ...bulletinBase, id: `b0000000-0000-4000-8000-0000000f${String(i).padStart(4, '0')}`, title: `B${i}`, subject_id: S, created_at: `2026-10-0${1 + (i % 9)}T0${i % 10}:00:00.000Z` })),
        intel_collection_tasks: Array.from({ length: n }, (_, i) => ({ ...taskBase, id: `7a5c0000-0000-4000-8000-0000000f${String(i).padStart(4, '0')}`, question: `T${i}`, subject_id: S, posted_at: `2026-10-0${1 + (i % 9)}T0${i % 10}:00:00.000Z` })),
    });
    it('the subject\'s bulletins and tasks carry their metas: saturated past 25', async () => {
        install(many(26));
        const file = await readSubjectFile(ORG, offBoard(0), S, NOW);
        expect([file?.bulletins.length, file?.bulletinsMeta.saturated, file?.tasks.length, file?.tasksMeta.saturated]).toEqual([25, true, 25, true]);
    });
    it('and complete under it', async () => {
        install(many(2));
        const file = await readSubjectFile(ORG, offBoard(0), S, NOW);
        expect([file?.bulletins.length, file?.bulletinsMeta.saturated, file?.tasks.length, file?.tasksMeta.saturated]).toEqual([2, false, 2, false]);
    });
    it('the watch board says when the reader has more pins than it read, and only then', async () => {
        const subjects = Array.from({ length: WATCH_SHOWN + 1 }, (_, i) => subject({ id: `5ab1ec70-0000-4000-8000-0000000e${String(i).padStart(4, '0')}`, handle: `W${i}` }));
        const pins = subjects.map((s, i) => ({ subject_id: s.id, organization_id: ORG, user_id: 5, created_at: `2026-10-${String(1 + i).padStart(2, '0')}T00:00:00.000Z` }));
        install({ intel_subjects: subjects, intel_reports: subjects.map((s) => record(s.id as string, { created_by_id: 99 })), intel_watch: pins });
        const cut = await readWatchBoard(ORG, offBoard(0), ['intel:view'], NOW);
        expect([cut.watching.length, cut.pinsCut]).toEqual([WATCH_SHOWN, true]);
        install({ intel_subjects: subjects, intel_reports: subjects.map((s) => record(s.id as string, { created_by_id: 99 })), intel_watch: pins.slice(0, 2) });
        const whole = await readWatchBoard(ORG, offBoard(0), ['intel:view'], NOW);
        expect([whole.watching.length, whole.pinsCut, whole.next]).toEqual([2, false, null]);
    });

    it('Every pin is reachable; page 1 hands its oldest pin as `next`, `before` reads on from it, each pin once', async () => {
        // Pins sharing an instant are ordered by the subject's id, so a keyset over the instant alone could skip or repeat one.
        const subjects = Array.from({ length: WATCH_SHOWN + 3 }, (_, i) => subject({ id: `5ab1ec70-0000-4000-8000-0000000e${String(i).padStart(4, '0')}`, handle: `W${i}` }));
        const pins = subjects.map((s, i) => ({ subject_id: s.id, organization_id: ORG, user_id: 5, created_at: i < 4 ? '2026-10-01T00:00:00.000Z' : `2026-10-${String(1 + i).padStart(2, '0')}T00:00:00.000Z` }));
        install({ intel_subjects: subjects, intel_reports: subjects.map((s) => record(s.id as string, { created_by_id: 99 })), intel_watch: pins });
        const verifier = offBoard(0, [], ['intel:view', 'intel:verify']);
        const first = await readWatchBoard(ORG, verifier, ['intel:view', 'intel:verify'], NOW);
        expect(first.watching).toHaveLength(WATCH_SHOWN);
        expect(first.next).not.toBeNull();
        expect(first.needsYou).not.toBeNull();
        const before = decodeKeyset(first.next);
        if (!before || before === 'bad') throw new Error('not a keyset');
        const older = await readWatchBoard(ORG, verifier, ['intel:view', 'intel:verify'], NOW, before);
        expect([older.watching.length, older.next, older.pinsCut]).toEqual([3, null, false]);
        // A later page is the reader's older pins alone: the officer's column is page 1's.
        expect(older.needsYou).toBeNull();
        const seen = [...first.watching, ...older.watching].map((w) => w.handle);
        expect(new Set(seen).size).toBe(WATCH_SHOWN + 3);
    });
});

// Verify round: intel_bulletins has no feed column, and the import no longer names the partner org (that column is a key onto
// organizations: a feed keeps naming a partner that has left, and the key refused the insert or the partner's deletion). An
// import is keyed on its feed's label, so a block on the feed, or on the partner the feed names, hides it, and so does a block
// on an ally whose copy names it (source_organization_id).
const FEED_B = 'feed0000-0000-4000-8000-00000000f0b2';
const ODD_LABEL = 'Hawks, Ltd: "Red, Wing" (x) \\ y';
const bulletinRow = (over: Row): Row => ({
    organization_id: ORG, body: 'b', location: null, classification_level: 0, created_by_id: null, duration_minutes: 60, filed_at: null, renewals: 0,
    last_renewed_at: null, subject_id: null, shared_with_allies: false, source_organization_id: null, source_organization_name: null, source_bulletin_id: null,
    threat_level: 'High', expires_at: '2026-10-14T13:00:00.000Z', created_at: '2026-10-14T11:00:00.000Z', ...over,
});
const FEED_IMPORT = bulletinRow({ id: 'b0000000-0000-4000-8000-00000000f0b1', title: 'FROM-BLOCKED-FEED', source_organization_name: 'Partner' });
const OTHER_IMPORT = bulletinRow({ id: 'b0000000-0000-4000-8000-00000000f0b2', title: 'FROM-OPEN-FEED', source_organization_name: 'Open feed', created_at: '2026-10-14T10:59:00.000Z' });
const OWN = bulletinRow({ id: 'b0000000-0000-4000-8000-00000000f0b3', title: 'OURS', created_by_id: 99, created_at: '2026-10-14T10:58:00.000Z' });
const ALLY_COPY = bulletinRow({ id: 'b0000000-0000-4000-8000-00000000f0b4', title: 'ALLY-COPY', source_organization_id: PARTNER, source_organization_name: 'Partner org', source_bulletin_id: 'b0000000-0000-4000-8000-00000000f0b9', created_at: '2026-10-14T10:57:00.000Z' });
const MANAGER = intelReaderOf({ id: 5, permissions: ['intel:view', 'intel:manage'] });
const liveTitles = async () => (await readBulletinsPage(ORG, MANAGER, { state: 'live', before: null, limit: 25, now: NOW })).rows.map((r) => r.title);
const feeds = (partner: string | null = null): Row[] => [
    { id: FEED, organization_id: ORG, partner_organization_id: partner, label: 'Partner' },
    { id: FEED_B, organization_id: ORG, partner_organization_id: null, label: 'Open feed' },
];

describe('a bulletin from a blocked source is hidden from everyone, intel:manage too', () => {
    it('nothing blocked: every bulletin is listed, and a feed import says where it came from', async () => {
        install({ intel_bulletins: [FEED_IMPORT, OTHER_IMPORT, OWN, ALLY_COPY], trusted_intel_feeds: feeds() });
        const page = await readBulletinsPage(ORG, MANAGER, { state: 'live', before: null, limit: 25, now: NOW });
        expect(page.rows.map((r) => [r.title, r.fromAlly])).toEqual([
            ['FROM-BLOCKED-FEED', { orgName: 'Partner' }], ['FROM-OPEN-FEED', { orgName: 'Open feed' }], ['OURS', null], ['ALLY-COPY', { orgName: 'Partner org' }],
        ]);
    });
    it('a block on the FEED hides its imports (no partner org on the feed or the bulletin), and only its', async () => {
        install({ intel_bulletins: [FEED_IMPORT, OTHER_IMPORT, OWN, ALLY_COPY], trusted_intel_feeds: feeds(), intel_source_tiers: [BLOCKED_FEED] });
        expect(await liveTitles()).toEqual(['FROM-OPEN-FEED', 'OURS', 'ALLY-COPY']);
    });
    it('a block on the PARTNER hides the imports of the feed that names it, and the copies the ally shared', async () => {
        install({
            intel_bulletins: [FEED_IMPORT, OTHER_IMPORT, OWN, ALLY_COPY], trusted_intel_feeds: feeds(PARTNER),
            intel_source_tiers: [{ id: 'f1e1e1e1-0000-4000-8000-00000000f002', organization_id: ORG, partner_organization_id: PARTNER, feed_id: null, tier: 'blocked' }],
        });
        expect(await liveTitles()).toEqual(['FROM-OPEN-FEED', 'OURS']);
    });
    it('026: an import that names its feed is hidden by a block on that feed, whatever its label says', async () => {
        install({
            intel_bulletins: [bulletinRow({ id: 'b0000000-0000-4000-8000-00000000f0b6', title: 'RENAMED-IMPORT', source_feed_id: FEED, source_organization_name: 'Partner, renamed' }), OTHER_IMPORT, OWN],
            trusted_intel_feeds: feeds(), intel_source_tiers: [BLOCKED_FEED],
        });
        expect(await liveTitles()).toEqual(['FROM-OPEN-FEED', 'OURS']);
    });
    it('026: an import that names an open feed stays, even when its label is a blocked feed\'s (the label decides only where no feed is named)', async () => {
        install({
            intel_bulletins: [bulletinRow({ id: 'b0000000-0000-4000-8000-00000000f0b7', title: 'OPEN-FEED-SAME-LABEL', source_feed_id: FEED_B, source_organization_name: 'Partner' }), FEED_IMPORT],
            trusted_intel_feeds: feeds(), intel_source_tiers: [BLOCKED_FEED],
        });
        expect(await liveTitles()).toEqual(['OPEN-FEED-SAME-LABEL']);
    });
    it('a label with quotes, a comma, brackets and a backslash is matched whole (quoted in the filter, never read as syntax)', async () => {
        install({
            intel_bulletins: [bulletinRow({ id: 'b0000000-0000-4000-8000-00000000f0b5', title: 'ODD', source_organization_name: ODD_LABEL }), OTHER_IMPORT],
            trusted_intel_feeds: [{ id: FEED, organization_id: ORG, partner_organization_id: null, label: ODD_LABEL }, feeds()[1]],
            intel_source_tiers: [BLOCKED_FEED],
        });
        expect(await liveTitles()).toEqual(['FROM-OPEN-FEED']);
    });
});

describe('a feed report the import wrote as local is still a partner record: a block hides it', () => {
    // The import before this round wrote no origin, so 024's default (local) applied. v15's own import rule (from a feed AND
    // authorless) still marks it a partner's; our own report a content match linked to that feed has an author and stays.
    const rows = () => [
        record(S, { summary: 'open', created_by_id: 99 }),
        record(S, { summary: 'IMPORTED-AS-LOCAL', origin: 'local', source_feed_id: FEED, created_by_id: null }),
        record(S, { summary: 'OURS-LINKED', origin: 'local', source_feed_id: FEED, created_by_id: 99 }),
    ];
    it('the chronology, the file count and above all leave it out; our linked report stays', async () => {
        install({ intel_reports: rows(), intel_source_tiers: [BLOCKED_FEED] });
        const page = await readSubjectRecordsPage(ORG, offBoard(9), S, { before: null, limit: 25 });
        expect(page.rows.map((r) => r.summary).sort()).toEqual(['OURS-LINKED', 'open']);
        const file = await readSubjectFile(ORG, offBoard(9), S, NOW);
        expect([file?.records, file?.above]).toEqual([2, 0]);
        expect(JSON.stringify(file)).not.toContain('IMPORTED-AS-LOCAL');
    });
    it('unblocked, it is listed', async () => {
        install({ intel_reports: rows() });
        const page = await readSubjectRecordsPage(ORG, offBoard(9), S, { before: null, limit: 25 });
        expect(page.rows.map((r) => r.summary).sort()).toEqual(['IMPORTED-AS-LOCAL', 'OURS-LINKED', 'open']);
    });
});
