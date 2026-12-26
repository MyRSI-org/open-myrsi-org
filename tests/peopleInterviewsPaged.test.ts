// people_interviews is keyset-paged, never cut silently. Both scopes read newest slot first (one awaiting its slot
// first of all, then id) and say there is more by a `scheduled_at|id` cursor (`-` for no slot); paging to the end
// visits every interview once. `mine` merges the led and seated reads into one exact page; `all` keeps a withheld
// application's interview in place; another org's interview is never a row.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, W, actor, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { readMyInterviewRows, readAllInterviewRows } = await import('../lib/db/peopleOpsReads/interviews');
const { isCaseHandle, parseInterviewCursor } = await import('../lib/peopleOpsReads');
const { openCaseHandle } = await import('../lib/caseHandle');

const iv = (n: number, over: Record<string, unknown>) => ({
    id: uuid(n), application_id: CASE.application, template_id: null, interviewer_id: U.owner, scheduled_at: null,
    completed_at: null, status: 'Scheduled', final_score: 9, overall_notes: 'never on a row', ...over,
});

beforeEach(() => {
    resetWorld();
    W.db.tables.hr_interviews.push(
        iv(600, { scheduled_at: '2026-10-10T10:00:00Z' }),
        iv(601, { scheduled_at: '2026-10-12T10:00:00Z', interviewer_id: U.panellist }),
        iv(602, { scheduled_at: '2026-10-12T10:00:00Z' }),
        iv(603, {}),
        iv(604, { scheduled_at: '2026-10-20T10:00:00Z', application_id: CASE.sealed }),
        iv(605, { scheduled_at: '2026-10-21T10:00:00Z', application_id: CASE.foreign }),
    );
    for (const [i, n] of [600, 602, 603, 605].entries()) W.db.tables.hr_interview_panel.push({ id: i + 1, interview_id: uuid(n), user_id: U.panellist });
});

/** A `next` opened for its viewer: every one leaves sealed (the handler takes back no raw cursor). */
function openNext(viewer: number, next: string | null): string | null {
    expect(isCaseHandle(next)).toBe(true);
    return openCaseHandle({ organizationId: ORG, userId: viewer }, 'interviews-cursor', next);
}

/** Every page to the end, each `next` opened for `viewer`. */
async function pageAll<T>(read: (after: ReturnType<typeof parseInterviewCursor>) => Promise<{ rows: T[]; next: string | null }>, viewer: number) {
    const pages: T[][] = [];
    let after: ReturnType<typeof parseInterviewCursor> = null;
    for (let i = 0; i < 10; i++) {
        const p = await read(after);
        pages.push(p.rows);
        if (!p.next) return pages;
        after = parseInterviewCursor(openNext(viewer, p.next));
        expect(after).not.toBe('bad');
    }
    throw new Error('never ended');
}

describe('mine', () => {
    it('led and seated merged newest slot first, unscheduled first, id breaking a tie; paged to the end, once each', async () => {
        const pages = await pageAll((after) => readMyInterviewRows(ORG, actor(U.panellist, []), { limit: 2, after: after as never }), U.panellist);
        expect(pages.map((p) => p.map((r) => r.id))).toEqual([[uuid(603), uuid(602)], [uuid(601), uuid(600)]]);
        const one = await readMyInterviewRows(ORG, actor(U.panellist, []), { limit: 2 });
        expect(openNext(U.panellist, one.next)).toBe(`2026-10-12T10:00:00Z|${uuid(602)}`);
        expect(JSON.stringify(pages)).not.toMatch(/never on a row|"9"|finalScore/);
    });

    it('a page past the cursor of an unscheduled interview continues with the scheduled ones', async () => {
        const p = await readMyInterviewRows(ORG, actor(U.panellist, []), { limit: 1 });
        expect(p.rows.map((r) => r.id)).toEqual([uuid(603)]);
        expect(openNext(U.panellist, p.next)).toBe(`-|${uuid(603)}`);
        const next = await readMyInterviewRows(ORG, actor(U.panellist, []), { limit: 1, after: parseInterviewCursor(openNext(U.panellist, p.next)) as never });
        expect(next.rows.map((r) => r.id)).toEqual([uuid(602)]);
    });
});

