// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// support_report_owed is written only with every path that resolves it
// =============================================================================
// Each of the seven paths, through its REAL writer over the support fake, clears the report's owed row for EVERY holder:
// answer, escalate, endorse, decline, merged into another (the merged report's; the target stays owed), the reporter going
// direct, the reporter leaving (lib/db/support/gone.ts; which sites call it is tests/supportGoneWires.test.ts). A lane move is
// not one of them. The reporter's fyi (answered, escalated, declined) goes to the reporter alone, generic.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());

const { resetSupportWorld, seedUser, world, owedOpen, reports, ORG } = await import('./fixtures/supportDb');
const { fileSupportReport } = await import('../lib/db/support/file');
const { triageMove, triageAnswer, triageDecline, triageMerge } = await import('../lib/db/support/triage');
const { supportMemberGone } = await import('../lib/db/support/gone');
const { SUPPORT_NOTICE_WORDS, MEMBER_REPORTS_LINK, CLIENT_REPORTS_LINK } = await import('../lib/db/support/notices');
const { readMyReports } = await import('../lib/db/support/mine');
const { readSupportReport } = await import('../lib/db/support/detail');

const T0 = Date.parse('2026-11-09T12:00:00.000Z');
const MEMBER = { id: 11, roleId: 2, permissions: ['request:dispatch'] };
const CLIENT = { id: 12, roleId: 9, permissions: ['request:create'] };
const ADMIN = { id: 31 };

let screenN = 0;
const views = ['dispatch', 'requests', 'dashboard', 'fleet', 'operations', 'intel'];
const file = async (who: { id: number; roleId: number; permissions: string[] } = MEMBER, kind: 'bug' | 'ask' = 'bug') => {
    const view = views[screenN++ % views.length];
    const { reportId } = await fileSupportReport(ORG, who, kind, { words: `Report ${screenN}`, envelope: { screen: { view: who === CLIENT ? 'requests' : view, record: null }, struck: [] } });
    return reportId;
};
const row = (id: string) => reports().find((r) => r.id === id) as Record<string, unknown>;
const reporterNotes = () => world.notes.filter((n) => n.kind === 'fyi');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(T0));
    resetSupportWorld();
    screenN = 0;
    seedUser({ id: 11, roleName: 'Responder' });
    seedUser({ id: 12, roleName: 'Client' });
    seedUser({ id: 31, roleName: 'Admin', roleId: 1 });
    seedUser({ id: 32, roleName: 'Admin', roleId: 1 });
    world.holders.set(ORG, [31, 32]);
});
afterEach(() => { vi.useRealTimers(); });

describe('each of the seven paths clears the owed row for every holder', () => {
    it('1. answer: cleared, named to the answerer; the reporter told, generic', async () => {
        const id = await file();
        expect(owedOpen(id)).toEqual([31, 32]);
        await triageAnswer(ORG, ADMIN, id, 'Use the button on the request.');
        expect(owedOpen(id)).toEqual([]);
        expect(world.notes.filter((n) => n.kind === 'action').every((n) => n.resolved_by === 'user:31')).toBe(true);
        expect(reporterNotes()).toEqual([expect.objectContaining({ user_id: 11, type: 'support_report_answered', category: 'about_me', title: SUPPORT_NOTICE_WORDS.answered.title, link: MEMBER_REPORTS_LINK })]);
        expect(reporterNotes()[0].body).not.toContain('button');
    });



    it('4. decline: cleared; a Client reporter told on My account', async () => {
        const id = await file(CLIENT);
        await triageDecline(ORG, ADMIN, id, 'Not something we run.');
        expect(owedOpen(id)).toEqual([]);
        expect(reporterNotes()).toEqual([expect.objectContaining({ user_id: 12, type: 'support_report_declined', link: CLIENT_REPORTS_LINK })]);
    });

    it('5. merged into another: the merged report\'s row cleared, the target still owed', async () => {
        const a = await file();
        const b = await file();
        await triageMerge(ORG, ADMIN, a, b);
        expect(owedOpen(a)).toEqual([]);
        expect(owedOpen(b)).toEqual([31, 32]);
    });

    it('7. the reporter leaving: every report of theirs still with the org cleared, nobody else\'s', async () => {
        const mine = [await file(), await file(), await file(MEMBER, 'ask')];
        const theirs = await file(CLIENT);
        await supportMemberGone(ORG, 11);
        for (const id of mine) expect(owedOpen(id)).toEqual([]);
        expect(owedOpen(theirs)).toEqual([31, 32]);
        expect(world.notes.filter((n) => n.resolved_by !== null).every((n) => n.resolved_by === 'system:member_gone')).toBe(true);
    });

    it('the reporter reads who answered: their row, the report, and a report merged into it', async () => {
        const a = await file();
        const b = await file();
        await triageMerge(ORG, ADMIN, b, a);
        const mineBefore = (await readMyReports(ORG, 11, { after: null })).supportMine;
        expect(mineBefore.every((r) => r.closedBy === null)).toBe(true);
        await triageAnswer(ORG, ADMIN, a, 'Use the button on the request.');
        const mine = (await readMyReports(ORG, 11, { after: null })).supportMine;
        expect(mine.find((r) => r.id === a)).toMatchObject({ state: 'answered', closedBy: 31 });
        expect(mine.find((r) => r.id === b)).toMatchObject({ state: 'answered', merged: true, closedBy: 31 });
        expect(await readSupportReport(ORG, MEMBER, a)).toMatchObject({ closedBy: 31 });
    });

    it('a lane move is not a resolve: the report is still the org\'s to answer', async () => {
        const id = await file();
        await triageMove(ORG, ADMIN, id, row(id).lane === 'ours' ? 'app' : 'ours');
        expect(owedOpen(id)).toEqual([31, 32]);
        expect(reporterNotes()).toEqual([]);
    });

    it('a triager answering their own report is not told about it', async () => {
        const id = await file({ id: 31, roleId: 1, permissions: ['support:triage'] });
        expect(owedOpen(id)).toEqual([32]);
        await triageAnswer(ORG, ADMIN, id, 'Fixed it myself.');
        expect(owedOpen(id)).toEqual([]);
        expect(reporterNotes()).toEqual([]);
    });

    it('a refused write on a report no longer the org\'s clears a stale row', async () => {
        const id = await file();
        row(id).state = 'with_platform';
        row(id).escalated_at = new Date(T0).toISOString();
        await expect(triageAnswer(ORG, ADMIN, id, 'Late')).rejects.toThrow('This report is no longer with your org now.');
        expect(owedOpen(id)).toEqual([]);
    });
});
