// DataCoreContext owns the dispatcher + realtime subscription infrastructure
// that was previously embedded inside DataContext. Splitting these out is the
// first step in carving DataContext into domain sub-contexts (Operations,
// Intel, HR, etc.) — each future domain will plug in via the
// registerFetchDataSubset registration so DataCore's broadcast handlers can
// dispatch to the right slice without DataCore knowing the slice shapes.
//
// In this Phase 0a cut, DataCore owns:
//   - rpcAction
//   - the tab's live stream and its handlers, the hot-subset resync on recovery, the
//     tab-visibility resync
//
// DataContext still owns:
//   - fetchDataSubset (the actual fetcher implementation)
//   - which reads are out (contexts/useIsFetching.ts, a store beside its value) and the lazy subsets' watches
//   - optimisticUpdate
//   - setStateFromData and every domain's useState slice
// DataContext registers its fetchDataSubset (and current feature-flag values)
// with DataCore at mount via the registration API below.

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import apiService, { type RpcOptions } from '../services/apiService';
import { tabIsHeld } from '../lib/heldTab';
// Realtime broadcast handlers below log their (own-org) payloads for debugging.
// Those payloads must never reach an end user's production DevTools console, so
// they are routed through the DEV-only logger (compiled out in prod builds).
import { debugLog as rtLog } from '../lib/debugLog';
// Shared with the server's bundle/user_detail gate (api/query.ts). Permission NAME
// strings only — nothing sensitive, and the client already holds its own perm list.
// Importing the same const rather than re-listing it here is what stops the two
// sides drifting into the "client dispatches a fetch the server denies" state.
import { STAFF_VIEW_PERMS } from '../lib/staffPerms';
import { createDistinctQueue, createTrailingCooldown, createWindowBudget, herdSpreadMs } from '../lib/realtimeCooldown';
import { createReadRetries, readOrder, readRetrySpreadMs, type FailedRead, type ReadRetryVerdict } from '../lib/readRetry';
import { canonicalSubset, parentSubset } from '../lib/detailSubsets';
import { reportRealtimeHealth } from '../lib/realtimeHealth';
import { createLiveClient, LIVE_SESSION_RECHECK_MS, type LiveClient, type LiveHandler, type LiveSessionEnd } from '../lib/liveClient';
import { permissionSatisfied } from '../lib/permissionImplications';
import { STAFF_JOIN_PERMS as LIVE_STAFF_JOIN_PERMS, joinsStaffChannel as liveJoinsStaffChannel, type StaffJoinRole as LiveStaffJoinRole } from '../lib/liveWire';
import { isEamId } from '../lib/eam';
import { GOVERNMENT_COALESCED, GOVERNMENT_RELAY_KEY, GOVERNMENT_UPDATE_EVENT, governmentUpdateDetail } from '../lib/governmentRealtime';
import {
    PEOPLE_OPS_COALESCED, PEOPLE_OPS_RELAY_KEY, PEOPLE_OPS_RELAY_PERMS, PEOPLE_OPS_UPDATE_EVENT, peopleOpsUpdateDetail,
} from '../lib/peopleOpsRealtime';
import {
    BULLETIN_COALESCED, BULLETIN_RELAY_KEY, BULLETIN_UPDATE_EVENT, bulletinUpdateDetail,
    INTEL_COALESCED, INTEL_RELAY_KEY, INTEL_UPDATE_EVENT, intelUpdateDetail,
} from '../lib/intelRealtime';
import { WIKI_COALESCED, WIKI_RELAY_KEY, WIKI_UPDATE_EVENT, wikiUpdateDetail } from '../lib/wikiRealtime';
import type { EamUpdateSignal } from '../types';
import { setRecordPrimeEars } from '../hooks/personnelRecordPrime';

// Phase 5a-2: staff-domain events ride a second channel, `db-staff-{orgId}`, joined only by clients holding at least one of
// these view perms (Client-role members hold none by default, so request-driven orgs stop paying per-Client realtime fan-out
// on staff churn). The join decision is joinsStaffChannel below: these permissions and the system Client ROLE ID, never the
// derived tier or a role name. MUST stay in sync with STAFF_EVENTS / STAFF_EVENT_PREFIXES in lib/db/common.ts (the
// server-side event→channel router). NOTE ON 'academy:instruct' — the one entry here that is not a `*:view` read perm. The
// staff channel exists so a client that can READ a staff bundle is told when to refetch it. Academy's staff reads
// (`academy_courses`, the shell's in-review count) sit on academy:instruct since academy:view became the member baseline
// (every member holds it), so joining on academy:view would put every member on the staff channel to receive academy_update
// events whose refetch the server then refuses — pure Supabase per-recipient quota for a guaranteed 403. 'warrant:view' and
// 'intel:view:clearance' left (advisories are Intelligence's, read on intel:view; the clearance synonym satisfies intel:view
// through permissionSatisfied, so it still joins through 'intel:view'). The list lives in lib/liveWire.ts, where the server
// judges the live stream's staff verdict from it.
export const STAFF_JOIN_PERMS: readonly string[] = LIVE_STAFF_JOIN_PERMS;

/**
 * What the session check found after the live stream stopped for the session: `live` a member confirmed; `none` the
 * server answered with no member (revoked, expired, signed out elsewhere, removed); `held` the tab is already on its
 * way (a ban's wall, a force logout leaving); `unknown` it could not tell (the network, a 5xx, the database down).
 */
export type SessionCheckVerdict = 'live' | 'none' | 'held' | 'unknown';

/** The stream's stops that are the server saying the session itself is over (never `forbidden` or `access`). */
const SESSION_OVER: ReadonlySet<LiveSessionEnd> = new Set<LiveSessionEnd>(['unauthorised', 'revoked', 'expired', 'signed_out']);

/**
 * The viewer's role against the org's system Client role (`orgMeta.clientRoleId`, served in the boot bundle), as
 * SessionContext states it to registerViewPermissions. Null or absent on either side means the role cannot be placed.
 */
export type StaffJoinRole = LiveStaffJoinRole;

/**
 * Whether a member's stream carries the staff signals: the server's verdict (lib/liveWire.ts), which the live door and
 * its re-judging apply; no browser code decides it. Exported for a reader that mirrors what the stream carries
 * (hooks/useWeek.ts). `role` omitted makes no Client claim (a test harness); every app caller states it.
 */
export function joinsStaffChannel(perms: readonly string[], role?: StaffJoinRole): boolean {
    // A stated role is the server's own verdict (lib/liveWire.ts, the role required there).
    if (role !== undefined) return liveJoinsStaffChannel(perms, role);
    return STAFF_JOIN_PERMS.some(p => permissionSatisfied(perms, p));
}

// Realtime-channel parity manifests (exported for tests/realtimeChannelParity.test.ts).
// These enumerate exactly which broadcast events this client handles on each channel.
// They are the source-of-truth mirror of the `.on('broadcast', { event: ... })`
// registrations in notifyDbConnected() below: every entry MUST have a matching
// `.on('broadcast', ...)` handler and vice-versa (the parity test scans this file's
// source and asserts the two agree, so neither can silently drift). Splitting them is a
// quota measure (Client-role sockets stay off the staff channel) NOT a security
// boundary; the server-side router in lib/db/common.ts (STAFF_EVENTS /
// STAFF_EVENT_PREFIXES) "MUST stay in sync with the client's STAFF_JOIN_PERMS + handler
// split in DataCoreContext". A staff event that rode the base channel would fan staff
// data out to every Client; a base event on the staff channel would be dropped for
// Clients. Export-only — subscription logic below is unchanged.
//
// BASE channel (`db-changes-{orgId}`): every org member joins. These MUST classify as
// isStaffEvent()===false on the server, else they would route to the staff channel and be
// silently dropped for Client-role members who never join it.
export const BASE_CHANNEL_EVENTS = [
    'duty_update', 'request_update', 'request_delete',
    'eam_update', 'system_broadcast_update', 'user_update',
    'settings_update', 'features_update', 'notification_update',
    // Reference/config tables (ranks, units, roles, locations, radio channels,
    // service types, certifications, commendations, specialization tags,
    // clearances, limiting markers). BASE, not staff: every member renders these
    // names and icons.
    'reference_update',
    // Replace the two `postgres_changes` subscriptions that could never fire under
    // anon RLS. BASE, not staff: neither subset has a SUBSET_REQUIRED_PERMISSION
    // entry, so any authed member may read them — and the payloads are id-less
    // signals, so nothing rides the public channel either way. They default to the
    // base channel server-side too (isStaffEvent is false for both), which
    // realtimeChannelParity.test.ts pins.
    'announcement_update', 'external_tools_update',
    // The Academy catalogue changed (a course published, archived, restored or its details edited). BASE, naming
    // nothing (`{}`): a member who holds academy:view alone is off the staff stream that carries academy_update.
    'academy_catalogue_update',
];
// STAFF channel (`db-staff-{orgId}`): only clients holding a STAFF_JOIN_PERM join. These
// MUST classify as isStaffEvent()===true on the server, else they would ride the base
// channel that every Client joins → staff fan-out + per-recipient quota leak. Includes
// the feature-gated warehouse:/finances:/qm:/government handlers, which are only
// attached when the org has the feature enabled but still belong to the staff channel.
export const STAFF_CHANNEL_EVENTS = [
    'operation_update', 'operation_templates_changed', 'operation_alert',
    // warrant_update is retired (lib/intelRealtime.ts); the two intel events are id-only relays.
    'intel_update', 'bulletin_update', 'hr_update',
    'wiki_update', 'fleet_update', 'alliance_update', 'diplomacy_update', 'academy_update',
    'warehouse:catalog_update', 'warehouse:stock_update', 'warehouse:request_update',
    'government_update',
    'finances:account_update', 'finances:ledger_update', 'finances:ready_update', 'finances:checks_update',
    'qm:catalog_update', 'qm:location_update', 'qm:inventory_update',
    'qm:issuance_update',
    // The org's places. Org-level, so its handler is NOT behind any module flag.
    'places_update',
    // An overlay-only edit to a comms net (purpose, in-game fields, the Discord link, the advisory
    // hear / speak lists). Id-only `{ netKey }`. STAFF_JOIN_PERMS is deliberately NOT widened to
    // radio:manage, so a role holding radio:manage and no staff view perm misses this live refresh
    // (the recorded gap, lib/db/common.ts); its editor still reads on mount and after its own
    // writes.
    'comms_update',
    // A craft request or blueprint changed (id-only). Relayed to the open Blueprints page, which re-reads.
    'blueprint_update',
    // v16 Events EA: an event posted, changed or cancelled (id-only). Relayed to the open Events tab, which re-reads.
    'event_update',
    // A responder put on or taken off a request: the staff streams, and the server also hands it to the named responder's
    // own streams (lib/liveWire.ts STAFF_NAMED_EVENTS), so their own toast and net read still come.
    'responder_change',
    // A request raised: the board's news. The server hands it to the request board's readers alone (lib/liveWire.ts
    // REQUEST_BOARD_EVENTS), staff or not, never a Client's stream. Its toast reads the service type and requester off this
    // tab's own read of the request (NotificationListener, lib/requestToastReads.ts).
    'new_request',
];

/**
 * Does a `notification_update` payload address this user?
 *
 * The spine's one emit per notify()/resolveNotifications is id-only —
 * `{ targetUserIds: number[] }`, chunked at 200 ids — never a notificationId, never
 * content. The legacy single-recipient scalar `{ targetUserId }` is still accepted so
 * a row written by an older server during a deploy is not lost. Anything else — an
 * id-less `{}`, a non-array, a self id that has not been registered yet — is NOT for
 * this tab: the only emitter has always addressed a recipient, so an unaddressed
 * event is a forgery or a bug, and the old consumer dropped it too.
 *
 * Shared by the emit-side filter in the handler below (so the relay budget is spent
 * only on events this tab acts on) and by PersistentNotificationsContext's defensive
 * re-check on the relayed event.
 */
export function notificationTargetsUser(payload: unknown, selfUserId: number | null): boolean {
    if (selfUserId == null || payload == null || typeof payload !== 'object') return false;
    const p = payload as { targetUserIds?: unknown; targetUserId?: unknown };
    if (Array.isArray(p.targetUserIds)) return p.targetUserIds.includes(selfUserId);
    return p.targetUserId === selfUserId;
}

/** The window event an `eam_update` is relayed as; its detail is an EamUpdateSignal (contexts/EamContext.tsx reads it). */
export const EAM_RELAY_EVENT = 'app:realtime:eam-update';
/** Every live event as it arrives, its name alone (the detail), before its handler and any relay's cooldown: for a listener whose
 *  answer costs no read (contexts/ReadMemoryProvider.tsx forgets on it). One that reads takes a cooled relay. */
export const LIVE_SIGNAL_EVENT = 'app:live-signal';
/** The org stream's state each time it changes (lib/liveClient.ts LiveState, the detail): contexts/ReadMemoryProvider.tsx keeps
 *  and draws nothing remembered while it is not open. */
