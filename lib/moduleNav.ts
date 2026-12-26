/**
 * Each module's sections and pages as DATA, so the module header, its phone section sheet and ⌘K read one list. Inside a
 * module there are two levels and no more: sections (the ModuleHeader's tabs, each with an icon and a one-line purpose
 * for the sheet), then a section's pages (page tabs at the top of the content). A record (a member, a hull, a Q-Record)
 * is a page with a back link, never a tab; it is listed under `extras` with the other places a module reaches that are
 * not tabs (an action's page, a page under a page).
 *
 * Gates are the EXISTING ones, never new rules: a Logistics page is `canOpenView` (lib/navManifest.ts LOGISTICS_PAGES, which
 * holds Blueprints' own gate too); a Fleet destination is the Fleet item's gate AND its own permission (fleet/shell/fleetPages.ts
 * FLEET_PAGE_META); a Finances page is the Finances item's gate AND its own permission (finances/shell/financePages.ts
 * FINANCE_PAGE_META). The two page registries live under components/ and this module is compiled by the server program
 * too (it is under lib/), so their permissions are restated here and tests/moduleHeader.test.tsx holds the two equal
 * for every permission set. A section is shown when at least one of its pages opens; a page that does not open is not
 * listed (hidden, never greyed). What this is NOT: a security boundary (every read is gated on the server).
 *
 * Plain module, no React. The labels are the target words of the navigation decision: Warehouse's ledger page is
 * "Ledger" (its view key stays `warehouse-movements`), so one word names one page across Logistics.
 */

import type { NavGate, ViewGateContext } from './navManifest.js';
import { canOpenView } from './viewGates.js';
import { canOpenConsolePage, marketplaceOnForViewer, STORE_ICON } from './navManifest.js';
import { HR_CASE_FILE_PERMS } from './hrPerms.js';
import { PEOPLE_OPS_CASEWORK_PERMISSION } from './peopleOps.js';
import { PEOPLE_OPS_TABS, type AcademyPage, type FinancePage, type FleetPage, type GovernmentPage, type IntelHas, type IntelPage, type PeopleOpsPage } from './addressable.js';
import type { AlliancePage, MarketplacePage, WikiTab } from './addressable.js';
import { moduleOn, switchOn } from './modules.js';
import { modeAtLeast } from './duty.js';

export type ModuleKey = 'logistics' | 'finances' | 'fleet' | 'government' | 'intel' | 'people-ops' | 'academy' | 'wiki' | 'marketplace' | 'alliances';

/** Where a section or page goes: a view key, or a page of a one-view module (Finances, Fleet, Government). */
export type ModuleAddress =
    | { readonly view: string }
    | { readonly view: 'finances'; readonly finance: FinancePage }
    // (⌘K only) a flow the page offers (New diagram), opened once the page is there; never written to the address.
    | { readonly view: 'fleet'; readonly fleet: FleetPage; readonly act?: FleetAct }
    // (⌘K only) a flow the page's header offers, opened once the page is there; never written to the address.
    | { readonly view: 'government'; readonly government: GovernmentPage; readonly act?: GovernmentAct }
    // An Intelligence page, and (⌘K only) a flow its header offers, opened once the page is there; never written to the
    // address; and the Index's saved filter (`has`), named only by the ⌘K row that opens it (Advisories).
    | { readonly view: 'intel'; readonly intel: IntelPage; readonly act?: IntelAct; readonly has?: IntelHas }
    // A People Ops page and its tab, and (⌘K only) a flow its header offers there, never written to the address.
    | { readonly view: 'people-ops'; readonly peopleOps: PeopleOpsPage; readonly tab?: string; readonly act?: PeopleOpsAct }
    // An Academy page, and (⌘K only) a flow opened once the page is there, never written to the address.
    | { readonly view: 'academy'; readonly academy: AcademyPage; readonly act?: AcademyAct }
    // A section of the Wiki (Home, Wanted).
    | { readonly view: 'wiki'; readonly wiki: WikiTab }
    // A Marketplace page, and (⌘K only) a flow opened once the page is there, never written to the address.
    | { readonly view: 'marketplace'; readonly marketplace: MarketplacePage; readonly act?: MarketplaceAct }
    // An Alliances page, and (⌘K only) a flow opened once the page is there, never written to the address.
    | { readonly view: 'alliances'; readonly alliances: AlliancePage; readonly act?: AllianceAct };

/** The page of a one-view module an address names (Finances, Fleet, Government, Intelligence, People Ops, the Academy, the Wiki, the Marketplace or Alliances), or null for a plain view key. */
export function modulePageOf(a: ModuleAddress): string | null {
    return 'finance' in a ? a.finance : 'fleet' in a ? a.fleet : 'government' in a ? a.government : 'intel' in a ? a.intel
        : 'peopleOps' in a ? a.peopleOps : 'academy' in a ? a.academy : 'wiki' in a ? a.wiki : 'marketplace' in a ? a.marketplace
        : 'alliances' in a ? a.alliances : null;
}

export interface ModulePageDef {
    readonly key: string;
    readonly label: string;
    readonly address: ModuleAddress;
    readonly gate: NavGate;
    /** A page's own glyph, for a module whose ⌘K rows are its pages (`jumpPages`). */
    readonly icon?: string;
    /** Other words ⌘K finds a page's row by (an old tab's name), for a module whose ⌘K rows are its pages. */
    readonly keywords?: readonly string[];
}

export interface ModuleSectionDef {
    readonly key: string;
    readonly label: string;
    /** Font Awesome fragment (`fa-boxes-stacked`). */
    readonly icon: string;
    /** One line for the phone's section sheet: what the section is for. */
    readonly purpose: string;
    /** A hairline before this section on a wide screen (Logistics: the three stores, then the shared pages). */
    readonly startsGroup?: boolean;
    /** Other words ⌘K finds the row by (an old name: "Caution notes" for Intelligence's Advisories). */
    readonly keywords?: readonly string[];
    /** In tab order; the first one the viewer may open is where the section's tab goes. */
    readonly pages: readonly ModulePageDef[];
}

export interface ModuleDef {
    readonly key: ModuleKey;
    readonly label: string;
    readonly icon: string;
    readonly sections: readonly ModuleSectionDef[];
    /** Places the module reaches that are not tabs: a record, an action's page, a page under a page. Same gates. */
    readonly extras: readonly ModulePageDef[];
    /**
     * Places the module's header offers as an ACTION (a button beside the title, not a section): Fleet's Setup and
     * Register a hull. Same gates; ⌘K offers them as rows like the sections.
     */
    readonly actions?: readonly ModuleSectionDef[];
    /**
     * Places inside a page that ⌘K offers as rows of their own, never a tab or a header act: Intelligence's Advisories
     * (the Index on its advisory filter, where the v15 Caution Notes board went). Same gates.
     */
    readonly jumps?: readonly ModuleSectionDef[];
    /** ⌘K offers each page the viewer may open as a row of its own, never a section (the Academy's seven pages). */
    readonly jumpPages?: true;
    /**
     * A Client may be offered this module's pages, each on its own gate (the Marketplace, theirs to open). Without it a
     * Client is offered nothing here, whatever it holds.
     */
    readonly clients?: true;
}

export interface VisibleSection {
    readonly key: string;
    readonly label: string;
    readonly icon: string;
    readonly purpose: string;
    readonly startsGroup: boolean;
    /** The first page the viewer may open: where the section's tab goes. */
    readonly address: ModuleAddress;
    /** Only the pages the viewer may open, in order. One page draws no page tabs. */
    readonly pages: readonly ModulePageDef[];
}

const viewGate = (view: string): NavGate => (ctx) => canOpenView(view, ctx);
const viewPage = (key: string, label: string, view: string): ModulePageDef => Object.freeze({ key, label, address: Object.freeze({ view }), gate: viewGate(view) });

/**
 * Finances: the item's gate (the module on; finance:view, or any member for My money), then the page's own permission
 * (FINANCE_PAGE_META, restated here because lib/ is server-compiled; parity-tested). Null: My money, open to a member with
 * money of their own here (not a Client, as useOwnMoneyOpen); one member's money also needs that (canOpenFinancePage).
 */
const FINANCE_PERMISSION: Readonly<Record<FinancePage, 'finance:view' | 'finance:approve' | 'finance:manage' | null>> = Object.freeze({
    treasury: 'finance:view', committed: 'finance:view', ledger: 'finance:view', money: null, desk: 'finance:approve', accounts: 'finance:manage', member: 'finance:approve',
});
const financeOwn = (ctx: ViewGateContext): boolean => canOpenView('finances', ctx) && !ctx.isClient;
const financePage = (page: FinancePage, label: string): ModulePageDef => Object.freeze({
    key: page, label, address: Object.freeze({ view: 'finances' as const, finance: page }),
    gate: (ctx: ViewGateContext) => {
        if (!canOpenView('finances', ctx)) return false;
        const p = FINANCE_PERMISSION[page];
        return p === null ? financeOwn(ctx) : ctx.hasPermission(p) && (page !== 'member' || financeOwn(ctx));
    },
});

