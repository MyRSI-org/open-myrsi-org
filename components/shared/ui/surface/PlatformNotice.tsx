import React, { useId } from 'react';
import { cx } from './cx';
import VoiceMark from './VoiceMark';
import type { PlatformNotice as PlatformNoticeData } from '../../../../types';
import type { FormatPrefs } from '../../../../lib/time';
import { KIND_SPEC, noticeMetaWords, type NoticeTape, type NoticeTone } from '../../../../lib/platformNotices';
import { headsUpWords } from '../../../../lib/maintenanceWindow';

export type PlatformNoticeVariant = 'card' | 'strip';

export interface PlatformNoticeProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title' | 'role'> {
    notice: PlatformNoticeData;
    /** The clock the kicker is read against ("LIVE SINCE 19:40" names the day when it is not today). */
    now: number;
    /** The reader's timezone and date format: every time on the band is in their own zone, on the 24-hour clock. */
    prefs?: FormatPrefs;
    /**
     * The release band's way into the reader's own briefing (a link only to what changed for THEM). Without it the
     * release band draws no link: the build shipped, and that is all it says.
     */
    briefing?: { onOpen(): void } | null;
    /**
     * On an incident and a degraded part, the way to What's working. Pass it only to a viewer who may open that page (never a
     * Client): without it the band draws no link (hide, never grey).
     */
    statusPage?: { onOpen(): void } | null;
    /**
     * Where a policy's full terms open. The legal pages live on the apex only, so on a tenant host pass the apex URL; the
     * notice's own path (/terms, /privacy, /disclaimers) is used when this is absent.
     */
    termsHref?: string;
    /** Dismiss: drawn only on a kind members may dismiss, and only when given (hide, never disable). */
    onDismiss?: () => void;
    /** Acknowledge: drawn only on a policy, and only when given. */
    onAcknowledge?: () => void;
    /** `card` (rounded; the kit, the operator's preview) or `strip` (square and full width; the tenant's top slot). */
    variant?: PlatformNoticeVariant;
    className?: string;
}

/**
 * The band's hue per tone. Status hues for what breaks and what is fixed, the platform's literal violet for a release
 * and a policy: NEVER the org's accent or brand. An incident and a resolution are washed in their hue; the rest sit on
 * the panel with the hue on their left edge, glyph and kind word. On the light ground the violet's word and marks take
 * the deeper literal through `ground-light:` (the dark violets are 1.6 to 2.7:1 on a light panel); the status hues flip
 * with the surface's own tokens.
 */
const TONE: Record<NoticeTone, { box: string; edge: string; hue: string; dot: string }> = {
    risk: { box: 'border-risk/35 bg-risk/6', edge: 'border-l-risk', hue: 'text-risk', dot: 'bg-risk' },
    warn: { box: 'border-line bg-panel', edge: 'border-l-warn', hue: 'text-warn', dot: 'bg-warn' },
    info: { box: 'border-line bg-panel', edge: 'border-l-info', hue: 'text-info', dot: 'bg-info' },
    ok: { box: 'border-ok/30 bg-ok/5', edge: 'border-l-ok', hue: 'text-ok', dot: 'bg-ok' },
    platform: {
        box: 'border-line bg-panel',
        edge: 'border-l-platform ground-light:border-l-platform-deep',
        hue: 'text-platform-2 ground-light:text-platform-deep',
        dot: 'bg-platform-2 ground-light:bg-platform-deep',
    },
};

/** The static tape's hue (styles/surfaces.css: no keyframes, so reduced motion has nothing to stop). */
const TAPE: Record<NoticeTape, string> = {
    risk: 'sf-tape-risk',
    warn: 'sf-tape-warn',
    info: 'sf-tape-info',
};

const SHAPE: Record<PlatformNoticeVariant, string> = {
    card: 'border border-l-[3px] rounded-r-[10px]',
    strip: 'border-b border-l-[3px]',
};

/**
 * Where the words sit. In the shell's top stack every band centres its content in one 80rem measure (the org's EAM bands,
 * the shell's own strips), so on a wide screen MyRSI's words start where the org's do; the tint, the edge and the tape
 * still run the full width. A card keeps the width it is given.
 */
