// =============================================================================
// The kinds a search looks in. IMPORT-FREE: the browser program and the server share it
// (tests/clientProgramBoundary.test.ts holds that it imports nothing).
// =============================================================================
// Every one of the 19 kinds is declared here with its band, its group and its two facts. A kind is SEARCHED only once its
// server adapter is registered (lib/db/search/registry.ts); a declared kind with no adapter is absent from every answer:
// no chip, no state.

/** The 19 kinds, in the order the page draws their groups. */
export const SEARCH_KINDS = [
    'member', 'request', 'operation', 'event', 'subject', 'report', 'advisory', 'case', 'wiki',
    'hull', 'stock', 'listing', 'contract', 'ledger', 'course', 'law', 'order', 'partner', 'blueprint',
] as const;
export type SearchKind = typeof SEARCH_KINDS[number];

export const isSearchKind = (v: unknown): v is SearchKind => typeof v === 'string' && (SEARCH_KINDS as readonly string[]).includes(v);

/**
 * The three calls a search makes (a slow band never holds another): `a` names, `b` text, `c` stores and money (the ledger
 * stays here, so its reads never hold a name).
 */
export const SEARCH_BANDS = ['a', 'b', 'c'] as const;
export type SearchBand = typeof SEARCH_BANDS[number];

/** The 18 groups a page draws: a subject and a report share Intelligence. */
export const SEARCH_GROUPS = [
    'people', 'requests', 'operations', 'events', 'intel', 'advisories', 'cases', 'wiki',
    'ships', 'stock', 'listings', 'contracts', 'ledger', 'courses', 'legislation', 'orders', 'alliances', 'blueprints',
] as const;
export type SearchGroup = typeof SEARCH_GROUPS[number];

export interface SearchKindSpec {
    readonly kind: SearchKind;
    readonly band: SearchBand;
    readonly group: SearchGroup;
    /** The module switches the kind sits behind (lib/modules.ts keys); none for a core kind. */
    readonly modules: readonly string[];
    /** `since:` and `before:` can narrow it: the row has a date it is ordered by. */
    readonly dated: boolean;
    /**
     * `@handle` narrows it: its row shows the member it involves to every viewer of the row, and its reader takes the leg in
     * SQL before the cut. A kind whose row hides that member, or whose leg is not built, is false and is not asked when `@`
     * resolves.
     */
    readonly involves: boolean;
    /** The lane that registers its adapter. */
    readonly lane: 'T1' | 'T2' | 'L5';
}

const spec = (kind: SearchKind, band: SearchBand, group: SearchGroup, module: string | readonly string[] | null, dated: boolean, involves: boolean, lane: 'T1' | 'T2' | 'L5'): SearchKindSpec =>
    Object.freeze({ kind, band, group, modules: Object.freeze(module === null ? [] : typeof module === 'string' ? [module] : [...module]), dated, involves, lane });

/** One row a kind. `Record<SearchKind, …>` fails the build without its row. */
export const SEARCH_KIND_SPECS: Readonly<Record<SearchKind, SearchKindSpec>> = Object.freeze({
    member: spec('member', 'a', 'people', null, false, false, 'T1'),
    request: spec('request', 'b', 'requests', null, true, true, 'T1'),
    operation: spec('operation', 'b', 'operations', 'operations', true, true, 'T1'),
    // An event (Operations › Events), behind the Operations switch, dated by its start; no `@` leg (its row names no member).
    event: spec('event', 'a', 'events', 'operations', true, false, 'L5'),
    subject: spec('subject', 'b', 'intel', 'intel', true, false, 'T1'),
    report: spec('report', 'b', 'intel', 'intel', true, false, 'T1'),
    advisory: spec('advisory', 'b', 'advisories', 'intel', true, false, 'T2'),
    case: spec('case', 'b', 'cases', 'hr', true, false, 'T2'),
    wiki: spec('wiki', 'b', 'wiki', 'wiki', false, false, 'T1'),
    hull: spec('hull', 'a', 'ships', 'fleet', false, false, 'T2'),
    stock: spec('stock', 'c', 'stock', ['warehouse', 'quartermaster'], false, false, 'T2'),
    listing: spec('listing', 'c', 'listings', 'marketplace', true, false, 'T2'),
    // A party reads its contracts with the Marketplace off (the exempt live work), so the kind sits under no switch.
    contract: spec('contract', 'c', 'contracts', null, true, true, 'T2'),
    ledger: spec('ledger', 'c', 'ledger', 'finances', true, false, 'T2'),
    course: spec('course', 'a', 'courses', 'academy', false, false, 'T2'),
    law: spec('law', 'a', 'legislation', 'government', true, false, 'T2'),
    order: spec('order', 'a', 'orders', 'government', true, true, 'T2'),
    partner: spec('partner', 'a', 'alliances', 'alliances', false, false, 'T2'),
    blueprint: spec('blueprint', 'a', 'blueprints', 'blueprints', false, true, 'T2'),
});

