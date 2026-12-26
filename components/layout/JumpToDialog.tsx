import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigation } from '../../contexts/NavigationContext';
import { useSearch } from '../../contexts/SearchContext';
import { ActionButton, Field, Modal, MonoLabel, TextInput } from '../shared/ui';
import { canOpenConsolePage, navItemMatches, visibleNav, visibleOffSidebarPlaces, type NavItem } from '../../lib/navManifest';
import { CONSOLE_AREAS, CONSOLE_NAV_LABEL, CONSOLE_PAGES, type ConsolePageId } from '../../lib/adminConsole/pages';
import { moduleJumpRows, modulePageOf, type ModuleAddress } from '../../lib/moduleNav';
import { useViewGateContext } from '../../hooks/useJumpTo';
import { addSearchRecent, RECENTS_FAILED_WORDS, RECENTS_PARTLY_WORDS, useSearchRecents } from '../../hooks/useSearchRecents';
import { bridgeWords, isQuickBridge, QUICK_FIND_MAX, quickFind, withBridge } from '../../lib/search/quickFind';
import { pagesById, rankPages, wikiPageRecord } from '../views/wiki/wikiJumpModel';
import type { SearchedKind, SearchRecord } from '../../lib/search/kinds';
import { useJumpToSources } from './jumpToSourcesContext';
import { useSubsetCurrent, useWatchSubset } from '../../contexts/useWatchSubset';
import { useIsFetching } from '../../contexts/useIsFetching';
import { recordLinkOpens, recordLinkView } from '../views/search/recordOpens';
import { onIntent, preloadConsolePage, preloadView } from '../../lib/screenPreload';

/**
 * "Jump to…" — the shell's ⌘K.
 *
 * A kit Modal over `visibleNav(ctx)`: the pinned destinations first, then each group's items with the group word as a mono prefix, then
 * the foot row's (Help, the Admin console) — ONLY destinations this viewer can open, from the one manifest the sidebar renders and the
 * deep-link gate answers from, so the palette can never advertise a place the sidebar hides. Type to filter, ↑/↓ to move, Enter to go
 * (`setActiveView`), Esc to close.
 *
 * No entity search, nothing fetched from the server. A module may not add a second
 * search, and this is not one.
 *
 * The admin console's pages are destinations too ("Jump to any setting…", 1b) — each page the viewer can open
 * (lib/navManifest.ts canOpenConsolePage, the console's own gate), with its area as the prefix. Opened from
 * inside the console they lead the list; elsewhere they appear once the member types.
 *
 * Code of its own: components/layout/JumpTo.tsx, mounted once in DashboardApp's authed tree (beside `<AddressableRecords
 * />`), keeps the shortcut and the `app:jump-to` event the sidebar's button dispatches (`useJumpTo`) and draws this once its
 * code is here. The dialog is mounted only while open, so every opening starts with an empty filter.
 */

/**
 * A row is a destination; a record the browser already holds, offered by lib/search/quickFind.ts on the ladder's first three
 * rungs (at most eight, after the destinations, which keep their order); a recent (the field empty: eight re-checked on open,
 * hooks/useSearchRecents.ts); or the bridge, LAST for any term typed: "Search everything", which hands the term to the Search
 * page through SearchContext (memory, never the address bar). Jump to claims no completeness and draws no provenance, and asks
 * the server nothing but the recents' re-check. `/onlycitizens` keeps its escape hatch. Inside the Wiki its pages lead (the
 * Wiki's own jump is this one), ranked as the Wiki ranks them (components/views/wiki/wikiJumpModel.ts, on the same ladder), at
 * most eight, the newest first while the field is empty, as console pages lead inside the console.
 */
type Row =
    | { id: string; kind: 'nav'; item: NavItem; /** The group word for a grouped destination; null for a pinned one. */ group: string | null }
    | { id: string; kind: 'console'; page: ConsolePageId; label: string; /** "Admin console · Structure". */ where: string }
    /** A module's section, from the same list as its header (lib/moduleNav.ts). */
    | { id: string; kind: 'module'; label: string; icon: string; module: string; address: ModuleAddress }
    /** A held record (quick find) or a recent (the field empty), opened at its own address. */
    | { id: string; kind: 'record'; record: SearchRecord; recent: boolean }
    | { id: string; kind: 'search'; query: string }
    | { id: string; kind: 'onlycitizens' };

