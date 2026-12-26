import React, { useId } from 'react';
import { cx } from './cx';
import VoiceMark from './VoiceMark';

export type UpdateNoticeVariant = 'card' | 'strip';

export interface UpdateNoticeProps {
    /** Reloads onto the new build. */
    onReload: () => void;
    /** Puts the notice away for this visit. */
    onDismiss: () => void;
    /** `strip` (square, full width: the shell's top stack) or `card` (rounded: the door, the org lock's wall). */
    variant?: UpdateNoticeVariant;
    className?: string;
}

// The ring is MyRSI's violet, the deeper literal on the light ground: nothing on a platform band wears the org's accent.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-platform ground-light:focus-visible:outline-platform-deep';
/** A 44px target holding a mono word, as on every platform band (PlatformNotice). */
const CONTROL = 'inline-flex items-center justify-center min-h-11 min-w-11 px-3 rounded-[7px] font-mono text-[10px] font-semibold uppercase tracking-[0.12em] leading-none whitespace-nowrap cursor-pointer transition-colors duration-150';
const RELOAD = 'border border-platform-2 bg-platform-2 text-on-platform hover:bg-platform hover:border-platform';
const DISMISS = 'border border-line text-mute hover:text-ink hover:border-line-strong';

const SHAPE: Record<UpdateNoticeVariant, string> = {
    card: 'border border-l-[3px] rounded-r-[10px]',
    strip: 'border-b border-l-[3px]',
};

/** In the top stack the words sit in the shell's 80rem measure, as every band there does; a card keeps the width it is given. */
const MEASURE: Record<UpdateNoticeVariant, string | null> = {
    card: null,
    strip: 'max-w-7xl mx-auto',
};

/**
 * MyRSI's update notice: a new build is live and this tab is on the old one. Drawn in the platform band's anatomy (the
 * maintenance strip's and PlatformNotice's): the static blue tape, the glyph, the MYRSI plate and the kind word, the title,
 * what to know, then Reload and Dismiss. It is the platform speaking, so nothing on it wears the org's accent.
 * `role="status"`: it arrives while the page is open and is read politely, never taking focus.
 */
export default function UpdateNotice({ onReload, onDismiss, variant = 'card', className }: UpdateNoticeProps) {
    const titleId = useId();
    return (
        <div
            role="status"
            data-update-notice={variant}
            className={cx('relative overflow-hidden border-line border-l-info bg-panel', SHAPE[variant], className)}
        >
            <div aria-hidden="true" data-tape="info" className="sf-tape sf-tape-info h-1 md:h-2" />
            <div className={cx('flex flex-col gap-3 px-[15px] py-[13px] sm:flex-row sm:items-center sm:gap-[13px]', MEASURE[variant])}>
                <div className="flex items-start gap-[13px] flex-1 min-w-0">
                    <i aria-hidden="true" className="fa-solid fa-rotate text-[13px] w-[15px] mt-[3px] flex-none text-center text-info" />
                    <div className="flex-1 min-w-0 break-words">
                        <span className="inline-flex items-center gap-[9px] whitespace-nowrap">
                            <VoiceMark voice="platform" />
                            <span data-kind-word="" className="font-mono font-bold text-[9.5px] leading-none tracking-[0.12em] text-info">UPDATE</span>
                        </span>
                        <div id={titleId} className="mt-[7px] text-[13.5px] font-semibold leading-[1.35] text-ink">A new version is available</div>
                        <p className="mt-[5px] text-[12.5px] leading-[1.55] text-ink-2">
                            Reload to get the latest update. Unsaved changes in open forms will be lost.
                        </p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-[28px] sm:pl-0 sm:flex-none sm:justify-end">
                    <button type="button" onClick={onReload} aria-describedby={titleId} className={cx(CONTROL, RELOAD, FOCUS)}>
                        Reload
                    </button>
                    <button type="button" onClick={onDismiss} aria-label="Dismiss update notice" className={cx(CONTROL, DISMISS, FOCUS)}>
                        Dismiss
                    </button>
                </div>
            </div>
        </div>
    );
}
