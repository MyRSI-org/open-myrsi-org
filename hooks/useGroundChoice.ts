import { useSyncExternalStore } from 'react';
import { GROUND_CHANGE_EVENT, GROUND_STORE, readGroundChoice, type GroundChoice } from '../lib/ground';

// The member's own ground (lib/ground.ts): this tab's change (GROUND_CHANGE_EVENT) and another tab's (storage).
function subscribe(listener: () => void): () => void {
    const onStorage = (e: StorageEvent) => { if (e.key === GROUND_STORE || e.key === null) listener(); };
    window.addEventListener(GROUND_CHANGE_EVENT, listener);
    window.addEventListener('storage', onStorage);
    return () => {
        window.removeEventListener(GROUND_CHANGE_EVENT, listener);
        window.removeEventListener('storage', onStorage);
    };
}

const readServer = (): GroundChoice => 'org';

/** The member's choice on this browser: 'org' (the organisation's default), 'dark' or 'light'. */
export function useGroundChoice(): GroundChoice {
    return useSyncExternalStore(subscribe, readGroundChoice, readServer);
}
