/**
 * The admin console's pages — the ONE registry.
 *
 * Every console destination is a row here: its id, the area it sits in, the words it is called by, and the
 * permission gate that opens it. The rail, the console home's area cards, ⌘K, the page footnote ("You can change
 * this because you hold …"), the notices that name a page ("Admin Console › Structure › Positions") and the tests
 * all read this table, so a page cannot be openable in one of them and absent from another.
 *
 * SIX AREAS: People, Structure, Modules, Connections, Branding, Platform, plus the Home and Analytics rail
 * destinations, which sit outside the areas. Modules is an area in its own right, not a sub-page of Platform. The
 * Broadcast area left for OPERATE › Broadcasts, the org's one voice: its notices are written there, and its links
 * page is Connections › External links.
 *
 * The rail lists the areas; an area's pages are its section tabs (ConsolePage draws them on the kit ModuleHeader).
 *
 * THE GATE. A page opens when the viewer holds ANY of its `anyOf` permissions (through the implication ladder,
 * lib/permissionImplications.ts — the same answer the dispatcher gives) and, for the two pages that belong to a
 * switchable module, that module is on. An index page (Structure, Connections) opens when any page of its area
 * opens; Home opens when any page opens (`canEnterConsole`). There is no greyed page: a page the viewer cannot open
 * is absent everywhere, and the gates here are the SAME strings the server's actions sit on (api/services.ts
 * fullPermissionMap — tests/adminConsolePages.test.ts holds them in step).
 *
 * Never a role name: every gate is a permission string, and a page with several (`anyOf`) opens for a holder
 * of any one of them.
 *
 * Dependency-free beyond the implication table: imported by both programs (the Node16 server and the Vite client).
 */
import { permissionSatisfied } from '../permissionImplications.js';

/**
 * The nav item's label for the console view (lib/navManifest.ts `labelForView('admin')`), the first word of every
 * place in notice copy. Restated here, not imported, so this module stays dependency-free; the test pins the two equal.
 */
export const CONSOLE_NAV_LABEL = 'Admin console';

/** The six areas, in rail order. */
export const CONSOLE_AREA_IDS = ['people', 'structure', 'modules', 'connections', 'public', 'platform'] as const;
export type ConsoleAreaId = typeof CONSOLE_AREA_IDS[number];

export interface ConsoleArea {
    readonly id: ConsoleAreaId;
    /** The rail's word. */
    readonly label: string;
}

export const CONSOLE_AREAS: readonly ConsoleArea[] = Object.freeze([
    Object.freeze({ id: 'people', label: 'People' }),
    Object.freeze({ id: 'structure', label: 'Structure' }),
    Object.freeze({ id: 'modules', label: 'Modules' }),
    Object.freeze({ id: 'connections', label: 'Connections' }),
    // The rail's word is Branding; the id stays 'public', so every address keeps working.
    Object.freeze({ id: 'public', label: 'Branding' }),
    Object.freeze({ id: 'platform', label: 'Server' }),
] as const);

/** Every page id, in rail order. `home` and `analytics` are rail destinations outside the seven areas. */
export const CONSOLE_PAGE_IDS = [
    'home',
    'people.members', 'people.clients', 'people.bans', 'people.sets', 'people-asks',
    'people.recruiting', 'people.onboarding', 'people.protocols',
    'structure', 'structure.units', 'structure.ranks', 'structure.positions', 'structure.classification',
    'structure.credentials', 'structure.government',
    'structure.office_grants',
    'modules',
    'connections', 'connections.discord', 'connections.radio', 'connections.ai', 'connections.intel', 'connections.links',
    'connections.status',
    'public.name', 'public.page', 'public.legal', 'public.sounds', 'public.preview',
    'platform.capacity', 'platform.servicetypes', 'platform.data', 'platform.support', 'platform.audit',
    'analytics',
] as const;
export type ConsolePageId = typeof CONSOLE_PAGE_IDS[number];