const MEASURE: Record<PlatformNoticeVariant, string | null> = {
    card: null,
    strip: 'max-w-7xl mx-auto',
};

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid. The ring is the platform's
// own violet (the deeper one on the light ground): nothing on this band wears the org's accent, its focus included.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-platform ground-light:focus-visible:outline-platform-deep';
/** A 44px target (Baseline floor) holding a mono word. */
const CONTROL = 'inline-flex items-center justify-center min-h-11 min-w-11 px-3 rounded-[7px] font-mono text-[10px] font-semibold uppercase tracking-[0.12em] leading-none whitespace-nowrap cursor-pointer transition-colors duration-150';
const DISMISS = 'border border-line text-mute hover:text-ink hover:border-line-strong';
const ACKNOWLEDGE = 'border border-platform-2 bg-platform-2 text-on-platform hover:bg-platform hover:border-platform';
const LINK = 'inline-flex items-center gap-1.5 min-h-11 text-[11.5px] font-semibold leading-none text-platform-2 ground-light:text-platform-deep underline-offset-2 hover:underline cursor-pointer';
/**
 * The band's quiet mono words: the kicker's meta ("· LIVE SINCE 19:40") and "Until resolved". `mute`, not `dim`: on the
 * two washed kinds (incident `bg-risk/6`, resolved `bg-ok/5`) over the shell's slate-900, `dim` reads 4.49 and 4.44:1,
 * under the 4.5:1 floor; `mute` reads 6.5:1 there (tests/platformNotice.test.tsx measures every kind).
 */
const QUIET = 'text-mute';

/**
 * MyRSI speaking in the one top slot. The kind decides everything a member sees (lib/platformNotices.ts KIND_SPEC):
 * the hue, the word, the glyph, the static hazard tape (incident red, degraded amber, maintenance blue; the rest a
 * violet hairline) and whether it can be put away — incident and degraded never while true, a policy only by
 * Acknowledge, the rest by Dismiss. Every band carries the MYRSI plate, in the platform's literal violet.
 *
 * Anatomy: tape · glyph · kicker (MYRSI plate, kind word, "· meta" in the reader's zone on the 24-hour clock) · title ·
 * on a policy its paragraphs · what still works · the right side (Until resolved, or Dismiss, or Read the full terms +
 * Acknowledge, or See what changed for you + Dismiss). On a phone it is one column: the right side wraps under the text,
 * and the plate and the kind word stay on one line.
 *
 * It is never an EAM: no sound, no takeover, no keyboard shortcut, no focus taken. It is `role="status"`: a band
 * that arrives while the page is open is read politely. Nothing in it wears the org's accent or brand, its focus
 * ring included (tests/platformNotice.test.tsx).
 */
