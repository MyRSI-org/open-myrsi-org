import { describe, it, expect, vi } from 'vitest';

// The Intelligence readers (lib/db/intel/reads/**) against an evaluating PostgREST fake
// (tests/fixtures/intelReadsFake.ts): every rule below is the database's answer to the query the reader built, so a gate
// moved out of SQL, a leg dropped, or a filter loosened fails here.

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

import { readAdvisoriesPage, stateVariants } from '../lib/db/intel/reads/advisories';
import { readBulletinsPage } from '../lib/db/intel/reads/bulletins';
import { readTasksPage } from '../lib/db/intel/reads/tasks';
import { readQueuePage, readQueueCount, readSubjectRecordsPage, readRecord } from '../lib/db/intel/reads/records';
import { readWatchBoard } from '../lib/db/intel/reads/watch';
import { readSources, readFeeds } from '../lib/db/intel/reads/sources';
import { readSubjectFile, readPeek } from '../lib/db/intel/reads/subject';
import { intelReaderOf } from '../lib/intelReader';
import { decodeKeyset } from '../lib/intelReads';
import { makeIntelReadsFake, subject, record, advisory, standing, user, ORG, OTHER_ORG, NOW, type Row } from './fixtures/intelReadsFake';

const EMPTY: Record<string, Row[]> = {
    intel_subjects: [], intel_reports: [], intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [], warrant_notes: [],
    intel_standings: [], intel_source_tiers: [], trusted_intel_feeds: [], users: [user(5), user(6), user(99)], intel_bulletins: [],
    intel_bulletin_limiting_markers: [], intel_collection_tasks: [], intel_task_takers: [], intel_watch: [], intel_standing_changes: [],
    intel_ai_reads: [], intel_report_questions: [], security_limiting_markers: [{ id: 7, organization_id: ORG, name: 'NOFORN', code: 'NF' }],
    platform_locations: [], organizations: [],
};
function install(tables: Record<string, Row[]>, opts: { maxRows?: number } = {}) {
    const f = makeIntelReadsFake({ ...EMPTY, ...tables }, opts);
    h.fake = f.client;
    return f;
}
const reader = (perms: string[], level = 0, markers: number[] = [], id = 5) =>
    intelReaderOf({ id, permissions: perms, clearanceLevel: { level }, limitingMarkers: markers.map((m) => ({ id: m })) });
const member = reader(['intel:view'], 1);