/** Fleet: the item's gate (one of the three permissions, never a Client, the module on), then the destination's own. */
const FLEET_PERMISSION: Readonly<Record<FleetPage, 'fleet:manage_own' | 'fleet:view' | 'fleet:manage'>> = Object.freeze({
    overview: 'fleet:manage', hangar: 'fleet:manage_own', hulls: 'fleet:view', bookings: 'fleet:manage', setup: 'fleet:manage', register: 'fleet:manage_own',
    maintenance: 'fleet:manage', diagrams: 'fleet:view',
});
const fleetPage = (page: FleetPage, label: string): ModulePageDef => Object.freeze({
    key: page, label, address: Object.freeze({ view: 'fleet' as const, fleet: page }),
    gate: (ctx: ViewGateContext) => canOpenView('fleet', ctx) && ctx.hasPermission(FLEET_PERMISSION[page]),
});

const section = (def: ModuleSectionDef): ModuleSectionDef => Object.freeze({ ...def, pages: Object.freeze([...def.pages]) });
const one = (key: string, label: string, icon: string, purpose: string, page: ModulePageDef, startsGroup = false): ModuleSectionDef =>
    section({ key, label, icon, purpose, startsGroup, pages: [page] });

// Each store's own glyph is ONE map (lib/navManifest.ts STORE_ICON): this header and its sheet, ⌘K and the store's nav
// item read it. The module keeps its own glyph (`fa-truck-ramp-box`) on the header's tile.
export { STORE_ICON, type LogisticsStore } from './navManifest.js';

export const LOGISTICS_NAV: ModuleDef = Object.freeze({
    key: 'logistics' as const,
    label: 'Logistics',
    icon: 'fa-truck-ramp-box',
    // The section row IS the store switch: the three stores, each with its own glyph, then the shared pages. A store's
    // pages are its page tabs, each on its existing gate. Quartermaster's My record is the viewer's OWN Q-Record
    // (`quartermaster-record`, no holder); another member's record is a record page with crumbs, never this tab.
    sections: Object.freeze([
        section({ key: 'overview', label: 'Overview', icon: 'fa-gauge', purpose: 'Each store and what waits there', pages: [viewPage('summary', 'Summary', 'logistics'), viewPage('short', 'Below level', 'logistics-short')] }),
        section({ key: 'quartermaster', label: 'Quartermaster', icon: STORE_ICON.quartermaster, purpose: 'Kit the org lends out', pages: [viewPage('armoury', 'Armoury', 'quartermaster'), viewPage('requests', 'Requests', 'quartermaster-requests'), viewPage('catalogue', 'Catalogue', 'quartermaster-catalogue'), viewPage('record', 'My record', 'quartermaster-record')] }),
        section({ key: 'warehouse', label: 'Warehouse', icon: STORE_ICON.warehouse, purpose: 'Commodities the org holds', pages: [viewPage('stock', 'Stock', 'warehouse'), viewPage('withdrawals', 'Withdrawals', 'warehouse-withdrawals'), viewPage('catalogue', 'Catalogue', 'warehouse-catalogue'), viewPage('ledger', 'Ledger', 'warehouse-movements')] }),
        section({ key: 'blueprints', label: 'Blueprints', icon: STORE_ICON.blueprints, purpose: 'What members can craft, and the requests', pages: [viewPage('requests', 'Requests', 'blueprints'), viewPage('craftable', 'Craftable', 'blueprints-craftable'), viewPage('registry', 'Registry', 'blueprints-registry')] }),
        one('places', 'Places', 'fa-map-location-dot', 'Where the org keeps things', viewPage('places', 'Places', 'logistics-places'), true),
        one('movements', 'Movements', 'fa-right-left', 'Every issue, return and transfer', viewPage('movements', 'Movements', 'logistics-movements')),
    ]),
    extras: Object.freeze([]),
    // New era is the Overview's action (admin:data:era): a page of its own with crumbs, never a section; ⌘K offers it.
    actions: Object.freeze([one('era', 'New era', 'fa-rotate', 'Start a new era: the stores begin again from zero', viewPage('era', 'New era', 'logistics-era'))]),
});

export const FINANCES_NAV: ModuleDef = Object.freeze({
    key: 'finances' as const,
    label: 'Finances',
    icon: 'fa-vault',
    sections: Object.freeze([
        one('treasury', 'Treasury', 'fa-coins', 'What the org holds, and what it has promised', financePage('treasury', 'Treasury')),
        one('ledger', 'Ledger', 'fa-book', 'Every deposit, payout and transfer', financePage('ledger', 'Ledger')),
        one('money', 'My money', 'fa-wallet', 'What the org owes you, and what you have asked for', financePage('money', 'My money')),
        one('desk', 'The desk', 'fa-inbox', 'Claims and requests waiting on a decision', financePage('desk', 'The desk')),
        one('accounts', 'Accounts & rules', 'fa-sliders', 'Where money is kept, and who approves what', financePage('accounts', 'Accounts & rules')),
    ]),
    extras: Object.freeze([financePage('committed', 'Committed'), financePage('member', 'Money')]),
});

/** A flow ⌘K opens on a Fleet page (New diagram on the library); never in the address. */
export type FleetAct = 'new-diagram';
export const FLEET_ACTS: readonly FleetAct[] = Object.freeze(['new-diagram']);
export const isFleetAct = (v: unknown): v is FleetAct => typeof v === 'string' && (FLEET_ACTS as readonly string[]).includes(v);

export const FLEET_NAV: ModuleDef = Object.freeze({
    key: 'fleet' as const,
    label: 'Fleet',
    icon: 'fa-rocket',
    sections: Object.freeze([
        one('overview', 'Overview', 'fa-gauge-high', 'What needs you, and what can fly', fleetPage('overview', 'Overview')),
        one('hangar', 'My hangar', 'fa-house-flag', 'The hulls you own and lend', fleetPage('hangar', 'My hangar')),
        one('hulls', 'Hulls', 'fa-list', 'Every hull the org can see, and what each is short of', fleetPage('hulls', 'Hulls')),
        one('bookings', 'Bookings', 'fa-calendar-days', 'Who has which hull, and when', fleetPage('bookings', 'Bookings')),
        // Loans and cover, for fleet staff.
        one('maintenance', 'Maintenance', 'fa-screwdriver-wrench', 'Loans out, and cover running out', fleetPage('maintenance', 'Maintenance')),
        // The drawn diagrams, for every fleet reader (drawing them is fleet staff's).
        one('diagrams', 'Diagrams', 'fa-diagram-project', 'Formations and task forces, drawn from the register', fleetPage('diagrams', 'Diagrams')),
    ]),
    // Setup and Register a hull (a page under My hangar) are the header's actions, primary last; never sections.
    extras: Object.freeze([]),
    // New diagram (⌘K only, fleet staff): the library, then its New diagram dialog.
    jumps: Object.freeze([one('new-diagram', 'New diagram', 'fa-plus', 'Draw a formation or a task force', Object.freeze({
        key: 'new-diagram', label: 'New diagram', address: Object.freeze({ view: 'fleet' as const, fleet: 'diagrams' as const, act: 'new-diagram' as const }),
        gate: (ctx: ViewGateContext) => canOpenView('fleet', ctx) && ctx.hasPermission(FLEET_PERMISSION.diagrams) && ctx.hasPermission('fleet:manage'),
    }))]),
    actions: Object.freeze([
        one('setup', 'Setup', 'fa-gear', 'Berths and where hulls are kept', fleetPage('setup', 'Setup')),
        one('register', 'Register a hull', 'fa-plus', 'Add a hull you own to the register', fleetPage('register', 'Register a hull')),
    ]),
});

/**
 * Government on the kit ModuleHeader (it left TAB_MODULE_NAV): one view with pages, each an address
 * (`?view=government&page=…`, lib/addressable.ts GOVERNMENT_PAGES). Every page is any `gov:view` holder's who may open
 * the view (never a Client, by the Client ROLE ID: `canOpenView` and `isClient`), except My drafts, which is an
 * issuer's: a member in a live seat that can issue orders (`ctx.government.issuer`, read from the government bundle,
 * never `user.role`). A government's stored section set (`ctx.government.tabs`, `government_configs.tabs`) hides the
 * sections it leaves out: hidden, never greyed. A record (an election, a bill, a motion, an order, an office) is a page
 * with crumbs, never a section.
 */
