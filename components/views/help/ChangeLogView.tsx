import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { onWhatChangedWhole, takeHelpLanding, takeWhatChangedWhole } from '../../../lib/help/landing';
import { ActionButton, EmptyNote, MonoLabel, Panel, ReadFailed, SectionHead, Segmented } from '../../shared/ui';
import FilterBar from '../../shared/ui/surface/FilterBar';
import PageBody from '../../shared/ui/surface/PageBody';
import { cx } from '../../shared/ui/surface/cx';
import { useAuth } from '../../../contexts/AuthContext';
import { useData } from '../../../contexts/DataContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import apiService from '../../../services/apiService';
import { moduleSpec } from '../../../lib/modules';
import { parseAddress, takeHeldChangelogAnchor, viewForLink } from '../../../lib/addressable';
import { consoleAddressPage } from '../../../lib/navManifest';
import { prefersReducedMotion } from '../../../lib/motion';
import { briefingViewerAllowed } from '../../../lib/releaseBriefing';
import { RELEASE_KEY } from '../../../lib/version';
import {
    PERMISSION_WORDS, RELEASES, releaseAnchor, releaseIsoDate,
    type ChangelogLink, type Release, type ReleaseLine,
} from '../../../lib/changelog/releases';
import { compareVersions } from '../../../lib/changelog/compareVersions';
import {
    affectsReader, lastReadRelease, linkOpens, readLastRead, readReadChoice, writeLastRead, writeReadChoice, type ReadChoice,
} from '../../../lib/changelog/readerFacts';
import {
    SEARCH_MAX, branchRelease, forYouIdOf, isPrevious, kindIdOf, kindsOf, lineIdOf, lineMatches, releaseTreatment, searchWords,
    timelineNodes, whatChangedHome, type RailKind,
} from '../../../lib/changelog/pageShape';
import { landCredits, type CreditPerson } from '../../../lib/changelog/credits';
import WhatChangedForYou, { type WhatChangedLanding, type WhatChangedState } from './WhatChangedForYou';
import HelpFrame from './HelpFrame';
import ReleaseSection, { type ReleaseView } from './changelog/ReleaseSection';
import ReleaseRail from './changelog/ReleaseRail';
import WhereBar from './changelog/WhereBar';
import { useReleaseSpy, type SpiedPart } from './changelog/useReleaseSpy';
import { LinePageContext, type LinePage } from './changelog/linePage';

interface ChangeLogViewProps {
    /** The release list (tests stand in for it); the real one by default. */
    releases?: readonly Release[];
}

type CreditsRead = { state: 'none' } | { state: 'reading' } | { state: 'failed' } | { state: 'done'; byKey: Map<string, readonly CreditPerson[]> };

/**
 * Reported by: the reader's own org's members who reported what a line fixed and ticked "Name me on the changelog". Read
 * once when the changelog opens, for a signed-in member who is not a Client (by the system Client ROLE ID; the server
 * refuses a Client too). A read that fails says so once, above the releases, never a line claiming nobody reported it.
 */
function useCredits(read: boolean): { credits: CreditsRead; retry: () => void } {
    const [credits, setCredits] = useState<CreditsRead>({ state: 'reading' });
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!read) return undefined;
        let live = true;
        apiService.getStateSubset('changelog_credits')
            .then((raw: unknown) => {
                if (!live) return;
                const byKey = landCredits(raw);
                setCredits(byKey ? { state: 'done', byKey } : { state: 'failed' });
            })
            .catch(() => { if (live) setCredits({ state: 'failed' }); });
        return () => { live = false; };
    }, [read, attempt]);
    const retry = useCallback(() => {
        setCredits({ state: 'reading' });
        setAttempt((n) => n + 1);
    }, []);
    return { credits: read ? credits : { state: 'none' }, retry };
}

/** The anchor the address names after its #, or null (none, or one that cannot be read). */
function anchorInAddress(): string | null {
    try {
        const raw = window.location.hash.slice(1);
        return raw === '' ? null : decodeURIComponent(raw);
    } catch {
        return null;
    }
}

