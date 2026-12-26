import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb, type Row } from './fixtures/personnelRecordDb';
import {
    ORG, SUBJECT, CLIENT_SUBJECT, DEPARTED, FOREIGN, VIEWERS, fullUserRow, viewerOf, seedRecordOrg,
} from './fixtures/personnelRecordSeed';
import { pickHistoryPage } from '../lib/recordHistory';

// =============================================================================
// GET /api/query?subset=personnel_history_page — who may page a member's history
// =============================================================================
// Drives the REAL handler (api/query.ts) and the REAL reader (lib/db/memberRecord.ts) over the
// PostgREST-shaped fake; only the session, the ban lookup and the Operations switch are stubbed. The
// page answers under the record's OWN gates.
//   - a caller on the Client ROLE is refused (403), their own id included;
//   - the id, the section and the cursor are shape-checked (400) before the staff gate and before any
//     read: every one of them reaches a PostgREST filter;
//   - another member's page needs a staff view permission (403, nothing read);
//   - a missing, cross-org, departed or Client subject is the RECORD's 404, byte for byte;
//   - operations need operations:view and the module on (403), a switch that cannot be read is
//     `unavailable`; request rows need self or a board reader (403, no request read);
//   - a read that fails, a calendar-impossible cursor included, is 200 `unavailable`, never a 500.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    currentUser: null as unknown,
    ctx: { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'acme' } as Record<string, unknown>,
    opsOn: true as boolean | null,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/auth')>()),
    verifyToken: () => ({ userId: 1 }),
    tokenIssuedAt: () => new Date('2026-09-20T00:00:00.000Z'),
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    moduleSwitchOf: async (_org: string, key: string) => (key === 'operations' ? h.opsOn : true),
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => ({}),
    findActiveBan: async () => null,
    getUserById: async () => h.currentUser,
    resolveActingUser: async (u: any) => u,
}));

const { default: handler } = await import('../api/query');
const { USER_SELECT_QUERY, RECORD_SUBJECT_ACCESS_SELECT } = await import('../lib/db/users');

function mockRes() {
    const res: { statusCode: number; body: unknown; status: (c: number) => typeof res; json: (b: unknown) => typeof res; setHeader: () => typeof res } = {
        statusCode: 0, body: undefined,
        status: (c) => { res.statusCode = c; return res; },
        json: (b) => { res.body = b; return res; },
        setHeader: () => res,
    };
    return res;
}

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const OP_CURSOR = { before: '2026-09-01T00:00:00+00:00', before_id: uuid(999) };
const REQ_CURSOR = { before: '2026-09-30T00:00:00+00:00', before_id: 'SR-ZZZZZZ' };

