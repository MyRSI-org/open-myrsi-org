import { describe, it, expect, vi } from 'vitest';

// The two reads the Collection page added, against the evaluating PostgREST fake (tests/fixtures/intelReadsFake.ts): a task names
// who took it (MemberChips), and a verifier's open asks for eyes are only those on a subject THEY can read (subjectReadableBy,
// the subject's own listing rule): an ask the verifier could not answer is in no row and no count.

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

import { countOpenTasks, EYES_WALK_MAX, readOpenEyes, readTasksPage } from '../lib/db/intel/reads/tasks';
import { readAdvisoriesCount } from '../lib/db/intel/reads/advisories';
import { intelReaderOf } from '../lib/intelReader';
import { subjectReadableBy } from '../lib/db/intelSubjects';
import { EYES_READ_MAX, decodeKeyset } from '../lib/intelReads';
import { makeIntelReadsFake, subject, record, advisory, user, ORG, NOW, type Row } from './fixtures/intelReadsFake';

const EMPTY: Record<string, Row[]> = {
    intel_subjects: [], intel_reports: [], intel_report_limiting_markers: [], warrants: [], warrant_limiting_markers: [],
    intel_source_tiers: [], trusted_intel_feeds: [], users: [user(5), user(6), user(7), user(99)], intel_collection_tasks: [],
    intel_task_takers: [], intel_eyes_requests: [], platform_locations: [], organizations: [],
    security_limiting_markers: [{ id: 7, organization_id: ORG, name: 'NOFORN', code: 'NF' }],
};
const install = (tables: Record<string, Row[]>) => { h.fake = makeIntelReadsFake({ ...EMPTY, ...tables }).client; };

describe('a task names who took it, the first few by when they took it', () => {
    const T = '7a5c0000-0000-4000-8000-000000009001';
    it('takenBy is the takers as people (oldest first), and takers still counts them all', async () => {
        install({
            intel_collection_tasks: [{
                id: T, organization_id: ORG, question: 'Is the pair on station?', detail: null, subject_id: null, platform_location_id: null,
                priority: 'priority', window_starts_at: '2026-10-14T00:00:00.000Z', window_ends_at: '2026-10-15T00:00:00.000Z',
                classification_level: 0, posted_by: 99, posted_at: '2026-10-14T03:00:00.000Z', closed_at: null, closed_by: null, closed_reason: null,
            }],
            intel_task_takers: [
                { task_id: T, organization_id: ORG, user_id: 6, taken_at: '2026-10-14T05:00:00.000Z' },
                { task_id: T, organization_id: ORG, user_id: 7, taken_at: '2026-10-14T04:00:00.000Z' },
            ],
        });
        const page = await readTasksPage(ORG, intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 0 } }), { state: 'open', before: null, limit: 25 });
        expect(page.rows[0].takers).toBe(2);
        expect(page.rows[0].takenBy.map((p) => p.name)).toEqual(['Member 7', 'Member 6']);
    });
});

