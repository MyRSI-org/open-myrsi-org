import React, { useEffect, useId, useRef } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import {
    EAM_TONE_WORDS, eamClock, eamHeadLineOf, eamLeadLineOf, eamStandDownWordsOf, eamUpdateOf, eamUpdatedWords, eamWordsOf, useEam,
    type EamToneState,
} from '../../contexts/EamContext';
import { MonoLabel } from '../shared/ui';
import { cx } from '../shared/ui/surface/cx';
import type { LiveEam } from '../../types';

/** What an allied guest's takeover names in place of their org: the message is the joint operation's host's. */
const EAM_GUEST_TAKEOVER_SOURCE = 'Joint operation';

// =============================================================================
// The takeover. The org's command voice, full screen, with its tone.
//   - a native <dialog> opened with showModal(): the top layer, an inert app behind it, focus kept
//     inside. That is also what makes Escape the takeover's — the toast host and ⌘K both stand
//     down while a dialog is open (Toast.tsx escapeBelongsElsewhere, useJumpTo isDialogOpen);
//   - focus lands on the PANEL, never on Acknowledge, so a keystroke already in flight
//     cannot acknowledge blind.
//   - Escape acknowledges — not a key repeat, and not a press that began before the takeover
//     opened. The dialog's own `cancel` (an Android back gesture, the browser's close request) is
//     always prevented and never acknowledges; a close the browser forces anyway re-opens it;
//   - the tone (only when the org chose one) plays once and needs no control; the screen says what it did;
//   - only the `alert` token (`--sf-alert`), motion only where the member allows it, the safe
//     areas kept clear on a phone.
// =============================================================================

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-alert';

/** The tone meter's bar heights (decorative; it moves only while the tone plays and motion is allowed). */
const TONE_BARS = [40, 100, 65, 85, 35] as const;

export interface EamTakeoverViewProps {
    /** The thread to show; null keeps the dialog closed (it stays mounted to know the Escape key's state). */
    eam: LiveEam | null;
    orgName: string;
    /** The viewer's timezone preference; the browser's zone when unset. */
    timezone?: string | null;
    toneState: EamToneState;
    onAcknowledge: (eamId: string, rev: number) => void;
    /** Which thread is drawn (null when closed): "seen" is reported from this. */
    onShown?: (eamId: string | null) => void;
}

/**
 * The takeover as a pure view. Always mounted: it watches the Escape key at all times so that a
 * press which began before it opened is known when it does.
 */
