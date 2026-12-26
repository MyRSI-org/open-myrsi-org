// The performance pass, the data lane: the interviews a member leads or sits on, read from the member's own panel seats. The
// old read (kept below as it was) was led by hr_interviews with an inner embed on the panel, which scanned every org's
// interviews for each member's page. Here the two are held to one answer, to the end of the list, on rows with every reason
// to differ: unscheduled ones, ties at one instant, instants apart by microseconds, complete ones, a member seated twice,
// led and seated both, other members' seats, another org's interviews, and more seats than one answer carries.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, W, actor, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { supabase } = await import('../lib/db/common');
const { readMyInterviewRows, readWeekMyInterviews } = await import('../lib/db/peopleOpsReads/interviews');
const { parseInterviewCursor } = await import('../lib/peopleOpsReads');
const { openCaseHandle } = await import('../lib/caseHandle');
const { timeBudget } = await import('./helpers/timeBudget');

type Row = Record<string, unknown>;
interface Cursor { at: string | null; id: string }
const ME = U.panellist;

// ── The read this replaced, as it was ────────────────────────────────────────────────────────────────────────────────────

const COLS = 'id, application_id, template_id, interviewer_id, scheduled_at, completed_at, status';
const SEAT = `${COLS}, seat:hr_interview_panel!hr_interview_panel_interview_id_fkey!inner(user_id)`;
async function oldSeats(after: Cursor | null, take: number, openOnly: boolean): Promise<Row[]> {
    let lead = supabase.from('hr_interviews').select(COLS).eq('interviewer_id', ME);
    let seat = supabase.from('hr_interviews').select(SEAT).eq('seat.user_id', ME);
    if (openOnly) { lead = lead.is('completed_at', null); seat = seat.is('completed_at', null); }
    const past = after === null ? null : after.at === null
        ? `scheduled_at.not.is.null,and(scheduled_at.is.null,id.lt.${after.id})`
        : `scheduled_at.lt."${after.at}",and(scheduled_at.eq."${after.at}",id.lt.${after.id})`;
    if (past) { lead = lead.or(past); seat = seat.or(past); }
    const [a, b] = await Promise.all([lead, seat].map((q) => q.order('scheduled_at', { ascending: false, nullsFirst: true }).order('id', { ascending: false }).limit(take)));
    const byId = new Map<string, Row>();
    for (const r of [...((a.data ?? []) as unknown as Row[]), ...((b.data ?? []) as unknown as Row[])]) byId.set(String(r.id), r);
    const t = (v: unknown) => instant(String(v));
    return [...byId.values()].sort((x, y) => {
        if (x.scheduled_at === null || y.scheduled_at === null) {
            if (x.scheduled_at !== y.scheduled_at) return x.scheduled_at === null ? -1 : 1;
        } else if (t(x.scheduled_at) !== t(y.scheduled_at)) return t(y.scheduled_at) - t(x.scheduled_at);
        return String(x.id) < String(y.id) ? 1 : -1;
    }).slice(0, take);
}
/** Microseconds, as the database compares an instant. */
const instant = (iso: string): number => Date.parse(iso) * 1000 + Number((/\.\d{3}(\d{1,3})/.exec(iso)?.[1] ?? '').padEnd(3, '0'));

/** Every row of the old read to its end, a window at a time as the page's scan reads it. */
async function oldToTheEnd(openOnly: boolean, take = 101): Promise<Row[]> {
    const out: Row[] = [];
    let after: Cursor | null = null;
    for (;;) {
        const rows = await oldSeats(after, take, openOnly);
        out.push(...rows);
        if (rows.length < take) return out;
        const last = rows[rows.length - 1];
        after = { at: (last.scheduled_at as string | null) ?? null, id: String(last.id) };
    }
}

/** Every page of Mine to its end: the ids in order, and nothing twice. */
async function mineToTheEnd(limit: number, openOnly = false): Promise<string[]> {
    const out: string[] = [];
    let after: Cursor | null = null;
    for (let i = 0; i < 200; i++) {
        const page = await readMyInterviewRows(ORG, actor(ME, []), { limit, after: after as never, openOnly });
        out.push(...page.rows.map((r) => r.id));
        if (!page.next) return out;
        const raw = openCaseHandle({ organizationId: ORG, userId: ME }, 'interviews-cursor', page.next);
        after = parseInterviewCursor(raw) as never;
    }
    throw new Error('never ended');
}

