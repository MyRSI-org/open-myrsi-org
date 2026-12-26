import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb, type Row } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, PEER, CLIENT_ROLE, VIEWERS, viewerOf, seedRecordOrg } from './fixtures/personnelRecordSeed';
import type { PersonnelRecord, RecordCursor, RecordHistorySection, User } from '../types';

// =============================================================================
// The member record's operations and requests: the took-part rule and the pages
// =============================================================================
// The REAL reader (lib/db/memberRecord.ts) over the PostgREST-shaped fake, which evaluates logic
// trees under SQL's three-valued logic, the `me.or` embed filter, the computed field
// operation_ran_at and timestamps as timestamptz. Kestrel.
//   - An operation counts when it is Concluded and the member's roster row is a present mark
//     (Attended, Late), or else neither a miss (No Show, Excused) nor a declined RSVP (a present mark
//     wins over a declined RSVP). A request counts when it is completed (Success, Failed, Game error)
//     and closed. One rule for the number, the first page and every page.
//   - The history pages back to its end, keyset on (run date | close time, id), under the
//     record's own gates; `next` null only when the viewer's list is complete.
// Every expectation below is computed by an oracle written here, independently of the reader.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    opsOn: true as boolean | null,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async (_org: string, key: string) => (key === 'operations' ? h.opsOn : true),
}));

const { getPersonnelRecord, getPersonnelHistoryPage } = await import('../lib/db/memberRecord');
const { USER_SELECT_QUERY } = await import('../lib/db/users');
const { viewerCanSeeOperation } = await import('../lib/opVisibility');
const config = await import('../lib/memberRecordConfig');

const CTX = { clientRoleId: CLIENT_ROLE };

// ── the oracle (independent of the reader and of PostgREST) ────────────────────────────────────────
const present = (a: unknown) => typeof a === 'string' && /^(attended|late)$/i.test(a);
const miss = (a: unknown) => typeof a === 'string' && (/^no.*show$/is.test(a) || /^excused$/i.test(a));
const declined = (r: unknown) => typeof r === 'string' && /^declined$/i.test(r);
/** present, or (not a miss and not declined); Concluded only. */
const tookPart = (status: unknown, rsvp: unknown, att: unknown) => status === 'Concluded' && (present(att) || (!miss(att) && !declined(rsvp)));
const ranAt = (o: Row) => (o.active_start_time ?? o.scheduled_start ?? o.active_end_time ?? o.created_at) as string;

/** An operation id as Postgres stores one (lower-case uuid), ordered like `n`. */
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
/** A request id as generateRequestId makes one, ordered like `n`. */
const srId = (n: number) => `SR-${n.toString(36).toUpperCase().padStart(6, '0')}`;
/** A timestamp as PostgREST emits one: +00:00, microseconds, trailing fractional zeros trimmed. */
function pgTs(baseSecondsIso: string, micros: number): string {
    const frac = String(micros).padStart(6, '0').replace(/0+$/, '');
    return `${baseSecondsIso}${frac ? `.${frac}` : ''}+00:00`;
}
/** A timestamp's microseconds since the epoch, parsed here (never through a Date round-trip of the fraction). */
function micros(ts: string): number {
    const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(ts);
    if (!m) throw new Error(`not a timestamp: ${ts}`);
    return Date.parse(`${m[1]}${m[3]}`) * 1000 + Number((m[2] ?? '').padEnd(6, '0'));
}
/** SQL's order: (at desc, id desc), `at` as a timestamp. */
const byAtThenId = (a: { at: string; id: string }, b: { at: string; id: string }) => {
    const d = micros(b.at) - micros(a.at);
    return d !== 0 ? d : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
};

const wire = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

async function record(viewer: User): Promise<PersonnelRecord> {
    const rec = await getPersonnelRecord(ORG, SUBJECT, viewer, CTX);
    if (!rec) throw new Error('expected a record');
    return wire(rec);
}