/** "You last read 15.5.0": between the cards, or a row inside the Previous releases panel. */
function SinceDivider({ version, inside }: { version: string; inside: boolean }) {
    return (
        <div
            role="separator"
            aria-label={`You last read ${version}`}
            data-testid="changelog-since-divider"
            className={cx('flex items-center gap-3', inside && 'border-t border-line-2 px-4 py-2 first:border-t-0 @min-[40rem]/rel:px-6')}
        >
            <span className="h-px grow bg-accent-line" aria-hidden="true" />
            <MonoLabel size="sm" tone="accent" weight="bold">{`You last read ${version}`}</MonoLabel>
            <span className="h-px grow bg-accent-line" aria-hidden="true" />
        </div>
    );
}

type Show = 'all' | 'mine';

const viewOf = (r: Release): ReleaseView => ({
    id: releaseAnchor(r.version), version: r.version, title: r.title, date: r.date, summary: r.summary, yanked: r.yanked === true,
    lines: r.lines, treatment: releaseTreatment(r),
});

/**
 * Help's Changelog (shorter, two columns, a timeline, the history as one-liners). A split page: the filter bar across the top, then the timeline sticking beside
 * the releases (a bar and a Releases sheet under 800px of content). Each v16 release is a card, and in Short every line is a headline whose lead opens its body in
 * place (16.0.0's kinds folded past six lines, What changed for you at its head). The eight releases before v16 sit in one Previous releases panel as one-line
 * rows. Every line keeps its words, key and anchor: a lead opens its body in place, "74 more in Changed" a kind, Read: In full the whole page, and the search any
 * word; a notice that lands on a line opens it.
 */
