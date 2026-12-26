// The recusal override and recusal's reads. A recused holder who is not a party overrides with a reason: ONE audit, the
// override row, its line, and the case opens to them at the level their reader path gives. A party never overrides;
// neither does someone not recused, nor twice. Recusal reads strictly, and a case with no member subject (an external
// applicant) is answered without a chain.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, UNIT, CASE, resetWorld, refusal, writesSoFar, rows, lines } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { recusalOf, caseRecusalOf } = await import('../lib/db/recusal');

const lead = { userId: U.lead, permissions: ['hr:recruiter', 'hr:case:override_recusal'] };
const REASON = 'We are eight members; I am the only reviewer';

beforeEach(() => { resetWorld(); });

describe('the override', () => {
    it('lifts a chain recusal: one audit, the row, its line, and the case opens to them', async () => {
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access.why).toBe('recused');
        // A recused reader reads it withheld, so names it by its handle; the override lets them read it, so the answer names it.
        expect(await C.overrideRecusal(ORG, CASE.routine, lead, REASON, 'handle')).toEqual({ caseId: CASE.routine });
        expect(W.audits).toEqual([{ event: 'hr.case.recusal_overridden', outcome: 'overridden', organizationId: ORG, actorUserId: U.lead, caseId: CASE.routine }]);
        expect(rows('hr_case_overrides', { case_id: CASE.routine, user_id: U.lead })).toHaveLength(1);
        expect(String(lines(CASE.routine).find((l) => l.action_type === C.CASE_LINE.override)?.message)).toContain(REASON);
        expect((await readCaseAccess(ORG, CASE.routine, lead))?.access).toEqual({ level: 'full', canWrite: true, why: 'override' });
    });

    it('a failure after the override row still leaves its ONE audit (the lifted recusal is never unaudited)', async () => {
        W.db.fail = (call: { table: string; verb: string }) => (call.table === 'hr_application_logs' && call.verb === 'insert' ? { code: 'XX000', message: 'boom' } : null);
        await expect(C.overrideRecusal(ORG, CASE.routine, lead, REASON, 'handle')).rejects.toThrow();
        W.db.fail = () => null;
        expect(rows('hr_case_overrides', { case_id: CASE.routine, user_id: U.lead })).toHaveLength(1);
        expect(W.audits).toEqual([{ event: 'hr.case.recusal_overridden', outcome: 'overridden', organizationId: ORG, actorUserId: U.lead, caseId: CASE.routine }]);
    });

    it('a party never overrides: refused in words, nothing written or audited', async () => {
        const before = writesSoFar();
        const r = await refusal(C.overrideRecusal(ORG, CASE.routine, { userId: U.complainant, permissions: ['hr:recruiter', 'hr:case:override_recusal'] }, REASON, 'handle'));
        expect(r).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.partyOverride });
        expect(writesSoFar()).toBe(before);
        expect(W.audits).toEqual([]);
    });

    it('someone not recused, a second override and a missing permission are refused', async () => {
        const free = await refusal(C.overrideRecusal(ORG, CASE.routine, { userId: U.worker, permissions: ['hr:recruiter', 'hr:case:override_recusal'] }, REASON));
        expect(free).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.notRecused });
        await C.overrideRecusal(ORG, CASE.routine, lead, REASON, 'handle');
        const twice = await refusal(C.overrideRecusal(ORG, CASE.routine, lead, REASON, 'handle'));
        expect(twice).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.alreadyOverrode });
        const bare = await refusal(C.overrideRecusal(ORG, CASE.routine, { userId: U.lead, permissions: ['hr:recruiter'] }, REASON));
        expect(bare).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.noPermission });
        expect(W.audits).toHaveLength(1);
    });

    it('a reason is required', async () => {
        const r = await refusal(C.overrideRecusal(ORG, CASE.routine, lead, '  '));
        expect(r).toMatchObject({ httpStatus: 400, message: C.CASE_WORDS.reasonRequired });
    });
});

describe('recusal reads', () => {
    it('recusalOf reads the chain both ways from the store', async () => {
        const out = await recusalOf(ORG, { subjectId: U.subject, statementAuthorIds: [], namedIds: [] }, [U.lead, U.worker]);
        expect(out.get(U.lead)).toEqual([{ code: 'commands_subject', unitId: UNIT.squad }]);
        expect(out.get(U.worker)).toEqual([]);
    });

    it('is strict: a failed units read throws, and so does a candidate outside the org', async () => {
        W.db.fail = (call) => (call.table === 'units' ? { code: 'XX000', message: 'boom' } : null);
        await expect(recusalOf(ORG, { subjectId: U.subject, statementAuthorIds: [], namedIds: [] }, [U.lead])).rejects.toThrow();
        W.db.fail = () => null;
        await expect(recusalOf(ORG, { subjectId: U.subject, statementAuthorIds: [], namedIds: [] }, [U.foreign])).rejects.toThrow(/not in the org/);
    });

    it('a case with no member subject (an external applicant) answers without a chain, and without reading one', async () => {
        const out = await caseRecusalOf(ORG, { subjectId: null, complainantId: U.complainant, statementAuthorIds: [U.other], namedIds: [] },
            [U.lead, U.complainant, U.other]);
        expect(out.get(U.lead)).toEqual([]);
        expect(out.get(U.complainant)).toEqual([{ code: 'complainant' }]);
        expect(out.get(U.other)).toEqual([{ code: 'statement_author' }]);
        expect(W.db.calls.filter((c) => c.table === 'units')).toHaveLength(0);
        expect((await readCaseAccess(ORG, CASE.external, { userId: U.worker, permissions: ['hr:recruiter'] }))?.access)
            .toEqual({ level: 'full', canWrite: true, why: 'caseworker' });
    });

    it("a ban appeal's placer is recused as the appealed decider", async () => {
        W.db.tables.organization_bans.push({ id: 5, organization_id: ORG, banned_by: U.worker, user_id: U.subject, reason: 'x' });
        W.db.tables.hr_applications.push({ ...rows('hr_applications', { id: CASE.restricted })[0], id: '00000000-0000-4000-8000-000000000050', kind: 'ban_appeal', ladder_stage: 'submitted', ban_id: 5, complainant_user_id: null });
        const a = await readCaseAccess(ORG, '00000000-0000-4000-8000-000000000050', { userId: U.worker, permissions: ['hr:recruiter', 'admin:user:ban'] });
        expect(a?.viewer.recusal).toEqual([{ code: 'appealed_decider' }]);
        expect(a?.access.why).toBe('recused');
    });
});