/** The first page from the record, then every older page, to the end; each cursor must advance. */
async function walk(section: RecordHistorySection, viewer: User) {
    const rec = await record(viewer);
    const first = section === 'operations' ? rec.operations : rec.requests;
    if (!first || first.state !== 'ok' || !first.data) throw new Error(`${section}: no first page`);
    const pages: Array<{ ids: string[]; next: RecordCursor | null }> = [];
    let next = (section === 'operations' ? rec.operationsNext : rec.requestsNext) ?? null;
    if ((section === 'operations' ? rec.operationsNext : rec.requestsNext) === undefined) throw new Error(`${section}: no cursor key`);
    const rows = [...first.data] as Array<{ id: string; at: string }>;
    pages.push({ ids: first.data.map((r) => r.id), next });
    let guard = 0;
    while (next) {
        const asked: RecordCursor = next;
        const out = wire(await getPersonnelHistoryPage(ORG, SUBJECT, viewer, section, asked, CTX));
        if (out.kind !== 'page' || out.page.state !== 'ok') throw new Error(`${section}: page ${JSON.stringify(out)}`);
        rows.push(...(out.page.data.rows as Array<{ id: string; at: string }>));
        next = out.page.data.next;
        pages.push({ ids: out.page.data.rows.map((r) => r.id), next });
        if (next && next.before === asked.before && next.beforeId === asked.beforeId) throw new Error('the cursor did not advance');
        if (++guard > 100) throw new Error('no end');
    }
    const count = section === 'operations' ? rec.counts.operations : rec.counts.requests;
    return { rec, rows, pages, count: count && count.state === 'ok' ? count.data : null };
}

const opRow = (i: number, over: Row = {}): Row => ({
    id: uuid(i), organization_id: ORG, name: `Sortie ${i}`, status: 'Concluded',
    created_at: pgTs('2026-01-01T00:00:00', i), owner_id: 1, clearance_level: 0, ...over,
});
const part = (opId: string, over: Row = {}): Row => ({ operation_id: opId, user_id: SUBJECT, role_requested: null, rsvp_status: null, attendance_status: 'Registered', ...over });

function setOps(ops: Row[], parts: Row[], markers: Row[] = []): void {
    h.db.state.tables.operations = ops;
    h.db.state.tables.operation_participants = parts;
    h.db.state.tables.operation_limiting_markers = markers;
}

/** The ops the oracle says this viewer lists: took part, visible (viewerCanSeeOperation), run date desc, id desc. */
function oracleOps(viewer: User): string[] {
    const t = h.db.state.tables;
    return t.operations
        .filter((o) => o.organization_id === ORG)
        .filter((o) => {
            const p = t.operation_participants.find((x) => x.operation_id === o.id && x.user_id === SUBJECT);
            return !!p && tookPart(o.status, p.rsvp_status, p.attendance_status);
        })
        .filter((o) => viewerCanSeeOperation({
            ownerId: o.owner_id as number,
            clearanceLevel: o.clearance_level as number | null,
            limitingMarkers: t.operation_limiting_markers.filter((m) => m.operation_id === o.id).map((m) => ({ id: m.marker_id as number })),
        }, viewer))
        .map((o) => ({ id: o.id as string, at: ranAt(o) }))
        .sort(byAtThenId)
        .map((o) => o.id);
}
const last = <T>(xs: T[]): T | undefined => xs[xs.length - 1];

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    h.opsOn = true;
});

