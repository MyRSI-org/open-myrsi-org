import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * A request's operation link reaches a reader only when that reader may see the operation. These run the REAL readers (the window,
 * which the first load reads, a page, the detail, the recents' re-check and search) against a filter-honouring stub, a hidden
 * operation's id never in the answer, and the positive twin (a reader cleared for it, the operations manager) sees every link.
 * attachOperation refuses a hidden operation in a missing one's words.
 */

type Row = Record<string, unknown>;
type Filter = { fn: string; col: string; val: unknown };

const ORG = 'org-a';
const OP_OPEN = 'aaaaaaaa-0000-4000-8000-000000000001';
const OP_CLASSIFIED = 'aaaaaaaa-0000-4000-8000-000000000002';
const OP_MARKED = 'aaaaaaaa-0000-4000-8000-000000000003';
const OP_DRAFT_OFF = 'aaaaaaaa-0000-4000-8000-000000000004';
const OP_DRAFT_ON = 'aaaaaaaa-0000-4000-8000-000000000005';
const OP_PIN = 'aaaaaaaa-0000-4000-8000-000000000006';
const OP_OTHER_ORG = 'aaaaaaaa-0000-4000-8000-000000000007';
const HIDDEN = [OP_CLASSIFIED, OP_MARKED, OP_DRAFT_OFF, OP_OTHER_ORG];

const h = vi.hoisted(() => ({
    operations: [] as Row[],
    participants: [] as Row[],
    requests: [] as Row[],
    failOperations: false,
    writes: [] as Array<{ table: string; patch: Row }>,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const matches = (row: Row, filters: Filter[]) => filters.every((f) => {
        if (f.fn === 'eq') return row[f.col] === f.val;
        if (f.fn === 'in') return (f.val as unknown[]).includes(row[f.col]);
        return true;
    });
    const resolve = (table: string, filters: Filter[], head: boolean) => {
        if (table === 'operations') {
            if (h.failOperations) return { data: null, error: { code: '08006', message: 'down' } };
            return { data: h.operations.filter((r) => matches(r, filters)), error: null };
        }
        if (table === 'operation_participants') return { data: h.participants.filter((r) => matches(r, filters)), error: null };
        if (table === 'service_requests') {
            const rows = h.requests.filter((r) => matches(r, filters.filter((f) => f.col === 'id' || f.col === 'organization_id')));
            // A head count by id (attachOperation's request check) counts its rows; the tab counts read none.
            if (head) return { data: null, count: filters.some((f) => f.col === 'id') ? rows.length : 0, error: null };
            return { data: rows, error: null };
        }
        if (table === 'roles') return { data: [{ id: 1, name: 'Client', is_system: true }, { id: 2, name: 'Member', is_system: true }], error: null };
        return { data: [], count: 0, error: null };
    };
    const builder = (table: string) => {
        const filters: Filter[] = [];
        let head = false;
        const b: Record<string, unknown> = {};
        for (const fn of ['neq', 'gt', 'gte', 'lt', 'lte', 'or', 'order', 'limit', 'range', 'is', 'not', 'ilike', 'like', 'contains', 'overlaps', 'filter', 'match']) {
            b[fn] = () => b;
        }
        b.select = (_cols?: string, opts?: { head?: boolean }) => { head = !!opts?.head; return b; };
        b.update = (patch: Row) => { h.writes.push({ table, patch }); return b; };
        b.eq = (col: string, val: unknown) => { filters.push({ fn: 'eq', col, val }); return b; };
        b.in = (col: string, val: unknown[]) => { filters.push({ fn: 'in', col, val }); return b; };
        b.single = () => {
            const r = resolve(table, filters, false) as { data: Row[] | null; error: unknown };
            const one = Array.isArray(r.data) ? r.data[0] : null;
            return Promise.resolve(one ? { data: one, error: null } : { data: null, error: { code: 'PGRST116' } });
        };
        b.maybeSingle = () => {
            const r = resolve(table, filters, false) as { data: Row[] | null; error: unknown };
            return Promise.resolve({ data: Array.isArray(r.data) ? (r.data[0] ?? null) : null, error: r.error });
        };
        b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(resolve(table, filters, head)).then(ok, bad);
        return b;
    };
    return {
        supabase: { from: (table: string) => builder(table), rpc: () => Promise.resolve({ data: null, error: null }) },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    };
});

const { getRequestsState, getRequestDetail, getRequestsPage, readRequestRowsById, searchRequestRows } = await import('../lib/db.js');
const { attachOperation, ATTACH_OPERATION_NOT_FOUND_WORDS, ATTACH_REQUEST_NOT_FOUND_WORDS } = await import('../lib/db/requests.js');
const { withholdUnseenOperationLinks } = await import('../lib/db/opLinkVisibility.js');

const op = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, status: 'Scheduled', owner_id: 900, is_special: false, clearance_level: 0, limiting_markers: [], ...over,
});
const request = (n: number, operationId: string | null): Row => ({
    id: `SR-LINK0${n}`, organization_id: ORG, client_id: 42, unregistered_client_rsi_handle: null, service_type: 'Medical', location: 'Lorville',
    description: 'down', status: 'Accepted', urgency: 'High', threat_level: 'Low', lead_responder_id: null,
    created_at: `2026-11-2${n}T10:00:00Z`, updated_at: `2026-11-2${n}T10:00:00Z`, uec_earned: null, medigel_consumed: null, client_rating: null,
    client_feedback: null, rated: false, party_info: null, secondary_client_handles: null, door: 'client_home', queued_reason: null,
    stood_down_reason: null, operation_id: operationId, triaged_at: null, accepted_at: null, closed_at: null, rating_dismissed_at: null,
    client: { id: 42, name: 'Cara', avatar_url: null, created_at: '2026-09-01T00:00:00Z' }, request_responders: [], statusHistory: [],
});