export default function PlatformNotice({
    notice,
    now,
    prefs,
    briefing = null,
    statusPage = null,
    termsHref,
    onDismiss,
    onAcknowledge,
    variant = 'card',
    className = '',
    ...rest
}: PlatformNoticeProps) {
    const spec = KIND_SPEC[notice.kind];
    const tone = TONE[spec.tone];
    const meta = noticeMetaWords(notice, now, prefs);
    const headsUp = headsUpWords(notice, now);
    const titleId = useId();
    const policy = notice.kind === 'policy';
    // A policy's paragraphs (lib/platformNotices.ts stores them one blank line apart), keyed by their words and how many
    // times those words have come before, so two identical paragraphs never share a key.
    const seen = new Map<string, number>();
    const paragraphs = (policy ? notice.content.split(/\n[ \t]*\n/).map((p) => p.trim()).filter((p) => p !== '') : []).map((text) => {
        const n = (seen.get(text) ?? 0) + 1;
        seen.set(text, n);
        return { text, key: `${n}:${text}` };
    });
    const terms = policy ? termsHref ?? notice.policyPath ?? null : null;
    const canDismiss = spec.dismiss === 'one_tap' && onDismiss !== undefined;
    const canAcknowledge = spec.dismiss === 'acknowledge' && onAcknowledge !== undefined;
    const opener = notice.kind === 'release' && briefing !== null ? briefing : null;
    const untilResolved = spec.dismiss === 'until_resolved';
    const status = (notice.kind === 'incident' || notice.kind === 'degraded') && statusPage !== null ? statusPage : null;

    // The right side, drawn only when it holds something (an empty column would still add the stack's gap).
    const actions = untilResolved || status !== null || terms !== null || canAcknowledge || opener !== null || canDismiss ? (
        <div data-actions="" className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-[28px] sm:pl-0 sm:flex-none sm:justify-end">
            {status !== null && (
                <button type="button" data-status-link="" onClick={() => status.onOpen()} className={cx(LINK, FOCUS, 'rounded-[4px]')}>
                    What's working
                    <span aria-hidden="true">→</span>
                </button>
            )}
            {untilResolved && (
                <span data-until-resolved="" className={cx('inline-flex items-center min-h-11 font-mono text-[9.5px] uppercase leading-none tracking-[0.12em] whitespace-nowrap', QUIET)}>
                    Until resolved
                </span>
            )}
            {terms !== null && (
                <a href={terms} target="_blank" rel="noopener noreferrer" className={cx(LINK, FOCUS, 'rounded-[4px]')}>
                    Read the full terms{' '}
                    <span className="sr-only">(opens in a new tab)</span>
                </a>
            )}
            {canAcknowledge && (
                <button type="button" onClick={onAcknowledge} aria-describedby={titleId} className={cx(CONTROL, ACKNOWLEDGE, FOCUS)}>
                    Acknowledge
                </button>
            )}
            {opener !== null && (
                <button type="button" onClick={() => opener.onOpen()} className={cx(LINK, FOCUS, 'rounded-[4px]')}>
                    See what changed for you
                    <span aria-hidden="true">→</span>
                </button>
            )}
            {canDismiss && (
                <button type="button" onClick={onDismiss} aria-describedby={titleId} className={cx(CONTROL, DISMISS, FOCUS)}>
                    Dismiss
                </button>
            )}
        </div>
    ) : null;

    return (
        <div
            {...rest}
            role="status"
            data-platform-notice={notice.kind}
            data-tone={spec.tone}
            className={cx('relative overflow-hidden', SHAPE[variant], tone.box, tone.edge, className)}
        >
            {spec.tape !== null
                ? <div aria-hidden="true" data-tape={spec.tape} className={cx('sf-tape h-1 md:h-2', TAPE[spec.tape])} />
                : <div aria-hidden="true" data-tape="none" className="h-px bg-platform-line" />}
            <div className={cx('flex flex-col gap-3 px-[15px] py-[13px] sm:flex-row sm:items-start sm:gap-[13px]', MEASURE[variant])}>
                <div className="flex items-start gap-[13px] flex-1 min-w-0">
                    <i aria-hidden="true" className={cx('fa-solid text-[13px] w-[15px] mt-[3px] flex-none text-center', spec.icon, tone.hue)} />
                    <div className="flex-1 min-w-0 break-words">
                        <div className="flex flex-wrap items-center gap-x-[9px] gap-y-1.5">
                            <span className="inline-flex items-center gap-[9px] whitespace-nowrap">
                                <VoiceMark voice="platform" />
                                <span data-kind-word="" className={cx('font-mono font-bold text-[9.5px] leading-none tracking-[0.12em]', tone.hue)}>{spec.word}</span>
                            </span>
                            {meta !== '' && (
                                <span data-meta="" className={cx('inline-flex items-center gap-[6px] font-mono text-[9.5px] leading-none tracking-[0.06em] whitespace-nowrap', QUIET)}>
                                    <span aria-hidden="true">·</span>
                                    {notice.kind === 'incident' && (
                                        <span aria-hidden="true" data-live="" className={cx('size-[6px] rounded-full motion-safe:animate-pulse-live', tone.dot)} />
                                    )}
                                    {meta}
                                </span>
                            )}
                        </div>
                        {headsUp !== '' && (
                            <div data-heads-up="" className={cx('mt-[7px] font-mono text-[9.5px] leading-[1.4] tracking-[0.06em]', tone.hue)}>{headsUp}</div>
                        )}
                        <div id={titleId} className="mt-[7px] text-[13.5px] font-semibold leading-[1.35] text-ink">{notice.title}</div>
                        {paragraphs.map(({ text, key }) => (
                            <p key={key} className="mt-[5px] text-[12.5px] leading-[1.55] text-mute">{text}</p>
                        ))}
                        <p data-still-works="" className="mt-[5px] text-[12.5px] leading-[1.55] text-ink-2">{notice.stillWorks}</p>
                    </div>
                </div>
                {actions}
            </div>
        </div>
    );
}
