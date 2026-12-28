import React, { ReactNode } from 'react';
import { cx } from './cx';

export type PanelPadding = 'sm' | 'snug' | 'md' | 'lg' | 'rows' | 'none';
export type PanelTone = 'default' | 'danger' | 'ghost' | 'accent' | 'outline' | 'ok' | 'warn';
export type PanelTag = 'div' | 'section' | 'article';

interface PanelProps extends React.HTMLAttributes<HTMLElement> {
    /** Header slot above the body (title row, eyebrow, actions). */
    header?: ReactNode;
    /** `accent` paints the 150deg accent wash that fades out by 72% behind the header. */
    wash?: 'none' | 'accent';
    /**
     * Body padding. `rows` is a row list's: the body pads nothing and rules the card's inner hairline between its
     * children, each row padding itself (px-6 py-3 beside an md header).
     */
    padding?: PanelPadding;
    /** The card clips what overflows its corners (the default). `false` lets a menu or popover inside it leave the card. */
    clip?: boolean;
    /** Footer slot below the body. */
    footer?: ReactNode;
    tone?: PanelTone;
    as?: PanelTag;
    className?: string;
    children?: ReactNode;
}

const PAD: Record<PanelPadding, string> = {
    sm: 'px-[18px] py-4',
    // 20px sides, those of a row of acts (the operator's ControlRows): a card on the same page lines up with them.
    snug: 'px-5 py-[18px]',
    md: 'px-6 py-5',
    lg: 'px-[26px] py-6',
    rows: 'divide-y divide-line-2',
    none: '',
};

const TONE: Record<PanelTone, string> = {
    default: 'border-line bg-panel',
    danger: 'border-risk/30 bg-risk/5',
    ghost: 'border-line-2 bg-chrome',
    // The org's accent as a skin, frame and body tinted — the one rating ask (Clients 4a).
    accent: 'border-accent-line bg-accent-soft',
    // The accent on the frame only; a plain body — the storefront's form (Clients 4a), whose
    // header band alone carries the tint.
    outline: 'border-accent-line bg-panel',
    // The ok wash — a LIVE state as a skin (Shell 2a: the duty strip while the viewer's shift is
    // live, the radio card while connected). Frame and body tinted, faintly; the pulse dot says live.
    ok: 'border-ok/25 bg-ok/5',
    // The warn wash — a consequence worth reading before a save.
    warn: 'border-warn/40 bg-warn/7',
};

/** The card (the `card` radius, 13px). Header / body / footer with hairline dividers; danger, ghost, accent, outline, ok and warn skins. */
export default function Panel({ header, wash = 'none', padding = 'md', clip = true, footer, tone = 'default', as = 'div', className = '', children, ...rest }: PanelProps) {
    const Tag: React.ElementType = as;
    return (
        <Tag className={cx('border rounded-card', clip && 'overflow-hidden', TONE[tone], className)} {...rest}>
            {header != null && (
                <div className={cx('px-6 py-[22px] border-b border-line-2', wash === 'accent' && 'bg-linear-150 from-accent-soft to-transparent to-72%')}>
                    {header}
                </div>
            )}
            <div className={PAD[padding]}>{children}</div>
            {/* The footer row wraps: it is two or three nowrap buttons, and three of them
                (Open login page · Manage · Fix payment) do not fit a 358px phone line — without
                flex-wrap the last one is simply clipped away by the card's own overflow-hidden. */}
            {footer != null && (
                <div className="border-t border-line-2 px-6 py-[15px] flex flex-wrap items-center gap-2">{footer}</div>
            )}
        </Tag>
    );
}
