import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// The Intelligence direction of 1 Dec, the Index and By place (x6-index). The Index: one band on top (the server's figures,
// Under watch as a bar whose segments are the threat filter, the live bulletins), then one table grouped by threat word with
// the next step said for every row. By place: the catalogue's bodies and landing zones only (PLACE_DRAWN_KINDS); an orbit, an
// outpost or a point of interest is never a node, its records sit in its nearest drawn ancestor's `within` and it is listed
// under that place; the page's records are each counted once; the schematic is hidden on a phone, where the list is the
// page. The band keeps a pressed control (and the focus) on the page through the read it starts, and shows what is pressed.
// Each rule fails if it is undone.
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    fail: {} as Record<string, number>,
    calls: [] as string[],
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
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: () => true }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import IntelIndex from '../components/views/intel/IntelIndex';
import IntelPlaces from '../components/views/intel/IntelPlaces';
import {
    NO_INDEX_FILTER, PLACE_DRAWN_KINDS, drawnPlaces, eachDrawn, nextStepOf, placeFigures, placeTree, watchBar, type IndexFilter,
} from '../components/views/intel/intelScreensModel';
import type { IntelIndexRow, IntelPlaceRow } from '../lib/intelReads';

const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const SOON = new Date(NOW + 3 * 86_400_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number, over: Partial<IntelIndexRow> = {}): IntelIndexRow => ({
    id: uuid(n), kind: 'person', handle: `Subject${n}`, word: 'hostile', confidence: 'confirmed', clearsAll: true, records: 4,
    lastAt: iso(3_600_000), openAdvisory: false, nextStepAt: null, ...over,
});
const figures = { records: 452, hostile: 6, underWatch: 28, goingStale: 9, total: 214, awaiting: 4, oldestAwaitingAt: iso(19 * 3_600_000), filedWeek: 31, filedWeekMembers: 11, filedWeekSources: 2 };
const COUNTS = { hostile: 6, caution: 10, watch: 12, unknown: 186, not_checked: 0 };
const indexAnswer = (rows: IntelIndexRow[], extra: Record<string, unknown> = {}) => ({
    intelIndex: rows, intelIndexNext: null, intelIndexMeta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null },
    intelIndexCounts: COUNTS, intelIndexFigures: figures, intelIndexAbove: 3, ...extra,
});
const counts = (records: number, recent: number, subjects: number) => ({ records, recent, subjects });
const placeRow = (key: number, name: string | null, kind: IntelPlaceRow['kind'], parentKey: number | null, here: ReturnType<typeof counts>, within: ReturnType<typeof counts>): IntelPlaceRow =>
    ({ key, name, path: null, kind, parentKey, here, within });

// Stanton > Crusader > Yela (a moon) > an outpost on Yela > a point of interest at the outpost; Grim HEX, a station at Yela
// (three below the system, drawn). The server's order: most within first, then the name.
const PLACES = [
    placeRow(1, 'Stanton', 'star_system', null, counts(1, 0, 1), counts(14, 5, 7)),
    placeRow(2, 'Crusader', 'planet', 1, counts(0, 0, 0), counts(10, 4, 5)),
    placeRow(3, 'Yela', 'moon', 2, counts(2, 1, 2), counts(10, 4, 5)),
    placeRow(4, 'Shubin SCD-1', 'outpost', 3, counts(3, 1, 2), counts(5, 1, 3)),
    placeRow(7, 'CRU-L1', 'orbit', 1, counts(1, 0, 1), counts(3, 1, 2)),
    placeRow(6, 'Grim HEX', 'space_station', 3, counts(3, 2, 2), counts(3, 2, 2)),
    placeRow(8, 'Ambitious Dream Station', 'space_station', 7, counts(2, 1, 1), counts(2, 1, 1)),
    placeRow(5, 'Comm Array ST2-55', 'poi', 4, counts(2, 0, 1), counts(2, 0, 1)),
];

beforeEach(() => {
    h.answers = {
        intel_index: indexAnswer([
            row(1, { openAdvisory: true }),
            row(2, { nextStepAt: SOON }),
            row(3, { word: 'watch', confidence: null, clearsAll: false }),
            row(4, { word: 'watch', confidence: 'single_source' }),
        ]),
        intel_bulletins: { intelBulletins: [], intelBulletinsNext: null },
        intel_tasks: { intelTasks: [], intelTasksNext: null },
        intel_places: { intelPlaces: PLACES },
    };
    h.fail = {};
    h.calls = [];
});
afterEach(cleanup);

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

