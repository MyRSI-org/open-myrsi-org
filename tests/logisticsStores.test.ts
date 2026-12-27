// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
    ALL_NAV_ITEMS, BLUEPRINTS_IN_LOGISTICS, BLUEPRINT_PAGE_VIEWS, CLIENT_NAV, LOGISTICS_PAGES, STORE_ICON, groupForView, itemForView, itemMatchesView,
    visibleNav, type ViewGateContext,
} from '../lib/navManifest';
import { canOpenView } from '../lib/viewGates';
import { movementLine, movementWhat, stockReasonWord } from '../components/views/logistics/logisticsModel';
import { LOGISTICS_NAV, moduleJumpRows, sectionForAddress, visibleActions, visibleSections } from '../lib/moduleNav';
import { markTabChoice, storeHere, takeTabChoice } from '../components/views/logistics/storeNav';
import { MODULES } from '../lib/modules';

// =============================================================================
// Logistics, three stores you can tell apart (part 1)
// =============================================================================
// "In logistics it's not clear that I'm switching between quartermaster, warehouse, blueprints." The adopted answer:
// Logistics on the kit ModuleHeader, whose section row IS the store switch (each store with its own glyph from ONE
// map), a store's pages as page tabs, the store's actions in the header, Blueprints' door is Logistics (a Client keeps
// their own row), and every store list on the kit FilterBar and Pager. Each rule below fails if undone.

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(path.resolve(here, '..', rel), 'utf8').replace(/\r\n/g, '\n');

const ON = { quartermaster: { enabled: true }, warehouse: { enabled: true }, blueprints: { enabled: true, client_visible: true } };
const ctx = (perms: string[], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: (p) => perms.includes(p), isClient: false, features: ON, governmentsEnabled: false, ...extra,
});
const OFFICER = ['qm:view', 'qm:manage', 'qm:request', 'warehouse:view', 'warehouse:manage', 'blueprint:view', 'blueprint:manage', 'blueprint:register', 'org:places:view', 'admin:data:era'];

describe('each store has its own glyph, from one map', () => {
    it('the three stores, three different glyphs, none the module\'s own', () => {
        const glyphs = Object.values(STORE_ICON);
        expect(new Set(glyphs).size).toBe(3);
        expect(glyphs).not.toContain(LOGISTICS_NAV.icon);
        expect(STORE_ICON).toEqual({ quartermaster: 'fa-shield-halved', warehouse: 'fa-boxes-stacked', blueprints: 'fa-scroll' });
    });

    it('the header and its sheet, the nav items and ⌘K all read the same map', () => {
        for (const store of ['quartermaster', 'warehouse', 'blueprints'] as const) {
            expect(LOGISTICS_NAV.sections.find((s) => s.key === store)?.icon, store).toBe(STORE_ICON[store]);
            expect(LOGISTICS_PAGES.find((p) => p.view === store)?.icon, store).toBe(STORE_ICON[store]);
        }
        expect(CLIENT_NAV.find((i) => i.view === 'blueprints')?.icon).toBe(STORE_ICON.blueprints);
        const rows = moduleJumpRows(ctx(OFFICER));
        for (const store of ['quartermaster', 'warehouse', 'blueprints'] as const) {
            expect(rows.find((r) => r.id === `logistics:${store}`)?.icon, store).toBe(STORE_ICON[store]);
        }
        // The map is written once: the Logistics sections and the stores' nav items name STORE_ICON, never a glyph again.
        const nav = src('lib/moduleNav.ts');
        const block = nav.slice(nav.indexOf('export const LOGISTICS_NAV'), nav.indexOf('export const FINANCES_NAV'));
        for (const g of Object.values(STORE_ICON)) expect(block, g).not.toContain(`'${g}'`);
        const manifest = src('lib/navManifest.ts');
        expect(manifest).toMatch(/view: 'quartermaster', label: 'Quartermaster', icon: STORE_ICON\.quartermaster/);
        expect(manifest).toMatch(/view: 'warehouse', label: 'Warehouse', icon: STORE_ICON\.warehouse/);
        expect(manifest.match(/view: 'blueprints', label: 'Blueprints', icon: STORE_ICON\.blueprints/g)?.length).toBeGreaterThanOrEqual(2);
    });
});

