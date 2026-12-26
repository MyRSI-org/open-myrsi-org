// =============================================================================
// The kinds a search reads, and what it never reads.
// =============================================================================
// Adding a kind: its row in lib/search/kinds.ts, `kinds/<kind>.ts` (its mirror, its two facts, its match columns and
// `read`), its line here, its row on the page, its fixture block in searchMatrix. A kind declared in kinds.ts with null
// here is absent from every answer. `searchGateParity` fails without the rest.

import type { SearchedKind, SearchHit, SearchKind, SearchRecord, TwoMirrorKind } from '../../search/kinds.js';
import type { User } from '../../../types.js';
import type { SearchMirror } from './gates.js';
import { memberAdapter } from './kinds/member.js';
import { requestAdapter } from './kinds/request.js';
import { operationAdapter } from './kinds/operation.js';
import { eventAdapter } from './kinds/event.js';
import { subjectAdapter } from './kinds/subject.js';
import { reportAdapter } from './kinds/report.js';
import { wikiAdapter } from './kinds/wiki.js';
import { hullAdapter } from './kinds/hull.js';
import { courseAdapter } from './kinds/course.js';
import { contractAdapter } from './kinds/contract.js';
import { listingAdapter } from './kinds/listing.js';
import { lawAdapter } from './kinds/law.js';
import { orderAdapter } from './kinds/order.js';
import { ledgerAdapter } from './kinds/ledger.js';
import { advisoryAdapter } from './kinds/advisory.js';
import { stockAdapter } from './kinds/stock.js';
import { blueprintAdapter } from './kinds/blueprint.js';
import { partnerAdapter } from './kinds/partner.js';
import { caseAdapter } from './kinds/case.js';

/**
 * What every adapter is handed. `since`/`before` reach only a reader that takes the window in SQL (`readsWindow`), any
 * other dated kind is read without them and narrowed in run.ts; `involves` reaches only a kind that declares it (run.ts).
 */
export interface SearchReadArgs {
    organizationId: string;
    /** The resolved acting member (payload.user): their role grants, office grants and clearance as it reads. */
    viewer: User;
    /** Lower case, as parsed: each must match (a quoted phrase is one). */
    words: readonly string[];
    since: string | null;
    before: string | null;
    involves: number | null;
    /** Hits the group shows; the adapter reads at least one more to prove `more`. */
    cap: number;
    /** "Show ended orders too". */
    ended: boolean;
    nowMs: number;
}

/** A kind's answer: rows this viewer may read, in the reader's order; `more` proves a further readable row matched. */
export interface SearchKindRead {
    rows: SearchHit[];
    more: boolean;
    /** `recent`: the viewer's own window was cut before the words. */
    state: 'server' | 'recent';
}

/** What a re-check hands an adapter: ids already shape-checked for its kind (lib/search/kinds.ts SEARCH_ID_SHAPES). */
export interface SearchRecheckArgs {
    organizationId: string;
    viewer: User;
    /** One to eight, distinct, normalised. */
    ids: readonly string[];
    nowMs: number;
}

/**
 * The recents' re-check: the records among these ids this viewer may still open, read through the kind's own row gate by
 * id (the same reader's gate as `read`). A record they may not open, another org's or none at all is simply absent; a read
 * must answer the same for each, so the answer is byte-identical. A failure throws (the kind is `failed`).
 */
export interface SearchRecheck {
    /** The most statements it holds at once (limits.ts). */
    readonly statements: number;
    read(args: SearchRecheckArgs): Promise<SearchRecord[]>;
}

export interface SearchAdapter {
    readonly kind: SearchKind;
    /** The read whose gates this kind's are (gates.ts). */
    readonly mirrors: SearchMirror;
    /** `since:`/`before:` narrow it (kinds.ts declares the same). */
    readonly dated: boolean;
    /** `@handle` narrows it (kinds.ts declares the same). */
    readonly involves: boolean;
    /** Its reader takes `since:`/`before:` in SQL before the cut; otherwise run.ts narrows its rows by their date. */
    readonly readsWindow?: true;
    /** The most statements it holds on the pool at once (limits.ts counts slots in statements). */
    readonly statements: number;
    /** The columns its words are matched on (the second rule: each reaches this viewer in the row). */
    readonly matches: readonly string[];
    read(args: SearchReadArgs): Promise<SearchKindRead>;
    readonly recheck: SearchRecheck;
}

/**
 * One part of a two-mirror kind (two stores, or a read and its "else self"), each with its own mirror, gated on its own
 * from the maps at call time (gates.ts gateParts), read in its own slots and inside its own deadline (run.ts). A viewer who
 * holds one part's gate reads that part only; a part switched off is left out with no word; a part that fails reads
 * `failed` for the group while the other part's rows stand (the group is never a confident empty, and its count over a
 * failed part is a floor).
 */
