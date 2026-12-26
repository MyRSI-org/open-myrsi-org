import React, { ReactNode } from 'react';
import { cx } from './cx';

export type BannerTone = 'warn' | 'risk' | 'info' | 'ok';
export type BannerVariant = 'edge' | 'boxed';

interface BannerProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
    tone?: BannerTone;
    /** `edge` = left-rule strip (default); `boxed` = bordered card with an icon slot. */
    variant?: BannerVariant;
    title: ReactNode;
    /** Body copy under the title. */
    children?: ReactNode;
    /** Trailing action: a link or an ActionButton variant="link". */
    action?: ReactNode;
    /** 18px glyph on the left (boxed variant; also honoured by edge when supplied). */
    icon?: ReactNode;
    className?: string;
}

const EDGE: Record<BannerTone, { box: string; title: string }> = {
    warn: { box: 'border-warn bg-warn/6', title: 'text-warn-soft' },
    risk: { box: 'border-risk bg-risk/5', title: 'text-risk-soft' },
    info: { box: 'border-accent bg-accent-soft', title: 'text-ink' },
    ok: { box: 'border-ok bg-ok/6', title: 'text-ok' },
};

const BOXED: Record<BannerTone, { box: string; title: string }> = {
    warn: { box: 'border-warn/30 bg-warn/7', title: 'text-warn-soft' },
    risk: { box: 'border-risk/30 bg-risk/7', title: 'text-risk-soft' },
    info: { box: 'border-accent/30 bg-accent/7', title: 'text-ink' },
    ok: { box: 'border-ok/30 bg-ok/7', title: 'text-ok' },
};

const ACCENT_TEXT: Record<BannerTone, string> = {
    warn: 'text-warn',
    risk: 'text-risk',
    info: 'text-accent',
    ok: 'text-ok',
};

/**
 * Attention strip. `role="alert"` for warn / risk (assistive tech announces it),
 * `role="status"` for info / ok.
 */
export default function Banner({ tone = 'info', variant = 'edge', title, children, action, icon, className = '', ...rest }: BannerProps) {
    const edge = variant === 'edge';
    const skin = edge ? EDGE[tone] : BOXED[tone];
    return (
        <div
            role={tone === 'warn' || tone === 'risk' ? 'alert' : 'status'}
            className={cx(
                edge
                    ? 'flex items-center gap-[18px] border-l-2 rounded-r-[10px] px-[22px] py-[17px]'
                    : 'flex items-start gap-3 border rounded-[10px] px-4 py-[14px]',
                skin.box,
                className,
            )}
            {...rest}
        >
            {icon != null && (
                <span className={cx('flex-none flex items-center justify-center size-[18px]', ACCENT_TEXT[tone], !edge && 'mt-px')} aria-hidden="true">
                    {icon}
                </span>
            )}
            {/* break-words, because banner bodies carry user data — a recipient email, an org slug,
                a URL — and an unbroken token otherwise runs past the box and is clipped by the
                Panel around it. */}
            <div className="flex-1 min-w-0 break-words">
                <div className={cx('font-semibold text-[13.5px] leading-[1.3]', skin.title)}>{title}</div>
                {children != null && <div className="text-[12.5px] leading-[1.55] text-mute mt-1.5">{children}</div>}
            </div>
            {action != null && (
                <div className={cx('flex-none font-semibold text-xs', ACCENT_TEXT[tone])}>{action}</div>
            )}
        </div>
    );
}
