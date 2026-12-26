// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';

// =============================================================================
// The Marketplace's ONE navigation: five pages on three sections. Market (Listings, My contracts, Trading record) for anyone who
// may open the view, a Client too; For the org (Org trades) on marketplace:sell_as_org while the org trades as itself; Oversight
// (Reports) on marketplace:admin; neither ever a Client's. My contracts also needs marketplace:contract (its read's permission).
// Hidden, never greyed: a page the viewer may not open is not listed. A page with no body behind it is not offered either (no
// dead tab). Everyone lands on Listings. ⌘K offers each page by its own word and List something on marketplace:list (Listings,
// then the form).
// =============================================================================

import {
    MARKETPLACE_NAV, MARKETPLACE_PAGES_MOUNTED, MODULE_NAV, TAB_MODULE_NAV, marketplaceLanding, marketplacePageOfDef, marketplacePagePermitted,
    moduleJumpRows, visibleActions, visibleSections,
} from '../lib/moduleNav';
import { MARKETPLACE_PAGES, type MarketplacePage } from '../lib/addressable';
import { permissionSatisfied } from '../lib/permissionImplications';
import type { ViewGateContext } from '../lib/viewGates';

const featuresOf = (o: { selling?: boolean; finances?: boolean; on?: boolean; clients?: boolean } = {}) => ({
    marketplace: { enabled: o.on ?? true, client_visible: o.clients ?? true, ...(o.selling ? { org_selling: true } : {}) },
    finances: { enabled: o.finances ?? true },
});
const ctxOf = (perms: string[], extra: Partial<ViewGateContext> = {}): ViewGateContext => ({
    hasPermission: (p) => permissionSatisfied(perms, p), isClient: false, features: featuresOf(), governmentsEnabled: false, ...extra,
});
const subsets = (perms: readonly string[]): string[][] =>
    Array.from({ length: 1 << perms.length }, (_, m) => perms.filter((_p, i) => m & (1 << i)));
const pagesOf = (ctx: ViewGateContext) => visibleSections(MARKETPLACE_NAV, ctx).flatMap((s) => s.pages.map(marketplacePageOfDef));
const allPages = MARKETPLACE_NAV.sections.flatMap((s) => s.pages);
const EVERYTHING = ['marketplace:view', 'marketplace:list', 'marketplace:contract', 'marketplace:sell_as_org', 'marketplace:admin'];