function IndexHarness({ start = NO_INDEX_FILTER, verifier = false }: { start?: IndexFilter; verifier?: boolean }) {
    const [filter, setFilter] = React.useState<IndexFilter>(start);
    return <IntelIndex filter={filter} setFilter={setFilter} onOpenSubject={() => undefined} onQueue={() => undefined} onBulletins={null} onFile={null} verifier={verifier} board={false} />;
}
const band = () => screen.getByTestId('intel-figures');
const cell = (key: string) => band().querySelector(`[data-band-figure="${key}"]`) as HTMLElement;
const lastIndexQuery = () => h.calls.filter((c) => c.startsWith('intel_index')).pop() ?? '';

describe('the Index band: the figures on top, each honest', () => {
    it('draws the server\'s figures in one band with the live bulletins, the subjects above the reader\'s clearance as a count', async () => {
        render(<IndexHarness />);
        await settle();
        expect(cell('under-watch')).toHaveTextContent('28of 214 subjects on file');
        expect(cell('hostile')).toHaveTextContent('Hostile6');
        expect(cell('stale')).toHaveTextContent('Stale9Dropping within 7 days');
        expect(cell('records')).toHaveTextContent('Records452');
        expect(cell('above')).toHaveTextContent('Above your clearance3');
        // The live bulletins ride inside the band.
        expect(band().querySelector('[data-bulletin-strip="strip"]')).not.toBeNull();
        // No second Filed this week card and no officer figure for a reader who accepts nothing.
        expect(cell('awaiting')).toBeNull();
        expect(band()).not.toHaveTextContent('Filed this week');
    });

    it('a failed read draws every figure Not counted and no bar (never a 0)', async () => {
        h.fail.intel_index = 500;
        render(<IndexHarness verifier />);
        await settle();
        for (const key of ['under-watch', 'hostile', 'stale', 'awaiting', 'records', 'above']) expect(cell(key)).toHaveTextContent('Unavailable');
        expect(screen.queryByTestId('intel-watch-bar')).toBeNull();
        expect(band().textContent).not.toMatch(/Hostile0|Records0|clearance0/);
    });

    it('the bar is never drawn from part of its counts: a word under watch not counted draws no bar', async () => {
        expect(watchBar({ hostile: 1, watch: 2 })).toBeNull();
        expect(watchBar(COUNTS)).toEqual([{ key: 'hostile', count: 6 }, { key: 'caution', count: 10 }, { key: 'watch', count: 12 }]);
        h.answers.intel_index = indexAnswer([row(1)], { intelIndexCounts: { hostile: 6, watch: 12, unknown: 186, not_checked: 0 } });
        render(<IndexHarness />);
        await settle();
        expect(screen.queryByTestId('intel-watch-bar')).toBeNull();
        expect(cell('under-watch')).toHaveTextContent('28');
    });
});

describe('the Under watch bar is the threat filter', () => {
    it('each segment is sized by its exact count and narrows the list to its word; pressed again, it clears', async () => {
        render(<IndexHarness />);
        await settle();
        const bar = screen.getByTestId('intel-watch-bar');
        const caution = within(bar).getByRole('button', { name: 'Caution, 10 subjects' });
        expect(caution.style.flexGrow).toBe('10');
        expect((within(bar).getByRole('button', { name: 'Watch, 12 subjects' })).style.flexGrow).toBe('12');
        fireEvent.click(caution);
        await settle();
        expect(lastIndexQuery()).toContain('word=caution');
        expect(within(screen.getByTestId('intel-watch-bar')).getByRole('button', { name: 'Caution, 10 subjects' })).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(within(screen.getByTestId('intel-watch-bar')).getByRole('button', { name: 'Caution, 10 subjects' }));
        await settle();
        expect(lastIndexQuery()).not.toContain('word=');
    });
});

