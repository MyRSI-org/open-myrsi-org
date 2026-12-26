// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { capturedRealtimeSignals, resetRealtimeCapture } from './helpers/realtimeCapture';

// =============================================================================
// Removing a handle from a request's party (request:remove_party_member). A read that failed is an error, never the
// cross-org denial (no false record); a handle not in the party is the one 404 (RECORD_GONE), nothing written or
// signalled, as the crew's own remove answers; a handle in it (any case) is removed and signalled as before; another org's
// request is today's denial. The REAL handler and removeRequestPartyMember over a one-table stub.
// =============================================================================

const ORG = '00000000-0000-4000-8000-0000000000d1';
const OTHER = '00000000-0000-4000-8000-0000000000d2';
const REQ = '00000000-0000-4000-8000-0000000000e1';
const h = vi.hoisted(() => ({
    rows: [] as Array<{ id: string; organization_id: string; secondary_client_handles: string[] | null }>,
    failRead: false,
    writes: [] as unknown[],
}));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        if (table !== 'service_requests') throw new Error(`unexpected table ${table}`);
        const eqs: Array<[string, unknown]> = [];
        let patch: Record<string, unknown> | null = null;
        const hit = () => h.rows.filter((r) => eqs.every(([c, v]) => (r as Record<string, unknown>)[c] === v));
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = (c: string, v: unknown) => { eqs.push([c, v]); return b; };
        b.update = (p: Record<string, unknown>) => { patch = p; return b; };
        b.maybeSingle = async () => (h.failRead
            ? { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
            : { data: hit()[0] ?? null, error: null });
        b.then = (ok: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
            if (patch) { h.writes.push(patch); for (const r of hit()) Object.assign(r, patch); }
            return Promise.resolve({ data: null, error: null }).then(ok, rej);
        };
        return b;
    };
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});

const { requestActions } = await import('../api/actions/requests');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');

const remove = (handle: string, organizationId = ORG) =>
    (requestActions['request:remove_party_member'] as unknown as (p: Record<string, unknown>) => Promise<unknown>)({ requestId: REQ, handle, organizationId, userId: 1 });
const add = (handle: string, organizationId = ORG) =>
    (requestActions['request:add_party_member'] as unknown as (p: Record<string, unknown>) => Promise<unknown>)({ requestId: REQ, handle, organizationId, userId: 1 });
const thrown = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);
const signals = () => capturedRealtimeSignals().filter((s) => s.event === 'request_update');

beforeEach(() => {
    h.rows = [{ id: REQ, organization_id: ORG, secondary_client_handles: ['Kestrel', 'Sparrow'] }];
    h.failRead = false;
    h.writes = [];
    resetRealtimeCapture();
});

describe("removing a request's party member", () => {
    it('the read failing: an error, never a denial (no audit record), nothing written or signalled', async () => {
        h.failRead = true;
        const e = await thrown(remove('Kestrel'));
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(SecurityDenial);
        expect(e?.message).not.toContain('canceling statement');
        expect(h.writes).toEqual([]);
        expect(signals()).toEqual([]);
    });

    it('a handle not in the party: the one 404, nothing written or signalled', async () => {
        const e = await thrown(remove('Nobody'));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ message: RECORD_GONE_WORDS, clientCode: 'RECORD_GONE', httpStatus: 404 });
        expect(h.writes).toEqual([]);
        expect(signals()).toEqual([]);
    });

    it('a handle in the party, in any case: removed and signalled', async () => {
        await remove('kestrel');
        expect(h.rows[0].secondary_client_handles).toEqual(['Sparrow']);
        expect(signals()).toHaveLength(1);
    });

    it("another org's request: today's denial, nothing written", async () => {
        const e = await thrown(remove('Kestrel', OTHER));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ message: 'Request not found in this organization', auditEvent: 'authz.cross_org.denied' });
        expect(h.writes).toEqual([]);
    });
});

// Adding a handle reads the request the same way, so a read that failed is an error, never the denial.
describe("adding a request's party member", () => {
    it('the read failing: an error, never a denial (no audit record), nothing written or signalled', async () => {
        h.failRead = true;
        const e = await thrown(add('Wren'));
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(SecurityDenial);
        expect(e?.message).not.toContain('canceling statement');
        expect(h.writes).toEqual([]);
        expect(signals()).toEqual([]);
    });

    it("a new handle is added and signalled; another org's request is today's denial", async () => {
        await add('Wren');
        expect(h.rows[0].secondary_client_handles).toEqual(['Kestrel', 'Sparrow', 'Wren']);
        expect(signals()).toHaveLength(1);
        const e = await thrown(add('Wren', OTHER));
        expect(e).toBeInstanceOf(SecurityDenial);
    });
});