export const LIVE_STATE_EVENT = 'app:live-state';
/** Fired once each time the base channel comes back after a drop (not on the first connect). */
export const REALTIME_RECONNECTED_EVENT = 'app:realtime:reconnected';
/** A `duty_update { part: 'cover' }` relayed (no detail); MembersContext re-reads the cover while it is on screen. */
export const DUTY_COVER_RELAY_EVENT = 'app:realtime:duty-cover';
/** A `finances:checks_update` relayed (no detail); the Treasury bumps its checks revision and re-reads them. */
export const FINANCE_CHECKS_RELAY_EVENT = 'app:realtime:finance-checks';

/**
 * The only `eam_update` this tab relays — `{ eamId, rev }` (lib/eam.ts EAM_ID_RE, a positive
 * integer revision), rebuilt from those two fields so nothing else on the public channel rides
 * through. Anything else is not from our emitter (an id-less forgery, a stale server's `{
 * timestamp }`) and is dropped before it spends the relay budget, as notification_update's
 * unaddressed events are. The consumer re-reads the viewer's own live list, so the id is a hint.
 */
export function eamUpdateSignalOf(payload: unknown): EamUpdateSignal | null {
    if (payload === null || typeof payload !== 'object') return null;
    const p = payload as { eamId?: unknown; rev?: unknown };
    if (!isEamId(p.eamId)) return null;
    if (typeof p.rev !== 'number' || !Number.isInteger(p.rev) || p.rev < 1) return null;
    return { eamId: p.eamId.toLowerCase(), rev: p.rev };
}

/** `part`: `main`'s config part alone (a settings or module-switch signal's read); none reads the whole. */
type MainPart = 'config';
/** `again`: a retry of a read that failed (retryRead), unforced like the signal's it stands for. `heard`: the read signals were
 *  folded into (a cooldown's trailing call), with the newest one's place in readOrder; a read begun before it answers none of them. */
type FetchOptions = { force?: boolean; again?: boolean; heard?: number; part?: MainPart };
type FetchDataSubset = (subset: string, options?: FetchOptions) => Promise<void> | void;
/** Phase 4: id-ful targeted hydration. DataContext registers this; DataCore's
 *  gatedPatch dispatches a single changed entity id (from an id-ful realtime
 *  event) so the client patches one row instead of refetching the whole subset.
 *  opts.deleted is a HINT that the entity may be gone — it does NOT remove it
 *  locally. The patcher still performs the permission-gated by-id read and removes
 *  only if that read confirms the row is absent, because realtime payloads arrive
 *  on a public channel and are untrusted. */
type EntityPatcher = (subset: string, id: string | number, opts?: { deleted?: boolean }) => Promise<void> | void;
/** Called by DataCore when bulk state data arrives (e.g. from a 'main' subset
 *  fetch). Each domain registers a setter that applies its slice of the data
 *  payload, replacing the giant `setStateFromData` switch in DataContext. */
type SliceSetter = (data: any) => void;

interface DataCoreFeatureFlags {
    warehouseEnabled: boolean;
    governmentsEnabled: boolean;
    financesEnabled: boolean;
    quartermasterEnabled: boolean;
}

export interface DataCoreContextValue {
    /** RPC dispatcher used by every CRUD method across the app. `opts` (per-call, optional)
     *  reaches `apiService.rpc` untouched — `{ keepalive: true }` is how a page-hide flush
     *  keeps its promise; it is never the default (see RpcOptions). */
    rpcAction: (action: string, payload?: any, opts?: RpcOptions) => Promise<any>;
    /** Thin wrapper around `apiService.rpc` with optional post-call refresh.
     *  Returns the response `.data` payload. Errors are logged then re-thrown
     *  so callers can chain `.then(refresh)` for the happy path while modal
     *  forms catch and surface failure. Moved out of AuthContext in Phase 2 so
     *  CRUD wrappers across the app can call it without depending on auth state. */
    simpleAction: (action: string, payload?: any, refresh?: (() => void | Promise<void>) | boolean) => Promise<any>;
    /** Open the tab's live stream (lib/liveClient.ts) for the org. Caller passes the current organizationId; a later call
     *  reuses it and starts a stopped stream. `recover`: the tab stood behind the closed page, so the stream's first
     *  `ready` runs the resync. */
    notifyDbConnected: (organizationId?: string, opts?: { recover?: boolean }) => Promise<void>;
    /** DataContext registers its fetchDataSubset here; realtime handlers read
     *  fetcherRef.current at event-time, so the registration can land after
     *  the channel is built without losing events. Re-registration is safe.
     *  Treated as a fallback once per-subset fetchers are registered (Phase 0b). */
    registerFetchDataSubset: (fn: FetchDataSubset | null) => void;
    /** Phase 4: DataContext registers its id-ful targeted patcher here; realtime
     *  handlers dispatch single-entity ids through gatedPatch → this fn. Falls
     *  back to a full-subset refetch when unregistered or unconfigured. */
    registerEntityPatcher: (fn: EntityPatcher | null) => void;
    /** DataContext registers current feature-flag values here so the channel
     *  builder can decide whether to attach warehouse:* / government_update
     *  broadcast listeners. Re-call this whenever orgMeta / governmentsConfig
     *  change; the next channel rebuild picks up the new values. */
    registerFeatureFlags: (flags: DataCoreFeatureFlags) => void;
    /** SessionContext registers the current user's view permissions (+ a privileged
     *  flag for Admin/owner) so realtime handlers skip refetches the user can't
     *  view. Read at event-time via ref — a permission change just re-registers,
     *  no stream rebuild. Efficiency-only; the server gate stays authoritative.
     *  The stream's staff verdict is the server's, never this. */
    registerViewPermissions: (perms: string[], isPrivileged: boolean, selfUserId?: number | null) => void;
    /** The cooled, non-force refetch for realtime-driven work originating outside
     *  this file (patchEntityById's fail-safes). Drops `options` deliberately so a
     *  caller cannot pass `force` and walk around the cooldown. */
    realtimeRefetch: (subset: string) => void;
    /** A read a signal is owed failed: one jittered retry through the subset's own cooldown (lib/readRetry.ts), while the
     *  stream is open. False when none stands (an answer, two spent, a hidden tab, no open stream): the next signal or the
     *  recovery reads. */
    retryRead: (subset: string, error: unknown, read: FailedRead) => boolean;
    /** A read of the subset landed: its retries in a row are over. */
    readLanded: (subset: string) => void;
    /** Phase 0b: per-subset fetcher registry. Domain contexts call this at
     *  mount to claim ownership of their subset; DataCore's dispatcher
     *  prefers a specific fetcher over the single fallback registered via
     *  registerFetchDataSubset. Returns an unregister function. */
    registerSubsetFetcher: (subset: string, fetcher: FetchDataSubset) => () => void;
    /** Phase 0b: slice-setter registry. Domain contexts register a setter
     *  that applies their slice of a bulk state payload (e.g. the response
     *  from a 'main' fetch). `applyStateData(data)` iterates all registered
     *  setters. Migration path for the giant setStateFromData switch.
     *  Returns an unregister function. */
    registerSliceSetter: (key: string, setter: SliceSetter) => () => void;
    /** Phase 0b: dispatch a bulk state payload through every registered slice
     *  setter. Called by DataContext's fetchDataSubset(\'main\') and the
     *  initial-state hydrate path. Order of dispatch follows registration
     *  insertion (Map iteration order). */
    applyStateData: (data: any) => void;
    /** SessionContext registers its session check here: the live stream stopping for the session (a 401 or 403 at the door,
     *  or an `end` for the session) hands over to it. Its verdict decides: `live` opens the stream again a minute later;
     *  `none` signs the tab out (`apiService.endSession`), as does `unknown` after the server said the session is over;
     *  `held` (a ban's wall, a force logout already leaving) does neither. */
    registerSessionCheck: (fn: (() => Promise<SessionCheckVerdict>) | null) => void;
    /**
     * Watch one member for an id-ful `user_update` naming them (the open record re-reads on
     * that). `onBulk` hears a bulk / id-less `user_update`, which names nobody: the record
     * decides from its roster row whether it moved. Returns an unwatch. Consumers use
     * `useMemberUpdates`.
     */
    watchMember: (userId: number, onUpdate: () => void, onBulk?: () => void) => () => void;
    /**
     * A write THIS tab made about the member, whose server path emits no `user_update` (a conduct
     * entry, your specialisations). Their open record reads again now. Local only: nothing is
     * broadcast, so a member's conduct is never timed on the base channel.
     */
    touchMember: (userId: number) => void;
    /**
     * Watch for a change that names nobody but may move what reaches ANY member through an office; the office policy or
     * Government's switch (`user_update { self; true }`) or a bulk / id-less one (a role change). An open Manage tab's
     * "From offices" reads again on it, through the relay cooldown. Returns an unwatch. Consumers use
     * `useOfficeGrantUpdates`.
     */
    watchOfficeGrants: (onChange: () => void) => () => void;
    /**
     * A screen drawing the member's own People Ops lists is open while held (PeopleOpsView for its life; the record page's
     * SelfActions while it draws the transfer under review). A member's tab re-reads `hr` on a case, interview, onboarding
     * or pipeline `hr_update` only then. Returns the release. Consumers use `usePeopleOpsOpen`.
     */
    watchPeopleOps: () => () => void;
}

/** The id-less `hr_update` kinds a member's tab re-reads `hr` on only while a People Ops page is open. */
const HR_MEMBER_QUIET_KINDS: ReadonlySet<string> = new Set(['case', 'interview', 'onboarding', 'pipeline']);

/** What a tab's return reads when its stream did not hold (the operations list behind operations:view). */
const RETURN_HOT_SUBSETS = ['main', 'operations', 'requests', 'announcements'] as const;

const DataCoreContext = createContext<DataCoreContextValue | null>(null);