describe('advisories (the warrants rows): one gate with records, open decided in SQL', () => {
    const S = '5ab1ec70-0000-4000-8000-000000001001';
    const A = (n: number) => `ad715000-0000-4000-8000-00000000100${n}`;
    const tables = () => ({
        warrants: [
            advisory(S, { id: A(1), severity: 'high', status: 'Active', created_at: '2026-10-09T00:00:00.000Z', issued_by: 99 }),
            // Held from v15 (a caveat), so written Cancelled, and still OPEN by isAdvisoryOpen.
            advisory(S, { id: A(2), severity: 'caution', status: 'Cancelled', created_at: '2026-10-08T00:00:00.000Z', issued_by: 99 }),
            // v15 claimed it after the paste: Claimed, closed_at unset, no caveat: CLOSED.
            advisory(S, { id: A(3), severity: 'caution', status: 'Claimed', created_at: '2026-10-07T00:00:00.000Z', issued_by: 99 }),
            advisory(S, { id: A(4), severity: 'extreme', status: 'Cancelled', closed_at: '2026-10-06T00:00:00.000Z', closed_reason: 'Rescinded', created_at: '2026-10-06T00:00:00.000Z', issued_by: 99 }),
            advisory(S, { id: A(5), severity: 'high', status: 'Cancelled', classification_level: 4, created_at: '2026-10-05T00:00:00.000Z', issued_by: 99 }),
            // A partner's, credited to its feed (the member who synced it is never named).
            advisory(S, { id: A(6), severity: 'high', status: 'Active', source_feed_id: 'feed0000-0000-4000-8000-000000001001', source_label: 'Alliance: Hawks', issued_by: 6, created_at: '2026-10-04T00:00:00.000Z' }),
        ],
        warrant_limiting_markers: [{ warrant_id: A(2), marker_id: 7, organization_id: ORG }],
    });

    it('open is exactly isAdvisoryOpen: Active, or held from v15 (a caveat, a level, a notice) while not closed', async () => {
        install(tables());
        const open = await readAdvisoriesPage(ORG, reader(['intel:manage']), { state: 'open', before: null, limit: 25 });
        expect(open.rows.map((r) => r.id)).toEqual([A(1), A(2), A(5), A(6)]);
        expect(open.rows.every((r) => r.open)).toBe(true);
        const closed = await readAdvisoriesPage(ORG, reader(['intel:manage']), { state: 'closed', before: null, limit: 25 });
        expect(closed.rows.map((r) => r.id)).toEqual([A(3), A(4)]);
        expect(closed.rows.every((r) => !r.open)).toBe(true);
    });

    it('the reader\'s gate: the caveated and the level-4 ones are not a level-1 member\'s', async () => {
        install(tables());
        const all = await readAdvisoriesPage(ORG, member, { state: 'all', before: null, limit: 25 });
        expect(all.rows.map((r) => r.id)).toEqual([A(1), A(3), A(4), A(6)]);
    });

    it('a partner\'s advisory names its feed, never the syncing member; a blocked feed\'s is hidden from everyone', async () => {
        const t = tables();
        install(t);
        const page = await readAdvisoriesPage(ORG, reader(['intel:manage']), { state: 'all', before: null, limit: 25 });
        expect(page.rows.find((r) => r.id === A(6))).toMatchObject({ foreign: true, issuedBy: null, sourceLabel: 'Alliance: Hawks' });
        install({ ...t, intel_source_tiers: [{ id: 'f1e1e1e1-0000-4000-8000-000000001001', organization_id: ORG, partner_organization_id: null, feed_id: 'feed0000-0000-4000-8000-000000001001', tier: 'blocked' }] });
        const blocked = await readAdvisoriesPage(ORG, reader(['intel:manage']), { state: 'all', before: null, limit: 25 });
        expect(blocked.rows.map((r) => r.id)).not.toContain(A(6));
    });

    it('the search matches the handle in SQL, every character literal; a keyset page continues where the last stopped', async () => {
        install({ warrants: [advisory(S, { target_rsi_handle: 'Kes.trel', created_at: '2026-10-02T00:00:00.000Z' }), advisory(S, { target_rsi_handle: 'Kestrel', created_at: '2026-10-01T00:00:00.000Z' })] });
        const hit = await readAdvisoriesPage(ORG, member, { state: 'all', search: 's.t', before: null, limit: 25 });
        expect(hit.rows.map((r) => r.handle)).toEqual(['Kes.trel']);
        install(tables());
        const p1 = await readAdvisoriesPage(ORG, reader(['intel:manage']), { state: 'all', before: null, limit: 2 });
        expect(p1.rows.map((r) => r.id)).toEqual([A(1), A(2)]);
        const p2 = await readAdvisoriesPage(ORG, reader(['intel:manage']), { state: 'all', before: decodeKeyset(p1.next) as never, limit: 2 });
        expect(p2.rows.map((r) => r.id)).toEqual([A(3), A(4)]);
        expect(p1.meta).toEqual({ cap: 2, returned: 2, saturated: true, oldestIncludedAt: '2026-10-08T00:00:00.000Z' });
    });

    it('the open rule\'s variants are disjoint and cover every row (a state never double-counts or drops one)', () => {
        expect(stateVariants('open')).toHaveLength(2);
        expect(stateVariants('closed')).toHaveLength(2);
        expect(stateVariants('all')).toEqual([{ trees: [], caveat: null }]);
    });
});

