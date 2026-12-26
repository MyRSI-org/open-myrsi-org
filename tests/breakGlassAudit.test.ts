// Break glass. A holder opens a case to read with 20 or more characters: ONE securityAudit record (ids only), a glass
// row, a read-only place on the list for good, its line on the case, and the case's list and owner told, never the
// subject, the complainant or the actor. Refused on your own case as subject, below 20 characters, without the
// permission, when already open to you, and while recused.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, resetWorld, refusal, writesSoFar, rows, lines } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');
const { readCaseAccess } = await import('../lib/db/caseAccess');

const holder = { userId: U.glass, permissions: ['hr:case:break_glass'] };
const REASON = 'Command asked for the file: a safety concern';
const onList = (userId: number) => W.db.tables.hr_case_access.push({
    id: `a${userId}`, organization_id: ORG, case_id: CASE.sealed, user_id: userId, can_write: true, removed_at: null,
});

beforeEach(() => {
    resetWorld();
    // The sealed case's list: a caseworker, and (wrongly) the subject and the complainant, who must still not be told.
    onList(U.worker); onList(U.subject); onList(U.complainant);
});

describe('break glass', () => {
    it('writes one audit, the glass row, a read-only list place and its line; tells the list and owner, never the subject', async () => {
        await C.breakGlass(ORG, CASE.sealed, holder, REASON);
        expect(W.audits).toHaveLength(1);
        expect(W.audits[0]).toEqual({ event: 'hr.case.break_glass', outcome: 'overridden', organizationId: ORG, actorUserId: U.glass, caseId: CASE.sealed });
        expect(rows('hr_case_glass', { case_id: CASE.sealed, actor_id: U.glass })).toHaveLength(1);
        expect(rows('hr_case_access', { case_id: CASE.sealed, user_id: U.glass })[0]).toMatchObject({ can_write: false });
        const line = lines(CASE.sealed).find((l) => l.entry_kind === 'break_glass');
        expect(line).toMatchObject({ internal: true, user_id: U.glass });
        expect(String(line?.message)).toContain(REASON);
        expect(W.notices).toHaveLength(1);
        const told = (W.notices[0].to as { users: number[] }).users.sort();
        expect(told).toEqual([U.owner, U.worker].sort());
        expect(told).not.toContain(U.subject);
        expect(told).not.toContain(U.complainant);
        expect(W.notices[0]).toMatchObject({ push: false, signal: 'none', kind: 'fyi' });
        expect(String(W.notices[0].body)).not.toContain(REASON);
        expect((await readCaseAccess(ORG, CASE.sealed, holder))?.access).toEqual({ level: 'full', canWrite: false, why: 'access_list' });
    });

    it('a failure after the glass row still leaves its ONE audit (the grant is never unaudited)', async () => {
        W.db.fail = (call: { table: string; verb: string }) => (call.table === 'hr_application_logs' && call.verb === 'insert' ? { code: 'XX000', message: 'boom' } : null);
        await expect(C.breakGlass(ORG, CASE.sealed, holder, REASON)).rejects.toThrow();
        W.db.fail = () => null;
        expect(rows('hr_case_glass', { case_id: CASE.sealed, actor_id: U.glass })).toHaveLength(1);
        expect(W.audits).toEqual([{ event: 'hr.case.break_glass', outcome: 'overridden', organizationId: ORG, actorUserId: U.glass, caseId: CASE.sealed }]);
    });

    const refusedCases: Array<[string, () => Promise<unknown>, number, string]> = [
        ['below 20 characters', () => C.breakGlass(ORG, CASE.sealed, holder, 'Too short a reason'), 400, C.CASE_WORDS.glassReason],
        ['20 characters of spaces', () => C.breakGlass(ORG, CASE.sealed, holder, ' '.repeat(25)), 400, C.CASE_WORDS.glassReason],
        ['without the permission', () => C.breakGlass(ORG, CASE.sealed, { userId: U.worker, permissions: ['hr:admin'] }, REASON), 403, C.CASE_WORDS.noPermission],
        ['on your own case as subject', () => C.breakGlass(ORG, CASE.sealed, { userId: U.subject, permissions: ['hr:case:break_glass'] }, REASON), 403, C.CASE_WORDS.glassOwnCase],
        ['a case you can already read', () => C.breakGlass(ORG, CASE.sealed, { userId: U.owner, permissions: ['hr:recruiter', 'hr:case:break_glass'] }, REASON), 409, C.CASE_WORDS.glassAlready],
        ['while recused (the chain)', () => C.breakGlass(ORG, CASE.sealed, { userId: U.lead, permissions: ['hr:case:break_glass'] }, REASON), 403, C.CASE_WORDS.recused],
        // On the list, the complainant reads it withheld (a party), so names it by its handle; by its raw id: the ONE 404.
        ['as the complainant', () => C.breakGlass(ORG, CASE.sealed, { userId: U.complainant, permissions: ['hr:case:break_glass'] }, REASON, 'handle'), 403, C.CASE_WORDS.party],
        ['as the complainant, by the raw id', () => C.breakGlass(ORG, CASE.sealed, { userId: U.complainant, permissions: ['hr:case:break_glass'] }, REASON), 404, C.CASE_WORDS.notFound],
    ];
    for (const [why, run, status, words] of refusedCases) {
        it(`is refused ${why}: no row, no audit, nobody told`, async () => {
            const before = writesSoFar();
            const r = await refusal(run());
            expect(r).toMatchObject({ httpStatus: status, message: words });
            expect(writesSoFar()).toBe(before);
            expect(W.audits).toEqual([]);
            expect(W.notices).toEqual([]);
        });
    }
});
