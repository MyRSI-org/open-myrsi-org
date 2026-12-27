
import { randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import * as db from '../lib/db.js';
import { verifyToken, tokenIssuedAt, isSessionTokenShape, evaluateSessionRevocation } from '../lib/auth.js';
import { admitResolvedMember, identifySession } from '../lib/live/admit.js';
import { SIGN_OUT_ACTION } from './signOutAction.js';
import { resolveContext, ORG_UNREADABLE_WORDS, type RequestContext } from '../lib/context.js';
import { answerRecorder, type RecordedAnswer } from '../lib/commsBot/reply.js';
import { noOrgSignInDenial, isOpaqueServerError, SecurityDenial, RenderableDenial } from '../lib/errors.js';
import { WroteThenFailed } from '../lib/errors.js';
import { getClientIp } from '../lib/clientIp.js';
import { checkAuthRateLimit, createRateLimiter } from '../lib/authRateLimit.js';
import { log as baseLog } from '../lib/log.js';
import { securityAudit } from '../lib/audit.js';

// Per-USER action throttle. The global limiter (api/requestAllowance.ts) counts a member's reads and actions together; this
// adds a per-identity cap so one authenticated member can't spam create/delete/ broadcast actions by rotating IPs
// (distributed), and a shared-IP user isn't bucketed with strangers. Generous — well above any legitimate interactive burst;
// the global still applies on top. maxBuckets bounds memory + fails open when full.
export const PER_USER_ACTION_LIMIT = 150;
export const perUserActionLimiter = createRateLimiter({ windowMs: 60_000, max: PER_USER_ACTION_LIMIT, maxBuckets: 50_000 });
/** Reclaim expired per-user buckets so the limiter never reaches the 50k fail-open
 *  ceiling under normal multi-tenant load. Called from server.ts's cleanup interval. */
export function prunePerUserActionBuckets(now: number = Date.now()): number {
    return perUserActionLimiter.prune(now);
}

/**
 * The ONLY actions permitted to touch the session cookie, and what each one does.
 *
 * `radio:auth` / `radio:op_auth` return `{ token: <LiveKit room JWT>, url }`, so JOINING A
 * VOICE CHANNEL overwrote the session cookie with a LiveKit credential. The originating tab
 * survived (it then held the real token in memory as a Bearer header; since 16.0.6 no page
 * holds one), but the next page load authenticates from the cookie alone, verifyToken rejects a
 * three-segment JWT, and the member was silently dropped to the login screen — while a 6h
 * room-join credential sat in a 7-day cookie replayed to the origin on every request, and the
 * audit trail filled with false auth.token.invalid records that read as forgery attempts.
 *
 * Keyed on the ACTION, not the shape, so the next handler that happens to return a
 * `token` cannot re-open it. The list is complete as of this change: every
 * signToken() call site in the repo lives in api/actions/auth.ts and belongs to
 * `auth:discord_callback` (normal login, and the banned-member appeal session) or
 * `auth:finalize_setup`.
 *
 * The gate lives INSIDE applySessionCookie, not at a call site, because BOTH
 * issuers are PUBLIC_ACTIONS: the public dispatch has its own call site, and an
 * allowlist bolted onto the authenticated one only would break login outright.
 *
 * Exported so a test can assert every key is a real registered action — a typo here
 * is a silently broken LOGIN, not a 404.
 */
export const SESSION_COOKIE_ACTIONS: Readonly<Record<string, 'issue' | 'clear'>> = {
    'auth:discord_callback': 'issue',
    'auth:finalize_setup': 'issue',
    'user:logout': 'clear',
};

// Issue/clear the HttpOnly session cookie for the allowlisted actions above.
// Appends to any existing Set-Cookie (e.g. the OAuth-state clear on the callback)
// instead of clobbering it.
type CookieRes = { getHeader(name: string): unknown; setHeader(name: string, value: string | string[]): void };
// Exported for tests/sessionCookieActions.test.ts: pinning the CONTENTS of
// SESSION_COOKIE_ACTIONS proves nothing unless something also proves this function
// consults it, so the enforcement itself has to be reachable from a test.
export function applySessionCookie(res: CookieRes, action: string, result: unknown, secure: boolean): boolean {
    const intent = SESSION_COOKIE_ACTIONS[action];
    if (!intent) return false;

    let cookies: string[];
    if (intent === 'clear') {
        // A logout emits MORE THAN ONE Set-Cookie on https: the session lives under
        // the __Host- name, and outside production readSessionCookie also accepts the
        // plain one, which a development host reached over both http and https can
        // hold — so clearing only one of them is a logout that does not log you out
        // (lib/sessionCookie.ts clearSessionCookie).
        cookies = clearSessionCookie(secure);
    } else {
        const token = (result as { token?: unknown } | null | undefined)?.token;
        // An allowlisted action is still allowed to DECLINE to issue: the new-user
        // branch of auth:discord_callback returns no top-level token, because the
        // account does not exist until auth:finalize_setup runs.
        if (typeof token !== 'string') return false;
        // Second, independent layer: the value must be one of OUR two-segment HMAC
        // session tokens. This rejects a three-segment LiveKit JWT on shape alone if
        // the allowlist is ever widened by mistake, and it fails LOUDLY rather than
        // persisting an unusable credential for seven days.
        if (!isSessionTokenShape(token)) {
            log.error('refusing to set session cookie: allowlisted action returned a non-session token', { action });
            return false;
        }
        cookies = [buildSessionCookie(token, secure)];
    }
    if (cookies.length === 0) return false;
    const existing = res.getHeader('Set-Cookie');
    const arr: string[] = existing ? (Array.isArray(existing) ? existing as string[] : [String(existing)]) : [];
    arr.push(...cookies);
    res.setHeader('Set-Cookie', arr);
    return intent === 'issue';
}

/** What signToken writes: a base64 payload, a dot, a 64-hex HMAC. A timestamp or a file name with a dot is not this. */
const SIGNED_TOKEN_RE = /^[A-Za-z0-9+/]+={0,2}\.[0-9a-f]{64}$/;

/** Is this string one of OUR session tokens, signed and live? Its exact shape first, so no other string costs an HMAC. */
function isLiveSessionToken(value: string): boolean {
    return value.length < 4096 && isSessionTokenShape(value) && SIGNED_TOKEN_RE.test(value) && verifyToken(value) !== null;
}

/** How deep the walk looks into a public action's answer: the sign-in's answers are small and shallow. */
const SESSION_TOKEN_WALK_DEPTH = 4;

/**
 * The answer a caller is sent: never a session token. The session lives in the HttpOnly cookie (applySessionCookie) and
 * nowhere a page's script can read it: the issuers' `token` is taken out of their answer here, whatever the action, so no
 * handler, today's or a future one, can hand a session to the browser. Anything else that verifies as a session is taken
 * out too (logged: a handler returned one), to `depth` levels of objects and arrays; a single-purpose token (the
 * rsiCodeToken, the adminSetupToken) carries `purpose` and verifies as no session, so it stays. `sessionIssued: true`
 * tells the page the cookie was set (it holds nothing else to tell by). Copies, never mutates: a handler's answer may be
 * a cached object.
 *
 * The public dispatch walks `SESSION_TOKEN_WALK_DEPTH` levels; the authenticated one the top level only (nothing on that
 * path signs a session: every signToken() call is in api/actions/auth.ts, an issuer above).
 */
export function withoutSessionToken(result: unknown, depth: number, sessionIssued = false): unknown {
    const walk = (value: unknown, left: number, path: string): unknown => {
        if (typeof value === 'string') return value;
        if (left <= 0 || value === null || typeof value !== 'object') return value;
        if (Array.isArray(value)) {
            let out: unknown[] | null = null;
            for (let i = 0; i < value.length; i++) {
                const item: unknown = value[i];
                if (typeof item === 'string' && isLiveSessionToken(item)) {
                    log.error('a session token was taken out of an answer', { path: `${path}[]` });
                    out ??= value.slice(0, i);
                    continue;
                }
                const next = walk(item, left - 1, `${path}[]`);
                if (out) out.push(next);
                else if (next !== item) { out = value.slice(0, i); out.push(next); }
            }
            return out ?? value;
        }
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) return value;
        let out: Record<string, unknown> | null = null;
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            if (typeof item === 'string' && isLiveSessionToken(item)) {
                if (!(path === '' && key === 'token')) log.error('a session token was taken out of an answer', { path: `${path}.${key}` });
                out ??= { ...(value as Record<string, unknown>) };
                delete out[key];
                continue;
            }
            const next = walk(item, left - 1, `${path}.${key}`);
            if (next !== item) {
                out ??= { ...(value as Record<string, unknown>) };
                out[key] = next;
            }
        }
        return out ?? value;
    };
    const answer = walk(result, depth, '');
    if (!sessionIssued) return answer;
    return answer !== null && typeof answer === 'object' && !Array.isArray(answer)
        ? { ...(answer as Record<string, unknown>), sessionIssued: true }
        : { sessionIssued: true };
}
/**
 * Send a RenderableDenial to the client with the payload the UI needs to explain
 * it (an org ban's reason and expiry, say) rather than the bare 500 + message a
 * plain SecurityDenial collapses to.
 *
 * `code` on the WIRE is fine and matches the existing OAUTH_STATE_INVALID /
 * AUTH_RATE_LIMITED responses — it is only the ERROR OBJECT that must not carry
 * a `code` field, because isOpaqueServerError() treats that as the signature of
 * a Postgrest/Node error and would blank the message. Hence `clientCode`.
 */
/**
 * Actions a BANNED member may still reach. Every entry is a deliberate hole in the
 * ban gate, so each one must be self-scoped and disclose nothing about the org.
 * The wall's three routes and no fourth: Appeal (the two ban-notice actions, so
 * the blocking screen can explain itself and accept one appeal), Delete my account
 * (`user:delete_self` and the dialog's own advice, `user:check_delete_self`) and
 * Sign out (`user:logout`, so they can clear their own session rather than being
 * stuck). Nothing else belongs here.
 */
const BAN_EXEMPT_ACTIONS: readonly string[] = [
    'user:logout', 'ban:my_notice', 'ban:submit_appeal', 'user:delete_self', 'user:check_delete_self',
];

// =============================================================================
// ORG ENFORCEMENT — suspend and the post-grace read-only lock
// =============================================================================
// Both verdicts come from ONE cached read (lib/db/organizations.ts
// getOrgEnforcement) and are enforced by the gate below the ban gate in the
// handler. The exemption lists are exported so tests/orgEnforcementGate.test.ts
// pins the holes as well as the wall.

/**
 * SUSPENDED = full stop. The only actions a member of a suspended org may still
 * reach: `auth:*` (sign-in — they land on the suspension notice, not the org) and
 * `user:logout` (clearing their own session). NOTHING self-service beyond that:
 * heartbeat would keep a suspended org's duty roster ticking.
 */
export const SUSPEND_EXEMPT_ACTIONS: readonly string[] = ['user:logout'];
export const SUSPEND_EXEMPT_PREFIXES: readonly string[] = ['auth:'];
export function isSuspendExemptAction(action: string): boolean {
    return SUSPEND_EXEMPT_ACTIONS.includes(action) || SUSPEND_EXEMPT_PREFIXES.some(p => action.startsWith(p));
}

/** The Finances, Logistics and Warehouse reads (lists, counts, overviews, exports, previews), spread into LOCK_EXEMPT_ACTIONS below. */
export const LOGISTICS_AND_TREASURY_READS: readonly string[] = [
    'finance:list_accounts', 'finance:list_ledger', 'finance:get_entry', 'finance:get_overview', 'finance:export_csv',
    'finance:preview_settlement',
    'qm:list_catalog', 'qm:search_catalog', 'qm:list_locations', 'qm:list_inventory', 'qm:count_inventory',
    'qm:list_inventory_facets', 'qm:list_issuances', 'qm:list_overdue', 'qm:get_overview', 'qm:export_csv',
    'warehouse:list_catalog', 'warehouse:search_catalog', 'warehouse:list_stock', 'warehouse:count_stock',
    'warehouse:list_movements', 'warehouse:list_withdrawals', 'warehouse:get_overview', 'warehouse:export_csv',
    'warehouse:export_catalog', 'warehouse:preview_import_catalog', 'warehouse:get_haul',
    'blueprint:list_registry', 'blueprint:list_craftable', 'blueprint:list_requests', 'blueprint:get_materials',
    'blueprint:craft_materials',
];

/**
 * LOCKED = read-only. GET reads are untouched; every POST is refused except the
 * actions that let the org get back under its cap or keep a session sane:
 *   `auth:*`, `user:*`         sign-in/out, heartbeat, delete_self, preferences…
 *                               EXCEPT user:sync_roles — a Discord rank mapping can PROMOTE the caller, which is a
 *                               member add, not self-service ban:my_notice / submit_appeal a banned member's own
 *                               screen still explains itself admin:bulk_demote_to_client THE tool built to bring the
 *                               org back under cap; the lockout overlay offers it, so it is the whole escape hatch
 *                               duty:start / top_up / end a plan-locked org keeps its roster. Going on and off duty
 *                               was lock-exempt via the `user:` prefix before the action moved under `duty:`; the
 *                               move must not change the answer. The member's OWN row only (userId is forced) —
 *                               nothing here adds a member. admin:clear_duty is NOT exempt: it acts on somebody
 *                               else. broadcast:eam, _reach, _stand_down, _ack, _receipt the emergency message:
 *                               nothing switches off at the member cap, none adds a member, and an EAM sent just
 *                               before the lock must stay acknowledgeable. broadcast:alert is NOT exempt: it is not
 *                               an emergency message. radio:lease / radio:lease_end the voice dock's presence,
 *                               renewed every 30 s like the heartbeat: the caller's own rows only (userId forced),
 *                               every room authorised as the caller, nobody added. Refused, every dock on voice
 *                               would say it could not tell dispatch which nets it is on, and its rows would lapse
 *                               75 s in. radio:auth and radio:op_auth stay refused: no new net under the lock or in
 *                               the pause.
 *
 * admin:update_user is deliberately NOT exempt, even as a "bare demotion": the roster UI's single demotion never
 * sends a bare { targetUserId, roleId } payload (so the carve-out never matched the real screen), and a bare
 * role change is a PROMOTION as readily as a demotion (the dispatcher cannot tell which role is Client without a
 * lookup). Bulk demote covers the one case the lock must leave open, and recording a departure is the other way
 * back under the cap: it moves the member to the Client role and adds nobody.
 */
export const LOCK_EXEMPT_ACTIONS: readonly string[] = [
    'ban:my_notice', 'ban:submit_appeal', 'admin:bulk_demote_to_client', 'personnel:record_departure', 'duty:start', 'duty:top_up', 'duty:end',
    'broadcast:eam', 'broadcast:eam_reach', 'broadcast:eam_stand_down', 'broadcast:eam_ack', 'broadcast:eam_receipt',
    // A search is a read (it writes nothing), so the plan lock and the maintenance pause leave it working.
    'search:global',
    // The week: a read, writing nothing, so the plan lock and the maintenance pause leave it working.
    'week:read',
    // The board stream's admission: a read, writing nothing; the pause leaves streams alone.
    'operation:board_admit',
    // A lock stops changes, not looking. Plain reads (no write, no signal, no notice), so an operation opened from a link or
    // a notice, its alert, its hulls and awards, and a unit's feed answer under the lock and the pause
    // (tests/lockExemptReads.test.ts runs each and finds no write).
    'operation:get_details', 'operation:get_alert', 'operation:get_participant_ships', 'operation:get_awards', 'unit:get_feed',
    // The voice dock's lease: presence, so a dock on a net keeps reporting it through the lock and the pause.
    'radio:lease', 'radio:lease_end',
    // The member sync's status, a read of the run's counts in memory that writes nothing, so the dialog keeps reading a run
    // the pause does not stop (tests/lockExemptReads.test.ts).
    'admin:member_sync_status',
    // The Finances, Logistics and Warehouse reads (lists, counts, overviews, exports and previews), each a plain read,
    // so the treasury and the stores stay readable under the lock and the pause (tests/lockExemptReads.test.ts runs each
    // and finds no write). Their writes stay held.
    ...LOGISTICS_AND_TREASURY_READS,
    // The reads the Marketplace, a Client's membership card, Bans & appeals and Feeds and keys open on, each a plain read
    // (tests/lockExemptReads.test.ts runs each and finds no write). Their writes stay held.
    'marketplace:shelf', 'marketplace:listing', 'marketplace:my_listings', 'marketplace:trader_record', 'marketplace:get_categories',
    'hr:my_application', 'ban:list', 'api:list_keys',
];
export const LOCK_EXEMPT_PREFIXES: readonly string[] = ['auth:', 'user:'];
/** Prefix-exempt actions that are still refused under the lock (they can add a member). */
export const LOCK_REFUSED_ACTIONS: readonly string[] = ['user:sync_roles'];

/** Is `action` allowed through the lock? By name. */
export function isLockExemptAction(action: string, _payload?: unknown): boolean {
    if (LOCK_REFUSED_ACTIONS.includes(action)) return false;
    if (LOCK_EXEMPT_ACTIONS.includes(action)) return true;
    return LOCK_EXEMPT_PREFIXES.some(p => action.startsWith(p));
}

// No gate grants anything to an org owner. users.auth_user_id is written by no code path, so the old owner comparison was
// dead on every door; were the column ever written, one member would have passed every gate silently.

type JsonRes = { status(code: number): { json(body: unknown): unknown } };
function respondDenial(res: JsonRes, error: RenderableDenial, requestId: string) {
    return res.status(error.httpStatus).json({
        success: false,
        message: error.message,
        code: error.clientCode,
        ...error.clientData,
        requestId,
    });
}

import { buildOAuthStateCookie, clearOAuthStateCookie, readOAuthStateCookie, nonceMatches } from '../lib/oauthStateCookie.js';
import { buildSessionCookie, clearSessionCookie, sessionTokenOf } from '../lib/sessionCookie.js';
import { cookiesAreSecure } from '../lib/installation.js';
import { passesMaintenance } from '../lib/maintenanceAdmin.js';
import { closedRefusal, maintenancePhase, pausedRefusal } from '../lib/maintenanceWindow.js';

const log = baseLog.child({ module: 'services' });

// Import Action Modules
import { authActions } from './actions/auth.js';
import { adminActions } from './actions/admin.js';
import { hrActions } from './actions/hr.js';
import { operationActions } from './actions/operations.js';
import { requestActions } from './actions/requests.js';
import { intelActions } from './actions/intel.js';
import { systemActions } from './actions/system.js';
import { userActions } from './actions/user.js';
import { wikiActions } from './actions/wiki.js';
import { fleetActions } from './actions/fleet.js';
import { allianceActions } from './actions/alliances.js';
import { GONE_ACTIONS } from '../lib/link/gone.js';
import { governmentActions } from './actions/government.js';
import { marketplaceActions } from './actions/marketplace.js';
import { financesActions } from './actions/finances.js';
import { quartermasterActions } from './actions/quartermaster.js';
import { logisticsActions } from './actions/logistics.js';
import { warehouseActions } from './actions/warehouse.js';
import { placesActions } from './actions/places.js';
import { academyActions } from './actions/academy.js';
import { blueprintActions } from './actions/blueprints.js';
import { banActions } from './actions/bans.js';
import { starCommsActions } from './actions/starcomms.js';
import { notificationActions } from './actions/notifications.js';
import { dutyActions } from './actions/duty.js';
import { commsActions } from './actions/comms.js';
import { voiceActions } from './actions/voice.js';
import { personnelActions } from './actions/personnel.js';
import { eamActions } from './actions/eam.js';
import { BadRequest } from './actions/badRequest.js';
import { runWithCallerAddress } from './callerAddress.js';
import { permissionSatisfied } from '../lib/permissionImplications.js';
import { OWNER_DOOR_ACTIONS, RUN_SCOPE } from '../lib/operations/phase.js';
import { consoleActions, CONSOLE_ACTION_NAMES } from './actions/console.js';
import { upkeepActions, UPKEEP_ACTION_NAMES } from './actions/upkeep.js';
import { claimsWithNoAdmin } from '../lib/noAdmin.js';
import { connectionKeyActions, CONNECTION_KEY_ACTION_NAMES } from './actions/connectionKeys.js';
import { myrsiLinkActions, MYRSI_LINK_ACTION_NAMES } from './actions/myrsiLink.js';
import { orgImportActions, ORG_IMPORT_ACTION_NAMES } from './actions/orgImport.js';
import { savedKeyActions, SAVED_KEY_ACTION_NAMES } from './actions/savedKeys.js';
import { openActions, OPEN_ACTION_NAMES } from './actions/open.js';
import { officeGrantActions } from './actions/officeGrants.js';
import { supportActions } from './actions/support.js';
import { consoleAuditBefore, recordConsoleChange } from '../lib/db/auditLog.js';
import { BREAK_GLASS_PERMISSION } from '../lib/peopleOps.js';
import { ACADEMY_RETIRED_WORDS } from '../lib/academy.js';
import { ALLIANCES_RETIRED_WORDS } from '../lib/alliances.js';
import { searchActions } from './actions/search.js';
import { eventActions } from './actions/events.js';
import { weekActions } from './actions/week.js';

type ActionHandler = (payload: any, token?: string) => Promise<unknown>;

// Public actions are dispatched without auth/permission checks. They short-circuit
// at the public-action handler before the protected-prefix BOLA gate runs.
// auth:check_rsi (the verify step's non-committing probe) and auth:claim_org (the
// wizard's claim step) are pre-session by nature: both authenticate through the signed
// rsiCodeToken FIRST and neither issues a session (see SESSION_COOKIE_ACTIONS).
export const PUBLIC_ACTIONS: readonly string[] = ['auth:begin_oauth', 'auth:discord_callback', 'auth:finalize_setup', 'auth:check_rsi', 'auth:claim_org', 'system:get_push_config', 'system:get_onlycitizens_feed'];

