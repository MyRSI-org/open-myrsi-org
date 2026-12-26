// Every case writer refuses a viewer caseAccess refuses (a Client, a departed member, the subject, a party, a recused
// reader, a caseworker short of the level), with nothing written, told, audited or broadcast; and a read that fails
// refuses, never grants. Mutation-proved: with authorizeCase's level check removed, the withheld and row rows below
// turn red.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, resetWorld, refusal, writesSoFar, rows } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');
const { readCaseAccess } = await import('../lib/db/caseAccess');

const EVERY = ['hr:admin', 'hr:case:break_glass', 'hr:case:override_recusal'];
type Actor = { userId: number; permissions: string[] };

const WRITERS: Record<string, (a: Actor, caseId: string) => Promise<unknown>> = {
    claimCase: (a, id) => C.claimCase(ORG, id, a),
    reassignCase: (a, id) => C.reassignCase(ORG, id, a, U.worker),
    addCaseEntry: (a, id) => C.addCaseEntry(ORG, id, a, { kind: 'note', message: 'A note', internal: true }),
    editCaseEntry: (a, id) => C.editCaseEntry(ORG, id, 'log-1', a, { message: 'Changed' }),
    raiseCaseSensitivity: (a, id) => C.raiseCaseSensitivity(ORG, id, a, { tier: 'sealed', reason: 'Because' }),
    addToCaseAccess: (a, id) => C.addToCaseAccess(ORG, id, a, { userId: U.worker, canWrite: true }),
    referToCommand: (a, id) => C.referToCommand(ORG, id, a),
    askCaseResponse: (a, id) => C.askCaseResponse(ORG, id, a),
    chaseCaseResponse: (a, id) => C.chaseCaseResponse(ORG, id, a),
    extendCaseDue: (a, id) => C.extendCaseDue(ORG, id, a, 3),
    proceedWithoutResponse: (a, id) => C.proceedWithoutResponse(ORG, id, a),
    closeCase: (a, id) => C.closeCase(ORG, id, a, 'Opened in error'),
    breakGlass: (a, id) => C.breakGlass(ORG, id, a, 'A reason of well over twenty characters'),
    overrideRecusal: (a, id) => C.overrideRecusal(ORG, id, a, 'Eight of us; I am the only reviewer'),
    respondToCase: (a, id) => C.respondToCase(ORG, id, a, 'My side of it'),
};

/** Each refused viewer, holding everything, with the writers caseAccess refuses them on (and the case). */
const REFUSED: Array<{ who: string; userId: number; caseId: string; skip?: string[] }> = [
    { who: 'a Client', userId: U.client, caseId: CASE.routine },
    { who: 'a departed member', userId: U.departed, caseId: CASE.routine },
    { who: 'the subject', userId: U.subject, caseId: CASE.routine, skip: ['respondToCase'] },
    { who: 'the complainant (a party)', userId: U.complainant, caseId: CASE.routine },
    // The override is how a recused non-party acts at all: recusalOverride.test.ts holds it.
    { who: 'a recused unit lead', userId: U.lead, caseId: CASE.routine, skip: ['overrideRecusal'] },
];

beforeEach(() => { resetWorld(); });

const expectNothingDone = (before: number) => {
    expect(writesSoFar()).toBe(before);
    expect(W.notices).toEqual([]);
    expect(W.resolves).toEqual([]);
    expect(W.audits).toEqual([]);
    expect(W.broadcasts).toEqual([]);
};