async function call(query: Record<string, unknown>, viewerRow: Row = VIEWERS.peer()) {
    h.currentUser = viewerOf(viewerRow);
    const res = mockRes();
    await handler({ method: 'GET', query: { target: 'state', ...query }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
const page = (id: unknown, section: unknown, cursor: Record<string, unknown> = section === 'requests' ? REQ_CURSOR : OP_CURSOR, viewer?: Row) =>
    call({ subset: 'personnel_history_page', id, section, ...cursor }, viewer);

/** Reads past the handler's own role / org lookups: anything that touches a member or their history. */
const memberReads = () => h.db.state.requests.filter((r) => r.table !== 'roles' && r.table !== 'organizations');
const tableReads = (t: string) => h.db.state.requests.filter((r) => r.table === t);

/** 30 took-part ops (uuid ids, PostgREST-shaped run dates) and 30 completed, closed requests (SR- ids). */
function seedPages(): void {
    const t = h.db.state.tables;
    t.operations = Array.from({ length: 30 }, (_, k) => ({
        id: uuid(k + 1), organization_id: ORG, name: `Sortie ${k + 1}`, status: 'Concluded', owner_id: 1, clearance_level: 0,
        created_at: `2026-08-${String(k + 1).padStart(2, '0')}T10:00:00+00:00`,
    }));
    t.operation_participants = t.operations.map((o) => ({ operation_id: o.id, user_id: SUBJECT, role_requested: null, rsvp_status: 'Accepted', attendance_status: 'Attended' }));
    t.operation_limiting_markers = [];
    t.service_requests = Array.from({ length: 30 }, (_, k) => ({
        id: `SR-A${String(k + 1).padStart(5, '0')}`, organization_id: ORG, service_type: 'Rescue', status: 'Success',
        updated_at: '2026-09-27T00:00:00+00:00', closed_at: `2026-09-${String(k + 1).padStart(2, '0')}T10:00:00+00:00`,
    }));
    t.request_responders = t.service_requests.map((r) => ({ request_id: r.id, user_id: SUBJECT, created_at: '2026-08-01T00:00:00+00:00' }));
}

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
    h.opsOn = true;
});

describe('a Client is refused by ROLE ID, even for their own id', () => {
    it('403, the client words, and no member or history read', async () => {
        for (const id of [String(CLIENT_SUBJECT), String(SUBJECT)]) {
            const res = await page(id, 'operations', OP_CURSOR, VIEWERS.client());
            expect(res.statusCode).toBe(403);
            expect((res.body as { message: string }).message).toBe('This area is not available to clients.');
        }
        expect(memberReads()).toEqual([]);
    });
});

describe('every value is shape-checked before the staff gate and before any read', () => {
    it.each([
        ['missing id', undefined],
        ['zero', '0'],
        ['leading zero', '020'],
        ['a word', '__proto__'],
        ['an array', ['20', '30']],
    ])('id: %s → 400 "Invalid id parameter"', async (_l, id) => {
        const res = await page(id, 'operations');
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ message: 'Invalid id parameter' });
        expect(memberReads()).toEqual([]);
    });

    it.each([
        ['no section', undefined, OP_CURSOR],
        ['another section', 'events', OP_CURSOR],
        ['a section array', ['operations'], OP_CURSOR],
        ['no before', 'operations', { before_id: uuid(1) }],
        ['no before_id', 'operations', { before: '2026-09-01T00:00:00+00:00' }],
        ['a comma', 'operations', { ...OP_CURSOR, before: '2026-09-01T00:00:00+00:00,id.gt.0' }],
        ['an open paren', 'operations', { ...OP_CURSOR, before: '2026-09-01(' }],
        ['a close paren', 'operations', { ...OP_CURSOR, before: '2026-09-01)' }],
        ['a quote', 'operations', { ...OP_CURSOR, before: '"2026-09-01"' }],
        ['a leading space', 'operations', { ...OP_CURSOR, before: ' 2026-09-01T00:00:00+00:00' }],
        ['a trailing space', 'operations', { ...OP_CURSOR, before: '2026-09-01T00:00:00+00:00 ' }],
        ['an unencoded + (it arrives as a space)', 'operations', { ...OP_CURSOR, before: '2026-09-28T10:00:00 00:00' }],
        ['not a date', 'operations', { ...OP_CURSOR, before: 'yesterday' }],
        ['a before array', 'operations', { ...OP_CURSOR, before: ['2026-09-01T00:00:00+00:00'] }],
        ['an op id that is not a uuid', 'operations', { ...OP_CURSOR, before_id: 'A' }],
        ['a tree in the op id', 'operations', { ...OP_CURSOR, before_id: 'x),or(id.gt.0' }],
        ['a request id for operations', 'operations', { ...OP_CURSOR, before_id: 'SR-ABC123' }],
        ['a uuid for requests', 'requests', { ...REQ_CURSOR, before_id: uuid(1) }],
        ['a request id that is not SR-', 'requests', { ...REQ_CURSOR, before_id: 'r1' }],
    ])('%s → 400 "Invalid cursor"', async (_l, section, cursor) => {
        const res = await page(String(SUBJECT), section, cursor as Record<string, unknown>, VIEWERS.self());
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ message: 'Invalid cursor' });
        expect(memberReads()).toEqual([]);
    });

    it('a malformed cursor is a 400 even for a caller who could not open the member (the shape check comes first)', async () => {
        const res = await page(String(SUBJECT), 'operations', { ...OP_CURSOR, before_id: 'nope' }, VIEWERS.noStaff());
        expect(res.statusCode).toBe(400);
    });

    it('there is no limit parameter: a page is 25, read 26', async () => {
        seedPages();
        const res = await call({ subset: 'personnel_history_page', id: String(SUBJECT), section: 'operations', ...OP_CURSOR, limit: '1000' }, VIEWERS.self());
        expect(res.statusCode).toBe(200);
        const rows = tableReads('operations').filter((r) => !r.head);
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((r) => r.limit === 26)).toBe(true);
    });
});

