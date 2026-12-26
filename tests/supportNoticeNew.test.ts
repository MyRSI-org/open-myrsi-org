// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// A new report is owed to the org's triage holders (lib/db/support/notices.ts oweReport, from the filing path)
// =============================================================================
// The REAL filing path over the support fake (tests/fixtures/supportDb.ts); notify() and usersHoldingPermission are stood in for
// by the fixture's world (a row per live recipient; the holders of support:triage less the Client role id, unless the read is
// made to drift). The owed row: action, work, one subject per report, to the holders only, never a Client by role id, never the
// reporter, a generic body and the console link. A witness writes none.

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/supportDb')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/supportDb')).commonOverrides(),
}));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/supportDb')).noticeMocks());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/supportDb')).holderMocks());

const { resetSupportWorld, seedUser, world, owedOpen, ORG } = await import('./fixtures/supportDb');
const { fileSupportReport } = await import('../lib/db/support/file');
const { oweReport, SUPPORT_NOTICE_WORDS, SUPPORT_TRIAGE_LINK, SUPPORT_REPORT_OWED } = await import('../lib/db/support/notices');

const T0 = Date.parse('2026-11-09T12:00:00.000Z');
const MEMBER = { id: 11, roleId: 2, permissions: ['request:dispatch'] };
const ADMIN_A = { id: 31, roleId: 1, permissions: ['support:triage'] };

const sheet = { screen: { view: 'dispatch', record: 'SR-4471' }, console: ['GET /api/query 500'], struck: [] };
const fileBug = (who: { id: number; roleId: number; permissions: string[] }, words = 'Refuse is greyed out') =>
    fileSupportReport(ORG, who, 'bug', { words, envelope: sheet });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(T0));
    resetSupportWorld();
    seedUser({ id: 11, roleName: 'Mercer Responder' });
    seedUser({ id: 13, roleName: 'Responder' });
    seedUser({ id: 31, roleName: 'Admin', roleId: 1 });
    seedUser({ id: 32, roleName: 'Admin', roleId: 1 });
    seedUser({ id: 12, roleName: 'Client' });
    world.holders.set(ORG, [31, 32, 12]);
});
afterEach(() => { vi.useRealTimers(); });

describe('the owed row (support_report_owed)', () => {
    it('reaches the support:triage holders and nobody else, one action row each on the report', async () => {
        const { reportId } = await fileBug(MEMBER);
        expect(owedOpen(reportId)).toEqual([31, 32]);
        for (const n of world.notes) {
            expect(n).toMatchObject({ kind: 'action', category: 'work', type: SUPPORT_REPORT_OWED, source: SUPPORT_REPORT_OWED, source_id: reportId });
        }
        expect(world.notes.some((n) => n.user_id === 13 || n.user_id === 11)).toBe(false);
    });

    it('never the Client role, by its id: a Client the holders read lets through is still not owed it', async () => {
        world.holdersIgnoreClients = true;
        const { reportId } = await fileBug(MEMBER);
        expect(owedOpen(reportId)).toEqual([31, 32]);
        expect(world.notes.some((n) => n.user_id === 12)).toBe(false);
    });

    it('a Client role that cannot be placed owes nobody (fail closed)', async () => {
        world.clientRole.set(ORG, null);
        expect(await oweReport(ORG, '5a000000-0000-4000-8000-000000000001', 11)).toBe(0);
        expect(world.notes).toEqual([]);
    });

    it('a holder who files is not owed their own report', async () => {
        const { reportId } = await fileBug(ADMIN_A);
        expect(owedOpen(reportId)).toEqual([32]);
    });

    it('is generic: the words, the screen, the record and the reporter are never in it; the link is the console', async () => {
        await fileBug(MEMBER, 'Refuse is greyed out on SR-4471 for Mercer');
        expect(world.notes).toHaveLength(2);
        for (const n of world.notes) {
            expect({ title: n.title, body: n.body }).toEqual(SUPPORT_NOTICE_WORDS.owed);
            expect(n.link).toBe(SUPPORT_TRIAGE_LINK);
            const text = `${n.title} ${n.body}`.toLowerCase();
            for (const leak of ['greyed', 'sr-4471', 'dispatch', 'mercer', 'responder']) expect(text).not.toContain(leak);
        }
    });

    it('a witness (the same thing inside 60 s) writes none', async () => {
        const first = await fileBug(MEMBER);
        vi.setSystemTime(new Date(T0 + 20_000));
        const second = await fileBug(MEMBER);
        expect(second).toEqual({ reportId: first.reportId, witnessed: true });
        expect(world.notes).toHaveLength(2);
        expect(owedOpen(first.reportId)).toEqual([31, 32]);
    });

    it('a second, different report owes its own row', async () => {
        const a = await fileBug(MEMBER);
        const b = await fileSupportReport(ORG, MEMBER, 'ask', { words: 'A minimum stock level', envelope: { screen: { view: 'dashboard', record: null }, struck: [] } });
        expect(owedOpen(a.reportId)).toEqual([31, 32]);
        expect(owedOpen(b.reportId)).toEqual([31, 32]);
    });
});
