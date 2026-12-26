import React from 'react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { render, act, cleanup, screen } from '@testing-library/react';

// =============================================================================
// The title or name of every record the browser holds whose content is gated by a clearance or a caveat is blocked wherever
// it is drawn, as words, across text nodes, in an attribute or a field, and never revealed. The net is built the way the
// sheet builds it (classifiedTitlesOf over the stores and what the reads hold), then each surface the third round found
// unmarked is drawn through the REAL component and the real takeSnapshot + prepareFrame + frameSvg. Each surface: a control
// (the DOM holds the words), the words absent from the copy and the SVG, and an open record's words kept.
// =============================================================================

const h = vi.hoisted(() => ({
    rpcAction: (async () => []) as (action: string, payload?: unknown) => Promise<unknown>,
    wikiPages: [] as unknown[],
    ops: [] as unknown[],
    wanted: null as unknown,
    subset: null as unknown,
}));

// The discard question (useDiscardQuestion) asks through useNotification's confirm.
vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({
    default: {
        getWikiWanted: vi.fn(async () => ({ wikiWanted: h.wanted })),
        getStateSubset: vi.fn(async () => h.subset),
    },
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((s?: string | null) => `at ${String(s ?? '')}`, { date: (s?: string | null) => String(s ?? ''), time: () => '02:41', prefs: {} });
    return {
        useFormatDate: () => fmt,
        useAuth: () => ({ hasPermission: () => true, currentUser: { id: 7, clearanceLevel: { level: 5 }, limitingMarkers: [] } }),
    };
});
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ rpcAction: h.rpcAction, wikiPages: h.wikiPages, wikiPagesMeta: null, refreshWiki: async () => undefined }),
}));
vi.mock('../contexts/OperationsContext', () => ({
    useOperations: () => ({ operations: h.ops, operationsLoaded: true, addOperationCost: vi.fn() }),
    useHeldOperations: () => h.ops,
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewOperationDetails: () => undefined }) }));

import { takeSnapshot, prepareFrame } from '../lib/capture/frameClone';
import { buildNameNet, classifiedPattern, netSpans, NAME_MIN, type NameNet } from '../lib/capture/frameNets';
import { frameSvg } from '../lib/capture/drawFrame';
import { sweepFrame } from '../lib/capture/frameSweep';
import { forgetHeldClassified, heldCandidates, heldClassified, holdCandidates, holdClassified, holdIntelRead, HELD_WORDS_MAX } from '../lib/capture/heldClassified';
import { classifiedTitlesOf, wantedHeldWords } from '../components/help/report/classifiedTitles';
import { readIntel } from '../components/views/intel/intelClient';
import OperationsWidget from '../components/views/home/widgets/OperationsWidget';
import { NeedsYouRailView } from '../components/views/home/NeedsYouRail';
import { ReadyRow } from '../components/views/finances/desk/DeskRows';
import SettlePage from '../components/views/finances/settle/SettlePage';
import AddCostModal from '../components/modals/AddCostModal';
import { LinkedFrom } from '../components/views/wiki/reader/WikiFoot';
import WikiPathPanel from '../components/views/wiki/reader/WikiPathPanel';
import WikiWanted from '../components/views/wiki/WikiWanted';
import { WikiProvider } from '../contexts/WikiContext';
import type { OwedItem } from '../hooks/useActionRequired';
import type { HydratedOperation, ReadyToSettleOp, WikiPage } from '../types';

// ── The stores, as the browser holds them ────────────────────────────────────────────────────────────────────────────────

const op = (id: string, name: string, clearanceLevel: number, markers: number): HydratedOperation => ({
    id, name, clearanceLevel, limitingMarkers: Array.from({ length: markers }, (_, i) => ({ id: `m${i}`, name: 'Eyes only', code: 'EO' })),
    status: 'Active', type: 'Combat', createdAt: '2026-11-01T00:00:00Z', participants: [], phases: [], locationText: 'Yela',
} as unknown as HydratedOperation);
const KESTREL = 'KESTREL strike on Yela outpost';
const NIGHT_OWL = 'Night Owl escort';
const FUEL_RUN = 'Fuel run to Daymar';
const OPS = [op('op-1', KESTREL, 3, 0), op('op-2', NIGHT_OWL, 0, 1), op('op-3', FUEL_RUN, 0, 0)];

