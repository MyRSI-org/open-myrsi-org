// This browser's push device: its name, its endpoint, and letting it go on sign-out. Browser-only and import-free, so
// the session, the push context and the Alerts card share one copy. The server keeps the name only in the shape
// `deviceLabel` produces (lib/pushEndpoint.ts PUSH_DEVICE_LABEL_RE), never a raw user agent.

/** "Firefox on Windows": the browser and the system, or null when either is not one we name. */
export function deviceLabel(userAgent: string | null | undefined): string | null {
    const ua = typeof userAgent === 'string' ? userAgent : '';
    if (!ua) return null;
    const browser = /Edg\//.test(ua) ? 'Edge'
        : /OPR\/|Opera/.test(ua) ? 'Opera'
            : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox'
                : /Chrome\/|CriOS\//.test(ua) ? 'Chrome'
                    : /Safari\//.test(ua) ? 'Safari'
                        : null;
    const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS'
        : /Android/.test(ua) ? 'Android'
            : /CrOS/.test(ua) ? 'ChromeOS'
                : /Windows/.test(ua) ? 'Windows'
                    : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
                        : /Linux/.test(ua) ? 'Linux'
                            : null;
    return browser && os ? `${browser} on ${os}` : null;
}

/** This browser's push subscription, without prompting and without waiting on a worker that never registered. */
async function currentSubscription(): Promise<PushSubscription | null> {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return (await reg?.pushManager?.getSubscription()) ?? null;
}

const within = <T,>(work: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([work.catch(() => fallback), new Promise<T>((resolve) => { setTimeout(() => resolve(fallback), ms); })]);

/** This browser's endpoint (to mark its own row in the device list), or null. Never throws. */
export function thisDevicePushEndpoint(ms = 1500): Promise<string | null> {
    return within(currentSubscription().then((sub) => sub?.endpoint ?? null), ms, null);
}

/**
 * Settings › Alerts, Turn off: this browser unsubscribes and the answer is waited for, so a read of the subscription straight
 * after says what it now is. Nothing subscribed is off already. Throws when the browser would not unsubscribe.
 */
export async function unsubscribeThisDevicePush(): Promise<void> {
    await (await currentSubscription())?.unsubscribe();
}

/**
 * Signing out: this browser unsubscribes (best-effort) and hands back the endpoint it had, for `user:logout` to drop the
 * row server-side. Bounded, so a slow push manager never holds the sign-out's own request back. Never throws.
 */
export function releaseThisDevicePush(ms = 500): Promise<string | null> {
    return within(currentSubscription().then((sub) => {
        if (!sub) return null;
        void sub.unsubscribe().catch(() => false);
        return sub.endpoint;
    }), ms, null);
}
