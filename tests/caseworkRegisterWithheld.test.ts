// The casework register (people_casework). Every row through caseAccess and none dropped: a withheld row is kept and
// counted in place with no payload; with a search on, a withheld match is left out and nothing counts it (no meta, and
// the cursor is only ever a row the viewer was shown). Mutation-proved: dropping withheld rows, widening the withheld
// projection, or keeping them under a search each fail.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, SECRET, SUBJECT_NAME, NOW, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { parseCaseworkCursor, parseInterviewCursor } = await import('../lib/peopleOpsReads');
const { openCaseHandle } = await import('../lib/caseHandle');
const { readAllInterviewRows } = await import('../lib/db/peopleOpsReads/interviews');
const { caseRefOf } = await import('../lib/sanctions');

beforeEach(() => { resetWorld(); });

const base = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 25, after: null };
const worker = actor(U.worker, ['hr:recruiter']);
const lead = actor(U.lead, ['hr:recruiter']);
/** A row's case, as its viewer may name it: a readable row's id, a withheld row's handle opened for that viewer. */
const caseOf = (who: { userId: number }) => (r: { withheld: boolean; id?: string; handle?: string }) =>
    (r.withheld ? openCaseHandle({ organizationId: ORG, userId: who.userId }, 'case', r.handle) : r.id);
/** A `next` as the handler takes it back: always sealed for its viewer (no raw cursor leaves), opened for them. */
const cursorFor = (who: { userId: number }, next: string | null) => {
    expect(next).toMatch(/^h1_/);
    return parseCaseworkCursor(openCaseHandle({ organizationId: ORG, userId: who.userId }, 'casework-cursor', next));
};