describe('records: the reader\'s own filings, everyone else\'s within their clearance, newest first, keyset', () => {
    const S = '5ab1ec70-0000-4000-8000-000000002001';
    const R = (n: number) => `4ec04d00-0000-4000-8000-00000000200${n}`;
    const tables = () => ({
        intel_subjects: [subject({ id: S })],
        intel_reports: [
            record(S, { id: R(1), created_at: '2026-10-09T00:00:00.000Z', created_by_id: 99 }),
            record(S, { id: R(2), created_at: '2026-10-08T00:00:00.000Z', created_by_id: 5, classification_level: 6 }),
            record(S, { id: R(3), created_at: '2026-10-07T00:00:00.000Z', created_by_id: 99, classification_level: 6 }),
            record(S, { id: R(4), created_at: '2026-10-06T00:00:00.000Z', created_by_id: null }),
            record(S, { id: R(5), created_at: '2026-10-05T00:00:00.000Z', created_by_id: 99, record_kind: 'decision', request_id: 'SR-000009' }),
            record(S, { id: R(6), created_at: '2026-10-04T00:00:00.000Z', created_by_id: 99, request_id: 'SR-000010', accepted_by: 99 }),
        ],
    });

    it('two legs merged: the reader\'s own level-6 filing, never another\'s; a NULL author is nobody\'s own', async () => {
        install(tables());
        const page = await readSubjectRecordsPage(ORG, member, S, { before: null, limit: 25 });
        expect(page.rows.map((r) => r.id)).toEqual([R(1), R(2), R(4), R(6)]);
        expect(page.rows.find((r) => r.id === R(2))?.own).toBe(true);
    });

    it('decision records and the request a record names are the board\'s alone', async () => {
        install(tables());
        const off = await readSubjectRecordsPage(ORG, member, S, { before: null, limit: 25 });
        expect(off.rows.map((r) => r.kind)).not.toContain('decision');
        expect(off.rows.find((r) => r.id === R(6))?.requestId).toBeNull();
        const on = await readSubjectRecordsPage(ORG, reader(['intel:view', 'request:dispatch'], 1), S, { before: null, limit: 25 });
        expect(on.rows.map((r) => r.id)).toContain(R(5));
        expect(on.rows.find((r) => r.id === R(6))?.requestId).toBe('SR-000010');
    });

    it('11-22: a record carries its affiliation to a reader who clears it, and only through the record that gates it', async () => {
        const t = tables();
        t.intel_reports[0] = { ...t.intel_reports[0], affiliated_org: '  Nine-Tails Collective ' };
        t.intel_reports[2] = { ...t.intel_reports[2], affiliated_org: 'Withheld Syndicate' };
        install(t);
        const page = await readSubjectRecordsPage(ORG, member, S, { before: null, limit: 25 });
        expect(page.rows.find((r) => r.id === R(1))?.affiliatedOrg).toBe('Nine-Tails Collective');
        expect(page.rows.find((r) => r.id === R(4))?.affiliatedOrg).toBeNull();
        expect(JSON.stringify(page)).not.toContain('Withheld Syndicate');
    });

    it('A record accepted by its own filer says so', async () => {
        install(tables());
        const page = await readSubjectRecordsPage(ORG, member, S, { before: null, limit: 25 });
        expect(page.rows.find((r) => r.id === R(6))?.acceptedByFiler).toBe(true);
        expect(page.rows.find((r) => r.id === R(1))?.acceptedByFiler).toBe(false);
    });

    it('the cursor is a CLEARED row\'s, so the next page continues without a gap or a repeat', async () => {
        install(tables());
        const p1 = await readSubjectRecordsPage(ORG, member, S, { before: null, limit: 2 });
        expect(p1.rows.map((r) => r.id)).toEqual([R(1), R(2)]);
        const p2 = await readSubjectRecordsPage(ORG, member, S, { before: decodeKeyset(p1.next) as never, limit: 2 });
        expect(p2.rows.map((r) => r.id)).toEqual([R(4), R(6)]);
        expect(p2.next).toBeNull();
    });

    it('another org\'s record is never read, not even by intel:manage', async () => {
        install({ ...tables(), intel_reports: [record(S, { id: R(9), organization_id: OTHER_ORG })] });
        expect((await readSubjectRecordsPage(ORG, reader(['intel:manage']), S, { before: null, limit: 25 })).rows).toEqual([]);
        expect(await readRecord(ORG, reader(['intel:manage']), ['intel:manage'], R(9))).toBeNull();
    });

    it('the questions on a record go to its filer and to verifiers, not to every reader', async () => {
        install({ ...tables(), intel_report_questions: [{ id: 1, organization_id: ORG, report_id: R(1), asked_by: 6, question: 'Which lane?', asked_at: '2026-10-09T01:00:00.000Z', answer: null, answered_by: null, answered_at: null }] });
        expect((await readRecord(ORG, member, ['intel:view'], R(1)))?.questions).toBeNull();
        expect((await readRecord(ORG, reader(['intel:view', 'intel:verify'], 1), ['intel:view', 'intel:verify'], R(1)))?.questions?.map((q) => q.question)).toEqual(['Which lane?']);
        expect((await readRecord(ORG, reader(['intel:view'], 1, [], 99), ['intel:view'], R(1)))?.questions).toHaveLength(1);
    });
});

