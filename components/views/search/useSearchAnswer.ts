import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import apiService from '../../../services/apiService';
import { useSearch } from '../../../contexts/SearchContext';
import { isNotificationLink } from '../../../lib/notificationSpine';
import { parseSearchQuery, SEARCH_Q_TOO_SHORT, withSearchType, type SearchQuery } from '../../../lib/search/parseQuery';
import { kindsInScope } from './queryWords';
import {
    SEARCH_BANDS, SEARCH_GROUPS, SEARCH_KIND_SPECS, SEARCH_RUNGS, SEARCH_STATES, SEARCHED_KINDS, isTwoMirrorKind, kindsInBand,
    type SearchedKind, type SearchGroup, type SearchGroupAnswer, type SearchHit, type SearchKind, type SearchRung, type SearchState,
} from '../../../lib/search/kinds';

// =============================================================================
// The page's answer. Three calls at most, one a band (names, text, stores and money), so a slow band never holds another;
// each group keeps its own state; Retry asks only the kinds named; an answer for a term the page has moved on from is
// dropped by that term. Nothing is asked on open, nothing under two characters, and nothing until 600 ms after the last
// key. The term lives in SearchContext (memory) and rides the POST body only: never the address bar, storage or a log.
// =============================================================================

export const SEARCH_DEBOUNCE_MS = 600;
/**
 * A call that has not answered by now did not answer. On a bad connection a search reports that it could not look (the kinds
 * it asked draw as not answered, with Retry), never a shimmer that never ends and never an empty answer; an answer that
 * arrives after it is dropped (the page has said so, and Retry asks again). Each kind has 2.5 s on the server
 * (lib/db/search/limits.ts), so this is the network's margin.
 */
export const SEARCH_CALL_TIMEOUT_MS = 10_000;
export const SEARCH_RATE_WORDS = 'Too many searches in a minute. Wait a moment, then search again.';

/** One group as the page draws it: the kinds of that group the viewer reads, merged (a subject and a report share Intelligence). */
export interface PageGroup {
    group: SearchGroup;
    kinds: SearchedKind[];
    /** null: not answered yet (the line shimmers). The weakest of its kinds: failed, then recent, then server; off only when all are. */
    state: SearchState | null;
    /** Each kind's rows in its ranked order, the group's kinds in page order. */
    hits: SearchHit[];
    truncated: boolean;
    cap: number;
    /** The kinds of the group that did not answer: what its Retry asks. */
    failedKinds: SearchedKind[];
}

/**
 * Whether a group draws its rows: once it has its answer, unless nothing in it answered. Its rows are only ever those of its
 * kinds that answered (a kind that failed or is switched off lands none), so a kind that did not answer leaves the other's
 * rows on screen, and the line keeps the Retry for the failed kind.
 */
export const drawsRows = (g: PageGroup): boolean =>
    g.state === 'server' || g.state === 'recent' || (g.state === 'failed' && g.hits.length > 0);

/** The group's count is a floor: a further row matched, or one of its kinds did not answer beside the rows drawn. */
export const countIsFloor = (g: PageGroup): boolean => g.truncated || (g.state === 'failed' && g.hits.length > 0);

export type SearchPhase = 'idle' | 'invalid' | 'waiting' | 'answered';

export interface SearchAnswerView {
    term: string;
    /** The term as the browser reads it (a preview: the server parses again), or null while it cannot be searched. */
    query: SearchQuery | null;
    /** The tokens leave no kind to search (a date window or an `@` on a type whose rows carry neither): nothing is asked. */
    scopeEmpty: boolean;
    setTerm: (v: string) => void;
    phase: SearchPhase;
    /** Why the term cannot be searched (the server's own words, parsed here first). */
    problem: string | null;
    groups: PageGroup[];
    /**
     * While `type:` presses a chip, the same search with no `type:` as last answered (every group's chip and count, 27i
     * "same filter, same counts"), or null when it was not asked. The chip row is drawn from it.
     */
    chips: { groups: PageGroup[]; blindPending: boolean; blindFailed: SearchedKind[] } | null;
    /** A band is out whose kinds this viewer has never been answered for: no group can be named yet. */
    blindPending: boolean;
    /** Kinds that failed before this viewer was ever answered for them: one line, retryable. */
    blindFailed: SearchedKind[];
    /** The 429's words, while the refused call is the latest for its kinds. */
    rateLimited: string | null;
    /** A Retry's call is out. */
    retrying: boolean;
    retry: (kinds: readonly SearchedKind[]) => void;
    /** "Show ended orders too": Standing orders holds ended orders and the viewer's own drafts, not only those in force. */
    endedOrders: boolean;
    /** Turns it on or off and asks the orders again (their call alone); every later call for the orders carries it. */
    setEndedOrders: (on: boolean) => void;
}

