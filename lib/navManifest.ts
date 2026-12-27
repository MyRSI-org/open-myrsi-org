/**
 * The one navigation manifest.
 *
 * Twenty sidebar rows: FIVE PINNED (Dashboard · Service requests · Dispatch · Operations · Intelligence), THREE FIXED
 * GROUPS that never reorder themselves (PEOPLE · ASSETS · ORG, fourteen rows), and the FOOT row (Help · Admin console)
 * above the build row. Three more places have no row (OFF_SIDEBAR_PLACES). "An adaptive sidebar is a sidebar you cannot
 * learn." A group with one row for this viewer is drawn flat (`sidebarSections`), and no glyph is used twice in the tree
 * (group glyphs are the collapsed rail's).
 *
 * This module is the single source for three consumers that must never drift:
 *   - the Sidebar (components/layout/Sidebar.tsx) renders exactly `visibleNav(ctx)`;
 *   - the deep-link gate (lib/viewGates.ts `canOpenView`) answers from the same gates;
 *   - the ⌘K palette reads `visibleNav` (the top bar names no view: the page's own header is its one h1).
 * Navigation hides what you cannot open — a destination whose gate refuses is NOT in the
 * result, and an empty group is dropped, never shown as a locked or empty shell.
 *
 * Plain module, no React, importable everywhere (server included). Today's VIEWS are kept exactly; the `view`
 * keys are DashboardApp's switch cases; each label is the page's own title (its ModuleHeader's word), an old
 * name kept as a keyword for ⌘K. Views that are not places (me and profile → avatar menu, search → ⌘K, tos /
 * changelog / the radio dock) are deliberately absent; `NON_PLACE_LABELS` names the ones a screen label
 * needs.
 *
 * What this is NOT: a security boundary. Every subset a view fetches is gated on the server
 * (api/query.ts SUBSET_REQUIRED_PERMISSION / SUBSET_REQUIRED_FEATURE / the Client denials),
 * so a wrong answer here shows chrome, never data. It exists so the chrome is not shown either.
 *
 * A destination owned by a module is ALSO gated on that module being on. An off module is absent
 * from the sidebar, never greyed.
 */

import { moduleOn } from './modules.js';
import { CONSOLE_PAGES, areaPages, consolePage, type ConsolePageId, type ModuleOn } from './adminConsole/pages.js';
import type { DutyMode } from '../types.js';

export interface ViewGateContext {
    hasPermission: (perm: string) => boolean;
    /** Client-tier viewer (the system Client role) — the only place the tier is read. */
    isClient: boolean;
    /** `organizations.features` as the boot bundle carries it (orgMeta.features). */
    features: Record<string, { enabled?: boolean; client_visible?: boolean } | undefined> | undefined;
    /** settings.governmentsConfig.enabled — Government is gated outside `features`. */
    governmentsEnabled: boolean;
    /**
     * What the Government module's sections and pages also read (lib/moduleNav.ts GOVERNMENT_NAV), never a gate on the view
     * itself. `tabs`: the government's stored section set (`government_configs.tabs`; null or absent is all six). `issuer`:
     * the viewer sits in a live seat that can issue orders (My drafts). Absent: all six sections and no My drafts. The
     * bundle's Justice mode (`governmentConfig.justiceMode`), whether the viewer is in a case still open
     * (`governmentJustice.involvedOpen`), the Justice section's two facts, and `mayRefer` (Refer a case). Absent or null:
     * not known, so no section and no verb.
     */
    government?: {
        readonly tabs?: readonly string[] | null;
        readonly issuer?: boolean;
        readonly justice?: {
            readonly mode?: 'off' | 'tribunal' | 'court' | null;
            readonly involvedOpen?: boolean | null;
            readonly mayRefer?: boolean | null;
        };
    };
    /**
     * The live Marketplace work the viewer still has while the module is off for them (Marketplace off, or a Client's
     * `client_visible` off): a contract under way on their side or the org's (`liveContracts`), a report waiting on the org's
     * desk (`waitingReports`). Read only while it is off (contexts/MarketplaceLiveWorkContext.tsx), never while it is on.
     * Absent or null: not known, so nothing of the Marketplace is offered while it is off.
     */
    marketplace?: {
        readonly liveContracts?: boolean | null;
        readonly waitingReports?: boolean | null;
        /** The viewer has reports of their own: their Trading record opens for them, reports only. */
        readonly myReports?: boolean | null;
        /** The reads are out: a viewer already on the Marketplace (a notice's link) is held there until they answer. */
        readonly reading?: boolean;
        /** A read failed, so the work is not known: a viewer already on the Marketplace is held there, offered Try again. */
        readonly failed?: boolean;
    };
    /**
     * What Dispatch's Crews and Shifts pages also read (lib/moduleNav.ts DISPATCH_NAV), handed in by the view that reads the
     * duty board (DispatchCenterView, through hooks/useTabModule.ts), never a gate on a view. `mode`: the org's duty mode;
     * `elementsWithheld`: the board withheld the elements from this viewer; `offClientRole`: the viewer is placed off the
     * system Client ROLE ID (false while that id is not known). Absent: not known, so neither page.
     */
    duty?: {
        readonly mode: DutyMode;
        readonly elementsWithheld: boolean;
        readonly offClientRole: boolean;
    };
}

export type NavGate = (ctx: ViewGateContext) => boolean;

