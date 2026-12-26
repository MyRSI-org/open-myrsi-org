
import { supabase, handleSupabaseError } from '../supabaseServer.js';
import { cache, TTL } from '../cache.js';
import { log as baseLog } from '../log.js';
import { hasAnyStaffViewPerm } from '../staffPerms.js';
import { moduleOn, moduleSpec, switchOn } from '../modules.js';
import { invalidateNoticeOrgFacts } from './noticeFactsCache.js';
import { orgFeaturesKey, orgFeaturesOf } from './orgFeaturesCache.js';
import { shapeIntelBroadcast } from '../intelRealtime.js';
import { orgChannelTopic } from '../realtimeChannels.js';
import { publishOrgSignal, type OrgSignalAddressing } from './realtimePublish.js';
import { SHAPED_SIGNAL_EVENTS, readRequestFacts, shapeOperationSignal, type OperationSignalVerdict } from './opSignal.js';
import type { RequestReadFacts } from './requestScope.js';
import { governmentEnabledOf } from '../governmentSwitch.js';
import type { Tables } from './rows.js';
import { placeClientRole, placeSystemRoleSlots, type ClientUnplacedReason } from '../clientRolePlacement.js';

const log = baseLog.child({ module: 'db' });

export { supabase, handleSupabaseError };

/**
 * HELPER: Safe Table Fetch
 * Prevents 500 errors if the user hasn't run migrations yet for new features.
 */
/**
 * Phase 5a-2 channel split: staff-domain events ride `db-staff-{orgId}` — a
 * channel only clients holding at least one staff `*:view` perm join — while
 * baseline events (requests, users, duty, settings, org-wide alerts) stay on
 * `db-changes-{orgId}`, which every org member joins. Supabase bills broadcasts
 * per-recipient (N+1), so keeping Client-role sockets off the staff channel is
 * the primary quota lever.
 *
 * Routing is centralised HERE by event name so emit sites stay channel-
 * agnostic. MUST stay in sync with the client's STAFF_JOIN_PERMS + handler
 * split in contexts/DataCoreContext.tsx. Unknown/new events default to the
 * base channel: a wider audience but still org-scoped and id-only — fail-safe
 * on cost, never on confidentiality (the channel name is NOT a security
 * boundary; payload safety comes from id-only payloads + server-gated
 * fetch-backs on every channel).
 */
// Exported for the realtime-channel-parity test (tests/realtimeChannelParity.test.ts),
// which asserts these stay in lockstep with the client's STAFF_JOIN_PERMS + handler
// split in contexts/DataCoreContext.tsx and that every actual broadcastToOrg() emit
// is classified by exactly one channel side. Export-only — routing behaviour unchanged.
export const STAFF_EVENTS = new Set([
    'operation_update', 'operation_templates_changed', 'operation_alert',
    // `warrant_update` is retired (advisories are Intelligence's records): broadcastToOrg sends an emit of it as
    // `intel_update {}` (lib/intelRealtime.ts), and nothing emits or hears it. Both intel events are id-only.
    'intel_update', 'bulletin_update', 'hr_update',
    'wiki_update', 'government_update', 'fleet_update', 'alliance_update',
    'diplomacy_update', 'academy_update',
    // A place changed ({ placeId }). Staff-routed: Clients hold no place permission, and the
    // roles that reach places today do so through qm:view / warehouse:view, both staff-channel
    // join perms. A role granted org:places:* ALONE does not join the staff channel — recorded,
    // not widened here.
    'places_update',
    // A net changed ({ netKey }, null when the standing order moved). Id-only; the nets editor
    // refetches `comms_nets` (radio:manage). Staff-routed: Clients hold no comms permission. A write
    // that also changes radio_channels still emits reference_update (base) for main.radioChannels.
    // KNOWN GAP, recorded and not widened: radio:manage is in STAFF_VIEW_PERMS but not in the
    // client's STAFF_JOIN_PERMS, so a role holding radio:manage ALONE does not join the staff channel
    // and its open editor misses another manager's edit until it refetches.
    'comms_update',
    // A craft request or a registered blueprint changed ({ requestId } | { blueprintId }). Id-only; the receiver re-reads
    // through blueprint:list_* (scoped per viewer). Staff-routed: Clients never join this channel, so a Client's own
    // request is not live (its page says As of), and no Client socket carries the org's craft traffic.
    'blueprint_update',
    // v16 Events EA: an event posted, changed or cancelled ({ eventId }). Id-only; the tab re-reads `events` (operations:view).
    // Never on an answer (quota). Staff-routed beside operation_update: Clients reach no event.
    'event_update',
    // A responder put on or taken off a request: the staff streams, and the hub also hands it to the streams of the member it
    // names (lib/liveWire.ts STAFF_NAMED_EVENTS), so a responder holding request:accept alone keeps their own toast and no
    // other Client or off-staff member hears it.
    'responder_change',
    // A request raised ({ id } alone, lib/db/opSignal.ts): the request board's news. On the staff topic, and the hub hands it
    // to the request board's readers alone (lib/liveWire.ts REQUEST_BOARD_EVENTS, the admission's canReadRequestBoard verdict),
    // whatever their staff verdict: a responder holding request:accept alone hears it, a Client or a staff member off the board
    // never does. The toast and the list read the request back through the tab's own gated read, by its id.
    'new_request',
]);
// The singular 'finance:' prefix carried one event, 'finance:reset', retired with the finance reset. Every treasury
// signal is 'finances:*' (staff-routed below); a new one joins that prefix, never a base-channel default.
export const STAFF_EVENT_PREFIXES = ['warehouse:', 'finances:', 'qm:'];

