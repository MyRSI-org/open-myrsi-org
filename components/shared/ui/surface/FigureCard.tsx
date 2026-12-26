import React, { ReactNode } from 'react';
import { cx } from './cx';

/**
 * ONE figure card, a label, one figure and a line under it, in a card toned by what the figure means. It draws the
 * member's money panel (THE ORG OWES ME · I'VE PAID IN · WAITING ON AN OFFICER, the figure a kit `Money`) and a whole
 * split into its states (Fleet's four conditions, one card each, the figure an exact `count`). Named counts side by
 * side with no card around them are the kit `Tally`, not this.
 *
 *   tone      the frame, its wash and the label's hue: `neutral` (nothing to look at), `ok`, `warn`, `risk`, `info`,
 *             `accent`. Colour is the frame's; the label and the line carry the words. dot a state's square before
 *             the label, for a whole split into states (the word names the state, the dot repeats it in its hue even
 *             while the card is quiet). figure the caller's node (a kit `Money`); a figure that could not be read is
 *             the caller's to say in words. count or a whole count the card draws itself, in the tone's hue, settling
 *             in once when it changes (`.sf-enter`, folded under reduced motion). `null` is a count that could not be
 *             read: the words "Not counted" in the figure's place, never a 0 for "we could not tell" and never an
 *             empty card. focal the page's focal figure. With a `figure`, a roomier card (the money panel's lead).
 *             With a `count`, a larger count and, while it is lit (a tone other than neutral), a rule of its tone
 *             flush along the top; the card pads like its row, so the labels in a split stay level. onSelect makes
 *             the card a button (`aria-pressed` from `pressed`) that narrows what is under it.
 */
export type FigureTone = 'neutral' | 'ok' | 'warn' | 'risk' | 'info' | 'accent';
export type FigureDot = Exclude<FigureTone, 'neutral'> | 'mute';

export interface FigureCardProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children' | 'onSelect'> {
    label: ReactNode;
    figure?: ReactNode;
    /** A whole count the card draws (in place of `figure`); null when it could not be read. */
    count?: number | null;
    /** One line under the figure ("1 payout · since 11 Sep"). */
    sub?: ReactNode;
    tone?: FigureTone;
    dot?: FigureDot;
    focal?: boolean;
    /** A control on the card's corner (a link, a small button). Not with `onSelect`. */
    action?: ReactNode;
    /** Makes the card a button that narrows the list under it. */
    onSelect?: () => void;
    pressed?: boolean;
    className?: string;
}

// A tone is the border, the label, the figure and the rule, on the flat panel: no wash (no canvas draws a figure card's gradient).
const FRAME: Record<FigureTone, string> = {
    neutral: 'border-line bg-panel-2',
    ok: 'border-ok/35 bg-panel-2',
    warn: 'border-warn/35 bg-panel-2',
    risk: 'border-risk/35 bg-panel-2',
    info: 'border-info/35 bg-panel-2',
    accent: 'border-accent-line bg-panel-2',
};
// A figure's label wears its figure's tone (neutral: nothing to look at): a stat label, so the card-header rule leaves it.
const LABEL: Record<FigureTone, string> = { neutral: 'text-faint', ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', info: 'text-info', accent: 'text-accent' };
const COUNT: Record<FigureTone, string> = { neutral: 'text-ink-2', ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', info: 'text-info', accent: 'text-accent' };
const RULE: Record<FigureTone, string> = { neutral: '', ok: 'before:bg-ok', warn: 'before:bg-warn', risk: 'before:bg-risk', info: 'before:bg-info', accent: 'before:bg-accent' };
const DOT: Record<FigureDot, string> = { ok: 'bg-ok', warn: 'bg-warn', risk: 'bg-risk', info: 'bg-info', accent: 'bg-accent', mute: 'bg-line-strong' };
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

export default function FigureCard({
    label, figure, count, sub, tone = 'neutral', dot, focal = false, action, onSelect, pressed = false, className = '', ...rest
}: FigureCardProps) {
    const selectable = typeof onSelect === 'function';
    const labelBody = (
        <>
            {dot && <span aria-hidden="true" className={cx('mr-2 inline-block size-2.5 shrink-0 rounded-[3px] align-[-1px]', DOT[dot])} />}
            {label}
        </>
    );
    const labelClass = cx('min-w-0 flex-1 font-mono text-[10.5px] font-semibold uppercase tracking-[0.14em] leading-[1.4]', LABEL[tone]);
    const shown = count !== undefined
        ? count !== null ? (
            <span key={count} className={cx('sf-enter block font-bold leading-none tracking-[-0.02em] tabular-nums', focal ? 'text-[44px]' : 'text-[34px]', COUNT[tone])} data-figure-count="">
                {count.toLocaleString('en-GB')}
            </span>
        ) : (
            <span className="block text-[13.5px] font-semibold leading-[34px] text-faint" data-figure-uncounted="">Not counted</span>
        )
        : figure;
    const body = (
        <>
            <div className="flex items-start gap-3">
                {selectable ? <span className={labelClass}>{labelBody}</span> : <h3 className={labelClass}>{labelBody}</h3>}
                {action != null && !selectable && <div className="-my-1 shrink-0">{action}</div>}
            </div>
            {shown != null && shown !== false && <div className={cx('min-w-0', focal ? 'mt-3' : 'mt-2.5')}>{shown}</div>}
            {sub != null && <p className="mt-2 font-mono text-[10.5px] uppercase tracking-[0.14em] leading-[1.5] text-mute">{sub}</p>}
        </>
    );
    const counted = count !== undefined;
    const frame = cx(
        'sf-enter relative min-w-0 rounded-card border transition-[border-color,background-color,box-shadow,transform] duration-150 hover:border-line-strong',
        focal && !counted ? 'px-5 py-5 sm:px-6' : 'px-4 py-4',
        FRAME[tone],
        focal && counted && tone !== 'neutral' && cx('overflow-hidden before:absolute before:inset-x-0 before:top-0 before:h-[3px]', RULE[tone]),
        className,
    );
    const data = { 'data-figure-card': tone, 'data-focal': focal || undefined };
    if (selectable) {
        const name = typeof label === 'string' && count !== undefined ? `${label} ${count === null ? 'not counted' : count}` : undefined;
        return (
            <button
                type="button"
                aria-pressed={pressed}
                aria-label={name}
                onClick={onSelect}
                className={cx(frame, 'flex w-full flex-col items-stretch justify-start text-left active:scale-[0.99]', pressed && 'shadow-[inset_0_-2px_0_var(--color-accent)]', FOCUS)}
                {...data}
                {...(rest as React.ButtonHTMLAttributes<HTMLButtonElement>)}
            >
                {body}
            </button>
        );
    }
    return <section className={frame} {...data} {...rest}>{body}</section>;
}
