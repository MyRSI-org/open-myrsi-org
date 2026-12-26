/**
 * Addressable records — the tenant dashboard's URL scheme.
 *
 * Every screen has a URL and "if it holds a record it is addressable". Nine v16 modules
 * assume deep links (a notification row, a Discord post, a wiki citation) and the tenant
 * app had no mechanism: it is a router-less SPA served at `/` where selection is
 * component state. This module is the mechanism.
 *
 * The scheme is QUERY PARAMS on the existing path, not path routing:
 *
 *     /?view=<view>&<entity>=<id>          e.g.  /?view=request-detail&request=<uuid>
 *
 * the operator routes by path under /admin. The tenant deliberately does not: its path
 * is the OAuth redirect_uri registered per org (`/`), the SSR / public-page branch
 * keys on the path, and `/login` is a forced escape hatch — a deep link must survive
 * all three untouched. Query params ride along with the path and are stripped by
 * nothing but us.
 *
 * Who resolves an id: NEVER this module. An entity param is a client-supplied id that
 * resolves through the permission-gated `*_detail` fetcher for its kind (a viewer
 * outside scope gets null, never an error that distinguishes "not yours" from "not
 * there"). This file only validates the shape of what is in the address bar so that
 * garbage never reaches a fetcher.
 *
 * The address is read ONCE, after auth (the boot paint writes it back with
 * `history.replaceState`). From the shell session on, a navigation whose address DIFFERS
 * from the current one is `pushState`d — one entry per view or record change — and a
 * `popstate` is applied through the same gated path as the boot (`canOpenView` for a view,
 * the gated by-id fetcher for a record), never pushing while applying. Same-address writes
 * stay `replaceState`. See components/layout/AddressableRecords.tsx.
 */

import { isNotificationLink } from './notificationSpine.js';
import { RETIRED_CONSOLE_PAGES, isConsolePageId, isRetiredConsolePageId, type ConsolePageId } from './adminConsole/pages.js';
import { OPERATION_LINK_TABS, type OperationLinkTab } from './operations/phase.js';
import { CAPABILITY_GROUPS, type CapabilityGroup } from './fleet/capability.js';
import { HULL_SIZES, type HullSize } from './fleet/sizes.js';
import { isDiagramReading, type DiagramReadingAs } from './fleet/diagrams.js';
import { parseLedgerSearch } from './ledger.js';
import { instantOfWeekAt } from './dutyWatch.js';
import { WEEK_OFFSET_MAX, WEEK_OFFSET_MIN, isWeekScope, type WeekScope } from './week/kinds.js';

/**
 * Entity kinds a URL may name → the view that renders them. Extending this table is
 * how a module joins the scheme; each kind needs a gated by-id fetcher on the server
 * and a resolver in `components/layout/AddressableRecords.tsx`.
 */
export const ENTITY_VIEWS = {
    request: 'request-detail',
    // A member's record, resolved through the `personnel_record` subset, which answers one
    // 404 for missing, foreign, departed and Client alike.
    member: 'member-record',
    // An emergency action message (`?eam=<id>`, lib/eam.ts eamAddress: every EAM bell row and push
    // url). The view named here is where a HOLDER of `admin:broadcast:eam` lands — OPERATE ›
    // Broadcasts on that message — and what the address bar writes for that screen. It is never
    // applied blindly: the resolver (contexts/EamContext.tsx useOpenEam) sends a member who cannot
    // open Broadcasts to the takeover or the message card instead, and refuses a Client.
    eam: 'broadcasts',
    // An operation. Resolved through the `operation_detail` subset, which answers null for missing,
    // foreign and hidden alike, the PIN stub off the roster, or the record as this viewer may read it.
    operation: 'operation-detail',
    // A hull's record (`?view=fleet&hull=<id>`), resolved by the Fleet view through the `fleet_hull` subset, which
    // answers one 404 for missing, foreign, private-not-yours and archived-not-yours alike.
    hull: 'fleet',
    // A drawn diagram's record (`?view=fleet&diagram=<uuid>`), resolved by the Fleet view through the
    // `fleet_diagram` subset, which answers ONE 404 for missing, archived, another org's and one on an operation the
    // reader does not read in full alike.
    diagram: 'fleet',
    // A subject on file in Intelligence (`?view=intel&subject=<uuid>&tab=…`): an id, never a handle. The page that
    // reads it (the dossier) answers one 404 for missing, foreign and unreadable alike.
    subject: 'intel',
    // A unit's page, behind the org chart's gate; the page reads `unit_page` itself, which answers one 404 for a
    // missing or foreign unit (a restricted one is a count).
    unit: 'unit-detail',
    // A People Ops case (`?view=people-ops&case=<uuid>`, every case notice's link): its file, on People Ops' view gate;
    // the page reads `people_case` itself, which answers ONE 404 for missing, foreign and unseen alike.
    case: 'people-ops',
    // v16 Events EB — an event's page (`?view=event-detail&event=<uuid>`, every event notice's link, EVENT_NOTICE_WORDS), on the
    // Operations gate; the page reads `event_detail` itself, which answers ONE 404 for missing, foreign and a unit's event the
    // viewer is not under alike.
    event: 'event-detail',
    // A wiki page: an id, never a slug. The page reads `wiki_page` itself, which answers ONE 404 for missing, foreign and
    // unreadable alike. Declared last, and read only on a Wiki address (or one naming no view): every other view's `page=`
    // is that view's own page word.
    page: 'wiki',
} as const;

export type EntityKind = keyof typeof ENTITY_VIEWS;

/**
 * The member's own surface is one record with tabs, and a link may name the tab it opens on: `?view=me&tab=service`.
 * Only these words are read; any other `tab` is ignored and the surface opens on Overview. `record` IS Overview (the
 * record in tabs): the old Record tab became the Overview, so every link, bell row and `openMe('record')` written
 * before the tabs still lands there, and the canonical address omits it: `?view=me` IS Overview. `overview`, the word
 * on screen, is read as `record` too. The param belongs to `me`, a member's record and the console's record page
 * alone; on any other view it is never read or written. `requests` is drawn only while People Ops is on; named while
 * it is off, the record opens Overview and corrects the address.
 */
export const ME_TABS = ['record', 'service', 'awards', 'requests', 'profile', 'learning', 'settings'] as const;
export type MeTab = typeof ME_TABS[number];
export const isMeTab = (t: unknown): t is MeTab => typeof t === 'string' && (ME_TABS as readonly string[]).includes(t);
/** The word on screen for the Overview tab, read as `record` wherever a record tab is read. */
export const OVERVIEW_ALIAS = 'overview';
/** A `tab` param as a me tab: `overview` is `record`; any other unknown word is undefined. */
export const meTabOf = (t: unknown): MeTab | undefined => (t === OVERVIEW_ALIAS ? 'record' : isMeTab(t) ? t : undefined);
/**
 * The tab a `me` address actually opens on. The surface draws Learning only behind the Academy's
 * gate (MeView), so an address naming it for a viewer who cannot open the Academy opens Overview,
 * and says so: the address never names a tab the screen is not showing.
 */
export const meTabOpening = (tab: MeTab | undefined, learningOpen: boolean): MeTab =>
    tab === undefined || (tab === 'learning' && !learningOpen) ? 'record' : tab;

/**
 * Another member's record has tabs too: `?view=member-record&member=<id>&tab=service`, and so does the console's
 * record page (`?view=admin&page=people.members&item=<id>&tab=awards`). Overview (`record`, read from `overview` too)
 * is the default and never written. Profile is drawn only when the member has offered one (or it could not be read);
 * Manage only for a viewer it holds something for; a tab the record does not draw opens Overview and the mount
 * corrects the address to it (a replace, never a new entry).
 */
export const RECORD_TABS = ['record', 'service', 'awards', 'profile', 'manage'] as const;
export type RecordTab = typeof RECORD_TABS[number];
export const isRecordTab = (t: unknown): t is RecordTab => typeof t === 'string' && (RECORD_TABS as readonly string[]).includes(t);
export const recordTabOf = (t: unknown): RecordTab | undefined => (t === OVERVIEW_ALIAS ? 'record' : isRecordTab(t) ? t : undefined);
/** Your own record is the `me` surface, which has no Manage (the staff's tools are for another member): it opens Overview. */
export const meTabOfRecord = (t: RecordTab): MeTab => (t === 'manage' ? 'record' : t);
/** The console page whose item is a member's record: the only console page that reads a record tab. */
export const CONSOLE_RECORD_PAGE = 'people.members';
const MEMBER_ITEM_RE = /^[1-9][0-9]{0,9}$/;
/** Whether a console page and item are a member's record (so the address carries its tab). */
export const isConsoleRecordItem = (page: unknown, item: unknown): boolean =>
    page === CONSOLE_RECORD_PAGE && typeof item === 'string' && MEMBER_ITEM_RE.test(item);

/**
 * An operation opens on a tab: S · M · E · A · C, then Live and Debrief —
 * `?view=operation-detail&operation=<id>&tab=live`. Only these words are read; anything else is ignored and
 * the operation opens on the tab its status implies. The tab is written only when one was chosen or named, so
 * an address without one means "the tab the operation is in". The words are the server's notice tabs
 * (lib/operations/phase.ts OPERATION_LINK_TABS).
 */
export const OP_TABS = OPERATION_LINK_TABS;

/**
 * A unit's page in tabs, the open one in the address (`?view=unit-detail&unit=<id>&tab=members`). Overview is the bare page and is
 * never written; any other `tab` is ignored and the page opens on Overview.
 */
export const UNIT_TABS = ['overview', 'members', 'fleet', 'activity'] as const;
export type UnitTab = typeof UNIT_TABS[number];
export const isUnitTab = (t: unknown): t is UnitTab => typeof t === 'string' && (UNIT_TABS as readonly string[]).includes(t);

/**
 * An operation's Settle page, under the operation; `?view=operation-settle&operation=<uuid>`. The operation is the entity
 * (the same `operation_detail` read and gate opens it); the view word says its Settle page is open, never a tab (it
 * carries none).
 */
export const OPERATION_SETTLE_VIEW = 'operation-settle';
export type OpTab = OperationLinkTab;
export const isOpTab = (t: unknown): t is OpTab => typeof t === 'string' && (OP_TABS as readonly string[]).includes(t);

/**
 * Links stored before the tabs (bell rows, Discord posts) name a PHASE: `&phase=plan|run|debrief`. The parser
 * redirects them (plan to no tab, the status's own; run to Live; debrief to Debrief), and the address is then
 * written back with the tab (the boot paint and a Back write with replaceState). A `tab` beside a `phase` wins.
 */
export const LEGACY_OP_PHASE_TABS: Readonly<Record<'plan' | 'run' | 'debrief', OpTab | null>> = Object.freeze({ plan: null, run: 'live', debrief: 'debrief' });
export function opTabFromLegacyPhase(phase: string | null | undefined): OpTab | null {
    return phase === 'plan' || phase === 'run' || phase === 'debrief' ? LEGACY_OP_PHASE_TABS[phase] : null;
}

/**
 * The admin console is one view with pages (`lib/adminConsole/pages.ts`), and a link may name the page
 * it opens on and one thing on that page: `?view=admin&page=structure.units&item=12`,
 * `?view=admin&page=home&item=setup`. Home is the default, so `?view=admin` IS Home and the page is
 * written only when it is not Home or an item rides with it. Both params belong to `admin` alone; on any
 * other view they are never read or written. An item is an id or a word — never free text — so a pasted
 * blob never reaches a page. Whether the viewer may open the page is the gate's question
 * (lib/navManifest.ts `canOpenConsolePage`), never this module's.
 */
export const CONSOLE_ITEM_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const isConsoleItem = (v: unknown): v is string => typeof v === 'string' && CONSOLE_ITEM_RE.test(v);

/**
 * Finances is one view with pages: `?view=finances&page=ledger&entry=<uuid>`. Treasury is the default (the bare
 * `?view=finances`); Committed is reached from the Treasury's figure. `page` and `entry` belong to `finances` alone here
 * (the console reads its own `page`). Whether the viewer may open a page is the shell's question (each page names its
 * permission in components/views/finances/registry), never this module's: a page the viewer cannot open lands on the
 * viewer's landing (the Treasury, or My money for a member who cannot read the treasury). `money` is the member's own
 * money (My money); `member` is one member's money for an approver, the member written as `who=<id>` (an id, never
 * anything else; the page reads it through its own gated read). One treasury statement opens on the Treasury as
 * `statement=<uuid>` (an id; the sheet reads it through finance_statement_detail).
 */
export const FINANCE_PAGES = ['treasury', 'committed', 'ledger', 'desk', 'accounts', 'money', 'member'] as const;
export type FinancePage = typeof FINANCE_PAGES[number];
export const isFinancePage = (v: unknown): v is FinancePage => typeof v === 'string' && (FINANCE_PAGES as readonly string[]).includes(v);
const FINANCE_ENTRY_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const isFinanceEntryId = (v: unknown): v is string => typeof v === 'string' && FINANCE_ENTRY_RE.test(v);
/**
 * The Ledger's search as the address carries it (`q=`): the server's own rule (lib/ledger.ts parseLedgerSearch:
 * trimmed, at most 80 characters, no control character), so an address never holds a search the read would refuse.
 * Anything else is no search.
 */
export function financeSearchOf(raw: unknown): string | null {
    const parsed = parseLedgerSearch(raw);
    return 'q' in parsed ? parsed.q : null;
}