const page = (id: string, title: string, level: number, markers = 0): WikiPage => ({
    id, parentPageId: null, title, classificationLevel: level, sortOrder: 0, template: 'article',
    limitingMarkers: Array.from({ length: markers }, (_, i) => ({ id: `m${i}`, name: 'Eyes only', code: 'EO' })), updatedAt: '2026-10-01T00:00:00.000Z',
} as unknown as WikiPage);
const INGRESS = 'Operation KESTREL ingress plan';
const BLACK_BOX = 'Black Box SOP';
const FUEL_SOP = 'Fuel SOP';
const PAGES = [page('5a000000-0000-4000-8000-000000000001', INGRESS, 3), page('5a000000-0000-4000-8000-000000000003', BLACK_BOX, 0, 1), page('5a000000-0000-4000-8000-000000000002', FUEL_SOP, 0)];
const [P_INGRESS, P_BLACK_BOX, P_FUEL] = PAGES.map((p) => p.id);

/** The net the sheet builds when it opens (ReportSheetHost): no roster, the classified titles of what the browser holds. */
const sheetNet = (): NameNet => buildNameNet([], new Set([7]), classifiedTitlesOf({
    operations: h.ops as HydratedOperation[], wikiPages: h.wikiPages as WikiPage[], bulletins: [], held: heldClassified(), candidates: heldCandidates(),
}));

// ── The picture ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const words = (n: Node) => (n.textContent ?? '').replace(/\s+/g, ' ');

const realToDataUrl = HTMLCanvasElement.prototype.toDataURL;
beforeAll(() => { HTMLCanvasElement.prototype.toDataURL = () => 'data:,'; });
afterAll(() => { HTMLCanvasElement.prototype.toDataURL = realToDataUrl; });
beforeEach(() => {
    forgetHeldClassified();
    h.ops = OPS;
    h.wikiPages = PAGES;
    h.rpcAction = async () => [];
});
afterEach(cleanup);

function Shell({ children }: { children?: React.ReactNode }) {
    return <div><header><span data-capture-chrome="">Org header</span></header><main data-capture-content="">{children}</main></div>;
}

async function picture(view: string, names: NameNet = sheetNet(), reveal = false) {
    const snap = takeSnapshot({ view, names });
    const copy = prepareFrame(snap, { reveal, brush: [] });
    const svg = await frameSvg({ snapshot: snap, reveal, brush: [] }, { font: false });
    return { copy: words(copy), svg: words(svg), counts: snap.counts, root: copy };
}

const held = (secrets: readonly string[]) => { for (const s of secrets) expect(document.body.textContent).toContain(s); };
const expectOut = (p: { copy: string; svg: string }, secrets: readonly string[]) => {
    for (const s of secrets) { expect(p.copy).not.toContain(s); expect(p.svg).not.toContain(s); }
};