export const GOVERNMENT_SECTION_KEYS = ['overview', 'elections', 'legislation', 'motions', 'orders', 'constitution'] as const;
export type GovernmentSectionKey = typeof GOVERNMENT_SECTION_KEYS[number];
const isGovernmentSectionKey = (v: unknown): v is GovernmentSectionKey => typeof v === 'string' && (GOVERNMENT_SECTION_KEYS as readonly string[]).includes(v);

/**
 * A stored section set as the shell reads it: the known section keys it lists, in the module's order. Null (all six)
 * when there is none, when it is not a list, or when it names no section this build knows: a member is never left with
 * no section at all.
 */
export function governmentTabsOf(raw: unknown): GovernmentSectionKey[] | null {
    if (!Array.isArray(raw)) return null;
    const listed = new Set(raw.filter(isGovernmentSectionKey));
    const out = GOVERNMENT_SECTION_KEYS.filter((k) => listed.has(k));
    return out.length > 0 ? out : null;
}

/** Whether a section is in the government's stored set (null or absent: every section is). */
export function governmentSectionShown(section: GovernmentSectionKey, tabs: readonly string[] | null | undefined): boolean {
    const set = governmentTabsOf(tabs);
    return set === null || set.includes(section);
}

const govOpen = (ctx: ViewGateContext): boolean => !ctx.isClient && canOpenView('government', ctx);
const govPage = (page: GovernmentPage, label: string, sectionKey: GovernmentSectionKey, own?: NavGate): ModulePageDef => Object.freeze({
    key: page, label, address: Object.freeze({ view: 'government' as const, government: page }),
    gate: (ctx: ViewGateContext) => govOpen(ctx) && governmentSectionShown(sectionKey, ctx.government?.tabs) && (!own || own(ctx)),
});
const issuer: NavGate = (ctx) => ctx.government?.issuer === true;

/**
 * Justice is a section of Government's module bar, pages Cases and Judgments, on the view's gate (gov:view, Government
 * on, never a Client), shown while the Justice mode is Tribunal or Court, or while the viewer is in a case still open
 * after it was turned off; hidden, never greyed. It is never a stored section (`GOVERNMENT_SECTION_KEYS`,
 * `government_configs.tabs`): the mode is its one switch. A case and a judgment are records reached by their address
 * whatever this says (the case-only frame, lib/navManifest.ts canOpenGovernmentAddress).
 */
export const justiceSectionShown: NavGate = (ctx) => {
    const j = ctx.government?.justice;
    return j?.mode === 'tribunal' || j?.mode === 'court' || j?.involvedOpen === true;
};
const justicePage = (page: 'cases' | 'judgments', label: string): ModulePageDef => Object.freeze({
    key: page, label, address: Object.freeze({ view: 'government' as const, government: page }),
    gate: (ctx: ViewGateContext) => govOpen(ctx) && justiceSectionShown(ctx),
});
/**
 * Refer a case: the Cases page's one verb and a ⌘K row, for a viewer the bundle's `mayRefer` names (a hearing mode on). The
 * ⌘K row opens Cases, then the flow (`act`, Intelligence's pattern: never in the address). The flag stays as the one
 * switch.
 */
export type GovernmentAct = 'refer';
export const JUSTICE_REFER_BUILT: boolean = true;
const referPage: ModulePageDef = Object.freeze({
    key: 'refer', label: 'Refer a case', address: Object.freeze({ view: 'government' as const, government: 'cases' as const, act: 'refer' as const }),
    gate: (ctx: ViewGateContext) => JUSTICE_REFER_BUILT && govOpen(ctx) && justiceSectionShown(ctx) && ctx.government?.justice?.mayRefer === true,
});

export const GOVERNMENT_NAV: ModuleDef = Object.freeze({
    key: 'government' as const,
    label: 'Government',
    icon: 'fa-landmark',
    sections: Object.freeze([
        one('overview', 'Overview', 'fa-sitemap', 'Who holds what, and what waits on a decision', govPage('overview', 'Overview', 'overview')),
        one('elections', 'Elections', 'fa-check-to-slot', 'Votes for office', govPage('elections', 'Elections', 'elections')),
        section({ key: 'legislation', label: 'Legislation', icon: 'fa-scroll', purpose: 'Bills from draft to law, and the statute book', pages: [govPage('bills', 'Bills', 'legislation'), govPage('statute', 'Statute book', 'legislation')] }),
        one('motions', 'Motions', 'fa-scale-balanced', 'Questions put to a vote', govPage('motions', 'Motions', 'motions')),
        section({ key: 'orders', label: 'Orders', icon: 'fa-gavel', purpose: 'Orders in force, and who issued them', pages: [govPage('orders', 'In force', 'orders'), govPage('all-orders', 'All orders', 'orders'), govPage('my-drafts', 'My drafts', 'orders', issuer)] }),
        section({ key: 'justice', label: 'Justice', icon: 'fa-building-columns', purpose: 'Cases heard, and the judgments entered', keywords: Object.freeze(['Court', 'Tribunal']), pages: [justicePage('cases', 'Cases'), justicePage('judgments', 'Judgments')] }),
        one('constitution', 'Constitution', 'fa-landmark-flag', 'The rules the government runs by', govPage('constitution', 'Constitution', 'constitution')),
    ]),
    extras: Object.freeze([]),
    // Cases' one verb, a ⌘K row too.
    actions: Object.freeze([one('refer', 'Refer a case', 'fa-file-signature', 'Bring a case before the court', referPage)]),
    // ⌘K's Cases and Judgments, each a row of its own (the Justice row opens Cases and answers only to its words), on the
    // pages' own gate (the view's, and the section shown).
    jumps: Object.freeze([
        one('cases', 'Cases', 'fa-building-columns', 'Cases before the court', justicePage('cases', 'Cases')),
        one('judgments', 'Judgments', 'fa-gavel', 'The judgments entered', justicePage('judgments', 'Judgments')),
    ]),
});

/**
 * Intelligence on the kit ModuleHeader (it left TAB_MODULE_NAV); Index · Bulletins · Review queue · Collection · Sources.
 * Every page sits behind the view's gate (Intelligence on, `intel:view` or `intel:create`, never a Client by the Client
 * ROLE ID: `canOpenView` and `isClient`), then its own rule.
 *   - Index, Bulletins and Collection: anyone who may open the view;
 *   - Watch board (the Index section's second page tab): a reader of files (`intel:view`, its read's gate);
 *   - Review queue: an officer who accepts reports (`intel:verify`, its read's and its acts' gate);
 *   - Sources: `intel:manage` (the sources' tiers, 12e).
 * A page is offered only once its screen exists (`INTEL_PAGES_BUILT`): a section with nothing behind it is not a tab, a
 * ⌘K row or a place an address lands (hidden, never a dead page). A subject's file is a record page with crumbs, never a
 * section. The header's flows (File report, Raise bulletin, Issue advisory, Post a task, Log sighting) are its `actions`,
 * each on the permission its flow is written on, and ⌘K rows like Fleet's Setup.
 */
export type IntelAct = 'file' | 'bulletin' | 'advisory' | 'task' | 'sighting';
export const INTEL_ACTS: readonly IntelAct[] = Object.freeze(['file', 'bulletin', 'advisory', 'task', 'sighting']);
export const isIntelAct = (v: unknown): v is IntelAct => typeof v === 'string' && (INTEL_ACTS as readonly string[]).includes(v);

/** The pages whose screen exists in this build. */
export const INTEL_PAGES_BUILT: ReadonlySet<IntelPage> = new Set<IntelPage>(['index', 'watch', 'places', 'bulletins', 'queue', 'collection', 'sources']);
/** The header flows whose v16 flow exists in this build. */
export const INTEL_ACTS_BUILT: ReadonlySet<IntelAct> = new Set<IntelAct>(['file', 'bulletin', 'advisory', 'task', 'sighting']);
/**
 * Whether a subject's file (`&subject=<uuid>`) has a page to open. Opening one is a move of its own, so Back returns to where
 * it was opened.
 */
export const INTEL_SUBJECT_FILE_BUILT: boolean = true;

/** Intelligence's view gate: the module on and its permission (lib/navManifest.ts), never a Client. */
export const intelOpen = (ctx: ViewGateContext): boolean => !ctx.isClient && canOpenView('intel', ctx);

