import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Blueprint Manager — crafting-request state machine
// =============================================================================
// open → claimed → ready → delivered → completed, plus cancel from any
// pre-completed state and a crafter release (claimed → open).
//
// Every edge has TWO guards that must both hold: the request is in the expected
// `from` status, AND the caller is the specific party entitled to drive that
// edge. These tests assert both halves independently, because a handler that
// checks only the status lets the wrong party advance someone else's request,
// and one that checks only the actor lets a request skip states.
//
// The load-bearing rule: delivered → completed is REQUESTER-ONLY with no
// blueprint:manage bypass. "The customer confirms receipt" is the entire point
// of the two-sided close, so an admin force-completing would forge it.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /**
         * One-shot hook fired after a SELECT has been settled, used to simulate
         * another caller mutating the row between our read and our write. Selects
         * return COPIES (as a real round-trip would), so the reader keeps the
         * snapshot it fetched.
         */
        afterSelect: null as null | (() => void),
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let payload: unknown = null;

        // `is` is modelled for real (not a passthrough): the claim transition
        // guards on `crafter_id IS NULL`, and a no-op stub would let a test that
        // is meant to prove the guard pass without it.
        const nulls: string[] = [];

        const matched = () =>
            (state.rows[table] || []).filter(r =>
                preds.every(([c, v]) => String(r[c]) === String(v)) &&
                nulls.every(c => r[c] == null));

        const settle = (): { data: Array<Record<string, unknown>>; error: unknown } => {
            if (verb === 'insert') {
                const arr = (Array.isArray(payload) ? payload : [payload]) as Array<Record<string, unknown>>;
                const base = (state.rows[table] || []).length;
                const out = arr.map((p, i) => ({ id: base + i + 1, ...p }));
                state.rows[table] = (state.rows[table] || []).concat(out);
                return { data: out, error: null };
            }
            if (verb === 'update') {
                const rows = matched();
                rows.forEach(r => Object.assign(r, payload));
                return { data: rows, error: null };
            }
            if (verb === 'delete') {
                state.rows[table] = (state.rows[table] || []).filter(r => !preds.every(([c, v]) => String(r[c]) === String(v)));
                return { data: [], error: null };
            }
            const snapshot = matched().map(r => ({ ...r }));
            const hook = state.afterSelect;
            state.afterSelect = null;
            hook?.();
            return { data: snapshot, error: null };
        };

        const builder: Record<string, unknown> = {
            select: () => builder,
            insert: (p: unknown) => { verb = 'insert'; payload = p; return builder; },
            update: (p: unknown) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            or: () => builder, in: () => builder, ilike: () => builder,
            is: (c: string, v: unknown) => { if (v === null) nulls.push(c); return builder; },
            order: () => builder, limit: () => builder,
            single: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            maybeSingle: async () => { const { data, error } = settle(); return { data: data[0] ?? null, error }; },
            then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => resolve(settle()),
        };
        return builder;
    }

    return {
        state,
        supabaseStub: {
            from: (table: string) => makeBuilder(table),
            channel: () => ({ subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; }, send: () => undefined }),
            removeChannel: () => undefined,
        },
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db error'); },
}));

import {
    claimBlueprintRequest,
    releaseBlueprintRequest,
    markBlueprintRequestReady,
    markBlueprintRequestDelivered,
    confirmBlueprintRequestReceived,
    cancelBlueprintRequest,
} from '../lib/db/blueprints';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const REQUESTER = 3;
const CRAFTER = 7;
const BYSTANDER = 9;

type Status = 'open' | 'claimed' | 'ready' | 'delivered' | 'completed' | 'cancelled';

/** Seed request #1 in a given state, plus a foreign-org request #2. */
function seed(status: Status, over: Record<string, unknown> = {}) {
    h.state.rows.blueprints = [
        { id: 5, organization_id: ORG, owner_id: CRAFTER, offers_crafting: true, item_name: 'Ballista' },
    ];
    h.state.rows.blueprint_requests = [
        {
            id: 1, organization_id: ORG, requester_id: REQUESTER,
            crafter_id: status === 'open' ? null : CRAFTER,
            blueprint_id: null, qm_catalog_id: null, item_name: 'Ballista', quantity: 1,
            materials_note: null, offer_price_uec: null, status,
            claimed_at: null, ready_at: null, delivered_at: null, completed_at: null,
            cancelled_at: null, cancel_reason: null, created_at: 't', updated_at: 't',
            ...over,
        },
        {
            id: 2, organization_id: OTHER_ORG, requester_id: 50, crafter_id: null,
            item_name: 'Foreign', quantity: 1, status: 'open', created_at: 't', updated_at: 't',
        },
    ];
}

const row = () => h.state.rows.blueprint_requests.find(r => r.id === 1)!;

beforeEach(() => { h.state.rows = {}; h.state.afterSelect = null; });