export function isStaffEvent(event: string): boolean {
    return STAFF_EVENTS.has(event) || STAFF_EVENT_PREFIXES.some(p => event.startsWith(p));
}

/**
 * Sends an org signal to that org's live streams. Topic: 'db-changes-{orgId}'
 * (baseline) or 'db-staff-{orgId}' (staff-domain events, the routing table above),
 * the hub's keys. Fails closed on a missing orgId: the event is dropped + logged,
 * never fanned out to a global channel (that would deliver a tenant event to every
 * connected client across orgs). A falsy orgId is therefore treated as a bug to
 * surface.
 *
 * The topic comes from lib/realtimeChannels.ts and the signal leaves through
 * publishOrgSignal (lib/db/realtimePublish.ts), its only transport. The server
 * publishes nothing to Supabase Realtime.
 *
 * A request's own news (`request_update`, `request_delete`; lib/liveWire.ts REQUEST_ADDRESSED_EVENTS) is addressed by the
 * request's rows (opSignal.ts readRequestFacts, by the shaped id in this org), read at the publish and only when an open stream
 * needs them. `request_delete` alone takes `opts.requestFactsBeforeDelete`, the same read made before its row went; no other
 * event takes an addressee from its emitter. `operation_update` takes `opts.operationVerdict`, the funnel's after-write verdict
 * (opSignal.ts decideOperationSignal), honoured only when that module issued it for the same operation id.
 */
export function broadcastToOrg(
    orgId: string | number | undefined,
    event: string,
    payload: Record<string, unknown> = {},
    opts: { requestFactsBeforeDelete?: RequestReadFacts | null; operationVerdict?: OperationSignalVerdict } = {},
): Promise<void> {
    // Fail closed: a falsy orgId must NEVER fan a tenant event out to a global
    // channel (every connected client across orgs). Drop + log so the
    // missing-orgId mutation is surfaced as a bug rather than a cross-org broadcast.
    if (!orgId) {
        log.warn('broadcastToOrg skipped: missing orgId', { event });
        return Promise.resolve();
    }
    // An intel event leaves with its allowed fields alone (an opaque id, a kind), whatever its emitter passed, and the
    // retired `warrant_update` leaves as `intel_update {}` (lib/intelRealtime.ts shapeIntelBroadcast).
    const shaped = shapeIntelBroadcast(event, payload);
    const topic = orgChannelTopic(isStaffEvent(shaped.event) ? 'staff' : 'base', String(orgId));
    if (!topic) {
        log.warn('broadcastToOrg skipped: missing orgId', { event });
        return Promise.resolve();
    }
    // Security stage 3: an operation's signal names it only when it is open to this org, an alert names its alert alone and a
    // request's update its request alone, whatever the emitter passed (lib/db/opSignal.ts).
    if (SHAPED_SIGNAL_EVENTS.has(shaped.event)) {
        const out = shapeOperationSignal(shaped.event, shaped.payload, String(orgId), opts.operationVerdict);
        if (out instanceof Promise) return out.then((p) => publishOrgSignal(topic, shaped.event, p));
        return publishOrgSignal(topic, shaped.event, out, requestAddressingOf(shaped.event, out, String(orgId), opts));
    }
    return publishOrgSignal(topic, shaped.event, shaped.payload);
}

