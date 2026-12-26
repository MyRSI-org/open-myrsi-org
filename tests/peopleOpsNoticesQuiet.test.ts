// Every case notice goes through notify(), bell only (push false), generic (no reason, no allegation, no subject's
// name), linking the case. A personal notice signals nobody; the referral, a permission audience, signals its whole
// audience. The subject is never told of break glass; a parties' or recused holder is never told of a referral; a
// member who is away is not chased.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, SECRET, resetWorld, refusal } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');

const manager = { userId: U.owner, permissions: ['hr:manager'] };
const REASON = 'Private reason the bell must never carry';

beforeEach(() => { resetWorld(); });

async function everyNotice() {
    await C.reassignCase(ORG, CASE.routine, manager, U.worker);
    const worker = { userId: U.worker, permissions: ['hr:recruiter'] };
    await C.addToCaseAccess(ORG, CASE.routine, worker, { userId: U.other, canWrite: false, reason: REASON });
    await C.askCaseResponse(ORG, CASE.routine, worker);
    await C.chaseCaseResponse(ORG, CASE.routine, worker);
    await C.referToCommand(ORG, CASE.routine, worker, REASON);
    await C.breakGlass(ORG, CASE.sealed, { userId: U.glass, permissions: ['hr:case:break_glass'] }, `${REASON} at length`);
    return W.notices;
}

describe('quiet notices', () => {
    it('all bell only, generic, linking the case', async () => {
        const notices = await everyNotice();
        expect(notices.map((n) => n.type)).toEqual(['hr_case_given', 'hr_case_added', 'hr_case_response', 'hr_case_chase', 'hr_case_referral', 'hr_case_break_glass']);
        for (const n of notices) {
            expect(n.push, String(n.type)).toBe(false);
            expect(String(n.link)).toMatch(/^\?view=people-ops&case=[0-9a-f-]{36}$/);
            const words = `${n.title} ${n.body ?? ''}`;
            expect(words).not.toContain(REASON);
            expect(words).not.toContain(SECRET);
            expect(words).not.toContain('Member 20');
        }
    });

    it('a personal notice signals nobody; the referral signals its whole permission audience', async () => {
        for (const n of await everyNotice()) {
            if (n.type === 'hr_case_referral') {
                expect(n).toMatchObject({ kind: 'action', source: 'hr_case_referral', signal: 'audience', signalAudience: { permission: 'hr:case:break_glass' } });
            } else {
                expect(n.signal, String(n.type)).toBe('none');
            }
        }
    });

    it('owed work carries its source: the ask and the referral, each with its case id', async () => {
        const owed = (await everyNotice()).filter((n) => n.kind === 'action');
        expect(owed.map((n) => [n.source, n.sourceId])).toEqual([['hr_case_response', CASE.routine], ['hr_case_referral', CASE.routine]]);
    });

    it('the referral reaches only holders free of the case: never the subject or the complainant', async () => {
        await C.referToCommand(ORG, CASE.routine, { userId: U.owner, permissions: ['hr:recruiter'] });
        expect((W.notices[0].to as { users: number[] }).users).toEqual([U.glass]);
    });

    it("each resolve signals what its opening signalled: the ask's nobody, the referral's whole permission audience", async () => {
        const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
        await C.askCaseResponse(ORG, CASE.routine, owner);
        await C.respondToCase(ORG, CASE.routine, { userId: U.subject, permissions: [] }, 'My side');
        await C.askCaseResponse(ORG, CASE.routine, owner);
        await C.proceedWithoutResponse(ORG, CASE.routine, owner);
        await C.referToCommand(ORG, CASE.routine, owner);
        await C.closeCase(ORG, CASE.routine, { userId: U.glass, permissions: ['hr:case:break_glass'] }, 'Decided by command');
        await C.closeByJudgment(ORG, CASE.court, 'judgment-1', 'proven');
        expect(W.resolves.length).toBe(6);
        for (const r of W.resolves) {
            if (r.source === 'hr_case_response') expect(r, 'response').toMatchObject({ signal: 'none' });
            else expect(r, String(r.source)).toMatchObject({ source: 'hr_case_referral', signal: 'audience', signalAudience: { permission: 'hr:case:break_glass' } });
            expect(r.signal, String(r.source)).not.toBe('resolved');
        }
        expect(W.resolves.map((r) => r.source)).toEqual([
            'hr_case_response', 'hr_case_response', 'hr_case_referral', 'hr_case_response', 'hr_case_referral', 'hr_case_response',
        ]);
    });

    it('a subject who is away is not chased: refused in words, nobody told', async () => {
        const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
        await C.askCaseResponse(ORG, CASE.routine, owner);
        W.away.add(U.subject);
        const r = await refusal(C.chaseCaseResponse(ORG, CASE.routine, owner));
        expect(r).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.subjectAway });
        expect(W.notices.map((n) => n.type)).toEqual(['hr_case_response']);
    });
});
