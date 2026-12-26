/**
 * The status page's FROZEN time: when this process last read each org's LiveKit nets live. ONE memory, written by every live read
 * of the nets: the comms board's (lib/radio.ts readLiveKitRooms, which radio:status, the cut and the duty crews share) and the
 * emergency message's occupancy read (lib/db/eam.ts). So "Numbers are from X" is the time of the numbers the board froze on, never
 * the last time some other screen happened to look.
 *
 * Server only, memory only: a restart forgets it (the page then says it cannot say since when, never a made-up time). Bounded at
 * LAST_LIVE_MAX orgs, the oldest written dropped first. Imports nothing, so neither reader drags the other in.
 */

const LAST_LIVE_MAX = 1_000;

const lastLive = new Map<string, string>();

/** Record a live read of the org's nets at `asOf`. An older time never replaces a newer one (two reads can land out of order). */
export function noteLiveKitLive(organizationId: string, asOf: string): void {
    if (!organizationId) return;
    const at = Date.parse(asOf);
    if (!Number.isFinite(at)) return;
    const held = lastLive.get(organizationId);
    if (held !== undefined && Date.parse(held) >= at) return;
    lastLive.delete(organizationId);
    if (lastLive.size >= LAST_LIVE_MAX) {
        const oldest = lastLive.keys().next();
        if (!oldest.done) lastLive.delete(oldest.value);
    }
    lastLive.set(organizationId, new Date(at).toISOString());
}

/** When this process last read the org's nets live; null when it has not since it started. */
export function liveKitLastLiveAt(organizationId: string): string | null {
    return lastLive.get(organizationId) ?? null;
}

/** Test-only: forget every time (a restart). */
export function _resetLiveKitLastLive(): void {
    lastLive.clear();
}
