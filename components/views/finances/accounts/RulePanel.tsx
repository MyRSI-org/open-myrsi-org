import React, { ReactNode } from 'react';
import { MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';

/**
 * Accounts & rules — one panel of the page, headed as the member record's sections are (an icon, a bold title, a count
 * in the accent, then whatever sits at the header's end), so the page reads as three things with names instead of
 * three runs of text split by hairlines. `enter` staggers the panel's entrance (0 first).
 */
export default function RulePanel({ id, icon, title, count, right, rightClassName = '', enter = 0, className = '', bodyClassName = '', children }: {
    id: string;
    icon: string;
    title: string;
    count?: number | null;
    right?: ReactNode;
    /** The header end's wrapper (a phone may give the controls a row of their own). */
    rightClassName?: string;
    enter?: number;
    className?: string;
    bodyClassName?: string;
    children: ReactNode;
}) {
    const headingId = `${id}-title`;
    return (
        <section
            aria-labelledby={headingId}
            data-rule-panel={id}
            className={cx('animate-rise min-w-0 overflow-hidden rounded-[13px] border border-line bg-panel', className)}
            style={enter ? { animationDelay: `${enter * 60}ms` } : undefined}
        >
            <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line-2 px-4 pb-[11px] pt-[14px] md:px-[18px]">
                <span aria-hidden="true" className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                    <i className={cx('fa-solid text-[12px]', icon)} />
                </span>
                <h2 id={headingId} className="min-w-0">
                    <MonoLabel size="md" tone="accent" weight="bold">{title}</MonoLabel>
                </h2>
                {typeof count === 'number' && (
                    <MonoLabel size="md" tone="accent" className="tabular-nums" aria-label={`${count}`}>{count}</MonoLabel>
                )}
                {right != null && <div className={cx('ml-auto flex min-w-0 items-center gap-2', rightClassName)}>{right}</div>}
            </header>
            <div className={cx('px-4 py-5 md:px-[18px]', bodyClassName)}>{children}</div>
        </section>
    );
}
