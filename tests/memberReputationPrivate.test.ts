import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import { ORG, SUBJECT, PEER, HR, CLIENT_ROLE, VIEWERS, viewerOf, seedRecordOrg } from './fixtures/personnelRecordSeed';
import type { PersonnelRecord } from '../types';

// =============================================================================
// The member reputation reaches the member alone
// =============================================================================
// The sum of a member's awards' stamped values, drawn only on their own record: no key and no value on any other member's
// read of it, whoever they are, on the roster or in the bundle. The catalogue read in the bundle carries no value either:
// with the roster's award list anyone could add up a colleague's total from the two. A failed read is null, drawn
// Unavailable, never 0. The REAL record reader over the PostgREST-shaped store (it evaluates the select it is sent and
// refuses a column it does not know); the REAL bundle read over a store that hands back only the columns a select names.

const VALUE = 73317331;
const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    /** The bundle's store: every table answers its seeded rows, each cut to the columns its select names, as PostgREST does. */
    const bundle = { on: false, rows: {} as Record<string, Row[]>, selects: {} as Record<string, string[]> };
    const projected = (row: Row, cols: string): Row => {
        // A flat list (the catalogue read): only those columns. An embed-bearing select (the roster's) answers the row, whose
        // award embeds carry the value only if the select names it.
        if (cols.includes('(')) {
            if (cols.includes('reputation_value')) return row;
            const { commendations, ...rest } = row as Row & { commendations?: Row[] };
            return { ...rest, commendations: (commendations ?? []).map((c) => ({ commendation: { id: (c.commendation as Row).id } })) };
        }
        const names = cols.split(',').map((c) => c.trim()).filter(Boolean);
        return Object.fromEntries(names.filter((n) => n in row).map((n) => [n, row[n]]));
    };
    const builder = (table: string) => {
        let cols = '';
        let head = false;
        const eqs: Array<[string, unknown]> = [];
        const settle = () => {
            const rows = (bundle.rows[table] ?? []).filter((r) => eqs.every(([c, v]) => c.includes('.') || !(c in r) || String(r[c]) === String(v)));
            if (head) return { data: null, count: rows.length, error: null };
            return { data: rows.map((r) => projected(r, cols)), count: null, error: null };
        };
        const b: Record<string, unknown> = new Proxy({}, {
            get(_t, prop: string) {
                if (prop === 'then') return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(settle).then(resolve, reject);
                if (prop === 'select') {
                    return (c?: string, o?: { head?: boolean }) => {
                        cols = c ?? '';
                        head = !!o?.head;
                        (bundle.selects[table] ??= []).push(cols);
                        return b;
                    };
                }
                if (prop === 'eq') return (c: string, v: unknown) => { eqs.push([c, v]); return b; };
                if (prop === 'single' || prop === 'maybeSingle') return async () => { const s = settle(); return { data: (s.data as Row[] | null)?.[0] ?? null, error: null }; };
                return () => b;
            },
        }) as Record<string, unknown>;
        return b;
    };
    return {
        db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
        bundle,
        builder,
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => (h.bundle.on ? h.builder(t) : h.db.client.from(t)),
        rpc: async () => ({ data: null, error: null }),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/duty.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/duty.js')>()),
    getDutyReading: async () => ({ mode: 'availability', onDutyCount: 0 }),
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async () => true,
}));

const { getPersonnelRecord } = await import('../lib/db/memberRecord');
const { USER_SELECT_QUERY, USER_LIST_SELECT_QUERY } = await import('../lib/db/users');
const { toUser } = await import('../lib/db/mappers');
const { getState } = await import('../lib/db');

