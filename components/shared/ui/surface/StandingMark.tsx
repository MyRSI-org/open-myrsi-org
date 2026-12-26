import React, { ReactNode } from 'react';
import { cx } from './cx';
import { LADDER_RUNGS, NOT_CHECKED_WORD, STANDING_TEXT, STANDING_WORDS, isStandingKey, standingHue, standingRungs, type StandingHue, type StandingKey } from './intelMeasure';

export type { StandingKey } from './intelMeasure';

/**
 * The threat assessment's word, with its state colour beside it.
 *
 * Six words, worst first: Hostile, Caution, Watch, Unknown, Clear, Trusted. The org holds ONE word per subject: the mark
 * takes the subject's word and nothing about who is reading, so it has no prop that could make it say a reader's own word.
 * The hue is the kit's standing map (intelMeasure STANDING_HUE), never the caller's, and it is never drawn without its
 * word: rose is risk's alone, and only Hostile wears it.
 *
 * "Not checked" is what a mark says when it was given no word it knows: the server could not compute one, the read failed,
 * or something unexpected arrived. It is never Unknown, which is a verdict ("nothing on file says otherwise"), and its dot
 * is a dashed ring, so it never reads as one of the six.
 *
 * Six words, six hues: Hostile risk, Caution the caution orange, Watch warn, Unknown dim (the quieter grey), Clear info
 * (blue), Trusted ok. Every standing's dot is solid; only "Not checked" (mute) is a ring.
 *
 * Two marks beside the word: the dot (a chip, a cell, a peek), and the ladder, three rungs the threat words climb (Watch one,
 * Caution two, Hostile three; a list row that sorts by threat). Small and medium say the word in mono capitals beside the dot,
 * in plain words beside the ladder; large and extra large say it in plain words at scale (a peek's verdict, a record's
 * header).
 *
 * The one pulse (1m): a Hostile subject on station right now breathes on its dot (on the ladder, its top rung), only when the
 * caller asks (`live`) and only at Hostile. It folds still under reduced motion (the device setting and the in-app setting alike).
 */
export type StandingMarkSize = 'sm' | 'md' | 'lg' | 'xl';

export interface StandingMarkProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children' | 'role'> {
    /** The subject's threat assessment. Null, absent or anything the mark does not know reads "Not checked". */
    standing: StandingKey | null | undefined;
    /** sm: a table cell or a chip; md: a row's lead; lg: a peek's verdict or a record's header; xl: a file's own header. */
    size?: StandingMarkSize;
    /** A Hostile subject on station right now: the dot breathes. Ignored for every other word. */
    live?: boolean;
    /** A line under the word ("Computed · score 7 of 6"). The caller's words, drawn quiet. */
    detail?: ReactNode;
    /** The mark beside the word: the dot (default) or the ladder's three rungs. */
    mark?: 'dot' | 'ladder';
    className?: string;
}

const TEXT = STANDING_TEXT;
const DOT: Record<StandingHue, string> = {
    risk: 'bg-risk', caution: 'bg-caution', warn: 'bg-warn', dim: 'bg-dim', neutral: 'bg-mute', info: 'bg-info', ok: 'bg-ok',
};

const WORD: Record<StandingMarkSize, string> = {
    sm: 'font-mono text-[11px] font-semibold uppercase tracking-[0.08em]',
    md: 'font-mono text-[11.5px] font-semibold uppercase tracking-[0.1em]',
    lg: 'text-[26px] font-bold tracking-[-0.02em]',
    xl: 'text-display tracking-[-0.03em]',
};
/** The word beside the ladder: plain words, as a list row says it. */
const LADDER_WORD: Record<StandingMarkSize, string> = {
    sm: 'text-[12.5px] font-semibold', md: 'text-[13px] font-semibold', lg: WORD.lg, xl: WORD.xl,
};
const DOT_PX: Record<StandingMarkSize, string> = { sm: 'size-[7px]', md: 'size-[7px]', lg: 'size-[10px]', xl: 'size-3' };
const GAP: Record<StandingMarkSize, string> = { sm: 'gap-1.5', md: 'gap-2', lg: 'gap-2.5', xl: 'gap-3' };
/** The ladder's rungs, shortest first, each a share of the mark's height. */
const RUNG_H = ['h-[43%]', 'h-[71%]', 'h-full'] as const;
const LADDER_BOX: Record<StandingMarkSize, string> = { sm: 'h-3 gap-[2px]', md: 'h-3.5 gap-[2px]', lg: 'h-5 gap-[3px]', xl: 'h-7 gap-1' };
const RUNG_W: Record<StandingMarkSize, string> = { sm: 'w-[3px]', md: 'w-1', lg: 'w-[5px]', xl: 'w-[7px]' };

function Ladder({ rungs, tone, size, pulse }: { rungs: number | null; tone: StandingHue; size: StandingMarkSize; pulse: boolean }) {
    return (
        <span aria-hidden="true" data-standing-ladder={rungs ?? 'hollow'} className={cx('inline-flex shrink-0 items-end', LADDER_BOX[size])}>
            {RUNG_H.map((h, i) => {
                const lit = rungs !== null && i < rungs;
                return (
                    <span
                        key={h}
                        data-rung={lit ? 'lit' : 'unlit'}
                        className={cx(
                            'block rounded-[1px]',
                            RUNG_W[size],
                            h,
                            rungs === null ? 'border border-dashed border-mute' : lit ? DOT[tone] : 'bg-line-strong',
                            pulse && lit && i === LADDER_RUNGS - 1 && 'motion-safe:animate-pulse-live',
                        )}
                    />
                );
            })}
        </span>
    );
}

export default function StandingMark({ standing, size = 'md', live = false, detail, mark: markKind = 'dot', className = '', ...rest }: StandingMarkProps) {
    const key = isStandingKey(standing) ? standing : null;
    const word = key ? STANDING_WORDS[key] : NOT_CHECKED_WORD;
    const tone = standingHue(key);
    const pulse = live && key === 'hostile';
    // One of the six: a solid dot in its own hue. Not checked: a dashed ring, so it never reads as a verdict.
    const dot: 'solid' | 'hollow' = key ? 'solid' : 'hollow';
    const ladder = markKind === 'ladder';
    const mark = (
        <span className={cx('inline-flex items-center leading-none whitespace-nowrap', GAP[size], TEXT[tone])}>
            {ladder ? (
                <Ladder rungs={standingRungs(key)} tone={tone} size={size} pulse={pulse} />
            ) : (
                <span
                    aria-hidden="true"
                    data-standing-dot={dot}
                    className={cx(
                        'shrink-0 rounded-full',
                        DOT_PX[size],
                        dot === 'solid' ? DOT[tone] : 'border-[1.5px] border-dashed border-mute bg-transparent',
                        pulse && 'motion-safe:animate-pulse-live',
                    )}
                />
            )}
            <span className={ladder ? LADDER_WORD[size] : WORD[size]}>{word}</span>
        </span>
    );
    return (
        <span
            {...rest}
            data-standing={key ?? 'not-checked'}
            data-tone={tone}
            data-live={pulse ? '' : undefined}
            className={cx(detail != null ? 'inline-flex flex-col gap-1.5' : 'inline-flex', 'min-w-0 align-middle', className)}
        >
            {mark}
            {detail != null && (
                <span className="font-mono text-[10px] uppercase leading-tight tracking-[0.1em] text-mute">{detail}</span>
            )}
        </span>
    );
}
