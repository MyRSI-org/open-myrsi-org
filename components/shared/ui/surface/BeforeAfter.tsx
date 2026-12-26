import React from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import Money from './Money';
import { formatAuec, formatSignedAuec } from '../../../../lib/money';

/**
 * One figure now and once something is done; the label, the figure before, an arrow, the figure after in the hue
 * of its direction. A figure that does not move reads "stays", so a reader never hunts for a difference that is
 * not there. Read aloud once: "Balance, 9,240,000 to 10,742,000 aUEC".
 *
 * Both figures are numbers the caller read; one it could not read is the caller's to say, never a zero here.
 */
export type BeforeAfterProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> & { label: string; className?: string } & (
    | { before: number; after: number; figures?: undefined }
    /**
     * A figure that is not money (a threat word, a confidence), drawn by the caller. `moved` says whether it changes (it
     * reads "stays" when it does not); `spoken` is the one sentence a screen reader hears.
     */
    | { before?: undefined; after?: undefined; figures: { before: React.ReactNode; after: React.ReactNode; moved: boolean; spoken: string } }
);

// A figure below zero keeps its minus (a balance short of zero must never read as money held); one above zero is plain.
const below = (n: number): 'signed' | 'none' => (n < 0 ? 'signed' : 'none');
const said = (n: number): string => (n < 0 ? formatSignedAuec(n) : formatAuec(n)) ?? '';

export default function BeforeAfter(props: BeforeAfterProps) {
    if (props.figures) return <BeforeAfterFigures {...props} figures={props.figures} />;
    return <BeforeAfterMoney {...props} before={props.before} after={props.after} />;
}

function BeforeAfterFigures({ label, figures, className = '', before: _b, after: _a, ...rest }: Extract<BeforeAfterProps, { figures: object }>) {
    return (
        <div className={cx('flex flex-wrap items-center justify-between gap-x-3 gap-y-1', className)} data-before-after="" {...rest}>
            <span className="sr-only">{figures.spoken}</span>
            <MonoLabel size="xs" tone="mute" className="tracking-[0.12em]" aria-hidden="true">{label}</MonoLabel>
            <span aria-hidden="true" className="flex items-center gap-2">
                {figures.moved ? (
                    <>
                        {/* The figure going away, a step back (the fade: .7 on dark; none on light, where a status word in it
                            falls under 4.5:1 at .7). */}
                        <span className="opacity-(--sf-fade)" data-before="">{figures.before}</span>
                        <i className="fa-solid fa-arrow-right text-[9px] text-faint" />
                        <span className="sf-enter" data-after="">{figures.after}</span>
                    </>
                ) : (
                    <>
                        {figures.before}
                        <MonoLabel size="xs" tone="faint">stays</MonoLabel>
                    </>
                )}
            </span>
        </div>
    );
}

function BeforeAfterMoney({ label, before, after, className = '', figures: _f, ...rest }: Extract<BeforeAfterProps, { before: number }>) {
    const moved = after !== before;
    const tone = !moved ? 'ink' : after > before ? 'ok' : 'risk';
    const spoken = moved
        ? `${label}, ${said(before)} to ${said(after)} aUEC`
        : `${label} stays ${said(before)} aUEC`;
    return (
        <div className={cx('flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1', className)} data-before-after="" {...rest}>
            <span className="sr-only">{spoken}</span>
            <MonoLabel size="xs" tone="mute" className="tracking-[0.12em]" aria-hidden="true">{label}</MonoLabel>
            <span aria-hidden="true" className="flex items-baseline gap-2">
                {moved ? (
                    <>
                        <Money amount={before} size="row" sign={below(before)} tone="mute" />
                        <i className="fa-solid fa-arrow-right text-[9px] text-faint" />
                        <Money amount={after} size="row" sign={below(after)} tone={tone} className="sf-enter" data-after="" />
                    </>
                ) : (
                    <>
                        <Money amount={before} size="row" sign={below(before)} tone="ink" />
                        <MonoLabel size="xs" tone="faint">stays</MonoLabel>
                    </>
                )}
            </span>
        </div>
    );
}
