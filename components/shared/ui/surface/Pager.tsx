import React, { useEffect, useRef, useState } from 'react';
import Popover from './Popover';
import { KIT_FOCUS, PAGE_SIZES, grouped, pageWords } from './filterKit';
import { cx } from './cx';

/**
 * The one pager, at a list's foot. It replaces "Load older", "Show older" and "Show all N": where you are ("Page 2 of 3
 * · 61 hulls"), then the two moves. Previous and Next on a list in a chosen order; Newer and Older on anything
 * time-ordered (`words="time"`). A list on one page says so ("6 members · One page") and draws no moves.
 *
 * A move with nowhere to go (Previous on page 1, Next on the last) is hidden, never greyed: it keeps its slot so the
 * live one does not jump, and it leaves the tab order. On a change the focus moves to the list's heading (`focusRef`;
 * without one, to the move still standing), so a keyboard or screen-reader user starts reading the new page from its
 * top. A move that fails (a cursor page that could not be read) moves nothing, the focus included.
 *
 * While a page is read (`busy`) the line says "Loading", the pressed move turns a spinner (a still glyph under reduced
 * motion) and neither move answers; on a page drawing its last answer while it is read again (`refreshing`) it says
 * "Refreshing". A cursor list still reading its first page makes no claim ("One page" waits for the answer). A caller hides the Pager while its list shows an error: a list that could not be read has no pages.
 *
 * In a narrow column (a rail, a log beside a board) the line keeps its words whole: where the words and the moves do
 * not fit on one line, the size and the moves drop to a line of their own at the right, never the words broken.
 *
 * The page size (25 by default, or 50 or 100) is the reader's, remembered on the device (`usePageSize`) and chosen
 * from a small round menu ("25 per page"); it is drawn only when the list can run past the smallest size.
 *
 * A client-held list pages with `usePagedRows`; a server-paged list with `useCursorPages` (pages unknown: `pages={null}`
 * and `hasNext`, and `unsure` from the hook where the server could not tell whether more follow).
 */
export interface PagerProps {
    /** 1-based. */
    page: number;
    /** null: a cursor list whose end is not known yet; `hasNext` says whether Older is there. */
    pages: number | null;
    /** Rows in the whole list, when known. */
    total?: number | null;
    noun: string;
    nounOne?: string;
    /** The list's order, drawn after the total ("newest first"). */
    order?: string;
    onPage: (page: number) => void;
    /**
     * `pages`: Previous / Next. `time`: Newer / Older (page 1 is the newest). `weeks`: Previous week / Next week, and the
     * line says `where` in place of "Page 5 of 9" (a week is not a page; the screen's head already names it).
     */
    words?: 'pages' | 'time' | 'weeks';
    /** With `words="weeks"`: where the reader is, in the screen's words ("This week", "2 weeks ahead"). */
    where?: string;
    /** For `pages={null}`: whether a further page exists. */
    hasNext?: boolean;
    /**
     * The list could not tell whether more rows follow this page. With no further page the line says so ("Could not tell
     * if there are more") and never "One page".
     */
    unsure?: boolean;
    /** A page is being read: the moves wait. */
    busy?: boolean;
    /** The rows are the list's last answer and its read is out: the moves wait for it. */
    refreshing?: boolean;
    /** The reader's page size and its setter (`usePageSize`); no choice is drawn without `onSize`. */
    size?: number;
    onSize?: (size: number) => void;
    sizes?: readonly number[];
    /** The list's heading: it takes the focus after a move (given tabIndex -1 if it has none). */
    focusRef?: React.RefObject<HTMLElement | null>;
    /** The nav's name: "Pages" by default; name it when a screen has two pagers ("Ledger pages"). */
    label?: string;
    /**
     * The old foot strip (a top rule, square), for a list whose pager still sits inside its card. Frozen and shrink-only
     * (`tests/listFooterRatchet.test.ts`): a list moves its Pager out under the card and drops this.
     */
    docked?: boolean;
    /** Layout only (a margin): the bar's look is the kit's, never a caller's (`tests/listFooterRatchet.test.ts`). */
    className?: string;
}

/**
 * The one list footer: a bar of its own under the list, rounded, ruled all round, on the panel's quiet fill. Service
 * requests drew it first.
 */
