// Justice contract item 4: the court states. sendToCourt parks a conduct case at with_court and keeps its stage;
// returnFromCourt puts that stage back (the court case withdrawn, or the member left); closeByJudgment closes a case the
// court has with "Decided by judgment", and on a case already closed (a Dispute's) writes its line and changes nothing.
// Each move writes exactly one log line. While the court has it, HR's moving writers refuse in words.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, resetWorld, refusal, rows, lines } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');

const theCase = (id: string) => rows('hr_applications', { id })[0];
const newLines = (id: string, before: number) => lines(id).slice(before);

beforeEach(() => { resetWorld(); });

describe('sendToCourt', () => {
    it('parks the case at with_court, keeps the stage it came from, and writes one line linking the court case', async () => {
        const before = lines(CASE.routine).length;
        await C.sendToCourt(ORG, CASE.routine, 'gc-2026-04', U.owner);
        expect(theCase(CASE.routine)).toMatchObject({ ladder_stage: 'with_court', court_from_stage: 'reported', outcome: null });
        const added = newLines(CASE.routine, before);
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ entry_kind: 'stage', link_source: 'government_case', link_id: 'gc-2026-04', user_id: U.owner });
    });

    it('refuses a case the court already has, a decided case and a case that is not conduct', async () => {
        expect(await refusal(C.sendToCourt(ORG, CASE.court, 'gc-1', U.owner))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.withCourt });
        expect(await refusal(C.sendToCourt(ORG, CASE.closed, 'gc-1', U.owner))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.decided });
        expect(await refusal(C.sendToCourt(ORG, CASE.external, 'gc-1', U.owner))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.notConduct });
        expect(await refusal(C.sendToCourt(ORG, CASE.foreign, 'gc-1', U.owner))).toMatchObject({ httpStatus: 404 });
    });
});

describe('returnFromCourt', () => {
    for (const [reason, words] of [['withdrawn', 'Back from the court: its case was withdrawn.'], ['member_left', 'Back from the court: the member left.']] as const) {
        it(`${reason}: the stage it came from is restored, with one line`, async () => {
            const before = lines(CASE.court).length;
            await C.returnFromCourt(ORG, CASE.court, reason);
            expect(theCase(CASE.court)).toMatchObject({ ladder_stage: 'statement_taken', court_from_stage: null, outcome: null });
            const added = newLines(CASE.court, before);
            expect(added).toHaveLength(1);
            expect(added[0]).toMatchObject({ entry_kind: 'stage', message: words });
        });
    }

    it('round trip: sent from finding, it comes back to finding', async () => {
        theCase(CASE.routine).ladder_stage = 'finding';
        await C.sendToCourt(ORG, CASE.routine, 'gc-3', U.owner);
        await C.returnFromCourt(ORG, CASE.routine, 'withdrawn');
        expect(theCase(CASE.routine).ladder_stage).toBe('finding');
    });

    it('refuses a case the court does not have', async () => {
        expect(await refusal(C.returnFromCourt(ORG, CASE.routine, 'withdrawn'))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.notWithCourt });
    });
});

describe('closeByJudgment', () => {
    it('closes a case the court has with referred_court, one line linking the judgment, its owed rows closed', async () => {
        const before = lines(CASE.court).length;
        await C.closeByJudgment(ORG, CASE.court, 'j-17', 'proven_no_sanction');
        expect(theCase(CASE.court)).toMatchObject({ outcome: 'referred_court' });
        const added = newLines(CASE.court, before);
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({ entry_kind: 'decision', link_source: 'judgment', link_id: 'j-17', message: 'Decided by judgment: proven, no sanction.' });
        expect(W.resolves.map((r) => r.source).sort()).toEqual(['hr_case_referral', 'hr_case_response']);
    });

    it("on a case already closed (a Dispute's) it writes the judgment's line and changes no outcome", async () => {
        const before = lines(CASE.closed).length;
        await C.closeByJudgment(ORG, CASE.closed, 'j-18', 'not_proven');
        expect(theCase(CASE.closed).outcome).toBe('closed');
        expect(newLines(CASE.closed, before)).toHaveLength(1);
    });

    it('refuses an open case the court does not have', async () => {
        expect(await refusal(C.closeByJudgment(ORG, CASE.routine, 'j-1', 'lapsed'))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.notWithCourt });
        expect(theCase(CASE.routine).outcome).toBeNull();
    });
});

describe('while the court has it', () => {
    it("HR's moving writers refuse in words; an entry is still written", async () => {
        const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
        for (const run of [
            () => C.askCaseResponse(ORG, CASE.court, owner), () => C.extendCaseDue(ORG, CASE.court, owner, 2),
            () => C.referToCommand(ORG, CASE.court, owner), () => C.closeCase(ORG, CASE.court, owner, 'Done'),
        ]) {
            expect(await refusal(run())).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.withCourt });
        }
        await C.addCaseEntry(ORG, CASE.court, owner, { kind: 'note', message: 'Court date set', internal: true });
        expect(lines(CASE.court).some((l) => l.message === 'Court date set')).toBe(true);
    });
});