// A board reader (request:dispatch) who opens operations at level 1 with no marker, on the roster of OP_DRAFT_ON alone. On
// the Member role (2), never the Client role (1).
const READER = { id: 50, organizationId: ORG, roleId: 2, permissions: ['request:dispatch', 'request:update', 'operations:view'], clearanceLevel: { level: 1 }, limitingMarkers: [] as Array<{ id: number }> };
// The twin: cleared for everything, holding marker 11 (still off the draft's roster: a draft is hidden from him too, unless staff).
const CLEARED = { ...READER, id: 51, clearanceLevel: { level: 9 }, limitingMarkers: [{ id: 11 }] };
// Staff: operations:manage in the host org sees every one of this org's operations, drafts included.
const MANAGER = { ...READER, id: 52, permissions: [...READER.permissions, 'operations:manage'] };
// A board reader who cannot open operations at all.
const NO_OPS = { ...READER, id: 53, permissions: ['request:dispatch', 'request:update'] };

beforeEach(() => {
    h.failOperations = false;
    h.operations = [
        op(OP_OPEN),
        op(OP_CLASSIFIED, { clearance_level: 5 }),
        op(OP_MARKED, { limiting_markers: [{ marker_id: 11 }] }),
        op(OP_DRAFT_OFF, { status: 'Planning' }),
        op(OP_DRAFT_ON, { status: 'Planning' }),
        op(OP_PIN, { is_special: true }),
        op(OP_OTHER_ORG, { organization_id: 'org-b' }),
    ];
    h.participants = [{ operation_id: OP_DRAFT_ON, user_id: READER.id }];
    h.requests = [OP_OPEN, OP_CLASSIFIED, OP_MARKED, OP_DRAFT_OFF, OP_DRAFT_ON, OP_PIN, OP_OTHER_ORG, null].map((o, i) => request(i + 1, o));
});

const linksOf = (rows: Array<{ id: string; operationId?: string | null }>) => Object.fromEntries(rows.map((r) => [r.id, r.operationId ?? null]));
const expectWithheld = (links: Record<string, string | null>) => {
    const sent = Object.values(links).filter((v): v is string => typeof v === 'string');
    for (const hidden of HIDDEN) expect(sent, `the hidden operation ${hidden} must not be sent`).not.toContain(hidden);
    expect(sent.sort()).toEqual([OP_OPEN, OP_DRAFT_ON, OP_PIN].sort());
};

