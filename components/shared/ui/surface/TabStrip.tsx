import React, { Fragment, ReactNode, useCallback, useRef } from 'react';
import { cx } from './cx';
import { TAP_REACH } from './tapReach';
import { SHAPES_MARK } from '../../../../lib/capture/marks';
import type { IntentProps } from '../../../../lib/screenPreload';

export type TabTone = 'ok' | 'warn' | 'risk' | 'accent';

export interface TabItem {
    key: string;
    label: ReactNode;
    /** Count or marker rendered after the label. A number is drawn as a small counted pill (tabs). */
    badge?: ReactNode;
    /**
     * Pills: colours the INACTIVE chip's border and text in that hue. Tabs: colours a NUMBER badge's pill (`warn` for
     * work waiting there); a number badge without a tone is a quiet count.
     */
    tone?: TabTone;
    /**
     * Tabs only: what a NUMBER badge counts, drawn after it in the pill ("My record 1 overdue"). Without it a `warn`
     * count is read as "waiting" (work waiting there, in words to a screen reader) and any other count as the number.
     */
    badgeWord?: string;
    /** Tabs only: the NUMBER badge is a floor (a list cut at its size), drawn "3+". */
    badgeFloor?: boolean;
    /**
     * Tabs only: a hairline before this tab, setting the tabs after it apart (your own record's Learning and Settings
     * after its record tabs). Drawn from md; on a phone the tabs wrap and each sits on its own rule.
     */
    divider?: boolean;
    /** The tab's `data-testid` (a page whose tests address one tab by its key: the operation's `op-tab-<key>`). */
    testId?: string;
    /**
     * Tabs only: the handlers that start the code of what the tab opens when it is about to be used (lib/screenPreload.ts
     * `onIntent`: a resting pointer, the focus, a press), only where a tab's code loads on its own. Only code moves, never data.
     */
    intent?: IntentProps;
}

interface TabStripProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onChange'> {
    items: TabItem[];
    /** Key of the selected item. */
    value: string;
    onChange: (key: string) => void;
    /**
     * Called in place of `onChange` when a tab is reached by the arrow keys, Home or End (the roving selection); a click,
     * Enter or Space still calls `onChange`. For a page whose tab switch is a history step (Service requests): a tab pressed
     * is a step, a tab walked past from the keyboard swaps the entry in place. Absent: every way calls `onChange`.
     */
    onKeySelect?: (key: string) => void;
    /**
     * `tabs` = page tabs (default): plain sentence-case words, the selected one in ink with an ink underline on the
     * strip's rule; `pills` = filter chips, which never navigate. A module's SECTIONS are never a TabStrip: they are the
     * kit ModuleHeader's tabs.
     */
    variant?: 'tabs' | 'pills';
    /**
     * Tabs only: the strip draws its own bottom rule, the line the selected tab's underline sits on (default). Pass false
     * where the strip sits flush on a container that already draws that line, or inside a bar.
     */
    ruled?: boolean;
    /**
     * Tabs only: under md, an even grid of cells instead of tabs that wrap (five or fewer in one row, else three to a
     * row), so every row spans the screen on one rule. For a page whose tabs would wrap to a ragged second line. Five in a
     * row leave no room for counts, so a count waits for md there (each panel says its own); a `divider` stays, as a
     * hairline at its cell's left edge.
     */
    phoneGrid?: boolean;
    /**
     * With `phoneGrid`: the counts wait for md whatever the number of cells (a grid whose cells are too narrow for a word and
     * its count, as four on a 390px head are). Each panel says its own count.
     */
    phoneCountsWait?: boolean;
    /**
     * Tabs that own a tabpanel: each tab gets the id `${idPrefix}-tab-${key}` and the selected one
     * `aria-controls="${idPrefix}-panel"`, so the page's one panel (that id) is named by `aria-labelledby` its tab.
     */
    idPrefix?: string;
    className?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

