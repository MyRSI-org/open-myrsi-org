import React, { ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { cx } from './cx';
import ActionButton from './ActionButton';
import Popover from './Popover';
import SectionSheet, { SectionMarks } from './SectionSheet';
import { rowBreak, takeSheetChoice } from './moduleHeaderLayout';
import type { IntentProps } from '../../../../lib/screenPreload';

/**
 * The header every module page opens with. The sidebar picks the module; inside it there are two levels and no more:
 * this header's SECTIONS, then the section's page tabs at the top of the content (TabStrip `tabs`). A record (a member,
 * a hull, a Q-Record) is not a section: it is a page with a back link and the crumbs-only PageBar.
 *
 *   - The top row: the module's glyph tile, its name in sentence case as the page's `<h1>`, a quiet `meta` (a fact about
 *     the page, never who is looking; md and up) and the page's own actions on the right.
 *   - Where the whole row fits on one line: the sections as tabs, each an icon and a word (sans, sentence case: navigation
 *     never speaks in mono caps), what waits there as a count (quiet, amber only when the work is on the viewer), a Fix
 *     mark where something needs fixing. The section you are on is the section row's ONE accent mark: its icon in the
 *     accent, its word in ink, a 3px accent bar on the header's edge (drawn in, folded under reduced motion),
 *     `aria-current="page"`. The row is the same on every page of the module and never scrolls sideways.
 *   - Where it would not fit (a phone, a tablet beside the sidebar): one button naming the section you are in and what waits
 *     there ("Logistics · 6 sections" over "Warehouse 3") opens the SectionSheet, which names every section with what it is
 *     for. The header is a size container, so the switch follows the room the header has, not the window. A module of TWO
 *     sections puts a compact button (the section you are on, 44px) on the title's own row beside the title, so a phone
 *     spends one row on the header, not two.
 *
 * Both sit in the one `nav` named for the module. Pass only the sections the viewer may open (lib/moduleNav.ts
 * `visibleSections`): a section is hidden, never greyed. A module with one section draws no section row and no button;
 * the section's name stands beside the title instead, so the page still says where you are.
 * A count of null or 0 draws nothing (never a 0 for "could not tell"). After a choice in the sheet the new page's title
 * takes focus, so a keyboard or screen reader is never left on the page's body.
 */
export interface ModuleSection {
    key: string;
    label: string;
    /** Font Awesome fragment (`fa-boxes-stacked`). */
    icon: string;
    /** What is waiting there. Null, undefined or 0 draws nothing. */
    count?: number | null;
    /** The count is work waiting on the viewer: drawn amber. Otherwise a quiet count. */
    urgent?: boolean;
    /** What the count counts, drawn after it ("1 overdue"); without it a screen reader hears "waiting". */
    countWord?: string;
    /** 'risk': the count is something overdue, drawn red (over `urgent`'s amber). */
    countTone?: 'risk';
    /** The count is a floor (a list cut at its size): drawn "3+". */
    countFloor?: boolean;
    /** Something there needs fixing: a small Fix mark. */
    fix?: boolean;
    /** A draft waits there, not saved yet: a small dot (said as "Unsaved" to a screen reader). */
    unsaved?: boolean;
    /** The section you are on. */
    current?: boolean;
    onSelect: () => void;
    /** Starts the section's code (lib/screenPreload.ts onIntent) when its tab is about to be pressed; only where a section's code loads on its own. */
    intent?: IntentProps;
    /** The section's address, when it has one: the tab becomes a real link (open in a new tab, copy the link). */
    href?: string;
    /** One line for the phone's section sheet: what the section is for. */
    purpose?: string;
    /** A hairline before this section (a second group, as Logistics' shared pages after its three stores). */
    startsGroup?: boolean;
}

/** One of the page's other acts (ModuleHeader `more`): a button from md, a menu item on a phone. */
export interface HeaderAct {
    key: string;
    label: string;
    /** Font Awesome fragment (`fa-download`). */
    icon: string;
    onSelect: () => void;
    /** Running now (an export): the button spins, the menu item says so. */
    busy?: boolean;
    testId?: string;
}

export interface ModuleHeaderProps {
    /** The module's glyph, a Font Awesome fragment (`fa-truck-ramp-box`). */
    icon: string;
    /** The module's name, sentence case ("Logistics"). */
    title: string;
    /** A fact about the page ("3 places · 11,480 SCU held"), never who is looking. md and up. */
    meta?: ReactNode;
    /** A count or a state beside the title (the Needs-you page's waiting work, a Chip; words that wrap go under it where the row is too narrow). Omitted, the title stands alone as ever. */
    badge?: ReactNode;
    /** The page's buttons, primary last. Always drawn. */
    actions?: ReactNode;
    /**
     * The page's other acts (Export CSV, Add stock beside Issue kit): from md each is a quiet button before `actions`;
     * on a phone they fold into one "More" menu, so the title, the primary and the section switch keep their row.
     */
    more?: readonly HeaderAct[];
    sections: readonly ModuleSection[];
    /** The section row's accessible name, usually the module's name. */
    sectionsLabel: string;
    /** False draws the title as plain text, not the page's h1 (a kit preview showing the header as a specimen). */
    heading?: boolean;
    className?: string;
}

// Exported for tests/moduleHeader.test.tsx's source rule (no mono on a navigating word).
export const SECTION_LINK = 'sf-sec relative inline-flex items-center gap-[9px] min-h-12 px-3.5 rounded-t-[9px] text-[14px] whitespace-nowrap transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
export const SECTION_CURRENT = 'font-semibold text-ink bg-linear-to-t from-accent-soft to-transparent';
export const SECTION_OTHER = 'font-medium text-mute hover:text-ink hover:bg-ghost';
export const SECTION_BUTTON = 'flex w-full md:max-w-[360px] items-center gap-3 min-h-[50px] rounded-[11px] border border-line-strong bg-panel px-3.5 text-left transition-colors duration-150 hover:border-accent-line active:scale-[0.99] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
/** The two-section module's button, on the title's row: the section you are on, one line, a 44px target. */
export const SECTION_BUTTON_COMPACT = 'flex max-w-full min-w-0 items-center gap-2 min-h-11 rounded-[11px] border border-line-strong bg-panel px-3 text-left transition-colors duration-150 hover:border-accent-line active:scale-[0.99] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const TITLE = 'm-0 min-w-0 truncate text-[19px] font-semibold leading-[1.2] tracking-[-0.01em] text-ink outline-hidden md:text-[21px]';

/** A plain left click on a section link stays in the app; a modified click (new tab, new window) keeps the browser's. */
const plainClick = (e: React.MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

export default function ModuleHeader({ icon, title, meta, badge, actions, more = [], sections, sectionsLabel, heading = true, className = '' }: ModuleHeaderProps) {
    const [sheetOpen, setSheetOpen] = useState(false);
    const titleRef = useRef<HTMLHeadingElement>(null);
    const many = sections.length > 1;
    // Two sections, and the button shares the title's row where the tabs do not fit.
    const twin = sections.length === 2;
    const here = sections.find((s) => s.current) ?? null;
    // One section draws no row, but the header still says where you are: its name beside the title (not when it IS the
    // title, as a Client's Marketplace).
    const only = sections.length === 1 && here !== null && here.label !== title ? here : null;
    const at = rowBreak(sections);
    // The title row's (and the actions') foot: a row of tabs under it from the break up; below it, for a twin, nothing under it.
    const foot = !many ? 'pb-3.5 md:pb-[18px]' : twin ? cx('pb-3.5', at.pad) : 'pb-2.5';
    const sectionButton = (compact: boolean) => {
        const cls = compact ? SECTION_BUTTON_COMPACT : SECTION_BUTTON;
        return (
            <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={sheetOpen}
                onClick={() => setSheetOpen(true)}
                className={cls}
                data-module-section-button=""
            >
                <i aria-hidden="true" className={cx('fa-solid w-[18px] flex-none text-center text-[14px] text-accent', here?.icon ?? icon)} />
                {compact ? (
                    <span className="flex min-w-0 items-center gap-2">
                        <span className="sr-only">{`${title} · `}<span data-module-section-total="">{`${sections.length} sections`}</span>{', '}</span>
                        <span className="truncate text-row text-ink">{here?.label ?? 'Select section'}</span>
                        {here && <SectionMarks section={here} />}
                    </span>
                ) : (
                    <span className="min-w-0 flex-1">
                        {/* That there are others to switch to, before anything is opened: the total rides on
                               the label line, never beside the count by the section's name.  */}
                        <span className="block text-[11px] font-medium text-faint">{`${title} · `}<span data-module-section-total="">{`${sections.length} sections`}</span></span>
                        <span className="mt-px flex min-w-0 items-center gap-2">
                            <span className="truncate text-[15px] font-semibold text-ink">{here?.label ?? 'Select section'}</span>
                            {here && <SectionMarks section={here} />}
                        </span>
                    </span>
                )}
                <i aria-hidden="true" className="fa-solid fa-chevron-down flex-none text-[11px] text-mute" />
            </button>
        );
    };
    const hasActs = actions != null || more.length > 0;

    // A choice in the sheet went to a page with its own header: the old button is gone, so this title takes focus.
    useLayoutEffect(() => {
        if (takeSheetChoice() && heading) titleRef.current?.focus();
    }, [heading]);

    return (
        <>
            {/* The header is a size container, so the sheet sits beside it, never inside its containment. */}
            {/* The actions come after the sections in the document (the keyboard and a screen reader meet the title, the
                   sections, then the actions), and `order` draws them on the title's line as before, wrapping under it where
                   the line is too narrow.  */}
            <header data-module-header="" className={cx('@container shrink-0 flex flex-wrap border-b border-line-2 bg-chrome', className)}>
                <div className={cx(
                    'order-1 flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-3 pl-4 pt-3.5 md:gap-3.5 md:pl-8 md:pt-[18px]',
                    foot,
                    // With actions beside it the title keeps a gutter of its own, so wrapped under it on a phone it never meets the edge.
                    hasActs ? 'pr-4 md:pr-3.5' : 'pr-4 md:pr-8',
                )}>
                    <span aria-hidden="true" data-module-glyph="" className="inline-flex size-8 flex-none items-center justify-center rounded-[10px] border border-accent-line bg-accent-soft text-accent md:size-9">
                        <i className={cx('fa-solid text-[13px] md:text-[15px]', icon)} />
                    </span>
                    {heading
                        ? <h1 ref={titleRef} tabIndex={-1} className={TITLE}>{title}</h1>
                        : <span className={TITLE}>{title}</span>}
                    {badge != null && <span data-module-badge="" className="inline-flex max-w-full flex-none items-center">{badge}</span>}
                    {only && (
                        <span data-module-here="" className="-ml-1 inline-flex min-w-0 items-center gap-2 text-[15px] font-medium text-mute md:-ml-1.5 md:text-[16px]">
                            <i aria-hidden="true" className="fa-solid fa-chevron-right text-[9px] text-faint" />
                            <span className="truncate">{only.label}</span>
                        </span>
                    )}
                    {twin && (
                        // One landmark per header: the tabs' nav is not drawn here (hidden below the break), so the button needs none.
                        <div className={cx('flex min-w-0', at.button)} data-module-section-picker="">
                            {sectionButton(true)}
                        </div>
                    )}
                    {/* Under md the facts take a line of their own under the title; from md they sit at the title line's end. */}
                    {meta != null && (
                        <div data-module-meta="" className="block min-w-0 basis-full truncate font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute tabular-nums md:ml-auto md:max-w-[40%] md:basis-auto">{meta}</div>
                    )}
                </div>
                {many && (
                    <nav aria-label={sectionsLabel} data-module-nav="" className={cx('order-3 basis-full', twin && cx('hidden', at.row))}>
                        <div className={cx('hidden px-6', at.row)} data-module-sections="">
                            <ul className="flex flex-wrap items-stretch gap-0.5">
                                {sections.map((s) => (
                                    <React.Fragment key={s.key}>
                                        {s.startsGroup && <li aria-hidden="true" className="mx-2 h-[18px] w-px self-center bg-line-strong" />}
                                        <li className="flex">
                                            <SectionLink section={s} />
                                        </li>
                                    </React.Fragment>
                                ))}
                            </ul>
                        </div>
                        {!twin && (
                            <div className={cx('px-4 pb-3.5 md:px-8', at.button)} data-module-section-picker="">
                                {sectionButton(false)}
                            </div>
                        )}
                    </nav>
                )}
                {hasActs && (
                    <div
                        data-module-actions=""
                        className={cx(
                            'order-2 ml-auto flex flex-none flex-wrap items-center justify-end gap-2 pl-4 pr-4 pt-3.5 md:pl-0 md:pr-8 md:pt-[18px]',
                            foot,
                        )}
                    >
                        {more.map((a) => (
                            <ActionButton key={a.key} variant="ghost" size="sm" loading={a.busy} onClick={a.onSelect} className="max-md:hidden"
                                icon={<i aria-hidden="true" className={cx('fa-solid', a.icon)} />} data-testid={a.testId}>
                                {a.label}
                            </ActionButton>
                        ))}
                        {more.length > 0 && <MoreMenu acts={more} />}
                        {actions}
                    </div>
                )}
            </header>
            {many && <SectionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} icon={icon} title={title} sections={sections} sectionsLabel={sectionsLabel} />}
        </>
    );
}

function SectionLink({ section: s }: { section: ModuleSection }) {
    const cls = cx(SECTION_LINK, s.current ? SECTION_CURRENT : SECTION_OTHER);
    const body = (
        <>
            <i aria-hidden="true" className={cx('fa-solid w-4 text-center text-[13px] transition-colors duration-150', s.icon, s.current ? 'text-accent' : 'text-dim')} />
            <span>{s.label}</span>
            <SectionMarks section={s} />
        </>
    );
    if (s.href) {
        return (
            <a
                href={s.href}
                aria-current={s.current ? 'page' : undefined}
                className={cls}
                {...s.intent}
                onClick={(e) => { if (!plainClick(e)) return; e.preventDefault(); if (!s.current) s.onSelect(); }}
            >
                {body}
            </a>
        );
    }
    return (
        <button type="button" aria-current={s.current ? 'page' : undefined} className={cls} {...s.intent} onClick={() => { if (!s.current) s.onSelect(); }}>
            {body}
        </button>
    );
}

// Exported for tests/moduleHeader.test.tsx's source rule (no mono on a navigating word).
export const MORE_BUTTON = 'inline-flex size-11 items-center justify-center rounded-lg border border-line bg-ghost text-ink-2 transition-colors duration-150 hover:border-line-strong hover:text-ink active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
export const MENU_ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-11 text-left text-[13px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

/** A phone's fold for the page's other acts: one "More" button, a menu of labelled acts (from md they are buttons). */
function MoreMenu({ acts }: { acts: readonly HeaderAct[] }) {
    const [open, setOpen] = useState(false);
    return (
        <span className="md:hidden">
            <Popover
                role="menu"
                label="More"
                placement="bottom-end"
                open={open}
                onOpenChange={setOpen}
                trigger={(p) => (
                    <button type="button" {...p} data-module-more="" className={MORE_BUTTON}>
                        <i aria-hidden="true" className="fa-solid fa-ellipsis text-[12px]" />
                        <span className="sr-only">More</span>
                    </button>
                )}
            >
                {acts.map((a) => (
                    <button key={a.key} type="button" role="menuitem" aria-busy={a.busy || undefined} className={MENU_ITEM}
                        onClick={() => { setOpen(false); if (!a.busy) a.onSelect(); }}>
                        <i aria-hidden="true" className={cx('fa-solid w-3.5 text-[11px] text-dim', a.busy ? 'fa-spinner animate-spin' : a.icon)} />
                        {a.label}
                    </button>
                ))}
            </Popover>
        </span>
    );
}
