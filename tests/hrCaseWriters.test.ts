// The case writers' own rules. Claim (compare-and-set on no owner), reassign (hr:manager; the new owner does casework
// and is free of the case), open (conduct; the opener owns it unless recused; the org's default tier or higher; the
// allegation the first statement; a withheld complainant), entries (internal chosen at writing; every named id in the
// org), the access list, ask and respond (the resolve pair), chase, extend, proceed, refer and close.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SecurityDenial } from '../lib/errors';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, resetWorld, refusal, writesSoFar, rows, lines } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');

const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const worker = { userId: U.worker, permissions: ['hr:recruiter'] };
const manager = { userId: U.owner, permissions: ['hr:manager'] };
const theCase = (id: string) => rows('hr_applications', { id })[0];

beforeEach(() => { resetWorld(); });

describe('claim', () => {
    it("A Restricted case read as its row is not claimed (in words, nothing written); read in full it is", async () => {
        const r0 = await refusal(C.claimCase(ORG, CASE.restricted, worker));
        expect(r0).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.restricted });
        expect(theCase(CASE.restricted).assigned_recruiter_id).toBeNull();
        expect(lines(CASE.restricted)).toEqual([]);
        expect(W.broadcasts).toEqual([]);
        // On the case's access list the worker reads it in full: now the claim is theirs.
        W.db.tables.hr_case_access.push({ id: 900, organization_id: ORG, case_id: CASE.restricted, user_id: U.worker, can_write: false, removed_at: null });
        await C.claimCase(ORG, CASE.restricted, worker);
        expect(theCase(CASE.restricted)).toMatchObject({ assigned_recruiter_id: U.worker });
        expect(typeof theCase(CASE.restricted).claimed_at).toBe('string');
        expect(lines(CASE.restricted).map((l) => l.action_type)).toEqual(['claim']);
        // A second taker who also reads it in full is told it is owned.
        W.db.tables.hr_case_access.push({ id: 901, organization_id: ORG, case_id: CASE.restricted, user_id: U.owner, can_write: true, removed_at: null });
        const r = await refusal(C.claimCase(ORG, CASE.restricted, { userId: U.owner, permissions: ['hr:recruiter'] }));
        expect(r).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.claimed });
    });
    it('an owned case is refused in words, and a racer who claimed first wins', async () => {
        expect(await refusal(C.claimCase(ORG, CASE.routine, worker))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.claimed });
        W.db.after = (call) => { if (call.table === 'hr_applications' && call.verb === 'select') theCase(CASE.external).assigned_recruiter_id = U.owner; };
        expect(await refusal(C.claimCase(ORG, CASE.external, worker))).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.claimed });
        expect(theCase(CASE.external).assigned_recruiter_id).toBe(U.owner);
    });
});

describe('reassign', () => {
    it('Given to oneself it is a take, at full; given to another caseworker it stays at the row', async () => {
        const r = await refusal(C.reassignCase(ORG, CASE.restricted, manager, U.owner));
        expect(r).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.restricted });
        expect(theCase(CASE.restricted).assigned_recruiter_id).toBeNull();
        expect(lines(CASE.restricted)).toEqual([]);
        expect(W.notices).toEqual([]);
        await C.reassignCase(ORG, CASE.restricted, manager, U.worker);
        expect(theCase(CASE.restricted).assigned_recruiter_id).toBe(U.worker);
    });
    it('hr:manager gives the case to a free caseworker: the owner, the line, the notice naming who', async () => {
        await C.reassignCase(ORG, CASE.routine, manager, U.worker);
        expect(theCase(CASE.routine).assigned_recruiter_id).toBe(U.worker);
        expect(lines(CASE.routine).at(-1)).toMatchObject({ action_type: 'reassign', message: 'Given to Member 11 by Member 10.' });
        expect(W.notices[0]).toMatchObject({ to: { users: [U.worker] }, body: 'By Member 10' });
    });
    it('refuses a non-caseworker, a recused member, the same owner, another org, and a caseworker without hr:manager', async () => {
        expect(await refusal(C.reassignCase(ORG, CASE.routine, manager, U.other))).toMatchObject({ message: C.CASE_WORDS.notCaseworker });
        expect(await refusal(C.reassignCase(ORG, CASE.routine, manager, U.lead))).toMatchObject({ message: C.CASE_WORDS.targetRecused });
        expect(await refusal(C.reassignCase(ORG, CASE.routine, manager, U.owner))).toMatchObject({ message: C.CASE_WORDS.sameOwner });
        await expect(C.reassignCase(ORG, CASE.routine, manager, U.foreign)).rejects.toBeInstanceOf(SecurityDenial);
        expect(await refusal(C.reassignCase(ORG, CASE.routine, owner, U.worker))).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.noPermission });
        expect(theCase(CASE.routine).assigned_recruiter_id).toBe(U.owner);
    });
});