// Page tabs, per the navigation kit's `.mx-tab`. Sans, sentence case, 42px tall (44px under md, the phone's tap floor, on every strip); the first tab sits on the
// content's left edge; on a phone the tabs sit closer (four fit a 390px screen) and, when they still wrap to a second line (never a sideways scroll), every row sits
// on its own rule: each tab draws the line under itself, over the strip's. The underline is `sf-tab`'s :after (styles/surfaces.css): ink, drawn in when a tab
// becomes the selected one, folded under reduced motion. Exported for tests/moduleHeader.test.tsx's source rule (no mono on a navigating word).
export const TAB_BASE = 'sf-tab relative inline-flex items-center gap-[7px] min-h-[42px] max-md:min-h-11 px-[13px] first:pl-0 max-md:px-0 max-md:pr-3.5 max-md:-mb-px max-md:border-b max-md:border-line-2 text-[13.5px] max-md:text-[13px] font-medium leading-none whitespace-nowrap max-md:rounded-none rounded-sm transition-colors duration-150';
/** `phoneGrid`: the same tab (44px tall under md, as every tab is), centred in its cell. */
const TAB_GRID_BASE = TAB_BASE.replace('max-md:px-0 max-md:pr-3.5', 'max-md:px-1 max-md:justify-center');
// Five share one row: no cell narrower than its word (`max-content`), the slack shared out evenly.
const PHONE_COLS: Readonly<Record<number, string>> = { 1: 'max-md:grid-cols-1', 2: 'max-md:grid-cols-2', 3: 'max-md:grid-cols-3', 4: 'max-md:grid-cols-4', 5: 'max-md:grid-cols-[repeat(5,minmax(max-content,1fr))]' };
/** `phoneGrid`: a `divider` tab's hairline under md, at its cell's left edge (the gap's own hairline is md and up). */
const GRID_DIVIDER = 'max-md:pl-2.5 max-md:before:absolute max-md:before:left-0 max-md:before:top-1/2 max-md:before:-translate-y-1/2 max-md:before:h-4 max-md:before:w-px max-md:before:bg-line-strong';
export const TAB_ACTIVE = 'font-semibold text-ink';
export const TAB_INACTIVE = 'text-mute hover:text-ink';

/** A number badge on a tab: a small counted pill beside the word. Any other badge (a dot, a chip, a name) is drawn as given. */
const COUNT = 'inline-flex items-center justify-center min-w-5 h-[18px] px-1.5 rounded-full font-mono text-[10.5px] font-semibold leading-none tabular-nums';
const COUNT_TONE: Record<TabTone | 'default', string> = {
    default: 'bg-well text-ink-2 ring-1 ring-inset ring-line',
    ok: 'bg-ok/15 text-ok',
    warn: 'bg-warn/15 text-warn',
    risk: 'bg-risk/15 text-risk',
    accent: 'bg-accent-soft text-accent',
};

// On a touch screen a pill keeps its 26px look and takes a 44px tap (TAP_REACH).
const PILL_BASE = `font-mono text-[10px] font-medium uppercase tracking-[0.1em] leading-none whitespace-nowrap rounded-full px-[11px] py-[7px] border transition-colors inline-flex items-center ${TAP_REACH}`;
const PILL_ACTIVE = 'text-on-accent bg-accent-2 border-transparent';
const PILL_INACTIVE: Record<TabTone | 'default', string> = {
    default: 'border-line text-mute hover:border-line-strong hover:text-ink',
    ok: 'border-ok/30 text-ok hover:border-ok/60',
    warn: 'border-warn/30 text-warn hover:border-warn/60',
    risk: 'border-risk/30 text-risk hover:border-risk/60',
    accent: 'border-accent-line text-accent hover:border-accent',
};


/**
 * Accessible tab strip. Roving tabindex: only the selected tab is in the tab order,
 * ArrowLeft / ArrowRight (and Home / End) move focus AND selection (through `onKeySelect` when given).
 */