interface Ask {
    id: number;
    term: string;
    kinds: SearchedKind[];
    retry: boolean;
    status: 'pending' | 'done' | 'error';
    groups: SearchGroupAnswer[];
    rate: boolean;
    /** The orders' switch as it read when this call was sent: an answer for the orders holds only under the same switch. */
    ended: boolean;
}

const str = (v: unknown): v is string => typeof v === 'string';

/** A hit rebuilt field by field: an extra key never lands, and a link that is not a record address drops the row. */
function landHit(raw: unknown, kind: SearchKind): SearchHit | null {
    if (!raw || typeof raw !== 'object') return null;
    const h = raw as Record<string, unknown>;
    if (!str(h.id) || h.kind !== kind || !str(h.title) || !str(h.link) || !isNotificationLink(h.link)) return null;
    const rung = (SEARCH_RUNGS as readonly unknown[]).includes(h.rung) ? (h.rung as SearchRung) : 5;
    const hit: SearchHit = {
        id: h.id, kind, title: h.title, sub: str(h.sub) ? h.sub : '', at: str(h.at) ? h.at : null, link: h.link, rung,
        why: str(h.why) ? h.why : '', mine: h.mine === true,
    };
    if (str(h.status) && h.status !== '') hit.status = h.status;
    if (str(h.mono) && h.mono !== '') hit.mono = h.mono;
    if (str(h.snippet) && h.snippet !== '') hit.snippet = h.snippet;
    if (Array.isArray(h.marks)) { const m = h.marks.filter(str); if (m.length > 0) hit.marks = m; }
    if (Array.isArray(h.places)) { const p = h.places.filter(str); if (p.length > 0) hit.places = p; }
    if (h.ext === true) hit.ext = true;
    return hit;
}

/**
 * The answer as the page takes it: an allowlist rebuild. Only a group for a kind this call asked, in one of the four
 * states, lands; anything that is not `{ groups: [...] }` is null (the call is a failure, never an empty answer).
 */
export function landSearchAnswer(raw: unknown, asked: readonly SearchedKind[]): SearchGroupAnswer[] | null {
    if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { groups?: unknown }).groups)) return null;
    const out: SearchGroupAnswer[] = [];
    for (const g of (raw as { groups: unknown[] }).groups) {
        if (!g || typeof g !== 'object') continue;
        const r = g as Record<string, unknown>;
        const kind = r.kind;
        if (!str(kind) || !(asked as readonly string[]).includes(kind) || out.some((x) => x.kind === kind)) continue;
        if (!(SEARCH_STATES as readonly unknown[]).includes(r.state)) continue;
        const state = r.state as SearchState;
        // Rows land on a group that answered, and on a failed one only for a two-mirror kind (one part did not answer and the
        // other's rows stand); never on a group switched off.
        const rowsLand = state === 'server' || state === 'recent' || (state === 'failed' && isTwoMirrorKind(kind));
        const hits = rowsLand
            ? (Array.isArray(r.hits) ? r.hits : []).map((h) => landHit(h, kind as SearchKind)).filter((h): h is SearchHit => h !== null)
            : [];
        const cap = typeof r.cap === 'number' && Number.isSafeInteger(r.cap) && r.cap > 0 ? r.cap : hits.length;
        out.push({ kind: kind as SearchKind, state, hits, truncated: rowsLand && r.truncated === true, cap });
    }
    return out;
}

const isRateLimited = (e: unknown): boolean => {
    const err = e as { status?: unknown; code?: unknown } | null;
    return !!err && (err.code === 'SEARCH_RATE_LIMITED' || err.status === 429);
};

/** The weakest state of a group's kinds: a group is only as complete as its least complete kind. */
function mergedState(states: readonly SearchState[]): SearchState {
    if (states.includes('failed')) return 'failed';
    if (states.every((s) => s === 'off')) return 'off';
    if (states.includes('recent')) return 'recent';
    return 'server';
}