describe('a request read sends no link to an operation the reader may not see', () => {
    it('the window (the first load reads it) withholds the hidden, the draft they are off and another org\'s', async () => {
        const state = await getRequestsState(ORG, READER as never);
        expectWithheld(linksOf(state.requests));
    });

    it('a page past the window does the same', async () => {
        const page = await getRequestsPage(ORG, READER as never, { before: '2026-12-01T00:00:00Z', beforeId: 'SR-ZZZZZZ' });
        expectWithheld(linksOf(page.requests));
    });

    it('the recents\' re-check and search send no link at all', async () => {
        const recheck = await readRequestRowsById(ORG, READER as never, h.requests.map((r) => String(r.id)));
        expect(recheck).toHaveLength(h.requests.length);
        const found = await searchRequestRows(ORG, READER as never, ['down'], 50);
        expect(found.requests).toHaveLength(h.requests.length);
        for (const row of [...recheck, ...found.requests]) {
            expect(row).not.toHaveProperty('operationId');
            for (const id of [...HIDDEN, OP_OPEN, OP_DRAFT_ON, OP_PIN]) expect(JSON.stringify(row)).not.toContain(id);
        }
    });

    it('the detail reads empty for a hidden operation and keeps a visible one', async () => {
        for (const [i, id] of [OP_OPEN, OP_CLASSIFIED, OP_MARKED, OP_DRAFT_OFF, OP_DRAFT_ON, OP_PIN, OP_OTHER_ORG].entries()) {
            const detail = await getRequestDetail(ORG, `SR-LINK0${i + 1}`, READER as never);
            expect(detail?.operationId ?? null, id).toBe(HIDDEN.includes(id) ? null : id);
        }
    });

    it('the twin: a reader cleared for it sees the classified and marked links; the manager sees every one of this org\'s', async () => {
        const cleared = linksOf((await getRequestsState(ORG, CLEARED as never)).requests);
        expect(Object.values(cleared).filter(Boolean).sort()).toEqual([OP_OPEN, OP_CLASSIFIED, OP_MARKED, OP_PIN].sort());
        const manager = linksOf((await getRequestsState(ORG, MANAGER as never)).requests);
        expect(Object.values(manager).filter(Boolean).sort()).toEqual([OP_OPEN, OP_CLASSIFIED, OP_MARKED, OP_DRAFT_OFF, OP_DRAFT_ON, OP_PIN].sort());
    });

    it('a reader who cannot open operations gets no link at all, and a failed operations read withholds every link', async () => {
        expect(Object.values(linksOf((await getRequestsState(ORG, NO_OPS as never)).requests)).filter(Boolean)).toEqual([]);
        h.failOperations = true;
        expect(Object.values(linksOf((await getRequestsState(ORG, MANAGER as never)).requests)).filter(Boolean)).toEqual([]);
        const rows = [{ id: 'SR-X', operationId: OP_OPEN }] as never[];
        expect((await withholdUnseenOperationLinks(ORG, rows, MANAGER as never))[0]).toMatchObject({ operationId: null });
    });
});

describe('attachOperation links only an operation the actor may see', () => {
    beforeEach(() => {
        h.requests = [request(1, null)];
        h.writes = [];
    });
    it('refuses a hidden operation, a draft they are off and another org\'s in the words a missing one gets', async () => {
        const missing = await attachOperation('SR-LINK01', 'aaaaaaaa-0000-4000-8000-0000000000ff', ORG, READER as never).catch((e: Error) => e.message);
        expect(missing).toBe(ATTACH_OPERATION_NOT_FOUND_WORDS);
        for (const hidden of HIDDEN) {
            const said = await attachOperation('SR-LINK01', hidden, ORG, READER as never).then(() => 'linked', (e: Error) => e.message);
            expect(said, hidden).toBe(missing);
        }
        expect(h.writes, 'nothing was linked').toEqual([]);
    });
    it('links one they may see, and refuses an actor with no operations view', async () => {
        h.writes = [];
        await expect(attachOperation('SR-LINK01', OP_OPEN, ORG, READER as never)).resolves.toBeUndefined();
        expect(h.writes).toEqual([{ table: 'service_requests', patch: { operation_id: OP_OPEN } }]);
        await expect(attachOperation('SR-LINK01', OP_DRAFT_ON, ORG, READER as never)).resolves.toBeUndefined();
        await expect(attachOperation('SR-LINK01', OP_OPEN, ORG, NO_OPS as never)).rejects.toThrow(ATTACH_OPERATION_NOT_FOUND_WORDS);
        await expect(attachOperation('SR-LINK01', null, ORG, NO_OPS as never)).resolves.toBeUndefined();
    });
});

