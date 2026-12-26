import type { SearchGroup, SearchHit } from '../../../lib/search/kinds';

// =============================================================================
// What each group is called and how it looks (a group wears its module's glyph and hue, the same glyph the sidebar gives
// the module, lib/navManifest.ts).
// =============================================================================

export interface GroupWords {
    /** The group's heading. */
    label: string;
    /** The chip's word (the kit CountedFilter). */
    chip: string;
    /** The module, as a sentence names it: "Intelligence is switched off". */
    module: string;
    /** What the group finds, as a sentence names it: "so subjects and reports are not searched". */
    things: string;
    icon: string;
    /** The module's hue on its glyph. */
    tone: string;
}

export const GROUP_WORDS: Readonly<Record<SearchGroup, GroupWords>> = Object.freeze({
    people: { label: 'People', chip: 'People', module: 'Personnel', things: 'members', icon: 'fa-users', tone: 'text-ok' },
    requests: { label: 'Service requests', chip: 'Requests', module: 'Service requests', things: 'requests', icon: 'fa-list-ul', tone: 'text-info' },
    operations: { label: 'Operations', chip: 'Operations', module: 'Operations', things: 'operations', icon: 'fa-sitemap', tone: 'text-warn' },
    events: { label: 'Events', chip: 'Events', module: 'Operations', things: 'events', icon: 'fa-calendar-day', tone: 'text-info' },
    intel: { label: 'Intelligence', chip: 'Intelligence', module: 'Intelligence', things: 'subjects and reports', icon: 'fa-eye', tone: 'text-alert' },
    advisories: { label: 'Advisories', chip: 'Advisories', module: 'Intelligence', things: 'advisories', icon: 'fa-triangle-exclamation', tone: 'text-alert' },
    cases: { label: 'People Ops cases', chip: 'Cases', module: 'People Ops', things: 'cases', icon: 'fa-people-group', tone: 'text-info' },
    wiki: { label: 'Wiki', chip: 'Wiki', module: 'The Wiki', things: 'pages', icon: 'fa-book', tone: 'text-accent' },
    ships: { label: 'Ships', chip: 'Ships', module: 'Fleet', things: 'hulls', icon: 'fa-rocket', tone: 'text-info' },
    stock: { label: 'Kit and stock', chip: 'Stock', module: 'Logistics', things: 'stock items', icon: 'fa-boxes-stacked', tone: 'text-warn' },
    listings: { label: 'Listings', chip: 'Listings', module: 'Marketplace', things: 'listings', icon: 'fa-store', tone: 'text-ok' },
    contracts: { label: 'Contracts', chip: 'Contracts', module: 'Marketplace', things: 'contracts', icon: 'fa-file-signature', tone: 'text-ok' },
    ledger: { label: 'Ledger', chip: 'Ledger', module: 'Finances', things: 'ledger lines', icon: 'fa-vault', tone: 'text-ok' },
    courses: { label: 'Courses', chip: 'Courses', module: 'Academy', things: 'courses', icon: 'fa-graduation-cap', tone: 'text-info' },
    legislation: { label: 'Legislation', chip: 'Legislation', module: 'Government', things: 'statutes and bills', icon: 'fa-landmark', tone: 'text-warn' },
    orders: { label: 'Standing orders', chip: 'Orders', module: 'Government', things: 'orders', icon: 'fa-gavel', tone: 'text-warn' },
    alliances: { label: 'Alliances', chip: 'Alliances', module: 'Alliances', things: 'partners', icon: 'fa-handshake', tone: 'text-info' },
    blueprints: { label: 'Blueprints', chip: 'Blueprints', module: 'Blueprints', things: 'blueprints', icon: 'fa-scroll', tone: 'text-info' },
});

/** "Wiki and stock", "People, requests and the wiki": a list in words. */
export function listWords(words: readonly string[]): string {
    if (words.length <= 1) return words[0] ?? '';
    return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

export const resultWords = (n: number, more = false): string => `${n}${more ? '+' : ''} ${n === 1 && !more ? 'result' : 'results'}`;
export const typeWords = (n: number): string => `${n} ${n === 1 ? 'type' : 'types'}`;

/** A result row's height and the group line above a group's rows (GroupProvenance's min-h-9). */
export const SEARCH_ROW_PX = 66;
/** A row on a phone: SearchRow's h-14. */
export const SEARCH_ROW_PHONE_PX = 56;
export const SEARCH_HEAD_PX = 36;

/** A row's key across the page: kinds share no ids, so the kind leads. */
export const hitKey = (hit: SearchHit): string => `${hit.kind}:${hit.id}`;

/** A request's state in the words the board uses. */
export function requestStatusWords(status: string | undefined): string | null {
    switch (status) {
        case undefined: return null;
        case 'Submitted': return 'Queued';
        case 'Triaged': return 'Triaged';
        case 'Accepted': return 'Accepted';
        case 'In-Progress': return 'In progress';
        case 'Success': return 'Completed';
        case 'Failed': return 'Failed';
        case 'Cancelled': return 'Cancelled';
        case 'Refused': return 'Declined';
        default: return 'Closed';
    }
}
