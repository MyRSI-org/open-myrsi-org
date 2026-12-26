import React, { ReactNode } from 'react';
import MonoLabel from './MonoLabel';
import { cx } from './cx';

/**
 * The kit's section head: ONE mono head for a section, a band or a block, in the org's accent, at one size, weight and
 * tracking wherever it is drawn. What a caller picks is the outline and the slots, never the type.
 *
 *   as       the heading level (`h2` by default, `h3` or `h4` inside a section, `div` for an eyebrow that heads nothing).
 *   rule     a hairline from the head to the right-hand slot ("COMMITTED ———————— 4 things").
 *   count    a whole count after the title ("CERTIFICATES · 4").
 *   icon     a glyph before the head, in the accent.
 *   chip     a state chip beside the head.
 *   right    the head's own words or action at the right.
 *   heading  a sans title under the head (the canvases' eyebrow over a title): the mono head is then the eyebrow, a plain
 *            line, and the sans title is the heading at `as` (and carries the `id`); `lede` is one line under it.
 *   size     `xs` (a section in a page) or `sm` (a card's own bar).
 */
export type SectionHeadLevel = 'h2' | 'h3' | 'h4' | 'div';
export type SectionHeadSize = 'xs' | 'sm';

export interface SectionHeadProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
    title: ReactNode;
    as?: SectionHeadLevel;
    id?: string;
    size?: SectionHeadSize;
    rule?: boolean;
    count?: number;
    icon?: string;
    chip?: ReactNode;
    right?: ReactNode;
    heading?: ReactNode;
    lede?: ReactNode;
    className?: string;
}

/** A slot holds something: `cond && <X/>` hands it `false`, which draws nothing and leaves no empty box. */
const shown = (node: ReactNode): boolean => node != null && node !== false && node !== '';

export default function SectionHead({
    title, as = 'h2', id, size = 'xs', rule = false, count, icon, chip, right, heading, lede, className = '', ...rest
}: SectionHeadProps) {
    const words = count !== undefined ? <>{title} · {count.toLocaleString('en-GB')}</> : title;
    const glyph = icon ? <i className={cx('fa-solid shrink-0 text-[11px] text-accent', icon)} aria-hidden="true" /> : null;
    if (heading != null) {
        const Tag: React.ElementType = as;
        return (
            <div className={className} data-section-head="" {...rest}>
                <div className="flex items-center gap-2.5">
                    {glyph}
                    <MonoLabel as="div" size={size} tone="accent" weight="semibold" tracking="base" className="min-w-0">{words}</MonoLabel>
                </div>
                <Tag id={id} className="mt-2 font-sans text-[15px] font-semibold leading-[1.2] tracking-tight text-ink text-pretty">{heading}</Tag>
                {lede != null && <p className="mt-1.5 text-xs leading-[1.5] text-mute text-pretty">{lede}</p>}
            </div>
        );
    }
    return (
        <div className={cx('flex items-center', rule ? 'gap-3' : 'flex-wrap gap-x-3 gap-y-1.5', className)} data-section-head="" {...rest}>
            {glyph}
            <MonoLabel as={as} id={id} size={size} tone="accent" weight="semibold" tracking="base" className={rule ? 'shrink-0' : 'min-w-0'}>{words}</MonoLabel>
            {chip}
            {rule && <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-line-2" data-section-rule="" />}
            {shown(right) && <div className={cx('flex shrink-0 items-center gap-2', !rule && 'ml-auto')}>{right}</div>}
        </div>
    );
}