const INTEL_PAGE_RULE: Readonly<Record<IntelPage, NavGate | null>> = Object.freeze({
    index: null,
    // The watch board reads on intel:view (`intel_watch_board`): a filer who may only file gets the Index's filer page.
    watch: (ctx: ViewGateContext) => ctx.hasPermission('intel:view'),
    // By place reads on intel:view (`intel_places`, the Index's gate).
    places: (ctx: ViewGateContext) => ctx.hasPermission('intel:view'),
    bulletins: null,
    // The queue's read and its acts are intel:verify's (api/query.ts SUBSET_REQUIRED_PERMISSION, the intel: writes), which
    // intel:manage satisfies: the page is offered to exactly the members the read admits.
    queue: (ctx: ViewGateContext) => ctx.hasPermission('intel:verify'),
    collection: null,
    sources: (ctx: ViewGateContext) => ctx.hasPermission('intel:manage'),
});

/** Whether this viewer may open an Intelligence page, built or not (the gate its screen sits on). */
export function intelPagePermitted(page: IntelPage, ctx: ViewGateContext): boolean {
    if (!intelOpen(ctx)) return false;
    const rule = INTEL_PAGE_RULE[page];
    return rule === null || rule(ctx);
}

/**
 * Whether this viewer may open the advisories (the Index's advisory filter, where the v15 Caution Notes board went): the
 * Index's own gate AND the advisory read (`warrant:view` is retired). Every link to them asks this (⌘K's Advisories,
 * Diplomacy's caution links), so none is drawn that would bounce.
 */
export function advisoriesOpen(ctx: ViewGateContext): boolean {
    return intelPagePermitted('index', ctx) && ctx.hasPermission('intel:view');
}

const intelPage = (page: IntelPage, label: string): ModulePageDef => Object.freeze({
    key: page, label, address: Object.freeze({ view: 'intel' as const, intel: page }),
    gate: (ctx: ViewGateContext) => INTEL_PAGES_BUILT.has(page) && intelPagePermitted(page, ctx),
});
const intelAct = (act: IntelAct, label: string, permission: string): ModulePageDef => Object.freeze({
    key: act, label, address: Object.freeze({ view: 'intel' as const, intel: 'index' as const, act }),
    gate: (ctx: ViewGateContext) => INTEL_ACTS_BUILT.has(act) && intelOpen(ctx) && ctx.hasPermission(permission),
});

export const INTEL_NAV: ModuleDef = Object.freeze({
    key: 'intel' as const,
    label: 'Intelligence',
    icon: 'fa-eye',
    sections: Object.freeze([
        // The Index, the watch board and By place: three ways into the same records, the section's page tabs (one place for the switch).
        section({
            key: 'index', label: 'Index', icon: 'fa-list-ol', purpose: 'Every subject on file, worst first',
            pages: [intelPage('index', 'Index'), intelPage('watch', 'Watch board'), intelPage('places', 'By place')],
        }),
        one('bulletins', 'Bulletins', 'fa-tower-broadcast', 'Live warnings, each with its window', intelPage('bulletins', 'Bulletins')),
        one('queue', 'Review queue', 'fa-inbox', 'Reports waiting for an officer to accept them', intelPage('queue', 'Review queue')),
        one('collection', 'Collection', 'fa-binoculars', 'Questions the org wants answered', intelPage('collection', 'Collection')),
        one('sources', 'Sources', 'fa-satellite-dish', 'Who feeds the file, and how far each is trusted', intelPage('sources', 'Sources')),
    ]),
    extras: Object.freeze([]),
    // File report is the header's primary; the others its `more`. ⌘K offers each where it acts.
    actions: Object.freeze([
        one('file', 'File report', 'fa-file-shield', 'Say who, what happened, where and how sure you are', intelAct('file', 'File report', 'intel:create')),
        one('bulletin', 'Raise bulletin', 'fa-tower-broadcast', 'Warn the org for a set window', intelAct('bulletin', 'Raise bulletin', 'intel:create')),
        one('advisory', 'Issue advisory', 'fa-triangle-exclamation', 'Tell members what to do about a subject', intelAct('advisory', 'Issue advisory', 'warrant:create')),
        one('task', 'Post a task', 'fa-binoculars', 'Ask the org for the intel you need', intelAct('task', 'Post a task', 'intel:verify')),
        one('sighting', 'Log sighting', 'fa-fingerprint', 'Log an encounter in two taps', intelAct('sighting', 'Log sighting', 'intel:create')),
    ]),
    // ⌘K's Advisories: the Index on its advisory filter (the v15 Caution Notes board's place), found by its old names too,
    // on the filter's own gate (the Index and the advisory read, intel:view).
    jumps: Object.freeze([
        section({
            key: 'advisories', label: 'Advisories', icon: 'fa-triangle-exclamation', purpose: 'Every open advisory, on the Index',
            keywords: Object.freeze(['Caution notes', 'Cautions']),
            pages: [Object.freeze({
                key: 'advisories', label: 'Advisories',
                address: Object.freeze({ view: 'intel' as const, intel: 'index' as const, has: 'advisory' as const }),
                gate: (ctx: ViewGateContext) => INTEL_PAGES_BUILT.has('index') && advisoriesOpen(ctx),
            })],
        }),
    ]),
});

/**
 * People Ops (formerly the HR hub) on the kit ModuleHeader; `canOpenView` and `isClient`). The gates are v15's, restated.
 *   - Needs you: an HR reader (HR_CASE_FILE_PERMS, the rungs that read HR's caseload), whose landing it is; any other member who may
 *     open People Ops joins it in the shell (peopleOpsNeedsYouJoined) while their own read holds People Ops work they can do from it (a
 *     lead's transfer stage, a row whose verb opens a page they may open) or an address names it (a notice's link), never here, so the
 *     module bar and ⌘K still offer a plain member Openings alone (a unit lead answers a transfer on its Needs you row).
 *   - Recruitment, Casework and Onboarding: the case file's rungs (hr:recruiter or hr:admin, v15's HR_CASEWORK); Interview
 *     templates hr:admin;
 *   - Openings: anyone who may open People Ops (hr:view, the module on); Manage vacancies hr:manager or hr:admin;
 *   - Manage: People, the roster with its people filters, on Casework's gate.
 * The header's flows (Add applicant, Open a case, Post a vacancy) are its `actions`, each on its own page and on the gate the
 * v15 button had, and each a ⌘K row.
 */
export type PeopleOpsAct = 'applicant' | 'case' | 'vacancy';
export const PEOPLE_OPS_ACTS: readonly PeopleOpsAct[] = Object.freeze(['applicant', 'case', 'vacancy']);
export const isPeopleOpsAct = (v: unknown): v is PeopleOpsAct => typeof v === 'string' && (PEOPLE_OPS_ACTS as readonly string[]).includes(v);

const holdsAny = (...perms: readonly string[]): NavGate => (ctx) => perms.some((p) => ctx.hasPermission(p));
/** An HR reader: the rungs that read HR's caseload (lib/hrPerms.ts; `hr:view` is a member's self-service, not a read). */
export const HR_READER: NavGate = holdsAny(...HR_CASE_FILE_PERMS);
/** v15's case-file gate (Cases, interviews, members, clients, probation). */
const HR_CASEWORK: NavGate = holdsAny(PEOPLE_OPS_CASEWORK_PERMISSION, 'hr:admin');
/** v15's vacancy gate. */
const HR_JOBS: NavGate = holdsAny('hr:manager', 'hr:admin');

/** People Ops' view gate: the module on and `hr:view` (lib/navManifest.ts), never a Client. */
export const peopleOpsOpen = (ctx: ViewGateContext): boolean => !ctx.isClient && canOpenView('people-ops', ctx);

const poPage = (page: PeopleOpsPage, tab: string, label: string, rule: NavGate | null): ModulePageDef => Object.freeze({
    key: tab, label, address: Object.freeze({ view: 'people-ops' as const, peopleOps: page, tab }),
    gate: (ctx: ViewGateContext) => PEOPLE_OPS_TABS[page].includes(tab) && peopleOpsOpen(ctx) && (rule === null || rule(ctx)),
});
const poAct = (act: PeopleOpsAct, page: PeopleOpsPage, label: string, rule: NavGate): ModulePageDef => Object.freeze({
    key: act, label, address: Object.freeze({ view: 'people-ops' as const, peopleOps: page, act }),
    gate: (ctx: ViewGateContext) => peopleOpsOpen(ctx) && rule(ctx),
});