/**
 * How a shaped request signal is addressed (lib/db/realtimePublish.ts): `request_update` reads its request's rows at the publish;
 * `request_delete` hands on the rows its writer read before the delete (the row is gone after), or none (could not tell). Built
 * from the shaped id and the org alone. Undefined for any other event, and for a request signal naming no request.
 */
function requestAddressingOf(
    event: string,
    shaped: Record<string, unknown>,
    orgId: string,
    opts: { requestFactsBeforeDelete?: RequestReadFacts | null },
): OrgSignalAddressing | undefined {
    const requestId = shaped.requestId;
    if (typeof requestId !== 'string' && typeof requestId !== 'number') return undefined;
    if (event === 'request_update') return { requestFacts: () => readRequestFacts(orgId, requestId) };
    if (event === 'request_delete') {
        const before = opts.requestFactsBeforeDelete ?? null;
        return { requestFacts: async () => before };
    }
    return undefined;
}

/**
 * System Role Lookup — finds the 4 seeded roles.
 *
 * The CLIENT slot is placed by the seeder's flag alone (lib/clientRolePlacement.ts placeClientRole): the one is_system
 * role named Client, or a renamed system Client where the other three seeded names each sit on one of exactly four system
 * roles; never by id order, never a role an org can make, never the org's first role. Unplaced, `client` is undefined,
 * the reason is logged (once a minute per org), and every Client gate fails closed on it (placedClientRoleId null). The
 * Member, Dispatcher and Admin slots (placeSystemRoleSlots) go by name first in every shape, and by the seed order among
 * is_system roles (Client 1st, Member 2nd, Dispatcher 3rd, Admin 4th; every role for orgs that predate the is_system column)
 * only for a slot no role names, beside a placed Client; a slot is never the placed Client role, a role of another seeded
 * name or a role another slot holds, and while the Client cannot be placed it is only a role of the slot's own name
 * (undefined instead).
 */
export interface SystemRoles {
    client?: { id: number; name: string };
    member?: { id: number; name: string };
    dispatcher?: { id: number; name: string };
    admin?: { id: number; name: string };
}

export { seededClientRole } from '../clientRolePlacement.js';

/** When each org's unplaced Client was last logged: one line a minute per org, however many gates ask. */
const unplacedLoggedAt = new Map<string, number>();
const UNPLACED_LOG_EVERY_MS = 60_000;

function logClientUnplaced(organizationId: string, reason: ClientUnplacedReason | 'read_failed'): void {
    const now = Date.now();
    const last = unplacedLoggedAt.get(organizationId);
    if (last !== undefined && now - last < UNPLACED_LOG_EVERY_MS) return;
    if (unplacedLoggedAt.size > 5_000) unplacedLoggedAt.clear();
    unplacedLoggedAt.set(organizationId, now);
    log.warn('the Client role cannot be placed: every Client gate refuses in this org until it is repaired', { organizationId, reason });
}

/**
 * The roles read in flight per org, with the cache key's generation it began at (lib/cache.ts): callers that ask together on a
 * cold cache share one, dropped when it settles. A read begun before an invalidate (a flag written, a Client role recreated)
 * is joined by nobody who asks after it, and never caches its answer.
 */
