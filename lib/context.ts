import type { Request } from 'express';
import { supabase } from './db/common.js';
import { orgFeaturesSeedMark, seedOrgFeatures } from './db/orgFeaturesCache.js';
import { seedOrgEnforcement } from './db/orgEnforcementCache.js';
import { orgEnforcementFromRow, type OrgEnforcement } from './db/organizations.js';
import { ORG_ENFORCEMENT_COLS, type OrgEnforcementRow } from './db/orgEnforcementCols.js';
import { readsFailFast } from './fastFailReads.js';
import { log as baseLog } from './log.js';
import { platformHostOf, tenantLabelOf } from './platformHost.js';
import { RESERVED_SUBDOMAINS } from './subdomain.js';
import { requestHostOf } from './requestHost.js';
import { THE_ORG_ID } from './installation.js';

const log = baseLog.child({ module: 'context' });

export interface RequestContext {
    type: 'LANDING' | 'PORTAL' | 'TENANT' | 'API' | 'UNKNOWN';
    organizationId?: string;
    slug?: string;
    ownerId?: string; // For super-admin logic
    isPlatformAdmin?: boolean; // For "manage" context
    suspended?: boolean; // org subscription suspended/deleted — block public-facing rendering (e.g. SSR public page)
    /**
     * The org lookup FAILED: could not tell, never "no such org". Rides an UNKNOWN context, so a reader that does not ask still
     * fails closed; the dispatcher and the reads answer it 503 in words (ORG_UNREADABLE_WORDS), never not-found.
     */
    unreadable?: boolean;
}

/** What a request to an org whose lookup failed is told (503, code ORG_UNREADABLE): the org may well exist. */
export const ORG_UNREADABLE_WORDS = 'MyRSI could not reach this organisation just now. Try again in a moment.';
/** A failed lookup is kept this long only (a miss 30 s): long enough to spare a struggling database a flood, short enough to clear. */
const ORG_UNREADABLE_TTL_MS = 5_000;
const ORG_UNREADABLE = Symbol('org lookup failed');

// resolveContext runs on (nearly) every request and previously hit the DB for the
// org-by-slug lookup each time, keyed on the attacker-controllable Host — a DB-load
// amplifier under request floods. Cache the lookup for a short TTL, keyed by the
// EXACT subdomain (so no cross-tenant confusion is possible: key=subdomain ->
// value=that subdomain's org). Both hits and misses are cached; a newly-created or
// just-suspended org is therefore at most TTL stale, which is acceptable.
interface CachedOrg { id: string; slug: string | null; owner_id: string; subscription_status: string | null; suspended_at: string | null; }
const ORG_CACHE_TTL_MS = 30_000;
const ORG_CACHE_MAX = 2_000;
const orgBySlugCache = new Map<string, { value: CachedOrg | null | typeof ORG_UNREADABLE; expires: number }>();

