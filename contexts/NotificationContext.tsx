import React, { createContext, useState, useCallback, use, useEffect, useMemo, useRef } from 'react';
import { ToastVariant } from '../types';
import { playCachedSound } from '../lib/audioCache';
import { SoundVolumeContext, DEFAULT_SOUND_VOLUME } from './soundVolume';

interface ToastOptions {
    description?: string;
    requestId?: string;
    variant?: ToastVariant;
    persistent?: boolean;
    durationMs?: number;
    /** Suppress the variant chime — set when a paired branding sound is already played at the call site. */
    silent?: boolean;
    /** One labelled button under the specifics (an Undo); the host dismisses the toast after calling it. */
    action?: { label: string; onClick: () => void };
}

const VARIANT_CHIME_URL: Partial<Record<ToastVariant, string>> = {
    success: '/media/success-chime.mp3',
    error: '/media/error-chime.mp3',
    warning: '/media/error-chime.mp3',
};

const DIALOG_ACTION_CHIME_URL = '/media/dialog-action-chime.mp3';

export interface Toast {
    id: string;
    message: string;
    icon: React.ReactNode | null;
    className: string;
    description?: string;
    requestId?: string;
    variant: ToastVariant;
    durationMs: number;
    persistent: boolean;
    createdAt: number;
    action?: { label: string; onClick: () => void };
}

/**
 * Default auto-dismiss duration per variant. Success disposes faster;
 * errors stay longer so users have time to read.
 */
const VARIANT_DURATION_MS: Record<ToastVariant, number> = {
    success: 5000,
    info: 7000,
    warning: 10000,
    error: 12000,
    neutral: 7000,
};

const TOAST_STACK_CAP = 5;

/** The member's sound volume (0 to 100), kept in this browser. */
const VOLUME_STORAGE_KEY = 'myrsi.sound.volume.v1';

/** What a token class says a toast is: its kind, so its clock and its chime. */
const TOKEN_VARIANT: Record<string, ToastVariant> = { ok: 'success', risk: 'error', alert: 'error', warn: 'warning', caution: 'warning', accent: 'info', info: 'info' };

/**
 * Best-effort variant detection from the legacy `className` argument.
 * Call sites pass strings like `bg-ok/10 text-ok border-ok/50`: the status token names the variant (the palette words are
 * what is left of v15). Returns 'info' for anything we don't recognise.
 */
export function resolveVariantFromClassName(className: string): ToastVariant {
    const c = className.toLowerCase();
    const token = /(?:^|\s)(?:bg|text|border)-(ok|risk|alert|warn|caution|accent|info)(?![a-z])/.exec(c)?.[1];
    if (token) return TOKEN_VARIANT[token];
    if (c.includes('emerald') || c.includes('-green-')) return 'success';
    if (c.includes('-red-') || c.includes('rose')) return 'error';
    if (c.includes('amber') || c.includes('orange') || c.includes('yellow')) return 'warning';
    if (c.includes('-sky-') || c.includes('cyan') || c.includes('-blue-') || c.includes('indigo') || c.includes('purple')) return 'info';
    if (c.includes('slate') || c.includes('gray') || c.includes('grey')) return 'neutral';
    return 'info';
}

export interface ConfirmOptions {
    title: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    variant?: 'danger' | 'info' | 'warning';
}

export interface ConfirmState {
    isOpen: boolean;
    options: ConfirmOptions;
    resolve: ((value: boolean) => void) | null;
}

/**
 * The notification movers: one value for the tree's life, so a toast, the question or the volume re-renders none of their
 * callers. What they move is read where it is drawn: `useToasts()` (the stack), `useConfirmState()` (the question) and
 * `useSoundVolume()` (contexts/soundVolume.ts: the slider, and what a sound plays at).
 */
export interface NotificationContextType {
    addToast: (message: string, icon: React.ReactNode | null, className: string, options?: ToastOptions) => void;
    removeToast: (id: string) => void;

    setVolume: (volume: number) => void;

    playSound: (url: string | undefined) => void;

    // Confirm Dialog
    confirm: (options: ConfirmOptions) => Promise<boolean>;
    closeConfirm: () => void;
}