/**
 * The public actions that answer on a host with no org (the landing, the portal). Every other public action signs somebody in,
 * proves a handle or makes an account, all of it in ONE org, so with no org it is refused before its handler; a new public
 * action is refused there until it is named here. begin_oauth only mints a nonce cookie and is answered inline.
 */
export const PUBLIC_ANY_HOST_ACTIONS: readonly string[] = ['auth:begin_oauth', 'system:get_push_config', 'system:get_onlycitizens_feed'];

/**
 * auth:* actions that ride the GLOBAL per-IP limiter instead of the strict 10/min/IP
 * auth bucket. begin_oauth only mints a nonce cookie. check_rsi is the verify step's
 * poll: it is bounded per token nonce (one RSI read per 5 s — lib/authRateLimit.ts
 * checkRsiProbeGate) precisely because a per-IP cap would throw a shared-venue org's
 * second member out as an attacker, and it can do nothing but read a public page.
 */
export const AUTH_RATE_LIMIT_EXEMPT: readonly string[] = ['auth:begin_oauth', 'auth:check_rsi'];

// Action prefixes that require a permission entry in fullPermissionMap. Any
// authenticated request to an action with one of these prefixes is gated by
// the BOLA/permission check below. Actions outside this list (e.g. user:*) are
// authenticated-but-not-permission-gated.
export const PROTECTED_PREFIXES: readonly string[] = ['admin:', 'ban:', 'hr:', 'intel:', 'warrant:', 'unit:', 'operation:', 'request:', 'broadcast:', 'api:', 'wiki:', 'fleet:', 'alliance:', 'gov:', 'radio:', 'starcomms:', 'notifications:', 'marketplace:', 'warehouse:', 'finance:', 'qm:', 'academy:', 'blueprint:', 'system:', 'discord:', 'org:', 'duty:', 'comms:', 'personnel:', 'logistics:', 'support:', 'search:', 'event:', 'week:'];

/**
 * OPTIONAL-MODULE FEATURE GATE — single source of truth.
 *
 * Each optional module (org owner toggles it in Settings → Optional Features) maps
 * its action namespace to the flag that must be ON before ANY action in that
 * namespace is allowed. A disabled module 403s its whole namespace — the toggle is
 * a real server boundary, not just a UI hide. The dispatcher below enforces this;
 * the query read-path (api/query.ts SUBSET_REQUIRED_FEATURE) mirrors it for reads;
 * featureGateParity.test.ts keeps the three (+ the UI) in sync.
 *
 * `source: 'features'` → read via db.isModuleOn(org, feature) (organizations.features JSONB,
 *   with the registry's default — lib/modules.ts: the six v16 keys are DEFAULT-ON, so an org
 *   sitting at `features = {}` keeps Operations / HR / Wiki / Alliances / Fleet / Intelligence).
 * `source: 'government'` → read via db.isGovernmentEnabled(org) (settings.governmentsConfig).
 * `exempt` → actions allowed even when the module is OFF (the re-enable path — otherwise
 *   a disabled org could never turn the module back on). The features-JSONB modules need
 *   no exemption for that: their toggle lives in the admin: namespace (admin:update_features).
 *   The one other use is Marketplace's live work (MARKETPLACE_LIVE_WORK_ACTIONS below): an exempt
 *   action also passes the Client sub-toggle (the loop skips the namespace's whole branch).
 *
 * `request:` and the dispatch surfaces are deliberately NOT here; Operations OFF hides ops,
 * never a Client's only entitled flow.
 */
/**
 * The Marketplace acts that finish a contract already under way. Exempt from the Marketplace switch and its Client
 * sub-toggle, so a member or a Client finishes a live contract after either goes off; nothing here starts anything (no
 * listing, offer, accept or report). Each still passes the map, the Client denials and the writer's side check
 * (lib/db/marketplace.ts: a party, by side). Only the acts that exist today; each later slice adds its own.
 * tests/marketplaceSwitchedOff.test.ts drives every one through the dispatcher.
 */
export const MARKETPLACE_LIVE_WORK_ACTIONS: readonly string[] = Object.freeze([
    'marketplace:confirm_received', 'marketplace:toggle_milestone',
    'marketplace:cancel_contract', 'marketplace:rate_contract',
    // A stage delivered, a stage received, a line retried (each by side in lib/db/marketplace.ts).
    'marketplace:deliver_stage', 'marketplace:receive_stage', 'marketplace:retry_stage_money',
    // The reporter's own reports, and the desk finishing the reports already filed (lib/db/marketplace/moderation.ts);
    // filing one (report_listing, report_contract) is new activity.
    'marketplace:my_reports', 'marketplace:report_desk', 'marketplace:put_under_review', 'marketplace:decide_report',
    'marketplace:report_contract_view',
    // A party reads its contracts, a contract and its conversation (lib/db/marketplace/reads/; parties only).
    'marketplace:contracts', 'marketplace:contract_page', 'marketplace:thread',
    // A party writes on that conversation (lib/db/marketplace/thread.ts; parties only).
    'marketplace:post_message',
]);

export const OPTIONAL_FEATURE_NAMESPACES: Readonly<Record<string, {
    feature: string;
    source: 'features' | 'government';
    label: string;
    exempt?: readonly string[];
}>> = {
    'marketplace:': { feature: 'marketplace',   source: 'features',   label: 'Marketplace', exempt: MARKETPLACE_LIVE_WORK_ACTIONS },
    'warehouse:':   { feature: 'warehouse',     source: 'features',   label: 'Warehouse' },
    'academy:':     { feature: 'academy',       source: 'features',   label: 'Academy' },
    'starcomms:':   { feature: 'starcomms',     source: 'features',   label: 'Star Comms' },
    'finance:':     { feature: 'finances',      source: 'features',   label: 'Finances' },
    'qm:':          { feature: 'quartermaster', source: 'features',   label: 'Quartermaster' },
    // The Logistics parent switch — the era actions live under it.
    'logistics:':   { feature: 'logistics',     source: 'features',   label: 'Logistics' },
    'blueprint:':   { feature: 'blueprints',    source: 'features',   label: 'Blueprints' },
    'gov:':         { feature: 'government',    source: 'government', label: 'Government', exempt: ['gov:update_feature_config'] },
    // The six that were permission-only (lib/modules.ts NEW_FEATURE_KEYS, default-ON).
    'operation:':   { feature: 'operations',    source: 'features',   label: 'Operations' },
    // v16 Events EA: an event sits beside Operations, on its switch.
    'event:':       { feature: 'operations',    source: 'features',   label: 'Operations' },
    'hr:':          { feature: 'hr',            source: 'features',   label: 'People Ops' },
    'wiki:':        { feature: 'wiki',          source: 'features',   label: 'Wiki' },
    'alliance:':    { feature: 'alliances',     source: 'features',   label: 'Alliances' },
    'fleet:':       { feature: 'fleet',         source: 'features',   label: 'Fleet' },
    'intel:':       { feature: 'intel',         source: 'features',   label: 'Intelligence' },
};

/**
 * Optional modules with an extra CLIENT-tier visibility sub-toggle: the org can
 * expose the module to members-and-above while hiding it from Clients, without
 * revoking per-user role permissions. Namespace prefix → the features key whose
 * `client_visible` flag is read. Defaults to allowed (undefined) so existing orgs
 * preserve their current behaviour.
 *
 * This only decides whether a Client may reach the namespace AT ALL. What a
 * Client may see once inside is a separate, per-read boundary in the feature's
 * db layer (e.g. blueprints hands Clients a craftable-item list with no owner).
 */
const CLIENT_VISIBILITY_SUBTOGGLE: Readonly<Record<string, string>> = {
    'marketplace:': 'marketplace',
    'blueprint:': 'blueprints',
};

/**
 * Namespaces a CLIENT may not reach AT ALL — no sub-toggle, no per-org opt-in.
 *
 * Marketplace and Blueprints above are client-facing by design: a client trades
 * with the org and commissions crafting, so the org gets to choose. The Academy
 * is not. It is the org's internal training programme — its curriculum, who is
 * teaching, who is enrolled, who has been signed off — and a client is by
 * definition not a member of the org being trained. There is no configuration in
 * which exposing it to clients is the intent, so this is a flat denial rather
 * than a `client_visible` flag with a default.
 *
 * THE BUG THIS CLOSED: `academy:` was gated on the feature toggle alone. The
 * staff surfaces were behind academy:view, but the SELF-SERVICE half was mapped
 * to `user:manage:self` — the pseudo-perm meaning "any authenticated session" —
 * because the design note said members need no academy permission. A Client is
 * an authenticated session, so with the module switched on a client could read
 * the published catalogue, open any course, enrol themselves in an open session
 * and tick lessons off. The read side had the mirror hole: `academy_my` was
 * absent from SUBSET_REQUIRED_PERMISSION, so it was served to any org member.
 *
 * THIS DENIAL IS STILL LOAD-BEARING, even though the self-service half now sits on
 * a real permission (academy:view) rather than the pseudo-perm. updateRolePermissions
 * (lib/db/system.ts) does refuse a NEW grant onto the system Client role — it is
 * permission-locked, and tests/clientRoleLock.test.ts pins that. But the lock is a
 * tenant-write-path guard added after the fact, and it is not the only way a row
 * reaches role_permissions: the seeder, repairDatabase, the portal integrity audit
 * and direct SQL all write there, and any org whose Client role drifted BEFORE the
 * lock landed still carries whatever it drifted to. So this denial does not depend
 * on any permission being absent. It is keyed on the system Client ROLE ID and
 * checked ABOVE the permission block, which is what makes it hold regardless.
 *
 * Exported so tests/academyClientGate.test.ts can assert the two halves —
 * this list and api/query.ts's SUBSET_DENIED_TO_CLIENTS — stay in step.
 *
 * `duty:`: a Client cannot hold a shift — only personnel go on duty, and the
 * on-duty count is the org's promise to answer THEM. The namespace already sits
 * on `user:toggle_duty`, which the Client role never carries; this is the belt
 * over that gate for the same drift reason as academy. The READ side is
 * deliberately NOT denied: the `duty` subset is the one reading every member,
 * Clients included, needs — getDutyBoard strips the shift rows for a viewer
 * without the permission. The parity rule in academyClientGate is
 * one-directional (subset ⇒ namespace), so this is allowed.
 *
 * `org:places:`: the org's places are internal logistics — where the stores and the armory
 * sit — and no Client flow reads or writes one. No Client default carries a place permission
 * or a qm:* / warehouse:* one that reaches it; this is the belt over that, for the same drift
 * reason as academy. The read side (`places`) is in SUBSET_DENIED_TO_CLIENTS. The namespace
 * alone does not cover the six legacy location actions, which run the same place writers from
 * inside `qm:` / `warehouse:`: CLIENT_DENIED_ACTIONS below names them.
 *
 * `finance:`: the treasury is the org's own books. No Client default carries a finance:*
 * permission, and a Client's money reaches the ledger only through the module that took it (a
 * marketplace sale, a request fee) calling the server-internal lib/db/ledgerSpine.ts — never a
 * finance:* dispatch. So the whole namespace is refused to a Client however their role drifted,
 * and the finance subsets are in SUBSET_DENIED_TO_CLIENTS.
 *
 * `comms:`: the org's nets — making, naming, ordering and deleting them, the advisory hear / speak lists
 * — the Dispatch comms board, an order moving members onto a net and an all-stations call. A Client's
 * one net is their request's, and they reach it through `radio:auth`, `radio:lease` and
 * `radio:answer_move` (which is why `radio:` itself cannot be denied here); nothing in `comms:` is
 * theirs. Every action sits on comms:manage (radio:manage its alias) or, for the board,
 * request:dispatch, none of which a Client default carries; this is the belt over drift — and over the
 * unit-lead door below, which a Client must never reach. The read side (`comms_nets`) is in
 * SUBSET_DENIED_TO_CLIENTS, and the three legacy `admin:*_radio_channel` aliases and the start-net write
 * (`admin:update_radio_config`) are in CLIENT_DENIED_ACTIONS below.
 *
 * `personnel:`: the member's offered profile and an officer's clear of it. A Client has no directory
 * entry and no profile, and `personnel:update_profile` sits on `user:manage:self`, which every
 * session satisfies, so this denial is the ONLY thing between a Client and that write. The read side
 * (`personnel_record`) is in SUBSET_DENIED_TO_CLIENTS.
 *
 * `unit:`: the unit feed and a unit's details are the org's own. No Client default carries
 * `user:view:roster` or `unit:manage:own`; this is the belt over drift, as for academy.
 *
 * `broadcast:`: the emergency action message and the system broadcast. An EAM stops at the org's edge
 * and "Clients never get one at all", and the receive half (`broadcast:eam_ack`,
 * `broadcast:eam_receipt`) sits on `user:manage:self`, which every session satisfies — so this denial
 * is what keeps a Client out of it, and what keeps a Client role that drifted into
 * `admin:broadcast:eam` from sending one to the whole org. The read side (`eam_live`, `eam_log`,
 * `eam_delivery`) is in SUBSET_DENIED_TO_CLIENTS.
 *
 * `operation:`: an operation is the org's own — its order, its roster, its seats, its money. No
 * Client default carries operations:view, and the op-owner bypass below needs operations:view too;
 * this is the belt over drift, as for academy. The read side (`operations`, `operation_detail`) is in
 * SUBSET_DENIED_TO_CLIENTS, and the bundle drops the operations keys for a caller on the Client role
 * (api/query.ts projectBundleForViewer).
 *
 * `fleet:`: a Client keeps no hangar and reads no register. Only the Client role's missing grants kept them out before
 * — fleet:manage_own sits on every member, so a drifted grant would have opened the hangar writes. This is the belt
 * over that; the read side (every fleet subset) is in SUBSET_DENIED_TO_CLIENTS.
 *
 * `gov:`: a Client holds no seat, stands in no election, votes on nothing and reads no government. Only the Client
 * role's missing grants kept them out before. The read side (`government`) is in SUBSET_DENIED_TO_CLIENTS, and the
 * electorate and quorum leave Clients out by the same role id.
 *
 * `wiki:`: the Wiki is the org's own doctrine; a Client writes, marks and exports nothing there, whatever its role
 * drifted into. The read side (every wiki subset) is in SUBSET_DENIED_TO_CLIENTS; the home config's `admin:` writer is in
 * CLIENT_DENIED_ACTIONS below (the namespace does not cover it).
 *
 * `alliance:`: a Client reads nothing of our partners and answers none of their operations, whatever its role was given.
 *
 * Every namespace here fails CLOSED: in an org whose system Client role cannot be placed, or whose roles read failed, the
 * belt refuses every caller (isClientCaller).
 */
export const CLIENT_DENIED_NAMESPACES: readonly string[] = ['academy:', 'duty:', 'org:places:', 'finance:', 'comms:', 'personnel:', 'unit:', 'broadcast:', 'operation:', 'logistics:', 'qm:', 'fleet:', 'gov:', 'intel:', 'warrant:', 'hr:', 'wiki:', 'alliance:', 'search:', 'event:', 'week:'];

/**
 * `hr:` is Client-denied by the system Client ROLE ID, and these are the ONLY `hr:` actions a Client reaches (an applicant
 * is a Client): the plan's set, { hr:apply, hr:my_application, hr:withdraw_request }. The v15 pair a Client kept
 * (hr:create_application, hr:request_transfer) left with their screens (the v15 apply, prospect and transfer modals; a
 * member's transfer is Me › Requests, never a Client's). Any other `hr:` action is refused to a Client before the permission
 * gate, whatever its role was granted (tests/peopleOpsClientBelt.test.ts).
 */
export const CLIENT_PEOPLE_OPS_ACTIONS: ReadonlySet<string> = new Set([
    'hr:apply',
    'hr:my_application',
    'hr:withdraw_request',
]);

/**
 * The decisions on a case referred to command, which the hr:case:break_glass holders make, whether or not they do casework.
 * Their map entry is hr:recruiter; a break-glass holder passes the dispatcher too, and the writer decides: a case they cannot
 * see is ONE 404, and one not referred to command needs casework (403).
 */
export const CASE_REFERRAL_DECISION_ACTIONS: readonly string[] = ['hr:close_case'];

/**
 * v15 action names that retired with Intelligence's rebuild, and the words a stale tab gets for each (400, after auth,
 * before any gate: the dispatcher below). None has a map entry or a handler. One wording per family: the v15 Intelligence
 * reads, the caution notes (advisories in Intelligence now) and the partner-feed actions (moved into `intel:` behind the
 * module switch). `warrant:` stays a PROTECTED prefix until 16.1. The words promise no reload: until the v16 screens land a
 * reload opens the same v15 screen. `intel:deduplicate` retired too (review): v15's dedupe keyed on the handle and summary
 * alone and deleted members' encounters and accepted reports with no recompute; the import rebuild brings its replacement.
 */
export const INTEL_RETIRED_WORDS = 'Intelligence was updated: this screen is out of date.';
export const CAUTION_RETIRED_WORDS = 'Caution notes are advisories in Intelligence now.';
export const FEEDS_RETIRED_WORDS = 'Partner feeds can no longer be changed here: they are moving into Intelligence.';
/**
 * People Ops' retired v15 names. Only the names no mounted screen sends retire here (a search of components/, contexts/ and
 * hooks/ finds no caller): hr:apply_job and hr:get_my_interviews, and user:submit_application, whose two senders (the v15
 * clearance and prospect modals) are gone: a clearance is hr:request_clearance on Me › Requests, an applicant hr:add_applicant.
 * The v15 application file's six went with it. 16.0.6: v15's user:apply_job (no sender; outside the hr: gates, the module
 * switch, the Client belt, the lock and the pause, it filed an application and a notice to every recruiter): a posting is
 * applied for through hr:apply. Every other old name stays live while a mounted screen sends it.
 */
export const PEOPLE_OPS_RETIRED_WORDS = 'People Ops was updated. Reload to see it.';
/** The retired conduct delete. */
export const CONDUCT_RETIRED_WORDS = 'Conduct entries are withdrawn now, not deleted. Reload to see it.';
/** The v15 appeal list and review. */
export const BAN_APPEALS_RETIRED_WORDS = 'Ban appeals moved. Reload to see them.';
/** The five-word health rating, replaced by our reading. */
export const ALLIANCE_RETIRED_WORDS = 'Alliances was updated: a partner now has a reading, not a health rating.';
/**
 * The v15 Alliances reads and cancel (lib/alliances.ts ALLIANCES_RETIRED_WORDS), each retired once no mounted screen sends
 * it (a search of components/, contexts/, hooks/ and services/: AllianceView and DiplomacyTab, the only senders, are
 * deleted; Relations, the Inbox, the Directory and the partner record read in their place).
 */
export { ALLIANCES_RETIRED_WORDS };
/**
 * The Academy's v15 reads (lib/academy.ts ACADEMY_RETIRED_WORDS), each retired once no mounted screen sends it (a search of
 * components/, contexts/, hooks/ and services/; the v15 bodies that still name them are mounted nowhere).
 * list_enrollment_requests stays live: Sign-off mounts the v15 request queue at its foot.
 */
export { ACADEMY_RETIRED_WORDS };
/** The v15 Marketplace reads and its whole-contract delivery, each retired once no mounted screen sends it. */
export const MARKETPLACE_RETIRED_WORDS = 'The Marketplace was updated. Reload to see it.';
/**
 * v15's select-and-delete of many hulls. No mounted screen sends it (a search of components/, contexts/, hooks/ and
 * services/); My hangar's Retire several (fleet:retire_hulls) archives them instead.
 */
export const FLEET_RETIRED_WORDS = 'Ships are retired now, not deleted: use Retire several in My hangar. Reload to see it.';
/**
 * v15's whole-board save, which deleted every mark missing from what it was sent. No mounted screen sends it (a search of
 * components/, contexts/, hooks/ and services/): the board adds, moves and removes one mark at a time
 * (operation:add_board_element, update_board_element, delete_board_element).
 */