const systemRolesInFlight = new Map<string, { generation: number; read: Promise<SystemRoles> }>();

export async function getSystemRoles(organizationId: string): Promise<SystemRoles> {
    const cacheKey = `system_roles:${organizationId}`;
    const cached = cache.get<SystemRoles>(cacheKey);
    if (cached) return cached;
    // One read at a time per org (a boot's parallel reads, the dispatcher and the query gate ask together). What is cached and
    // when is readSystemRoles' alone; a read that failed, or a Client that cannot be placed, is read again by the next call.
    // Only a read begun since the key's last invalidate is joined: an older one may hold the roles from before a write.
    const generation = cache.generation(cacheKey);
    const running = systemRolesInFlight.get(organizationId);
    if (running && running.generation === generation) return running.read;
    const read = readSystemRoles(organizationId, cacheKey, generation).finally(() => {
        if (systemRolesInFlight.get(organizationId)?.read === read) systemRolesInFlight.delete(organizationId);
    });
    systemRolesInFlight.set(organizationId, { generation, read });
    return read;
}

/**
 * The org's Client role id as the roles cache holds it now, without a read: undefined when the roles are not held (never read,
 * expired, or the Client could not be placed, which is never cached). For choices that must not wait or send a statement.
 */
export function heldClientRoleId(organizationId: string): number | undefined {
    const id = cache.get<SystemRoles>(`system_roles:${organizationId}`)?.client?.id;
    return typeof id === 'number' ? id : undefined;
}

/** The roles read, cached only while the key is at the generation it began at (an invalidate since: its answer is not kept). */
async function readSystemRoles(organizationId: string, cacheKey: string, generation: number): Promise<SystemRoles> {
    // Primary: is_system flag (reliable for all orgs that have been seeded/repaired)
    const { data: systemRoles, error: systemError } = await supabase.from('roles')
        .select('id, name, is_system')
        .eq('organization_id', organizationId)
        .eq('is_system', true)
        .order('id', { ascending: true });

    if (systemRoles && systemRoles.length >= 4) {
        const placement = placeClientRole(systemRoles);
        const result: SystemRoles = placeSystemRoleSlots(systemRoles);
        // A Client that cannot be placed is not cached (as below): a repair or a late seed is read at once.
        if (result.client) cache.setIfCurrent(cacheKey, result, TTL.SYSTEM_ROLES, generation);
        else if ('unplaced' in placement) logClientUnplaced(organizationId, placement.unplaced);
        return result;
    }

    // Fallback: case-insensitive name matching for pre-migration orgs (the Client by the same rule, as above)
    const { data: allRoles, error: allError } = await supabase.from('roles')
        .select('id, name, is_system')
        .eq('organization_id', organizationId)
        .order('id', { ascending: true });

    const roles: Array<Pick<Tables<'roles'>, 'id' | 'name' | 'is_system'>> = allRoles || [];

    const placement = placeClientRole(roles);
    const result: SystemRoles = placeSystemRoleSlots(roles);
    if (!result.client) logClientUnplaced(organizationId, systemError || allError ? 'read_failed' : 'unplaced' in placement ? placement.unplaced : 'none');
    // Only cache when the lookup succeeded for all four slots. If we cached an
    // incomplete result (e.g. called mid-seed for a freshly-paid org before the
    // roles row had committed), every subsequent call would see "no Client role
    // configured" for the full TTL until repair was run manually.
    const complete = !!(result.client && result.member && result.dispatcher && result.admin);
    if (complete) {
        cache.setIfCurrent(cacheKey, result, TTL.SYSTEM_ROLES, generation);
    }
    return result;
}

