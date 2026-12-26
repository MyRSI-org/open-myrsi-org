// The alerts prompt: the shell's strip in the top stack offering push on this device, and its "Not now". Not now snoozes the
// prompt on this browser for 14 days; the switch that stays is Settings › Alerts (AlertsCard), and both turn alerts on
// through `turnOnThisDevice`. Storage is a convenience: a browser that will not hold it is asked again.

/** When the snooze ends, in epoch milliseconds, on this browser. */
export const ALERTS_SNOOZE_KEY = 'myrsi.alertsPromptSnoozedUntil.v1';
/** The v15 banner's permanent dismissal. A browser still holding it is snoozed for 14 days from the moment it is read. */
export const LEGACY_ALERTS_DISMISS_KEY = 'push_banner_dismissed';
export const ALERTS_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function localStore(): Store | null {
    try {
        return typeof window === 'undefined' ? null : window.localStorage;
    } catch {
        return null;
    }
}

/** True while a "Not now" holds at `now`. An old permanent dismissal is moved onto a snooze that starts now. */
export function alertsPromptSnoozed(now: number, store: Store | null = localStore()): boolean {
    if (!store) return false;
    let legacy: string | null;
    try {
        legacy = store.getItem(LEGACY_ALERTS_DISMISS_KEY);
    } catch {
        return false;
    }
    if (legacy !== null) {
        // The snooze is written first and the old key removed only once it holds: a store that refuses the write (a full
        // quota) keeps the old dismissal, and the next visit reads it again.
        try {
            if (legacy === 'true') store.setItem(ALERTS_SNOOZE_KEY, String(now + ALERTS_SNOOZE_MS));
            store.removeItem(LEGACY_ALERTS_DISMISS_KEY);
        } catch {
            /* the old dismissal still counts for this visit */
        }
        if (legacy === 'true') return true;
    }
    try {
        const until = Number(store.getItem(ALERTS_SNOOZE_KEY));
        return Number.isFinite(until) && until > now;
    } catch {
        return false;
    }
}

/** "Not now": the prompt stays away on this browser for 14 days from `now`. */
export function snoozeAlertsPrompt(now: number, store: Store | null = localStore()): void {
    try {
        store?.setItem(ALERTS_SNOOZE_KEY, String(now + ALERTS_SNOOZE_MS));
        store?.removeItem(LEGACY_ALERTS_DISMISS_KEY);
    } catch {
        /* it still goes for this visit */
    }
}

/** The browser can hold a push subscription at all. */
export function pushSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serviceWorker' in navigator
        && typeof window !== 'undefined' && 'PushManager' in window
        && typeof Notification !== 'undefined';
}

/** The member (or the browser's settings) has blocked notifications for this site. */
export function permissionBlocked(): boolean {
    return typeof Notification !== 'undefined' && Notification.permission === 'denied';
}

/**
 * Turns alerts on for this device: the browser's question, the subscription, then a read that it holds. Null when it does;
 * otherwise why not ('blocked' when the browser now refuses notifications). One flow for the prompt and Settings › Alerts.
 */
export async function turnOnThisDevice(
    subscribeToPush: () => Promise<void>,
    checkPushSubscription: () => Promise<boolean>,
): Promise<'blocked' | 'failed' | null> {
    try {
        await subscribeToPush();
        return (await checkPushSubscription()) ? null : 'failed';
    } catch {
        return permissionBlocked() ? 'blocked' : 'failed';
    }
}

/**
 * Turns alerts off for this device (Settings › Alerts): `unsubscribe` first, then the shell's strip is put away as its Not now
 * puts it away, so it does not ask for them straight back, then a read that the subscription has gone. True when it has.
 */
export async function turnOffThisDevice(unsubscribe: () => Promise<void>, checkPushSubscription: () => Promise<boolean>): Promise<boolean> {
    try {
        await unsubscribe();
        snoozeAlertsPrompt(Date.now());
        return !(await checkPushSubscription());
    } catch {
        return false;
    }
}