const ONLYCITIZENS_COMMAND = '/onlycitizens';

const AREA_WORD: ReadonlyMap<string, string> = new Map(CONSOLE_AREAS.map((a) => [a.id, a.label]));

/** The console pages as palette rows: Home is the console itself (its nav row), so it is not repeated. */
const CONSOLE_ROWS = CONSOLE_PAGES.filter((p) => p.id !== 'home').map((p) => {
    const area = p.area ? AREA_WORD.get(p.area) ?? '' : '';
    return { page: p.id, label: p.label, area, where: area ? `${CONSOLE_NAV_LABEL} · ${area}` : CONSOLE_NAV_LABEL };
});

/** How long a row stays the one Enter would open before its screen's code is started: typing past it starts nothing. */
const ACTIVE_MS = 150;

const OPTION = 'flex items-center gap-3 min-h-11 px-3 rounded-lg cursor-pointer select-none transition-[background-color,color] duration-150';
const OPTION_ACTIVE = 'bg-accent-soft text-ink';
const OPTION_IDLE = 'text-ink-2 hover:bg-ghost';

/** A record row's glyph and the word beside it. */
const RECORD_FACE: Readonly<Record<SearchedKind, { icon: string; word: string }>> = Object.freeze({
    member: { icon: 'fa-user', word: 'PERSON' },
    request: { icon: 'fa-life-ring', word: 'REQUEST' },
    operation: { icon: 'fa-crosshairs', word: 'OPERATION' },
    event: { icon: 'fa-calendar-day', word: 'EVENT' },
    subject: { icon: 'fa-user-secret', word: 'SUBJECT' },
    report: { icon: 'fa-file-lines', word: 'REPORT' },
    advisory: { icon: 'fa-triangle-exclamation', word: 'ADVISORY' },
    case: { icon: 'fa-people-group', word: 'CASE' },
    wiki: { icon: 'fa-book-open', word: 'PAGE' },
    hull: { icon: 'fa-jet-fighter-up', word: 'SHIP' },
    stock: { icon: 'fa-boxes-stacked', word: 'STOCK' },
    listing: { icon: 'fa-store', word: 'LISTING' },
    contract: { icon: 'fa-file-signature', word: 'CONTRACT' },
    ledger: { icon: 'fa-vault', word: 'LEDGER LINE' },
    course: { icon: 'fa-graduation-cap', word: 'COURSE' },
    law: { icon: 'fa-landmark', word: 'LAW' },
    order: { icon: 'fa-gavel', word: 'ORDER' },
    partner: { icon: 'fa-handshake', word: 'PARTNER' },
    blueprint: { icon: 'fa-scroll', word: 'BLUEPRINT' },
});

