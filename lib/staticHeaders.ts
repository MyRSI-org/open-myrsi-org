// The headers express.static puts on a file it serves from the Vite build (server.ts). Kept here so they can be checked without
// booting the server, which serves nothing when no build is on disk.
import path from 'node:path';
import type { ServerResponse } from 'node:http';

/**
 * Builds express.static's `setHeaders` for `distPath`. HTML is never kept by a cache (a deploy's new chunks), hashed assets are
 * kept for a year, anything else an hour. A file served from `media/` (the platform's own rank icons, sounds and pictures) is
 * readable from any origin (ACAO `*`, CORP cross-origin) so an org's subdomain can load it: set here, on the file actually
 * served, never on the path, so a `/media/...` address that matches no file and falls through to the page carries the page's
 * own same-site headers.
 */
export function staticFileHeaders(distPath: string): (res: ServerResponse, filePath: string) => void {
    const mediaDir = path.join(path.resolve(distPath), 'media') + path.sep;
    return (res, filePath) => {
        if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('CDN-Cache-Control', 'no-store');
            res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
        } else if (filePath.includes('assets')) {
            // Hashed assets (JS/CSS) are content-addressed: safe to cache indefinitely, so Cloudflare's edge keeps them.
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
            // Non-hashed static files (icon.svg, media, etc.): a short-lived cache, so Cloudflare never keeps a stale one for long.
            res.setHeader('Cache-Control', 'public, max-age=3600');
        }
        if (path.resolve(filePath).startsWith(mediaDir)) {
            res.setHeader('Access-Control-Allow-Origin', '*');
            // Intentionally world-readable cross-origin, so the global same-site CORP default is relaxed to match.
            res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        }
    };
}