export const OPERATIONS_BOARD_RETIRED_WORDS = 'The board saves each mark as it is drawn now. Reload to see it.';
/** The board's channel grant retired; the board reads its own stream from our server. */
export const BOARD_CHANNEL_RETIRED_WORDS = 'The board updates live from MyRSI now. Reload to see it.';
/** 16.0.9: the v15 Government reads the setup wizard replaced. */
export const GOVERNMENT_RETIRED_WORDS = 'Government was updated. Reload to see it.';
export const RETIRED_ACTION_WORDS: Readonly<Record<string, string>> = Object.freeze({
    'intel:list': INTEL_RETIRED_WORDS,
    'intel:get_dossier': INTEL_RETIRED_WORDS,
    'intel:get_reports': INTEL_RETIRED_WORDS,
    'intel:get_recent': INTEL_RETIRED_WORDS,
    'intel:hub_stats': INTEL_RETIRED_WORDS,
    'intel:get_stats': INTEL_RETIRED_WORDS,
    'intel:get_bulletins': INTEL_RETIRED_WORDS,
    'intel:update_affiliation': INTEL_RETIRED_WORDS,
    'alliance:get_dossier': INTEL_RETIRED_WORDS,
    'warrant:create': CAUTION_RETIRED_WORDS,
    'warrant:update': CAUTION_RETIRED_WORDS,
    'warrant:delete': CAUTION_RETIRED_WORDS,
    'warrant:add_note': CAUTION_RETIRED_WORDS,
    'warrant:get_notes': CAUTION_RETIRED_WORDS,
    'warrant:report': CAUTION_RETIRED_WORDS,
    'warrant:generate_report': CAUTION_RETIRED_WORDS,
    'warrant:bulk_delete': CAUTION_RETIRED_WORDS,
    'admin:sync_warrants_to_reports': CAUTION_RETIRED_WORDS,
    'admin:deduplicate_warrants': CAUTION_RETIRED_WORDS,
    'admin:get_trusted_feeds': FEEDS_RETIRED_WORDS,
    'admin:add_trusted_feed': FEEDS_RETIRED_WORDS,
    'admin:update_trusted_feed': FEEDS_RETIRED_WORDS,
    'admin:delete_trusted_feed': FEEDS_RETIRED_WORDS,
    'admin:deduplicate_intel': FEEDS_RETIRED_WORDS,
    'intel:deduplicate': FEEDS_RETIRED_WORDS,
    'hr:apply_job': PEOPLE_OPS_RETIRED_WORDS,
    'hr:get_my_interviews': PEOPLE_OPS_RETIRED_WORDS,
    // The v15 sheet's one save (every answer, the verdict and the score at once). Conduct works the protocol per answer
    // (hr:save_interview_answer) and completes it with hr:complete_interview.
    'hr:save_interview': PEOPLE_OPS_RETIRED_WORDS,
    'user:submit_application': PEOPLE_OPS_RETIRED_WORDS,
    // 16.0.6: no screen sends it; hr:apply files an application under People Ops' gates.
    'user:apply_job': PEOPLE_OPS_RETIRED_WORDS,
    // The v15 application file (UnifiedCaseFileView, `?view=case-file-detail`) is retired onto the case file, and these six
    // were its alone. Its decision and status override (the case file's Decide box: hr:accept_application,
    // hr:decline_application; the stages hr:move_stage, hr:hold, hr:resume), its delete (a case is closed, never deleted:
    // Decline, hr:close_case), its officer (hr:claim_case, hr:reassign_case), its notes and log (hr:add_entry, the people_case
    // read) and v15's second half of a job hire (the accept takes the position itself).
    'hr:update_app_status': PEOPLE_OPS_RETIRED_WORDS,
    'hr:delete_application': PEOPLE_OPS_RETIRED_WORDS,
    'hr:assign_recruiter': PEOPLE_OPS_RETIRED_WORDS,
    'hr:add_log': PEOPLE_OPS_RETIRED_WORDS,
    'hr:get_application_logs': PEOPLE_OPS_RETIRED_WORDS,
    'hr:process_job_approval': PEOPLE_OPS_RETIRED_WORDS,
    // 16.0.9: replaced, and sent by no screen: a transfer goes through its unit leads (hr:answer_transfer_stage,
    // hr:answer_transfer_for_lead, hr:post_transfer), a protocol rides people_interviews and people_ops_setup, and positions
    // are the console's (admin:create_position and its siblings, the same permission).
    'hr:process_transfer': PEOPLE_OPS_RETIRED_WORDS,
    'hr:get_template_details': PEOPLE_OPS_RETIRED_WORDS,
    'hr:create_position': PEOPLE_OPS_RETIRED_WORDS,
    'hr:update_position': PEOPLE_OPS_RETIRED_WORDS,
    'hr:delete_position': PEOPLE_OPS_RETIRED_WORDS,
    // A conduct entry is withdrawn, never deleted; Manage sends admin:withdraw_conduct_entry.
    'admin:delete_conduct_entry': CONDUCT_RETIRED_WORDS,
    // The console Bans page decides on the case and lists through the core read.
    'ban:review_appeal': BAN_APPEALS_RETIRED_WORDS,
    'ban:list_appeals': BAN_APPEALS_RETIRED_WORDS,
    // The health rating is our reading now.
    'alliance:set_health': ALLIANCE_RETIRED_WORDS,
    // The v15 reads (the board, the inbox, a conversation, the directory and the partner record's record band read in
    // their place) and v15's hard cancel (withdraw_request, the soft withdrawal).
    'alliance:get_directory': ALLIANCES_RETIRED_WORDS,
    'alliance:get_alliances': ALLIANCES_RETIRED_WORDS,
    'alliance:get_timeline': ALLIANCES_RETIRED_WORDS,
    'alliance:get_conversations': ALLIANCES_RETIRED_WORDS,
    'alliance:get_messages': ALLIANCES_RETIRED_WORDS,
    'alliance:cancel_request': ALLIANCES_RETIRED_WORDS,
    ...GONE_ACTIONS,
    // The v15 Academy reads. The course record, the run, the enrolment, the course page, Sign-off and Records read their own
    // subsets (academy_course, academy_lesson, academy_run, academy_enrolment, academy_signoff, academy_records).
    'academy:get_course': ACADEMY_RETIRED_WORDS,
    'academy:get_session': ACADEMY_RETIRED_WORDS,
    'academy:get_enrollment': ACADEMY_RETIRED_WORDS,
    'academy:get_catalog_course': ACADEMY_RETIRED_WORDS,
    'academy:list_recommended': ACADEMY_RETIRED_WORDS,
    'academy:report_certification_holders': ACADEMY_RETIRED_WORDS,
    'academy:report_completions': ACADEMY_RETIRED_WORDS,
    'academy:report_course_activity': ACADEMY_RETIRED_WORDS,
    'academy:report_member_transcript': ACADEMY_RETIRED_WORDS,
    // 16.0.9: the one-at-a-time twins of add_course_instructors and recommend_enrollments_bulk.
    'academy:add_course_instructor': ACADEMY_RETIRED_WORDS,
    'academy:recommend_certification': ACADEMY_RETIRED_WORDS,
    // 16.0.9: the setup wizard previews through the gov_restructure_preview read and holds the founding list itself.
    'gov:preview_restructure': GOVERNMENT_RETIRED_WORDS,
    'gov:get_templates': GOVERNMENT_RETIRED_WORDS,
    // The v15 Marketplace reads (the shelf, the listing read, the trading record, contracts and the contract page read in
    // their place) and the whole-contract delivery (deliver_stage, stage by stage).
    'marketplace:browse': MARKETPLACE_RETIRED_WORDS,
    'marketplace:get_listing': MARKETPLACE_RETIRED_WORDS,
    'marketplace:get_rep': MARKETPLACE_RETIRED_WORDS,
    'marketplace:get_profile': MARKETPLACE_RETIRED_WORDS,
    'marketplace:my_contracts': MARKETPLACE_RETIRED_WORDS,
    'marketplace:get_contract': MARKETPLACE_RETIRED_WORDS,
    'marketplace:get_contract_ratings': MARKETPLACE_RETIRED_WORDS,
    'marketplace:get_milestones': MARKETPLACE_RETIRED_WORDS,
    'marketplace:mark_delivered': MARKETPLACE_RETIRED_WORDS,
    // The v15 bulk delete (Retire several archives them; fleet:remove_ship stays for a hull with nothing behind it).
    'fleet:remove_ships': FLEET_RETIRED_WORDS,
    // The v15 whole-board save (the board writes one mark at a time).
    'operation:save_board': OPERATIONS_BOARD_RETIRED_WORDS,
    'operation:get_board_channel': BOARD_CHANNEL_RETIRED_WORDS,
});

/**
 * Single actions refused to a Client on the same path as CLIENT_DENIED_NAMESPACES (the same
 * isClientCaller check, the same audit), for an action that sits in a namespace a Client may
 * otherwise reach. The legacy `qm:*_location` / `warehouse:*_location` actions are aliases of the
 * `org:places:` writers (create, rename, re-pin, archive), so the belt over places covers them too
 * — a drifted qm:manage / warehouse:manage on the Client role must not reach a place write. The
 * three legacy `admin:*_radio_channel` actions are aliases of the `comms:` net writers, so the
 * same belt covers them — a drifted radio:manage on the Client role must not make, rename or
 * delete a net. `admin:update_radio_config` is the Nets editor's start-net write (and the voice
 * switch): the same belt, for the same reason.
 */
export const CLIENT_DENIED_ACTIONS: ReadonlySet<string> = new Set([
    // The catalogue with its values; `admin:` is no denied namespace, and a Client's role never holds this by default.
    'admin:list_commendation_values',
    // `warehouse:` is no denied namespace (a Client may hold its reads): the haul read and members' supply by name. The `qm:` twins are the namespace's.
    'warehouse:get_haul', 'warehouse:ask_supply', 'warehouse:close_supply', 'warehouse:receive_supply', 'warehouse:decline_supply_offer',
    'warehouse:offer_supply', 'warehouse:withdraw_supply_offer',
    // A stock line's note, on the same `warehouse:` namespace.
    'warehouse:set_note',
    // The warehouse:*_location aliases are deleted, and the three qm:*_location ones are covered by the `qm:`
    // namespace (CLIENT_DENIED_NAMESPACES — kit is never a Client's: the read half is the qm_* subsets).
    'admin:add_radio_channel', 'admin:update_radio_channel', 'admin:delete_radio_channel',
    'admin:update_radio_config',
    // The identity and the move's Undo and Done (admin:config:branding, which no Client default carries; the belt over
    // drift, and the write half of `branding_face` in SUBSET_DENIED_TO_CLIENTS).
    'admin:update_branding_identity', 'admin:undo_branding_move', 'admin:dismiss_branding_move',
    // Every admin console action (api/actions/console.ts) — positions, the two reorders, deleting old records and
    // the set-up list. No Client default carries a permission any of them sits on; this is the belt over drift, and
    // the write half of the console subsets in api/query.ts SUBSET_DENIED_TO_CLIENTS
    // (tests/academyClientGate.test.ts pairs them).
    ...CONSOLE_ACTION_NAMES,
    ...UPKEEP_ACTION_NAMES,
    ...CONNECTION_KEY_ACTION_NAMES,
    ...MYRSI_LINK_ACTION_NAMES,
    ...ORG_IMPORT_ACTION_NAMES,
    ...SAVED_KEY_ACTION_NAMES,
    // This edition's own (api/actions/open.ts): the lists of the game and the notes of the upgrade.
    ...OPEN_ACTION_NAMES,
    // The staff's radio and Star Comms actions — Drop everyone, the stale 16.0 room read (org-wide presence) and
    // the whole Star Comms shard (its occupancy, its roster, opening the operation, ACARS, moving an operator).
    // All on comms:manage, which no Client default carries; `radio:` itself cannot be denied (a Client's request
    // net rides radio:auth / radio:lease / radio:answer_move), so they are named one by one — defence in depth
    // over a drifted Client role (tests/commsMoveDispatch.test.ts holds the list whole).
    'radio:reboot', 'radio:status',
    'starcomms:status', 'starcomms:roster', 'starcomms:operation', 'starcomms:acars', 'starcomms:assign',
    // The org's office grant policy (its preview names who would hold what through which office). On
    // admin:config:roles, which no Client default carries; this is the belt over drift, and the write half of the
    // `office_grant_policy` subset in api/query.ts SUBSET_DENIED_TO_CLIENTS.
    'admin:preview_office_grant_policy', 'admin:update_office_grant_policy',
    // The roles editor's Test it on someone names the offices that give the member each permission and until when,
    // the fact `member_office_grants` (SUBSET_DENIED_TO_CLIENTS) withholds from a Client; the same belt here.
    'admin:test_role_change',
    // Tasking an element. On request:manage_responders, which no Client default carries; `request:` itself cannot be
    // denied (a Client files and rates there), so it is named: the write half of the board's withheld elements.
    'request:task_element',
    // Adding and taking off a responder (request:manage_responders, which no Client default carries) are named for the one
    // door the permission does not close: the isRequestLead bypass below. A lead moved to the Client role leaves their open
    // requests' leads and crews (lib/db/requests.ts leaveRequestCrewsOnDemote); this refuses the door if a lead outlives that.
    'request:add_responder', 'request:remove_responder',
    // A crew member's own acts (leave, an entry on the log) sit on any signed-in session, the db layer asserting their seat; a
    // Client crews nothing, so both are named here.
    'request:leave_crew', 'request:crew_note',
    // An awarder's "Still holds it" (admin:review_certification, on admin:award:certification, which no Client default
    // carries). The belt over a drifted Client role.
    'admin:review_certification',
    // The Wiki home's config (featured pages, Start here). On wiki:edit_page; the `wiki:` namespace belt does not cover
    // an `admin:` action, so it is named (tests/wikiClientBelt.test.ts).
    'admin:update_wiki_home_config',
    // Selling for the org is never a Client's, whatever a custom grant says (marketplace:sell_as_org; `marketplace:`
    // itself is a Client's, so the org-side actions are named). lib/db/marketplace/sides.ts refuses the Client role by id
    // again (tests/marketplaceClientGate.test.ts).
    'marketplace:create_org_listing', 'marketplace:update_org_listing',
    // The org's report desk (marketplace:admin) is never a Client's either; lib/db/marketplace/moderation.ts refuses the
    // Client role by id again.
    'marketplace:report_desk', 'marketplace:put_under_review', 'marketplace:decide_report',
    'marketplace:report_contract_view',
    // The org's trading desk (marketplace:sell_as_org); lib/db/marketplace/sides.ts refuses the Client role by id again.
    'marketplace:org_trades',
    // The bill of materials and the materials ask. A Client keeps Craftable and their own requests
    // (`blueprint:` itself is a Client's: view, request); the handlers refuse the Client role by id again.
    'blueprint:set_materials', 'blueprint:get_materials', 'blueprint:craft_materials', 'blueprint:request_materials',
    'blueprint:claim_materials',
    // The operations settings (admin:config:features) move the split of every open debrief and take the paid marks set by hand
    // there; the `operation:` belt does not cover an `admin:` action, so it is named.
    'admin:update_operations_config',
    // Lifting a client's request lock is never a Client's; lib/db/clientRequestLock.ts refuses the Client role by id again.
    'admin:lift_request_lock',
    // The org's answer to a member report is never a Client's (they file, they never triage), whatever a Client role holds.
    'support:triage_move', 'support:triage_answer', 'support:triage_merge',
    'support:triage_decline',
    // support:voice and support:unvoice are NOT here: a Client voices on What's coming like any member, through 046's functions and
    // the same five a month. Clearing another member's shift (request:dispatch) and the org's Discord set-up (admin:config:discord:
    // the config, the role and rank mappings, the member syncs and the admin channel list) are never a Client's. `admin:` and
    // `discord:` are no denied namespaces, so each is named: the belt over a drifted Client role (tests/consoleClientDenials.test.ts).
    'admin:clear_duty',
    'admin:update_discord_config', 'admin:sync_discord_roles', 'admin:sync_all_member_roles', 'admin:member_sync_status',
    'admin:stop_member_sync', 'admin:sync_user_roles', 'admin:update_rank_mapping', 'discord:list_channels_admin',
]);

/**
 * The comms actions a unit's LEAD reaches without comms:manage, through the door in the permission block
 * below (lib/db/commsHear.ts commsUnitLeadCovers reads the units they lead). Kept here, not read off the
 * db barrel, so the gate never depends on a db module to say which actions it opens. Exactly
 * lib/db/commsHear.ts COMMS_UNIT_LEAD_ACTIONS (tests/commsVoiceServer.test.ts).
 */
export const COMMS_UNIT_LEAD_ACTIONS: readonly string[] = ['comms:move', 'comms:call', 'comms:call_reach', 'comms:hail'];

/**
 * The comms actions a comms MANAGER reaches without request:dispatch, through the door in the permission block below. Only
 * the board's read: what the board drives (comms:move, comms:call, comms:call_reach, comms:hail, starcomms:*) sits on
 * comms:manage already. The map entry stays request:dispatch (Dispatch's own gate).
 */
export const COMMS_MANAGER_BOARD_ACTIONS: readonly string[] = ['comms:board'];

/**
 * The comms manager's door: a holder of comms:manage (radio:manage its alias, through the ladder) who is not on the system
 * Client ROLE ID, only for COMMS_MANAGER_BOARD_ACTIONS. `comms:` is Client-denied by role id above this; the door asks again
 * and fails closed on a Client role that cannot be placed (isClientCaller), so it never opens for a Client whatever their
 * role holds. The read decides the rows: getCommsBoard's `all` scope is this same viewer (hearableNets' manager).
 */
export async function commsManagerOpensBoard(
    organizationId: string | undefined,
    user: { id?: number; roleId?: number | null; permissions?: string[] } | null | undefined,
    action: string,
): Promise<boolean> {
    if (!COMMS_MANAGER_BOARD_ACTIONS.includes(action) || !organizationId || !user || typeof user.id !== 'number') return false;
    if (!permissionSatisfied(user.permissions, 'comms:manage')) return false;
    return !(await db.isClientCaller(organizationId, user));
}

