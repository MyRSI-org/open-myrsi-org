// =============================================================================
// The fan-out. One call reads the kinds it was asked (a band's), each through its own gate, each in its own slots and
// inside its own deadline, so a kind that fails or is late never holds another.
// =============================================================================
// The answer is built field by field: no spread, no total, no error text, and no term but `queryUsed`. A kind the viewer
// may not read is absent (no chip, no state); a switched-off module is `off` only for a kind the viewer would otherwise
// read; an error, a late read, no slot or a switch that could not be read is `failed`, never an empty group. Each group is
// ranked on the ladder and cut at its cap here; `truncated` is a further row this viewer may read, proved.
// Nothing is written: no notice, no realtime event, no audit, and the term in no log (a failure logs its kind, its reason
// and a PostgREST code).

import { SEARCH_CAP, SEARCH_CAP_ONE_KIND, SEARCH_KIND_SPECS, SEARCH_KINDS, type SearchAnswer, type SearchGroupAnswer, type SearchHit, type SearchKind } from '../../search/kinds.js';
import { compareLadder } from '../../search/ladder.js';
import type { SearchQuery } from '../../search/parseQuery.js';
import { gateParts, makeGate, type SearchGateMaps } from './gates.js';
import { runBounded, SEARCH_DEADLINE_MS } from './limits.js';
import { pgCodeOf } from './text.js';
import { partsOf, SEARCH_ADAPTERS, type SearchKindAdapter, type SearchKindRead } from './registry.js';
import { resolveHandle } from './involves.js';
import { memberAdapter } from './kinds/member.js';
import { log as baseLog } from '../../log.js';
import type { User } from '../../../types.js';

const log = baseLog.child({ module: 'db.search' });

export interface RunSearchInput {
    organizationId: string;
    viewer: User;
    query: SearchQuery;
    /** The kinds asked (a band's), or null for every kind. */
    kinds: readonly SearchKind[] | null;
    ended: boolean;
    maps: SearchGateMaps;
    /** Tests only: a shorter deadline, a fixed clock, another registry. */
    deadlineMs?: number;
    nowMs?: number;
    adapters?: Readonly<Record<SearchKind, SearchKindAdapter | null>>;
}

/** A hit rebuilt field by field: an adapter's extra key can never reach the wire. */
function wireHit(h: SearchHit): SearchHit {
    const out: SearchHit = {
        id: String(h.id), kind: h.kind, title: String(h.title ?? ''), sub: String(h.sub ?? ''), at: typeof h.at === 'string' ? h.at : null,
        link: String(h.link), rung: h.rung, why: String(h.why), mine: h.mine === true,
    };
    if (typeof h.status === 'string' && h.status !== '') out.status = h.status;
    if (typeof h.mono === 'string' && h.mono !== '') out.mono = h.mono;
    if (typeof h.snippet === 'string' && h.snippet !== '') out.snippet = h.snippet;
    if (Array.isArray(h.marks) && h.marks.length > 0) out.marks = h.marks.filter((m): m is string => typeof m === 'string');
    if (Array.isArray(h.places) && h.places.length > 0) out.places = h.places.filter((p): p is string => typeof p === 'string');
    if (h.ext === true) out.ext = true;
    return out;
}

/**
 * A group from the parts that answered (one for a one-mirror kind): their rows ranked together and cut. A part that did not
 * answer beside them makes the group `failed` carrying those rows (the other part's rows stand, and the page draws the
 * count as a floor); otherwise the weaker of their states.
 */
function groupOf(kind: SearchKind, reads: readonly SearchKindRead[], cap: number, partFailed: boolean): SearchGroupAnswer {
    const ranked = reads.flatMap((r) => r.rows).map((h, seq) => ({ h, seq })).sort((a, b) => compareLadder(
        { rung: a.h.rung, mine: a.h.mine, at: a.h.at, id: a.h.id, seq: a.seq },
        { rung: b.h.rung, mine: b.h.mine, at: b.h.at, id: b.h.id, seq: b.seq },
    ));
    return {
        kind,
        state: partFailed ? 'failed' : reads.some((r) => r.state === 'recent') ? 'recent' : 'server',
        hits: ranked.slice(0, cap).map((x) => wireHit(x.h)),
        truncated: ranked.length > cap || reads.some((r) => r.more === true),
        cap,
    };
}

const emptyGroup = (kind: SearchKind, state: 'off' | 'failed', cap: number): SearchGroupAnswer => ({ kind, state, hits: [], truncated: false, cap });

/**
 * A read narrowed to `since:`/`before:` by each row's date, for a dated kind whose reader does not take the window in SQL.
 * Only rows this viewer may read reach here (the reader's gate ran before its cut), so nothing withheld moves it. A read
 * that was cut (`more`: a further row matched the words, its date unread) cannot say what lay past its cut inside the
 * window: RECENT RECORDS ONLY, never a confident empty, a short count or an "N+", unless more than the cap of its own rows
 * fall inside, which proves the "N+". A read that was not cut (the case kind reads every match) narrows exactly.
 */
export function narrowToWindow(read: SearchKindRead, since: string | null, before: string | null, cap: number): SearchKindRead {
    const from = since === null ? -Infinity : Date.parse(since);
    const to = before === null ? Infinity : Date.parse(before);
    const rows = read.rows.filter((h) => {
        const t = typeof h.at === 'string' ? Date.parse(h.at) : NaN;
        return Number.isFinite(t) && t >= from && t < to;
    });
    if (!read.more) return rows.length === read.rows.length ? read : { rows, more: false, state: read.state };
    return rows.length > cap ? { rows, more: true, state: read.state } : { rows, more: false, state: 'recent' };
}

