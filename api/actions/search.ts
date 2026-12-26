// =============================================================================
// `search:global`. A member finds any record they may read, every kind through its own gates; search has no permission
// of its own.
// =============================================================================
// The dispatcher has already held the session, the org, the Client role id (`search:` is in CLIENT_DENIED_NAMESPACES), the
// tenant context and the lock (a read: LOCK_EXEMPT_ACTIONS). Here: the payload, refused in words when it is anything but
// `{ q, kinds?, ended?, zone? }` or `{ recheck }` alone; the rate (60 a minute per org and member, a 429 in words with one audit record
// and no term); then the fan-out (lib/db/search/run.ts) or the recents' re-check (lib/db/search/recheck.ts: at most eight
// `{ kind, id }`, each id shape-checked for its kind, each kind through its own gates by id). The term rides this POST body
// only: it is in no log, audit or error.

import { BadRequest } from './badRequest.js';
import { RenderableDenial } from '../../lib/errors.js';
import { searchLimiter } from '../../lib/authRateLimit.js';
import { isReadableZone, parseSearchQuery } from '../../lib/search/parseQuery.js';
import { isSearchKind, parseRecheck, SEARCH_KINDS, type SearchAnswer, type SearchKind, type SearchRecheckAnswer } from '../../lib/search/kinds.js';
import { runSearch } from '../../lib/db/search/run.js';
import { runRecheck } from '../../lib/db/search/recheck.js';
import type { SearchGateMaps } from '../../lib/db/search/gates.js';
import type { User } from '../../types.js';

export const SEARCH_RATE_LIMITED_WORDS = 'Too many searches in a minute. Wait a moment, then search again.';
export const SEARCH_PAYLOAD_WORDS = 'This search could not be read. Reload and search again.';
export const SEARCH_KINDS_WORDS = 'Choose what to search from the list.';

/** What the payload may hold: the fields the page and Jump to send, and the three the dispatcher writes. */
const PAYLOAD_KEYS: ReadonlySet<string> = new Set(['q', 'kinds', 'ended', 'zone', 'recheck', 'user', 'userId', 'organizationId']);

/**
 * The maps the two front doors gate by, read where they live, never copied: the subset maps from api/query.ts and the
 * action maps from api/services.ts. Both are read at call time: services imports this file, so a static import of it
 * would be a cycle at load, and api/query.ts (which imports no api module, so no cycle) stays out of every module graph
 * that loads the dispatcher.
 */
export async function liveGateMaps(): Promise<SearchGateMaps> {
    const [services, query] = await Promise.all([import('../services.js'), import('../query.js')]);
    return {
        subsetPermission: query.SUBSET_REQUIRED_PERMISSION,
        subsetFeature: query.SUBSET_REQUIRED_FEATURE,
        subsetDeniedToClients: query.SUBSET_DENIED_TO_CLIENTS,
        actionPermission: services.fullPermissionMap,
        optionalNamespaces: services.OPTIONAL_FEATURE_NAMESPACES,
        clientDeniedNamespaces: services.CLIENT_DENIED_NAMESPACES,
        clientDeniedActions: services.CLIENT_DENIED_ACTIONS,
        clientAllowedActions: services.CLIENT_PEOPLE_OPS_ACTIONS,
    };
}

/** The kinds asked: absent for every kind, else one or more distinct kinds, at most SEARCH_KINDS.length. */
function kindsOf(raw: unknown): SearchKind[] | null {
    if (raw === undefined) return null;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > SEARCH_KINDS.length || !raw.every(isSearchKind) || new Set(raw).size !== raw.length) {
        throw new BadRequest(SEARCH_KINDS_WORDS);
    }
    return raw;
}

interface SearchPayload {
    q?: unknown;
    kinds?: unknown;
    ended?: unknown;
    /** The viewer's IANA zone, for the date words (`march`, `last week`); else their stored zone, else UTC. */
    zone?: unknown;
    recheck?: unknown;
    user?: User;
    userId?: number;
    organizationId?: string;
}

export const searchActions = {
    'search:global': async (payload: SearchPayload): Promise<SearchAnswer | SearchRecheckAnswer> => {
        const { q, kinds, ended, zone, recheck, user, organizationId } = payload;
        if (!organizationId) throw new Error('search:global: organizationId is required');
        if (!user || typeof user.id !== 'number') throw new Error('search:global: the viewer is required');
        if (Object.keys(payload).some((k) => !PAYLOAD_KEYS.has(k))) throw new BadRequest(SEARCH_PAYLOAD_WORDS);
        if (recheck !== undefined) {
            // The re-check asks by id alone: a term, a kind list or the orders' switch beside it is not a payload of ours.
            if (q !== undefined || kinds !== undefined || ended !== undefined || zone !== undefined) throw new BadRequest(SEARCH_PAYLOAD_WORDS);
            const items = parseRecheck(recheck);
            if (!items.ok) throw new BadRequest(items.problem);
            limit(organizationId, user.id);
            return runRecheck({ organizationId, viewer: user, items: items.items, maps: await liveGateMaps() });
        }
        if (ended !== undefined && typeof ended !== 'boolean') throw new BadRequest(SEARCH_PAYLOAD_WORDS);
        const asked = kindsOf(kinds);
        if (zone !== undefined && !isReadableZone(zone)) throw new BadRequest(SEARCH_PAYLOAD_WORDS);
        // The server parses the term itself, in the zone the browser named (else the member's own), never trusting a preview.
        const parsed = parseSearchQuery(q, { zone: typeof zone === 'string' ? zone : user.timezone ?? null });
        if (!parsed.ok) throw new BadRequest(parsed.problem);
        limit(organizationId, user.id);
        return runSearch({ organizationId, viewer: user, query: parsed.query, kinds: asked, ended: ended === true, maps: await liveGateMaps() });
    },
};

/** Every well-formed call counts, a search or a re-check, whatever it finds: the limit says nothing about the records. */
function limit(organizationId: string, userId: number): void {
    const gate = searchLimiter.check(`${organizationId}:${userId}`);
    if (gate.ok) return;
    throw new RenderableDenial(SEARCH_RATE_LIMITED_WORDS, {
        auditEvent: 'ratelimit.search.exceeded',
        outcome: 'rate_limited',
        clientCode: 'SEARCH_RATE_LIMITED',
        httpStatus: 429,
        fields: { organizationId, userId },
        data: { retryAfter: gate.retryAfter },
    });
}