describe('the took-part rule', () => {
    const STATUSES = ['Concluded', 'Planning', 'Scheduled', 'Active'];
    const RSVPS = ['Declined', 'DECLINED', 'declined', 'Tentative', 'Accepted', 'Pending', null];
    const MARKS = ['No Show', 'no-show', 'NoShow', 'Excused', 'EXCUSED', 'Late', 'LATE', 'Attended', 'Registered', 'Pending', null];

    function seedMatrix(): void {
        const ops: Row[] = [];
        const parts: Row[] = [];
        let i = 0;
        for (const status of STATUSES) {
            for (const rsvp of RSVPS) {
                for (const mark of MARKS) {
                    i += 1;
                    // Every fifth op is the peer's own (the owner leg), so both legs carry the rule.
                    ops.push(opRow(i, { status, owner_id: i % 5 === 0 ? PEER : 1 }));
                    parts.push(part(uuid(i), { rsvp_status: rsvp, attendance_status: mark }));
                }
            }
        }
        setOps(ops, parts);
    }

    it('the count and every page are exactly the rule\'s set — for the bypass viewer, the two-leg peer and the member', async () => {
        seedMatrix();
        for (const row of [VIEWERS.dispatcher(), VIEWERS.peer(), VIEWERS.self()]) {
            const viewer = viewerOf(row);
            const expected = oracleOps(viewer);
            // 7 RSVPs × 3 present marks, plus 4 non-declined RSVPs × 3 neither-present-nor-miss marks.
            expect(expected, `viewer ${viewer.id}`).toHaveLength(33);
            const got = await walk('operations', viewer);
            expect(got.rows.map((r) => r.id), `viewer ${viewer.id}`).toEqual(expected);
            expect(got.count, `viewer ${viewer.id}`).toBe(expected.length);
            expect(last(got.pages)?.next, `viewer ${viewer.id}`).toBeNull();
        }
    });

    it.each([
        ['a declined RSVP with an Attended mark counts (a present mark wins, O2)', 'Concluded', 'Declined', 'Attended', true],
        ['a declined RSVP with a Late mark counts (any case)', 'Concluded', 'DECLINED', 'late', true],
        ['a declined RSVP with no present mark does not', 'Concluded', 'Declined', 'Registered', false],
        ['a declined RSVP with no mark at all does not', 'Concluded', 'declined', null, false],
        ['No Show does not, whatever the RSVP', 'Concluded', 'Accepted', 'No Show', false],
        ['no-show (any spelling) does not', 'Concluded', null, 'no-show', false],
        ['an excused absence is a miss (R-F3-1)', 'Concluded', 'Accepted', 'Excused', false],
        ['no answer and no mark counts (R-F3-7)', 'Concluded', null, null, true],
        ['Tentative + Registered counts', 'Concluded', 'Tentative', 'Registered', true],
        ['an unfinished op never counts, even Attended', 'Active', 'Accepted', 'Attended', false],
        ['a Planning op never counts', 'Planning', null, null, false],
    ] as const)('%s', async (_label, status, rsvp, mark, counts) => {
        setOps([opRow(1, { status })], [part(uuid(1), { rsvp_status: rsvp, attendance_status: mark })]);
        const got = await walk('operations', viewerOf(VIEWERS.dispatcher()));
        expect(got.rows.map((r) => r.id)).toEqual(counts ? [uuid(1)] : []);
        expect(got.count).toBe(counts ? 1 : 0);
    });

    it('the record never carries an RSVP or an attendance word, and no operations select names either column', async () => {
        seedMatrix();
        const viewer = viewerOf(VIEWERS.peer());
        const got = await walk('operations', viewer);
        const pagesJson = JSON.stringify({ rec: got.rec, rows: got.rows });
        for (const word of [/declined/i, /no[ -]?show/i, /excused/i, /attended/i, /tentative/i, /registered/i]) {
            expect(pagesJson).not.toMatch(word);
        }
        const opReads = h.db.state.requests.filter((r) => r.table === 'operations');
        expect(opReads.length).toBeGreaterThan(2);
        for (const r of opReads) {
            expect(r.select).not.toMatch(/rsvp_status|attendance_status/);
            // Every operations read carries the ONE took-part tree on the roster embed: the string
            // proven on real PostgREST 12.2–16.4 over Postgres 17 and 18. A change to it needs that
            // proof again.
            expect(r.calls).toContainEqual(['or',
                'attendance_status.ilike.attended,attendance_status.ilike.late,and(or(attendance_status.is.null,and(attendance_status.not.ilike.no*show,attendance_status.not.ilike.excused)),or(rsvp_status.is.null,rsvp_status.not.ilike.declined))',
                { referencedTable: 'me' }]);
            expect(r.calls).toContainEqual(['eq', 'status', 'Concluded']);
        }
    });

    it('the patterns interpolated into the filter are constants of [a-z*] only', () => {
        for (const p of [...config.RECORD_OP_PRESENT_ATTENDANCE, ...config.RECORD_OP_ABSENT_ATTENDANCE, ...config.RECORD_OP_DECLINED_RSVP]) {
            expect(p).toMatch(/^[a-z*]+$/);
        }
        expect(Object.isFrozen(config.RECORD_OP_ABSENT_ATTENDANCE)).toBe(true);
        expect([...config.RECORD_REQUEST_STATUSES].sort()).toEqual(['Failed', 'GameError', 'Success']);
    });
});