/**
 * "Is this caller one of the org's CLIENTS?" — the discriminator for every gate that
 * DENIES a Client something (CLIENT_DENIED_NAMESPACES, SUBSET_DENIED_TO_CLIENTS, org
 * media upload, the blueprint registry read, the EAM readers, the radio nets, …) and for
 * every pick where the Client answer is the narrower one (the request door, the nets a
 * caller hears).
 *
 * Keyed on the system Client ROLE ID. Not the role name, and not the permission set:
 *
 *  - NOT the name. `user.role` was a tier the mapper derived from the role's NAME
 *    before reading any permission, and `addRole` has no reserved-name check — so a
 *    permissionless custom role named "Officer" (or "Admin") passed every one of
 *    these denials. That is the whole reason this helper exists.
 *  - NOT the permission set. These gates must still deny a CLIENT who has been
 *    granted a staff-ish permission: CLIENT_DEFAULT_PERMS is enforced by
 *    repairDatabase / the portal audit / the seeder, but NOT by the tenant's own
 *    role-permission update path, so an org can hand academy:instruct or
 *    blueprint:craft to its Client role from the Roles UI. A permission test would
 *    read that grant as "staff" and wave them through — which is precisely the hole
 *    the org-upload gate was written to close.
 *
 * Role id is safe on both counts: `updateRole` refuses to rename a system role and
 * `addRole` cannot set `is_system`, so the id cannot be forged or renamed into.
 *
 * FAILS CLOSED: no caller, no org, an org whose system Client role cannot be placed (no
 * roles to read) or a roles read that failed answers true, whatever permission the caller
 * holds. `permissions` is accepted for the callers' shape and never read. The one fallback
 * form is isClientCallerFailOpen, for platform text only.
 *
 * NOTE this is deliberately NOT the test for a positive capability. Somewhere like
 * radio — where the question is "may this caller mint a token onto the staff nets?"
 * — a permissionless custom role must be DENIED, and "is not the Client role" would
 * admit it. That side uses hasAnyStaffViewPerm.
 */
export async function isClientCaller(
    organizationId: string | undefined,
    user: { roleId?: number | null; permissions?: string[] } | null | undefined,
): Promise<boolean> {
    return isClientCallerFailClosed(organizationId, user);
}

/**
 * No caller, no org, or an org whose system Client role cannot be placed (or whose read failed) answers true, never the
 * staff-permission fallback. Otherwise: is the caller on the system Client ROLE ID.
 */
export async function isClientCallerFailClosed(
    organizationId: string | undefined,
    user: { roleId?: number | null } | null | undefined,
): Promise<boolean> {
    if (!user || !organizationId) return true;
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) return true;
    return user.roleId === clientRoleId;
}

/** The org's system Client role id, or null when it cannot be placed (no org, no roles to read, a failed read). Never throws. */
export async function placedClientRoleId(organizationId: string | undefined): Promise<number | null> {
    if (!organizationId) return null;
    const id = (await getSystemRoles(organizationId).catch(() => { logClientUnplaced(organizationId, 'read_failed'); return null; }))?.client?.id;
    return typeof id === 'number' ? id : null;
}

/**
 * The FAIL-OPEN form, for choosing PLATFORM TEXT only (which platform notices a member reads: api/query.ts
 * tenantNoticeAudienceOf). Never a denial and never a pick where the Client answer is the narrower one: those ask
 * isClientCaller. When the Client role cannot be placed it falls back to "holds no staff view permission", so a broken org's
 * members still read the platform's incident notices. A failed roles read is the same fallback.
 */
export async function isClientCallerFailOpen(
    organizationId: string | undefined,
    user: { roleId?: number | null; permissions?: string[] } | null | undefined,
): Promise<boolean> {
    if (!user) return true;
    const staffFallback = !hasAnyStaffViewPerm(user.permissions);
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) return staffFallback;
    return user.roleId === clientRoleId;
}

/**
 * Per-org feature flag check. Reads organizations.features JSONB and returns
 * whether the named feature is enabled. Cached briefly to avoid hot-path DB hits.
 *
 * Shape in DB: { "marketplace": { "enabled": true, "cross_org_visible": false } }
 * hasFeature(orgId, 'marketplace') returns the value of features.marketplace.enabled.
 * Sub-flags (e.g. cross-org visibility) use hasFeature(orgId, 'marketplace.cross_org_visible').
 */
