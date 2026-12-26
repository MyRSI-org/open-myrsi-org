// No withheld bytes in any response. A refusal carries words only (no case content, no client data); a writer answers
// ids only; a withheld row is its place and age; the subject's projection blanks a withheld complainant in
// statement_by_user_id, named_user_ids and the author. Mutation-proved. A withheld viewer is never handed the case's
// uuid, nor a reference derived from it (the one a fine's ledger line names beside the subject): not in a response body
// (a handle stands in, sealed for them alone), not in a realtime payload, not in a notification row. Mutation-proved.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { ORG, U, CASE, SECRET, W, resetWorld, refusal, rows, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');
const { CASE_WITHHELD_SELECT, withheldCase, subjectCaseEntry, subjectCaseColumns } = await import('../lib/db/caseAccess');
const { caseTarget, caseTargetOf, handleSealerFor, openCaseHandle } = await import('../lib/caseHandle');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { caseRefOf } = await import('../lib/sanctions');

beforeEach(() => { resetWorld(); });

const WORDS = new Set<string>(Object.values(C.CASE_WORDS));

describe('a refusal is words, never the case', () => {
    const cases: Array<[string, () => Promise<unknown>]> = [
        ['a recused lead', () => C.addCaseEntry(ORG, CASE.routine, { userId: U.lead, permissions: ['hr:admin'] }, { kind: 'note', message: 'x', internal: true })],
        ['the complainant', () => C.closeCase(ORG, CASE.routine, { userId: U.complainant, permissions: ['hr:admin'] }, 'r')],
        ['a caseworker on a sealed case', () => C.askCaseResponse(ORG, CASE.sealed, { userId: U.worker, permissions: ['hr:recruiter'] })],
        ['a caseworker on a restricted case', () => C.extendCaseDue(ORG, CASE.restricted, { userId: U.worker, permissions: ['hr:recruiter'] }, 2)],
        ['the subject', () => C.addCaseEntry(ORG, CASE.routine, { userId: U.subject, permissions: ['hr:admin'] }, { kind: 'note', message: 'x', internal: true })],
        ['someone answering a case not theirs', () => C.respondToCase(ORG, CASE.routine, { userId: U.worker, permissions: [] }, 'x')],
    ];
    for (const [who, run] of cases) {
        it(`${who}: one of the words, no data, no content`, async () => {
            const r = await refusal(run());
            expect(WORDS.has(r.message)).toBe(true);
            const err = r.raw as { clientData?: unknown; fields?: unknown };
            expect(err.clientData).toEqual({});
            const shipped = JSON.stringify({ message: r.message, code: r.clientCode, data: err.clientData });
            expect(shipped).not.toContain(SECRET);
            expect(shipped).not.toContain('Member 20');
        });
    }
});

describe('a writer answers ids only', () => {
    it('every success carries no more than its ids, the new tier and the due date', async () => {
        const owner = { userId: U.owner, permissions: ['hr:manager'] };
        const answers = [
            await C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'note', message: 'x', internal: true }),
            await C.askCaseResponse(ORG, CASE.routine, owner),
            await C.extendCaseDue(ORG, CASE.routine, owner, 2),
            await C.raiseCaseSensitivity(ORG, CASE.routine, owner, { tier: 'restricted', reason: 'Because' }),
            await C.closeCase(ORG, CASE.routine, owner, 'Opened in error'),
        ];
        for (const a of answers) {
            for (const key of Object.keys(a as object)) expect(['caseId', 'entryId', 'tier', 'dueAt']).toContain(key);
            expect(JSON.stringify(a)).not.toContain(SECRET);
        }
    });
});

describe('a withheld row is its place and age', () => {
    it('selects id, tier and age; sends tier, age and a handle sealed for the viewer, never the id', () => {
        expect(CASE_WITHHELD_SELECT).toBe('id, sensitivity, created_at');
        const full = { id: CASE.sealed, sensitivity: 'sealed', created_at: '2026-10-01T00:00:00Z', kind: 'conduct', notes: SECRET, subject_user_id: 20 };
        const out = withheldCase(full, handleSealerFor({ organizationId: ORG, userId: U.worker }));
        expect(out).toEqual({ handle: expect.stringMatching(/^h1_/), withheld: true, sensitivity: 'sealed', createdAt: '2026-10-01T00:00:00Z' });
        expect(JSON.stringify(out)).not.toContain(SECRET);
        expect(JSON.stringify(out)).not.toContain(CASE.sealed);
        expect(openCaseHandle({ organizationId: ORG, userId: U.worker }, 'case', out.handle)).toBe(CASE.sealed);
    });
});