export const DataCoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    // Last orgId we connected with, for a later notifyDbConnected() that names none.
    const orgIdRef = useRef<string | undefined>(undefined);
    // The tab's one org stream (lib/liveClient.ts) and the org it was opened for.
    const liveRef = useRef<LiveClient | null>(null);
    const liveOrgRef = useRef<string | null>(null);
    // SessionContext's refreshUser: the stream stopping for the session hands over to it.
    const sessionCheckRef = useRef<(() => Promise<SessionCheckVerdict>) | null>(null);

    // Registration refs. Channel handlers read these at event-time, not at
    // channel-build-time, so registration order doesn't matter and re-renders
    // in DataContext don't invalidate the channel.
    const fetcherRef = useRef<FetchDataSubset | null>(null);
    const entityPatcherRef = useRef<EntityPatcher | null>(null);
    // Cooldown for realtime-driven refetches. Above DataContext's 2s per-subset
    // dedupe (which exists for a different reason — collapsing the post-mutation
    // refresh chain) and low enough that a real edit still propagates promptly.
    // 10s takes one subset from 30 fetches/minute to 6.
    const REALTIME_FETCH_COOLDOWN_MS = 10_000;
    const cooldownRef = useRef(createTrailingCooldown(REALTIME_FETCH_COOLDOWN_MS));
    // Second tier, for the ID-FUL path (gatedPatch). That path never touched the
    // cooldown above — it dispatched straight to the entity patcher — so its only
    // bound was patchEntityById's 250ms dedupe keyed on subject:id, which a ROTATING
    // id defeats entirely. A forged broadcast loop therefore cost roughly one server
    // read per message per connected member.
    //
    // The ceiling these numbers buy: 4 immediate by-id patches per bundle per 10s
    // (24 reads/min for one hot domain) and 8 across ALL bundles (48 reads/min),
    // against the member's own allowance their clicking shares (300 requests a minute per member, api/requestAllowance.ts).
    // Everything above that coalesces into ONE refetch of the parent bundle — a
    // strict superset of the patches it replaces.
    const REALTIME_PATCH_BURST = 4;
    const REALTIME_PATCH_BUDGET = 8;
    const patchCooldownRef = useRef(createTrailingCooldown(
        REALTIME_FETCH_COOLDOWN_MS, setTimeout, clearTimeout, { burst: REALTIME_PATCH_BURST },
    ));
    const patchBudgetRef = useRef(createWindowBudget(REALTIME_FETCH_COOLDOWN_MS, REALTIME_PATCH_BUDGET));
    // Third tier, for the WINDOW-EVENT RELAYS. `eam_update`,
    // `system_broadcast_update` and the user_update relay do nothing but
    // window.dispatchEvent; EamProvider re-reads the viewer's live EAMs on every
    // relayed `eam_update` (before it, SessionContext issued `user:get_active_eam`
    // for any payload without a matching timestamp), and onSystemBroadcast re-reads
    // for a payload with no `id`. The org channels are public topics anyone holding
    // the anon key and the org UUID can publish to, so a forged `eam_update` loop was
    // 1:N amplification into a read across every connected member. A well-formed
    // forgery is still bounded here.
    //
    // Coalescing is lossless here for the same reason it is for callFetcher: the
    // consumer re-fetches current state, so the trailing re-issue supersedes every
    // suppressed event rather than dropping information. A slightly larger burst than
    // the patch tier because these are rare, real, and user-visible when they land.
    const RELAY_BURST = 3;
    const relayCooldownRef = useRef(createTrailingCooldown(
        REALTIME_FETCH_COOLDOWN_MS, setTimeout, clearTimeout, { burst: RELAY_BURST },
    ));
    // `coalesced` is what the ONE trailing relay carries for the events the burst suppressed (default: the latest
    // detail). A relay whose detail names a record passes an id-less one, so a forged id never rides the coalesced call.
    // An operation alert is its own message: five in a row are five to show, so their relay queues distinct ids (RELAY_BURST a
    // window, the rest following at that pace, 20 waiting at most) where every other relay coalesces.
    const ALERT_QUEUE_MAX = 20;
    const alertQueueRef = useRef(createDistinctQueue(REALTIME_FETCH_COOLDOWN_MS, RELAY_BURST, ALERT_QUEUE_MAX));
    const cooledRelay = useCallback((key: string, eventName: string, detail: unknown, coalesced: unknown = detail) => {
        const emit = (d: unknown) => () => window.dispatchEvent(new CustomEvent(eventName, { detail: d }));
        if (relayCooldownRef.current.admit(key, Date.now(), emit(coalesced))) emit(detail)();
    }, []);
    // The members an open record watches. An id-ful user_update naming one of them reaches its
    // watchers through the relay cooldown, keyed on the WATCHED id: the payload's id is only
    // compared, never used to open a window, so a forged id nobody watches costs nothing and a
    // flood naming the open record re-reads it at most RELAY_BURST times a window, plus one
    // trailing read (the watcher re-reads current state, so coalescing loses nothing).
    const memberWatchersRef = useRef<Map<number, Set<() => void>>>(new Map());
    // Fold 2: the same watchers' bulk ears. A bulk / id-less user_update names nobody, so it
    // reaches every open record; each one only notes it and re-reads when its own roster row moved
    // (usePersonnelRecord). No cooldown: hearing a bulk costs nothing, and a record re-reads at
    // most once per real change to its row, so a forged bulk flood buys no reads.
    const bulkWatchersRef = useRef<Set<() => void>>(new Set());
    const watchMember = useCallback((userId: number, onUpdate: () => void, onBulk?: () => void) => {
        const watchers = memberWatchersRef.current;
        let set = watchers.get(userId);
        if (!set) { set = new Set(); watchers.set(userId, set); }
        set.add(onUpdate);
        if (onBulk) bulkWatchersRef.current.add(onBulk);
        return () => {
            if (onBulk) bulkWatchersRef.current.delete(onBulk);
            const current = watchers.get(userId);
            if (!current) return;
            current.delete(onUpdate);
            if (current.size === 0) watchers.delete(userId);
        };
    }, []);
    const notifyMemberWatchers = useCallback((userId: unknown) => {
        if (typeof userId !== 'number' || !memberWatchersRef.current.has(userId)) return;
        const run = () => { for (const fn of [...(memberWatchersRef.current.get(userId) ?? [])]) fn(); };
        if (relayCooldownRef.current.admit(`relay:member:${userId}`, Date.now(), run)) run();
    }, []);
    const notifyBulkWatchers = useCallback(() => {
        for (const fn of [...bulkWatchersRef.current]) fn();
    }, []);
    // A policy save or a Government switch move tells by NO id (`{ self: true }`), which reaches no member watcher, so
    // these hear it (and a bulk one: a role change moves what an office alone gives). Coalesced on ONE key, so a forged
    // flood buys at most a burst and one trailing read per open block.
    const officeGrantWatchersRef = useRef<Set<() => void>>(new Set());
    const watchOfficeGrants = useCallback((onChange: () => void) => {
        officeGrantWatchersRef.current.add(onChange);
        return () => { officeGrantWatchersRef.current.delete(onChange); };
    }, []);
    // How many screens drawing the member's People Ops lists are open in this tab (PeopleOpsView, SelfActions).
    const peopleOpsOpenRef = useRef(0);
    const watchPeopleOps = useCallback(() => {
        peopleOpsOpenRef.current += 1;
        let held = true;
        return () => { if (held) { held = false; peopleOpsOpenRef.current -= 1; } };
    }, []);
    const notifyOfficeGrantWatchers = useCallback(() => {
        if (officeGrantWatchersRef.current.size === 0) return;
        const run = () => { for (const fn of [...officeGrantWatchersRef.current]) fn(); };
        if (relayCooldownRef.current.admit('relay:office-grants', Date.now(), run)) run();
    }, []);
    // A record's read started at the press (hooks/personnelRecordPrime.ts) hears the same member watch until the record takes
    // it, so a change heard first drops it and the record reads for itself.
    useEffect(() => {
        setRecordPrimeEars(watchMember);
        return () => setRecordPrimeEars(null);
    }, [watchMember]);
    // Fold 2: a write this tab made reaches the member's watchers at once. It never comes off a
    // channel, so there is no forger to coalesce against.
    const touchMember = useCallback((userId: number) => {
        for (const fn of [...(memberWatchersRef.current.get(userId) ?? [])]) fn();
    }, []);
    // Lets the trailing call re-enter callFetcher without making the callback
    // depend on itself.
    // Published for the trailing-cooldown timer. Points at dispatchFetch — the
    // side of callFetcher BELOW the cooldown — not at callFetcher itself. See the
    // comment on the trailing callback for why that distinction is load-bearing.
    const dispatchFetchRef = useRef<((subset: string, options?: FetchOptions) => void) | null>(null);
    // The newest signal folded into each key's trailing call, in readOrder's order. The trailing closure is the last suppressed
    // call's (last writer wins), and the patch window's end can write an older stamp over an id-less signal heard after it.
    const foldedHeardRef = useRef<Map<string, number>>(new Map());
    // The keys whose window folded in a WHOLE read (no `part`); the trailing call reads the whole then, whatever the last
    // suppressed call asked, so a config part folded in after a roster signal never stands for it.
    const foldedWholeRef = useRef<Set<string>>(new Set());
    // Each key's herd read waiting out its spread (spreadFetch); one per key, the newest signal and whether any asked for the
    // whole folded into it.
    const spreadRef = useRef<Map<string, { timer: ReturnType<typeof setTimeout>; heard: number; whole: boolean }>>(new Map());
    const readRetriesRef = useRef(createReadRetries());
    /** When a read last failed (retryRead): a return reads again if one failed while the tab was away. */
    const readFailedAtRef = useRef(-Infinity);
    /**
     * The keys whose last read failed with no read of theirs landed since (retryRead adds, readLanded removes): a return reads
     * again while a hot one is here, though it failed before the hide and its retries are spent (the tab knows it is behind).
     */
    const unansweredReadsRef = useRef<Set<string>>(new Set());

    const warehouseEnabledRef = useRef<boolean>(false);
    const governmentsEnabledRef = useRef<boolean>(false);
    const financesEnabledRef = useRef<boolean>(false);
    const quartermasterEnabledRef = useRef<boolean>(false);

    // Receive-side view-permission gate (efficiency only — the server gate in
    // api/query.ts stays authoritative). Realtime handlers skip a refetch the
    // viewer has no permission to see, avoiding the wasted broadcast + 403
    // round-trip. Set via registerViewPermissions from SessionContext. Biased
    // toward fetching: privileged viewers (Admin role) + the intel:view:clearance
    // synonym pass, so a privileged user never silently misses an update.
    const viewPermissionsRef = useRef<Set<string>>(new Set());
    const isPrivilegedViewerRef = useRef<boolean>(false);
    // The viewer's own user id, registered alongside their permissions. Needed by
    // the user_update handler to tell "my row" from "somebody else's row": the
    // server permits a by-id roster read for self OR staff (api/query.ts
    // `user_detail`), and a non-staff caller must not dispatch a fetch for anyone
    // else — see the note on that handler.
    const selfUserIdRef = useRef<number | null>(null);
    // Phase 0b registries. Domain contexts (Phase 3) register here at mount
    // so DataCore can dispatch to specific fetchers/setters/tables without
    // knowing the slice shapes. Stored in refs so registrations are visible
    // to realtime handlers immediately without forcing a channel rebuild.
    const subsetFetchersRef = useRef<Map<string, FetchDataSubset>>(new Map());
    const sliceSettersRef = useRef<Map<string, SliceSetter>>(new Map());

    const rpcAction = useCallback(async (action: string, payload: any = {}, opts?: RpcOptions) => {
        try {
            const res = await apiService.rpc(action, payload, opts);
            return res.data;
        } catch (e) {
            console.error(`RPC ${action} failed:`, e);
            throw e;
        }
    }, []);

    // Phase-2 home for what used to be AuthContext.simpleAction. The third
    // parameter retains the legacy `true` shorthand (which historically meant
    // "refresh the current user after success") while also accepting a custom
    // refresh callback — Session passes `refreshUser` for the `true` case so
    // the original behaviour is preserved without DataCore needing to know
    // about Session state.
    const simpleAction = useCallback(async (
        action: string,
        payload: any = {},
        refresh: (() => void | Promise<void>) | boolean = false,
    ) => {
        try {
            const res = await apiService.rpc(action, payload);
            if (typeof refresh === 'function') await refresh();
            return res.data;
        } catch (e) {
            console.error(`${action} failed`, e);
            throw e;
        }
    }, []);

    /**
     * Issue the fetch. Everything BELOW the cooldown gate — the per-subset fetcher
     * registry and the single fallback — lives here so the trailing re-issue can
     * reach it without passing through admit() a second time.
     */
    const dispatchFetch = useCallback((subset: string, options?: FetchOptions) => {
        // A read begun now for every signal heard up to `heard` answers a herd read still waiting out its spread for those
        // signals, when it reads at least what that one would (the whole, or a config part for a config part's).
        const key = canonicalSubset(subset);
        const spread = spreadRef.current.get(key);
        if (spread && options?.heard !== undefined && options.heard >= spread.heard && (options.part === undefined || !spread.whole)) {
            clearTimeout(spread.timer);
            spreadRef.current.delete(key);
        }
        // Phase 0b: prefer a per-subset registered fetcher (domain context)
        // over the single fallback fetcher (DataContext's giant switch).
        // Once every subset has a domain owner, the fallback can be removed.
        const specific = subsetFetchersRef.current.get(subset);
        if (specific) {
            void specific(subset, options);
            return;
        }
        const fn = fetcherRef.current;
        if (!fn) {
            // Pre-registration window — should not happen in practice because
            // DataContext registers synchronously on mount before any external
            // caller invokes notifyDbConnected, but guard anyway so a missed
            // registration logs instead of crashing the channel handler.
            console.warn(`[DataCore] fetchDataSubset not registered yet; dropping ${subset} dispatch.`);
            return;
        }
        void fn(subset, options);
    }, []);

    const callFetcher = useCallback((subset: string, options?: { force?: boolean; heard?: number; part?: MainPart }) => {
        // Trailing-edge cooldown on REALTIME-driven refetches.
        //
        // Accurately: this is the choke point for id-LESS refetches, and for the
        // coalesced overflow of the id-ful path. gatedPatch has its own tier above,
        // whose suppressed calls land back HERE on the parent bundle's key. The org
        // channels are public topics anyone can publish to, so both tiers are load
        // bearing. DataContext's own 2s per-subset dedupe
        // caps one subset at 30 fetches/minute, which a forged loop will happily
        // sustain against every connected member at once.
        //
        // COALESCE, never drop: the trailing timer re-issues the last suppressed
        // call, so the final event of a legitimate burst still lands — a plain drop
        // would lose it. Only non-force calls are affected; realtime handlers never
        // pass force, while user-initiated and post-mutation refreshes do, so
        // clicking about the app stays as responsive as it is today.
        if (!options?.force) {
            // Alias-folded: 'requests' and 'service_requests' are the same subset
            // writing the same slice, so they must share ONE cooldown window — keyed
            // on the raw string they were two, and a burst could sustain double the
            // intended rate simply by alternating the names. Dispatch below still
            // uses the raw subset so the fetch branch is unchanged.
            const cooldownKey = canonicalSubset(subset);
            // The signal is heard now (or was, when gatedPatch folded it): a read that began before it never answers it, whether
            // this call runs at once or at the window's end.
            const heard = options?.heard ?? readOrder();
            const admitted = cooldownRef.current.admit(cooldownKey, Date.now(), () => {
                // The trailing re-issue dispatches DIRECTLY. It must not re-enter
                // callFetcher, because admit() has just stamped lastRunAt for this
                // key as part of firing the timer — so the re-entry would land
                // inside the window it created, be suppressed, and schedule ANOTHER
                // trailing timer. Two consequences, both silent:
                //
                //   * the last event of a burst is never fetched, which is precisely
                //     the drop the coalescing design exists to avoid (see the module
                //     comment on createTrailingCooldown: "the final edit in a rapid
                //     sequence is exactly the one whose state you must not miss");
                //   * the timer re-arms itself every window, for the life of the tab,
                //     doing nothing each time.
                //
                // The cooldown's own unit tests could not see this: they assert the
                // closure in isolation, and the closure is correct. It is the CALL
                // SITE that has to route the re-issue past the gate.
                const newest = Math.max(heard, foldedHeardRef.current.get(cooldownKey) ?? 0);
                foldedHeardRef.current.delete(cooldownKey);
                const whole = foldedWholeRef.current.delete(cooldownKey);
                const { part, ...rest } = options ?? {};
                dispatchFetchRef.current?.(subset, { ...rest, ...(part !== undefined && !whole ? { part } : {}), heard: newest });
            });
            if (!admitted) {
                foldedHeardRef.current.set(cooldownKey, Math.max(foldedHeardRef.current.get(cooldownKey) ?? 0, heard));
                if (options?.part === undefined) foldedWholeRef.current.add(cooldownKey);
                return;
            }
            dispatchFetch(subset, { ...options, heard });
            return;
        }

        dispatchFetch(subset, options);
    }, [dispatchFetch]);

    // Published for the trailing-cooldown timer above, and cleared on unmount so a
    // pending re-issue cannot fire into a torn-down tree. Assigned in an effect, not
    // during render — dispatchFetch is a stable useCallback([]), and no timer can
    // exist before it has run at least once, so there is no window where the ref is
    // stale.
    useEffect(() => {
        dispatchFetchRef.current = dispatchFetch;
        const cooldown = cooldownRef.current;
        const patchCooldown = patchCooldownRef.current;
        const patchBudget = patchBudgetRef.current;
        const relayCooldown = relayCooldownRef.current;
        const alertQueue = alertQueueRef.current;
        const readRetries = readRetriesRef.current;
        const foldedHeard = foldedHeardRef.current;
        const foldedWhole = foldedWholeRef.current;
        const spreads = spreadRef.current;
        return () => {
            dispatchFetchRef.current = null;
            cooldown.dispose();
            foldedHeard.clear();
            foldedWhole.clear();
            for (const waiting of spreads.values()) clearTimeout(waiting.timer);
            spreads.clear();
            // The patch tier owns timers too, and the budget is reset so a remount
            // (React strict-mode double-mount included) starts from a clean window.
            patchCooldown.dispose();
            patchBudget.reset();
            // Same for the relay tier — a pending re-issue must not dispatch a window
            // event into a torn-down tree.
            relayCooldown.dispose();
            alertQueue.dispose();
            readRetries.dispose();
        };
    }, [dispatchFetch]);

    // A signal fires once, so the read it asked for is asked again when it failed (lib/readRetry.ts). Only while the stream is
    // open (a drop, a close and degraded mode have their own re-reads) and never from a hidden tab. Through the subset's own
    // cooldown: the retry of the list's own failed read is the next window's read, made early (once, and what follows waits
    // for that window's end); every other one waits for the window as a signal does; where a trailing call is owed, that call
    // is the retry. A list's wait for a window's end is spread too, so tabs one signal reached do not meet there.
    const readVerdict = useCallback((): ReadRetryVerdict => {
        if (liveRef.current?.state() !== 'open') return 'never';
        return document.visibilityState === 'hidden' ? 'wait' : 'go';
    }, []);
    const retryRead = useCallback((subset: string, error: unknown, read: FailedRead): boolean => {
        const key = canonicalSubset(subset);
        // A read that failed since the tab hid: its return reads the hot set again (whatever became of the retry).
        readFailedAtRef.current = Date.now();
        unansweredReadsRef.current.add(key);
        return readRetriesRef.current.failed(key, error, {
            ...read,
            verdict: readVerdict,
            run: (early) => {
                const ms = cooldownRef.current.again(key, Date.now(), early);
                if (ms > 0) return read.own && !cooldownRef.current.pending().includes(key) ? ms + readRetrySpreadMs(Math.random) : ms;
                dispatchFetchRef.current?.(key, { again: true });
                return 0;
            },
        });
    }, [readVerdict]);
    const readLanded = useCallback((subset: string) => {
        unansweredReadsRef.current.delete(canonicalSubset(subset));
        readRetriesRef.current.landed(canonicalSubset(subset));
    }, []);

    // Third copy of the "does this permission satisfy that one" question, now routed
    // through the shared table (lib/permissionImplications.ts) like the dispatcher and
    // the read gate.
    const hasViewPerm = useCallback((perm: string): boolean => {
        if (isPrivilegedViewerRef.current) return true;
        return permissionSatisfied([...viewPermissionsRef.current], perm);
    }, []);

    // Does the viewer read Intelligence? Their permission set ONLY: Intelligence takes no privileged-viewer shortcut.
    const readsIntel = useCallback((): boolean => permissionSatisfied([...viewPermissionsRef.current], 'intel:view'), []);

    // Permission-gated dispatch for realtime handlers: skip the refetch when the
    // viewer lacks the subset's view permission (perm strings mirror
    // SUBSET_REQUIRED_PERMISSION in api/query.ts). Efficiency-only gate.
    const gatedFetch = useCallback((subset: string, requiredPerm: string, options?: { force?: boolean }) => {
        if (!hasViewPerm(requiredPerm)) return;
        callFetcher(subset, options);
    }, [hasViewPerm, callFetcher]);

    // Whether an id-less `hr_update` re-reads `hr` in this tab. A case, interview, onboarding or pipeline change moves only
    // the casework and the member's own applications, interviews and transfers. A caseworker (a reader of the casework or of
    // ban appeals, the relay's own readers) reads as before; anyone else only while a screen drawing those lists is open
    // (watchPeopleOps: People Ops, the record page's transfer under review). People Ops reads `hr` when it opens, and the
    // boot and a reopen's recovery are the backstop. Any other payload (the purge's bare one, a kind this does not name)
    // reads as before.
    const hrReadOnSignal = useCallback((payload: unknown): boolean => {
        const kind = peopleOpsUpdateDetail(payload).kind;
        if (kind === undefined || !HR_MEMBER_QUIET_KINDS.has(kind)) return true;
        if (peopleOpsOpenRef.current > 0) return true;
        const held = [...viewPermissionsRef.current];
        return PEOPLE_OPS_RELAY_PERMS.some((perm) => permissionSatisfied(held, perm));
    }, []);

    // Phase 4: permission-gated targeted patch. Same perm gate as gatedFetch
    // (pass '' for ungated baseline subsets), then dispatch the single entity id
    // to DataContext's registered patcher. Falls back to a full refetch if the
    // patcher hasn't registered yet, so an early event is never lost.
    //
    // SECURITY: `id` and `opts` come off the live stream (GET /api/live). They are
    // routing hints only — the patcher must confirm every change with a
    // permission-gated server read. See the contract note on the staff events below.
    const gatedPatch = useCallback((subset: string, requiredPerm: string, id: string | number, opts?: { deleted?: boolean }) => {
        if (requiredPerm && !hasViewPerm(requiredPerm)) return;
        // The cooldown key is the parent BUNDLE, never the subset and never the id.
        //
        //  * not the id: keying a rate limit on attacker-supplied data is no bound at
        //    all — rotate the id and every call opens a fresh window. That is exactly
        //    how the 250ms same-id dedupe was defeated.
        //  * not the detail subset: a flood would otherwise claim one budget per
        //    HR/warehouse/QM slice and multiply the ceiling by the slice count.
        //
        // The overflow refetch targets that same bundle, on the same key the ID-LESS
        // handler for the domain already uses — so suppression can never buy an
        // attacker more than a forged id-less event already buys.
        const bundle = parentSubset(subset);
        const fn = entityPatcherRef.current;
        if (!fn) { callFetcher(bundle); return; }

        const now = Date.now();
        // Folded into the bundle's read at the window's end: a read of the bundle that began before now never answers it.
        const heard = readOrder();
        const coalesce = () => callFetcher(bundle, { heard });
        // Per-bundle burst first, then the global budget. Checking the per-bundle
        // allowance first only tightens the bound (a token spent on a call the global
        // budget then refuses is a token not available to the next one), and the
        // deferred trailing call still lands either way.
        if (!patchCooldownRef.current.admit(`patch:${bundle}`, now, coalesce)) return;
        if (!patchBudgetRef.current.take(now)) {
            patchCooldownRef.current.defer(`patch:${bundle}`, now, coalesce);
            return;
        }
        // Never { force: true }: force skips both the 2s dedupe and the Phase-3 lazy
        // gate, and no realtime-driven work may do that.
        void fn(subset, id, opts);
    }, [hasViewPerm, callFetcher]);

    /**
     * The cooled, non-force refetch entry point for realtime-driven work that
     * originates OUTSIDE this file — today, patchEntityById's two fail-safes.
     *
     * It deliberately drops the `options` argument so a caller cannot pass `force`
     * and walk around the cooldown. Post-mutation and user-initiated refreshes keep
     * calling fetchDataSubset directly with { force: true }.
     */
    const realtimeRefetch = useCallback((subset: string) => {
        callFetcher(subset);
    }, [callFetcher]);

    /**
     * An unforced, id-less read that one signal asks of every tab of the org at once waits a random 0 to 2 s (herdSpreadMs)
     * here, then goes through callFetcher (the cooldown, the dedupe) as it always did. One wait per key: a signal heard while
     * one waits folds into it (its newest stamp, and the whole if any asked for it). A read begun for the key meanwhile that
     * reads at least as much answers it (dispatchFetch drops the wait). Never for a forced read, a member's own save, a resync
     * or an id-ful read: those call callFetcher (or fetchDataSubset) themselves and stay immediate.
     */
    const spreadFetch = useCallback((subset: string, part?: MainPart) => {
        const key = canonicalSubset(subset);
        const heard = readOrder();
        const waiting = spreadRef.current.get(key);
        if (waiting) {
            waiting.heard = Math.max(waiting.heard, heard);
            if (part === undefined) waiting.whole = true;
            return;
        }
        const wait = herdSpreadMs(Math.random);
        // This tab drew no wait: it reads now, as the first of the herd.
        if (wait === 0) { callFetcher(subset, part === undefined ? { heard } : { heard, part }); return; }
        const entry = { heard, whole: part === undefined, timer: undefined as unknown as ReturnType<typeof setTimeout> };
        entry.timer = setTimeout(() => {
            if (spreadRef.current.get(key) !== entry) return;
            spreadRef.current.delete(key);
            callFetcher(subset, entry.whole ? { heard: entry.heard } : { heard: entry.heard, part: 'config' });
        }, wait);
        spreadRef.current.set(key, entry);
    }, [callFetcher]);

    // The hot-subset resync: a reopen after a drop and a `resync` run it (with the staff half below), and a degraded round
    // runs it alone. Readers that own their own state (EamProvider: an EAM sent while the stream was down never reached
    // this tab) re-read on REALTIME_RECONNECTED_EVENT.
    const resyncHotSubsets = useCallback(() => {
        callFetcher('main');
        callFetcher('requests');
        gatedFetch('operations', 'operations:view');
        callFetcher('announcements');
        window.dispatchEvent(new CustomEvent(REALTIME_RECONNECTED_EVENT));
    }, [callFetcher, gatedFetch]);

    // The tab's return read: the four hot lists, the operations list only for a viewer who may read it. Ungated, a Client's
    // return to the tab asked for it and drew a 403. The visibility resync runs it, or the live client runs it once in its
    // place when the return handed its read to a reopen that then failed or went degraded.
    const readReturnHot = useCallback(() => {
        callFetcher('main');
        gatedFetch('operations', 'operations:view');
        callFetcher('requests');
        callFetcher('announcements');
    }, [callFetcher, gatedFetch]);

    // One stream carries the staff signals too, so a drop lost them as well: the staff subsets read again, each behind its
    // permission (the Phase-3 lazy gate still skips a subset the viewer never opened). A reopen only, never a degraded round:
    // the subsets whose signals a drop lost and that the hot set does not read go here, each gated as its own handler is.
    const resyncStaffSubsets = useCallback(() => {
        callFetcher('external_tools');
        gatedFetch('places', 'org:places:view');
        gatedFetch('comms_nets', 'comms:manage');
        if (quartermasterEnabledRef.current) gatedFetch('qm_issuances', 'qm:manage');
        // Intelligence asks the permission set alone (readsIntel), never the privileged-viewer shortcut, as its two relays do.
        if (readsIntel()) callFetcher('intel');
        gatedFetch('hr', 'hr:view');
        gatedFetch('fleet', 'fleet:view');
        gatedFetch('wiki', 'wiki:view');
        if (governmentsEnabledRef.current) gatedFetch('government', 'gov:view');
        if (financesEnabledRef.current) gatedFetch('finances', 'finance:view');
        if (quartermasterEnabledRef.current) gatedFetch('quartermaster', 'qm:view');
        if (warehouseEnabledRef.current) gatedFetch('warehouse', 'warehouse:view');
        // An academy_update lost during the drop: the shell's count reads again (a closed shell hears nothing).
        if (hasViewPerm('academy:instruct')) cooledRelay('relay:academy', 'app:realtime:academy-update', {}, {});
        // An academy_catalogue_update lost during the drop: the member's Learning, Catalogue and course page read again.
        if (hasViewPerm('academy:view')) cooledRelay('relay:academy-catalogue', 'app:realtime:academy-catalogue', {}, {});
        // An alliance_update or diplomacy_update lost during the drop: Relations, a request, the inbox and the partner record
        // read again on the relay with no kind word (every read hears it), behind the permission the Alliances pages ask.
        if (hasViewPerm('alliance:view')) cooledRelay('relay:alliances', 'app:realtime:alliances-update', {}, {});
    }, [callFetcher, gatedFetch, readsIntel, hasViewPerm, cooledRelay]);

    const notifyDbConnected = useCallback(async (organizationId?: string, opts?: { recover?: boolean }) => {
        if (organizationId) orgIdRef.current = organizationId;
        const org = orgIdRef.current;
        // Fail closed: no org, no stream. The door admits by the session's own org; this is the tab never asking without one.
        if (!org) {
            console.warn('[DataCore] Live stream skipped: no organizationId.');
            return;
        }
        // One org stream per tab (lib/liveClient.ts): a second call starts it if it was stopped and otherwise does nothing.
        if (liveRef.current && liveOrgRef.current === org) {
            liveRef.current.start(opts);
            return;
        }
        liveRef.current?.stop();
        rtLog('[DataCore] Opening the live stream.');
        const client = createLiveClient({
            onRecover: () => { resyncHotSubsets(); resyncStaffSubsets(); },
            onDegradedRead: resyncHotSubsets,
            onReturnRead: readReturnHot,
            // A 401 or 403 at the door, or an end for the session: the session check decides whether the stream may come
            // back. Only a member it confirmed has the stream opened again a minute later, and the door judges it afresh (a
            // tab late, never frozen). No member signs the tab out through the 401 path, as does a check that could not
            // tell after the server said the session is over; a ban's wall or a force logout already leaving does neither.
            // Never a restart on a dead session: it would knock at the door, and be audited, every minute for ever.
            // What the tab remembers goes at the word: the check is a read that may be a while out.
            onSessionEnd: (why) => {
                // The import's own card says what comes next; a tab let go asks again.
                if (tabIsHeld()) { window.setTimeout(() => { if (liveRef.current === client) client.start(); }, LIVE_SESSION_RECHECK_MS); return; }
                apiService.tellStandingLost?.();
                rtLog(`[Live] the stream stopped for the session (${why})`);
                const check = sessionCheckRef.current;
                void (check ? check() : Promise.resolve<SessionCheckVerdict>('unknown'))
                    .catch((): SessionCheckVerdict => 'unknown')
                    .then((verdict) => {
                        if (liveRef.current !== client) return;
                        if (verdict === 'live' || (verdict === 'unknown' && !SESSION_OVER.has(why))) {
                            window.setTimeout(() => { if (liveRef.current === client) client.start(); }, LIVE_SESSION_RECHECK_MS);
                            return;
                        }
                        if (verdict === 'none' || verdict === 'unknown') apiService.endSession();
                    });
            },
            onPlatformClosed: (answer) => apiService.signalClosedAnswer(answer),
            onHealth: (status) => reportRealtimeHealth({ channel: 'org', status, organizationId: org }),
            onState: (state) => window.dispatchEvent(new CustomEvent(LIVE_STATE_EVENT, { detail: state })),
        });
        liveRef.current = client;
        liveOrgRef.current = org;
        // Each handler keeps its body and takes `{ payload }` as before; only its registration moved onto the stream.
        const live = {
            on: (event: string, handler: (message: { payload?: any }) => void) => {
                client.on(event, ((message) => {
                    window.dispatchEvent(new CustomEvent(LIVE_SIGNAL_EVENT, { detail: event }));
                    handler(message);
                }) as LiveHandler);
            },
        };

        // Optional-module handlers (warehouse, government, finances,
        // quartermaster) are attached UNCONDITIONALLY and read their flag ref at
        // EVENT time — see the guards inside each handler below.
        //
        // That rebuild was the amplification behind the forged-broadcast DoS (see
        // the settings_update handler), and it bought nothing else: the only other
        // documented reason for it, picking up registerTableHandler registrations,
        // is dead code with zero callers anywhere in the repo. Reading the ref at
        // event time gives the same "toggle takes effect without a reload" behaviour
        // for free.

            live.on('duty_update', (payload) => {
                // The payload carries no id and no name; 'board' | 'cover' }` and nothing
                // else. The board is re-read through the permission-gated 'duty' subset,
                // which every member may fetch; a `cover` signal moves only the watch
                // cover, whose reader is its own, so the board is not re-read for it. The
                // event NAME is unchanged; realtimeChannelParity pins it.
                rtLog('[Realtime] Duty Update Broadcast Received');
                const part = (payload as { payload?: { part?: unknown } } | undefined)?.payload?.part;
                if (part === 'cover') {
                    cooledRelay('relay:duty_cover', DUTY_COVER_RELAY_EVENT, null);
                    return;
                }
                callFetcher('duty');
            });
            live.on('new_request', (payload) => {
                rtLog('[Realtime] New Request Broadcast Received', payload);
                // The request's id alone rides on, BEFORE the re-read begins: the toast reads the service type and the requester
                // off a read of the request that began after the relay came (lib/requestToastReads.ts).
                const id = payload?.payload?.id;
                window.dispatchEvent(new CustomEvent('app:realtime:new-request', { detail: typeof id === 'string' ? { id } : {} }));
                // Phase 4: id-ful targeted hydration: patch the single new request in instead of refetching the list.
                if (id != null) gatedPatch('service_requests', '', id);
                else callFetcher('service_requests');
            });
            live.on('request_update', (payload) => {
                rtLog('[Realtime] Request Update Broadcast Received', payload);
                const id = payload?.payload?.requestId;
                // The request's id alone rides on, BEFORE the re-read begins: the toast reads the status off a by-id read that
                // began after the relay came (lib/requestToastReads.ts).
                window.dispatchEvent(new CustomEvent('app:realtime:request-update', { detail: typeof id === 'string' ? { requestId: id } : {} }));
                if (id != null) gatedPatch('service_requests', '', id);
                else callFetcher('service_requests');
            });
            live.on('request_delete', (payload) => {
                rtLog('[Realtime] Request Delete Broadcast Received', payload);
                const id = payload?.payload?.requestId;
                if (id != null) gatedPatch('service_requests', '', id, { deleted: true });
                else callFetcher('service_requests');
                // Id-less: a count over a cut window is behind (RequestsContext).
                window.dispatchEvent(new CustomEvent('app:realtime:request-delete'));
            });
            live.on('responder_change', (payload) => {
                // Both AuthContext (self-assignment toast) and
                // NotificationListener (client + peer-staff toasts) consume this
                // window event.
                rtLog('[Realtime] Responder Change Broadcast Received', payload);
                window.dispatchEvent(new CustomEvent('app:realtime:responder-change', { detail: payload.payload }));
                // A request's own news reaches its readers alone (lib/liveWire.ts REQUEST_ADDRESSED_EVENTS), its crew read after
                // the write: a member taken off a crew hears no request_update for it. The `unassigned` naming them is the one
                // signal that does, so their row re-reads by its id, and the gated read drops a request they no longer read.
                const change = payload?.payload as { requestId?: unknown; userId?: unknown; action?: unknown } | undefined;
                if (change?.action === 'unassigned' && change.userId === selfUserIdRef.current && typeof change.requestId === 'string') {
                    gatedPatch('service_requests', '', change.requestId);
                }
            });
            live.on('notification_update', (payload) => {
                // Persistent Notification Center. The spine's one emit per
                // notify()/resolveNotifications is id-only — `{ targetUserIds }`,
                // chunked at 200 — never a notificationId, never content. The legacy
                // scalar `{ targetUserId }` is still accepted (notificationTargetsUser).
                rtLog('[Realtime] Notification Update Broadcast Received');
                // EMIT-SIDE FILTER, then the relay cooldown — the user_update shape
                // below. The self-filter lives HERE, above cooledRelay, so the
                // 3-burst/10 s relay budget is spent only on events this tab acts on:
                // a member in chunk 5 of a 900-recipient fan-out must not be dropped
                // because chunks 1–4, which were not about them, consumed the burst.
                // PersistentNotificationsContext then refetches the self-scoped, gated
                // subset on the relayed event (keeping a defensive self check).
                //
                // COOLED, like the three relays below it. This one is on the BASE
                // channel — every member joins it — and before the filter moved up
                // the consumer's only gate was `targetUserId === me`, which the forger
                // picks: an id-less or self-addressed flood produced one subset read
                // per connected member per event. Now a self-addressed flood costs the
                // burst allowance plus one trailing re-issue, and a flood addressed to
                // anyone else — or to nobody — costs nothing.
                const targetsMe = notificationTargetsUser(payload?.payload, selfUserIdRef.current);
                if (targetsMe) cooledRelay('relay:notification', 'app:realtime:notification-update', payload.payload);
            });
            // Phase 5a-1: the alert signals below replaced the second org-wide
            // channel (`auth-alerts-{orgId}`). All are id-only signals relayed as
            // window events, and the content is fetched back through gated reads —
            // no message body ever rides the org channel. `eam_update` carries `{
            // eamId, rev }` and nothing else: anything else is dropped HERE, above
            // the relay budget, and the relay re-emits only those two fields.
            // EamProvider then re-reads `eam_live`, which answers only the viewer's
            // own recipient rows and refuses Clients. It rides the BASE channel
            // because members who receive EAMs through `user:receive:eam` alone
            // hold no staff view permission and never join the staff channel. The
            // system broadcast's fetch-back is SessionContext's
            // (user:get_system_broadcast). operation_alert rides the staff channel
            // below (its fetch-back is operations:view-gated).
            live.on('eam_update', (payload) => {
                rtLog('[Realtime] EAM Update Broadcast Received');
                const signal = eamUpdateSignalOf(payload?.payload);
                if (signal) cooledRelay('relay:eam', EAM_RELAY_EVENT, signal);
            });
            live.on('system_broadcast_update', (payload) => {
                rtLog('[Realtime] System Broadcast Update Received');
                cooledRelay('relay:system_broadcast', 'app:realtime:system-broadcast', payload.payload);
            });
            live.on('user_update', (payload) => {
                rtLog('[Realtime] User Update Broadcast Received');
                // Phase 4 id-ful hydration: a single-user edit carries { userId } —
                // patch just that roster row (by-id fetch + LWW upsert into allUsers)
                // instead of re-downloading the whole 'main' bundle on every client.
                // Bulk / id-less broadcasts ({ bulk:true } or {}) still full-refetch.
                //
                // The by-id patch resolves through the `user_detail` subset, which the
                // server allows for SELF or a staff view perm and 403s otherwise. A 403
                // is not benign here: apiService re-throws it, patchEntityById's catch
                // refetches the parent, and 'users' has no branch in fetchDataSubset, so
                // it falls through to a FULL initial-state download. That turned one
                // admin editing one profile into a whole-bundle refetch for every
                // logged-in Client in the org. Mirror the server's rule instead of
                // discovering it via the error path — a non-staff viewer holds nobody
                // else's row, so there is nothing for them to patch.
                const p = payload?.payload as { userId?: number; bulk?: boolean; deleted?: boolean; userIds?: unknown; self?: boolean } | undefined;
                // Two forms that move only the named members' OWN permissions (an office grant), never a roster row, so
                // nobody refetches `main` for them; `{ userIds }` (a chunk of ≤ 100 named members, no `bulk`) and `{ self;
                // every tab re-reads itself, the office policy or Government's switch moved). Only the members named (or,
                // for `self`, each tab) read themselves again, below.
                const namedChunk = !p?.bulk && Array.isArray(p?.userIds)
                    ? (p.userIds as unknown[]).slice(0, 100).filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
                    : null;
                const selfOnly = !p?.bulk && p?.self === true;
                if (namedChunk || selfOnly) {
                    if (namedChunk) for (const id of namedChunk) notifyMemberWatchers(id);
                    // `self` names nobody: whatever an open Manage tab shows coming from offices may have moved.
                    if (selfOnly) notifyOfficeGrantWatchers();
                    const me = selfUserIdRef.current;
                    if (selfOnly || (me != null && namedChunk?.includes(me))) {
                        cooledRelay('relay:user', 'app:realtime:user-update', me != null ? { userId: me } : {});
                    }
                    return;
                }
                // Read the perm SET directly rather than via hasViewPerm: that helper
                // short-circuits true for `isPrivilegedViewer`, which SessionContext
                // derives from `role === Admin` — and role is name-inferred, so a
                // permission-less custom role called "Commander" would pass it and walk
                // straight into the 403 this check exists to avoid.
                const mayReadRosterRow = p?.userId != null
                    && (p.userId === selfUserIdRef.current
                        || STAFF_VIEW_PERMS.some(perm => viewPermissionsRef.current.has(perm)));
                if (p?.userId != null && !p.bulk) {
                    if (mayReadRosterRow) gatedPatch('users', '', p.userId, p.deleted ? { deleted: true } : undefined);
                    // An open record naming this member reads itself again (its own read is gated
                    // on the server; a departed member answers the one 404 there).
                    notifyMemberWatchers(p.userId);
                } else {
                    // Every tab of the org hears this at once; the read waits out its spread (the whole.
                    spreadFetch('main');
                    // Fold 2: a bulk rank / unit / role change names nobody; an open record
                    // re-reads once the refetched roster shows its member's row moved.
                    notifyBulkWatchers();
                    notifyOfficeGrantWatchers();
                    // A bulk award names its members (lib/db/system.ts bulkUserUpdate, ≤ 100 ids): an
                    // award is not on the roster row, so those records re-read by id.
                    if (Array.isArray(p?.userIds)) {
                        for (const id of p.userIds.slice(0, 100)) notifyMemberWatchers(id);
                    }
                }
                // The lite roster query in `main` doesn't carry the heavy nested
                // arrays (certifications, commendations, limitingMarkers,
                // conductRecord). When the broadcast targets a specific user, dispatch
                // a window event so AuthContext can re-hydrate currentUser's heavy
                // fields if it's about them. EMIT-SIDE FILTER, then the relay
                // cooldown. AuthContext only acts on this when it is about the
                // signed-in user, so relaying every roster edit to every tab was work
                // nobody needed — and an id-less payload (which no legitimate emitter
                // sends for this relay) passed straight through. Filtering here is
                // what makes the coalescing below lossless: what survives is only
                // events this tab would have acted on.
                const targetsMe = p?.userId == null || p.userId === selfUserIdRef.current;
                if (targetsMe) cooledRelay('relay:user', 'app:realtime:user-update', payload.payload);
            });
            live.on('announcement_update', () => {
                rtLog('[Realtime] Announcement Update Broadcast Received');
                callFetcher('announcements');
            });
            live.on('external_tools_update', () => {
                rtLog('[Realtime] External links Update Broadcast Received');
                callFetcher('external_tools');
            });
            live.on('academy_catalogue_update', () => {
                rtLog('[Realtime] Academy Catalogue Update Broadcast Received');
                // Names nothing. The word alone reaches the open Learning, Catalogue and course page, which read again through
                // their own gated subsets (components/views/academy/shell/academyShellModel.ts ACADEMY_CATALOGUE_EVENT).
                cooledRelay('relay:academy-catalogue', 'app:realtime:academy-catalogue', {}, {});
            });
            live.on('reference_update', () => {
                rtLog('[Realtime] Reference Update Broadcast Received');
                // Id-less by design: re-read 'main' through the permission-gated path rather than trusting anything on a
                // public channel. The whole `main` (a list moved, and a rank or unit rides every roster row as an embed),
                // after the herd's spread.
                spreadFetch('main');
                // A standing LiveKit net's name / order / create / delete and a unit's rename
                // all arrive here (they change radio_channels / units), and the nets editor
                // shows them too. comms:manage-gated (radio:manage its alias, through the ladder
                // hasViewPerm reads), and DataContext drops it unless an editor is on screen, so
                // nobody else pays for it.
                gatedFetch('comms_nets', 'comms:manage');
                // The dock re-reads the nets it may join (`voice_nets`, self-scoped) on the same signal;
                // only while voice is on or the dock is open (RadioContext). Id-less, and through the
                // relay budget like every other window relay.
                cooledRelay('relay:reference', 'app:realtime:reference-update', undefined);
            });
            live.on('settings_update', () => {
                rtLog('[Realtime] Settings Update Broadcast Received');
                // Routed through callFetcher, NOT fetcherRef directly.
                //
                // This handler and features_update below are the two an
                // unauthenticated party can actually forge — the anon key and the
                // org UUID are both served unauthenticated, and these channels are
                // public topics. Calling fetcherRef.current('main') directly walked
                // straight past the cooldown that exists for exactly this event:
                // callFetcher was described as "the single choke point every
                // broadcast handler routes here", and these two did not route there.
                // Bounded only by DataContext's 2s dedupe, a forged loop still cost
                // ~30 heavyweight 'main' reads per minute per connected member.
                //
                // 'main' covers the settings rows — there is no separate 'settings'
                // subset — and no channel rebuild is needed any more, because the
                // optional-module handlers are attached unconditionally and read
                // their flag ref at EVENT time.
                //
                // `main`'s config part (the settings and the org's switches, no roster and no lists; a settings save moves
                // neither), after the herd's spread. The saving tab's own read is its save's, forced and immediate.
                spreadFetch('main', 'config');
                // NO REBUILD. The four optional-module handler blocks are now
                // attached unconditionally and read their flag ref at EVENT time, so
                // a toggle takes effect without re-creating the channels.
                //
                // The rebuild this replaces was the amplification behind the forged-
                // broadcast DoS: while the org channels were public Supabase channels,
                // settings_update was publishable by anyone holding the key and the org
                // UUID, and each forged event tore down BOTH channels; the rebuild's SUBSCRIBED
                // handler then saw wasDisconnected and fired four more subset fetches
                // on separate dedupe keys — ~120 /api/query calls per minute per
                // connected member, plus a realtime BLACKOUT during every teardown.
            });
            live.on('features_update', () => {
                // Optional-feature toggle (Marketplace, Finances, Warehouse,
                // Quartermaster, etc.). The server emits this from
                // updateOrgFeatures() in lib/db/organizations.ts. Without this
                // handler, the originating tab relied solely on the post-RPC
                // .then(() => fetchDataSubset('main')) chain — which can be
                // silently swallowed by the 2-second dedupe window if anything
                // else fetched 'main' recently (tab-focus resync, etc.).
                //
                // We also rebuild the channel because some feature flags
                // (warehouse, governments) gate which conditional .on(...)
                // handlers were attached at channel-build time. Without the
                // rebuild, enabling Warehouse from this view wouldn't wire up
                // its broadcast listeners until the next reload.
                rtLog('[Realtime] Features Update Broadcast Received');
                // Same routing as settings_update above — through the cooldown, not around it.
                spreadFetch('main', 'config');
            });

        // --- THE STAFF SIGNALS ---
        // Staff-domain events reach only a staff member's stream: the SERVER decides (lib/live/hub.ts, joinsStaffChannel in
        // lib/liveWire.ts: a staff join permission, never the system Client role id, never the derived tier) and re-judges on
        // every cut signal and at the minute pass, so a Client's stream never carries one and no browser code decides staff.
        // These handlers are registered for everyone; a stream that is not staff simply never fires them. Event routing
        // MUST match STAFF_EVENTS / STAFF_EVENT_PREFIXES in lib/db/common.ts.
        //
        // SECURITY. The browser holds no Supabase key and joins no channel: only the
        // server publishes (broadcastToOrg, lib/db/realtimePublish.ts) and only to the
        // streams it admitted, the staff events to staff streams alone. Every payload
        // stays id-only, and every payload is still treated as untrusted.
        //
        // The invariant: NO handler below may mutate DOMAIN/ENTITY state from payload
        // CONTENTS. A payload may only
        //   (a) dispatch a permission-gated refetch/patch keyed by the id, or
        //   (b) relay a window event for a TRANSIENT side-effect (toast, sound).
        // A `deleted:true` flag is a hint that something changed, not an instruction to
        // delete — patchEntityById (contexts/DataContext.tsx) deliberately falls through
        // to a confirming server read rather than acting on it, because acting on it
        // made a forged `user_update {deleted:true}` remove a member from every
        // client's state.
        //
        // Carve-out (b) is real and deliberately narrow: new_request, request_update,
        // responder_change and bulletin_update are relayed verbatim and their consumers
        // (e.g. SessionContext's toast + sound) read fields straight off the payload
        // without a fetch-back. That is why those payloads are restricted to id-only or
        // non-sensitive scalars — the worst a forged one can do is raise a bogus toast.
        // Anything that would need clearance-gated content must go through (a).
        {
                live.on('operation_update', (payload) => {
                    rtLog('[Realtime] Operation Update Broadcast Received', payload);
                    // Phase 4: patch the single operation by id (operation_update
                    // always carries operationId — own-org + joint-allied paths).
                    // getOperationById replicates the clearance/joint visibility, so
                    // an uncleared viewer's by-id fetch returns null → row removed.
                    const id = payload?.payload?.operationId;
                    if (id != null) gatedPatch('operations', 'operations:view', id);
                    else gatedFetch('operations', 'operations:view');
                    // OperationDetailView holds its own per-op `fullDetails` state
                    // (boardElements, phases, tasks, command nodes, logistics, AAR)
                    // populated by `operation:get_details` — none of which live on
                    // the operations subset above. Without this signal, those
                    // sub-resources stay stale on remote edits until the local user
                    // makes their own edit.
                    // COOLED: the patch half of this handler is already bounded by
                    // gatedPatch above, and this limb was not — so the same forged
                    // event still fired `operation:get_details`, the heaviest read in
                    // the app (board, phases, tasks, command nodes, logistics, AAR),
                    // once per viewer with no ceiling.
                    // Rebuilt from the id alone, and the coalesced trailing relay names no operation: a page open on one
                    // whose signal the burst suppressed hears that one as its own (heardByOperation).
                    cooledRelay('relay:operation_detail', 'app:realtime:operation-detail-refresh', typeof id === 'string' ? { operationId: id } : {}, {});
                });
                live.on('operation_templates_changed', () => {
                    rtLog('[Realtime] Operation Templates Broadcast Received');
                    gatedFetch('operations', 'operations:view');
                });
                // Phase 5a-1 id-only alert signal — fetch-back is
                // operations:view-gated (operation:get_alert), hence staff-channel.
                live.on('operation_alert', (payload) => {
                    rtLog('[Realtime] Operation Alert Broadcast Received');
                    // BOUNDED: every relayed id is one `operation:get_alert` (the gate: operations:view and the operation's
                    // own rule) per staff viewer. Each alert is its own message, so distinct ids queue (alertQueueRef) where
                    // a coalesced relay would show the last and lose the rest. The id alone rides; one that names no alert
                    // is nothing to read and spends nothing.
                    const alertId: unknown = payload?.payload?.alertId;
                    if (typeof alertId !== 'string' || alertId.length === 0 || alertId.length > 64) return;
                    alertQueueRef.current.push(alertId, () => {
                        window.dispatchEvent(new CustomEvent('app:realtime:operation-alert', { detail: { alertId } }));
                    });
                });
                // Intelligence's two events, id-only (lib/intelRealtime.ts). A viewer who cannot read Intelligence hears
                // nothing. Each is relayed to the open screens REBUILT from its id (and a bulletin's kind) alone, never the
                // payload, COOLED on one key per event whatever the id (a burst coalesces into one id-less relay, so a flood
                // that rotates ids buys no extra re-reads), and the live bulletins ('intel': the bell, the toast) re-read. The
                // gate is the viewer's PERMISSION set alone (readsIntel), never the privileged-viewer shortcut: that flag is set
                // from the derived Admin tier, which is admin:access, and admin:access reads no Intelligence.
                live.on('intel_update', (payload) => {
                    rtLog('[Realtime] Intel Update Broadcast Received');
                    if (!readsIntel()) return;
                    // The `intel` slice is the live bulletins alone, and every writer that moves one sends bulletin_update
                    // itself (raise, renew, end, delete, the expiry sweep, a feed pull's new bulletins; the purge keeps
                    // bulletins): a record, subject or advisory change moves none of them.
                    cooledRelay(INTEL_RELAY_KEY, INTEL_UPDATE_EVENT, intelUpdateDetail(payload?.payload), INTEL_COALESCED);
                });
                live.on('bulletin_update', (payload) => {
                    rtLog('[Realtime] Bulletin Update Broadcast Received');
                    if (!readsIntel()) return;
                    callFetcher('intel');
                    // The new-bulletin toast reads the kind and id off this relay (NotificationListener); nothing else rides.
                    cooledRelay(BULLETIN_RELAY_KEY, BULLETIN_UPDATE_EVENT, bulletinUpdateDetail(payload?.payload), BULLETIN_COALESCED);
                });
                live.on('hr_update', (payload) => {
                    rtLog('[Realtime] HR Update Broadcast Received');
                    // Phase 4 discriminated id-only payloads — one key per HR slice, each optionally + deleted:true.
                    // Id-less (bulk purge fallback) → full gated hr refetch. The HR tables left the postgres_changes table
                    // list, so these broadcasts are the SOLE realtime path for HR. An application is a case and never
                    // rides by id (v15's `{ applicationId }` and its by-id read retired), nor does an interview (v15's `{
                    // interviewId }` and hr_interview_detail retired); either change is `{ kind }`, the refetch.
                    const p = (payload?.payload || {}) as {
                        jobId?: string;
                        transferId?: string; templateId?: number; positionId?: number;
                        deleted?: boolean;
                    };
                    const opts = p.deleted ? { deleted: true } : undefined;
                    if (p.jobId != null) gatedPatch('hr_jobs', 'hr:view', p.jobId, opts);
                    else if (p.transferId != null) gatedPatch('hr_transfers', 'hr:view', p.transferId, opts);
                    else if (p.templateId != null) gatedPatch('hr_templates', 'hr:view', p.templateId, opts);
                    else if (p.positionId != null) gatedPatch('hr_positions', 'hr:view', p.positionId, opts);
                    else if (hrReadOnSignal(payload?.payload)) gatedFetch('hr', 'hr:view');
                    // The open People Ops pages hear `{ kind, id? }` here and re-read their own slice through the gated
                    // reads. COOLED on ONE key whatever the kind, rebuilt from the kind and id alone
                    // (lib/peopleOpsRealtime.ts), never the payload; the coalesced trailing relay carries neither. Only the
                    // readers of the casework or of ban appeals hear it (their permission set: no privileged shortcut).
                    const held = [...viewPermissionsRef.current];
                    if (!PEOPLE_OPS_RELAY_PERMS.some((perm) => permissionSatisfied(held, perm))) return;
                    cooledRelay(PEOPLE_OPS_RELAY_KEY, PEOPLE_OPS_UPDATE_EVENT, peopleOpsUpdateDetail(payload?.payload), PEOPLE_OPS_COALESCED);
                });
                // `{ part: 'tree' | 'page' | 'home' }`, id-less (lib/wikiRealtime.ts). Every part moves a field of the tree (its
                // shape, a row's updatedAt and excerpt, the flagged dot), so the tree re-reads (only once it has been read); the
                // open page and the home hear the part and re-read their own subsets. COOLED on ONE key, rebuilt from the part
                // alone (never the payload), the trailing relay part-less; only for a wiki:view holder.
                live.on('wiki_update', (payload) => {
                    rtLog('[Realtime] Wiki Update Broadcast Received');
                    if (!hasViewPerm('wiki:view')) return;
                    gatedFetch('wiki', 'wiki:view');
                    cooledRelay(WIKI_RELAY_KEY, WIKI_UPDATE_EVENT, wikiUpdateDetail(payload?.payload), WIKI_COALESCED);
                });
                live.on('fleet_update', (payload) => {
                    rtLog('[Realtime] Fleet Update Broadcast Received');
                    // Phase 4 discriminated payloads: { userShipId(,deleted) } →
                    // patch one hangar ship (+ its nested copies in group cards);
                    // { groupId } → re-fetch that one group WITH its assignedShips
                    // (assign/unassign/reorder-ships mutate only the junction
                    // table — the group is the id-ful unit); { bulk:true } or {}
                    // (multi-row ops, group delete with reparenting) → full fleet
                    // refetch. Fleet has NO postgres_changes fallback.
                    const p = (payload?.payload || {}) as { userShipId?: number; groupId?: number; bulk?: boolean; deleted?: boolean };
                    // { diagramId } is a drawn diagram's change; its pages read their own subsets on the relay, so it never
                    // refetches the legacy bundle. Only a well-formed id rides on (never anything else of the payload).
                    const rawDiagramId = (p as { diagramId?: unknown }).diagramId;
                    const diagramId = typeof rawDiagramId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawDiagramId) ? rawDiagramId.toLowerCase() : null;
                    if (p.userShipId != null && !p.bulk) gatedPatch('user_ships', 'fleet:view', p.userShipId, p.deleted ? { deleted: true } : undefined);
                    else if (p.groupId != null && !p.bulk) gatedPatch('fleet_groups', 'fleet:view', p.groupId, p.deleted ? { deleted: true } : undefined);
                    else if (diagramId === null) gatedFetch('fleet', 'fleet:view');
                    // The Fleet pages (My hangar, a hull's record) read their own subsets; they hear the change here and read
                    // again through the gated path. COOLED, and rebuilt from the ids alone (never the payload).
                    const ids = {
                        ...(typeof p.userShipId === 'number' ? { userShipId: p.userShipId } : {}),
                        ...(typeof p.groupId === 'number' ? { groupId: p.groupId } : {}),
                        ...(typeof (p as { berthId?: unknown }).berthId === 'number' ? { berthId: (p as { berthId: number }).berthId } : {}),
                        ...(diagramId !== null ? { diagramId } : {}),
                    };
                    // The coalesced trailing relay names nothing: every Fleet page open on a suppressed id hears it.
                    cooledRelay('relay:fleet', 'app:realtime:fleet-update', ids, {});
                });
                live.on('alliance_update', (payload) => {
                    rtLog('[Realtime] Alliance Update Broadcast Received');
                    // The v16 screens' strict reads (Relations, a request) read again on the relay, with the signal's kind word
                    // and nothing else of it; the coalesced trailing call names no kind (every read hears it). The v15 bundle's
                    // patch and refetch are retired with it; the relay is all this does.
                    const kind = (payload?.payload as { kind?: unknown } | undefined)?.kind;
                    cooledRelay('relay:alliances', 'app:realtime:alliances-update', typeof kind === 'string' && kind.length <= 16 ? { kind } : {}, {});
                });
                live.on('diplomacy_update', (payload) => {
                    rtLog('[Realtime] Diplomacy Update Broadcast Received');
                    // The kind word alone to the v16 screens (the inbox, a conversation, the partner record's bands).
                    const kind = (payload?.payload as { kind?: unknown } | undefined)?.kind;
                    cooledRelay('relay:alliances', 'app:realtime:alliances-update', typeof kind === 'string' && kind.length <= 16 ? { kind } : {}, {});
                });
                live.on('academy_update', () => {
                    rtLog('[Realtime] Academy Update Broadcast Received');
                    // Id-only signal, never row content. Both v15 bundles are retired: the word alone reaches the shell,
                    // which re-reads its in-review count through the gated `academy_courses`
                    // (components/views/academy/shell/academyShellModel.ts ACADEMY_UPDATE_EVENT).
                    cooledRelay('relay:academy', 'app:realtime:academy-update', {}, {});
                });
                live.on('places_update', () => {
                    rtLog('[Realtime] Places Update Broadcast Received');
                    // Places are org-level, so this handler checks NO module flag — a
                    // Warehouse-only org and a QM-only org both keep live places. The
                    // payload's placeId is ignored: there is no by-id place read, so the
                    // list (with its usage counts) is refetched through the
                    // org:places:view-gated `places` subset — lazy, so only once a place
                    // surface has loaded it.
                    gatedFetch('places', 'org:places:view');
                });
                live.on('comms_update', () => {
                    rtLog('[Realtime] Comms Update Broadcast Received');
                    // The payload's netKey is ignored — there is no by-id net read, so the
                    // editor's list is re-read through the comms:manage-gated `comms_nets`
                    // subset. DataContext runs it only while a nets editor is on screen.
                    gatedFetch('comms_nets', 'comms:manage');
                });
                live.on('blueprint_update', () => {
                    rtLog('[Realtime] Blueprint Update Broadcast Received');
                    // The payload's id is ignored — the open Blueprints page (and the Logistics hub's craft panels)
                    // re-read their lists through blueprint:list_*, which scope every row to the viewer.
                    if (!hasViewPerm('blueprint:view')) return;
                    cooledRelay('relay:blueprints', 'app:realtime:blueprints-refresh', undefined);
                });
                live.on('event_update', (payload) => {
                    rtLog('[Realtime] Event Update Broadcast Received');
                    // v16 Events: the open Events tab and calendar re-read on every signal; an event's page only on its own id
                    // (a well-formed one rides on, lower-cased, nothing else of the payload). Each read goes through the
                    // operations:view-gated `events` / `event_detail` subsets, which apply the read rule. The coalesced
                    // trailing call names no event, so every list and page hears it.
                    if (!hasViewPerm('operations:view')) return;
                    const rawEventId = (payload?.payload as { eventId?: unknown } | undefined)?.eventId;
                    const eventId = typeof rawEventId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawEventId) ? rawEventId.toLowerCase() : null;
                    cooledRelay('relay:events', 'app:realtime:event-refresh', eventId !== null ? { eventId } : {}, {});
                });
        }

        {
                live.on('warehouse:catalog_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!warehouseEnabledRef.current) return;
                    rtLog('[Realtime] Warehouse Catalog Update Broadcast Received');
                    // Phase 4: { catalogId } → patch one row; { bulk:true } (import)
                    // → full warehouse refetch. The patch's by-id fetch returns
                    // null for a deleted/archived row → client removes it.
                    const p = (payload?.payload || {}) as { catalogId?: number; bulk?: boolean };
                    if (p.catalogId != null && !p.bulk) gatedPatch('warehouse_catalog', 'warehouse:view', p.catalogId);
                    else gatedFetch('warehouse', 'warehouse:view');
                });
                live.on('warehouse:stock_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!warehouseEnabledRef.current) return;
                    rtLog('[Realtime] Warehouse Stock Update Broadcast Received');
                    // { stockId } → patch one row; empty {} (transfer touches many)
                    // → full warehouse refetch.
                    const p = (payload?.payload || {}) as { stockId?: number };
                    if (p.stockId != null) gatedPatch('warehouse_stock', 'warehouse:view', p.stockId);
                    else gatedFetch('warehouse', 'warehouse:view');
                });
                live.on('warehouse:request_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!warehouseEnabledRef.current) return;
                    rtLog('[Realtime] Warehouse Request Update Broadcast Received');
                    // deleted:true rides the stock-delete cascade (requests
                    // hard-deleted alongside their stock row). It is a HINT: the
                    // patcher still makes the permission-gated by-id read and removes
                    // only because that read comes back empty — these rows really are
                    // hard-deleted, so it does.
                    const p = (payload?.payload || {}) as { requestId?: string; deleted?: boolean };
                    if (p.requestId != null) gatedPatch('warehouse_requests', 'warehouse:view', p.requestId, p.deleted ? { deleted: true } : undefined);
                    else gatedFetch('warehouse', 'warehouse:view');
                });
        }
        {
                live.on('government_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!governmentsEnabledRef.current) return;
                    rtLog('[Realtime] Government Update Broadcast Received');
                    gatedFetch('government', 'gov:view');
                    // The open Government page hears the change here and re-reads its own slice through the gated path.
                    // COOLED on ONE key whatever the kind (a kind-rotating flood buys no extra relays), rebuilt from the
                    // kind and id alone (lib/governmentRealtime.ts), never the payload, and the coalesced trailing relay
                    // carries neither; a viewer who cannot read the module hears nothing.
                    if (!hasViewPerm('gov:view')) return;
                    cooledRelay(GOVERNMENT_RELAY_KEY, GOVERNMENT_UPDATE_EVENT, governmentUpdateDetail(payload?.payload), GOVERNMENT_COALESCED);
                });
        }
        {
            // These listeners replace FinancesView's former self-managed
            // subscription (which triple-RPC'd a full overview/accounts/ledger
            // refresh per event — the N+1 amplification Phase 4 removes — and
            // collided with the singleton channel of the same name).
                live.on('finances:account_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!financesEnabledRef.current) return;
                    rtLog('[Realtime] Finances Account Update Broadcast Received');
                    // { accountId } → patch one account row. Archive is a SOFT
                    // is_active=false update: the by-id fetch still returns the
                    // row (it stays listed). No overview is read again (16.0.6):
                    // the Treasury's figures are its position read, which re-reads
                    // once the bundle's patches settle (FinancesView).
                    const p = (payload?.payload || {}) as { accountId?: number };
                    if (p.accountId != null) gatedPatch('treasury_accounts', 'finance:view', p.accountId);
                    else gatedFetch('finances', 'finance:view');
                });
                live.on('finances:ledger_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!financesEnabledRef.current) return;
                    rtLog('[Realtime] Finances Ledger Update Broadcast Received');
                    // { entryId } → patch one ledger row. No overview is read
                    // again (16.0.6): the recent entries are the patched ledger's
                    // newest (TreasuryPage), and the figures the position read,
                    // which re-reads once the bundle's patches settle.
                    const p = (payload?.payload || {}) as { entryId?: string };
                    if (p.entryId != null) gatedPatch('treasury_ledger', 'finance:view', p.entryId);
                    else gatedFetch('finances', 'finance:view');
                });
                live.on('finances:ready_update', () => {
                    if (!financesEnabledRef.current) return;
                    rtLog('[Realtime] Finances Ready To Settle Broadcast Received');
                    // {} → a take or cost landed on a concluded op: the ready-to-settle list (finance:manage's
                    // slice of the finances bundle) may have gained or changed a row. Only that slice is read
                    // again (`finances_ready`, 16.0.6), never the whole bundle. Nobody else refetches.
                    gatedFetch('finances_ready', 'finance:manage');
                });
                live.on('finances:checks_update', () => {
                    if (!financesEnabledRef.current) return;
                    rtLog('[Realtime] Finances Checks Update Broadcast Received');
                    // { statementId } | { accountId } → a statement filed or closed, a drift fault seen, cleared or
                    // repaired. The id is ignored: the Treasury re-reads `finance_checks` (finance:view), which
                    // scopes every figure, so a forged id costs one cooled read at most.
                    if (!hasViewPerm('finance:view')) return;
                    cooledRelay('relay:finance-checks', FINANCE_CHECKS_RELAY_EVENT, undefined);
                });
        }
        {
            // These listeners replace QuartermasterView's former self-managed
            // subscription. The paginated armory inventory is NOT a context
            // slice — QmArmoryTab self-fetches and re-pulls on the window
            // event dispatched below.
                live.on('qm:catalog_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!quartermasterEnabledRef.current) return;
                    rtLog('[Realtime] QM Catalog Update Broadcast Received');
                    // { catalogId } → patch one row (delete → by-id fetch
                    // returns null → row removed). The source='custom' guard in
                    // the by-id fetcher keeps platform-global rows out.
                    const p = (payload?.payload || {}) as { catalogId?: number };
                    if (p.catalogId != null) gatedPatch('qm_catalog', 'qm:view', p.catalogId);
                    else gatedFetch('quartermaster', 'qm:view');
                });
                live.on('qm:location_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!quartermasterEnabledRef.current) return;
                    rtLog('[Realtime] QM Location Update Broadcast Received');
                    const p = (payload?.payload || {}) as { locationId?: number };
                    if (p.locationId != null) gatedPatch('qm_location', 'qm:view', p.locationId);
                    else gatedFetch('quartermaster', 'qm:view');
                });
                live.on('qm:inventory_update', () => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!quartermasterEnabledRef.current) return;
                    rtLog('[Realtime] QM Inventory Update Broadcast Received');
                    // Inventory is paginated/filter-scoped in QmArmoryTab with
                    // server-side qty aggregation — signal it to re-pull, and
                    // recompute the derived overview/low-stock slices.
                    cooledRelay('relay:qm_armory', 'app:realtime:qm-armory-refresh', undefined);
                    gatedFetch('qm_stock_health', 'qm:view');
                });
                live.on('qm:issuance_update', (payload) => {
                    // Module may have been switched OFF since this handler was attached.
                    if (!quartermasterEnabledRef.current) return;
                    rtLog('[Realtime] QM Issuance Update Broadcast Received');
                    // { issuanceId } → patch one issuance (null-guarded: requestIssuance emits data?.id).
                    // Member records are a server-grouped derived slice and the qty aggregates moved →
                    // refetch those; the issuance list and its by-id patch are qm:manage now, and the
                    // per-member board (qm_member_records) is gone.
                    const p = (payload?.payload || {}) as { issuanceId?: number };
                    if (p.issuanceId != null) {
                        gatedPatch('qm_issuance', 'qm:manage', p.issuanceId);
                    } else {
                        gatedFetch('qm_issuances', 'qm:manage');
                    }
                    cooledRelay('relay:qm_armory', 'app:realtime:qm-armory-refresh', undefined);
                    gatedFetch('qm_stock_health', 'qm:view');
                });
                // 'qm:reset' is gone with the stores reset it announced.
        }

        // No postgres_changes listener: the stream carries only what broadcastToOrg hands the hub, so a table's change
        // reaches a tab only through its writer's id-ful broadcast.
        client.start(opts);
    }, [callFetcher, spreadFetch, gatedFetch, gatedPatch, cooledRelay, notifyMemberWatchers, notifyBulkWatchers, notifyOfficeGrantWatchers, hasViewPerm, readsIntel, resyncHotSubsets, resyncStaffSubsets, readReturnHot, hrReadOnSignal]);

    // The provider leaving closes the stream for good (a remount opens it again through notifyDbConnected).
    useEffect(() => () => {
        liveRef.current?.stop();
        liveRef.current = null;
        liveOrgRef.current = null;
    }, []);

    // Tab-visibility resync: a tab that comes back after more than 30 s away (a suspended tab, a sleeping laptop) re-reads
    // the hot subsets unless its stream held the whole time (returnHeld): then every signal sent meanwhile reached it and was
    // read, and it is as current as a tab that never hid. A stream closed while hidden (5 minutes, lib/liveClient.ts) reads
    // once, through its reopen's recovery (takeReturnRead), never here as well. A stream that dropped, went degraded,
    // stalled a heartbeat and a margin, or owes a recovery, and a read that failed or is still owed (a retry, a trailing
    // cooldown call, a hot subset whose last read failed and none has landed since, whenever it failed), reads as before:
    // late, never frozen.
    const [initialVisibleAt] = useState(() => Date.now());
    const lastVisibleAtRef = useRef<number>(initialVisibleAt);
    const returnHeld = useCallback((hiddenAtMs: number): boolean => {
        if (liveRef.current?.heldSince(hiddenAtMs) !== true) return false;
        if (readFailedAtRef.current >= hiddenAtMs) return false;
        if (RETURN_HOT_SUBSETS.some((subset) => unansweredReadsRef.current.has(canonicalSubset(subset)))) return false;
        if (readRetriesRef.current.waiting().length > 0) return false;
        // A herd read still waiting out its spread is a read owed, like a trailing call.
        if (spreadRef.current.size > 0) return false;
        return [cooldownRef, patchCooldownRef, relayCooldownRef].every((ref) => ref.current.pending().length === 0);
    }, []);
    useEffect(() => {
        const RESYNC_THRESHOLD_MS = 30_000;
        const onVisibility = () => {
            if (document.visibilityState !== 'visible') {
                lastVisibleAtRef.current = Date.now();
                return;
            }
            const hiddenAtMs = lastVisibleAtRef.current;
            const awayMs = Date.now() - hiddenAtMs;
            lastVisibleAtRef.current = Date.now();
            if (awayMs < RESYNC_THRESHOLD_MS) return;
            // Logged out / pre-auth (no org): there is nothing to resync and the
            // refetches would just 403. Gate on org, matching the sibling idle-tab
            // rebuild effect below (which already checks orgIdRef.current).
            if (!orgIdRef.current) return;
            if (returnHeld(hiddenAtMs)) {
                rtLog(`[DataCore] Tab visible after ${Math.round(awayMs / 1000)}s; the stream held, nothing to resync.`);
                return;
            }
            // The stream closed while hidden (5 minutes) and reopens now; its recovery reads the hot subsets once `ready`
            // comes (a read before then could miss a write), so this return leaves its read to it. A reopen that fails or goes
            // degraded first reads once in its place (onReturnRead).
            if (liveRef.current?.takeReturnRead() === true) {
                rtLog(`[DataCore] Tab visible after ${Math.round(awayMs / 1000)}s; the reopening stream's recovery reads.`);
                return;
            }
            rtLog(`[DataCore] Tab visible after ${Math.round(awayMs / 1000)}s, resyncing hot subsets.`);
            // Same set, behind the same gates, as the realtime reconnect path (resyncHotSubsets).
            readReturnHot();
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [readReturnHot, returnHeld]);

    const registerFetchDataSubset = useCallback((fn: FetchDataSubset | null) => {
        fetcherRef.current = fn;
    }, []);

    const registerEntityPatcher = useCallback((fn: EntityPatcher | null) => {
        entityPatcherRef.current = fn;
    }, []);

    const registerFeatureFlags = useCallback((flags: DataCoreFeatureFlags) => {
        warehouseEnabledRef.current = flags.warehouseEnabled;
        governmentsEnabledRef.current = flags.governmentsEnabled;
        financesEnabledRef.current = flags.financesEnabled;
        quartermasterEnabledRef.current = flags.quartermasterEnabled;
    }, []);

    const registerViewPermissions = useCallback((perms: string[], isPrivileged: boolean, selfUserId?: number | null) => {
        viewPermissionsRef.current = new Set(perms || []);
        isPrivilegedViewerRef.current = !!isPrivileged;
        selfUserIdRef.current = typeof selfUserId === 'number' ? selfUserId : null;
        // No stream rebuild: the server re-judges the stream's staff verdict on every permission change (the cut door) and
        // at the minute pass, so a promotion or a move onto the Client role reaches the stream without the browser.
    }, []);
    const registerSessionCheck = useCallback((fn: (() => Promise<SessionCheckVerdict>) | null) => {
        sessionCheckRef.current = fn;
    }, []);

    const registerSubsetFetcher = useCallback((subset: string, fetcher: FetchDataSubset) => {
        subsetFetchersRef.current.set(subset, fetcher);
        return () => {
            // Guard against the unregister fn firing after the same subset
            // re-registered (rare, but possible during HMR / strict-mode double-mount).
            const current = subsetFetchersRef.current.get(subset);
            if (current === fetcher) subsetFetchersRef.current.delete(subset);
        };
    }, []);

    const registerSliceSetter = useCallback((key: string, setter: SliceSetter) => {
        sliceSettersRef.current.set(key, setter);
        return () => {
            const current = sliceSettersRef.current.get(key);
            if (current === setter) sliceSettersRef.current.delete(key);
        };
    }, []);

    const applyStateData = useCallback((data: any) => {
        if (!data) return;
        for (const setter of sliceSettersRef.current.values()) {
            try { setter(data); }
            catch (e) { console.error('[DataCore] slice setter threw', e); }
        }
    }, []);

    // All fields are stable useCallback refs, so this memo holds a constant identity
    // for the provider's lifetime — DataCoreProvider re-renders no longer propagate a
    // new value to the 15 domain providers + DataProvider + SessionProvider.
    const value = useMemo<DataCoreContextValue>(() => ({
        rpcAction,
        simpleAction,
        notifyDbConnected,
        registerFetchDataSubset,
        registerEntityPatcher,
        registerFeatureFlags,
        registerViewPermissions,
        registerSubsetFetcher,
        registerSliceSetter,
        applyStateData,
        registerSessionCheck,
        realtimeRefetch,
        retryRead,
        readLanded,
        watchMember,
        touchMember,
        watchOfficeGrants,
        watchPeopleOps,
    }), [
        rpcAction, simpleAction, notifyDbConnected, registerFetchDataSubset,
        registerEntityPatcher, registerFeatureFlags, registerViewPermissions,
        registerSubsetFetcher, registerSliceSetter, applyStateData, registerSessionCheck,
        realtimeRefetch, retryRead, readLanded, watchMember, touchMember, watchOfficeGrants, watchPeopleOps,
    ]);

    return <DataCoreContext value={value}>{children}</DataCoreContext>;
};

export const useDataCore = (): DataCoreContextValue => {
    const ctx = use(DataCoreContext);
    if (!ctx) throw new Error('useDataCore must be used within a DataCoreProvider');
    return ctx;
};

/**
 * Call `onUpdate` when an id-ful `user_update` names `userId`, or when this tab wrote about
 * them (`touchMember`); `onBulk` when a bulk / id-less one arrives (null: watch nobody). The
 * open member record's signals. Outside a DataCoreProvider there is no channel, so nothing is
 * watched (a component test's mount); it never throws for that.
 */
export function useMemberUpdates(userId: number | null, onUpdate: () => void, onBulk?: () => void): void {
    const watch = use(DataCoreContext)?.watchMember;
    const latestRef = useRef(onUpdate);
    const latestBulkRef = useRef(onBulk);
    useEffect(() => { latestRef.current = onUpdate; latestBulkRef.current = onBulk; });
    useEffect(() => {
        if (!watch || userId === null) return undefined;
        return watch(userId, () => latestRef.current(), () => latestBulkRef.current?.());
    }, [watch, userId]);
}

/**
 * This screen draws the member's own People Ops lists (People Ops itself; the record page's transfer under review, passing
 * `held` while it draws it): while it is mounted and held, a member's tab re-reads `hr` on a case, interview, onboarding
 * or pipeline `hr_update` (DataCore `hrReadOnSignal`). Outside a DataCoreProvider nothing is held.
 */
export function usePeopleOpsOpen(held = true): void {
    const watch = use(DataCoreContext)?.watchPeopleOps;
    useEffect(() => (watch && held ? watch() : undefined), [watch, held]);
}

/**
 * Call `onChange` when a `user_update` that names nobody may have moved what reaches a member through an office (the
 * office policy or Government's switch, `{ self; a bulk role change), coalesced through the relay cooldown. Outside a
 * DataCoreProvider nothing is watched.
 */
export function useOfficeGrantUpdates(onChange: () => void): void {
    const watch = use(DataCoreContext)?.watchOfficeGrants;
    const latestRef = useRef(onChange);
    useEffect(() => { latestRef.current = onChange; });
    useEffect(() => {
        if (!watch) return undefined;
        return watch(() => latestRef.current());
    }, [watch]);
}