// ── The net ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('the classified net', () => {
    it('takes the roster net\'s floor: under three characters is too common to net; matched whole and without case', () => {
        expect(NAME_MIN).toBe(3);
        expect(classifiedPattern(['Op', '  ', null])).toBeNull();
        const net = buildNameNet([], new Set(), ['Ash', KESTREL]);
        expect(netSpans('Ash', net).map((s) => s.kind)).toEqual(['classified']);
        expect(netSpans('Ashford and Cash', net)).toEqual([]);
        expect(netSpans(`the ${KESTREL.toLowerCase()} again`, net)).toEqual([{ start: 4, end: 4 + KESTREL.length, kind: 'classified', revealable: false }]);
        expect(netSpans('KESTREL strike  on\nYela outpost', net)[0]?.kind).toBe('classified');
    });

    it('blocks a title in a text node, a run split over nodes, an attribute and a field value, and counts it under rule 1', async () => {
        render(<Shell>
            <p>Brief for {KESTREL} at 1900</p>
            <p><b>KESTREL</b> strike on <i>Yela</i> outpost</p>
            <input aria-label="op" defaultValue={NIGHT_OWL} />
            <input aria-label="find" placeholder={INGRESS} />
            <p>{FUEL_RUN}</p>
        </Shell>);
        held([KESTREL.slice(0, 7), 'Brief for']);
        const p = await picture('dashboard');
        expectOut(p, [KESTREL, 'KESTREL', NIGHT_OWL, INGRESS]);
        expect(p.root.innerHTML).not.toContain(INGRESS);
        expect(p.copy).toContain('Brief for');
        expect(p.copy).toContain(FUEL_RUN);
        expect(p.counts.classified).toBeGreaterThanOrEqual(3);
    });

    it('A text, an attribute, a run split over nodes', () => {
        const svgish = document.createElement('div');
        svgish.innerHTML = `<p>Brief for ${KESTREL}</p><span data-tip="${INGRESS}">tip</span><p><b>KESTREL</b> strike on <i>Yela</i> outpost</p><p>${FUEL_RUN}</p>`;
        const caught = sweepFrame(svgish, { net: buildNameNet([], new Set(), [KESTREL, INGRESS]), reveal: true });
        expect(caught).toBeGreaterThanOrEqual(3);
        expect(svgish.innerHTML).not.toContain(INGRESS);
        expect(svgish.textContent).not.toContain('KESTREL');
        expect(svgish.textContent).toContain('Brief for');
        expect(svgish.textContent).toContain(FUEL_RUN);
    });

    it('is never revealable: the reveal shows the reporter\'s name, never a classified title, even one spelled like it', async () => {
        const net = buildNameNet([{ id: 7, names: ['Rin Calloway', 'Kestrel'] }], new Set([7]), ['Kestrel']);
        render(<Shell><p>Rin Calloway flies Kestrel</p></Shell>);
        const p = await picture('dashboard', net, true);
        expect(p.copy).toContain('Rin Calloway');
        expectOut(p, ['Kestrel']);
    });
});

// ── What the net is built from ───────────────────────────────────────────────────────────────────────────────────────────

describe('the classified net is built from what the browser holds', () => {
    it('an operation with a clearance or a caveat, a wiki page with a level or a marker, every bulletin; an open record left out', () => {
        const titles = classifiedTitlesOf({ operations: OPS, wikiPages: PAGES, bulletins: [{ title: 'Ninetails convoy at Yela belt' }] });
        expect(titles).toEqual(expect.arrayContaining([KESTREL, NIGHT_OWL, INGRESS, BLACK_BOX, 'Ninetails convoy at Yela belt']));
        expect(titles).not.toContain(FUEL_RUN);
        expect(titles).not.toContain(FUEL_SOP);
    });

    it('a candidate is in when its store holds it classified or does not hold it, out when the store holds it open', () => {
        holdCandidates('search:recents', [
            { kind: 'operation', id: 'op-1', title: KESTREL }, { kind: 'operation', id: 'op-3', title: FUEL_RUN },
            { kind: 'wiki', id: P_FUEL, title: FUEL_SOP }, { kind: 'wiki', id: 'unknown-page', title: 'Deep Space Relay SOP' },
        ]);
        const titles = classifiedTitlesOf({ operations: OPS, wikiPages: PAGES, candidates: heldCandidates() });
        expect(titles).toEqual(expect.arrayContaining([KESTREL, 'Deep Space Relay SOP']));
        expect(titles.filter((t) => t === FUEL_RUN || t === FUEL_SOP)).toEqual([]);
    });

    it('an Intelligence read holds every subject handle and title it landed, through the real reader; a new read replaces its own', async () => {
        h.subset = { intelIndex: [{ id: 's1', kind: 'person', handle: 'DeadeyeDrayton', word: null }], intelBulletins: [{ id: 'b1', title: 'Ninetails convoy at Yela belt', body: 'not held' }] };
        await readIntel('intel_index&limit=25');
        expect(heldClassified()).toEqual(expect.arrayContaining(['DeadeyeDrayton', 'Ninetails convoy at Yela belt']));
        expect(heldClassified()).not.toContain('not held');
        holdIntelRead('intel_index&limit=25', { intelIndex: [] });
        expect(heldClassified()).toEqual([]);
    });

    it('hands the net the newest source first, each word once, at most HELD_WORDS_MAX', () => {
        holdClassified('intel:a', ['Old Handle', 'Shared Name']);
        holdClassified('intel:b', ['shared name', 'New Handle']);
        expect(heldClassified()).toEqual(['shared name', 'New Handle', 'Old Handle']);
        for (let s = 0; s < 5; s++) holdClassified(`intel:${s}`, Array.from({ length: 600 }, (_, i) => `Handle ${s}-${i}`));
        const words = heldClassified();
        expect(words).toHaveLength(HELD_WORDS_MAX);
        expect(words[0]).toBe('Handle 4-0');
    });

    it('Wanted holds a label and a source a classified page gives (or one the tree has not read), never an open page\'s', () => {
        const w = wantedHeldWords({ entries: [
            { label: 'Yela approach corridor', pageCount: 1, sources: [{ id: P_INGRESS, title: INGRESS }] },
            { label: 'Refuel stops', pageCount: 1, sources: [{ id: P_FUEL, title: FUEL_SOP }] },
            { label: 'Relay codes', pageCount: 1, sources: [{ id: 'not-in-tree', title: 'Relay SOP' }] },
        ] }, PAGES);
        expect(w).toEqual(['Yela approach corridor', INGRESS, 'Relay codes', 'Relay SOP']);
    });
});

