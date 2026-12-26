import React, { ReactNode } from 'react';
import Panel from '../../../shared/ui/surface/Panel';
import MonoLabel, { type MonoLabelTone } from '../../../shared/ui/surface/MonoLabel';
import { cx } from '../../../shared/ui/surface/cx';

/**
 * The debrief's card: the kit Panel with the eyebrow INSIDE the body, as drawn — an icon, a mono
 * label, and a quiet right-hand note — rather than the kit's divided header band. Kinds are told
 * apart by the icon and the words; the eyebrow is dim except the lead card's accent.
 */
export function DebriefPanel({
    icon,
    title,
    aside,
    // Every card's header is the org's accent: a grey one only with a reason written here.
    tone = 'accent',
    as = 'section',
    dense = false,
    className,
    children,
    ...rest
}: {
    icon?: string;
    title: ReactNode;
    aside?: ReactNode;
    tone?: MonoLabelTone;
    as?: 'section' | 'div';
    /** A card in the rail: the drawing's tighter body, 16 × 17, and 13 under the eyebrow. */
    dense?: boolean;
    className?: string;
    children?: ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, 'title'>) {
    return (
        <Panel as={as} padding="none" className={className} {...rest}>
            <div className={dense ? 'px-[17px] py-4' : 'px-[21px] py-[19px]'}>
                <div className="flex items-center gap-[9px] min-w-0">
                    {icon && <i className={cx('fa-solid text-[12px] flex-none', icon, tone === 'accent' ? 'text-accent' : 'text-dim')} aria-hidden="true" />}
                    {/* Wraps on a phone rather than cutting the drawn eyebrow mid-word. */}
                    <MonoLabel as="h2" size="xs" weight="bold" tone={tone} className="tracking-[0.16em] min-w-0 leading-[1.45] break-words">{title}</MonoLabel>
                    <div className="flex-1" />
                    {aside != null && <div className="flex-none flex items-center gap-2">{aside}</div>}
                </div>
                <div className={dense ? 'mt-[13px]' : 'mt-[14px]'}>{children}</div>
            </div>
        </Panel>
    );
}

/**
 * A suggestion the commander may pick. Picked, it takes the accent fill and a check that scales in
 * (motion-safe; the words and `aria-pressed` carry the state). Without `onToggle` it is a plain
 * tag: a member reads what was picked and offers nothing.
 */
export function PickChip({ text, picked, onToggle, busy = false }: { text: string; picked: boolean; onToggle?: () => void; busy?: boolean }) {
    const body = (
        <>
            {picked && <i className="fa-solid fa-check text-[10px] motion-safe:transition-transform motion-safe:duration-150 starting:scale-50" aria-hidden="true" />}
            <span className="min-w-0 break-words text-left">{text}</span>
        </>
    );
    const skin = picked
        ? 'border-accent bg-accent text-on-accent'
        : 'border-line-strong bg-transparent text-ink-2';
    const shape = 'inline-flex items-center gap-2 max-w-full rounded-lg border px-3 py-[10px] text-[11.5px] leading-[1.3] font-medium';
    if (!onToggle) return <span className={cx(shape, skin)} data-picked={picked ? '' : undefined}>{body}</span>;
    return (
        <button
            type="button"
            aria-pressed={picked}
            onClick={onToggle}
            disabled={busy}
            className={cx(
                shape,
                skin,
                'max-sm:min-h-11 motion-safe:transition-[background-color,border-color,color] duration-150',
                !picked && 'hover:border-accent-line hover:text-ink',
                'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                busy && 'opacity-60 pointer-events-none',
            )}
        >
            {body}
        </button>
    );
}

/** A quiet line in place of a figure or a list the app could not read or does not have. */
export function QuietLine({ children, icon, className }: { children: ReactNode; icon?: string; className?: string }) {
    return (
        <p className={cx('flex items-start gap-2 text-[12px] leading-[1.55] text-mute', className)}>
            {icon && <i className={cx('fa-solid mt-[3px] text-[11px] text-dim', icon)} aria-hidden="true" />}
            <span className="min-w-0">{children}</span>
        </p>
    );
}
