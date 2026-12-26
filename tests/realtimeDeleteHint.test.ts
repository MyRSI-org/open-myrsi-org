// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

/**
 * A forged realtime broadcast must not be able to delete entities from every
 * client's state.
 *
 * The org channels (`db-changes-{orgId}` / `db-staff-{orgId}`) are plain PUBLIC
 * Supabase channels, and the anon key plus the org UUID are BOTH served
 * unauthenticated — so anyone can not only join them but PUBLISH onto them.
 * Every payload is therefore untrusted, attacker-controllable input.
 *
 * patchEntityById (contexts/DataContext.tsx) used to short-circuit on
 * `opts.deleted` straight into removeFromSlice() — mutating client state from
 * payload CONTENTS with no server round-trip, so a spoofed
 * `user_update { userId, deleted: true }` removed a member from every connected
 * client's roster. `deleted` is now a HINT only: it writes the tombstone (still
 * load-bearing for the in-flight-fetch race) and falls through to the ordinary
 * by-id fetch, so a removal can only happen once the org-scoped, permission- and
 * clearance-gated *_detail read confirms the row is really gone.
 *
 * Two supporting pieces are pinned here as well:
 *   - the PATCH_DEDUP_MS window is bypassed for delete hints (otherwise a delete
 *     landing just after an update for the same entity is swallowed and the row
 *     lingers), and
 *   - apiService.getUserDetail() normalises a 404 to null — user_detail is the one
 *     detail subset that 404s instead of returning 200 + null — while a 403/500
 *     still throws so the caller fails safe into a full refetch.
 */

// ---------------------------------------------------------------------------
// Harness. DataProvider is an aggregator: it reads ~15 sibling feature contexts
// that all mount OUTSIDE it. We mock each of those hook modules (which also
// keeps the supabase realtime client out of the import graph) and capture the
// patcher DataContext registers with DataCore via registerEntityPatcher — that
// registration IS the seam DataCore's gatedPatch dispatches through, so calling
// the captured fn is exactly what an inbound broadcast does. No production code
// is refactored to make this reachable.
// ---------------------------------------------------------------------------
const h = vi.hoisted(() => {
    // Feature-context stub: named overrides pass through; everything else is a
    // stable no-op fn (the register*/CRUD surface DataProvider destructures).
    // Identity must be stable per key or the provider's effect deps churn.
    const stub = (overrides: Record<string, unknown>) => {
        const cached = new Map<string, unknown>();
        return new Proxy(overrides, {
            get(target: Record<string, unknown>, prop: string | symbol) {
                if (typeof prop !== 'string') return undefined;
                if (prop in target) return target[prop];
                if (!cached.has(prop)) cached.set(prop, vi.fn(() => () => { }));
                return cached.get(prop);
            },
        });
    };
    type Patcher = (subset: string, id: string | number, opts?: { deleted?: boolean }) => Promise<void> | void;
    const state = { roster: [] as any[], patcher: null as Patcher | null, fetcher: null as null | ((s: string) => unknown) };
    const api = {
        // The one by-id read the users patch path makes. Each test scripts it.
        getUserDetail: vi.fn(async (_id: number) => null as any),
        getStateSubset: vi.fn(async (_subset: string) => ({})),
        getInitialState: vi.fn(async () => ({})),
    };
    const dataCore = stub({
        registerEntityPatcher: vi.fn((fn: Patcher | null) => { if (fn) state.patcher = fn; }),
        registerFetchDataSubset: vi.fn((fn: ((s: string) => unknown) | null) => { if (fn) state.fetcher = fn; }),
        // realtimeRefetch -> callFetcher -> the fetcher DataContext registered.
        // Without this the stub returns a no-op and the fail-safe silently does
        // nothing, which is precisely what this suite exists to catch.
        realtimeRefetch: vi.fn((subset: string) => { void state.fetcher?.(subset); }),
        // No open stream here, so no retry stands for a failed patch (tests/signalReadRetry.test.tsx drives the real one):
        // the fail-safe is the parent bundle at once.
        retryRead: vi.fn(() => false),
    });
    // The roster slice lives in MembersContext; setAllUsers is what
    // applyToSlice('users') writes through, so it is where a removal shows up.
    const members = stub({
        allUsers: [],
        setAllUsers: vi.fn((u: unknown) => {
            state.roster = typeof u === 'function' ? (u as (p: any[]) => any[])(state.roster) : (u as any[]);
        }),
    });
    return { stub, state, api, dataCore, members };
});

