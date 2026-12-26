import React, { ReactNode } from 'react';
import { cx } from './cx';

/**
 * One numbered step of a guided form; the number in an accent dot, the step's question, an optional chip beside it,
 * the controls under it and one hint line. A step marked `optional` wears an outlined dot and the word Optional; a
 * step marked `done` turns its dot into a tick (the number stays for a reader).
 *
 * A step is a `section` named by its question, so a screen reader can move from step to step.
 */
export interface NumberedStepProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
    n: number;
    title: ReactNode;
    chip?: ReactNode;
    optional?: boolean;
    done?: boolean;
    /** One line under the controls. */
    hint?: ReactNode;
    children?: ReactNode;
    className?: string;
}

export default function NumberedStep({ n, title, chip, optional = false, done = false, hint, children, className = '', ...rest }: NumberedStepProps) {
    const titleId = React.useId();
    return (
        <section aria-labelledby={titleId} data-step={n} data-done={done || undefined} className={cx('grid grid-cols-[26px_minmax(0,1fr)] gap-x-3.5', className)} {...rest}>
            <span
                aria-hidden="true"
                className={cx(
                    'mt-px inline-flex size-[26px] items-center justify-center rounded-full font-mono text-[12px] font-bold transition-[background-color,color,border-color] duration-200',
                    optional && !done ? 'border border-line-strong text-mute' : done ? 'bg-ok text-on-accent' : 'bg-accent text-on-accent',
                )}
            >
                {done ? <i className="fa-solid fa-check text-[11px]" /> : n}
            </span>
            <div className="min-w-0">
                <h3 id={titleId} className="flex flex-wrap items-center gap-2 text-[14px] font-semibold leading-[1.45] text-ink">
                    <span className="sr-only">{`Step ${n}: `}</span>
                    {title}
                    {optional && <span className="font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-dim">Optional</span>}
                    {chip}
                </h3>
                {children != null && <div className="mt-2.5">{children}</div>}
                {hint != null && <p className="mt-2 text-[12px] leading-[1.5] text-mute">{hint}</p>}
            </div>
        </section>
    );
}