describe('the differential: the rule AND the viewer\'s visibility, six viewer shapes, paged to exhaustion', () => {
    it('every page together = the oracle, the count = its length, next null on the last', async () => {
        const STATUSES = ['Concluded', 'Concluded', 'Concluded', 'Active', 'Scheduled'];
        const RSVPS = [null, 'Declined', 'Accepted', 'Tentative', 'declined', 'Pending'];
        const MARKS = [null, 'Attended', 'No Show', 'Registered', 'Late', 'Excused', 'Pending', 'no-show'];
        const ops: Row[] = [];
        const markers: Row[] = [];
        for (let i = 1; i <= 240; i += 1) {
            // Every COALESCE branch, in tie groups of three.
            const when = pgTs('2026-05-01T00:00:00', Math.floor(i / 3) * 7);
            const branch = i % 4 === 0 ? { active_start_time: when } : i % 4 === 1 ? { scheduled_start: when } : i % 4 === 2 ? { active_end_time: when } : { created_at: when };
            ops.push(opRow(i, {
                status: STATUSES[i % STATUSES.length],
                clearance_level: i % 11 === 0 ? null : [0, 2, 5][i % 3],
                owner_id: i % 8 === 0 ? PEER : 1,
                created_at: '2025-01-01T00:00:00+00:00',
                ...branch,
            }));
            if (i % 6 === 0) markers.push({ operation_id: uuid(i), marker_id: 3 });
            if (i % 10 === 0) markers.push({ operation_id: uuid(i), marker_id: 9 });
        }
        setOps(ops, ops.map((o, k) => part(o.id as string, { rsvp_status: RSVPS[k % RSVPS.length], attendance_status: MARKS[(k * 5) % MARKS.length] })), markers);
        const viewers = [VIEWERS.peer(), VIEWERS.hr(), VIEWERS.dispatcher(), VIEWERS.self(), { ...VIEWERS.peer(), limiting_markers: [] }, { ...VIEWERS.peer(), clearance_level: null }];
        const sizes = new Set<number>();
        for (const row of viewers) {
            const viewer = viewerOf(row);
            const expected = oracleOps(viewer);
            sizes.add(expected.length);
            const got = await walk('operations', viewer);
            expect(got.rows.map((r) => r.id), `viewer ${viewer.id}`).toEqual(expected);
            expect(got.count, `viewer ${viewer.id}`).toBe(expected.length);
            expect(last(got.pages)?.next, `viewer ${viewer.id}`).toBeNull();
            expect(got.pages.slice(0, -1).every((p) => p.ids.length === 25 && p.next !== null), `viewer ${viewer.id}`).toBe(true);
        }
        // The shapes differ, and more than one page is walked (the data exercises the gates).
        expect(sizes.size).toBeGreaterThan(2);
        expect(Math.max(...sizes)).toBeGreaterThan(50);
    });
});