export const PEOPLE_OPS_NAV: ModuleDef = Object.freeze({
    key: 'people-ops' as const,
    label: 'People Ops',
    icon: 'fa-people-group',
    sections: Object.freeze([
        section({ key: 'needs-you', label: 'Needs you', icon: 'fa-inbox', purpose: 'What waits on you, oldest first', keywords: Object.freeze(['Overview']), pages: [poPage('needs-you', 'overview', 'Needs you', HR_READER)] }),
        section({
            key: 'recruitment', label: 'Recruitment', icon: 'fa-filter', purpose: 'Applicants from first contact to a decision', keywords: Object.freeze(['Applicants', 'Interviews']),
            pages: [
                poPage('recruitment', 'board', 'Board', HR_CASEWORK), poPage('recruitment', 'interviews', 'Interviews', HR_CASEWORK),
                poPage('recruitment', 'templates', 'Interview templates', holdsAny('hr:admin')),
            ],
        }),
        section({
            key: 'casework', label: 'Casework', icon: 'fa-folder-tree', purpose: 'Vetting, conduct and transfers about members', keywords: Object.freeze(['Case files', 'Vetting']),
            pages: [poPage('casework', 'cases', 'Cases', HR_CASEWORK)],
        }),
        section({ key: 'onboarding', label: 'Onboarding', icon: 'fa-hourglass-half', purpose: 'New members through their probation', keywords: Object.freeze(['Probation']), pages: [poPage('onboarding', 'probation', 'Probation', HR_CASEWORK)] }),
        section({
            key: 'openings', label: 'Openings', icon: 'fa-briefcase', purpose: 'Seats the org wants filled, and what you have asked for', keywords: Object.freeze(['Job gazette', 'Vacancies']),
            pages: [
                poPage('openings', 'openings', 'Openings', null), poPage('openings', 'manage', 'Manage vacancies', HR_JOBS),
                poPage('openings', 'my-applications', 'My applications', null), poPage('openings', 'my-transfers', 'My transfers', null),
                poPage('openings', 'my-unit', 'My unit', null),
            ],
        }),
        // Members and clients are people, not cases. Manage › People is the roster, not a second roster: each page a filter
        // on its counted quick row (no page tabs), on Casework's gate.
        section({
            key: 'manage', label: 'Manage', icon: 'fa-users-viewfinder', purpose: 'The roster: members and clients', keywords: Object.freeze(['People', 'Members', 'Clients', 'Roster']),
            pages: [
                poPage('manage', 'members', 'Members', HR_CASEWORK), poPage('manage', 'clients', 'Clients', HR_CASEWORK),
                poPage('manage', 'onboarding', 'Onboarding', HR_CASEWORK), poPage('manage', 'no-unit', 'No unit', HR_CASEWORK),
            ],
        }),
    ]),
    extras: Object.freeze([]),
    // One flow per page, the page's primary (Recruitment's Add applicant, Casework's Open a case, Openings' Post a vacancy).
    actions: Object.freeze([
        one('applicant', 'Add applicant', 'fa-user-plus', 'Put someone into the funnel by hand', poAct('applicant', 'recruitment', 'Add applicant', HR_CASEWORK)),
        one('case', 'Open a case', 'fa-folder-plus', 'Vetting, a conduct matter or a transfer', poAct('case', 'casework', 'Open a case', HR_CASEWORK)),
        one('vacancy', 'Post a vacancy', 'fa-bullhorn', 'Advertise a seat the org wants filled', poAct('vacancy', 'openings', 'Post a vacancy', HR_JOBS)),
    ]),
});

/**
 * Needs you for a People Ops member who is not an HR reader: the section as the shell draws it while their own read holds
 * People Ops work or an address names the page (PeopleOpsView decides when); the page draws only their own rows
 * (people_needs_you). Null for a Client, or a viewer who may not open People Ops. Never in the module bar's list or ⌘K.
 */
export function peopleOpsNeedsYouJoined(ctx: ViewGateContext): VisibleSection | null {
    if (ctx.isClient || !peopleOpsOpen(ctx)) return null;
    const def = PEOPLE_OPS_NAV.sections.find((s) => s.key === 'needs-you');
    const page = def?.pages[0];
    if (!def || !page) return null;
    const joined: ModulePageDef = Object.freeze({ ...page, gate: (c: ViewGateContext) => !c.isClient && peopleOpsOpen(c) });
    return { key: def.key, label: def.label, icon: def.icon, purpose: def.purpose, startsGroup: false, address: joined.address, pages: [joined] };
}

/**
 * Where each v15 HR tab lives now (the parity): a stored link to a v15 tab (an action item, the avatar menu's Job gazette,
 * the overview's own doors) opens its new page and tab. A viewer who cannot open it lands on their landing (the shell).
 * Members and Clients under Manage › People.
 */
export const HR_TAB_PLACE: Readonly<Record<string, { readonly page: PeopleOpsPage; readonly tab: string }>> = Object.freeze({
    overview: Object.freeze({ page: 'needs-you' as const, tab: 'overview' }),
    'my-unit': Object.freeze({ page: 'openings' as const, tab: 'my-unit' }),
    'my-posting': Object.freeze({ page: 'openings' as const, tab: 'my-transfers' }),
    'my-applications': Object.freeze({ page: 'openings' as const, tab: 'my-applications' }),
    gazette: Object.freeze({ page: 'openings' as const, tab: 'openings' }),
    'case-management': Object.freeze({ page: 'casework' as const, tab: 'cases' }),
    // The v15 event's old word for the case file.
    ats: Object.freeze({ page: 'casework' as const, tab: 'cases' }),
    // Manage › People (HR Redesign 1l).
    'manage-members': Object.freeze({ page: 'manage' as const, tab: 'members' }),
    'client-register': Object.freeze({ page: 'manage' as const, tab: 'clients' }),
    // My interviews and Manage interviews are one list (Interviews, Mine / All).
    'my-interviews': Object.freeze({ page: 'recruitment' as const, tab: 'interviews' }),
    'manage-interviews': Object.freeze({ page: 'recruitment' as const, tab: 'interviews' }),
    'manage-vacancy': Object.freeze({ page: 'openings' as const, tab: 'manage' }),
    'manage-templates': Object.freeze({ page: 'recruitment' as const, tab: 'templates' }),
    probation: Object.freeze({ page: 'onboarding' as const, tab: 'probation' }),
});
export function peopleOpsPlaceOfHrTab(tab: unknown): { readonly page: PeopleOpsPage; readonly tab: string } | null {
    return typeof tab === 'string' && Object.prototype.hasOwnProperty.call(HR_TAB_PLACE, tab) ? HR_TAB_PLACE[tab] : null;
}

/** People Ops' door to Admin console › Structure › Positions (an action, not a section): HR staff, on the console page's own gate. */
export const peopleOpsPositionsDoor = (ctx: ViewGateContext): boolean =>
    peopleOpsOpen(ctx) && holdsAny('hr:recruiter', 'hr:manager', 'hr:admin')(ctx) && canOpenConsolePage('structure.positions', ctx);

/**
 * The Academy on the kit ModuleHeader (it left TAB_MODULE_NAV): ONE navigation for every hat, seven pages, each an address
 * (`?view=academy&page=…`, lib/addressable.ts ACADEMY_PAGES), on three sections: Learning (Learning, Catalogue) for anyone
 * who may open the view, Teaching (Instruction, Courses, Runs) on academy:instruct, Oversight (Sign-off, Records) on
 * academy:manage (restated beside academy:instruct so the rule reads whole; the ladder holds it too). Hidden, never greyed;
 * never a Client (the view's gate: the module on, academy:view, the Client ROLE ID). A member has one section, so page tabs
 * only. A course, a run, an enrolment and a training record are records with crumbs, never a section. ⌘K offers the seven
 * pages by their own words (`jumpPages`) and New course for an instructor (it opens Courses, then the form).
 */
export type AcademyAct = 'course';
export const ACADEMY_ACTS: readonly AcademyAct[] = Object.freeze(['course']);
export const isAcademyAct = (v: unknown): v is AcademyAct => typeof v === 'string' && (ACADEMY_ACTS as readonly string[]).includes(v);

/** The Academy's view gate: the module on and academy:view (lib/navManifest.ts), never a Client. */
export const academyOpen = (ctx: ViewGateContext): boolean => !ctx.isClient && canOpenView('academy', ctx);
const ACADEMY_TEACH: NavGate = holdsAny('academy:instruct', 'academy:manage');
const ACADEMY_OVERSEE: NavGate = holdsAny('academy:manage');

const academyPage = (page: AcademyPage, label: string, icon: string, rule: NavGate | null, keywords?: readonly string[]): ModulePageDef => Object.freeze({
    key: page, label, icon, address: Object.freeze({ view: 'academy' as const, academy: page }),
    gate: (ctx: ViewGateContext) => academyOpen(ctx) && (rule === null || rule(ctx)),
    ...(keywords ? { keywords: Object.freeze([...keywords]) } : {}),
});