describe('the happy path walks every state in order', () => {
    it('open → claimed → ready → delivered → completed', async () => {
        seed('open');

        const claimed = await claimBlueprintRequest(1, CRAFTER, ORG);
        expect(claimed.status).toBe('claimed');
        expect(claimed.crafterId).toBe(CRAFTER);
        expect(claimed.claimedAt).toBeTruthy();
        // The claiming crafter's own registry entry is recorded as provenance.
        expect(claimed.blueprintId).toBe(5);

        const ready = await markBlueprintRequestReady(1, CRAFTER, ORG);
        expect(ready.status).toBe('ready');
        expect(ready.readyAt).toBeTruthy();

        const delivered = await markBlueprintRequestDelivered(1, CRAFTER, ORG);
        expect(delivered.status).toBe('delivered');
        expect(delivered.deliveredAt).toBeTruthy();

        const completed = await confirmBlueprintRequestReceived(1, REQUESTER, ORG);
        expect(completed.status).toBe('completed');
        expect(completed.completedAt).toBeTruthy();
    });
});

describe('only the entitled party may drive each edge', () => {
    it('a bystander cannot mark a claimed request ready', async () => {
        seed('claimed');
        await expect(markBlueprintRequestReady(1, BYSTANDER, ORG)).rejects.toThrow(/only the crafter/i);
        expect(row().status).toBe('claimed');
    });

    it('the REQUESTER cannot mark their own request ready', async () => {
        seed('claimed');
        await expect(markBlueprintRequestReady(1, REQUESTER, ORG)).rejects.toThrow(/only the crafter/i);
    });

    it('a bystander cannot mark a ready request delivered', async () => {
        seed('ready');
        await expect(markBlueprintRequestDelivered(1, BYSTANDER, ORG)).rejects.toThrow(/only the crafter/i);
        expect(row().status).toBe('ready');
    });

    it('the CRAFTER cannot confirm receipt on the requester\'s behalf', async () => {
        seed('delivered');
        await expect(confirmBlueprintRequestReceived(1, CRAFTER, ORG)).rejects.toThrow(/only the member who raised/i);
        expect(row().status).toBe('delivered');
    });

    it('a bystander cannot confirm receipt', async () => {
        seed('delivered');
        await expect(confirmBlueprintRequestReceived(1, BYSTANDER, ORG)).rejects.toThrow(/only the member who raised/i);
    });

    it('a crafter cannot claim their own request', async () => {
        seed('open', { requester_id: CRAFTER });
        await expect(claimBlueprintRequest(1, CRAFTER, ORG)).rejects.toThrow(/your own crafting request/i);
        expect(row().status).toBe('open');
    });

    it('a crafter cannot cancel someone else\'s request — they release instead', async () => {
        seed('claimed');
        await expect(cancelBlueprintRequest(1, CRAFTER, ORG, false)).rejects.toThrow(/only the requester can cancel/i);
        expect(row().status).toBe('claimed');
    });

    it('a bystander cannot release a request they did not claim', async () => {
        seed('claimed');
        await expect(releaseBlueprintRequest(1, BYSTANDER, ORG, false)).rejects.toThrow(/only the crafter who claimed/i);
    });
});

// The single most important invariant in the module.
describe('blueprint:manage cannot forge the requester\'s confirmation', () => {
    it('an admin with manage still cannot complete a delivered request', async () => {
        seed('delivered');
        await expect(confirmBlueprintRequestReceived(1, BYSTANDER, ORG)).rejects.toThrow(/only the member who raised/i);
        expect(row().status).toBe('delivered');
    });

    it('but CAN cancel it — the audited escape hatch for a stuck request', async () => {
        seed('delivered');
        const cancelled = await cancelBlueprintRequest(1, BYSTANDER, ORG, true, 'crafter went dark');
        expect(cancelled.status).toBe('cancelled');
        expect(cancelled.cancelReason).toBe('crafter went dark');
    });

    it('and CAN release a stalled claim back to the board', async () => {
        seed('claimed');
        const released = await releaseBlueprintRequest(1, BYSTANDER, ORG, true);
        expect(released.status).toBe('open');
    });
});

describe('states cannot be skipped', () => {
    it.each([
        ['ready from open', 'open' as Status, () => markBlueprintRequestReady(1, CRAFTER, ORG), /only a claimed request/i],
        ['delivered from claimed', 'claimed' as Status, () => markBlueprintRequestDelivered(1, CRAFTER, ORG), /marked ready/i],
        ['completed from ready', 'ready' as Status, () => confirmBlueprintRequestReceived(1, REQUESTER, ORG), /only a delivered request/i],
        ['claim an already-claimed request', 'claimed' as Status, () => claimBlueprintRequest(1, BYSTANDER, ORG), /only an open request/i],
        ['release an unclaimed request', 'open' as Status, () => releaseBlueprintRequest(1, CRAFTER, ORG, false), /only a claimed request/i],
        ['release a delivered request', 'delivered' as Status, () => releaseBlueprintRequest(1, CRAFTER, ORG, false), /only a claimed request/i],
    ])('refuses %s', async (_name, from, call, message) => {
        seed(from);
        await expect(call()).rejects.toThrow(message);
        expect(row().status).toBe(from);
    });

    it('release clears the crafter so the next claimer starts clean', async () => {
        seed('claimed', { blueprint_id: 5, claimed_at: 'earlier' });
        const released = await releaseBlueprintRequest(1, CRAFTER, ORG, false);
        expect(released.crafterId).toBeNull();
        expect(released.claimedAt).toBeNull();
        expect(released.blueprintId).toBeNull();
    });
});