describe('the band keeps the focus and shows what is pressed', () => {
    it('a pressed segment and a pressed Under watch stay on the page, focused, through the read they start and after it lands', async () => {
        render(<IndexHarness />);
        await settle();
        const seg = within(screen.getByTestId('intel-watch-bar')).getByRole('button', { name: 'Caution, 10 subjects' });
        seg.focus();
        fireEvent.click(seg);
        // Mid-read: the last bar is held, dimmed and busy, its counts unsaid; the segment is the same element, still focused.
        expect(seg.isConnected).toBe(true);
        expect(document.activeElement).toBe(seg);
        expect(screen.getByTestId('intel-watch-bar')).toHaveAttribute('aria-busy', 'true');
        expect(seg).toHaveAccessibleName('Caution');
        await settle();
        expect(document.activeElement).toBe(seg);
        expect(seg).toHaveAccessibleName('Caution, 10 subjects');
        expect(seg).toHaveAttribute('aria-pressed', 'true');

        const uw = screen.getByRole('button', { name: /^Watch, 28 of 214 subjects on file$/ });
        uw.focus();
        fireEvent.click(uw);
        expect(uw.isConnected).toBe(true);
        expect(document.activeElement).toBe(uw);
        expect(uw).toHaveAttribute('aria-busy', 'true');
        await settle();
        expect(document.activeElement).toBe(uw);
        expect(uw).toHaveAttribute('aria-pressed', 'true');
    });

    it('a failed read still draws no bar and Under watch Not counted', async () => {
        render(<IndexHarness />);
        await settle();
        h.fail.intel_index = 500;
        fireEvent.click(within(screen.getByTestId('intel-watch-bar')).getByRole('button', { name: 'Hostile, 6 subjects' }));
        await settle();
        expect(screen.queryByTestId('intel-watch-bar')).toBeNull();
        expect(cell('under-watch')).toHaveTextContent('Unavailable');
    });

    it('nothing between a segment and its cell clips the focus ring drawn outside it', async () => {
        render(<IndexHarness />);
        await settle();
        const seg = within(screen.getByTestId('intel-watch-bar')).getByRole('button', { name: 'Watch, 12 subjects' });
        expect(seg.className).toMatch(/(^|\s)focus-visible:outline-offset-1(\s|$)/);
        for (let el = seg.parentElement; el && el !== cell('under-watch'); el = el.parentElement) {
            expect(el.className).not.toMatch(/(^|\s)(overflow-hidden|overflow-clip)(\s|$)/);
        }
    });

    it('pressed, Under watch takes the pressed look of the other figures; its name says Under watch', async () => {
        render(<IndexHarness />);
        await settle();
        const uw = screen.getByRole('button', { name: /^Watch, 28 of 214 subjects on file$/ });
        expect(cell('under-watch').className).not.toMatch(/bg-accent-soft/);
        fireEvent.click(uw);
        await settle();
        expect(uw).toHaveAttribute('aria-pressed', 'true');
        expect(cell('under-watch').className).toMatch(/(^|\s)bg-accent-soft(\s|$)/);
        expect(cell('under-watch').className).not.toMatch(/(^|\s)bg-panel(\s|$)/);
        // The same treatment as a pressed figure.
        fireEvent.click(cell('hostile'));
        await settle();
        expect(cell('hostile').className).toMatch(/(^|\s)bg-accent-soft(\s|$)/);
        expect(cell('under-watch').className).not.toMatch(/bg-accent-soft/);
    });

    it('a pressed figure drops its base background (cx keeps both, and Tailwind emits .bg-panel after .bg-accent-soft)', async () => {
        render(<IndexHarness />);
        await settle();
        for (const key of ['hostile', 'stale']) {
            expect(cell(key).className).toMatch(/(^|\s)bg-panel(\s|$)/);
            expect(cell(key).className).not.toMatch(/(^|\s)bg-accent-soft(\s|$)/);
            fireEvent.click(cell(key));
            await settle();
            expect(cell(key)).toHaveAttribute('aria-pressed', 'true');
            expect(cell(key).className).toMatch(/(^|\s)bg-accent-soft(\s|$)/);
            expect(cell(key).className).not.toMatch(/(^|\s)bg-panel(\s|$)/);
            fireEvent.click(cell(key));
            await settle();
            expect(cell(key)).toHaveAttribute('aria-pressed', 'false');
            expect(cell(key).className).toMatch(/(^|\s)bg-panel(\s|$)/);
        }
        // A figure that cannot be pressed keeps its base background.
        expect(cell('records').className).toMatch(/(^|\s)bg-panel(\s|$)/);
    });
});