describe('every writer refuses a viewer caseAccess refuses', () => {
    for (const v of REFUSED) {
        for (const [name, run] of Object.entries(WRITERS)) {
            if (v.skip?.includes(name)) continue;
            it(`${name} refuses ${v.who}`, async () => {
                const before = writesSoFar();
                const caseId = name === 'claimCase' ? CASE.restricted : name === 'breakGlass' ? CASE.sealed : v.caseId;
                const r = await refusal(run({ userId: v.userId, permissions: EVERY }, caseId));
                expect([403, 404]).toContain(r.httpStatus);
                expectNothingDone(before);
            });
        }
    }

    const FULL_WRITERS = Object.keys(WRITERS).filter((n) => !['claimCase', 'reassignCase', 'breakGlass', 'overrideRecusal', 'respondToCase'].includes(n));
    for (const [tier, caseId, level] of [['sealed', CASE.sealed, 'withheld'], ['restricted', CASE.restricted, 'row']] as const) {
        for (const name of FULL_WRITERS) {
            it(`${name} refuses a caseworker who reads a ${tier} case as ${level}`, async () => {
                const before = writesSoFar();
                const r = await refusal(WRITERS[name]({ userId: U.worker, permissions: ['hr:admin'] }, caseId));
                // Withheld and named by its raw id: the ONE 404 a missing case gives (only a handle reaches the withheld view).
                expect(r).toMatchObject(level === 'withheld'
                    ? { httpStatus: 404, clientCode: 'CASE_NOT_FOUND', message: C.CASE_WORDS.notFound }
                    : { httpStatus: 403, clientCode: 'CASE_ACCESS' });
                expectNothingDone(before);
            });
        }
    }

    it('a break-glass reader may read, and every writing writer refuses them (after a REAL break glass)', async () => {
        const reader = { userId: U.glass, permissions: ['hr:recruiter', 'hr:case:break_glass'] };
        await C.breakGlass(ORG, CASE.sealed, reader, 'A reason of well over twenty characters', 'handle');
        W.audits.length = 0; W.notices.length = 0; W.broadcasts.length = 0;
        expect((await readCaseAccess(ORG, CASE.sealed, reader))?.access).toMatchObject({ level: 'full', canWrite: false });
        for (const name of FULL_WRITERS) {
            const before = writesSoFar();
            const r = await refusal(WRITERS[name](reader, CASE.sealed));
            expect(r.httpStatus, name).toBe(403);
            expectNothingDone(before);
        }
    });

    it('break glass opens a case to read, never to claim: a glass reader cannot claim an unowned Sealed case', async () => {
        rows('hr_applications', { id: CASE.sealed })[0].assigned_recruiter_id = null;
        const reader = { userId: U.glass, permissions: ['hr:recruiter', 'hr:case:break_glass'] };
        await C.breakGlass(ORG, CASE.sealed, reader, 'A reason of well over twenty characters', 'handle');
        W.audits.length = 0; W.notices.length = 0; W.broadcasts.length = 0;
        const before = writesSoFar();
        const r = await refusal(C.claimCase(ORG, CASE.sealed, reader));
        expect(r).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.glassReadOnly });
        expectNothingDone(before);
        expect(rows('hr_applications', { id: CASE.sealed })[0].assigned_recruiter_id).toBeNull();
    });

    it('the gate is not vacuous: the owner writes on the same case', async () => {
        await C.addCaseEntry(ORG, CASE.routine, { userId: U.owner, permissions: ['hr:recruiter'] }, { kind: 'note', message: 'A note', internal: true });
        expect(W.db.tables.hr_application_logs.some((r) => r.message === 'A note' && r.user_id === U.owner)).toBe(true);
    });

    it('a case in another org is the same 404 as a missing one', async () => {
        const a = { userId: U.owner, permissions: ['hr:admin'] };
        const foreign = await refusal(C.addCaseEntry(ORG, CASE.foreign, a, { kind: 'note', message: 'x', internal: true }));
        const missing = await refusal(C.addCaseEntry(ORG, '00000000-0000-4000-8000-000000000777', a, { kind: 'note', message: 'x', internal: true }));
        expect(foreign).toMatchObject({ httpStatus: 404, message: missing.message });
    });
});

