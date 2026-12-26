import React from 'react';
import { cx } from './cx';
import { BACKED_BADGE, type BackedBadgeKind, type BackedTone } from './marketplaceMeasure';

/**
 * The BACKED BADGE (Marketplace 1o, "Backed, or not: one badge, everywhere"). What stands behind a listing, a stage or a
 * leg of a trade: a record nobody can argue with, or what a person typed. One badge on the row, the listing, the contract
 * and the notice, so the two never read alike.
 *   - a record: Stock (org stock), Armoury (an armoury line), Tracked (a stage the app moves): the ok green;
 *   - a build (a blueprint the org crafts): the accent, the hammer;
 *   - somebody's word: Service, His word (goods on the seller's word, linked to no record), On trust (handed over in game,
 *     nothing in the app moves): plain grey, no glyph.
 * Never a padlock: this is about what the number means, not about security. `boxed` draws the outlined chip (a listing, a
 * stage); without it the glyph and the word sit bare in a row's Backed by cell (1b). The words are said whole to a screen
 * reader (`said`); the drawn word is decoration for sighted readers. The kinds and their words are marketplaceMeasure.ts.
 */
const TONE: Readonly<Record<BackedTone, { text: string; box: string }>> = Object.freeze({
    record: { text: 'text-ok', box: 'border-ok/30' },
    build: { text: 'text-accent', box: 'border-accent/30' },
    word: { text: 'text-dim', box: 'border-line-strong' },
});

export interface BackedBadgeProps {
    kind: BackedBadgeKind;
    /** The outlined chip (a listing, a stage, 1o); without it the bare glyph and word of a row's Backed by cell (1b). */
    boxed?: boolean;
    className?: string;
}

export default function BackedBadge({ kind, boxed = false, className = '' }: BackedBadgeProps) {
    const spec = BACKED_BADGE[kind];
    const tone = TONE[spec.tone];
    return (
        <span
            data-backed={kind}
            data-backed-tone={spec.tone}
            className={cx(
                'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-[10px] font-bold uppercase leading-none tracking-[0.06em]',
                tone.text,
                boxed && cx('rounded-[4px] border px-[7px] py-[5px]', tone.box),
                className,
            )}
        >
            {spec.icon && <i aria-hidden="true" className={cx('fa-solid', spec.icon, 'text-[9px]')} />}
            <span aria-hidden="true">{spec.word}</span>
            <span className="sr-only">{spec.said}</span>
        </span>
    );
}