const NotificationContext = createContext<NotificationContextType | null>(null);
/** The stack (oldest first), read by the shell's toast host alone. */
const ToastsContext = createContext<readonly Toast[] | null>(null);
/** The question on screen, read by the shell's confirm host alone. */
const ConfirmStateContext = createContext<ConfirmState | null>(null);

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    // Seed from localStorage at mount via a lazy initializer (was a setState in a
    // mount effect — react-hooks/set-state-in-effect).
    const [volume, setVolume] = useState(() => {
        const storedVolume = localStorage.getItem(VOLUME_STORAGE_KEY);
        return storedVolume ? parseInt(storedVolume, 10) : DEFAULT_SOUND_VOLUME;
    });
    const [toasts, setToasts] = useState<Toast[]>([]);

    // Read the live volume through a ref so playSound/addToast/confirm keep a STABLE
    // identity across volume changes — dragging the slider used to re-create all three
    // (and the whole context value), cascading app-wide via SessionContext's useUI().
    const volumeRef = useRef(volume);
    // Sync after each render — refs must not be written during render.
    useEffect(() => { volumeRef.current = volume; });

    // Save volume
    useEffect(() => {
        localStorage.setItem(VOLUME_STORAGE_KEY, volume.toString());
    }, [volume]);

    // Delegates to lib/audioCache, which keeps a warmed HTMLAudioElement per
    // URL so first-play latency doesn't desync the chime from the on-screen
    // action. The bundled chimes are prefetched at module load; dynamic
    // (org-configured) URLs are prefetched in DataContext when the discord
    // config bundle arrives.
    const playSound = useCallback((url: string | undefined) => {
        playCachedSound(url, volumeRef.current);
    }, []);

    // Nothing to take down keeps the stack as it is (no new array, so its host does not redraw).
    const removeToast = useCallback((id: string) => {
        setToasts(prev => (prev.some(t => t.id === id) ? prev.filter(t => t.id !== id) : prev));
    }, []);

    const addToast = useCallback((message: string, icon: React.ReactNode | null, className: string, options?: ToastOptions) => {
        const id = Math.random().toString(36).substring(2, 9);
        const variant: ToastVariant = options?.variant ?? resolveVariantFromClassName(className);
        const persistent = options?.persistent === true;
        const durationMs = options?.durationMs ?? VARIANT_DURATION_MS[variant];

        if (!options?.silent) {
            const chime = VARIANT_CHIME_URL[variant];
            if (chime) playSound(chime);
        }

        setToasts(prev => {
            // Coalesce: the same notice raised again (an effect-driven loader failing on every
            // page change, a realtime event repeated) refreshes the one already showing
            // rather than stacking four identical copies. The refreshed entry moves to the
            // bottom of the stack as the newest and its clock restarts. A toast with an action (an
            // Undo) never coalesces: each one undoes its own write, so folding two would lose one.
            const sameIdx = options?.action ? -1 : prev.findIndex(t =>
                t.message === message && (t.description ?? '') === (options?.description ?? '') && t.variant === variant,
            );
            if (sameIdx !== -1) {
                const kept = prev[sameIdx];
                return [...prev.slice(0, sameIdx), ...prev.slice(sameIdx + 1), { ...kept, durationMs, persistent: kept.persistent || persistent, createdAt: Date.now() }];
            }

            // Stack-eviction: if we'd exceed the cap, drop the oldest TIMED toast first — a
            // risk toast holds until read (the host never auto-dismisses it), so it must not
            // be the first casualty of five newer notices. Persistent entries are never evicted.
            let next = prev;
            if (next.length >= TOAST_STACK_CAP) {
                const isTimed = (t: Toast) => !t.persistent && t.variant !== 'error';
                let idx = next.findIndex(isTimed);
                if (idx === -1) idx = next.findIndex(t => !t.persistent);
                if (idx !== -1) {
                    next = [...next.slice(0, idx), ...next.slice(idx + 1)];
                }
                // If everything is persistent, we let the stack overflow rather than drop a critical message.
            }
            return [...next, {
                id,
                message,
                icon: icon ?? null,
                className,
                description: options?.description,
                requestId: options?.requestId,
                variant,
                durationMs,
                persistent,
                createdAt: Date.now(),
                action: options?.action,
            }];
        });

        // Auto-dismiss is the host's: it owns the timers so hover and focus can pause them
        // and so a risk toast is never dismissed unread. `durationMs` rides on the item
        // for the host to honour.
    }, [playSound]);

    // --- CONFIRM DIALOG LOGIC ---
    const [confirmState, setConfirmState] = useState<ConfirmState>({
        isOpen: false,
        options: { title: '', message: '' },
        resolve: null
    });

    const confirm = useCallback((options: ConfirmOptions) => {
        playSound(DIALOG_ACTION_CHIME_URL);
        return new Promise<boolean>((resolve) => {
            setConfirmState(prev => {
                if (prev.isOpen && prev.resolve) {
                    prev.resolve(false); // Cancel previous if overridden
                }
                return {
                    isOpen: true,
                    options,
                    resolve
                };
            });
        });
    }, [playSound]);

    const closeConfirm = useCallback(() => {
        setConfirmState(prev => ({ ...prev, isOpen: false }));
    }, []);

    // Four values, each changing only with what it holds. The movers are one value for the tree's life (each is a state
    // setter or reads the volume through its ref), so a toast, the question or the slider re-renders only the reader of
    // that slice: the stack, the question, the volume's readers.
    const actions = useMemo<NotificationContextType>(() => ({
        addToast,
        removeToast,
        setVolume,
        playSound,
        confirm,
        closeConfirm,
    }), [addToast, removeToast, playSound, confirm, closeConfirm]);

    return (
        <NotificationContext value={actions}>
            <ToastsContext value={toasts}>
                <ConfirmStateContext value={confirmState}>
                    <SoundVolumeContext value={volume}>{children}</SoundVolumeContext>
                </ConfirmStateContext>
            </ToastsContext>
        </NotificationContext>
    );
};

/** The movers alone: one value for the tree's life. */
export const useNotification = (): NotificationContextType => {
    const context = use(NotificationContext);
    if (!context) {
        throw new Error('useNotification must be used within a NotificationProvider');
    }
    return context;
};

/** The toast stack. Its one reader is the shell's host: a toast re-renders nothing else. */
export const useToasts = (): readonly Toast[] => {
    const toasts = use(ToastsContext);
    if (!toasts) throw new Error('useToasts must be used within a NotificationProvider');
    return toasts;
};

/** The question on screen (`confirm()`). Its one reader is the shell's confirm host. */
export const useConfirmState = (): ConfirmState => {
    const state = use(ConfirmStateContext);
    if (!state) throw new Error('useConfirmState must be used within a NotificationProvider');
    return state;
};