export const fullPermissionMap: Record<string, string> = {
    // Admin User Management
    'admin:update_user': 'admin:user:update',
    'admin:update_user_clearance': 'admin:user:manage_clearance',
    // An owed clearance grant's row sets exactly the level it owes (lib/db/users.ts writeOwedClearance).
    'admin:write_owed_clearance': 'admin:user:manage_clearance',
    'admin:bulk_update_user_clearances': 'admin:user:manage_clearance',
    'admin:bulk_demote_to_client': 'admin:user:update_role',
    'admin:bulk_promote_users': 'admin:user:update_role',
    'admin:bulk_set_role': 'admin:user:update_role',
    'admin:bulk_set_affiliate': 'admin:user:update',
    'admin:bulk_set_vip': 'admin:user:update',
    'admin:bulk_assign_unit': 'admin:user:update',
    'admin:bulk_assign_rank': 'admin:user:update',
    'admin:bulk_assign_position': 'admin:user:update',
    'admin:bulk_grant_certification': 'admin:award:certification',
    'admin:bulk_grant_commendation': 'admin:award:commendation',
    'org:get_live_member_stats': 'admin:user:update',
    // The org's places. One permission for every write; the qm:manage / warehouse:manage
    // ladder satisfies it, so every role that managed places still does. Not an optional
    // namespace — places outlive both store switches. Archive replaces delete.
    'org:places:create': 'org:places:manage',
    'org:places:update': 'org:places:manage',
    'org:places:archive': 'org:places:manage',
    'org:places:restore': 'org:places:manage',
    // admin:adjust_rep is RETIRED, reputation is never set by hand (tests/retiredClientActions.test.ts). VIP came back
    // beside the bands as a hand-set flag.
    'admin:promote_user': 'admin:user:update_role',
    'admin:get_rep_history': 'admin:user:view_history',
    // An officer may CLEAR a member's shift (attributed, the member is told) but
    // never set one. Same profile-edit tier the old force-toggle sat on — the
    // action got narrower, not the audience.
    'admin:clear_duty': 'request:dispatch',
    'admin:toggle_affiliate': 'admin:user:update',
    'admin:toggle_vip': 'admin:user:update',
    // The audited lift of a client's request lock, on the tier the client's flags and notes sit on.
    'admin:lift_request_lock': 'admin:user:update',
    // Force-logout / kill a member's sessions — a serious moderation action, so
    // gated at the strong user-management tier (same as promote/demote), not the
    // weaker profile-edit perm used by the toggles above.
    'admin:revoke_user_sessions': 'admin:user:update_role',

    // Org Config
    'admin:add_unit': 'admin:config:units',
    'admin:update_unit': 'admin:config:units',
    'admin:delete_unit': 'admin:config:units',
    'admin:add_rank': 'admin:config:ranks',
    'admin:update_rank': 'admin:config:ranks',
    'admin:delete_rank': 'admin:config:ranks',
    'admin:add_role': 'admin:config:roles',
    'admin:update_role': 'admin:config:roles',
    'admin:delete_role': 'admin:config:roles',
    'admin:get_role_details': 'admin:config:roles',
    'admin:update_role_permissions': 'admin:config:roles',
    // The roles editor's reads. They name members (display name only), so they sit on the same
    // permission as the edit itself.
    'admin:get_roles_overview': 'admin:config:roles',
    'admin:preview_role_permissions': 'admin:config:roles',
    'admin:test_role_change': 'admin:config:roles',
    // The org's office grant switch and released list are the roles editor's owner's (admin:config:roles,
    // never office-grantable). Both are refused to a Client (CLIENT_DENIED_ACTIONS).
    'admin:preview_office_grant_policy': 'admin:config:roles',
    'admin:update_office_grant_policy': 'admin:config:roles',
    // One office's named permissions, previewed in named people before gov:update_position saves them
    // (api/actions/officeGrants.ts). gov:admin's, as the save is; a `gov:` action, so Client-denied and behind Government.
    'gov:preview_office_grants': 'gov:admin',
    'admin:update_clearance': 'admin:config:clearance',
    'admin:add_marker': 'admin:config:clearance',
    'admin:update_marker': 'admin:config:clearance',
    'admin:delete_marker': 'admin:config:clearance',

    // Recognition
    'admin:add_specialization': 'admin:config:specializations',
    'admin:update_specialization': 'admin:config:specializations',
    'admin:delete_specialization': 'admin:config:specializations',
    'admin:add_certification': 'admin:config:certifications',
    'admin:update_certification': 'admin:config:certifications',
    'admin:delete_certification': 'admin:config:certifications',
    'admin:award_certification': 'admin:award:certification',
    'admin:revoke_certification': 'admin:revoke:certification',
    // An awarder's "Still holds it" renews a holding; the award permission only (never revoke or config).
    'admin:review_certification': 'admin:award:certification',
    // What each commendation is worth, for Admin's editor. Never on a member's bundle.
    'admin:list_commendation_values': 'admin:config:commendations',
    'admin:add_commendation': 'admin:config:commendations',
    'admin:update_commendation': 'admin:config:commendations',
    'admin:delete_commendation': 'admin:config:commendations',
    'admin:award_commendation': 'admin:award:commendation',
    'admin:revoke_commendation': 'admin:revoke:commendation',
    'admin:preview_specializations_import': 'admin:config:specializations',
    'admin:bulk_import_specializations': 'admin:config:specializations',
    'admin:preview_certifications_import': 'admin:config:certifications',
    'admin:bulk_import_certifications': 'admin:config:certifications',
    'admin:preview_commendations_import': 'admin:config:commendations',
    'admin:bulk_import_commendations': 'admin:config:commendations',

    // Comms & Notices
    'admin:add_announcement': 'admin:config:notices',
    'admin:update_announcement': 'admin:config:notices',
    'admin:delete_announcement': 'admin:config:notices',
    // The emergency action message (api/actions/eam.ts). No new permission. The send side is on
    // it; the receive side is the caller's own recipient row (any session — `broadcast:` is
    // Client-denied above the gate).
    'broadcast:eam': 'admin:broadcast:eam',
    'broadcast:eam_reach': 'admin:broadcast:eam',
    'broadcast:eam_stand_down': 'admin:broadcast:eam',
    'broadcast:eam_ack': 'user:manage:self',
    'broadcast:eam_receipt': 'user:manage:self',
    // The system broadcast. Kept for a stale 16.0 tab, removed in 16.1.
    'broadcast:alert': 'admin:broadcast:eam',

    // Settings & Integrations
    'admin:update_discord_config': 'admin:config:discord',
    'admin:sync_discord_roles': 'admin:config:discord',
    'admin:sync_all_member_roles': 'admin:config:discord',
    'admin:member_sync_status': 'admin:config:discord',
    'admin:stop_member_sync': 'admin:config:discord',
    'admin:sync_user_roles': 'admin:config:discord',
    'admin:update_rank_mapping': 'admin:config:discord',
    'admin:update_branding_config': 'admin:config:branding',
    'admin:update_branding_identity': 'admin:config:branding',
    'admin:undo_branding_move': 'admin:config:branding',
    'admin:dismiss_branding_move': 'admin:config:branding',
    'admin:update_theme_config': 'admin:config:theme',
    'admin:update_public_page_config': 'admin:config:branding',
    'admin:list_testimonial_candidates': 'admin:config:branding',
    'admin:update_system_config': 'admin:config:branding',
    'admin:update_intel_sharing_config': 'admin:config:api',
    'admin:update_hr_config': 'hr:admin',
    'admin:get_intel_sharing_config': 'admin:config:api',
    // comms:manage (radio:manage its alias), NOT admin:config:branding. This writes settings.radioConfig,
    // which is the org's LiveKit credential store (lib/secrets.ts resolves
    // radio.apiKey/apiSecret/url from it) — every sibling radio action already
    // requires comms:manage, and gating the credential write on the logo-and-
    // colours permission let a "brand manager" role repoint the voice backend.
    // (The tenant path writes only the start net, the switch and the org's push-to-talk key.)
    'admin:update_radio_config': 'comms:manage',
    'admin:update_hero_config': 'admin:config:branding',
    'admin:update_opengraph_config': 'admin:config:metadata',
    'admin:update_ai_config': 'admin:config:ai',
    'admin:update_wiki_home_config': 'wiki:edit_page',
    // The three legacy channel writers, now aliases onto the comms: net writers — on the same
    // permission as the writers they alias.
    'admin:add_radio_channel': 'comms:manage',
    'admin:update_radio_channel': 'comms:manage',
    'admin:delete_radio_channel': 'comms:manage',
    // Comms. "Manages comms" is comms:manage, with radio:manage as its alias
    // (lib/permissionImplications.ts): every role that held radio:manage passes every gate below
    // unchanged, and nobody's access changed. No module switch gates `comms:`. comms:move puts ANOTHER
    // member on a net; targetUserIds / targetUserId are target fields. A unit's LEAD also reaches
    // comms:move / comms:call / comms:call_reach for their own unit.
    'comms:create_net': 'comms:manage',
    'comms:update_net': 'comms:manage',
    'comms:reorder_nets': 'comms:manage',
    'comms:delete_net': 'comms:manage',
    'comms:set_net_access': 'comms:manage',
    // The net form's Discord channel picker, on the net form's own gate (a read of this org's guild through its bot).
    'comms:discord_channels': 'comms:manage',
    // 1g "Who may hear it": the role map (Discord role to permission set) is the escalation target list, read on the Discord
    // page's own permission wherever it is read; the handler also asks for comms:manage, the net form's gate.
    'comms:net_discord_roles': 'admin:config:discord',
    'comms:move': 'comms:manage',
    'comms:call_reach': 'comms:manage',
    'comms:call': 'comms:manage',
    // Get one member's attention on a net, a move's door (a unit's lead for their own unit, COMMS_UNIT_LEAD_ACTIONS).
    'comms:hail': 'comms:manage',
    // The Dispatch comms board: Dispatch's own gate. Its ROWS are scoped on the server: all of them for a comms
    // manager, else the nets the viewer can hear. A comms manager off the Client role reads it without request:dispatch
    // through the manager's door.
    'comms:board': 'request:dispatch',
    // The Discord bot's switch: the Discord page's own permission, no new one. Turn on is Check again too.
    'comms:bot_turn_on': 'admin:config:discord',
    'comms:bot_turn_off': 'admin:config:discord',
    'comms:bot_settings': 'admin:config:discord',
    'radio:reboot': 'comms:manage',
    // radio:auth/op_auth stay member-level — the SERVER now resolves & authorizes the
    // specific channel inside generateRadioToken, so a member may request a token but
    // only for a channel they are actually allowed to join.
    'radio:auth': 'user:manage:self',
    'radio:op_auth': 'user:manage:self',
    // The member's OWN voice actions (api/actions/voice.ts) — the lease the dock reports, the
    // listening mark, the answer to an order addressed to them. Any session (a Client's request net
    // included): each acts only on the caller, and every room is authorised AS THE CALLER first.
    'radio:lease': 'user:manage:self',
    'radio:lease_end': 'user:manage:self',
    'radio:set_listen': 'user:manage:self',
    'radio:answer_move': 'user:manage:self',
    // radio:status enumerates EVERY active room + participant identity org-wide, so it
    // is restricted to comms managers (Phase 1.3). Kept for a stale 16.0 tab (comms:board replaces it;
    // removed in 16.1).
    'radio:status': 'comms:manage',
    // Star Comms reads expose net occupancy + the connected operator roster (the
    // same class of org-wide presence data radio:status guards), so they reuse the
    // comms:manage manage-tier gate — there is no member-level radio/starcomms read.
    'starcomms:status': 'comms:manage',
    'starcomms:roster': 'comms:manage',
    // Control plane (Phase 2): operation open/close, ACARS broadcast, operator
    // assign/move — all manage-tier, audited + per-org rate-limited in the handler.
    'starcomms:operation': 'comms:manage',
    'starcomms:acars': 'comms:manage',
    'starcomms:assign': 'comms:manage',
    // Notification Center: self-scoped — any authed session manages ONLY its own
    // inbox. userId is server-derived; the db layer asserts per-row ownership (BOLA).
    'notifications:mark_read': 'user:manage:self',
    'notifications:mark_all_read': 'user:manage:self',
    'notifications:delete': 'user:manage:self',
    'notifications:clear_read': 'user:manage:self',
    // The member's own notification settings (lib/db/notificationPrefs.ts), self only, userId forced.
    'notifications:set_preferences': 'user:manage:self',
    'notifications:set_quiet_hours': 'user:manage:self',
    // Duty: the member's own shift, on the EXISTING permission string —
    // `user:toggle_duty` is a tier input (inferUserRoleTier, STAFF_VIEW_PERMS, the
    // roster nav gate), so the name stays while the ACTION moves under a protected
    // prefix. userId is dispatcher-forced; the row can only ever be the caller's.
    'duty:start': 'user:toggle_duty',
    'duty:top_up': 'user:toggle_duty',
    'duty:end': 'user:toggle_duty',
    // crews, each on the caller's OWN live shift (the lead's verbs check the lead in the handler).
    'duty:form_crew': 'user:toggle_duty',
    'duty:join_crew': 'user:toggle_duty',
    'duty:leave_crew': 'user:toggle_duty',
    'duty:set_seat': 'user:toggle_duty',
    'duty:set_crew': 'user:toggle_duty',
    'duty:set_hull': 'user:toggle_duty',
    'duty:stand_down': 'user:toggle_duty',
    // The officer's act on any live crew, on the dispatch desk's string as admin:clear_duty is: no
    // user:toggle_duty needed. Client-refused with the namespace; not lock-exempt.
    'duty:stand_down_crew': 'request:dispatch',
    // The dispatcher's bring-on, on the dispatch desk's string (never office-granted: it is in NEVER_OFFICE_GRANTABLE).
    // Client-refused with the namespace; not lock-exempt.
    'duty:bring_on': 'request:dispatch',
    // The watch rota's keeper is the dispatch desk's string: add, repeat a week, remove. Claim ("Take", the no-show take
    // included) and drop are the member's own. All Client-refused with the `duty:` namespace (CLIENT_DENIED_NAMESPACES; a
    // duty: name in CLIENT_DENIED_ACTIONS would repeat it); none lock-exempt.
    'duty:add_watches': 'request:dispatch',
    'duty:repeat_week': 'request:dispatch',
    'duty:remove_watch': 'request:dispatch',
    'duty:claim_watch': 'user:toggle_duty',
    'duty:drop_watch': 'user:toggle_duty',
    // PLATFORM reference data (UEX-sourced locations), not org data — backs the
    // location autocomplete on the request modals.
    'system:search_locations': 'user:manage:self',
    // 'system:get_clearances' / 'system:get_markers' used to sit here on the same
    // 'user:manage:self' pseudo-perm, justified as "reference-data lookups … available
    // to any authenticated user". They were not the same shape as search_locations:
    // that one returns PLATFORM rows, these returned the ORG's clearance ladder and
    // caveat vocabulary to every Client. Both actions are deleted (api/actions/system.ts).
    // The lesson generalises — "reference data" is a description of a table's shape,
    // not of its audience.
    // org:claim: any authenticated user can attempt; the claim code itself is
    // the privilege guard (validateClaimCode TTL + rate limit).
    'org:claim': 'user:manage:self',
    // First-time setup lifecycle: the wizard's FINISH SETUP / "finish later" writes
    // settings.setupState. Same perm as the features step it sits behind.
    'admin:complete_setup': 'admin:config:features',

    // Feature flag toggles (gating optional modules like marketplace, quartermasters)
    'admin:update_features': 'admin:config:features',
    // The debrief window, 7-60 days, on Admin › Modules' Operations row.
    'admin:update_operations_config': 'admin:config:features',
    'admin:get_features': 'admin:config:features',

    // Marketplace & Contracts
    'marketplace:get_categories':       'marketplace:view',
    // browse, get_listing, get_rep, get_profile, get_contract_ratings, mark_delivered, my_contracts, get_contract and
    // get_milestones are RETIRED (RETIRED_ACTION_WORDS): no map entry, no handler. The reads (lib/db/marketplace/reads/): who
    // sees which listing and trader is decided in the db layer.
    'marketplace:shelf':                'marketplace:view',
    'marketplace:listing':              'marketplace:view',
    'marketplace:trader_record':        'marketplace:view',
    // The viewer's own member listings (the dispatcher's member only).
    'marketplace:my_listings':          'marketplace:view',
    'marketplace:create_listing':       'marketplace:list',
    'marketplace:update_listing':       'marketplace:list',
    'marketplace:delete_listing':       'marketplace:list',
    // The org's own listings (any holder; decided in lib/db/marketplace/orgListings.ts).
    'marketplace:create_org_listing':   'marketplace:sell_as_org',
    'marketplace:update_org_listing':   'marketplace:sell_as_org',
    'marketplace:propose_contract':     'marketplace:contract',
    'marketplace:accept_contract':      'marketplace:contract',
    'marketplace:confirm_received':     'marketplace:contract',
    'marketplace:cancel_contract':      'marketplace:contract',
    'marketplace:rate_contract':        'marketplace:contract',
    'marketplace:toggle_milestone':     'marketplace:contract',
    'marketplace:delete_milestone':     'marketplace:contract',
    // Stages and their money (the seller side, the buying org across orgs, the org side; by side in the db layer).
    'marketplace:deliver_stage':        'marketplace:contract',
    'marketplace:receive_stage':        'marketplace:contract',
    'marketplace:retry_stage_money':    'marketplace:contract',
    // The party reads (who reads which contract is decided in lib/db/marketplace/reads/), and the org's desk.
    'marketplace:contracts':            'marketplace:contract',
    'marketplace:contract_page':        'marketplace:contract',
    'marketplace:thread':               'marketplace:contract',
    // A party's message on its contract (parties only, by side, in lib/db/marketplace/thread.ts).
    'marketplace:post_message':         'marketplace:contract',
    'marketplace:org_trades':           'marketplace:sell_as_org',

    // Blueprint Manager list_registry carries owner identity and is additionally
    // refused to Clients inside the handler; list_craftable is the Client-safe
    // projection. Both sit on blueprint:view because they are the same "browse
    // what we can craft" capability at two different resolutions.
    'blueprint:list_registry':    'blueprint:view',
    'blueprint:list_craftable':   'blueprint:view',
    'blueprint:list_requests':    'blueprint:view',
    // ── Org bans ──
    // Staff side: one permission covers placing, lifting, listing and reviewing
    // appeals. Splitting them would let an org grant "can ban" without "can lift",
    // which is a trap rather than a feature.
    'ban:place':                  'admin:user:ban',
    'ban:lift':                   'admin:user:ban',
    'ban:list':                   'admin:user:ban',
    // The appeal's decision (upheld lifts the ban) and note, on its case; the writer adds caseAccess and recusal (the
    // placer). Core: no module switch.
    'ban:decide_appeal':          'admin:user:ban',
    'ban:add_appeal_note':        'admin:user:ban',
    // Self side: reachable BY A BANNED USER (see BAN_EXEMPT_ACTIONS). These take
    // no target and derive everything from the dispatcher-forced actor, so
    // "any authenticated session" is the correct gate — the data boundary is the
    // handler's self-scoping, not a permission.
    'ban:my_notice':              'user:manage:self',
    'ban:submit_appeal':          'user:manage:self',
    'blueprint:register':         'blueprint:register',
    'blueprint:update':           'blueprint:register',
    'blueprint:delete':           'blueprint:register',
    'blueprint:create_request':   'blueprint:request',
    // The requester side of the two-sided close. Deliberately NOT blueprint:craft:
    // confirming receipt is the requester's act and the handler admits nobody else.
    'blueprint:confirm_received': 'blueprint:request',
    'blueprint:cancel_request':   'blueprint:request',
    'blueprint:claim_request':    'blueprint:craft',
    'blueprint:release_request':  'blueprint:craft',
    'blueprint:mark_ready':       'blueprint:craft',
    'blueprint:mark_delivered':   'blueprint:craft',
    // Set by the blueprint's owner or blueprint:manage (the handler); read for its editor by any member; the craft
    // card's check and the materials ask are the claiming crafter's.
    'blueprint:set_materials':     'blueprint:register',
    'blueprint:get_materials':     'blueprint:view',
    'blueprint:craft_materials':   'blueprint:craft',
    'blueprint:request_materials': 'blueprint:craft',
    // The claiming crafter's materials claim (the handler); the treasury desk decides it under finance:approve.
    'blueprint:claim_materials':   'blueprint:craft',
    'marketplace:report_listing':       'marketplace:view',
    // A party reports a contract; the reporter's own reports; the org's desk (lib/db/marketplace/moderation.ts).
    'marketplace:report_contract':      'marketplace:contract',
    'marketplace:my_reports':           'marketplace:view',
    'marketplace:report_desk':          'marketplace:admin',
    'marketplace:put_under_review':     'marketplace:admin',
    'marketplace:decide_report':        'marketplace:admin',
    'marketplace:report_contract_view': 'marketplace:admin',

    // Finances (org treasury / bank ledger)
    'finance:list_accounts':            'finance:view',
    'finance:list_ledger':              'finance:view',
    'finance:get_entry':                'finance:view',
    'finance:get_overview':             'finance:view',
    'finance:export_csv':               'finance:view',
    'finance:submit_deposit':           'finance:deposit',
    'finance:submit_withdrawal':        'finance:withdraw_request',
    'finance:approve_entry':            'finance:approve',
    'finance:reject_entry':             'finance:approve',
    // The caller's own waiting deposit or withdrawal request, whichever of the two permissions above it took (or no longer
    // hold): the writer answers any other row with the one 404 (lib/db/finances.ts withdrawOwnLedgerEntry).
    'finance:withdraw_entry':           'user:manage:self',
    'finance:reverse_entry':            'finance:manage',
    'finance:record_adjustment':        'finance:manage',
    'finance:create_account':           'finance:manage',
    'finance:update_account':           'finance:manage',
    'finance:archive_account':          'finance:manage',
    // The treasury's first run — the General account, its alt and its opening balance. Refused once any account
    // exists. A treasurer's act, beside the account writes.
    'finance:open_treasury':            'finance:manage',
    'finance:reconcile':                'finance:manage',
    // The treasury spine. Settling an operation needs treasury authority: the preview names the
    // payees and amounts, so it sits on the same permission as the write. Under `finance:`, never
    // `operation:` — the op-owner bypass below applies to operation:* only, so owning an op never
    // settles it. Marking a receivable paid is a desk verb (it writes a pending claim someone
    // still approves); withdrawing one writes off money owed.
    'finance:preview_settlement':       'finance:manage',
    'finance:settle_operation':         'finance:manage',
    'finance:transfer':                 'finance:manage',
    'finance:mark_receivable_paid':     'finance:approve',
    'finance:withdraw_receivable':      'finance:manage',
    // A typed statement of one alt (its correction, when it disagrees, in the same SQL call) and the close of its
    // owed review. Treasurers' acts; no new permission.
    'finance:file_statement':           'finance:manage',
    'finance:close_statement':          'finance:manage',
    // Summary only's one switch, beside the Member set's finance:view that decides the preset. On the roles editor's own
    // permission, since a preset is who reads what; never a permission write itself (lib/db/financeBooks.ts).
    'finance:set_books_summary':        'admin:config:roles',
    // Where a completed client job's fee lands (Accounts & rules), a treasurer's choice.
    'finance:set_service_fee_account':  'finance:manage',

    // Quartermaster (org inventory / armoury)
    'qm:list_catalog':                  'qm:view',
    'qm:search_catalog':                'qm:view',
    'qm:list_locations':                'qm:view',
    'qm:list_inventory':                'qm:view',
    'qm:count_inventory':               'qm:view',
    'qm:list_inventory_facets':         'qm:view',
    // Every list that names another member's kit is qm:manage; a member reads their own kit through the
    // `qm_mine` subset. qm:list_member_records and qm:list_low_stock are gone.
    'qm:list_issuances':                'qm:manage',
    'qm:list_overdue':                  'qm:manage',
    'qm:get_overview':                  'qm:view',
    'qm:export_csv':                    'qm:view',
    'qm:request_issuance':              'qm:request',
    'qm:create_inventory':              'qm:manage',
    'qm:update_inventory':              'qm:manage',
    'qm:transfer_inventory':            'qm:manage',
    'qm:remove_inventory':              'qm:manage',
    'qm:adjust_inventory':              'qm:manage',
    'qm:fulfil_issuance':               'qm:manage',
    'qm:issue_direct':                  'qm:manage',
    'qm:issue_bulk':                    'qm:manage',
    'qm:return_issuance':               'qm:manage',
    'qm:return_bulk':                   'qm:manage',
    'qm:write_off_issuance':            'qm:manage',
    'qm:decline_issuance':              'qm:manage',
    'qm:withdraw_issuance':             'qm:request',
    'qm:chase_issuance':                'qm:manage',
    'qm:set_level':                     'qm:manage',
    // The two asker's acts narrow further in the writer: the unit's own leader in this org, or qm:manage.
    'qm:ask_unit_kit':                  'qm:request',
    'qm:withdraw_unit_ask':             'qm:request',
    'qm:issue_unit_ask':                'qm:manage',
    'qm:decline_unit_ask':              'qm:manage',
    // Members' supply (one factory, lib/db/logisticsSupply.ts). Offer and withdraw narrow further in the writer: the member's own.
    'qm:ask_supply':                    'qm:manage',
    'qm:close_supply':                  'qm:manage',
    'qm:receive_supply':                'qm:manage',
    'qm:decline_supply_offer':          'qm:manage',
    'qm:offer_supply':                  'qm:request',
    'qm:withdraw_supply_offer':         'qm:request',
    // An era start or undo zeroes or restores the whole stores. Its own permission, named in Admin,
    // never a Client's (CLIENT_DENIED_NAMESPACES), never office-grantable.
    'logistics:start_era':              'admin:data:era',
    'logistics:undo_era':               'admin:data:era',
    // Patch day (v16 Events EA): Not this patch, on the era's own permission (lib/db/patchDay.ts).
    'logistics:patch_decline':          'admin:data:era',
    'qm:create_location':               'qm:manage',
    'qm:update_location':               'qm:manage',
    'qm:delete_location':               'qm:manage',
    'qm:create_catalog_item':           'qm:admin',
    'qm:update_catalog_item':           'qm:admin',
    'qm:delete_catalog_item':           'qm:admin',

    // Warehouse — bulk fungible commodities
    'warehouse:list_catalog':           'warehouse:view',
    'warehouse:search_catalog':         'warehouse:view',
    'warehouse:list_stock':             'warehouse:view',
    'warehouse:count_stock':            'warehouse:view',
    'warehouse:list_movements':         'warehouse:view',
    'warehouse:list_withdrawals':       'warehouse:view',
    'warehouse:get_overview':           'warehouse:view',
    'warehouse:export_csv':             'warehouse:view',
    'warehouse:request_withdrawal':     'warehouse:request',
    'warehouse:cancel_withdrawal':      'warehouse:request',
    'warehouse:create_stock':           'warehouse:manage',
    'warehouse:delete_stock':           'warehouse:manage',
    'warehouse:adjust_stock':           'warehouse:manage',
    'warehouse:transfer_stock':         'warehouse:manage',
    'warehouse:approve_withdrawal':     'warehouse:manage',
    'warehouse:deny_withdrawal':        'warehouse:manage',
    'warehouse:fulfil_withdrawal':      'warehouse:manage',
    // Counts only, at most 25 withdrawals; the crew half reads fleet:view in the reader.
    'warehouse:get_haul':               'warehouse:manage',
    // The supply twins of the `qm:` block above.
    'warehouse:ask_supply':             'warehouse:manage',
    'warehouse:close_supply':           'warehouse:manage',
    'warehouse:receive_supply':         'warehouse:manage',
    'warehouse:decline_supply_offer':   'warehouse:manage',
    'warehouse:offer_supply':           'warehouse:request',
    'warehouse:withdraw_supply_offer':  'warehouse:request',
    'warehouse:create_catalog_item':    'warehouse:admin',
    'warehouse:update_catalog_item':    'warehouse:admin',
    'warehouse:archive_catalog_item':   'warehouse:admin',
    'warehouse:delete_catalog_item':    'warehouse:admin',
    'warehouse:export_catalog':         'warehouse:view',
    'warehouse:preview_import_catalog': 'warehouse:admin',
    'warehouse:import_catalog':         'warehouse:admin',
    // levels, prices, the catalogue key.
    'warehouse:set_level':              'warehouse:manage',
    'warehouse:set_note':               'warehouse:manage',
    'warehouse:set_price':              'warehouse:admin',
    'warehouse:link_commodity':         'warehouse:admin',

    // Academy (LMS) — a LADDER, not three independent capabilities. Each rung
    // satisfies the ones below it through lib/permissionImplications.ts, so an org
    // grants a role the single rung it needs:
    //   academy:view      the member baseline. Browse the catalogue, enrol, work
    //                     through your own courses. NOTHING academy loads without it.
    //   academy:instruct  + author courses, run sessions and rosters (staff surfaces,
    //                     BOLA-scoped in the db layer to the actor's assigned courses)
    //   academy:manage    + approve courses, certify results (the Learning Manager)
    //
    // The self-service half used to map to `user:manage:self` — "any authenticated
    // session" — on the reasoning that members need no academy permission. That made
    // the module unconditionally on for everyone the moment an org enabled it, and it
    // is why a Client-role denial had to be bolted on above the permission gate
    // (CLIENT_DENIED_NAMESPACES): there was no permission left to deny them with.
    'academy:create_course':            'academy:instruct',
    'academy:update_course':            'academy:instruct',
    'academy:delete_course':            'academy:instruct',
    'academy:submit_course':            'academy:instruct',
    'academy:set_course_certification': 'academy:manage',
    'academy:approve_course':           'academy:manage',
    'academy:reject_course':            'academy:manage',
    'academy:set_course_archived':      'academy:manage',
    'academy:set_course_access':        'academy:manage',
    'academy:add_course_instructors':   'academy:instruct',
    'academy:withdraw_enrollments_bulk':'academy:instruct',
    'academy:recommend_enrollments_bulk':'academy:instruct',
    'academy:remove_course_instructor': 'academy:instruct',
    'academy:create_module':            'academy:instruct',
    'academy:update_module':            'academy:instruct',
    'academy:delete_module':            'academy:instruct',
    'academy:create_lesson':            'academy:instruct',
    'academy:update_lesson':            'academy:instruct',
    'academy:delete_lesson':            'academy:instruct',
    'academy:create_outcome':           'academy:instruct',
    'academy:update_outcome':           'academy:instruct',
    'academy:delete_outcome':           'academy:instruct',
    'academy:reorder_modules':          'academy:instruct',
    'academy:reorder_lessons':          'academy:instruct',
    'academy:reorder_outcomes':         'academy:instruct',
    'academy:create_session':           'academy:instruct',
    'academy:update_session':           'academy:instruct',
    'academy:set_session_status':       'academy:instruct',
    'academy:add_session_instructor':   'academy:instruct',
    'academy:remove_session_instructor':'academy:instruct',
    'academy:assign_students':          'academy:instruct',
    'academy:assess_outcome':           'academy:instruct',
    'academy:certify_and_complete':     'academy:manage',
    // Member self-service. The db layer additionally enforces self-or-instructor
    // on each of these (an enrolment id is not enough — it must be yours).
    'academy:self_enroll':              'academy:view',
    'academy:withdraw_enrollment':      'academy:view',
    // Self-nomination: asking is a member action; deciding is a staff one, narrowed
    // further in the db layer to the sessions the actor can actually run.
    'academy:request_enrollment':          'academy:view',
    'academy:withdraw_enrollment_request': 'academy:view',
    'academy:decide_enrollment_request':   'academy:instruct',
    // Every pending ask in the org (Sign-off's queue, academy:manage); an instructor reads only their own runs' asks,
    // through the Instruction reader.
    'academy:list_enrollment_requests':    'academy:manage',
    'academy:mark_lesson':              'academy:view',
    // The v15 reads (get_enrollment, get_catalog_course, get_course, get_session, list_recommended and the four report_*
    // actions) are RETIRED: RETIRED_ACTION_WORDS answers each in words; the Academy's subsets read in their place. The
    // build side. Requirements and lesson links are an author's (the db layer: assertCanEditCourse, the review freeze); how
    // a course runs is a Learning Manager's; a watch is the member's own, on a published course.
    'academy:set_course_requirements':  'academy:instruct',
    'academy:link_lesson_outcome':      'academy:instruct',
    'academy:set_course_delivery':      'academy:manage',
    'academy:watch':                    'academy:view',
    'academy:unwatch':                  'academy:view',
    // The player's My notes, the member's own (lib/db/academy/notes.ts).
    'academy:save_lesson_note':         'academy:view',
    'academy:delete_lesson_note':       'academy:view',
    // The run side. The answer is the member's own; attendance, the nudge, Run it again, the column and Clear are the
    // run's or its course's instructors', or a Learning Manager's (the db layer: assertHoldsRun).
    'academy:confirm_attendance':       'academy:view',
    'academy:set_attendance':           'academy:instruct',
    'academy:nudge_unconfirmed':        'academy:instruct',
    'academy:clone_session':            'academy:instruct',
    'academy:assess_outcomes_bulk':     'academy:instruct',
    'academy:clear_outcomes':           'academy:instruct',
    // The member's own certificate announced once (the db layer: the caller's own holding, in-org).
    'academy:announce_certificate':     'academy:view',
    // Sign-off: a Learning Manager's; awarding the certificate also needs admin:award:certification (the db layer:
    // the escalation denial on certify with the award, single and bulk, and on award_completed).
    'academy:certify_enrollments_bulk': 'academy:manage',
    'academy:award_completed':          'academy:manage',

    // External Tools & API
    'admin:list_tool_audiences': 'admin:config:tools',
    'admin:add_tool': 'admin:config:tools',
    'admin:update_tool': 'admin:config:tools',
    'admin:delete_tool': 'admin:config:tools',
    'admin:reorder_tool': 'admin:config:tools',
    'api:create_key': 'admin:config:api',
    'api:delete_key': 'admin:config:api',
    'api:list_keys': 'admin:config:api',

    // Service Types
    'admin:add_service_type': 'admin:config:servicetypes',
    'admin:update_service_type': 'admin:config:servicetypes',
    'admin:delete_service_type': 'admin:config:servicetypes',

    // Intelligence. Every action lives in `intel:` (PROTECTED, Client-denied, behind the module switch). The v15 names
    // that left (every `warrant:` action, the v15 reads, the `admin:` feed actions) have NO entry here: they answer
    // RETIRED_ACTION_WORDS (400 in words), never a handler. intel:view read the module, report it to the platform, ask for
    // eyes, watch intel:create file, log an encounter, raise a bulletin, take a task, answer a question; and the four the
    // handler
    //                 narrows: edit and withdraw (the filer's own, unverified), renew and end a bulletin (its author,
    //                 intel:verify or intel:manage) intel:verify review (accept within the officer's own clearance, reject,
    //                 ask), override, collection, eyes intel:manage delete, the bulk tools, sources and partner feeds, the
    //                 AI read (nothing implies it: tests/intelDispatch.test.ts) advisories warrant:create to issue,
    //                 warrant:manage to amend, rescind, keep, delete and note; EVERY advisory act also needs intel:view and
    //                 to read the advisory (lib/db/intelAdvisories.ts)
    'intel:search': 'intel:view',
    'intel:ask_for_eyes': 'intel:view',
    'intel:watch': 'intel:view',
    'intel:unwatch': 'intel:view',
    'intel:file_report': 'intel:create',
    'intel:log_encounter': 'intel:create',
    // The stale-tab alias of file_report until 16.1 (its level becomes the suggestion; threat, tags and evidence ignored).
    'intel:create_report': 'intel:create',
    // intel:create so the filer can reach their own unverified report; the handler holds anyone else to intel:manage.
    'intel:update_report': 'intel:create',
    'intel:withdraw_report': 'intel:create',
    'intel:answer_question': 'intel:create',
    'intel:create_bulletin': 'intel:create',
    // The author, intel:verify or intel:manage (checked in lib/db/intelBulletins.ts); a bulletin_seen is a sighting.
    'intel:renew_bulletin': 'intel:create',
    'intel:end_bulletin': 'intel:create',
    'intel:bulletin_seen': 'intel:create',
    'intel:take_task': 'intel:create',
    // The member's own name off an open task; a decided report reopened by an officer.
    'intel:leave_task': 'intel:create',
    'intel:reopen_report': 'intel:verify',
    // One report onto another subject: the act needs to clear the report, never intel:manage.
    'intel:move_report': 'intel:verify',
    'intel:preview_accept': 'intel:verify',
    'intel:accept_report': 'intel:verify',
    'intel:reject_report': 'intel:verify',
    'intel:ask_report': 'intel:verify',
    'intel:override_standing': 'intel:verify',
    'intel:clear_override': 'intel:verify',
    'intel:post_task': 'intel:verify',
    'intel:close_task': 'intel:verify',
    'intel:reopen_task': 'intel:verify',
    'intel:answer_eyes': 'intel:verify',
    'intel:dismiss_eyes': 'intel:verify',
    'intel:delete_report': 'intel:manage',
    'intel:bulk_add_tags': 'intel:manage',
    'intel:bulk_update_affiliation': 'intel:manage',
    'intel:bulk_delete_reports': 'intel:manage',
    // intel:manage alone: authors END their bulletin (the dispatcher's v15 author bypass is gone).
    'intel:delete_bulletin': 'intel:manage',
    // intel:manage: generation writes the org-shared summary cache, whose READ gate is intel:manage.
    'intel:generate_summary': 'intel:manage',
    'intel:set_source_tier': 'intel:manage',
    'intel:add_feed': 'intel:manage',
    'intel:update_feed': 'intel:manage',
    'intel:delete_feed': 'intel:manage',
    'intel:sync_feeds': 'intel:manage',
    'intel:issue_advisory': 'warrant:create',
    'intel:amend_advisory': 'warrant:manage',
    'intel:rescind_advisory': 'warrant:manage',
    'intel:keep_advisory': 'warrant:manage',
    'intel:delete_advisory': 'warrant:manage',
    'intel:add_advisory_note': 'warrant:manage',

    // Conduct
    'admin:add_conduct_entry': 'user:manage:conduct_record',
    // withdrawn, never deleted (admin:delete_conduct_entry retired into it).
    'admin:withdraw_conduct_entry': 'user:manage:conduct_record',
    'admin:delete_request': 'request:delete',

    // Database. OWNER-grade: repair re-grants permissions and can seat an Admin. Both sat on admin:access, a seeded
    // DISPATCHER default. The old prune is retired (admin:data_purge replaces it). The two module resets are retired
    // too; lib/db/eras.ts). (tests/dbToolsOwnerGate.test.ts.)
    'admin:db:check': 'admin:config:roles',
    'admin:db:repair': 'admin:config:roles',

    // Discord directory (read-only) — used by both the Comms Plan editor
    // (manager-only context) and the operation announcement picker in the
    // create wizard (creator-level context). Channel names are not sensitive
    // (any Discord member could see them), so we gate at the lowest needed
    // permission.
    'discord:list_guild_channels': 'operations:create',
    'discord:list_channels_admin': 'admin:config:discord',

    // HR Actions
    // Eligible-officer/interviewer pickers. hr:view matches the surfaces that render
    // them (the case file and the schedule-interview modal both sit behind it), and
    // the response is { id, name } only — no permission arrays travel to the client.
    'hr:get_eligible_officers': 'hr:view',
    'hr:create_application': 'user:manage:self',
    'hr:update_application_data': 'hr:recruiter',
    'hr:create_interview': 'hr:recruiter',
    'hr:update_interview': 'hr:recruiter',
    'hr:update_interview_interviewer': 'hr:manager',
    'hr:delete_interview': 'hr:manager',
    'hr:reopen_interview': 'hr:manager',
    'hr:create_job': 'hr:manager',
    'hr:update_job': 'hr:manager',
    'hr:update_job_status': 'hr:manager',
    'hr:delete_job': 'hr:manager',
    // Self-scoped: the caller's own application for the client product's membership card.
    'hr:my_application': 'user:manage:self',
    'hr:request_transfer': 'user:manage:self',
    // The transfer's stages (lib/db/transfers.ts). The named member's acts are any session here, checked in the writer: the
    // stage's live unit lead, the member's unit lead (or hr:manager) proposing, whoever opened it withdrawing.
    'hr:answer_transfer_stage': 'user:manage:self',
    'hr:propose_transfer': 'user:manage:self',
    'hr:withdraw_transfer': 'user:manage:self',
    // A member asks for a clearance (their own vetting case, checked in the writer); hr:recruiter decides it.
    'hr:request_clearance': 'user:manage:self',
    'hr:decide_vetting': 'hr:recruiter',
    // A caseworker opens a vetting case from Casework (checked again in the writer).
    'hr:open_vetting': 'hr:recruiter',
    // An HR reviewer refers a ban appeal they hold in full to the ban desk (the decision is admin:user:ban's).
    'hr:refer_ban_appeal': 'hr:recruiter',
    'hr:answer_transfer_for_lead': 'hr:manager',
    'hr:post_transfer': 'hr:manager',
    'hr:create_template': 'hr:admin',
    'hr:update_template': 'hr:admin',
    'hr:delete_template': 'hr:admin',
    'hr:get_application_data': 'hr:recruiter',
    // The case writers (api/actions/hr.ts → lib/db/hrCases.ts). This is the outer gate; every writer re-checks its
    // permission against the RESOLVED set and runs caseAccess and recusal. hr:close_case also passes a break-glass holder
    // (CASE_REFERRAL_DECISION_ACTIONS): a case referred to command is theirs to decide.
    'hr:claim_case': 'hr:recruiter',
    'hr:open_case': 'hr:recruiter',
    'hr:add_entry': 'hr:recruiter',
    'hr:edit_entry': 'hr:recruiter',
    'hr:raise_sensitivity': 'hr:recruiter',
    'hr:add_to_access': 'hr:recruiter',
    'hr:remove_from_access': 'hr:recruiter',
    'hr:ask_response': 'hr:recruiter',
    'hr:chase': 'hr:recruiter',
    'hr:extend_due': 'hr:recruiter',
    // A vetting or conduct case one stage on or back (caseAccess full and write in the writer).
    'hr:move_case_stage': 'hr:recruiter',
    'hr:proceed_without': 'hr:recruiter',
    'hr:refer_to_command': 'hr:recruiter',
    'hr:close_case': 'hr:recruiter',
    // The finding; with sanctions hr:manager, checked in the writer (v15's decide gate).
    'hr:record_finding': 'hr:recruiter',
    'hr:reassign_case': 'hr:manager',
    'hr:break_glass': 'hr:case:break_glass',
    'hr:override_recusal': 'hr:case:override_recusal',
    // The subject's one response: any session here, the asked subject checked in the writer (anyone else: ONE 404).
    'hr:respond_to_case': 'user:manage:self',
    // Recruitment (api/actions/hr.ts → lib/db/hrRecruitment.ts). Apply and withdraw are any session (a Client too,
    // CLIENT_PEOPLE_OPS_ACTIONS; the writer reads the applicant and their own case); the card's acts are casework,
    // re-checked through caseAccess; the pipeline is hr:admin's. The hire's promote rides its ROLE (lib/db/hirePromote.ts).
    'hr:apply': 'user:manage:self',
    'hr:withdraw_request': 'user:manage:self',
    'hr:add_applicant': 'hr:recruiter',
    'hr:nominate': 'hr:recruiter',
    'hr:move_stage': 'hr:recruiter',
    'hr:decline_application': 'hr:recruiter',
    'hr:hold': 'hr:recruiter',
    'hr:resume': 'hr:recruiter',
    'hr:accept_application': 'hr:recruiter',
    'hr:set_pipeline': 'hr:admin',
    // The named member's acts are any session here, checked in the writer (the required sponsor; a seat on the interview's
    // panel, through caseAccess on its case); onboarding is hr:manager's (a tick also the track's sponsor, checked in the
    // writer); the console's People setup is hr:admin's (lib/db/peopleOpsSetup.ts).
    'hr:answer_sponsorship': 'user:manage:self',
    'hr:save_interview_answer': 'user:manage:self',
    'hr:complete_interview': 'user:manage:self',
    'hr:start_onboarding': 'hr:manager',
    // A track opened by hand for a member already here (lib/db/hrOnboarding.ts openTrack).
    'hr:open_track': 'hr:manager',
    'hr:assign_sponsor': 'hr:manager',
    'hr:tick_checklist': 'user:manage:self',
    // The sponsor's word: any session here; the writer lets the track's own sponsor only (else ONE 404).
    'hr:write_sponsor_word': 'user:manage:self',
    'hr:probation_verdict': 'hr:manager',
    'hr:update_settings': 'hr:admin',
    'hr:set_checklist': 'hr:admin',

    // user:apply_job is RETIRED (RETIRED_ACTION_WORDS, 400 in words): no map entry, no handler.

    // Unit Feed
    'unit:get_feed': 'user:view:roster',
    'unit:create_post': 'user:view:roster',
    'unit:delete_post': 'user:view:roster',
    'unit:update_details': 'unit:manage:own',

    // The offered profile. The member's own row (any member session; `personnel:` is
    // Client-denied above the gate, which is what keeps a Client out), and an officer's clear of
    // another member's field, at the profile-edit tier.
    'personnel:update_profile': 'user:manage:self',
    'personnel:clear_profile_field': 'admin:user:update',
    // The member's own away spell, mapped as the profile is: self only (the forced userId), and `personnel:` is
    // Client-denied above the gate.
    'personnel:set_away': 'user:manage:self',
    'personnel:end_away': 'user:manage:self',
    // The away dialog's line, the caller's OWN held watches a spell would open; mapped as its siblings (self only, the
    // forced userId; no member id is read) and Client-denied by the namespace, by the Client ROLE ID.
    'personnel:away_watch_count': 'user:manage:self',
    // Record a departure, which ends a member's access. Its own permission (Admins by default, never
    // office-granted). Lock-exempt (LOCK_EXEMPT_ACTIONS).
    'personnel:record_departure': 'personnel:record_departure',
    // The ONE refuse action for an owed sanction of either source; any session at the gate, the row's desk permission
    // checked in the writer (lib/db/sanctions.ts refuseSanction), whatever the People Ops switch.
    'personnel:refuse_sanction': 'user:manage:self',
    // Ask for access. The member's own ask and withdrawal (self, the forced userId; `personnel:` is Client-denied by the Client
    // ROLE ID above the gate), and the role managers' decline on their own gate (People › Access asks).
    'personnel:ask_access': 'user:manage:self',
    'personnel:withdraw_access_ask': 'user:manage:self',
    'personnel:decline_access_ask': 'admin:config:roles',

    // Request Actions
    'request:create': 'request:create',
    'request:create_adhoc': 'request:create_adhoc',
    'request:triage': 'request:triage',
    'request:admin_accept': 'request:dispatch',
    'request:accept': 'request:accept',
    'request:start': 'request:start',
    'request:complete': 'request:complete',
    'request:cancel': 'request:cancel',
    'request:rate': 'request:rate',
    'request:add_note': 'request:update',
    'request:update_status': 'request:update',
    'request:dispatch_members': 'request:dispatch',
    'request:add_responder': 'request:manage_responders',
    'request:remove_responder': 'request:manage_responders',
    // A responder's own acts, on their seat and not on a permission (lib/db/requests.ts asserts it): somebody placed on a crew who
    // cannot accept requests can still leave it and write to its log. Client-denied by name (CLIENT_DENIED_ACTIONS).
    'request:leave_crew': 'user:manage:self',
    'request:crew_note': 'user:manage:self',
    'request:set_lead': 'request:set_lead',
    'request:add_party_member': 'request:update',
    'request:remove_party_member': 'request:update',
    'request:refuse': 'request:triage',
    'request:delete': 'request:delete',
    // The perm says "may act as a client", the row says "on this one".
    'request:attach_operation': 'request:update',
    'request:client_note': 'request:create',
    'request:dismiss_rating': 'request:rate',
    // The ask. Asking an off-duty member is crew management (the same string as
    // add_responder; the isRequestLead bypass below covers add/remove ONLY). The answer is
    // the member's own act on their own ask, so it sits on request:accept and the db layer
    // asserts the open ask — a join with none is refused as an escalation.
    'request:ask_responder': 'request:manage_responders',
    // Tasking an element (a solo or a crew, one write) is crew management, the console's existing string. The
    // isRequestLead bypass below is NOT widened to it. Client-denied by name (CLIENT_DENIED_ACTIONS).
    'request:task_element': 'request:manage_responders',
    'request:join': 'request:accept',
    'request:decline_ask': 'request:accept',

    // Operation Actions
    'operation:create': 'operations:create',
    // v16 Events EA: whoever may create an operation may post an event; change and cancel are the author's or
    // operations:manage's (lib/db/events.ts changeableEvent), an answer any reader's (the read rule).
    'event:post': 'operations:create',
    'event:update': 'operations:view',
    'event:cancel': 'operations:view',
    'event:answer': 'operations:view',
    'operation:get_details': 'operations:view',
    // The board stream's admission: a read of the board, the operation's read permission.
    'operation:board_admit': 'operations:view',
    // The op's Discord channel (its link, the worker's count), under the op's projection like the board's admission.
    'operation:get_discord_channel': 'operations:view',
    'operation:get_alert': 'operations:view',
    'operation:delete': 'operations:manage',
    'operation:update': 'operations:manage',
    'operation:update_status': 'operations:manage',
    'operation:join': 'operations:view',
    'operation:leave': 'operations:view',
    'operation:add_participant': 'operations:manage',
    'operation:add_uec': 'operations:manage',
    'operation:add_cost': 'operations:manage',
    'operation:set_payout_mode': 'operations:manage',
    'operation:set_payout_splits': 'operations:manage',
    // operation:toggle_payout_paid is RETIRED: not mapped. The paid mark by hand is its own act, the host staff's while
    // Finances is off (lib/db/ops.ts setParticipantPayoutPaid).
    'operation:set_payout_paid': 'operations:manage',
    'operation:timeline_add': 'operations:view',
    'operation:toggle_ready': 'operations:view',
    'operation:update_participant_live_status': 'operations:view',
    'operation:reset_readiness': 'operations:manage',
    'operation:update_participant': 'operations:manage',
    // A seat is the RSVP and the check-in: any member who can open operations claims and releases their
    // own; hulls are the owner's (the handler checks fleet:manage_own / who may end it).
    'operation:claim_seat': 'operations:view',
    // The Operations rework: join without a seat (I'm in / Maybe / Can't) and ask for an Ask-first seat are any member's
    // who reads the operation in full (the write guard decides); command answers a request on operations:manage, which a
    // live deputy reaches through the RUN bypass and an accepted ally's officer holds in their own org (the guard's
    // allyOwn then holds them to their own org's members).
    'operation:set_intent': 'operations:view',
    'operation:request_seat': 'operations:view',
    'operation:withdraw_seat_request': 'operations:view',
    'operation:answer_seat_request': 'operations:manage',
    'operation:release_seat': 'operations:view',
    'operation:bring_hull': 'operations:view',
    'operation:withdraw_hull': 'operations:view',
    // RUN (RUN_SCOPE: the owner and a live RUN grant reach these too, through the bypasses below).
    'operation:set_element_status': 'operations:manage',
    'operation:advance_phase': 'operations:manage',
    'operation:nudge': 'operations:manage',
    'operation:issue_order': 'operations:manage',
    // The staff's: deputies and the debrief (the owner bypass reaches them; a deputy does not).
    'operation:grant_run': 'operations:manage',
    'operation:revoke_run': 'operations:manage',
    'operation:save_debrief': 'operations:manage',
    'operation:add_action': 'operations:manage',
    // Its assignee (a member) or the staff: the handler decides.
    'operation:complete_action': 'operations:view',
    // The reads behind the seat and deputy pickers (who could be chosen, ids only). On an operation: its
    // staff, or a live deputy for the seats (the handler decides). On the create page, before there is
    // an operation: who could be named a deputy at all.
    'operation:get_eligible_members': 'operations:view',
    // The fill panel's sortie counts: the operation's staff or a live deputy (the handler decides).
    'operation:get_seat_sorties': 'operations:view',
    'operation:get_seat_holdings': 'operations:view',
    // A nomination needs staff or a deputy (the handler's line); a holder of the award permission issues, staff or not. A catalogue
    // line asks admin:config:commendations too (the handler).
    'operation:nominate_award': 'operations:view',
    'operation:drop_nomination': 'admin:award:commendation',
    'operation:issue_awards': 'admin:award:commendation',
    'operation:get_awards': 'admin:award:commendation',
    // A repeating operation, on an instance. The handler holds all three to the permission itself, past the owner's door.
    'operation:make_series': 'operations:manage',
    'operation:update_series': 'operations:manage',
    'operation:stop_series': 'operations:manage',
    'operation:get_eligible_deputies': 'operations:create',

    'operation:get_participant_ships': 'operations:view',

    // Joint Operations. Both SIDES of the handshake are manage-tier: accepting binds
    // the whole org into a cross-tenant data-sharing relationship (every member with
    // operations:view then reads the host's op), and declining unbinds it. These two
    // sat at operations:view — a default Member permission — while invite/remove
    // already required manage, so any member could commit or eject the org.
    'operation:invite_ally': 'operations:manage',
    'operation:remove_ally': 'operations:manage',
    'operation:update_live_status': 'operations:manage',

    // Operation Sub-resources
    'operation:add_phase': 'operations:manage',
    'operation:update_phase': 'operations:manage',
    'operation:delete_phase': 'operations:manage',
    'operation:add_schedule_entry': 'operations:manage',
    'operation:update_schedule_entry': 'operations:manage',
    'operation:delete_schedule_entry': 'operations:manage',
    'operation:add_task': 'operations:manage',
    'operation:update_task': 'operations:manage',
    'operation:delete_task': 'operations:manage',
    'operation:add_command_node': 'operations:manage',
    'operation:update_command_node': 'operations:manage',
    'operation:delete_command_node': 'operations:manage',
    // Ship slots + seats. Organiser designs/assigns = manage; member self-apply/withdraw = view.
    'operation:add_ship_slot': 'operations:manage',
    'operation:update_ship_slot': 'operations:manage',
    'operation:delete_ship_slot': 'operations:manage',
    // The commander's override: seat or unseat someone, recorded as the actor.
    'operation:assign_slot': 'operations:manage',
    'operation:remove_slot_assignment': 'operations:manage',
    'operation:add_board_element': 'operations:manage',
    'operation:update_board_element': 'operations:manage',
    'operation:delete_board_element': 'operations:manage',
    // operation:save_board is RETIRED (RETIRED_ACTION_WORDS, 400 in words): no map entry, no handler.
    'operation:add_logistics': 'operations:manage',
    'operation:update_logistics': 'operations:manage',
    'operation:delete_logistics': 'operations:manage',
    'operation:fulfill_logistics': 'operations:view',
    'operation:add_aar_entry': 'operations:view',
    // Its author (a member) or the staff: the handler decides.
    'operation:delete_aar_entry': 'operations:view',
    'operation:generate_aar_summary': 'operations:manage',
    // Templates: read for anyone with operations:view, mutate gated to creators.
    // operations:create is the existing perm a user needs to make a new op.
    'operation:template:list': 'operations:view',
    'operation:template:get': 'operations:view',
    'operation:template:create': 'operations:create',
    'operation:template:update': 'operations:create',
    'operation:template:delete': 'operations:create',
    'operation:template:from_operation': 'operations:create',
    'operation:template:import': 'operations:create',
    'operation:broadcast_alert': 'operations:manage',
    'operation:repost_announcement': 'operations:manage',
    // The operation's own Discord voice channel, made (Retry, a repeating op's Make) or removed (the debrief's offer).
    'operation:discord_channel': 'operations:manage',

    // Wiki
    'wiki:create_page': 'wiki:add_page',
    'wiki:update_page': 'wiki:edit_page',
    'wiki:delete_page': 'wiki:delete_page',
    'wiki:reorder_pages': 'wiki:edit_page',
    'wiki:export_pages': 'wiki:edit_page',
    'wiki:import_pages': 'wiki:add_page',
    // A reader's own two taps (the page's read gate in the handler) and Mark as checked.
    'wiki:mark': 'wiki:view',
    'wiki:unmark': 'wiki:view',
    'wiki:mark_checked': 'wiki:edit_page',
    // A member's own path ticks and drafts (the pages' gates, and a draft's wiki:edit_page or wiki:add_page, in the
    // handler), and editor presence.
    'wiki:set_path_step': 'wiki:view',
    'wiki:save_draft': 'wiki:view',
    'wiki:discard_draft': 'wiki:view',
    'wiki:edit_heartbeat': 'wiki:edit_page',
    'wiki:end_edit': 'wiki:edit_page',

    // Fleet Manager. `fleet:add_ships` (the bulk loader) is RETIRED; `fleet:add_ship` registers at Visible.
    'fleet:add_ship': 'fleet:manage_own',
    'fleet:update_ship': 'fleet:manage_own',
    'fleet:remove_ship': 'fleet:manage_own',
    // The v15 bulk delete fleet:remove_ships is RETIRED (RETIRED_ACTION_WORDS, 400 in words): no map entry, no handler.
    'fleet:create_group': 'fleet:manage',
    'fleet:update_group': 'fleet:manage',
    'fleet:delete_group': 'fleet:manage',
    'fleet:assign_ship': 'fleet:manage',
    'fleet:unassign_ship': 'fleet:manage',
    'fleet:reorder_groups': 'fleet:manage',
    'fleet:reorder_group_ships': 'fleet:manage',
    'fleet:reparent_group': 'fleet:manage',
    // Hull bookings (lib/db/fleetBookings.ts). No new permission; the handler narrows — only the
    // hull's owner books it, and the owner, the booking's creator or a fleet:manage holder may
    // cancel or release it.
    'fleet:book': 'fleet:manage_own',
    'fleet:cancel_booking': 'fleet:manage_own',
    'fleet:release_booking': 'fleet:manage_own',
    // The register (lib/db/fleetRegister.ts, fleetRequests.ts, fleetBerths.ts). No new permission. The member's own:
    // register a hull, and on a hull the handler finds is theirs (or, for fleet staff, an org-owned one, or a shared
    // one's condition and berth) the edits. set_claim_level answers the OWNER only — no officer, no Admin.
    // answer_booking is the owner's yes or no to a request.
    'fleet:register_hull': 'fleet:manage_own',
    'fleet:set_claim_level': 'fleet:manage_own',
    'fleet:update_hull': 'fleet:manage_own',
    'fleet:set_condition': 'fleet:manage_own',
    'fleet:move_berth': 'fleet:manage_own',
    'fleet:set_cover': 'fleet:manage_own',
    'fleet:set_markers': 'fleet:manage_own',
    'fleet:retire_hull': 'fleet:manage_own',
    // Retire several, the member's own hulls under retire_hull's rule (lib/db/fleetRegister.ts retireHulls).
    'fleet:retire_hulls': 'fleet:manage_own',
    'fleet:answer_booking': 'fleet:manage_own',
    // Hull loans (lib/db/fleetLoans.ts). On the member's own permission; the handler narrows: lend at Loan out (the
    // owner, or fleet:manage on that standing consent; an org-owned hull fleet:manage), and the owner or fleet:manage to
    // return, extend, nudge or name the borrower of a carried loan.
    'fleet:lend': 'fleet:manage_own',
    'fleet:return_loan': 'fleet:manage_own',
    'fleet:extend_loan': 'fleet:manage_own',
    'fleet:nudge_loan': 'fleet:manage_own',
    'fleet:name_borrower': 'fleet:manage_own',
    // Insurance claims (lib/db/fleetInsurance.ts): settle one early as anyone who may report the hull's condition
    // (the handler narrows); the org's claim timer is fleet staff's.
    'fleet:settle_claim': 'fleet:manage_own',
    'fleet:set_claim_timer': 'fleet:manage',
    // Repairs (lib/db/fleetRepairs.ts). On the member's own permission; the handler narrows: raise as the owner,
    // fleet:manage on a shared hull or the open loan's borrower; take as the owner or fleet:manage; work, parts (also
    // warehouse:request, asserted there, and Warehouse on) and close as the assignee, the owner or fleet:manage;
    // withdraw as the raiser, the owner or fleet:manage. Giving the job to someone is fleet staff's alone.
    'fleet:raise_repair': 'fleet:manage_own',
    'fleet:take_repair': 'fleet:manage_own',
    'fleet:update_repair': 'fleet:manage_own',
    'fleet:ask_repair_parts': 'fleet:manage_own',
    'fleet:close_repair': 'fleet:manage_own',
    'fleet:withdraw_repair': 'fleet:manage_own',
    'fleet:assign_repair': 'fleet:manage',
    // The charge: fleet officers name the account a repair is paid from and send a charge never sent; the writer asserts
    // fleet:manage again. Not finance:*: the desk's approve stays the money.
    'fleet:set_repair_account': 'fleet:manage',
    'fleet:send_repair_charge': 'fleet:manage',
    // Fleet staff: ask an owner to pledge, ask for a member's pledged hull for an operation, and the org's berths.
    'fleet:ask_claim': 'fleet:manage',
    'fleet:request_booking': 'fleet:manage',
    'fleet:create_berth': 'fleet:manage',
    'fleet:update_berth': 'fleet:manage',
    'fleet:delete_berth': 'fleet:manage',
    // Diagrams (lib/db/fleetDiagrams.ts): fleet staff draw and edit them; the writer asks again.
    'fleet:create_diagram': 'fleet:manage',
    'fleet:rename_diagram': 'fleet:manage',
    'fleet:archive_diagram': 'fleet:manage',
    'fleet:save_template': 'fleet:manage',
    'fleet:add_element': 'fleet:manage',
    'fleet:update_element': 'fleet:manage',
    'fleet:remove_element': 'fleet:manage',
    'fleet:place_node': 'fleet:manage',
    'fleet:move_node': 'fleet:manage',
    'fleet:clear_node': 'fleet:manage',
    'fleet:set_node_want': 'fleet:manage',
    // Attach (the writer asks the operation's staff too), Book all (through the booking writers), presence.
    'fleet:attach_diagram': 'fleet:manage',
    'fleet:book_diagram': 'fleet:manage',
    'fleet:diagram_heartbeat': 'fleet:manage',
    'fleet:diagram_end_edit': 'fleet:manage',

    // Partners (lib/link): what opens, changes or ends a line to another server signs for the org.
    'alliance:new_code': 'alliance:sign',
    'alliance:add_partner': 'alliance:sign',
    'alliance:connect_partner': 'alliance:sign',
    'alliance:change_partner': 'alliance:sign',
    'alliance:end_partner': 'alliance:sign',
    'alliance:forget_partner': 'alliance:sign',
    'alliance:save_card': 'alliance:manage',
    'alliance:sync_partner': 'alliance:manage',
    // Orgs on myrsi.org (lib/myrsiAlly)
    'alliance:find_orgs': 'alliance:sign',
    'alliance:ask_org': 'alliance:sign',
    'alliance:answer_org': 'alliance:sign',
    'alliance:resume_org': 'alliance:sign',
    'alliance:resume_orgs': 'alliance:sign',
    'alliance:say_to_org': 'alliance:manage',
    'alliance:read_messages': 'alliance:manage',
    'alliance:add_ally_note': 'alliance:manage',
    'alliance:drop_ally_note': 'alliance:manage',
    // A partner's operation: one's own answer is any member's who may see it. Yes or no for the org takes operations:manage
    // or alliance:manage besides, which lib/link/guest.ts asks for.
    'alliance:accept_operation': 'operations:view',
    'alliance:decline_operation': 'operations:view',
    'alliance:answer_operation': 'operations:view',
    'alliance:withdraw_answer': 'operations:view',

    // Government
    'gov:update_feature_config': 'gov:admin',
    'gov:upsert_config': 'gov:admin',
    // A restructure runs from a template id and the preview's base (gov_restructure); the preview reads the same, by
    // name, and is gov:admin's too.
    'gov:apply_template': 'gov:admin',
    'gov:update_constitution': 'gov:admin',
    'gov:create_branch': 'gov:admin',
    'gov:update_branch': 'gov:admin',
    'gov:delete_branch': 'gov:admin',
    'gov:reorder_branches': 'gov:admin',
    'gov:create_position': 'gov:admin',
    'gov:update_position': 'gov:admin',
    'gov:delete_position': 'gov:admin',
    'gov:reorder_positions': 'gov:admin',
    // Hand-seating and unseating: gov:manage, and gov:admin for a seat that carries a power (the apex ceiling,
    // lib/db/government/internal.ts isApexPosition).
    'gov:appoint_holder': 'gov:manage',
    'gov:remove_holder': 'gov:manage',
    // A member ends their OWN live seat (the caller's forced id); no other permission is needed.
    'gov:resign_office': 'gov:view',
    // Calling an election is the electoral officer's OR a live calling seat's (the handler decides,
    // lib/db/government/seatAuthority.ts). Scheduling, advancing, cancelling, voiding and certifying stay the
    // officer's alone.
    'gov:create_election': 'gov:view',
    'gov:update_election': 'gov:electoral_officer',
    'gov:advance_election': 'gov:electoral_officer',
    'gov:cancel_election': 'gov:electoral_officer',
    'gov:certify_results': 'gov:electoral_officer',
    'gov:void_election': 'gov:electoral_officer',
    'gov:call_by_election': 'gov:view',
    'gov:declare_candidacy': 'gov:participate',
    'gov:withdraw_candidacy': 'gov:participate',
    'gov:cast_election_vote': 'gov:participate',
    // Seats carry their powers. gov:elected_official is retired (lib/retiredPermissions.ts); the database layer
    // requires the live seat: create and propose a seat that can propose, update the author's own Draft, vote a
    // seat that can vote, veto a seat that can veto.
    'gov:create_legislation': 'gov:view',
    'gov:update_legislation': 'gov:view',
    // The author's own Draft only, as gov:delete_order (the db layer decides).
    'gov:discard_legislation': 'gov:view',
    'gov:withdraw_legislation': 'gov:view',
    'gov:propose_legislation': 'gov:view',
    'gov:start_legislation_debate': 'gov:manage',
    'gov:start_legislation_vote': 'gov:manage',
    'gov:cast_legislation_vote': 'gov:view',
    'gov:conclude_legislation_vote': 'gov:manage',
    'gov:veto_legislation': 'gov:view',
    'gov:repeal_legislation': 'gov:manage',
    'gov:add_legislation_comment': 'gov:view',
    'gov:delete_legislation_comment': 'gov:manage',
    // A motion is raised by gov:manage or a live seat that can propose (the handler decides).
    'gov:create_motion': 'gov:view',
    'gov:start_motion_vote': 'gov:manage',
    'gov:cast_motion_vote': 'gov:participate',
    'gov:conclude_motion': 'gov:manage',
    'gov:cancel_motion': 'gov:manage',
    // The mover's own Open motion only, as gov:withdraw_legislation (the db layer decides).
    'gov:withdraw_motion': 'gov:view',

    // gov:issue_orders is retired; the database layer requires a live seat that can issue orders (create, edit, publish), the author for a draft, and for a revoke the
    // author while holding the office, its current holder with the power to issue, or gov:admin.
    'gov:create_order': 'gov:view',
    'gov:update_order': 'gov:view',
    'gov:revoke_order': 'gov:view',
    'gov:delete_order': 'gov:view',
    // The mode on gov:admin; referral on user:manage:self, because who may refer (a People Ops officer, the subject of
    // a finding, a party, a live seat with a power) is decided in the db layer.
    'gov:set_justice_mode': 'gov:admin',
    'gov:preview_case': 'user:manage:self',
    'gov:refer_case': 'user:manage:self',
    // The hearing's party and bench writers; the case decides.
    'gov:add_statement': 'user:manage:self',
    'gov:edit_statement': 'user:manage:self',
    'gov:proceed_past_turn': 'user:manage:self',
    'gov:call_member': 'user:manage:self',
    'gov:name_advocate': 'user:manage:self',
    'gov:answer_advocacy': 'user:manage:self',
    'gov:set_hearing_closed': 'user:manage:self',
    'gov:withdraw_case': 'user:manage:self',
    // The judgment's writers; only the case's live, unconflicted bench, decided in the db layer.
    'gov:preview_judgment': 'user:manage:self',
    'gov:enter_judgment': 'user:manage:self',
    'gov:sign_judgment': 'user:manage:self',
    'gov:dissent_judgment': 'user:manage:self',
    // The accused or respondent, or whoever brought it, decided in the db layer.
    'gov:appeal_judgment': 'user:manage:self',

    // The admin console (api/actions/console.ts). Client-denied (CLIENT_DENIED_ACTIONS) and under no
    // module switch. Positions sit on the permission Positions always had, now off the HR switch; the
    // reorders on the permission of the ladder or tree they rewrite; deleting old records on its own
    // permission; keeping a set-up answer on the list's (Modules), the row's own permission checked
    // in the handler (lib/db/console.ts answerSetupDecision).
    'admin:create_position': 'hr:manage:positions',
    'admin:update_position': 'hr:manage:positions',
    'admin:delete_position': 'hr:manage:positions',
    'admin:preview_position_requirements': 'hr:manage:positions',
    'admin:reorder_ranks': 'admin:config:ranks',
    'admin:reorder_units': 'admin:config:units',
    'admin:data_purge_preview': 'admin:data:purge',
    'admin:data_purge': 'admin:data:purge',
    'admin:answer_setup': 'admin:config:features',
    // The Admin role is asked for again in lib/upkeep.ts and lib/serverHealth.ts.
    'admin:server_health': 'admin:config:roles',
    'admin:site_state': 'admin:config:roles',
    'admin:close_site': 'admin:config:roles',
    'admin:open_site': 'admin:config:roles',
    'admin:sign_everyone_out': 'admin:config:roles',
    'admin:drifted_accounts': 'admin:config:roles',
    'admin:repair_balance': 'admin:config:roles',
    // The Admin role is asked for again in lib/orgImport/run.ts.
    'admin:import_state': 'admin:config:roles',
    'admin:import_part': 'admin:config:roles',
    'admin:import_check': 'admin:config:roles',
    'admin:import_run': 'admin:config:roles',
    'admin:import_start_over': 'admin:config:roles',
    'admin:import_close': 'admin:config:roles',
    // The Admin role is asked for again in lib/myrsiLink/index.ts.
    'admin:myrsi_link': 'admin:config:roles',
    'admin:connect_myrsi': 'admin:config:roles',
    'admin:switch_myrsi': 'admin:config:roles',
    'admin:send_myrsi': 'admin:config:roles',
    'admin:disconnect_myrsi': 'admin:config:roles',
    // The Admin role is asked for again in lib/connectionKeys.ts.
    'admin:connection_keys': 'admin:config:roles',
    'admin:save_connection_keys': 'admin:config:roles',
    'admin:clear_connection_keys': 'admin:config:roles',
    'admin:test_connection_keys': 'admin:config:roles',
    // The Admin role is asked for again in lib/savedKeys.ts.
    'admin:saved_keys': 'admin:config:roles',
    'admin:rewrite_saved_keys': 'admin:config:roles',
    // 15.x had a permission of its own for the lists; v16 has none, so whoever turns modules on and off fetches what they pick from.
    'admin:catalogue_lists': 'admin:config:features',
    'admin:fetch_catalogue_lists': 'admin:config:features',
    'admin:list_entries': 'admin:config:features',
    'admin:save_list_entry': 'admin:config:features',
    'admin:delete_list_entry': 'admin:config:features',
    'admin:merge_list_entries': 'admin:config:features',
    'admin:repair_ships': 'admin:config:features',
    'admin:restore_market_categories': 'admin:config:features',
    'admin:upgrade_notes': 'admin:config:features',
    'admin:put_upgrade_notes_away': 'admin:config:features',
    'admin:keep_advertising': 'hr:manage:positions',
    // Filing a bug or an ask (api/actions/support.ts). Any session, a Client included; the five an hour, the screen rule and
    // the envelope are the writer's (lib/db/support/file.ts).
    'support:file_report': 'user:manage:self',
    'support:file_ask': 'user:manage:self',
    // The org's answer (lib/db/support/triage.ts), on support:triage and Client-denied by the role id
    // (CLIENT_DENIED_ACTIONS); going direct after the seven-day valve is the reporter's own.
    'support:triage_move': 'support:triage',
    'support:triage_answer': 'support:triage',
    'support:triage_merge': 'support:triage',
    'support:triage_decline': 'support:triage',

    // Search has no permission of its own: each kind is gated as the read it mirrors (lib/db/search/gates.ts).
    // Client-denied (CLIENT_DENIED_NAMESPACES), lock-exempt (a read), under no module switch.
    'search:global': 'user:manage:self',

    // The week: no permission of its own; each kind is gated as the read it mirrors (lib/db/week/run.ts). Client-denied
    // (CLIENT_DENIED_NAMESPACES), lock-exempt (a read), under no module switch, not a BOT_ACTIONS entry.
    'week:read': 'user:manage:self',
};

