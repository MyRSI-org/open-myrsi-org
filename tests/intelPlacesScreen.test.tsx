import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The Index's Place facet (the catalogue picker filing uses; the match said to be the exact place; the place asked as
// `place=` and named from the answer after a reload), the place in the address (`place=`, only with the Index), and the By
// place page (the catalogue tree with the server's counts; a place with records filed at it opens the Index on it; a failed
// read says so, never a 0). Each rule fails if it is undone.
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    fail: {} as Record<string, number>,
    calls: [] as string[],
    rpc: vi.fn(),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.calls.push(q);
            const key = q.split('&')[0];
            if (h.fail[key] !== undefined) throw Object.assign(new Error('nope'), { status: h.fail[key] });
            return h.answers[key];
        },
    },
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => String(iso ?? ''), time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: () => true }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import IntelIndex from '../components/views/intel/IntelIndex';
import IntelPlaces from '../components/views/intel/IntelPlaces';
import { NO_INDEX_FILTER, indexQuery, isIndexFiltered, placeTree, type IndexFilter } from '../components/views/intel/intelScreensModel';
import { formatAddress, parseAddress } from '../lib/addressable';
import type { IntelPlaceRow } from '../lib/intelReads';
import { INTEL_PAGE_FRAME } from '../components/views/intel/shell/intelShellModel';

const figures = { records: 4, hostile: 0, underWatch: 0, goingStale: 0, total: 3, awaiting: 0, oldestAwaitingAt: null, filedWeek: 1, filedWeekMembers: 1, filedWeekSources: 0 };
const indexAnswer = (extra: Record<string, unknown> = {}) => ({
    intelIndex: [], intelIndexNext: null, intelIndexMeta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null },
    intelIndexCounts: { hostile: 0, caution: 0, watch: 0, unknown: 0, not_checked: 0 }, intelIndexFigures: figures, intelIndexAbove: 0, ...extra,
});
const counts = (records: number, recent: number, subjects: number) => ({ records, recent, subjects });
const KINDS: Record<string, IntelPlaceRow['kind']> = { Stanton: 'star_system', Hurston: 'planet', Lorville: 'city' };
const placeRow = (key: number, name: string | null, parentKey: number | null, here: ReturnType<typeof counts>, within: ReturnType<typeof counts>): IntelPlaceRow =>
    ({ key, name, path: null, kind: KINDS[name ?? ''] ?? null, parentKey, here, within });

beforeEach(() => {
    h.answers = {
        intel_index: indexAnswer(),
        intel_bulletins: { intelBulletins: [], intelBulletinsNext: null },
        intel_tasks: { intelTasks: [], intelTasksNext: null },
        intel_places: { intelPlaces: [
            placeRow(1, 'Stanton', null, counts(0, 0, 0), counts(4, 1, 3)),
            placeRow(2, 'Hurston', 1, counts(1, 0, 1), counts(3, 1, 2)),
            placeRow(3, 'Lorville', 2, counts(2, 1, 2), counts(2, 1, 2)),
        ] },
    };
    h.fail = {};
    h.calls = [];
    h.rpc.mockReset();
});
afterEach(cleanup);

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function IndexHarness({ start = NO_INDEX_FILTER }: { start?: IndexFilter }) {
    const [filter, setFilter] = React.useState<IndexFilter>(start);
    return (
        <>
            <output data-testid="filter-place">{filter.place === null ? 'none' : String(filter.place)}</output>
            <IntelIndex filter={filter} setFilter={setFilter} onOpenSubject={() => undefined} onQueue={null} onBulletins={null} onFile={null} verifier={false} board={false} />
        </>
    );
}

describe('the Index: a Place facet that matches the exact place', () => {
    it('asks the server for the place, names it from the answer and says the match is exact', async () => {
        h.answers.intel_index = indexAnswer({ intelIndexPlace: { key: 3, name: 'Lorville', path: 'Stanton > Hurston > Lorville' } });
        render(<IndexHarness start={{ ...NO_INDEX_FILTER, place: 3 }} />);
        await settle();
        expect(h.calls.some((q) => q.startsWith('intel_index&') && q.includes('&place=3'))).toBe(true);
        expect(screen.getByTestId('intel-index-place-exact').textContent).toBe('Records filed at Lorville exactly. Places within it are not included.');
    });

    it('picks a place from the catalogue (the picker filing uses) and narrows the Index to it', async () => {
        h.rpc.mockResolvedValue([{ id: 7, name: 'Grim HEX', path: 'Stanton > Crusader > Yela > Grim HEX', kind: 'space_station', isArmistice: true }]);
        render(<IndexHarness />);
        await settle();
        expect(screen.queryByTestId('intel-index-place-exact')).toBeNull();
        fireEvent.click(screen.getAllByRole('button', { name: /^Place/ })[0]);
        fireEvent.click(await screen.findByRole('menuitemradio', { name: /Choose from the catalogue/ }));
        const picker = await screen.findByTestId('intel-index-place-picker');
        fireEvent.change(within(picker).getByRole('searchbox'), { target: { value: 'grim' } });
        await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
        expect(h.rpc).toHaveBeenCalledWith('system:search_locations', expect.objectContaining({ query: 'grim' }));
        fireEvent.click(await within(picker).findByRole('button', { name: /Grim HEX/ }));
        await settle();
        expect(screen.getByTestId('filter-place').textContent).toBe('7');
        expect(screen.queryByTestId('intel-index-place-picker')).toBeNull();
        expect(screen.getByTestId('intel-index-place-exact').textContent).toContain('Grim HEX exactly');
        expect(h.calls.some((q) => q.includes('&place=7'))).toBe(true);
    });

    it('the place is a filter of the Index: it counts as narrowed and rides the query only as a catalogue key', () => {
        expect(isIndexFiltered({ ...NO_INDEX_FILTER, place: 3 })).toBe(true);
        expect(indexQuery({ ...NO_INDEX_FILTER, place: 3 }, 25, null, false)).toBe('intel_index&limit=25&place=3');
        expect(indexQuery(NO_INDEX_FILTER, 25, null, false)).toBe('intel_index&limit=25');
    });
});