describe('the review queue: what waits for this verifier, oldest first; the count exact or Not counted', () => {
    const S = '5ab1ec70-0000-4000-8000-000000003001';
    const tables = () => ({
        intel_reports: [
            record(S, { id: '4ec04d00-0000-4000-8000-000000003001', review_state: 'unverified', created_at: '2026-10-03T00:00:00.000Z' }),
            record(S, { id: '4ec04d00-0000-4000-8000-000000003002', review_state: 'unverified', created_at: '2026-10-01T00:00:00.000Z' }),
            // Suggested above the verifier: not theirs to see in the queue.
            record(S, { id: '4ec04d00-0000-4000-8000-000000003003', review_state: 'unverified', classification_level: 5, created_at: '2026-10-02T00:00:00.000Z' }),
            record(S, { id: '4ec04d00-0000-4000-8000-000000003004', review_state: 'accepted', created_at: '2026-09-30T00:00:00.000Z' }),
        ],
    });
    const verifier = reader(['intel:view', 'intel:verify'], 1, [], 6);

    it('oldest first, the verifier\'s clearance applied', async () => {
        install(tables());
        const page = await readQueuePage(ORG, verifier, null);
        expect(page.rows.map((r) => r.id)).toEqual(['4ec04d00-0000-4000-8000-000000003002', '4ec04d00-0000-4000-8000-000000003001']);
        expect(await readQueueCount(ORG, verifier)).toBe(2);
    });

    it('a count that could not be read is null (Not counted), never 0', async () => {
        const f = install(tables());
        f.state.faults.intel_reports = { code: '57014', message: 'timeout' };
        expect(await readQueueCount(ORG, verifier)).toBeNull();
    });
});

describe('bulletins: the same gate, live or filed by the server\'s clock, the severity word', () => {
    const B = (n: number) => `b0000000-0000-4000-8000-00000000400${n}`;
    const base = { organization_id: ORG, body: 'b', location: null, classification_level: 0, created_by_id: 99, duration_minutes: 60, filed_at: null, renewals: 0,
        last_renewed_at: null, subject_id: null, shared_with_allies: false, source_organization_id: null, source_organization_name: null, source_bulletin_id: null };
    const tables = () => ({
        intel_bulletins: [
            { ...base, id: B(1), title: 'Live', threat_level: 'Critical', expires_at: '2026-10-14T13:00:00.000Z', created_at: '2026-10-14T11:00:00.000Z' },
            { ...base, id: B(2), title: 'Ran out', threat_level: 'Low', expires_at: '2026-10-14T11:00:00.000Z', created_at: '2026-10-14T10:00:00.000Z' },
            // A legacy indefinite (0): live until a human ends it, whatever its stored expiry says.
            { ...base, id: B(3), title: 'Legacy forever', threat_level: 'Medium', duration_minutes: 0, expires_at: '2026-10-02T00:00:00.000Z', created_at: '2026-10-01T00:00:00.000Z' },
            { ...base, id: B(4), title: 'Secret', threat_level: 'High', classification_level: 3, expires_at: '2026-10-14T13:00:00.000Z', created_at: '2026-10-14T11:30:00.000Z' },
            { ...base, id: B(5), title: 'Filed', threat_level: 'hostile', filed_at: '2026-10-14T09:00:00.000Z', expires_at: '2026-10-14T13:00:00.000Z', created_at: '2026-10-14T08:00:00.000Z' },
            { ...base, id: B(6), title: 'Blocked ally copy', threat_level: 'High', source_organization_id: 'a11e0000-0000-4000-8000-000000004001', created_by_id: null, expires_at: '2026-10-14T13:00:00.000Z', created_at: '2026-10-14T11:45:00.000Z' },
        ],
        intel_source_tiers: [{ id: 'f1e1e1e1-0000-4000-8000-000000004001', organization_id: ORG, partner_organization_id: 'a11e0000-0000-4000-8000-000000004001', feed_id: null, tier: 'blocked' }],
    });

    it('live: running now or the legacy indefinite; never above the reader; never a blocked ally\'s copy', async () => {
        install(tables());
        const live = await readBulletinsPage(ORG, member, { state: 'live', before: null, limit: 25, now: NOW });
        expect(live.rows.map((r) => r.title)).toEqual(['Live', 'Legacy forever']);
        expect(live.rows.map((r) => r.severity)).toEqual(['hostile', 'caution']);
    });

    it('filed: ended, or run out', async () => {
        install(tables());
        const filed = await readBulletinsPage(ORG, member, { state: 'filed', before: null, limit: 25, now: NOW });
        expect(filed.rows.map((r) => r.title)).toEqual(['Ran out', 'Filed']);
        expect(filed.rows.map((r) => r.severity)).toEqual(['watch', 'hostile']);
    });
});

