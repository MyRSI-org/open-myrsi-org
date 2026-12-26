import React from 'react';
import { cx } from './cx';
import type { AllianceReading, AllianceStanding } from '../../../../lib/alliances';
import { HUE_DOT, HUE_TEXT, READING_WORD, STANDING_WORD, isReading, isStanding, standingAgeWords } from './allianceKitMeasure';

/**
 * The STANDING WORD (Alliances 1b, 1c): one word of the two scales that never met, each in its fixed status hue (never the accent, never a
 * module colour). The agreed STANDING is bilateral (both orgs see it): Allied, Neutral or Rival in mono caps, with how long it has held when
 * `since` and the screen's `now` are given ("Allied · 14 mo"). OUR READING is unilateral and private (the partner never sees it): a dot and one
 * of four words that say what to do (`reading`; `says` draws the sentence under it, 1c). A reading not set says so; a value neither scale holds
 * says Not known, never a guess.
 */
export type StandingWordProps =
    | { standing: AllianceStanding | null; since?: Date | string | null; now?: Date; reading?: never; says?: never; className?: string }
    | { reading: AllianceReading | null; says?: boolean; standing?: never; since?: never; now?: never; className?: string };

export const READING_NOT_SET = 'Not set';
export const NOT_KNOWN = 'Not known';

export default function StandingWord(props: StandingWordProps) {
    if ('reading' in props && props.reading !== undefined) {
        const { reading, says = false, className = '' } = props;
        if (!isReading(reading)) {
            return (
                <span data-alliance-reading="none" className={cx('inline-flex items-center gap-[7px] text-note font-medium text-faint', className)}>
                    <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full border border-line-strong" />
                    {reading === null ? READING_NOT_SET : NOT_KNOWN}
                </span>
            );
        }
        const w = READING_WORD[reading];
        return (
            <span data-alliance-reading={reading} data-hue={w.hue} className={cx('inline-flex min-w-0 items-start gap-[7px]', className)}>
                <span aria-hidden="true" className={cx('mt-[4px] size-1.5 shrink-0 rounded-full', HUE_DOT[w.hue])} />
                <span className="min-w-0">
                    <span className="block text-note font-medium leading-[1.2] text-ink-2">{w.word}</span>
                    {says && <span className="mt-[2px] block text-note leading-[1.4] text-dim">{w.says}</span>}
                </span>
                <span className="sr-only">, our reading</span>
            </span>
        );
    }
    const { standing, since, now, className = '' } = props as { standing: AllianceStanding | null; since?: Date | string | null; now?: Date; className?: string };
    if (!isStanding(standing)) {
        return <span data-alliance-standing="none" className={cx('font-mono text-[9.5px] font-bold uppercase tracking-[0.08em] text-faint', className)}>{NOT_KNOWN}</span>;
    }
    const w = STANDING_WORD[standing];
    // The age needs the screen's clock beside the date: a render never reads the time itself.
    const age = since !== undefined && now !== undefined ? standingAgeWords(since, now) : null;
    return (
        <span data-alliance-standing={standing} data-hue={w.hue} className={cx('inline-flex items-center whitespace-nowrap font-mono text-[9.5px] font-bold uppercase leading-none tracking-[0.08em]', HUE_TEXT[w.hue], className)}>
            <span aria-hidden={age ? 'true' : undefined}>{age ? `${w.word} · ${age.short}` : w.word}</span>
            {age && <span className="sr-only">{`${w.word} ${age.full}`}</span>}
        </span>
    );
}