export type NavGroupKey = 'people' | 'assets' | 'org';

export interface NavItem {
    /** The DashboardApp switch key. */
    view: string;
    /** The label: sentence case, the same word as the page's own ModuleHeader title. */
    label: string;
    /**
     * Words the ⌘K palette also finds this destination by (never shown): an old name a member may
     * still type after a rename, e.g. "Radio Control" for Comms.
     */
    keywords?: readonly string[];
    /** The phone bottom bar's word, where the label is too long for a fifth of a phone's width (unset: the label). */
    barLabel?: string;
    /** fa- class (without the `fa-solid` family prefix). */
    icon: string;
    /** Views that keep this item active (detail views): e.g. requests → ['request-detail']. */
    alsoActive?: readonly string[];
    gate: NavGate;
}

export interface NavGroup {
    key: NavGroupKey;
    label: string;
    /** fa- class for the collapsed rail's one-icon-per-group affordance. */
    icon: string;
    items: readonly NavItem[];
}

/** The gate of a destination every authenticated member may open. Identity matters: `GATED_VIEWS` excludes it. */
export const ALWAYS: NavGate = () => true;

/**
 * A switch as the server reads it: `moduleOn` — for Quartermaster, Warehouse and Blueprints that is their own switch
 * AND the Logistics parent's, so the nav never offers a store the server refuses. Every key gated here is
 * default-off, so for the others this is the `enabled === true` it always was.
 */
const on = (ctx: ViewGateContext, key: string) => moduleOn(ctx.features, key);
/** Default-ON modules: absent means enabled (externalTools). */
const onUnlessOff = (ctx: ViewGateContext, key: string) => ctx.features?.[key]?.enabled !== false;
/** Marketplace / blueprints: on, and for a Client only when client_visible is not false. */
const onForViewer = (ctx: ViewGateContext, key: string) =>
    on(ctx, key) && (!ctx.isClient || ctx.features?.[key]?.client_visible !== false);
/** The Marketplace is on for this viewer: the module, and for a Client its client_visible switch. */
export const marketplaceOnForViewer = (ctx: ViewGateContext): boolean => onForViewer(ctx, 'marketplace');
/**
 * While the Marketplace is off for this viewer, it stays open only for the live work they still have (a contract under
 * way, a report waiting on the desk), as the read said it (`ctx.marketplace`); the server keeps exactly that work open
 * (api/services.ts MARKETPLACE_LIVE_WORK_ACTIONS). Not known is nothing.
 */
export const marketplaceLiveWorkOnly = (ctx: ViewGateContext): boolean =>
    !marketplaceOnForViewer(ctx) && (ctx.marketplace?.liveContracts === true || ctx.marketplace?.waitingReports === true || ctx.marketplace?.myReports === true);
/** The Marketplace's view gate: marketplace:view, and the module on for the viewer or live work left while it is off. */
const marketplaceGate = (ctx: ViewGateContext): boolean =>
    ctx.hasPermission('marketplace:view') && (marketplaceOnForViewer(ctx) || marketplaceLiveWorkOnly(ctx));
/**
 * Logistics: the roof over Quartermaster, Warehouse and Blueprints. It opens for any member while one of the three
 * is on (each through `moduleOn`, so the Logistics parent is read too); a Client never (no member shell, and every
 * logistics read is Client-denied on the server). What the hub shows is the viewer's: the org version for a
 * manager, the member version for everyone else.
 */
const logisticsOn = (ctx: ViewGateContext) =>
    !ctx.isClient && (on(ctx, 'quartermaster') || on(ctx, 'warehouse') || on(ctx, 'blueprints'));
/**
 * The hub itself: Logistics on AND something on it for this viewer (components/views/logistics/logisticsModel.ts
 * logisticsReach asks the same): Quartermaster on (everyone's own kit), or Warehouse / Blueprints on with a permission
 * that reads or runs it. A viewer with nothing to read is not offered an empty page.
 */
const logisticsHubOn = (ctx: ViewGateContext) => logisticsOn(ctx) && (
    on(ctx, 'quartermaster')
    || (on(ctx, 'warehouse') && (ctx.hasPermission('warehouse:view') || ctx.hasPermission('warehouse:manage')))
    || (on(ctx, 'blueprints') && (ctx.hasPermission('blueprint:view') || ctx.hasPermission('blueprint:manage')))
);
/** The Logistics pages after the hub (view keys of their own, each on its own gate in LOGISTICS_PAGES below). */
export const LOGISTICS_PAGE_VIEWS = ['quartermaster', 'warehouse', 'logistics-short', 'logistics-places', 'logistics-movements', 'logistics-era', 'warehouse-withdrawals', 'warehouse-catalogue', 'warehouse-movements', 'quartermaster-requests', 'quartermaster-catalogue', 'quartermaster-record'] as const;
/** Blueprints' pages after Requests (?view=blueprints): view keys of their own, members only. */
export const BLUEPRINT_PAGE_VIEWS = ['blueprints-craftable', 'blueprints-registry'] as const;
/**
 * Blueprints left the member sidebar; Logistics is its one door and lights for every Blueprints page. A Client keeps a
 * Blueprints row (they have no Logistics). The ONE switch: false puts the member's Blueprints row back and Logistics
 * stops lighting for it.
 */