/**
 * Fleet is one view with destinations: `?view=fleet&page=hulls`, and a hull's record `?view=fleet&hull=<id>`. The bare
 * `?view=fleet` is the viewer's landing (Overview for fleet staff, My hangar for a member, else Hulls), so the page is
 * written only when one was named. Whether the viewer may open a page is the Fleet shell's question
 * (components/views/fleet/shell/fleetPages.ts), never this module's.
 *
 * The v16 pages `fleet` (All hulls), `readiness` and `maintenance` are ALIASES. An old link still lands:
 * `page=readiness` on the Overview, `page=fleet` on Hulls, `page=maintenance` on Hulls showing what needs work or is in
 * repair. The parser answers the new page, so the address is written back in its new form by the boot paint (a replace),
 * never pushed as a second entry.
 *
 * Maintenance is a page again, its tabs in the address (`page=maintenance&tab=repairs|loans|cover`; the tab is always
 * written). The bare `page=maintenance` (or any other tab) opens Maintenance's Repairs; only a link carrying `state=`
 * and no tab of Maintenance's still lands on the alias above (Hulls' needs-work list).
 *
 * `page=diagrams` is the diagrams library (it carries no keys: its pages are the Pager's, never the address); a
 * diagram's record is the entity `?view=fleet&diagram=<uuid>` (ENTITY_VIEWS.diagram), like a hull's.
 */
/**
 * What a diagram address names, as ONE key (the diagram entity's id, NavigationContext `fleetDiagram`): `<uuid>` a stored
 * diagram read as its Formation (`?view=fleet&diagram=<uuid>`, `as=formation` never written) `<uuid>:command` the same
 * diagram read as its Chain of command (`&as=command`), `<uuid>:berth` By berth (`&as=berth`) `command` the chain of
 * command itself, live (`diagram=command`) `berth:<site>` one site's berth map, live (`diagram=berth&site=<id>`; no site,
 * no map) The reading is the page's own state: switching it replaces the entry (a filter), never pushes one.
 */
export type DiagramTarget =
    | { kind: 'stored'; id: string; as: DiagramReadingAs }
    | { kind: 'command' }
    | { kind: 'berth'; site: number };
const DIAGRAM_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SITE_ID_RE = /^[1-9][0-9]{0,9}$/;

/** The key's target, or null when it is not one. */
export function diagramTargetOf(key: string | null | undefined): DiagramTarget | null {
    if (typeof key !== 'string') return null;
    if (key === 'command') return { kind: 'command' };
    const [head, tail, ...rest] = key.split(':');
    if (rest.length > 0) return null;
    if (head === 'berth') return tail !== undefined && SITE_ID_RE.test(tail) ? { kind: 'berth', site: Number(tail) } : null;
    if (!DIAGRAM_UUID_RE.test(head)) return null;
    if (tail === undefined) return { kind: 'stored', id: head, as: 'formation' };
    return (tail === 'command' || tail === 'berth') ? { kind: 'stored', id: head, as: tail } : null;
}

/** The key for a target (the inverse of diagramTargetOf). */
export function diagramKeyOf(t: DiagramTarget): string {
    if (t.kind === 'command') return 'command';
    if (t.kind === 'berth') return `berth:${t.site}`;
    return t.as === 'formation' ? t.id : `${t.id}:${t.as}`;
}

export const FLEET_PAGES = ['overview', 'hangar', 'hulls', 'bookings', 'setup', 'register', 'maintenance', 'diagrams'] as const;
export type FleetPage = typeof FLEET_PAGES[number];
export const isFleetPage = (v: unknown): v is FleetPage => typeof v === 'string' && (FLEET_PAGES as readonly string[]).includes(v);

/** The states a hull in the Hulls list can be in; `state=` names one, or several joined by commas (any of them). */
export const FLEET_STATE_KEYS = ['clear', 'needs_work', 'in_repair', 'destroyed', 'cover_lapsed', 'booked', 'lent', 'in_storage', 'crew_short'] as const;
export type FleetStateKey = typeof FLEET_STATE_KEYS[number];
/** Group by on the Hulls list; capability is the default and is not written. */
export const FLEET_GROUP_BYS = ['none', 'capability', 'berth', 'owner', 'command'] as const;
export type FleetGroupBy = typeof FLEET_GROUP_BYS[number];
/** The hours a picked window may run (the readiness read's own limits, 1 to 24). */
export const FLEET_WINDOW_HOURS = [1, 2, 3, 4, 6, 8, 12, 24] as const;

/**
 * The Hulls list's filters, as the address carries them (each shape-checked; anything else is dropped). `ready=next`,
 * `op=<uuid>` or `at=<instant>&hours=<n>` choose the window the list is judged for (none; Setup's page tab rides the
 * same carrier (`tab=groups`; Berths is the default and is not written); `fleetQueryOn` keeps each page to its own
 * keys.
 */
export interface FleetListQuery {
    q?: string;
    state?: string;
    cap?: CapabilityGroup;
    berth?: string;
    maker?: string;
    size?: HullSize;
    by?: FleetGroupBy;
    p?: number;
    ready?: 'next';
    op?: string;
    at?: string;
    hours?: number;
    group?: string;
    /** The Hulls list narrowed to one unit's members' hulls (`unit=<id>`, the unit page's "See all in Fleet"); the read narrows it. */
    unit?: number;
    /** Setup's tab (`groups`) or Maintenance's (`repairs`, `loans`, `cover`), never the list's. */
    tab?: 'groups' | 'repairs' | 'loans' | 'cover';
    /** Bookings' state row (FLEET_HAS_KEYS; "Busy this week" is the default and is not written), never the list's. */
    has?: FleetHasKey;
}

/** Bookings' state row as the address carries it: every hull, or what the hull has in the shown week. */
export const FLEET_HAS_KEYS = ['all', 'requested', 'held', 'reserved', 'out'] as const;
export type FleetHasKey = typeof FLEET_HAS_KEYS[number];

const FLEET_ALIASES: Readonly<Record<string, { page: FleetPage; query?: FleetListQuery }>> = Object.freeze({
    readiness: { page: 'overview' },
    fleet: { page: 'hulls' },
    maintenance: { page: 'hulls', query: { state: 'needs_work,in_repair' } },
});

const FLEET_Q_MAX = 80;
export const FLEET_MAKER_RE = /^[\p{L}\p{N} .&'()-]{1,60}$/u;
const FLEET_BERTH_RE = /^(?:none|[1-9]\d{0,9})$/;
const FLEET_GROUP_RE = /^(?:none|[1-9]\d{0,9})$/;
const FLEET_UNIT_RE = /^[1-9]\d{0,9}$/;
const FLEET_PAGE_NO_RE = /^[1-9]\d{0,3}$/;
const FLEET_AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?Z$/;
const FLEET_OP_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Control characters never ride in a search.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** A state value: known keys, each once, joined by commas. Null for anything else. */
export function fleetStateValue(v: unknown): string | null {
    if (typeof v !== 'string' || v.length === 0 || v.length > 120) return null;
    const parts = v.split(',');
    if (new Set(parts).size !== parts.length) return null;
    return parts.every((p) => (FLEET_STATE_KEYS as readonly string[]).includes(p)) ? v : null;
}

/** The Hulls list's filters from an address's params, each shape-checked (a hint, never an error). */
export function parseFleetQuery(params: URLSearchParams): FleetListQuery {
    const out: FleetListQuery = {};
    const q = params.get('q');
    if (q && q.trim() && q.length <= FLEET_Q_MAX && !CONTROL_RE.test(q)) out.q = q;
    const state = fleetStateValue(params.get('state'));
    if (state) out.state = state;
    const cap = params.get('cap');
    if (cap && (CAPABILITY_GROUPS as readonly string[]).includes(cap)) out.cap = cap as CapabilityGroup;
    const berth = params.get('berth');
    if (berth && FLEET_BERTH_RE.test(berth)) out.berth = berth;
    const maker = params.get('maker');
    if (maker && FLEET_MAKER_RE.test(maker)) out.maker = maker;
    const size = params.get('size');
    if (size && (HULL_SIZES as readonly string[]).includes(size)) out.size = size as HullSize;
    const by = params.get('by');
    if (by && (FLEET_GROUP_BYS as readonly string[]).includes(by) && by !== 'capability') out.by = by as FleetGroupBy;
    const p = params.get('p');
    if (p && FLEET_PAGE_NO_RE.test(p) && p !== '1') out.p = Number(p);
    // One window at most: an operation, else a picked time, else the next three hours.
    const op = params.get('op');
    const at = params.get('at');
    const hours = Number(params.get('hours'));
    if (op && FLEET_OP_RE.test(op)) out.op = op.toLowerCase();
    else if (at && FLEET_AT_RE.test(at) && Number.isFinite(Date.parse(at)) && (FLEET_WINDOW_HOURS as readonly number[]).includes(hours)) {
        out.at = at;
        out.hours = hours;
    } else if (params.get('ready') === 'next') out.ready = 'next';
    const group = params.get('group');
    if (group && FLEET_GROUP_RE.test(group)) out.group = group;
    const unit = params.get('unit');
    if (unit && FLEET_UNIT_RE.test(unit)) out.unit = Number(unit);
    const tab = params.get('tab');
    if (tab === 'groups' || tab === 'repairs' || tab === 'loans' || tab === 'cover') out.tab = tab;
    const has = params.get('has');
    if (has && (FLEET_HAS_KEYS as readonly string[]).includes(has)) out.has = has as FleetHasKey;
    return out;
}

/** The filters written back, checked again and in one fixed order; the defaults (page 1, by capability, now) are never written. */
export function writeFleetQuery(params: URLSearchParams, f: FleetListQuery | undefined): void {
    if (!f) return;
    const raw: Array<[string, unknown]> = [
        ['q', f.q], ['state', f.state], ['cap', f.cap], ['berth', f.berth], ['maker', f.maker], ['size', f.size], ['by', f.by], ['p', f.p],
        ['ready', f.ready], ['op', f.op], ['at', f.at], ['hours', f.hours], ['group', f.group], ['unit', f.unit], ['tab', f.tab], ['has', f.has],
    ];
    const back = parseFleetQuery(new URLSearchParams(raw.filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])));
    for (const [k] of raw) {
        const v = back[k as keyof FleetListQuery];
        if (v !== undefined) params.set(k, String(v));
    }
}

/** The pages whose address carries keys: Hulls its filters, Bookings its filters, Setup and Maintenance their tabs. */
export const FLEET_QUERY_PAGES: readonly FleetPage[] = ['hulls', 'bookings', 'setup', 'maintenance'];

/**
 * The keys a Fleet page carries: Hulls its filters, Bookings its find, Capability, Berth and state row, Setup its tab,
 * Maintenance its tab, every other page none.
 */
export function fleetQueryOn(page: FleetPage | null | undefined, f: FleetListQuery | undefined): FleetListQuery {
    if (page === 'maintenance') return { tab: f?.tab === 'cover' || f?.tab === 'loans' ? f.tab : 'repairs' };
    if (!f) return {};
    if (page === 'hulls') {
        const rest: FleetListQuery = { ...f };
        delete rest.tab;
        delete rest.has;
        return rest;
    }
    if (page === 'bookings') {
        const out: FleetListQuery = {};
        if (f.q !== undefined) out.q = f.q;
        if (f.cap !== undefined) out.cap = f.cap;
        if (f.berth !== undefined) out.berth = f.berth;
        if (f.has !== undefined) out.has = f.has;
        return out;
    }
    if (page === 'setup') return f.tab === 'groups' ? { tab: 'groups' } : {};
    return {};
}

/** Two list queries the same (what the address would say). */
export function sameFleetQuery(a: FleetListQuery | undefined, b: FleetListQuery | undefined): boolean {
    const pa = new URLSearchParams();
    const pb = new URLSearchParams();
    writeFleetQuery(pa, a);
    writeFleetQuery(pb, b);
    return pa.toString() === pb.toString();
}


/**
 * Government is one view with pages: `?view=government&page=bills`, and a record on its page:
 * `?view=government&page=elections&election=12`, `&bill=`, `&motion=`, `&order=<uuid>`, `&office=`, and Justice's
 * `?view=government&page=cases&case=<uuid>` and `&page=judgments&judgment=<uuid>`. The Overview is the default (the bare
 * `?view=government`), so the page is written only when it is not the Overview or a record rides with it. A record names
 * its page; without one it opens on its kind's own page (an election on Elections). Whether the viewer may open a page is
 * the shell's question (components/views/government/shell/governmentPages.ts), never this module's; an id is a shape,
 * never a fetch.
 *
 * A `tab=` (any of the six old words or a page) and a `page=legislation` (the one old word that is not a page now)
 * read as their page with `govLegacy`, and the shell REPLACES the entry with the new address, never history.
 */