describe('the place in the address', () => {
    it('rides only with the Index, as `place=`, and comes back from it', () => {
        expect(formatAddress('/', { view: 'intel', intelPage: 'index', intelPlace: 3 })).toBe('/?view=intel&page=index&place=3');
        expect(parseAddress('?view=intel&page=index&place=3')).toMatchObject({ view: 'intel', intelPage: 'index', intelPlace: 3 });
        // Not on another page, not beside the advisory filter, and never a word that is not a catalogue key.
        expect(parseAddress('?view=intel&page=watch&place=3').intelPlace).toBeUndefined();
        expect(parseAddress('?view=intel&page=index&has=advisory&place=3').intelPlace).toBeUndefined();
        expect(parseAddress('?view=intel&page=index&place=Lorville').intelPlace).toBeUndefined();
        expect(parseAddress('?view=intel&page=index&place=0').intelPlace).toBeUndefined();
        expect(formatAddress('/', { view: 'intel', intelPage: 'watch', intelPlace: 3 })).toBe('/?view=intel&page=watch');
        expect(parseAddress('?view=intel&page=places')).toMatchObject({ view: 'intel', intelPage: 'places' });
    });
});

// x6-hub: the Index and By place draw their own body under the shell's page tabs, in the frame every Intelligence page takes
// (the shell's test mocks these bodies, so the frame is held here).
describe('the Index and By place take the Intelligence page frame', () => {
    it('each page body carries INTEL_PAGE_FRAME', async () => {
        render(<IndexHarness />);
        await settle();
        const frame = INTEL_PAGE_FRAME.split(' ');
        expect(document.querySelector('[data-page-body]')).toHaveClass(...frame);
        cleanup();
        render(<IntelPlaces onOpenPlace={() => undefined} />);
        await settle();
        expect(document.querySelector('[data-page-body]')).toHaveClass(...frame);
    });
});

describe('By place: the catalogue tree with the server\'s counts', () => {
    it('draws the tree with each place\'s counts within, and opens the Index only on a place with records filed at it', async () => {
        const opened: number[] = [];
        render(<IntelPlaces onOpenPlace={(k) => opened.push(k)} />);
        await settle();
        expect(h.calls).toEqual(['intel_places']);
        const stanton = document.querySelector('[data-place="1"]') as HTMLElement;
        expect(within(stanton).getAllByTestId('intel-place-counts')[0].textContent).toBe('4 records3 subjects1 recent');
        // Stanton holds nothing of its own: no way into an Index that would be empty.
        expect(stanton.querySelector(':scope > div [data-testid="intel-place-open"]')).toBeNull();
        // Its next level is open; Hurston's own records open the Index on Hurston, said as the records here.
        const hurston = document.querySelector('[data-place="2"]') as HTMLElement;
        const open = hurston.querySelector(':scope > div [data-testid="intel-place-open"]') as HTMLElement;
        expect(open.textContent).toBe('1 record here');
        fireEvent.click(open);
        expect(opened).toEqual([2]);
        // Lorville sits closed under Hurston until asked for.
        expect(document.querySelector('[data-place="3"]')).toBeNull();
        fireEvent.click(within(hurston).getByRole('button', { name: 'Show the places within Hurston' }));
        const lorville = document.querySelector('[data-place="3"]') as HTMLElement;
        fireEvent.click(within(lorville).getByTestId('intel-place-open'));
        expect(opened).toEqual([2, 3]);
    });

    it('a failed read says the places could not be read, and draws no count', async () => {
        h.fail.intel_places = 500;
        render(<IntelPlaces onOpenPlace={() => undefined} />);
        await settle();
        expect(screen.getByTestId('intel-places-unavailable')).toBeTruthy();
        expect(screen.queryByTestId('intel-place-counts')).toBeNull();
        expect(screen.queryByTestId('intel-places-empty')).toBeNull();
    });

    it('an answer that is not one is a failed read, never an empty page', async () => {
        h.answers.intel_places = { intelPlaces: [{ key: 1, name: 'Stanton', here: { records: 1 }, within: null }] };
        render(<IntelPlaces onOpenPlace={() => undefined} />);
        await settle();
        expect(screen.queryByTestId('intel-places-empty')).toBeNull();
        expect(screen.queryByTestId('intel-place-counts')).toBeNull();
    });

    it('a place whose parent is not listed, or whose parents loop, is a top of the tree: no counted place goes undrawn', () => {
        const c = counts(1, 0, 1);
        const tree = placeTree([placeRow(5, 'A', 6, c, c), placeRow(6, 'B', 5, c, c), placeRow(7, 'C', 99, c, c), placeRow(8, 'D', 7, c, c)]);
        const keys = (ns: typeof tree): number[] => ns.flatMap((n) => [n.row.key, ...keys(n.children)]);
        expect(keys(tree).sort()).toEqual([5, 6, 7, 8]);
        expect(tree.map((n) => n.row.key)).toEqual([5, 6, 7]);
        expect(tree[2].children.map((n) => n.row.key)).toEqual([8]);
    });
});