// Two cases with ids nothing else shares, so "no part of the id" means something (the world's ids share their first 8).
const SEALED = 'c0ffee12-3456-4789-8abc-def012345678';
const ROUTINE = 'beefcafe-9876-4543-8210-fedcba987654';
/** Every way the id could ride: as stored, upper case, without its hyphens, its first group, the reference a fine names. */
const traces = (id: string): string[] => [id, id.toUpperCase(), id.replace(/-/g, ''), id.slice(0, 8), caseRefOf(id), caseRefOf(id).slice(2)];
const expectNoTrace = (wire: unknown, ...ids: string[]) => {
    const text = JSON.stringify(wire);
    for (const id of ids) for (const t of traces(id)) expect(text, t).not.toContain(t);
};

describe('a withheld viewer is never handed the case id (HIGH 2)', () => {
    beforeEach(() => {
        const sealed = rows('hr_applications', { id: CASE.sealed })[0];
        const routine = rows('hr_applications', { id: CASE.routine })[0];
        W.db.tables.hr_applications.push({ ...sealed, id: SEALED }, { ...routine, id: ROUTINE });
    });
    const worker = { userId: U.worker, permissions: ['hr:recruiter'] };
    const lead = { userId: U.lead, permissions: ['hr:recruiter', 'hr:case:override_recusal'] };

    it('people_case read withheld (sealed and off its list; recused from a Routine one): a handle, no id, no reference', async () => {
        // The recused lead holding the override reads the kind, the stage and why as well (never who); a recused lead
        // without it reads the plain withheld row (tests/recusalWithheldProjection.test.ts).
        const plainLead = { userId: U.lead, permissions: ['hr:recruiter'] };
        const covered = { recusal: { kind: 'conduct', ladderStage: 'reported', referred: false, why: ['chain'] } };
        for (const [who, caseId] of [[worker, SEALED], [plainLead, ROUTINE], [lead, ROUTINE]] as const) {
            // Named by the handle the register gave them (by its raw id it is the ONE null: below).
            const answer = await readPeopleCase(ORG, who, caseId, null, undefined, 'handle');
            expect(answer).toEqual({
                view: 'withheld',
                caseRow: {
                    handle: expect.stringMatching(/^h1_/), withheld: true, sensitivity: expect.any(String), createdAt: expect.any(String),
                    ...(who === lead ? covered : {}),
                },
            });
            expectNoTrace(answer, caseId);
            const handle = (answer as { caseRow: { handle: string } }).caseRow.handle;
            expect(openCaseHandle({ organizationId: ORG, userId: who.userId }, 'case', handle)).toBe(caseId);
            // Read again: a new handle, sharing nothing with the first.
            const again = (await readPeopleCase(ORG, who, caseId, null, undefined, 'handle') as { caseRow: { handle: string } }).caseRow.handle;
            expect(again).not.toBe(handle);
        }
    });

    it('break glass and the case file through the handle: opened for its viewer, then caseAccess as for the id', async () => {
        const holder = { userId: U.worker, permissions: ['hr:recruiter', 'hr:case:break_glass'] };
        const withheld = await readPeopleCase(ORG, holder, SEALED, null, undefined, 'handle') as { view: string; caseRow: { handle: string } };
        expect(withheld.view).toBe('withheld');
        // Another member's handle is the ONE 404, and nothing is written.
        const before = writesSoFar();
        const foreign = await refusal(Promise.resolve().then(() => caseTarget(ORG, U.other, withheld.caseRow.handle)));
        expect(foreign).toMatchObject({ httpStatus: 404, message: C.CASE_WORDS.notFound });
        expect(writesSoFar()).toBe(before);
        // Its own: break glass resolves it on the server, then the file reads in full by the same handle.
        const t = caseTargetOf(ORG, holder.userId, withheld.caseRow.handle);
        expect(t).toEqual({ caseId: SEALED, by: 'handle' });
        expect(await C.breakGlass(ORG, t.caseId as string, holder, 'A reason of well over twenty characters', t.by)).toEqual({ caseId: SEALED });
        const full = await readPeopleCase(ORG, holder, caseTarget(ORG, holder.userId, withheld.caseRow.handle) as string);
        expect(full).toMatchObject({ view: 'full', canWrite: false, caseFile: { id: SEALED } });
    });

    it('no realtime payload names a case: every case write signals { kind: "case" } alone, Routine included', async () => {
        const owner = { userId: U.owner, permissions: ['hr:manager'] };
        await C.addCaseEntry(ORG, ROUTINE, owner, { kind: 'note', message: 'x', internal: true });
        await C.askCaseResponse(ORG, ROUTINE, owner);
        await C.addCaseEntry(ORG, SEALED, owner, { kind: 'note', message: 'y', internal: true });
        const hr = W.broadcasts.filter((b) => b.event === 'hr_update');
        expect(hr.length).toBe(3);
        for (const b of hr) expect(b.payload).toEqual({ kind: 'case' });
        expectNoTrace(W.broadcasts, ROUTINE, SEALED);
    });

    it('a notice to a member the case is withheld from carries no id (no source id, no case link); the others keep theirs', async () => {
        const owner = { userId: U.owner, permissions: ['hr:manager'] };
        // The lead commands the subject's squad: recused, not a party, so they can be put on the list (and read it withheld).
        await C.addToCaseAccess(ORG, ROUTINE, owner, { userId: U.lead, canWrite: false });
        await C.addToCaseAccess(ORG, SEALED, owner, { userId: U.lead, canWrite: false });
        await C.addToCaseAccess(ORG, SEALED, owner, { userId: U.worker, canWrite: false });
        await C.breakGlass(ORG, SEALED, { userId: U.glass, permissions: ['hr:case:break_glass'] }, 'A reason of well over twenty characters');
        const toLead = W.notices.filter((n) => ((n.to as { users?: number[] }).users ?? []).includes(U.lead));
        expect(toLead.map((n) => n.type)).toEqual(['hr_case_added', 'hr_case_added', 'hr_case_break_glass']);
        for (const n of toLead) {
            expect(n.sourceId).toBeUndefined();
            expectNoTrace(n, ROUTINE, SEALED);
        }
        // The control: the members who read the case keep its id and link (the split is not vacuous).
        const toWorker = W.notices.filter((n) => ((n.to as { users?: number[] }).users ?? []).includes(U.worker));
        expect(toWorker.map((n) => [n.type, n.sourceId, n.link])).toEqual([
            ['hr_case_added', SEALED, `?view=people-ops&case=${SEALED}`],
            ['hr_case_break_glass', SEALED, `?view=people-ops&case=${SEALED}`],
        ]);
        expect(toLead.every((n) => !((n.to as { users: number[] }).users).includes(U.worker))).toBe(true);
    });
});