export interface ConsolePage {
    readonly id: ConsolePageId;
    /** The area the page sits in; null for the two rail destinations outside the areas (Home, Analytics). */
    readonly area: ConsoleAreaId | null;
    /** The page's title as rendered (the breadcrumb's last word). */
    readonly label: string;
    /**
     * Any ONE of these opens the page. Empty only for Home and the two index pages, whose gate is derived: an
     * index page opens when any page of its area opens, Home when any page opens.
     */
    readonly anyOf: readonly string[];
    /** A MODULES key (lib/modules.ts) that must be on for the page to open. */
    readonly module?: string;
    /**
     * The page's permissions that open it even while its module is off. Each must be one of `anyOf`; a holder of only the
     * others still needs the module.
     */
    readonly moduleWaivedFor?: readonly string[];
    /** An index page (Structure, Connections): it lists its area's pages and opens with any page it lists. */
    readonly index?: true;
    /**
     * The permissions that list this page on its area's index (the area's Overview), where they are not its own
     * `anyOf`: Connections' Overview is the services' health, so Discord is listed only for the bot's holders (never for
     * the client invite's alone) and External links, which has no health, never. An index opens only when it lists
     * a page for the viewer, so it is never drawn empty.
     */
    readonly indexAnyOf?: readonly string[];
}

const page = (p: ConsolePage): ConsolePage => Object.freeze({
    ...p,
    anyOf: Object.freeze([...p.anyOf]),
    ...(p.indexAnyOf ? { indexAnyOf: Object.freeze([...p.indexAnyOf]) } : {}),
    ...(p.moduleWaivedFor ? { moduleWaivedFor: Object.freeze([...p.moduleWaivedFor]) } : {}),
});

/**
 * The pages. Gates carried from AdminPanelView's tabs (the permission each tab sat on), with three deliberate
 * changes: Credentials opens for any of the three award catalogues' permissions (each kind has its own — the tab
 * opened for certifications only); Data & maintenance opens for the purge permission, the database check's and the
 * wiki tools'; Member capacity for the roster's readers and the people who promote and demote.
 */
