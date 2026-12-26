import React from 'react';
import { cx } from './cx';
import { contactStainOf, contactWords, daysSince } from './allianceKitMeasure';

/**
 * The CONTACT STAIN (Alliances 1b, 1q): the ageing bar from HR and Fleet, applied to silence. The last contact with a partner
 * in words ("2h ago", "38d ago", "never") beside a short bar whose hue moves from ok green to warn amber over a month and
 * whose stain fades to nothing over a quarter (QUIET_DAYS), so a quiet relationship reads quiet without a number
 * (styles/surfaces.css `.sf-contact`). `at` null is a contact the read found never happened; `unavailable` is a read that
 * failed, said in words with no bar, and so is a date no clock can place (it drew "never" beside a fresh green bar). The words
 * carry the meaning; the bar is decoration to assistive tech. `now` is the screen's clock (a render never reads the time
 * itself).
 */
export interface ContactStainProps {
    /** The last contact (a message either way); null: never. */
    at: Date | string | null;
    now: Date;
    /** The read failed: say so, draw no bar. */
    unavailable?: boolean;
    className?: string;
}

export const CONTACT_UNAVAILABLE = 'Unavailable';

/** A contact date the read handed over but no clock can place: it is "could not tell", never "never" or fresh. */
const unplaceable = (at: Date | string | null): boolean => at !== null && !Number.isFinite((at instanceof Date ? at : new Date(at)).getTime());

export default function ContactStain({ at, now, unavailable = false, className = '' }: ContactStainProps) {
    if (unavailable || unplaceable(at)) {
        return <span data-contact="unavailable" className={cx('font-mono text-[10.5px] text-dim', className)}>{CONTACT_UNAVAILABLE}</span>;
    }
    // A date ahead of the screen's clock (a skewed clock) is the freshest contact there is: "just now", never "never".
    const days = at === null ? null : daysSince(at, now) ?? 0;
    const stain = contactStainOf(days);
    const style = {
        '--sf-contact-warmth': `${(stain.warmth * 100).toFixed(1)}%`,
        '--sf-contact-strength': stain.strength > 0 ? Math.max(0.12, stain.strength).toFixed(3) : '0',
    } as React.CSSProperties;
    return (
        <span data-contact={stain.tone} className={cx('inline-flex items-center justify-end gap-2.5', className)}>
            <span className={cx('font-mono text-[10.5px] leading-none tabular-nums', stain.tone === 'fresh' || stain.tone === 'ageing' ? 'text-ink-2' : 'text-dim')}>{contactWords(at, now)}</span>
            <span aria-hidden="true" data-contact-bar="" className="sf-contact" style={style} />
        </span>
    );
}
