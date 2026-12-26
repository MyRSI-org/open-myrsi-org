import { useSyncExternalStore } from 'react';
import { PHONE_BAR_QUERY } from './shellIds';

/**
 * True below md (PHONE_BAR_QUERY), read live: the client's top bar folds its places into a menu there, and the client home
 * sets the open request above the org's face. Without matchMedia (a test, an old browser) it is the desk's answer.
 */
const query = (): MediaQueryList | null =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(PHONE_BAR_QUERY) : null;

const subscribe = (onChange: () => void): (() => void) => {
    const q = query();
    if (!q) return () => undefined;
    q.addEventListener('change', onChange);
    return () => q.removeEventListener('change', onChange);
};

const now = (): boolean => query()?.matches ?? false;

export function usePhoneBar(): boolean {
    return useSyncExternalStore(subscribe, now, () => false);
}