describe('who may page whom', () => {
    it('a member with no staff view permission → 403 for someone else, and nothing is read', async () => {
        const res = await page(String(SUBJECT), 'operations', OP_CURSOR, VIEWERS.noStaff());
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ message: 'You do not have permission to view this member.' });
        expect(memberReads()).toEqual([]);
    });

    it('…but pages their own record', async () => {
        const res = await page('32', 'requests', REQ_CURSOR, VIEWERS.noStaff());
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ state: 'ok', data: { rows: [], next: null } });
    });

    it('missing, cross-org, departed and Client subjects: the RECORD\'s 404, byte for byte, and no history read', async () => {
        for (const id of ['4040', String(FOREIGN), String(DEPARTED), String(CLIENT_SUBJECT), '2147483648']) {
            const rec = await call({ subset: 'personnel_record', id }, VIEWERS.peer());
            for (const section of ['operations', 'requests']) {
                const res = await page(id, section, undefined, VIEWERS.peer());
                expect(res.statusCode, `${section} ${id}`).toBe(404);
                expect(JSON.stringify(res.body), `${section} ${id}`).toBe(JSON.stringify(rec.body));
            }
        }
        expect(tableReads('operations')).toEqual([]);
        expect(tableReads('service_requests')).toEqual([]);
    });

    it('a member whose role_id names no role is the record\'s 404 too (the page\'s subject read keeps `role:roles!inner`)', async () => {
        h.db.state.tables.users.push({ id: 4041, organization_id: ORG, role_id: 404, deleted_at: null });
        const missing = await call({ subset: 'personnel_record', id: '4040' }, VIEWERS.peer());
        for (const section of ['operations', 'requests']) {
            const res = await page('4041', section, undefined, VIEWERS.peer());
            expect(res.statusCode, section).toBe(404);
            expect(JSON.stringify(res.body), section).toBe(JSON.stringify(missing.body));
        }
        expect(tableReads('operations')).toEqual([]);
        expect(tableReads('service_requests')).toEqual([]);
    });

    it('a real member in the same org is found (the 404s above are not a broken read)', async () => {
        const row = fullUserRow(4040);
        // One member in both of the fake's stores: the record's select answers from the first, the page's narrow one the second.
        h.db.state.fullUserRows.push(row);
        h.db.state.tables.users.push({ id: row.id, organization_id: row.organization_id, role_id: row.role_id, deleted_at: row.deleted_at });
        const res = await page('4040', 'operations');
        expect(res.statusCode).toBe(200);
    });
});

describe('each section keeps the record\'s own gate', () => {
    it('requests: a viewer who is neither the member nor a board reader → 403, and no request is read', async () => {
        seedPages();
        for (const viewer of [VIEWERS.hr(), VIEWERS.rosterOnly()]) {
            const res = await page(String(SUBJECT), 'requests', REQ_CURSOR, viewer);
            expect(res.statusCode).toBe(403);
            expect(res.body).toEqual({ message: 'You do not have permission to view this.' });
        }
        expect(tableReads('service_requests')).toEqual([]);
        expect(tableReads('request_responders')).toEqual([]);
    });

    it('requests: the member and a board reader get the page', async () => {
        seedPages();
        for (const viewer of [VIEWERS.self(), VIEWERS.peer(), VIEWERS.dispatcher()]) {
            const res = await page(String(SUBJECT), 'requests', REQ_CURSOR, viewer);
            expect(res.statusCode).toBe(200);
            expect((res.body as { data: { rows: unknown[] } }).data.rows).toHaveLength(25);
        }
    });

    it('operations without operations:view → 403, and no operations read', async () => {
        seedPages();
        const res = await page(String(SUBJECT), 'operations', OP_CURSOR, VIEWERS.rosterOnly());
        expect(res.statusCode).toBe(403);
        expect(tableReads('operations')).toEqual([]);
    });

    it('operations while the module is OFF → 403, and no operations read', async () => {
        seedPages();
        h.opsOn = false;
        const res = await page(String(SUBJECT), 'operations', OP_CURSOR, VIEWERS.peer());
        expect(res.statusCode).toBe(403);
        expect(tableReads('operations')).toEqual([]);
    });

    it('a switch that cannot be read → 200 unavailable, never "off", and no operations read', async () => {
        seedPages();
        h.opsOn = null;
        const res = await page(String(SUBJECT), 'operations', OP_CURSOR, VIEWERS.peer());
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ state: 'unavailable' });
        expect(tableReads('operations')).toEqual([]);
    });
});