export const BLUEPRINTS_IN_LOGISTICS = true;
/**
 * Each Logistics store's own glyph, in ONE map: the module header's section row and its phone sheet
 * (lib/moduleNav.ts LOGISTICS_NAV, which re-exports this), ⌘K, and the store's own nav item. Defined here, the lower
 * module, so moduleNav imports it and nothing imports in a circle.
 */
export type LogisticsStore = 'quartermaster' | 'warehouse' | 'blueprints';
export const STORE_ICON: Readonly<Record<LogisticsStore, string>> = Object.freeze({
    quartermaster: 'fa-shield-halved',
    warehouse: 'fa-boxes-stacked',
    blueprints: 'fa-scroll',
});
/**
 * The stores whose section carries a count for this viewer, what waits on THEM there; Quartermaster for every member
 * while it is on (a quartermaster's request queue, anyone else's overdue kit), Warehouse for a warehouse manager
 * (withdrawals waiting), Blueprints for whoever crafts or runs it (their bench). The sidebar's Logistics count sums
 * these (hooks/useStoreCounts.ts logisticsTotal); never a Client's. Held to the Overview doors' versions
 * (components/views/logistics/logisticsModel.ts logisticsReach) in tests/logisticsDoors.test.tsx.
 */
export function logisticsCountingStores(ctx: ViewGateContext): LogisticsStore[] {
    if (!logisticsOn(ctx)) return [];
    const out: LogisticsStore[] = [];
    if (on(ctx, 'quartermaster')) out.push('quartermaster');
    if (on(ctx, 'warehouse') && ctx.hasPermission('warehouse:view') && ctx.hasPermission('warehouse:manage')) out.push('warehouse');
    if (on(ctx, 'blueprints') && ctx.hasPermission('blueprint:view') && (ctx.hasPermission('blueprint:craft') || ctx.hasPermission('blueprint:manage'))) out.push('blueprints');
    return out;
}
const blueprintsGate = (ctx: ViewGateContext) => ctx.hasPermission('blueprint:view') && onForViewer(ctx, 'blueprints');

/**
 * The admin console's gate, as the CLIENT answers it: the page registry's rule
 * (lib/adminConsole/pages.ts `canOpenPage` / `canEnterConsole`) over this context. A page opens for a
 * holder of ANY of its permissions (`hasPermission` is `permissionSatisfied` over the viewer's resolved
 * set, the server's own answer) while its module is on; an index page opens with any page of its area;
 * Home — the console itself — with any page at all. A Client never opens it.
 * tests/adminConsoleClientGate.test.ts holds this equal to the registry's own functions.
 */
export const consoleModuleOn = (ctx: ViewGateContext): ModuleOn =>
    (key: string) => (key === 'government' ? ctx.governmentsEnabled : moduleOn(ctx.features, key));

export function canOpenConsolePage(id: ConsolePageId, ctx: ViewGateContext): boolean {
    if (ctx.isClient) return false;
    const p = consolePage(id);
    if (p.id === 'home') return CONSOLE_PAGES.some((x) => x.id !== 'home' && !x.index && canOpenConsolePage(x.id, ctx));
    // An index opens only when it lists a page for the viewer (`indexAnyOf`, the registry's `listedOnIndex`).
    if (p.index) {
        return p.area !== null && areaPages(p.area).some((x) => canOpenConsolePage(x.id, ctx)
            && (x.indexAnyOf === undefined || x.indexAnyOf.some((perm) => ctx.hasPermission(perm))));
    }
    if (!p.anyOf.some((perm) => ctx.hasPermission(perm))) return false;
    if (p.module === undefined || consoleModuleOn(ctx)(p.module)) return true;
    // A permission the registry lets open the page while its module is off (`moduleWaivedFor`).
    return (p.moduleWaivedFor ?? []).some((perm) => ctx.hasPermission(perm));
}

/**
 * The ONE rule for a Government address: the view's own gate (gov:view, Government on, never a Client), or, for an address
 * naming a court case or a judgment, any member who is not a Client while Government is on. Anyone a case names reads it
 * without gov:view; the record's own read decides (ONE 404 for everyone else), so this opens the frame, never the data.
 * The boot, Back and Forward (AddressableRecords) and a notice's link (useOpenNotificationLink) all ask this, and the
 * shell (GovernmentView) mounts only that record for such a viewer.
 */
export function canOpenGovernmentAddress(record: { readonly kind: string } | null | undefined, ctx: ViewGateContext): boolean {
    if (ctx.isClient || !ctx.governmentsEnabled) return false;
    if (itemForView('government')?.gate(ctx) === true) return true;
    return !!record && (record.kind === 'case' || record.kind === 'judgment');
}

/**
 * The ONE rule for a People Ops case address: People Ops' own gate (hr:view, People Ops on, never a Client), or, for an address
 * naming a case, any member who is not a Client while People Ops is on. Whom a case waits on (the sponsor it names, a
 * transfer's unit lead) opens it without hr:view; the case's own read decides (`people_case`, the ONE 404 for everyone else),
 * so this opens the frame, never the data. The boot, Back and Forward (AddressableRecords), a notice's link
 * (useOpenNotificationLink) and the shell's redirect (DashboardApp) all ask this, and PeopleOpsView mounts only that case for
 * such a viewer.
 */