/** One term's calls as the page draws them: each group in scope, and what no group can be named for yet. */
function pageGroupsOf(mine: readonly Ask[], scope: readonly SearchedKind[], seen: ReadonlyMap<SearchedKind, boolean>) {
    // The latest call naming a kind speaks for it.
    const latest = new Map<SearchedKind, Ask>();
    for (const a of mine) for (const k of a.kinds) latest.set(k, a);

    const perKind = new Map<SearchedKind, { state: SearchState | null; answer: SearchGroupAnswer | null }>();
    const blindFailed: SearchedKind[] = [];
    let blindPending = mine.length === 0 && ![...seen.values()].some(Boolean);
    // Only the kinds the tokens leave in scope: a kind left out is not asked, so it never shimmers.
    for (const k of scope) {
        const a = latest.get(k);
        const reads = seen.get(k);
        if (!a) {
            // Between the last key and the call (the debounce): a kind this viewer reads shimmers.
            if (reads === true) perKind.set(k, { state: null, answer: null });
            continue;
        }
        if (a.status === 'done') {
            const g = a.groups.find((x) => x.kind === k);
            if (g) perKind.set(k, { state: g.state, answer: g });
            continue;
        }
        if (reads === true) perKind.set(k, { state: a.status === 'pending' ? null : 'failed', answer: null });
        else if (reads === undefined) {
            if (a.status === 'pending') blindPending = true;
            else blindFailed.push(k);
        }
    }

    const groups: PageGroup[] = [];
    for (const group of SEARCH_GROUPS) {
        const kinds = SEARCHED_KINDS.filter((k) => SEARCH_KIND_SPECS[k].group === group && perKind.has(k));
        if (kinds.length === 0) continue;
        const parts = kinds.map((k) => perKind.get(k) as { state: SearchState | null; answer: SearchGroupAnswer | null });
        const pending = parts.some((p) => p.state === null);
        const answered = parts.filter((p): p is { state: SearchState; answer: SearchGroupAnswer | null } => p.state !== null);
        groups.push({
            group,
            kinds,
            state: pending ? null : mergedState(answered.map((p) => p.state)),
            hits: parts.flatMap((p) => p.answer?.hits ?? []),
            truncated: parts.some((p) => p.answer?.truncated === true),
            cap: Math.max(0, ...parts.map((p) => p.answer?.cap ?? 0)),
            failedKinds: kinds.filter((k, i) => parts[i].state === 'failed'),
        });
    }
    return { groups, blindPending, blindFailed, latest };
}

/** The bands that hold a searched kind, each with the searched kinds it can answer. */
const BAND_ASKS = SEARCH_BANDS
    .map((band) => ({ band, declared: kindsInBand(band), searched: SEARCHED_KINDS.filter((k) => SEARCH_KIND_SPECS[k].band === band) }))
    .filter((b) => b.searched.length > 0);

/** What the page knows of the viewer for the tokens: their zone (the date words) and whether `@` names someone they read. */
export interface SearchAnswerOptions {
    /** The viewer's IANA zone, sent only with a date window. */
    zone?: string;
    /** The roster this viewer reads names the `@handle` (the server resolves it again on its own read). */
    handleResolves?: (handle: string) => boolean;
}

