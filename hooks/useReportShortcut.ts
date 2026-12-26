import { useEffect, useLayoutEffect, useRef } from 'react';
import { useHIDPTT } from '../contexts/HIDPTTContext';

/**
 * Bound on `window` in the capture phase, so it reaches the sheet before any modal, field or menu can stop the key (bugs live
 * inside modals), and its default is prevented (a browser's own Alt+B menu never opens). Never with Ctrl, so AltGr (Ctrl+Alt
 * on Windows) still types its character; never with Meta or Shift; never on a held key's repeats; and never while
 * push-to-talk is held (HIDPTTContext), so a member keying a net is never interrupted. Read by the physical key (`code`), so
 * a layout or macOS's Option character does not change it.
 *
 * `enabled` false (no member signed in, or the sheet already open) leaves the key alone, its default included.
 */
export function isReportShortcut(e: KeyboardEvent): boolean {
    return e.code === 'KeyB' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.repeat;
}

export function useReportShortcut(onOpen: () => void, enabled: boolean): void {
    const { isPTTActive } = useHIDPTT();
    const live = useRef({ onOpen, enabled, isPTTActive });
    useLayoutEffect(() => {
        live.current = { onOpen, enabled, isPTTActive };
    });
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const now = live.current;
            if (!now.enabled || now.isPTTActive || !isReportShortcut(e)) return;
            e.preventDefault();
            now.onOpen();
        };
        window.addEventListener('keydown', onKey, { capture: true });
        return () => window.removeEventListener('keydown', onKey, { capture: true });
    }, []);
}
