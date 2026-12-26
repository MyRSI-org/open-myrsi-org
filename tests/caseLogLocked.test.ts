// An entry is corrected only by its author, only inside its 15 minutes; after that, or when the lock trigger answers
// a race, the edit is refused in words and nothing changes. System lines are never edited.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, U, CASE, resetWorld, refusal, writesSoFar, rows } = await import('./fixtures/peopleOpsCaseWorld');
const C = await import('../lib/db/hrCases');

const owner = { userId: U.owner, permissions: ['hr:recruiter'] };
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const seed = (id: string, over: Record<string, unknown>) => W.db.tables.hr_application_logs.push({
    id, organization_id: ORG, application_id: CASE.routine, user_id: U.owner, action_type: 'entry', message: 'First words',
    entry_kind: 'note', internal: true, statement_by_user_id: null, named_user_ids: null, link_source: null, link_id: null,
    edited_at: null, ...over,
});

beforeEach(() => { resetWorld(); });

describe('the 15-minute lock', () => {
    it('the author corrects an entry inside 15 minutes: the words change, edited_at is stamped, the time never moves', async () => {
        const created = minutesAgo(5);
        seed('e1', { created_at: created });
        await C.editCaseEntry(ORG, CASE.routine, 'e1', owner, { message: 'Fixed words', internal: false });
        const [e] = rows('hr_application_logs', { id: 'e1' });
        expect(e).toMatchObject({ message: 'Fixed words', internal: false, created_at: created });
        expect(typeof e.edited_at).toBe('string');
    });

    it('past 15 minutes the entry is fixed: refused in words, nothing written', async () => {
        seed('e2', { created_at: minutesAgo(16) });
        const before = writesSoFar();
        const r = await refusal(C.editCaseEntry(ORG, CASE.routine, 'e2', owner, { message: 'Rewritten' }));
        expect(r).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.entryLocked });
        expect(writesSoFar()).toBe(before);
        expect(rows('hr_application_logs', { id: 'e2' })[0].message).toBe('First words');
    });

    it('the lock trigger answering a race reads the same words', async () => {
        seed('e3', { created_at: minutesAgo(1) });
        W.db.fail = (call) => (call.table === 'hr_application_logs' && call.verb === 'update' ? { code: 'P0001', message: 'entry_locked' } : null);
        const r = await refusal(C.editCaseEntry(ORG, CASE.routine, 'e3', owner, { message: 'Late' }));
        expect(r).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.entryLocked });
    });

    it('only its author edits an entry', async () => {
        seed('e4', { created_at: minutesAgo(1), user_id: U.worker });
        const r = await refusal(C.editCaseEntry(ORG, CASE.routine, 'e4', owner, { message: 'Mine now' }));
        expect(r).toMatchObject({ httpStatus: 403, message: C.CASE_WORDS.notAuthor });
    });

    it('a line an act wrote (system, stage, decision, break glass, response) is never edited', async () => {
        for (const kind of ['system', 'stage', 'decision', 'break_glass', 'response']) {
            seed(`k-${kind}`, { created_at: minutesAgo(1), entry_kind: kind });
            const r = await refusal(C.editCaseEntry(ORG, CASE.routine, `k-${kind}`, owner, { message: 'Changed' }));
            expect(r, kind).toMatchObject({ httpStatus: 409, message: C.CASE_WORDS.notEditable });
        }
    });

    it("another case's entry is not found through this case", async () => {
        seed('e5', { created_at: minutesAgo(1), application_id: CASE.sealed });
        const r = await refusal(C.editCaseEntry(ORG, CASE.routine, 'e5', owner, { message: 'x' }));
        expect(r).toMatchObject({ httpStatus: 404, message: C.CASE_WORDS.entryNotFound });
    });
});