const ChangeLogView: React.FC<ChangeLogViewProps> = ({ releases = RELEASES }) => {
    const { currentUser } = useAuth();
    const { orgMeta } = useData();
    const { releaseBriefing } = useConfig();
    const gate = useViewGateContext();
    const nav = useNavActions();
    const selfId = typeof currentUser?.id === 'number' ? currentUser.id : null;
    const newest = releases[0]?.version ?? null;
    const scrollerRef = useRef<HTMLDivElement>(null);

    // Since you last read: taken once as the page opens, then this visit is the one read.
    const [lastRead] = useState<string | null>(() => readLastRead(selfId));
    useEffect(() => { if (newest !== null) writeLastRead(selfId, newest); }, [selfId, newest]);
    const dividerAbove = lastReadRelease(lastRead, releases);
    const lastReadVersion = dividerAbove !== null ? lastRead : null;
    const isNew = (version: string) => lastReadVersion !== null && (compareVersions(version, lastReadVersion) ?? 0) > 0;

    const views = useMemo(() => releases.map(viewOf), [releases]);

    // The filters: Everything or Affects me, the Module facet, the search; and how lines read (kept per member in this browser).
    const [show, setShow] = useState<Show>('all');
    const [module, setModule] = useState<string | null>(null);
    const [term, setTerm] = useState('');
    const [readMode, setReadMode] = useState<ReadChoice>(() => readReadChoice(selfId));
    // The box takes each key at once; the page (filtering, drawing every kept line whole, marking) follows a step behind, so
    // typing never waits on it.
    const searched = useDeferredValue(term);
    const words = useMemo(() => searchWords(searched), [searched]);
    const searching = words.length > 0;

    // A notice naming the line a card shipped in lands on it (lib/help/landing.ts), taken once as the page opens. The page opens on
    // Everything with no search, the line's kind unfolded and the line open from the first paint; then the line is brought into
    // view, focused and ringed. A key this build lacks lands on the page as it is.
    const [landed] = useState(() => takeHelpLanding('changelog'));
    const [landedAt] = useState(() => {
        if (landed === null) return null;
        for (const v of views) {
            const at = v.lines.findIndex((l) => l.key === landed);
            if (at >= 0) return { line: lineIdOf(v.id, v.lines[at], at), kind: kindIdOf(v.id, v.lines[at].type) };
        }
        return null;
    });
    const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(landedAt ? [landedAt.line] : []));
    const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set(landedAt ? [landedAt.kind] : []));
    useEffect(() => {
        if (landed === null) return;
        const el = document.querySelector<HTMLElement>(`[data-release-line="${landed}"]`);
        el?.scrollIntoView?.({ block: 'center' });
        el?.focus({ preventScroll: true });
    }, [landed]);

    // What changed for you: the home card's See all and fold row and the release band's link land on it with every row drawn
    // (lib/help/landing.ts). Taken once as the page opens, whoever the viewer (a Client too, so nothing stays held), and heard
    // while the page is up. A line a notice names comes first.
    const briefingAllowed = briefingViewerAllowed(currentUser, orgMeta?.clientRoleId);
    const [wholeAtOpen] = useState(() => takeWhatChangedWhole());
    const [land, setLand] = useState<WhatChangedLanding>(() => ({ seq: wholeAtOpen ? 1 : 0, scroll: landed === null }));
    useEffect(() => onWhatChangedWhole(() => setLand((l) => ({ seq: l.seq + 1, scroll: true }))), []);
    const [forYou, setForYou] = useState<WhatChangedState>(null);
    const briefingLine = releaseBriefing?.version ?? RELEASE_KEY;
    const home = useMemo(() => whatChangedHome(releases, briefingLine), [releases, briefingLine]);
    const homeId = useMemo(() => (home === null ? null : releaseAnchor(home)), [home]);
    // One element, kept while nothing it shows changes, so the release that holds it is not drawn again as the reader scrolls.
    const whatChanged = useMemo(() => (homeId === null ? null : (
        <WhatChangedForYou land={land} id={forYouIdOf(homeId)} className="col-span-full mt-4" onState={setForYou} />
    )), [land, homeId]);

    // A version's link (`#v16.0.0`, Copy link on its heading) opens the page on that version, taken once as the page opens and
    // again whenever the address's anchor changes; a notice's line, then a landing on What changed for you, come first. Only a
    // version's own section is followed. A link opened signed out comes back from the sign-in without its anchor, which the login
    // parked beside its query (lib/addressable.ts).
    const follow = useCallback((id: string | null, smooth = false): boolean => {
        const el = id === null ? null : document.getElementById(id);
        if (!el?.hasAttribute('data-release-anchor')) return false;
        el.scrollIntoView?.({ block: 'start', behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto' });
        el.focus({ preventScroll: true });
        return true;
    }, []);
    const [anchored] = useState(() => { const held = takeHeldChangelogAnchor(); return anchorInAddress() ?? held; });
    const [followAtOpen] = useState(() => landed === null && !(wholeAtOpen && briefingAllowed));
    useEffect(() => {
        if (followAtOpen) follow(anchored);
        const onHash = () => { follow(anchorInAddress()); };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
    }, [anchored, followAtOpen, follow]);

    const { credits, retry } = useCredits(selfId !== null && !gate.isClient);

    const affects = useCallback((l: ReleaseLine) => affectsReader(l, gate), [gate]);
    const allLines = useMemo(() => releases.flatMap((r) => r.lines), [releases]);
    const mineCount = allLines.filter(affects).length;
    const modules = useMemo(() => {
        const counts = new Map<string, number>();
        for (const l of allLines) if (l.module !== null) counts.set(l.module, (counts.get(l.module) ?? 0) + 1);
        return [...counts].map(([key, count]) => ({ value: key, label: moduleSpec(key)?.name ?? key, count }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }, [allLines]);
    const shown = useCallback((l: ReleaseLine) => (show === 'all' || affects(l)) && (module === null || l.module === module)
        && lineMatches(l, words, l.module === null ? null : moduleSpec(l.module)?.name ?? null, l.permission === null ? null : PERMISSION_WORDS[l.permission] ?? null),
    [show, affects, module, words]);
    const narrowed = show !== 'all' || module !== null || searching;
    const keptTotal = narrowed ? allLines.filter(shown).length : allLines.length;
    const showEverything = useCallback(() => { setShow('all'); setModule(null); setTerm(''); }, [setShow, setModule, setTerm]);

    const open = useCallback((link: ChangelogLink) => {
        if (!link.to.startsWith('?')) { nav.setActiveView(viewForLink(link.to)); return; }
        const address = parseAddress(link.to);
        if (address.view === 'admin' && address.page !== undefined) {
            const page = consoleAddressPage(address.page, address.pageFallbacks, gate);
            if (page !== null) nav.openConsole(page, address.item ?? null, address.recordTab ?? 'record');
            return;
        }
        // v16 Events EB: an Operations address opens the tab it names (Open Events), never the board by default.
        if (address.view === 'operations') { nav.openOperations(address.opsTab ?? null); return; }
        if (address.view) nav.setActiveView(address.view);
    }, [nav, gate]);

    const setLineOpen = useCallback((id: string, isOpen: boolean) => setOpened((s) => {
        const next = new Set(s);
        if (isOpen) next.add(id); else next.delete(id);
        return next;
    }), []);
    const setKindOpen = useCallback((id: string, isOpen: boolean) => setUnfolded((s) => {
        if (s.has(id) === isOpen) return s;
        const next = new Set(s);
        if (isOpen) next.add(id); else next.delete(id);
        return next;
    }), []);
    const isUnfolded = useCallback((id: string) => unfolded.has(id), [unfolded]);

    const linePage: LinePage = useMemo(() => ({
        affects,
        people: (l) => (l.key !== null && credits.state === 'done' ? credits.byKey.get(l.key) ?? [] : []),
        link: (l) => (linkOpens(l.link, gate, selfId) ? l.link : null),
        onOpenLink: open,
        words,
        isOpen: (id) => opened.has(id),
        setOpen: setLineOpen,
        landed: landedAt === null ? null : landed,
    }), [affects, credits, gate, selfId, open, words, opened, setLineOpen, landedAt, landed]);

    // Where the reader is: the timeline's light, the lit card and the narrow bar.
    const releaseIds = useMemo(() => views.map((v) => v.id), [views]);
    const branchVersion = useMemo(() => branchRelease(releases), [releases]);
    const branchId = branchVersion === null ? null : releaseAnchor(branchVersion);
    const branchLines = branchVersion === null ? [] : releases.find((r) => r.version === branchVersion)?.lines ?? [];
    const branchKinds: RailKind[] = kindsOf(branchLines.filter(shown)).map((k) => ({ type: k.type, kept: k.lines.length }));
    const parts: SpiedPart[] = [
        ...(forYou !== null && homeId !== null ? [{ id: forYouIdOf(homeId), release: homeId }] : []),
        ...(branchId !== null ? branchKinds.map((k) => ({ id: kindIdOf(branchId, k.type), release: branchId })) : []),
    ];
    const spy = useReleaseSpy(scrollerRef, releaseIds, parts);
    const { hold } = spy;

    // A timeline press: its anchor written in place (no history entry, no hashchange), the release brought to the top and focused.
    // A modified or middle click is the browser's (a new tab opens on the version through the anchor).
    const [arrival, setArrival] = useState<{ id: string; n: number } | null>(null);
    // The arrival's hairline draws once: when the reader moves on from that release it is gone, and coming back by scrolling
    // never draws it again (only another press does).
    if (arrival !== null && spy.active !== arrival.id) setArrival(null);
    const go = useCallback((id: string, e?: React.MouseEvent<HTMLAnchorElement>) => {
        if (e && (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
        e?.preventDefault();
        try {
            const url = new URL(window.location.href);
            url.hash = id;
            window.history.replaceState(window.history.state, '', url.toString());
        } catch {
            // An address the browser will not write: the page still goes there.
        }
        hold(id);
        if (follow(id, true)) setArrival((a) => ({ id, n: (a?.n ?? 0) + 1 }));
    }, [hold, follow]);
    const toPart = (id: string) => {
        const heading = homeId !== null && id === forYouIdOf(homeId)
            ? document.getElementById(id)?.querySelector<HTMLElement>(':scope > h3') ?? null
            : document.getElementById(`${id}-heading`);
        if (!heading) return;
        hold(id);
        heading.scrollIntoView?.({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        heading.focus({ preventScroll: true });
    };

    // Read: Short or In full. The release the reader is in comes back to the top, so the page growing above them keeps their place.
    const readScrollRef = useRef<string | null>(null);
    const chooseRead = (mode: ReadChoice) => {
        readScrollRef.current = spy.active;
        setReadMode(mode);
        writeReadChoice(selfId, mode);
    };
    useLayoutEffect(() => {
        const id = readScrollRef.current;
        readScrollRef.current = null;
        const el = id === null ? null : document.getElementById(id);
        const scroller = scrollerRef.current;
        if (!el || !scroller) return;
        if (el.getBoundingClientRect().top < scroller.getBoundingClientRect().top) el.scrollIntoView?.({ block: 'start' });
    }, [readMode]);

    const narrowing = narrowed
        ? [show === 'mine' ? 'Affects me' : null, module === null ? null : moduleSpec(module)?.name ?? module, searching ? `“${searched.trim()}”` : null]
            .filter((w): w is string => w !== null).join(', ')
        : null;
    const railRows = timelineNodes({
        releases: releases.map((r) => ({
            id: releaseAnchor(r.version), version: r.version, title: r.title, date: releaseIsoDate(r.date), yanked: r.yanked === true,
            total: r.lines.length, kept: narrowed ? r.lines.filter(shown).length : r.lines.length,
        })),
        dividerAbove,
        lastRead: lastReadVersion,
        branch: branchVersion === null ? null : { version: branchVersion, kinds: branchKinds },
        forYou: forYou !== null && home !== null ? { version: home, count: forYou === 'failed' ? 'failed' : forYou.rows } : null,
    });
    const rail = {
        rows: railRows, narrowed, narrowing, onShowEverything: showEverything, active: spy.active, activePart: spy.activePart, onPart: toPart,
    };
    const here = views.find((v) => v.id === spy.active) ?? null;

    const current = views.filter((v) => !isPrevious(v.version));
    const previous = views.filter((v) => isPrevious(v.version));
    const previousLit = previous.some((v) => v.id === spy.active);
    const sectionProps = (v: ReleaseView) => ({
        release: v,
        current: v.version === newest,
        isNew: isNew(v.version),
        shown,
        narrowed,
        mode: readMode,
        searching,
        isUnfolded,
        setUnfolded: setKindOpen,
        inView: spy.active === v.id,
        arrived: arrival !== null && arrival.id === v.id ? arrival.n : null,
        onShowEverything: showEverything,
    });

    return (
        <HelpFrame tab="changelog" meta={lastReadVersion !== null ? `You last read ${lastReadVersion}` : undefined}>

            {/* relative: the scroller holds its own positioned parts (each Copy link's sr-only status), so none sizes #main and a jump never scrolls the frame away. */}
            <div ref={scrollerRef} className="relative min-h-0 flex-1 overflow-y-auto" data-page-scroll="">
            <PageBody width="split" className="@container/cl py-5 md:py-7">
            <LinePageContext value={linePage}>

                {/* Releases only: MyRSI's resolved incidents are What's working's. */}
                <FilterBar
                    label="Filter the changelog"
                    search={{ value: term, onChange: (v) => setTerm(v.slice(0, SEARCH_MAX)), placeholder: 'Search changes', label: 'Search the changelog', maxLength: SEARCH_MAX }}
                    quick={{
                        label: 'Show',
                        options: [
                            { key: 'all', label: 'Everything', count: allLines.length },
                            { key: 'mine', label: 'Affects me', count: mineCount },
                        ],
                        value: show,
                        onChange: (k) => setShow(k === 'mine' ? 'mine' : 'all'),
                        defaultValue: 'all',
                    }}
                    facets={modules.length > 0 ? [{ key: 'module', name: 'Module', value: module, options: modules, onChange: (v) => setModule(typeof v === 'string' ? v : null), anyLabel: 'Any', anyCount: null }] : undefined}
                    count={{ shown: keptTotal, total: allLines.length, noun: 'changes', nounOne: 'change', narrowedOnly: true }}
                    viewLabel="Read"
                    view={(
                        <Segmented
                            label="How lines read"
                            size="sm"
                            options={[{ value: 'short', label: 'Short' }, { value: 'full', label: 'In full' }]}
                            value={readMode}
                            onChange={(v) => chooseRead(v === 'full' ? 'full' : 'short')}
                        />
                    )}
                    onClearAll={showEverything}
                />

                <WhereBar
                    className="mt-4 @min-[50rem]/cl:hidden"
                    here={here === null ? null : { label: here.version, title: here.title }}
                    rail={rail}
                    onGo={go}
                />

                <div className="mt-4 grid grid-cols-1 items-start [--kind-top:3.75rem] @min-[50rem]/cl:mt-6 @min-[50rem]/cl:[--kind-top:0.75rem] @min-[50rem]/cl:grid-cols-[216px_minmax(0,1fr)] @min-[50rem]/cl:gap-x-7 @min-[60rem]/cl:grid-cols-[248px_minmax(0,1fr)] @min-[60rem]/cl:gap-x-10">
                    <ReleaseRail {...rail} variant="rail" onGo={go} className="hidden @min-[50rem]/cl:block" />

                    <div className="min-w-0 space-y-4" data-reading-column="">
                        {credits.state === 'failed' && (
                            <ReadFailed density="line" words="Couldn’t load who reported these." onRetry={retry} data-testid="changelog-credits-failed" />
                        )}

                        {narrowed && keptTotal === 0 && (
                            <EmptyNote
                                density="block"
                                words="Nothing in the changelog matches."
                                action={<ActionButton variant="ghost" size="sm" onClick={showEverything}>Show everything</ActionButton>}
                            />
                        )}

                        {current.map((v) => (
                            <React.Fragment key={v.id}>
                                {v.version === dividerAbove && lastReadVersion !== null && <SinceDivider version={lastReadVersion} inside={false} />}
                                <ReleaseSection {...sectionProps(v)} whatChanged={v.version === home ? whatChanged : undefined} />
                            </React.Fragment>
                        ))}

                        {previous.length > 0 && (
                            <>
                                <SectionHead as="h2" size="xs" rule title="Previous releases" className="pt-4" />
                                <Panel
                                    padding="none"
                                    clip={false}
                                    className={cx('@container/rel transition-[border-color] duration-200', previousLit && 'border-l-accent')}
                                    data-release-card="previous"
                                    data-in-view={previousLit ? '' : undefined}
                                >
                                    {previous.map((v, j) => (
                                        <React.Fragment key={v.id}>
                                            {v.version === dividerAbove && lastReadVersion !== null && <SinceDivider version={lastReadVersion} inside />}
                                            <ReleaseSection
                                                {...sectionProps(v)}
                                                ruled={j > 0 && v.version !== dividerAbove}
                                                whatChanged={v.version === home ? whatChanged : undefined}
                                            />
                                        </React.Fragment>
                                    ))}
                                </Panel>
                            </>
                        )}

                        <Panel padding="md" className="@container/attr">
                            <div className="flex flex-col items-center gap-4 text-center @min-[40rem]/attr:flex-row @min-[40rem]/attr:text-left">
                                <div className="flex size-12 shrink-0 items-center justify-center rounded-inset border border-accent-line bg-accent-soft">
                                    <i className="fa-solid fa-code text-[18px] text-accent" aria-hidden="true"></i>
                                </div>
                                <div className="min-w-0">
                                    <MonoLabel as="p" size="xs" tone="accent" weight="bold" className="m-0">Application Attribution</MonoLabel>
                                    <p className="m-0 mt-1 text-section text-ink">Built by <span className="text-accent">Jenk0</span></p>
                                    <MonoLabel as="p" size="xs" tone="mute" className="m-0 mt-1">Referral Code: <a href="https://www.robertsspaceindustries.com/enlist?referral=STAR-2GNM-TTHD" className="text-accent hover:underline">STAR-2GNM-TTHD</a></MonoLabel>
                                </div>
                                <MonoLabel as="p" size="xs" tone="mute" className="m-0 @min-[40rem]/attr:ml-auto @min-[40rem]/attr:text-right">
                                    STC-2955 Compliance Confirmed <span className="text-faint">·</span> Source Available, Noncommercial (with attribution)
                                </MonoLabel>
                            </div>
                        </Panel>
                    </div>
                </div>
            </LinePageContext>
            </PageBody>
            </div>
        </HelpFrame>
    );
};

export default ChangeLogView;