const CTX = { clientRoleId: CLIENT_ROLE };
const read = async (viewerRow: Record<string, unknown>, target = SUBJECT): Promise<PersonnelRecord> => {
    const rec = await getPersonnelRecord(ORG, target, viewerOf(viewerRow), CTX);
    if (!rec) throw new Error('expected a record');
    return JSON.parse(JSON.stringify(rec)) as PersonnelRecord;
};
function keysOf(v: unknown, out: string[] = []): string[] {
    if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); keysOf(x, out); }
    return out;
}
const REPUTATION_KEY = /reputation.?value|member.?reputation/i;
const award = (id: number, userId: number, value: number) => ({
    id, user_id: userId, commendation_id: 77, awarded_at: '2026-01-01T00:00:00.000Z', awarded_by: HR, reason: 'x', operation_uuid: null, reputation_value: value,
});

beforeEach(() => {
    h.bundle.on = false;
    h.bundle.rows = {};
    h.bundle.selects = {};
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    h.db.state.tables.user_commendations = [award(1, SUBJECT, 5), award(2, SUBJECT, VALUE), award(3, SUBJECT, 0), award(4, PEER, 900)];
});

describe('the record', () => {
    it('the member reads their own total: the sum of what was stamped', async () => {
        const rec = await read(VIEWERS.self());
        expect(rec.memberReputation).toBe(5 + VALUE);
    });

    it('a colleague, a staff viewer with every personnel permission and a roster-only role: no key and no value, anywhere', async () => {
        for (const [who, viewer] of [['peer', VIEWERS.peer()], ['hr', VIEWERS.hr()], ['dispatcher', VIEWERS.dispatcher()], ['rosterOnly', VIEWERS.rosterOnly()]] as const) {
            const rec = await read(viewer);
            expect(Object.prototype.hasOwnProperty.call(rec, 'memberReputation'), who).toBe(false);
            expect(keysOf(rec).filter((k) => REPUTATION_KEY.test(k)), who).toEqual([]);
            expect(JSON.stringify(rec), who).not.toContain(String(VALUE));
            expect(JSON.stringify(rec), who).not.toContain(String(5 + VALUE));
        }
    });

    it('the read is not even asked for another member: a viewer\'s record costs no award sum', async () => {
        const asked = () => h.db.state.requests.filter((r) => r.table === 'user_commendations').length;
        await read(VIEWERS.peer());
        expect(asked()).toBe(0);
        await read(VIEWERS.self());
        expect(asked()).toBeGreaterThan(0);
    });

    it('a failed read is null, never 0, and costs nothing else on the record', async () => {
        h.db.state.fail.user_commendations = { code: 'XX000', message: 'boom' };
        const rec = await read(VIEWERS.self());
        expect(rec.memberReputation).toBeNull();
        expect(rec.subject.id).toBe(SUBJECT);
    });

    it('a member with nothing stamped reads a true 0, not null: "none" and "could not tell" are different bytes', async () => {
        h.db.state.tables.user_commendations = [];
        expect((await read(VIEWERS.self())).memberReputation).toBe(0);
    });

    it('paged past PostgREST\'s 1,000-row ceiling: 2,300 awards all count', async () => {
        h.db.state.tables.user_commendations = Array.from({ length: 2300 }, (_, i) => award(i + 1, SUBJECT, 2));
        expect((await read(VIEWERS.self())).memberReputation).toBe(4600);
    });

    it('a page the server cuts below the one asked for is not the end: an operator\'s lower max-rows never shortens the total', async () => {
        h.db.state.maxRows = 2;
        h.db.state.tables.user_commendations = [award(1, SUBJECT, 5), award(2, SUBJECT, VALUE), award(3, SUBJECT, 7), award(4, PEER, 900)];
        expect((await read(VIEWERS.self())).memberReputation).toBe(5 + VALUE + 7);
    });

    it('only the subject\'s awards count, never a colleague\'s', async () => {
        h.db.state.tables.user_commendations = [award(1, PEER, 900)];
        expect((await read(VIEWERS.self())).memberReputation).toBe(0);
    });
});