/**
 * The kinds read through two mirrors (two stores, or a read and its "else self"; lib/db/search/registry.ts
 * SearchPartsAdapter). Only such a group may answer `failed` carrying rows: one part did not answer and the other's rows
 * stand, drawn with the count as a floor.
 */
export const SEARCH_TWO_MIRROR_KINDS = ['stock', 'case'] as const satisfies readonly SearchKind[];
export type TwoMirrorKind = typeof SEARCH_TWO_MIRROR_KINDS[number];
export const isTwoMirrorKind = (k: unknown): k is TwoMirrorKind => typeof k === 'string' && (SEARCH_TWO_MIRROR_KINDS as readonly string[]).includes(k);

export const kindsInBand = (band: SearchBand): SearchKind[] => SEARCH_KINDS.filter((k) => SEARCH_KIND_SPECS[k].band === band);

/**
 * The kinds searched today, in page order. One list the two programs type against, so a kind is searched in all three
 * places or in none: the server's registry (lib/db/search/registry.ts) takes an adapter only for a kind named here and
 * null for every other, and the page's rows (components/views/search/rows) are a `Record<SearchedKind, …>`. The build then
 * fails until its adapter and its row both exist.
 */
export const SEARCHED_KINDS = [
    'member', 'request', 'operation', 'event', 'subject', 'report', 'advisory', 'case', 'wiki',
    'hull', 'stock', 'listing', 'contract', 'ledger', 'course', 'law', 'order', 'partner', 'blueprint',
] as const satisfies readonly SearchKind[];
export type SearchedKind = typeof SEARCHED_KINDS[number];

export const isSearchedKind = (v: unknown): v is SearchedKind => typeof v === 'string' && (SEARCHED_KINDS as readonly string[]).includes(v);

/** Hits a kind answers: 20, or 50 when the search asks one kind alone; one more is read to prove `truncated`. */
export const SEARCH_CAP = 20;
export const SEARCH_CAP_ONE_KIND = 50;

/**
 * Where a group looked: searched on the server; recent records only (the reader's own window was cut before the words); did
 * not answer (an error, the deadline, no slot); not switched on (the module is off for an org whose viewer would otherwise
 * read it).
 */
export const SEARCH_STATES = ['server', 'recent', 'failed', 'off'] as const;
export type SearchState = typeof SEARCH_STATES[number];

/** The five rungs, strongest first. */
export const SEARCH_RUNGS = [1, 2, 3, 4, 5] as const;
export type SearchRung = typeof SEARCH_RUNGS[number];

/** One row of a group, built field by field on the server. Never a total, never a withheld row. */
export interface SearchHit {
    id: string;
    kind: SearchKind;
    title: string;
    sub: string;
    /** The instant age orders by inside a rung, or null. */
    at: string | null;
    /** A view key or a 1c address (lib/notificationSpine.ts isNotificationLink): the record itself, never a front page. */
    link: string;
    rung: SearchRung;
    /** Why the row is where it is, in words. */
    why: string;
    /** The viewer's own record, changed in the last 30 days: the one nudge, inside its rung. */
    mine: boolean;
    status?: string;
    /** An id or a handle, drawn in the mono face. */
    mono?: string;
    snippet?: string;
    marks?: string[];
    places?: string[];
    /** A partner's record, inside its group. */
    ext?: boolean;
}

