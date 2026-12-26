import { useSyncExternalStore } from 'react';
import { isHandleChangeDismissed, subscribeHandleChangeDismissal } from '../lib/handleChangeDismiss';

const serverSnapshot = () => false;

/**
 * True while the member has said "Keep working as @old for now" in this tab. The gate in
 * DashboardApp reads it beside `currentUser.rsiHandlePending`: `currentUser.rsiHandlePending
 * && !dismissed → <HandleChangeJourney />` and re-renders when the link is clicked, because
 * the store notifies its subscribers.
 */
export function useHandleChangeDismissed(): boolean {
    return useSyncExternalStore(subscribeHandleChangeDismissal, isHandleChangeDismissed, serverSnapshot);
}
