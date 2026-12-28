import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The roster is keyset-paged past PostgREST's response ceiling
// =============================================================================
// The roster used to be ONE `.limit(10_000)` read. PostgREST cuts every response at max-rows
// (1,000 by default) with no error, so an org of 3,000 members silently lost 2,000 of them from
// every picker, the org chart and Search, and the saturation warn (which compared against 10,000)
// could never fire. readRosterWindow (lib/db/users.ts) pages by `id > last id` instead.
//
// The Supabase stub below is behaviour-true where the reader leans on it:
//   * `maxRows` TRIMS every response below what `.limit()` asked for, with no error — run at the
//     default 1,000 AND at an operator-lowered 500, so a reader that takes a short page as the
//     end is caught;
//   * `count: 'exact'` answers the whole matching set, independent of the trim;
//   * a filter or order on a column the `users` table does not have is REFUSED (42703), and the
//     select must be the shared lite roster select;
//   * a hook runs between pages so a test can delete members mid-read.
// The REAL lib/db/common.ts, users.ts and lib/db.ts run over it.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    type Pred = { op: 'eq' | 'is' | 'gt'; col: string; val: unknown };
    type Call = { table: string; select: string; preds: Pred[]; limit: number | null; counted: boolean; order: string[] };
    const USERS_COLUMNS = new Set(['id', 'organization_id', 'deleted_at', 'name', 'role_id']);
    const state = {
        rows: {} as Record<string, Row[]>,
        maxRows: 1000 as number,
        nullCount: false,
        /** Called after a users page settles — a test can change the rows "between pages". */
        afterUsersPage: null as ((pageIndex: number) => void) | null,
        /** Fail the users page with this index (1-based) with a PostgREST error. */
        failUsersPage: null as number | null,
        /** Make the users page with this index THROW instead (a transport failure). */
        throwUsersPage: null as number | null,
        calls: [] as Call[],
        usersSelect: '',
        /** Fail the roster's read of its roles' grants (a select naming `grants:`) with a PostgREST error. */
        failGrants: false,
    };
    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        const order: Array<{ col: string; ascending: boolean }> = [];
        let select = '';
        let counted = false;
        let head = false;
        let limitN: number | null = null;
        // The roster narrows its holdings embed to the open rows; these rows carry no holdings, so it matches all.
        const known = (col: string) => table !== 'users' || USERS_COLUMNS.has(col) || col === 'holdings.ended_at';
        const settle = () => {
            const call: Call = { table, select, preds: [...preds], limit: limitN, counted, order: order.map(o => `${o.col}:${o.ascending ? 'asc' : 'desc'}`) };
            state.calls.push(call);
            const bad = [...preds.map(p => p.col), ...order.map(o => o.col)].find(c => !known(c));
            if (bad) return { data: null, count: null, error: { code: '42703', message: `column users.${bad} does not exist` } };
            if (table === 'roles' && state.failGrants && select.includes('grants:')) return { data: null, count: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
            if (table === 'users') {
                const idx = state.calls.filter(c => c.table === 'users').length;
                if (state.throwUsersPage === idx) throw new Error('fetch failed');
                if (state.failUsersPage === idx) return { data: null, count: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
                if (select !== state.usersSelect) return { data: null, count: null, error: { code: 'PGRST100', message: 'unexpected select' } };
            }
            let rows = (state.rows[table] || []).filter(r => preds.every(p => {
                const v = r[p.col];
                if (p.op === 'eq') return String(v) === String(p.val);
                if (p.op === 'gt') return typeof v === 'number' && typeof p.val === 'number' && v > p.val;
                return p.val === null ? (v === null || v === undefined) : v === p.val;
            }));
            const total = rows.length;
            if (head) return { data: null, count: total, error: null };
            rows = [...rows].sort((a, b) => {
                for (const o of order) {
                    const x = a[o.col] as number; const y = b[o.col] as number;
                    if (x !== y) return o.ascending ? x - y : y - x;
                }
                return 0;
            });
            if (limitN !== null) rows = rows.slice(0, limitN);
            rows = rows.slice(0, state.maxRows);
            const out = { data: rows.map(r => ({ ...r })), count: counted ? (state.nullCount ? null : total) : null, error: null };
            if (table === 'users') state.afterUsersPage?.(state.calls.filter(c => c.table === 'users').length);
            return out;
        };
        const b: Record<string, unknown> = {
            select: (cols?: string, opts?: { count?: string; head?: boolean }) => {
                select = String(cols ?? '');
                if (opts?.count) counted = true;
                if (opts?.head) head = true;
                return b;
            },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return b; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return b; },
            gt: (col: string, val: unknown) => { preds.push({ op: 'gt', col, val }); return b; },
            in: () => b, not: () => b, or: () => b, gte: () => b, lt: () => b, neq: () => b,
            order: (col: string, opts?: { ascending?: boolean }) => { order.push({ col, ascending: opts?.ascending ?? true }); return b; },
            limit: (n: number) => { limitN = n; return b; },
            range: () => b,
            single: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
                try { return Promise.resolve(settle()).then(resolve, reject); } catch (e) { return Promise.reject(e).then(resolve, reject); }
            },
        };
        return b;
    }
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: (): unknown => logger };
    return { state, supabase: { from: (t: string) => makeBuilder(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined }, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
// The duty reading is its own subsystem (tests/duty*.test.ts); here it is a fixed answer.
vi.mock('../lib/db/duty.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/duty.js')>()),
    getDutyReading: async () => ({ mode: 'availability', onDutyCount: 0 }),
}));