export const actions: Record<string, ActionHandler> = {
    ...authActions,
    ...adminActions,
    ...hrActions,
    ...operationActions,
    ...requestActions,
    ...intelActions,
    ...systemActions,
    ...userActions,
    ...wikiActions,
    ...fleetActions,
    ...allianceActions,
    ...governmentActions,
    ...marketplaceActions,
    ...financesActions,
    ...quartermasterActions,
    ...logisticsActions,
    ...warehouseActions,
    ...placesActions,
    ...academyActions,
    ...blueprintActions,
    ...banActions,
    ...starCommsActions,
    ...notificationActions,
    ...dutyActions,
    ...commsActions,
    ...voiceActions,
    ...personnelActions,
    ...eamActions,
    ...consoleActions,
    ...upkeepActions,
    ...connectionKeyActions,
    ...myrsiLinkActions,
    ...orgImportActions,
    ...savedKeyActions,
    ...openActions,
    ...officeGrantActions,
    ...supportActions,
    ...searchActions,
    ...eventActions,
    ...weekActions,
};

// Validate permission-map coverage against the actions registry.
// - `missing`: protected, non-public actions with no entry in fullPermissionMap.
//   These silently 403 in prod (the dispatcher denies any protected action it can't map).
// - `stale`: map entries that don't correspond to a registered action — dead config
//   from a rename/delete; harmless but indicates drift.
// Called once at server boot; results are logged so drift is visible in deploy logs
// without waiting for a real user to hit the 403.
// Actor-identity fields the dispatcher overrides with the authenticated user's
// id (see "IDENTITY SPOOFING MITIGATION" in the handler below). Hoisted to
// module scope so the same list drives both the dispatcher mutation and the
// stripActorFields helper used by handlers that need a clean payload blob.
// Target-identity fields (targetUserId, assignedUserId, memberId, recruiterId,
// leadResponderId, newInterviewerId, allyOrgId, etc.) are intentionally NOT
// in this list — admin actions legitimately act on other users.
export const ACTOR_ID_FIELDS: readonly string[] = [
    'userId',
    'adminId',
    'creatorId',
    'createdById',
    'authorId',
    'issuedById',
    'issuerId',
    'reporterId',
    'senderId',
    'requesterId',
    'actorId',
    'performedById',
    'appointedById',
];

