// The case file's "The allegation" box was empty while the opening statement sat in the log: a conduct case keeps its
// allegation as the line it opened with (hr:open_case writes no `notes`), and `people_case` read `notes` alone. The read now
// says what the case is about from `notes` where a writer stored it, else from the opening line, for each reader who reads
// that line today and nobody else: the reader in full (every line on their log), and the subject (only a shown line, never an
// internal one). A row reader, a withheld reader and a Client read exactly what they read before: no allegation, and the words
// nowhere in their answer.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, resetWorld, rows } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');
const { readPeopleCase, CASE_LOG_PAGE } = await import('../lib/db/peopleOpsReads/case');
const { parseCreatedCursor } = await import('../lib/peopleOpsReads');

const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const worker = { userId: U.worker, permissions: ['hr:recruiter'] };
const subject = { userId: U.subject, permissions: [] as string[] };
const client = { userId: U.client, permissions: [] as string[] };
const STATEMENT = 'Left a medevac in progress on 28 Nov to join a mining run.';

type Row = Record<string, unknown>;
const theCase = (id: string) => rows('hr_applications', { id })[0] as Row;
const logLine = (caseId: string, id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, application_id: caseId, user_id: U.owner, action_type: 'entry', message: `Note ${id}`,
    entry_kind: 'note', internal: true, statement_by_user_id: null, named_user_ids: null, link_source: null, link_id: null,
    edited_at: null, created_at: '2026-02-01T00:00:00.000Z', ...over,
});
/** A case as hr:open_case leaves it: no notes, the allegation its shown opening statement. */
const asOpened = (caseId: string, over: Row = {}) => {
    theCase(caseId).notes = null;
    W.db.tables.hr_application_logs = W.db.tables.hr_application_logs.filter((l) => l.application_id !== caseId);
    W.db.tables.hr_application_logs.push(logLine(caseId, `open-${caseId}`, {
        action_type: 'opened', entry_kind: 'statement', internal: false, message: STATEMENT, statement_by_user_id: U.complainant,
        created_at: '2026-01-01T00:00:00.000Z', ...over,
    }));
};
type Full = { view: 'full'; caseFile: { allegation: string | null } };
type Subject = { view: 'subject'; caseFile: { allegation: string | null }; entries: Array<{ message: string }> };

beforeEach(() => { resetWorld(); });

describe('what a conduct case says it is about', () => {
    it('hr:open_case keeps no notes: its allegation is the shown opening statement on the log', async () => {
        const count = W.db.tables.hr_applications.length;
        await C.openCase(ORG, owner, { kind: 'conduct', subjectUserId: U.subject, statement: STATEMENT });
        expect(W.db.tables.hr_applications).toHaveLength(count + 1);
        const made = W.db.tables.hr_applications.at(-1) as Row;
        expect(made.notes ?? null).toBeNull();
        expect(W.db.tables.hr_application_logs.filter((l) => String(l.application_id) === String(made.id)))
            .toEqual([expect.objectContaining({ action_type: 'opened', entry_kind: 'statement', internal: false, message: STATEMENT })]);
    });

    it('such a case read in full: the opening statement is the allegation', async () => {
        asOpened(CASE.routine);
        const read = await readPeopleCase(ORG, owner, CASE.routine) as Full;
        expect(read.view).toBe('full');
        expect(read.caseFile.allegation).toBe(STATEMENT);
    });

    it('a log longer than a page: the opening line is read on its own, still the allegation', async () => {
        asOpened(CASE.routine);
        for (let i = 0; i < CASE_LOG_PAGE + 5; i += 1) {
            W.db.tables.hr_application_logs.push(logLine(CASE.routine, `n-${i}`, { created_at: new Date(Date.parse('2026-02-01T00:00:00.000Z') + i * 60_000).toISOString() }));
        }
        const read = await readPeopleCase(ORG, owner, CASE.routine) as Full & { entries: Array<{ action: string | null }>; entriesNext: unknown };
        expect(read.entriesNext).not.toBeNull();
        expect(read.entries.some((e) => e.action === 'opened')).toBe(false);
        expect(read.caseFile.allegation).toBe(STATEMENT);
    });

    it('stored notes still say it where a writer put them there', async () => {
        asOpened(CASE.routine);
        theCase(CASE.routine).notes = 'The words the case was filed with.';
        expect((await readPeopleCase(ORG, owner, CASE.routine) as Full).caseFile.allegation).toBe('The words the case was filed with.');
    });

    it("a case with neither says nothing (the box says nothing was written), never another case's words", async () => {
        asOpened(CASE.routine);
        asOpened(CASE.restricted);
        W.db.tables.hr_application_logs = W.db.tables.hr_application_logs.filter((l) => l.application_id !== CASE.routine);
        expect((await readPeopleCase(ORG, owner, CASE.routine) as Full).caseFile.allegation).toBeNull();
    });
});