export default function TabStrip({ items, value, onChange, onKeySelect, variant = 'tabs', ruled = true, phoneGrid = false, phoneCountsWait = false, idPrefix, className = '', ...rest }: TabStripProps) {
    const tabsRef = useRef<Array<HTMLButtonElement | null>>([]);

    const select = useCallback((index: number) => {
        const n = items.length;
        if (n === 0) return;
        const i = ((index % n) + n) % n;
        const item = items[i];
        if (!item) return;
        (onKeySelect ?? onChange)(item.key);
        tabsRef.current[i]?.focus();
    }, [items, onChange, onKeySelect]);

    const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
        switch (e.key) {
            case 'ArrowRight':
                e.preventDefault();
                select(index + 1);
                break;
            case 'ArrowLeft':
                e.preventDefault();
                select(index - 1);
                break;
            case 'Home':
                e.preventDefault();
                select(0);
                break;
            case 'End':
                e.preventDefault();
                select(items.length - 1);
                break;
            default:
                break;
        }
    }, [select, items.length]);

    const pills = variant === 'pills';
    // Roving tabindex needs exactly one stop: if `value` matches no item (stale key,
    // empty state) the first tab takes it so the strip stays reachable by keyboard.
    const hasActive = items.some((item) => item.key === value);
    const grid = phoneGrid && !pills;
    const tabBase = grid ? TAB_GRID_BASE : TAB_BASE;
    // Five in one phone row (or a caller's narrow cells): the counts wait for md.
    const countsWait = grid && (items.length === 5 || phoneCountsWait);

    return (
        <div
            role="tablist"
            className={cx(
                'flex flex-wrap',
                pills ? 'items-center gap-2' : grid ? `items-end gap-x-0.5 max-md:grid max-md:gap-0 ${PHONE_COLS[items.length] ?? PHONE_COLS[3]}` : 'items-end gap-x-0.5 max-md:gap-x-0 max-md:gap-y-1',
                !pills && ruled && 'border-b border-line-2',
                className,
            )}
            data-tab-variant={variant}
            data-phone-grid={grid ? '' : undefined}
            {...rest}
        >
            {items.map((item, index) => {
                const active = item.key === value;
                const cls = pills
                    ? cx(PILL_BASE, active ? PILL_ACTIVE : PILL_INACTIVE[item.tone ?? 'default'], FOCUS)
                    : cx(tabBase, active ? TAB_ACTIVE : TAB_INACTIVE, FOCUS, grid && item.divider && GRID_DIVIDER);
                let badge: ReactNode = null;
                if (item.badge != null) {
                    // A pill's count is a word one step back in the pill's own hue: .8 on dark, none on light, where the step
                    // takes it under 4.5:1 (the hush, held at .8 on dark: styles/surfaces.css, tests/lightKitFrame.test.ts).
                    if (pills) badge = <span className="ml-2 font-mono text-[10px] font-medium tabular-nums opacity-[max(0.8,var(--sf-hush))]">{item.badge}</span>;
                    // A space before any badge, so the tab is named "Deposits 2", never "Deposits2" (and "Manage unsaved
                    // changes"); a count says what it counts in words too, never in a hue alone: the tab's own `badgeWord`
                    // drawn in the pill ("My record 1 overdue"), else "waiting" to a screen reader for a warn count.
                    // `countsWait`: the count shows from md (a phone row). A report's picture draws the count as a shape
                    // (SHAPES_MARK) on every view: some count the viewer's own by a relation (Blueprints' bench); the label stays.
                    else if (typeof item.badge === 'number') {
                        const figure = `${item.badge.toLocaleString('en-GB')}${item.badgeFloor ? '+' : ''}`;
                        badge = item.badgeWord
                            ? <>{' '}<span {...SHAPES_MARK} data-tab-count="" className={cx(COUNT, 'gap-1 px-2', COUNT_TONE[item.tone ?? 'default'], countsWait && 'max-md:hidden')}>{figure}{' '}<span data-tab-count-word="" className="font-sans text-[11px] font-medium">{item.badgeWord}</span></span></>
                            : <>{' '}<span {...SHAPES_MARK} data-tab-count="" className={cx(COUNT, COUNT_TONE[item.tone ?? 'default'], countsWait && 'max-md:hidden')}>{figure}</span>{item.tone === 'warn' && <>{' '}<span className="sr-only">waiting</span></>}</>;
                    }
                    else badge = <>{' '}<span data-tab-badge="" className={cx('inline-flex items-center text-[11.5px] font-medium tabular-nums', active ? 'text-ink-2' : 'text-dim')}>{item.badge}</span></>;
                }
                const tab = (
                    <button
                        key={item.key}
                        ref={(el) => { tabsRef.current[index] = el; }}
                        type="button"
                        role="tab"
                        id={idPrefix ? `${idPrefix}-tab-${item.key}` : undefined}
                        aria-controls={idPrefix && active ? `${idPrefix}-panel` : undefined}
                        aria-selected={active}
                        tabIndex={active || (!hasActive && index === 0) ? 0 : -1}
                        className={cls}
                        data-tab-divided={grid && item.divider ? '' : undefined}
                        data-testid={item.testId}
                        {...(pills ? undefined : item.intent)}
                        onClick={() => onChange(item.key)}
                        onKeyDown={(e) => onKeyDown(e, index)}
                    >
                        <span>{item.label}</span>
                        {badge}
                    </button>
                );
                if (!item.divider || pills) return tab;
                return (
                    <Fragment key={item.key}>
                        <span aria-hidden="true" data-tab-divider="" className="self-center mx-2.5 h-4 w-px bg-line-strong max-md:hidden" />
                        {tab}
                    </Fragment>
                );
            })}
        </div>
    );
}
