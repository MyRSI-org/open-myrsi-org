type Tab = { __chunkErrorRecovery?: boolean };

/** How long the server has to say it is there before the failure is shown instead. */
const ANSWER_MS = 4000;

/** This page's mark, or null where the reload is not this page's to take: it has had its own, pwa-init.js has one under way, or storage cannot be read. */
function unspentMark(): string | null {
    if ((window as unknown as Tab).__chunkErrorRecovery) return null;
    const key = 'chunk-reload-' + window.location.pathname;
    try {
        return sessionStorage.getItem(key) ? null : key;
    } catch {
        return null;
    }
}

/** Whether there is a server to reload from (pwa-init.js's own probe): a reload without one throws the tab away for an error page. */
async function serverAnswers(): Promise<boolean> {
    if (navigator.onLine === false) return false;
    const stop = new AbortController();
    const late = setTimeout(() => stop.abort(), ANSWER_MS);
    try {
        return (await fetch('/api/version', { cache: 'no-store', signal: stop.signal })).ok;
    } catch {
        return false;
    } finally {
        clearTimeout(late);
    }
}

/**
 * The one reload a page may take when its code did not load (twice, or once under a build that has moved: a deploy purged the
 * chunk under an open tab): a cache-busted navigation, once per address (`chunk-reload-` in this tab's storage), and never
 * beside public/pwa-init.js's own (`__chunkErrorRecovery`, shared, so the two cannot both reload). Only a page that is being DRAWN asks for it
 * (lib/preloadable.tsx); a preload never does. Storage that cannot be read is no reload: without the mark it could loop.
 * Offline, or with no answer from the server (a restart), nothing is taken and nothing is spent: the tab, its voice and whatever
 * is open in it stay, and the failure's card has its own Reload. `stillWaiting` is asked when the answer is in: a member who
 * has moved on keeps the page they moved to. Never rejects.
 */
export async function recoverFromChunkFailure(stillWaiting: () => boolean): Promise<void> {
    if (!unspentMark() || !(await serverAnswers()) || !stillWaiting()) return;
    const key = unspentMark();
    if (!key) return;
    try {
        sessionStorage.setItem(key, '1');
    } catch {
        return;
    }
    (window as unknown as Tab).__chunkErrorRecovery = true;
    // A changed address, not a same-href reload: a stale service worker still controlling the page matches '/' exactly and
    // would serve the same purged chunk again. pwa-init.js strips '_r' on the next boot.
    try {
        const u = new URL(window.location.href);
        u.searchParams.set('_r', Date.now().toString(36));
        window.location.replace(u.toString());
    } catch {
        window.location.reload();
    }
}