export function useSearchAnswer(options: SearchAnswerOptions = {}): SearchAnswerView {
    const { globalSearchQuery: term, setGlobalSearchQuery: setTerm } = useSearch();
    const { zone, handleResolves } = options;
    const parsed = useMemo(() => parseSearchQuery(term, { zone }), [term, zone]);
    const trimmed = term.trim();
    // The term as searched: two spellings of one search are one search, asked once.
    const key = parsed.ok ? parsed.query.queryUsed : null;
    // The kinds the tokens leave in scope (`type:`, a date window, a resolved `@`); the server narrows the same way.
    const resolves = parsed.ok && parsed.query.handle !== null && handleResolves ? handleResolves(parsed.query.handle) : false;
    const scope = useMemo(() => (parsed.ok ? kindsInScope(parsed.query, resolves) : [...SEARCHED_KINDS]), [parsed, resolves]);
    const scopeSig = scope.join(',');
    const windowed = parsed.ok && (parsed.query.since !== null || parsed.query.before !== null);
    const zoneSent = windowed && typeof zone === 'string' && zone !== '' ? zone : null;
    const typeGroup = parsed.ok ? parsed.query.type : null;
    // While `type:` presses a chip, the same search without it: its answer, when the page holds one, keeps every chip.
    const baseParsed = useMemo(() => (parsed.ok && parsed.query.type !== null ? parseSearchQuery(withSearchType(term, null), { zone }) : null), [parsed, term, zone]);
    const baseKey = baseParsed?.ok ? baseParsed.query.queryUsed : null;
    const baseScope = useMemo(() => (baseParsed?.ok ? kindsInScope(baseParsed.query, resolves) : []), [baseParsed, resolves]);

    const [asks, setAsks] = useState<Ask[]>([]);
    /** What each kind's readability is known to be, from any answer this page has landed: true reads it, false does not. */
    const [seen, setSeen] = useState<ReadonlyMap<SearchedKind, boolean>>(() => new Map());
    const seq = useRef(0);
    const [endedOrders, setEndedState] = useState(false);
    const ended = useRef(false);
    const liveKey = useRef<string | null>(key);
    const baseKeyRef = useRef<string | null>(baseKey);
    const zoneRef = useRef<string | null>(zoneSent);
    const mounted = useRef(true);
    // Declared before the call's effect, so a call sent in the same commit carries the zone of its term.
    useEffect(() => { zoneRef.current = zoneSent; }, [zoneSent]);
    useEffect(() => { liveKey.current = key; baseKeyRef.current = baseKey; }, [key, baseKey]);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    // `viaHandle`: the term carries an `@`, which the server resolves on its own roster read: a kind it leaves out says nothing
    // of whether this viewer reads it.
    const send = useCallback((q: string, kinds: readonly SearchedKind[], payloadKinds: readonly SearchKind[], retry: boolean, viaHandle: boolean) => {
        const id = ++seq.current;
        // The page still holds this term's answer: the search, or the same search without the chip pressed.
        const held = (): boolean => mounted.current && (liveKey.current === q || baseKeyRef.current === q);
        const ask: Ask = { id, term: q, kinds: [...kinds], retry, status: 'pending', groups: [], rate: false, ended: ended.current };
        setAsks((prev) => [...prev.filter((a) => a.term === q || a.term === baseKeyRef.current), ask]);
        // The first of the answer, the failure and the timeout settles the call; the others are dropped.
        let settled = false;
        const settle = (): boolean => { if (settled) return false; settled = true; clearTimeout(timer); return true; };
        const land = (patch: Partial<Ask>) => {
            // Dropped by its term: a late answer for a search the page has moved on from never lands.
            if (!held()) return;
            setAsks((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
        };
        const timer = setTimeout(() => { if (settle()) land({ status: 'error' }); }, SEARCH_CALL_TIMEOUT_MS);
        // The orders' switch rides only a call that asks for the orders, and only while it is on; the zone only with a date.
        const base = ended.current && payloadKinds.includes('order') ? { q, kinds: [...payloadKinds], ended: true } : { q, kinds: [...payloadKinds] };
        const payload = zoneRef.current !== null ? { ...base, zone: zoneRef.current } : base;
        apiService.rpc('search:global', payload).then(
            (res: unknown) => {
                if (!settle()) return;
                const groups = landSearchAnswer((res as { data?: unknown } | null)?.data, kinds);
                if (groups === null) { land({ status: 'error' }); return; }
                if (held()) {
                    setSeen((prev) => {
                        const next = new Map(prev);
                        for (const k of kinds) {
                            const answered = groups.some((g) => g.kind === k);
                            if (answered || !viaHandle) next.set(k, answered);
                        }
                        return next;
                    });
                }
                land({ status: 'done', groups });
            },
            (e: unknown) => { if (settle()) land({ status: 'error', rate: isRateLimited(e) }); },
        );
    }, []);

    // One call a band, 600 ms after the last key; at once when the page opens on a term handed to it (Jump to's row).
    const handled = parsed.ok && parsed.query.handle !== null;
    const opened = useRef(true);
    const asksNow = useRef<Ask[]>([]);
    useEffect(() => { asksNow.current = asks; }, [asks]);
    useEffect(() => {
        const first = opened.current;
        opened.current = false;
        if (key === null) return;
        const q = key;
        const inScope = new Set(scopeSig.split(','));
        // All pressed over the search the chip was pressed on: the page may already hold that search's answer. A kind is held
        // when the latest call naming it (the one the page draws) answered, the orders only under the switch as it reads now:
        // a switch moved while the chip was pressed leaves the orders' answer for the other setting, which is asked again.
        const latest = new Map<SearchedKind, Ask>();
        for (const a of asksNow.current) if (a.term === q) for (const k of a.kinds) latest.set(k, a);
        const holds = (k: SearchedKind): boolean => {
            const a = latest.get(k);
            return a !== undefined && a.status === 'done' && (k !== 'order' || a.ended === ended.current);
        };
        const bands = BAND_ASKS.map((b) => b.searched.filter((k) => inScope.has(k))).filter((s) => s.length > 0);
        const heldKinds = new Set(bands.filter((s) => s.every(holds)).flat());
        // A band wholly held stands as it is and is not asked again; with every band held, nothing is asked.
        if (bands.length > 0 && bands.every((s) => s.every((k) => heldKinds.has(k)))) {
            setAsks((prev) => prev.filter((a) => a.term === q));
            return;
        }
        const keeps = (a: Ask): boolean => a.term === q && a.status === 'done' && a.kinds.every((k) => heldKinds.has(k));
        // What is asked again is never drawn from the call it replaces: it shimmers through the debounce instead.
        setAsks((prev) => (prev.some((a) => a.term === q && !keeps(a)) ? prev.filter((a) => a.term !== q || keeps(a)) : prev));
        const timer = setTimeout(() => {
            // The same search without the chip pressed keeps its answer (the chip row), and this one the bands it holds; any
            // other is dropped.
            setAsks((prev) => prev.filter((a) => (baseKey !== null && a.term === baseKey) || keeps(a)));
            // Each band names its declared kinds (of the typed group, when `type:` names one): the server reads the registered
            // ones, and one kind in scope (cap 50) stays a choice the reader makes (a chip, typed), never an accident of how many
            // kinds a band holds today or of a date window or an `@` leaving one. A band with nothing in scope is not called.
            for (const b of BAND_ASKS) {
                const searched = b.searched.filter((k) => inScope.has(k));
                if (searched.length === 0 || searched.every((k) => heldKinds.has(k))) continue;
                const declared = b.declared.filter((k) => typeGroup === null || SEARCH_KIND_SPECS[k].group === typeGroup);
                send(q, searched, declared, false, handled);
            }
        }, first ? 0 : SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [key, send, scopeSig, typeGroup, baseKey, handled]);

    const retry = useCallback((kinds: readonly SearchedKind[]) => {
        if (key === null || kinds.length === 0) return;
        send(key, kinds, kinds, true, handled);
    }, [key, send, handled]);

    const setEndedOrders = useCallback((on: boolean) => {
        if (ended.current === on) return;
        ended.current = on;
        setEndedState(on);
        if (key !== null) send(key, ['order'], ['order'], false, handled);
    }, [key, send, handled]);

    return useMemo<SearchAnswerView>(() => {
        const base = { term, setTerm, retry, endedOrders, setEndedOrders, query: parsed.ok ? parsed.query : null, scopeEmpty: false, chips: null };
        if (trimmed === '' || (!parsed.ok && parsed.problem === SEARCH_Q_TOO_SHORT)) {
            return { ...base, phase: 'idle', problem: null, groups: [], blindPending: false, blindFailed: [], rateLimited: null, retrying: false };
        }
        if (!parsed.ok) {
            return { ...base, phase: 'invalid', problem: parsed.problem, groups: [], blindPending: false, blindFailed: [], rateLimited: null, retrying: false };
        }
        if (scope.length === 0) {
            return { ...base, scopeEmpty: true, phase: 'answered', problem: null, groups: [], blindPending: false, blindFailed: [], rateLimited: null, retrying: false };
        }
        const mine = asks.filter((a) => a.term === key);
        const { groups, blindPending, blindFailed, latest } = pageGroupsOf(mine, scope, seen);
        // While a chip is pressed: the same search without it, as last answered (asked before the chip was pressed).
        const unpressed = baseKey === null ? [] : asks.filter((a) => a.term === baseKey);
        const all = unpressed.length > 0 ? pageGroupsOf(unpressed, baseScope, seen) : null;
        const out = mine.filter((a) => a.status === 'pending');
        const rateAsk = [...latest.values()].some((a) => a.rate);
        return {
            ...base,
            chips: all === null ? null : { groups: all.groups, blindPending: all.blindPending, blindFailed: all.blindFailed },
            phase: out.length > 0 || mine.length === 0 ? 'waiting' : 'answered',
            problem: null,
            groups,
            blindPending,
            blindFailed,
            rateLimited: rateAsk ? SEARCH_RATE_WORDS : null,
            retrying: out.some((a) => a.retry),
        };
    }, [term, setTerm, retry, endedOrders, setEndedOrders, trimmed, parsed, asks, key, seen, scope, baseKey, baseScope]);
}