export interface SearchPart {
    /** Its name in the kind: a store (`warehouse`, `quartermaster`) or a scope (`board`, `self`). Unique within the kind. */
    readonly key: string;
    /** The read whose gates this part's are (gates.ts). */
    readonly mirrors: SearchMirror;
    /**
     * An "else" part: read only when the viewer holds no earlier part's gate (each earlier part absent for them), never beside a
     * part they hold. An earlier part they hold that is switched off or failed does not fall back to it.
     */
    readonly otherwise?: true;
    /** Its reader takes `since:`/`before:` in SQL (as SearchAdapter's). */
    readonly readsWindow?: true;
    /** The most statements it holds on the pool at once. */
    readonly statements: number;
    /** Its rows, each id unique across the kind's parts. */
    read(args: SearchReadArgs): Promise<SearchKindRead>;
    /** Its records by id; an id of another part's shape is simply not its own (absent). */
    readonly recheck: SearchRecheck;
}

/** A kind read through two mirrors (gates.ts gateParts, run.ts, recheck.ts). */
export interface SearchPartsAdapter {
    readonly kind: SearchKind;
    readonly parts: readonly [SearchPart, SearchPart];
    readonly dated: boolean;
    readonly involves: boolean;
    /** Every part's match columns (the second rule holds for each). */
    readonly matches: readonly string[];
}

/** Any registered adapter: one mirror, or two parts. */
export type SearchKindAdapter = SearchAdapter | SearchPartsAdapter;

/** A kind's parts: a one-mirror kind is one part named after the kind. */
export function partsOf(a: SearchKindAdapter): readonly SearchPart[] {
    if ('parts' in a) return a.parts;
    return [{ key: a.kind, mirrors: a.mirrors, ...(a.readsWindow ? { readsWindow: true as const } : {}), statements: a.statements, read: (args) => a.read(args), recheck: a.recheck }];
}

/**
 * An adapter for each kind in SEARCHED_KINDS (lib/search/kinds.ts), null for every other: registering a kind not named
 * there, or naming one with no adapter, fails the build, and the page's rows fail it without the kind's row. A two-mirror
 * kind (lib/search/kinds.ts SEARCH_TWO_MIRROR_KINDS) registers its parts.
 */
export type SearchAdapterRegistry = {
    readonly [K in SearchKind]: K extends SearchedKind ? (K extends TwoMirrorKind ? SearchPartsAdapter : SearchAdapter) : null;
};

/** One line a kind. */
export const SEARCH_ADAPTERS: SearchAdapterRegistry = Object.freeze({
    member: memberAdapter,
    request: requestAdapter,
    operation: operationAdapter,
    event: eventAdapter,
    subject: subjectAdapter,
    report: reportAdapter,
    advisory: advisoryAdapter,
    case: caseAdapter,
    wiki: wikiAdapter,
    hull: hullAdapter,
    stock: stockAdapter,
    listing: listingAdapter,
    contract: contractAdapter,
    ledger: ledgerAdapter,
    course: courseAdapter,
    law: lawAdapter,
    order: orderAdapter,
    partner: partnerAdapter,
    blueprint: blueprintAdapter,
});

export const registeredKinds = (): SearchKind[] =>
    (Object.keys(SEARCH_ADAPTERS) as SearchKind[]).filter((k) => SEARCH_ADAPTERS[k] !== null);

/** What a search never reads, each with its reason (`modules`: the optional modules it accounts for, searchGateParity). */
export interface UncoveredLine { readonly what: string; readonly reason: string; readonly modules?: readonly string[] }

export const SEARCH_UNCOVERED: readonly UncoveredLine[] = Object.freeze([
    { what: "Justice's cases and judgments", reason: 'Each answers its ONE 404 to anyone outside it; outside the 18 kinds a search finds.' },
    { what: 'Interview notes and case logs', reason: 'Matched by nobody: a note is never a way to find a person.' },
    { what: 'Bans and appeals', reason: 'Read only on the Bans page, by admin:user:ban.' },
    { what: 'Diplomatic messages and contract threads', reason: 'Correspondence, read inside its own record.' },
    { what: 'Notifications', reason: 'Each is a pointer to a record the search already reaches.' },
    { what: 'Audit trails', reason: 'A search is not a record, and the trails are read in the console.' },
    { what: 'Support reports', reason: "Help's own, read by support:triage." },
    { what: 'Emergency action messages', reason: 'Read on Broadcasts and the takeover, never listed.' },
    { what: 'Comms nets', reason: 'A live board, not a record.', modules: ['starcomms'] },
    { what: "Partners' stock and hulls", reason: 'No search crosses an org.' },
    { what: 'Logistics movements and work', reason: 'Read in the movement ledger with its own filters.', modules: ['logistics'] },
    { what: 'External Tools', reason: 'A list of outbound links on Home, one click behind its widget.', modules: ['externalTools'] },
]);