describe('the run date: went live, else scheduled, else concluded, else filed', () => {
    it('orders and dates the rows by it, never by when the op was filed', async () => {
        setOps([
            // filed Jan, went live Jun (and was scheduled and concluded too: live wins)
            opRow(1, { created_at: '2026-01-01T00:00:00+00:00', active_start_time: '2026-06-01T10:00:00+00:00', scheduled_start: '2026-05-20T00:00:00+00:00', active_end_time: '2026-06-01T12:00:00+00:00' }),
            // filed Feb, scheduled May, never went live
            opRow(2, { created_at: '2026-02-01T00:00:00+00:00', scheduled_start: '2026-05-01T09:00:00+00:00' }),
            // filed Mar, concluded Apr with no start or schedule
            opRow(3, { created_at: '2026-03-01T00:00:00+00:00', active_end_time: '2026-04-01T08:00:00+00:00' }),
            // filed Jul, nothing else
            opRow(4, { created_at: '2026-07-01T00:00:00+00:00' }),
        ], [1, 2, 3, 4].map((i) => part(uuid(i))));
        const rec = await record(viewerOf(VIEWERS.dispatcher()));
        if (!rec.operations || rec.operations.state !== 'ok') throw new Error('operations unavailable');
        expect(rec.operations.data.map((o) => [o.id, o.at])).toEqual([
            [uuid(4), '2026-07-01T00:00:00+00:00'],
            [uuid(1), '2026-06-01T10:00:00+00:00'],
            [uuid(2), '2026-05-01T09:00:00+00:00'],
            [uuid(3), '2026-04-01T08:00:00+00:00'],
        ]);
        expect(rec.operationsNext).toBeNull();
        // The rows ride through the computed field, on the parent, ordered by it.
        const reads = h.db.state.requests.filter((r) => r.table === 'operations' && !r.head);
        expect(reads.every((r) => r.select.includes('ran_at:operation_ran_at') && r.orders[0]?.col === 'operation_ran_at' && r.orders[0]?.ascending === false)).toBe(true);
    });
});

describe('the pages: keyset on (run date, id), to the end', () => {
    /**
     * 60 ops the peer may open, in tie groups of 7 on the run date (so ties straddle both page
     * boundaries), group times a few microseconds apart in PostgREST's trimmed form (.1, .10001, …),
     * every third op the peer's own: the owned and gated legs interleave inside every tie.
     */
    function seedSixty(n = 60): void {
        const ops: Row[] = [];
        for (let i = 1; i <= n; i += 1) {
            const group = Math.floor((i - 1) / 7);
            ops.push(opRow(i, {
                created_at: '2025-01-01T00:00:00+00:00',
                active_start_time: pgTs('2026-03-01T10:00:00', 100000 + group * 10),
                owner_id: i % 3 === 0 ? PEER : 1,
                clearance_level: i % 3 === 0 ? 9 : 2,
            }));
        }
        setOps(ops, ops.map((o) => part(o.id as string)));
    }

    it('the peer\'s two legs: 25 + 25 + 10, in SQL\'s order, no row twice, none skipped; the count agrees', async () => {
        seedSixty();
        const viewer = viewerOf(VIEWERS.peer());
        const expected = oracleOps(viewer);
        expect(expected).toHaveLength(60);
        const got = await walk('operations', viewer);
        expect(got.pages.map((p) => p.ids.length)).toEqual([25, 25, 10]);
        expect(got.rows.map((r) => r.id)).toEqual(expected);
        expect(new Set(got.rows.map((r) => r.id)).size).toBe(60);
        expect(got.count).toBe(60);
        expect(got.pages.map((p) => p.next === null)).toEqual([false, false, true]);
        // Each cursor is the page's last row, its `at` exactly as emitted.
        expect(got.pages[0].next).toEqual({ before: got.rows[24].at, beforeId: got.rows[24].id });
    });

    it('the bypass viewer (one leg) walks the same list', async () => {
        seedSixty();
        const viewer = viewerOf(VIEWERS.dispatcher());
        const got = await walk('operations', viewer);
        expect(got.rows.map((r) => r.id)).toEqual(oracleOps(viewer));
        expect(got.count).toBe(60);
    });

    it('a list the page size divides exactly: the last page is full and its next is null (N+1, never a guess)', async () => {
        seedSixty(50);
        const got = await walk('operations', viewerOf(VIEWERS.peer()));
        expect(got.pages.map((p) => [p.ids.length, p.next === null])).toEqual([[25, false], [25, true]]);
        expect(got.count).toBe(50);
    });

    it('twenty-five exactly: the record says complete, and no page is ever asked', async () => {
        seedSixty(25);
        const rec = await record(viewerOf(VIEWERS.peer()));
        expect(rec.operations?.state === 'ok' && rec.operations.data).toHaveLength(25);
        expect(rec.operationsNext).toBeNull();
    });

    it('the two-leg merge orders by the instant, not the text: an offset other than +00:00 still sorts as Postgres does', async () => {
        setOps([
            // The peer's own (the owned leg): 11:30 at +01:00 is 10:30 UTC.
            opRow(1, { active_start_time: '2026-01-05T11:30:00+01:00', owner_id: PEER, clearance_level: 9 }),
            // The gated leg: 10:45 UTC, the later of the two, though its text sorts first.
            opRow(2, { active_start_time: '2026-01-05T10:45:00+00:00' }),
        ], [part(uuid(1)), part(uuid(2))]);
        const rec = await record(viewerOf(VIEWERS.peer()));
        expect(rec.operations?.state === 'ok' && rec.operations.data.map((o) => [o.id, o.at])).toEqual([
            [uuid(2), '2026-01-05T10:45:00+00:00'],
            [uuid(1), '2026-01-05T11:30:00+01:00'],
        ]);
    });

    it('a sub-millisecond tie orders by the microseconds, across the legs', async () => {
        setOps([
            opRow(1, { active_start_time: '2026-01-05T10:00:00.123456+00:00', owner_id: PEER, clearance_level: 9 }),
            opRow(2, { active_start_time: '2026-01-05T10:00:00.123457+00:00' }),
            opRow(3, { active_start_time: '2026-01-05T10:00:00.5+00:00', owner_id: PEER }),
            opRow(4, { active_start_time: '2026-01-05T10:00:00+00:00' }),
        ], [1, 2, 3, 4].map((i) => part(uuid(i))));
        const rec = await record(viewerOf(VIEWERS.peer()));
        expect(rec.operations?.state === 'ok' && rec.operations.data.map((o) => o.id)).toEqual([uuid(3), uuid(2), uuid(1), uuid(4)]);
    });
});