export default function JumpToDialog({ onClose, onNavigate }: { onClose: () => void; onNavigate?: () => void }) {
    const { activeView, setActiveView, setIsOnlyCitizensOpen, openConsole, openFinances, openFleet, openFleetAct, openGovernment, openIntel, openPeopleOps, openAcademy, openWiki, openMarketplace, openAlliances } = useNavigation();
    const { setGlobalSearchQuery } = useSearch();
    const ctx = useViewGateContext();
    // While open the palette shows the held Wiki tree and Government's sections, so it follows both; a slice an earlier
    // screen left is caught up as it opens (DataProvider's first watch), and a slice never read stays unread.
    useWatchSubset('wiki');
    useWatchSubset('government', ctx.governmentsEnabled);
    // A tree an earlier screen read and left has followed no signal since (a page reclassified, put behind a marker or deleted):
    // none of its pages is offered until the catch-up lands (useSubsetCurrent; the read's end re-renders this, useIsFetching).
    const wikiCurrent = useSubsetCurrent('wiki');
    useIsFetching('wiki');
    const sources = useJumpToSources();
    const recents = useSearchRecents(sources?.scope ?? null, true);
    const allCandidates = sources?.candidates;
    const candidates = wikiCurrent ? allCandidates : allCandidates?.filter((c) => c.record.kind !== 'wiki');
    const heldPages = wikiCurrent ? sources?.wikiPages : undefined;
    const scope = sources?.scope ?? null;
    const listId = useId();
    const listRef = useRef<HTMLUListElement>(null);
    const [query, setQuery] = useState('');
    const [active, setActive] = useState(0);

    const rows = useMemo<Row[]>(() => {
        const raw = query.trim();
        const q = raw.toLowerCase();
        if (q === ONLYCITIZENS_COMMAND) return [{ id: `${listId}-onlycitizens`, kind: 'onlycitizens' }];
        const nav = visibleNav(ctx);
        const all: Array<{ item: NavItem; group: string | null }> = [
            ...nav.pinned.map(item => ({ item, group: null })),
            ...nav.groups.flatMap(g => g.items.map(item => ({ item, group: g.label }))),
            ...nav.foot.map(item => ({ item, group: null })),
        ];
        // A place with no sidebar row (External Tools) is found by its word, typed; it is never in the unfiltered list.
        const offSidebar = q ? visibleOffSidebarPlaces(ctx).map(item => ({ item, group: null })) : [];
        const navRows: Row[] = (q ? [...all, ...offSidebar].filter(r => navItemMatches(r.item, q)) : all)
            .map(r => ({ ...r, kind: 'nav' as const, id: `${listId}-${r.item.view}` }));
        const inConsole = activeView === 'admin';
        const consoleRows: Row[] = (q || inConsole)
            ? CONSOLE_ROWS
                .filter(c => canOpenConsolePage(c.page, ctx))
                // By the page's own word or its area's — never by "Admin Console", which every row shares.
                .filter(c => !q || c.label.toLowerCase().includes(q) || c.area.toLowerCase().includes(q))
                .map(c => ({ id: `${listId}-console-${c.page}`, kind: 'console' as const, page: c.page, label: c.label, where: c.where }))
            : [];
        // A module's sections (typed only, by the section's own word), never twice: a section whose address is already a
        // sidebar destination (Blueprints) is that row.
        const navViews = new Set(all.map(r => r.item.view));
        const moduleRows: Row[] = q
            ? moduleJumpRows(ctx)
                // By its own word, or an old name it carries (Intelligence's Advisories answers to "caution notes").
                .filter(m => m.label.toLowerCase().includes(q) || (m.keywords ?? []).some(k => k.toLowerCase().includes(q)))
                .filter(m => modulePageOf(m.address) !== null || !navViews.has(m.address.view))
                .map(m => ({ id: `${listId}-module-${m.id}`, kind: 'module' as const, label: m.label, icon: m.icon, module: m.module, address: m.address }))
            : [];
        // A row named by what was typed comes before one found only by a keyword: "warehouse" is the Warehouse section
        // first, then the Logistics hub that lists it among its words.
        const named = (w: string | undefined) => { const s = (w ?? '').toLowerCase(); return s.startsWith(q) || s.split(/\s+/).some(x => x.startsWith(q)); };
        const byName = (r: Row) => (r.kind === 'nav' ? named(r.item.label) : r.kind === 'module' && named(r.label));
        const ranked = q
            ? [...navRows.filter(byName), ...moduleRows.filter(byName), ...navRows.filter(r => !byName(r)), ...moduleRows.filter(r => !byName(r))]
            : [...navRows, ...moduleRows];
        const destinations = inConsole ? [...consoleRows, ...ranked] : [...ranked, ...consoleRows];
        const recordRow = (record: SearchRecord, recent: boolean): Row => ({ id: `${listId}-${recent ? 'recent' : 'record'}-${record.kind}-${record.id}`, kind: 'record', record, recent });
        // A record is offered only when this viewer can open it, as a Search row opens (recordLinkOpens): its view open to
        // them, a person only on the directory (the people held are the directory's, and a recent person came back from the
        // re-check, which names only the live members off the Client role: the directory's rule).
        const directory = new Set([...(candidates ?? []).map((c) => c.record), ...recents.records].filter((r) => r.kind === 'member').map((r) => Number(r.id)));
        const people = { selfId: scope?.memberId ?? null, onDirectory: (id: number) => directory.has(id) };
        const opens = (record: SearchRecord) => recordLinkOpens(record.link, ctx, people);
        const inWiki = activeView === 'wiki';
        const wikiPages = heldPages ?? [];
        const wikiById = inWiki ? pagesById(wikiPages) : null;
        const recentIds = new Set(recents.records.map((r) => `${r.kind}:${r.id}`));
        const wikiRows: Row[] = wikiById
            ? rankPages(wikiPages, raw, QUICK_FIND_MAX).filter((s) => q || !recentIds.has(`wiki:${s.page.id}`)).map((s) => wikiPageRecord(s.page, wikiById)).filter(opens).map((r) => recordRow(r, false))
            : [];
        // The field empty: the recents first, drawn only from their re-check's answer, then (inside the Wiki) its pages, then
        // every destination.
        if (!q) return [...recents.records.filter(opens).map((r) => recordRow(r, true)), ...wikiRows, ...destinations];
        // Typed: the destinations in their order (a destination named by the term stays the first Enter), then the records the
        // browser holds, then the bridge, always last.
        // Inside the Wiki its pages lead, and are not offered twice.
        const held = (inWiki ? (candidates ?? []).filter((c) => c.record.kind !== 'wiki') : candidates ?? []).filter((c) => opens(c.record));
        const records = quickFind(raw, held).map((h) => recordRow(h.record, false));
        return withBridge([...wikiRows, ...destinations, ...records], raw).map((r): Row => (isQuickBridge(r) ? { id: `${listId}-search`, kind: 'search', query: r.term } : r));
    }, [ctx, query, listId, activeView, recents.records, candidates, heldPages, scope]);

    // The active row is derived, never stored out of range: a filter that shrinks the list
    // clamps it, and an empty list has none.
    const activeIndex = rows.length === 0 ? -1 : Math.min(active, rows.length - 1);
    const activeRow = activeIndex === -1 ? null : rows[activeIndex];

    useEffect(() => {
        if (!activeRow) return;
        const el = listRef.current?.querySelector<HTMLElement>(`[id="${activeRow.id}"]`);
        // jsdom has no scrollIntoView; a browser keeps the active row in view.
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
    }, [activeRow]);

    // The row about to be opened starts its screen's code (lib/screenPreload.ts): pointed at, pressed, or the one Enter opens.
    const selfId = scope?.memberId ?? null;
    const startCode = useCallback((row: Row) => {
        if (row.kind === 'nav') preloadView(row.item.view);
        else if (row.kind === 'console') preloadConsolePage(row.page);
        else if (row.kind === 'module') preloadView(row.address.view);
        else if (row.kind === 'search') preloadView('search');
        else if (row.kind === 'record') { const v = recordLinkView(row.record.link, selfId); if (v) preloadView(v); }
    }, [selfId]);
    useEffect(() => {
        if (!activeRow) return undefined;
        const t = window.setTimeout(() => startCode(activeRow), ACTIVE_MS);
        return () => window.clearTimeout(t);
    }, [activeRow, startCode]);

    const go = useCallback((row: Row) => {
        // The shell's press: a boot address still being opened is given up, Home pressed on Home included.
        onNavigate?.();
        if (row.kind === 'search') {
            setGlobalSearchQuery(row.query);
            setActiveView('search');
        } else if (row.kind === 'record') {
            if (!sources) return;
            addSearchRecent(sources.scope, row.record);
            sources.openLink(row.record.link);
        } else if (row.kind === 'onlycitizens') {
            setIsOnlyCitizensOpen(true);
        } else if (row.kind === 'console') {
            openConsole(row.page);
        } else if (row.kind === 'module') {
            const a = row.address;
            if ('finance' in a) openFinances(a.finance);
            // A Fleet page, or New diagram (the library, then its dialog, opened once the page is there).
            else if ('fleet' in a) { if (a.act) openFleetAct(a.fleet, a.act); else openFleet(a.fleet); }
            // A Government page, or a flow its header offers there (Refer a case), opened once the page is there.
            else if ('government' in a) openGovernment(a.government, null, a.act ?? null);
            // An Intelligence page, a flow its header offers (opened once the page is there), or the Index's filter.
            else if ('intel' in a) openIntel(a.intel, { ...(a.act ? { act: a.act } : {}), ...(a.has ? { has: a.has } : {}) });
            // A People Ops page and tab, or a flow its header offers there (opened once the page is there).
            else if ('peopleOps' in a) openPeopleOps(a.peopleOps, { ...(a.tab !== undefined ? { tab: a.tab } : {}), ...(a.act ? { act: a.act } : {}) });
            // An Academy page, or New course (Courses, then the form, opened once the page is there).
            else if ('academy' in a) openAcademy(a.academy, a.act ? { act: a.act } : {});
            // A Wiki section (Home, Wanted).
            else if ('wiki' in a) openWiki(a.wiki);
            // A Marketplace page, or List something (Listings, then the form, opened once the page is there).
            else if ('marketplace' in a) openMarketplace(a.marketplace, a.act ? { act: a.act } : {});
            // An Alliances page, or Find an org (the Directory, its search focused once the page is there).
            else if ('alliances' in a) openAlliances(a.alliances, a.act ? { act: a.act } : {});
            else setActiveView(a.view);
        } else {
            setActiveView(row.item.view);
        }
        onClose();
    }, [sources, setActiveView, setGlobalSearchQuery, setIsOnlyCitizensOpen, openConsole, openFinances, openFleet, openFleetAct, openGovernment, openIntel, openPeopleOps, openAcademy, openWiki, openMarketplace, openAlliances, onClose, onNavigate]);

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        const n = rows.length;
        switch (e.key) {
            case 'ArrowDown':
                e.preventDefault();
                if (n) setActive((activeIndex + 1) % n);
                return;
            case 'ArrowUp':
                e.preventDefault();
                if (n) setActive((activeIndex - 1 + n) % n);
                return;
            case 'Home':
                e.preventDefault();
                setActive(0);
                return;
            case 'End':
                e.preventDefault();
                if (n) setActive(n - 1);
                return;
            case 'Enter':
                e.preventDefault();
                if (activeRow) go(activeRow);
                return;
            default:
                return;
        }
    };

    return (
        <Modal open onClose={onClose} title="Jump to" size="confirm" consequence={<>Anywhere you can open.<span className="pointer-coarse:hidden" data-testid="jump-keys-hint"> ↑↓ to move, Enter to go.</span></>}>
            <Field label="Name, record or place">
                <TextInput
                    type="text"
                    inputMode="search"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Search, or jump to…"
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={listId}
                    aria-autocomplete="list"
                    aria-activedescendant={activeRow?.id}
                    value={query}
                    onChange={e => { setQuery(e.target.value); setActive(0); }}
                    onKeyDown={onKeyDown}
                />
            </Field>
            {/* The ONE scroll in this dialog. Positioned, so the rows' sr-only text scrolls inside it instead of
                growing the dialog; and short enough beside the filter to fit the kit body's 60dvh, so the body
                never scrolls as well. */}
            <ul ref={listRef} id={listId} role="listbox" aria-label="Destinations" className="relative mt-3 max-h-[min(320px,calc(60dvh-120px))] overflow-y-auto overscroll-contain -mx-1 flex flex-col gap-px">
                {rows.map((row, i) => (
                    <React.Fragment key={row.id}>
                    {row.kind === 'record' && row.recent && i === 0 && (
                        <li role="presentation" className="px-3 pt-1 pb-1"><MonoLabel size="xs" tone="faint">RECENT</MonoLabel></li>
                    )}
                    <li
                        id={row.id}
                        role="option"
                        aria-selected={i === activeIndex}
                        className={`${OPTION} ${i === activeIndex ? OPTION_ACTIVE : OPTION_IDLE}`}
                        // The input keeps focus: a press on a row must not blur it before the click lands.
                        onMouseDown={e => e.preventDefault()}
                        onMouseMove={() => { if (i !== activeIndex) setActive(i); }}
                        onClick={() => go(row)}
                        {...onIntent(() => startCode(row))}
                    >
                        {row.kind === 'nav' ? (
                            <>
                                <i className={`fa-solid ${row.item.icon} w-4 text-center text-dim text-[12px]`} aria-hidden="true" />
                                <span className="flex-1 min-w-0 truncate text-[13px]">{row.item.label}</span>
                                {row.group !== null && (
                                    <>
                                        {/* The accessible name reads "Admin console, Govern", not one run-on word. */}
                                        <span className="sr-only">, </span>
                                        <MonoLabel size="xs" tone="faint">{row.group}</MonoLabel>
                                    </>
                                )}
                            </>
                        ) : row.kind === 'console' ? (
                            <>
                                <i className="fa-solid fa-sliders w-4 text-center text-dim text-[12px]" aria-hidden="true" />
                                <span className="flex-1 min-w-0 truncate text-[13px]">{row.label}</span>
                                <span className="sr-only">, </span>
                                <MonoLabel size="xs" tone="faint">{row.where}</MonoLabel>
                            </>
                        ) : row.kind === 'module' ? (
                            <>
                                <i className={`fa-solid ${row.icon} w-4 text-center text-dim text-[12px]`} aria-hidden="true" />
                                <span className="flex-1 min-w-0 truncate text-[13px]">{row.label}</span>
                                <span className="sr-only">, </span>
                                <MonoLabel size="xs" tone="faint">{row.module}</MonoLabel>
                            </>
                        ) : row.kind === 'record' ? (
                            <>
                                <i className={`fa-solid ${RECORD_FACE[row.record.kind].icon} w-4 text-center text-dim text-[12px]`} aria-hidden="true" />
                                <span className="flex-1 min-w-0 truncate text-[13px]">
                                    {row.record.title}
                                    {row.record.sub !== '' && (
                                        <>
                                            <span className="sr-only">, </span>
                                            <span className="ml-2 text-[12px] text-mute">{row.record.sub}</span>
                                        </>
                                    )}
                                </span>
                                <span className="sr-only">, </span>
                                <MonoLabel size="xs" tone="faint">{RECORD_FACE[row.record.kind].word}</MonoLabel>
                            </>
                        ) : row.kind === 'search' ? (
                            <>
                                <i className="fa-solid fa-magnifying-glass w-4 text-center text-dim text-[12px]" aria-hidden="true" />
                                <span className="flex-1 min-w-0 truncate text-[13px]">{bridgeWords(row.query)}</span>
                                <span aria-hidden="true" className="text-[11px] text-faint">{'⏎'}</span>
                            </>
                        ) : (
                            <>
                                <i className="fa-solid fa-camera-retro w-4 text-center text-dim text-[12px]" aria-hidden="true" />
                                <span className="flex-1 min-w-0 truncate text-[13px]">Open the OnlyCitizens feed</span>
                            </>
                        )}
                    </li>
                    </React.Fragment>
                ))}
            </ul>
            {query.trim() === '' && recents.status === 'failed' && (
                <p role="status" className="px-3 pt-3 text-[12.5px] text-mute">{RECENTS_FAILED_WORDS}</p>
            )}
            {query.trim() === '' && recents.status === 'ready' && (recents.records.length > 0 || recents.partly) && (
                <div className="flex items-center gap-3 px-3 pt-3">
                    {recents.partly
                        ? <p role="status" className="flex-1 min-w-0 text-[12.5px] text-mute">{RECENTS_PARTLY_WORDS}</p>
                        : <span className="flex-1 min-w-0"><MonoLabel size="xs" tone="faint">ON THIS DEVICE ONLY</MonoLabel></span>}
                    <ActionButton variant="link" size="sm" onClick={recents.clear}>Clear</ActionButton>
                </div>
            )}
            {rows.length === 0 && (
                <p role="status" className="px-3 py-3 text-[12.5px] text-mute">No destination matches.</p>
            )}
        </Modal>
    );
}
