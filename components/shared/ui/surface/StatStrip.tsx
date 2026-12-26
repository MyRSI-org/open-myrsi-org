import React, { ReactNode } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';

export type StatTone = 'ink' | 'accent' | 'ok' | 'warn' | 'risk';
export type StatSubTone = 'dim' | 'mute' | 'ink' | 'accent' | 'ok' | 'warn' | 'risk';

export interface StatCell {
    /** Stable key for the cell. */
    key: string;
    label: ReactNode;
    value: ReactNode;
    sub?: ReactNode;
    tone?: StatTone;
    subTone?: StatSubTone;
    /**
     * The operator drawn BEFORE this cell, in place of the hairline. Strip only. Read out with the cell ("minus",
     * "equals").
     */
    operator?: '+' | '−' | '=';
}

const OPERATOR_SPOKEN: Record<'+' | '−' | '=', string> = { '+': 'plus', '−': 'minus', '=': 'equals' };

interface StatStripProps extends React.HTMLAttributes<HTMLDivElement> {
    cells: StatCell[];
    /**
     * `strip` = one bordered row with hairline dividers (default); `grid` = the landing stat tiles; `funnel` = each
     * cell narrows the one before it, a chevron between them (one row from 640px, a column below it, the chevron
     * turned down). A cell toned `accent` is the one to plan against: its label takes the accent too.
     */
    variant?: 'strip' | 'grid' | 'funnel';
    /** Strip only: an <a> or <button> rendered as the trailing cell. */
    action?: ReactNode;
    /**
     * Grid only: that many tiles to a row at every width, for a few short figures in a narrow panel (the Broadcasts
     * desk's three counts stay one row on a phone). Omitted, tiles fit 168px each and wrap.
     */
    columns?: number;
    className?: string;
}

const VALUE_TONE: Record<StatTone, string> = {
    ink: 'text-ink',
    accent: 'text-accent',
    ok: 'text-ok',
    warn: 'text-warn',
    risk: 'text-risk',
};

const SUB_TONE: Record<StatSubTone, string> = {
    dim: 'text-dim',
    mute: 'text-mute',
    ink: 'text-ink',
    accent: 'text-accent',
    ok: 'text-ok',
    warn: 'text-warn',
    risk: 'text-risk',
};

/**
 * A row of stat cells. `strip` is the portal / the operator overview row (label over
 * value, hairline dividers, optional trailing action); `grid` is the landing page's tile
 * wall (big value over label), which collapses to one column at phone width through
 * its auto-fit template.
 */
