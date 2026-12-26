import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IntelWriteDb } from './fixtures/intelWriteDb';

// =============================================================================
// A filer who opens no file (intel:create without intel:view) reads what came of the reports they filed:
// `intel_my_reports` (readMyReportsPage), driven here by the REAL writers over the row-store fake. Their own rows alone,
// of our origins; the handle they filed it under and the outcome, never its text (an officer may have edited it), the subject it
// was moved to, the officer, the level or a caveat; the reason on a rejected one always theirs to read. And the
// decision's notice links to their page, with no subject in it, while a filer with intel:view keeps the record's link.
// The gate (intel:create, Client-denied, behind the switch) is tests/intelReadsGate.test.ts and tests/retiredSubsets.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as IntelWriteDb, notices: [] as Array<Record<string, unknown>>,
    holds: (() => true) as (org: string, id: number, perm: string) => boolean,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeIntelWriteDb } = await import('./fixtures/intelWriteDb');
    h.db = makeIntelWriteDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async (input: Record<string, unknown>) => { h.notices.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async () => 0),
}));
vi.mock('../lib/db/permissionHolders', () => ({
    usersHoldingPermission: vi.fn(async () => ({ ids: [12, 13, 14], saturated: false })),
    userHoldsPermission: vi.fn(async (org: string, id: number, perm: string) => h.holds(org, id, perm)),
}));
vi.mock('../lib/discord', () => ({ sendDiscordChannelMessage: vi.fn(async () => undefined) }));

const records = await import('../lib/db/intelRecords');
const { readMyReportsPage } = await import('../lib/db/intel/reads/records');
const { intelReaderOf } = await import('../lib/intelReader');
const { intelActions } = await import('../api/actions/intel');
const { decodeKeyset } = await import('../lib/intelReads');
const { ORG, OTHER, FILER, LOW, HIGH, MANAGE, OUTSIDER, actor, seedWorld, subject, record } = await import('./fixtures/intelWorld');

const S1 = '00000000-0000-4000-8000-00000000e101';
const R = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (n: number) => `2026-10-${String(n).padStart(2, '0')}T00:00:00.000Z`;

/** The filer, cleared to `level` and holding `held`, with intel:create alone. */
const filer = (level = 1, held: number[] = [], id: number | null = FILER) =>
    intelReaderOf({ id, permissions: ['intel:create'], clearanceLevel: { level }, limitingMarkers: held.map((m) => ({ id: m })) });
const mine = async (reader = filer(), before: ReturnType<typeof decodeKeyset> = null, limit = 25) =>
    readMyReportsPage(ORG, reader, { before: before as null, limit });

beforeEach(() => {
    h.notices = [];
    h.holds = () => true;
    seedWorld(h.db, { intel_subjects: [subject(S1, 'Target')], intel_reports: [record(R(1), S1)] });
});

