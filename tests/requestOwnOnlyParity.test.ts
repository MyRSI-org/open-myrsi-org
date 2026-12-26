import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The requester rule in SQL is the ONE rule's own predicate (lib/db/requestScope.ts readsOnlyOwnRequests)
// =============================================================================
// A reader the requester rule alone opens requests to (not the board, no crew seat: a Client by the system Client ROLE ID, or
// any reader while the Client role cannot be placed) is asked `client_id = reader` in the statement: the by-id read
// (getRequestDetail) and the scope (viewerRowScope, the window, pages, search and the recents). The statement may never leave
// out a request the rule (readsRequest) would open, nor keep one it would not:
//   - over every standing and every request's facts, readsOnlyOwnRequests => readsRequest is exactly "the reader filed it";
//   - the standing the readers build (requestReaderStanding) is the board rule and the crew rule, for viewers on and off the
//     Client role and with the role unplaced;
//   - the by-id read through a PostgREST evaluator: a Client's own request reads, another's is the missing one with no row
//     sent, a member's crew seat still opens one, and the scope's filter is the same `client_id`.

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
    fake: null as null | { tables: Record<string, Row[]>; supabase: { from(t: string): unknown }; calls: Array<{ table: string; filters: Array<[string, ...unknown[]]>; returned: number }> },
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => (h.fake as NonNullable<typeof h.fake>).supabase.from(t), rpc: async () => ({ data: null, error: null }) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { readsOnlyOwnRequests, readsRequest, requestReaderStanding, canReadRequestBoard, readsAsResponder, type RequestReaderStanding } from '../lib/db/requestScope';
import { getRequestDetail, viewerRowScope } from '../lib/db';
import { cache } from '../lib/cache';

const ORG = 'a0000000-0000-4000-8000-00000000000a';

describe('the predicate and the rule cannot drift', () => {
    const standings: RequestReaderStanding[] = [];
    for (const viewerId of [7, undefined]) for (const board of [true, false]) for (const crew of [true, false]) standings.push({ viewerId, board, crew });
    const facts = [
        { requesterId: 7, responderIds: [] },
        { requesterId: 7, responderIds: [7] },
        { requesterId: 8, responderIds: [7] },
        { requesterId: 8, responderIds: [] },
        { requesterId: null, responderIds: [7, 9] },
        { requesterId: null, responderIds: [] },
    ];

    it.each(standings)('%o: own-only reads exactly what the reader filed; anyone else is not narrowed by it', (standing) => {
        for (const f of facts) {
            if (readsOnlyOwnRequests(standing)) {
                expect(readsRequest(standing, f)).toBe(typeof standing.viewerId === 'number' && f.requesterId === standing.viewerId);
            }
        }
        expect(readsOnlyOwnRequests(standing)).toBe(!standing.board && !standing.crew);
    });

    it('the standing the readers build is the board rule and the crew rule, the Client role by its id', () => {
        const viewers = [
            { id: 7, roleId: 1, permissions: ['request:dispatch'] },
            { id: 7, roleId: 2, permissions: ['request:dispatch'] },
            { id: 7, roleId: 2, permissions: ['request:create'] },
            { id: 7, permissions: ['request:dispatch'] },
            null,
        ];
        for (const v of viewers) {
            for (const clientRoleId of [1, null]) {
                const s = requestReaderStanding(v, clientRoleId);
                expect(s).toEqual({ viewerId: v?.id, board: canReadRequestBoard(v, clientRoleId), crew: readsAsResponder(v, clientRoleId) });
            }
        }
        // A Client holding a board permission, and anyone while the role cannot be placed, read only their own.
        expect(readsOnlyOwnRequests(requestReaderStanding(viewers[0], 1))).toBe(true);
        expect(readsOnlyOwnRequests(requestReaderStanding(viewers[1], null))).toBe(true);
        // A member off the board reads by crew too; a board member reads all.
        expect(readsOnlyOwnRequests(requestReaderStanding(viewers[2], 1))).toBe(false);
        expect(readsOnlyOwnRequests(requestReaderStanding(viewers[1], 1))).toBe(false);
    });
});

