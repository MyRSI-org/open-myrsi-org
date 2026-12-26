// The core ban reads. `ban_appeals`: each appeal through caseAccess on its case, the member who placed the ban reading
// it withheld in place, an appeal with no case withheld too (fail closed), every row counted. `ban_appeal?id=`: the
// appeal and its case record, ONE null otherwise. `member_platform_ban?id=`: the platform marker (banned, when, why),
// never the Discord id; ONE null for a member not here.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, SECRET, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readBanAppealsPage, readBanAppeal } = await import('../lib/db/peopleOpsReads/banAppeals');
const { readMemberPlatformBan } = await import('../lib/db/peopleOpsReads/platformBan');

const { openCaseHandle } = await import('../lib/caseHandle');
const { CASE_HANDLE_RE } = await import('../lib/peopleOpsReads');

beforeEach(() => { resetWorld(); });

const q = { state: null, limit: 25, before: null };
/** A withheld row's handle: never its id. */
const HANDLE = expect.stringMatching(/^h1_[A-Za-z0-9_-]+$/);
/** What a withheld appeal's handle opens to, for its own viewer. */
const appealOf = (userId: number, e: { withheld: boolean; handle?: string }) => openCaseHandle({ organizationId: ORG, userId }, 'appeal', e.handle);

describe('ban_appeals', () => {
    it('another ban reader reads the appeal; the one with no case is withheld; both counted', async () => {
        const p = await readBanAppealsPage(ORG, actor(U.other, ['admin:user:ban']), q);
        expect(p.rows.map((r) => [r.withheld ? appealOf(U.other, r) : r.id, r.withheld])).toEqual([['71', true], [70, false]]);
        expect(p.rows[1]).toMatchObject({ banId: 7, caseId: CASE.appeal, status: 'pending', subject: { userId: U.subject } });
        expect(p.meta).toMatchObject({ returned: 2, saturated: false });
        expect(JSON.stringify(p)).not.toContain(SECRET);
    });

    it('the member who placed the ban reads it withheld in place: its age and a handle, never its id', async () => {
        const p = await readBanAppealsPage(ORG, actor(U.banReader, ['admin:user:ban']), q);
        expect(p.rows).toEqual([
            { handle: HANDLE, withheld: true, createdAt: expect.any(String) },
            { handle: HANDLE, withheld: true, createdAt: expect.any(String) },
        ]);
        expect(p.rows.map((r) => appealOf(U.banReader, r))).toEqual(['71', '70']);
        expect(p.meta?.returned).toBe(2);
    });

    it('pages newest first by created order and id; a page ending on a withheld appeal says next sealed, never its id', async () => {
        const other = actor(U.other, ['admin:user:ban']);
        const one = await readBanAppealsPage(ORG, other, { ...q, limit: 1 });
        expect(one.rows.map((r) => r.withheld)).toEqual([true]);
        // Sealed: the handle's own alphabet only, so the raw `at|id` (its `|`) cannot be in it. (A substring test for the id's
        // digits failed by chance: base64url text holds "71" now and then.)
        expect(one.next).toMatch(CASE_HANDLE_RE);
        expect(one.next).not.toContain('|');
        const opened = openCaseHandle({ organizationId: ORG, userId: U.other }, 'appeals-cursor', one.next);
        expect(opened).toMatch(/\|71$/);
        // The sealed cursor opens for its own viewer only.
        expect(openCaseHandle({ organizationId: ORG, userId: U.banReader }, 'appeals-cursor', one.next)).toBeNull();
        const { parseCreatedCursor } = await import('../lib/peopleOpsReads');
        const two = await readBanAppealsPage(ORG, other, { ...q, limit: 1, before: parseCreatedCursor(opened, 'int') as never });
        expect(two.rows.map((r) => (r.withheld ? null : r.id))).toEqual([70]);
        expect(two.next).toBeNull();
    });
});