async function lookupOrgBySlug(subdomain: string): Promise<CachedOrg | null | typeof ORG_UNREADABLE> {
    const now = Date.now();
    const hit = orgBySlugCache.get(subdomain);
    if (hit && hit.expires > now) return hit.value;

    // suspended_at is the operator-set org suspension. It rides this lookup so the boot / SSR / public / upload paths learn it
    // from the context they already resolve, with no second read. suspension_reason is deliberately NOT selected: it is
    // owner-only portal data and must never be on a tenant path. `features` (the module switches) rides it too, for the features
    // cache alone (seedOrgFeatures, lib/db/orgFeaturesCache.ts): a cold request reads the org row once. It is never kept here
    // nor put on the context. The mark is taken before the read, so a switch written while it is out puts nothing back. The
    // enforcement verdict's other columns (over_cap_grace_until, member_count, pricing_tier) ride it too, for the verdict's
    // cache alone (seedOrgEnforcement, lib/db/orgEnforcementCache.ts): held only when it can be judged with no read (the tier's
    // cap already cached, the stored count present), so the request's enforcement gate reads no second org row. The verdict is
    // never computed here otherwise (no pricing_tiers read on a path unauthenticated requests share), and the columns are never
    // kept here nor put on the context. Its mark is the features' (both are the cache's mark, taken before the read).
    const featuresMark = orgFeaturesSeedMark();
    let featuresRead = true;
    let { data: org, error } = await supabase
        .from('organizations')
        .select('id, slug, owner_id, subscription_status, suspended_at, features, over_cap_grace_until, member_count, pricing_tier')
        .eq('id', THE_ORG_ID)
        .single();

    // DEPLOY-ORDER SAFETY NET. A total outage that looks like mass deletion. Retry
    // without the new column: no org can be suspended before the column exists, so
    // `suspended_at: null` is the truth, not a fail-open. Logged as an error every time
    // so the missing migration cannot go unnoticed.
    if (error && error.code === '42703') {
        log.error('organizations.suspended_at is missing — run v16-upgrade.sql (org suspension is NOT enforced until then)', { subdomain });
        const legacy = await supabase
            .from('organizations')
            .select('id, slug, owner_id, subscription_status')
            .eq('id', THE_ORG_ID)
            .single();
        org = legacy.data ? { ...legacy.data, suspended_at: null, features: null, over_cap_grace_until: null, member_count: null, pricing_tier: null } : null;
        error = legacy.error;
        featuresRead = false;
    }

    // A REAL read error (anything but PGRST116 "no rows") is "could not tell": kept for ORG_UNREADABLE_TTL_MS and
    // answered 503 in words, never read as "org not found". Logged with its code alone.
    const failed = !!error && error.code !== 'PGRST116';
    if (failed) log.error('org-by-slug lookup failed', { subdomain, code: error?.code ?? null });
    const value: CachedOrg | null | typeof ORG_UNREADABLE = failed
        ? ORG_UNREADABLE
        : (error || !org)
            ? null
            : { id: org.id, slug: org.slug ?? null, owner_id: org.owner_id, subscription_status: org.subscription_status ?? null, suspended_at: org.suspended_at ?? null };
    if (featuresRead && value !== ORG_UNREADABLE && value && org && Object.hasOwn(org, 'features')) seedOrgFeatures(value.id, org.features, featuresMark);
    if (featuresRead && value !== ORG_UNREADABLE && value && org && Object.hasOwn(org, 'pricing_tier')) {
        seedOrgEnforcement(value.id, {
            suspended_at: org.suspended_at ?? null, over_cap_grace_until: org.over_cap_grace_until ?? null,
            member_count: org.member_count ?? null, pricing_tier: org.pricing_tier ?? null,
        }, featuresMark);
    }

    // A lookup asked once (a fast-fail scope: the boot) that failed is this request's answer alone. Cached, it would answer
    // every other door of this org on this server for 5 s without the read and retries those doors still make (verify MEDIUM).
    if (value === ORG_UNREADABLE && readsFailFast()) return value;

    // Bounded: evict the oldest entry (insertion order) when full and this is a new key.
    if (orgBySlugCache.size >= ORG_CACHE_MAX && !orgBySlugCache.has(subdomain)) {
        const oldest = orgBySlugCache.keys().next().value;
        if (oldest !== undefined) orgBySlugCache.delete(oldest);
    }
    orgBySlugCache.set(subdomain, { value, expires: now + (value === ORG_UNREADABLE ? ORG_UNREADABLE_TTL_MS : ORG_CACHE_TTL_MS) });
    return value;
}

/**
 * Open up: a lookup that failed in the close is cached as a miss, and would read as "not found" after it for up to 30 s. The
 * misses go, so the reloading tabs read the org again; found orgs stay cached.
 */
export function dropOrgContextMisses(): void {
    for (const [slug, entry] of orgBySlugCache) if (entry.value === null || entry.value === ORG_UNREADABLE) orgBySlugCache.delete(slug);
}

/** Test-only: clear the org-by-slug cache so cases don't bleed into each other. */
export function _resetOrgContextCache(): void {
    orgBySlugCache.clear();
}

export async function resolveContext(req: Request): Promise<RequestContext> {
    const host = requestHostOf(req);
    if (!host) {
        return { type: 'UNKNOWN' };
    }

    // The root domain and the portal: lib/platformHost.ts, shared with the closed boot, which answers before any read.
    const platformHost = platformHostOf(host);
    if (platformHost) return { type: platformHost };

    // One label under the platform's own domain (or localhost); any other host is nobody's, and nothing is read for it.
    const subdomain = tenantLabelOf(host);
    if (!subdomain) {
        return { type: 'UNKNOWN' };
    }

    // Check reserved
    if (RESERVED_SUBDOMAINS.includes(subdomain)) {
        // If it was 'manage' we surely caught it above, but if it's 'admin' or 'api'...
        return { type: 'UNKNOWN' };
    }

    // Check DB for Organization (short-TTL cached, keyed by exact subdomain)
    const org = await lookupOrgBySlug(subdomain);

    if (org === ORG_UNREADABLE) {
        return { type: 'UNKNOWN', slug: subdomain, unreadable: true };
    }
    if (!org) {
        return { type: 'UNKNOWN', slug: subdomain };
    }

    return tenantContextOf(org, org.slug ?? subdomain);
}

