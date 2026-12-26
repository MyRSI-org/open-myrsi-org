// The unauthenticated surfaces' per-process caches, keyed here so every writer that changes what they show can drop them
// without importing the readers (lib/db/system.ts re-exports publicPageCacheKey; lib/db/alliances/profile.ts and
// system.ts both invalidate). Import-light on purpose: system.ts and profile.ts each import it, neither imports the other.

import { cache } from '../cache.js';
import { supabase } from '../supabaseServer.js';

export const publicPageCacheKey = (organizationId: string) => `public_page:${organizationId}`;
/**
 * The featured testimonial ids the projection was built from, held beside it (the same build, TTL and generation guard)
 * and dropped with it, so `resource=testimonials` reads no settings on a held page. Never on the wire: the projection
 * carries no ids (api/public.ts reads them server-side only).
 */
export const publicPageFeaturedKey = (organizationId: string) => `public_page_featured:${organizationId}`;

//   - `document_settings:<orgId>`: the three settings keys the tenant document's meta tags are built from (api/index.ts), 30 s,
//     dropped by every writer of one of them (every Branding write through afterBrandingWrite, lib/db/brandIdentity.ts, and the
//     reset).

// The page's generation on this process, bumped by invalidatePublicPage: a build that began before a write which drops the page
// (its reads may predate the write) is served to whoever asked for it but never cached, so the drop holds (getPublicPageCached).
let publicPageGenerationNow = 0;

/** The public page's generation on this process: a build caches its result only if this has not moved meanwhile. */
export function publicPageGeneration(): number {
    return publicPageGenerationNow;
}

/** Drop one org's cached public page, and keep a build already running from putting it back. */
export function invalidatePublicPage(organizationId: string): void {
    publicPageGenerationNow += 1;
    cache.invalidate(publicPageCacheKey(organizationId));
    cache.invalidate(publicPageFeaturedKey(organizationId));
}

/** The tenant document's settings: name, logo and colour on a page nobody has signed in to yet. */
export const DOCUMENT_SETTINGS_TTL_MS = 30_000;
export const documentSettingsCacheKey = (organizationId: string) => `document_settings:${organizationId}`;

// Bumped by every drop, as the page's generation is: a read that began before a save answers its own document and is never held.
let documentSettingsGenerationNow = 0;

/** The document settings' generation on this process: a read is held only if this has not moved meanwhile. */
export function documentSettingsGeneration(): number {
    return documentSettingsGenerationNow;
}

/** Drop one org's held document settings (its name, logo, Open Graph words or theme were just saved). */
export function dropDocumentSettings(organizationId: string): void {
    documentSettingsGenerationNow += 1;
    cache.invalidate(documentSettingsCacheKey(organizationId));
}

/** The settings the document's meta tags, splash and theme, and the service worker's name, icon and ground, are built from, by key. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each reader picks its own fields off these blobs, as it always did
export type DocumentSettings = Record<string, any>;

/**
 * One org's document settings, held 30 s (every writer of a key drops them): the tenant document (api/index.ts) and the service
 * worker (api/sw.ts), which a page load asks for right after it, read the same three keys. A failed read is never held, and the
 * portal's and the landing's own rows (platform-level, no org) are never held either.
 */
export async function readDocumentSettings(organizationId: string | undefined): Promise<DocumentSettings> {
    const held = organizationId ? cache.get<DocumentSettings>(documentSettingsCacheKey(organizationId)) : undefined;
    if (held) return held;
    const generation = documentSettingsGeneration();
    // One row per key at most (the table's key is the org and the key), so the bound is the three keys.
    const query = supabase.from('settings').select('key, value').in('key', ['brandingConfig', 'openGraphConfig', 'themeConfig']).limit(3);
    // The portal's own rows: platform-level, no org.
    const { data, error } = await (organizationId ? query.eq('organization_id', organizationId) : query.is('organization_id', null));
    const settings = ((data ?? []) as Array<{ key: string; value: unknown }>).reduce<DocumentSettings>((acc, row) => ({ ...acc, [row.key]: row.value }), {});
    if (organizationId && !error && documentSettingsGeneration() === generation) {
        cache.set(documentSettingsCacheKey(organizationId), settings, DOCUMENT_SETTINGS_TTL_MS);
    }
    return settings;
}

export const PUBLIC_ORGS_CACHE_PREFIX = 'public_orgs:';
export const PUBLIC_ORGS_CACHE_TTL_MS = 60_000;
export const publicOrgsCacheKey = (variant: string) => `${PUBLIC_ORGS_CACHE_PREFIX}${variant}`;

// Bumped by every invalidation: a snapshot built across a ladder write (its reads began before the write landed) is
// served to the callers that asked for it but never cached, so a step down still leaves at once on this process.
let publicOrgsGenerationNow = 0;

/** The /orgs snapshot's generation on this process: a build caches its result only if this has not moved meanwhile. */
export function publicOrgsGeneration(): number {
    return publicOrgsGenerationNow;
}

/** Drop every cached /orgs listing on this process. */
export function invalidatePublicOrgs(): void {
    publicOrgsGenerationNow += 1;
    cache.invalidatePrefix(PUBLIC_ORGS_CACHE_PREFIX);
}

// --- The manifest ---------------------------------------------------------------------------------------------------
// /api/manifest is UNAUTHENTICATED and fetched by every page load's <link rel="manifest"> plus every PWA install/update
// check, and each miss costs two DB round-trips (slug/host -> org, then the settings read). api/query.ts handleManifest
// memoises the BUILT manifest for a short TTL, keyed by the exact resolution INPUT (the validated ?slug when present, else
// the Host header resolveContext keys on), so a hit can never serve one tenant's branding under another tenant's key. The TTL
// matches the `s-maxage=60` the response advertises to the edge. Bounded and oldest-evicting so a caller varying ?slug cannot
// grow it. Each entry keeps the org it was built for, so a Branding save drops that org's entries at once (dropManifest).

export const MANIFEST_CACHE_TTL_MS = 60_000;
export const MANIFEST_CACHE_MAX = 500;
const manifestCache = new Map<string, { body: unknown; expires: number; orgId: string | null }>();

// Bumped by every drop: a manifest built across a Branding save is served to whoever asked but never kept.
let manifestGenerationNow = 0;

/** The manifest cache's generation on this process: a build is kept only if this has not moved meanwhile. */
export function manifestGeneration(): number {
    return manifestGenerationNow;
}

/** A kept manifest for this key, while it is fresh. */
export function heldManifest(key: string, now: number): unknown | undefined {
    const held = manifestCache.get(key);
    return held && held.expires > now ? held.body : undefined;
}

/** Keep a built manifest for its key, for the org it was built for (null: the platform's own). */
export function cacheManifest(key: string, body: unknown, now: number, orgId: string | null): void {
    if (manifestCache.size >= MANIFEST_CACHE_MAX && !manifestCache.has(key)) {
        const oldest = manifestCache.keys().next().value;
        if (oldest !== undefined) manifestCache.delete(oldest);
    }
    manifestCache.set(key, { body, expires: now + MANIFEST_CACHE_TTL_MS, orgId });
}

/** Drop every kept manifest built for this org (at most MANIFEST_CACHE_MAX entries, one pass). Other orgs' stay. */
export function dropManifest(organizationId: string): void {
    manifestGenerationNow += 1;
    for (const [key, entry] of manifestCache) {
        if (entry.orgId === organizationId) manifestCache.delete(key);
    }
}

/** Test-only: drop every kept manifest so cases don't bleed into each other. */
export function _resetManifestCache(): void {
    manifestCache.clear();
}