export function EamTakeoverView({ eam, orgName, timezone, toneState, onAcknowledge, onShown }: EamTakeoverViewProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    // Escape held down right now (window, capture phase), and an Escape press that began before
    // this opening — ignored until that key comes back up.
    const escapeDownRef = useRef(false);
    const staleEscapeRef = useRef(false);
    // True only while we close the dialog ourselves, so the platform's `close` event can tell our
    // close from one the browser forced.
    const selfCloseRef = useRef(false);
    const kickerId = useId();
    const headlineId = useId();
    const metaId = useId();
    const bodyId = useId();
    const statusId = useId();

    const open = eam !== null;
    const eamId = eam?.id ?? null;

    useEffect(() => {
        const down = (e: KeyboardEvent) => { if (e.key === 'Escape') escapeDownRef.current = true; };
        const up = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            escapeDownRef.current = false;
            staleEscapeRef.current = false;
        };
        // A key released while the window had no focus never sends its keyup here: neither the
        // held key nor a press that began before the takeover opened survives the window losing
        // focus, or the member's first deliberate Escape after coming back would be swallowed.
        const blur = () => {
            escapeDownRef.current = false;
            staleEscapeRef.current = false;
        };
        window.addEventListener('keydown', down, true);
        window.addEventListener('keyup', up, true);
        window.addEventListener('blur', blur);
        return () => {
            window.removeEventListener('keydown', down, true);
            window.removeEventListener('keyup', up, true);
            window.removeEventListener('blur', blur);
        };
    }, []);

    // Open and close follow `eam`. The cleanup closes on the flip and on unmount, and gives focus
    // back to whatever had it (a kit Modal underneath keeps its place).
    useEffect(() => {
        const dialog = dialogRef.current;
        if (!open || !dialog) return undefined;
        const active = document.activeElement;
        const opener = active instanceof HTMLElement ? active : null;
        staleEscapeRef.current = escapeDownRef.current;
        if (!dialog.open) dialog.showModal();
        return () => {
            if (dialog.open) {
                selfCloseRef.current = true;
                dialog.close();
            }
            if (opener?.isConnected) opener.focus();
        };
    }, [open]);

    // Each thread shown (the first, or the next one queued behind an acknowledged one) puts focus
    // on the panel and is reported as drawn.
    useEffect(() => {
        if (eamId === null) return undefined;
        panelRef.current?.focus();
        onShown?.(eamId);
        return () => { onShown?.(null); };
    }, [eamId, onShown]);

    const acknowledge = () => {
        if (eam) onAcknowledge(eam.id, eam.rev);
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLDialogElement>) => {
        if (e.key !== 'Escape') return;
        // Ours either way: the toast host and the browser's close request both stand down.
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat || staleEscapeRef.current) return;
        acknowledge();
    };

    const onCancel = (e: React.SyntheticEvent<HTMLDialogElement>) => {
        // Never a way out and never an acknowledgement (an Android back gesture lands here).
        e.preventDefault();
    };

    const onClose = () => {
        if (selfCloseRef.current) {
            selfCloseRef.current = false;
            return;
        }
        // The browser closed it anyway (Chrome lets a second Escape through its close-watcher rule
        // when nothing was clicked in between): still owed, so it opens again where it was.
        const dialog = dialogRef.current;
        if (dialog && open && !dialog.open) {
            dialog.showModal();
            panelRef.current?.focus();
        }
    };

    const tone = EAM_TONE_WORDS[toneState];

    return (
        <dialog
            ref={dialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`${kickerId} ${headlineId}`}
            aria-describedby={`${metaId} ${statusId} ${bodyId}`}
            onKeyDown={onKeyDown}
            onCancel={onCancel}
            onClose={onClose}
            data-testid="eam-takeover"
            className="m-0 p-0 w-screen max-w-none h-dvh max-h-none overflow-y-auto bg-ground text-ink backdrop:bg-ground border-0"
        >
            {eam && (
                <EamTakeoverPanel
                    eam={eam}
                    panelRef={panelRef}
                    ids={{ kickerId, headlineId, metaId, bodyId, statusId }}
                    orgName={orgName}
                    timezone={timezone}
                    tone={tone}
                    toneState={toneState}
                    onAcknowledge={acknowledge}
                />
            )}
        </dialog>
    );
}

interface PanelProps {
    eam: LiveEam;
    panelRef: React.RefObject<HTMLDivElement | null>;
    ids: { kickerId: string; headlineId: string; metaId: string; bodyId: string; statusId: string };
    orgName: string;
    timezone?: string | null;
    tone: string | null;
    toneState: EamToneState;
    onAcknowledge: () => void;
}