describe('the register keeps every row in place', () => {
    it('overdue first, then the rest oldest first; never a case about the viewer; the tiers as caseAccess answers', async () => {
        const p = await readCaseworkPage(ORG, worker, base, NOW);
        expect(p.rows.map(caseOf(worker))).toEqual([CASE.overdue, CASE.restricted, CASE.sealed, CASE.appeal, CASE.application, CASE.restrictedApp]);
        const by = new Map(p.rows.map((r) => [caseOf(worker)(r), r]));
        expect(by.get(CASE.overdue)).toMatchObject({ withheld: false, level: 'full', overdue: true, subject: { name: SUBJECT_NAME } });
        expect(by.get(CASE.restricted)).toMatchObject({ withheld: false, level: 'row', canWrite: false });
        expect(p.rows.some((r) => caseOf(worker)(r) === CASE.aboutWorker)).toBe(false);
    });

    it('a sealed row is its place and age only (a handle, never its id), and it is counted', async () => {
        const p = await readCaseworkPage(ORG, worker, base, NOW);
        const sealed = p.rows.find((r) => caseOf(worker)(r) === CASE.sealed);
        expect(sealed).toEqual({ handle: expect.stringMatching(/^h1_/), withheld: true, sensitivity: 'sealed', createdAt: expect.any(String) });
        expect(p.meta).toEqual({ cap: 25, returned: 6, saturated: false, oldestIncludedAt: null });
    });

    it('a recused reader keeps the recused rows in place, withheld, counted; no name, content, id or reference rides them', async () => {
        const p = await readCaseworkPage(ORG, lead, base, NOW);
        // Seven: the case about the worker is the lead's to read (it is not about the lead).
        expect(p.rows).toHaveLength(7);
        const withheld = p.rows.filter((r) => r.withheld).map(caseOf(lead)).sort() as string[];
        expect(withheld).toEqual([CASE.overdue, CASE.restricted, CASE.sealed, CASE.appeal].sort());
        expect(p.meta?.returned).toBe(7);
        const wire = JSON.stringify(p.rows.filter((r) => r.withheld));
        for (const word of [SUBJECT_NAME, 'handle20', SECRET, 'conduct', 'reported']) expect(wire).not.toContain(word);
        for (const id of withheld) for (const t of [id, id.replace(/-/g, ''), caseRefOf(id)]) expect(wire).not.toContain(t);
        for (const r of p.rows.filter((x) => x.withheld)) expect(Object.keys(r).sort()).toEqual(['createdAt', 'handle', 'sensitivity', 'withheld']);
        // The same row read by another viewer, or read again, shares no handle.
        const again = await readCaseworkPage(ORG, lead, base, NOW);
        const handles = new Set([...p.rows, ...again.rows].filter((r) => r.withheld).map((r) => (r as { handle: string }).handle));
        expect(handles.size).toBe(8);
        // Another viewer's handle opens nothing for this one.
        expect(p.rows.filter((r) => r.withheld).map(caseOf(worker))).toEqual([null, null, null, null]);
    });

    it('a withheld row\'s names are never read for it', async () => {
        const named: unknown[] = [];
        const realFrom = W.db.client.from;
        W.db.client.from = (t: string) => {
            const b = realFrom(t) as Record<string, (...a: unknown[]) => unknown>;
            if (t !== 'hr_applications') return b;
            let cols = '';
            const select = b.select;
            const inList = b.in;
            b.select = (c: unknown, o: unknown) => { cols = String(c); return select(c, o); };
            b.in = (col: unknown, vals: unknown) => { if (col === 'id' && cols.includes('applicant_name')) named.push(...(vals as unknown[])); return inList(col, vals); };
            return b;
        };
        await readCaseworkPage(ORG, lead, base, NOW);
        expect(named.sort()).toEqual([CASE.application, CASE.aboutWorker, CASE.restrictedApp].sort());
    });

    it('pages by a cursor of band, age and id: never a due date, and a withheld row keeps its place across pages', async () => {
        const one = await readCaseworkPage(ORG, worker, { ...base, limit: 2 }, NOW);
        expect(one.rows.map(caseOf(worker))).toEqual([CASE.overdue, CASE.restricted]);
        expect(cursorFor(worker, one.next)).toMatchObject({ band: 'r', id: CASE.restricted });
        const two = await readCaseworkPage(ORG, worker, { ...base, limit: 2, after: cursorFor(worker, one.next) as never }, NOW);
        expect(two.rows.map((r) => [caseOf(worker)(r), r.withheld])).toEqual([[CASE.sealed, true], [CASE.appeal, false]]);
        const three = await readCaseworkPage(ORG, worker, { ...base, limit: 2, after: cursorFor(worker, two.next) as never }, NOW);
        expect(three.rows.map(caseOf(worker))).toEqual([CASE.application, CASE.restrictedApp]);
        expect(three.next).toBeNull();
    });

    it('a page that ends on a withheld row says next sealed for its viewer: never that row\'s id or age', async () => {
        const one = await readCaseworkPage(ORG, worker, { ...base, limit: 3 }, NOW);
        expect(one.rows.map((r) => r.withheld)).toEqual([false, false, true]);
        expect(one.next).toMatch(/^h1_/);
        const sealedRow = W.db.tables.hr_applications.find((r) => r.id === CASE.sealed) as { created_at: string };
        for (const t of [CASE.sealed, CASE.sealed.replace(/-/g, ''), sealedRow.created_at]) expect(one.next).not.toContain(t);
        expect(openCaseHandle({ organizationId: ORG, userId: U.lead }, 'casework-cursor', one.next)).toBeNull();
        const opened = openCaseHandle({ organizationId: ORG, userId: U.worker }, 'casework-cursor', one.next);
        expect(parseCaseworkCursor(opened)).toEqual({ band: 'r', at: sealedRow.created_at, id: CASE.sealed, asOf: new Date(NOW).toISOString() });
        const two = await readCaseworkPage(ORG, worker, { ...base, limit: 3, after: parseCaseworkCursor(opened) as never }, NOW);
        expect(two.rows.map(caseOf(worker))).toEqual([CASE.appeal, CASE.application, CASE.restrictedApp]);
        expect(two.next).toBeNull();
    });

    it('all interviews: a withheld application\'s interview is its slot and a handle, and a page ending on it says next sealed', async () => {
        const IV = { seen: 'aaaaaaaa-1111-4111-8111-000000000001', hidden: 'bbbbbbbb-2222-4222-8222-000000000002' };
        W.db.tables.hr_interviews.push(
            { id: IV.seen, application_id: CASE.application, template_id: null, interviewer_id: U.owner, scheduled_at: '2026-10-20T10:00:00.000Z', completed_at: null, status: 'scheduled' },
            { id: IV.hidden, application_id: CASE.sealed, template_id: null, interviewer_id: U.owner, scheduled_at: '2026-10-19T10:00:00.000Z', completed_at: null, status: 'scheduled' },
        );
        const page = await readAllInterviewRows(ORG, worker, { limit: 2 });
        expect(page.rows.map((r) => r.withheld)).toEqual([false, true]);
        expect(page.rows[1]).toEqual({ handle: expect.stringMatching(/^h1_/), withheld: true, scheduledAt: '2026-10-19T10:00:00.000Z' });
        expect(openCaseHandle({ organizationId: ORG, userId: U.worker }, 'interview', (page.rows[1] as { handle: string }).handle)).toBe(IV.hidden);
        const one = await readAllInterviewRows(ORG, worker, { limit: 1 });
        expect(one.next).toMatch(/^h1_/);
        const two = await readAllInterviewRows(ORG, worker, { limit: 1, after: parseInterviewCursor(openCaseHandle({ organizationId: ORG, userId: U.worker }, 'interviews-cursor', one.next)) as never });
        expect(two.rows.map((r) => r.withheld)).toEqual([true]);
        expect(two.next).toBeNull();
        for (const p of [page, one, two]) {
            const wire = JSON.stringify(p);
            for (const t of [IV.hidden, IV.hidden.replace(/-/g, ''), CASE.sealed]) expect(wire).not.toContain(t);
        }
        // A window that ends on the withheld interview: its cursor leaves sealed.
        W.db.tables.hr_interviews.push({ id: 'cccccccc-3333-4333-8333-000000000003', application_id: CASE.application, template_id: null, interviewer_id: U.owner, scheduled_at: '2026-10-18T10:00:00.000Z', completed_at: null, status: 'scheduled' });
        const cut = await readAllInterviewRows(ORG, worker, { limit: 2 });
        expect(cut.next).toMatch(/^h1_/);
        expect(cut.next).not.toContain(IV.hidden);
        expect(parseInterviewCursor(openCaseHandle({ organizationId: ORG, userId: U.worker }, 'interviews-cursor', cut.next))).toEqual({ at: '2026-10-19T10:00:00.000Z', id: IV.hidden });
    });

    it('the facets run in SQL: kind, tier and owner', async () => {
        expect((await readCaseworkPage(ORG, worker, { ...base, kind: 'application' }, NOW)).rows.map(caseOf(worker))).toEqual([CASE.application, CASE.restrictedApp]);
        expect((await readCaseworkPage(ORG, worker, { ...base, tier: 'sealed' }, NOW)).rows.map(caseOf(worker))).toEqual([CASE.sealed]);
        expect((await readCaseworkPage(ORG, actor(U.owner, ['hr:recruiter']), { ...base, owner: 'me' }, NOW)).rows.map(caseOf(worker)))
            .toEqual([CASE.overdue, CASE.sealed, CASE.aboutWorker]);
        expect((await readCaseworkPage(ORG, worker, { ...base, state: 'closed' }, NOW)).rows.map(caseOf(worker))).toEqual([CASE.closed]);
    });
});