// Plumbing fields the dispatcher injects on every authenticated request:
// the populated user object (+ `interviewerId`, which the retired hr:save_interview had forced). Combined
// with ACTOR_ID_FIELDS, this is the set stripActorFields() removes when a
// handler wants only the user-supplied data from a payload (e.g. a config
// blob it's about to write to the DB verbatim).
//
// `interviewerId` stays in this list because admin/config handlers never want it.
// organizationId is NOT in this list:
// handlers typically need it as an explicit argument, not embedded in the data
// blob, and pull it from the original payload before calling the helper.
const PLUMBING_FIELDS: readonly string[] = ['user', 'interviewerId'];
const STRIPPABLE_FIELDS = new Set<string>([...ACTOR_ID_FIELDS, ...PLUMBING_FIELDS]);
const PROTOTYPE_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

/**
 * Return a shallow copy of `payload` with all actor-identity + dispatcher
 * plumbing fields removed. Used by handlers (notably api/actions/admin.ts
 * config-update endpoints) to derive a clean data blob from the payload
 * before passing it to the DB layer. Does not mutate the input.
 *
 * Does NOT strip `organizationId` — handlers usually pass that as a separate
 * argument to the DB function. Callers needing both should destructure
 * organizationId off the original payload before invoking this helper.
 */