export default function StatStrip({ cells, variant = 'strip', action, columns, className = '', style, ...rest }: StatStripProps) {
    if (variant === 'funnel') {
        // Laid out by the width it is given (a container query), not the window: one row from 52rem, two by two from
        // 36rem (no chevrons: the hairlines part the cells), one column below with the chevron turned down.
        return (
            <div className="@container">
                <ol
                    className={cx('flex flex-col @min-[36rem]:grid @min-[36rem]:grid-cols-2 @min-[52rem]:flex @min-[52rem]:flex-row items-stretch border border-line rounded-xl bg-linear-to-br from-panel-2 to-panel overflow-hidden', className)}
                    data-stat-variant="funnel"
                    style={style}
                    {...(rest as React.HTMLAttributes<HTMLOListElement>)}
                >
                    {cells.map((cell, i) => (
                        <li key={cell.key} className={cx(
                            'sf-enter relative flex flex-col @min-[52rem]:flex-row flex-1 min-w-0 border-line-2',
                            i % 2 === 1 && '@min-[36rem]:border-l @min-[52rem]:border-l-0',
                            i >= 2 && '@min-[36rem]:border-t @min-[52rem]:border-t-0',
                        )}>
                            {i > 0 && (
                                <span aria-hidden="true" className="flex items-center justify-center text-trace @min-[36rem]:hidden @min-[52rem]:flex @min-[52rem]:w-5 @max-[36rem]:h-3 @max-[36rem]:-mt-1 @max-[36rem]:mb-0.5">
                                    <i className="fa-solid fa-chevron-right text-[10px] @max-[36rem]:rotate-90" />
                                </span>
                            )}
                            {/* Narrow, a cell is one line: the figure on the left, its label and line beside it. */}
                            <div className={cx('flex-1 min-w-0 px-5 py-3.5 @min-[36rem]:py-5 @max-[36rem]:grid @max-[36rem]:grid-cols-[minmax(3ch,auto)_1fr] @max-[36rem]:items-center @max-[36rem]:gap-x-4', i === 0 && '@min-[52rem]:pl-6')}>
                                <MonoLabel as="div" size="md" tone={cell.tone === 'accent' ? 'accent' : 'faint'} className="@max-[36rem]:col-start-2 @max-[36rem]:row-start-1">{cell.label}</MonoLabel>
                                <div className={cx('font-bold text-[28px] @min-[36rem]:text-[34px] leading-none tracking-[-0.02em] tabular-nums @min-[36rem]:mt-3 @max-[36rem]:col-start-1 @max-[36rem]:row-start-1 @max-[36rem]:row-span-2', VALUE_TONE[cell.tone ?? 'ink'])}>
                                    {cell.value}
                                </div>
                                {cell.sub != null && (
                                    <div className={cx('text-[12px] leading-snug @min-[36rem]:mt-2 @max-[36rem]:mt-1 @max-[36rem]:col-start-2 @max-[36rem]:row-start-2', SUB_TONE[cell.subTone ?? 'mute'])}>{cell.sub}</div>
                                )}
                            </div>
                        </li>
                    ))}
                </ol>
            </div>
        );
    }
    if (variant === 'grid') {
        return (
            <div
                className={cx('grid grid-cols-[repeat(auto-fit,minmax(168px,1fr))] gap-px bg-line-2 border border-line-2 rounded-xl overflow-hidden', className)}
                style={columns ? { ...style, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : style}
                data-stat-columns={columns}
                {...rest}
            >
                {cells.map((cell) => (
                    <div key={cell.key} className={cx('bg-chrome min-w-0', columns ? 'px-3 py-3.5' : 'px-[22px] py-6')}>
                        <div className={cx('font-bold leading-none tracking-[-0.02em] tabular-nums', columns ? 'text-[28px]' : 'text-[34px]', VALUE_TONE[cell.tone ?? 'ink'])}>
                            {cell.value}
                        </div>
                        {/* A fixed row of narrow tiles: the label sets smaller and tighter, so a long word still fits a phone's tile. */}
                        {columns
                            ? <MonoLabel as="div" size="xs" tone="mute" className="mt-2 tracking-[0.06em]">{cell.label}</MonoLabel>
                            : <MonoLabel as="div" size="md" tone="mute" className="mt-3">{cell.label}</MonoLabel>}
                        {cell.sub != null && (
                            <div className={cx('font-mono text-[11px] mt-[7px]', SUB_TONE[cell.subTone ?? 'mute'])}>{cell.sub}</div>
                        )}
                    </div>
                ))}
            </div>
        );
    }

    return (
        <div
            className={cx('flex flex-wrap items-stretch border border-line rounded-xl overflow-hidden bg-linear-to-br from-panel-2 to-panel', className)}
            style={style}
            {...rest}
        >
            {cells.map((cell, i) => (
                <React.Fragment key={cell.key}>
                    {/* The divider is a border on the cell, not a sibling, so a row that wraps
                        at phone width does not start with a dangling hairline. */}
                    {i > 0 && cell.operator !== undefined && (
                        <div className="flex items-center justify-center px-1 font-mono text-[20px] font-semibold text-faint" data-stat-operator={cell.operator}>
                            <span aria-hidden="true">{cell.operator}</span>
                            <span className="sr-only">{OPERATOR_SPOKEN[cell.operator]}</span>
                        </div>
                    )}
                    <div className={cx('px-[26px] py-5 flex-1 min-w-[150px]', i > 0 && cell.operator === undefined && 'border-l border-line')}>
                        <MonoLabel as="div" size="md">{cell.label}</MonoLabel>
                        <div className={cx('font-bold text-[22px] leading-none mt-3 tabular-nums', VALUE_TONE[cell.tone ?? 'ink'])}>
                            {cell.value}
                        </div>
                        {cell.sub != null && (
                            <div className={cx('font-mono text-[11px] mt-[9px]', SUB_TONE[cell.subTone ?? 'dim'])}>{cell.sub}</div>
                        )}
                    </div>
                </React.Fragment>
            ))}
            {action != null && (
                <div className="flex items-center px-[26px] bg-panel-2 border-l border-line text-accent font-semibold text-xs">
                    {action}
                </div>
            )}
        </div>
    );
}