export const CONSOLE_PAGES: readonly ConsolePage[] = Object.freeze([
    page({ id: 'home', area: null, label: 'Home', anyOf: [] }),
    page({ id: 'people.members', area: 'people', label: 'Members', anyOf: ['admin:view:roster'] }),
    page({ id: 'people.clients', area: 'people', label: 'Clients', anyOf: ['admin:view:clients'] }),
    page({ id: 'people.bans', area: 'people', label: 'Bans & appeals', anyOf: ['admin:user:ban'] }),
    // The console calls them permission sets; they live in People with the roster.
    page({ id: 'people.sets', area: 'people', label: 'Permission sets', anyOf: ['admin:config:roles'] }),
    // Members' asks for access, on the permission that gives (lib/accessAsks.ts ASK_GIVER_PERMISSION). No dot in the id: the
    // owed row's link carries it as it is (lib/notificationSpine.ts refuses a dot in an address value).
    page({ id: 'people-asks', area: 'people', label: 'Access asks', anyOf: ['admin:config:roles'] }),
    // People Ops' setup, each on the writers' own permission (hr:admin) and only while People Ops is on (its read,
    // people_ops_setup, is behind the switch).
    page({ id: 'people.recruiting', area: 'people', label: 'Recruiting', anyOf: ['hr:admin'], module: 'hr' }),
    page({ id: 'people.onboarding', area: 'people', label: 'Onboarding and cases', anyOf: ['hr:admin'], module: 'hr' }),
    page({ id: 'people.protocols', area: 'people', label: 'Interview protocols', anyOf: ['hr:admin'], module: 'hr' }),
    page({ id: 'structure', area: 'structure', label: 'Structure', anyOf: [], index: true }),
    page({ id: 'structure.units', area: 'structure', label: 'Units', anyOf: ['admin:config:units'] }),
    page({ id: 'structure.ranks', area: 'structure', label: 'Ranks', anyOf: ['admin:config:ranks'] }),
    page({ id: 'structure.positions', area: 'structure', label: 'Positions', anyOf: ['hr:manage:positions'] }),
    page({ id: 'structure.classification', area: 'structure', label: 'Classification & vetting', anyOf: ['admin:config:clearance'] }),
    page({
        id: 'structure.credentials', area: 'structure', label: 'Credentials',
        anyOf: ['admin:config:certifications', 'admin:config:commendations', 'admin:config:specializations'],
    }),
    page({ id: 'structure.government', area: 'structure', label: 'Government', anyOf: ['gov:admin'], module: 'government' }),
    // What offices carry. Two blocks, each on its own permission: the owner's policy and each office's named permissions
    // (gov:admin, the office writer's own gate). The policy is the owner's kill switch, so it opens while Government is
    // off too; the offices need it on.
    page({ id: 'structure.office_grants', area: 'structure', label: 'Office permissions', anyOf: ['admin:config:roles', 'gov:admin'], module: 'government', moduleWaivedFor: ['admin:config:roles'] }),
    // gov:admin opens it too, and sees only Government's switch and its Justice mode (each write keeps its own gate:
    // admin:update_features on admin:config:features, gov:update_feature_config and gov:set_justice_mode on gov:admin).
    page({ id: 'modules', area: 'modules', label: 'Modules', anyOf: ['admin:config:features', 'gov:admin'] }),
    page({ id: 'connections', area: 'connections', label: 'Connections', anyOf: [], index: true }),
    page({ id: 'connections.discord', area: 'connections', label: 'Discord', anyOf: ['admin:config:discord'] }),
    page({ id: 'connections.radio', area: 'connections', label: 'Radio', anyOf: ['comms:manage'] }),
    page({ id: 'connections.ai', area: 'connections', label: 'AI', anyOf: ['admin:config:ai'] }),
    // Feeds and keys. Two halves read apart: partner feeds (intel:manage, Intelligence on) and this org's API keys with the outbound
    // ceiling (admin:config:api, which keeps the page while Intelligence is off, so a key can be revoked). Listed on the Connections
    // index (its Intel feeds health card) for intel:manage alone, whose figure it is.
    page({ id: 'connections.intel', area: 'connections', label: 'Feeds and keys', anyOf: ['intel:manage', 'admin:config:api'], indexAnyOf: ['intel:manage'], module: 'intel', moduleWaivedFor: ['admin:config:api'] }),
    // Was Broadcast › Resource links (the External links module's settings).
    page({ id: 'connections.links', area: 'connections', label: 'External links', anyOf: ['admin:config:tools'], indexAnyOf: [] }),
    // What's working (the capability rows a member sees on the `status` view) with a remedy per part for whoever runs the org, on the
    // console's own gate. Never on the Overview (the org's own services' health): the parts are MyRSI's.
    page({ id: 'connections.status', area: 'connections', label: "What's working", anyOf: ['admin:access'], indexAnyOf: [] }),
    // Identity is the one place the org's name, logo, banner, tagline, About, tags, recruiting and links are set
    // (admin:config:branding), with the colour on the same page for admin:config:theme (each part drawn only for its own holders). Then
    // one tab per audience: the public page, other orgs, clients (the terms and their invite), the sounds members hear and a shared
    // link.
    page({ id: 'public.name', area: 'public', label: 'Identity', anyOf: ['admin:config:branding', 'admin:config:theme'] }),
    page({ id: 'public.page', area: 'public', label: 'Public page', anyOf: ['admin:config:branding'] }),
    page({ id: 'public.legal', area: 'public', label: 'Clients', anyOf: ['admin:config:branding'] }),
    page({ id: 'public.sounds', area: 'public', label: 'Sounds', anyOf: ['admin:config:branding'] }),
    page({ id: 'public.preview', area: 'public', label: 'Link preview', anyOf: ['admin:config:metadata'] }),
    page({ id: 'platform.capacity', area: 'platform', label: 'Member capacity', anyOf: ['admin:view:roster', 'admin:user:update_role'] }),
    page({ id: 'platform.servicetypes', area: 'platform', label: 'Service types', anyOf: ['admin:config:servicetypes'] }),
    page({ id: 'platform.data', area: 'platform', label: 'Data & maintenance', anyOf: ['admin:data:purge', 'admin:config:roles', 'admin:access'] }),
    // What members reported, in three lanes, on the permission every triage write and the lanes' read sit on. A Client opens no console
    // page (the system Client ROLE ID, `isClientTier`); the server refuses the read and the writes to it too.
    page({ id: 'platform.support', area: 'platform', label: 'Member reports', anyOf: ['support:triage'] }),
    page({ id: 'platform.audit', area: 'platform', label: 'Audit log', anyOf: ['admin:audit:view'] }),
    // Four charts, a rail destination, never the front door.
    page({ id: 'analytics', area: null, label: 'Analytics', anyOf: ['admin:access'] }),
]);