describe('terminal states stay terminal', () => {
    it('a completed request cannot be cancelled', async () => {
        seed('completed');
        await expect(cancelBlueprintRequest(1, REQUESTER, ORG, true)).rejects.toThrow(/already closed/i);
    });

    it('a cancelled request cannot be cancelled again', async () => {
        seed('cancelled');
        await expect(cancelBlueprintRequest(1, REQUESTER, ORG, false)).rejects.toThrow(/already closed/i);
    });

    it('a cancelled request cannot be claimed', async () => {
        seed('cancelled');
        await expect(claimBlueprintRequest(1, CRAFTER, ORG)).rejects.toThrow(/only an open request/i);
    });
});

describe('cross-org isolation on every by-id transition', () => {
    it.each([
        ['claim', () => claimBlueprintRequest(2, CRAFTER, ORG)],
        ['release', () => releaseBlueprintRequest(2, CRAFTER, ORG, true)],
        ['mark ready', () => markBlueprintRequestReady(2, CRAFTER, ORG)],
        ['mark delivered', () => markBlueprintRequestDelivered(2, CRAFTER, ORG)],
        ['confirm received', () => confirmBlueprintRequestReceived(2, REQUESTER, ORG)],
        ['cancel', () => cancelBlueprintRequest(2, REQUESTER, ORG, true)],
    ])('%s refuses another tenant\'s request', async (_name, call) => {
        seed('open');
        await expect(call()).rejects.toThrow(/not found/i);
        expect(h.state.rows.blueprint_requests.find(r => r.id === 2)!.status).toBe('open');
    });
});

describe('the compare-and-swap pins the ACTOR, not just the status', () => {
    // A-B-A: comparing status alone is not enough. Crafter A reads a claimed row,
    // releases it from another connection, crafter B claims it — and A's in-flight
    // UPDATE still matches status='claimed', advancing B's job on A's behalf.
    it('an ex-crafter cannot mark ready after the request was re-claimed by someone else', async () => {
        seed('claimed');
        h.state.afterSelect = () => {
            const r = row();
            r.status = 'claimed';
            r.crafter_id = BYSTANDER;   // released and re-claimed by another member
        };
        await expect(markBlueprintRequestReady(1, CRAFTER, ORG)).rejects.toThrow(/has moved on. Refresh and try again/i);
        expect(row().status).toBe('claimed');
        expect(row().crafter_id).toBe(BYSTANDER);
    });

    it('an ex-crafter cannot mark delivered after a re-claim', async () => {
        seed('ready');
        h.state.afterSelect = () => { row().crafter_id = BYSTANDER; };
        await expect(markBlueprintRequestDelivered(1, CRAFTER, ORG)).rejects.toThrow(/has moved on. Refresh and try again/i);
        expect(row().status).toBe('ready');
    });

    it('a claim cannot land on a request that was claimed in the meantime', async () => {
        seed('open');
        h.state.afterSelect = () => { row().crafter_id = BYSTANDER; };
        await expect(claimBlueprintRequest(1, CRAFTER, ORG)).rejects.toThrow(/has moved on. Refresh and try again/i);
        expect(row().crafter_id).toBe(BYSTANDER);
    });

    it('release reports which crafter it took the claim from', async () => {
        seed('claimed');
        const released = await releaseBlueprintRequest(1, CRAFTER, ORG, false);
        // The row's own crafter_id is already null, so this is the only way the
        // manage-release path can notify the member whose claim was taken.
        expect(released.releasedCrafterId).toBe(CRAFTER);
        expect(released.crafterId).toBeNull();
    });
});

describe('concurrent transitions cannot both apply', () => {
    it('the loser of a race gets told to refresh rather than double-applying', async () => {
        seed('claimed');
        // Another caller advances the row after our guard read but before our
        // write. The UPDATE re-asserts status = 'claimed' in its WHERE, so it
        // matches nothing and we refuse rather than double-applying.
        h.state.afterSelect = () => { row().status = 'ready'; };
        await expect(markBlueprintRequestReady(1, CRAFTER, ORG)).rejects.toThrow(/has moved on. Refresh and try again/i);
        expect(row().ready_at).toBeFalsy();
    });
});