export function stripActorFields<T extends Record<string, any>>(payload: T): Partial<T> {
    const out: Record<string, any> = {};
    for (const key of Object.keys(payload)) {
        // JSON.parse makes `__proto__` an OWN key; assigning it would set the copy's prototype, and a stripped actor
        // field would be read back through it. Never a config key.
        if (STRIPPABLE_FIELDS.has(key) || PROTOTYPE_KEYS.has(key)) continue;
        out[key] = payload[key];
    }
    return out as Partial<T>;
}

/** What an action asks of its caller: the map's permission. */
export function requiredPermissionOf(action: string, _payload?: { agree?: unknown }): string | undefined {
    return fullPermissionMap[action];
}

export function validatePermissionMap(): { missing: string[]; stale: string[] } {
    const publicSet = new Set(PUBLIC_ACTIONS);
    const missing = Object.keys(actions).filter(a =>
        !publicSet.has(a) &&
        PROTECTED_PREFIXES.some(p => a.startsWith(p)) &&
        !(a in fullPermissionMap)
    );
    const stale = Object.keys(fullPermissionMap).filter(k => !(k in actions));
    return { missing, stale };
}

/** What a POST that names no action is told (no body, a body that is no object, or no action string in it). */
export const NO_ACTION_WORDS = 'The request names no action.';

/** What a request whose payload is no object (null, a list, a string, a number, true or false) is told. */
export const PAYLOAD_NOT_OBJECT_WORDS = 'The request could not be read.';

/**
 * The payload every gate and handler reads: an object, or absent (read as an empty one). Anything else is refused with 400
 * before a gate or a door's lookup reads a field of it. Null when it must be refused.
 */
export function payloadObjectOf(raw: unknown): Record<string, any> | null {
    if (raw === undefined) return {};
    if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, any>;
    return null;
}

/** What an action name may put in a log line: its first 64 characters and its length. */
export function boundedActionName(action: string): { action: string; actionLength: number } {
    return { action: action.slice(0, 64), actionLength: action.length };
}

let longestActionName = 0;
/**
 * Whether a name is longer than every action the dispatcher answers, live or retired: it is no action of ours, refused in the 'Invalid action' words
 * before anything logs or audits it. Measured again only for a name past the last measure, so an action registered after boot is still counted.
 */
export function longerThanAnyAction(action: string): boolean {
    if (action.length <= longestActionName) return false;
    // The permission map names every protected action (permissionMapCoverage) and PUBLIC_ACTIONS the open ones, so a name the
    // dispatcher answers is never measured as too long even where a handler map is partial.
    for (const name of [...Object.keys(actions), ...Object.keys(fullPermissionMap), ...PUBLIC_ACTIONS, ...Object.keys(RETIRED_ACTION_WORDS)]) {
        if (name.length > longestActionName) longestActionName = name.length;
    }
    return action.length > longestActionName;
}

export default async function handler(req: Request, res: Response) {
    if (req.method !== 'POST') {
        return res.status(405).json({ message: 'Method not allowed' });
    }

    // A JSON POST with no body, or a body that is no object, names nothing: 400 in words before anything else runs.
    const body: unknown = req.body;
    const { action, payload: rawPayload } = (body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {}) as { action?: unknown; payload?: unknown };
    if (typeof action !== 'string' || action === '') {
        return res.status(400).json({ success: false, message: NO_ACTION_WORDS });
    }
    if (longerThanAnyAction(action)) return res.status(400).json({ message: 'Invalid action' });
    // A payload that is no object is refused here, before any gate, door or handler reads it (payloadObjectOf).
    const payload = payloadObjectOf(rawPayload);
    if (payload === null) {
        return res.status(400).json({ success: false, message: PAYLOAD_NOT_OBJECT_WORDS });
    }

    // Resolved once and reused for every security-audit record below so the
    // store can group "naughty actions" by source IP (brute-force, stuffing).
    const actorIp = getClientIp(req);

    // --- AUTH RATE LIMITING ---
    // Per-IP cap on `auth:*` actions (10/min/IP across all auth callbacks)
    // applied before context resolution so rejected requests short-circuit
    // the DB lookups in resolveContext + maintenance check. Riding the global
    // 100 req/min/IP limit alone left ~100 OAuth attempts/min/IP, enough room
    // for credential-stuffing-style probing across many accounts.
    // auth:begin_oauth only mints a nonce cookie (no DB, no Discord call), so it
    // rides the global per-IP limit; the strict auth cap is reserved for the
    // expensive, attackable token-exchange/callback paths. Counting the new
    // pre-redirect call here too would otherwise halve the effective logins/min/IP.
    // auth:check_rsi is exempt for the reason on AUTH_RATE_LIMIT_EXEMPT: it has its
    // own per-identity gate, and an 8 s poll would otherwise spend the login budget.
    if (typeof action === 'string' && action.startsWith('auth:') && !AUTH_RATE_LIMIT_EXEMPT.includes(action)) {
        const check = checkAuthRateLimit(actorIp);
        if (!check.ok) {
            securityAudit({ event: 'auth.rate_limited', outcome: 'rate_limited', actorIp, action, retryAfter: check.retryAfter });
            res.setHeader('Retry-After', String(check.retryAfter));
            return res.status(429).json({
                success: false,
                message: 'Too many authentication attempts. Please try again shortly.',
                code: 'AUTH_RATE_LIMITED',
                retryAfter: check.retryAfter,
            });
        }
    }

    // The session is the HttpOnly session cookie and nothing else: an Authorization header is never read as one, so a
    // token lifted from a tab cannot be replayed from another machine (lib/sessionCookie.ts sessionTokenOf).
    const token = sessionTokenOf(req.headers);
    const publicActions = PUBLIC_ACTIONS;

    // --- FORCE LOGOUT + THE MAINTENANCE CLOSE ---
    // Both from the cached settings read alone (it never throws, and on a failed read it serves the last known watermark
    // and window), BEFORE the context is resolved: while the database moves, an org lookup that fails must not answer a
    // held caller "Site not found".
    //
    // Force-logout is a SECURITY control with its own rule: every request carrying a session token, exempting only the
    // pre-login auth:* actions (which never carry a post-login session). Tokens issued before the watermark 401.
    const forceLogoutExempt = ['auth:begin_oauth', 'auth:discord_callback', 'auth:finalize_setup', 'auth:check_rsi', 'auth:claim_org'];
    const platformSettings = await db.getPlatformSettings();
    const maintenanceNowMs = Date.now();
    const platformPhase = maintenancePhase(platformSettings, maintenanceNowMs);
    if (!forceLogoutExempt.includes(action) && platformSettings?.force_logout_timestamp && token) {
        const decoded = verifyToken(token);
        if (decoded && evaluateSessionRevocation(tokenIssuedAt(decoded), { forceLogoutTimestamp: platformSettings.force_logout_timestamp }).revoked) {
            securityAudit({ event: 'session.force_logout', outcome: 'denied', actorIp, actorUserId: decoded.userId, action });
            return res.status(401).json({ message: 'Session expired. Please log in again.', force_logout: true });
        }
    }
    // The close: nothing is saved while the database moves, so a held caller is refused EVERYTHING, sign-in and the heartbeat included
    // (both write). Who passes is one answer (passesMaintenance, the same the read path asks), and an answer that cannot be read holds.
    // Whatever the host and the scope: this dispatcher is tenant surface, and a tenants_only close that a Host header could step round is
    // no close. Signing in stays open, or an Admin whose session ran out could never open the site again: whoever else signs in is held
    // right after. Signing out does too: on a shared machine it cannot wait until the site is open.
    const signingInOrOut = action === 'auth:begin_oauth' || action === 'auth:discord_callback' || action === SIGN_OUT_ACTION;
    if (platformPhase === 'closed' && !signingInOrOut && !(await passesMaintenance(token)) && !(await claimsWithNoAdmin(action))) {
        return res.status(503).json(closedRefusal(platformSettings, maintenanceNowMs));
    }

    // --- SAAS CONTEXT RESOLUTION (Run for ALL requests) ---
    const ctx = await resolveContext(req);

    // The org lookup failed: could not tell, never "Site not found".
    if (ctx.type === 'UNKNOWN' && ctx.unreadable) {
        res.setHeader('Retry-After', '5');
        return res.status(503).json({ message: ORG_UNREADABLE_WORDS, code: 'ORG_UNREADABLE' });
    }
    if (ctx.type === 'UNKNOWN') {
        return res.status(404).json({ message: `Site not found: ${ctx.slug || 'Unknown'}. Did you mean to claim this domain?` });
    }

    // Inject Context into Payload (if payload exists)
    if (payload && typeof payload === 'object') {
        payload.organizationId = ctx.organizationId;
    }

    // --- OAUTH STATE-BINDING (server-side CSRF nonce) --- Defence-in-depth beyond the client sessionStorage check: bind the Discord
    // login round-trip to an HttpOnly cookie the attacker's page can neither read nor set. begin_oauth mints the nonce + cookie; the
    // callback must echo a matching nonce or we refuse to exchange the code (fail-closed). Here APP_URL (or SESSION_COOKIE_SECURE)
    // decides, never a request's own claim: a Secure cookie over http is dropped in silence.
    const reqSecure = cookiesAreSecure();
    if (action === 'auth:begin_oauth') {
        const nonce = randomUUID();
        res.setHeader('Set-Cookie', buildOAuthStateCookie(nonce, reqSecure));
        return res.status(200).json({ success: true, data: { nonce } });
    }
    if (action === 'auth:discord_callback') {
        const cookieNonce = readOAuthStateCookie(req.headers.cookie, reqSecure);
        // One-time cookie: clear it on every callback, pass or fail, so a captured
        // nonce can't be replayed on a second exchange. Both names on https — a
        // login begun before the __Host- rollout left the unprefixed one behind.
        res.setHeader('Set-Cookie', clearOAuthStateCookie(reqSecure));
        const presented = payload && typeof payload === 'object' ? payload.oauthNonce : undefined;
        if (!nonceMatches(presented, cookieNonce)) {
            securityAudit({ event: 'auth.oauth_state.denied', outcome: 'denied', actorIp, action });
            return res.status(403).json({
                success: false,
                message: 'Your login session could not be verified. Please try logging in again.',
                code: 'OAUTH_STATE_INVALID',
            });
        }
    }

    // --- PUBLIC ACTION HANDLER ---
    if (publicActions.includes(action)) {
        if (typeof action !== 'string' || !Object.hasOwn(actions, action)) {
            log.error('invalid action', boundedActionName(String(action)));
            return res.status(400).json({ message: 'Invalid action' });
        }
        try {
            if ((ctx.type !== 'TENANT' || !ctx.organizationId) && !PUBLIC_ANY_HOST_ACTIONS.includes(action)) throw noOrgSignInDenial();
            const result = await runWithCallerAddress(actorIp, () => actions[action](payload, token));
            // Login/setup are PUBLIC actions, so THIS is the call site that actually issues the HttpOnly
            // session cookie. Which actions may do so is allowlisted in SESSION_COOKIE_ACTIONS, not sniffed
            // from the result. The answer never carries the session itself: the cookie is the only place it
            // lives.
            const issued = applySessionCookie(res, action, result, reqSecure);
            return res.status(200).json({ success: true, data: withoutSessionToken(result, SESSION_TOKEN_WALK_DEPTH, issued) });
        } catch (error: any) {
            const requestId = randomUUID();
            // That catch is the AUTHENTICATED one below, which a public action
            // short-circuits past, so the login-denial side of the trail was
            // simply missing. Same branch, same shape, now on both paths.
            if (error instanceof SecurityDenial) {
                securityAudit({
                    event: error.auditEvent,
                    outcome: error.outcome,
                    requestId,
                    action,
                    actorIp,
                    ...error.auditFields,
                });
                if (error instanceof RenderableDenial) return respondDenial(res, error, requestId);
                // A pre-auth authz refusal is a 403, not a server fault.
                return res.status(403).json({ success: false, message: error.message, requestId });
            }
            log.error('error executing public action', { requestId, action, err: error });
            const message = isOpaqueServerError(error)
                ? 'An internal server error occurred.'
                : (error?.message || 'An internal server error occurred.');
            return res.status(500).json({ success: false, message, requestId });
        }
    }

    // --- AUTHENTICATED ACTION HANDLER ---
    // Who the session is (lib/live/admit.ts identifySession, the one implementation the org upload and the live door share):
    // our token verified (a foreign bearer is refused and nobody is asked about it), the member read, then the per-member
    // watermark judged by the session's issue time. The force-logout watermark was met in the pre-context block above.
    const identity = await identifySession({ token, ctx, actorIp, action, watermark: 'met' });
    if (!identity.ok) return res.status(identity.status).json(identity.body);
    const user = identity.user;

    // The authenticated half (the throttle to the end) is one function, so the bot's front door (dispatchBotAction, below) runs
    // the same gates in the same order and can never grow its own. Nothing past this line reads req.
    return dispatchAsMember({ ctx, user, action, payload, actorIp, reqSecure, token, platformSettings, platformPhase, maintenanceNowMs, res });
}

/** What dispatchAsMember is handed: everything the handler resolved before its authenticated half, never req. */
export interface MemberDispatch {
    ctx: RequestContext;
    /** The member row as the request's lookup answered it: resolved for office grants once, inside, after the throttle and the tenant check. */
    user: any;
    action: any;
    payload: any;
    actorIp: string | undefined;
    reqSecure: boolean;
    /** The session, for the pause's pass and the handler's second argument. The bot has none, so nobody passes and no handler sees one. */
    token: string | undefined;
    platformSettings: Awaited<ReturnType<typeof db.getPlatformSettings>>;
    platformPhase: ReturnType<typeof maintenancePhase>;
    maintenanceNowMs: number;
    res: CookieRes & JsonRes;
}

/**
 * The dispatcher's authenticated half: per-user throttle, tenant check, resolveActingUser, actor forcing, ban, enforcement and plan
 * lock, the pause, retired names, the feature gate, Client denial, fullPermissionMap with its doors, the handler, its errors. The
 * browser reaches it from the handler above with a real response; the bot from dispatchBotAction with a recorder.
 */
export async function dispatchAsMember(input: MemberDispatch) {
    const { action, actorIp, user, res } = input;

    // Per-user action throttle — applied once identity is established, before any handler
    // work. Self-revocation (user:logout) and heartbeat are well under the cap; a spammer is
    // capped per-identity even across rotating IPs. It keys on the id alone, so it runs BEFORE
    // the office grants are resolved: a refused request reads nothing more. Sign-out alone is
    // never held by it, so a member whose bucket a stolen session spent can still end every
    // session.
    const userActionLimit = action === SIGN_OUT_ACTION ? { ok: true as const, retryAfter: 0 } : perUserActionLimiter.check(`u:${user.id}`);
    if (!userActionLimit.ok) {
        securityAudit({ event: 'ratelimit.user.exceeded', outcome: 'rate_limited', actorUserId: user.id, actorIp, action, retryAfter: userActionLimit.retryAfter });
        res.setHeader('Retry-After', String(userActionLimit.retryAfter));
        return res.status(429).json({ message: 'Too many requests. Please slow down and try again shortly.' });
    }
    return dispatchPastThrottle(input);
}

/**
 * The server's own re-judging of an open live board stream (lib/live/recheck.ts, through api/liveBoard.ts): every gate
 * dispatchAsMember runs, less the member's action throttle. No member asked for it, so it neither spends the member's
 * bucket nor waits on it: a viewer who keeps their own bucket spent cannot hold a board stream they have lost. Never a
 * door: every request a member or the bot makes runs dispatchAsMember.
 */
export async function rejudgeAsMember(input: MemberDispatch) {
    return dispatchPastThrottle(input);
}