export const GOVERNMENT_PAGES = ['overview', 'elections', 'bills', 'statute', 'motions', 'orders', 'all-orders', 'my-drafts', 'cases', 'judgments', 'constitution'] as const;
export type GovernmentPage = typeof GOVERNMENT_PAGES[number];
export const isGovernmentPage = (v: unknown): v is GovernmentPage => typeof v === 'string' && (GOVERNMENT_PAGES as readonly string[]).includes(v);
export const LEGACY_GOVERNMENT_TABS: Readonly<Record<string, GovernmentPage>> = Object.freeze({
    overview: 'overview', elections: 'elections', legislation: 'bills', motions: 'motions', orders: 'orders', constitution: 'constitution',
});
export const GOVERNMENT_RECORD_KINDS = ['election', 'bill', 'motion', 'order', 'office', 'case', 'judgment'] as const;
export type GovernmentRecordKind = typeof GOVERNMENT_RECORD_KINDS[number];
export interface GovernmentRecord { readonly kind: GovernmentRecordKind; readonly id: string }
const GOV_INT_RE = /^[1-9][0-9]{0,9}$/;
const GOV_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Justice's two records, a court case and a judgment (each a uuid, on Cases and Judgments). */
export const isJusticeRecordKind = (kind: unknown): kind is 'case' | 'judgment' => kind === 'case' || kind === 'judgment';
const GOV_UUID_KINDS: ReadonlySet<GovernmentRecordKind> = new Set<GovernmentRecordKind>(['order', 'case', 'judgment']);
/** An election, bill, motion and office are positive integers; an order, a case and a judgment are uuids. */
export function governmentRecordId(kind: GovernmentRecordKind, raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    if (GOV_UUID_KINDS.has(kind)) return GOV_UUID_RE.test(raw) ? raw.toLowerCase() : null;
    return GOV_INT_RE.test(raw) && Number.isSafeInteger(Number(raw)) ? raw : null;
}
/** The page a record opens on when its address names none. */
export const GOVERNMENT_RECORD_PAGE: Readonly<Record<GovernmentRecordKind, GovernmentPage>> = Object.freeze({
    election: 'elections', bill: 'bills', motion: 'motions', order: 'orders', office: 'overview', case: 'cases', judgment: 'judgments',
});
/** The pages each record kind may sit on (a bill on the statute book; an order on any of the three order pages). */
export const GOVERNMENT_RECORD_PAGES: Readonly<Record<GovernmentRecordKind, readonly GovernmentPage[]>> = Object.freeze({
    election: ['elections'], bill: ['bills', 'statute'], motion: ['motions'], order: ['orders', 'all-orders', 'my-drafts'], office: ['overview'],
    case: ['cases'], judgment: ['judgments'],
});
/**
 * A Government form that is a page of its own (`form=`), never a dialog over the page. Refer a case sits on Cases,
 * Restructure on the Overview, each with no record; Enter judgment on a case's record; Edit on a bill's or an order's
 * record (a document body, its explicit Save kept). A form that does not fit where the address puts it is dropped (the
 * place stands). Whether the viewer may use it is the shell's question, never this module's.
 */
export const GOVERNMENT_FORMS = ['refer', 'restructure', 'judgment', 'edit'] as const;
export type GovernmentForm = typeof GOVERNMENT_FORMS[number];
export const isGovernmentForm = (v: unknown): v is GovernmentForm => typeof v === 'string' && (GOVERNMENT_FORMS as readonly string[]).includes(v);
/** Whether a form fits the page and record it rides with. */
export function governmentFormFits(form: GovernmentForm, page: GovernmentPage | null | undefined, record: GovernmentRecord | null | undefined): boolean {
    if (form === 'refer') return !record && page === 'cases';
    if (form === 'restructure') return !record && (page == null || page === 'overview');
    if (form === 'judgment') return record?.kind === 'case';
    return record?.kind === 'bill' || record?.kind === 'order';
}
/** The page a record actually opens on: the one named when the record may sit there, else its kind's own. */
export const governmentRecordPage = (record: GovernmentRecord, page: GovernmentPage | null | undefined): GovernmentPage =>
    page != null && GOVERNMENT_RECORD_PAGES[record.kind].includes(page) ? page : GOVERNMENT_RECORD_PAGE[record.kind];
/**
 * Read a Government address's page and record. The first record param that passes its shape wins (one record per
 * address, in GOVERNMENT_RECORD_KINDS order); a bad id is dropped and the page stands. The page is the one named when the
 * record may sit there, else the record's own; an old tab word marks the address legacy.
 */
export function parseGovernmentAddress(params: URLSearchParams): { govPage?: GovernmentPage; govRecord?: GovernmentRecord; govForm?: GovernmentForm; govLegacy?: true } {
    const out: { govPage?: GovernmentPage; govRecord?: GovernmentRecord; govForm?: GovernmentForm; govLegacy?: true } = {};
    const rawPage = params.get('page');
    const rawTab = params.get('tab');
    let page: GovernmentPage | undefined;
    if (isGovernmentPage(rawPage)) page = rawPage;
    else if (rawPage !== null && Object.prototype.hasOwnProperty.call(LEGACY_GOVERNMENT_TABS, rawPage)) {
        page = LEGACY_GOVERNMENT_TABS[rawPage];
        out.govLegacy = true;
    }
    if (page === undefined && rawTab !== null) {
        const fromTab = isGovernmentPage(rawTab) ? rawTab
            : Object.prototype.hasOwnProperty.call(LEGACY_GOVERNMENT_TABS, rawTab) ? LEGACY_GOVERNMENT_TABS[rawTab] : undefined;
        if (fromTab !== undefined) {
            page = fromTab;
            out.govLegacy = true;
        }
    }
    // A `tab=` beside a page is the old word riding along: dropped from the address all the same (written back without it).
    if (rawTab !== null && !out.govLegacy) out.govLegacy = true;
    for (const kind of GOVERNMENT_RECORD_KINDS) {
        const id = governmentRecordId(kind, params.get(kind));
        if (id !== null) {
            out.govRecord = { kind, id };
            break;
        }
    }
    const shown = out.govRecord ? governmentRecordPage(out.govRecord, page) : page;
    if (shown !== undefined) out.govPage = shown;
    const form = params.get('form');
    if (isGovernmentForm(form) && governmentFormFits(form, shown, out.govRecord)) out.govForm = form;
    return out;
}

/** Write a Government page and record onto params: the Overview with no record is the bare `?view=government`. */
export function writeGovernmentAddress(params: URLSearchParams, page: GovernmentPage | null | undefined, record: GovernmentRecord | null | undefined, form?: GovernmentForm | null): void {
    const rec = record && governmentRecordId(record.kind, record.id) !== null ? record : null;
    const shown = rec ? governmentRecordPage(rec, page) : isGovernmentPage(page) ? page : 'overview';
    if (shown !== 'overview' || rec) params.set('page', shown);
    if (rec) params.set(rec.kind, GOV_UUID_KINDS.has(rec.kind) ? rec.id.toLowerCase() : rec.id);
    if (isGovernmentForm(form) && governmentFormFits(form, shown, rec)) params.set('form', form);
}

/** Same record (or both none). */
export const sameGovernmentRecord = (a: GovernmentRecord | null | undefined, b: GovernmentRecord | null | undefined): boolean =>
    (a ?? null) === (b ?? null) || (!!a && !!b && a.kind === b.kind && a.id === b.id);

/**
 * Intelligence is one view with pages: `?view=intel&page=bulletins`, and a subject's file `?view=intel&subject=<uuid>&tab=record` (the entity kind
 * `subject`). The bare `?view=intel` names no page: it is the landing, which the shell opens on the org's choice (the Index, or the watch board).
 * A named page is written, the Index included (`page=index`, so a chosen Index stays the Index on a refresh or Back), and a saved filter rides
 * with the Index: `?view=intel&page=index&has=advisory` (the Index showing what carries an advisory). The watch board is the Index section's
 * second page. A subject opens on its Assessment tab, which is never written. The Bulletins page's second tab rides as `tab=advisories` (Back and
 * a shared link keep it); its first, Bulletins, is never written. Ids only, never a handle (a handle is a person's name in the address bar).
 * Whether the viewer may open a page is the shell's question (lib/moduleNav.ts INTEL_NAV), never this module's.
 *
 * Old addresses read as their new place and the shell REPLACES the entry (`intelLegacy`), never history: the v15 view key
 * `warrants` (Caution Notes) is the Index with the advisory filter (the shell drops the filter for a viewer who cannot
 * see advisories), and an old tab word (`hub`, v15's one tab, or a page word in `tab=`) is its page.
 */
export const INTEL_PAGES = ['index', 'watch', 'places', 'bulletins', 'queue', 'collection', 'sources'] as const;
export type IntelPage = typeof INTEL_PAGES[number];
export const isIntelPage = (v: unknown): v is IntelPage => typeof v === 'string' && (INTEL_PAGES as readonly string[]).includes(v);
export const INTEL_SUBJECT_TABS = ['assessment', 'record', 'ai', 'associates', 'sources'] as const;
export type IntelSubjectTab = typeof INTEL_SUBJECT_TABS[number];
export const isIntelSubjectTab = (v: unknown): v is IntelSubjectTab => typeof v === 'string' && (INTEL_SUBJECT_TABS as readonly string[]).includes(v);
/** The Bulletins page's tabs: the second is written as `tab=advisories`; the first is never written. */
export const INTEL_BULLETINS_TABS = ['bulletins', 'advisories'] as const;
export type IntelBulletinsTab = typeof INTEL_BULLETINS_TABS[number];
export const isIntelBulletinsTab = (v: unknown): v is IntelBulletinsTab => typeof v === 'string' && (INTEL_BULLETINS_TABS as readonly string[]).includes(v);
/** The Index's saved filters an address may carry (`has=`). */
export const INTEL_HAS = ['advisory'] as const;
export type IntelHas = typeof INTEL_HAS[number];
export const isIntelHas = (v: unknown): v is IntelHas => typeof v === 'string' && (INTEL_HAS as readonly string[]).includes(v);
/** The v15 view key of Caution Notes: read as the Index with the advisory filter. */
export const LEGACY_WARRANTS_VIEW = 'warrants';
/** The v15 tab word (the hub's one tab), read as its page. */
export const LEGACY_INTEL_TABS: Readonly<Record<string, IntelPage>> = Object.freeze({ hub: 'index' });

/** A catalogue place's key as the Index's place filter carries it: a positive whole number. */
export const isIntelPlaceKey = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const intelPlaceOf = (raw: string | null): number | null =>
    raw !== null && /^[1-9][0-9]{0,15}$/.test(raw) && isIntelPlaceKey(Number(raw)) ? Number(raw) : null;

/**
 * An Intelligence address's page and filter. A `has` rides only with the Index, and so does a `place` (the Index's place
 * filter, By place's way in) when there is no `has`; an old word marks the address legacy.
 */
export function parseIntelAddress(params: URLSearchParams): { intelPage?: IntelPage; intelHas?: IntelHas; intelPlace?: number; intelBulletinsTab?: IntelBulletinsTab; intelLegacy?: true } {
    const out: { intelPage?: IntelPage; intelHas?: IntelHas; intelPlace?: number; intelBulletinsTab?: IntelBulletinsTab; intelLegacy?: true } = {};
    const rawPage = params.get('page');
    const rawTab = params.get('tab');
    // The Bulletins page's second tab is its own word, never an old one.
    if (rawPage === 'bulletins' && rawTab === 'advisories') {
        out.intelPage = 'bulletins';
        out.intelBulletinsTab = 'advisories';
        return out;
    }
    if (isIntelPage(rawPage)) out.intelPage = rawPage;
    else if (rawTab !== null) {
        const fromTab = isIntelPage(rawTab) ? rawTab
            : Object.prototype.hasOwnProperty.call(LEGACY_INTEL_TABS, rawTab) ? LEGACY_INTEL_TABS[rawTab] : undefined;
        if (fromTab !== undefined) out.intelPage = fromTab;
    }
    // A `tab=` on a page address is an old word riding along: dropped all the same (written back without it).
    if (rawTab !== null) out.intelLegacy = true;
    const has = params.get('has');
    if (isIntelHas(has) && (out.intelPage ?? 'index') === 'index') {
        out.intelHas = has;
        out.intelPage = 'index';
    }
    const place = intelPlaceOf(params.get('place'));
    if (place !== null && out.intelHas === undefined && (out.intelPage ?? 'index') === 'index') {
        out.intelPlace = place;
        out.intelPage = 'index';
    }
    return out;
}

/**
 * Write an Intelligence page and filter onto params: no page named and no filter is the bare `?view=intel` (the landing).
 * The Bulletins page's Advisories tab rides only with that page.
 */
export function writeIntelAddress(params: URLSearchParams, page: IntelPage | null | undefined, has: IntelHas | null | undefined, place?: number | null, bulletinsTab?: IntelBulletinsTab | null): void {
    const shown: IntelPage = isIntelPage(page) ? page : 'index';
    const filter = shown === 'index' && isIntelHas(has) ? has : null;
    const at = shown === 'index' && filter === null && isIntelPlaceKey(place) ? place : null;
    if (isIntelPage(page) || filter !== null || at !== null) params.set('page', shown);
    if (filter !== null) params.set('has', filter);
    if (at !== null) params.set('place', String(at));
    if (page === 'bulletins' && bulletinsTab === 'advisories') params.set('tab', 'advisories');
}

/**
 * People Ops (formerly HR) is one view with pages: `?view=people-ops&page=needs-you|recruitment|casework| onboarding|openings`,
 * and a page's own tab `&tab=…` (its first tab is never written). The bare `?view=people-ops` is the viewer's landing, which the
 * shell names (Needs you for an HR reader, else Openings); the app never writes it (AddressableRecords holds that write for the
 * one naming the page, so walking in is one entry and walking in again is none). Ids only. Whether the viewer may open a page or a
 * tab is the shell's question (lib/moduleNav.ts PEOPLE_OPS_NAV), never this module's.
 *
 * Old addresses read as People Ops' landing and the shell REPLACES the entry (`peopleOpsLegacy`), never history: the v15 view
 * key `hr`, and the five state-only case-file views (their record lived in component state and `selected_job_app_id`, so no
 * address ever named it). Only an ADDRESS naming one (a reload, a bookmark, Back or Forward onto it) is redirected, unless the
 * app still holds the record it opened on (`heldHrCaseView`); then Back or Forward reopens it, as v15 did.
 */