describe('open a case', () => {
    const open = (a: { userId: number; permissions: string[] }, over: Record<string, unknown> = {}) =>
        C.openCase(ORG, a, { kind: 'conduct', subjectUserId: U.subject, complainantUserId: U.complainant, complainantWithheld: true, statement: ' What happened ', ...over });
    const made = () => W.db.tables.hr_applications.at(-1)!;

    it('opens on the ladder, owned by a free opener, at the default tier, the allegation its first statement', async () => {
        await open(owner);
        expect(made()).toMatchObject({
            kind: 'conduct', ladder_stage: 'reported', origin: 'staff', subject_user_id: U.subject, complainant_user_id: U.complainant,
            complainant_withheld: true, sensitivity: 'routine', assigned_recruiter_id: U.owner, status: null, applicant_discord_id: '',
        });
        const [first] = lines(String(made().id));
        expect(first).toMatchObject({ entry_kind: 'statement', internal: false, message: 'What happened', statement_by_user_id: U.complainant, user_id: U.owner });
    });
    it('a recused opener (the chain, or its complainant) is refused, 403 in words, and nothing is filed', async () => {
        const count = W.db.tables.hr_applications.length;
        const before = writesSoFar();
        for (const opener of [{ userId: U.lead, permissions: ['hr:recruiter'] }, { userId: U.complainant, permissions: ['hr:recruiter'] }]) {
            const r = await refusal(open(opener));
            expect(r).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.openerRecused, clientCode: 'CASE_RECUSED' });
            expect(r.raw).toMatchObject({ auditEvent: 'authz.hr_case.denied', outcome: 'denied' });
        }
        expect(writesSoFar()).toBe(before);
        expect(W.db.tables.hr_applications).toHaveLength(count);
        expect(W.broadcasts).toEqual([]);
        // A free opener still opens and owns it.
        await open(owner);
        expect(made().assigned_recruiter_id).toBe(U.owner);
    });
    it("the org's default tier holds, and a lower tier is refused", async () => {
        W.db.tables.hr_settings.push({ organization_id: ORG, default_tier_conduct: 'sealed', case_sla_days: 3 });
        await open(owner);
        expect(made().sensitivity).toBe('sealed');
        const before = writesSoFar();
        expect(await refusal(open(owner, { tier: 'restricted' }))).toMatchObject({ httpStatus: 400, message: C.CASE_WORDS.tierBelowDefault });
        expect(writesSoFar()).toBe(before);
    });
    it('refuses another kind, yourself, a departed subject, the subject as complainant, and another org', async () => {
        expect(await refusal(open(owner, { kind: 'vetting' }))).toMatchObject({ httpStatus: 400, message: C.CASE_WORDS.onlyConduct });
        expect(await refusal(open({ userId: U.subject, permissions: ['hr:recruiter'] }, { complainantUserId: null }))).toMatchObject({ message: C.CASE_WORDS.selfCase });
        expect(await refusal(open(owner, { subjectUserId: U.departed }))).toMatchObject({ message: C.CASE_WORDS.subjectLeft });
        expect(await refusal(open(owner, { complainantUserId: U.subject }))).toMatchObject({ message: C.CASE_WORDS.complainantIsSubject });
        await expect(open(owner, { subjectUserId: U.foreign })).rejects.toBeInstanceOf(SecurityDenial);
    });
    it('a case whose allegation cannot be written is removed again', async () => {
        const count = W.db.tables.hr_applications.length;
        W.db.fail = (call) => (call.table === 'hr_application_logs' && call.verb === 'insert' ? { code: 'XX000', message: 'boom' } : null);
        await expect(open(owner)).rejects.toThrow();
        expect(W.db.tables.hr_applications).toHaveLength(count);
    });
});

