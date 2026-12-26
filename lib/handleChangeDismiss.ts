// "Keep working as @old for now →".
//
// A pending handle change never locked the member out server-side — `rsi_handle` is untouched
// until `user:verify_rsi_update` promotes the pending one — so the HandleChangeJourney page is
// a page they may LEAVE. This is the tab-scoped flag that says they did: sessionStorage so it
// survives a reload of this tab and no further, plus an in-memory subscriber list so the gate
// in DashboardApp re-evaluates the moment the link is clicked (useSyncExternalStore reads it
// through hooks/useHandleChangeDismissed.ts). Cleared on logout and when the change completes
// or is cancelled, so the next pending change is shown again.

export const HANDLE_CHANGE_DISMISS_KEY = 'myrsi_handle_change_dismissed';

const listeners = new Set<() => void>();

function storage(): Storage | null {
    try {
        return typeof window !== 'undefined' ? window.sessionStorage : null;
    } catch {
        return null;
    }
}

function notify(): void {
    for (const l of listeners) l();
}

export function isHandleChangeDismissed(): boolean {
    try {
        return storage()?.getItem(HANDLE_CHANGE_DISMISS_KEY) === '1';
    } catch {
        return false;
    }
}

export function dismissHandleChange(): void {
    try {
        storage()?.setItem(HANDLE_CHANGE_DISMISS_KEY, '1');
    } catch {
        // A private window: the page still hides for this render via the listeners.
    }
    notify();
}

export function clearHandleChangeDismissal(): void {
    try {
        storage()?.removeItem(HANDLE_CHANGE_DISMISS_KEY);
    } catch {
        // Nothing stored to clear.
    }
    notify();
}

/** useSyncExternalStore's subscribe: returns the unsubscribe. */
export function subscribeHandleChangeDismissal(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