describe('a hidden operation is never an oracle', () => {
    const at = (minute: number) => `2026-02-01T10:${String(minute).padStart(2, '0')}:00+00:00`;
    /**
     * 30 visible ops two minutes apart (the 25th, the first page's last row, at 10:10; the 26th at
     * 10:08). H carries a marker the peer lacks and runs at 10:09, between them. K is over the peer's
     * clearance and ties the 25th at 10:10 with a lower id: visible, it would open page two.
     */
    function seedWithHidden(withHidden: boolean): { hidden: Row; tied: Row; ops: Row[] } {
        const ops = Array.from({ length: 30 }, (_, k) => opRow(101 + k, { active_start_time: at(58 - 2 * k) }));
        const hidden = opRow(900, { active_start_time: at(9) });
        const tied = opRow(50, { active_start_time: at(10), clearance_level: 5 });
        const all = withHidden ? [...ops, hidden, tied] : ops;
        setOps(all, all.map((o) => part(o.id as string)), withHidden ? [{ operation_id: hidden.id, marker_id: 9 }] : []);
        return { hidden, tied, ops };
    }

    it('from every cursor, its own included: never returned; the count and every next are the same with and without them', async () => {
        const viewer = viewerOf(VIEWERS.peer());
        seedWithHidden(false);
        const clean = await walk('operations', viewer);
        const { hidden: hiddenOp, tied: tiedOp, ops } = seedWithHidden(true);
        const hiddenIds = [hiddenOp.id, tiedOp.id];
        // They sit inside the list's span, at the first page's boundary.
        expect(ranAt(ops[24]) === ranAt(tiedOp) && ranAt(hiddenOp) < ranAt(ops[24]) && ranAt(hiddenOp) > ranAt(ops[25])).toBe(true);
        const dirty = await walk('operations', viewer);
        expect(dirty.rows.map((r) => r.id)).toEqual(clean.rows.map((r) => r.id));
        expect(dirty.rows.some((r) => hiddenIds.includes(r.id))).toBe(false);
        expect(dirty.pages.map((p) => p.next)).toEqual(clean.pages.map((p) => p.next));
        expect(dirty.count).toBe(30);
        // A cursor naming a hidden op itself is only a comparison: strictly older visible rows, never the op.
        for (const op of [hiddenOp, tiedOp]) {
            const out = wire(await getPersonnelHistoryPage(ORG, SUBJECT, viewer, 'operations', { before: ranAt(op), beforeId: op.id as string }, CTX));
            if (out.kind !== 'page' || out.page.state !== 'ok') throw new Error('expected a page');
            expect(out.page.data.rows.some((r) => hiddenIds.includes(r.id))).toBe(false);
            const older = clean.rows.filter((r) => r.at < ranAt(op) || (r.at === ranAt(op) && r.id < (op.id as string))).map((r) => r.id);
            expect(out.page.data.rows.map((r) => r.id)).toEqual(older.slice(0, 25));
        }
    });
});