/**
 * One depot of a stock row, carried in the hit's `places` as one string each so the row can set the figure in bold and a
 * depot below its floor in the risk tone. The hit's `sub` says the same in words.
 */
export interface SearchDepot { place: string; figure: string; below: boolean }
const DEPOT_SEP = '\t';
export const searchDepotEntry = (d: SearchDepot): string => [d.place.replace(/\t/g, ' '), d.figure, ...(d.below ? ['below'] : [])].join(DEPOT_SEP);
export function searchDepotOf(entry: string): SearchDepot | null {
    const parts = entry.split(DEPOT_SEP);
    if (parts.length < 2 || parts.length > 3 || parts[0] === '' || parts[1] === '' || (parts.length === 3 && parts[2] !== 'below')) return null;
    return { place: parts[0], figure: parts[1], below: parts.length === 3 };
}
/** A depot in words, as a stock row's second line reads. */
export const searchDepotWords = (d: SearchDepot): string => `${d.place} ${d.figure}${d.below ? ', below its floor' : ''}`;

export interface SearchGroupAnswer {
    kind: SearchKind;
    state: SearchState;
    hits: SearchHit[];
    /** A further row this viewer may read matched (cap + 1, proved), never a count. */
    truncated: boolean;
    cap: number;
}

export interface SearchAnswer {
    groups: SearchGroupAnswer[];
    /** The words as the server searched them (the only echo of the term). */
    queryUsed: string;
}

// =============================================================================
// The re-check. Recents are held on the device as a kind and an id alone; when Jump to opens, one `search:global { recheck
// }` asks which of them this viewer may still open, each through its kind's own gates by id. A record the viewer may no
// longer open is absent, the answer byte-identical to the one for an id that never existed: no count, no reason, no
// sentence.
// =============================================================================

/** The most records one re-check asks about (a recents list holds eight). */
export const SEARCH_RECHECK_MAX = 8;

export const SEARCH_RECHECK_COUNT_WORDS = 'At most eight recent records can be checked at once.';
export const SEARCH_RECHECK_SHAPE_WORDS = 'A recent record could not be read. Clear your recents, then open the record again.';
export const SEARCH_RECHECK_KIND_WORDS = 'Recent records of this kind cannot be checked yet.';

/** `users.id` is `integer` (int4): a larger id is no member's, refused in words rather than failing the read. */
export const SEARCH_MEMBER_ID_MAX = 2_147_483_647;

/** Each searched kind's id as its record stores it; the accepted id normalised as the record compares it. */
export const SEARCH_ID_SHAPES: Readonly<Record<SearchedKind, { re: RegExp; normalise: (s: string) => string }>> = Object.freeze({
    // `users.id`: a positive integer, no sign, no leading zero, at most ten digits (and at most SEARCH_MEMBER_ID_MAX).
    member: { re: /^[1-9][0-9]{0,9}$/, normalise: (s: string) => s },
    // `SR-` and six base-36 characters, stored upper case.
    request: { re: /^SR-[A-Z0-9]{6}$/i, normalise: (s: string) => s.toUpperCase() },
    operation: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // `org_events.id`, a uuid (047), compared lower case.
    event: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    subject: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    report: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    wiki: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // An org hull's `user_ships.id` (a positive integer), or a model's member-owned hulls (`model-` and the catalogue id).
    hull: { re: /^(?:[1-9][0-9]{0,9}|model-[1-9][0-9]{0,9})$/, normalise: (s: string) => s },
    // `academy_courses.id`, a uuid.
    course: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // `marketplace_contracts.id`, a uuid.
    contract: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // `marketplace_listings.id`, a uuid.
    listing: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // `government_legislation.id` (a bill or an act), as `users.id`: a positive integer, at most SEARCH_MEMBER_ID_MAX.
    law: { re: /^[1-9][0-9]{0,9}$/, normalise: (s: string) => s },
    // `warrants.id` (an advisory).
    advisory: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // `treasury_ledger_entries.id`.
    ledger: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // `government_orders.id`.
    order: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // A store's item: `wh-` and a Warehouse commodity's id, `kit-` and an armoury catalogue row's, or `kit-line-` and the
    // lowest live line of a name a quartermaster typed (each an int4).
    stock: { re: /^(?:wh|kit|kit-line)-[1-9][0-9]{0,9}$/, normalise: (s: string) => s },
    // A case's id (`hr_applications.id`, a uuid): a case the board reads in full, or one of the viewer's own requests.
    case: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // A partner's org id (`organizations.id`, a uuid).
    partner: { re: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, normalise: (s: string) => s.toLowerCase() },
    // `blueprints.id`, as `users.id`: a positive integer, at most SEARCH_MEMBER_ID_MAX.
    blueprint: { re: /^[1-9][0-9]{0,9}$/, normalise: (s: string) => s },
});

