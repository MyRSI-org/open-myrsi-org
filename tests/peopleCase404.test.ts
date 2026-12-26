// people_case?id=. ONE answer (null, the handler's single 404 in words) for a case that is missing, another org's,
// or one the viewer may not see; each other level as caseAccess answers it; and the subject's own view, once their
// response is asked, which blanks a complainant whose name is withheld everywhere. vetting_data never leaves.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, SECRET, VETTING, NOW, W, actor, askResponse, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');

beforeEach(() => { resetWorld(); });

const worker = actor(U.worker, ['hr:recruiter']);

describe('ONE null for every case the viewer may not see', () => {
    it('missing, another org\'s, a malformed id, a case about the viewer, and no reader path all answer null', async () => {
        expect(await readPeopleCase(ORG, worker, uuid(404), null, NOW)).toBeNull();
        expect(await readPeopleCase(ORG, worker, CASE.foreign, null, NOW)).toBeNull();
        expect(await readPeopleCase(ORG, worker, 'not-a-case', null, NOW)).toBeNull();
        expect(await readPeopleCase(ORG, worker, CASE.aboutWorker, null, NOW)).toBeNull();
        expect(await readPeopleCase(ORG, actor(U.other, []), CASE.overdue, null, NOW)).toBeNull();
        expect(await readPeopleCase(ORG, actor(U.client, ['hr:admin']), CASE.overdue, null, NOW)).toBeNull();
    });

    it('the subject reads nothing before their response is asked (the same null)', async () => {
        expect(await readPeopleCase(ORG, actor(U.subject, ['hr:admin']), CASE.overdue, null, NOW)).toBeNull();
    });
});

describe('each level as caseAccess answers it', () => {
    it('in full: the file, the whole log and who is on it; never vetting_data', async () => {
        const a = await readPeopleCase(ORG, worker, CASE.overdue, null, NOW);
        expect(a?.view).toBe('full');
        if (a?.view !== 'full') return;
        expect(a.caseFile.allegation).toBe(SECRET);
        expect(a.entries.map((e) => e.internal).sort()).toEqual([false, true]);
        expect(a.entriesMeta).toMatchObject({ cap: 100, returned: 2, saturated: false });
        expect(JSON.stringify(a)).not.toContain(VETTING);
    });

    it('a Restricted case is its register row; a Sealed one its place and age', async () => {
        const row = await readPeopleCase(ORG, worker, CASE.restricted, null, NOW);
        expect(row).toMatchObject({ view: 'row', caseRow: { id: CASE.restricted, level: 'row', canWrite: false } });
        expect(JSON.stringify(row)).not.toContain(SECRET);
        // By its raw id a case read withheld is the ONE null (an id held from elsewhere learns nothing); by its handle,
        // its place and age and a fresh handle sealed for this viewer, never the id.
        expect(await readPeopleCase(ORG, worker, CASE.sealed, null, NOW)).toBeNull();
        const sealed = await readPeopleCase(ORG, worker, CASE.sealed, null, NOW, 'handle');
        expect(sealed).toEqual({ view: 'withheld', caseRow: { handle: expect.stringMatching(/^h1_/), withheld: true, sensitivity: 'sealed', createdAt: expect.any(String) } });
        expect(JSON.stringify(sealed)).not.toContain(CASE.sealed);
    });

    it('a recused reader reads the case withheld', async () => {
        expect(await readPeopleCase(ORG, actor(U.lead, ['hr:recruiter']), CASE.overdue, null, NOW)).toBeNull();
        const a = await readPeopleCase(ORG, actor(U.lead, ['hr:recruiter']), CASE.overdue, null, NOW, 'handle');
        expect(a?.view).toBe('withheld');
        expect(JSON.stringify(a)).not.toContain(SECRET);
        expect(JSON.stringify(a)).not.toContain(CASE.overdue);
    });
});

describe('the subject\'s own view, once asked', () => {
    it('the allegation and the entries shown to them; no internal entry; the withheld complainant blanked everywhere', async () => {
        askResponse(CASE.overdue);
        const a = await readPeopleCase(ORG, actor(U.subject, []), CASE.overdue, null, NOW);
        expect(a?.view).toBe('subject');
        if (a?.view !== 'subject') return;
        expect(a.caseFile.allegation).toBe(SECRET);
        expect(a.caseFile.complainantUserId).toBeNull();
        expect(a.caseFile.complainantWithheld).toBe(true);
        expect(a.entries.some((e) => e.message.startsWith('INTERNAL'))).toBe(false);
        const statement = a.entries.find((e) => e.kind === 'statement');
        expect(statement).toMatchObject({ statementBy: null, authorId: null, named: [U.other] });
        const wire = JSON.stringify(a);
        expect(wire).not.toContain(`:${U.complainant},`);
        expect(wire).not.toContain(`[${U.complainant}`);
        expect(wire).not.toContain('accessList');
        expect(wire).not.toContain(VETTING);
        expect(a.entriesMeta).toMatchObject({ returned: 2 });
    });

    it('a complainant who is named (not withheld) stays named', async () => {
        askResponse(CASE.overdue);
        W.db.tables.hr_applications.find((r) => r.id === CASE.overdue)!.complainant_withheld = false;
        const a = await readPeopleCase(ORG, actor(U.subject, []), CASE.overdue, null, NOW);
        if (a?.view !== 'subject') throw new Error('expected the subject view');
        expect(a.caseFile.complainantUserId).toBe(U.complainant);
        expect(a.entries.find((e) => e.kind === 'statement')?.statementBy).toBe(U.complainant);
    });
});

describe('strict', () => {
    it('a failed log read throws, never an empty file', async () => {
        W.db.fail = (c) => (c.table === 'hr_application_logs' && (c.columns ?? '').includes('message') ? { code: 'XX000', message: 'down' } : null);
        await expect(readPeopleCase(ORG, worker, CASE.overdue, null, NOW)).rejects.toThrow();
    });
});