export const ACADEMY_NAV: ModuleDef = Object.freeze({
    key: 'academy' as const,
    label: 'Academy',
    icon: 'fa-graduation-cap',
    jumpPages: true as const,
    sections: Object.freeze([
        section({
            key: 'learning', label: 'Learning', icon: 'fa-user-graduate', purpose: 'What you are taking, and what you could take',
            pages: [
                academyPage('learning', 'Learning', 'fa-graduation-cap', null, ['My learning', 'Schedule']),
                academyPage('catalogue', 'Catalogue', 'fa-book-open-reader', null, ['Course catalog']),
            ],
        }),
        section({
            key: 'teaching', label: 'Teaching', icon: 'fa-person-chalkboard', purpose: 'What waits on you, the courses you teach and their runs',
            pages: [
                academyPage('instruction', 'Instruction', 'fa-bell', ACADEMY_TEACH, ['Asking to join', 'Requests']),
                academyPage('courses', 'Courses', 'fa-chalkboard-user', ACADEMY_TEACH),
                academyPage('runs', 'Runs', 'fa-users-rectangle', ACADEMY_TEACH, ['Schedule', 'Sessions']),
            ],
        }),
        section({
            key: 'oversight', label: 'Oversight', icon: 'fa-clipboard-check', purpose: 'Courses to let in, certificates to award, and the records',
            pages: [
                academyPage('signoff', 'Sign-off', 'fa-stamp', ACADEMY_OVERSEE, ['Approvals', 'Certify']),
                academyPage('records', 'Records', 'fa-folder-open', ACADEMY_OVERSEE, ['Reporting', 'Training record']),
            ],
        }),
    ]),
    extras: Object.freeze([]),
    // New course: Courses' one verb, and a ⌘K row that opens Courses, then the form.
    actions: Object.freeze([one('course', 'New course', 'fa-plus', 'Name a course and choose how it runs', Object.freeze({
        key: 'course', label: 'New course', address: Object.freeze({ view: 'academy' as const, academy: 'courses' as const, act: 'course' as const }),
        gate: (ctx: ViewGateContext) => academyOpen(ctx) && ACADEMY_TEACH(ctx),
    }))]),
});

/** The page an Academy page def names. */
export const academyPageOfDef = (p: ModulePageDef): AcademyPage | null => ('academy' in p.address ? p.address.academy : null);

/**
 * Where the viewer lands on a bare `?view=academy`: a Learning Manager on Sign-off, an instructor on Instruction, everyone
 * else on Learning. Read from the pages this viewer may open, so a hat is a permission, never a role name. Null: nothing
 * is drawn.
 */
export function academyLanding(sections: readonly VisibleSection[]): AcademyPage | null {
    const shown = new Set(sections.flatMap((s) => s.pages.map(academyPageOfDef)));
    for (const page of ['signoff', 'instruction', 'learning'] as const) if (shown.has(page)) return page;
    const first = sections[0]?.pages[0];
    return first ? academyPageOfDef(first) : null;
}

/** The Wiki's view gate: the module on and wiki:view (lib/navManifest.ts), never a Client. */
export const wikiOpen = (ctx: ViewGateContext): boolean => !ctx.isClient && canOpenView('wiki', ctx);
/** The Wiki's Tools (export and import) for wiki:edit_page alone; absent otherwise, never greyed. */
export const wikiToolsOpen = (ctx: ViewGateContext): boolean => wikiOpen(ctx) && ctx.hasPermission('wiki:edit_page');
const wikiSection = (tab: WikiTab, label: string, icon: string, purpose: string, gate: (ctx: ViewGateContext) => boolean = wikiOpen): ModuleSectionDef => section({
    key: tab, label, icon, purpose,
    pages: [Object.freeze({ key: tab, label, icon, address: Object.freeze({ view: 'wiki' as const, wiki: tab }), gate })],
});

/** The Wiki's sections, each one page. A page is the Wiki's record (`?view=wiki&page=<uuid>`). */
export const WIKI_NAV: ModuleDef = Object.freeze({
    key: 'wiki' as const,
    label: 'Wiki',
    icon: 'fa-book-open',
    sections: Object.freeze([
        wikiSection('home', 'Home', 'fa-house', 'Where to start, what people use and what needs a person'),
        wikiSection('wanted', 'Wanted', 'fa-feather', 'Pages people link to that nobody has written'),
        wikiSection('tools', 'Tools', 'fa-toolbox', 'Export the wiki or import an export', wikiToolsOpen),
    ]),
    extras: Object.freeze([]),
});

/**
 * The Marketplace on the kit ModuleHeader (it left TAB_MODULE_NAV): one view with pages, each an address
 * (`?view=marketplace&page=…`, lib/addressable.ts MARKETPLACE_PAGES), on three sections: Market (Listings, My contracts,
 * Trading record) for anyone who may open the view, a Client too; For the org (Org trades) on marketplace:sell_as_org while the
 * org trades as itself; Oversight (Reports) on marketplace:admin. Neither of the last two is ever a Client's (the Client is
 * refused by its ROLE ID, `isClient`). The view's gate comes first (marketplace:view, the module on, and for a Client the
 * client_visible switch); My contracts also needs marketplace:contract, its read's own permission. Hidden, never greyed.
 * Everyone lands on Listings. A listing and a contract are records, never a section. ⌘K offers each page by its own word
 * (`jumpPages`) and List something on marketplace:list (it opens Listings, then the form).
 *
 * The vision rule: a page is offered only while a body is mounted behind it (MARKETPLACE_PAGES_MOUNTED).
 */
export type MarketplaceAct = 'list';
export const MARKETPLACE_ACTS: readonly MarketplaceAct[] = Object.freeze(['list']);
export const isMarketplaceAct = (v: unknown): v is MarketplaceAct => typeof v === 'string' && (MARKETPLACE_ACTS as readonly string[]).includes(v);
/** The pages with a body mounted behind them (a v15 body until the page's v16 screen lands, then that screen). */
export const MARKETPLACE_PAGES_MOUNTED: ReadonlySet<MarketplacePage> = new Set<MarketplacePage>(['listings', 'contracts', 'record', 'org', 'reports']);

/** The Marketplace's view gate: marketplace:view, and the module on (for a Client its client_visible switch too) or, while it is off, live work left (lib/navManifest.ts). */
export const marketplaceOpen = (ctx: ViewGateContext): boolean => canOpenView('marketplace', ctx);
/** Org trades: a member (never a Client) holding marketplace:sell_as_org while the org trades as itself (lib/modules.ts switchOn, Finances included). */
export const orgTradesOpen = (ctx: ViewGateContext): boolean =>
    !ctx.isClient && marketplaceOpen(ctx) && ctx.hasPermission('marketplace:sell_as_org') && switchOn(ctx.features, 'marketplace', 'org_selling');
const MARKETPLACE_PAGE_RULE: Readonly<Record<MarketplacePage, NavGate | null>> = Object.freeze({
    listings: null,
    contracts: holdsAny('marketplace:contract'),
    record: null,
    org: orgTradesOpen,
    reports: (ctx: ViewGateContext) => !ctx.isClient && ctx.hasPermission('marketplace:admin'),
});
/**
 * While the Marketplace is off for this viewer, the pages its live work needs, each only while that work remains (as
 * `ctx.marketplace` read it): My contracts while a contract is under way on their side or the org's, Reports while a report
 * waits on the desk, the Trading record while the viewer has reports of their own. Nothing that starts work (Listings, Org
 * trades, List something) and no record of a trader (the trading record's read is not live work).
 */
const MARKETPLACE_LIVE_WORK_PAGE: Readonly<Partial<Record<MarketplacePage, NavGate>>> = Object.freeze({
    contracts: (ctx: ViewGateContext) => ctx.marketplace?.liveContracts === true,
    reports: (ctx: ViewGateContext) => ctx.marketplace?.waitingReports === true,
    record: (ctx: ViewGateContext) => ctx.marketplace?.myReports === true,
});
/** Whether this viewer may open a page, mounted or not (the view's gate, then the page's own; while off, its live work). */
export function marketplacePagePermitted(page: MarketplacePage, ctx: ViewGateContext): boolean {
    if (!marketplaceOpen(ctx)) return false;
    if (!marketplaceOnForViewer(ctx)) {
        const live = MARKETPLACE_LIVE_WORK_PAGE[page];
        if (!live || !live(ctx)) return false;
    }
    const rule = MARKETPLACE_PAGE_RULE[page];
    return rule === null || rule(ctx);
}
const marketplacePage = (page: MarketplacePage, label: string, icon: string, keywords: readonly string[]): ModulePageDef => Object.freeze({
    key: page, label, icon, address: Object.freeze({ view: 'marketplace' as const, marketplace: page }),
    gate: (ctx: ViewGateContext) => MARKETPLACE_PAGES_MOUNTED.has(page) && marketplacePagePermitted(page, ctx),
    keywords: Object.freeze([...keywords]),
});