describe('collection tasks: a level and no caveats; the poster reads their own', () => {
    const T = (n: number) => `7a5c0000-0000-4000-8000-00000000500${n}`;
    const base = { organization_id: ORG, detail: null, subject_id: null, platform_location_id: null, priority: 'priority', window_starts_at: '2026-10-14T00:00:00.000Z',
        window_ends_at: '2026-10-15T00:00:00.000Z', closed_at: null, closed_by: null, closed_reason: null };
    it('a member sees the tasks at or below their level and their own; takers counted, theirs marked', async () => {
        install({
            intel_collection_tasks: [
                { ...base, id: T(1), question: 'Public', classification_level: 0, posted_by: 99, posted_at: '2026-10-14T03:00:00.000Z' },
                { ...base, id: T(2), question: 'Secret', classification_level: 4, posted_by: 99, posted_at: '2026-10-14T02:00:00.000Z' },
                { ...base, id: T(3), question: 'Mine', classification_level: 4, posted_by: 5, posted_at: '2026-10-14T01:00:00.000Z' },
            ],
            intel_task_takers: [{ task_id: T(1), organization_id: ORG, user_id: 5, taken_at: NOW }, { task_id: T(1), organization_id: ORG, user_id: 6, taken_at: NOW }],
        });
        const page = await readTasksPage(ORG, member, { state: 'open', before: null, limit: 25 });
        expect(page.rows.map((r) => [r.question, r.takers, r.takenByMe])).toEqual([['Public', 2, true], ['Mine', 0, false]]);
    });
});

// The peek's Last seen (and the chip's hostile pulse) is the newest record that stands; a rejected or withdrawn one never
// says the subject was seen.
describe('the peek: Last seen is the newest record that stands', () => {
    const S = '5ab1ec70-0000-4000-8000-000000006101';

    it('a newer rejected or withdrawn record never moves Last seen; the newest accepted or waiting one does', async () => {
        install({
            intel_subjects: [subject({ id: S })],
            intel_standings: [standing(S)],
            intel_reports: [
                record(S, { review_state: 'accepted', occurred_at: '2026-10-10T08:00:00.000Z', created_at: '2026-10-10T09:00:00.000Z' }),
                record(S, { review_state: 'rejected', created_at: '2026-10-14T11:00:00.000Z' }),
                record(S, { review_state: 'withdrawn', created_at: '2026-10-14T11:30:00.000Z' }),
            ],
        });
        expect((await readPeek(ORG, member, S, NOW))?.lastAt).toBe('2026-10-10T08:00:00.000Z');
        install({
            intel_subjects: [subject({ id: S })],
            intel_standings: [standing(S)],
            intel_reports: [record(S, { review_state: 'rejected', created_at: '2026-10-14T11:00:00.000Z' })],
        });
        expect((await readPeek(ORG, member, S, NOW))?.lastAt).toBeNull();
    });
});

