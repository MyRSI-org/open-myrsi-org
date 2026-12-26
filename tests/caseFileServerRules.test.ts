// The composer's Link entry names a record on the allowlist that is this org's, read before the line is written; the
// subject's response is refused in words on a decided case or one the court has; and a case referred to command is open
// (isOpen) but not the court's to take, said as that, never as decided.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SecurityDenial } from '../lib/errors';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, OTHER_ORG, U, CASE, resetWorld, refusal, rows, lines } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');
const { CASE_LINK_SOURCES } = await import('../lib/peopleOps');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { caseRef } = await import('../lib/justice');

const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const subject = { userId: U.subject, permissions: [] as string[] };
const theCase = (id: string) => rows('hr_applications', { id })[0];
const OP = '11111111-1111-4111-8111-111111111111';
const FOREIGN_OP = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
    resetWorld();
    W.db.tables.operations = [
        { id: OP, organization_id: ORG },
        { id: FOREIGN_OP, organization_id: OTHER_ORG },
    ];
});

describe("the composer's Link entry", () => {
    const link = (source: string, id: string) =>
        C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'link', message: 'The debrief', internal: true, link: { source, id } });

    it('writes a link to a record of this org on the allowlist, by its id', async () => {
        expect(CASE_LINK_SOURCES).toContain('operation');
        await link('operation', OP.toUpperCase());
        expect(lines(CASE.routine).at(-1)).toMatchObject({ entry_kind: 'link', link_source: 'operation', link_id: OP });
    });

    it("refuses a source off the allowlist and an id that is not one, writing nothing", async () => {
        const before = lines(CASE.routine).length;
        for (const [source, id] of [['judgment', OP], ['government_case', OP], ['users', OP], ['operation', 'op-17']]) {
            expect(await refusal(link(source, id))).toMatchObject({ httpStatus: 400, message: C.CASE_WORDS.badInput });
        }
        expect(lines(CASE.routine)).toHaveLength(before);
    });

    it("refuses another org's record and a missing one as ONE 404 in words, a cross-org denial, writing nothing", async () => {
        const before = lines(CASE.routine).length;
        for (const id of [FOREIGN_OP, '33333333-3333-4333-8333-333333333333']) {
            const err = await link('operation', id).then(() => null, (e: unknown) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect(err).toMatchObject({ httpStatus: 404, message: C.CASE_WORDS.linkGone, auditEvent: 'authz.cross_org.denied' });
        }
        expect(lines(CASE.routine)).toHaveLength(before);
    });

    // Any in-org case uuid was linked, so the 404 against the success told a writer which ids are cases. A case is linked
    // only by a writer who reads it.
    it('links a case only its writer reads: one they cannot see is the same ONE 404 as a missing one, writing nothing', async () => {
        const HIDDEN = '44444444-4444-4444-8444-444444444444';
        W.db.tables.hr_applications.push({ ...theCase(CASE.sealed), id: HIDDEN, assigned_recruiter_id: U.worker });
        const before = lines(CASE.routine).length;
        for (const id of [HIDDEN, '55555555-5555-4555-8555-555555555555']) {
            expect(await link('hr_case', id).then(() => null, (e: unknown) => e)).toMatchObject({ httpStatus: 404, message: C.CASE_WORDS.linkGone });
        }
        expect(lines(CASE.routine)).toHaveLength(before);
        await link('hr_case', CASE.closed);
        expect(lines(CASE.routine).at(-1)).toMatchObject({ entry_kind: 'link', link_source: 'hr_case', link_id: CASE.closed });
    });
});

describe("the subject's response", () => {
    it('is refused in words on a decided case, nothing written', async () => {
        await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        theCase(CASE.routine).outcome = 'closed';
        const before = lines(CASE.routine).length;
        expect(await refusal(C.respondToCase(ORG, CASE.routine, subject, 'My side'))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.decided });
        expect(lines(CASE.routine)).toHaveLength(before);
        expect(W.resolves).toEqual([]);
    });

    it('is refused in words while the court has the case, nothing written', async () => {
        await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        theCase(CASE.routine).ladder_stage = 'with_court';
        const before = lines(CASE.routine).length;
        expect(await refusal(C.respondToCase(ORG, CASE.routine, subject, 'My side'))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.withCourt });
        expect(lines(CASE.routine)).toHaveLength(before);
    });
});

