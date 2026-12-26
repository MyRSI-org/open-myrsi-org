import React, { ReactNode } from 'react';
import { cx } from './cx';

export type MonoLabelSize = 'xs' | 'sm' | 'md' | 'lg';
export type MonoLabelTone = 'faint' | 'mute' | 'dim' | 'accent' | 'ok' | 'warn' | 'risk' | 'alert' | 'info' | 'ink';
export type MonoLabelTag = 'span' | 'div' | 'p' | 'label' | 'dt' | 'legend' | 'figcaption' | 'h2' | 'h3' | 'h4';
/** The weights the canvases draw a mono label at: 500 is the label's own; 700 is a section eyebrow. */
export type MonoLabelWeight = 'normal' | 'medium' | 'semibold' | 'bold';
/** The three letter-spacings a mono label is drawn at: narrow 0.14em, base 0.16em, wide 0.2em. */
export type MonoLabelTracking = 'narrow' | 'base' | 'wide';

/** Each tracking's utility. The sizes' defaults are three of these (xs narrow, sm and md base, lg wide). */
const MONO_LABEL_TRACKING: Readonly<Record<MonoLabelTracking, string>> = {
    narrow: 'tracking-[0.14em]',
    base: 'tracking-[0.16em]',
    wide: 'tracking-[0.2em]',
};

interface MonoLabelProps extends React.HTMLAttributes<HTMLElement> {
    size?: MonoLabelSize;
    tone?: MonoLabelTone;
    /**
     * The font weight, as ONE utility. Defaults to `medium` (500). An eyebrow the canvas draws
     * at 700 passes `bold` — never `font-bold` through `className`: Tailwind emits the weight
     * utilities alphabetically, so a `font-bold` appended after the kit's own `font-medium`
     * LOSES the cascade and renders at 500. The label therefore emits exactly one base
     * font-weight utility, whatever it is handed (see `weightOf`).
     */
    weight?: MonoLabelWeight;
    /**
     * The letter-spacing, one of three. Omitted, the size's default; a `tracking-*` handed through `className` still
     * replaces the default (the older route), and the prop wins over it, the className's dropped, as with `weight`.
     */
    tracking?: MonoLabelTracking;
    /** Element to render. Defaults to an inline `<span>`. */
    as?: MonoLabelTag;
    className?: string;
    children?: ReactNode;
}

/** Each size's font-size utility and, separately, its DEFAULT tracking (yielded to a className tracking — see `trackingOf`). */
const SIZE: Record<MonoLabelSize, { text: string; tracking: string }> = {
    xs: { text: 'text-[9.5px]', tracking: MONO_LABEL_TRACKING.narrow },
    sm: { text: 'text-[10px]', tracking: MONO_LABEL_TRACKING.base },
    md: { text: 'text-[10.5px]', tracking: MONO_LABEL_TRACKING.base },
    lg: { text: 'text-[11px]', tracking: MONO_LABEL_TRACKING.wide },
};

const TONE: Record<MonoLabelTone, string> = {
    faint: 'text-faint',
    mute: 'text-mute',
    dim: 'text-dim',
    accent: 'text-accent',
    ok: 'text-ok',
    warn: 'text-warn',
    risk: 'text-risk',
    // The canvases' over-pickup hue (Clients 3a/3b), the same token Chip's `alert` wears.
    alert: 'text-alert',
    // A permission, not an absence — the same token Chip's `info` wears.
    info: 'text-info',
    ink: 'text-ink',
};

const WEIGHT: Record<MonoLabelWeight, string> = {
    normal: 'font-normal',
    medium: 'font-medium',
    semibold: 'font-semibold',
    bold: 'font-bold',
};

/**
 * A BASE (unprefixed) font-weight utility: the named scale or the arbitrary numeric form. A
 * variant-prefixed weight (`md:font-bold`, `hover:font-semibold`) is a conditional override the
 * caller may legitimately stack on the base one, so it is neither counted nor touched.
 */
const BASE_WEIGHT_UTILITY = /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d+\])$/;

