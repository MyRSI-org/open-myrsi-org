import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// The places slice (contexts/QuartermasterContext.tsx)
// =============================================================================
// The org's places live beside the QM slices but are org-level: this pins how a `places`
// response lands. The server answers `{ places, archivedCount }`; a bare array is taken
// too. A malformed answer keeps the last good list (it must not blank every picker), a
// failed FIRST load is an error state, and a failed REFRESH keeps the list on screen.
// archivedCount is what keeps an all-archived org out of Quartermaster's first-run screen.

const core = vi.hoisted(() => ({ setters: new Map<string, (data: unknown) => void>() }));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({ registerSliceSetter: (key: string, fn: (data: unknown) => void) => { core.setters.set(key, fn); return () => {}; } }),
}));

const { QuartermasterProvider, useQuartermaster, readPlacesPayload, activePlaces } = await import('../contexts/QuartermasterContext');

let ctx: ReturnType<typeof useQuartermaster>;
const Probe: React.FC = () => {
    const value = useQuartermaster();
    React.useEffect(() => { ctx = value; }, [value]);
    return null;
};

const boot = () => render(<QuartermasterProvider><Probe /></QuartermasterProvider>);
afterEach(cleanup);

const place = (id: number, name: string, archivedAt: string | null = null) => ({
    id, organizationId: 'org-1', name, type: 'hangar', parentId: null, description: null, sortOrder: 0,
    createdAt: '', updatedAt: '', archivedAt, usage: { stockRows: 0, qmItems: 0, openIssuances: 0, openRequests: 0 },
});

describe('readPlacesPayload', () => {
    it('takes { places, archivedCount } and a bare array', () => {
        expect(readPlacesPayload({ places: [place(1, 'A')], archivedCount: 4 })).toEqual({ places: [place(1, 'A')], archivedCount: 4 });
        expect(readPlacesPayload([place(1, 'A')])?.places).toHaveLength(1);
    });

    it('without a server count, counts the archived rows it was sent', () => {
        expect(readPlacesPayload({ places: [place(1, 'A'), place(2, 'B', '2026-09-01T00:00:00Z')] })?.archivedCount).toBe(1);
        expect(readPlacesPayload([place(1, 'A')])?.archivedCount).toBe(0);
    });

    it('rejects a malformed answer and drops malformed rows', () => {
        expect(readPlacesPayload(null)).toBeNull();
        expect(readPlacesPayload({ places: 'x' })).toBeNull();
        expect(readPlacesPayload({})).toBeNull();
        expect(readPlacesPayload({ places: [place(1, 'A'), { id: 'x' }, null] })?.places.map(p => p.id)).toEqual([1]);
        expect(readPlacesPayload({ places: [], archivedCount: -3 })?.archivedCount).toBe(0);
    });
});

describe('activePlaces', () => {
    it('drops archived places and keeps the order', () => {
        const all = [place(1, 'A'), place(2, 'B', '2026-09-01T00:00:00Z'), place(3, 'C')];
        expect(activePlaces(all).map(p => p.id)).toEqual([1, 3]);
    });
});

describe('the places slice', () => {
    it('starts idle, and a landed response makes it ready with its count', () => {
        boot();
        expect(ctx.placesStatus).toBe('idle');
        act(() => { ctx.landPlaces({ places: [place(1, 'A')], archivedCount: 2 }); });
        expect(ctx.placesStatus).toBe('ready');
        expect(ctx.places.map(p => p.name)).toEqual(['A']);
        expect(ctx.placesArchivedCount).toBe(2);
    });

    it('a malformed response keeps the last good list', () => {
        boot();
        act(() => { ctx.landPlaces({ places: [place(1, 'A')] }); });
        act(() => { ctx.landPlaces({ nope: true }); });
        expect(ctx.places.map(p => p.name)).toEqual(['A']);
        expect(ctx.placesStatus).toBe('ready');
    });

    it('a failed first load is an error; a failed refresh keeps the list', () => {
        boot();
        act(() => { ctx.failPlaces(); });
        expect(ctx.placesStatus).toBe('error');
        act(() => { ctx.landPlaces({ places: [place(1, 'A')] }); });
        act(() => { ctx.failPlaces(); });
        expect(ctx.placesStatus).toBe('ready');
        expect(ctx.places).toHaveLength(1);
    });

    it('a first answer that is not a places list is a failed load, never a wait for ever', () => {
        boot();
        act(() => { ctx.landPlaces({ nope: true }); });
        expect(ctx.placesStatus).toBe('error');
        act(() => { ctx.landPlaces({ places: [] }); });
        expect(ctx.placesStatus).toBe('ready');
    });

    it('refreshPlaces forwards its options to the registered refresher', async () => {
        boot();
        const fn = vi.fn(async () => {});
        let unreg: () => void = () => {};
        act(() => { unreg = ctx.registerRefreshPlaces(fn); });
        await act(async () => { await ctx.refreshPlaces({ includeArchived: true, withUsage: true }); });
        expect(fn).toHaveBeenCalledWith({ includeArchived: true, withUsage: true });
        act(() => { unreg(); });
        await act(async () => { await ctx.refreshPlaces(); });
        expect(fn).toHaveBeenCalledTimes(1);
    });
});