export function canOpenPeopleOpsAddress(caseId: string | null | undefined, ctx: ViewGateContext): boolean {
    if (ctx.isClient || !moduleOn(ctx.features, 'hr')) return false;
    if (itemForView('people-ops')?.gate(ctx) === true) return true;
    return typeof caseId === 'string' && caseId !== '';
}

/**
 * The page a console address opens on for this viewer; the page it names, else (an old address, read as its new
 * place) the first of its fallbacks the viewer may open; null when they may open none of them.
 */
export function consoleAddressPage(page: ConsolePageId, fallbacks: readonly ConsolePageId[] | undefined, ctx: ViewGateContext): ConsolePageId | null {
    return [page, ...(fallbacks ?? [])].find((p) => canOpenConsolePage(p, ctx)) ?? null;
}

const item = (def: NavItem): NavItem => Object.freeze({
    ...def,
    alsoActive: def.alsoActive ? Object.freeze([...def.alsoActive]) : undefined,
    keywords: def.keywords ? Object.freeze([...def.keywords]) : undefined,
});

/**
 * Does a typed ⌘K filter find this destination? `q` is already trimmed and lower-cased. Today's
 * label or one of its keywords (an old name) containing it.
 */
export function navItemMatches(item: NavItem, q: string): boolean {
    return [item.label, ...(item.keywords ?? [])].some((w) => w.toLowerCase().includes(q));
}

/** Broadcasts' two halves: the emergency message (send and read its log) and the org's notices (post and take down). */
export const BROADCASTS_EAM_PERMISSION = 'admin:broadcast:eam';
export const BROADCASTS_NOTICES_PERMISSION = 'admin:config:notices';

/** The five pinned destinations, the work on top. An org with neither switch sees Dashboard and Service requests. */
export const PINNED: readonly NavItem[] = Object.freeze([
    item({ view: 'dashboard', label: 'Dashboard', icon: 'fa-house', gate: ALWAYS }),
    item({ view: 'requests', label: 'Service requests', barLabel: 'Requests', keywords: ['Service Requests'], icon: 'fa-list-ul', alsoActive: ['request-detail'], gate: ALWAYS }),
    item({ view: 'dispatch', label: 'Dispatch', keywords: ['Dispatch Console'], icon: 'fa-headset', gate: ctx => ctx.hasPermission('request:dispatch') }),
    // Operations is a module switch too (requests + dispatch above are NOT — a Client's flow). `operation-new` is the create page
    // (its own `operations:create` is checked where it renders). v16 Events EB: an event's page and the New event form ride the same
    // gate (its `operations:create` is checked where it renders).
    item({ view: 'operations', label: 'Operations', keywords: ['Operations Center', 'Operations Centre'], icon: 'fa-crosshairs', alsoActive: ['operation-detail', 'operation-new', 'operation-templates', 'operation-settle', 'event-detail', 'event-new'], gate: ctx => ctx.hasPermission('operations:view') && moduleOn(ctx.features, 'operations') }),
    // One entry, Intelligence, its sections the module header's (lib/moduleNav.ts INTEL_NAV); pinned beside Operations by the
    // owner's option A, its gate and switch unchanged. Govern's Caution Notes row is gone: a caution note is an advisory,
    // reached as the Index's advisory filter, and the v15 key `warrants` is read as that address (lib/addressable.ts,
    // NavigationContext), so it answers to this gate. ⌘K finds the hub by its old name; "Caution notes" is INTEL_NAV's
    // Advisories row, which opens the advisory filter itself.
    item({
        view: 'intel', label: 'Intelligence', barLabel: 'Intel', icon: 'fa-eye',
        keywords: ['Intelligence Hub', 'Bulletins', 'Dossiers'],
        alsoActive: ['warrants'],
        gate: ctx => (ctx.hasPermission('intel:view') || ctx.hasPermission('intel:create')) && moduleOn(ctx.features, 'intel'),
    }),
]);