describe('intel_my_reports: the reader\'s own filings and what came of each', () => {
    it('only their own reports and sightings, of our origins, newest first: another member\'s, another org\'s, a partner\'s, a decision or a bulletin never', async () => {
        h.db.tables.intel_reports = [
            record(R(1), S1, { created_at: at(1) }),
            record(R(2), S1, { created_at: at(3), record_kind: 'encounter' }),
            record(R(3), S1, { created_at: at(2), origin: 'v15', review_state: 'accepted' }),
            record(R(4), S1, { created_by_id: LOW }),
            record(R(5), S1, { created_by_id: null }),
            record(R(6), S1, { organization_id: OTHER }),
            record(R(7), S1, { origin: 'ext', created_by_id: FILER }),
            record(R(8), S1, { record_kind: 'decision' }),
            record(R(9), S1, { record_kind: 'bulletin' }),
            // Our own report a content match linked to a partner's feed is still theirs.
            record(R(10), S1, { created_at: at(4), source_feed_id: R(99) }),
        ];
        const page = await mine();
        expect(page.rows.map((r) => r.id)).toEqual([R(10), R(2), R(3), R(1)]);
        expect(page.rows[1].kind).toBe('encounter');
        expect(page.meta).toEqual({ cap: 25, returned: 4, saturated: false, oldestIncludedAt: at(1) });
        expect(page.next).toBeNull();
        // The same ask as another member, and as a reader with no member id.
        expect((await mine(filer(1, [], LOW))).rows.map((r) => r.id)).toEqual([R(4)]);
        expect((await mine(filer(1, [], OUTSIDER))).rows).toEqual([]);
        expect(await mine(filer(1, [], null))).toMatchObject({ rows: [], next: null });
        await expect(readMyReportsPage('', filer(), { before: null, limit: 25 })).rejects.toThrow(/organizationId/);
    });

    it('waiting, rejected with its reason, reopened, accepted: the outcome as it stands now, and nothing of who decided it', async () => {
        expect((await mine()).rows).toEqual([{ id: R(1), kind: 'report', filedAt: at(10), state: 'unverified', handle: 'Target', reason: null }]);
        await records.rejectReport(ORG, actor(LOW), { reportId: R(1), reason: 'We have that ship at Lorville all day.' });
        expect((await mine()).rows[0]).toMatchObject({ state: 'rejected', reason: 'We have that ship at Lorville all day.' });
        await records.reopenReport(ORG, actor(LOW), { reportId: R(1) });
        expect((await mine()).rows[0]).toMatchObject({ state: 'unverified', reason: null });
        await records.acceptReport(ORG, actor(LOW), { reportId: R(1) });
        const [row] = (await mine()).rows;
        expect(row).toMatchObject({ state: 'accepted', reason: null });
        expect(Object.keys(row).sort()).toEqual(['filedAt', 'handle', 'id', 'kind', 'reason', 'state']);
    });

    it('a decision that crosses the reader\'s own withdrawal: the list says the one that landed', async () => {
        h.db.beforeWrite.push({ table: 'intel_reports', verb: 'update', run: () => { Object.assign(h.db.rows('intel_reports')[0], { review_state: 'rejected', rejected_reason: 'Beat you to it.' }); } });
        await expect(records.withdrawReport(ORG, actor(FILER), R(1))).rejects.toMatchObject({ clientCode: 'REPORT_DECIDED' });
        expect((await mine()).rows[0]).toMatchObject({ state: 'rejected', reason: 'Beat you to it.' });
    });

    it('moved to another subject and renamed since: the handle stays as it was filed, and the new file is not named', async () => {
        h.db.tables.intel_reports = [record(R(71), S1)];
        await records.acceptReport(ORG, actor(LOW), { reportId: R(71), subjectKind: 'org' });
        const moved = h.db.rows('intel_reports')[0].subject_id as string;
        expect(moved).not.toBe(S1);
        for (const s of h.db.rows('intel_subjects')) s.handle = 'Real_Name';
        const page = await mine();
        expect(page.rows[0].handle).toBe('Target');
        expect(JSON.stringify(page)).not.toMatch(new RegExp(`Real_Name|${moved}|${S1}|subject`));
        // Neither is it asked of the database.
        const read = h.db.calls.filter((c) => c.table === 'intel_reports' && c.verb === 'select').at(-1);
        expect(read?.columns).not.toMatch(/summary|classification|marker|subject|accepted_by|rejected_by|suggested|tags|evidence|occurred/);
    });

    it.each([
        ['at the same level', {}],
        ['above their clearance', { suggestedLevel: 3 }],
        ['under a caveat they do not hold', { suggestedLevel: 0, markerIds: [7] }],
    ])('an officer wrote into it, %s: the words never reach the filer, and nothing says it changed', async (_w, to) => {
        const [before] = (await mine()).rows;
        await records.updateReport(ORG, actor(MANAGE), R(1), { what: 'Matches a source we run inside their crew.', ...to });
        const after = await mine();
        expect(after.rows).toEqual([before]);
        expect(JSON.stringify(after)).not.toContain('Matches a source');
        // The reason is written for the filer: it is theirs to read whatever the record became.
        await records.rejectReport(ORG, actor(MANAGE), { reportId: R(1), reason: 'Already on file.' });
        expect((await mine()).rows[0]).toEqual({ ...before, state: 'rejected', reason: 'Already on file.' });
    });

    it('keyset pages meet without a gap or a repeat, two filed in the same instant included; a page is held to the cap', async () => {
        h.db.tables.intel_reports = [1, 2, 3, 4, 5].map((n) => record(R(n), S1, { created_at: at(n < 4 ? 5 : 6) }));
        const seen: string[] = [];
        let before: ReturnType<typeof decodeKeyset> = null;
        for (let i = 0; i < 3; i++) {
            const page = await mine(filer(), before, 2);
            seen.push(...page.rows.map((r) => r.id));
            expect(page.next === null).toBe(i === 2);
            before = page.next === null ? null : decodeKeyset(page.next);
        }
        expect(seen).toEqual([R(5), R(4), R(3), R(2), R(1)]);
        expect((await mine(filer(), null, 5000)).meta.cap).toBe(100);
    });

    it('a read that failed throws, never an empty', async () => {
        h.db.failNext.push({ table: 'intel_reports', verb: 'select', error: { message: 'down' } });
        await expect(mine()).rejects.toThrow(/could not read your reports/);
    });
});

describe('where a decision\'s notice opens', () => {
    const told = () => h.notices.filter((n) => ['intel_accepted', 'intel_rejected', 'intel_reopened'].includes(n.type as string));
    const decideAll = async () => {
        await records.rejectReport(ORG, actor(LOW), { reportId: R(1), reason: 'Not enough.' });
        await records.reopenReport(ORG, actor(LOW), { reportId: R(1) });
        await records.acceptReport(ORG, actor(HIGH), { reportId: R(1) });
    };

    it('a filer who opens no file: the page that lists their reports, naming no subject', async () => {
        h.holds = () => false;
        await decideAll();
        expect(told().map((n) => [n.type, n.link])).toEqual([['intel_rejected', '?view=intel'], ['intel_reopened', '?view=intel'], ['intel_accepted', '?view=intel']]);
    });

    it('a filer with intel:view: the record on the subject\'s file, as before (asked of the filer, in the org)', async () => {
        const asked: unknown[] = [];
        h.holds = (...a) => { asked.push(a); return true; };
        await decideAll();
        expect(told().map((n) => n.link)).toEqual(Array(3).fill(`?view=intel&subject=${S1}&tab=record`));
        expect(asked).toEqual(Array(3).fill([ORG, FILER, 'intel:view']));
    });

    it('could not tell: they are still told, and the link names no subject', async () => {
        h.holds = () => { throw new Error('down'); };
        await decideAll();
        expect(told().map((n) => n.link)).toEqual(Array(3).fill('?view=intel'));
    });
});
