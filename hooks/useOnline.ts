import { useSyncExternalStore } from 'react';

// The browser's own word on the network (navigator.onLine and its online / offline events). It is false only when the browser
// knows it has none; true is "maybe", so nothing may claim a server answered because of it.
function subscribe(listener: () => void): () => void {
    window.addEventListener('online', listener);
    window.addEventListener('offline', listener);
    return () => {
        window.removeEventListener('online', listener);
        window.removeEventListener('offline', listener);
    };
}

const read = (): boolean => typeof navigator === 'undefined' || navigator.onLine !== false;
const readServer = (): boolean => true;

/** False while the browser says it is offline. */
export function useOnline(): boolean {
    return useSyncExternalStore(subscribe, read, readServer);
}