function EamTakeoverPanel({ eam, panelRef, ids, orgName, timezone, tone, toneState, onAcknowledge }: PanelProps) {
    const head = eamHeadLineOf(eam);
    const lead = eamLeadLineOf(eam);
    const words = eamWordsOf(lead);
    // The meta names the thread (its first send); words another holder added name that holder.
    const update = eamUpdateOf(eam);
    const standDownWords = eamStandDownWordsOf(eam);
    // An allied guest's takeover names the joint operation, never their own org (the message is another org's).
    const meta = [eam.guest ? EAM_GUEST_TAKEOVER_SOURCE : orgName, head.sender.name, eamClock(head.at, timezone, true)].filter((s) => s.trim() !== '').join(' · ');

    return (
        <div
            ref={panelRef}
            tabIndex={-1}
            data-testid="eam-takeover-panel"
            className={cx(
                'min-h-full w-full flex flex-col items-center justify-center gap-[18px] text-center outline-hidden',
                'px-5 sm:px-8 pt-[max(2rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]',
                // The alarm's glow at the wash-scale (styles/surfaces.css): 20% at its heart on dark, as drawn; half on light, where
                // at 20% the kicker's own alert word falls under 4.5:1.
                'bg-radial-[at_50%_0%] from-alert/[calc(20%*var(--sf-wash-scale))] to-ground to-65% motion-safe:animate-rise',
            )}
        >
            <span
                aria-hidden="true"
                className="size-[54px] flex-none rounded-[14px] bg-alert flex items-center justify-center motion-safe:animate-pulse-live"
            >
                <i className="fa-solid fa-tower-broadcast text-[24px] text-ground" />
            </span>

            <div className="flex flex-col items-center gap-[9px]">
                <MonoLabel as="p" id={ids.kickerId} size="lg" tone="alert" weight="bold" className="tracking-[0.24em]">
                    Emergency action message
                </MonoLabel>
                <MonoLabel as="p" id={ids.metaId} size="md" tone="mute" className="tracking-[0.12em] max-w-[44ch]">
                    {meta}
                </MonoLabel>
            </div>

            <div id={ids.statusId} className="flex flex-col items-center gap-1.5 empty:hidden">
                {eam.stoodDown && (
                    <p className="text-[14px] font-semibold text-alert" data-testid="eam-stood-down">
                        Stood down by {eam.stoodDown.by.name} at {eamClock(eam.stoodDown.at, timezone)}
                    </p>
                )}
                {eam.stoodDown && standDownWords && (
                    <p className="text-[14px] text-ink-2 max-w-[40ch] text-pretty">{standDownWords}</p>
                )}
                {update && (
                    <MonoLabel as="p" size="sm" tone="alert" data-testid="eam-updated">
                        {eamUpdatedWords(update, timezone)}
                    </MonoLabel>
                )}
            </div>

            <div className="flex flex-col items-center gap-3 max-w-[40ch]">
                <h2
                    id={ids.headlineId}
                    className={cx(
                        'text-[clamp(24px,6vw,34px)] font-bold leading-[1.2] tracking-[-0.02em] text-balance',
                        eam.stoodDown ? 'text-ink-2' : 'text-ink',
                    )}
                >
                    {words.headline}
                </h2>
                <p id={ids.bodyId} className="text-[15px] leading-[1.6] text-ink-2 text-pretty empty:hidden">{words.rest}</p>
            </div>

            <div role="status" aria-live="polite" className="min-h-[34px] flex items-center justify-center">
                {tone && (
                    <span
                        className="inline-flex items-center gap-2.5 rounded-full border border-alert/35 bg-alert/10 px-3.5 py-2"
                        data-testid="eam-tone"
                        data-tone={toneState}
                    >
                        <i
                            className={cx('fa-solid text-[11px] text-alert', toneState === 'playing' ? 'fa-volume-high' : 'fa-volume-xmark')}
                            aria-hidden="true"
                        />
                        <MonoLabel size="sm" tone="ink" className="tracking-[0.1em]">{tone}</MonoLabel>
                        {toneState === 'playing' && (
                            <span aria-hidden="true" className="flex items-end gap-[2px] h-[11px]">
                                {TONE_BARS.map((h, i) => (
                                    <span
                                        key={`bar-${h}`}
                                        className="w-[2px] rounded-[1px] bg-alert motion-safe:animate-pulse-live"
                                        style={{ height: `${h}%`, animationDelay: `${i * 140}ms` }}
                                    />
                                ))}
                            </span>
                        )}
                    </span>
                )}
            </div>

            <div className="w-full max-w-[400px] flex flex-col gap-2.5">
                <button
                    type="button"
                    onClick={onAcknowledge}
                    className={cx(
                        'w-full min-h-14 rounded-[11px] bg-alert text-ground inline-flex items-center justify-center gap-2.5',
                        'font-mono font-bold text-[14px] uppercase tracking-[0.12em] hover:brightness-110 transition-[filter] duration-150',
                        FOCUS,
                    )}
                    data-testid="eam-acknowledge"
                >
                    <i className="fa-solid fa-check text-[14px]" aria-hidden="true" />
                    Acknowledge
                </button>
            </div>

            <MonoLabel as="p" size="md" tone="mute" className="tracking-[0.1em]" data-testid="eam-takeover-foot">
                {eam.acks ? `${eam.acks.count} of ${eam.acks.of} acknowledged · Esc acknowledges` : 'Esc acknowledges'}
            </MonoLabel>
        </div>
    );
}

/**
 * The takeover as the dashboard mounts it: the provider's takeover thread, its tone and its
 * acknowledgement. Mounted only for a member (never in the Client app).
 */
export default function EamTakeover() {
    const { takeover, toneState, ack, noteTakeover } = useEam();
    const { currentUser } = useAuth();
    const { brandingConfig } = useData();
    return (
        <EamTakeoverView
            eam={takeover}
            orgName={brandingConfig?.name ?? ''}
            timezone={currentUser?.timezone}
            toneState={toneState}
            onAcknowledge={(id, rev) => { void ack(id, rev); }}
            onShown={noteTakeover}
        />
    );
}