describe('the by-id read and the scope put the rule in SQL', () => {
    const row = (id: string, clientId: number, responders: number[]): Row => ({
        id, organization_id: ORG, client_id: clientId, unregistered_client_rsi_handle: null, service_type: 'Medical', location: 'Yela',
        description: 'Down.', status: 'Accepted', urgency: 'High', threat_level: 'Low', lead_responder_id: null, created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z', operation_id: null, partner_org_id: null,
        client: { id: clientId, name: `C${clientId}`, avatar_url: null, rsi_handle: `c${clientId}`, role_id: 1, created_at: '2026-01-01T00:00:00Z' },
        request_responders: responders.map((u) => ({ element_id: null, crew_callsign: null, user: { id: u, name: `R${u}`, avatar_url: null, rsi_handle: `r${u}` } })),
        statusHistory: [{ status: 'Accepted', updated_at: '2026-12-01T10:00:00Z', note: 'internal', client_visible: false, updated_by: { id: 3, name: 'D', avatar_url: null } }],
    });
    const CLIENT = { id: 900, roleId: 1, permissions: ['request:create', 'request:dispatch'] };
    const CREW_MEMBER = { id: 50, roleId: 2, permissions: ['request:create'] };
    const CREWED_CLIENT = { id: 50, roleId: 1, permissions: ['request:create'] };

    beforeEach(() => {
        cache.clear();
        const f = makeFakePostgrest() as unknown as NonNullable<typeof h.fake>;
        f.tables.roles = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
        f.tables.service_requests = [row('SR-OWN001', 900, []), row('SR-OTH001', 901, [50])];
        f.tables.request_responders = [{ request_id: 'SR-OTH001', user_id: 50, created_at: '2026-12-01T10:00:00Z' }];
        f.tables.organizations = [{ id: ORG, features: {} }];
        h.fake = f;
    });

    const byIdReads = () => (h.fake as NonNullable<typeof h.fake>).calls.filter((c) => c.table === 'service_requests');

    it('a Client: their own request reads; another\'s matches no row in the statement and is the missing one', async () => {
        expect((await getRequestDetail(ORG, 'SR-OWN001', CLIENT as never))?.id).toBe('SR-OWN001');
        expect(await getRequestDetail(ORG, 'SR-OTH001', CLIENT as never)).toBeNull();
        const reads = byIdReads();
        expect(reads).toHaveLength(2);
        for (const r of reads) expect(r.filters).toContainEqual(['eq', 'client_id', 900]);
        expect(reads.map((r) => r.returned)).toEqual([1, 0]);
        expect((await viewerRowScope(CLIENT as never, ORG))?.orFilter).toBe('client_id.eq.900');
    });

    it('a Client on a crew of another\'s request still reads nothing of it; a member on that crew reads it, unfiltered', async () => {
        expect(await getRequestDetail(ORG, 'SR-OTH001', CREWED_CLIENT as never)).toBeNull();
        expect((await getRequestDetail(ORG, 'SR-OTH001', CREW_MEMBER as never))?.id).toBe('SR-OTH001');
        const [client, member] = byIdReads();
        expect(client.filters).toContainEqual(['eq', 'client_id', 50]);
        expect(member.filters.some((f) => f[1] === 'client_id')).toBe(false);
        expect((await viewerRowScope(CREW_MEMBER as never, ORG))?.orFilter).toBe('client_id.eq.50,id.in.(SR-OTH001)');
    });

    it('the Client role unplaced: every reader is own-only, a reader with no id reads nothing and asks nothing', async () => {
        (h.fake as NonNullable<typeof h.fake>).tables.roles = [];
        cache.clear();
        expect(await getRequestDetail(ORG, 'SR-OTH001', CREW_MEMBER as never)).toBeNull();
        expect(byIdReads()[0].filters).toContainEqual(['eq', 'client_id', 50]);
        const before = byIdReads().length;
        expect(await getRequestDetail(ORG, 'SR-OWN001', { roleId: 1, permissions: [] } as never)).toBeNull();
        expect(byIdReads()).toHaveLength(before);
    });
});