// Org feature flags (the `features` JSONB). Known nested groups are typed for
// the call sites that read specific flags (e.g. services.ts marketplace gating);
// the index signature keeps the dotted-path walk and arbitrary future flags
// type-safe.
export interface OrgFeatures {
    // org_selling (the org trades as itself; Finances on and default_account_id, an active account of the org's,
    // checked on save in lib/db/organizations.ts updateOrgFeatures). Read through isModuleSwitchOn.
    marketplace?: { enabled?: boolean; client_visible?: boolean; cross_org_visible?: boolean; barter_enabled?: boolean; org_selling?: boolean; default_account_id?: number | null; [k: string]: unknown };
    // Academy (LMS): `enabled` gates the whole optional module (courses, sessions,
    // enrolments). Default OFF. Read at the services.ts academy: hasFeature gate.
    academy?: { enabled?: boolean; [k: string]: unknown };
    // Star Comms external-comms integration. `enabled` gates the whole namespace;
    // `provider` selects the live comms backend for the radio/ops surfaces.
    starcomms?: { enabled?: boolean; provider?: 'livekit' | 'starcomms'; [k: string]: unknown };
    // Blueprint Manager: `enabled` gates the whole blueprint: namespace;
    // `client_visible` additionally hides it from Clients (same sub-toggle shape
    // as marketplace). Default OFF.
    blueprints?: { enabled?: boolean; client_visible?: boolean; [k: string]: unknown };
    // The six modules that were permission-only before. DEFAULT-ON — absent means enabled;
    // only `enabled: false` switches one off. Read through isModuleOn(), never hasFeature()
    // (which would read absent as OFF).
    operations?: { enabled?: boolean; [k: string]: unknown };
    hr?: { enabled?: boolean; [k: string]: unknown };
    wiki?: { enabled?: boolean; [k: string]: unknown };
    alliances?: { enabled?: boolean; [k: string]: unknown };
    fleet?: { enabled?: boolean; [k: string]: unknown };
    intel?: { enabled?: boolean; [k: string]: unknown };
    [key: string]: unknown;
}

export async function hasFeature(organizationId: string | undefined, feature: string): Promise<boolean> {
    if (!organizationId) return false;
    const cacheKey = orgFeaturesKey(organizationId);
    let features = cache.get<OrgFeatures>(cacheKey);
    if (!features) {
        // A read begun before a switch's invalidate may answer this call but never goes back in the cache (setIfCurrent).
        const generation = cache.generation(cacheKey);
        const { data, error } = await supabase.from('organizations')
            .select('features')
            .eq('id', organizationId)
            .maybeSingle();
        // Only cache on a successful read. A transient error (network blip,
        // pool exhaustion) used to cache `{}` for 5min, silently disabling
        // every optional feature for that window. Now we return false for
        // THIS call but leave the cache empty so the next call retries.
        if (error || !data) {
            if (error) log.warn('hasFeature transient read error', { organizationId, code: error.code });
            return false;
        }
        features = orgFeaturesOf(data.features);
        cache.setIfCurrent(cacheKey, features, TTL.SYSTEM_ROLES, generation);
    }
    return featureIn(features, feature);
}

/** PURE: hasFeature's answer on a features blob already read (the Marketplace clock reads the blob strictly). */
export function featureIn(features: OrgFeatures, feature: string): boolean {
    // Support dotted paths: 'marketplace.cross_org_visible' → features.marketplace.cross_org_visible
    const parts = feature.split('.');
    let node: unknown = features;
    for (let i = 0; i < parts.length - 1; i++) {
        node = (node as Record<string, unknown> | null | undefined)?.[parts[i]];
        if (node == null) return false;
    }
    const leaf = parts[parts.length - 1];
    const val = (node as Record<string, unknown> | null | undefined)?.[leaf];
    // Top-level shorthand: hasFeature(org, 'marketplace') checks .enabled by convention
    if (val && typeof val === 'object' && 'enabled' in val) return (val as { enabled?: unknown }).enabled === true;
    return val === true;
}