describe("the file's rail reads (people_case in full)", () => {
    it('names who the rules computed out and why (a party, the chain), never a free caseworker; an override stands beside it', async () => {
        W.db.tables.hr_case_overrides = [{ id: 'ov-1', organization_id: ORG, case_id: CASE.routine, user_id: U.lead }];
        const a = await readPeopleCase(ORG, owner, CASE.routine);
        expect(a?.view).toBe('full');
        if (a?.view !== 'full') return;
        const byId = new Map(a.recused.map((r) => [r.userId, r]));
        expect(byId.get(U.subject)?.reasons).toContain('subject');
        expect(byId.get(U.complainant)?.reasons).toContain('complainant');
        expect(byId.get(U.lead)).toMatchObject({ reasons: ['commands_subject'], overridden: true });
        expect(byId.has(U.worker)).toBe(false);
        expect(byId.has(U.owner)).toBe(false);
        expect(a.recusedComplete).toBe(true);
        expect(a.courtRef).toBeNull();
        expect(a.appealId).toBeNull();
    });

    it("says the court's reference while the court has the case", async () => {
        W.db.tables.government_cases = [{ id: 'gc-1', organization_id: ORG, hr_case_id: CASE.court, ref_year: 2026, ref_seq: 4 }];
        // Only while Government is on (off and unreadable; tests/caseCourtRefGovOff.test.ts).
        (await import('../lib/cache')).cache.set(`gov_enabled:${ORG}`, true, 60_000);
        const a = await readPeopleCase(ORG, owner, CASE.court);
        expect(a?.view === 'full' && a.courtRef).toBe(caseRef(2026, 4));
    });
});

describe('a case referred to command', () => {
    it('is not the court\'s: sendToCourt refuses it as with command, never as decided, and nothing moves', async () => {
        theCase(CASE.routine).outcome = 'referred_command';
        const before = lines(CASE.routine).length;
        expect(await refusal(C.sendToCourt(ORG, CASE.routine, 'gc-9', U.owner))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.withCommand });
        expect(theCase(CASE.routine)).toMatchObject({ ladder_stage: 'reported', court_from_stage: null, outcome: 'referred_command' });
        expect(lines(CASE.routine)).toHaveLength(before);
    });
});

describe("the subject's response while the case moves", () => {
    it("the subject's read says where their response stands, so the file offers the form only while it is asked", async () => {
        await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        expect(await readPeopleCase(ORG, subject, CASE.routine)).toMatchObject({ view: 'subject', responseState: 'asked' });
        await C.proceedWithoutResponse(ORG, CASE.routine, owner);
        expect(await readPeopleCase(ORG, subject, CASE.routine)).toMatchObject({ view: 'subject', responseState: 'proceeded' });
        expect(await refusal(C.respondToCase(ORG, CASE.routine, subject, 'My side'))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.nothingAsked });
    });

    it('the court taking an asked case closes the owed "Respond" row; handed back still asked, it is owed again', async () => {
        await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        W.resolves.length = 0;
        W.notices.length = 0;
        await C.sendToCourt(ORG, CASE.routine, 'gc-2026-04', U.owner);
        expect(W.resolves).toEqual([expect.objectContaining({ source: C.CASE_RESPONSE_SOURCE, sourceId: CASE.routine, resolvedBy: { by: 'system', reason: 'withdrawn' }, signal: 'none' })]);
        await C.returnFromCourt(ORG, CASE.routine, 'withdrawn');
        expect(W.notices).toEqual([expect.objectContaining({ kind: 'action', type: 'hr_case_response', source: C.CASE_RESPONSE_SOURCE, sourceId: CASE.routine, to: { users: [U.subject] } })]);
        await C.respondToCase(ORG, CASE.routine, subject, 'My side');
    });

    it('a case the court takes with nothing asked resolves nothing, and one handed back because the member left asks nobody', async () => {
        W.resolves.length = 0;
        await C.sendToCourt(ORG, CASE.routine, 'gc-2026-04', U.owner);
        expect(W.resolves).toEqual([]);
        await C.returnFromCourt(ORG, CASE.routine, 'withdrawn');
        expect(W.notices).toEqual([]);
        await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        await C.sendToCourt(ORG, CASE.routine, 'gc-2026-05', U.owner);
        W.notices.length = 0;
        await C.returnFromCourt(ORG, CASE.routine, 'member_left');
        expect(W.notices).toEqual([]);
    });
});