describe('entries', () => {
    it('internal is chosen at writing; a link is a typed id; named members are in the org, ten at most', async () => {
        expect(await refusal(C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'note', message: 'x', internal: 'yes' }))).toMatchObject({ message: C.CASE_WORDS.internalChoice });
        expect(await refusal(C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'link', message: 'x', internal: true, link: { source: 'Ops!', id: '1' } }))).toMatchObject({ httpStatus: 400 });
        expect(await refusal(C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'note', message: 'x', internal: true, namedUserIds: Array.from({ length: 11 }, (_, i) => i + 1) }))).toMatchObject({ httpStatus: 400 });
        await expect(C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'statement', message: 'x', internal: false, statementByUserId: U.foreign })).rejects.toBeInstanceOf(SecurityDenial);
        expect(await refusal(C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'response', message: 'x', internal: false }))).toMatchObject({ httpStatus: 400 });
        // A link names a record of this org on the allowlist (tests/caseFileServerRules.test.ts).
        const op = '00000000-0000-4000-8000-0000000000aa';
        W.db.tables.operations = [{ id: op, organization_id: ORG }];
        await C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'link', message: 'The debrief', internal: true, link: { source: 'operation', id: op }, namedUserIds: [U.other] });
        expect(lines(CASE.routine).at(-1)).toMatchObject({ entry_kind: 'link', link_source: 'operation', link_id: op, named_user_ids: [U.other], internal: true });
    });
});

describe('the access list', () => {
    it('adds a member with the write the adder chose; refuses a party, a Client and a second add', async () => {
        await C.addToCaseAccess(ORG, CASE.routine, owner, { userId: U.other, canWrite: false });
        expect(rows('hr_case_access', { case_id: CASE.routine, user_id: U.other })[0]).toMatchObject({ can_write: false, added_by: U.owner });
        expect(await refusal(C.addToCaseAccess(ORG, CASE.routine, owner, { userId: U.other, canWrite: true }))).toMatchObject({ message: C.CASE_WORDS.onList });
        expect(await refusal(C.addToCaseAccess(ORG, CASE.routine, owner, { userId: U.complainant, canWrite: true }))).toMatchObject({ message: C.CASE_WORDS.targetParty });
        expect(await refusal(C.addToCaseAccess(ORG, CASE.routine, owner, { userId: U.subject, canWrite: true }))).toMatchObject({ message: C.CASE_WORDS.targetParty });
        expect(await refusal(C.addToCaseAccess(ORG, CASE.routine, owner, { userId: U.client, canWrite: true }))).toMatchObject({ message: C.CASE_WORDS.targetNotMember });
    });
});

describe('close: a break-glass holder decides a referred case only', () => {
    it('on the list with write, a holder without casework cannot close a case never referred: 403, nothing written', async () => {
        await C.addToCaseAccess(ORG, CASE.routine, owner, { userId: U.glass, canWrite: true });
        const holder = { userId: U.glass, permissions: ['hr:case:break_glass'] };
        const r = await refusal(C.closeCase(ORG, CASE.routine, holder, 'Closing it myself'));
        expect(r).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.noPermission });
        expect(theCase(CASE.routine)).toMatchObject({ outcome: null });
        await C.referToCommand(ORG, CASE.routine, owner);
        await C.closeCase(ORG, CASE.routine, holder, 'Decided by command');
        expect(theCase(CASE.routine)).toMatchObject({ outcome: 'closed', decided_by: U.glass });
    });
});