export const MARKETPLACE_NAV: ModuleDef = Object.freeze({
    key: 'marketplace' as const,
    label: 'Marketplace',
    icon: 'fa-store',
    jumpPages: true as const,
    clients: true as const,
    sections: Object.freeze([
        section({
            key: 'market', label: 'Market', icon: 'fa-store', purpose: 'What is for sale or wanted, your trades and your record',
            pages: [
                marketplacePage('listings', 'Listings', 'fa-list-ul', ['Board', 'For sale', 'Wanted']),
                marketplacePage('contracts', 'My contracts', 'fa-file-signature', ['Contracts', 'Trades']),
                marketplacePage('record', 'Trading record', 'fa-id-badge', ['My profile', 'Reputation', 'Ratings']),
            ],
        }),
        section({
            key: 'org', label: 'For the org', icon: 'fa-building', purpose: 'Offers waiting on the org, its listings and its trades',
            pages: [marketplacePage('org', 'Org trades', 'fa-building', ['Org listings', 'Org offers'])],
        }),
        section({
            key: 'oversight', label: 'Oversight', icon: 'fa-flag', purpose: 'Listings and contracts members have reported',
            pages: [marketplacePage('reports', 'Reports', 'fa-flag', ['Reported listings', 'Moderation'])],
        }),
    ]),
    extras: Object.freeze([]),
    // List something: the Listings header's one verb, and a ⌘K row that opens Listings, then the form.
    actions: Object.freeze([one('list', 'List something', 'fa-plus', 'Put something up for sale, or ask for it', Object.freeze({
        key: 'list', label: 'List something', address: Object.freeze({ view: 'marketplace' as const, marketplace: 'listings' as const, act: 'list' as const }),
        // Starting work: never while the Marketplace is off for the viewer, whatever live work keeps the view open.
        gate: (ctx: ViewGateContext) => marketplaceOpen(ctx) && marketplaceOnForViewer(ctx) && ctx.hasPermission('marketplace:list'),
    }))]),
});

/** The page a Marketplace page def names. */
export const marketplacePageOfDef = (p: ModulePageDef): MarketplacePage | null => ('marketplace' in p.address ? p.address.marketplace : null);

/** Where the viewer lands on a bare `?view=marketplace`: Listings, else the first page they may open. Null: nothing is drawn. */
export function marketplaceLanding(sections: readonly VisibleSection[]): MarketplacePage | null {
    const shown = sections.flatMap((s) => s.pages.map(marketplacePageOfDef));
    if (shown.includes('listings')) return 'listings';
    return shown[0] ?? null;
}

/** Alliances: one view with three pages. A partner and a partner's operation are records on theirs. */
/** A flow to open once the page is there, never in the address. */
export type AllianceAct = 'pair';
export const ALLIANCE_ACTS: readonly AllianceAct[] = Object.freeze(['pair']);
export const isAllianceAct = (v: unknown): v is AllianceAct => typeof v === 'string' && (ALLIANCE_ACTS as readonly string[]).includes(v);

/** Alliances' view gate: alliance:view and the module on (lib/navManifest.ts), never a Client. */
export const alliancesOpen = (ctx: ViewGateContext): boolean => !ctx.isClient && canOpenView('alliances', ctx);
const ALLIANCE_PAGE_RULE: Readonly<Record<AlliancePage, NavGate | null>> = Object.freeze({
    partners: null,
    operations: (ctx: ViewGateContext) => ctx.hasPermission('operations:view') && moduleOn(ctx.features, 'operations'),
    card: (ctx: ViewGateContext) => ctx.hasPermission('alliance:manage'),
});
/** Whether this viewer may open a page, mounted or not (the view's gate, then the page's own). */
export function alliancePagePermitted(page: AlliancePage, ctx: ViewGateContext): boolean {
    if (!alliancesOpen(ctx)) return false;
    const rule = ALLIANCE_PAGE_RULE[page];
    return rule === null || rule(ctx);
}
const alliancePage = (page: AlliancePage, label: string, icon: string, keywords: readonly string[]): ModulePageDef => Object.freeze({
    key: page, label, icon, address: Object.freeze({ view: 'alliances' as const, alliances: page }),
    gate: (ctx: ViewGateContext) => alliancePagePermitted(page, ctx),
    keywords: Object.freeze([...keywords]),
});

export const ALLIANCES_NAV: ModuleDef = Object.freeze({
    key: 'alliances' as const,
    label: 'Alliances',
    icon: 'fa-handshake',
    jumpPages: true as const,
    sections: Object.freeze([
        one('partners', 'Partners', 'fa-link', 'The orgs whose servers are paired with ours',
            alliancePage('partners', 'Partners', 'fa-link', ['Allies', 'Pairing', 'Directory'])),
        one('operations', 'Operations', 'fa-crosshairs', 'Joint operations our partners run',
            alliancePage('operations', 'Partner operations', 'fa-crosshairs', ['Joint operations', 'Invites'])),
        one('card', 'Our card', 'fa-id-card', 'What partners see of our org',
            alliancePage('card', 'Our card', 'fa-id-card', ['Our profile'])),
    ]),
    extras: Object.freeze([]),
    jumps: Object.freeze([one('pair', 'Pair with an org', 'fa-link', 'Link our server with another org\'s', Object.freeze({
        key: 'pair', label: 'Pair with an org', address: Object.freeze({ view: 'alliances' as const, alliances: 'partners' as const, act: 'pair' as const }),
        gate: (ctx: ViewGateContext) => alliancePagePermitted('partners', ctx) && ctx.hasPermission('alliance:sign'),
    }))]),
});

/** The page an Alliances page def names. */
export const alliancePageOfDef = (p: ModulePageDef): AlliancePage | null => ('alliances' in p.address ? p.address.alliances : null);

/** Where the viewer lands on a bare `?view=alliances`: the first page they may open. Null: nothing is drawn. */
export function alliancesLanding(sections: readonly VisibleSection[]): AlliancePage | null {
    return sections.flatMap((s) => s.pages.map(alliancePageOfDef))[0] ?? null;
}

export const MODULE_NAV: Readonly<Record<ModuleKey, ModuleDef>> = Object.freeze({ logistics: LOGISTICS_NAV, finances: FINANCES_NAV, fleet: FLEET_NAV, government: GOVERNMENT_NAV, intel: INTEL_NAV, 'people-ops': PEOPLE_OPS_NAV, academy: ACADEMY_NAV, wiki: WIKI_NAV, marketplace: MARKETPLACE_NAV, alliances: ALLIANCES_NAV });

/** The sections this viewer may open, each with only the pages they may open. A section with none is not listed. */
export function visibleSections(module: ModuleKey | ModuleDef, ctx: ViewGateContext): VisibleSection[] {
    const def = typeof module === 'string' ? MODULE_NAV[module] : module;
    // A Client sees none of these modules' sections (Fleet and Finances already refuse one; a Client's own Blueprints
    // pages, Craftable and My requests, are its own header, never this list), so a header and ⌘K offer a Client nothing,
    // bar a module that is a Client's to open (the Marketplace), where each page's own gate decides.
    if (ctx.isClient && def.clients !== true) return [];
    const out: VisibleSection[] = [];
    // A hairline only between two drawn groups: never first, never after nothing, and carried to the first section of
    // its group the viewer may open (Places hidden, Movements opens the shared group).
    let group = false;
    for (const s of def.sections) {
        if (s.startsGroup === true) group = true;
        const pages = s.pages.filter((p) => p.gate(ctx));
        if (pages.length === 0) continue;
        out.push({ key: s.key, label: s.label, icon: s.icon, purpose: s.purpose, startsGroup: group && out.length > 0, address: pages[0].address, pages });
        group = false;
    }
    return out;
}

/** The header actions this viewer may open (Fleet's Setup and Register a hull), as sections are listed: hidden, never greyed. */
export function visibleActions(module: ModuleKey | ModuleDef, ctx: ViewGateContext): VisibleSection[] {
    const def = typeof module === 'string' ? MODULE_NAV[module] : module;
    if (ctx.isClient && def.clients !== true) return [];
    return visibleSections({ ...def, sections: def.actions ?? [] }, ctx);
}

/** Same address (view, and the Finances, Fleet, Government or Intelligence page when there is one). */
export function sameAddress(a: ModuleAddress, b: ModuleAddress): boolean {
    if (a.view !== b.view) return false;
    return modulePageOf(a) === modulePageOf(b);
}