/**
 * Splits the caller's `className` into the base font-weight utility it carries (if any) and the
 * rest. The kit test pins the invariant through the rendered class list: one base weight, always.
 */
const weightOf = (className: string): { weight: string | null; rest: string } => {
    const tokens = className.split(/\s+/).filter(Boolean);
    const weights = tokens.filter((t) => BASE_WEIGHT_UTILITY.test(t));
    return {
        // The last one, as the cascade would have read a plain class list that ordered them.
        weight: weights.length > 0 ? weights[weights.length - 1] : null,
        rest: tokens.filter((t) => !BASE_WEIGHT_UTILITY.test(t)).join(' '),
    };
};

/**
 * A BASE (unprefixed) letter-spacing utility: the named scale (`tracking-tight`, `tracking-wide`,
 * …), the arbitrary form (`tracking-[0.2em]`), the variable form (`tracking-(--x)`), each with an
 * optional negative sign. A variant-prefixed one (`md:tracking-wide`) is a conditional override
 * the caller may stack on the base, so it is neither counted nor touched — as with weights.
 */
const BASE_TRACKING_UTILITY = /^-?tracking-(?:tighter|tight|normal|wide|wider|widest|\[[^\]\s]+\]|\([^)\s]+\))$/;

/**
 * Splits the caller's `className` into the base tracking utility it carries (if any) and the rest
 * — `weightOf` for the tracking family. Tailwind emits the arbitrary `tracking-[…]` utilities in
 * a fixed sheet order (`[0.2em]` < `[0.04em]` < … < `[0.16em]`), so a caller's `tracking-[0.2em]`
 * appended after the kit's `tracking-[0.16em]` LOST the cascade and nine call sites' overrides
 * were dead: the eyebrow the canvases track at .2em rendered at .14em, the meta lines they draw
 * untracked rendered at .16em. The label now emits exactly ONE base tracking utility — the
 * className's when it carries one, else the size's.
 */
const trackingOf = (className: string): { tracking: string | null; rest: string } => {
    const tokens = className.split(/\s+/).filter(Boolean);
    const trackings = tokens.filter((t) => BASE_TRACKING_UTILITY.test(t));
    return {
        tracking: trackings.length > 0 ? trackings[trackings.length - 1] : null,
        rest: tokens.filter((t) => !BASE_TRACKING_UTILITY.test(t)).join(' '),
    };
};

/**
 * The signature label of the redesign: JetBrains Mono, uppercase, wide-tracked.
 * Section eyebrows, stat labels, table headers and chip text all derive from it.
 *
 * Weight is ONE utility, decided here. `weight` is the declared route. A legacy caller that
 * hands a base weight utility through `className` (`font-semibold`, `font-normal`, `font-bold`)
 * still gets exactly one: with no `weight` prop the kit yields its own default to the caller's
 * — so the class list never carries two base weights and the cascade never decides — and with a
 * `weight` prop the prop wins and the className's is dropped. Either way the rendered weight is
 * the one the call site asked for, not the one Tailwind's alphabetical emission order happened
 * to put last.
 *
 * Tracking is ONE utility too: the size's is the default, and a base `tracking-*` handed through
 * `className` REPLACES it rather than riding beside it — so the class list never carries two and
 * the cascade never decides. The `tracking` prop names one of the three the kit draws and wins
 * over a className's, which it drops.
 */
export default function MonoLabel({ size = 'sm', tone = 'faint', weight, tracking, as = 'span', className = '', children, ...rest }: MonoLabelProps) {
    const Tag: React.ElementType = as;
    const handed = weightOf(className);
    const weightClass = weight !== undefined ? WEIGHT[weight] : (handed.weight ?? WEIGHT.medium);
    const tracked = trackingOf(handed.rest);
    const trackingClass = tracking !== undefined ? MONO_LABEL_TRACKING[tracking] : (tracked.tracking ?? SIZE[size].tracking);
    return (
        <Tag className={cx('font-mono uppercase', weightClass, SIZE[size].text, trackingClass, TONE[tone], tracked.rest)} {...rest}>
            {children}
        </Tag>
    );
}