describe("the subject's projection blanks a withheld complainant", () => {
    const entry = (over: Record<string, unknown> = {}) => ({
        id: 'e1', entry_kind: 'statement', internal: false, message: 'What happened', user_id: U.owner,
        statement_by_user_id: U.complainant, named_user_ids: [U.complainant, U.other], created_at: '2026-10-01T00:00:00Z', ...over,
    });
    const withheld = { complainant_user_id: U.complainant, complainant_withheld: true };

    it('their statement keeps its words and loses its giver; their id leaves named_user_ids', () => {
        expect(subjectCaseEntry(entry(), withheld)).toEqual({ ...entry(), statement_by_user_id: null, named_user_ids: [U.other] });
    });
    it('named only them: named_user_ids becomes null', () => {
        expect(subjectCaseEntry(entry({ named_user_ids: [U.complainant] }), withheld)?.named_user_ids).toBeNull();
    });
    it('a line they wrote carries no author', () => {
        expect(subjectCaseEntry(entry({ user_id: U.complainant, statement_by_user_id: null }), withheld)?.user_id).toBeNull();
    });
    it('no field of any projected entry names them', () => {
        const all = [entry(), entry({ user_id: U.complainant }), entry({ named_user_ids: [U.complainant] }), entry({ entry_kind: 'note' })]
            .map((e) => subjectCaseEntry(e, withheld));
        for (const e of all) {
            expect(e?.user_id).not.toBe(U.complainant);
            expect(e?.statement_by_user_id).not.toBe(U.complainant);
            expect(e?.named_user_ids ?? []).not.toContain(U.complainant);
        }
    });
    it("the case's own column is blanked too", () => {
        expect(subjectCaseColumns({ id: 'c', ...withheld }).complainant_user_id).toBeNull();
        expect(subjectCaseColumns({ id: 'c', complainant_user_id: U.complainant, complainant_withheld: false }).complainant_user_id).toBe(U.complainant);
    });
    it('an internal entry is not the subject\'s; a named complainant is kept when not withheld', () => {
        expect(subjectCaseEntry(entry({ internal: true }), withheld)).toBeNull();
        expect(subjectCaseEntry(entry(), { complainant_user_id: U.complainant, complainant_withheld: false })).toEqual(entry());
    });
});