export const PEOPLE_OPS_VIEW = 'people-ops';
export const PEOPLE_OPS_PAGES = ['needs-you', 'recruitment', 'casework', 'onboarding', 'openings', 'manage'] as const;
export type PeopleOpsPage = typeof PEOPLE_OPS_PAGES[number];
export const isPeopleOpsPage = (v: unknown): v is PeopleOpsPage => typeof v === 'string' && (PEOPLE_OPS_PAGES as readonly string[]).includes(v);
/** Each page's tabs, its default first. Recruitment's Board and Interviews are the plan's words, the rest are v15's own. */
export const PEOPLE_OPS_TABS: Readonly<Record<PeopleOpsPage, readonly string[]>> = Object.freeze({
    'needs-you': Object.freeze(['overview']),
    recruitment: Object.freeze(['board', 'interviews', 'templates']),
    casework: Object.freeze(['cases']),
    onboarding: Object.freeze(['probation']),
    openings: Object.freeze(['openings', 'manage', 'my-applications', 'my-transfers', 'my-unit']),
    // Manage › People, its tab the people filter (the quick row), Members first.
    manage: Object.freeze(['members', 'clients', 'onboarding', 'no-unit']),
});
/** A tab that became another (My interviews is Interviews' Mine): an old address naming it opens the new one. */
const PEOPLE_OPS_TAB_ALIASES: Readonly<Record<string, string>> = Object.freeze({ 'recruitment/my-interviews': 'interviews' });
/**
 * A page's tab that moved to another page (Casework's Members and Clients are Manage › People with that filter): an old
 * address naming one opens its new place, and the entry is REPLACED (`peopleOpsLegacy`), never pushed.
 */
export const PEOPLE_OPS_MOVED: Readonly<Record<string, { readonly page: PeopleOpsPage; readonly tab: string }>> = Object.freeze({
    'casework/members': Object.freeze({ page: 'manage' as const, tab: 'members' }),
    'casework/clients': Object.freeze({ page: 'manage' as const, tab: 'clients' }),
});
export const isPeopleOpsTab = (page: PeopleOpsPage, v: unknown): v is string => typeof v === 'string' && PEOPLE_OPS_TABS[page].includes(v);
/** A page's tab as it is held and written: null for the page's first tab and for a word the page does not have. */
export const peopleOpsTabOf = (page: PeopleOpsPage | null | undefined, v: unknown): string | null =>
    isPeopleOpsPage(page) && isPeopleOpsTab(page, v) && v !== PEOPLE_OPS_TABS[page][0] ? v : null;
/** The v15 view key of the HR hub: read as People Ops' landing. */
export const LEGACY_HR_VIEW = 'hr';
/** The five v15 case-file views, each open only on a record held in component state: an address naming one is the landing. */
export const LEGACY_HR_CASE_VIEWS: readonly string[] = Object.freeze(['applicant-detail', 'security-vetting', 'case-file-detail', 'internal-transfer-detail', 'internal-job-detail']);
/**
 * The retired v15 application file (the case file runs every stage of an application). An old link to it with a case,
 * `?view=case-file-detail&case=<uuid>`, reads as that case (`?view=people-ops&case=<uuid>`, written back in place), whose own
 * read decides (the ONE 404); the bare key is the landing like the other four. The key itself redirects (DashboardApp).
 */
export const LEGACY_CASE_FILE_VIEW = 'case-file-detail';

/**
 * The one v15 case-file view the app itself can still open on a record held in navigation state: the vetting screen
 * (`selectedHRApplicant`), which redirects to its case. An entry naming it reopens it while its record is held; the other four
 * are never opened in the app, so their entry is always the landing. Null: the landing.
 */
export function heldHrCaseView(legacy: string | undefined, held: { readonly applicant: boolean }): string | null {
    if (legacy === 'security-vetting' && held.applicant) return legacy;
    return null;
}

/**
 * HR's My unit (`page=openings&tab=my-unit`) is the member's own unit page in tabs; its tab rides as `utab=` beside
 * People Ops' own `tab=` (Overview is the bare page and is never written; `utab` anywhere else is dropped).
 */
export const isPeopleOpsMyUnit = (page: unknown, tab: unknown): boolean => page === 'openings' && tab === 'my-unit';

/** A People Ops address's page and tab. A tab rides only with a page that has it; anything else is dropped. */
export function parsePeopleOpsAddress(params: URLSearchParams): { peopleOpsPage?: PeopleOpsPage; peopleOpsTab?: string; peopleOpsUnitTab?: UnitTab; peopleOpsMoved?: string } {
    const page = params.get('page');
    if (!isPeopleOpsPage(page)) return {};
    const raw = params.get('tab');
    const moved = PEOPLE_OPS_MOVED[`${page}/${raw ?? ''}`];
    if (moved) {
        const to = peopleOpsTabOf(moved.page, moved.tab);
        return { peopleOpsPage: moved.page, ...(to !== null ? { peopleOpsTab: to } : {}), peopleOpsMoved: `${page}/${raw}` };
    }
    const tab = peopleOpsTabOf(page, PEOPLE_OPS_TAB_ALIASES[`${page}/${raw ?? ''}`] ?? raw);
    if (tab === null) return { peopleOpsPage: page };
    const utab = params.get('utab');
    return isPeopleOpsMyUnit(page, tab) && isUnitTab(utab) && utab !== 'overview'
        ? { peopleOpsPage: page, peopleOpsTab: tab, peopleOpsUnitTab: utab }
        : { peopleOpsPage: page, peopleOpsTab: tab };
}

/**
 * Write a People Ops page and tab onto params: no page is the bare view (the landing); the page's first tab is never written.
 * On My unit, its unit tab (`utab=`) when it is not Overview.
 */
export function writePeopleOpsAddress(params: URLSearchParams, page: PeopleOpsPage | null | undefined, tab: string | null | undefined, unitTab?: UnitTab | null): void {
    if (!isPeopleOpsPage(page)) return;
    params.set('page', page);
    const shown = peopleOpsTabOf(page, tab);
    if (shown !== null) params.set('tab', shown);
    if (isPeopleOpsMyUnit(page, shown) && isUnitTab(unitTab) && unitTab !== 'overview') params.set('utab', unitTab);
}

/**
 * The Academy is one view with pages: `?view=academy&page=learning|catalogue|instruction|courses|runs|signoff| records`,
 * and a record, which names no page (its kind says where it sits): `&course=<uuid>` (the course page;
 * `&phase=build|run|record` is its workspace, staff's), `&run=<uuid>` (`&tab=grid`; the roster is the default and never
 * written), `&enrolment=<uuid>` (the player), `&member=<id>` (a member's training record; your own is
 * `?view=me&tab=learning`). The bare `?view=academy` is the viewer's landing, which the shell names; ids only. Whether the
 * viewer may open a page is the shell's question (lib/moduleNav.ts ACADEMY_NAV), never this module's. Notices build these
 * addresses through lib/academyLinks.ts, which writes exactly what this reads.
 *
 * Old addresses read as their new page and the shell REPLACES the entry (`academyLegacy`), never history: the v15 hub's
 * tab words, in `tab=` or `page=` (`catalog` is the Catalogue, `schedule` Runs, `requests` Instruction, `reporting`
 * Records, `my-schedule` Learning, and the words before the last re-cut: `sessions`, `approvals`, `certify`).
 */
export const ACADEMY_VIEW = 'academy';
export const ACADEMY_PAGES = ['learning', 'catalogue', 'instruction', 'courses', 'runs', 'signoff', 'records'] as const;
export type AcademyPage = typeof ACADEMY_PAGES[number];
export const isAcademyPage = (v: unknown): v is AcademyPage => typeof v === 'string' && (ACADEMY_PAGES as readonly string[]).includes(v);
export const ACADEMY_COURSE_PHASES = ['build', 'run', 'record'] as const;
export type AcademyCoursePhase = typeof ACADEMY_COURSE_PHASES[number];
export const isAcademyCoursePhase = (v: unknown): v is AcademyCoursePhase => typeof v === 'string' && (ACADEMY_COURSE_PHASES as readonly string[]).includes(v);
export const ACADEMY_RUN_TABS = ['roster', 'grid'] as const;
export type AcademyRunTab = typeof ACADEMY_RUN_TABS[number];
export const ACADEMY_RECORD_KINDS = ['course', 'run', 'enrolment', 'member'] as const;
export type AcademyRecordKind = typeof ACADEMY_RECORD_KINDS[number];
export type AcademyRecord =
    | { readonly kind: 'course'; readonly id: string; readonly phase?: AcademyCoursePhase }
    | { readonly kind: 'run'; readonly id: string; readonly tab?: AcademyRunTab }
    | { readonly kind: 'enrolment'; readonly id: string }
    | { readonly kind: 'member'; readonly id: string };
/** The v15 hub's eight tab ids (each a page now) and the three it had before its last re-cut. */
export const LEGACY_ACADEMY_TABS: Readonly<Record<string, AcademyPage>> = Object.freeze({
    'my-learning': 'learning', catalog: 'catalogue', 'my-schedule': 'learning', courses: 'courses', schedule: 'runs',
    requests: 'instruction', signoff: 'signoff', reporting: 'records', sessions: 'runs', approvals: 'signoff', certify: 'signoff',
});
/** A word as an Academy page: a page, or an old tab id read as its page; null for anything else. */
export const academyPageOfWord = (v: unknown): AcademyPage | null =>
    isAcademyPage(v) ? v : typeof v === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_ACADEMY_TABS, v) ? LEGACY_ACADEMY_TABS[v] : null;
const ACADEMY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACADEMY_MEMBER_RE = /^[1-9][0-9]{0,9}$/;
/** A record's id as the address holds it: a uuid (lower case), a member a positive integer; null for any other shape. */
export function academyRecordId(kind: AcademyRecordKind, raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    if (kind === 'member') return ACADEMY_MEMBER_RE.test(raw) && Number.isSafeInteger(Number(raw)) ? raw : null;
    return ACADEMY_UUID_RE.test(raw) ? raw.toLowerCase() : null;
}
/** The page a record sits on: a course's workspace on Courses, its page in the Catalogue; a run on Runs; an enrolment on Learning; a training record on Records. */
export function academyRecordPage(record: AcademyRecord): AcademyPage {
    if (record.kind === 'course') return record.phase ? 'courses' : 'catalogue';
    if (record.kind === 'run') return 'runs';
    if (record.kind === 'enrolment') return 'learning';
    return 'records';
}
/** Same record (or both none), its phase or tab included. */
export const sameAcademyRecord = (a: AcademyRecord | null | undefined, b: AcademyRecord | null | undefined): boolean => {
    if (!a || !b) return (a ?? null) === (b ?? null);
    if (a.kind !== b.kind || a.id !== b.id) return false;
    if (a.kind === 'course' && b.kind === 'course') return (a.phase ?? null) === (b.phase ?? null);
    if (a.kind === 'run' && b.kind === 'run') return (a.tab ?? 'roster') === (b.tab ?? 'roster');
    return true;
};

/**
 * An Academy address's page and record. The first record param that passes its shape wins (one record per address, in
 * ACADEMY_RECORD_KINDS order) and its page is its kind's; a bad id is dropped and the page stands. An old tab word, or a
 * `tab=` riding on anything but a run, marks the address legacy (written back without it).
 */
export function parseAcademyAddress(params: URLSearchParams): { academyPage?: AcademyPage; academyRecord?: AcademyRecord; academyLegacy?: true } {
    const out: { academyPage?: AcademyPage; academyRecord?: AcademyRecord; academyLegacy?: true } = {};
    const rawPage = params.get('page');
    const rawTab = params.get('tab');
    for (const kind of ACADEMY_RECORD_KINDS) {
        const id = academyRecordId(kind, params.get(kind));
        if (id === null) continue;
        if (kind === 'course') {
            const phase = params.get('phase');
            out.academyRecord = isAcademyCoursePhase(phase) ? { kind, id, phase } : { kind, id };
        } else if (kind === 'run') out.academyRecord = rawTab === 'grid' ? { kind, id, tab: 'grid' } : { kind, id };
        else out.academyRecord = { kind, id };
        break;
    }
    if (out.academyRecord) {
        out.academyPage = academyRecordPage(out.academyRecord);
        if (rawTab !== null && !(out.academyRecord.kind === 'run' && (rawTab === 'grid' || rawTab === 'roster'))) out.academyLegacy = true;
        return out;
    }
    const page = academyPageOfWord(rawPage) ?? (rawPage === null ? academyPageOfWord(rawTab) : null);
    if (page !== null) out.academyPage = page;
    if ((rawPage !== null && !isAcademyPage(rawPage)) || rawTab !== null) out.academyLegacy = true;
    return out;
}

/** Write an Academy page or record onto params: a record names its own params and no page; no page is the bare view (the landing). */
export function writeAcademyAddress(params: URLSearchParams, page: AcademyPage | null | undefined, record: AcademyRecord | null | undefined): void {
    const id = record ? academyRecordId(record.kind, record.id) : null;
    if (record && id !== null) {
        params.set(record.kind, id);
        if (record.kind === 'course' && isAcademyCoursePhase(record.phase)) params.set('phase', record.phase);
        if (record.kind === 'run' && record.tab === 'grid') params.set('tab', 'grid');
        return;
    }
    if (isAcademyPage(page)) params.set('page', page);
}

