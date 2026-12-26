// (People Ops > Recruitment > List > Any). The read only ever sent open applications, so the List's Any was the open ones.
// Now the List reads every application, newest first, and its State facet narrows it in SQL: open (no outcome), held (on
// hold) or decided (any other outcome). The board still reads the open and held ones alone, whatever it is sent, so a
// decided application never takes its page. Every state keeps the read's posture: a withheld application left out and
// uncounted, no meta, a sealed cursor.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, NOW, W, actor, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { readRecruitment } = await import('../lib/db/peopleOpsReads/recruitment');
const { openCaseHandle } = await import('../lib/caseHandle');
const { parseCreatedCursor } = await import('../lib/peopleOpsReads');

const DAY = 86_400_000;
const worker = actor(U.worker, ['hr:recruiter']);
const list = { view: 'list' as const, limit: 25, before: null, vacancyId: null, source: null, search: null };
const board = { ...list, view: 'board' as const };
const appOf = (id: string) => W.db.tables.hr_applications.find((x) => x.id === id)!;
const applicationReads = () => W.db.calls.filter((c) => c.verb === 'select' && c.table === 'hr_applications' && c.filters.includes('eq:kind=application'));
const outcomeFilters = () => applicationReads().flatMap((c) => c.filters.filter((f) => /outcome/.test(f)));

const ACCEPTED = uuid(101);
const DECLINED = uuid(102);
const HELD = uuid(103);
const WITHDRAWN = uuid(104);
const CLOSED = uuid(105);

/** An application like the world's own, with its outcome and age. */
function addApplication(id: string, outcome: string | null, daysAgo: number, over: Record<string, unknown> = {}): void {
    W.db.tables.hr_applications.push({
        ...appOf(CASE.application), id, outcome, applicant_name: `Applicant ${id.slice(-3)}`, rsi_handle: `h${id.slice(-3)}`,
        created_at: new Date(NOW - daysAgo * DAY).toISOString(), decided_at: outcome && outcome !== 'on_hold' ? new Date(NOW - DAY).toISOString() : null,
        ...over,
    });
}

beforeEach(() => {
    resetWorld();
    // The world's two open applications sit 8 (restricted) and 10 days old; these surround them.
    addApplication(ACCEPTED, 'accepted', 3);
    addApplication(DECLINED, 'declined', 5);
    addApplication(HELD, 'on_hold', 6);
    addApplication(WITHDRAWN, 'withdrawn', 12);
    addApplication(CLOSED, 'closed', 14);
});