// wh-handle review HIGH 3: a log entry's link to another case keeps that case's id only for a reader who reads the LINKED
// case at row level or more (caseAccess, batched, strict); anywhere less the entry stays, in words, and its link has no id.
describe("a case log's link names another case only to a reader who may open it (wh-handle review HIGH 3)", () => {
    const owner = { userId: U.owner, permissions: ['hr:manager'] };
    const worker = { userId: U.worker, permissions: ['hr:recruiter'] };
    const linkTo = (id: string, internal = true) => C.addCaseEntry(ORG, CASE.routine, owner, { kind: 'link', message: `Related ${id.slice(-2)}`, internal, link: { source: 'hr_case', id } });
    type Entry = { kind: string | null; message: string; link: { source: string; id: string | null } | null };
    const entriesOf = (a: unknown) => (a as { entries: Entry[] }).entries;

    it('a Sealed case the reader reads withheld: the entry stays in words, its link carries no id; a Restricted one they read as a row keeps it', async () => {
        // Control: before the link is written, the Routine file names neither case.
        const control = await readPeopleCase(ORG, worker, CASE.routine);
        expect(JSON.stringify(control)).not.toContain(CASE.sealed);
        await linkTo(CASE.sealed);
        await linkTo(CASE.restricted);
        expect(await readPeopleCase(ORG, worker, CASE.sealed, null, undefined, 'handle')).toMatchObject({ view: 'withheld' });
        expect(await readPeopleCase(ORG, worker, CASE.restricted)).toMatchObject({ view: 'row' });
        const routine = await readPeopleCase(ORG, worker, CASE.routine);
        expect(routine).toMatchObject({ view: 'full' });
        expect(JSON.stringify(routine)).not.toContain(CASE.sealed);
        const links = entriesOf(routine).filter((e) => e.kind === 'link');
        expect(links.find((e) => e.message === `Related ${CASE.sealed.slice(-2)}`)?.link).toEqual({ source: 'hr_case', id: null });
        expect(links.find((e) => e.message === `Related ${CASE.restricted.slice(-2)}`)?.link).toEqual({ source: 'hr_case', id: CASE.restricted });
        // A reader on the Sealed case's list (its owner) is handed the id.
        const theirs = entriesOf(await readPeopleCase(ORG, owner, CASE.routine)).find((e) => e.message === `Related ${CASE.sealed.slice(-2)}`);
        expect(theirs?.link).toEqual({ source: 'hr_case', id: CASE.sealed });
    });

    it('a linked-case read that fails refuses the file (strict): no id leaves on a read that could not tell', async () => {
        await linkTo(CASE.sealed);
        W.db.fail = (call: { table: string; preds?: Array<{ op: string; col: string }> }) => (call.table === 'hr_applications' && (call.preds ?? []).some((p) => p.op === 'in' && p.col === 'id') ? { code: 'XX000', message: 'boom' } : null);
        await expect(readPeopleCase(ORG, worker, CASE.routine)).rejects.toThrow();
        W.db.fail = () => null;
    });

    it("the subject's own view carries no link, whatever the entry links", async () => {
        await linkTo(CASE.sealed, false);
        await C.askCaseResponse(ORG, CASE.routine, owner);
        const own = await readPeopleCase(ORG, { userId: U.subject, permissions: [] }, CASE.routine);
        expect(own).toMatchObject({ view: 'subject' });
        expect(entriesOf(own).some((e) => e.message === `Related ${CASE.sealed.slice(-2)}`)).toBe(true);
        expect(JSON.stringify(own)).not.toContain(CASE.sealed);
    });
});