describe('a read that fails refuses, never grants', () => {
    for (const table of ['hr_case_access', 'hr_case_glass', 'hr_case_overrides', 'units', 'users', 'hr_application_logs']) {
        it(`a failed ${table} read throws and nothing is written`, async () => {
            W.db.fail = (call) => (call.table === table && call.verb === 'select' ? { code: 'XX000', message: 'boom' } : null);
            const before = writesSoFar();
            await expect(C.addCaseEntry(ORG, CASE.routine, { userId: U.owner, permissions: ['hr:recruiter'] }, { kind: 'note', message: 'x', internal: true }))
                .rejects.toThrow();
            expect(writesSoFar()).toBe(before);
        });
    }
});

// Every interview read and write reaches its interview through its case and caseAccess (lib/db/hrInterviews.ts). The
// interview names hung off a case id with no caseAccess until now; each refused viewer here is SEATED on the interview's
// panel and holds everything, so only caseAccess stands between them and the sheet.
describe('every interview path refuses a viewer caseAccess refuses', async () => {
    const IVW = await import('./fixtures/interviewWorld');
    const I = await import('../lib/db/hrInterviews');
    const IV_PATHS: Record<string, (a: Actor, interviewId: string) => Promise<unknown>> = {
        saveInterviewAnswer: (a, id) => I.saveInterviewAnswer(ORG, a, { interviewId: id, questionId: IVW.Q.one, text: 'x', score: 3 }),
        completeInterview: (a, id) => I.completeInterview(ORG, a, { interviewId: id, recommended: true, sentence: 'Fine.', baseUpdatedAt: IVW.STAMP }),
        readInterviewSheet: (a, id) => I.readInterviewSheet(ORG, a, id),
        'casework (schedule, change, cancel, reopen)': (a, id) => I.authorizeInterview('t', ORG, id, a, 'casework', true),
        'the v15 sheet save': (a, id) => I.authorizeInterview('t', ORG, id, a, 'seat_or_casework', true),
    };
    beforeEach(() => { IVW.seedInterviews(); });

    for (const v of REFUSED) {
        for (const [name, run] of Object.entries(IV_PATHS)) {
            it(`${name} refuses ${v.who}, seated on the panel`, async () => {
                IVW.seat(IVW.IV.routine, v.userId);
                const before = writesSoFar();
                const r = await refusal(run({ userId: v.userId, permissions: [...EVERY, 'hr:recruiter'] }, IVW.IV.routine));
                expect([403, 404]).toContain(r.httpStatus);
                expect(JSON.stringify(r)).not.toContain('Why us?');
                expectNothingDone(before);
            });
        }
    }

    for (const [tier, id] of [['sealed', 'sealed'], ['restricted', 'restricted']] as const) {
        it(`a caseworker who is not seated cannot act on, nor read, a ${tier} case's interview`, async () => {
            const worker = { userId: U.owner + 1000, permissions: ['hr:admin'] };
            W.db.tables.users.push({ id: worker.userId, organization_id: ORG, name: 'W', display_name: null, role_id: 2, unit_id: null, departed_at: null, deleted_at: null });
            const before = writesSoFar();
            for (const how of ['casework', 'seat_or_casework'] as const) {
                const r = await refusal(I.authorizeInterview('t', ORG, IVW.IV[id], worker, how, false));
                // A Sealed case they read withheld is the ONE 404 by its interview's id; a Restricted one's row is a 403.
                expect(r.httpStatus).toBe(tier === 'sealed' ? 404 : 403);
            }
            expectNothingDone(before);
        });
    }

    it('the gate is not vacuous: a seated panellist and the case owner both pass', async () => {
        await expect(I.readInterviewSheet(ORG, { userId: IVW.P.seat1, permissions: [] }, IVW.IV.app)).resolves.toMatchObject({ seat: 'panel' });
        await expect(I.authorizeInterview('t', ORG, IVW.IV.routine, { userId: U.owner, permissions: ['hr:recruiter'] }, 'casework', true))
            .resolves.toMatchObject({ seat: null });
    });
});