describe('ask, respond, chase, extend, proceed', () => {
    it('ask sets the due date and owes the subject a response; the response is the resolve pair', async () => {
        const { dueAt } = await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        expect(theCase(CASE.routine).stage_due_at).toBe(dueAt);
        expect(Math.round((Date.parse(dueAt) - Date.now()) / 86_400_000)).toBe(5);
        expect(await C.readResponseState(ORG, CASE.routine)).toBe('asked');
        expect(await refusal(C.askCaseResponse(ORG, CASE.routine, owner))).toMatchObject({ message: C.CASE_WORDS.alreadyAsked });
        await C.respondToCase(ORG, CASE.routine, { userId: U.subject, permissions: [] }, 'My side');
        expect(lines(CASE.routine).at(-1)).toMatchObject({ entry_kind: 'response', internal: false, user_id: U.subject });
        expect(W.resolves).toEqual([{ organizationId: ORG, source: 'hr_case_response', sourceId: CASE.routine, resolvedBy: { by: 'user', userId: U.subject }, scope: 'group', signal: 'none' }]);
        expect(await refusal(C.respondToCase(ORG, CASE.routine, { userId: U.subject, permissions: [] }, 'Again'))).toMatchObject({ message: C.CASE_WORDS.nothingAsked });
    });
    it('proceed without is a decision somebody makes: its line and the owed row closed; chase and proceed need an ask', async () => {
        expect(await refusal(C.proceedWithoutResponse(ORG, CASE.routine, owner))).toMatchObject({ message: C.CASE_WORDS.nothingAsked });
        expect(await refusal(C.chaseCaseResponse(ORG, CASE.routine, owner))).toMatchObject({ message: C.CASE_WORDS.nothingAsked });
        await C.askCaseResponse(ORG, CASE.routine, owner);
        await C.chaseCaseResponse(ORG, CASE.routine, owner);
        await C.proceedWithoutResponse(ORG, CASE.routine, owner);
        expect(lines(CASE.routine).slice(-3).map((l) => l.action_type)).toEqual(['response_asked', 'chase', 'proceed_without']);
        expect(lines(CASE.routine).at(-1)?.message).toBe('Proceeding without the response: decided by Member 10.');
        expect(W.resolves.map((r) => r.source)).toEqual(['hr_case_response']);
        expect(await C.readResponseState(ORG, CASE.routine)).toBe('proceeded');
    });
    it('extend moves the due date on from the later of now and the current due date', async () => {
        const due = Date.parse(String(theCase(CASE.routine).stage_due_at));
        const { dueAt } = await C.extendCaseDue(ORG, CASE.routine, owner, 3);
        expect(Date.parse(dueAt) - due).toBe(3 * 86_400_000);
        expect(await refusal(C.extendCaseDue(ORG, CASE.routine, owner, 0))).toMatchObject({ message: C.CASE_WORDS.days });
    });
});

describe('refer and close', () => {
    it('refer sets the outcome and owes the free holders; a holder decides by closing, which closes the owed rows', async () => {
        await C.referToCommand(ORG, CASE.sealed, owner);
        expect(theCase(CASE.sealed)).toMatchObject({ outcome: 'referred_command', decided_by: U.owner });
        expect(await refusal(C.referToCommand(ORG, CASE.sealed, owner))).toMatchObject({ message: C.CASE_WORDS.referred });
        await C.closeCase(ORG, CASE.sealed, { userId: U.glass, permissions: ['hr:case:break_glass'] }, 'Handled by command');
        expect(theCase(CASE.sealed)).toMatchObject({ outcome: 'closed', outcome_reason: 'Handled by command', decided_by: U.glass });
        expect(W.resolves.map((r) => r.source).sort()).toEqual(['hr_case_referral', 'hr_case_response']);
    });
    it('a referral nobody free holds is refused, nothing written', async () => {
        for (const id of [U.glass, U.complainant, U.subject]) W.db.tables.users.find((u) => u.id === id)!.departed_at = '2026-01-01T00:00:00Z';
        const before = writesSoFar();
        expect(await refusal(C.referToCommand(ORG, CASE.routine, owner))).toMatchObject({ message: C.CASE_WORDS.noCommand });
        expect(writesSoFar()).toBe(before);
    });
    it('close needs a reason and refuses a decided case', async () => {
        expect(await refusal(C.closeCase(ORG, CASE.routine, owner, ' '))).toMatchObject({ message: C.CASE_WORDS.reasonRequired });
        expect(await refusal(C.closeCase(ORG, CASE.closed, owner, 'Again'))).toMatchObject({ message: C.CASE_WORDS.decided });
    });
});