// ── The surfaces ─────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('Home: the widgets and the notices', () => {
    it('the operations widget draws a classified operation\'s name out of the picture; an open one keeps it', async () => {
        render(<Shell><OperationsWidget size="M" now={Date.parse('2026-11-14T00:00:00Z')} /></Shell>);
        held([KESTREL, NIGHT_OWL, FUEL_RUN]);
        const p = await picture('dashboard');
        expectOut(p, [KESTREL, NIGHT_OWL]);
        expect(p.copy).toContain(FUEL_RUN);
    });

    it('a notice naming a classified operation: the name is out, the rest of the notice stays', async () => {
        const item = (over: Partial<OwedItem>): OwedItem => ({
            key: 'n-1', kind: 'fyi', title: '', at: new Date().toISOString(), unread: true, origin: 'spine', notificationIds: [1], open: () => undefined, ...over,
        });
        render(<Shell><NeedsYouRailView items={[
            item({ key: 'n-1', title: `Briefing for ${KESTREL} at 1900` }),
            item({ key: 'n-2', title: `Briefing for ${FUEL_RUN} at 2000` }),
        ]} /></Shell>);
        held([KESTREL]);
        const p = await picture('dashboard');
        expectOut(p, [KESTREL]);
        expect(p.copy).toContain('Briefing for');
        expect(p.copy).toContain(FUEL_RUN);
    });
});

describe('Finances: the operations ready to settle, the settlement and debrief sheets on a view that is not the operation', () => {
    const ready = (id: string, name: string): ReadyToSettleOp => ({ id, name, settleReadyAt: '2026-11-10T00:00:00Z', tracksUec: true, totalUec: 120000, totalCosts: 0 });
    const fmt = { date: (s?: string | null) => String(s ?? '') };

    it('a ready row of a classified operation draws its name out; an open one keeps it', async () => {
        render(<Shell>
            <ReadyRow op={ready('op-1', KESTREL)} onSettle={() => undefined} now={Date.now()} fmt={fmt} index={0} />
            <ReadyRow op={ready('op-3', FUEL_RUN)} onSettle={() => undefined} now={Date.now()} fmt={fmt} index={1} />
        </Shell>);
        held([KESTREL, FUEL_RUN]);
        const p = await picture('finances');
        expectOut(p, [KESTREL]);
        expect(p.copy).toContain(FUEL_RUN);
    });

    it('the settlement sheet opened from the desk: the operation\'s name in its crumbs is out', async () => {
        h.rpcAction = async (action) => { if (action === 'finance:list_accounts') return []; throw new Error('not now'); };
        render(<Shell><SettlePage operationId="op-1" operationName={KESTREL} splitMode="equal" onOperations={() => undefined} onOperation={() => undefined} onSettled={() => undefined} /></Shell>);
        await settle();
        held([KESTREL]);
        const p = await picture('finances');
        expectOut(p, [KESTREL]);
        expect(p.copy).toContain('Operations');
    });

    it('the debrief\'s cost sheet: the operation\'s name over it is out; an open operation\'s stays', async () => {
        const r = render(<Shell><AddCostModal isOpen onClose={() => undefined} operation={OPS[0]} /></Shell>);
        held([KESTREL, 'Record cost']);
        const p = await picture('finances');
        expectOut(p, [KESTREL]);
        expect(p.copy).toContain('Record cost');
        r.unmount();
        render(<Shell><AddCostModal isOpen onClose={() => undefined} operation={OPS[2]} /></Shell>);
        expect((await picture('finances')).copy).toContain(FUEL_RUN);
    });
});

