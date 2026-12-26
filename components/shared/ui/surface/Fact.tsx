import React, { ReactNode } from 'react';
import MonoLabel from './MonoLabel';
import { cx } from './cx';

/**
 * The kit's fact: ONE figure and its mono label, with no card of its own unless it asks for a tile's frame. A figure
 * that a card is built round is `FigureCard`; named counts in a row are `Tally`. What a caller picks.
 *
 *   layout   `stack` (the label over the figure, a record's facts), `stat` (the figure over its label, a record's
 *            numbers), `row` (the label at the left, the figure at the right, a key and its value). figure the
 *            figure (or the children). size the figure's: `sm` 13px (words, or a small number), `md` 19px bold (a
 *            number in a strip), `lg` 26px bold (a page's figure). mono the figure in mono, tabular (a count, a
 *            time, an id); words leave it off. On by default for `stat`. tone the figure's hue; `quiet`, or `ok` /
 *            `warn`, which the label wears too. term inside a `<dl>`; the label is the `dt` and the figure the
 *            `dd`.
 */
export type FactLayout = 'stack' | 'stat' | 'row';
export type FactSize = 'sm' | 'md' | 'lg';
export type FactTone = 'ink' | 'ok' | 'warn' | 'risk' | 'alert' | 'info' | 'accent' | 'mute';
export type FactFrame = 'quiet' | 'ok' | 'warn';

export interface FactProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
    label: ReactNode;
    /** The figure, as `figure` or as the children. */
    figure?: ReactNode;
    children?: ReactNode;
    layout?: FactLayout;
    size?: FactSize;
    mono?: boolean;
    tone?: FactTone;
    sub?: ReactNode;
    frame?: FactFrame;
    term?: boolean;
    className?: string;
}

const SIZE: Record<FactSize, string> = {
    sm: 'text-[13px] leading-[1.4]',
    md: 'text-[19px] font-bold leading-none',
    lg: 'text-[26px] font-bold leading-none tracking-[-0.02em]',
};
const TONE: Record<FactTone, string> = {
    ink: 'text-ink', ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', alert: 'text-alert', info: 'text-info', accent: 'text-accent', mute: 'text-mute',
};
const FRAME: Record<FactFrame, string> = { quiet: 'border-line bg-ground', ok: 'border-ok/30 bg-ok/5', warn: 'border-warn/35 bg-warn/5' };
const LABEL_TONE: Record<FactFrame, 'faint' | 'ok' | 'warn'> = { quiet: 'faint', ok: 'ok', warn: 'warn' };

export default function Fact({
    label, figure: given, children, layout = 'stack', size = 'sm', mono, tone = 'ink', sub, frame, term = false, className = '', ...rest
}: FactProps) {
    const inMono = mono ?? layout === 'stat';
    const labelNode = (
        <MonoLabel as={term ? 'dt' : 'div'} size="xs" tone={frame ? LABEL_TONE[frame] : 'faint'} className={layout === 'row' ? 'min-w-0' : undefined}>
            {label}
        </MonoLabel>
    );
    const Value: React.ElementType = term ? 'dd' : 'div';
    const figure = (
        <Value className={cx('min-w-0 break-words', SIZE[size], TONE[tone], inMono && 'font-mono tabular-nums', layout === 'row' && 'truncate text-right')} data-fact-figure="">
            {given ?? children}
        </Value>
    );
    const subNode = sub != null ? <div className="mt-1.5 font-mono text-[11px] leading-[1.4] text-dim">{sub}</div> : null;
    const frameClass = frame ? cx('rounded-[11px] border px-3.5 py-3', FRAME[frame]) : '';
    if (layout === 'row') {
        return (
            <div className={cx('flex min-w-0 items-baseline justify-between gap-3', frameClass, className)} data-fact="row" {...rest}>
                {labelNode}
                {figure}
            </div>
        );
    }
    return (
        <div className={cx('flex min-w-0 flex-col', layout === 'stat' ? 'gap-1.5' : size === 'sm' ? 'gap-1' : 'gap-2', frameClass, className)} data-fact={layout} {...rest}>
            {layout === 'stat' ? <>{figure}{labelNode}</> : <>{labelNode}{figure}</>}
            {subNode}
        </div>
    );
}