export const PAGER_BAR = 'rounded-xl border border-line';
const PAGER_DOCKED = 'border-t border-line';

type Dir = 'back' | 'fwd';

const MOVE = 'inline-flex items-center justify-center gap-2 rounded-lg border border-line bg-ghost px-3 py-[7px] min-h-[34px] max-md:min-h-11 text-[11.5px] font-medium text-ink-2 transition-[color,border-color,background-color,transform] duration-150';
const MOVE_LIVE = 'hover:border-line-strong hover:text-ink active:scale-[0.98]';
const MOVE_WAIT = 'cursor-progress';
const SIZE_PILL = 'inline-flex shrink-0 items-center gap-2 rounded-full border border-line bg-panel px-3.5 min-h-[34px] max-md:min-h-11 whitespace-nowrap text-[11.5px] text-ink-2 hover:border-line-strong hover:text-ink active:scale-[0.98] transition-[color,border-color,transform] duration-150';
const SIZE_ITEM = 'w-full flex items-center gap-3 rounded-md px-2.5 min-h-8 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink aria-checked:text-ink aria-checked:font-semibold outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

function SizeMenu({ size, sizes, onSize }: { size: number; sizes: readonly number[]; onSize: (n: number) => void }) {
    const [open, setOpen] = useState(false);
    return (
        <Popover
            role="menu"
            label="Rows per page"
            placement="top-end"
            open={open}
            onOpenChange={setOpen}
            className="w-44"
            trigger={(p) => (
                <button type="button" {...p} className={cx(SIZE_PILL, KIT_FOCUS)}>
                    <span className="sr-only">Rows:</span>
                    {' '}
                    <span className="tabular-nums">{`${grouped(size)} per page`}</span>
                    <i className={cx('fa-solid fa-chevron-down text-[8px] opacity-60 transition-transform duration-150', open && 'rotate-180')} aria-hidden="true" />
                </button>
            )}
        >
            {sizes.map((n) => (
                <button
                    key={n}
                    type="button"
                    role="menuitemradio"
                    aria-checked={n === size}
                    className={SIZE_ITEM}
                    onClick={() => { onSize(n); setOpen(false); }}
                >
                    <span className="min-w-0 flex-1 tabular-nums">{`${grouped(n)} per page`}</span>
                    <i className={cx('fa-solid fa-check w-3 text-[10px] text-accent', n === size ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
                </button>
            ))}
        </Popover>
    );
}

export default function Pager({
    page, pages, total, noun, nounOne, order, onPage, words = 'pages', where: weekWhere, hasNext, unsure = false, busy: reading = false, refreshing = false, size, onSize, sizes = PAGE_SIZES, focusRef, label = 'Pages', docked = false, className = '',
}: PagerProps) {
    const busy = reading || refreshing;
    const navRef = useRef<HTMLElement>(null);
    // The move pressed: the page it asked for (the focus follows only once the list is ON that page), the page it was pressed
    // on, and whether a render since the press has shown it under way (its read out).
    const targetRef = useRef<{ to: number; from: number; begun: boolean } | null>(null);
    // The move pressed and the page it was pressed on: it turns a spinner while that read is out.
    const [pending, setPending] = useState<{ dir: Dir; from: number } | null>(null);
    const hasBack = page > 1;
    const hasFwd = pages === null ? hasNext === true : page < pages;
    const canBack = hasBack && !busy;
    const canFwd = hasFwd && !busy;
    // A cursor list still reading its first page has not said it is one page; nor has one that could not tell.
    const untold = unsure && !hasFwd && !busy;
    const onePage = !untold && (pages === 1 || (pages === null && page === 1 && hasNext !== true && !busy));
    const paged = pageWords(page, onePage ? 1 : pages, total, noun, nounOne);
    const weeks = words === 'weeks';
    const where = weeks && weekWhere ? weekWhere : paged.where;
    const what = weeks ? null : paged.what;
    const back = words === 'time' ? 'Newer' : weeks ? 'Previous week' : 'Previous';
    const fwd = words === 'time' ? 'Older' : weeks ? 'Next week' : 'Next';
    const showSize = onSize !== undefined && size !== undefined && (total === null || total === undefined || total > sizes[0]);

    useEffect(() => {
        const move = targetRef.current;
        if (move === null) return;
        if (page !== move.to) {
            // Still reading: wait, the move under way. Done without reaching it (the read failed, or the list went elsewhere):
            // the move is over and moves nothing. Still on the page it was pressed on with no read seen is neither: this is
            // the effect of a render from before the press, which React runs only now when the press came before it (a busy
            // CPU), and reading it as a failed move would leave the focus at the foot of a page the reader has left.
            if (busy) move.begun = true;
            else if (move.begun || page !== move.from) targetRef.current = null;
            return;
        }
        if (busy) return;
        targetRef.current = null;
        const el = focusRef?.current;
        if (el) {
            if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
            el.focus();
            return;
        }
        // No heading: if the pressed move just hid (an end), the move still standing takes the focus.
        const active = document.activeElement;
        if (active instanceof HTMLElement && navRef.current?.contains(active) && active.getAttribute('aria-hidden') !== 'true') return;
        navRef.current?.querySelector<HTMLElement>('button[data-move]:not([aria-hidden="true"])')?.focus();
    }, [page, busy, focusRef]);

    const go = (dir: Dir, allowed: boolean) => {
        if (!allowed) return;
        const to = dir === 'back' ? page - 1 : page + 1;
        targetRef.current = { to, from: page, begun: false };
        setPending({ dir, from: page });
        onPage(to);
    };

    const move = (dir: Dir) => {
        const there = dir === 'back' ? hasBack : hasFwd;
        const can = dir === 'back' ? canBack : canFwd;
        const spin = busy && pending !== null && pending.dir === dir && pending.from === page;
        const glyph = spin
            ? <i className="fa-solid fa-circle-notch fa-spin text-[10px]" aria-hidden="true" />
            : <i className={cx('fa-solid text-[9px]', dir === 'back' ? 'fa-chevron-left' : 'fa-chevron-right')} aria-hidden="true" />;
        return (
            <button
                type="button"
                data-move={dir}
                aria-hidden={there ? undefined : true}
                tabIndex={there ? undefined : -1}
                aria-disabled={there && !can ? true : undefined}
                onClick={() => go(dir, can)}
                className={cx(MOVE, there ? (can ? MOVE_LIVE : MOVE_WAIT) : 'invisible', KIT_FOCUS)}
            >
                {dir === 'back' && glyph}
                {dir === 'back' ? back : fwd}
                {dir === 'fwd' && glyph}
            </button>
        );
    };

    return (
        <nav ref={navRef} aria-label={label} aria-busy={busy || undefined} data-pager={docked ? 'docked' : 'bar'} className={cx('flex flex-wrap items-center gap-x-3 gap-y-2 px-4 md:px-5 py-3 bg-panel-2/50', docked ? PAGER_DOCKED : PAGER_BAR, className)}>
            <p className="min-w-0 flex-1 md:flex-auto font-mono text-[10.5px] uppercase tracking-[0.12em] text-mute tabular-nums" aria-live="polite" aria-atomic="true">
                <span key={where} className="sf-count-tick">{where}</span>
                {what && <span className="text-faint">{` · ${what}`}</span>}
                {order && <span className="text-faint">{` · ${order}`}</span>}
                {untold && <span className="text-ink-2" data-pager-unsure="">{' · Could not tell if there are more'}</span>}
                {busy && <span className="text-ink-2">{reading ? ' · Loading' : ' · Refreshing'}</span>}
            </p>
            {(showSize || (!onePage && !(untold && !hasBack))) && (
                // From md the size and the moves are one group at the right: the words take the line's width first, and
                // the group wraps under them (still at the right) when both do not fit. On a phone the group is no box.
                <div className="max-md:contents md:ml-auto md:flex md:shrink-0 md:items-center md:gap-x-3">
                    {showSize && <SizeMenu size={size} sizes={sizes} onSize={(n) => { targetRef.current = null; onSize(n); }} />}
                    {!onePage && !(untold && !hasBack) && (
                        <div className="flex items-center gap-2 max-md:basis-full max-md:grid max-md:grid-cols-2">
                            {move('back')}
                            {move('fwd')}
                        </div>
                    )}
                </div>
            )}
        </nav>
    );
}
