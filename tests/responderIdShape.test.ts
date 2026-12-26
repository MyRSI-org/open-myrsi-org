// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The responder widening in getRequestsState — "a non-board viewer also sees the requests
 * they respond to" — was DEAD in production: `responderRequestIds` filtered the ids it
 * would interpolate into `id.in.(…)` through a uuid regex, and a request id is
 * `SR-` + six base-36 characters (generateRequestId, lib/db/requests.ts). Every real id
 * failed the shape and the widening resolved to []. tests/requestBoardScope.test.ts was
 * green only because it fed a uuid fixture.
 *
 * The filter now reads the one declared shape (lib/addressable.ts ENTITY_ID.request).
 * These prove the widening WORKS on real ids and that the fail-closed default holds: an
 * id of any other shape — a uuid included — is dropped before it can reach a filter string.
 */

function makeBuilder(result: { data: unknown; error: unknown }) {
    const calls: { fn: string; args: unknown[] }[] = [];
    const builder: Record<string, unknown> = {};
    for (const fn of ['select', 'eq', 'or', 'order', 'limit', 'in', 'is', 'not', 'gte']) {
        builder[fn] = (...args: unknown[]) => { calls.push({ fn, args }); return builder; };
    }
    builder.single = () => Promise.resolve(result);
    builder.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
    return { builder, calls };
}

const state: {
    responders: { data: unknown; error: unknown };
    calls: Record<string, { fn: string; args: unknown[] }[]>;
} = { responders: { data: [], error: null }, calls: {} };

vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common.js')>()),
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }),
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (table: string) => {
            const result = table === 'request_responders' ? state.responders : { data: [], error: null };
            const { builder, calls } = makeBuilder(result);
            state.calls[table] = calls;
            return builder;
        },
    },
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
}));

// A member off the board (the Member role, no board perm), not a Client: a Client is never widened.
const OFF_BOARD = { id: 42, roleId: 2, permissions: ['request:create', 'request:cancel', 'request:rate'] };
const orFilters = () => (state.calls['service_requests'] || []).filter(c => c.fn === 'or').map(c => String(c.args[0]));

beforeEach(() => {
    state.calls = {};
    state.responders = { data: [], error: null };
});

describe('responder widening — the SR- id shape', () => {
    it('widens a non-board viewer to real request ids', async () => {
        state.responders = { data: [{ request_id: 'SR-A1B2C3' }, { request_id: 'SR-000009' }], error: null };
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', OFF_BOARD);
        expect(orFilters()[0]).toBe('client_id.eq.42,id.in.(SR-A1B2C3,SR-000009)');
    });

    it('accepts the shape case-insensitively (a legacy lower-case id still widens)', async () => {
        state.responders = { data: [{ request_id: 'sr-a1b2c3' }], error: null };
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', OFF_BOARD);
        expect(orFilters()[0]).toBe('client_id.eq.42,id.in.(sr-a1b2c3)');
    });

    it('refuses a uuid-shaped id — the old accepted shape — so it never reaches the filter', async () => {
        state.responders = { data: [{ request_id: 'bbbbbbbb-0000-4000-8000-000000000002' }], error: null };
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', OFF_BOARD);
        expect(orFilters()).toEqual(['client_id.eq.42']);
    });

    it.each([
        ['too long', 'SR-A1B2C3D'],
        ['too short', 'SR-A1B2C'],
        ['wrong prefix', 'OP-A1B2C3'],
        ['a filter injection', 'SR-A1B2C3),id.in.(SR-XXXXXX'],
        ['punctuation in the body', 'SR-A1B.C3'],
        ['empty', ''],
    ])('drops an id that is %s', async (_label, bad) => {
        state.responders = { data: [{ request_id: bad }, { request_id: 'SR-GOOD01' }], error: null };
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', OFF_BOARD);
        expect(orFilters()).toEqual(['client_id.eq.42,id.in.(SR-GOOD01)']);
    });

    it('drops non-string ids without throwing', async () => {
        state.responders = { data: [{ request_id: null }, { request_id: 123 }, { request_id: undefined }, {}], error: null };
        const db = await import('../lib/db.js');
        await db.getRequestsState('org-1', OFF_BOARD);
        expect(orFilters()).toEqual(['client_id.eq.42']);
    });

    it('reads the SAME shape the address scheme declares, so the two cannot drift apart again', async () => {
        const { ENTITY_ID } = await import('../lib/addressable.js');
        expect(ENTITY_ID.request.re.test('SR-A1B2C3')).toBe(true);
        expect(ENTITY_ID.request.re.test('bbbbbbbb-0000-4000-8000-000000000002')).toBe(false);
    });
});
