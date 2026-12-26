// The host a request is on, for every door that asks: the same-origin check, the manifest's and the service worker's caches, and links.
import type { IncomingHttpHeaders } from 'node:http';

/**
 * The Host header, as a proxy in front passes it on. X-Forwarded-Host is never read: any client can send one, and it would let a
 * visitor fill a cache that is kept by host, or pass a same-origin check, under a name that is not the site's.
 */
export function requestHostOf(req: { headers: IncomingHttpHeaders }): string {
    const host: string | string[] | undefined = req.headers.host;
    return (Array.isArray(host) ? host[0] : host) ?? '';
}

/** The request's host as a cache key: lower case, no port. */
export function requestHostKey(req: { headers: IncomingHttpHeaders }): string {
    return requestHostOf(req).split(':')[0].toLowerCase();
}