describe('the open asks for eyes a verifier sees: only on subjects they can read', () => {
    const seen = subject({ handle: 'Seen' });
    const hidden = subject({ handle: 'Hidden' });
    const tables = () => ({
        intel_subjects: [seen, hidden],
        // The verifier clears the first subject's record; the second's only record is above them (level 4).
        intel_reports: [record(seen.id as string, { classification_level: 0 }), record(hidden.id as string, { classification_level: 4 })],
        intel_eyes_requests: [
            { id: 'e7e50000-0000-4000-8000-000000000001', organization_id: ORG, subject_id: seen.id, note: 'Still there?', asked_by: 6, asked_at: '2026-10-14T10:00:00.000Z', answered_at: null, dismissed_at: null },
            { id: 'e7e50000-0000-4000-8000-000000000002', organization_id: ORG, subject_id: hidden.id, note: 'Secret ask', asked_by: 6, asked_at: '2026-10-14T11:00:00.000Z', answered_at: null, dismissed_at: null },
            // Settled asks are never offered again.
            { id: 'e7e50000-0000-4000-8000-000000000003', organization_id: ORG, subject_id: seen.id, note: 'Old', asked_by: 6, asked_at: NOW, answered_at: NOW, dismissed_at: null },
        ],
    });
    it('a verifier at level 1 gets the ask on the subject they read, and nothing of the other (no row, no count)', async () => {
        install(tables());
        const out = await readOpenEyes(ORG, { id: 5, permissions: ['intel:view', 'intel:verify'], clearanceLevel: { level: 1 }, limitingMarkers: [] });
        expect(out.rows.map((r) => [r.subject.handle, r.note, r.askedBy?.name])).toEqual([['Seen', 'Still there?', 'Member 6']]);
        expect(JSON.stringify(out)).not.toMatch(/Hidden|Secret ask/);
        expect(out.cut).toBe(false);
    });
    it('intel:manage reads every level, so both open asks', async () => {
        install(tables());
        const out = await readOpenEyes(ORG, { id: 5, permissions: ['intel:view', 'intel:verify', 'intel:manage'], clearanceLevel: { level: 0 }, limitingMarkers: [] });
        expect(out.rows.map((r) => r.subject.handle)).toEqual(['Hidden', 'Seen']);
    });
});