/**
 * The Marketplace is one view with pages: `?view=marketplace&page=listings|contracts|record|org|reports`, and a record, which names no page (its kind says
 * where it sits): `&listing=<uuid>` (on Listings) or `&contract=<uuid>` (on My contracts), and another trader's Trading record, named by what the viewer
 * met them through and never by a member id: `&seller=<listing uuid>` (the seller of that listing) or `&counterparty=<contract uuid>` (the other side of
 * that contract), each on the Trading record. The bare `?view=marketplace` is the viewer's landing, which the shell names; ids only. Whether the viewer may
 * open a page is the shell's question (lib/moduleNav.ts MARKETPLACE_NAV), never this module's. Notices build these addresses through
 * lib/marketplaceLinks.ts, which writes exactly what this reads.
 *
 * Old addresses read as their new place and the shell REPLACES the entry (`marketplaceLegacy`), never history: v15's tab
 * words in `tab=` or `page=` (`board` is Listings, `contracts` My contracts, `profile` the Trading record), a `page=` or
 * `tab=` riding on a record, and the old `marketplace-listing` view key (Listings, or the listing it names).
 */
export const MARKETPLACE_VIEW = 'marketplace';
export const LEGACY_MARKETPLACE_LISTING_VIEW = 'marketplace-listing';
export const MARKETPLACE_PAGES = ['listings', 'contracts', 'record', 'org', 'reports'] as const;
export type MarketplacePage = typeof MARKETPLACE_PAGES[number];
export const isMarketplacePage = (v: unknown): v is MarketplacePage => typeof v === 'string' && (MARKETPLACE_PAGES as readonly string[]).includes(v);
export const MARKETPLACE_RECORD_KINDS = ['listing', 'contract', 'seller', 'counterparty'] as const;
export type MarketplaceRecordKind = typeof MARKETPLACE_RECORD_KINDS[number];
export interface MarketplaceRecord { readonly kind: MarketplaceRecordKind; readonly id: string }
/** v15's three tab ids, each a page now. */
export const LEGACY_MARKETPLACE_TABS: Readonly<Record<string, MarketplacePage>> = Object.freeze({ board: 'listings', contracts: 'contracts', profile: 'record' });
/** A word as a Marketplace page: a page, or a v15 tab id read as its page; null for anything else. */
export const marketplacePageOfWord = (v: unknown): MarketplacePage | null =>
    isMarketplacePage(v) ? v : typeof v === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_MARKETPLACE_TABS, v) ? LEGACY_MARKETPLACE_TABS[v] : null;
const MARKETPLACE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A listing's or a contract's id as the address holds it (a trader's record is named by one too): a uuid, lower case; null for any other shape. */
export const marketplaceRecordId = (raw: unknown): string | null => (typeof raw === 'string' && MARKETPLACE_UUID_RE.test(raw) ? raw.toLowerCase() : null);
/** The page a record sits on: a listing on Listings, a contract on My contracts, another trader's record on the Trading record. */
export const MARKETPLACE_RECORD_PAGE: Readonly<Record<MarketplaceRecordKind, MarketplacePage>> = Object.freeze({
    listing: 'listings', contract: 'contracts', seller: 'record', counterparty: 'record',
});
/** Same record (or both none). */
export const sameMarketplaceRecord = (a: MarketplaceRecord | null | undefined, b: MarketplaceRecord | null | undefined): boolean =>
    !a || !b ? (a ?? null) === (b ?? null) : a.kind === b.kind && a.id === b.id;

/**
 * A Marketplace address's page and record. The first record param that passes its shape wins (one record per address, in
 * MARKETPLACE_RECORD_KINDS order) and its page is its kind's; a bad id is dropped and the page stands. An old tab word, or a
 * `page=` or `tab=` riding on a record, marks the address legacy (written back without it).
 */
export function parseMarketplaceAddress(params: URLSearchParams): { marketplacePage?: MarketplacePage; marketplaceRecord?: MarketplaceRecord; marketplaceLegacy?: true } {
    const out: { marketplacePage?: MarketplacePage; marketplaceRecord?: MarketplaceRecord; marketplaceLegacy?: true } = {};
    const rawPage = params.get('page');
    const rawTab = params.get('tab');
    for (const kind of MARKETPLACE_RECORD_KINDS) {
        const id = marketplaceRecordId(params.get(kind));
        if (id === null) continue;
        out.marketplaceRecord = { kind, id };
        out.marketplacePage = MARKETPLACE_RECORD_PAGE[kind];
        if (rawPage !== null || rawTab !== null) out.marketplaceLegacy = true;
        return out;
    }
    const page = marketplacePageOfWord(rawPage) ?? (rawPage === null ? marketplacePageOfWord(rawTab) : null);
    if (page !== null) out.marketplacePage = page;
    if ((rawPage !== null && !isMarketplacePage(rawPage)) || rawTab !== null) out.marketplaceLegacy = true;
    return out;
}

/** Write a Marketplace page or record onto params: a record names its own param and no page; no page is the bare view (the landing). */
export function writeMarketplaceAddress(params: URLSearchParams, page: MarketplacePage | null | undefined, record: MarketplaceRecord | null | undefined): void {
    const id = record ? marketplaceRecordId(record.id) : null;
    if (record && id !== null && (MARKETPLACE_RECORD_KINDS as readonly string[]).includes(record.kind)) {
        params.set(record.kind, id);
        return;
    }
    if (isMarketplacePage(page)) params.set('page', page);
}

/**
 * Alliances is one view with pages, `?view=alliances&page=partners|operations|card`, and two records that name no page: `&partner=<uuid>`
 * and `&operation=<uuid>`, a partner's operation. The bare view is the first page the viewer may open. Ids only; whether they may open a
 * page is lib/moduleNav.ts's question. An address of an earlier version opens its nearest page and is written back in today's words.
 */
export const ALLIANCES_VIEW = 'alliances';
export const ALLIANCE_PAGES = ['partners', 'operations', 'card'] as const;
export type AlliancePage = typeof ALLIANCE_PAGES[number];
export const isAlliancePage = (v: unknown): v is AlliancePage => typeof v === 'string' && (ALLIANCE_PAGES as readonly string[]).includes(v);
export const ALLIANCE_RECORD_KINDS = ['partner', 'operation'] as const;
export type AllianceRecordKind = typeof ALLIANCE_RECORD_KINDS[number];
export interface AllianceRecord { readonly kind: AllianceRecordKind; readonly id: string }
/** The pages of earlier versions, each at the page nearest to it now. */
export const LEGACY_ALLIANCE_TABS: Readonly<Record<string, AlliancePage>> = Object.freeze({ alliances: 'partners', relations: 'partners', diplomacy: 'partners', inbox: 'partners', directory: 'partners', profile: 'card', face: 'card' });
/** A word as an Alliances page: a page, or a v15 tab id read as its page; null for anything else. */
export const alliancePageOfWord = (v: unknown): AlliancePage | null =>
    isAlliancePage(v) ? v : typeof v === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_ALLIANCE_TABS, v) ? LEGACY_ALLIANCE_TABS[v] : null;
const ALLIANCE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An org's, a request's or a conversation's id as the address holds it: a uuid, lower case; null for any other shape. */
export const allianceRecordId = (raw: unknown): string | null => (typeof raw === 'string' && ALLIANCE_UUID_RE.test(raw) ? raw.toLowerCase() : null);
/** The page a record sits on. */
export const ALLIANCE_RECORD_PAGE: Readonly<Record<AllianceRecordKind, AlliancePage>> = Object.freeze({ partner: 'partners', operation: 'operations' });
/** Same record (or both none). */
export const sameAllianceRecord = (a: AllianceRecord | null | undefined, b: AllianceRecord | null | undefined): boolean =>
    !a || !b ? (a ?? null) === (b ?? null) : a.kind === b.kind && a.id === b.id;

/** An Alliances address's page and record. A bad id is dropped and the page stands; an earlier version's word marks it to be written back. */
export function parseAllianceAddress(params: URLSearchParams): { alliancePage?: AlliancePage; allianceRecord?: AllianceRecord; allianceLegacy?: true } {
    const out: { alliancePage?: AlliancePage; allianceRecord?: AllianceRecord; allianceLegacy?: true } = {};
    const rawPage = params.get('page');
    const rawTab = params.get('tab');
    for (const kind of ALLIANCE_RECORD_KINDS) {
        const id = allianceRecordId(params.get(kind));
        if (id === null) continue;
        out.allianceRecord = { kind, id };
        out.alliancePage = ALLIANCE_RECORD_PAGE[kind];
        if (rawPage !== null || rawTab !== null) out.allianceLegacy = true;
        return out;
    }
    const page = alliancePageOfWord(rawPage) ?? (rawPage === null ? alliancePageOfWord(rawTab) : null);
    if (page !== null) out.alliancePage = page;
    if ((rawPage !== null && !isAlliancePage(rawPage)) || rawTab !== null) out.allianceLegacy = true;
    return out;
}

/** Write an Alliances page or record onto params: a record names its own param and no page; no page is the bare view. */
export function writeAllianceAddress(params: URLSearchParams, page: AlliancePage | null | undefined, record: AllianceRecord | null | undefined): void {
    const id = record ? allianceRecordId(record.id) : null;
    if (record && id !== null && (ALLIANCE_RECORD_KINDS as readonly string[]).includes(record.kind)) {
        params.set(record.kind, id);
        return;
    }
    if (isAlliancePage(page)) params.set('page', page);
}

/**
 * The Duty roster's tabs (`?view=roster&tab=cover|rota&week=<UTC day or instant>`). The Roster is the default and is
 * never written; `week` (only with a tab) names the week holding that UTC day, read at its UTC noon in the viewer's zone
 * (the server's coverWeekOfDay), or the week an instant 'YYYY-MM-DDTHHMMZ' falls in for the viewer's zone: the gap and
 * removal notices' link (lib/db/dutyWatches.ts coverLink) names the slot's start so.
 */
export const ROSTER_TABS = ['roster', 'cover', 'rota'] as const;
export type RosterTab = typeof ROSTER_TABS[number];
export const isRosterTab = (v: unknown): v is RosterTab => typeof v === 'string' && (ROSTER_TABS as readonly string[]).includes(v);
/** v16 Events EB — Operations' two tabs (lib/moduleNav.ts OPERATIONS_NAV): the board is the bare `?view=operations`, Events `&tab=events`. */
export const OPS_TABS = ['board', 'events'] as const;
export type OpsTab = typeof OPS_TABS[number];
export const isOpsTab = (v: unknown): v is OpsTab => typeof v === 'string' && (OPS_TABS as readonly string[]).includes(v);
/**
 * A tab is a place, so it is in the address and a reload keeps it; and Service requests' state tabs (lib/requestStates.ts
 * REQUEST_TABS, `tests/addressTabs.test.tsx` holds them equal), Open the bare `?view=requests`. A switch is a history step:
 * Back returns to the previous tab, then leaves the page.
 */
/**
 * Broadcasts' two tabs, one per half (components/views/broadcasts/deskModel.ts deskHalves); the emergency messages the bare
 * `?view=broadcasts`, the notices `&tab=notices`. A switch is a history step.
 */
