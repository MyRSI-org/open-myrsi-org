import React, { ReactNode, useId } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { consolePage, footnotePermission, type ConsolePageId } from '../../../../../lib/adminConsole/pages';
import { consoleIntent } from '../../../../../lib/screenPreload';
import { formatAddress } from '../../../../../lib/addressable';
import { canOpenConsolePage } from '../../../../../lib/navManifest';
import { useConsolePageMeta, pageHasFootnote } from '../../../../../hooks/useConsolePageMeta';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { ActionButton, ModuleHeader, PageBar, type HeaderAct, type ModuleSection, type PageCrumb } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { AREA_DRESS, PAGE_DRESS, TAB_GROUP_STARTS, areaLabel, areaTabs, crumbsOf, othersSentence, pageLabel, tabLabel } from './consoleNav';
import { useAreaMarks } from './areaMarks';
import { useConsoleAddress } from './useConsoleAddress';

/** The crumb you are on: ink, sentence case (the earlier ones are PageBar's quiet CRUMB_BACK). */
export const CONSOLE_CRUMB_HERE = 'text-[13px] font-semibold text-ink';

/**
 * A record's crumbs on the kit PageBar: the page before the record is the way back (`onBack`), never an arrow of the
 * console's own; the area is dropped on a phone where there are three.
 */
function recordCrumbsOf(crumbs: readonly string[], onBack?: () => void): PageCrumb[] {
    return crumbs.map((label, i) => ({
        label,
        ...(i === 0 && crumbs.length > 2 ? { hideNarrow: true } : {}),
        ...(onBack && i === crumbs.length - 2 ? { onClick: onBack } : {}),
    }));
}

/**
 * One console page, on the one navigation pattern (the rail lists areas, an area's pages are its tabs). Top to
 * bottom.
 *
 *   the area's header    the kit ModuleHeader: the area's glyph and name (the h1), then the area's pages the viewer
 *                        opens as its section tabs (`areaTabs`: the Overview first where the area has one and
 *                        two or more pages open), the page on screen `aria-current` and the row's one accent
 *                        mark, what waits on a page as its count, Fix and Unsaved marks (`useAreaMarks`); one
 *                        page draws no row and is named beside the area ("Connections › Discord"); on a phone
 *                        the tabs are one button and a sheet. `actions` and `barActions` are the header's
 *                        actions. Analytics, outside the areas, wears the same header with no tabs. the page
 *                        tabs `tabs`, when the page has some of its own: their own row at the content's left
 *                        edge the explainer row the page's one-line `explainer` (part 1) and `meta` (a fact:
 *                        "checked 21:40"); the page's title is its tab, said to a screen reader as the region's
 *                        heading the body `children` the footnote "You can change this because you hold
 *                        {permission}. {n} other people hold it." — the permission is the viewer's own first
 *                        page permission (lib/adminConsole/pages.ts footnotePermission); the count is the
 *                        server's (`console_page_meta`), said only when it could be read.
 *
 * A RECORD (one thing of the page's own: a member, a permission set, Home's set-up list) passes `crumbs`: it leads with
 * the kit PageBar (Area › Page › Name, the page crumb the way back from `onBack`, `heading={false}`) and keeps its own
 * title row (the h1), as every record page in the app does. Home (`breadcrumb={false}`) draws neither.
 *
 * `module` is the two-way door: "Open Warehouse" on a page that configures one, shown only when the
 * viewer can open it (the caller passes `onOpen` only then). `width="narrow"` is 1m / 1n's 820px column;
 * `chrome="legacy"` is a pre-console tab mounted under the breadcrumb (it draws its own header).
 *
 * `chrome="split"` is a page whose body is its own layout — a tree beside a pane, a table beside a rail — drawn
 * edge to edge under the header: the section is bounded to the page area, the page draws its own heading,
 * scrolls its own panes and places its own `ConsoleFootnote`. `barActions` are the header's actions ("New
 * unit"). There is no back arrow to the area's index: the area's tabs do that job.
 *
 * Usage (slices 3–5):
 *   <ConsolePage page="structure.units" explainer="Where people sit." actions={<ActionButton>New unit</ActionButton>}>
 *     …
 *   </ConsolePage>
 */
