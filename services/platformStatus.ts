import { readPlatformStatus, type PlatformStatusAnswer } from '../lib/maintenanceWindow';

/** How long the closed and outage pages wait for /api/status before they count it as unreachable. */
export const STATUS_FETCH_BOUND_MS = 8_000;
/** How often the closed and outage pages ask again ("This page checks again by itself"). */
export const STATUS_POLL_MS = 30_000;

/**
 * One read of GET /api/status (api/status.ts): public, no session, no cache. Null when MyRSI does not answer, answers
 * something that is not the status, or takes longer than the bound: the outage page then says it cannot reach MyRSI.
 */
export async function fetchPlatformStatus(): Promise<PlatformStatusAnswer | null> {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), STATUS_FETCH_BOUND_MS) : null;
    try {
        const res = await fetch('/api/status', { cache: 'no-store', credentials: 'omit', ...(ctrl ? { signal: ctrl.signal } : {}) });
        if (!res.ok) return null;
        return readPlatformStatus(await res.json());
    } catch {
        return null;
    } finally {
        if (timer) clearTimeout(timer);
    }
}