describe('requests: completed and closed, dated by the close, paged to the end', () => {
    const STATUSES = ['Submitted', 'Triaged', 'Accepted', 'In-Progress', 'Success', 'Failed', 'Cancelled', 'Refused', 'Aborted', 'GameError'];

    function seedRequests(): string[] {
        const reqs: Row[] = [];
        const responders: Row[] = [];
        for (let i = 1; i <= 200; i += 1) {
            const status = STATUSES[i % STATUSES.length];
            // Ties in fours on the close time; every seventh row never got one.
            const closed = i % 7 === 0 ? null : pgTs('2026-04-01T08:00:00', Math.floor(i / 4) * 3);
            reqs.push({ id: srId(1000 + i), organization_id: ORG, service_type: 'Rescue', status, updated_at: '2026-09-27T00:00:00+00:00', closed_at: closed, location: 'LOC-SECRET', client_id: 50, client_rating: 4 });
            responders.push({ request_id: srId(1000 + i), user_id: SUBJECT, created_at: '2026-04-01T00:00:00+00:00' });
        }
        // Another org's completed request the member answered, and one here they did not.
        reqs.push({ id: srId(5000), organization_id: 'org-2', service_type: 'Rescue', status: 'Success', updated_at: '2026-04-02T00:00:00+00:00', closed_at: '2026-04-02T00:00:00+00:00' });
        responders.push({ request_id: srId(5000), user_id: SUBJECT, created_at: '2026-04-01T00:00:00+00:00' });
        reqs.push({ id: srId(5001), organization_id: ORG, service_type: 'Rescue', status: 'Success', updated_at: '2026-04-02T00:00:00+00:00', closed_at: '2026-04-02T00:00:00+00:00' });
        responders.push({ request_id: srId(5001), user_id: PEER, created_at: '2026-04-01T00:00:00+00:00' });
        h.db.state.tables.service_requests = reqs;
        h.db.state.tables.request_responders = responders;
        return reqs
            .filter((r) => r.organization_id === ORG && ['Success', 'Failed', 'GameError'].includes(r.status as string) && r.closed_at !== null)
            .filter((r) => responders.some((x) => x.request_id === r.id && x.user_id === SUBJECT))
            .map((r) => ({ id: r.id as string, at: r.closed_at as string }))
            .sort(byAtThenId)
            .map((r) => r.id);
    }

    it('the member walks exactly the completed, closed ones, newest close first; the count agrees', async () => {
        const expected = seedRequests();
        expect(expected.length).toBeGreaterThan(25);
        const got = await walk('requests', viewerOf(VIEWERS.self()));
        expect(got.rows.map((r) => r.id)).toEqual(expected);
        expect(got.count).toBe(expected.length);
        expect(last(got.pages)?.next).toBeNull();
        // Dated by the close, not the last edit.
        expect(got.rows.every((r) => r.at.startsWith('2026-04-01T08:00:00'))).toBe(true);
    });

    it('a board reader walks the same list; a count-only viewer\'s number is the member\'s', async () => {
        const expected = seedRequests();
        const board = await walk('requests', viewerOf(VIEWERS.dispatcher()));
        expect(board.rows.map((r) => r.id)).toEqual(expected);
        const countOnly = await record(viewerOf(VIEWERS.rosterOnly()));
        expect(countOnly.counts.requests).toEqual({ state: 'ok', data: expected.length });
        expect(countOnly.requests).toEqual({ state: 'ok', data: null });
        expect(countOnly).not.toHaveProperty('requestsNext');
    });

    it('a row handed back malformed makes the section unavailable, never a shorter page', async () => {
        seedRequests();
        // The newest completed, closed row comes back with an id that is not a string: the reader can
        // neither list it nor continue from it, and skipping it would under-fill the page.
        h.db.state.tables.service_requests.push({ id: 424242, organization_id: ORG, service_type: 'X', status: 'Success', updated_at: '2026-04-09T00:00:00+00:00', closed_at: '2026-04-09T00:00:00+00:00' });
        h.db.state.tables.request_responders.push({ request_id: 424242, user_id: SUBJECT, created_at: '2026-04-01T00:00:00+00:00' });
        const rec = await record(viewerOf(VIEWERS.self()));
        expect(rec.requests).toEqual({ state: 'unavailable' });
        expect(rec).not.toHaveProperty('requestsNext');
    });
});

