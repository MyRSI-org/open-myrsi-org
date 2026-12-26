import React, { useCallback, useMemo, useRef } from 'react';
import ModuleHeader from '../../shared/ui/surface/ModuleHeader';
import CountedFilter, { type CountedFilterOption } from '../../shared/ui/surface/CountedFilter';
import { KitSearch } from '../../shared/ui/surface/FilterBar';
import SkeletonRow from '../tools/searchCenter/SkeletonRow';
import { useSearchKeyboardNav } from '../tools/searchCenter/hooks/useSearchKeyboardNav';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useOpenNotificationLink } from '../../../hooks/useOpenNotificationLink';
import { addSearchRecent, recentsScopeOf } from '../../../hooks/useSearchRecents';
import { recordLinkOpens } from './recordOpens';
import { memberNamedBy, rosterHandleCandidates, SEARCH_Q_MAX, withSearchType } from '../../../lib/search/parseQuery';
import { didYouMean } from '../../../lib/search/didYouMean';
import { useMemberChipRoster } from '../../shared/ui/surface/memberChipRoster';
import QueryField from './QueryField';
import DateChip from './DateChip';
import QueryRestated from './QueryRestated';
import { hasTokens, outOfScopeWords, restateQuery, tokenChips } from './queryWords';
import { SEARCH_GROUPS, type SearchHit } from '../../../lib/search/kinds';
import { countIsFloor, drawsRows, useSearchAnswer, type PageGroup } from './useSearchAnswer';
import SearchGroup from './SearchGroup';
import EmptyKinds from './EmptyKinds';
import PageBody from '../../shared/ui/surface/PageBody';
import { SEARCH_ROW_HEIGHT as SKELETON_PX } from '../tools/searchCenter/SearchResultCard';
import { GROUP_WORDS, SEARCH_HEAD_PX, SEARCH_ROW_PX, hitKey, listWords, resultWords, typeWords } from './searchWords';

// =============================================================================
// Search. One field, one chip a group the viewer may read (zero included, "20+" when capped, no number while it has not
// answered), and the answer in groups by kind, each saying where it looked. Rows on one column at 66 px; every row opens
// its record through the one link path (useOpenNotificationLink), every link a record address (isNotificationLink). The
// arrow keys walk the rows that open and pass over a skeleton; Enter opens the selected one. A screen reader hears the
// count, and the name of any group that did not answer. The term is held in SearchContext (memory): never the address
// bar. The tokens drawn as chips and the query restated in a sentence; a chip and `type:` are one state, the term
// (pressing a chip writes its token, typing the token presses the chip); `@` names a member only from the roster this
// viewer reads; "Did you mean" only from what the browser holds, only on the true negative.
// =============================================================================

const ALL = 'all';

/**
 * Standing orders keeps its line once answered, with rows or none: the line holds the switch to the ended orders and the
 * viewer's own drafts, so a term matching no order in force can still ask for them, and a switch turned on can be turned
 * off whatever the next term finds. It is never counted in the page's empty answer.
 */
const holdsSwitch = (g: PageGroup): boolean => g.group === 'orders' && drawsRows(g);

/** What a group draws when results are on the page: rows, or a state that is not a trusted empty. */
const drawn = (g: PageGroup): boolean => g.hits.length > 0 || holdsSwitch(g) || g.state === null || g.state === 'failed' || g.state === 'off' || g.state === 'recent';

/** The one true negative: searched on the server with no further row claimed. A group that claims one and shows none looked at some of it. */
const lookedEverywhere = (g: PageGroup): boolean => g.state === 'server' && !g.truncated;
const lookedAtSome = (g: PageGroup): boolean => g.state === 'recent' || (g.state === 'server' && g.truncated);

/** The viewer's zone for the date words: their own, else the browser's. */
function viewerZone(own: string | null | undefined): string | undefined {
    if (typeof own === 'string' && own.trim() !== '') return own.trim();
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; }
}