export const BROADCASTS_TABS = ['eam', 'notices'] as const;
export type BroadcastsTab = typeof BROADCASTS_TABS[number];
export const isBroadcastsTab = (v: unknown): v is BroadcastsTab => typeof v === 'string' && (BROADCASTS_TABS as readonly string[]).includes(v);
export const DISPATCH_TABS = ['cad', 'mdt', 'crews', 'shifts'] as const;
export type DispatchTab = typeof DISPATCH_TABS[number];
export const isDispatchTab = (v: unknown): v is DispatchTab => typeof v === 'string' && (DISPATCH_TABS as readonly string[]).includes(v);
export const REQUESTS_TABS = ['open', 'needs_triage', 'accepted', 'en_route', 'queued', 'closed_today', 'all'] as const;
export type RequestsTab = typeof REQUESTS_TABS[number];
export const isRequestsTab = (v: unknown): v is RequestsTab => typeof v === 'string' && (REQUESTS_TABS as readonly string[]).includes(v);
/** A real calendar day 'YYYY-MM-DD' (2026-02-30 is refused), or a real instant 'YYYY-MM-DDTHHMMZ'. */
export const isRosterWeek = (v: unknown): v is string => {
    if (instantOfWeekAt(v) !== null) return true;
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const ms = Date.parse(`${v}T12:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v;
};

/**
 * `scope` absent is Mine (the page opens on Mine, so Mine is never written); `week` absent is this week, else a whole offset
 * -4 to 8 other than 0; `day` absent is today in this week and Monday in another, else a real calendar day 'YYYY-MM-DD' (one
 * outside the week shown is the page's to ignore). Anything else is dropped: an address is a hint, never an error.
 */
export const WEEK_VIEW = 'week';
/** The Needs-you page, `?view=needs-you`; the bell's feed on a page of its own, a bare view and nothing more. */
export const NEEDS_YOU_VIEW = 'needs-you';
const WEEK_OFFSET_RE = /^-?[0-9]{1,2}$/;
const WEEK_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** The week's offset as the address carries it, or null for this week and for anything out of range. */
export function weekOffsetOf(raw: unknown): number | null {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && WEEK_OFFSET_RE.test(raw) ? Number(raw) : NaN;
    return Number.isInteger(n) && n !== 0 && n >= WEEK_OFFSET_MIN && n <= WEEK_OFFSET_MAX ? n : null;
}
/** A real calendar day 'YYYY-MM-DD' (2026-02-30 is refused), or false. */
export const isWeekDay = (v: unknown): v is string => {
    if (typeof v !== 'string' || !WEEK_DAY_RE.test(v)) return false;
    const ms = Date.parse(`${v}T12:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v;
};
/** The scope as the address carries it: My unit and The org; Mine is the bare view. */
export const weekScopeOf = (raw: unknown): Exclude<WeekScope, 'mine'> | null => (isWeekScope(raw) && raw !== 'mine' ? raw : null);

/** Quartermaster's targets (a place, a member) are positive ids. */
const QM_ID_RE = /^[1-9]\d{0,14}$/;
const isQmId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * The item a store's page opens on (a search's stock row, a blueprint's record), written as `item=` or `blueprint=`: the
 * Warehouse's Stock on a commodity (`?view=warehouse&item=<warehouse_catalog id>`), the armoury on an item across every place
 * (`?view=quartermaster&item=<quartermaster_catalog id>`, or `item=line-<id>` for a name a quartermaster typed, named by one of
 * its lines), the Blueprints Registry on one blueprint (`?view=blueprints-registry&blueprint=<id>`), the craft requests on one
 * build. Ids only, each an int4: the page finds it in what its own gated read returned, and an id it does not hold opens the
 * page as it is, the address corrected.
 */
export const STORE_ITEM_VIEWS = ['warehouse', 'quartermaster', 'blueprints-registry', 'blueprints'] as const;
export type StoreItemView = typeof STORE_ITEM_VIEWS[number];
const STORE_ITEM_RE: Readonly<Record<StoreItemView, RegExp>> = Object.freeze({
    warehouse: /^[1-9]\d{0,9}$/,
    quartermaster: /^(?:line-)?[1-9]\d{0,9}$/,
    'blueprints-registry': /^[1-9]\d{0,9}$/,
    blueprints: /^[1-9]\d{0,9}$/,
});
/** The param a store's item rides in. */
export const storeItemParam = (view: StoreItemView): 'item' | 'blueprint' | 'request' =>
    (view === 'blueprints-registry' ? 'blueprint' : view === 'blueprints' ? 'request' : 'item');
export const isStoreItemView = (v: unknown): v is StoreItemView => typeof v === 'string' && (STORE_ITEM_VIEWS as readonly string[]).includes(v);
/** A store item's ref as its view reads it, or null: its shape, and an int4 (a larger id names nothing). */
export function storeItemOf(view: StoreItemView, raw: unknown): string | null {
    if (typeof raw !== 'string' || !STORE_ITEM_RE[view].test(raw)) return null;
    return Number(raw.replace(/^line-/, '')) <= 2_147_483_647 ? raw : null;
}

export interface Address {
    /** A view key as DashboardApp's switch understands it. Unknown keys render the dashboard. */
    view?: string;
    /** A record to open. Its view is implied (ENTITY_VIEWS) and overrides `view`. */
    entity?: { kind: EntityKind; id: string };
    /** The `me` view's tab (ME_TABS). Only with `view: 'me'` and no entity. */
    tab?: MeTab;
    /** A member's record tab (RECORD_TABS), written as `tab=`. Only with a `member` entity or the console's record page. */
    recordTab?: RecordTab;
    /** A wiki page's section (its heading id), written as `section=`. Only with a `page` entity. */
    wikiSection?: string;
    /** The Wiki's section (WIKI_TABS), written as `tab=`; Home is never written. Only with `view: 'wiki'` and no page. */
    wikiTab?: WikiTab;
    /** An operation's tab (OP_TABS), written as `tab=`. Only with an `operation` entity. */
    opTab?: OpTab;
    /** A unit page's tab (UNIT_TABS) when it is not Overview, written as `tab=`. Only with a `unit` entity. */
    unitTab?: UnitTab;
    /** The operation's Settle page, written as `view=operation-settle` (no tab). Only with an `operation` entity. */
    opSettle?: true;
    /** The admin console's page. Only with `view: 'admin'`. */
    page?: ConsolePageId;
    /** One thing on that page (`setup`, a unit's id). Only with a page. */
    item?: string;
    /**
     * The address named a console page that is gone (lib/adminConsole/pages.ts RETIRED_CONSOLE_PAGES); `page` is its
     * new place and `pageFallbacks` the others in order, so the first the viewer may open is drawn. The console
     * REPLACES the entry with it (NavigationContext.replaceConsole): an old address is never a 404 and never history.
     */
    consoleRetired?: true;
    pageFallbacks?: ConsolePageId[];
    /** The Finances page (FINANCE_PAGES), written as `page=`. Only with `view: 'finances'`. */
    financePage?: FinancePage;
    /** One ledger entry to open (a uuid), written as `entry=`. Only with the ledger page. */
    entry?: string;
    /** The member whose money the `member` page shows, written as `who=`. Only with that page. */
    financeWho?: number;
    /** The Ledger's search, written as `q=`. Only with the ledger page; checked by parseLedgerSearch. */
    financeSearch?: string;
    /** One treasury statement to open (a uuid), written as `statement=`. Only with the Treasury. */
    financeStatement?: string;
    /** The Fleet destination (FLEET_PAGES), written as `page=`. Only with `view: 'fleet'` and no hull. */
    fleetPage?: FleetPage;
    /** The Hulls list's filters (FleetListQuery) with the `hulls` page; Setup's tab with `setup`, Bookings' filters with `bookings`. */
    fleetQuery?: FleetListQuery;
    /** The Government page (GOVERNMENT_PAGES), written as `page=`. Only with `view: 'government'`. */
    govPage?: GovernmentPage;
    /** The Government record open on that page, written as `election=` / `bill=` / … Only with `view: 'government'`. */
    govRecord?: GovernmentRecord;
    /** A Government form open as its own page (GOVERNMENT_FORMS), written as `form=`. Only with `view: 'government'`. */
    govForm?: GovernmentForm;
    /** The address named the page by an old tab word: the shell writes it back as a replace. */
    govLegacy?: true;
    /** The Intelligence page (INTEL_PAGES), written as `page=`; none is the landing. Only with `view: 'intel'` and no subject. */
    intelPage?: IntelPage;
    /** The Index's saved filter (`has=advisory`). Only with the Index. */
    intelHas?: IntelHas;
    /** The Index's place filter, a catalogue key (`place=`). Only with the Index and no `has`. */
    intelPlace?: number;
    /** The Bulletins page's tab (`tab=advisories`); Bulletins, the first, is never written. Only with `page=bulletins`. */
    intelBulletinsTab?: IntelBulletinsTab;
    /** The address was an old one (`?view=warrants`, an old tab word): the shell writes it back as a replace. */
    intelLegacy?: true;
    /** A subject's tab (INTEL_SUBJECT_TABS), written as `tab=`. Only with a `subject` entity; Assessment is never written. */
    intelTab?: IntelSubjectTab;
    /** The People Ops page (PEOPLE_OPS_PAGES), written as `page=`; none is the viewer's landing. Only with `view: 'people-ops'`. */
    peopleOpsPage?: PeopleOpsPage;
    /** The page's tab (PEOPLE_OPS_TABS), written as `tab=` when it is not the page's first. */
    peopleOpsTab?: string;
    /** My unit's tab (UNIT_TABS), written as `utab=` when it is not Overview. Only on `page=openings&tab=my-unit`. */
    peopleOpsUnitTab?: UnitTab;
    /**
     * The address was an old one: the old view key it named (`hr`, or one of LEGACY_HR_CASE_VIEWS), or a tab that moved
     * page (PEOPLE_OPS_MOVED, `casework/members`). The shell writes it back as a replace; a case-file view whose record
     * the app still holds is reopened instead (`heldHrCaseView`).
     */
    peopleOpsLegacy?: string;
    /** The Academy page (ACADEMY_PAGES), written as `page=`; none is the viewer's landing. Only with `view: 'academy'`. */
    academyPage?: AcademyPage;
    /** The Academy record (a course, a run, an enrolment, a training record), written as its own params. */
    academyRecord?: AcademyRecord;
    /** The address named the page by an old tab word: the shell writes it back as a replace. */
    academyLegacy?: true;
    /** The Marketplace page (MARKETPLACE_PAGES), written as `page=`; none is the viewer's landing. Only with `view: 'marketplace'`. */
    marketplacePage?: MarketplacePage;
    /** The Marketplace record (a listing, a contract), written as its own param. */
    marketplaceRecord?: MarketplaceRecord;
    /** The address was an old one (a v15 tab word, the `marketplace-listing` key): the shell writes it back as a replace. */
    marketplaceLegacy?: true;
    /** The Alliances page (ALLIANCE_PAGES), written as `page=`; none is the viewer's landing. Only with `view: 'alliances'`. */
    alliancePage?: AlliancePage;
    /** The Alliances record (a partner and its band, an agreement, a request, a conversation), written as its own param. */
    allianceRecord?: AllianceRecord;
    /** The address was an old one (a v15 tab word): the shell writes it back as a replace. */
    allianceLegacy?: true;
    /** The Duty roster's tab (ROSTER_TABS), written as `tab=` when it is not the Roster. Only with `view: 'roster'`. */
    rosterTab?: RosterTab;
    /** v16 Events EB — the Operations tab (OPS_TABS), written as `tab=` when it is not the board. Only with `view: 'operations'`. */
    opsTab?: OpsTab;
    /** Dispatch's tab (DISPATCH_TABS), written as `tab=` when it is not the CAD. Only with `view: 'dispatch'`. */
    dispatchTab?: DispatchTab;
    /** Broadcasts' tab (BROADCASTS_TABS), written as `tab=` when it is not the emergency messages. Only with `view: 'broadcasts'`. */
    broadcastsTab?: BroadcastsTab;
    /** Service requests' state tab (REQUESTS_TABS), written as `tab=` when it is not Open. Only with `view: 'requests'`. */
    requestsTab?: RequestsTab;
    /** The week the Cover or the Rota shows, a UTC day written as `week=`. Only with a roster tab. */
    rosterWeek?: string;
    /** The armoury's place, written as `place=`. Only with `view: 'quartermaster'`. */
    qmPlace?: number;
    /** The Q-Record's member, written as `holder=` (none: your own). Only with `view: 'quartermaster-record'`. */
    holder?: number;
    /** The item a store's page opens on (storeItemOf), written as `item=` or `blueprint=`. Only with a STORE_ITEM_VIEWS view. */
    storeItem?: string;
    /** `arrange=1` on the member home opens Arrange once (an ask's answer). Read, never written: the bar drops it. */
    arrange?: true;
    /** The scope, written as `scope=` (My unit or The org; Mine is the bare view). Only with `view: 'week'`. */
    weekScope?: Exclude<WeekScope, 'mine'>;
    /** The week shown as an offset from this week, written as `week=` (-4 to 8, never 0). Only with `view: 'week'`. */
    weekOffset?: number;
    /** The chosen day, a calendar day in the member's zone written as `day=`. Only with `view: 'week'`. */
    weekDay?: string;
}

/** View keys are DashboardApp switch labels: lower-case, dashes, bounded. */
const VIEW_RE = /^[a-z][a-z0-9-]{0,40}$/;

/**
 * The id shape PER KIND, and how the accepted id is normalised for the fetcher. A tighter
 * check than "string" is the point: the fetcher appends the id to a query string, and a shape
 * check here means a pasted `../`, a `%00` or a 4 KB blob never becomes an HTTP request at all.
 *
 * A service request's id is `SR-` + six base-36 characters (`generateRequestId`,
 * lib/db/requests.ts), NOT a uuid — 1c shipped with a uuid check that no real request could pass.
 * The id is stored upper-case and compared with `.eq('id', …)`, so it is normalised UP, never down.
 * A kind whose ids are uuids declares `UUID_ID` here when it joins.
 */
export interface EntityIdShape { re: RegExp; normalise: (s: string) => string }
export const UUID_ID: EntityIdShape = {
    re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    normalise: (s) => s.toLowerCase(),
};
export const ENTITY_ID: Readonly<Record<EntityKind, EntityIdShape>> = {
    request: { re: /^SR-[A-Z0-9]{6}$/i, normalise: (s) => s.toUpperCase() },
    // `users.id` is a positive integer: no sign, no leading zero, at most ten digits (the same
    // shape the server's `personnel_record` read accepts).
    member: { re: /^[1-9][0-9]{0,9}$/, normalise: (s) => s },
    // `eam_messages.id` is a uuid (lib/eam.ts EAM_ID_RE), compared lower-case.
    eam: UUID_ID,
    // `operations.id` is a uuid.
    operation: UUID_ID,
    // `user_ships.id` is a positive integer (the `fleet_hull` read's own shape check).
    hull: { re: /^[1-9][0-9]{0,9}$/, normalise: (s) => s },
    // `fleet_diagrams.id` is a uuid, compared lower-case; or `command` (the live chain) or `berth` (a berth map, with
    // `site=`). parseAddress turns the three, with `as=` and `site=`, into one key (diagramKeyOf).
    diagram: { re: /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|command|berth)$/i, normalise: (s) => s.toLowerCase() },
    // `intel_subjects.id` is a uuid, compared lower-case.
    subject: UUID_ID,
    // `units.id` is a positive integer (the `unit_page` read's own shape check).
    unit: { re: /^[1-9][0-9]{0,9}$/, normalise: (s) => s },
    // `hr_applications.id` is a uuid, compared lower-case; or a withheld row's opaque handle (`h1_` + base64url,
    // lib/peopleOpsReads.ts CASE_HANDLE_RE), which is case-sensitive and kept as written (the server opens it).
    case: {
        re: /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|h1_[A-Za-z0-9_-]{40,400})$/,
        normalise: (s) => (UUID_ID.re.test(s) ? s.toLowerCase() : s),
    },
    // `org_events.id` is a uuid (047), compared lower-case.
    event: UUID_ID,
    // `wiki_pages.id` is a uuid, compared lower-case.
    page: UUID_ID,
};

