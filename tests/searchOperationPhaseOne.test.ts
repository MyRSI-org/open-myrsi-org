import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The operation kind's phase one runs at once. While the viewer's seats are still being read, the word legs are already
// in flight; and the answer is the same rows the gate gave in sequence (the verdict's facts arm still admits a Planning
// or PIN operation only on the viewer's roster).
// =============================================================================

const h = vi.hoisted(() => ({
    fake: null as null | { client: { from: (t: string) => unknown; rpc: (f: string, a: Record<string, unknown>) => unknown } },
    release: null as null | (() => void),
    held: null as null | Promise<void>,
}));

/** A builder whose read waits on `gate` before it is sent: every chained call returns the held proxy. */
function heldBuilder(b: Record<string, unknown>, gate: Promise<void>): Record<string, unknown> {
    const p: Record<string, unknown> = new Proxy({}, {
        get(_t, prop) {
            if (prop === 'then') return (f?: (v: unknown) => unknown, r?: (e: unknown) => unknown) => gate.then(() => (b.then as (f?: unknown, r?: unknown) => Promise<unknown>)(f, r));
            const v = b[prop as string];
            return typeof v === 'function' ? (...a: unknown[]) => { (v as (...x: unknown[]) => unknown)(...a); return p; } : v;
        },
    });
    return p;
}

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return {
        ...actual,
        supabase: {
            from: (t: string) => {
                if (!h.fake) throw new Error('no fake');
                const b = h.fake.client.from(t) as Record<string, unknown>;
                return t === 'operation_participants' && h.held ? heldBuilder(b, h.held) : b;
            },
            rpc: (f: string, a: Record<string, unknown>) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.rpc(f, a); },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

import { cache } from '../lib/cache';
import { searchOperationRows } from '../lib/db/opSearch';
import { baseWorld, fakeOf, VIEWERS, ORG, TERM, uuid } from './fixtures/searchWorld';

beforeEach(() => {
    cache.clear();
    h.held = new Promise<void>((resolve) => { h.release = resolve; });
});

describe("the operation kind's phase one runs its legs at once", () => {
    it("the word legs are sent while the viewer's seats are still being read, and the gate admits the same rows", async () => {
        const fake = fakeOf(baseWorld());
        h.fake = fake;
        const pending = searchOperationRows(ORG, VIEWERS.member, [TERM], 21);
        for (let i = 0; i < 20; i++) await Promise.resolve();
        const sent = fake.state.requests.map((r) => r.table);
        expect(sent).not.toContain('operation_participants');
        expect(sent.filter((t) => t === 'operations').length).toBeGreaterThanOrEqual(2);
        h.release!();
        const { ops, cut } = await pending;
        // The member reads the open one and the PIN operation they are seated on, nothing above them or another org's.
        expect(ops.map((o) => o.id).sort()).toEqual([uuid(101), uuid(106)]);
        expect(cut).toBe(false);
    });

    it('a viewer on no roster and with no grant sends no facts leg: the open arm and their own leg alone', async () => {
        h.held = null;
        const w = baseWorld();
        const fake = fakeOf({ ...w, participants: [] });
        h.fake = fake;
        const { ops } = await searchOperationRows(ORG, VIEWERS.member, [TERM], 21);
        expect(ops.map((o) => o.id)).toEqual([uuid(101)]);
        const phaseOne = fake.state.requests.filter((r) => r.table === 'operations');
        // Two phase-one legs (open arm, own) and the phase-two read of the rows kept.
        expect(phaseOne).toHaveLength(3);
    });
});
