import React, { ReactNode } from 'react';
import { cx } from './cx';
import { TAP_REACH } from './tapReach';

export type ActionButtonVariant = 'primary' | 'ghost' | 'ok' | 'affirm' | 'danger' | 'alarm' | 'link';
export type ActionButtonSize = 'sm' | 'md';

interface ActionButtonProps extends React.HTMLAttributes<HTMLElement> {
    variant?: ActionButtonVariant;
    size?: ActionButtonSize;
    /** Leading glyph. */
    icon?: ReactNode;
    /** Trailing glyph (chevron, external-link mark). */
    trailing?: ReactNode;
    /**
     * Greys the control out and blocks interaction. For a state the user can fix (form
     * incomplete, request in flight). NOT for permission gating: controls a user may
     * not use are rendered OUT because a disabled button still tells them the
     * capability exists.
     */
    disabled?: boolean;
    /** Swaps the leading slot for a spinner and sets aria-busy. */
    loading?: boolean;
    /** Renders an <a> instead of a <button>. */
    href?: string;
    target?: string;
    rel?: string;
    /** Button only. Defaults to "button" so a stray click never submits a form. */
    type?: 'button' | 'submit' | 'reset';
    /** Button only. The id of the form a submit outside it sends: a dialog's footer, for a form in its body. */
    form?: string;
    /**
     * React 19 ref-as-prop. `HTMLAttributes` does not declare it, so without this a
     * Popover trigger (`trigger={p => <ActionButton {...p} />}`) or a Modal's
     * `initialFocusRef` target could not be an ActionButton at the type level.
     */
    ref?: React.Ref<HTMLElement>;
    className?: string;
    children?: ReactNode;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
const BASE = 'inline-flex items-center justify-center gap-2 leading-none whitespace-nowrap select-none transition-[color,background-color,border-color,filter] duration-150';

const VARIANT: Record<ActionButtonVariant, string> = {
    // The primary action is a FILLED brand shape: the org's colour exact, computed ink on it.
    primary: 'bg-linear-to-br from-brand-2 to-brand-deep text-on-brand font-semibold shadow-accent hover:brightness-110',
    ghost: 'border border-line bg-ghost text-mute font-medium hover:border-line-strong hover:text-ink',
    // The affirming secondary — danger's mirror in the ok hue (the queue's Accept, Clients 3a).
    ok: 'border border-ok/40 bg-ok/8 text-ok font-semibold hover:bg-ok/15',
    // FILLED ok, alarm's mirror, for the one act that takes the job on a decision panel (Intelligence 12d's Accept and assign).
    affirm: 'border border-ok bg-ok text-ground font-semibold hover:brightness-110',
    danger: 'border border-risk/40 bg-transparent text-risk font-semibold hover:bg-risk/10',
    // FILLED risk, for the one button that raises an alarm (Broadcasts' Issue EAM): the loud thing looks loud.
    alarm: 'border border-risk bg-risk text-ground font-semibold hover:brightness-110',
    link: 'text-accent font-semibold text-xs hover:text-accent-hover',
};

// The touch floor: under md both sizes stand at least 44px, and a button of a glyph alone is 44px wide too.
const SIZE: Record<ActionButtonSize, string> = {
    sm: 'px-3 py-[9px] text-[11.5px] rounded-lg max-md:min-h-11',
    md: 'px-4 py-[13px] text-[12.5px] rounded-[9px] max-md:min-h-11',
};
const ICON_ONLY = 'max-md:min-w-11';

const SPINNER_SIZE: Record<ActionButtonSize, string> = {
    sm: 'size-[11px]',
    md: 'size-3',
};

/**
 * The kit's button: primary (gradient), ghost (outlined), danger (risk outline) and
 * link (bare accent text). Renders `<button type="button">`, or `<a>` when `href` is
 * given.
 */
export default function ActionButton({
    variant = 'primary',
    size = 'md',
    icon,
    trailing,
    disabled = false,
    loading = false,
    href,
    target,
    rel,
    type = 'button',
    className = '',
    children,
    ref,
    ...rest
}: ActionButtonProps) {
    // A Ref<HTMLElement> holds a button or an anchor at runtime; only the element types'
    // invariance stops the assignment, so the casts below are the honest ones.
    const inert = disabled || loading;
    const cls = cx(
        BASE,
        VARIANT[variant],
        variant !== 'link' && SIZE[size],
        // A link stays text-sized and takes a 44px tap on a touch screen.
        variant === 'link' && TAP_REACH,
        variant !== 'link' && children == null && ICON_ONLY,
        FOCUS,
        inert && 'opacity-50 pointer-events-none',
        className,
    );
    const body = (
        <>
            {loading ? (
                <span
                    className={cx('inline-block rounded-full border-2 border-current border-t-transparent animate-spin', SPINNER_SIZE[size])}
                    aria-hidden="true"
                />
            ) : icon != null ? (
                <span className="inline-flex items-center flex-none" aria-hidden="true">{icon}</span>
            ) : null}
            {children != null && <span>{children}</span>}
            {trailing != null && <span className="inline-flex items-center flex-none" aria-hidden="true">{trailing}</span>}
        </>
    );

    if (href !== undefined) {
        return (
            <a
                href={inert ? undefined : href}
                target={target}
                rel={rel ?? (target === '_blank' ? 'noopener noreferrer' : undefined)}
                aria-disabled={inert || undefined}
                aria-busy={loading || undefined}
                tabIndex={inert ? -1 : undefined}
                className={cls}
                ref={ref as React.Ref<HTMLAnchorElement> | undefined}
                {...rest}
            >
                {body}
            </a>
        );
    }

    return (
        <button
            type={type}
            disabled={inert}
            aria-busy={loading || undefined}
            className={cls}
            ref={ref as React.Ref<HTMLButtonElement> | undefined}
            {...rest}
        >
            {body}
        </button>
    );
}