describe('the section row is the store switch; a store\'s pages are its page tabs', () => {
    it('one row for every page of the module, the store you are in lit by its view key', () => {
        const officer = ctx(OFFICER);
        const sections = visibleSections(LOGISTICS_NAV, officer);
        expect(sections.map((s) => s.label)).toEqual(['Overview', 'Quartermaster', 'Warehouse', 'Blueprints', 'Places', 'Movements']);
        const lit = (view: string) => storeHere(view, officer).here?.section.key;
        for (const v of ['quartermaster', 'quartermaster-requests', 'quartermaster-catalogue', 'quartermaster-record']) expect(lit(v), v).toBe('quartermaster');
        for (const v of ['warehouse', 'warehouse-withdrawals', 'warehouse-catalogue', 'warehouse-movements']) expect(lit(v), v).toBe('warehouse');
        for (const v of ['blueprints', ...BLUEPRINT_PAGE_VIEWS]) expect(lit(v), v).toBe('blueprints');
        expect(lit('logistics')).toBe('overview');
        expect(lit('logistics-short')).toBe('overview');
        expect(lit('logistics-movements')).toBe('movements');
    });

    it('each store\'s pages in one order, with the words (Ledger, My record)', () => {
        const pages = (key: string) => visibleSections(LOGISTICS_NAV, ctx(OFFICER)).find((s) => s.key === key)?.pages.map((p) => p.label);
        expect(pages('quartermaster')).toEqual(['Armoury', 'Requests', 'Catalogue', 'My record']);
        expect(pages('warehouse')).toEqual(['Stock', 'Withdrawals', 'Catalogue', 'Ledger']);
        expect(pages('blueprints')).toEqual(['Requests', 'Craftable', 'Registry']);
        expect(sectionForAddress(visibleSections(LOGISTICS_NAV, ctx(OFFICER)), { view: 'warehouse-movements' })?.page.label).toBe('Ledger');
    });

    it('a page on its existing gate: hidden, never greyed (a member has no Requests tab; anyone has My record)', () => {
        const member = visibleSections(LOGISTICS_NAV, ctx(['qm:view', 'qm:request', 'warehouse:view']));
        expect(member.find((s) => s.key === 'quartermaster')?.pages.map((p) => p.key)).toEqual(['armoury', 'catalogue', 'record']);
        // A member with no Quartermaster permission still has their own record: the section holds that tab alone.
        const bare = visibleSections(LOGISTICS_NAV, ctx(['warehouse:view']));
        expect(bare.find((s) => s.key === 'quartermaster')?.pages.map((p) => p.label)).toEqual(['My record']);
        // A Client has none of Logistics' sections.
        expect(visibleSections(LOGISTICS_NAV, ctx(OFFICER, { isClient: true }))).toEqual([]);
    });

    it('New era is the Overview\'s action on admin:data:era, never a section or a tab', () => {
        expect(visibleActions(LOGISTICS_NAV, ctx(OFFICER)).map((a) => a.label)).toEqual(['New era']);
        expect(visibleActions(LOGISTICS_NAV, ctx(OFFICER.filter((p) => p !== 'admin:data:era')))).toEqual([]);
        expect(visibleSections(LOGISTICS_NAV, ctx(OFFICER)).flatMap((s) => s.pages.map((p) => p.address))).not.toContainEqual({ view: 'logistics-era' });
        // The header draws it on the Overview only.
        expect(src('components/views/logistics/LogisticsHeader.tsx')).toMatch(/here\?\.section\.key === 'overview' \? visibleActions\(LOGISTICS_NAV, gate\)/);
    });
});