import { readRosterWindow, ROSTER_CAP, ROSTER_SELECT, ROSTER_ROLE_GRANTS_SELECT } from '../lib/db/users';
import { getMainState } from '../lib/db';

const ORG = 'org-1';
const OTHER = 'org-2';

/** `n` live members of ORG with ids 1..n (plus a gap pattern so ids are not dense). */
const seed = (n: number, extra: Array<Record<string, unknown>> = []) => {
    // The roster's roles, each with its grants under their own alias (ROSTER_ROLE_GRANTS_SELECT), one read per roster.
    h.state.rows.roles = [
        { id: 1, organization_id: ORG, grants: [{ permission: { name: 'user:view:roster' } }] },
        { id: 1, organization_id: OTHER, grants: [{ permission: { name: 'admin:access' } }] },
    ];
    h.state.rows.users = [
        ...Array.from({ length: n }, (_, i) => ({ id: (i + 1) * 3, organization_id: ORG, deleted_at: null, name: `m${i + 1}`, role_id: 1 })),
        ...extra,
    ];
};
const usersCalls = () => h.state.calls.filter(c => c.table === 'users');
const ids = (rows: ReadonlyArray<unknown>) => rows.map(r => (r as { id?: unknown }).id as number);

beforeEach(() => {
    h.state.rows = {};
    h.state.maxRows = 1000;
    h.state.nullCount = false;
    h.state.afterUsersPage = null;
    h.state.failUsersPage = null;
    h.state.throwUsersPage = null;
    h.state.calls = [];
    h.state.failGrants = false;
    h.state.usersSelect = ROSTER_SELECT;
    h.logger.warn.mockClear();
    h.logger.error.mockClear();
});