/** The three groups in their FIXED order (option A). Membership is today's views; each row's gate moved with it verbatim. */
export const NAV_GROUPS: readonly NavGroup[] = Object.freeze([
    Object.freeze({
        key: 'people' as const,
        label: 'People',
        icon: 'fa-people-group',
        items: Object.freeze([
            // The directory is Personnel; a member's record (`member-record`) is its detail view.
            // Either roster permission opens it: `user:view:roster` reads the directory,
            // `user:toggle_duty` is the member baseline that holds a shift on it. The member's OWN
            // record is `me` (below), which is not a place and has no gate here.
            item({
                view: 'roster', label: 'Personnel', keywords: ['Duty Roster'], icon: 'fa-users', alsoActive: ['member-record'],
                gate: ctx => ctx.hasPermission('user:view:roster') || ctx.hasPermission('user:toggle_duty'),
            }),
            item({ view: 'org-chart', label: 'Org chart', keywords: ['Org Chart', 'Organisation', 'Units'], icon: 'fa-sitemap', alsoActive: ['unit-detail'], gate: ctx => ctx.hasPermission('user:view:roster') }),
            // ONE row, People Ops, its five sections the module header's tabs (lib/moduleNav.ts PEOPLE_OPS_NAV). `hr` is the
            // v15 key (a bell row, a stored link): it answers to this gate and opens People Ops' landing (NavigationContext),
            // as do the five v15 case-file views it lights. The module switch keeps its key, `hr`. Option A: its own Modules
            // glyph (lib/modules.ts), so the people-group glyph is the group's alone.
            item({
                view: 'people-ops', label: 'People Ops', keywords: ['HR hub', 'HR', 'Job gazette'], icon: 'fa-user-plus',
                alsoActive: ['hr', 'applicant-detail', 'security-vetting', 'case-file-detail', 'internal-transfer-detail', 'internal-job-detail'],
                gate: ctx => ctx.hasPermission('hr:view') && moduleOn(ctx.features, 'hr'),
            }),
            // Clients are excluded outright; ONE row, its seven pages the module header's sections and page tabs
            // (lib/moduleNav.ts ACADEMY_NAV) and ⌘K rows of their own.
            item({ view: 'academy', label: 'Academy', keywords: ['Training', 'Courses', 'Certificates'], icon: 'fa-graduation-cap', gate: ctx => on(ctx, 'academy') && !ctx.isClient && ctx.hasPermission('academy:view') }),
            // One row; its pages are the module header's sections (lib/moduleNav.ts ALLIANCES_NAV). Never a Client's.
            item({ view: 'alliances', label: 'Alliances', icon: 'fa-handshake', keywords: ['Partners', 'Joint operations'], gate: ctx => ctx.hasPermission('alliance:view') && moduleOn(ctx.features, 'alliances') }),
        ]),
    }),
    Object.freeze({
        key: 'assets' as const,
        label: 'Assets',
        // Option A: not Warehouse's boxes.
        icon: 'fa-cubes',
        items: Object.freeze([
            // One destination for every Fleet permission (My hangar on fleet:manage_own, the register on fleet:view, the
            // staff pages on fleet:manage); never a Client's, whatever their grants.
            item({ view: 'fleet', label: 'Fleet', keywords: ['Fleet Manager', 'Hangar', 'Ships', 'Hulls'], icon: 'fa-rocket', gate: ctx => !ctx.isClient && (ctx.hasPermission('fleet:manage_own') || ctx.hasPermission('fleet:view') || ctx.hasPermission('fleet:manage')) && moduleOn(ctx.features, 'fleet') }),
            // ASSETS is Fleet · Logistics · Blueprints · Finances · Marketplace. Quartermaster and Warehouse moved under the
            // Logistics roof: each keeps its own address and its own gate (LOGISTICS_PAGES), lights Logistics here, and is
            // one click from the hub's section bar; ⌘K still finds them by name.
            item({
                view: 'logistics', label: 'Logistics', icon: 'fa-truck-ramp-box',
                alsoActive: BLUEPRINTS_IN_LOGISTICS ? [...LOGISTICS_PAGE_VIEWS, 'blueprints', ...BLUEPRINT_PAGE_VIEWS] : LOGISTICS_PAGE_VIEWS,
                keywords: ['Quartermaster', 'Warehouse', 'Blueprints', 'Armoury', 'Kit', 'Stock', 'Crafting', 'Places', 'Movements', 'Era'],
                gate: logisticsHubOn,
            }),
            // Blueprints' door is Logistics (BLUEPRINTS_IN_LOGISTICS); its gate stays its own, in LOGISTICS_PAGES.
            ...(BLUEPRINTS_IN_LOGISTICS ? [] : [item({ view: 'blueprints', label: 'Blueprints', icon: STORE_ICON.blueprints, alsoActive: BLUEPRINT_PAGE_VIEWS, gate: blueprintsGate })]),
            // Every non-Client member has My money here, so Finances opens without finance:view (its own pages gate).
            item({ view: 'finances', label: 'Finances', icon: 'fa-vault', gate: ctx => on(ctx, 'finances') && (ctx.hasPermission('finance:view') || !ctx.isClient) }),
            // ONE row, its pages the module header's sections and page tabs (lib/moduleNav.ts MARKETPLACE_NAV) and ⌘K rows of
            // their own, each on its gate.
            item({ view: 'marketplace', label: 'Marketplace', icon: 'fa-store', alsoActive: ['marketplace-listing'], keywords: ['Trade', 'Listings', 'Contracts'], gate: marketplaceGate }),
        ]),
    }),
    Object.freeze({
        // Option A: how the org is run, its written word, its law, its voice and its nets. Broadcasts and Comms are staff
        // rows, so a member's ORG is Wiki and Government.
        key: 'org' as const,
        label: 'Org',
        icon: 'fa-building-flag',
        items: Object.freeze([
            item({ view: 'wiki', label: 'Wiki', keywords: ['Org Wiki'], icon: 'fa-book', gate: ctx => ctx.hasPermission('wiki:view') && moduleOn(ctx.features, 'wiki') }),
            // External links is every member's, so its row sits under the Wiki; never a Client's, and gone when the module
            // is off. Its read names no permission (the server's `external_tools`).
            item({ view: 'external-tools', label: 'External links', keywords: ['External Tools', 'Tools', 'Links'], icon: 'fa-toolbox', gate: ctx => !ctx.isClient && onUnlessOff(ctx, 'externalTools') }),
            item({ view: 'government', label: 'Government', icon: 'fa-landmark', gate: ctx => ctx.hasPermission('gov:view') && ctx.governmentsEnabled }),
            // Broadcasts is the org's one voice: the emergency message and its log for a sender (`admin:broadcast:eam`),
            // the notices up now and the ones that came down for a notices holder (`admin:config:notices`); either opens
            // it and each sees only their half. A Client never, whatever they hold. No module switch gates the EAM (a new
            // org without the switch would have no emergency message). ⌘K finds it by the EAM's own words and the notices'
            // too.
            item({ view: 'broadcasts', label: 'Broadcasts', keywords: ['EAM', 'Emergency message', 'Broadcasts', 'Notices', 'Announcements'], icon: 'fa-bullhorn', gate: ctx => !ctx.isClient && (ctx.hasPermission(BROADCASTS_EAM_PERMISSION) || ctx.hasPermission(BROADCASTS_NOTICES_PERMISSION)) }),
            // The page is the nets' setup (the live picture is the Dispatch board), on comms:manage; radio:manage its alias through
            // the ladder hasPermission reads, so nobody lost it. A comms manager without request:dispatch has the comms board here
            // too (RadioControlView), so nobody lost that.
            item({ view: 'radio-control', label: 'Comms', keywords: ['Radio Control'], icon: 'fa-tower-broadcast', gate: ctx => ctx.hasPermission('comms:manage') }),
        ]),
    }),
]);