// Anti-joins before caps: the readability filter runs before the read's cap, and `cut` is worked out over readable asks only.
describe('the asks for eyes: filtered before the cap', () => {
    const ask = (id: number, subjectId: unknown, minute: number, note: string): Row => ({
        id: `e7e50000-0000-4000-8000-${String(id).padStart(12, '0')}`, organization_id: ORG, subject_id: subjectId, note,
        asked_by: 6, asked_at: new Date(Date.parse('2026-10-14T00:00:00.000Z') + minute * 60_000).toISOString(), answered_at: null, dismissed_at: null,
    });
    const verifier = { id: 5, permissions: ['intel:view', 'intel:verify'], clearanceLevel: { level: 1 }, limitingMarkers: [] };
    it('newer asks on a subject the verifier cannot read never push out an older one they can (and say nothing was cut)', async () => {
        const seen = subject({ handle: 'Seen' });
        const hidden = subject({ handle: 'Hidden' });
        const asks: Row[] = [ask(999, seen.id, 0, 'Still there?')];
        for (let i = 0; i < 60; i++) asks.push(ask(i + 1, hidden.id, 10 + i, `h${i}`));
        install({ intel_subjects: [seen, hidden], intel_reports: [record(seen.id as string), record(hidden.id as string, { classification_level: 4 })], intel_eyes_requests: asks });
        const out = await readOpenEyes(ORG, verifier);
        expect(out.rows.map((r) => r.note)).toEqual(['Still there?']);
        expect(out.cut).toBe(false);
    });
    it('more readable asks than the page holds: the newest EYES_READ_MAX, and cut', async () => {
        const seen = subject({ handle: 'Seen' });
        const asks: Row[] = [];
        for (let i = 0; i < EYES_READ_MAX + 3; i++) asks.push(ask(i + 1, seen.id, i, `a${i}`));
        install({ intel_subjects: [seen], intel_reports: [record(seen.id as string)], intel_eyes_requests: asks });
        const out = await readOpenEyes(ORG, verifier);
        expect(out.rows).toHaveLength(EYES_READ_MAX);
        expect(out.rows[0].note).toBe(`a${EYES_READ_MAX + 2}`);
        expect(out.cut).toBe(true);
    });
    it('The next page starts after the last ask shown, so every older ask is reachable, each once', async () => {
        const seen = subject({ handle: 'Seen' });
        const asks: Row[] = [];
        for (let i = 0; i < EYES_READ_MAX + 3; i++) asks.push(ask(i + 1, seen.id, i, `a${i}`));
        install({ intel_subjects: [seen], intel_reports: [record(seen.id as string)], intel_eyes_requests: asks });
        const first = await readOpenEyes(ORG, verifier);
        const from = decodeKeyset(first.next);
        if (!from || from === 'bad') throw new Error('not a keyset');
        const second = await readOpenEyes(ORG, verifier, from);
        expect(second.rows.map((r) => r.note)).toEqual(['a2', 'a1', 'a0']);
        expect([second.next, second.cut]).toEqual([null, false]);
        expect(new Set([...first.rows, ...second.rows].map((r) => r.id)).size).toBe(EYES_READ_MAX + 3);
    });
    // The walk never hands on where it stopped among asks the verifier cannot read. The page and its cursor are built from
    // the asks SHOWN alone, so they are the same with and without the withheld asks.
    const withHidden = (readable: Row[], hidden: Row[]) => {
        const seen = subject({ handle: 'Seen' });
        const secret = subject({ handle: 'Hidden' });
        const tag = (rows: Row[], s: Row) => rows.map((r) => ({ ...r, subject_id: s.id }));
        return {
            tables: (withheld: boolean) => ({
                intel_subjects: [seen, secret],
                intel_reports: [record(seen.id as string), record(secret.id as string, { classification_level: 4 })],
                intel_eyes_requests: [...tag(readable, seen), ...(withheld ? tag(hidden, secret) : [])],
            }),
        };
    };
    async function bothWays(readable: Row[], hidden: Row[]): Promise<[unknown, unknown]> {
        const w = withHidden(readable, hidden);
        const walk = async (withheld: boolean) => {
            install(w.tables(withheld));
            const pages: unknown[] = [];
            let from: ReturnType<typeof decodeKeyset> = null;
            for (let i = 0; i < 5; i++) {
                const out = await readOpenEyes(ORG, verifier, from === 'bad' ? null : from);
                pages.push(out);
                if (out.next === null) break;
                from = decodeKeyset(out.next);
            }
            return pages;
        };
        return [await walk(true), await walk(false)];
    }
    it('520 newer asks on a subject the verifier cannot read: the old one is on page 1, no cursor, exactly as without them', async () => {
        const hidden: Row[] = [];
        for (let i = 0; i < 520; i++) hidden.push(ask(i + 1, null, 10 + i, `h${i}`));
        const [withheld, without] = await bothWays([ask(9999, null, 0, 'The old one')], hidden);
        expect(JSON.stringify(withheld)).toBe(JSON.stringify(without));
        const [first] = withheld as Array<{ rows: Array<{ note: string }>; next: string | null }>;
        expect([first.rows.map((r) => r.note), first.next]).toEqual([['The old one'], null]);
        expect(JSON.stringify(withheld)).not.toMatch(/Hidden|"h\d+"/);
    });
    it('withheld asks between readable ones on every page: each page and each cursor the same as without them', async () => {
        const readable: Row[] = [];
        const hidden: Row[] = [];
        for (let i = 0; i < EYES_READ_MAX + 4; i++) readable.push(ask(i + 1, null, i * 10, `a${i}`));
        for (let i = 0; i < 80; i++) hidden.push(ask(5000 + i, null, i * 3 + 1, `h${i}`));
        const [withheld, without] = await bothWays(readable, hidden);
        expect((withheld as unknown[]).length).toBe(2);
        expect(JSON.stringify(withheld)).toBe(JSON.stringify(without));
        // The cursor names the last ask shown, never a withheld one.
        const first = (withheld as Array<{ rows: Array<{ id: string }>; next: string | null }>)[0];
        const at = decodeKeyset(first.next);
        expect(at !== null && at !== 'bad' && at.id).toBe(first.rows[first.rows.length - 1].id);
    });
    it('more open asks than the walk reads: the read refuses (a 500), never a page or a cursor among withheld asks', async () => {
        const hidden: Row[] = [];
        for (let i = 0; i < EYES_WALK_MAX + 10; i++) hidden.push(ask(i + 1, null, 10 + i, `h${i}`));
        install(withHidden([ask(99_999, null, 0, 'The old one')], hidden).tables(true));
        await expect(readOpenEyes(ORG, verifier)).rejects.toThrow(/asks for eyes/);
    });
});