describe('the change log, the watch board, Sources and feeds', () => {
    const S = '5ab1ec70-0000-4000-8000-000000006001';

    it('the change log leaves out a change whose cause the reader does not clear, and the board\'s words off the board', async () => {
        install({
            intel_subjects: [subject({ id: S })],
            intel_reports: [record(S)],
            intel_standings: [standing(S)],
            intel_standing_changes: [
                { id: 1, organization_id: ORG, subject_id: S, from_word: null, to_word: 'watch', cause: 'accept', cause_max_level: 0, cause_markers: [], at: '2026-10-01T00:00:00.000Z', by: null },
                { id: 2, organization_id: ORG, subject_id: S, from_word: 'watch', to_word: 'hostile', cause: 'accept', cause_max_level: 5, cause_markers: [], at: '2026-10-02T00:00:00.000Z', by: null },
                { id: 3, organization_id: ORG, subject_id: S, from_word: 'watch', to_word: 'caution', cause: 'advisory', cause_max_level: 0, cause_markers: [7], at: '2026-10-03T00:00:00.000Z', by: null },
                { id: 4, organization_id: ORG, subject_id: S, from_word: 'unknown', to_word: 'clear', cause: 'commercial', cause_max_level: 0, cause_markers: [], at: '2026-10-04T00:00:00.000Z', by: null },
                // The positive half's first word: mapped for the board it would read null to UNKNOWN, a change that names its
                // commercial cause. Off the board it is never shown (a client's clean job is the board's fact).
                { id: 5, organization_id: ORG, subject_id: S, from_word: null, to_word: 'clear', cause: 'commercial', cause_max_level: 0, cause_markers: [], at: '2026-09-01T00:00:00.000Z', by: null },
            ],
        });
        const file = await readSubjectFile(ORG, member, S, NOW);
        expect(file?.changes.map((c) => [c.from, c.to, c.cause])).toEqual([[null, 'watch', 'accept']]);
        const marked = await readSubjectFile(ORG, reader(['intel:view'], 5, [7]), S, NOW);
        expect(marked?.changes.map((c) => c.to)).toEqual(['caution', 'hostile', 'watch']);
        const boardFile = await readSubjectFile(ORG, reader(['intel:view', 'request:triage'], 0), S, NOW);
        expect(boardFile?.changes.map((c) => [c.from, c.to])).toEqual([['unknown', 'clear'], [null, 'watch'], [null, 'clear']]);
        expect(file?.changes.map((c) => c.cause)).not.toContain('commercial');
    });

    it('the watch board: pins the reader can still see, each with its one word; the officer column only for verifiers and reviewers', async () => {
        const hidden = '5ab1ec70-0000-4000-8000-000000006002';
        install({
            intel_subjects: [subject({ id: S, handle: 'Seen' }), subject({ id: hidden, handle: 'NowSecret' })],
            intel_reports: [record(S), record(hidden, { classification_level: 6 })],
            intel_standings: [standing(S)],
            intel_watch: [
                { subject_id: S, organization_id: ORG, user_id: 5, created_at: '2026-10-01T00:00:00.000Z' },
                { subject_id: hidden, organization_id: ORG, user_id: 5, created_at: '2026-10-02T00:00:00.000Z' },
            ],
        });
        const board = await readWatchBoard(ORG, member, ['intel:view'], NOW);
        expect(board.watching.map((w) => [w.handle, w.word])).toEqual([['Seen', 'hostile']]);
        expect(board.needsYou).toBeNull();
        expect(JSON.stringify(board)).not.toContain('NowSecret');
        const officer = await readWatchBoard(ORG, reader(['intel:view', 'intel:verify'], 1), ['intel:view', 'intel:verify'], NOW);
        expect(officer.needsYou).toEqual({ awaiting: 0, reviewsDue: null });
    });

    it('feeds never carry a key; Sources name a partner by its org, a feed by its label', async () => {
        const FEED = 'feed0000-0000-4000-8000-000000006001';
        install({
            trusted_intel_feeds: [{ id: FEED, organization_id: ORG, label: 'Hawks', url: 'https://hawks.myrsi.org', api_key: 'SECRET-KEY', sync_reports: true, sync_warrants: true, sync_bulletins: false, inbound_max_clearance: 1, last_synced_at: null, partner_organization_id: null, created_at: '2026-09-01T00:00:00.000Z' }],
            intel_source_tiers: [{ id: 'f1e1e1e1-0000-4000-8000-000000006001', organization_id: ORG, partner_organization_id: null, feed_id: FEED, tier: 'accepted', set_by: 6, set_at: '2026-09-02T00:00:00.000Z', drift_reason: null, drifted_at: null, agreement_rate: '0.8000', agreement_overlap: 12, agreement_at: null }],
        });
        const feeds = await readFeeds(ORG);
        expect(JSON.stringify(feeds)).not.toContain('SECRET-KEY');
        expect(feeds.rows[0]).toMatchObject({ label: 'Hawks', syncReports: true });
        const sources = await readSources(ORG);
        expect(sources.rows[0]).toMatchObject({ tier: 'accepted', feed: { id: FEED, label: 'Hawks' }, agreementRate: 0.8, setBy: { id: 6 } });
    });

    it('a retired feed (blank key: deleted while its intel was on file) is not listed; its Source keeps its label', async () => {
        const FEED = 'feed0000-0000-4000-8000-000000006002';
        install({
            trusted_intel_feeds: [{ id: FEED, organization_id: ORG, label: 'Old Hawks', url: 'https://hawks.example', api_key: '', sync_reports: true, sync_warrants: true, sync_bulletins: false, inbound_max_clearance: 1, last_synced_at: null, partner_organization_id: null, created_at: '2026-03-01T00:00:00.000Z' }],
            intel_source_tiers: [{ id: 'f1e1e1e1-0000-4000-8000-000000006002', organization_id: ORG, partner_organization_id: null, feed_id: FEED, tier: 'accepted', set_by: 6, set_at: '2026-03-02T00:00:00.000Z', drift_reason: null, drifted_at: null, agreement_rate: null, agreement_overlap: null, agreement_at: null }],
        });
        expect((await readFeeds(ORG)).rows).toEqual([]);
        expect((await readSources(ORG)).rows[0]).toMatchObject({ feed: { id: FEED, label: 'Old Hawks' } });
    });

    // The feeds list carries the scheduled pull's last record, so a refused pull of a feed added by hand is seen; a word
    // outside 035's three is an outcome not known (null beside its time), never a good pull.
    it('each feed carries the last record of the scheduled pull; a word outside ok, failed and refused is not known', async () => {
        const base = { organization_id: ORG, url: 'https://hawks.example', api_key: 'k', sync_reports: true, sync_warrants: true, sync_bulletins: false, inbound_max_clearance: 1, last_synced_at: null, partner_organization_id: null };
        install({
            trusted_intel_feeds: [
                { ...base, id: 'feed0000-0000-4000-8000-000000006011', label: 'Refused', created_at: '2026-03-01T00:00:00.000Z', last_pull_at: '2026-12-05T10:00:00.000Z', last_pull_outcome: 'refused' },
                { ...base, id: 'feed0000-0000-4000-8000-000000006012', label: 'Odd', created_at: '2026-03-02T00:00:00.000Z', last_pull_at: '2026-12-05T10:00:00.000Z', last_pull_outcome: 'held' },
                { ...base, id: 'feed0000-0000-4000-8000-000000006013', label: 'Never', created_at: '2026-03-03T00:00:00.000Z', last_pull_at: null, last_pull_outcome: null },
            ],
        });
        const rows = (await readFeeds(ORG)).rows;
        expect(rows.map((r) => [r.label, r.lastPullAt, r.lastPullOutcome])).toEqual([
            ['Refused', '2026-12-05T10:00:00.000Z', 'refused'],
            ['Odd', '2026-12-05T10:00:00.000Z', null],
            ['Never', null, null],
        ]);
    });
});

describe('strict: a read that fails is a failure, never an empty list', () => {
    it('a failed tier read fails the read (a blocked source must never read as "none blocked")', async () => {
        const f = install({});
        f.state.faults.intel_source_tiers = { code: '57014', message: 'timeout' };
        await expect(readAdvisoriesPage(ORG, member, { state: 'all', before: null, limit: 25 })).rejects.toThrow(/could not read/);
        await expect(readBulletinsPage(ORG, member, { state: 'live', before: null, limit: 25, now: NOW })).rejects.toThrow(/could not read/);
    });

    it('PostgREST\'s row cap: a page asks for its size plus one, never more than a page (a capped list is never read as whole)', async () => {
        const S = '5ab1ec70-0000-4000-8000-000000007001';
        const f = install({ intel_reports: Array.from({ length: 40 }, (_, i) => record(S, { created_at: `2026-10-0${1 + (i % 9)}T${String(10 + (i % 10)).padStart(2, '0')}:00:00.000Z` })) });
        await readSubjectRecordsPage(ORG, member, S, { before: null, limit: 25 });
        const limits = f.state.requests.filter((r) => r.table === 'intel_reports' && !r.head).map((r) => r.limit);
        expect(limits.every((l) => l === 26)).toBe(true);
    });
});
