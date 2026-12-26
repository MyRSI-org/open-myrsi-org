/**
 * The console's words and glyphs — what the rail, the home's area cards, the index pages and ⌘K draw for
 * each area and page. The registry (lib/adminConsole/pages.ts) owns ids, gates and labels; this file only
 * dresses them. Kinds are told apart by glyph and words (the Baseline's one colour for kinds): nothing
 * here carries a colour.
 *
 * Pure: no React, no context, so the tests and every console part read the same table.
 */
import { CONSOLE_AREAS, CONSOLE_PAGES, areaPages, consolePage, placeOf, type ConsoleAreaId, type ConsolePageId } from '../../../../../lib/adminConsole/pages';

export interface AreaDress {
    /** fa- class without the family prefix. */
    readonly icon: string;
    /** The card's one line (1b): what the area is for. */
    readonly purpose: string;
}

/** 1b's glyphs and lines; Modules in the same register. */
export const AREA_DRESS: Readonly<Record<ConsoleAreaId, AreaDress>> = Object.freeze({
    people: { icon: 'fa-users', purpose: 'Who is in the org, and who is locked out' },
    structure: { icon: 'fa-sitemap', purpose: 'The shape of the org and who can do what' },
    modules: { icon: 'fa-toggle-on', purpose: 'What this org runs' },
    connections: { icon: 'fa-plug', purpose: 'Services this org talks to, and the links members use' },
    public: { icon: 'fa-eye', purpose: 'What strangers and clients see' },
    platform: { icon: 'fa-cube', purpose: 'Capacity, service types, the data itself and the audit log' },
});

export interface PageDress {
    readonly icon: string;
    /** One sentence for an index row and ⌘K (what the page is for). */
    readonly sentence: string;
}

export const PAGE_DRESS: Readonly<Record<ConsolePageId, PageDress>> = Object.freeze({
    home: { icon: 'fa-house', sentence: 'What needs you, and each area you hold.' },
    'people.members': { icon: 'fa-users', sentence: 'Everyone with a service record.' },
    'people.clients': { icon: 'fa-address-book', sentence: 'Everyone who files requests with the org.' },
    'people.bans': { icon: 'fa-gavel', sentence: 'Who is locked out, and the appeals waiting.' },
    'people.sets': { icon: 'fa-key', sentence: 'What each permission set lets its holders do.' },
    'people-asks': { icon: 'fa-hand', sentence: 'Members asking for something they cannot open, and why.' },
    'people.recruiting': { icon: 'fa-filter', sentence: 'How someone becomes a member: the stages, sponsorship and the wait after a decline.' },
    'people.onboarding': { icon: 'fa-hourglass-half', sentence: 'Probation, the new member’s checklist, and how each kind of case starts.' },
    'people.protocols': { icon: 'fa-clipboard-question', sentence: 'The questions an interview is run from.' },
    structure: { icon: 'fa-sitemap', sentence: 'Units, ranks, positions and the vocabulary the org runs on.' },
    'structure.units': { icon: 'fa-people-group', sentence: 'Where people sit.' },
    // Structure's glyphs are 2a's: the ribbon for ranks, the card for positions, the shielded member for
    // classification, the seal for credentials.
    'structure.ranks': { icon: 'fa-award', sentence: 'How senior someone is, as one ordered ladder.' },
    'structure.positions': { icon: 'fa-id-badge', sentence: 'The job someone does, and what it asks for.' },
    'structure.classification': { icon: 'fa-user-shield', sentence: 'Your names for the six clearance levels, and the markers.' },
    'structure.credentials': { icon: 'fa-certificate', sentence: 'Certifications, commendations and specialisations.' },
    'structure.government': { icon: 'fa-landmark', sentence: 'Branches, offices and elections.' },
    'structure.office_grants': { icon: 'fa-key', sentence: 'The permissions an office gives whoever holds it, while they hold it.' },
    modules: { icon: 'fa-toggle-on', sentence: 'Switch on what your org does.' },
    connections: { icon: 'fa-plug', sentence: 'What this org is connected to, and whether it is working.' },
    'connections.discord': { icon: 'fa-comments', sentence: 'Where alerts are posted, and how roles map.' },
    'connections.radio': { icon: 'fa-walkie-talkie', sentence: 'The voice server the org talks on.' },
    'connections.ai': { icon: 'fa-microchip', sentence: 'Whether AI is on, and the model it uses.' },
    'connections.intel': { icon: 'fa-key', sentence: 'Partner feeds this org reads, and the keys partners read yours with.' },
    'connections.links': { icon: 'fa-toolbox', sentence: 'The outside tools your members use.' },
    'connections.status': { icon: 'fa-signal', sentence: 'Each part of MyRSI as your members meet it, and what to do while one is down.' },
    'public.name': { icon: 'fa-signature', sentence: 'Who the org is, set once for everyone who meets it: name, logo, banner, About, tags, links and colour.' },
    'public.page': { icon: 'fa-globe', sentence: 'What anyone with the address sees before they sign in.' },
    'public.legal': { icon: 'fa-scale-balanced', sentence: 'What clients see: your Terms of Service and the Discord invite they are sent to.' },
    'public.sounds': { icon: 'fa-volume-high', sentence: 'What members hear: the sounds the app plays, emergency messages included.' },
    'public.preview': { icon: 'fa-link', sentence: 'How a shared link to your page looks, and the icons browsers show.' },
    'platform.capacity': { icon: 'fa-users-viewfinder', sentence: 'How many members and clients there are.' },
    'platform.servicetypes': { icon: 'fa-list-check', sentence: 'The kinds of request clients and members can file.' },
    'platform.data': { icon: 'fa-database', sentence: 'Take a copy, fetch the lists of the game, or delete old records.' },
    'platform.support': { icon: 'fa-inbox', sentence: 'What members reported, and your answer.' },
    'platform.audit': { icon: 'fa-clock-rotate-left', sentence: 'Every saved change to the console, signed and kept.' },
    analytics: { icon: 'fa-chart-column', sentence: 'How the org has been doing.' },
});