export interface SearchRecheckItem { kind: SearchedKind; id: string }

/** One record a re-check found the viewer may still open, built field by field (what a recents row draws). */
export interface SearchRecord {
    kind: SearchedKind;
    id: string;
    title: string;
    sub: string;
    /** The record's own address, the same as its search hit's. */
    link: string;
    status?: string;
    mono?: string;
    /**
     * The re-check's wiki page and operation only: whether the record is classified, so the recents hold its title for a
     * report picture's net, or leave an open one alone. Absent: the device cannot tell (fail closed).
     */
    classified?: boolean;
}

export interface SearchRecheckAnswer {
    /** The records the viewer may still open, in the order asked. */
    records: SearchRecord[];
    /** Kinds whose check did not answer (an error, the deadline, no slot, a switch that could not be read): never drawn as gone. */
    failed: SearchedKind[];
}

/** One `{ kind, id }`, its id shape-checked for its kind and normalised; null for anything else. */
export function recheckItemOf(raw: unknown): SearchRecheckItem | 'unbuilt' | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const keys = Object.keys(raw);
    if (keys.length !== 2 || !keys.includes('kind') || !keys.includes('id')) return null;
    const { kind, id } = raw as { kind: unknown; id: unknown };
    if (typeof id !== 'string' || id.length > 64) return null;
    if (isSearchKind(kind) && !isSearchedKind(kind)) return 'unbuilt';
    if (!isSearchedKind(kind)) return null;
    const shape = SEARCH_ID_SHAPES[kind];
    if (!shape.re.test(id) || ((kind === 'member' || kind === 'law' || kind === 'blueprint') && Number(id) > SEARCH_MEMBER_ID_MAX)) return null;
    // A hull's and a model's ids are int4 too (`user_ships.id`, `platform_ships.id`).
    if (kind === 'hull' && Number(id.replace(/^model-/, '')) > SEARCH_MEMBER_ID_MAX) return null;
    // A stock item's ids are int4 too.
    if (kind === 'stock' && Number(id.replace(/^[a-z-]+-/, '')) > SEARCH_MEMBER_ID_MAX) return null;
    return { kind, id: shape.normalise(id) };
}

/** The re-check's payload: one to eight distinct `{ kind, id }`, each a searched kind with an id of its shape. */
export function parseRecheck(raw: unknown): { ok: true; items: SearchRecheckItem[] } | { ok: false; problem: string } {
    if (!Array.isArray(raw) || raw.length === 0) return { ok: false, problem: SEARCH_RECHECK_SHAPE_WORDS };
    if (raw.length > SEARCH_RECHECK_MAX) return { ok: false, problem: SEARCH_RECHECK_COUNT_WORDS };
    const items: SearchRecheckItem[] = [];
    const seen = new Set<string>();
    for (const r of raw) {
        const item = recheckItemOf(r);
        if (item === 'unbuilt') return { ok: false, problem: SEARCH_RECHECK_KIND_WORDS };
        if (item === null) return { ok: false, problem: SEARCH_RECHECK_SHAPE_WORDS };
        const key = `${item.kind}:${item.id}`;
        if (seen.has(key)) return { ok: false, problem: SEARCH_RECHECK_SHAPE_WORDS };
        seen.add(key);
        items.push(item);
    }
    return { ok: true, items };
}
