import { Request, Response } from 'express';
import * as pub from '../lib/db/public.js';
import { THE_ORG_LABEL } from '../lib/installation.js';
import { PUBLIC_PAGE_CACHE_TTL_MS } from '../lib/db/system.js';
import { publicPurposeAnswersWork } from '../types.js';
import { log as baseLog } from '../lib/log.js';

const log = baseLog.child({ module: 'api.public' });

// --- Simple in-memory TTL cache for unauth public endpoints ---
// Keyed by resource+slug/orgId. No eviction beyond TTL + a soft max size cap.
type CacheEntry = { value: any; expiresAt: number };
const cache = new Map<string, CacheEntry>();
const MAX_CACHE_ENTRIES = 500;

function getCached<T>(key: string): T | null {
    const hit = cache.get(key);
    if (!hit) return null;
    if (hit.expiresAt < Date.now()) {
        cache.delete(key);
        return null;
    }
    return hit.value as T;
}

function setCached(key: string, value: any, ttlMs: number) {
    if (cache.size >= MAX_CACHE_ENTRIES) {
        // Soft cap: drop the oldest quarter when full. Cheap approximation of LRU.
        const toDelete = Math.floor(MAX_CACHE_ENTRIES / 4);
        const keys = cache.keys();
        for (let i = 0; i < toDelete; i++) {
            const next = keys.next();
            if (next.done) break;
            cache.delete(next.value);
        }
    }
    cache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

// Unified 404 response — identical body/status regardless of root cause to
// prevent slug or config-state enumeration.
function notFound(res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).json({ error: 'not_found' });
}

/**
 * A 200 with a public max-age — or, at 0, `no-store`: a body the browser must never keep
 * (the OFF projection below; the offline section). `public, max-age=0` would still let a
 * shared cache revalidate-and-serve, which is not "do not keep it".
 */
function sendJson(res: Response, body: any, maxAgeSeconds: number) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', maxAgeSeconds > 0 ? `public, max-age=${maxAgeSeconds}` : 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).json(body);
}

/**
 * The ON page's HTTP max-age, in seconds — exactly the projection cache's TTL, so a browser
 * never holds the page longer than the origin would have. The projection itself comes through
 * `pub.getPublicPageCached` — the ONE org-keyed cached loader the SSR injection reads too
 * (api/index.ts), invalidated by `updatePublicPageConfig` on every save.
 */
export const PUBLIC_PAGE_MAX_AGE_S = Math.round(PUBLIC_PAGE_CACHE_TTL_MS / 1000);

export default async function publicHandler(req: Request, res: Response) {
    if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });

    const resource = typeof req.query.resource === 'string' ? req.query.resource : '';

    // One organisation: the short name in the address is not looked at.
    const slug = THE_ORG_LABEL;

    try {
        switch (resource) {
            case 'page': {
                // The page OFF is no longer a 404 — it is the OFF projection (the band, the hero, the
                // notices). Only an unresolvable / suspended org is not found. The OFF projection
                // goes out `no-store`, as the page-off 404 it replaced did: the moment the admin
                // turns the page ON the next fetch must show it, and an OFF body the browser held for
                // its max-age would say otherwise. The ON page keeps `max-age=60` — the projection
                // cache's own TTL, and no longer.
                const page = await pub.getPublicPageCached(slug);
                if (!page) return notFound(res);
                return sendJson(res, page.page, page.page.enabled === true ? PUBLIC_PAGE_MAX_AGE_S : 0);
            }
            case 'stats': {
                // The lazy sections exist only where the org PUBLISHES them: page on + module on.
                // The OFF projection has no `modules`, so the `enabled` narrowing is the gate.
                const page = await pub.getPublicPageCached(slug);
                if (!page || page.page.enabled !== true || !page.page.modules.stats) return notFound(res);
                const orgId = page.orgId;
                const cacheKey = `stats:${orgId}`;
                const cached = getCached<any>(cacheKey);
                if (cached) return sendJson(res, cached, 300);
                const stats = await pub.getPublicStatsForOrg(orgId);
                setCached(cacheKey, stats, 5 * 60_000);
                return sendJson(res, stats, 300);
            }
            case 'testimonials': {
                // The purpose is a server boundary, not a UI hide: a recruiting or presence door
                // withholds WHAT CLIENTS SAY ("this org does not take outside work"), and so does
                // the wire. The same gate as the preview's inline rows.
                const page = await pub.getPublicPageCached(slug);
                if (!page || page.page.enabled !== true || !page.page.modules.testimonials || !publicPurposeAnswersWork(page.page.purpose)) return notFound(res);
                const orgId = page.orgId;
                // Need featuredTestimonialIds — NOT in the redacted page payload. The ids the held projection's build
                // read, held beside it server-side (dropped with it on every save); a page held without them reads the
                // raw config here (server-side only), as before.
                let featured = page.featured;
                if (!featured) {
                    const { getPublicSettings } = await import('../lib/db/system.js');
                    featured = pub.featuredTestimonialIdsOf((await getPublicSettings(orgId)).publicPageConfig);
                }
                // Empty featured set is not an error — return an empty list (200) so
                // the client hides the card cleanly instead of treating a 404 as a fault.
                if (featured.length === 0) return sendJson(res, { items: [] }, 120);
                const cacheKey = `testimonials:${orgId}:${featured.join(',')}`;
                const cached = getCached<any>(cacheKey);
                if (cached) return sendJson(res, cached, 120);
                const items = await pub.getPublicFeaturedTestimonials(orgId, featured);
                const body = { items };
                setCached(cacheKey, body, 2 * 60_000);
                return sendJson(res, body, 120);
            }
            case 'services': {
                // As above: SERVICES only where the purpose answers work.
                const page = await pub.getPublicPageCached(slug);
                if (!page || page.page.enabled !== true || !page.page.modules.services || !publicPurposeAnswersWork(page.page.purpose)) return notFound(res);
                const orgId = page.orgId;
                const cacheKey = `services:${orgId}`;
                const cached = getCached<any>(cacheKey);
                if (cached) return sendJson(res, cached, 600);
                const items = await pub.getPublicServicesForOrg(orgId);
                const body = { items };
                setCached(cacheKey, body, 10 * 60_000);
                return sendJson(res, body, 600);
            }
            default:
                return notFound(res);
        }
    } catch (e: any) {
        log.error('public handler error', { err: e });
        // Preserve 404-parity: even on unexpected errors, do not differentiate.
        return notFound(res);
    }
}


