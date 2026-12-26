
import React, { useState, useEffect, useRef } from 'react';
import { useFormatDate } from '../../contexts/AuthContext';
import { useNow } from '../../hooks/useNow';
import { formatUserDate, formatUserDateTime, formatUserTime } from '../../lib/time';
import { playCachedSound } from '../../lib/audioCache';

/** A window takes no press in its first half second: one that soon was made over the window before it. */
const PRESS_HOLD_MS = 500;

/**
 * The dim behind the alert window, once it shows: the scrim (styles/surfaces.css), the ground itself on dark (what
 * `bg-ground/80` drew, value for value) and a navy dim on light, where the light ground at 80% was a white frost.
 */
export const ALERT_DIM = 'bg-scrim/80 backdrop-blur-xs';

/**
 * Enter held down on the last alert: its repeats go on to whatever takes focus once the window has gone, and a held Enter presses a
 * button on every repeat. Until that Enter comes up, a repeated key press is swallowed before anything else hears it.
 */
function swallowHeldRepeats(): void {
    const swallow = (e: KeyboardEvent) => { if (e.repeat) { e.preventDefault(); e.stopImmediatePropagation(); } };
    const release = () => {
        document.removeEventListener('keydown', swallow, true);
        document.removeEventListener('keyup', release, true);
        window.removeEventListener('blur', release);
    };
    document.addEventListener('keydown', swallow, true);
    document.addEventListener('keyup', release, true);
    window.addEventListener('blur', release);
}

interface OperationAlertModalProps {
    message: string;
    senderName?: string;
    operationId?: string;
    /** When it was sent: one that waited behind another keeps its own time. */
    sentAt?: string;
    onClose: () => void;
    soundUrl?: string;
    volume?: number;
}