// Review (withheld, MEDIUM 2): a reader who may not see the linked operation reads the request as unlinked, so the link already
// there is replaced or cleared only by an actor who may see ITS operation, refused in the missing request's words (no operation
// named), and the write lands only over the link that was judged.
describe('a link the actor may not see is never replaced or cleared by them', () => {
    beforeEach(() => {
        h.requests = [request(1, OP_CLASSIFIED)];
        h.writes = [];
    });
    it('an uncleared dispatcher reads it unlinked, and attaching a visible operation over it is refused, nothing written', async () => {
        expect((await getRequestDetail(ORG, 'SR-LINK01', READER as never))?.operationId ?? null).toBeNull();
        const said = await attachOperation('SR-LINK01', OP_OPEN, ORG, READER as never).then(() => 'linked', (e: Error) => e.message);
        expect(said).toBe(ATTACH_REQUEST_NOT_FOUND_WORDS);
        expect(said).toBe(await attachOperation('SR-NOSUCH', OP_OPEN, ORG, READER as never).then(() => 'linked', (e: Error) => e.message));
        expect(h.writes).toEqual([]);
    });
    it('a member with no operations view cannot clear it, nor can one off a draft it names', async () => {
        await expect(attachOperation('SR-LINK01', null, ORG, NO_OPS as never)).rejects.toThrow(ATTACH_REQUEST_NOT_FOUND_WORDS);
        h.requests = [request(1, OP_DRAFT_OFF)];
        await expect(attachOperation('SR-LINK01', null, ORG, CLEARED as never)).rejects.toThrow(ATTACH_REQUEST_NOT_FOUND_WORDS);
        expect(h.writes).toEqual([]);
    });
    it('the positive twin: a cleared member replaces or clears it; a failed read changes nothing', async () => {
        await expect(attachOperation('SR-LINK01', OP_OPEN, ORG, CLEARED as never)).resolves.toBeUndefined();
        await expect(attachOperation('SR-LINK01', null, ORG, CLEARED as never)).resolves.toBeUndefined();
        await expect(attachOperation('SR-LINK01', null, ORG, MANAGER as never)).resolves.toBeUndefined();
        expect(h.writes).toEqual([
            { table: 'service_requests', patch: { operation_id: OP_OPEN } },
            { table: 'service_requests', patch: { operation_id: null } },
            { table: 'service_requests', patch: { operation_id: null } },
        ]);
        h.writes = [];
        h.failOperations = true;
        await expect(attachOperation('SR-LINK01', null, ORG, CLEARED as never)).rejects.toThrow('could not be checked');
        expect(h.writes).toEqual([]);
    });
});

describe('a client act on another\'s request answers as a missing one (the clients look, LOW 2)', () => {
    beforeEach(() => {
        h.requests = [request(1, null)];
    });
    it('rate and cancel: another member and a missing id get byte-identical words', async () => {
        const { rateRequest, cancelServiceRequest } = await import('../lib/db/requests.js');
        const said = async (p: Promise<unknown>) => p.then(() => 'done', (e: Error) => e.message);
        expect(await said(rateRequest('SR-LINK01', 5, '', 77, ORG))).toBe(await said(rateRequest('SR-NOSUCH', 5, '', 77, ORG)));
        expect(await said(cancelServiceRequest('SR-LINK01', 77, ORG))).toBe(await said(cancelServiceRequest('SR-NOSUCH', 77, ORG)));
        expect(await said(cancelServiceRequest('SR-LINK01', 77, ORG))).toBe('Request not found or access denied.');
    });
});
