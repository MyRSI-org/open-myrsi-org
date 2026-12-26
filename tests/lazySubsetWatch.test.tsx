import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
//   - a read starting and ending re-renders no useData() consumer; useIsFetching(subset) alone says it is out;
//   - useDataField(key) re-renders only when that field changes;
//   - a lazy subset is re-read by a realtime signal (the list and the by-id patch) only while a screen that shows it is
//     mounted (useWatchSubset) and a read of it has begun; a landing with no screen does not mark it loaded; the last screen
//     leaving forgets it; a signal heard while a returning screen's own read is out reads again (that read may predate the
//     write), by list, never one row into a slice nothing has re-read; a door that shows the held slice and reads nothing
//     itself (Jump to) catches it up with one read of the first watch's own, a door that reads it as it opens (the link
//     picker) with that read in its place; and the reads stop only when the last screen leaves.

const allStubs = new Map<string, Record<string, ReturnType<typeof vi.fn>>>();

const stub = () => {
    const cache: Record<string, ReturnType<typeof vi.fn>> = {};
    return new Proxy(cache, {
        get(target, prop: string) {
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            if (!(prop in target)) target[prop] = vi.fn();
            return target[prop];
        },
    });
};

for (const ctx of [
    'MembersContext', 'ConfigContext', 'OperationsContext', 'IntelContext', 'HRContext',
    'WarehouseContext', 'FleetContext',
    'GovernmentContext', 'RequestsContext', 'AnnouncementsContext', 'FinancesContext',
    'QuartermasterContext',
]) {
    const hook = 'use' + ctx.replace('Context', '');
    const s = stub();
    allStubs.set(ctx, s);
    vi.doMock(`../contexts/${ctx}`, () => ({ [hook]: () => s }));
}

type Fetch = (subset: string, options?: { force?: boolean }) => Promise<void>;
type Patch = (subset: string, id: string | number) => Promise<void>;

const core = vi.hoisted(() => ({
    fetchDataSubset: null as null | Fetch,
    patch: null as null | Patch,
    refetches: [] as string[],
}));

// One value for the provider's life, as the real DataCore's callbacks are stable (a new one per render would re-run a
// screen's mount read on every provider render).
vi.mock('../contexts/DataCoreContext', () => {
    const value = {
        rpcAction: vi.fn(async () => ({})),
        simpleAction: vi.fn(async () => ({})),
        notifyDbConnected: vi.fn(async () => {}),
        registerFetchDataSubset: (fn: Fetch) => { core.fetchDataSubset = fn; },
        registerEntityPatcher: (fn: Patch) => { core.patch = fn; },
        registerFeatureFlags: vi.fn(),
        registerViewPermissions: vi.fn(),
        registerSubsetFetcher: () => () => {},
        registerSliceSetter: () => () => {},
        applyStateData: vi.fn(),
        realtimeRefetch: vi.fn((subset: string) => { core.refetches.push(subset); }),
        retryRead: vi.fn(() => false),
        readLanded: vi.fn(),
        registerSessionCheck: () => {},
    };
    return { useDataCore: () => value };
});

const api = vi.hoisted(() => ({
    reads: [] as Array<{ subset: string; resolve: (v: unknown) => void }>,
    byId: [] as string[],
}));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: (subset: string) => new Promise((resolve) => { api.reads.push({ subset, resolve }); }),
        getInitialState: () => new Promise(() => {}),
        getPlaces: () => new Promise(() => {}),
        getWarehouseStockRow: (id: string) => { api.byId.push(id); return new Promise(() => {}); },
    },
}));

const { DataProvider, useData } = await import('../contexts/DataContext');
const { useIsFetching } = await import('../contexts/useIsFetching');
const { useWatchSubset, useSubsetCurrent } = await import('../contexts/useWatchSubset');
const { useWikiLinkTree } = await import('../components/views/wiki/editor/useWikiLinkTree');
const { useDataField } = await import('../contexts/useDataField');

/** Renders of each probe: an effect with no list runs once per commit that renders it. */
const renders = { data: 0, orgMeta: 0 };
let data: ReturnType<typeof useData>;
const flags: boolean[] = [];