// ── The rows ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const iv = (n: number, over: Row): Row => ({
    id: uuid(n), application_id: CASE.application, template_id: null, interviewer_id: U.owner, scheduled_at: null, completed_at: null, status: 'Scheduled',
    final_score: 9, overall_notes: 'never on a row', ...over,
});
/** One of forty instants, some apart by microseconds only, so ties and near ties fall on every page boundary. */
const slot = (n: number): string | null => {
    if (n % 13 === 0) return null;
    const k = n % 40;
    const micro = k % 4 === 0 ? `.00000${1 + (n % 3)}` : '';
    return `2026-11-${String(1 + (k % 28)).padStart(2, '0')}T${String(k % 24).padStart(2, '0')}:00:00${micro}+00:00`;
};

function seed(count: number): void {
    let seat = 0;
    for (let n = 1; n <= count; n++) {
        const led = n % 10 === 0;
        W.db.tables.hr_interviews.push(iv(1000 + n, {
            scheduled_at: slot(n),
            completed_at: n % 6 === 0 ? '2026-11-20T10:00:00+00:00' : null,
            interviewer_id: led ? ME : U.owner,
            // Another org's interview the member sits on: never a row of theirs here.
            application_id: n % 17 === 0 ? CASE.foreign : CASE.application,
        }));
        // Not seated on every fifth of them; led and seated both on some; somebody else's seat on others.
        if (n % 5 !== 0 || n % 30 === 0) W.db.tables.hr_interview_panel.push({ id: ++seat, interview_id: uuid(1000 + n), user_id: ME, created_at: `2026-10-0${1 + (n % 7)}T00:00:00+00:00` });
        if (n % 4 === 0) W.db.tables.hr_interview_panel.push({ id: ++seat, interview_id: uuid(1000 + n), user_id: U.other, created_at: '2026-10-09T00:00:00+00:00' });
        // Seated twice on the same interview (no unique forbids it): one row.
        if (n % 50 === 0) W.db.tables.hr_interview_panel.push({ id: ++seat, interview_id: uuid(1000 + n), user_id: ME, created_at: '2026-10-09T00:00:00+00:00' });
    }
}
const readable = (rows: Row[]): string[] => rows.filter((r) => r.application_id !== CASE.foreign).map((r) => String(r.id));
const seatReads = () => W.db.selects('hr_interview_panel').filter((c) => (c.columns ?? '').includes('interview:'));

beforeEach(() => { resetWorld(); });

describe('Mine: the interviews a member leads or sits on', () => {
    it.each([[60, 7, false], [60, 7, true], [400, 25, false], [400, 100, true]] as const)('%i interviews, %i a page, open only %s: the old read\'s rows, in its order, to the end', async (count, limit, openOnly) => {
        seed(count);
        const old = readable(await oldToTheEnd(openOnly));
        expect(old.length).toBeGreaterThan(count / 3);
        expect(await mineToTheEnd(limit, openOnly)).toEqual(old);
    }, timeBudget(30_000));

    it('more seats than one answer carries (1,000), or than the server gives at once: every one, once', async () => {
        seed(1600);
        const mine = W.db.tables.hr_interview_panel.filter((r) => r.user_id === ME).length;
        expect(mine).toBeGreaterThan(1200);
        const first = await readMyInterviewRows(ORG, actor(ME, []), { limit: 100 });
        expect(first.rows.map((r) => r.id)).toEqual(readable(await oldSeats(null, 400, false)).slice(0, 100));
        // Two pages of seats and their recount, once, however many windows the page scanned.
        expect(seatReads().map((c) => c.head)).toEqual([false, false, true]);
        W.db.maxRows = 120;
        const cut = await readMyInterviewRows(ORG, actor(ME, []), { limit: 10 });
        expect(cut.rows.map((r) => r.id)).toEqual(first.rows.slice(0, 10).map((r) => r.id));
    }, timeBudget(30_000));

    it('is driven from the member\'s seats: no read of hr_interviews names the panel, and each is the member\'s own leads', async () => {
        seed(60);
        await readMyInterviewRows(ORG, actor(ME, []), { limit: 25 });
        expect(W.db.selects('hr_interviews').length).toBeGreaterThan(0);
        for (const c of W.db.selects('hr_interviews')) {
            expect(c.filters).toContain(`eq:interviewer_id=${ME}`);
            expect(c.columns).not.toContain('hr_interview_panel');
        }
        expect(seatReads().length).toBe(1);
        expect(seatReads()[0].filters).toContain(`eq:user_id=${ME}`);
    });

    it('reads the seats once however many windows the page scans past refused ones', async () => {
        seed(60);
        // Every seat but the last few is another org's: each window is refused and the page reads on.
        for (const r of W.db.tables.hr_interviews) if (Number(String(r.id).slice(-4)) < 1055) r.application_id = CASE.foreign;
        await readMyInterviewRows(ORG, actor(ME, []), { limit: 10 });
        expect(W.db.selects('hr_interviews').length).toBeGreaterThan(1);
        expect(seatReads().length).toBe(1);
    });

    it('a seat taken away while the page is read is never a row, and a seat read that fails throws', async () => {
        W.db.tables.hr_interviews.push(iv(1, { scheduled_at: '2026-11-02T10:00:00+00:00' }), iv(2, { scheduled_at: '2026-11-03T10:00:00+00:00' }));
        for (const n of [1, 2]) W.db.tables.hr_interview_panel.push({ id: n, interview_id: uuid(n), user_id: ME, created_at: '2026-10-01T00:00:00+00:00' });
        W.db.fail = (c) => {
            // The seat goes after the seats were read and before each is checked again.
            if (c.table === 'hr_interview_panel' && !(c.columns ?? '').includes('interview:')) W.db.tables.hr_interview_panel = W.db.tables.hr_interview_panel.filter((r) => r.id !== 2);
            return null;
        };
        expect((await readMyInterviewRows(ORG, actor(ME, []))).rows.map((r) => r.id)).toEqual([uuid(1)]);
        W.db.fail = (c) => (c.table === 'hr_interview_panel' ? { code: 'XX000', message: 'down' } : null);
        await expect(readMyInterviewRows(ORG, actor(ME, []))).rejects.toThrow();
    });
});