/**
 * The foot row: above the build row, icon and label (an icon alone on the collapsed rail). Each has a second door that
 * stays: Help the header's ? button, the Admin console the avatar menu's row. No group, never a Client's (a Client's Help
 * is the header's ?, CLIENT_EXTRA_VIEWS).
 */
export const FOOT: readonly NavItem[] = Object.freeze([
    item({ view: 'help', label: 'Help', keywords: ['Help & Docs', 'Help & feedback', 'Docs'], icon: 'fa-circle-question', gate: ALWAYS }),
    // Any console page's permission opens the console — admin:access is one of them.
    item({ view: 'admin', label: 'Admin console', keywords: ['Admin Console'], icon: 'fa-screwdriver-wrench', gate: ctx => canOpenConsolePage('home', ctx) }),
]);

/**
 * Places with no sidebar row: each keeps its own gate and its deep link, and Jump to finds it by its word once the member
 * types.
 */
export const OFF_SIDEBAR_PLACES: readonly NavItem[] = Object.freeze([
    // What's working, under Help (its link) and behind the platform band on an incident or a degraded part. Every member's, so
    // ALWAYS; never a Client's: not in CLIENT_EXTRA_VIEWS (canOpenView), no Jump to for a Client, and the server refuses the
    // read by the Client ROLE ID.
    item({ view: 'status', label: "What's working", keywords: ['Status', 'Outage', 'Incident', 'Is it down'], icon: 'fa-signal', gate: ALWAYS }),
    // Every member's dated rows across the modules, reached from the avatar menu's My week and Jump to, never a sidebar row. Every
    // member's, so ALWAYS; never a Client's: not in CLIENT_EXTRA_VIEWS (canOpenView), no Jump to for a Client, and the server
    // refuses `week:` by the Client ROLE ID.
    item({ view: 'week', label: 'The week', keywords: ['Calendar', 'Schedule', 'My week', 'Agenda'], icon: 'fa-calendar-week', gate: ALWAYS }),
]);

/** The off-sidebar places this viewer may open. A Client has no Jump to and none of these. */
export const visibleOffSidebarPlaces = (ctx: ViewGateContext): NavItem[] =>
    (ctx.isClient ? [] : OFF_SIDEBAR_PLACES.filter(navItem => navItem.gate(ctx)));

/** Every MEMBER item, pinned first, then the groups in order, then the foot row. */
export const ALL_NAV_ITEMS: readonly NavItem[] = Object.freeze([...PINNED, ...NAV_GROUPS.flatMap(g => g.items), ...FOOT]);

/**
 * The client app: a DIFFERENT product, not a smaller one. Four flat destinations — Home · My
 * requests · Marketplace · My account — no module groups, no ⌘K, no duty toggle, no org
 * internals. A Client never sees the member shell and the member shell never pretends to
 * serve them. Marketplace keeps its own gate (the org's module switch and the client_visible
 * toggle); the other three are every client's.
 *
 * Same view keys as the member manifest where the screen is the same address (`dashboard`,
 * `requests`, `request-detail`, `marketplace`): DashboardApp renders the CLIENT view for a
 * Client on those keys. `account` is the client's own (My account); `profile` stays reachable
 * from it as the settings page.
 */
export const CLIENT_NAV: readonly NavItem[] = Object.freeze([
    item({ view: 'dashboard', label: 'Home', icon: 'fa-house', gate: ALWAYS }),
    item({ view: 'requests', label: 'My requests', barLabel: 'Requests', icon: 'fa-list-ul', alsoActive: ['request-detail'], gate: ALWAYS }),
    item({ view: 'marketplace', label: 'Marketplace', barLabel: 'Market', icon: 'fa-store', alsoActive: ['marketplace-listing'], gate: marketplaceGate }),
    // A Client's Blueprints row (they have no Logistics), on Blueprints' own gate and its client_visible switch.
    item({ view: 'blueprints', label: 'Blueprints', icon: STORE_ICON.blueprints, gate: blueprintsGate }),
    item({ view: 'account', label: 'My account', barLabel: 'Account', icon: 'fa-user', gate: ALWAYS }),
]);