vi.mock('../services/apiService', () => ({ default: h.api }));
vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => h.dataCore }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => h.members }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => h.stub({ brandingConfig: {} }) }));
vi.mock('../contexts/FleetContext', () => ({ useFleet: () => h.stub({ shipCatalog: [] }) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => h.stub({}) }));
vi.mock('../contexts/IntelContext', () => ({ useIntel: () => h.stub({}) }));
vi.mock('../contexts/HRContext', () => ({ useHR: () => h.stub({}) }));
vi.mock('../contexts/WarehouseContext', () => ({ useWarehouse: () => h.stub({}) }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => h.stub({}) }));
vi.mock('../contexts/RequestsContext', () => ({ useRequests: () => h.stub({}) }));
vi.mock('../contexts/AnnouncementsContext', () => ({ useAnnouncements: () => h.stub({}) }));
vi.mock('../contexts/FinancesContext', () => ({ useFinances: () => h.stub({}) }));
vi.mock('../contexts/QuartermasterContext', () => ({ useQuartermaster: () => h.stub({}) }));

import { DataProvider } from '../contexts/DataContext';

const MEMBER = { id: 7, name: 'Nova', updatedAt: '2026-08-01T00:00:00.000Z' };

// Mount a FRESH provider per test: patchEntityById's dedupe + tombstone maps are
// provider-scoped refs, so a fresh mount is the only way to get a clean window.
// Mirrors the Patcher type inside the vi.hoisted() factory, which is not in scope here.
type EntityPatcher = (subset: string, id: string | number, opts?: { deleted?: boolean }) => Promise<void> | void;

function mountPatcher(): EntityPatcher {
    h.state.patcher = null;
    render(React.createElement(DataProvider, null, null));
    // Re-read through an explicitly widened local: the `= null` above narrows
    // h.state.patcher to `null` for the rest of this function, so TS would otherwise
    // reduce the guarded return to `never` (render's side effect is invisible to it).
    const patcher: EntityPatcher | null = h.state.patcher;
    if (!patcher) throw new Error('DataProvider did not register an entity patcher');
    return patcher;
}

beforeEach(() => {
    vi.clearAllMocks();
    // Reset the scripted api behaviour too (clearAllMocks only clears call
    // records) so no mockResolvedValue/Once queue leaks into the next test.
    h.api.getUserDetail.mockReset().mockResolvedValue(null);
    h.api.getStateSubset.mockReset().mockResolvedValue({});
    h.api.getInitialState.mockReset().mockResolvedValue({});
    h.state.roster = [{ ...MEMBER }];
});
afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
});