describe('an operation row handed back malformed', () => {
    it('makes the section (rows and count) unavailable, never a shorter page', async () => {
        setOps([opRow(1), { ...opRow(2), id: 777 }], [part(uuid(1)), part('777')]);
        const rec = await record(viewerOf(VIEWERS.dispatcher()));
        expect(rec.operations).toEqual({ state: 'unavailable' });
        expect(rec.counts.operations).toEqual({ state: 'unavailable' });
        expect(rec).not.toHaveProperty('operationsNext');
    });
});

describe('the reader\'s own belts', () => {
    it.each([
        ['a comma in before', { before: '2026-01-01T00:00:00+00:00,id.gt.0', beforeId: uuid(1) }],
        ['a paren in before', { before: '2026-01-01)', beforeId: uuid(1) }],
        ['a tree in the id', { before: '2026-01-01T00:00:00+00:00', beforeId: 'x),or(id.gt.0' }],
        ['a request id for operations', { before: '2026-01-01T00:00:00+00:00', beforeId: 'SR-ABC123' }],
        ['no cursor at all', undefined],
    ])('%s: throws before any request is made', async (_label, cursor) => {
        await expect(getPersonnelHistoryPage(ORG, SUBJECT, viewerOf(VIEWERS.peer()), 'operations', cursor as unknown as RecordCursor, CTX)).rejects.toThrow(/invalid cursor/);
        expect(h.db.state.requests).toEqual([]);
    });

    it('an unknown section throws before any request', async () => {
        await expect(getPersonnelHistoryPage(ORG, SUBJECT, viewerOf(VIEWERS.peer()), 'events' as RecordHistorySection, { before: '2026-01-01T00:00:00+00:00', beforeId: uuid(1) }, CTX)).rejects.toThrow(/unknown section/);
        expect(h.db.state.requests).toEqual([]);
    });

    it('a missing org fails closed, before any read', async () => {
        await expect(getPersonnelHistoryPage('', SUBJECT, viewerOf(VIEWERS.peer()), 'operations', { before: '2026-01-01T00:00:00+00:00', beforeId: uuid(1) }, CTX)).rejects.toThrow(/organizationId is required/);
        expect(h.db.state.requests).toEqual([]);
    });

    it('the keyset: `before` verbatim, the id compared as the column stores it (lower-case)', async () => {
        // Two ops at the SAME run date: only the id decides, so an upper-case cursor id that were
        // compared as sent ('…B' sorts before '…a') would drop the older row.
        const same = '2026-01-01T00:00:00.5+00:00';
        setOps([opRow(10, { created_at: same }), opRow(11, { created_at: same })], [part(uuid(10)), part(uuid(11))]);
        const upper = uuid(11).toUpperCase();
        expect(upper).not.toBe(uuid(11));
        const out = wire(await getPersonnelHistoryPage(ORG, SUBJECT, viewerOf(VIEWERS.dispatcher()), 'operations',
            { before: same, beforeId: upper }, CTX));
        if (out.kind !== 'page' || out.page.state !== 'ok') throw new Error('expected a page');
        expect(out.page.data.rows.map((r) => r.id)).toEqual([uuid(10)]);
        expect(out.page.data.next).toBeNull();
        const keyset = h.db.state.requests.filter((r) => r.table === 'operations').flatMap((r) => r.calls).filter(([m, f]) => m === 'or' && String(f).startsWith('operation_ran_at'));
        expect(keyset).toEqual([['or', `operation_ran_at.lt.${same},and(operation_ran_at.eq.${same},id.lt.${uuid(11)})`]]);
    });
});