const PAGE_BY_ID: ReadonlyMap<string, ConsolePage> = new Map(CONSOLE_PAGES.map((p) => [p.id, p]));

/**
 * Pages that are gone, and where their addresses go now. An old link, a bookmark or a history entry is never a 404:
 * the address parser (lib/addressable.ts) reads the old id as its new place and the console replaces the entry
 * (NavigationContext.replaceConsole), so Back never returns to an address that is not drawn.
 *
 *   pages   the new pages, best first: the first the viewer may open is drawn (a theme-only holder following a bare
 *           Identity & theme link lands on Colour, not on a refusal);
 *   items   the old page's item (its section) names its own candidates;
 *   view    the address leaves the console for another view (Notices: OPERATE › Broadcasts).
 */
export interface RetiredConsolePage {
    readonly pages?: readonly ConsolePageId[];
    readonly items?: Readonly<Record<string, readonly ConsolePageId[]>>;
    readonly view?: string;
}

export const RETIRED_CONSOLE_PAGES: Readonly<Record<string, RetiredConsolePage>> = Object.freeze({
    'public.identity': Object.freeze({
        pages: Object.freeze(['public.name', 'public.sounds', 'public.preview'] as const),
        items: Object.freeze({
            identity: Object.freeze(['public.name', 'public.sounds'] as const),
            theme: Object.freeze(['public.name'] as const),
            metadata: Object.freeze(['public.preview'] as const),
            client: Object.freeze(['public.legal'] as const),
        }),
    }),
    // Colour is a band on Identity now.
    'public.colour': Object.freeze({ pages: Object.freeze(['public.name'] as const) }),
    'broadcast.links': Object.freeze({ pages: Object.freeze(['connections.links'] as const) }),
    'broadcast.announcements': Object.freeze({ view: 'broadcasts' }),
    // A notification link's spelling of Bans & appeals (lib/db/sanctionNotices.ts BANS_PAGE_LINK). A notification link takes no
    // dot in an address value, so a page id cannot ride one as it is: this word reads as the page, and the address is written
    // back in the page's own spelling.
    'people-bans': Object.freeze({ pages: Object.freeze(['people.bans'] as const) }),
    // The portal access notice's spelling of the Audit log, as above.
    'platform-audit': Object.freeze({ pages: Object.freeze(['platform.audit'] as const) }),
});

/** A retired page id (own keys only: never `__proto__` or `constructor`). */
export const isRetiredConsolePageId = (v: unknown): v is string => typeof v === 'string' && Object.prototype.hasOwnProperty.call(RETIRED_CONSOLE_PAGES, v);
const AREA_BY_ID: ReadonlyMap<string, ConsoleArea> = new Map(CONSOLE_AREAS.map((a) => [a.id, a]));

export const isConsolePageId = (v: unknown): v is ConsolePageId => typeof v === 'string' && PAGE_BY_ID.has(v);
export const isConsoleAreaId = (v: unknown): v is ConsoleAreaId => typeof v === 'string' && AREA_BY_ID.has(v);

