import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// RSI handle verification + the ad-hoc request claim it triggers
// =============================================================================
// Two defects, one chain:
//
//   1. `user:verify_rsi_update` promoted rsi_handle_pending to rsi_handle
//      WITHOUT ever checking the verification code against the citizen's RSI
//      profile. verifyRsiHandle() was called in exactly one place in the whole
//      codebase (auth:finalize_setup), so the handle-CHANGE path was unverified
//      — any authed user could take any handle, including another citizen's.
//      The handle is the in-game identity that intel target lookups, warrant
//      targets and request linking all key on.
//
//   2. On success it claimed matching ad-hoc service requests with
//      `.ilike('unregistered_client_rsi_handle', handle).is('client_id', null)`
//      and NO organization filter. Under the RLS-bypassing service-role key that
//      is a cross-tenant WRITE, and because the handle was unverified, '%' made
//      it match every unclaimed ad-hoc request on the platform in one call.
//
// These tests pin both halves plus the escaping, so neither can regress quietly.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** Every filter applied per table, so we can assert the org scope exists. */
        filters: [] as Array<{ table: string; verb: string; preds: Array<[string, unknown]>; likes: Array<[string, string]> }>,
        rsiVerifyResult: true,
        rsiCalls: [] as Array<{ handle: string; code: string }>,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        const likes: Array<[string, string]> = [];
        const nulls: string[] = [];
        let verb = 'select';
        let payload: unknown = null;

        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([c, v]) => String(r[c]) === String(v)) && nulls.every(c => r[c] == null));

        const settle = () => {
            state.filters.push({ table, verb, preds: [...preds], likes: [...likes] });
            if (verb === 'update') {
                const rows = matched();
                rows.forEach(r => Object.assign(r, payload));
                return { data: rows, error: null };
            }
            if (verb === 'insert') return { data: [{ id: 1, ...(payload as object) }], error: null };
            return { data: matched().map(r => ({ ...r })), error: null };
        };

        const builder: Record<string, unknown> = {
            select: () => builder,
            insert: (p: unknown) => { verb = 'insert'; payload = p; return builder; },
            update: (p: unknown) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            ilike: (c: string, p: string) => { likes.push([c, p]); return builder; },
            is: (c: string, v: unknown) => { if (v === null) nulls.push(c); return builder; },
            or: () => builder, in: () => builder, order: () => builder, limit: () => builder,
            single: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    }

    return {
        state,
        supabaseStub: {
            from: (t: string) => makeBuilder(t),
            // The verify's one-at-a-time hold (withShortLease) is had.
            rpc: async () => ({ data: true, error: null }),
            channel: () => ({ subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; }, send: () => undefined }),
            removeChannel: () => undefined,
        },
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
}));

// The real one makes a network call to robertsspaceindustries.com.
vi.mock('../lib/rsi.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/rsi')>();
    return {
        ...actual,
        verifyRsiHandle: async (handle: string, code: string) => {
            h.state.rsiCalls.push({ handle, code });
            return h.state.rsiVerifyResult;
        },
    };
});

vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined }));

import { verifyRsiUpdate, initiateRsiHandleUpdate, createUser } from '../lib/db/users';
import { escapeLikePattern } from '../lib/pgrest';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const USER = 42;

const claimFilter = () => h.state.filters.find(f => f.table === 'service_requests' && f.verb === 'update');

beforeEach(() => {
    h.state.filters = [];
    h.state.rsiCalls = [];
    h.state.rsiVerifyResult = true;
    h.state.rows = {
        users: [{ id: USER, organization_id: ORG, rsi_handle_pending: 'BobTheBuilder', rsi_verification_code: 'ORG-A1B2C3' }],
        service_requests: [
            { id: 'SR-1', organization_id: ORG, unregistered_client_rsi_handle: 'BobTheBuilder', client_id: null },
            { id: 'SR-2', organization_id: OTHER_ORG, unregistered_client_rsi_handle: 'BobTheBuilder', client_id: null },
        ],
    };
});

describe('the handle change is actually verified against RSI', () => {
    it('calls verifyRsiHandle with the pending handle and its stored code', async () => {
        await verifyRsiUpdate(USER, ORG);
        expect(h.state.rsiCalls).toEqual([{ handle: 'BobTheBuilder', code: 'ORG-A1B2C3' }]);
    });

    it('refuses the change when the code is not on the RSI profile', async () => {
        h.state.rsiVerifyResult = false;
        await expect(verifyRsiUpdate(USER, ORG)).rejects.toThrow(/verification failed/i);
        // The handle must NOT have been promoted...
        expect(h.state.rows.users[0].rsi_handle).toBeUndefined();
        // ...and no request may be claimed off the back of it.
        expect(claimFilter()).toBeUndefined();
    });

    it('promotes the handle when verification passes', async () => {
        await verifyRsiUpdate(USER, ORG);
        expect(h.state.rows.users[0].rsi_handle).toBe('BobTheBuilder');
        expect(h.state.rows.users[0].rsi_handle_pending).toBeNull();
    });

    it('fails closed without an organization', async () => {
        await expect(verifyRsiUpdate(USER, undefined as unknown as string))
            .rejects.toThrow(/organizationId is required/);
        expect(h.state.rsiCalls).toHaveLength(0);
    });
});