describe('ban_appeal?id=', () => {
    it('the appeal and its case in the people_case shape; null for a missing or another org\'s appeal', async () => {
        const r = await readBanAppeal(ORG, actor(U.other, ['admin:user:ban']), 70);
        expect(r?.appeal).toMatchObject({ id: 70, banId: 7, status: 'pending' });
        expect(r?.record.view).toBe('full');
        expect(await readBanAppeal(ORG, actor(U.other, ['admin:user:ban']), 71)).toBeNull();
        expect(await readBanAppeal(ORG, actor(U.other, ['admin:user:ban']), 999)).toBeNull();
        W.db.tables.organization_ban_appeals[0].organization_id = 'org-2';
        expect(await readBanAppeal(ORG, actor(U.other, ['admin:user:ban']), 70)).toBeNull();
    });

    it('the placer reads the record withheld, and the appeal as the list draws it: its age and a handle, never its ban, decision or id', async () => {
        expect(await readBanAppeal(ORG, actor(U.banReader, ['admin:user:ban']), 70)).toBeNull();
        const r = await readBanAppeal(ORG, actor(U.banReader, ['admin:user:ban']), 70, 'handle');
        expect(r?.record).toEqual({ view: 'withheld', caseRow: { handle: HANDLE, withheld: true, sensitivity: 'restricted', createdAt: expect.any(String) } });
        expect(r?.appeal).toEqual({ handle: HANDLE, withheld: true, createdAt: expect.any(String) });
        expect(appealOf(U.banReader, r?.appeal as { withheld: boolean; handle: string })).toBe('70');
        expect(openCaseHandle({ organizationId: ORG, userId: U.banReader }, 'case', (r?.record as { caseRow: { handle: string } }).caseRow.handle)).toBe(CASE.appeal);
        expect(JSON.stringify(r)).not.toContain(CASE.appeal);
    });

    it('a lead recused by the chain of command reads the by-id appeal as the list does', async () => {
        const leadBan = actor(U.lead, ['admin:user:ban']);
        const list = await readBanAppealsPage(ORG, leadBan, q);
        expect(await readBanAppeal(ORG, leadBan, 70)).toBeNull();
        const one = await readBanAppeal(ORG, leadBan, 70, 'handle');
        const listed = list.rows.find((x) => x.withheld && appealOf(U.lead, x) === '70');
        expect(listed).toEqual({ handle: HANDLE, withheld: true, createdAt: expect.any(String) });
        expect(one?.appeal).toEqual({ ...listed, handle: HANDLE });
        expect(appealOf(U.lead, one?.appeal as { withheld: boolean; handle: string })).toBe('70');
        expect(JSON.stringify(one)).not.toMatch(/banId|status|reviewedAt|pending/);
    });

    it('with the state facet on, a withheld appeal is left out uncounted, so the facet never answers its status', async () => {
        const placer = actor(U.banReader, ['admin:user:ban']);
        const pending = await readBanAppealsPage(ORG, placer, { ...q, state: 'pending' });
        expect(pending).toEqual({ rows: [], meta: null, next: null });
        W.db.tables.organization_ban_appeals[0].status = 'rejected';
        expect(await readBanAppealsPage(ORG, placer, { ...q, state: 'rejected' })).toEqual({ rows: [], meta: null, next: null });
        // A reader who may see it still finds it under its status; unfaceted, the placer keeps it in place, counted.
        expect((await readBanAppealsPage(ORG, actor(U.other, ['admin:user:ban']), { ...q, state: 'rejected' })).rows.map((r) => (r.withheld ? null : r.id))).toEqual([70]);
        expect((await readBanAppealsPage(ORG, placer, q)).meta?.returned).toBe(2);
    });

    // Its status stays 'pending', and nobody can decide it, so it is not listed under Pending. Unfaceted it is still
    // listed, its outcome read off its case.
    it('an appeal whose case is closed is not listed under Pending; with its case open it is', async () => {
        const reader = actor(U.other, ['admin:user:ban']);
        const ids = async (state: 'pending' | null) => (await readBanAppealsPage(ORG, reader, { ...q, state })).rows.map((r) => (r.withheld ? null : r.id));
        expect(await ids('pending')).toEqual([70]);
        const appealCase = W.db.tables.hr_applications.find((c) => c.id === CASE.appeal) as Record<string, unknown>;
        appealCase.outcome = 'closed';
        expect(await ids('pending')).toEqual([]);
        expect(await ids(null)).toEqual([null, 70]);
    });
});

describe('member_platform_ban?id=', () => {
    it('banned, when and why; never the Discord id', async () => {
        W.db.tables.platform_banned_discord_ids.push({ id: 1, discord_id: '1000000020', reason: 'Fraud ring', created_at: '2026-09-01T00:00:00Z' });
        const m = await readMemberPlatformBan(ORG, U.subject);
        expect(m).toEqual({ banned: true, bannedAt: '2026-09-01T00:00:00Z', reason: 'Fraud ring' });
        expect(JSON.stringify(m)).not.toContain('1000000020');
        expect(await readMemberPlatformBan(ORG, U.worker)).toEqual({ banned: false, bannedAt: null, reason: null });
    });
    it('ONE null for a member not here; a failed read throws, never "not banned"', async () => {
        expect(await readMemberPlatformBan(ORG, U.foreign)).toBeNull();
        expect(await readMemberPlatformBan(ORG, 12345)).toBeNull();
        W.db.fail = (c) => (c.table === 'platform_banned_discord_ids' ? { code: 'XX000', message: 'down' } : null);
        await expect(readMemberPlatformBan(ORG, U.subject)).rejects.toThrow();
    });
});