describe("the week's Mine", () => {
    it.each([['2026-11-01T00:00:00.000Z', '2026-11-08T00:00:00.000Z'], ['2026-11-08T00:00:00.000Z', '2026-11-15T00:00:00.000Z'], ['2027-01-04T00:00:00.000Z', '2027-01-11T00:00:00.000Z']])('%s: exactly the old read\'s rows whose slot falls in it, the earliest first', async (from, to) => {
        seed(400);
        const inside = (r: Row) => typeof r.scheduled_at === 'string' && instant(r.scheduled_at) >= instant(from) && instant(r.scheduled_at) < instant(to);
        const want = readable((await oldToTheEnd(false)).filter(inside)
            .sort((a, b) => instant(String(a.scheduled_at)) - instant(String(b.scheduled_at)) || (String(a.id) < String(b.id) ? -1 : 1)));
        W.db.calls.length = 0;
        const week = await readWeekMyInterviews(ORG, actor(ME, []), { from, to, cap: 999 });
        expect(week.rows.map((r) => r.id)).toEqual(want);
        expect([week.more, week.partial]).toEqual([false, false]);
        // Only the week's seats are read, and no interview through the panel's embed.
        expect(seatReads().length).toBe(1);
        expect(seatReads()[0].filters).toEqual(expect.arrayContaining(['gte:interview.scheduled_at', 'lt:interview.scheduled_at']));
        expect(W.db.selects('hr_interviews').every((c) => c.filters.includes(`eq:interviewer_id=${ME}`))).toBe(true);
    }, timeBudget(30_000));

    it('a cap cuts the earliest first and says there is more', async () => {
        seed(400);
        const ask = { from: '2026-11-01T00:00:00.000Z', to: '2026-11-15T00:00:00.000Z' };
        const all = await readWeekMyInterviews(ORG, actor(ME, []), { ...ask, cap: 999 });
        const cut = await readWeekMyInterviews(ORG, actor(ME, []), { ...ask, cap: 5 });
        expect(cut.rows).toEqual(all.rows.slice(0, 5));
        expect(cut.more).toBe(true);
        // The first eight refused: the page reads on past them, and is the next five all the same.
        const refused = new Set(all.rows.slice(0, 8).map((r) => r.id));
        for (const r of W.db.tables.hr_interviews) if (refused.has(String(r.id))) r.application_id = CASE.foreign;
        const past = await readWeekMyInterviews(ORG, actor(ME, []), { ...ask, cap: 5 });
        expect(past.rows).toEqual(all.rows.slice(8, 13));
        expect([past.more, past.partial]).toEqual([true, false]);
    }, timeBudget(30_000));
});