describe("Recruitment's List: Any is every application, and the State facet narrows it in SQL", () => {
    it('Any (no state): every application, decided ones included, newest first; the read sends no outcome filter', async () => {
        W.db.calls.length = 0;
        const r = await readRecruitment(ORG, worker, list, NOW);
        expect(r.rows.map((x) => [x.id, x.outcome])).toEqual([
            [ACCEPTED, 'accepted'], [DECLINED, 'declined'], [HELD, 'on_hold'], [CASE.restrictedApp, null], [CASE.application, null],
            [WITHDRAWN, 'withdrawn'], [CLOSED, 'closed'],
        ]);
        expect(r.meta).toBeNull();
        expect(applicationReads().length).toBeGreaterThan(0);
        expect(outcomeFilters()).toEqual([]);
        // Only applications: the world's closed conduct case is no application.
        expect(r.rows.map((x) => x.id)).not.toContain(CASE.closed);
    });

    it('a null state reads as Any', async () => {
        const r = await readRecruitment(ORG, worker, { ...list, state: null }, NOW);
        expect(r.rows).toHaveLength(7);
    });

    it('open: the applications with no outcome, `outcome is null` in the read', async () => {
        W.db.calls.length = 0;
        const r = await readRecruitment(ORG, worker, { ...list, state: 'open' }, NOW);
        expect(r.rows.map((x) => x.id)).toEqual([CASE.restrictedApp, CASE.application]);
        expect(r.meta).toBeNull();
        expect(applicationReads().length).toBeGreaterThan(0);
        for (const c of applicationReads()) expect(c.filters).toContain('is:outcome=null');
        expect(outcomeFilters().every((f) => f === 'is:outcome=null')).toBe(true);
    });

    it('decided: any outcome set but on hold, `outcome not null and not on_hold` in the read', async () => {
        W.db.calls.length = 0;
        const r = await readRecruitment(ORG, worker, { ...list, state: 'decided' }, NOW);
        expect(r.rows.map((x) => [x.id, x.outcome])).toEqual([[ACCEPTED, 'accepted'], [DECLINED, 'declined'], [WITHDRAWN, 'withdrawn'], [CLOSED, 'closed']]);
        expect(r.meta).toBeNull();
        expect(applicationReads().length).toBeGreaterThan(0);
        for (const c of applicationReads()) {
            expect(c.filters).toContain('notnull:outcome');
            expect(c.filters).toContain('neq:outcome=on_hold');
            expect(c.filters.some((f) => f.startsWith('or:outcome') || f === 'is:outcome=null' || f.startsWith('eq:outcome'))).toBe(false);
        }
    });

    it('decided takes any other outcome set, with command included (the Recruitment writers refuse it as decided), never an open or held one', async () => {
        addApplication(uuid(106), 'referred_command', 4);
        const r = await readRecruitment(ORG, worker, { ...list, state: 'decided' }, NOW);
        expect(r.rows.map((x) => x.id)).toContain(uuid(106));
        expect(r.rows.some((x) => x.outcome === null || x.outcome === 'on_hold')).toBe(false);
        const open = await readRecruitment(ORG, worker, { ...list, state: 'open' }, NOW);
        expect(open.rows.map((x) => x.id)).not.toContain(uuid(106));
    });

    it('a withheld decided application is left out and counts for nothing, on Any and on Decided', async () => {
        addApplication(uuid(107), 'declined', 2, { sensitivity: 'sealed' });
        for (const state of [null, 'decided'] as const) {
            const r = await readRecruitment(ORG, worker, { ...list, state }, NOW);
            expect(r.rows.map((x) => x.id), String(state)).not.toContain(uuid(107));
            expect(r.meta, String(state)).toBeNull();
            expect(r.next, String(state)).toBeNull();
        }
    });

    it('never a case about the viewer, decided or not', async () => {
        addApplication(uuid(108), 'accepted', 2, { linked_user_id: U.worker, subject_user_id: U.worker });
        for (const state of [null, 'decided'] as const) {
            expect((await readRecruitment(ORG, worker, { ...list, state }, NOW)).rows.map((x) => x.id), String(state)).not.toContain(uuid(108));
        }
    });

    it('the decided list walks past a page by its sealed next, and the next page holds the rest', async () => {
        const first = await readRecruitment(ORG, worker, { ...list, limit: 2, state: 'decided' }, NOW);
        expect(first.rows.map((x) => x.id)).toEqual([ACCEPTED, DECLINED]);
        expect(first.next).toEqual(expect.any(String));
        expect(first.next).not.toContain(DECLINED);
        const opened = openCaseHandle({ organizationId: ORG, userId: U.worker }, 'recruitment-cursor', first.next);
        const before = parseCreatedCursor(opened);
        expect(before).toMatchObject({ id: DECLINED });
        const second = await readRecruitment(ORG, worker, { ...list, limit: 2, state: 'decided', before: before as Exclude<typeof before, 'bad' | null> }, NOW);
        expect(second.rows.map((x) => x.id)).toEqual([WITHDRAWN, CLOSED]);
        expect(second.next).toBeNull();
    });
});

describe('the board never reads a decided application', () => {
    it('whatever state it is sent, it asks for the open and held ones alone and draws no decided one', async () => {
        for (const state of [undefined, null, 'open', 'decided'] as const) {
            W.db.calls.length = 0;
            const r = await readRecruitment(ORG, worker, { ...board, state }, NOW);
            expect(r.rows.map((x) => x.id).sort(), String(state)).toEqual([HELD, CASE.restrictedApp, CASE.application].sort());
            expect(r.rows.some((x) => x.outcome !== null && x.outcome !== 'on_hold'), String(state)).toBe(false);
            expect(applicationReads().length, String(state)).toBeGreaterThan(0);
            for (const c of applicationReads()) {
                expect(c.filters, String(state)).toContain('or:outcome.is.null,outcome.eq.on_hold');
                expect(c.filters.some((f) => f === 'notnull:outcome' || f.startsWith('neq:outcome') || f === 'is:outcome=null'), String(state)).toBe(false);
            }
        }
    });

    it('oldest first, as before', async () => {
        const r = await readRecruitment(ORG, worker, board, NOW);
        expect(r.rows.map((x) => x.id)).toEqual([CASE.application, CASE.restrictedApp, HELD]);
    });

    it('held narrows the board to the held ones, as before', async () => {
        W.db.calls.length = 0;
        const r = await readRecruitment(ORG, worker, { ...board, state: 'held' }, NOW);
        expect(r.rows.map((x) => x.id)).toEqual([HELD]);
        for (const c of applicationReads()) expect(c.filters).toContain('eq:outcome=on_hold');
    });
});