export interface ConsolePageProps {
    page: ConsolePageId;
    /** The title; the registry's label when omitted. */
    title?: ReactNode;
    /** One line under the title: what the page governs. */
    explainer?: ReactNode;
    /** The title row's right side (buttons). */
    actions?: ReactNode;
    /** A fact about the page (a freshness line, a count): the explainer row's right side (the header's on a split page). */
    meta?: ReactNode;
    /** The page's own tabs (a TabStrip `tabs`, `ruled={false}`). */
    tabs?: ReactNode;
    /** A record page's words (one thing of the page's own: a member, Home's set-up list): it draws the crumbs-only bar. */
    crumbs?: string[];
    /** Off for Home, which the top bar already names (1b draws no header there). */
    breadcrumb?: boolean;
    /** The module this page configures, as a door to it (rendered only with `onOpen`). */
    module?: { label: string; onOpen?: () => void } | null;
    /** `narrow` keeps the body to the reading width, 820px; `full` is the one wide cap, 1480px. */
    width?: 'narrow' | 'full';
    /** `page` draws the title row; `legacy` mounts a pre-console tab that draws its own header; `split` is a bounded body the page lays out itself. */
    chrome?: 'page' | 'legacy' | 'split';
    /** More of the page's own buttons ("New unit"): with `actions`, the header's actions (a record's bar's right side). */
    barActions?: ReactNode;
    /**
     * The page's other acts: the kit ModuleHeader's `more`, a quiet button from md and one More menu on a phone.
     * Additive: a page without it draws as before.
     */
    more?: readonly HeaderAct[];
    /** A record page's back arrow (to its list). Pass it only when the viewer can open where it goes. */
    onBack?: () => void;
    /** "change" on a page that edits something (default); "see" on one that only reads (Analytics). */
    footnoteVerb?: 'change' | 'see';
    /** Off for a page that should not carry one; on by default for every page with its own permissions. */
    footnote?: boolean;
    /** Re-reads the footnote's count when it moves (a write that may change who holds what). */
    refreshKey?: unknown;
    className?: string;
    children?: ReactNode;
}

function Footnote({ page, verb, refreshKey }: { page: ConsolePageId; verb: 'change' | 'see'; refreshKey?: unknown }) {
    const { currentUser } = useAuth();
    const permission = footnotePermission(currentUser?.permissions ?? [], page);
    const { read } = useConsolePageMeta(page, refreshKey);
    if (permission === null) return null;
    // The server's word wins when it has answered (it names the same permission); the count only from it.
    const meta = read.status === 'ok' ? read.data : null;
    const shown = meta?.permission ?? permission;
    const others = meta && meta.others.state === 'ok' ? othersSentence(meta.others.data) : null;
    // 1m's foot (the pattern every config page inherits): a quiet sentence, the permission one step brighter in mono — a
    // fact about who else holds the key, not a link and not a status, so neither the accent nor a hue.
    return (
        <footer className="mt-8 border-t border-line-2 pt-[14px] flex items-start gap-2.5 text-[12px] leading-[1.5] text-faint" data-testid="console-footnote">
            <i className="fa-solid fa-user-shield text-[11px] text-faint mt-[3px]" aria-hidden="true" />
            <p>
                {`${verb === 'see' ? 'View' : 'Edit'} permission: `}
                <code className="font-mono font-medium text-[11.5px] text-mute" title={meta?.label ?? undefined}>{shown}</code>
                {'.'}
                {others !== null && ` ${others}`}
            </p>
        </footer>
    );
}