/**
 * Views a Client may open that are not destinations: the settings page behind My account, the two legal/changelog pages, Help &
 * feedback, and Blueprints — a Client holds `blueprint:view` / `blueprint:request` (lib/clientRolePermissions.ts) and the
 * module has a client_visible switch, so the existing deep link keeps working under its OWN gate until the Logistics session
 * decides where a client reaches it from (recorded, not a destination). What's coming, beside the changelog (a Client voices on
 * issues and asks, never in elections).
 */
// The Needs-you page, the bell's own feed (notifications are user:manage:self; a Client's rows are request moves and rating asks), so
// a Client may open it as the bell.
export const CLIENT_EXTRA_VIEWS: readonly string[] = Object.freeze(['profile', 'help', 'tos', 'changelog', 'whats-coming', 'needs-you']);

/** The client item that owns `view`, or null. */
export function clientItemForView(view: string): NavItem | null {
    return CLIENT_NAV.find(navItem => itemMatchesView(navItem, view)) ?? null;
}

/** True when `view` is the item's own key or one of the detail views that keep it active. */
export const itemMatchesView = (navItem: NavItem, view: string): boolean =>
    navItem.view === view || (navItem.alsoActive?.includes(view) ?? false);

/** The nav item that owns `view` (its own key or an `alsoActive` detail view), or null. */
export function itemForView(view: string): NavItem | null {
    // A Logistics page answers with its OWN item (its gate and its name), before the Logistics item that lights for it.
    return LOGISTICS_PAGES.find(page => page.view === view)
        ?? OFF_SIDEBAR_PLACES.find(navItem => navItem.view === view)
        ?? ALL_NAV_ITEMS.find(navItem => itemMatchesView(navItem, view))
        ?? null;
}

/** The group holding `view`, or null for a pinned or foot view and for a view no item names. */
export function groupForView(view: string): NavGroupKey | null {
    return NAV_GROUPS.find(g => g.items.some(navItem => itemMatchesView(navItem, view)))?.key ?? null;
}

export interface VisibleNavGroup { key: NavGroupKey; label: string; icon: string; items: NavItem[] }

export interface VisibleNav {
    pinned: NavItem[];
    groups: VisibleNavGroup[];
    /** The foot row: Help, and the Admin console for a viewer who opens it. Empty for a Client. */
    foot: NavItem[];
}

/**
 * What THIS viewer's navigation contains: each item gated individually, and a group with no
 * visible item DROPPED.
 */
export function visibleNav(ctx: ViewGateContext): VisibleNav {
    // The client app is four flat destinations and nothing else — no groups at all.
    if (ctx.isClient) return { pinned: CLIENT_NAV.filter(navItem => navItem.gate(ctx)), groups: [], foot: [] };
    const pinned = PINNED.filter(navItem => navItem.gate(ctx));
    const groups = NAV_GROUPS
        .map(g => ({ key: g.key, label: g.label, icon: g.icon, items: g.items.filter(navItem => navItem.gate(ctx)) }))
        .filter(g => g.items.length > 0);
    const foot = FOOT.filter(navItem => navItem.gate(ctx));
    return { pinned, groups, foot };
}

/** Every row of a viewer's navigation in the order the sidebar draws it: the pinned, the groups, the foot. */
export const visibleNavItems = (nav: VisibleNav): NavItem[] => [...nav.pinned, ...nav.groups.flatMap(g => g.items), ...nav.foot];

/** How many tabs the phone's bottom bar holds before More (option A's phone board: four tabs, and More). */
export const PHONE_BAR_TABS = 4;

/**
 * The phone's bottom bar: the first four of the viewer's pinned rows, in the sidebar's order, each on its own gate as the
 * sidebar draws it (a Client's from `CLIENT_NAV`). Every other row is the drawer's, which the bar's More opens.
 */
export const phoneBarItems = (nav: VisibleNav): NavItem[] => nav.pinned.slice(0, PHONE_BAR_TABS);

/**
 * How the sidebar (and the collapsed rail) draws the groups: a group with two rows or more is a group; a group with ONE row
 * for this viewer is not a group, so its row is drawn flat, with no header, and runs of such rows share one flat section.
 * Order is the groups' fixed order; nothing is dropped or added.
 */
export type SidebarSection =
    | { kind: 'group'; group: VisibleNavGroup }
    | { kind: 'flat'; items: NavItem[]; keys: NavGroupKey[] };

export function sidebarSections(groups: readonly VisibleNavGroup[]): SidebarSection[] {
    const out: SidebarSection[] = [];
    for (const group of groups) {
        if (group.items.length > 1) { out.push({ kind: 'group', group }); continue; }
        const last = out[out.length - 1];
        if (last?.kind === 'flat') { last.items.push(...group.items); last.keys.push(group.key); }
        else out.push({ kind: 'flat', items: [...group.items], keys: [group.key] });
    }
    return out;
}

/**
 * Member views that are not places but still have a name for the header. `me` is the member's
 * own surface, reached from the avatar menu and never from the sidebar.
 */
export const NON_PLACE_LABELS: Readonly<Record<string, string>> = Object.freeze({
    me: 'My record',
    // The comms log, reached from the comms board (staff) and the dock (a member, their own lines); every member may open it
    // (the server decides which lines), a Client never (not in CLIENT_EXTRA_VIEWS).
    'comms-log': 'Comms log',
    // The bell's feed on a page of its own, reached from the bell's See all and Home's count.
    'needs-you': 'Action required',
});