describe("the org's kit catalogue says whether it has landed", () => {
    it('loading until it lands; a first read that failed is an error, Try again waits, a landed one is ready', async () => {
        boot();
        expect(ctx.qmCatalogStatus).toBe('loading');
        let answer: 'fail' | 'land' = 'fail';
        act(() => {
            ctx.registerRefreshQuartermaster(async (opts) => {
                if (answer === 'fail') opts?.onFailed?.();
                else core.setters.get('qmCatalog')?.({ qmCatalog: [] });
            });
        });
        await act(async () => { await ctx.refreshQuartermaster(); });
        expect(ctx.qmCatalogStatus).toBe('error');
        answer = 'land';
        await act(async () => { await ctx.refreshQuartermaster(); });
        expect(ctx.qmCatalogStatus).toBe('ready');
        // A refresh that failed over a list held keeps it.
        answer = 'fail';
        await act(async () => { await ctx.refreshQuartermaster(); });
        expect(ctx.qmCatalogStatus).toBe('ready');
    });

    it('an answer without it, or with one that is no list, ends the wait as a failure; a superseded ask says nothing', async () => {
        boot();
        let answer: unknown = {};
        act(() => { ctx.registerRefreshQuartermaster(async () => { core.setters.get('qmCatalog')?.(answer); }); });
        await act(async () => { await ctx.refreshQuartermaster(); });
        expect(ctx.qmCatalogStatus).toBe('error');
        answer = { qmCatalog: 'none' };
        await act(async () => { await ctx.refreshQuartermaster(); });
        expect(ctx.qmCatalogStatus).toBe('error');
        expect(ctx.qmCatalog).toEqual([]);
        // Two asks out: the older, overtaken, lands nothing and is not a failure while the newer is out.
        const ends: Array<() => void> = [];
        act(() => { ctx.registerRefreshQuartermaster(() => new Promise<void>((r) => { ends.push(r); })); });
        act(() => { void ctx.refreshQuartermaster(); void ctx.refreshQuartermaster(); });
        await act(async () => { ends[0](); });
        expect(ctx.qmCatalogStatus).toBe('loading');
        await act(async () => { core.setters.get('qmCatalog')?.({ qmCatalog: [] }); ends[1](); });
        expect(ctx.qmCatalogStatus).toBe('ready');
        // A list held stays over an answer without one.
        answer = {};
        act(() => { ctx.registerRefreshQuartermaster(async () => { core.setters.get('qmCatalog')?.(answer); }); });
        await act(async () => { await ctx.refreshQuartermaster(); });
        expect(ctx.qmCatalogStatus).toBe('ready');
    });

    it('a payload about something else says nothing about it', () => {
        boot();
        act(() => { core.setters.get('qmCatalog')?.({ qmOverview: null }); });
        expect(ctx.qmCatalogStatus).toBe('loading');
    });
});

describe('apiService.getPlaces', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it('reads the places subset as a GET, asking for archived places and usage only when told to', async () => {
        const apiService = (await import('../services/apiService')).default;
        const urls: string[] = [];
        const methods: (string | undefined)[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            urls.push(url);
            methods.push(init?.method);
            return new Response(JSON.stringify({ places: [], archivedCount: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
        }));
        await apiService.getPlaces({ includeArchived: true });
        await apiService.getPlaces();
        await apiService.getPlaces({ includeArchived: true, withUsage: true });
        await apiService.getPlaces({ withUsage: true });
        await apiService.getPlaces({ includeArchived: false, withUsage: false });
        expect(urls).toEqual([
            '/api/query?target=state&subset=places&archived=1',
            '/api/query?target=state&subset=places',
            '/api/query?target=state&subset=places&archived=1&usage=1',
            '/api/query?target=state&subset=places&usage=1',
            '/api/query?target=state&subset=places',
        ]);
        expect(methods).toEqual([undefined, undefined, undefined, undefined, undefined]);
    });

    it('a refused read throws', async () => {
        const apiService = (await import('../services/apiService')).default;
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 403 })));
        await expect(apiService.getPlaces()).rejects.toThrow('Failed to fetch places');
    });
});