/**
 * The page footnote on its own, for a `chrome="split"` page that places it in its own column. The same words and
 * the same read as the footnote ConsolePage draws itself.
 */
export function ConsoleFootnote({ page, verb = 'change', refreshKey, className = '' }: { page: ConsolePageId; verb?: 'change' | 'see'; refreshKey?: unknown; className?: string }) {
    if (!pageHasFootnote(page)) return null;
    return <div className={className}><Footnote page={page} verb={verb} refreshKey={refreshKey} /></div>;
}

/**
 * The area's header: the area as the page's h1 and its pages as tabs, from the registry, on the viewer's gates
 * (hidden, never greyed). Each tab is a real link to its address, so it can open in a new tab.
 */
function AreaHeader({ page, actions, meta, more }: { page: ConsolePageId; actions?: ReactNode; meta?: ReactNode; more?: readonly HeaderAct[] }) {
    const ctx = useViewGateContext();
    const { open } = useConsoleAddress();
    const marks = useAreaMarks();
    const p = consolePage(page);
    const area = p.area;
    const ids = area === null ? [] : areaTabs(area, (id) => canOpenConsolePage(id, ctx));
    const sections: ModuleSection[] = ids.map((id, i) => ({
        key: id,
        label: tabLabel(id),
        icon: PAGE_DRESS[id].icon,
        purpose: PAGE_DRESS[id].sentence,
        // A hairline before a second group (Public face: the org's look and sound, then the pages it publishes).
        startsGroup: i > 0 && TAB_GROUP_STARTS.has(id),
        current: id === page,
        onSelect: () => open(id),
        intent: consoleIntent(id),
        href: typeof window === 'undefined' ? undefined : formatAddress(window.location.pathname, { view: 'admin', page: id }),
        ...marks(id),
    }));
    const title = area === null ? pageLabel(page) : areaLabel(area);
    return (
        <ModuleHeader
            icon={area === null ? PAGE_DRESS[page].icon : AREA_DRESS[area].icon}
            title={title}
            sections={sections}
            sectionsLabel={title}
            actions={actions}
            more={more}
            meta={meta}
        />
    );
}

