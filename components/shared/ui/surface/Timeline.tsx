import React, { type LiHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';

/**
 * v16 — a dated timeline: one entry per line, a node on a rail, the time beside it (or above it when the timeline
 * is narrow, by its OWN width: `@container/tl`). The caller orders the entries; the timeline only draws them, so a
 * paged or filtered list stays the caller's (the record's history pages and filters exactly as before).
 *
 * The node's tone and icon are reporting: every entry also says what it is in words, so colour never carries
 * meaning alone. Each entry is a plain `<li>` (no nested list), so a list reader counts entries, nothing else.
 */
export type TimelineTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'risk' | 'info' | 'alert';

const NODE: Readonly<Record<TimelineTone, string>> = {
    neutral: 'text-dim border-line-strong bg-well',
    accent: 'text-accent border-accent-line bg-accent-soft',
    ok: 'text-ok border-ok/40 bg-ok/12',
    warn: 'text-warn border-warn/45 bg-warn/12',
    risk: 'text-risk border-risk/40 bg-risk/10',
    info: 'text-info border-info/40 bg-info/10',
    alert: 'text-alert border-alert/40 bg-alert/10',
};

/** The entry's edge rule in its node's tone (`edge`): quieter than the node, never a fill behind the row. */
const EDGE: Readonly<Record<TimelineTone, string>> = {
    neutral: 'before:bg-line-strong',
    accent: 'before:bg-accent/60',
    ok: 'before:bg-ok/50',
    warn: 'before:bg-warn/55',
    risk: 'before:bg-risk/50',
    info: 'before:bg-info/50',
    alert: 'before:bg-alert/50',
};

export interface TimelineProps {
    /** The list's accessible name. */
    label: string;
    children: ReactNode;
    className?: string;
}

export default function Timeline({ label, children, className = '' }: TimelineProps) {
    return (
        <div className={cx('@container/tl min-w-0', className)}>
            <ul aria-label={label} className="-mx-2 flex flex-col min-w-0" data-timeline="">
                {children}
            </ul>
        </div>
    );
}

export interface TimelineItemProps extends Omit<LiHTMLAttributes<HTMLLIElement>, 'children'> {
    /** A Font Awesome class for the node (`fa-solid fa-medal`). */
    icon: string;
    tone?: TimelineTone;
    /** The entry's time, as the caller formats it. */
    time: ReactNode;
    children: ReactNode;
    /** Trailing words: the source, a status. */
    aside?: ReactNode;
    /** A warm wash behind an entry worth noticing (an award). Decoration only. */
    highlight?: boolean;
    /**
     * A thin rule in the node's tone down the entry's inline-start edge, where a timeline mixes kinds of entry and each kind
     * wears its own tone (the record's history): the kind stands apart by colour as well as by its icon and words. Decoration only.
     */
    edge?: boolean;
}

/**
 * One entry. Narrow: node | time over the body over the aside. Wide (`@md/tl`): time | node | body | aside. The rail
 * is drawn per entry, through the node's column, so it runs unbroken from the first node to the last.
 */
export function TimelineItem({ icon, tone = 'neutral', time, children, aside, highlight = false, edge = false, className = '', ...rest }: TimelineItemProps) {
    return (
        <li
            {...rest}
            data-timeline-edge={edge ? tone : undefined}
            className={cx(
                'group/tli relative grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 rounded-lg px-2',
                '@md/tl:grid-cols-[5.75rem_1.75rem_minmax(0,1fr)_auto]',
                'transition-colors duration-(--dur-fast) hover:bg-ghost/60',
                highlight ? 'bg-linear-to-r from-warn/10 via-warn/[0.03] to-transparent' : '',
                edge ? cx('before:absolute before:left-0 before:top-2 before:bottom-2 before:w-0.5 before:rounded-full', EDGE[tone]) : '',
                className,
            )}
        >
            {/* The node's column: the rail through it, the node on the rail. */}
            <span
                aria-hidden="true"
                className={cx(
                    'relative col-start-1 row-start-1 row-span-3 flex justify-center @md/tl:col-start-2 @md/tl:row-span-1',
                    'before:absolute before:left-1/2 before:-translate-x-1/2 before:w-px before:bg-line before:top-0 before:bottom-0',
                    'group-first/tli:before:top-5 group-last/tli:before:bottom-[calc(100%-1.25rem)]',
                )}
            >
                <span
                    data-timeline-node={tone}
                    className={cx(
                        'relative mt-2 flex size-7 items-center justify-center rounded-full border text-[11px] ring-4 ring-panel',
                        'transition-transform duration-(--dur-fast) group-hover/tli:scale-110',
                        NODE[tone],
                    )}
                >
                    <i className={icon} />
                </span>
            </span>
            <span className="col-start-2 row-start-1 pt-2.5 @md/tl:col-start-1 @md/tl:pb-2.5 @md/tl:pt-3.5 font-mono text-[11px] tabular-nums text-faint whitespace-nowrap">
                {time}
            </span>
            <span className={cx('col-start-2 row-start-2 min-w-0 @md/tl:col-start-3 @md/tl:row-start-1 @md/tl:py-2.5', aside != null ? 'pb-1' : 'pb-2.5')}>{children}</span>
            {aside != null && (
                <span className="col-start-2 row-start-3 pb-2.5 @md/tl:col-start-4 @md/tl:row-start-1 @md/tl:py-3 @md/tl:pr-1 flex flex-wrap items-center gap-x-2 gap-y-1 @md/tl:justify-end">
                    {aside}
                </span>
            )}
        </li>
    );
}