/** The section (and page) an address belongs to, among the viewer's visible sections; null when none holds it. */
export function sectionForAddress(sections: readonly VisibleSection[], address: ModuleAddress): { section: VisibleSection; page: ModulePageDef } | null {
    for (const s of sections) {
        const page = s.pages.find((p) => sameAddress(p.address, address));
        if (page) return { section: s, page };
    }
    return null;
}

/**
 * ⌘K's rows from the same list: every visible section of every module, by its own word, "Warehouse · Logistics". A
 * section whose address is the module's own sidebar destination (Logistics' Overview) is the sidebar's row already.
 */
export interface ModuleJumpRow {
    readonly id: string; readonly label: string; readonly module: string; readonly icon: string; readonly address: ModuleAddress;
    /** Other words the row is found by (its section's `keywords`). */
    readonly keywords?: readonly string[];
}
export function moduleJumpRows(ctx: ViewGateContext): ModuleJumpRow[] {
    const rows: ModuleJumpRow[] = [];
    for (const def of [LOGISTICS_NAV, FINANCES_NAV, FLEET_NAV, GOVERNMENT_NAV, INTEL_NAV, PEOPLE_OPS_NAV, ACADEMY_NAV, WIKI_NAV, MARKETPLACE_NAV, ALLIANCES_NAV]) {
        const words = new Map([...def.sections, ...(def.actions ?? []), ...(def.jumps ?? [])].map((s) => [s.key, s.keywords] as const));
        const jumps = visibleSections({ ...def, sections: def.jumps ?? [] }, ctx);
        // A module whose rows are its pages (the Academy) offers each page it draws, by the page's own word and glyph.
        const sections = visibleSections(def, ctx);
        if (def.jumpPages) {
            for (const p of sections.flatMap((s) => s.pages.map((page) => ({ page, icon: s.icon })))) {
                rows.push({ id: `${def.key}:${p.page.key}`, label: p.page.label, module: def.label, icon: p.page.icon ?? p.icon, address: p.page.address, ...(p.page.keywords ? { keywords: p.page.keywords } : {}) });
            }
        }
        for (const s of [...(def.jumpPages ? [] : sections), ...visibleActions(def, ctx), ...jumps]) {
            if (modulePageOf(s.address) === null && s.address.view === def.key) continue;
            const keywords = words.get(s.key);
            rows.push({ id: `${def.key}:${s.key}`, label: s.label, module: def.label, icon: s.icon, address: s.address, ...(keywords ? { keywords } : {}) });
        }
    }
    return rows;
}

/**
 * The modules whose sections are a view's own tab state, not an address. Each is ONE view (`view`), opened on its existing
 * `canOpenView` gate (so a Client gets nothing here); a page carries the gate its tab had in the view before the view moved
 * onto ModuleHeader (restated here, held equal in tests/moduleNavTabs.test.tsx). A page's `key` IS the view's tab key, so
 * the tab state and the localStorage keys the views keep are unchanged. A section is shown when one of its pages opens; one
 * page draws no page tabs; one section draws no section row. These sections have no address, so ⌘K does not list them (it
 * still lists each module by its sidebar row).
 */
export type TabModuleKey = 'operations' | 'dispatch';

export interface TabPageDef {
    /** The view's own tab key. */
    readonly key: string;
    readonly label: string;
    /** Beyond the view's gate. None: anyone who can open the view. */
    readonly gate?: NavGate;
    /** False: the page's count counts things, not work waiting, so it stays on its page tab and never sums into the section. */
    readonly rollUp?: false;
}

export interface TabSectionDef {
    readonly key: string;
    readonly label: string;
    readonly icon: string;
    /** What every viewer of the section finds there. */
    readonly purpose: string;
    /** Said instead when the viewer may open every page (it names what only some may do). */
    readonly purposeAll?: string;
    readonly pages: readonly TabPageDef[];
}

export interface TabModuleDef {
    readonly key: TabModuleKey;
    readonly label: string;
    readonly icon: string;
    /** The DashboardApp key the module opens on: its gate comes before every page's own. */
    readonly view: string;
    readonly sections: readonly TabSectionDef[];
}

export interface VisibleTabSection {
    readonly key: string;
    readonly label: string;
    readonly icon: string;
    readonly purpose: string;
    /** Only the pages the viewer may open, in order; the first is where the section's tab goes. */
    readonly pages: readonly TabPageDef[];
}

const tabPage = (key: string, label: string, gate?: NavGate, rollUp?: false): TabPageDef =>
    Object.freeze({ key, label, ...(gate ? { gate } : {}), ...(rollUp === false ? { rollUp } : {}) });
const tabSection = (key: string, label: string, icon: string, purpose: string, pages: readonly TabPageDef[], purposeAll?: string): TabSectionDef =>
    Object.freeze({ key, label, icon, purpose, ...(purposeAll ? { purposeAll } : {}), pages: Object.freeze([...pages]) });

export const OPERATIONS_NAV: TabModuleDef = Object.freeze({
    key: 'operations' as const, label: 'Operations', icon: 'fa-sitemap', view: 'operations',
    sections: Object.freeze([
        tabSection('board', 'Operations', 'fa-layer-group', 'Every operation, by lane or on the calendar', [tabPage('board', 'Operations')]),
        // v16 Events EB: a tab beside Operations, no sidebar row (`?view=operations&tab=events`), on the view's own gate
        // (operations:view, the Operations switch, never a Client).
        tabSection('events', 'Events', 'fa-calendar-day', 'Pub nights, races and open days, and who is coming', [tabPage('events', 'Events')]),
    ]),
});

/**
 * Dispatch's Crews and Shifts, each on the duty facts the view hands in (`ctx.duty`; absent: neither). Crews is the console's
 * element rule (DispatchCenterView `showElements`): Elements mode and above, request:dispatch, off the Client ROLE ID (a role
 * id not known yet: none) and the elements not withheld. Shifts is the keeper's (Personnel's Rota rule, DutyRosterView
 * `isKeeper`): Watches mode exactly, request:dispatch, off the Client ROLE ID.
 */
export const dispatchCrewsOpen = (ctx: ViewGateContext): boolean => {
    const duty = ctx.duty;
    return duty !== undefined && !ctx.isClient && duty.offClientRole && ctx.hasPermission('request:dispatch')
        && modeAtLeast(duty.mode, 'elements') && !duty.elementsWithheld;
};
export const dispatchShiftsOpen = (ctx: ViewGateContext): boolean => {
    const duty = ctx.duty;
    return duty !== undefined && !ctx.isClient && duty.offClientRole && ctx.hasPermission('request:dispatch') && duty.mode === 'watches';
};

export const DISPATCH_NAV: TabModuleDef = Object.freeze({
    key: 'dispatch' as const, label: 'Dispatch', icon: 'fa-headset', view: 'dispatch',
    sections: Object.freeze([
        tabSection('cad', 'CAD board', 'fa-tower-broadcast', 'Incidents, units and nets, live', [tabPage('cad', 'CAD board')]),
        tabSection('mdt', 'MDT lookup', 'fa-magnifying-glass', 'Look up an RSI handle in the field', [tabPage('mdt', 'MDT lookup')]),
        tabSection('crews', 'Crews', 'fa-people-group', 'The crews on duty, who is in them, and your own crew', [tabPage('crews', 'Crews', dispatchCrewsOpen)]),
        tabSection('shifts', 'Shifts', 'fa-calendar-week', 'The watch rota and who holds each watch', [tabPage('shifts', 'Shifts', dispatchShiftsOpen)]),
    ]),
});

export const TAB_MODULE_NAV: Readonly<Record<TabModuleKey, TabModuleDef>> = Object.freeze({
    operations: OPERATIONS_NAV, dispatch: DISPATCH_NAV,
});

/** The sections this viewer may open, each with only the pages they may open; none when the view itself is shut. */
export function visibleTabSections(module: TabModuleKey | TabModuleDef, ctx: ViewGateContext): VisibleTabSection[] {
    const def = typeof module === 'string' ? TAB_MODULE_NAV[module] : module;
    if (!canOpenView(def.view, ctx)) return [];
    const out: VisibleTabSection[] = [];
    for (const s of def.sections) {
        const pages = s.pages.filter((p) => !p.gate || p.gate(ctx));
        if (pages.length > 0) out.push({ key: s.key, label: s.label, icon: s.icon, purpose: pages.length === s.pages.length && s.purposeAll ? s.purposeAll : s.purpose, pages });
    }
    return out;
}

/** The section and page a tab key belongs to, among the viewer's visible sections; null when none holds it. */
export function tabSectionOf(sections: readonly VisibleTabSection[], tab: string): { section: VisibleTabSection; page: TabPageDef } | null {
    for (const s of sections) {
        const page = s.pages.find((p) => p.key === tab);
        if (page) return { section: s, page };
    }
    return null;
}