describe('the bundle', () => {
    let orgSeq = 0;
    const bundleOf = async (viewer: Record<string, unknown>): Promise<Record<string, unknown>> => {
        const org = `bundle-org-${++orgSeq}`; // getSystemRoles caches per org
        const person = (id: number) => ({
            id, organization_id: org, deleted_at: null, name: `m${id}`, role_id: 2, role: { id: 2, name: 'Member', role_permissions: [] }, profile: null,
            commendations: [{ commendation: { id: 77, name: 'Rescue Star', reputation_value: VALUE }, reputation_value: VALUE }],
        });
        h.bundle.on = true;
        h.bundle.rows = {
            users: [person(SUBJECT), person(PEER)],
            roles: [
                { id: 1, organization_id: org, name: 'Client', is_system: true }, { id: 2, organization_id: org, name: 'Member', is_system: true },
                { id: 3, organization_id: org, name: 'Dispatcher', is_system: true }, { id: 4, organization_id: org, name: 'Admin', is_system: true },
            ],
            commendations: [{
                id: 77, organization_id: org, name: 'Rescue Star', description: null, icon: null, image_url: null,
                reputation_value: VALUE, ribbon: 'violet', catalogued: false,
            }],
        };
        return JSON.parse(JSON.stringify(await getState(org, viewer)));
    };
    const ADMIN = { id: 900, role: 'Admin', roleId: 4, permissions: ['admin:access', 'admin:config:commendations', 'admin:award:commendation', 'admin:config:roles', 'user:view:roster', 'user:manage:conduct_record'] };
    const COLLEAGUE = { id: PEER, role: 'Member', roleId: 2, permissions: ['operations:view', 'user:view:roster'] };

    it('an Admin and a colleague: the catalogue arrives with catalogued and no value, and no value anywhere in the bundle', async () => {
        for (const [who, viewer] of [['admin', ADMIN], ['colleague', COLLEAGUE]] as const) {
            const state = await bundleOf(viewer);
            const catalogue = state.commendations as Array<Record<string, unknown>>;
            expect(catalogue, who).toHaveLength(1);
            expect(catalogue[0], who).toMatchObject({ id: 77, name: 'Rescue Star', catalogued: false });
            expect(keysOf(state).filter((k) => REPUTATION_KEY.test(k)), who).toEqual([]);
            expect(JSON.stringify(state), who).not.toContain(String(VALUE));
            expect(catalogue[0], who).not.toHaveProperty('ribbon');
        }
    });

    it('the queries it sends name no value: the catalogue read asks for catalogued alone, the roster for its award ids alone', async () => {
        await bundleOf(COLLEAGUE);
        const catalogueReads = h.bundle.selects.commendations ?? [];
        expect(catalogueReads.length).toBeGreaterThan(0);
        expect(catalogueReads.some((s) => s.includes('catalogued'))).toBe(true);
        for (const s of catalogueReads) expect(s).not.toMatch(/reputation_value|ribbon/);
        const rosterReads = (h.bundle.selects.users ?? []).filter((s) => s.includes('user_commendations'));
        expect(rosterReads.length).toBeGreaterThan(0);
        for (const s of rosterReads) expect(s).not.toMatch(/reputation_value/);
    });
});

describe('the roster', () => {
    it('neither select names the value, so PostgREST sends none: a roster row or a detail row cannot carry it', () => {
        expect(USER_LIST_SELECT_QUERY).not.toMatch(/reputation_value/);
        expect(USER_SELECT_QUERY).not.toMatch(/reputation_value/);
    });

    it('a row that carried one anyway never reaches the mapped user: toUser builds its awards field by field', () => {
        const user = toUser({
            id: PEER, name: 'x', role: { id: 2, name: 'Member', role_permissions: [] },
            commendations: [{ id: 1, reason: 'r', awarded_at: 'a', reputation_value: VALUE, commendation: { id: 7, name: 'n', reputation_value: VALUE, ribbon: 'ok' } }],
        } as never);
        expect(JSON.stringify(user)).not.toContain(String(VALUE));
        expect(keysOf(user).filter((k) => REPUTATION_KEY.test(k))).toEqual([]);
    });
});
