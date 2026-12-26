import React, { useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useEam, useViewEam, eamClock, eamHeadLineOf } from '../../contexts/EamContext';
import { useViewGateContext } from '../../hooks/useJumpTo';
import { EAM_SEND_PERMISSION } from '../../lib/eam';
import { canOpenView } from '../../lib/viewGates';
import { ActionButton } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import EamBand, { EAM_BAND_WASH, EAM_PILL_WASH } from './EamBand';
import { handFocusToMain } from '../layout/handFocusToMain';

// =============================================================================
// The org's command voice at the top of the app. Every live EAM the member holds that is not on the
// takeover right now, newest first, as ONE band: the newest, with "+{n} more" on it, which opens the
// others in place under it (with two or more live, a band each stacked into a column that pushed the
// dashboard down; the Broadcasts drawing shows one). A band folded with Hide becomes a chip, "EAM
// {HH:MM}", until its next revision. A read that failed is said here — never a calm empty strip over
// a broken transport.
//
// Self-contained: it reads the provider, the viewer and the view gate itself. `onStandDown` opens
// the composer on the Stand down template.
// =============================================================================

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-alert';

/** Bands drawn before the rest fold behind "+{n} more" on the first. */
export const EAM_BANDS_SHOWN = 1;

export interface EamBandStackProps {
    /** A holder's Stand down: open the composer on the Stand down template for this thread. */
    onStandDown?: (eamId: string) => void;
    className?: string;
}

export default function EamBandStack({ onStandDown, className = '' }: EamBandStackProps) {
    const { active, live, takeover, now, ackState, ack, retryAck, unavailable, refresh } = useEam();
    const { currentUser, hasPermission } = useAuth();
    const gate = useViewGateContext();
    const viewEam = useViewEam();
    // Folded bands, by thread AND revision: an update or a stand-down unfolds it.
    const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
    const [showAll, setShowAll] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const restId = useId();

    // Hide and a folded chip each act by going away, and "+{n} more" opens bands under it. Focus is
    // handed to what took their place or what opened (the chip, the band, the first band that was
    // behind "more"), so a keyboard or screen-reader user is never dropped to <body>.
    const sectionRef = useRef<HTMLElement>(null);
    const focusNextRef = useRef<{ kind: 'chip' | 'band' | 'main'; id: string } | null>(null);
    useEffect(() => {
        const want = focusNextRef.current;
        if (!want) return;
        focusNextRef.current = null;
        // The last band went whole (a stood-down Dismiss): its button went with it, so hand focus to the page.
        if (want.kind === 'main') {
            handFocusToMain();
            return;
        }
        const testId = want.kind === 'chip' ? 'eam-band-chip' : 'eam-band';
        sectionRef.current?.querySelector<HTMLElement>(`[data-testid="${testId}"][data-eam-id="${want.id}"]`)?.focus();
    });

    if (!active) return null;
    const bands = live.filter((e) => e.id !== takeover?.id);
    if (bands.length === 0 && !unavailable) return null;

    const holder = !gate.isClient && hasPermission(EAM_SEND_PERMISSION) && canOpenView('broadcasts', gate);
    const timezone = currentUser?.timezone;
    const keyOf = (id: string, rev: number) => `${id}:${rev}`;
    // A live message folds to a chip; a stood-down one is no longer an emergency, so its Dismiss leaves no chip
    // behind.
    const folded = bands.filter((e) => hidden.has(keyOf(e.id, e.rev)) && e.stoodDown === null);
    const open = bands.filter((e) => !hidden.has(keyOf(e.id, e.rev)));
    const drawn = showAll ? open : open.slice(0, EAM_BANDS_SHOWN);

    const hide = (id: string, rev: number, stoodDown: boolean) => {
        if (stoodDown) {
            // Focus goes to the band that takes its place, or to the page when it was the last.
            const next = open.find((e) => e.id !== id);
            focusNextRef.current = next ? { kind: 'band', id: next.id } : { kind: 'main', id };
        } else {
            focusNextRef.current = { kind: 'chip', id };
        }
        setHidden((prev) => new Set(prev).add(keyOf(id, rev)));
    };
    const unfold = (id: string, rev: number) => {
        focusNextRef.current = { kind: 'band', id };
        // A band unfolded behind "{n} more" would not be drawn: the member asked to see it.
        const at = bands.filter((e) => e.id === id || !hidden.has(keyOf(e.id, e.rev))).findIndex((e) => e.id === id);
        if (at >= EAM_BANDS_SHOWN) setShowAll(true);
        setHidden((prev) => {
            const next = new Set(prev);
            next.delete(keyOf(id, rev));
            return next;
        });
    };
    const toggleMore = () => {
        if (showAll) { setShowAll(false); return; }
        const firstBehind = open[drawn.length];
        if (firstBehind) focusNextRef.current = { kind: 'band', id: firstBehind.id };
        setShowAll(true);
    };
    const items = drawn.map((e, i) => (
        <EamBand
            key={e.id}
            eam={e}
            now={now}
            timezone={timezone}
            holder={holder}
            ackState={ackState[e.id]}
            onAcknowledge={() => { void ack(e.id, e.rev); }}
            onRetryAck={() => retryAck(e.id)}
            onWhoDidntGetIt={() => viewEam(e.id)}
            onStandDown={() => onStandDown?.(e.id)}
            onHide={() => hide(e.id, e.rev, e.stoodDown !== null)}
            more={i === 0 && open.length > 1 ? { count: open.length - 1, open: showAll, controls: restId, onToggle: toggleMore } : undefined}
        />
    ));
    const tryAgain = () => {
        if (retrying) return;
        setRetrying(true);
        void refresh().finally(() => setRetrying(false));
    };

    return (
        <section ref={sectionRef} aria-label="Emergency messages" className={cx('shrink-0 flex flex-col', className)} data-testid="eam-band-stack">
            {unavailable && (
                <div className="border-b border-warn/30 bg-warn/8" data-testid="eam-unavailable">
                    <div className="max-w-7xl mx-auto px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <i className="fa-solid fa-triangle-exclamation text-[11px] text-warn" aria-hidden="true" />
                        <p className="text-[12.5px] text-ink-2">Couldn’t check for emergency messages.</p>
                        <ActionButton variant="link" onClick={tryAgain} loading={retrying} disabled={retrying}>
                            Try again
                        </ActionButton>
                    </div>
                </div>
            )}

            {folded.length > 0 && (
                <div className={cx('border-b border-alert/30', EAM_BAND_WASH)} data-testid="eam-band-folded">
                    <div className="max-w-7xl mx-auto px-4 py-1.5 flex flex-wrap items-center gap-2">
                        {folded.map((e) => (
                            <button
                                key={e.id}
                                type="button"
                                onClick={() => unfold(e.id, e.rev)}
                                aria-expanded={false}
                                className={cx(
                                    'inline-flex items-center gap-1.5 min-h-8 rounded-full border border-alert/40 px-3',
                                    EAM_PILL_WASH,
                                    'font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-alert',
                                    FOCUS,
                                )}
                                data-testid="eam-band-chip"
                                data-eam-id={e.id}
                            >
                                <i className="fa-solid fa-tower-broadcast text-[10px]" aria-hidden="true" />
                                EAM {eamClock(eamHeadLineOf(e).at, timezone)}
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {items[0]}
            {open.length > 1 && (
                <div id={restId} className="flex flex-col" data-testid="eam-band-rest">
                    {showAll && items.slice(1).map((band) => (
                        <div key={band.key} className="transition-[opacity,translate] duration-200 motion-reduce:transition-none starting:opacity-0 starting:-translate-y-1">
                            {band}
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}
