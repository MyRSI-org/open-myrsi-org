// Shared detector for stale-chunk / module-preload failures after a redeploy.
//
// These are NOT real crashes — the user is simply running an old build whose lazy
// chunks were purged by the new deploy. Both ErrorBoundary components use this to
// show a calm "update was deployed — reload" card instead of the alarming red
// error screen. Patterns mirror the ones pwa-init.js and index.tsx already key on
// for stale-chunk recovery, so the three stay consistent.
const CHUNK_ERROR_RE = /Failed to fetch dynamically imported module|error loading dynamically imported module|ChunkLoadError|Loading chunk|Unable to preload (?:CSS|module)|Importing a module script failed/i;

export function isChunkLoadError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const err = error as { name?: string; message?: string };
    return err.name === 'ChunkLoadError' || CHUNK_ERROR_RE.test(err.message || '');
}