describe('the Marketplace is one model', () => {
    it('it is a module of the module bar, not a view\'s tab state, and its five pages are the address\'s five pages in order', () => {
        expect(MODULE_NAV.marketplace).toBe(MARKETPLACE_NAV);
        expect(Object.keys(TAB_MODULE_NAV)).not.toContain('marketplace');
        expect(allPages.map(marketplacePageOfDef)).toEqual([...MARKETPLACE_PAGES]);
        expect(MARKETPLACE_NAV.sections.map((s) => [s.key, s.pages.map((p) => p.key)])).toEqual([
            ['market', ['listings', 'contracts', 'record']], ['org', ['org']], ['oversight', ['reports']],
        ]);
        expect(MARKETPLACE_NAV.sections.map((s) => s.label)).toEqual(['Market', 'For the org', 'Oversight']);
        expect(allPages.map((p) => p.label)).toEqual(['Listings', 'My contracts', 'Trading record', 'Org trades', 'Reports']);
    });

    it('each page opens on its own gate for every holder, a Client and the org selling switch included', () => {
        for (const perms of subsets(['marketplace:contract', 'marketplace:sell_as_org', 'marketplace:admin'])) {
            for (const selling of [false, true]) {
                for (const isClient of [false, true]) {
                    const held = ['marketplace:view', ...perms];
                    const has = (p: string) => permissionSatisfied(held, p);
                    const ctx = ctxOf(held, { isClient, features: featuresOf({ selling }) });
                    const want: Record<MarketplacePage, boolean> = {
                        listings: true,
                        contracts: has('marketplace:contract'),
                        record: true,
                        org: !isClient && selling && has('marketplace:sell_as_org'),
                        reports: !isClient && has('marketplace:admin'),
                    };
                    const label = `${held.join(',')} selling=${selling} client=${isClient}`;
                    for (const page of MARKETPLACE_PAGES) expect(marketplacePagePermitted(page, ctx), `${label} ${page}`).toBe(want[page]);
                    // What the header offers: the permitted pages that have a body, in order; nothing greyed, nothing extra.
                    expect(pagesOf(ctx), label).toEqual(MARKETPLACE_PAGES.filter((p) => want[p] && MARKETPLACE_PAGES_MOUNTED.has(p)));
                }
            }
        }
    });

    it('org trades needs the org trading as itself, which needs Finances on: either off, no Org trades', () => {
        const ctx = (o: Parameters<typeof featuresOf>[0]) => ctxOf(['marketplace:view', 'marketplace:sell_as_org'], { features: featuresOf(o) });
        expect(marketplacePagePermitted('org', ctx({ selling: true }))).toBe(true);
        expect(marketplacePagePermitted('org', ctx({ selling: false }))).toBe(false);
        expect(marketplacePagePermitted('org', ctx({ selling: true, finances: false }))).toBe(false);
    });

    it('the view\'s gate comes first: without marketplace:view, with the module off, or a Client while the org hides it, nothing at all', () => {
        for (const ctx of [
            ctxOf(EVERYTHING.filter((p) => p !== 'marketplace:view')),
            ctxOf(EVERYTHING, { features: featuresOf({ on: false, selling: true }) }),
            ctxOf(EVERYTHING, { isClient: true, features: featuresOf({ clients: false }) }),
        ]) {
            expect(visibleSections(MARKETPLACE_NAV, ctx)).toEqual([]);
            expect(visibleActions(MARKETPLACE_NAV, ctx)).toEqual([]);
            expect(MARKETPLACE_PAGES.some((p) => marketplacePagePermitted(p, ctx))).toBe(false);
            expect(moduleJumpRows(ctx).filter((r) => r.module === 'Marketplace')).toEqual([]);
        }
    });

    it('a Client holding everything gets the Market section only: never Org trades, never Reports', () => {
        const client = ctxOf(EVERYTHING, { isClient: true, features: featuresOf({ selling: true }) });
        expect(visibleSections(MARKETPLACE_NAV, client).map((s) => s.key)).toEqual(['market']);
        expect(marketplacePagePermitted('org', client)).toBe(false);
        expect(marketplacePagePermitted('reports', client)).toBe(false);
    });

    it('Org trades and Reports are mounted, so an officer is offered all three sections; a member only Market', () => {
        expect([...MARKETPLACE_PAGES_MOUNTED].sort()).toEqual(['contracts', 'listings', 'org', 'record', 'reports']);
        const officer = ctxOf(EVERYTHING, { features: featuresOf({ selling: true }) });
        expect(marketplacePagePermitted('org', officer)).toBe(true);
        expect(marketplacePagePermitted('reports', officer)).toBe(true);
        expect(visibleSections(MARKETPLACE_NAV, officer).map((s) => s.key)).toEqual(['market', 'org', 'oversight']);
        expect(visibleSections(MARKETPLACE_NAV, ctxOf(['marketplace:view', 'marketplace:contract'], { features: featuresOf({ selling: true }) })).map((s) => s.key)).toEqual(['market']);
    });

    it('everyone lands on Listings: a member, a Client, an officer; nothing to draw is no landing', () => {
        for (const ctx of [ctxOf(['marketplace:view']), ctxOf(['marketplace:view', 'marketplace:contract'], { isClient: true }), ctxOf(EVERYTHING, { features: featuresOf({ selling: true }) })]) {
            expect(marketplaceLanding(visibleSections(MARKETPLACE_NAV, ctx))).toBe('listings');
        }
        expect(marketplaceLanding([])).toBeNull();
    });

    it('no two pages share a label or an icon, and every page names its own glyph', () => {
        const labels = allPages.map((p) => p.label);
        const icons = allPages.map((p) => p.icon);
        expect(new Set(labels).size).toBe(labels.length);
        expect(icons.every((i) => typeof i === 'string' && /^fa-[a-z0-9-]+$/.test(i))).toBe(true);
        expect(new Set(icons).size).toBe(icons.length);
    });
});

describe('⌘K', () => {
    const rows = (perms: string[], extra: Partial<ViewGateContext> = {}) => moduleJumpRows(ctxOf(perms, extra)).filter((r) => r.module === 'Marketplace');

    it('offers each page it may open by its own word, and List something only to a viewer who may list', () => {
        const member = rows(['marketplace:view', 'marketplace:list', 'marketplace:contract']);
        expect(member.map((r) => r.label)).toEqual(['Listings', 'My contracts', 'Trading record', 'List something']);
        expect(new Set(member.map((r) => r.id)).size).toBe(member.length);
        expect(member.find((r) => r.label === 'My contracts')?.address).toEqual({ view: 'marketplace', marketplace: 'contracts' });
        expect(member.find((r) => r.label === 'List something')?.address).toEqual({ view: 'marketplace', marketplace: 'listings', act: 'list' });
        expect(rows(['marketplace:view']).map((r) => r.label)).toEqual(['Listings', 'Trading record']);
    });

    it('the old tab names still find their page', () => {
        const member = rows(['marketplace:view', 'marketplace:contract']);
        expect(member.find((r) => r.label === 'Listings')?.keywords).toContain('Board');
        expect(member.find((r) => r.label === 'Trading record')?.keywords).toContain('My profile');
    });
});