/** The rail's Home and Analytics glyphs (the two destinations outside the areas). */
export const HOME_ICON = PAGE_DRESS.home.icon;
export const ANALYTICS_ICON = PAGE_DRESS.analytics.icon;

const AREA_LABEL: ReadonlyMap<ConsoleAreaId, string> = new Map(CONSOLE_AREAS.map((a) => [a.id, a.label]));

/** An area's rail word. */
export const areaLabel = (area: ConsoleAreaId): string => AREA_LABEL.get(area) ?? area;

/**
 * The breadcrumb a page draws (1m "PLATFORM › MODULES", 2a "CONSOLE › STRUCTURE"): the area, then the
 * page, a repeated word said once — the same words as `placeOf`, without the nav label.
 */
export function crumbsOf(page: ConsolePageId): string[] {
    const parts = placeOf(page).split(' › ');
    parts.shift();
    return parts.length === 0 ? ['Console'] : parts.length === 1 ? ['Console', parts[0]] : parts;
}

/** A page's title: the registry label. */
export const pageLabel = (page: ConsolePageId): string => consolePage(page).label;

/**
 * The tabs that open a second group on their area's row, after a hairline: Branding's Identity, then one tab per
 * audience; People's who-is-who pages, then People Ops' setup.
 */
export const TAB_GROUP_STARTS: ReadonlySet<ConsolePageId> = new Set<ConsolePageId>(['public.page', 'people.recruiting']);

/** A page's word on its area's tab row: the index page is the area's Overview, every other page its own title. */
export const tabLabel = (page: ConsolePageId): string => (consolePage(page).index === true ? 'Overview' : pageLabel(page));