/** A wiki page's section, by its heading id (lib/wiki/linkNode.ts WIKI_HEADING_ID_PATTERN; `h<n>` when unsaved). */
export const WIKI_SECTION_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
/**
 * The Wiki module's sections (lib/moduleNav.ts WIKI_NAV): Home is the bare `?view=wiki`, Wanted is
 * `?view=wiki&tab=wanted`, Tools `?view=wiki&tab=tools`. Only with `view: 'wiki'` and no page.
 */
export const WIKI_TABS = ['home', 'wanted', 'tools'] as const;
export type WikiTab = typeof WIKI_TABS[number];
export const isWikiTab = (v: unknown): v is WikiTab => typeof v === 'string' && (WIKI_TABS as readonly string[]).includes(v);

export const isEntityKind = (k: string): k is EntityKind => Object.prototype.hasOwnProperty.call(ENTITY_VIEWS, k);

/**
 * Where a `member` address lands. The member's own id is their own surface (`me`, which every
 * member may open); anyone else's is `member-record`, behind that view's gate and the server's.
 * Null for an id the shape check would refuse or one past the safe-integer range.
 */
export type MemberAddressTarget = { kind: 'self' } | { kind: 'member'; id: number };
export function memberAddressTarget(id: string, selfId: number | null | undefined): MemberAddressTarget | null {
    if (!ENTITY_ID.member.re.test(id)) return null;
    const n = Number(id);
    if (!Number.isSafeInteger(n)) return null;
    return selfId != null && n === selfId ? { kind: 'self' } : { kind: 'member', id: n };
}

/**
 * A bare `member-record` names no member, so it is the viewer's own record: the `me` surface on its
 * Record tab (NavigationContext reads it the same way). A link or an address carrying it is gated as
 * `me` (every member, never a Client), not as the roster's `member-record`: that gate would refuse
 * a member on a custom role without the roster their OWN record. Bulk and multi-recipient notices
 * link the bare key.
 */
export const viewForLink = (view: string): string => (view === ENTITY_VIEWS.member ? 'me' : view);

/**
 * Parse `location.search` (with or without the leading `?`) into an Address. Anything
 * that fails the shape checks is dropped silently — an address is a hint, never an error.
 * When both a view and an entity are present the entity's own view wins, because the
 * entity is what the link was for.
 */
export function parseAddress(search: string): Address {
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const out: Address = {};

    for (const kind of Object.keys(ENTITY_VIEWS) as EntityKind[]) {
        // On a Government address `case=` is a court case (Government's own record), never People Ops' case entity.
        if (kind === 'case' && params.get('view') === 'government') continue;
        // On an Academy address `member=` is a training record (the Academy's own record), never the member entity.
        if (kind === 'member' && params.get('view') === ACADEMY_VIEW) continue;
        // On an Alliances address `request=` is an alliance request (Alliances' own record), never a service request.
        if (kind === 'request' && params.get('view') === ALLIANCES_VIEW) continue;
        // `page=` names a wiki page only on a Wiki address (or one naming no view).
        if (kind === 'page' && params.get('view') !== null && params.get('view') !== ENTITY_VIEWS.page) continue;
        // On a Fleet address `unit=` is the Hulls list's unit filter, never the unit's page.
        if (kind === 'unit' && params.get('view') === ENTITY_VIEWS.hull) continue;
        const raw = params.get(kind);
        const shape = ENTITY_ID[kind];
        if (raw && shape.re.test(raw)) {
            out.entity = { kind, id: shape.normalise(raw) };
            break; // one record per address; the first declared kind wins
        }
    }

    // A diagram address is one key (diagramTargetOf): its reading, or a berth map's site; a berth map with no site is
    // no record (the view alone).
    if (out.entity?.kind === 'diagram') {
        const id = out.entity.id;
        const site = params.get('site');
        const as = params.get('as');
        const key = id === 'command' ? 'command'
            : id === 'berth' ? (site !== null && SITE_ID_RE.test(site) ? `berth:${site}` : null)
                : (isDiagramReading(as) && as !== 'formation' ? `${id}:${as}` : id);
        if (key === null) { delete out.entity; out.view = ENTITY_VIEWS.diagram; }
        else out.entity = { kind: 'diagram', id: key };
    }

    const view = params.get('view');
    if (out.entity) {
        out.view = ENTITY_VIEWS[out.entity.kind];
        if (out.entity.kind === 'operation' && view === OPERATION_SETTLE_VIEW) {
            out.view = OPERATION_SETTLE_VIEW;
            out.opSettle = true;
        } else if (out.entity.kind === 'operation') {
            const tab = params.get('tab');
            const opTab = isOpTab(tab) ? tab : opTabFromLegacyPhase(params.get('phase'));
            if (opTab) out.opTab = opTab;
        }
        if (out.entity.kind === 'unit') {
            const tab = params.get('tab');
            if (isUnitTab(tab) && tab !== 'overview') out.unitTab = tab;
        }
        if (out.entity.kind === 'member') {
            const recordTab = recordTabOf(params.get('tab'));
            if (recordTab) out.recordTab = recordTab;
        }
        if (out.entity.kind === 'subject') {
            const tab = params.get('tab');
            if (isIntelSubjectTab(tab) && tab !== 'assessment') out.intelTab = tab;
        }
        if (out.entity.kind === 'page') {
            const section = params.get('section');
            if (section !== null && WIKI_SECTION_RE.test(section)) out.wikiSection = section;
        }
    } else if (view && VIEW_RE.test(view)) {
        // A bare `member-record` is the viewer's own record (viewForLink); only `me` itself reads a tab.
        out.view = viewForLink(view);
        const tab = params.get('tab');
        if (view === 'me') {
            const meTab = meTabOf(tab);
            if (meTab) out.tab = meTab;
        }
        // An ask's answer opens Arrange on the member home once (lib/homeArrange.ts); never written back.
        if (view === 'dashboard' && params.get('arrange') === '1') out.arrange = true;
        if (view === 'admin') {
            const page = params.get('page');
            const retired = isRetiredConsolePageId(page) ? RETIRED_CONSOLE_PAGES[page] : undefined;
            if (retired) {
                // An old console page reads as where it went (its section, when the old page had one).
                const item = params.get('item');
                const own = item !== null && retired.items && Object.prototype.hasOwnProperty.call(retired.items, item) ? retired.items[item] : undefined;
                const pages = own ?? retired.pages;
                if (retired.view) out.view = retired.view;
                else if (pages && pages.length > 0) {
                    out.page = pages[0];
                    if (pages.length > 1) out.pageFallbacks = pages.slice(1);
                    out.consoleRetired = true;
                }
            } else if (isConsolePageId(page)) {
                out.page = page;
                const item = params.get('item');
                if (isConsoleItem(item)) {
                    out.item = item;
                    // The console's record page carries the record's tab beside the member.
                    const recordTab = isConsoleRecordItem(page, item) ? recordTabOf(tab) : undefined;
                    if (recordTab) out.recordTab = recordTab;
                }
            }
        }
        if (view === 'finances') {
            const page = params.get('page');
            if (isFinancePage(page)) {
                out.financePage = page;
                const entry = params.get('entry');
                if (page === 'ledger' && isFinanceEntryId(entry)) out.entry = entry.toLowerCase();
                const q = page === 'ledger' ? financeSearchOf(params.get('q')) : null;
                if (q !== null) out.financeSearch = q;
                const who = params.get('who');
                if (page === 'member' && who && QM_ID_RE.test(who)) out.financeWho = Number(who);
            }
            const statement = params.get('statement');
            if ((page === null || page === 'treasury') && isFinanceEntryId(statement)) {
                out.financePage = 'treasury';
                out.financeStatement = statement.toLowerCase();
            }
        }
        if (view === 'fleet') {
            const page = params.get('page');
            const tab = params.get('tab');
            // page=maintenance is Maintenance (bare, or any other tab: Repairs); a link carrying state= and none of
            // Maintenance's tabs is an old needs-work link and still lands on the alias (Hulls' needs-work list).
            const maintenance = page === 'maintenance' && (tab === 'repairs' || tab === 'loans' || tab === 'cover' || !params.has('state'));
            const alias = page && !maintenance ? FLEET_ALIASES[page] : undefined;
            if (maintenance) out.fleetPage = 'maintenance';
            else if (isFleetPage(page) && !alias) out.fleetPage = page;
            else if (alias) out.fleetPage = alias.page;
            if (out.fleetPage !== undefined && FLEET_QUERY_PAGES.includes(out.fleetPage)) {
                const query = fleetQueryOn(out.fleetPage, { ...parseFleetQuery(params), ...(alias?.query ?? {}) });
                if (Object.keys(query).length > 0) out.fleetQuery = query;
            }
        }
        if (view === 'intel') {
            const parsed = parseIntelAddress(params);
            if (parsed.intelPage !== undefined) out.intelPage = parsed.intelPage;
            if (parsed.intelHas !== undefined) out.intelHas = parsed.intelHas;
            if (parsed.intelPlace !== undefined) out.intelPlace = parsed.intelPlace;
            if (parsed.intelBulletinsTab !== undefined) out.intelBulletinsTab = parsed.intelBulletinsTab;
            if (parsed.intelLegacy) out.intelLegacy = true;
        }
        // Caution Notes is the Intelligence Index with the advisory filter now (replaced, never history).
        if (view === LEGACY_WARRANTS_VIEW) {
            out.view = 'intel';
            out.intelPage = 'index';
            out.intelHas = 'advisory';
            out.intelLegacy = true;
        }
        // People Ops' page and tab; the HR hub and the five state-only case-file views are its landing now (replaced,
        // never history).
        if (view === PEOPLE_OPS_VIEW) {
            const { peopleOpsMoved, ...po } = parsePeopleOpsAddress(params);
            Object.assign(out, po);
            // A tab that moved page is a correction to its new place (replaced, never history).
            if (peopleOpsMoved) out.peopleOpsLegacy = peopleOpsMoved;
        }
        if (view === LEGACY_HR_VIEW || LEGACY_HR_CASE_VIEWS.includes(view)) {
            out.view = PEOPLE_OPS_VIEW;
            out.peopleOpsLegacy = view;
        }
        // The Academy's page or record; an old tab word is its page (replaced, never history).
        if (view === ACADEMY_VIEW) Object.assign(out, parseAcademyAddress(params));
        // The Marketplace's page or record; a v15 tab word is its page, and the old listing view key is Listings or the listing
        // it names (replaced, never history).
        if (view === MARKETPLACE_VIEW) Object.assign(out, parseMarketplaceAddress(params));
        if (view === LEGACY_MARKETPLACE_LISTING_VIEW) {
            Object.assign(out, { marketplacePage: 'listings' as const }, parseMarketplaceAddress(params));
            out.view = MARKETPLACE_VIEW;
            out.marketplaceLegacy = true;
        }
        // Alliances' page or record; a v15 tab word is its page (replaced, never history).
        if (view === ALLIANCES_VIEW) Object.assign(out, parseAllianceAddress(params));
        if (view === 'government') {
            const parsed = parseGovernmentAddress(params);
            if (parsed.govPage !== undefined) out.govPage = parsed.govPage;
            if (parsed.govRecord !== undefined) out.govRecord = parsed.govRecord;
            if (parsed.govForm !== undefined) out.govForm = parsed.govForm;
            if (parsed.govLegacy) out.govLegacy = true;
        }
        // The Wiki's section (Home is the bare view).
        if (view === ENTITY_VIEWS.page && isWikiTab(tab) && tab !== 'home') out.wikiTab = tab;
        // v16 Events EB: Operations' Events tab; the board is the bare view.
        if (view === 'operations' && isOpsTab(tab) && tab !== 'board') out.opsTab = tab;
        // Dispatch's MDT and Service requests' state tab; the CAD and Open are the bare views.
        if (view === 'dispatch' && isDispatchTab(tab) && tab !== 'cad') out.dispatchTab = tab;
        // The emergency messages are the bare view.
        if (view === 'broadcasts' && isBroadcastsTab(tab) && tab !== 'eam') out.broadcastsTab = tab;
        if (view === 'requests' && isRequestsTab(tab) && tab !== 'open') out.requestsTab = tab;
        // The roster's tab and the week it shows; the Roster itself is the bare view.
        if (view === 'roster' && isRosterTab(tab) && tab !== 'roster') {
            out.rosterTab = tab;
            const week = params.get('week');
            if (isRosterWeek(week)) out.rosterWeek = week;
        }
        // An id, never anything else (the page reads it through its own gated subset; one 404 for the rest).
        const qmId = (raw: string | null): number | undefined => (raw && QM_ID_RE.test(raw) ? Number(raw) : undefined);
        if (view === 'quartermaster') {
            const place = qmId(params.get('place'));
            if (place !== undefined) out.qmPlace = place;
        }
        if (view === 'quartermaster-record') {
            const holder = qmId(params.get('holder'));
            if (holder !== undefined) out.holder = holder;
        }
        // The store's item, an id of its view's shape.
        if (isStoreItemView(view)) {
            const item = storeItemOf(view, params.get(storeItemParam(view)));
            if (item !== null) out.storeItem = item;
        }
        // The scope, the week and the day, each only when it is one the page draws.
        if (view === WEEK_VIEW) {
            const scope = weekScopeOf(params.get('scope'));
            if (scope !== null) out.weekScope = scope;
            const offset = weekOffsetOf(params.get('week'));
            if (offset !== null) out.weekOffset = offset;
            const day = params.get('day');
            if (isWeekDay(day)) out.weekDay = day;
        }
    }
    return out;
}