describe('the request claim cannot cross the tenant boundary', () => {
    it('scopes the claim UPDATE to the caller\'s org', async () => {
        await verifyRsiUpdate(USER, ORG);
        const filter = claimFilter();
        expect(filter, 'the claim UPDATE never ran').toBeTruthy();
        expect(filter!.preds).toContainEqual(['organization_id', ORG]);
    });

    it('leaves another tenant\'s matching request untouched', async () => {
        await verifyRsiUpdate(USER, ORG);
        expect(h.state.rows.service_requests.find(r => r.id === 'SR-1')!.client_id).toBe(USER);
        expect(h.state.rows.service_requests.find(r => r.id === 'SR-2')!.client_id).toBeNull();
    });

    it('escapes the handle so it cannot be a LIKE pattern', async () => {
        h.state.rows.users[0].rsi_handle_pending = 'Bob_The%Builder';
        await verifyRsiUpdate(USER, ORG);
        const [[, pattern]] = claimFilter()!.likes;
        expect(pattern).toBe('Bob\\_The\\%Builder');
    });
});

describe('a non-handle never reaches the pending column', () => {
    it.each(['%', 'Bob%', 'a\\b', 'has space', 'x'.repeat(61), ''])(
        'rejects %j at initiate time', async (bad) => {
            await expect(initiateRsiHandleUpdate(USER, bad, ORG)).rejects.toThrow(/valid RSI handle/i);
        });

    it('accepts a normal handle', async () => {
        await expect(initiateRsiHandleUpdate(USER, 'Bob_The-Builder2', ORG)).resolves.toBeTruthy();
    });

    // `_` is a LEGAL RSI handle character, so the validator must accept it —
    // which is exactly why the wildcard has to be neutralised at the query
    // layer by escapeLikePattern rather than by rejecting the input.
    it('accepts a bare underscore handle, leaving the wildcard to the escape', async () => {
        await expect(initiateRsiHandleUpdate(USER, '_', ORG)).resolves.toBeTruthy();
        expect(escapeLikePattern('_')).toBe('\\_');
    });
});

// A handle is checked trimmed, so it is stored trimmed; the row, the pending column and the claim all carry the handle
// RSI answered for, never the pasted spaces.
describe('a handle is stored as it was checked', () => {
    it('the pending handle is trimmed', async () => {
        await initiateRsiHandleUpdate(USER, '  BobNew  ', ORG);
        expect(h.state.rows.users[0].rsi_handle_pending).toBe('BobNew');
    });

    it("a new member's row and the claim of their earlier requests use the trimmed handle", async () => {
        h.state.rows.roles = ['Admin', 'Dispatcher', 'Member', 'Client'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
        const inserted: Array<Record<string, unknown>> = [];
        const from = h.supabaseStub.from;
        h.supabaseStub.from = (t: string) => {
            const b = from(t) as Record<string, (...a: unknown[]) => unknown>;
            if (t === 'users') {
                const insert = b.insert;
                b.insert = (p: unknown) => { inserted.push(p as Record<string, unknown>); return insert(p); };
            }
            return b;
        };
        try {
            await createUser({ discordId: '9001', name: 'Bob', avatarUrl: '', rsiHandle: ' BobTheBuilder ', isAdmin: false, organizationId: ORG });
        } finally {
            h.supabaseStub.from = from;
        }
        expect(inserted[0]?.rsi_handle).toBe('BobTheBuilder');
        expect(claimFilter()?.likes).toEqual([['unregistered_client_rsi_handle', 'BobTheBuilder']]);
    });
});

describe('escapeLikePattern', () => {
    it('neutralises every LIKE metacharacter, including PostgREST\'s * alias', () => {
        // Missing any one of these re-opens the hole: * is rewritten to % by
        // PostgREST before Postgres sees it, so escaping %/_/\ alone is not enough.
        expect(escapeLikePattern('a%b_c\\d*e')).toBe('a\\%b\\_c\\\\d\\*e');
    });

    it('leaves an ordinary value alone', () => {
        expect(escapeLikePattern('BobTheBuilder')).toBe('BobTheBuilder');
    });
});