describe('Blueprints\' door is Logistics; a Client keeps their own row', () => {
    it('no member row for Blueprints; Logistics lights for every Blueprints page (one switch)', () => {
        expect(BLUEPRINTS_IN_LOGISTICS).toBe(true);
        const logistics = ALL_NAV_ITEMS.find((i) => i.view === 'logistics');
        expect(ALL_NAV_ITEMS.some((i) => i.view === 'blueprints')).toBe(false);
        for (const v of ['blueprints', ...BLUEPRINT_PAGE_VIEWS]) expect(logistics && itemMatchesView(logistics, v), v).toBe(true);
        expect(groupForView('blueprints')).toBe('assets');
        const member = visibleNav(ctx(['blueprint:view']));
        expect(member.groups.find((g) => g.key === 'assets')?.items.map((i) => i.view)).toEqual(['logistics']);
        expect(src('lib/navManifest.ts')).toMatch(/alsoActive: BLUEPRINTS_IN_LOGISTICS \? \[\.\.\.LOGISTICS_PAGE_VIEWS, 'blueprints', \.\.\.BLUEPRINT_PAGE_VIEWS\] : LOGISTICS_PAGE_VIEWS/);
    });

    it('Blueprints keeps its own gate (never the Logistics row\'s), so nobody gains or loses it', () => {
        expect(itemForView('blueprints')?.label).toBe('Blueprints');
        expect(canOpenView('blueprints', ctx(['blueprint:view']))).toBe(true);
        expect(canOpenView('blueprints', ctx(['qm:view']))).toBe(false);
        expect(canOpenView('blueprints', ctx(['blueprint:view'], { features: { ...ON, blueprints: { enabled: false } } }))).toBe(false);
    });

    it('a Client: a Blueprints row of their own on Blueprints\' gate and client switch; still no Logistics, no Craftable address', () => {
        const client = ctx(['blueprint:view', 'blueprint:request'], { isClient: true });
        expect(visibleNav(client).pinned.map((i) => i.view)).toContain('blueprints');
        expect(canOpenView('blueprints', client)).toBe(true);
        expect(canOpenView('logistics', client)).toBe(false);
        expect(canOpenView('blueprints-craftable', client)).toBe(false);
        const hidden = ctx(['blueprint:view'], { isClient: true, features: { ...ON, blueprints: { enabled: true, client_visible: false } } });
        expect(visibleNav(hidden).pinned.map((i) => i.view)).not.toContain('blueprints');
        expect(canOpenView('blueprints', hidden)).toBe(false);
    });
});

