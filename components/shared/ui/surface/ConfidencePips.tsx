import React, { ReactNode } from 'react';
import { cx } from './cx';
import { CONFIDENCE_PIPS, confidenceFill, confidenceWord, isConfidenceStep, type ConfidenceStep } from './intelMeasure';

export type { ConfidenceStep } from './intelMeasure';

/**
 * How sure the file is, as four pips and a word.
 *
 * Four steps: Unconfirmed, Single source, Corroborated, Confirmed, filling one to four pips. "No record" (nothing on
 * file yet) fills none. A confidence the server could not read is "Not checked": no pips at all, so an empty row of pips
 * never stands in for a reading that was not taken.
 *
 * The pips are a picture of the word, so the whole mark is one image to a screen reader, named in words ("Confidence:
 * Corroborated, 3 of 4"); the pips and the visible word are hidden from it. The step is the subject's: there is no
 * prop for a reader's own.
 */
export type ConfidencePipsSize = 'sm' | 'md';

export interface ConfidencePipsProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children' | 'role'> {
    /** A step, 'none' for nothing on file, or null / anything else for not checked. */
    step: ConfidenceStep | 'none' | null | undefined;
    size?: ConfidencePipsSize;
    /** 'inline': the pips then the word on one line; 'stacked': the pips over the word (a table column, 1a). */
    layout?: 'inline' | 'stacked';
    /** False draws the pips alone (the word is said elsewhere on the row); the screen reader still hears it. */
    word?: boolean;
    /** A quiet line after the word ("4 independent reporters"). Read as its own text. */
    detail?: ReactNode;
    className?: string;
}

const PIP: Record<ConfidencePipsSize, string> = { sm: 'h-[9px] w-[3px]', md: 'h-[12px] w-[4px]' };
const WORD: Record<ConfidencePipsSize, string> = {
    sm: 'font-mono text-[9.5px] font-medium uppercase tracking-[0.1em]',
    md: 'font-mono text-[11px] font-semibold uppercase tracking-[0.1em]',
};

export default function ConfidencePips({ step, size = 'md', layout = 'inline', word = true, detail, className = '', ...rest }: ConfidencePipsProps) {
    const fill = confidenceFill(step);
    const words = confidenceWord(step);
    const said = fill === null ? `Confidence: ${words}` : `Confidence: ${words}, ${fill} of ${CONFIDENCE_PIPS}`;
    return (
        <span
            {...rest}
            data-confidence={isConfidenceStep(step) ? step : step === 'none' ? 'none' : 'not-checked'}
            className={cx(
                'inline-flex min-w-0 align-middle',
                layout === 'stacked' ? 'flex-col items-start gap-1.5' : 'items-center gap-2',
                className,
            )}
        >
            <span role="img" aria-label={said} className={cx('inline-flex items-center', layout === 'stacked' ? 'flex-col items-start gap-1.5' : 'gap-2')}>
                {fill !== null && (
                    <span aria-hidden="true" data-confidence-pips="" className="inline-flex items-center gap-[2px]">
                        {Array.from({ length: CONFIDENCE_PIPS }, (_, i) => (
                            <span key={i} data-pip={i < fill ? 'on' : 'off'} className={cx('rounded-[1px]', PIP[size], i < fill ? 'bg-ink' : 'bg-line-strong')} />
                        ))}
                    </span>
                )}
                {word && (
                    <span aria-hidden="true" className={cx(WORD[size], 'whitespace-nowrap leading-none', fill === null ? 'text-mute' : 'text-ink-2')}>{words}</span>
                )}
            </span>
            {detail != null && (
                <span className="font-mono text-[10px] uppercase leading-tight tracking-[0.1em] text-mute">{detail}</span>
            )}
        </span>
    );
}