/** A page that reads the whole useData() value and never isFetching. */
const DataProbe: React.FC = () => {
    const value = useData();
    React.useEffect(() => { data = value; renders.data += 1; });
    return null;
};
/** The one reader of the wiki's flag. */
const FlagProbe: React.FC = () => {
    const on = useIsFetching('wiki');
    React.useEffect(() => { if (flags.at(-1) !== on) flags.push(on); }, [on]);
    return null;
};
/** A shell reading one field. */
const OrgMetaProbe: React.FC = () => {
    useDataField('orgMeta');
    React.useEffect(() => { renders.orgMeta += 1; });
    return null;
};
/** A lazy screen: it holds a watch while mounted and reads its subset as it opens, as the real shells do. */
const Screen: React.FC<{ subset: 'warehouse' | 'wiki' }> = ({ subset }) => {
    useWatchSubset(subset);
    const { refreshWarehouse, refreshWiki } = useData();
    React.useEffect(() => { void (subset === 'warehouse' ? refreshWarehouse() : refreshWiki()); }, [subset, refreshWarehouse, refreshWiki]);
    return null;
};

const readsOf = (subset: string) => api.reads.filter(r => r.subset === subset).length;
const landAll = async (subset: string) => {
    await act(async () => { for (const r of api.reads.filter(x => x.subset === subset)) r.resolve({}); });
};
const later = () => vi.setSystemTime(Date.now() + 5_000);
/** Runs what the commit's effects scheduled (the first watch's catch-up). */
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(5); });
const signal = async (subset: string) => {
    later();
    await act(async () => { void (core.fetchDataSubset as Fetch)(subset); });
};

/** The provider with the probes, and each lazy screen named by its own key. */
const Tree: React.FC<{ screens?: Array<[key: string, subset: 'warehouse' | 'wiki']> }> = ({ screens = [] }) => (
    <DataProvider>
        <DataProbe />
        <FlagProbe />
        <OrgMetaProbe />
        {screens.map(([key, subset]) => <Screen key={key} subset={subset} />)}
    </DataProvider>
);