describe('a read that fails is `unavailable`, never a 500 and never the database\'s words', () => {
    it.each([['operations', OP_CURSOR], ['service_requests', REQ_CURSOR]] as const)('%s read fails', async (table, cursor) => {
        seedPages();
        h.db.state.fail[table] = { code: '57014', message: 'canceling statement due to statement timeout' };
        const res = await page(String(SUBJECT), table === 'operations' ? 'operations' : 'requests', cursor, VIEWERS.self());
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ state: 'unavailable' });
    });

    it('a cursor the calendar lacks (2026-02-30) passes the shape check, Postgres refuses it: 200 unavailable', async () => {
        seedPages();
        for (const [section, id] of [['operations', uuid(1)], ['requests', 'SR-A00001']]) {
            const res = await page(String(SUBJECT), section, { before: '2026-02-30T10:00:00+00:00', before_id: id }, VIEWERS.self());
            expect(res.statusCode, section).toBe(200);
            expect(res.body, section).toEqual({ state: 'unavailable' });
        }
    });
});

describe('the page on the wire', () => {
    it('operations: strictly older than the cursor, 25, the next cursor, and the client\'s landing guard accepts it', async () => {
        seedPages();
        const res = await page(String(SUBJECT), 'operations', { before: '2026-08-30T10:00:00+00:00', before_id: uuid(30) }, VIEWERS.peer());
        expect(res.statusCode).toBe(200);
        const landed = pickHistoryPage(JSON.parse(JSON.stringify(res.body)), 'operations');
        expect(landed?.rows.map((r) => r.id)).toEqual(Array.from({ length: 25 }, (_, k) => uuid(29 - k)));
        expect(landed?.next).toEqual({ before: '2026-08-05T10:00:00+00:00', beforeId: uuid(5) });
        expect(landed?.rows[0]).toEqual({ id: uuid(29), name: 'Sortie 29', status: 'Concluded', at: '2026-08-29T10:00:00+00:00', role: null });
        // No count and nothing but rows and next on a page; no RSVP or attendance word.
        expect(Object.keys((res.body as { data: object }).data).sort()).toEqual(['next', 'rows']);
        expect(JSON.stringify(res.body)).not.toMatch(/attended|accepted/i);
    });

    it('requests: the last page says complete, and the landing guard reads it that way', async () => {
        seedPages();
        const res = await page(String(SUBJECT), 'requests', { before: '2026-09-05T10:00:00+00:00', before_id: 'SR-A00005' }, VIEWERS.self());
        const landed = pickHistoryPage(JSON.parse(JSON.stringify(res.body)), 'requests');
        expect(landed?.rows.map((r) => r.id)).toEqual(['SR-A00004', 'SR-A00003', 'SR-A00002', 'SR-A00001']);
        expect(landed?.next).toBeNull();
        expect(landed?.rows[0]).toEqual({ id: 'SR-A00004', serviceType: 'Rescue', status: 'Success', at: '2026-09-04T10:00:00+00:00' });
        expect(JSON.stringify(res.body)).not.toMatch(/LOC-SECRET|client|rating/i);
    });

    it('the subject lookup names the org from the session, never a query parameter', async () => {
        await call({ subset: 'personnel_history_page', id: String(SUBJECT), section: 'operations', ...OP_CURSOR, organizationId: 'org-2' }, VIEWERS.peer());
        // The page's subject read is the narrow one, under the record's own filters.
        const subjectRead = h.db.state.requests.find((r) => r.table === 'users' && r.select === RECORD_SUBJECT_ACCESS_SELECT);
        expect(subjectRead?.calls).toEqual(expect.arrayContaining([['eq', 'organization_id', ORG], ['eq', 'id', SUBJECT], ['is', 'deleted_at', null]]));
        expect(tableReads('operations').every((r) => r.calls.some(([m, c, v]) => m === 'eq' && c === 'organization_id' && v === ORG))).toBe(true);
    });
});

describe('it is not a permission-map subset (the personnel_record precedent)', () => {
    it('Client-denied on the read path, and in neither SUBSET_REQUIRED_PERMISSION nor SUBSET_REQUIRED_FEATURE', async () => {
        const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE } = await import('../api/query');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('personnel_history_page');
        expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('personnel_history_page');
        expect(SUBSET_REQUIRED_FEATURE).not.toHaveProperty('personnel_history_page');
    });
});