/**
 * The view a notification link would open (hooks/useOpenNotificationLink.ts), worked out without
 * opening it or fetching anything, so a surface can leave out a link the view gate would refuse
 * instead of offering it and then saying no (types.ts `ReleaseNotice.link`). It follows the opener
 * branch by branch.
 *   - a view key: `viewForLink` (a bare `member-record` is the viewer's own record, `me`);
 *   - an address with no record in it: its view (`parseAddress` has applied `viewForLink`); none: null;
 *   - a `member`: `me` for the viewer's own id, `member-record` for anyone else, null for an id the
 *     shape check refuses;
 *   - a `request`: `request-detail`, which the requests list owns (the same gate);
 *   - an `eam`: null. The EAM resolver decides on a live read (the takeover, the card or Broadcasts),
 *     so there is no one view to gate on, and a surface that must not click-then-refuse offers nothing;
 *   - anything that is not a notification link: null.
 * The answer is for `canOpenView` (lib/viewGates.ts); null means "offer nothing".
 */
export function linkTargetView(link: string | null | undefined, selfId: number | null | undefined): string | null {
    if (!isNotificationLink(link)) return null;
    if (!link.startsWith('?')) return viewForLink(link);
    const address = parseAddress(link);
    if (!address.entity) return address.view ?? null;
    const { kind, id } = address.entity;
    if (kind === 'member') {
        const target = memberAddressTarget(id, selfId);
        if (!target) return null;
        return target.kind === 'self' ? 'me' : ENTITY_VIEWS.member;
    }
    if (kind === 'request') return ENTITY_VIEWS.request;
    // An operation opens on its detail view, which the Operations destination owns (the same gate).
    if (kind === 'operation') return ENTITY_VIEWS.operation;
    // A hull opens on the Fleet view, behind its gate (the record's own 404 is the read's).
    if (kind === 'hull') return ENTITY_VIEWS.hull;
    // A diagram opens on the Fleet view, behind its gate (the record's own 404 is the read's).
    if (kind === 'diagram') return ENTITY_VIEWS.diagram;
    // A subject opens on Intelligence, behind its gate (the file's own 404 is the read's).
    if (kind === 'subject') return ENTITY_VIEWS.subject;
    // A unit opens on its page, behind the org chart's gate (the page's own 404 is the read's).
    if (kind === 'unit') return ENTITY_VIEWS.unit;
    // A case opens on People Ops, behind its gate (the file's own 404 is the read's).
    if (kind === 'case') return ENTITY_VIEWS.case;
    // An event opens on its page, behind the Operations gate (the page's own 404 is the read's).
    if (kind === 'event') return ENTITY_VIEWS.event;
    // A wiki page opens on the Wiki, behind its gate (the page's own 404 is the read's).
    if (kind === 'page') return ENTITY_VIEWS.page;
    return null;
}

/**
 * A pathname we will write back. `//host/x` is scheme-relative — a URL parser resolves
 * it to ANOTHER ORIGIN, and `history.replaceState` throws a SecurityError on it, which
 * inside an effect would unmount the authed tree. The SPA catch-all serves such a path
 * (no dot in it), so a crafted link could reach here; it is normalised to `/`.
 */
const safePathname = (pathname: string): string => (pathname === '' || /^\/(?!\/)/.test(pathname) ? pathname : '/');

/**
 * Render an Address back onto a path. Only our own params are ever written (the view, an
 * entity, and a record's or `me`'s tab); anything else that was in the query (an OAuth `code`, a
 * cache-buster) is not carried.
 */
export function formatAddress(pathname: string, address: Address): string {
    pathname = safePathname(pathname);
    const params = new URLSearchParams();
    if (address.entity) {
        const settle = address.entity.kind === 'operation' && address.opSettle === true;
        params.set('view', settle ? OPERATION_SETTLE_VIEW : ENTITY_VIEWS[address.entity.kind]);
        const target = address.entity.kind === 'diagram' ? diagramTargetOf(address.entity.id) : null;
        if (target?.kind === 'stored') {
            params.set('diagram', target.id);
            if (target.as !== 'formation') params.set('as', target.as);
        } else if (target?.kind === 'berth') {
            params.set('diagram', 'berth');
            params.set('site', String(target.site));
        } else params.set(address.entity.kind, address.entity.id);
        if (address.entity.kind === 'operation' && !settle && isOpTab(address.opTab)) params.set('tab', address.opTab);
        if (address.entity.kind === 'unit' && isUnitTab(address.unitTab) && address.unitTab !== 'overview') params.set('tab', address.unitTab);
        if (address.entity.kind === 'member' && isRecordTab(address.recordTab) && address.recordTab !== 'record') params.set('tab', address.recordTab);
        if (address.entity.kind === 'subject' && isIntelSubjectTab(address.intelTab) && address.intelTab !== 'assessment') params.set('tab', address.intelTab);
        if (address.entity.kind === 'page' && typeof address.wikiSection === 'string' && WIKI_SECTION_RE.test(address.wikiSection)) params.set('section', address.wikiSection);
    } else if (address.view && VIEW_RE.test(address.view)) {
        params.set('view', address.view);
        if (address.view === 'me' && isMeTab(address.tab) && address.tab !== 'record') params.set('tab', address.tab);
        if (address.view === 'admin' && isConsolePageId(address.page)) {
            const item = isConsoleItem(address.item) ? address.item : undefined;
            if (address.page !== 'home' || item !== undefined) params.set('page', address.page);
            if (item !== undefined) params.set('item', item);
            if (isConsoleRecordItem(address.page, item) && isRecordTab(address.recordTab) && address.recordTab !== 'record') params.set('tab', address.recordTab);
        }
        if (address.view === 'finances' && isFinancePage(address.financePage)) {
            // Treasury is the default, so `?view=finances` IS the Treasury.
            if (address.financePage !== 'treasury') params.set('page', address.financePage);
            if (address.financePage === 'ledger' && isFinanceEntryId(address.entry)) params.set('entry', address.entry.toLowerCase());
            const q = address.financePage === 'ledger' ? financeSearchOf(address.financeSearch) : null;
            if (q !== null) params.set('q', q);
            if (address.financePage === 'member' && isQmId(address.financeWho)) params.set('who', String(address.financeWho));
            if (address.financePage === 'treasury' && isFinanceEntryId(address.financeStatement)) params.set('statement', address.financeStatement.toLowerCase());
        }
        // The bare `?view=fleet` is the landing; a named destination is written.
        if (address.view === 'fleet' && isFleetPage(address.fleetPage)) {
            params.set('page', address.fleetPage);
            writeFleetQuery(params, fleetQueryOn(address.fleetPage, address.fleetQuery));
        }
        if (address.view === 'government') writeGovernmentAddress(params, address.govPage, address.govRecord, address.govForm);
        if (address.view === 'intel') writeIntelAddress(params, address.intelPage, address.intelHas, address.intelPlace, address.intelBulletinsTab);
        if (address.view === PEOPLE_OPS_VIEW) writePeopleOpsAddress(params, address.peopleOpsPage, address.peopleOpsTab, address.peopleOpsUnitTab);
        if (address.view === ACADEMY_VIEW) writeAcademyAddress(params, address.academyPage, address.academyRecord);
        if (address.view === MARKETPLACE_VIEW) writeMarketplaceAddress(params, address.marketplacePage, address.marketplaceRecord);
        if (address.view === ALLIANCES_VIEW) writeAllianceAddress(params, address.alliancePage, address.allianceRecord);
        // The Wiki's section when it is not Home.
        if (address.view === ENTITY_VIEWS.page && isWikiTab(address.wikiTab) && address.wikiTab !== 'home') params.set('tab', address.wikiTab);
        // v16 Events EB: Operations' Events tab (the board is the bare view).
        if (address.view === 'operations' && isOpsTab(address.opsTab) && address.opsTab !== 'board') params.set('tab', address.opsTab);
        // Dispatch's MDT and Service requests' state tab (the CAD and Open are the bare views).
        if (address.view === 'dispatch' && isDispatchTab(address.dispatchTab) && address.dispatchTab !== 'cad') params.set('tab', address.dispatchTab);
        // Broadcasts' Notices tab (the emergency messages are the bare view).
        if (address.view === 'broadcasts' && isBroadcastsTab(address.broadcastsTab) && address.broadcastsTab !== 'eam') params.set('tab', address.broadcastsTab);
        if (address.view === 'requests' && isRequestsTab(address.requestsTab) && address.requestsTab !== 'open') params.set('tab', address.requestsTab);
        // The roster's Cover or Rota, and the week it shows when one is named.
        if (address.view === 'roster' && isRosterTab(address.rosterTab) && address.rosterTab !== 'roster') {
            params.set('tab', address.rosterTab);
            if (isRosterWeek(address.rosterWeek)) params.set('week', address.rosterWeek);
        }
        // The armoury's place and the Q-Record's member, when one is named.
        if (address.view === 'quartermaster' && isQmId(address.qmPlace)) params.set('place', String(address.qmPlace));
        if (address.view === 'quartermaster-record' && isQmId(address.holder)) params.set('holder', String(address.holder));
        // The item a store's page is open on, when one is named.
        if (isStoreItemView(address.view)) {
            const item = storeItemOf(address.view, address.storeItem);
            if (item !== null) params.set(storeItemParam(address.view), item);
        }
        // My unit or The org, a week other than this one, and the chosen day, each when named.
        if (address.view === WEEK_VIEW) {
            const scope = weekScopeOf(address.weekScope);
            if (scope !== null) params.set('scope', scope);
            const offset = weekOffsetOf(address.weekOffset);
            if (offset !== null) params.set('week', String(offset));
            if (isWeekDay(address.weekDay)) params.set('day', address.weekDay);
        }
    }
    const q = params.toString();
    return q ? `${pathname}?${q}` : pathname;
}

export const hasAddress = (a: Address): boolean => !!(a.view || a.entity);

/**
 * A deep link that needs a login loses its query on the way through Discord: the OAuth
 * callback lands on `/?code=…&state=…` and SessionContext strips the search entirely.
 * So the address is stashed in sessionStorage when login begins and taken back once,
 * after auth, by AddressableRecords. The stash holds only OUR query string (validated
 * again on the way out through parseAddress) — never a full URL, so it can never become
 * an open redirect. The one anchor it keeps beside the query is a changelog version's
 * (`?view=changelog#v15.5.0`, Copy link on a version's heading), checked both ways.
 */
export const PENDING_ADDRESS_KEY = 'v16_pending_address';

/** A changelog version's anchor (`#v16.0.0`): the only anchor a parked address keeps. */
const CHANGELOG_ANCHOR_RE = /^#v\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** The anchor a parked address keeps: a changelog version's on the changelog's own address, else none. */
const keptAnchor = (address: Address, hash: string): string =>
    address.view === 'changelog' && CHANGELOG_ANCHOR_RE.test(hash) ? hash : '';

/** A parked address read back: its query parsed again, and the anchor it kept checked again ('' for none). */
function readStash(raw: string): { address: Address; anchor: string } {
    const cut = raw.indexOf('#');
    const address = parseAddress(cut < 0 ? raw : raw.slice(0, cut));
    return { address, anchor: cut < 0 ? '' : keptAnchor(address, raw.slice(cut)) };
}

export function stashPendingAddress(search: string, hash = ''): void {
    const address = parseAddress(search);
    if (!hasAddress(address)) return;
    try {
        sessionStorage.setItem(PENDING_ADDRESS_KEY, formatAddress('', address) + keptAnchor(address, hash));
    } catch {
        // Private mode / blocked storage: the deep link simply does not survive the login.
    }
}

/**
 * The boot address, read without taking it: the live one, else the stash (the rule AddressableRecords applies). For what has to
 * know of it before that component does: the frame that holds Home back, and the start of its page's code.
 */
export function peekBootAddress(): Address {
    if (typeof window === 'undefined') return {};
    const live = parseAddress(window.location.search);
    if (hasAddress(live)) return live;
    try {
        const raw = sessionStorage.getItem(PENDING_ADDRESS_KEY);
        return raw === null ? {} : readStash(raw).address;
    } catch {
        return {};
    }
}

/** Read and clear the stash. Returns an empty Address when there is nothing (or garbage). */
export function takePendingAddress(): Address {
    return takePendingStash().address;
}

/** Read and clear the stash, with the changelog anchor it kept ('' for none). */
export function takePendingStash(): { address: Address; anchor: string } {
    try {
        const raw = sessionStorage.getItem(PENDING_ADDRESS_KEY);
        if (raw === null) return { address: {}, anchor: '' };
        sessionStorage.removeItem(PENDING_ADDRESS_KEY);
        return readStash(raw);
    } catch {
        return { address: {}, anchor: '' };
    }
}

let heldChangelogAnchor: string | null = null;

/** Hold a followed stash's changelog anchor for the page as it opens (AddressableRecords); anything else holds nothing. */
export function holdChangelogAnchor(hash: string): void {
    heldChangelogAnchor = CHANGELOG_ANCHOR_RE.test(hash) ? hash.slice(1) : null;
}

/** The changelog anchor held for the page, without its `#`, once: taking it clears it. */
export function takeHeldChangelogAnchor(): string | null {
    const anchor = heldChangelogAnchor;
    heldChangelogAnchor = null;
    return anchor;
}
