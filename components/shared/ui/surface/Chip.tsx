import React, { ReactNode } from 'react';
import { cx } from './cx';

/** Off-palette hues (violet, purple, indigo, orange, cyan) are retired. */
export type ChipTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'risk' | 'alert' | 'info' | 'solid';
/** An org's screen never wears it. Kept out of ChipTone so the maps keyed on it stay whole. */
export type ChipToneWithPlatform = ChipTone | 'platform';
export type ChipSize = 'sm' | 'md';

interface ChipProps extends React.HTMLAttributes<HTMLSpanElement> {
    tone?: ChipToneWithPlatform;
    size?: ChipSize;
    /**
     * The "● ACTIVE" shape: a dot in the tone hue before the label, no border and no
     * background. Used for lifecycle states in tables and record headers.
     */
    dot?: boolean;
    /**
     * With `dot`: the dot and the label INSIDE the bordered, tinted pill — the canvas's live
     * signal chip (Public Surfaces 17a's answering chip: border + tint + the dot). The dot is a
     * real 5px disc in the tone hue, the first child, so the same
     * `[&>span:first-child]:animate-pulse-live` that pulses the borderless shape pulses this one.
     * Without `dot` it is the default pill already, so `boxed` alone changes nothing.
     */
    boxed?: boolean;
    className?: string;
    children?: ReactNode;
}

const SIZE: Record<ChipSize, string> = {
    sm: 'text-[9.5px] px-[6px] py-[4px]',
    md: 'text-[10.5px] px-[7px] py-[5px]',
};

const DOT_SIZE: Record<ChipSize, string> = {
    sm: 'text-[9.5px]',
    md: 'text-[10.5px]',
};

// The boxed-dot pill is roomier than the tag pill: the canvas draws it at 7px 9px around the
// 9.5px label with a 7px gap to the disc; md is one step up.
const BOXED_DOT_SIZE: Record<ChipSize, string> = {
    sm: 'text-[9.5px] px-[9px] py-[7px]',
    md: 'text-[10.5px] px-[10px] py-[8px]',
};

/** Boxed chip: text + fill + border per tone. */
const BOX: Record<ChipToneWithPlatform, string> = {
    neutral: 'text-mute bg-well border-transparent',
    accent: 'text-accent bg-accent-soft border-accent-line',
    ok: 'text-ok bg-ok/10 border-ok/30',
    warn: 'text-warn bg-warn/10 border-warn/30',
    risk: 'text-risk bg-risk/10 border-risk/30',
    alert: 'text-alert bg-alert/10 border-alert/30',
    info: 'text-info bg-info/10 border-info/30',
    // The platform token carries its alpha in -soft and -line (styles/surfaces.css), so they are never /NN'd. Its word is
    // the dark violet on dark and the deeper violet on light (2.1 to 2.5:1 there on its wash; the deep one 5.4 to 6.5:1).
    platform: 'text-platform ground-light:text-platform-deep bg-platform-soft border-platform-line',
    solid: 'text-on-accent bg-accent border-transparent',
};

/** Dot chip: the dot and label share the tone hue; nothing else is painted. */
const DOT: Record<ChipToneWithPlatform, string> = {
    neutral: 'text-mute',
    accent: 'text-accent',
    ok: 'text-ok',
    warn: 'text-warn',
    risk: 'text-risk',
    alert: 'text-alert',
    info: 'text-info',
    platform: 'text-platform ground-light:text-platform-deep',
    solid: 'text-accent',
};

/**
 * Inline status / tier chip. Mono, uppercase, tracked; a bordered pill by default, the
 * borderless "● LABEL" shape with `dot`, or the dot INSIDE the pill with `dot` + `boxed`.
 */
export default function Chip({ tone = 'neutral', size = 'md', dot = false, boxed = false, className = '', children, ...rest }: ChipProps) {
    if (dot && boxed) {
        return (
            <span
                className={cx('inline-flex items-center gap-[7px] font-mono font-medium uppercase tracking-[0.12em] leading-none whitespace-nowrap rounded-[5px] border', BOXED_DOT_SIZE[size], BOX[tone], className)}
                {...rest}
            >
                {/* A disc in the tone hue (currentColor), not the ● glyph: 5px round as drawn, independent of the font's metrics. */}
                <span aria-hidden="true" className="size-[5px] shrink-0 rounded-full bg-current" />
                <span>{children}</span>
            </span>
        );
    }
    if (dot) {
        return (
            <span
                className={cx('inline-flex items-center gap-[6px] font-mono font-medium uppercase tracking-[0.1em] leading-none whitespace-nowrap', DOT_SIZE[size], DOT[tone], className)}
                {...rest}
            >
                <span aria-hidden="true">●</span>
                <span>{children}</span>
            </span>
        );
    }
    return (
        <span
            className={cx('inline-flex items-center font-mono font-medium uppercase tracking-[0.12em] leading-none whitespace-nowrap rounded-[5px] border', SIZE[size], BOX[tone], className)}
            {...rest}
        >
            {children}
        </span>
    );
}