describe('readRosterWindow — every member up to ROSTER_CAP, whatever max-rows is', () => {
    for (const maxRows of [1000, 500]) {
        for (const n of [999, 1000, 1001, 2500, 10_001]) {
            it(`${n} members, max-rows ${maxRows} → ${Math.min(n, ROSTER_CAP)} rows, in id order, none twice`, async () => {
                h.state.maxRows = maxRows;
                seed(n);
                const out = await readRosterWindow(ORG);
                expect(out.failed).toBe(false);
                if (out.failed) return;
                const want = Math.min(n, ROSTER_CAP);
                expect(out.rows).toHaveLength(want);
                const got = ids(out.rows);
                expect(new Set(got).size).toBe(want);
                expect(got).toEqual(Array.from({ length: want }, (_, i) => (i + 1) * 3));
                expect(out.meta).toEqual({ cap: ROSTER_CAP, returned: want, saturated: n > ROSTER_CAP, oldestIncludedAt: null });
                // Never more round trips than the pages the trim forces, and never a page past the cap.
                expect(usersCalls().length).toBe(Math.ceil(want / maxRows));
                for (const c of usersCalls()) expect(c.limit).toBeLessThanOrEqual(1000);
            });
        }
    }

    it('an org of 999 is ONE round trip, and only page 1 asks for the count', async () => {
        seed(999);
        await readRosterWindow(ORG);
        expect(usersCalls()).toHaveLength(1);
        expect(usersCalls()[0].counted).toBe(true);
        seed(2500);
        h.state.calls = [];
        await readRosterWindow(ORG);
        expect(usersCalls().map(c => c.counted)).toEqual([true, false, false]);
    });

    it('a short page is not the end: at max-rows 500 the first page comes back half-full and paging goes on', async () => {
        h.state.maxRows = 500;
        seed(1200);
        const out = await readRosterWindow(ORG);
        expect(out.failed === false && out.rows.length).toBe(1200);
        // 500 of the 1,000 asked for came back — the reader did not stop there.
        expect(usersCalls()[0].limit).toBe(1000);
        expect(usersCalls()).toHaveLength(3);
    });

    it('pages by keyset: every page after the first is `id > last id seen`, ordered by id', async () => {
        seed(2500);
        await readRosterWindow(ORG);
        const [p1, p2, p3] = usersCalls();
        expect(p1.preds.find(p => p.op === 'gt')).toBeUndefined();
        expect(p2.preds).toContainEqual({ op: 'gt', col: 'id', val: 3000 });
        expect(p3.preds).toContainEqual({ op: 'gt', col: 'id', val: 6000 });
        for (const c of usersCalls()) {
            expect(c.order).toEqual(['id:asc']);
            expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
            expect(c.preds).toContainEqual({ op: 'is', col: 'deleted_at', val: null });
        }
    });

    it('a member deleted mid-read skips nobody (an offset would lose the next member)', async () => {
        seed(2500);
        // After page 1 (ids 3..3000), two members leave: one already read, one not yet read.
        h.state.afterUsersPage = (page) => {
            if (page !== 1) return;
            const users = h.state.rows.users;
            h.state.rows.users = users.filter(r => r.id !== 30 && r.id !== 4500);
        };
        const out = await readRosterWindow(ORG);
        expect(out.failed).toBe(false);
        if (out.failed) return;
        const got = new Set(ids(out.rows));
        // Every member still in the org at the end was read — none skipped by the shift.
        for (const r of h.state.rows.users) expect(got.has(r.id as number), `member ${r.id}`).toBe(true);
        // The one read before they left is in page 1 (a snapshot); the unread leaver is absent.
        expect(got.has(30)).toBe(true);
        expect(got.has(4500)).toBe(false);
        expect(out.rows).toHaveLength(2499);
        expect(out.meta.saturated).toBe(false);
    });

    it('no count (null) → pages until an EMPTY page, bounded by ROSTER_CAP', async () => {
        h.state.nullCount = true;
        seed(2500);
        const small = await readRosterWindow(ORG);
        expect(small.failed === false && small.rows.length).toBe(2500);
        expect(small.failed === false && small.meta.saturated).toBe(false);
        // The empty page is what ended it.
        expect(usersCalls()).toHaveLength(4);

        h.state.calls = [];
        seed(10_001);
        const big = await readRosterWindow(ORG);
        expect(big.failed === false && big.rows.length).toBe(ROSTER_CAP);
        expect(big.failed === false && big.meta).toEqual({ cap: ROSTER_CAP, returned: ROSTER_CAP, saturated: true, oldestIncludedAt: null });
        expect(usersCalls()).toHaveLength(10);
    });

    it('a max-rows so low that the round-trip backstop stops the read says saturated — never complete', async () => {
        h.state.maxRows = 50;
        seed(6000);
        const out = await readRosterWindow(ORG);
        expect(out.failed).toBe(false);
        if (out.failed) return;
        // 100 round trips × 50 rows, then the backstop.
        expect(usersCalls()).toHaveLength(100);
        expect(out.rows).toHaveLength(5000);
        expect(out.meta).toEqual({ cap: ROSTER_CAP, returned: 5000, saturated: true, oldestIncludedAt: null });
    });

    it('only this org\'s live members — another org\'s and the deleted never ride', async () => {
        seed(5, [
            { id: 1, organization_id: OTHER, deleted_at: null, name: 'foreign', role_id: 1 },
            { id: 2, organization_id: ORG, deleted_at: '2026-09-01T00:00:00Z', name: 'gone', role_id: 1 },
        ]);
        const out = await readRosterWindow(ORG);
        expect(out.failed === false && ids(out.rows)).toEqual([3, 6, 9, 12, 15]);
    });

    it('a page that fails is { failed: true } — never a partial list, never []', async () => {
        seed(2500);
        h.state.failUsersPage = 2;
        expect(await readRosterWindow(ORG)).toEqual({ failed: true });
        expect(h.logger.error).toHaveBeenCalledTimes(1);
        // The log carries the org, the page and the code — never a member.
        const logged = JSON.stringify(h.logger.error.mock.calls[0]);
        expect(logged).toContain('57014');
        expect(logged).not.toMatch(/m\d+/);

        h.state.calls = [];
        h.state.failUsersPage = null;
        h.state.throwUsersPage = 1;
        expect(await readRosterWindow(ORG)).toEqual({ failed: true });
    });

    it('the saturation warn fires on a real overflow (it never could at 10,000 against a 1,000 trim)', async () => {
        seed(10_001);
        await readRosterWindow(ORG);
        expect(h.logger.warn).toHaveBeenCalledWith('list cap saturated — payload is TRUNCATED', { list: 'users', cap: ROSTER_CAP, returned: ROSTER_CAP, organizationId: ORG });
        h.logger.warn.mockClear();
        seed(2500);
        await readRosterWindow(ORG);
        expect(h.logger.warn).not.toHaveBeenCalled();
    });

    it('The roles\' grants are ONE statement for the whole roster, this org\'s, set on each row as the embed set them', async () => {
        seed(2500);
        const out = await readRosterWindow(ORG);
        expect(out.failed).toBe(false);
        if (out.failed) return;
        const roleCalls = h.state.calls.filter(c => c.table === 'roles');
        expect(roleCalls).toHaveLength(1);
        expect(roleCalls[0].select).toBe(ROSTER_ROLE_GRANTS_SELECT);
        expect(roleCalls[0].preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        expect(roleCalls[0].limit).toBeLessThanOrEqual(1000);
        // Every row: its role's grants as role_permissions (toUser's input unchanged); never another org's role of that id.
        for (const r of out.rows) expect(r.role?.role_permissions).toEqual([{ permission: { name: 'user:view:roster' } }]);
        // The roster's select carries no grant: the role's own columns alone.
        for (const c of usersCalls()) expect(c.select).not.toMatch(/role_permissions/);
    });

    it('A member on another org\'s role keeps their row with no grants, and never hides the rest', async () => {
        // Role 2 is another org's: user 100 holds it (one such row hid an org's whole roster).
        seed(5, [{ id: 100, organization_id: ORG, deleted_at: null, name: 'stray', role_id: 2 }]);
        h.state.rows.roles.push({ id: 2, organization_id: OTHER, grants: [{ permission: { name: 'admin:access' } }] });
        const out = await readRosterWindow(ORG);
        expect(out.failed).toBe(false);
        if (out.failed) return;
        expect(ids(out.rows)).toEqual([3, 6, 9, 12, 15, 100]);
        for (const r of out.rows.slice(0, 5)) expect(r.role?.role_permissions).toEqual([{ permission: { name: 'user:view:roster' } }]);
        expect(out.rows[5].role?.role_permissions).toEqual([]);
        // Said once for the role, with how many hold it.
        expect(h.logger.error).toHaveBeenCalledTimes(1);
        expect(h.logger.error).toHaveBeenCalledWith(expect.stringMatching(/not this org's/), { organizationId: ORG, roleId: 2, members: 1 });
        // The role was read by id first (it may be past the org read's cap, or made mid-read), this org's alone.
        const byId = h.state.calls.filter(c => c.table === 'roles');
        expect(byId).toHaveLength(2);
        expect(byId[1].preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
    });

    it('A role answered with no list of grants fails the roster — never a member without the grants they hold', async () => {
        seed(5);
        h.state.rows.roles = [{ id: 1, organization_id: ORG }];
        expect(await readRosterWindow(ORG)).toEqual({ failed: true });
    });

    it('A grants read that ERRORS fails the roster: no row, no meta, one log.error, never a member without grants', async () => {
        seed(5);
        h.state.failGrants = true;
        expect(await readRosterWindow(ORG)).toEqual({ failed: true });
        expect(h.logger.error).toHaveBeenCalledWith(expect.stringMatching(/grants/), expect.objectContaining({ organizationId: ORG }));
        // Carried by the combined lists read as something that is not a list (that read failed): read alone, and that failing too fails.
        h.state.calls = [];
        expect(await readRosterWindow(ORG, { grants: Promise.resolve(undefined) })).toEqual({ failed: true });
        expect(h.state.calls.filter(c => c.table === 'roles')).toHaveLength(1);
        // A carried promise that rejects is the same as none carried.
        h.state.failGrants = false;
        h.state.calls = [];
        const out = await readRosterWindow(ORG, { grants: Promise.reject(new Error('lists read threw')) });
        expect(out.failed).toBe(false);
        expect(h.state.calls.filter(c => c.table === 'roles')).toHaveLength(1);
    });

    it('Grants carried by the combined lists read cost no roles statement, and set on each row as read', async () => {
        seed(5);
        const out = await readRosterWindow(ORG, { grants: Promise.resolve([{ id: 1, grants: [{ permission: { name: 'hr:view' } }] }]) });
        expect(out.failed).toBe(false);
        if (out.failed) return;
        expect(h.state.calls.filter(c => c.table === 'roles')).toHaveLength(0);
        for (const r of out.rows) expect(r.role?.role_permissions).toEqual([{ permission: { name: 'hr:view' } }]);
    });

    it('A role the org read missed and the read by id answers is set on its rows', async () => {
        seed(3, [{ id: 99, organization_id: ORG, deleted_at: null, name: 'late', role_id: 2 }]);
        // The fake's first roles read answers only role 1 (as a capped read would); role 2 arrives by id.
        h.state.rows.roles = [{ id: 1, organization_id: ORG, grants: [] }];
        const original = h.state.afterUsersPage;
        h.state.afterUsersPage = (page) => {
            original?.(page);
            // (This stub ignores `.in`, so the late read sees only the role it asks for.)
            h.state.rows.roles = [{ id: 2, organization_id: ORG, grants: [{ permission: { name: 'request:dispatch' } }] }];
        };
        const out = await readRosterWindow(ORG);
        expect(out.failed).toBe(false);
        if (out.failed) return;
        expect(out.rows.find(r => r.id === 99)?.role?.role_permissions).toEqual([{ permission: { name: 'request:dispatch' } }]);
        expect(h.state.calls.filter(c => c.table === 'roles')).toHaveLength(2);
    });

    it('fails closed on a missing org', async () => {
        await expect(readRosterWindow(undefined)).rejects.toThrow('organizationId is required');
        await expect(readRosterWindow('')).rejects.toThrow('organizationId is required');
        expect(usersCalls()).toHaveLength(0);
    });
});

describe('getMainState — the roster rides WITH its meta, or not at all', () => {
    it('success: `users` (every member, mapped) and `usersMeta`, four keys', async () => {
        h.state.maxRows = 500;
        seed(1200);
        const main = await getMainState(ORG);
        expect(main.users).toHaveLength(1200);
        expect(main.usersMeta).toEqual({ cap: ROSTER_CAP, returned: 1200, saturated: false, oldestIncludedAt: null });
        expect(Object.keys(main.usersMeta ?? {}).sort()).toEqual(['cap', 'oldestIncludedAt', 'returned', 'saturated']);
    });

    it('a read error ⇒ NEITHER key (never `users: []`, which reads as an org with no members) and one log.error; the rest of main still arrives', async () => {
        seed(1200);
        h.state.failUsersPage = 1;
        h.state.rows.ranks = [{ id: 7, organization_id: ORG, name: 'Captain', sort_order: 1 }];
        const main = await getMainState(ORG);
        expect(main).not.toHaveProperty('users');
        expect(main).not.toHaveProperty('usersMeta');
        expect(main.ranks).toHaveLength(1);
        expect(h.logger.error).toHaveBeenCalledWith(expect.stringMatching(/roster/), expect.objectContaining({ organizationId: ORG }));
    });

    it('A grants read that fails ⇒ NEITHER key, as a failed page: the roster is never sent without its permissions', async () => {
        seed(12);
        h.state.failGrants = true;
        const main = await getMainState(ORG);
        expect(main).not.toHaveProperty('users');
        expect(main).not.toHaveProperty('usersMeta');
        expect(main).toHaveProperty('rosterUnread', true);
    });

    it('A roster the viewer is denied is not read at all: no page, no grants, no away line, and no key (nothing failed)', async () => {
        seed(12);
        const main = await getMainState(ORG, {}, Promise.resolve({ roster: true }));
        expect(main).not.toHaveProperty('users');
        expect(main).not.toHaveProperty('usersMeta');
        expect(main).not.toHaveProperty('rosterUnread');
        expect(usersCalls()).toHaveLength(0);
        expect(h.state.calls.filter(c => c.table === 'member_absences' || (c.table === 'roles' && c.select.includes('grants:')))).toHaveLength(0);
    });

    it('a query on a column users does not have is a failure, not an empty roster (the stub refuses it)', async () => {
        seed(3);
        h.state.usersSelect = 'id, not_the_roster_select';
        const main = await getMainState(ORG);
        expect(main).not.toHaveProperty('users');
        expect(main).not.toHaveProperty('usersMeta');
    });
});