describe('who reads it: exactly who reads the opening line today', () => {
    it('the subject, once their response is asked: the shown opening line, the words already on their log', async () => {
        asOpened(CASE.routine);
        expect(await readPeopleCase(ORG, subject, CASE.routine)).toBeNull();
        await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        const read = await readPeopleCase(ORG, subject, CASE.routine) as Subject;
        expect(read.view).toBe('subject');
        expect(read.caseFile.allegation).toBe(STATEMENT);
        expect(read.entries.map((e) => e.message)).toContain(STATEMENT);
    });

    it('the subject never reads an internal opening line, as the allegation or on their log; the reader in full still does', async () => {
        asOpened(CASE.routine, { internal: true, entry_kind: 'note' });
        await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        const read = await readPeopleCase(ORG, subject, CASE.routine) as Subject;
        expect(read.view).toBe('subject');
        expect(read.caseFile.allegation).toBeNull();
        expect(JSON.stringify(read)).not.toContain(STATEMENT);
        expect((await readPeopleCase(ORG, owner, CASE.routine) as Full).caseFile.allegation).toBe(STATEMENT);
    });

    it('the subject reads the opening line beside their first page only: an older page asks for it no more', async () => {
        asOpened(CASE.routine);
        for (let i = 0; i < CASE_LOG_PAGE + 5; i += 1) {
            W.db.tables.hr_application_logs.push(logLine(CASE.routine, `00000000-0000-4000-8000-1000000000${String(i).padStart(2, '0')}`, { internal: false, entry_kind: 'note', created_at: new Date(Date.parse('2026-02-01T00:00:00.000Z') + i * 60_000).toISOString() }));
        }
        await C.askCaseResponse(ORG, CASE.routine, owner, 5);
        const isOpeningRead = (c: { table: string; verb: string; preds: Array<{ col: string; val: unknown }> }) => c.table === 'hr_application_logs'
            && c.verb === 'select' && c.preds.some((x) => x.col === 'action_type' && x.val === 'opened');
        W.db.calls.length = 0;
        const first = await readPeopleCase(ORG, subject, CASE.routine) as Subject & { entriesNext: string | null };
        expect(first.view).toBe('subject');
        expect(first.caseFile.allegation).toBe(STATEMENT);
        expect(W.db.calls.filter(isOpeningRead)).toHaveLength(1);
        expect(first.entriesNext).not.toBeNull();
        const before = parseCreatedCursor(first.entriesNext);
        if (before === null || before === 'bad') throw new Error('no cursor');
        W.db.calls.length = 0;
        const older = await readPeopleCase(ORG, subject, CASE.routine, before) as Subject;
        expect(older.view).toBe('subject');
        expect(older.entries.length).toBeGreaterThan(0);
        expect(W.db.calls.filter(isOpeningRead)).toHaveLength(0);
    });

    it('a Restricted case read as its row, a Sealed one withheld, a Client and another member: no allegation, the words nowhere', async () => {
        asOpened(CASE.restricted);
        asOpened(CASE.sealed);
        const asRow = await readPeopleCase(ORG, worker, CASE.restricted);
        expect(asRow).toMatchObject({ view: 'row' });
        expect(JSON.stringify(asRow)).not.toContain(STATEMENT);

        expect(await readPeopleCase(ORG, worker, CASE.sealed)).toBeNull();
        const withheld = await readPeopleCase(ORG, worker, CASE.sealed, null, undefined, 'handle');
        expect(withheld).toMatchObject({ view: 'withheld' });
        expect(JSON.stringify(withheld)).not.toContain(STATEMENT);

        for (const who of [client, { userId: U.other, permissions: [] as string[] }]) {
            for (const id of [CASE.restricted, CASE.sealed]) expect(await readPeopleCase(ORG, who, id)).toBeNull();
        }
    });
});