describe('with a search on, a withheld match is left out and nothing counts it', () => {
    it('the worker sees the readable matches; the sealed one is gone, and the page carries no meta', async () => {
        const p = await readCaseworkPage(ORG, worker, { ...base, search: 'twenty' }, NOW);
        expect(p.rows.map(caseOf(worker))).toEqual([CASE.overdue, CASE.restricted, CASE.appeal]);
        expect(p.rows.every((r) => !r.withheld)).toBe(true);
        expect(p.meta).toBeNull();
    });

    it('a recused reader whose every match is withheld reads an empty page, no meta, no cursor', async () => {
        const p = await readCaseworkPage(ORG, lead, { ...base, search: 'Twenty' }, NOW);
        expect(p).toEqual({ rows: [], meta: null, next: null });
    });

    it('scans past withheld matches to fill the page, and its cursor is a row the viewer was shown', async () => {
        // The lead's first four matches are withheld (recused): the page scans past them to the first it may show.
        const p = await readCaseworkPage(ORG, lead, { ...base, search: 'member', limit: 1 }, NOW);
        expect(p.rows.map(caseOf(lead))).toEqual([CASE.aboutWorker]);
        expect(cursorFor(lead, p.next)).toMatchObject({ id: CASE.aboutWorker });
        const last = await readCaseworkPage(ORG, lead, { ...base, search: 'member', limit: 1, after: cursorFor(lead, p.next) as never }, NOW);
        expect(last.rows.map(caseOf(lead))).toEqual([CASE.restrictedApp]);
        const w = await readCaseworkPage(ORG, worker, { ...base, search: 'member', limit: 1 }, NOW);
        expect(w.rows.map(caseOf(worker))).toEqual([CASE.overdue]);
        expect(cursorFor(worker, w.next)).toMatchObject({ id: CASE.overdue });
    });
});

describe('a viewer with no reader path reads nothing', () => {
    it('a Client, whatever they hold', async () => {
        expect(await readCaseworkPage(ORG, actor(U.client, ['hr:admin', 'admin:user:ban']), base, NOW)).toMatchObject({ rows: [], next: null });
    });
    it('an admin:user:ban holder reads the ban appeals only, and the placer of the ban reads theirs withheld', async () => {
        const p = await readCaseworkPage(ORG, actor(U.banReader, ['admin:user:ban']), base, NOW);
        expect(p.rows).toEqual([{ handle: expect.stringMatching(/^h1_/), withheld: true, sensitivity: 'restricted', createdAt: expect.any(String) }]);
        expect(p.rows.map(caseOf(actor(U.banReader, [])))).toEqual([CASE.appeal]);
        const other = await readCaseworkPage(ORG, actor(U.other, ['admin:user:ban']), base, NOW);
        expect(other.rows.map((r) => [caseOf(actor(U.other, []))(r), r.withheld])).toEqual([[CASE.appeal, false]]);
    });
    it('a failed read throws, never an empty register', async () => {
        W.db.fail = (c) => (c.table === 'hr_applications' ? { code: 'XX000', message: 'down' } : null);
        await expect(readCaseworkPage(ORG, worker, base, NOW)).rejects.toThrow();
    });
});
