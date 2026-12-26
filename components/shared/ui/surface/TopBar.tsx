import React, { ReactNode } from 'react';
import { cx } from './cx';

export type TopBarSize = 'sm' | 'md' | 'lg' | 'shell';
/** Which side gives way when the bar is short of room (see "HOW THE SLOTS SHARE THE WIDTH"). */
export type TopBarYield = 'trailing' | 'leading';

interface TopBarProps extends React.HTMLAttributes<HTMLElement> {
    /** sm = 52px (the operator), md = 60px (landing), lg = 62px (server settings), shell = 64px (the tenant
     *  dashboard: `--spacing-shell-bar`, shared with the sidebar's brand row so the two edges meet). */
    size?: TopBarSize;
    /** Without a centre: which side shrinks. 'trailing' (default) as below; 'leading' for a bar whose left is a
     *  title that may truncate and whose right is a row of controls that must not. */
    yieldSide?: TopBarYield;
    /** Pin to the viewport top with a blur — the landing header. */
    sticky?: boolean;
    /** Leading brand slot (usually <BrandMark />). */
    brand?: ReactNode;
    /** Content beside the brand — primary nav, org switcher. */
    left?: ReactNode;
    /**
     * Centred content (a tab strip, a search field). While a centre is present the two side
     * groups are forced to equal widths so it sits on the true middle — which is also the
     * cost: a side cannot borrow the other's slack, so give a centre only to a bar whose
     * heaviest side fits in half of it. Omit it and the sides size to their own content.
     */
    center?: ReactNode;
    /** Trailing cluster — status chips, account, sign-out. */
    right?: ReactNode;
    className?: string;
}

/**
 * Each bar's gutter tracks the content column beneath it, so the brand and the page's first
 * panel edge line up: `sm` mirrors the operator's `px-4 lg:px-8` main, `lg` mirrors the
 * server settings' `px-4 sm:px-8`. They were flat `px-[22px]` and `px-8`, which put the
 * chrome 6-16px out of line with the body at the widths where it shows most (a phone) and
 * spent padding the narrow bars could not spare. `md` is the landing bar and keeps its own.
 *
 * A consumer may WIDEN the gutter at a breakpoint its own column steps at — the two wizards
 * sit over a `px-4 sm:px-8` body, so they pass `className="sm:px-8"` — because a variant is
 * emitted after the bare utility and wins. It may NOT override the base or a variant the map
 * already sets: Tailwind decides same-variant conflicts by rule order in the generated sheet,
 * not by the order of the class attribute, so `className="px-4"` against a `px-8` here loses.
 */
const SIZE: Record<TopBarSize, { bar: string; gap: string }> = {
    sm: { bar: 'h-[52px] px-4 lg:px-8', gap: 'gap-4' },
    md: { bar: 'h-[60px] px-6', gap: 'gap-5' },
    lg: { bar: 'h-[62px] px-4 sm:px-8', gap: 'gap-[22px]' },
    shell: { bar: 'h-shell-bar px-4 md:px-6 lg:px-8', gap: 'gap-2' },
};

/**
 * Fixed-height chrome bar. Four slots — brand, left, center, right.
 *
 * HOW THE SLOTS SHARE THE WIDTH, and why it matters
 * -------------------------------------------------
 * WITH a centre, the sides are `flex-1` (= `flex: 1 1 0%`): a basis-0 grow, so each side is
 * handed EXACTLY half of what the centre leaves, whatever it holds. That is what puts the
 * centre on the true middle, and it is demand-blind by construction — the heavy side cannot
 * borrow a pixel from the light one. Because a bar's contents are typically `whitespace-nowrap`
 * and `flex-none`, a side that is handed less than it needs does not compress: it OVERFLOWS,
 * and since nothing here clips (it must not — the popovers are absolutely positioned inside
 * these slots and `overflow-hidden` would cut them off), the surplus paints across its
 * neighbour. the operator shipped like that: brand + five nav items + More is ~690px of
 * unshrinkable content in the ~390px half a 1280px laptop leaves, so the nav painted straight
 * over the ⌘K field at every laptop width.
 *
 * WITHOUT a centre the LEADING group keeps its content width (`flex-none`) and the trailing
 * group takes everything else (`flex-1 min-w-0`). That puts the whole squeeze on the trailing
 * group, where a consumer can nominate one elastic member to absorb it — the operator's ⌘K
 * field, which truncates. Sharing the deficit between the two sides instead (`flex-auto` on
 * both, which is what this was first fixed to) sounds fairer and is worse: the split is
 * proportional to content, so ~62% of it lands on the nav, whose `whitespace-nowrap` items
 * cannot compress and start overlapping again. A dense bar wants a side that never shrinks and
 * a side that always can.
 *
 * The centre, when there is one, is shrinkable for the same reason.
 */
export default function TopBar({ size = 'lg', sticky = false, yieldSide = 'trailing', brand, left, center, right, className = '', ...rest }: TopBarProps) {
    const s = SIZE[size];
    const leadingYields = center == null && yieldSide === 'leading';
    const leading = center != null || leadingYields ? 'flex-1 min-w-0' : 'flex-none';
    const trailing = leadingYields ? 'flex-none' : 'flex-1 min-w-0';
    return (
        <header
            className={cx(
                'bg-chrome border-b border-line-2 flex items-center',
                s.bar,
                s.gap,
                // A sticky bar clears the status bar and the notch (its height is the bar's own, the inset added above it).
                sticky && 'sticky top-0 z-50 backdrop-blur-[12px] box-content pt-[var(--shell-inset-top)]',
                className,
            )}
            {...rest}
        >
            <div className={cx(leading, 'flex items-center', s.gap)}>
                {brand}
                {left}
            </div>
            {center != null && <div className="min-w-0 shrink flex items-center">{center}</div>}
            <div className={cx(trailing, 'flex items-center justify-end', s.gap)}>
                {right}
            </div>
        </header>
    );
}

export type BrandMarkSize = 'sm' | 'md' | 'lg';

interface BrandMarkProps extends React.HTMLAttributes<HTMLElement> {
    /** sm = 26px, md = 30px, lg = 34px square — pair with the TopBar size. */
    size?: BrandMarkSize;
    /** Glyph rendered inside the gradient square. */
    icon?: ReactNode;
    /** Wordmark beside the square. Pass an empty string to render the square alone. */
    wordmark?: string;
    /** When set, the mark is an <a> (home link). */
    href?: string;
    className?: string;
}

const MARK: Record<BrandMarkSize, string> = {
    sm: 'size-[26px] rounded-lg',
    md: 'size-[30px] rounded-lg',
    lg: 'size-[34px] rounded-lg',
};

/** The gradient brand square plus the "MY RSI ORG" wordmark. */
export function BrandMark({ size = 'md', icon, wordmark = 'MY RSI ORG', href, className = '', ...rest }: BrandMarkProps) {
    const Tag: React.ElementType = href ? 'a' : 'div';
    return (
        <Tag
            href={href}
            aria-label={href && !wordmark ? 'MY RSI ORG' : undefined}
            className={cx('inline-flex items-center gap-[10px] flex-none text-ink no-underline', className)}
            {...rest}
        >
            <span
                className={cx('inline-flex items-center justify-center flex-none bg-linear-to-br from-accent-2 to-accent-deep text-on-accent', MARK[size])}
                aria-hidden={wordmark ? 'true' : undefined}
            >
                {icon}
            </span>
            {wordmark && <span className="font-bold text-[13px] tracking-[0.02em] text-ink whitespace-nowrap">{wordmark}</span>}
        </Tag>
    );
}