export default function SearchPage() {
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { memberById } = useMembers();
    const gate = useViewGateContext();
    const openLink = useOpenNotificationLink();
    const roster = useMemberChipRoster();

    // `@` names a member only from the roster this viewer reads (the server resolves again on its own read, by one rule).
    const readsRoster = gate.hasPermission('user:view:roster');
    // One list with the server's (lib/db/search/involves.ts): shown names, no departed member.
    const rosterRows = useMemo(() => rosterHandleCandidates(roster.byId.values()), [roster.byId]);
    const memberOf = useCallback((handle: string): number | null => (readsRoster ? memberNamedBy(handle, rosterRows) : null), [readsRoster, rosterRows]);
    const handleResolves = useCallback((handle: string) => memberOf(handle) !== null, [memberOf]);
    const zone = viewerZone((currentUser as { timezone?: string | null } | null)?.timezone);
    const view = useSearchAnswer({ zone, handleResolves });

    // A chip and `type:` are one state: the term.
    const pressed = view.query?.type ?? ALL;
    const setChip = useCallback((key: string) => view.setTerm(withSearchType(view.term, key === ALL ? null : key)), [view]);
    const member = view.query?.handle ? memberOf(view.query.handle) : null;
    const memberName = member !== null ? roster.byId.get(member)?.name ?? null : null;
    const chips = useMemo(() => (view.query && hasTokens(view.query) ? tokenChips(view.query, memberName) : []), [view.query, memberName]);
    const restated = view.query && hasTokens(view.query) ? restateQuery(view.query, memberName) : null;
    const shown = useMemo(() => (pressed === ALL ? view.groups : view.groups.filter((g) => g.group === pressed)), [view.groups, pressed]);

    // A row opens when its record's view is open to this viewer; a person, only when they are on the directory.
    const selfId = currentUser?.id ?? null;
    const canOpen = useCallback((hit: SearchHit): boolean =>
        recordLinkOpens(hit.link, gate, { selfId, onDirectory: (id) => memberById.has(id) }), [gate, memberById, selfId]);

    const results = shown.reduce((n, g) => n + g.hits.length, 0);
    const settled = view.phase === 'answered' && !view.blindPending;
    const empty = settled && results === 0;
    // With no results, only the Standing orders line stays (under the empty answer): it carries the switch.
    const visible = useMemo(() => shown.filter(empty ? holdsSwitch : drawn), [empty, shown]);

    // The rows the keys walk, in page order, and where each sits in the scroll (group lines and skeletons counted).
    const { walk, rowOf } = useMemo(() => {
        const list: SearchHit[] = [];
        const tops: number[] = [];
        let y = 0;
        for (const g of visible) {
            y += SEARCH_HEAD_PX;
            if (g.state === null) { y += SKELETON_PX; continue; }
            if (!drawsRows(g)) continue;
            for (const hit of g.hits) {
                if (canOpen(hit)) { list.push(hit); tops.push(y); }
                y += SEARCH_ROW_PX;
            }
        }
        return { walk: list, rowOf: (n: number) => (tops[n] ?? 0) / SEARCH_ROW_PX };
    }, [visible, canOpen]);

    const pageRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    // A row opened from Search joins the member's recents (its kind and id alone, at rest).
    const open = useCallback((hit: SearchHit) => {
        addSearchRecent(recentsScopeOf(currentUser), hit);
        openLink(hit.link);
    }, [openLink, currentUser]);
    const nav = useSearchKeyboardNav({
        itemCount: walk.length,
        onActivate: (n) => { const hit = walk[n]; if (hit) open(hit); },
        listenerRef: pageRef,
        scrollContainerRef: scrollRef,
        rowHeight: SEARCH_ROW_PX,
        rowOf,
    });
    const selected = walk[nav.selectedIndex] ? hitKey(walk[nav.selectedIndex]) : null;
    const activate = useCallback((hit: SearchHit) => {
        const n = walk.findIndex((h) => hitKey(h) === hitKey(hit));
        if (n >= 0) nav.setSelectedIndex(n);
        open(hit);
    }, [walk, nav, open]);

    // Retry hands the focus to the results first: the Retry leaves with the line it sat on.
    const askAgain = view.retry;
    const retry = useCallback((kinds: Parameters<typeof askAgain>[0]) => {
        scrollRef.current?.focus();
        askAgain(kinds);
    }, [askAgain]);

    const failed = shown.filter((g) => g.state === 'failed');
    const failedKinds = failed.flatMap((g) => g.failedKinds);
    const failedLabels = failed.map((g) => GROUP_WORDS[g.group].label);
    const anyTruncated = shown.some((g) => g.truncated);
    const withHits = shown.filter((g) => g.hits.length > 0).length;

    // The count, said once the page has its answer: how many, across how many types, and who did not answer. A query whose
    // tokens leave nothing to search asked nothing, so it says why, never a count.
    const outOfScope = view.scopeEmpty ? outOfScopeWords(view.query, member !== null) : null;
    const said = outOfScope !== null ? outOfScope : settled
        ? [
            `${resultWords(results, anyTruncated)} across ${typeWords(withHits)}.`,
            failedLabels.length > 0 ? `${listWords(failedLabels)} did not answer.` : '',
            view.blindFailed.length > 0 ? 'Part of the search did not answer.' : '',
        ].filter((s) => s !== '').join(' ')
        : '';

    const options: CountedFilterOption[] = useMemo(() => {
        // While a chip is pressed, every chip and All count as the same search did without it (27i: the chip, typed; same
        // counts), the pressed chip as its own answer now. Never pressed before (typed): the answer alone.
        const unpressed = view.chips ?? { groups: view.groups, blindPending: view.blindPending, blindFailed: view.blindFailed };
        const chipGroups = view.chips === null
            ? view.groups
            : SEARCH_GROUPS.flatMap((name) => view.groups.find((g) => g.group === name) ?? unpressed.groups.find((g) => g.group === name) ?? []);
        // All counts once every group has its answer; a group that did not answer makes it a floor ("8+"), as a cap does.
        const allIn = unpressed.groups.every((g) => g.state !== null) && !unpressed.blindPending;
        const total = unpressed.groups.reduce((n, g) => n + g.hits.length, 0);
        return [
            { key: ALL, label: 'All', count: allIn ? total : null, more: unpressed.groups.some((g) => g.truncated || g.state === 'failed') || unpressed.blindFailed.length > 0 },
            ...chipGroups.map((g) => ({
                key: g.group,
                label: GROUP_WORDS[g.group].chip,
                count: drawsRows(g) ? g.hits.length : null,
                more: countIsFloor(g),
            })),
        ];
    }, [view.groups, view.blindPending, view.blindFailed, view.chips]);

    const searching = view.phase === 'waiting' || view.phase === 'answered';
    // "Did you mean": only on the true negative (every group looked at searched on the server, none cut, none failed, nothing
    // found; a module switched off is not looked at, as EmptyKinds says), and only from names the browser holds, the same
    // list `@` names by.
    const lookedAt = shown.filter((g) => g.state !== 'off');
    // While a chip is pressed, the same search without it must have found nothing too: a name is never offered beside hits the
    // other chips count.
    const elsewhere = view.chips !== null && view.chips.groups.some((g) => g.hits.length > 0);
    const trueNegative = empty && !elsewhere && lookedAt.length > 0 && view.blindFailed.length === 0 && lookedAt.every((g) => lookedEverywhere(g));
    const heldNames = useMemo(() => rosterRows.flatMap((c) => [c.name, c.handle].filter((s): s is string => typeof s === 'string' && s !== '')), [rosterRows]);
    const suggestion = trueNegative ? didYouMean(view.term, heldNames) : null;
    const groupsDrawn = visible.map((g) => (
        <SearchGroup key={g.group} group={g} selected={selected} canOpen={canOpen} onOpen={activate} onRetry={retry} prefs={fmt.prefs} endedOrders={view.endedOrders} onEndedOrders={view.setEndedOrders} />
    ));
    const meta = settled && outOfScope === null ? `${resultWords(results, anyTruncated)} across ${typeWords(withHits)}` : undefined;

    return (
        <div ref={pageRef} id="search-scroll" tabIndex={-1} className="flex h-full flex-col overflow-hidden bg-ground outline-hidden" data-testid="search-page">
            <div role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="search-announcement">{said}</div>
            <ModuleHeader icon="fa-magnifying-glass" title="Search" sectionsLabel="Search" sections={[]} meta={meta} />

            <div className="flex flex-col gap-3 px-4 pt-4 md:px-8 md:pt-5">
                <div className="relative w-full">
                    <KitSearch
                        value={view.term}
                        onChange={(v) => view.setTerm(v)}
                        placeholder="Names, handles, places or words"
                        label="Search the org"
                        maxLength={SEARCH_Q_MAX}
                        autoFocus
                        aria-invalid={view.problem ? true : undefined}
                        aria-describedby={view.problem ? 'search-problem' : undefined}
                        onKeyDown={(e) => {
                            // Down from the field walks into the rows.
                            if (e.key === 'ArrowDown' && walk.length > 0) {
                                e.preventDefault();
                                pageRef.current?.focus();
                                nav.setSelectedIndex(0);
                            }
                        }}
                        className="w-full"
                        style={chips.length > 0 ? { paddingRight: '6.5rem' } : undefined}
                    />
                    {/* 27i: how many tokens the field holds, beside the term (the chips below spell each). */}
                    {chips.length > 0 && (
                        <span aria-hidden="true" data-testid="search-token-count" className="pointer-events-none absolute right-9 top-1/2 -translate-y-1/2 font-mono text-[9.5px] uppercase tracking-[0.08em] text-dim">
                            {`${chips.length} ${chips.length === 1 ? 'token' : 'tokens'}`}
                        </span>
                    )}
                </div>
                {view.problem && <p id="search-problem" className="text-[12px] text-risk">{view.problem}</p>}
                <QueryField chips={chips} />
                <QueryRestated sentence={restated} />
                {/* 27l: on a phone the date window is a chip beside the type chips, writing `since:` into the term. */}
                {(view.phase !== 'idle' || (searching && view.groups.length > 0)) && (
                    <div className="flex flex-wrap items-center gap-3">
                        {view.phase !== 'idle' && <DateChip term={view.term} zone={zone} onChange={view.setTerm} />}
                        {searching && view.groups.length > 0 && (
                            <CountedFilter label="Show results from" options={options} value={pressed} onChange={setChip} size="bar" className="min-w-0 flex-1" />
                        )}
                        {walk.length > 0 && <span aria-hidden="true" className="max-md:hidden font-mono text-[9px] uppercase tracking-[0.08em] text-dim">{'↑↓ navigate · Enter open'}</span>}
                    </div>
                )}
                {view.rateLimited && <p role="status" className="text-[12px] text-warn" data-testid="search-rate-limited">{view.rateLimited}</p>}
            </div>

            <div
                ref={scrollRef}
                role="region"
                aria-label="Search results"
                tabIndex={-1}
                className="custom-scrollbar min-h-0 flex-1 overflow-y-auto outline-hidden"
            >
            {/* The page scrolls at the window's edge; the panel inside it is clipped, never a scroll box of its own. */}
            <PageBody className="py-4">
                <div className="overflow-clip rounded-[12px] border border-line bg-panel" data-search-panel="">
                    {view.phase === 'idle' && (
                        <p className="px-4 py-6 text-[13px] text-mute md:px-[18px]" data-testid="search-idle">Search people, requests, operations, Intelligence and the wiki by name, handle, place or the words in them.</p>
                    )}
                    {searching && !empty && (failedLabels.length > 0 || view.blindFailed.length > 0) && (
                        <EmptyKinds
                            term={view.term}
                            results={results}
                            everywhere={[]}
                            recent={[]}
                            failed={failedLabels}
                            unnamed={view.blindFailed.length > 0}
                            onRetry={() => retry([...failedKinds, ...view.blindFailed])}
                            retrying={view.retrying}
                            off={[]}
                            beside
                        />
                    )}
                    {!empty && groupsDrawn}
                    {searching && view.blindPending && (
                        <div aria-busy="true" data-search-skeleton="" className="flex flex-col">
                            <span className="sr-only">Searching</span>
                            <SkeletonRow />
                            <SkeletonRow />
                        </div>
                    )}
                    {suggestion && (
                        <p className="px-4 pt-4 text-[13px] text-ink-2 md:px-[18px]" data-testid="search-did-you-mean">
                            Did you mean{' '}
                            <button type="button" className="font-semibold text-accent underline-offset-2 hover:underline" onClick={() => view.setTerm(suggestion)}>{suggestion}</button>?
                        </p>
                    )}
                    {view.scopeEmpty && (
                        <p className="px-4 py-6 text-[13px] text-mute md:px-[18px]" data-testid="search-out-of-scope">{outOfScope}</p>
                    )}
                    {empty && !view.scopeEmpty && (
                        <EmptyKinds
                            term={view.term}
                            results={0}
                            everywhere={shown.filter((g) => lookedEverywhere(g) && !holdsSwitch(g)).map((g) => GROUP_WORDS[g.group].label)}
                            recent={shown.filter((g) => lookedAtSome(g) && !holdsSwitch(g)).map((g) => GROUP_WORDS[g.group].label)}
                            failed={failedLabels}
                            unnamed={view.blindFailed.length > 0}
                            onRetry={() => retry([...failedKinds, ...view.blindFailed])}
                            retrying={view.retrying}
                            off={shown.filter((g) => g.state === 'off').map((g) => ({ module: GROUP_WORDS[g.group].module, things: GROUP_WORDS[g.group].things }))}
                            nothing={shown.length === 0 && view.blindFailed.length === 0}
                        />
                    )}
                    {empty && groupsDrawn}
                </div>
            </PageBody>
            </div>
        </div>
    );
}

