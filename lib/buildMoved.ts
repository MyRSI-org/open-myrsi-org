/**
 * The server runs a newer build than this tab (components/utility/DeployUpdateBanner.tsx says so): its purged chunks would only
 * fail, and some browsers keep a failed module for the page's life, so nothing is preloaded any more (lib/preloadable.tsx). A
 * page that is opened still asks for its code, once (no retry: lib/preloadable.tsx), then the one reload.
 */
let moved = false;
export function markBuildMoved(): void { moved = true; }
export const buildMoved = (): boolean => moved;

/** How long the server has to say which build it runs. */
const ANSWER_MS = 4000;
let asking: Promise<boolean> | null = null;

async function ask(): Promise<boolean> {
    const loaded = (window as { __BUILD_ID__?: unknown }).__BUILD_ID__;
    if (typeof loaded !== 'string') return false;
    const stop = new AbortController();
    const late = setTimeout(() => stop.abort(), ANSWER_MS);
    try {
        const res = await fetch('/api/version', { cache: 'no-store', signal: stop.signal });
        const answer: unknown = res.ok ? await res.json() : null;
        const running = (answer as { buildId?: unknown } | null)?.buildId;
        if (typeof running === 'string' && running !== loaded) markBuildMoved();
    } catch {
        // No answer: nothing is known to have moved.
    } finally {
        clearTimeout(late);
    }
    return moved;
}

/** Code that failed to load, and the banner has not looked yet: the server is asked now, once for everyone asking. Never rejects. */
export function buildMovedNow(): Promise<boolean> {
    if (moved) return Promise.resolve(true);
    asking ??= ask().finally(() => { asking = null; });
    return asking;
}