/**
 * Read the raw `features` JSONB for an org. Use this when the caller needs to
 * distinguish "flag set to false" from "flag never set" — the boolean
 * `hasFeature()` collapses both to false, which is wrong for default-on flags.
 * Shares the same short-lived cache as hasFeature.
 */
export async function getOrgFeatures(organizationId: string | undefined): Promise<OrgFeatures | null> {
    if (!organizationId) return null;
    const cacheKey = orgFeaturesKey(organizationId);
    const cached = cache.get<OrgFeatures>(cacheKey);
    if (cached) return cached;
    const generation = cache.generation(cacheKey);
    const { data, error } = await supabase.from('organizations')
        .select('features')
        .eq('id', organizationId)
        .maybeSingle();
    if (error || !data) {
        if (error) log.warn('getOrgFeatures transient read error', { organizationId, code: error.code });
        return null;
    }
    const features = orgFeaturesOf(data.features);
    cache.setIfCurrent(cacheKey, features, TTL.SYSTEM_ROLES, generation);
    return features;
}

/** Invalidate the org's feature cache after a settings write. */
export function invalidateFeatureCache(organizationId: string | undefined): void {
    if (!organizationId) return;
    cache.invalidate(orgFeaturesKey(organizationId));
    // The module switches are one of the facts a platform notice's reach is judged on (the catalogue, Star Comms), and
    // the caller's broadcast sends the org's tabs to re-read `main` next (lib/db/noticeFactsCache.ts).
    invalidateNoticeOrgFacts(organizationId);
}

/**
 * Whether the Government module is enabled for an org. Unlike the other optional
 * modules (marketplace, warehouse, academy, …) which live in
 * `organizations.features` and are read via {@link hasFeature}, Government stores
 * its toggle in the `settings` table under the `governmentsConfig` key. This is
 * the server-side enforcement counterpart to that toggle: the dispatcher and the
 * query read-path both call it so a disabled Government namespace/subset is truly
 * rejected (403), not merely hidden in the UI.
 *
 * Default OFF (matches the frontend + getGovernmentStructure fallback). Cached
 * briefly (same TTL as hasFeature) and invalidated on toggle via
 * {@link invalidateGovernmentEnabledCache}.
 */
export async function isGovernmentEnabled(organizationId: string | undefined): Promise<boolean> {
    if (!organizationId) return false;
    // Transient error: fail closed for THIS call (readGovernmentEnabled caches nothing then, so the
    // next call retries — mirrors hasFeature's transient-error handling).
    return (await readGovernmentEnabled(organizationId)) ?? false;
}

/**
 * Government's switch, or null when it could not be read. A genuinely absent row (no error, data
 * null) is the default-OFF state and IS cached; a read error is not.
 */
export async function readGovernmentEnabled(organizationId: string): Promise<boolean | null> {
    const cacheKey = `gov_enabled:${organizationId}`;
    const cached = cache.get<boolean>(cacheKey);
    if (cached !== undefined) return cached;
    const generation = cache.generation(cacheKey);
    const { data, error } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', 'governmentsConfig')
        .maybeSingle();
    if (error) {
        log.warn('isGovernmentEnabled transient read error', { organizationId, code: error.code });
        return null;
    }
    const enabled = governmentEnabledOf(data?.value);
    cache.setIfCurrent(cacheKey, enabled, TTL.SYSTEM_ROLES, generation);
    return enabled;
}

/** THE rule for "is Government on" (lib/governmentSwitch.ts, pure): `enabled` exactly `true`. */
export { governmentEnabledOf };

/** Invalidate the cached Government-enabled flag after a governmentsConfig write. */
export function invalidateGovernmentEnabledCache(organizationId: string | undefined): void {
    if (!organizationId) return;
    cache.invalidate(`gov_enabled:${organizationId}`);
}