describe('the wiki: Linked from, Wanted and the path', () => {
    it('Linked from: a classified page and a classified operation that link here are out; an open page stays', async () => {
        render(<Shell><LinkedFrom
            view={{ items: [
                { kind: 'page', id: P_INGRESS, title: INGRESS, template: 'article', updatedAt: '2026-10-01T00:00:00Z' },
                { kind: 'page', id: P_FUEL, title: FUEL_SOP, template: 'article', updatedAt: '2026-10-01T00:00:00Z' },
            ] as never, withheld: 0, next: null }}
            pages={PAGES}
            operations={{ state: 'ok', items: [{ operationId: 'op-1', name: KESTREL, status: 'Active', order: true, debrief: false }], more: 0 }}
        /></Shell>);
        held([INGRESS, KESTREL, FUEL_SOP]);
        const p = await picture('wiki');
        expectOut(p, [INGRESS, KESTREL]);
        expect(p.copy).toContain(FUEL_SOP);
    });

    it('Wanted, through the real wiki read: a label and a source a classified page gives are out; an open page\'s stay', async () => {
        h.wanted = { entries: [
            { label: 'Yela approach corridor', pageCount: 1, sources: [{ id: P_INGRESS, title: INGRESS }] },
            { label: 'Refuel stops', pageCount: 1, sources: [{ id: P_FUEL, title: FUEL_SOP }] },
        ], next: null };
        render(<Shell><WikiProvider><WikiWanted onOpenPage={() => undefined} /></WikiProvider></Shell>);
        await screen.findByText('Yela approach corridor');
        held([INGRESS, 'Refuel stops', FUEL_SOP]);
        const p = await picture('wiki');
        expectOut(p, ['Yela approach corridor', INGRESS]);
        expect(p.copy).toContain('Refuel stops');
        expect(p.copy).toContain(FUEL_SOP);
    });

    it('the path panel: a classified step is out; an open step stays', async () => {
        render(<Shell><WikiPathPanel pathId="path-1" path={{ steps: [
            { id: P_BLACK_BOX, title: BLACK_BOX, template: 'article', minutes: 5, done: false },
            { id: P_FUEL, title: FUEL_SOP, template: 'article', minutes: 3, done: false },
        ] as never, complete: false }} /></Shell>);
        held([BLACK_BOX, FUEL_SOP]);
        const p = await picture('wiki');
        expectOut(p, [BLACK_BOX]);
        expect(p.copy).toContain(FUEL_SOP);
    });
});

describe('A wiki tree no screen has followed since it was read', () => {
    const tree = [{ id: 'w1', title: 'Fuel run standing orders', classificationLevel: 0, limitingMarkers: [] }, { id: 'w2', title: 'Black ledger', classificationLevel: 3, limitingMarkers: [] }];
    const candidates = [{ kind: 'wiki' as const, id: 'w1', title: 'Fuel run standing orders' }];
    it('calls no recent page open: every wiki candidate joins the net, and the classified titles of the tree stand', () => {
        expect(classifiedTitlesOf({ wikiPages: tree, candidates })).toEqual(['Black ledger']);
        expect(classifiedTitlesOf({ wikiPages: tree, candidates, wikiCurrent: true })).toEqual(['Black ledger']);
        expect(classifiedTitlesOf({ wikiPages: tree, candidates, wikiCurrent: false })).toEqual(['Black ledger', 'Fuel run standing orders']);
    });
});