describe('all', () => {
    it('the org\'s interviews paged to the end; a withheld application\'s kept in place; another org\'s never', async () => {
        const pages = await pageAll((after) => readAllInterviewRows(ORG, actor(U.worker, ['hr:recruiter']), { limit: 1, after: after as never }), U.worker);
        const rows = pages.flat();
        const idOf = (r: (typeof rows)[number]) => (r.withheld ? openCaseHandle({ organizationId: ORG, userId: U.worker }, 'interview', r.handle) : r.id);
        expect(rows.map(idOf)).toEqual([uuid(603), uuid(604), uuid(602), uuid(601), uuid(600)]);
        // Withheld: its slot and a handle sealed for its viewer, never its id.
        expect(rows[1]).toEqual({ handle: expect.stringMatching(/^h1_/), withheld: true, scheduledAt: '2026-10-20T10:00:00Z' });
        expect(JSON.stringify(pages)).not.toContain(uuid(604));
        expect(rows.filter((r) => !r.withheld).every((r) => 'candidateName' in r)).toBe(true);
    });

    it("a legacy application whose linked user is another org's member is left out of All; the rest of the page still answers", async () => {
        const LEGACY = uuid(700);
        const app = W.db.tables.hr_applications.find((a) => a.id === CASE.application) as Record<string, unknown>;
        W.db.tables.hr_applications.push({ ...app, id: LEGACY, linked_user_id: U.foreign });
        W.db.tables.hr_interviews.push(iv(607, { scheduled_at: '2026-10-23T10:00:00Z', application_id: LEGACY }));
        const page = await readAllInterviewRows(ORG, actor(U.worker, ['hr:recruiter']), { limit: 100 });
        const ids = page.rows.flatMap((r) => (r.withheld ? [] : [r.id]));
        expect(ids).not.toContain(uuid(607));
        expect(ids).toEqual(expect.arrayContaining([600, 601, 602, 603].map(uuid)));
        expect(JSON.stringify(page)).not.toContain(uuid(607));
    });

    it('Each row says whether its reader may write it (mayWrite); a Restricted case read at row no, a Routine one yes', async () => {
        W.db.tables.hr_interviews.push(iv(606, { scheduled_at: '2026-10-22T10:00:00Z', application_id: CASE.restricted }));
        const worker = actor(U.worker, ['hr:recruiter']);
        const page = await readAllInterviewRows(ORG, worker, { limit: 100 });
        const writable = new Map(page.rows.flatMap((r) => (r.withheld ? [] : [[r.id, r.mayWrite] as const])));
        expect(writable.get(uuid(606))).toBe(false);
        expect([600, 601, 602, 603].map((n) => writable.get(uuid(n)))).toEqual([true, true, true, true]);
        // The same reader without the casework permission may write none (the writers need it whatever the access).
        const bare = await readAllInterviewRows(ORG, actor(U.worker, []), { limit: 100 });
        expect(bare.rows.some((r) => !r.withheld && r.mayWrite)).toBe(false);
    });

    it("each row of All says whether its reader opens the sheet (mayView): a Restricted case read at row no, so View is not offered", async () => {
        W.db.tables.hr_interviews.push(iv(606, { scheduled_at: '2026-10-22T10:00:00Z', application_id: CASE.restricted }));
        const page = await readAllInterviewRows(ORG, actor(U.worker, ['hr:recruiter']), { limit: 100 });
        const views = new Map(page.rows.flatMap((r) => (r.withheld ? [] : [[r.id, r.mayView] as const])));
        expect(views.get(uuid(606))).toBe(false);
        expect([600, 601, 602, 603].map((n) => views.get(uuid(n)))).toEqual([true, true, true, true]);
        // Without the casework permission the sheet's casework door is shut on every row.
        const bare = await readAllInterviewRows(ORG, actor(U.worker, []), { limit: 100 });
        expect(bare.rows.some((r) => !r.withheld && r.mayView)).toBe(false);
    });
});