describe('Collection counts: the open tasks and the answers to each, only over what the reader may see', () => {
    const task = (id: string, level: number, over: Row = {}): Row => ({
        id, organization_id: ORG, question: `Q ${id.slice(-3)}`, detail: null, subject_id: null, platform_location_id: null,
        priority: 'standing', window_starts_at: '2026-10-14T00:00:00.000Z', window_ends_at: null, classification_level: level,
        posted_by: 99, posted_at: `2026-10-14T0${level}:00:00.000Z`, closed_at: null, closed_by: null, closed_reason: null, ...over,
    });
    const T0 = '7a5c0000-0000-4000-8000-000000009100';
    const T1 = '7a5c0000-0000-4000-8000-000000009101';
    const T4 = '7a5c0000-0000-4000-8000-000000009104';
    const TC = '7a5c0000-0000-4000-8000-000000009109';
    it('the header counts the open tasks the reader can read (never one above them, never a closed one)', async () => {
        install({ intel_collection_tasks: [task(T0, 0), task(T1, 1), task(T4, 4), task(TC, 0, { closed_at: NOW, closed_reason: 'answered' })] });
        expect(await countOpenTasks(ORG, intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 1 } }))).toBe(2);
        expect(await countOpenTasks(ORG, intelReaderOf({ id: 5, permissions: ['intel:view', 'intel:manage'], clearanceLevel: { level: 0 } }))).toBe(3);
    });
    it('a card counts the reports filed against it that the reader clears: in, and rejected; never one above them', async () => {
        const s = subject({ handle: 'Red-Wake' });
        install({
            intel_subjects: [s],
            intel_collection_tasks: [task(T0, 0), task(T1, 1)],
            intel_reports: [
                record(s.id as string, { task_id: T0, review_state: 'unverified' }),
                record(s.id as string, { task_id: T0, review_state: 'rejected', rejected_reason: 'Rumour' }),
                record(s.id as string, { task_id: T0, review_state: 'accepted', classification_level: 4 }),
                record(s.id as string, { task_id: T0, review_state: 'withdrawn' }),
            ],
        });
        const page = await readTasksPage(ORG, intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 1 } }), { state: 'open', before: null, limit: 25 });
        const byId = new Map(page.rows.map((r) => [r.id, r.answers]));
        expect(byId.get(T0)).toEqual({ in: 1, rejected: 1 });
        expect(byId.get(T1)).toEqual({ in: 0, rejected: 0 });
    });
    it('the advisory header counts the advisories the reader clears in the scope shown', async () => {
        const s = subject({ handle: 'Vex' });
        install({ intel_subjects: [s], warrants: [advisory(s.id as string), advisory(s.id as string, { classification_level: 4 }), advisory(s.id as string, { status: 'Cancelled', closed_at: NOW })] });
        const reader = intelReaderOf({ id: 5, permissions: ['intel:view'], clearanceLevel: { level: 1 } });
        expect(await readAdvisoriesCount(ORG, reader, { state: 'open' })).toBe(1);
        expect(await readAdvisoriesCount(ORG, reader, { state: 'all' })).toBe(2);
    });
});

describe("subjectReadableBy: an imported advisory is nobody's own (026's own leg, as the write side)", () => {
    const FEED = 'fee d0000-0000-4000-8000-000000000001'.replace(' ', '');
    const reader = { id: 5, permissions: ['intel:view'], clearanceLevel: { level: 1 }, limitingMarkers: [] };
    it('a member who synced the feed does not read a subject whose only item is an imported advisory above them', async () => {
        const s1 = subject({ handle: 'Imported' });
        install({ intel_subjects: [s1], warrants: [advisory(s1.id as string, { classification_level: 4, issued_by: 5, source_feed_id: FEED })] });
        expect(await subjectReadableBy(ORG, s1.id as string, reader)).toBe(false);
    });
    it('their own advisory, issued here, stays theirs at any level', async () => {
        const s2 = subject({ handle: 'Own' });
        install({ intel_subjects: [s2], warrants: [advisory(s2.id as string, { classification_level: 4, issued_by: 5 })] });
        expect(await subjectReadableBy(ORG, s2.id as string, reader)).toBe(true);
    });
});