/** The registry row for a page id. Throws for an id that is not one: a caller holding a typed id never misses. */
export function consolePage(id: ConsolePageId): ConsolePage {
    const p = PAGE_BY_ID.get(id);
    if (!p) throw new Error(`consolePage: ${id} is not a console page`);
    return p;
}

/** "Is this module on?" — the caller's answer (the server reads isModuleOn / isGovernmentEnabled; the client orgMeta). */
export type ModuleOn = (moduleKey: string) => boolean;

type Held = readonly string[] | null | undefined;

/** Does the viewer hold any of the page's own permissions (module aside)? False for a derived gate. */
export function holdsPagePermission(held: Held, id: ConsolePageId): boolean {
    return consolePage(id).anyOf.some((perm) => permissionSatisfied(held, perm));
}

/** The pages of an area other than its index. */
export const areaPages = (area: ConsoleAreaId): ConsolePage[] => CONSOLE_PAGES.filter((p) => p.area === area && !p.index);

/** May the viewer open this page? See the file comment for the rule. */
export function canOpenPage(held: Held, id: ConsolePageId, moduleOn: ModuleOn): boolean {
    const p = consolePage(id);
    if (p.id === 'home') return canEnterConsole(held, moduleOn);
    if (p.index) return p.area !== null && areaPages(p.area).some((x) => canOpenPage(held, x.id, moduleOn) && listedOnIndex(held, x));
    if (!holdsPagePermission(held, id)) return false;
    if (p.module === undefined || moduleOn(p.module) === true) return true;
    return (p.moduleWaivedFor ?? []).some((perm) => permissionSatisfied(held, perm));
}

/** May the viewer enter the console at all? Any page that is not Home or an index opens. */
export function canEnterConsole(held: Held, moduleOn: ModuleOn): boolean {
    return CONSOLE_PAGES.some((p) => p.id !== 'home' && !p.index && canOpenPage(held, p.id, moduleOn));
}

/** Is this page listed on its area's index for the viewer (one of its `indexAnyOf` held, where it has them)? */
export function listedOnIndex(held: Held, p: ConsolePage): boolean {
    return p.indexAnyOf === undefined || p.indexAnyOf.some((perm) => permissionSatisfied(held, perm));
}

/** Every page the viewer can open, in rail order (Home first when any). */
export function consolePagesFor(held: Held, moduleOn: ModuleOn): ConsolePageId[] {
    return CONSOLE_PAGES.filter((p) => canOpenPage(held, p.id, moduleOn)).map((p) => p.id);
}

/** The areas the viewer can open, in rail order. An area with no openable page is absent. */
export function consoleAreasFor(held: Held, moduleOn: ModuleOn): ConsoleAreaId[] {
    return CONSOLE_AREA_IDS.filter((a) => areaPages(a).some((p) => canOpenPage(held, p.id, moduleOn)));
}

/**
 * The permission a page's footnote names for THIS viewer: the first of the page's own permissions the viewer holds.
 * Null for a derived page (Home, an index) or one the viewer holds none of.
 */
export function footnotePermission(held: Held, id: ConsolePageId): string | null {
    return consolePage(id).anyOf.find((perm) => permissionSatisfied(held, perm)) ?? null;
}

/**
 * Where a page is, in the words the console renders: the nav label › the area › the page, a repeated word said once
 * ("Admin Console › Modules", never "… › Modules › Modules"). Notice copy names a page ONLY through this, so a frozen
 * notice names a page that exists.
 */
export function placeOf(id: ConsolePageId): string {
    const p = consolePage(id);
    if (p.id === 'home') return CONSOLE_NAV_LABEL;
    const parts = [CONSOLE_NAV_LABEL];
    const area = p.area ? AREA_BY_ID.get(p.area) : undefined;
    if (area) parts.push(area.label);
    if (!area || area.label !== p.label) parts.push(p.label);
    return parts.join(' › ');
}
