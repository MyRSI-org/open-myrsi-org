import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRecordDb } from './fixtures/personnelRecordDb';
import {
    ORG, SUBJECT, PEER, CLIENT_SUBJECT, DEPARTED, FOREIGN, VIEWERS, fullUserRow, viewerOf, seedRecordOrg,
} from './fixtures/personnelRecordSeed';

// =============================================================================
// GET /api/query?subset=personnel_record — who may open a member's record
// =============================================================================
// Drives the REAL handler (api/query.ts) and the REAL reader (lib/db/memberRecord.ts) over a
// PostgREST-shaped fake (tests/fixtures/personnelRecordDb.ts); only the session and ban lookups are
// stubbed. The rules:
//   - the id is `^[1-9][0-9]{0,9}$` or a 400, before anything is read;
//   - a caller on the system Client ROLE is refused (403), their own id included, whatever their
//     role was granted — SUBSET_DENIED_TO_CLIENTS;
//   - another member's record needs a staff view permission (403 otherwise), refused before any read;
//   - a missing, cross-org, departed or Client subject is ONE answer (404, the same body), so the
//     response never says which.

const h = vi.hoisted(() => ({
    db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb>,
    currentUser: null as unknown,
    ctx: { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth', slug: 'acme' } as Record<string, unknown>,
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
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => ({}),
    findActiveBan: async () => null,
    getUserById: async () => h.currentUser,
    resolveActingUser: async (u: any) => u,
}));

const { default: handler } = await import('../api/query');
const { USER_SELECT_QUERY } = await import('../lib/db/users');

function mockRes() {
    const res: { statusCode: number; body: unknown; status: (c: number) => typeof res; json: (b: unknown) => typeof res; setHeader: () => typeof res } = {
        statusCode: 0, body: undefined,
        status: (c) => { res.statusCode = c; return res; },
        json: (b) => { res.body = b; return res; },
        setHeader: () => res,
    };
    return res;
}

async function open(id: string | string[] | undefined, viewerRow = VIEWERS.peer()) {
    h.currentUser = viewerOf(viewerRow);
    const res = mockRes();
    const query: Record<string, unknown> = { target: 'state', subset: 'personnel_record' };
    if (id !== undefined) query.id = id;
    await handler({ method: 'GET', query, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}

const recordReads = () => h.db.state.requests.filter((r) => r.table !== 'roles' && r.table !== 'organizations');

beforeEach(() => {
    h.db = makeRecordDb();
    seedRecordOrg(h.db.state, USER_SELECT_QUERY);
});

describe('the id is shape-checked before anything is read', () => {
    it.each([
        ['missing', undefined],
        ['zero', '0'],
        ['negative', '-1'],
        ['leading zero', '020'],
        ['exponent', '1e3'],
        ['decimal', '20.0'],
        ['space', ' 20'],
        ['eleven digits', '12345678901'],
        ['a word', '__proto__'],
        ['an array', ['20', '30']],
    ])('%s → 400', async (_label, id) => {
        const res = await open(id as string | string[] | undefined);
        expect(res.statusCode).toBe(400);
        expect(recordReads()).toEqual([]);
    });
});

describe('who may open it', () => {
    it('the member themselves → 200, their own record', async () => {
        const res = await open(String(SUBJECT), VIEWERS.self());
        expect(res.statusCode).toBe(200);
        const body = res.body as { subject: { id: number; isSelf: boolean } };
        expect(body.subject).toMatchObject({ id: SUBJECT, isSelf: true });
    });

    it('a peer holding a staff view permission → 200', async () => {
        const res = await open(String(SUBJECT), VIEWERS.peer());
        expect(res.statusCode).toBe(200);
        expect((res.body as { subject: { isSelf: boolean } }).subject.isSelf).toBe(false);
    });

    it('a member with no staff view permission → 403 for someone else, and nothing is read past the subject\'s one statement', async () => {
        const res = await open(String(SUBJECT), VIEWERS.noStaff());
        expect(res.statusCode).toBe(403);
        // The subject's statement rides beside the gates, so a refused open sends it once and drops it unread
        // (tests/personnelRecordWaves.test.ts holds the answer to it); nothing else of the record is read.
        expect(recordReads().map((r) => r.table)).toEqual(['users']);
    });

    it('…but may open their own', async () => {
        const res = await open('32', VIEWERS.noStaff());
        expect(res.statusCode).toBe(200);
    });

    it('a Client (by ROLE ID) is refused even for their own id, even with a drifted staff grant', async () => {
        const self = await open(String(CLIENT_SUBJECT), VIEWERS.client());
        expect(self.statusCode).toBe(403);
        expect((self.body as { message: string }).message).toBe('This area is not available to clients.');
        const other = await open(String(SUBJECT), VIEWERS.client());
        expect(other.statusCode).toBe(403);
        expect(h.db.state.requests.some((r) => r.table === 'member_record_events')).toBe(false);
    });
});

describe('a subject that is not a member here is ONE answer', () => {
    it('missing, cross-org, departed and Client subjects all read 404 with the same body', async () => {
        const bodies: unknown[] = [];
        for (const id of ['4040', String(FOREIGN), String(DEPARTED), String(CLIENT_SUBJECT), '2147483648']) {
            const res = await open(id, VIEWERS.peer());
            expect(res.statusCode, `id ${id}`).toBe(404);
            bodies.push(res.body);
        }
        expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
        // …and none of them reached a section read.
        expect(h.db.state.requests.some((r) => r.table === 'member_record_events')).toBe(false);
    });

    it('a real member in the same org is found (the 404s above are not a broken read)', async () => {
        h.db.state.fullUserRows.push(fullUserRow(4040));
        const res = await open('4040', VIEWERS.peer());
        expect(res.statusCode).toBe(200);
    });

    it('the caller from another org never reaches the reader', async () => {
        const foreign = fullUserRow(PEER, { organization_id: 'org-2' });
        const res = await open(String(SUBJECT), foreign);
        expect(res.statusCode).toBe(403);
        expect(h.db.state.requests.some((r) => r.table === 'member_record_events')).toBe(false);
    });
});

describe('it is not a permission-map subset', () => {
    it('is Client-denied on the read path and not in SUBSET_REQUIRED_PERMISSION (self or staff is not one string)', async () => {
        const { SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_PERMISSION, SUBSET_REQUIRED_FEATURE } = await import('../api/query');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('personnel_record');
        expect(SUBSET_REQUIRED_PERMISSION).not.toHaveProperty('personnel_record');
        expect(SUBSET_REQUIRED_FEATURE).not.toHaveProperty('personnel_record');
    });

    it('a record read keeps the org scope: the subject lookup names the org', async () => {
        await open(String(SUBJECT), VIEWERS.peer());
        // The peer's own subject select (recordPlanFor), the record's conduct embed among its items.
        const subjectRead = h.db.state.requests.find((r) => r.table === 'users' && r.select.includes('conductRecord:conduct_records'));
        expect(subjectRead?.select).not.toBe(USER_SELECT_QUERY);
        expect(subjectRead?.calls).toEqual(expect.arrayContaining([['eq', 'organization_id', ORG], ['eq', 'id', SUBJECT], ['is', 'deleted_at', null]]));
    });
});