describe('forged realtime delete hint — patchEntityById confirms with the server', () => {
    it('THE forged-broadcast case: a deleted:true hint always makes the permission-gated by-id read', async () => {
        const patch = mountPatcher();
        h.api.getUserDetail.mockResolvedValue({ ...MEMBER });

        await act(async () => { await patch('users', MEMBER.id, { deleted: true }); });

        // The whole point of the fix: `deleted` no longer short-circuits. The
        // spoofable payload can only ever trigger the org-scoped, permission- and
        // clearance-gated user_detail read — never a direct state mutation.
        expect(h.api.getUserDetail).toHaveBeenCalledTimes(1);
        expect(h.api.getUserDetail).toHaveBeenCalledWith(MEMBER.id);
    });

    it('a deleted:true hint the server contradicts does NOT remove the member locally', async () => {
        // FROZEN clock, deliberately. This is the test that pins the fix, so it must
        // hold in the worst case: the tombstone and `startedAt` landing in the very
        // same millisecond. patchEntityById stamps the tombstone with EXACTLY
        // startedAt and the in-flight guard compares strictly greater, so a dispatch
        // can never trip its own hint. An earlier draft of the fix took a second
        // Date.now() for the tombstone and compared >=, which tied and dropped the
        // row anyway — a forged broadcast still deleted the member. Freezing the
        // clock is what makes that regression impossible to reintroduce unnoticed.
        vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
        const patch = mountPatcher();
        h.api.getUserDetail.mockResolvedValue({ ...MEMBER });

        await act(async () => { await patch('users', MEMBER.id, { deleted: true }); });

        expect(h.api.getUserDetail).toHaveBeenCalledTimes(1);
        // Server says the member is still there → the forged hint changes nothing.
        expect(h.state.roster.map(u => u.id)).toEqual([MEMBER.id]);
    });

    it('a genuine delete still removes the member once the by-id read confirms it is gone', async () => {
        const patch = mountPatcher();
        h.api.getUserDetail.mockResolvedValue(null); // server: row is gone

        await act(async () => { await patch('users', MEMBER.id, { deleted: true }); });

        expect(h.api.getUserDetail).toHaveBeenCalledTimes(1);
        expect(h.state.roster).toEqual([]);
    });

    it('an id-ful update whose by-id read returns null removes the row even with no delete hint', async () => {
        // Removal is owned by the `!entity` branch, not by the payload flag —
        // e.g. a viewer who just lost visibility of the row.
        const patch = mountPatcher();
        h.api.getUserDetail.mockResolvedValue(null);

        await act(async () => { await patch('users', MEMBER.id); });

        expect(h.state.roster).toEqual([]);
    });

    it('fails SAFE on a throwing by-id read: no local removal, full parent refetch instead', async () => {
        const patch = mountPatcher();
        h.api.getUserDetail.mockRejectedValue(new Error('403'));
        const err = vi.spyOn(console, 'error').mockImplementation(() => { });

        await act(async () => { await patch('users', MEMBER.id, { deleted: true }); });

        expect(h.state.roster.map(u => u.id)).toEqual([MEMBER.id]);
        // users' parent load-subset is 'main' (DETAIL_SUBSET_PARENT).
        expect(h.api.getStateSubset).toHaveBeenCalledWith('main');
        err.mockRestore();
    });
});

describe('delete hints bypass the PATCH_DEDUP_MS window', () => {
    it('a delete hint straight after an update for the same id is NOT swallowed', async () => {
        const patch = mountPatcher();
        h.api.getUserDetail.mockResolvedValueOnce({ ...MEMBER }); // the update
        h.api.getUserDetail.mockResolvedValueOnce(null);          // the delete: row gone

        // Both dispatches land inside the 250ms window (real timers, back to back).
        await act(async () => { await patch('users', MEMBER.id); });
        await act(async () => { await patch('users', MEMBER.id, { deleted: true }); });

        // Without the bypass the second dispatch returns early, the confirming
        // read never happens and the deleted member lingers on every client until
        // the next full refetch.
        expect(h.api.getUserDetail).toHaveBeenCalledTimes(2);
        expect(h.state.roster).toEqual([]);
    });

    it('ordinary repeat updates for the same id are still deduped inside the window', async () => {
        const patch = mountPatcher();
        h.api.getUserDetail.mockResolvedValue({ ...MEMBER });

        await act(async () => { await patch('users', MEMBER.id); });
        await act(async () => { await patch('users', MEMBER.id); });

        expect(h.api.getUserDetail).toHaveBeenCalledTimes(1);
    });
});

describe('apiService.getUserDetail — 404 is "gone", everything else throws', () => {
    // The real service (not the module mock the provider tests use above), driven
    // through a stubbed fetch. user_detail is the ONE detail subset that 404s for a
    // missing row; without the normalisation every genuine user delete would throw
    // and drop every connected client into a full 'main' refetch.
    async function realApi() {
        const mod = await vi.importActual<typeof import('../services/apiService')>('../services/apiService');
        return mod.default;
    }

    afterEach(() => { vi.unstubAllGlobals(); });

    it('returns null on 404 (the row is gone)', async () => {
        const api = await realApi();
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 } as Response)));
        await expect(api.getUserDetail(7)).resolves.toBeNull();
    });

    it('throws on 403 — a permission denial must never be read as "deleted"', async () => {
        const api = await realApi();
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403 } as Response)));
        await expect(api.getUserDetail(7)).rejects.toThrow(/user detail/i);
    });

    it('throws on 500 — a server fault must never be read as "deleted"', async () => {
        const api = await realApi();
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500 } as Response)));
        await expect(api.getUserDetail(7)).rejects.toThrow(/user detail/i);
    });

    it('returns the row on 200', async () => {
        const api = await realApi();
        vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ...MEMBER }) } as unknown as Response)));
        await expect(api.getUserDetail(7)).resolves.toMatchObject({ id: MEMBER.id });
    });
});
