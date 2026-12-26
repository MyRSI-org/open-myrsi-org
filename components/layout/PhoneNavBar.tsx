import React from 'react';
import { itemMatchesView, phoneBarItems, visibleNavItems } from '../../lib/navManifest';
import type { VisibleNav } from '../../lib/navManifest';
import { viewIntent } from '../../lib/screenPreload';
import { CHROME_WORDS_MARK, SHAPES_MARK } from '../../lib/capture/marks';
import { cx } from '../shared/ui/surface/cx';
import { SHELL_MORE_MARK, SHELL_SIDEBAR_ID } from './shellIds';

/**
 * The phone's bottom bar. Below md, pinned to the foot of the screen: the first four of the viewer's pinned rows as tabs
 * (`phoneBarItems`), then More, which opens the drawer (the sidebar's whole tree, its build row and its Install entry). The
 * sidebar draws it beside its drawer and hands it its own `visibleNav`, its count rule and its navigate, so a viewer sees
 * here exactly what the sidebar shows them; where the shell draws no sidebar (the console, the setup wizard) there is no
 * bar.
 *
 * Each tab is 64px tall and a fifth of the width or more; the bar pads the home indicator under it itself. Its height, that
 * padding included, is `--shell-bottom-nav` on the document's root while it is on a phone (styles/surfaces.css), which
 * <main>, the toast stack and the radio's dock line and dock add to their foot, so nothing fixed sits under it. From md the
 * header's menu pill opens the drawer and the bar is not drawn.
 */

interface PhoneNavBarProps {
    activeView: string;
    /** The sidebar's navigation for this viewer. */
    nav: VisibleNav;
    /** The count a pinned row carries on the sidebar (a Client's My requests), or undefined. */
    countFor: (view: string) => number | undefined;
    onSelect: (view: string) => void;
    isMobileOpen: boolean;
    setIsMobileOpen: (isOpen: boolean) => void;
}

// A word is the row's bar word or label, whole: below 368px the tab gives up half its side padding, below 360px the word
// steps down to 11px, so five columns hold the longest of them at 320 (tests/phoneNavBar.test.tsx measures them).
const TAB = 'flex flex-col items-center justify-center gap-1 h-16 min-w-0 px-1 max-[23rem]:px-0.5 rounded-lg text-xs max-[22.5rem]:text-[11px] leading-4 transition-colors duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line';
const TAB_ACTIVE = 'text-ink font-semibold';
const TAB_IDLE = 'text-mute font-medium hover:text-ink';
const MARK = 'relative flex items-center justify-center w-13 h-7 rounded-full transition-colors duration-150';
const MARK_ACTIVE = 'bg-accent-soft text-accent';

const PhoneNavBar: React.FC<PhoneNavBarProps> = ({ activeView, nav, countFor, onSelect, isMobileOpen, setIsMobileOpen }) => {
    const tabs = phoneBarItems(nav);
    // More is lit while the drawer is open, and while the page is one of the drawer's rows rather than a tab's.
    const inDrawer = !tabs.some(item => itemMatchesView(item, activeView))
        && visibleNavItems(nav).some(item => itemMatchesView(item, activeView));
    const moreLit = isMobileOpen || inDrawer;

    return (
        <nav
            aria-label="Main sections"
            data-shell-bottom-nav=""
            className="md:hidden fixed inset-x-0 bottom-0 z-sticky grid h-[calc(4rem+var(--shell-inset-bottom))] pb-(--shell-inset-bottom) pl-(--shell-inset-left) pr-(--shell-inset-right) bg-chrome border-t border-line"
            style={{ gridTemplateColumns: `repeat(${tabs.length + 1}, minmax(0, 1fr))` }}
        >
            {tabs.map(item => {
                const active = itemMatchesView(item, activeView);
                const count = countFor(item.view);
                const counted = typeof count === 'number' && count > 0;
                return (
                    <button
                        key={item.view}
                        type="button"
                        {...viewIntent(item.view)}
                        onClick={() => onSelect(item.view)}
                        aria-current={active ? 'page' : undefined}
                        // The sidebar's word for the page; the bar's shorter word, where it has one, is inside it.
                        aria-label={counted ? `${item.label} ${count}` : item.label}
                        data-phone-tab={item.view}
                        className={cx(TAB, active ? TAB_ACTIVE : TAB_IDLE)}
                    >
                        <span aria-hidden="true" className={cx(MARK, active && MARK_ACTIVE)}>
                            <i className={`fa-solid ${item.icon} fa-fw text-[20px] leading-none`}></i>
                            {counted && (
                                // The viewer's own count (a Client's requests): a report's picture draws it as a shape.
                                <span className="absolute -top-1 right-1 min-w-4.5 h-4.5 px-1 rounded-full bg-accent text-on-accent font-mono text-[11px] font-semibold leading-4.5 text-center tabular-nums" data-testid={`phone-count-${item.view}`} {...SHAPES_MARK}>
                                    {count}
                                </span>
                            )}
                        </span>
                        <span className="max-w-full truncate" {...CHROME_WORDS_MARK}>{item.barLabel ?? item.label}</span>
                    </button>
                );
            })}
            <button
                type="button"
                onClick={() => setIsMobileOpen(!isMobileOpen)}
                aria-expanded={isMobileOpen}
                aria-controls={SHELL_SIDEBAR_ID}
                {...SHELL_MORE_MARK}
                className={cx(TAB, moreLit ? TAB_ACTIVE : TAB_IDLE)}
            >
                <span aria-hidden="true" className={cx(MARK, moreLit && MARK_ACTIVE)}>
                    <i className="fa-solid fa-table-cells-large fa-fw text-[20px] leading-none"></i>
                </span>
                <span {...CHROME_WORDS_MARK}>More</span>
            </button>
        </nav>
    );
};

export default PhoneNavBar;