/**
 * Is a module ON for this org — the ONE server primitive both gate maps read (the dispatcher's
 * OPTIONAL_FEATURE_NAMESPACES and the query path's SUBSET_REQUIRED_FEATURE / boot-bundle strip).
 *
 * Answers from the modules registry (lib/modules.ts): a `defaultOn` module is on unless its
 * `features.<key>.enabled` is exactly `false`; every other key is on only when `enabled === true`
 * — which is why this exists beside {@link hasFeature}: that helper collapses "never set" to OFF,
 * and every existing org sits at `features = {}`, so gating Operations / HR / Wiki / Alliances /
 * Fleet / Intelligence through it would have 403'd those modules for every org on deploy.
 * `source: 'government'` delegates to {@link isGovernmentEnabled} so a caller may ask about any
 * registry key without knowing where its switch lives.
 *
 * Fails CLOSED like hasFeature: no org, a missing row, or a transient read error → false for
 * THIS call (and nothing cached, so the next call retries). Same 5-minute memo as hasFeature;
 * {@link invalidateFeatureCache} after a write.
 */
export async function isModuleOn(organizationId: string | undefined, key: string): Promise<boolean> {
    if (!organizationId) return false;
    if (moduleSpec(key)?.source === 'government') return isGovernmentEnabled(organizationId);
    const features = await getOrgFeatures(organizationId);
    if (!features) return false;
    return moduleOn(features as Record<string, { enabled?: boolean } | undefined>, key);
}

/**
 * A module's switch for a READER that must not guess: true (on), false (off), or null when the switch
 * could not be read. isModuleOn folds a failed read into "off", which is right for a gate and wrong
 * for a page: it would draw a module's section as switched off when nobody could tell. The same
 * registry rule and the same short-lived cache as isModuleOn. No org is off (the callers guard the org
 * first).
 */
export async function moduleSwitchOf(organizationId: string | undefined, key: string): Promise<boolean | null> {
    if (!organizationId) return false;
    if (moduleSpec(key)?.source === 'government') return readGovernmentEnabled(organizationId);
    const features = await getOrgFeatures(organizationId);
    if (!features) return null;
    return moduleOn(features as Record<string, { enabled?: boolean } | undefined>, key);
}

/**
 * A switch inside a module's row: on only while its module, its own flag and every module it needs are on. Fails
 * CLOSED: a missing row or a failed read is off for THIS call (nothing cached). An org-scoped read, so a missing org
 * throws.
 */
export async function isModuleSwitchOn(organizationId: string | undefined, module: string, flag: string): Promise<boolean> {
    if (!organizationId) throw new Error('isModuleSwitchOn: organizationId is required');
    const features = await getOrgFeatures(organizationId);
    if (!features) return false;
    return switchOn(features as Record<string, { enabled?: boolean } | undefined>, module, flag);
}

export async function safeFetch<T>(query: PromiseLike<{ data: T | null; error: { code?: string; message?: string; hint?: string; details?: string } | null }>, fallback: T, errorMessage: string): Promise<T> {
    try {
        const { data, error } = await query;
        if (error) {
            // Our label and PostgREST's code, nothing else: the database's own words (its message, details and hint name
            // columns, constraints and the values in them) reach no log. The code is enough to tell a migration's lag from
            // a failure. Include PGRST201 (Ambiguous Join) in safe fallback to prevent dashboard crashes. PGRST204 is the
            // schema-cache "column not found" error — surfaces when a freshly-added column hasn't been picked up by
            // PostgREST yet.
            if (error.code === 'PGRST205' || error.code === 'PGRST204' || error.code === 'PGRST200' || error.code === 'PGRST201' || error.code === '42P01') {
                log.warn('safeFetch returning fallback', { target: errorMessage, code: error.code });
                return fallback;
            }
            log.error('safeFetch DB error', { target: errorMessage, code: error.code });
            return fallback;
        }
        return data as T;
    } catch (err) {
        const code = err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : undefined;
        log.error('safeFetch fatal', { target: errorMessage, kind: err instanceof Error ? err.name : typeof err, code });
        return fallback;
    }
}