function tenantContextOf(org: CachedOrg, slug: string | undefined): RequestContext {
    // Check Subscription Status (Optimization: do this here or inside service?) The
    // subscription_status branch is VESTIGIAL — no write path sets 'suspended' or 'deleted' on
    // that column (the Stripe reconciler owns it and only ever writes active / incomplete /
    // trialing / pending_deletion / canceled) — but it is kept so a value that does appear
    // there still fails closed. The REAL org suspension is organizations.suspended_at, checked
    // beside it.
    if (org.suspended_at != null || org.subscription_status === 'suspended' || org.subscription_status === 'deleted') {
        // Return the Org ID but flag it suspended so public-facing render paths
        // (e.g. the SSR public page + its Login-Screen announcements) block it.
        return { type: 'TENANT', organizationId: org.id, ownerId: org.owner_id, slug, suspended: true };
    }

    return { type: 'TENANT', organizationId: org.id, ownerId: org.owner_id, slug };
}

/**
 * contextForOrg's own columns: the context, as lookupOrgBySlug reads it, by the org's id. Its `suspended_at` comes from
 * ORG_ENFORCEMENT_COLS, read beside these: a column is named once in a select (ORG_SELECT_COLS).
 */
const ORG_CONTEXT_COLS = 'id, slug, owner_id, subscription_status';
/** The one select of the org row: the context's columns and the enforcement verdict's, each named once. */
export const ORG_SELECT_COLS = `${ORG_CONTEXT_COLS}, ${ORG_ENFORCEMENT_COLS}`;

/** The org row read once for the context and its enforcement (ORG_ENFORCEMENT_COLS beside the context's own columns). */
type OrgContextRow = { id: string; slug: string | null; owner_id: string; subscription_status: string | null } & OrgEnforcementRow;

async function readOrgContextRow(organizationId: string, caller: string): Promise<OrgContextRow | null> {
    const { data, error } = await supabase
        .from('organizations')
        .select(ORG_SELECT_COLS)
        .eq('id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`${caller}: ${error.code ?? 'read failed'}`);
    return (data as OrgContextRow | null) ?? null;
}

const contextOfRow = (row: OrgContextRow): RequestContext => tenantContextOf(
    { id: row.id, slug: row.slug, owner_id: row.owner_id, subscription_status: row.subscription_status ?? null, suspended_at: row.suspended_at ?? null },
    row.slug ?? undefined,
);

/**
 * The same RequestContext from the org's id, for a caller with no Host of the org's (the Discord bot's route, whose URL names the org and whose signature
 * proves the application). Read fresh, never cached: a command is rare, and a suspension lands on the next one. No org answers UNKNOWN; a failed read
 * throws, so its caller refuses and can never read it as "not suspended".
 */
export async function contextForOrg(organizationId: string): Promise<RequestContext> {
    if (!organizationId) throw new Error('contextForOrg: organizationId is required');
    const row = await readOrgContextRow(organizationId, 'contextForOrg');
    return row ? contextOfRow(row) : { type: 'UNKNOWN' };
}

/**
 * contextForOrg and the org's enforcement verdict from ONE read of its row (the live minute pass, lib/live/recheck.ts): the
 * verdict is orgEnforcementFromRow, getOrgEnforcement's own rule, over the row just read, so it is never staler than that
 * read's 15 s cache and never shared with it (nothing is cached here). A failed read throws, as contextForOrg does.
 * `enforcement` is judged where getOrgEnforcement's verdict was, when a gate first asks (once, then the same answer): it
 * rejects when the tier's cap cannot be read, or for an org with no row, so each member's admission answers 503 and holds
 * as before.
 */
export async function contextAndEnforcementForOrg(organizationId: string): Promise<{ ctx: RequestContext; enforcement: () => Promise<OrgEnforcement> }> {
    if (!organizationId) throw new Error('contextAndEnforcementForOrg: organizationId is required');
    const row = await readOrgContextRow(organizationId, 'contextAndEnforcementForOrg');
    let verdict: Promise<OrgEnforcement> | null = null;
    const enforcement = (): Promise<OrgEnforcement> => {
        verdict ??= row
            ? orgEnforcementFromRow(organizationId, row)
            : Promise.reject(new Error('contextAndEnforcementForOrg: organization not found'));
        return verdict;
    };
    return { ctx: row ? contextOfRow(row) : { type: 'UNKNOWN' }, enforcement };
}