/** dispatchAsMember below its throttle: the one run of every gate. */
async function dispatchPastThrottle(input: MemberDispatch) {
    const { ctx, action, actorIp, reqSecure, token, platformSettings, platformPhase, maintenanceNowMs, res } = input;
    let { user } = input;
    // Whatever the door (the browser's handler refused it already; the bot and the board's re-judging build their own), a
    // payload that is no object never reaches a gate (payloadObjectOf).
    const payload = payloadObjectOf(input.payload);
    if (payload === null) return res.status(400).json({ success: false, message: PAYLOAD_NOT_OBJECT_WORDS });

    // --- TENANT ISOLATION, OFFICE GRANTS, THE ORG BAN, SUSPENSION AND THE PLAN LOCK --- One implementation for every door
    // (lib/live/admit.ts admitResolvedMember; the live door and the org upload run it too). In order: the member MUST belong
    // to the org they are reaching; their live office grants on top of their role's (resolved ONCE here, after the throttle
    // and the tenant check, and read by every gate below and every handler through payload.user); the org ban gate, placed
    // before the feature gates and the permission block because `user:` is not a protected prefix (a lower gate would leave
    // heartbeat, delete_self and org:claim reachable to a banned member), with the ban-notice actions exempt; then the
    // suspension and the plan lock, each with its exempt actions. The org is the one this request acts on
    // (`ctx.organizationId ?? user.organizationId`), so changing host cannot change the answer. A read that fails refuses as
    // a retryable fault, never as a ban or a suspension.
    const admitted = await admitResolvedMember({
        ctx,
        user,
        actorIp,
        action,
        banExempt: BAN_EXEMPT_ACTIONS.includes(action),
        enforcement: { suspendExempt: isSuspendExemptAction(action), lockExempt: isLockExemptAction(action, payload) },
    });
    if (!admitted.ok) return res.status(admitted.status).json(admitted.body);
    user = admitted.user;
    const fullUser = user;

    // --- PAYLOAD INJECTION ---
    if (payload && typeof payload === 'object') {
        payload.userId = fullUser.id;
        payload.user = fullUser;
        // FORCE the org to a SERVER-derived value; it is never client-controlled for
        // an authed request. TENANT uses the resolved tenant (isolation-checked
        // above); a non-TENANT context (portal/landing) uses the authed user's OWN
        // home org, so a crafted payload.organizationId cannot drive another org. A
        // user with no org falls through and org-scoped handlers fail closed in the db
        // layer.
        payload.organizationId = ctx.organizationId ?? fullUser.organizationId;
    }

    // --- THE MAINTENANCE PAUSE --- Saving stops everywhere ahead of the close: the plan lock's own rule, reused and never
    // copied, so an EAM, a member's own duty, sign-in and `user:*` go on exactly as they do under the lock. GET reads
    // never reach this. Not a security denial: the member did nothing wrong, so a log line and no audit record.
    if (platformPhase === 'paused' && !isLockExemptAction(action, payload) && !(await passesMaintenance(token))) {
        log.info('the maintenance pause refused a save', { action, userId: user.id });
        return res.status(403).json(pausedRefusal(platformSettings, maintenanceNowMs));
    }

    // --- IDENTITY SPOOFING MITIGATION ---
    // Force every "actor identity" field in the payload to the authenticated
    // user's id, so handlers that destructure a field like creatorId/authorId
    // can't be tricked by a crafted request. The ACTOR_ID_FIELDS list is at
    // module scope (above) so stripActorFields() can share it.
    if (payload && user) {
        for (const field of ACTOR_ID_FIELDS) {
            if (field in payload) payload[field] = user.id;
        }
        // Always inject userId even if caller omitted it — many handlers rely on its presence.
        payload.userId = user.id;
    }

    // RETIRED NAMES: a v15 action that no longer means anything answers its family's words (400), after auth and before
    // any gate or handler. It has no map entry and no handler (tests/retiredClientActions.test.ts).
    if (typeof action === 'string' && Object.hasOwn(RETIRED_ACTION_WORDS, action)) {
        return res.status(400).json({ success: false, code: 'RETIRED_ACTION', message: RETIRED_ACTION_WORDS[action] });
    }

    // Object.hasOwn (not truthy index) so inherited prototype members
    // (constructor/toString/...) are NOT dispatchable — they'd skip the permission
    // gate (no PROTECTED_PREFIX match) and get invoked with (payload, token). Mirrors
    // the public dispatcher's guard above.
    if (typeof action !== 'string' || !Object.hasOwn(actions, action)) {
        log.error('invalid action', boundedActionName(String(action)));
        return res.status(400).json({ message: 'Invalid action' });
    }

    // Star Comms is a TENANT-only namespace. On a non-TENANT context (portal /
    // landing) there is no resolved tenant org, so the PAYLOAD INJECTION block above
    // falls back to the caller's OWN home org (or undefined for an org-less caller)
    // and the tenant-isolation check never runs — the action would touch that org's
    // Star Comms state from a host that is not its dashboard.
    // Require a resolved tenant org BEFORE the feature gate so that gate's
    // ctx.type==='TENANT' precondition is then always satisfied, and so the contract
    // documented in api/actions/starcomms.ts holds: organizationId is ctx-derived,
    // never the `??` fallback. (The generic PROTECTED_PREFIXES guard below covers this
    // for every namespace, but starcomms keeps its own audited denial for continuity.)
    if (action.startsWith('starcomms:') && (ctx.type !== 'TENANT' || !ctx.organizationId)) {
        securityAudit({ event: 'authz.starcomms.cross_context.denied', outcome: 'denied', actorUserId: user?.id, actorIp, action, ctxType: ctx.type });
        return res.status(403).json({ message: 'Star Comms is only available within an organization.' });
    }

    // FEATURE FLAG GATE (single source of truth: OPTIONAL_FEATURE_NAMESPACES).
    // An optional module that is toggled OFF rejects its ENTIRE action namespace —
    // the org toggle is a real server boundary, not merely a UI hide. Runs only once
    // a tenant org is resolved; the generic PROTECTED_PREFIXES guard below fail-closes
    // the portal/landing (non-TENANT) case. The read path enforces the same in
    // api/query.ts (SUBSET_REQUIRED_FEATURE).
    if (ctx.type === 'TENANT' && ctx.organizationId) {
        for (const [prefix, gate] of Object.entries(OPTIONAL_FEATURE_NAMESPACES)) {
            if (!action.startsWith(prefix) || gate.exempt?.includes(action)) continue;
            // isModuleOn, not hasFeature: the registry's default decides what an absent key
            // means (lib/modules.ts) — hasFeature reads absent as OFF, which would 403 the
            // six default-ON modules for every org whose `features` is still `{}`.
            const enabled = gate.source === 'government'
                ? await db.isGovernmentEnabled(ctx.organizationId)
                : await db.isModuleOn(ctx.organizationId, gate.feature);
            if (!enabled) {
                return res.status(403).json({ message: `${gate.label} is not enabled for this organization.` });
            }
            // Client-tier visibility sub-toggle (marketplace, blueprints) — see
            // CLIENT_VISIBILITY_SUBTOGGLE above.
            // Same discriminator as the namespace denial below — the system Client
            // role, never a role NAME.
            const clientToggleKey = CLIENT_VISIBILITY_SUBTOGGLE[prefix];
            if (clientToggleKey && await db.isClientCaller(ctx.organizationId, user)) {
                const features = await db.getOrgFeatures(ctx.organizationId);
                const sub = features?.[clientToggleKey] as { client_visible?: boolean } | undefined;
                if (sub?.client_visible === false) {
                    return res.status(403).json({ message: `${gate.label} is not available to clients in this organization.` });
                }
            }
            break; // namespace prefixes are mutually exclusive — at most one matches
        }
    }

    // CLIENT-TIER NAMESPACE DENIAL (see CLIENT_DENIED_NAMESPACES above).
    //
    // Its own block rather than a branch inside the feature loop: this must hold
    // whether or not the namespace is an optional module, whether or not a tenant
    // org resolved, and it must NOT depend on the permission gate below. That was
    // originally because half the academy namespace mapped to `user:manage:self`,
    // which every authenticated session satisfies. The whole namespace now sits on
    // real academy:* permissions, but the independence still matters: the Client role
    // is permission-locked on the tenant write path only, and pre-lock drift, the
    // seeder, repairDatabase and direct SQL can all still put a row in
    // role_permissions. Deny above the permission block, unconditionally.
    //
    // Keyed on the system Client ROLE ID (see isClientCaller). This read
    // `user?.role === 'Client'`, a tier the mapper derived from the role's NAME
    // before any permission was consulted — and `addRole` accepts any name — so a
    // permissionless custom role called "Officer" walked through every denial here.
    // It failed the other way too: a legitimate read-only custom role fell to Client
    // tier and was denied namespaces it should reach.
    // CLIENT_DENIED_ACTIONS: the single actions outside those namespaces that run the same
    // writers (the legacy place aliases), refused on this same path.
    // CLIENT_PEOPLE_OPS_ACTIONS: the `hr:` actions an applicant (a Client) still reaches.
    const clientDenied = (CLIENT_DENIED_NAMESPACES.some(p => action.startsWith(p)) && !CLIENT_PEOPLE_OPS_ACTIONS.has(action))
        || CLIENT_DENIED_ACTIONS.has(action);
    // Fails closed: a Client role that cannot be placed refuses everyone here (isClientCaller).
    if (clientDenied && await db.isClientCaller(ctx.organizationId, user)) {
        securityAudit({
            event: 'authz.client_namespace.denied',
            outcome: 'denied',
            actorUserId: user.id,
            actorIp,
            action,
            organizationId: ctx.organizationId,
        });
        return res.status(403).json({ message: 'This area is not available to clients.' });
    }

    // ORG-SCOPED ACTIONS ARE TENANT-ONLY (generalizes the starcomms guard above).
    // Every PROTECTED_PREFIX action operates on a specific organization. On a
    // non-TENANT context (portal / landing) there is no resolved tenant org, so the
    // tenant-isolation check above is skipped and the PAYLOAD INJECTION block falls
    // back to the caller's OWN home org — a protected action would run against that
    // org from a host that is not its dashboard, with the optional-module feature
    // gate (keyed on ctx.type === 'TENANT' && ctx.organizationId) skipped and the
    // Client-tier namespace denial above degraded to its no-org fallback.
    // No legitimate non-TENANT caller of a protected namespace exists: portal/billing
    // use /api/portal, the dashboard SPA runs on the tenant subdomain, and auth/signup
    // are PUBLIC_ACTIONS that short-circuit above. Fail closed; the audit surfaces any
    // unexpected legitimate caller. (starcomms:* keeps its own more specific guard above.)
    if (PROTECTED_PREFIXES.some(p => action.startsWith(p)) && (ctx.type !== 'TENANT' || !ctx.organizationId)) {
        securityAudit({ event: 'authz.cross_context.denied', outcome: 'denied', actorUserId: user?.id, actorIp, action, ctxType: ctx.type });
        return res.status(403).json({ message: 'This action is only available within an organization.' });
    }

    // BOLA MITIGATION & Permission Verification
    if (PROTECTED_PREFIXES.some(p => action.startsWith(p))) {
        // No org-owner bypass; every caller is judged on what they hold (tests/tenantOwner.test.ts).
        {
            // Determine the required permission string based on the action map
            const requiredPerm = requiredPermissionOf(action, payload);

            if (requiredPerm) {
                // 'user:manage:self' is a pseudo-permission meaning "any authenticated user".
                // Actions using it (e.g. hr:request_transfer, hr:create_application) just need a valid session.
                if (requiredPerm === 'user:manage:self') {
                    // Allowed — skip further permission checks
                } else {
                // permissionSatisfied applies the shared implication table
                // (lib/permissionImplications.ts): intel:view:clearance satisfies
                // intel:view, and the academy ladder means manage ⊇ instruct ⊇ view.
                // Previously the intel synonym was an inline compare here and a second
                // inline compare in api/query.ts; the academy ladder had no expression
                // at all, so a Learning Manager granted only academy:manage was refused
                // every academy:instruct- and academy:view-gated action.
                const hasPerm = permissionSatisfied(user?.permissions, requiredPerm);

                // Op-owner bypass. Two deliberate narrowings:
                //  - `operation:template:*` is EXCLUDED. Template actions are keyed
                //    on `id` and ignore operationId entirely, so including them let
                //    a caller pass the uuid of an op they own alongside any template
                //    id and get full CRUD on the org's shared templates without
                //    operations:create.
                //  - the owner is resolved with a two-column lookup rather than
                //    getFullOperationDetails(). The full hydration ran on EVERY
                //    unprivileged operation:* call with an attacker-chosen id,
                //    purely to read ownerId — a heavy-query amplifier against the
                //    shared service-role pool at up to the per-user rate cap.
                //  - The owner must hold operations:view. Owning an op is not a way back in for a
                //    member whose role lost the module (or a Client).
                //  - Only the operations family's own gates. An award is admin:award:commendation's whoever owns
                //    the operation: an owner nominates, a holder issues.
                //  - Only an action scoped to the operation it names (OWNER_DOOR_ACTIONS). operation:create and
                //    operation:get_eligible_deputies ignore operationId, so owning any operation stood in for
                //    operations:create.
                const isOpOwner = !hasPerm
                    && OWNER_DOOR_ACTIONS.has(action)
                    && !action.startsWith('operation:template:')
                    && requiredPerm.startsWith('operations:')
                    && payload.operationId
                    && !!ctx.organizationId
                    && permissionSatisfied(user?.permissions, 'operations:view')
                    && (await db.getOperationOwnerId(payload.operationId, ctx.organizationId)) === user?.id;

                // The RUN co-owner grant: a live grant reaches RUN_SCOPE and nothing else, only while the
                // operation is Scheduled or Active (hasLiveRunGrant reads both, in this org), and only for
                // a member who can open operations. The write guard then holds the deputy to its two status
                // moves.
                const isRunDeputy = !hasPerm && !isOpOwner
                    && RUN_SCOPE.includes(action)
                    && typeof payload.operationId === 'string'
                    && !!ctx.organizationId
                    && typeof user?.id === 'number'
                    && permissionSatisfied(user?.permissions, 'operations:view')
                    && await db.hasLiveRunGrant(ctx.organizationId, payload.operationId, user.id);

                // Unit-lead bypass for unit:update_details. The lead is read off the UNIT, in this org
                // (`user.unit` is the unit the caller SITS in, which a lead need not: a lead sitting in
                // another unit used to get 403 here). Lazy: a permission holder never triggers the read.
                // A read error throws (an opaque 500, never a false 403); assertUnitDetailsEditor in the
                // handler still decides ownership.
                const isUnitLeader = !hasPerm
                    && action === 'unit:update_details'
                    && !!ctx.organizationId
                    && typeof user?.id === 'number'
                    && (await db.getUnitLeaderId(payload.unitId, ctx.organizationId)) === user.id;

                // A unit's LEAD may order their own unit's members onto a net and call all stations on their
                // unit's net, without comms:manage. Lazy (a comms manager never triggers the read), only for
                // comms:move / comms:call / comms:call_reach, read off the units the caller leads IN THIS ORG:
                // a move needs EVERY member named in a led unit, a call the led unit's own room. This only
                // opens the door — lib/radio.ts re-checks authoritatively (in org, not removed, never a
                // Client, a net they could join), and `comms:` is Client-denied above. A read error throws (an
                // opaque 500, never a false 403).
                const isCommsUnitLead = !hasPerm
                    && COMMS_UNIT_LEAD_ACTIONS.includes(action)
                    && !!ctx.organizationId
                    && typeof user?.id === 'number'
                    && await db.commsUnitLeadCovers(ctx.organizationId, user.id, action, payload);

                // A comms manager without request:dispatch reads the comms board (OPERATE › Comms). Only
                // COMMS_MANAGER_BOARD_ACTIONS, only comms:manage off the Client ROLE ID (commsManagerOpensBoard). Lazy: a
                // dispatcher never triggers the read.
                const isCommsBoardManager = !hasPerm && !isCommsUnitLead
                    && await commsManagerOpensBoard(ctx.organizationId, user, action);

                // The bulletin author's delete bypass is gone. An author ENDS their bulletin (intel:end_bulletin,
                // intel:create, the author checked in lib/db/intelBulletins.ts); a delete is intel:manage's alone.

                // Lead responder can manage their request's team. Never a Client: both actions are refused to the Client role
                // above, by name (CLIENT_DENIED_ACTIONS), whatever the request's lead column still says.
                let isRequestLead = false;
                if ((action === 'request:add_responder' || action === 'request:remove_responder') && payload.requestId && user?.id) {
                    // Org-scope the grant lookup (defense-in-depth): a foreign-org request id
                    // must never satisfy this lead-responder check, matching the isOpOwner scope above.
                    const { data: req } = await db.supabase.from('service_requests').select('lead_responder_id').eq('id', payload.requestId).eq('organization_id', ctx.organizationId).single();
                    isRequestLead = req?.lead_responder_id === user.id;
                }

                // A break-glass holder decides a case referred to command (CASE_REFERRAL_DECISION_ACTIONS). Permission-keyed,
                // no read here: the writer lets them decide a referred case only (ONE 404 unseen, else 403).
                const isReferralHolder = !hasPerm
                    && CASE_REFERRAL_DECISION_ACTIONS.includes(action)
                    && permissionSatisfied(user?.permissions, BREAK_GLASS_PERMISSION);

                if (!hasPerm && !isOpOwner && !isRunDeputy && !isUnitLeader && !isCommsUnitLead && !isCommsBoardManager && !isRequestLead && !isReferralHolder) {
                    securityAudit({ event: 'authz.permission_denied', outcome: 'denied', actorUserId: user?.id, actorIp, action, requiredPerm, organizationId: ctx.organizationId });
                    return res.status(403).json({ message: 'Insufficient permissions' });
                }
                }
            } else {
                securityAudit({ event: 'authz.permission_denied', outcome: 'denied', reason: 'unmapped_action', actorUserId: user?.id, actorIp, action, organizationId: ctx.organizationId });
                return res.status(403).json({ message: 'Insufficient permissions' });
            }
        }
    }

    // Execute Action (for all authenticated requests)
    try {
        // The org's audit log (058): a settings blob saved whole is read before its handler, to tell after it which page changed.
        const auditBefore = await consoleAuditBefore(ctx.organizationId, action);
        const result = await runWithCallerAddress(actorIp, () => actions[action](payload, token));
        // The org's audit log (058): a console change that succeeded files one line signed by this member, whatever the door
        // (CONSOLE_AUDITED_ACTIONS), and one that refused after it had written (`attempted`) its failed line. It never throws
        // and never blocks the act: a line that cannot be written is logged.
        await recordConsoleChange(ctx.organizationId, user?.id, action, payload, result, auditBefore);
        // user:logout clears the session cookie. NOTHING on this path issues one — both
        // issuers are PUBLIC_ACTIONS handled above — and the writer is allowlisted by
        // action, so radio:auth's LiveKit token can no longer land here.
        applySessionCookie(res, action, result, reqSecure);
        return res.status(200).json({ success: true, data: withoutSessionToken(result, 1) });
    } catch (error: any) {
        const requestId = randomUUID();
        // A console change that failed after part of it landed still files its line (lib/errors.ts WroteThenFailed), then its words.
        if (error instanceof WroteThenFailed) await recordConsoleChange(ctx?.organizationId, user?.id, action, payload, {});
        // A malformed request (api/actions/badRequest.ts): 400 with its words, and NO audit record —
        // it is not an authorization event.
        if (error instanceof BadRequest) {
            return res.status(400).json({ success: false, message: error.message, requestId });
        }
        if (error instanceof SecurityDenial) {
            // A guard rejected this on authz grounds — emit the canonical audit
            // record (enriched with the actor/IP/org context the dispatcher
            // holds) instead of a generic error. Client response is unchanged.
            securityAudit({
                event: error.auditEvent,
                outcome: error.outcome,
                requestId,
                action,
                actorUserId: user?.id,
                actorIp,
                organizationId: ctx?.organizationId,
                ...error.auditFields,
            });
            // A denial the user is meant to SEE explained (their own ban, with
            // its reason and expiry) carries a status, a code and a payload.
            // Everything else keeps the historic 500 + message: widening that to
            // all SecurityDenials would change the response of every cross-org
            // guard in the codebase, which is not this feature's business.
            if (error instanceof RenderableDenial) return respondDenial(res, error, requestId);
        } else {
            log.error('error executing action', { requestId, action, err: error });
        }
        const message = isOpaqueServerError(error)
            ? 'An internal server error occurred.'
            : (error?.message || 'An internal server error occurred.');
        // Part of the act landed: its code tells the screen so (lib/errors.ts WroteThenFailed), never "nothing saved".
        if (error instanceof WroteThenFailed) return res.status(500).json({ success: false, message, code: error.clientCode, requestId });
        return res.status(500).json({ success: false, message, requestId });
    }
}

/**
 * The bot's actions, the only ones a Discord command may run: a member's own duty, claiming a request, an order onto a net,
 * acknowledging an emergency message, and a dispatcher's /nets reading the board. A new front door must not grow its own gate: a new
 * entry here is a decision, and every entry runs dispatchAsMember whole. tests/dispatchAsMemberParity.test.ts holds each entry
 * through the real gates.
 */
export const BOT_ACTIONS: readonly string[] = ['duty:start', 'duty:end', 'request:accept', 'comms:move', 'comms:board', 'broadcast:eam_ack'];

/**
 * A verified Discord member's action, through the one dispatcher, onto a recorder. The close is the handler's gate and sits above
 * dispatchAsMember, so it is asked here from the same settings read: a command that was deferred before a close landed saves nothing
 * after it. A command carries no session, so nobody passes the close or the pause on this path (passesMaintenance reads a session).
 */
export async function dispatchBotAction(input: { ctx: RequestContext; user: MemberDispatch['user']; action: string; payload: Record<string, unknown>; actorIp: string | undefined }): Promise<RecordedAnswer> {
    const res = answerRecorder();
    if (!BOT_ACTIONS.includes(input.action)) {
        res.status(403).json({ message: 'Insufficient permissions' });
        return res.recorded();
    }
    const platformSettings = await db.getPlatformSettings();
    const maintenanceNowMs = Date.now();
    const platformPhase = maintenancePhase(platformSettings, maintenanceNowMs);
    if (platformPhase === 'closed') {
        res.status(503).json(closedRefusal(platformSettings, maintenanceNowMs));
        return res.recorded();
    }
    await dispatchAsMember({ ...input, reqSecure: true, token: undefined, platformSettings, platformPhase, maintenanceNowMs, res });
    return res.recorded();
}