const OperationAlertModal: React.FC<OperationAlertModalProps> = ({ message, senderName, sentAt, onClose, soundUrl, volume = 50 }) => {
    const fmt = useFormatDate();
    const now = useNow();
    const [isVisible, setIsVisible] = useState(false);
    // Where no time came with it, the time its window opened: captured once at mount so render stays pure.
    const [openedAt] = useState(() => new Date().toISOString());

    // Play alert sound on mount — routed through audio cache so the alert
    // chime plays in sync with the modal animation rather than catching up
    // a beat late on first fire.
    useEffect(() => {
        playCachedSound(soundUrl, volume);
    }, [soundUrl, volume]);

    // Animate in
    useEffect(() => {
        requestAnimationFrame(() => setIsVisible(true));
    }, []);

    // Acknowledged once, and never unread: the next alert waiting takes this one's place under the same pointer and the same
    // key, so a second press in the fade, a double click over both, or a key held down must not take that one too. The hold
    // is counted on a clock that a change of the system's time does not move.
    const closingRef = useRef(false);
    const [shownAt] = useState(() => performance.now());
    // Enter is down (its first press seen, its keyup not yet): a close made by it leaves the guard on its repeats behind.
    const enterDownRef = useRef(false);
    const handleClose = () => {
        if (closingRef.current || performance.now() - shownAt < PRESS_HOLD_MS) return;
        closingRef.current = true;
        if (enterDownRef.current) swallowHeldRepeats();
        setIsVisible(false);
        setTimeout(onClose, 200);
    };

    // It claims aria-modal, so it holds focus as one: Acknowledge takes it, Tab stays inside, Escape closes, and focus goes
    // back where it was.
    const panelRef = useRef<HTMLDivElement>(null);
    const ackRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        ackRef.current?.focus();
        return () => { if (before?.isConnected) before.focus(); };
    }, []);
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') enterDownRef.current = true;
        if (e.key === 'Escape') { e.stopPropagation(); if (!e.repeat) handleClose(); return; }
        // A held Enter or Space would press the focused button of every window in turn.
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return; }
        if (e.key !== 'Tab') return;
        const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('button') ?? []);
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
        }
    };

    // The time it was sent; the date too when that was not today where the viewer is (one left open past midnight included).
    const sentOn = (iso: string) => {
        const today = formatUserDate(iso, fmt.prefs) === formatUserDate(now.toISOString(), fmt.prefs);
        const shown = { timezone: 'UTC', dateFormat: fmt.prefs.dateFormat };
        return today ? formatUserTime(iso, shown) : formatUserDateTime(iso, shown);
    };

    return (
        // An alert window: a screen reader is told so, and a report's picture draws it as shapes on every view (its message
        // reaches the member by an operation they are on, lib/capture/classifiedViews.ts).
        <div role="alertdialog" aria-modal="true" aria-labelledby="operation-alert-title"
            className={`fixed inset-0 z-modal flex items-center justify-center p-4 transition-all duration-200 ${isVisible ? ALERT_DIM : 'bg-transparent'}`}
            onClick={handleClose} onKeyDown={onKeyDown} onKeyUp={(e) => { if (e.key === 'Enter') enterDownRef.current = false; }}>
            <div ref={panelRef} className={`relative w-full max-w-lg transform transition-all duration-300 ${isVisible ? 'scale-100 opacity-100 translate-y-0' : 'scale-95 opacity-0 translate-y-4'}`}
                onClick={e => e.stopPropagation()}>

                {/* Glow effect */}
                <div className="absolute -inset-1 bg-warn/15 rounded-xl blur-lg animate-pulse"></div>

                <div className="relative overflow-hidden rounded-xl border border-warn/40 bg-panel shadow-lift">
                    {/* Scanning line */}
                    <div className="absolute top-0 left-0 w-full h-0.5 bg-warn animate-scan-alert z-20 opacity-60"></div>

                    {/* Header */}
                    <div className="bg-warn/10 px-5 py-4 border-b border-warn/30 flex items-center justify-between">
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 bg-warn flex items-center justify-center rounded-lg animate-pulse">
                                <i className="fa-solid fa-tower-broadcast text-lg text-ground"></i>
                            </div>
                            <div>
                                <h2 id="operation-alert-title" className="m-0 text-[17px] font-semibold leading-tight text-ink">Operations alert</h2>
                                <p className="m-0 mt-0.5 text-[12px] text-warn">
                                    Priority Broadcast {senderName ? `// ${senderName}` : ''}
                                </p>
                            </div>
                        </div>
                        <button type="button" onClick={handleClose} aria-label="Close"
                            className="w-8 h-8 flex items-center justify-center rounded-lg text-mute hover:text-ink hover:bg-panel-2 transition-colors">
                            <i className="fa-solid fa-xmark"></i>
                        </button>
                    </div>

                    {/* Body */}
                    <div className="p-6 relative">
                        {/* Subtle watermark */}
                        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-warn/3 text-7xl font-bold uppercase pointer-events-none select-none">
                            ALERT
                        </div>

                        <div className="relative z-10">
                            <p className="m-0 text-ink text-base leading-relaxed font-semibold whitespace-pre-wrap">
                                {message}
                            </p>
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="bg-chrome border-t border-line-2 px-5 py-3 flex items-center justify-between">
                        <p className="m-0 font-mono text-[11px] text-mute">
                            {sentOn(sentAt ?? openedAt)} UTC
                        </p>
                        <button ref={ackRef} type="button" onClick={handleClose}
                            className="rounded-lg border border-warn bg-warn px-5 py-2.5 text-[12.5px] font-semibold text-ground transition-[filter] hover:brightness-110 active:scale-95 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line">
                            Acknowledge
                        </button>
                    </div>
                </div>
            </div>

            <style>{`
                @keyframes scan-alert {
                    0% { left: -100%; width: 40%; opacity: 0; }
                    20% { opacity: 0.8; }
                    80% { opacity: 0.8; }
                    100% { left: 100%; width: 40%; opacity: 0; }
                }
                .animate-scan-alert {
                    animation: scan-alert 2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
                }
            `}</style>
        </div>
    );
};

export default OperationAlertModal;