describe('the old bars are gone; every store list wears the kit FilterBar', () => {
    const STORE_LISTS = [
        'components/views/logistics/ledger/LedgerPage.tsx',
        'components/views/logistics/short/ShortListPage.tsx',
        'components/views/warehouse/stock/StockPage.tsx',
        'components/views/warehouse/withdrawals/WithdrawalsPage.tsx',
        'components/views/warehouse/catalogue/CataloguePage.tsx',
        'components/views/quartermaster/armoury/ArmouryPage.tsx',
        'components/views/quartermaster/requests/RequestsPage.tsx',
        'components/views/blueprints/CraftablePage.tsx',
        'components/views/blueprints/RegistryPage.tsx',
        'components/views/blueprints/RequestsPage.tsx',
        'components/views/quartermaster/QmCatalogTab.tsx',
    ];

    it('each list is the FilterBar, never a sideways pill row or a boxed select toolbar', () => {
        for (const f of STORE_LISTS) {
            const body = src(f);
            expect(body, f).toMatch(/<FilterBar\b/);
            expect(body, f).not.toMatch(/import CountedFilter|scrollNarrow/);
        }
    });

    it('the long lists end in the kit Pager; Movements pages on the server cursor (no Show older, no Show more)', () => {
        for (const f of STORE_LISTS.filter((x) => !x.includes('Withdrawals') && !x.includes('Armoury'))) expect(src(f), f).toMatch(/<Pager\b/);
        const ledger = src('components/views/logistics/ledger/LedgerPage.tsx');
        expect(ledger).toMatch(/useCursorPages</);
        expect(ledger).toMatch(/words="time"/);
        expect(ledger).not.toMatch(/['"`>]Show older/);
        expect(src('components/views/quartermaster/requests/RequestsPage.tsx')).not.toMatch(/Show \$\{|useQueueMore/);
    });

    it('no Logistics page draws the PageBar\'s section links, and the four bars are gone', () => {
        const views = [
            ...STORE_LISTS,
            'components/views/logistics/LogisticsView.tsx', 'components/views/logistics/places/PlacesPage.tsx', 'components/views/logistics/era/EraPage.tsx',
            'components/views/quartermaster/QuartermasterView.tsx', 'components/views/quartermaster/CataloguePage.tsx', 'components/views/quartermaster/record/QRecordPage.tsx',
            'components/views/warehouse/WarehouseView.tsx', 'components/views/blueprints/BlueprintsView.tsx',
        ];
        for (const f of views) {
            const body = src(f);
            expect(body, f).not.toMatch(/\blinks=\{|linksLabel=|LogisticsBar|WarehouseBar|QuartermasterBar|BlueprintsBar/);
        }
        expect(src('components/shared/ui/surface/PageBar.tsx')).not.toMatch(/startsGroup\?:|l\.startsGroup/);
    });
});

describe('A member\'s supply reads as one on the Movements row, in each store', () => {
    const row = (kind: 'kit' | 'commodity', unit: string | null, itemName: string) => ({
        kind, id: 'm1', at: '2026-11-05T12:00:00Z', reason: 'supply', delta: 5, itemName, unit,
        actor: { id: 1, name: 'M. Sovik' }, party: null, place: null, eraId: null,
    });

    it('a commodity: Supplied, never the "Moved" of a reason nobody named', () => {
        expect(movementWhat(row('commodity', 'SCU', 'Agricium'))).toBe('Supplied 5 SCU Agricium');
        expect(movementLine(row('commodity', 'SCU', 'Agricium'))).toEqual({ who: 'M. Sovik', text: 'supplied 5 SCU Agricium' });
        expect(stockReasonWord('supply')).toBe('Supplied');
    });

    it('kit: Supplied', () => {
        expect(movementWhat(row('kit', null, 'cure pack'))).toMatch(/^Supplied 5/);
    });
});

describe('a page tab hands the focus to the next page\'s tabs', () => {
    afterEach(() => { vi.useRealTimers(); });
    it('taken once, and only soon after the choice', () => {
        vi.useFakeTimers();
        markTabChoice();
        expect(takeTabChoice()).toBe(true);
        expect(takeTabChoice()).toBe(false);
        markTabChoice();
        vi.advanceTimersByTime(1500);
        expect(takeTabChoice()).toBe(false);
    });
});

// =============================================================================
// Nothing the old bars offered is lost, and the stores read alike
// =============================================================================

const PERMS = ['qm:view', 'qm:manage', 'qm:request', 'warehouse:view', 'warehouse:manage', 'blueprint:view', 'blueprint:register', 'org:places:view', 'admin:data:era'];
// Every view a link on the old bars led to (LogisticsBar: the three stores, Places, Movements, New era; QuartermasterBar:
// Armoury, Requests, Catalogue; WarehouseBar: its four pages; BlueprintsBar: its three), each drawn on canOpenView.
const OLD_LINK_VIEWS = [
    'quartermaster', 'warehouse', 'blueprints', 'logistics-places', 'logistics-movements', 'logistics-era',
    'quartermaster-requests', 'quartermaster-catalogue',
    'warehouse-withdrawals', 'warehouse-catalogue', 'warehouse-movements',
    'blueprints-craftable', 'blueprints-registry',
];

describe('Parity with the old bars over every permission, module and Client', () => {
    it('every view an old link reached is a section, a page tab or a header action; nothing new is drawn past its gate', () => {
        const featureSets = [0, 1, 2, 3, 4, 5, 6, 7].map((m) => ({
            quartermaster: { enabled: (m & 1) !== 0 }, warehouse: { enabled: (m & 2) !== 0 }, blueprints: { enabled: (m & 4) !== 0, client_visible: true },
        }));
        let checked = 0;
        for (let mask = 0; mask < 1 << PERMS.length; mask++) {
            const perms = PERMS.filter((_, i) => (mask & (1 << i)) !== 0);
            for (const features of featureSets) {
                for (const isClient of [false, true]) {
                    const c = ctx(perms, { features, isClient });
                    const sections = visibleSections(LOGISTICS_NAV, c);
                    const drawn = new Set([...sections, ...visibleActions(LOGISTICS_NAV, c)].flatMap((x) => x.pages.map((p) => p.address.view)));
                    if (isClient) {
                        // A Client has no Logistics: no section, no action; Blueprints is their own row on its own gate.
                        expect(drawn.size).toBe(0);
                        expect(CLIENT_NAV.some((i) => i.view === 'blueprints' && i.gate(c))).toBe(canOpenView('blueprints', c));
                        continue;
                    }
                    for (const v of OLD_LINK_VIEWS) if (canOpenView(v, c)) expect(drawn.has(v), `${v} for [${perms}]`).toBe(true);
                    for (const v of drawn) expect(canOpenView(v, c), `${v} drawn for [${perms}]`).toBe(true);
                    // The one named widening: Quartermaster is a section wherever My record opens, even without qm:view,
                    // and then holds that tab alone.
                    const qm = sections.find((x) => x.key === 'quartermaster');
                    expect(!!qm, `quartermaster for [${perms}]`).toBe(canOpenView('quartermaster', c) || canOpenView('quartermaster-record', c));
                    if (qm && !canOpenView('quartermaster', c)) expect(qm.pages.map((p) => p.key).filter((k) => k !== 'record')).toEqual(canOpenView('quartermaster-requests', c) ? ['requests'] : []);
                    checked++;
                }
            }
        }
        expect(checked).toBe((1 << PERMS.length) * 8);
    });

    it('the header actions stand on the old buttons\' gates (Issue kit qm:manage, Register blueprint:register and never a Client, New era admin:data:era)', () => {
        expect(src('components/views/quartermaster/QuartermasterView.tsx')).toMatch(/\{can\.manage && \(\n\s*<ActionButton[\s\S]{0,300}?data-testid="qm-issue-kit"/);
        expect(src('components/views/blueprints/BlueprintsView.tsx')).toMatch(/const register = can\.register\n/);
        expect(src('components/views/blueprints/blueprintsModel.ts')).toMatch(/register: !v\.isClient && v\.has\('blueprint:register'\)/);
        for (const perms of [OFFICER, OFFICER.filter((p) => p !== 'admin:data:era')]) {
            expect(visibleActions(LOGISTICS_NAV, ctx(perms)).some((a) => a.key === 'era')).toBe(canOpenView('logistics-era', ctx(perms)));
        }
    });
});

describe('review: the stores read alike', () => {
    it('the group hairline goes before the first shared section the viewer may open (Places hidden, Movements)', () => {
        const crafter = visibleSections(LOGISTICS_NAV, ctx(['blueprint:view', 'blueprint:manage']));
        expect(crafter.map((x) => x.key)).not.toContain('places');
        const firstShared = crafter.find((x) => x.key === 'movements');
        expect(firstShared?.startsGroup).toBe(true);
        expect(crafter.filter((x) => x.startsGroup)).toHaveLength(1);
        const officer = visibleSections(LOGISTICS_NAV, ctx(OFFICER));
        expect(officer.filter((x) => x.startsGroup).map((x) => x.key)).toEqual(['places']);
        // Never first, never after nothing.
        expect(visibleSections({ ...LOGISTICS_NAV, sections: LOGISTICS_NAV.sections.filter((x) => x.key === 'places' || x.key === 'movements') }, ctx(OFFICER))[0].startsGroup).toBe(false);
    });

    // The app header names no view (the Q-Record page's own header says whose it is): only the label is pinned here.
    it('Warehouse \u203a Ledger is Ledger everywhere it is named', () => {
        const ledger = LOGISTICS_PAGES.find((p) => p.view === 'warehouse-movements');
        expect(ledger?.label).toBe('Ledger');
    });

    it('Quartermaster wears one glyph everywhere: the module console reads the same shield as the store map', () => {
        expect(MODULES.find((m) => m.key === 'quartermaster')?.icon).toBe(STORE_ICON.quartermaster);
        expect(MODULES.find((m) => m.key === 'warehouse')?.icon).toBe(STORE_ICON.warehouse);
        expect(MODULES.find((m) => m.key === 'blueprints')?.icon).toBe(STORE_ICON.blueprints);
        // The armour group no longer borrows the store's shield.
        expect(src('components/views/quartermaster/qmModel.ts')).not.toMatch(/armor: 'fa-shield-halved'/);
    });

    it('both catalogues search the platform through the one facet in the bar, in the same words', () => {
        for (const f of ['components/views/quartermaster/QmCatalogTab.tsx', 'components/views/warehouse/catalogue/CataloguePage.tsx']) {
            const body = src(f);
            expect(body, f).toMatch(/platformFacet\((?:includePlatform, setIncludePlatform|platform, setPlatform)\)/);
            expect(body, f).not.toMatch(/type="checkbox"|Include platform catalog/);
        }
        expect(src('components/views/quartermaster/QmCatalogTab.tsx')).not.toMatch(/>Catalog<|uppercase tracking-widest/);
    });

    it('one word and one tone for the officer\'s waiting pill; every page of a store hands its tabs the same counts', () => {
        expect(src('components/views/warehouse/withdrawals/WithdrawalsPage.tsx')).toMatch(/key: 'pending', label: 'Action required'/);
        expect(src('components/views/warehouse/withdrawals/WithdrawalsPage.tsx')).toMatch(/k === 'pending' \? 'accent' : 'neutral'/);
        expect(src('components/views/quartermaster/requests/RequestsPage.tsx')).toMatch(/key: 'needs', label: 'Action required'/);
        expect(src('components/views/quartermaster/requests/RequestsPage.tsx')).toMatch(/k === 'needs' \? 'accent'/);
        expect(src('components/views/warehouse/WarehouseView.tsx')).toMatch(/<LedgerPage scope="warehouse" counts=\{\{ 'warehouse-withdrawals': \{ n: waiting, urgent: can\.manage \} \}\} \/>/);
        const bp = src('components/views/blueprints/BlueprintsView.tsx');
        expect(bp).toMatch(/counts=\{\{ \[BLUEPRINT_PAGE_VIEW\.requests\]: \{ n: bench, urgent: true, floor: benchFloor \} \}\}/);
        expect(bp).toMatch(/onBench\(r, meId\)/);
    });
});