/**
 * A view's place name (a report's screen, Jump to): the owning item's label; a detail view resolves to its parent's; a
 * non-place view its NON_PLACE_LABELS word. A Client reads the client manifest's words ("Home", "My requests"). Null when
 * nothing names the view. The top bar names no view.
 */
export function labelForView(view: string, isClient = false): string | null {
    if (isClient) return clientItemForView(view)?.label ?? null;
    const own = Object.prototype.hasOwnProperty.call(NON_PLACE_LABELS, view) ? NON_PLACE_LABELS[view] : undefined;
    return itemForView(view)?.label ?? own ?? null;
}

/**
 * The Logistics pages: view keys of their own (`?view=logistics-places`), never sidebar rows. Each is opened through
 * its OWN gate (`itemForView` answers with these first) and lights Logistics in the sidebar (its alsoActive).
 * Quartermaster and Warehouse keep their old gates exactly, so nobody who could open them before loses them.
 *   - Below level: kit on qm:view, commodities on warehouse:view (019 logistics_short's two gates);
 *   - Movements: kit on qm:manage, commodities on warehouse:view, crafts on blueprint:manage.
 *   - Places: org:places:view, even while Logistics is off.
 *   - New era: admin:data:era.
 */
export const LOGISTICS_PAGES: readonly NavItem[] = Object.freeze([
    // The armoury; never a Client's (every qm: action and read is Client-denied on the server).
    item({ view: 'quartermaster', label: 'Quartermaster', icon: STORE_ICON.quartermaster, gate: ctx => !ctx.isClient && ctx.hasPermission('qm:view') && on(ctx, 'quartermaster') }),
    item({ view: 'warehouse', label: 'Warehouse', icon: STORE_ICON.warehouse, gate: ctx => ctx.hasPermission('warehouse:view') && on(ctx, 'warehouse') }),
    item({
        view: 'logistics-short', label: 'Below level', icon: 'fa-arrow-trend-down',
        gate: ctx => logisticsOn(ctx) && ((ctx.hasPermission('qm:view') && on(ctx, 'quartermaster')) || (ctx.hasPermission('warehouse:view') && on(ctx, 'warehouse'))),
    }),
    item({ view: 'logistics-places', label: 'Places', icon: 'fa-map-location-dot', gate: ctx => !ctx.isClient && ctx.hasPermission('org:places:view') }),
    item({
        view: 'logistics-movements', label: 'Movements', icon: 'fa-right-left',
        gate: ctx => logisticsOn(ctx) && (
            (ctx.hasPermission('qm:manage') && on(ctx, 'quartermaster'))
            || (ctx.hasPermission('warehouse:view') && on(ctx, 'warehouse'))
            || (ctx.hasPermission('blueprint:manage') && on(ctx, 'blueprints'))
        ),
    }),
    item({ view: 'logistics-era', label: 'New era', icon: 'fa-rotate', gate: ctx => logisticsOn(ctx) && ctx.hasPermission('admin:data:era') }),
    // Warehouse's pages after Stock, each on Warehouse's own gate; Blueprints' pages after Requests, on Blueprints'
    // gate and never a Client's (a Client keeps Craftable and their own requests on `blueprints`).
    item({ view: 'warehouse-withdrawals', label: 'Withdrawals', icon: 'fa-clipboard-list', gate: ctx => ctx.hasPermission('warehouse:view') && on(ctx, 'warehouse') }),
    item({ view: 'warehouse-catalogue', label: 'Catalogue', icon: 'fa-book', gate: ctx => ctx.hasPermission('warehouse:view') && on(ctx, 'warehouse') }),
    item({ view: 'warehouse-movements', label: 'Ledger', icon: 'fa-right-left', gate: ctx => ctx.hasPermission('warehouse:view') && on(ctx, 'warehouse') }),
    // Blueprints' Requests page (?view=blueprints) is a Logistics page too, on its own gate (a Client's is CLIENT_NAV's).
    item({ view: 'blueprints', label: 'Blueprints', icon: STORE_ICON.blueprints, gate: blueprintsGate }),
    item({ view: 'blueprints-craftable', label: 'Craftable', icon: 'fa-hammer', gate: ctx => !ctx.isClient && ctx.hasPermission('blueprint:view') && on(ctx, 'blueprints') }),
    item({ view: 'blueprints-registry', label: 'Registry', icon: 'fa-scroll', gate: ctx => !ctx.isClient && ctx.hasPermission('blueprint:view') && on(ctx, 'blueprints') }),
    // Quartermaster's pages after the armoury. The queue is the quartermasters' (qm_queue, qm:manage); the catalogue
    // reads on qm:view; a Q-Record is any member's own (qm_record: self, or qm:manage for anyone's), so it opens for
    // every member while Quartermaster is on. Never a Client's.
    item({ view: 'quartermaster-requests', label: 'Requests', icon: 'fa-clipboard-list', gate: ctx => !ctx.isClient && ctx.hasPermission('qm:manage') && on(ctx, 'quartermaster') }),
    item({ view: 'quartermaster-catalogue', label: 'Catalogue', icon: 'fa-book', gate: ctx => !ctx.isClient && ctx.hasPermission('qm:view') && on(ctx, 'quartermaster') }),
    item({ view: 'quartermaster-record', label: 'Q-Record', icon: 'fa-id-card-clip', gate: ctx => !ctx.isClient && on(ctx, 'quartermaster') }),
]);
