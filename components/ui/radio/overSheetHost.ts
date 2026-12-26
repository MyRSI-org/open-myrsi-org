import { useSyncExternalStore } from 'react';

/**
 * The full-screen sheet open now (the tactical board's, BoardHost's BoardSheet), for what must ride over it: the phone's dock line
 * (push-to-talk) and the open-mic latch (Close mic). The sheet is a modal dialog (`aria-modal`, Tab kept inside it), so a control
 * drawn outside it is out of a screen reader's and the keyboard's reach (VoiceOver on an iPhone, where there is no browser full
 * screen), and under the browser's full screen it is not drawn at all (Android Chrome). RadioWidget draws both inside the sheet
 * while one is open. One sheet at a time; null when none is.
 */
let host: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** A sheet opening (its element) or closing (null). A close only clears the sheet that is registered. */
export function setOverSheetHost(el: HTMLElement | null, closing?: HTMLElement | null): void {
    if (el === null && closing !== undefined && closing !== host) return;
    if (host === el) return;
    host = el;
    for (const listener of [...listeners]) listener();
}

const subscribe = (cb: () => void): (() => void) => {
    listeners.add(cb);
    return () => { listeners.delete(cb); };
};
const read = (): HTMLElement | null => host;

/** The open sheet's element, followed as sheets open and close. */
export function useOverSheetHost(): HTMLElement | null {
    return useSyncExternalStore(subscribe, read, () => null);
}