/**
 * The pages an area's tab row lists for this viewer, in registry order (inside one, its pages are its tabs). Only
 * the pages the viewer opens (hidden, never greyed). The index (Overview) is a tab only beside two or more pages:
 * an overview of one page is a click for nothing, and the rail lands on that page anyway.
 */
export function areaTabs(area: ConsoleAreaId, canOpen: (page: ConsolePageId) => boolean): ConsolePageId[] {
    const open = areaPages(area).filter((p) => canOpen(p.id)).map((p) => p.id);
    const index = areaIndexPage(area);
    return open.length > 1 && index !== null && canOpen(index) ? [index, ...open] : open;
}

/** An area's index page (Structure, Connections), or null for an area without one. */
export function areaIndexPage(area: ConsoleAreaId): ConsolePageId | null {
    return CONSOLE_PAGES.find((p) => p.area === area && p.index === true)?.id ?? null;
}

/**
 * Where an area's rail row goes: its index page when the viewer opens more than one page of the area (an index
 * of one row is a click for nothing — 1c's comms officer goes straight to Discord), else the one page they open;
 * null when the viewer opens none of it.
 */
export function areaLanding(area: ConsoleAreaId, canOpen: (page: ConsolePageId) => boolean): ConsolePageId | null {
    const open = areaPages(area).filter((p) => canOpen(p.id));
    if (open.length === 0) return null;
    const index = areaIndexPage(area);
    if (open.length > 1 && index !== null && canOpen(index)) return index;
    return open[0].id;
}

/** "Good morning" / "Good afternoon" / "Good evening" by the viewer's own clock. */
export function partOfDay(hour: number): 'morning' | 'afternoon' | 'evening' {
    if (hour >= 5 && hour < 12) return 'morning';
    if (hour >= 12 && hour < 18) return 'afternoon';
    return 'evening';
}

/** A member's first word, for a greeting ("Jim Halloran" → "Jim"; a handle stays whole). */
export function firstName(name: string | null | undefined): string {
    const trimmed = (name ?? '').trim();
    if (!trimmed) return 'there';
    return trimmed.split(/\s+/)[0];
}

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'] as const;

/**
 * 1c's headline for a viewer who holds part of the console: "Two things are yours, Ana". Counted in
 * areas, the rail's own unit; past seven it reads as digits (it never does: there are six).
 */
export function scopedHeadline(areas: number, name: string): string {
    const word = areas >= 0 && areas < NUMBER_WORDS.length ? NUMBER_WORDS[areas] : String(areas);
    return areas === 1 ? `${word} thing is yours, ${name}` : `${word} things are yours, ${name}`;
}

/** "a, b and c" — the plain list a sentence wants. */
export function inWords(items: readonly string[]): string {
    if (items.length <= 1) return items[0] ?? '';
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Grouped digits: "1,847". */
export const grouped = (n: number): string => n.toLocaleString('en-GB');

/** "1 person" / "3 people"; "1 member" / "3 members". */
export const people = (n: number): string => `${grouped(n)} ${n === 1 ? 'person' : 'people'}`;
export const membersWord = (n: number): string => `${grouped(n)} ${n === 1 ? 'member' : 'members'}`;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days between an instant and now; null for an unreadable instant. */
export function daysSince(at: string | null | undefined, nowMs: number): number | null {
    if (!at) return null;
    const t = Date.parse(at);
    if (!Number.isFinite(t)) return null;
    return Math.max(0, Math.floor((nowMs - t) / DAY_MS));
}

/** "today" / "1 day ago" / "6 days ago". */
export function daysAgo(days: number): string {
    if (days <= 0) return 'today';
    return days === 1 ? '1 day ago' : `${grouped(days)} days ago`;
}


/** The footnote's second sentence: how many OTHER people hold the permission. */
export function othersSentence(others: number | 'many'): string {
    if (others === 'many') return 'Many other people hold it.';
    if (others === 0) return 'Nobody else holds it.';
    if (others === 1) return 'One other person holds it.';
    return `${grouped(others)} other people hold it.`;
}