beforeEach(() => {
    core.fetchDataSubset = null;
    core.patch = null;
    core.refetches = [];
    api.reads = [];
    api.byId = [];
    renders.data = 0; renders.orgMeta = 0;
    flags.length = 0;
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('isFetching apart from the useData() value', () => {
    it('a read starting and ending re-renders no useData() consumer; the flag reader alone sees it out and back', async () => {
        render(<Tree />);
        const before = renders.data;
        await act(async () => { void data.refreshWiki(); });
        expect(readsOf('wiki')).toBe(1);
        expect(flags).toEqual([false, true]);
        await landAll('wiki');
        expect(flags).toEqual([false, true, false]);
        expect(renders.data).toBe(before);
    });

    it('useDataField re-renders its reader only when its own field changes', async () => {
        render(<Tree />);
        const dataBefore = renders.data;
        const before = renders.orgMeta;
        await act(async () => { data.setStateFromData({ platformSettings: { maintenance_mode: false } }); });
        expect(renders.data).toBe(dataBefore + 1);
        expect(renders.orgMeta).toBe(before);
        await act(async () => { data.setStateFromData({ orgMeta: { memberCount: 3 } }); });
        expect(renders.orgMeta).toBe(before + 1);
    });
});

describe('A lazy subset is re-read on a signal only while a screen that shows it is mounted', () => {
    it('no screen: a forced read lands, and a signal after it reads nothing (list or by-id), even once a screen opens', async () => {
        const view = render(<Tree />);
        await act(async () => { void data.refreshWarehouse(); });
        await landAll('warehouse');
        const n = readsOf('warehouse');
        await signal('warehouse');
        expect(readsOf('warehouse')).toBe(n);
        await act(async () => { void (core.patch as Patch)('warehouse_stock', 's1'); });
        expect(api.byId).toEqual([]);
        // That landing marked nothing loaded: a screen that opens reads fresh, and a signal heard while its read is out reads
        // again (the read out may predate the write). Nothing else: the screen's own read stands in for the catch-up.
        view.rerender(<Tree screens={[['a', 'warehouse']]} />);
        expect(readsOf('warehouse')).toBe(n + 1);
        await signal('warehouse');
        expect(readsOf('warehouse')).toBe(n + 2);
        await flush();
        expect(readsOf('warehouse')).toBe(n + 2);
    });

    it('watch, unwatch, and the remount reads fresh', async () => {
        const view = render(<Tree screens={[['a', 'warehouse']]} />);
        // The screen's own read as it opens.
        expect(readsOf('warehouse')).toBe(1);
        await landAll('warehouse');
        await signal('warehouse');
        expect(readsOf('warehouse')).toBe(2);
        await act(async () => { void (core.patch as Patch)('warehouse_stock', 's1'); });
        expect(api.byId).toEqual(['s1']);
        await landAll('warehouse');

        // The screen leaves: nothing is read for a signal, by list or by id.
        view.rerender(<Tree />);
        await signal('warehouse');
        expect(readsOf('warehouse')).toBe(2);
        await act(async () => { void (core.patch as Patch)('warehouse_stock', 's2'); });
        expect(api.byId).toEqual(['s1']);

        // It comes back: its own read goes out. A signal heard while that read is out reads the list again, by list or by id
        // (one row is never patched into a slice nothing has re-read): the read out may predate the write.
        view.rerender(<Tree screens={[['a', 'warehouse']]} />);
        expect(readsOf('warehouse')).toBe(3);
        await signal('warehouse');
        expect(readsOf('warehouse')).toBe(4);
        await act(async () => { void (core.patch as Patch)('warehouse_stock', 's3'); });
        expect(api.byId).toEqual(['s1']);
        expect(core.refetches).toEqual(['warehouse']);
        await landAll('warehouse');
        await signal('warehouse');
        expect(readsOf('warehouse')).toBe(5);
        await act(async () => { void (core.patch as Patch)('warehouse_stock', 's4'); });
        expect(api.byId).toEqual(['s1', 's4']);
    });

    it('two screens: the reads stop only when the last one leaves', async () => {
        const view = render(<Tree screens={[['a', 'wiki'], ['b', 'wiki']]} />);
        await landAll('wiki');
        const n = readsOf('wiki');
        view.rerender(<Tree screens={[['a', 'wiki']]} />);
        await signal('wiki');
        expect(readsOf('wiki')).toBe(n + 1);
        await landAll('wiki');
        view.rerender(<Tree />);
        await signal('wiki');
        expect(readsOf('wiki')).toBe(n + 1);
    });
});

describe('A door that shows the held slice without reading it', () => {
    let pickerTitles: string[] = [];
    let pickerStatus = '';
    const Picker: React.FC = () => {
        const { pages, status } = useWikiLinkTree(true);
        React.useEffect(() => { pickerTitles = pages.map((p) => p.title); pickerStatus = status; });
        return null;
    };
    let current: boolean | null = null;
    // Asked as it renders (the report sheet's reading, taken once): it reads the value too, so it renders with every landing.
    const Current: React.FC = () => {
        useData();
        const now = useSubsetCurrent('wiki');
        React.useEffect(() => { current = now; });
        return null;
    };
    const page = (id: string, title: string) => ({ id, title, slug: id, sortOrder: 0, classificationLevel: 0, limitingMarkers: [] });
    /** A door that only watches and reads nothing itself, as Jump to. */
    const Watcher: React.FC = () => { useWatchSubset('wiki'); return null; };
    const Doors: React.FC<{ screen?: boolean; picker?: boolean; watcher?: boolean }> = ({ screen, picker, watcher }) => (
        <DataProvider>
            <DataProbe />
            <Current />
            {screen && <Screen key="s" subset="wiki" />}
            {picker && <Picker />}
            {watcher && <Watcher />}
        </DataProvider>
    );
    const landWiki = async (title: string) => {
        await act(async () => {
            for (const r of api.reads.filter((x) => x.subset === 'wiki')) r.resolve({ wikiPages: [page('p1', title)], wikiPagesMeta: { total: 1, complete: true } });
        });
    };

    it('a link picker opened on a tree an earlier screen read catches it up once, then follows every signal', async () => {
        const view = render(<Doors screen />);
        await landWiki('Old title');
        expect(current).toBe(true);
        view.rerender(<Doors />);
        // The release lands in the commit that unmounts the screen: the next render reads it.
        view.rerender(<Doors />);
        expect(current).toBe(false);
        // A lesson's editor opens its picker on a tree nothing has followed since it was read: it offers none of it for
        // that round trip and reads it as it reads a tree it does not hold. That read is the catch-up: the first watch
        // sends none of its own.
        view.rerender(<Doors picker />);
        expect(pickerTitles).toEqual([]);
        expect(pickerStatus).toBe('loading');
        await flush();
        expect(readsOf('wiki')).toBe(2);
        expect(pickerTitles).toEqual([]);
        await landWiki('Renamed');
        expect(pickerTitles).toEqual(['Renamed']);
        expect(pickerStatus).toBe('ready');
        expect(current).toBe(true);
        // A page is renamed, deleted or reclassified elsewhere: the signal reads the tree again while the picker shows it.
        await signal('wiki');
        expect(readsOf('wiki')).toBe(3);
        view.rerender(<Doors />);
        await signal('wiki');
        expect(readsOf('wiki')).toBe(3);
    });

    it('a door that reads nothing itself (Jump to) opened on a tree an earlier screen read: the first watch catches it up once', async () => {
        const view = render(<Doors screen />);
        await landWiki('Old title');
        view.rerender(<Doors />);
        view.rerender(<Doors />);
        expect(current).toBe(false);
        // Nothing reads the tree as Jump to opens: the first watch's own read, once the commit's effects have run, is the
        // catch-up, and the tree is current only once it lands.
        view.rerender(<Doors watcher />);
        expect(readsOf('wiki')).toBe(1);
        await flush();
        expect(readsOf('wiki')).toBe(2);
        expect(current).toBe(false);
        await landWiki('Renamed');
        expect(current).toBe(true);
        await flush();
        expect(readsOf('wiki')).toBe(2);
        // It follows every signal while open, and none once it closes.
        await signal('wiki');
        expect(readsOf('wiki')).toBe(3);
        await landWiki('Renamed again');
        view.rerender(<Doors />);
        await signal('wiki');
        expect(readsOf('wiki')).toBe(3);
    });

    it('a signal heard while the picker\'s catch-up is out reads again', async () => {
        const view = render(<Doors screen />);
        await landWiki('Old title');
        view.rerender(<Doors />);
        view.rerender(<Doors picker />);
        await flush();
        expect(readsOf('wiki')).toBe(2);
        await signal('wiki');
        expect(readsOf('wiki')).toBe(3);
    });

    describe('a door opened while a read an earlier commit began is still out (a boot at Home, then the bell\'s watch)', () => {
        const Door: React.FC = () => { useWatchSubset('wiki'); return null; };
        const Held: React.FC<{ door?: boolean }> = ({ door }) => (
            <DataProvider>
                <DataProbe />
                {door && <Door />}
            </DataProvider>
        );

        it('that read is the catch-up: nothing more goes out, it lands loaded and the door follows every signal', async () => {
            const view = render(<Held />);
            await act(async () => { void data.refreshWiki(); });
            expect(readsOf('wiki')).toBe(1);
            view.rerender(<Held door />);
            await flush();
            expect(readsOf('wiki')).toBe(1);
            await landAll('wiki');
            await signal('wiki');
            expect(readsOf('wiki')).toBe(2);
        });

        it('a signal let go after that read began brings the catch-up all the same', async () => {
            const view = render(<Held />);
            await act(async () => { void data.refreshWiki(); });
            await signal('wiki');
            expect(readsOf('wiki')).toBe(1);
            view.rerender(<Held door />);
            await flush();
            expect(readsOf('wiki')).toBe(2);
        });
    });

    it('a door on a subset never read reads nothing as it opens, nor for a signal while it is open', async () => {
        const Door: React.FC = () => { useWatchSubset('warehouse'); return null; };
        const view = render(<DataProvider><Door /></DataProvider>);
        await flush();
        expect(readsOf('warehouse')).toBe(0);
        await signal('warehouse');
        expect(readsOf('warehouse')).toBe(0);
        view.unmount();
    });
});
