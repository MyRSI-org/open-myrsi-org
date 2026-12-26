import React from 'react';
import { cx } from './cx';
import { emptyChairDays, emptyChairTone } from './governmentMeasure';

/**
 * A vacancy is a problem that gets worse with time, so it is drawn like one. A dashed disc where the holder's face
 * would be, the office and the word Vacant, and the days it has stood empty counted beside it: warn while young, risk
 * from `riskFrom` days. The same dashed-outline language as an unclaimed ORBAT seat and an uncovered watch: this should
 * have somebody in it. Days not known (no start recorded) say Vacant and nothing more, never a guessed 0. Static:
 * nothing pulses.
 */
export interface EmptyChairProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    /** The office ("Treasurer"). */
    office: string;
    /** Whole days the seat has been empty (lib: governmentMeasure `emptyDays`); null when not known. */
    days: number | null;
    /** From how many days the chair reads risk rather than warn. Default 13. */
    riskFrom?: number;
    /** `row` sits in a list beside a holder card; `compact` is the disc and the office alone, days under it. */
    size?: 'row' | 'compact';
    /**
     * The drawn words in place of "{office} · vacant", for a page that already names the office (the office's own
     * record. The sentence a screen reader hears still names the office.
     */
    label?: string;
    /** A quiet line under the words ("Since 2 Sept 2026"). */
    sub?: React.ReactNode;
    /** False leaves the days out where the page says them once elsewhere (a single seat's tile). */
    showDays?: boolean;
    className?: string;
}

const TONE = { warn: 'text-warn', risk: 'text-risk' } as const;

export default function EmptyChair({ office, days, riskFrom = 13, size = 'row', label, sub, showDays = true, className = '', ...rest }: EmptyChairProps) {
    const counted = showDays ? emptyChairDays(days) : null;
    const said = emptyChairDays(days);
    const tone = emptyChairTone(days, riskFrom);
    const spoken = said === null ? `${office}, vacant` : said === 'Today' ? `${office}, vacant since today` : `${office}, vacant for ${said}`;
    return (
        <div
            data-empty-chair=""
            data-tone={tone}
            className={cx('flex min-w-0 items-center gap-3', className)}
            {...rest}
        >
            {/* One sentence for a screen reader (browse mode reads it in place); the drawing beside it is hidden. */}
            <span className="sr-only" data-testid="empty-chair-said">{spoken}</span>
            <span aria-hidden="true" className={cx('flex-none rounded-full border border-dashed', tone === 'risk' ? 'border-risk/60' : 'border-warn/60', size === 'compact' ? 'size-6' : 'size-[26px]')} />
            <span aria-hidden="true" className={cx('min-w-0 flex-1', size === 'compact' || sub ? 'flex flex-col' : 'flex flex-wrap items-baseline gap-x-2')}>
                <span className={cx('truncate font-semibold', TONE[tone], size === 'compact' ? 'text-[13px]' : 'text-[14px]')}>{label ?? `${office} · vacant`}</span>
                {size === 'compact' && counted !== null && <span className={cx('font-mono text-[10px] font-semibold uppercase tracking-[0.1em]', TONE[tone])}>{counted}</span>}
                {sub && <span className="text-[12px] text-mute" data-testid="empty-chair-sub">{sub}</span>}
            </span>
            {size === 'row' && counted !== null && (
                <span aria-hidden="true" className={cx('flex-none font-mono text-[10.5px] font-semibold uppercase tracking-[0.1em] tabular-nums', TONE[tone])} data-testid="empty-chair-days">
                    {counted}
                </span>
            )}
        </div>
    );
}
