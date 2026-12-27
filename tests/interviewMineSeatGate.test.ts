// @vitest-environment node
// Mine (`people_interviews?scope=mine`, and the Action required band on it) reads each interview through the sheet's seat gate
// (authorizeInterview, seat branch): a recused seat, the case's subject seated on it and a candidate seated on their own panel
// read nothing of it there either, and the page fills past them. Every row says whether its reader passes the casework
// writers' gate on it (`mayWrite`), equal to that gate on Mine and the case's own read (All's:
// tests/peopleInterviewsPaged.test.ts).
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/push', () => ({ sendPushToUsers: vi.fn(async () => undefined), sendPushToPermission: vi.fn(async () => undefined) }));

const { W, U, CASE, HELD, resetWorld, refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { P, IV, STAMP, seedInterviews, seat, theInterview } = await import('./fixtures/interviewWorld');
const { readMyInterviewRows, readCaseInterviewRows } = await import('../lib/db/peopleOpsReads/interviews');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const { readInterviewSheet, authorizeInterview } = await import('../lib/db/hrInterviews');
const { parseInterviewCursor } = await import('../lib/peopleOpsReads');
const { openCaseHandle } = await import('../lib/caseHandle');

const ORG = 'org-1';
const as = (userId: number, permissions: string[] = HELD[userId] ?? []) => ({ userId, permissions });
const opens = async (p: Promise<unknown>): Promise<boolean> => p.then(() => true, () => false);

beforeEach(() => { resetWorld(); seedInterviews(); });

describe('Mine: the sheet\'s seat gate', () => {
    it.each([
        ['a recused squad lead seated on the routine hearing', U.lead, IV.routine, true],
        ['the routine hearing\'s subject seated on it', U.subject, IV.routine, true],
        ['the candidate seated on their own interview', P.candidate, IV.app, false],
    ] as const)('%s: the sheet refuses; Mine and Action required list nothing of it', async (_who, userId, interviewId, seatThem) => {
        if (seatThem) seat(interviewId, userId);
        expect((await refusal(readInterviewSheet(ORG, as(userId), interviewId))).httpStatus).toBeGreaterThanOrEqual(403);
        const mine = await readMyInterviewRows(ORG, as(userId), {});
        expect(mine.rows.map((r) => r.id)).not.toContain(interviewId);
        const needs = await readNeedsYou(ORG, as(userId));
        expect(needs.interviews.rows.map((r) => (r.withheld ? r.handle : r.id))).not.toContain(interviewId);
    });

    it('a seat the gate passes still reads it (another org\'s interview never): Mine is exactly the sheets the seat opens', async () => {
        const mine = await readMyInterviewRows(ORG, as(P.seat1), {});
        expect(mine.rows.map((r) => r.id)).toEqual([IV.app]);
        expect(await opens(readInterviewSheet(ORG, as(P.seat1), IV.app))).toBe(true);
        expect(mine.rows[0]).toMatchObject({ candidateName: 'Member 82', mayWrite: false });
    });

    it('a refused seat ahead never shortens a page or ends the list: paged one at a time, Mine is every sheet the seat opens', async () => {
        // The routine hearing (recused) newest of all, so it heads every window; a second interview on the application after it.
        theInterview(IV.routine).scheduled_at = '2026-10-30T19:00:00.000Z';
        const later = '00000000-0000-4000-8000-000000000505';
        W.db.tables.hr_interviews.push({ ...theInterview(IV.app), id: later, scheduled_at: '2026-10-05T19:00:00.000Z' });
        const all = [IV.app, IV.routine, IV.restricted, IV.sealed, IV.foreign, later];
        for (const id of all) seat(id, U.lead);
        const expected: string[] = [];
        for (const id of [IV.routine, IV.sealed, IV.restricted, IV.app, IV.foreign, later]) {
            if (await opens(readInterviewSheet(ORG, as(U.lead), id))) expected.push(id);
        }
        expect(expected).not.toContain(IV.routine);
        expect(expected).toContain(IV.app);
        expect(expected.length).toBeGreaterThanOrEqual(2);
        const seen: string[] = [];
        let after: ReturnType<typeof parseInterviewCursor> = null;
        for (let i = 0; i < 10; i++) {
            const page = await readMyInterviewRows(ORG, as(U.lead), { limit: 1, after: after as never, recusedSeats: true });
            expect(page.rows).toHaveLength(1);
            // A seat recusal now refuses stays as its own withheld row; any other refusal is never a row.
            const r = page.rows[0];
            seen.push(r.withheld ? (r.seatRecused ? 'held' : 'withheld, not a recused seat') : r.id);
            if (!page.next) break;
            after = parseInterviewCursor(openCaseHandle({ organizationId: ORG, userId: U.lead }, 'interviews-cursor', page.next));
        }
        expect(seen.filter((x) => x !== 'held')).toEqual(expected);
        expect(seen).toContain('held');
    });
});

describe('mayWrite: the casework writers\' gate on each row', () => {
    const writerOpens = (userId: number, interviewId: string) =>
        opens(authorizeInterview('hr:update_interview', ORG, interviewId, as(userId), 'casework', true));

    it('Mine: the lead of a Restricted case off their list sits on it (the seat reads it) but may not write it; each equals the writer', async () => {
        const mine = await readMyInterviewRows(ORG, as(U.worker), {});
        const byId = new Map(mine.rows.map((r) => [r.id, r.mayWrite]));
        expect(byId.get(IV.restricted)).toBe(false);
        expect(byId.get(IV.routine)).toBe(true);
        for (const r of mine.rows) expect(r.mayWrite).toBe(await writerOpens(U.worker, r.id));
    });

    it('Mine: a seat without hr:recruiter may never write', async () => {
        const mine = await readMyInterviewRows(ORG, as(P.seat2), {});
        expect(mine.rows.length).toBeGreaterThan(0);
        expect(mine.rows.every((r) => r.mayWrite === false)).toBe(true);
    });

    it('the case\'s read: full with write says yes; on its list read-only says no; each equals the writer', async () => {
        const routine = await readCaseInterviewRows(ORG, as(U.worker), CASE.routine);
        expect(routine.map((r) => r.mayWrite)).toEqual([true]);
        W.db.tables.hr_case_access.push({ organization_id: ORG, case_id: CASE.restricted, user_id: U.owner, can_write: false, removed_at: null });
        const readOnly = await readCaseInterviewRows(ORG, as(U.owner), CASE.restricted);
        expect(readOnly.map((r) => r.mayWrite)).toEqual([false]);
        expect(await writerOpens(U.owner, IV.restricted)).toBe(false);
        expect(await writerOpens(U.worker, IV.routine)).toBe(true);
    });
});

describe('a seat recusal now refuses: visible where it is decided, and to the seat itself', () => {
    it('Mine and Action required keep the seat as its slot and a sealed handle, never its case or candidate, and offer nothing', async () => {
        seat(IV.routine, U.lead);
        // Asked without `recusedSeats` (no product reader does), the read keeps it out as before.
        expect((await readMyInterviewRows(ORG, as(U.lead), {})).rows.map((r) => r.id)).not.toContain(IV.routine);
        const mine = await readMyInterviewRows(ORG, as(U.lead), { recusedSeats: true });
        const row = mine.rows.find((r) => r.withheld) as Record<string, unknown> | undefined;
        expect(row).toBeDefined();
        expect(Object.keys(row as object).sort()).toEqual(['handle', 'scheduledAt', 'seatRecused', 'withheld']);
        expect(row).toMatchObject({ withheld: true, seatRecused: true, scheduledAt: theInterview(IV.routine).scheduled_at });
        expect(openCaseHandle({ organizationId: ORG, userId: U.lead }, 'interview', row?.handle)).toBe(IV.routine);
        expect(JSON.stringify(mine)).not.toContain(CASE.routine);
        const needs = await readNeedsYou(ORG, as(U.lead));
        expect(needs.interviews.rows.filter((r) => r.withheld)).toEqual([expect.objectContaining({ seatRecused: true })]);
        // A complete interview is history: its seat is not kept.
        theInterview(IV.routine).completed_at = STAMP;
        expect((await readMyInterviewRows(ORG, as(U.lead), { recusedSeats: true })).rows.filter((r) => r.withheld)).toEqual([]);
    });

    it('the case file names the seats that can no longer sit to its full reader; a free seat and a complete interview carry none', async () => {
        seat(IV.routine, U.lead);
        seat(IV.routine, P.seat1);
        const rows = await readCaseInterviewRows(ORG, as(U.owner), CASE.routine);
        expect(rows.find((r) => r.id === IV.routine)?.recusedSeats).toEqual([U.lead]);
        theInterview(IV.routine).completed_at = STAMP;
        expect((await readCaseInterviewRows(ORG, as(U.owner), CASE.routine)).find((r) => r.id === IV.routine)).not.toHaveProperty('recusedSeats');
    });
});