/**
 * What `@handle` is to this viewer. `words`: they do not read the roster, or it names nobody on it, so the handle is a
 * word; `member`: the id it names; `failed`: the roster could not be read (every kind asked reads `failed`, never a search
 * run on a guess).
 */
type HandleOutcome = { as: 'words' } | { as: 'member'; id: number } | { as: 'failed' };

/** Run one search call. Never throws for a kind: each answers alone. */
export async function runSearch(input: RunSearchInput): Promise<SearchAnswer> {
    const { organizationId, viewer, query } = input;
    if (!organizationId) throw new Error('runSearch: organizationId is required');
    const adapters = input.adapters ?? SEARCH_ADAPTERS;
    const deadlineMs = input.deadlineMs ?? SEARCH_DEADLINE_MS;
    const nowMs = input.nowMs ?? Date.now();
    const gate = makeGate(organizationId, viewer, input.maps);

    // `type:` narrows the scope to its group's kinds (the chip, typed); one kind in scope is a reader's choice, 50.
    const scope = SEARCH_KINDS.filter((k) => (input.kinds === null || input.kinds.includes(k)) && (query.type === null || SEARCH_KIND_SPECS[k].group === query.type));
    const cap = scope.length === 1 ? SEARCH_CAP_ONE_KIND : SEARCH_CAP;
    let asked = scope.filter((k) => adapters[k] !== null);
    // A date window asks only the kinds whose rows carry a date; the others are not asked (the restatement says so).
    const since = query.since;
    const before = query.before;
    if (since !== null || before !== null) asked = asked.filter((k) => (adapters[k] as SearchKindAdapter).dated);
    // `@handle`: resolved only from the roster this viewer reads (the member kind's gate), applied only by a kind that
    // declares it; every other kind is not asked. Without the roster, or naming nobody on it, it is a word. A call that asks
    // no kind declaring it reads no roster: the handle is a word there, as for a viewer without the roster, so the answer
    // never turns on whom it names (the page asks such a call only while its own roster reads the handle as words).
    let handle: HandleOutcome | null = null;
    if (query.handle !== null) {
        const reads = asked.some((k) => (adapters[k] as SearchKindAdapter).involves) && (await gate(memberAdapter.mirrors)) === 'open';
        if (!reads) handle = { as: 'words' };
        else {
            const outcome = await runBounded(organizationId, 1, deadlineMs, () => resolveHandle(organizationId, query.handle as string));
            if (!outcome.ok) {
                log.warn('search: a handle could not be resolved', { organizationId, reason: outcome.reason, code: pgCodeOf(outcome.error) });
                handle = { as: 'failed' };
            } else handle = outcome.value === null ? { as: 'words' } : { as: 'member', id: outcome.value };
        }
        if (handle.as === 'member') asked = asked.filter((k) => (adapters[k] as SearchKindAdapter).involves);
    }
    const involves = handle?.as === 'member' ? handle.id : null;
    const handleWord = query.handle !== null ? query.handle.toLowerCase() : null;
    const words = handle?.as === 'words' && handleWord !== null && !query.words.includes(handleWord) ? [...query.words, handleWord] : query.words;

    const groups = await Promise.all(asked.map(async (kind): Promise<SearchGroupAnswer | null> => {
        const adapter = adapters[kind] as SearchKindAdapter;
        // Each part on its own mirror (a one-mirror kind is one part): none held is absent, every held part off is `off`.
        const held = await gateParts(gate, partsOf(adapter));
        if (held === null) return null;
        if (held.open.length === 0) return emptyGroup(kind, held.failed.length > 0 ? 'failed' : 'off', cap);
        if (handle?.as === 'failed') return emptyGroup(kind, 'failed', cap);
        const two = 'parts' in adapter;
        // Each open part in its own slots and inside its own deadline: a part that fails or is late never holds the other.
        const reads = await Promise.all(held.open.map(async (part) => {
            // The window reaches a reader that takes it in SQL; any other dated kind is read whole and narrowed by its rows' dates.
            const inSql = part.readsWindow === true;
            const outcome = await runBounded(organizationId, part.statements, deadlineMs, () => part.read({
                organizationId, viewer, words, since: inSql ? since : null, before: inSql ? before : null, involves,
                cap, ended: input.ended, nowMs,
            }));
            if (outcome.ok) return inSql || (since === null && before === null) ? outcome.value : narrowToWindow(outcome.value, since, before, cap);
            log.warn('search: a kind did not answer', { organizationId, kind, ...(two ? { part: part.key } : {}), reason: outcome.reason, code: pgCodeOf(outcome.error) });
            return null;
        }));
        const answered = reads.filter((r): r is SearchKindRead => r !== null);
        if (answered.length === 0) return emptyGroup(kind, 'failed', cap);
        return groupOf(kind, answered, cap, held.failed.length > 0 || answered.length < reads.length);
    }));

    return {
        groups: groups.filter((g): g is SearchGroupAnswer => g !== null).map((g) => ({
            kind: g.kind, state: g.state, hits: g.hits, truncated: g.truncated, cap: g.cap,
        })),
        queryUsed: query.queryUsed,
    };
}