export default function ConsolePage({
    page, title, explainer, actions, meta, tabs, crumbs: crumbsProp, breadcrumb = true, module, width = 'full', chrome = 'page', footnoteVerb = 'change', footnote,
    refreshKey, barActions, more, onBack, className = '', children,
}: ConsolePageProps) {
    const titleId = useId();
    const crumbs = crumbsProp ?? crumbsOf(page);
    const showFootnote = (footnote ?? true) && pageHasFootnote(page);
    // A settings page at reading width (820px), every other page at the one wide cap of 1480px.
    const column = width === 'narrow' ? 'max-w-[820px]' : 'max-w-[1480px]';
    const bounded = chrome === 'legacy' || chrome === 'split';
    // A record keeps the crumbs-only bar; every other page (Home aside) opens with its area's header.
    const record = breadcrumb && crumbsProp !== undefined;
    const area = consolePage(page).area;
    const headed = breadcrumb && !record;
    const headerActions = actions != null || barActions != null ? <>{barActions}{actions}</> : undefined;
    return (
        // A legacy tab is bounded to the page area (h-full) and scrolls in its own body, as it did inside the old panel's
        // content pane: the roster and the clients list size themselves to it (h-full + an inner scroller their virtualised
        // lists measure), which a page that grows with its content (min-h-full) cannot give them. A split page is bounded
        // the same way, so its panes scroll on their own (2b: the tree stays where it is while you work on one unit).
        <section aria-labelledby={chrome === 'page' ? titleId : undefined} aria-label={bounded ? pageLabel(page) : undefined} className={cx(bounded ? 'h-full' : 'min-h-full', 'flex flex-col', className)} data-console-page={page}>
            {headed && <AreaHeader page={page} actions={headerActions} more={more} meta={bounded ? meta : undefined} />}
            {record && (
                <PageBar
                    icon={area === null ? PAGE_DRESS[page].icon : AREA_DRESS[area].icon}
                    crumbs={recordCrumbsOf(crumbs, onBack)}
                    heading={false}
                    meta={meta}
                    actions={barActions}
                />
            )}
            {tabs != null && <div className="shrink-0 px-4 md:px-6 pt-1 border-b border-line-2" data-console-tabs="">{tabs}</div>}
            {chrome === 'split' ? (
                <div className="flex-1 min-h-0 w-full max-w-[1480px] flex flex-col" data-console-split-body="">{children}</div>
            ) : chrome === 'legacy' ? (
                <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain" data-console-legacy-body="">
                    {children}
                    {showFootnote && <div className="px-4 md:px-8 pb-6"><Footnote page={page} verb={footnoteVerb} refreshKey={refreshKey} /></div>}
                </div>
            ) : headed ? (
                <div className={cx('flex-1 px-4 md:px-8 py-6', column)}>
                    {/* The page's name is its tab; a screen reader hears it as the region's heading. */}
                    <h2 id={titleId} className="sr-only">{title ?? pageLabel(page)}</h2>
                    {(explainer != null || meta != null || module?.onOpen) && (
                        <div className="flex flex-wrap items-start gap-x-6 gap-y-2" data-console-explainer="">
                            <div className="min-w-0 flex-1 basis-[320px]">
                                {explainer != null && (typeof explainer === 'string'
                                    ? <p className="max-w-[680px] text-[14px] leading-[1.6] text-ink-2 text-pretty">{explainer}</p>
                                    : <div className="max-w-[680px] text-[14px] leading-[1.6] text-ink-2">{explainer}</div>)}
                                {module?.onOpen && (
                                    <ActionButton variant="link" size="sm" onClick={module.onOpen} className="mt-1.5 max-md:min-h-11" trailing={<i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />}>
                                        {`Open ${module.label}`}
                                    </ActionButton>
                                )}
                            </div>
                            {meta != null && <div className="flex-none font-mono text-[11px] text-faint">{meta}</div>}
                        </div>
                    )}
                    <div className={explainer != null || meta != null || module?.onOpen ? 'mt-6' : undefined}>{children}</div>
                    {showFootnote && <Footnote page={page} verb={footnoteVerb} refreshKey={refreshKey} />}
                </div>
            ) : (
                <div className={cx('flex-1 px-4 md:px-6 py-6', column)}>
                    <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
                        <div className="min-w-0 flex-1 basis-[320px]">
                            {/* A record's own title at the record title's size, as the console's record views draw it. */}
                            <h1 id={titleId} className={record ? 'text-record-title text-ink' : 'text-[20px] leading-[1.25] font-semibold text-ink tracking-[-0.01em]'}>{title ?? pageLabel(page)}</h1>
                            {/* Words are a paragraph; anything else (a skeleton, "Couldn't read this.") is a block, which a <p> may not hold. */}
                            {explainer != null && (typeof explainer === 'string'
                                ? <p className="mt-1.5 max-w-[640px] text-[13.5px] leading-[1.55] text-ink-2">{explainer}</p>
                                : <div className="mt-1.5 max-w-[640px] text-[13.5px] leading-[1.55] text-ink-2">{explainer}</div>)}
                            {module?.onOpen && (
                                <ActionButton variant="link" size="sm" onClick={module.onOpen} className="mt-1.5 max-md:min-h-11" trailing={<i className="fa-solid fa-arrow-right text-[10px]" aria-hidden="true" />}>
                                    {`Open ${module.label}`}
                                </ActionButton>
                            )}
                        </div>
                        {actions != null && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
                    </div>
                    <div className="mt-6">{children}</div>
                    {showFootnote && <Footnote page={page} verb={footnoteVerb} refreshKey={refreshKey} />}
                </div>
            )}
        </section>
    );
}