describe('the table: grouped by threat word, the next step said for every row', () => {
    it('groups the page by word with each word\'s exact count, and says each row\'s next step (a withheld one never reads as none due)', async () => {
        render(<IndexHarness />);
        await settle();
        const groups = [...document.querySelectorAll('[data-index-group]')] as HTMLElement[];
        expect(groups.map((g) => g.getAttribute('data-index-group'))).toEqual(['hostile', 'watch']);
        expect(within(groups[0]).getByTestId('intel-index-group-count').textContent).toBe('6 · 2 on this page');
        expect(within(groups[1]).getByRole('list').querySelectorAll('[data-subject-row]')).toHaveLength(2);
        const next = (n: number) => (document.querySelector(`[data-subject-row="${uuid(n)}"] [data-index-col="next"]`) as HTMLElement).textContent ?? '';
        expect(next(1)).toMatch(/ · Held$/);
        expect(next(2)).toMatch(new RegExp(`Drops D:${SOON.slice(0, 10)}$`));
        expect(next(3)).toMatch(/Withheld$/);
        // A word under watch with no step and no advisory open (an officer's override): Held too, its cause unnamed.
        expect(next(4)).toMatch(/ · Held$/);
        expect(nextStepOf({ word: 'hostile', clearsAll: false, nextStepAt: null })).toEqual({ kind: 'withheld' });
        // The withheld line sits at the foot of the table, before the Pager.
        const foot = screen.getByTestId('intel-index-above');
        expect(foot).toHaveTextContent('3 subjects hidden (above your clearance)');
        const pager = screen.getByRole('navigation', { name: 'Index pages' });
        expect(foot.compareDocumentPosition(pager) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
});

describe('the next step: Held only where a word under watch holds', () => {
    it('a word under watch with no step is Held, its cause unnamed; any other word with no step is none due, whatever advisory is open', async () => {
        for (const word of ['hostile', 'caution', 'watch'] as const) expect(nextStepOf({ word, clearsAll: true, nextStepAt: null })).toEqual({ kind: 'held' });
        // An Unknown subject with a partner's advisory or a NOTICE open: nothing holds and nothing is due.
        expect(nextStepOf({ word: 'unknown', clearsAll: true, nextStepAt: null })).toEqual({ kind: 'none' });
        expect(nextStepOf({ word: null, clearsAll: true, nextStepAt: null })).toEqual({ kind: 'none' });
        h.answers.intel_index = indexAnswer([row(9, { word: 'unknown', confidence: 'single_source', openAdvisory: true })]);
        render(<IndexHarness />);
        await settle();
        const next = (document.querySelector(`[data-subject-row="${uuid(9)}"] [data-index-col="next"]`) as HTMLElement).textContent ?? '';
        expect(next).toMatch(/ · None due$/);
        expect(document.body).not.toHaveTextContent(/Held by an advisory/);
    });
});

describe('By place: the bodies and landing zones', () => {
    const opened: number[] = [];
    const draw = async () => {
        opened.length = 0;
        render(<IntelPlaces onOpenPlace={(k) => opened.push(k)} />);
        await settle();
    };

    it('an outpost, a point of interest and an orbit are never a node, by kind; a station at a moon is; their records stay in the server\'s within', async () => {
        await draw();
        const map = screen.getByTestId('intel-places-map');
        const nodes = [...map.querySelectorAll('[data-place-node]')].map((n) => n.getAttribute('data-place-node'));
        // Grim HEX sits three below the system and is drawn.
        expect(nodes).toEqual(['1', '2', '3', '6', '8']);
        for (const key of ['4', '5', '7']) {
            expect(map.querySelector(`[data-place-node="${key}"]`)).toBeNull();
            expect(document.querySelector(`[data-place="${key}"]`)).toBeNull();
        }
        // Yela's figure is the server's within (its own 2, the outpost's 3, the array's 2, Grim HEX's 3), never re-summed here.
        expect(map.querySelector('[data-place-node="3"]')).toHaveTextContent('Yela10 · 4');
        expect([...PLACE_DRAWN_KINDS].sort()).toEqual(['city', 'moon', 'planet', 'space_station', 'star_system']);
    });

    it('each place once, as a node or rolled into its nearest drawn ancestor; no record counted twice in the page\'s figures', () => {
        const tops = drawnPlaces(placeTree(PLACES));
        const drawn = eachDrawn(tops).map((p) => p.row.key);
        const rolled = eachDrawn(tops).flatMap((p) => p.rolled.map((r) => r.key));
        expect([...drawn, ...rolled].sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        const at = (key: number) => eachDrawn(tops).find((p) => p.row.key === key);
        expect(at(3)?.rolled.map((r) => r.key)).toEqual([4, 5]);
        expect(at(3)?.children.map((c) => c.row.key)).toEqual([6]);
        // Through a rolled orbit: its station is drawn under the system, in the server's order; the orbit is rolled into it.
        expect(at(1)?.children.map((c) => c.row.key)).toEqual([2, 8]);
        expect(at(1)?.rolled.map((r) => r.key)).toEqual([7]);
        // A record is filed at one place: the sum of every place's own records (14), never the sum of within.
        expect(placeFigures(PLACES, tops)).toEqual({ records: 14, recent: 5, places: 5, tops: 1 });
        // A top is drawn whatever its kind (a place the catalogue no longer holds has no ancestor to roll into).
        const lost = placeRow(30, null, null, null, counts(2, 0, 1), counts(2, 0, 1));
        expect(eachDrawn(drawnPlaces(placeTree([...PLACES, lost]))).map((p) => p.row.key)).toContain(30);
    });

    it('the page\'s figures are the records each counted once, and Not counted when the read failed', async () => {
        await draw();
        const figs = screen.getByTestId('intel-places-figures');
        expect(figs).toHaveTextContent('Records14');
        expect(figs).toHaveTextContent('Last 7 days5');
        expect(figs).toHaveTextContent('Records14With a locationLast 7 days5Locations5');
        cleanup();
        h.fail.intel_places = 500;
        await draw();
        expect(within(screen.getByTestId('intel-places-figures')).getAllByText('Unavailable')).toHaveLength(3);
        expect(screen.queryByTestId('intel-places-map')).toBeNull();
    });

    it('the list form: the same places, the rolled ones listed under their drawn place, each opening the Index on itself', async () => {
        await draw();
        const list = screen.getByTestId('intel-places-list');
        fireEvent.click(within(list).getByRole('button', { name: 'Show locations within Crusader' }));
        const yela = list.querySelector('[data-place="3"]') as HTMLElement;
        expect(within(yela).getByTestId('intel-place-open')).toHaveTextContent('2 records here');
        fireEvent.click(within(yela).getByRole('button', { name: 'Show locations within Yela' }));
        const rolled = [...yela.querySelectorAll('[data-place-rolled]')] as HTMLElement[];
        expect(rolled.map((r) => r.getAttribute('data-place-rolled'))).toEqual(['4', '5']);
        // The station at Yela is a place of its own in the list, and the orbit is rolled into Stanton.
        expect(yela.querySelector('[data-place="6"]')).not.toBeNull();
        expect((list.querySelector('[data-place="1"]') as HTMLElement).querySelector(':scope > ul > [data-place-rolled="7"]')).not.toBeNull();
        expect(rolled[0]).toHaveTextContent('Shubin SCD-13 records');
        fireEvent.click(within(rolled[0]).getByRole('button', { name: /Shubin SCD-1/ }));
        expect(opened).toEqual([4]);
        // A node of the schematic with records filed at it opens the Index too.
        fireEvent.click(within(screen.getByTestId('intel-places-map')).getByRole('button', { name: /^Grim HEX: 3 records within/ }));
        expect(opened).toEqual([4, 6]);
    });

    it('on a phone the schematic is not shown and the list carries every place; an Index row carries its facts on one line', async () => {
        await draw();
        expect(screen.getByTestId('intel-places-map').className).toMatch(/(^|\s)hidden(\s|$)/);
        expect(screen.getByTestId('intel-places-map').className).toMatch(/(^|\s)md:block(\s|$)/);
        expect(screen.getByTestId('intel-places-list').closest('.hidden')).toBeNull();
        cleanup();
        render(<IndexHarness />);
        await settle();
        const phoneLine = document.querySelector(`[data-subject-row="${uuid(1)}"] [data-index-col="next"] .md\\:hidden`) as HTMLElement;
        expect(phoneLine.textContent).toBe('Seen 1h ago · 4 records · Advisory · ');
    });
});
