// Session context — owns the user session lifecycle:
//   - currentUser / pendingUser / isLoadingAuth / isInitialized / needsSetup
//   - OAuth flow (login, logout, discordCallback, CSRF nonce)
//   - refreshUser (initial state hydrate + force-logout check)
//   - Timezone auto-detect (once per login session, via tzAutoDetectedFor ref)
//   - currentUser <-> allUsers reconciliation (so admin-driven changes —
//     duty, roleId, clearance — reflect locally without a reload)
//   - Real-time alert/sound listeners (operation_alert, the system
//     broadcast, status toasts, user_update detail re-hydration), fed by
//     the window events DataCoreContext relays. The emergency action
//     message is not here: it is a record with its own reader.
//
// They move to their proper domain contexts (Requests, Warrants, Members,
// Intel) in subsequent Phase 4 sweeps. Operations CRUD already moved (Phase
// 4a/b).
//
// Provider tree position: SessionProvider mounts INSIDE DataProvider (it
// reads slice state via useData()) and is the OUTERMOST of the three
// providers that replaced AuthProvider — so PushNotification and Activity
// can read from it. The AuthProvider shim in AuthContext.tsx wires the
// nesting in the right order.
//
// Force-logout enforcement is checked at two points:
//   1. Initial page-load — inside refreshUser, comparing
//      platformSettings.force_logout_timestamp against sessionStartTime.
//   2. Every heartbeat — inside ActivityContext, against the same baseline.
// Both call the shared `enforceForceLogout()` helper below so any future
// drift (different bypass conditions, different telemetry) only edits one
// site.

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HomeLayout } from '../lib/homeLayout';
import { CHECK_DELETE_SELF_ACTION, type DeleteSelfCheck } from '../lib/deleteSelfCheck';
import apiService, { type ClaimOrgResult, type RsiCheckResult, type RsiUpdateCheckResult } from '../services/apiService';
import { fetchPlatformStatus } from '../services/platformStatus';
import { BOOT_HOLD_TRIES, bootAnswerAged, bootHold, bootHoldMs } from '../lib/bootRead';
import { BOOT_GIVE_UP_MS, BOOT_SLOW_MS } from '../lib/bootSplashMarkup';
import { startPublicPageRead } from '../lib/publicPageRead';
import { releaseThisDevicePush } from '../lib/pushDevice';
import { playCachedSoundIfAllowed } from '../lib/audioCache';
import { debugLog } from '../lib/debugLog';
import { leaveByForce } from '../lib/forcedExit';
import { verifyOAuthState } from '../lib/oauthCsrf';
import { isDiscordSignInSetupWords } from '../lib/discordSignInWords';
import {
    clearPendingIdentity, loadPendingIdentity, savePendingIdentity, stampPendingIdentity, type PendingIdentity,
} from '../lib/pendingIdentity';
import { clearHandleChangeDismissal } from '../lib/handleChangeDismiss';
import { permissionSatisfied } from '../lib/permissionImplications';
import { User, UserRole, BanNotice, type DutySeat } from '../types';
import type { ClientBootConfig } from '../types';
import { useData } from './DataContext';
import { REALTIME_RECONNECTED_EVENT, useDataCore, type SessionCheckVerdict } from './DataCoreContext';
import { useMembers } from './MembersContext';
import { useUI } from './UIContext';
import { useSoundVolume } from './soundVolume';
import {
    formatUserDateTime,
    formatUserDate,
    formatUserTime,
    detectBrowserTimezone,
    type FormatPrefs,
    type DateFormatPreset,
} from '../lib/time';
import { stashPendingAddress } from '../lib/addressable';
import { moduleOn } from '../lib/modules';

// The full set of fields/methods Session exposes. Mirrors the original
// AuthContextType from contexts/AuthContext.tsx minus the push fields
// (PushNotificationContext) and idleTime (ActivityContext). The shim in
// AuthContext re-merges them so consumers of useAuth() see the original
// shape.
/**
 * A duty act the server took: its answer, how many boards had landed at it (MembersContext `dutyReads`: the read that follows
 * supersedes every older one, so any later board began after the answer), and that read (begun already; it never rejects).
 */
export interface DutyActTaken {
    answer: unknown;
    reads: number;
    board: Promise<void>;
}

export interface SessionContextValue {
    currentUser: User | null;
    /**
     * The pre-session identity between the Discord callback and finalize: what the new-user
     * callback returned plus what the wizard adds (the handle, the claim). Persisted to
     * sessionStorage for this tab (lib/pendingIdentity.ts) so the VERIFY step survives a
     * reload while the person edits their RSI bio in another tab.
     */
    pendingUser: PendingIdentity | null;
    isLoadingAuth: boolean;
    isInitialized: boolean;
    needsSetup: boolean;
    /** Human-readable error shown on the login screen when the OAuth callback fails
     *  (e.g. Discord Client Secret rotated without updating the org config). */
    authError: string | null;
    clearAuthError: () => void;
    orgNotFound?: boolean;
    /** Set when the authenticated caller is BANNED from this org. currentUser is
     *  null in that case (the server withholds the bundle), so this is what tells
     *  the app to render the blocking screen instead of the login form. */
    banNotice: BanNotice | null;
    /**
     * MyRSI itself is down: `down` when our server answers and its database does not (the boot's DATABASE_UNAVAILABLE, or
     * /api/status after a server failure in an open tab), `unreachable` when the boot got no answer at all. DashboardApp
     * draws the outage page instead of the login card; the page reloads once MyRSI answers.
     */
    platformOutage: 'down' | 'unreachable' | null;
    /**
     * A first boot read did not answer by BOOT_GIVE_UP_MS from navigation start (lib/bootSplashMarkup.ts; never under BOOT_GIVE_UP_MS
     * - BOOT_SLOW_MS from when it was sent, after the Discord exchange or a wait a 429 named) and was ended: could
     * not tell, never a door or an outage. DashboardApp keeps the boot's node and it says it could not reach the org, with Try
     * again. No answer at all (a TypeError) and a 5xx are still `platformOutage`.
     */
    bootError: boolean;
    slug?: string;
    login: () => void;
    logout: () => void;
    handleLogin: () => void;
    /** Finalize the pending identity as `rsiHandle` (auth:finalize_setup) and hydrate the session. The code is the TOKEN's, never a client argument. */
    handleNewUserSetup: (rsiHandle: string, verifyLater?: boolean) => Promise<void>;
    /** The CLAIM step (auth:claim_org): a refusal is DATA; success records the adminSetupToken on pendingUser. */
    claimOrg: (code: string) => Promise<ClaimOrgResult>;
    /** One read of the RSI profile for the pending identity's code (auth:check_rsi). Never commits. */
    checkRsi: (rsiHandle: string) => Promise<RsiCheckResult>;
    /** Record the handle the person typed so a reload resumes at VERIFY. */
    setPendingHandle: (rsiHandle: string) => void;
    /** One read of the RSI profile for the member's pending handle change (user:check_rsi_update). Never promotes. */
    checkRsiUpdate: () => Promise<RsiUpdateCheckResult>;
    hasPermission: (permission: string) => boolean;
    refreshUser: () => Promise<void>;
    /** The boot config (initial-state `config`: the build); null until the first answer. */
    config: ClientBootConfig | null;
    /** Session-start baseline used by force-logout checks. Exposed so
     *  ActivityContext can compare its heartbeat response against the same
     *  timestamp Session uses on init. */
    sessionStartTime: React.MutableRefObject<string>;

    // CRUD wrappers — Phase 2 temporary home, the remaining ones are
    // session-scoped (user-self-service + admin claim + the member's own duty).
    //
    // Duty — Foundation 03. A shift, not a flag: the member goes ON for three hours (with the role they are up for),
    // TOPS UP without cycling, goes OFF; an officer may CLEAR another member's shift, attributed, and never set one.
    // Each chains the narrow 'duty' refetch, not refreshUser(). Or for the watch the member holds (its id alone: the
    // server takes the slot's end and capability, and extends a live shift to the slot's end, never shortening it).
    // They resolve at the ACT's answer: the board read that follows is `board`.
    startDuty: (input: { capability?: string | null; watchId?: string }) => Promise<DutyActTaken>;
    topUpDuty: () => Promise<DutyActTaken>;
    endDuty: () => Promise<DutyActTaken>;
    clearDuty: (targetUserId: number) => Promise<DutyActTaken>;
    /**
     * The dispatcher brings another member on duty (`duty:bring_on`, request:dispatch). `targetUserId` is the one target
     * field, asserted in-org by the server; a null capability ("Just on") sends none.
     */
    bringOnDuty: (targetUserId: number, capability: string | null) => Promise<DutyActTaken>;
    /**
     * Crews (Elements mode and above), each on the member's OWN live shift (the server forces `userId`): form one
     * with a callsign (they lead it; the ship is set after), join a live crew by its id (asserted in-org on the
     * server), leave theirs. Each chains the 'duty' refetch, which carries the board's elements.
     */
    formCrew: (callsign: string) => Promise<DutyActTaken>;
    joinCrew: (elementId: string) => Promise<DutyActTaken>;
    leaveCrew: () => Promise<DutyActTaken>;
    /**
     * The ship the member's crew (or their solo shift) flies: `duty:set_hull` books it until they stand down; null takes it
     * off. And their own seat (`duty:set_seat`). The server says who may book which ship and that one member flies.
     */
    setCrewShip: (userShipId: number | null) => Promise<DutyActTaken>;
    setCrewSeat: (seat: DutySeat) => Promise<DutyActTaken>;
    /**
     * A crew stands down. The lead's own act (`duty:stand_down`, user:toggle_duty) or the officer's
     * (`duty:stand_down_crew`, request:dispatch: attributed, each member told). Nobody's shift ends. The element id is
     * asserted in-org on the server. Each chains the 'duty' refetch.
     */
    standDownCrew: (elementId: string) => Promise<DutyActTaken>;
    standDownCrewAsOfficer: (elementId: string) => Promise<DutyActTaken>;

    updateUserSpecializations: (specIds: number[]) => Promise<void>;
    updateDisplayName: (displayName: string | null) => Promise<void>;
    updateUserPreferences: (prefs: { timezone?: string | null; dateFormat?: DateFormatPreset | null }) => Promise<void>;
    /** Save the member home's arrangement (lib/homeLayout.ts); `null` resets to the default. */
    updateHomeLayout: (layout: HomeLayout | null) => Promise<void>;
    initiateRsiHandleUpdate: (handle: string) => Promise<void>;
    verifyRsiHandleUpdate: () => Promise<void>;
    cancelRsiHandleUpdate: (userId: number) => Promise<void>;
    syncCurrentUserRoles: () => Promise<any>;
    deleteCurrentUser: () => Promise<void>;
    /** What the delete dialog warns about (user:check_delete_self; self only, advice, never a gate). Read it through rolesAdminStandingOf. */
    checkDeleteSelf: () => Promise<DeleteSelfCheck>;

    claimAdminAccount: (code: string) => Promise<void>;
}

/** An operation alert waits this long at most, from its own signal, for one signalled before it: the first shown is the first sent. */
const ALERT_ORDER_WAIT_MS = 1_000;
/** Those signalled before it told, or the wait spent. Not the effect's timer: a re-run of the effect leaves it running, and it sets nothing. */
const earlierAlertsTold = (before: Array<Promise<void>>): Promise<unknown> =>
    Promise.race([Promise.all(before), new Promise<void>((done) => setTimeout(done, ALERT_ORDER_WAIT_MS))]);

const SessionContext = createContext<SessionContextValue | null>(null);

/** Two readings of one member that give the same slices: the same role and the same permissions, in any order. A reading without one says nothing of it. */
const sameAccess = (a: User, b: User): boolean => {
    if (a.id !== b.id || (a.roleId !== undefined && b.roleId !== undefined && a.roleId !== b.roleId)) return false;
    if (!Array.isArray(a.permissions) || !Array.isArray(b.permissions)) return true;
    const held = new Set(a.permissions);
    const read = new Set(b.permissions);
    return held.size === read.size && [...held].every((p) => read.has(p));
};

/**
 * A read of the member's own record over what the session holds. The read is the whole record, but JSON drops an empty field, so
 * a unit, rank or position the read has none of was cleared: it is taken from the read (absent means none), never kept from before.
 */
const landSelfRecord = (prev: User, read: User): User => ({ ...prev, ...read, unit: read.unit, rank: read.rank, position: read.position });

export const SessionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { setStateFromData, beginRead, discordConfig, brandingConfig, allUsers, fetchUserDetail, readEntityNow, refreshIntel, orgMeta } = useData();
    const { setIsTogglingDuty, addToast, playSound, setOperationAlert } = useUI();
    const volume = useSoundVolume();
    const { simpleAction: coreSimpleAction, registerViewPermissions, registerSessionCheck, touchMember } = useDataCore();
    // The 'duty' refetch DataContext registers with Members (Members mounts outside
    // Session, so the registration pattern reaches it where useData()'s typed
    // surface does not carry fetchDataSubset).
    const { refreshDuty, dutyReadsNow } = useMembers();

    const [currentUser, setCurrentUser] = useState<User | null>(null);
    // Restored from this tab's sessionStorage on boot — but never when a `?code=` is on the
    // URL: that callback is about to mint a fresh identity, and a stale one must not race it.
    const [pendingUser, setPendingUser] = useState<PendingIdentity | null>(() => {
        const hasOAuthCode = !!new URLSearchParams(window.location.search).get('code');
        return hasOAuthCode ? null : loadPendingIdentity(window.sessionStorage);
    });
    // The one writer: React state and the tab's store move together.
    const writePendingUser = useCallback((next: PendingIdentity | null) => {
        setPendingUser(next);
        if (next) savePendingIdentity(window.sessionStorage, next);
        else clearPendingIdentity(window.sessionStorage);
    }, []);
    const [isLoadingAuth, setIsLoadingAuth] = useState(true);
    const [isInitialized, setIsInitialized] = useState(false);
    const [needsSetup, setNeedsSetup] = useState(false);
    const [authError, setAuthError] = useState<string | null>(null);
    const clearAuthError = useCallback(() => setAuthError(null), []);
    const [orgNotFound, setOrgNotFound] = useState(false);
    const [banNotice, setBanNotice] = useState<BanNotice | null>(null);
    const [platformOutage, setPlatformOutage] = useState<'down' | 'unreachable' | null>(null);
    const [bootError, setBootError] = useState(false);
    // A server failure in an open tab (services/apiService.ts, or a later refreshUser) asks /api/status once; only its `down`
    // draws the outage page. Only the first boot, which has drawn nothing yet, reads no answer as `unreachable`.
    const askStatusOnFailure = useCallback(() => {
        void fetchPlatformStatus().then((status) => { if (status?.state === 'down') setPlatformOutage('down'); });
    }, []);
    const bootAnsweredRef = useRef(false);
    // How long the last boot read was asked to wait (a 429), or null when it was not refused that way.
    const bootHeldRef = useRef<number | null>(null);
    useEffect(() => apiService.onPlatformSignal?.((signal) => {
        if (signal.kind === 'server_error') askStatusOnFailure();
    }), [askStatusOnFailure]);
    const [slug, setSlug] = useState<string | undefined>(undefined);
    const [config, setConfig] = useState<ClientBootConfig | null>(null);

    const lastSystemBroadcastIdRef = useRef<string | undefined>(undefined);
    // Mount timestamp captured once via a lazy state initializer (the impurity of
    // new Date() is confined to the initializer, which runs a single time). Held
    // in a ref so the exposed sessionStartTime keeps its MutableRefObject contract;
    // it is the force-logout baseline for the lifetime of this tab.
    const [sessionStartTimeValue] = useState<string>(() => new Date().toISOString());
    const sessionStartTimeRef = useRef<string>(sessionStartTimeValue);
    // Tracks which user IDs have already had their browser timezone auto-posted
    // this session, so we only fire the persist call once per login regardless
    // of how many times currentUser refreshes.
    const tzAutoDetectedForRef = useRef<Set<number>>(new Set());

    // Force-logout helper. Shared by:
    //   - refreshUser (page-load init path) — checks data.platformSettings.force_logout_timestamp
    //   - ActivityContext heartbeat — checks the heartbeat response's force_logout_timestamp
    // Both compare against sessionStartTime.current (the moment this tab
    // mounted) so a stale tab still gets kicked even if it has cached a
    // post-cutoff JWT. Returns true if logout was triggered, so refreshUser
    // can early-return before applying any other state.
    const enforceForceLogout = useCallback((forceLogoutTimestamp: string | undefined | null): boolean => {
        if (!forceLogoutTimestamp) return false;
        if (forceLogoutTimestamp <= sessionStartTimeRef.current) return false;
        apiService.tellStandingLost?.();
        console.warn('[Auth] Force logout triggered (server-issued cutoff > session start)');
        leaveByForce();
        window.location.href = '/?force_logout=1';
        return true;
    }, []);

    // Auto-detect timezone on first login. If the server has no timezone for
    // this user, send the browser's IANA zone once. Idempotent per-session via
    // tzAutoDetectedFor — even if currentUser refreshes (e.g. after profile
    // edits) we won't re-post.
    useEffect(() => {
        if (!currentUser?.id) return;
        if (currentUser.timezone) return; // Already set, nothing to do.
        if (tzAutoDetectedForRef.current.has(currentUser.id)) return;
        tzAutoDetectedForRef.current.add(currentUser.id);

        const detected = detectBrowserTimezone();
        if (!detected) return;
        // Fire-and-forget: a failure here shouldn't block login.
        apiService.rpc('user:update_preferences', { timezone: detected }).catch(err => {
            console.warn('[Auth] Auto-detect timezone post failed:', err);
        });
    }, [currentUser?.id, currentUser?.timezone]);

    // Bridge the current user's view permissions into DataCore so its realtime
    // handlers can skip refetches the user can't view (efficiency only — the
    // server gate stays authoritative). Admins are privileged (bypass the gate),
    // matching the dispatcher's admin bypass. Re-runs on permission/role change.
    // Which signals the live stream carries (the staff ones only to a staff member, never a Client) is the server's
    // verdict, re-judged on every permission change; nothing here decides it.
    useEffect(() => {
        registerViewPermissions(currentUser?.permissions || [], currentUser?.role === UserRole.Admin, currentUser?.id ?? null);
    }, [currentUser?.permissions, currentUser?.role, currentUser?.id, registerViewPermissions]);

    // Intelligence left the boot bundle. For a member who may read it, with the module on, the live bulletins (the bell, the
    // new-bulletin toast) are read once signed in, from the clearance-gated v16 read (contexts/DataContext.tsx,
    // lib/intelLegacyFeed.ts). The server gates the read again (a Client by the role id, the switch, the permission); this
    // only spares a read that would be refused.
    const intelReader = !!currentUser && permissionSatisfied(currentUser.permissions ?? [], 'intel:view') && moduleOn(orgMeta?.features, 'intel');
    useEffect(() => {
        if (!intelReader || typeof refreshIntel !== 'function') return;
        void refreshIntel();
    }, [intelReader, currentUser?.id, refreshIntel]);

    // The member's own record has three readers: the boot, a user_update naming us, and a save's own read (readSelf). ONE order
    // for the three: a record read by a request that started before the one that last landed never lands over it.
    const selfReadRef = useRef<{ started: number; landed: number; record: User | null }>({ started: 0, landed: 0, record: null });
    const beginSelfRead = useCallback(() => (selfReadRef.current.started += 1), []);
    const landSelfRead = useCallback((read: number, record: User): boolean => {
        if (read < selfReadRef.current.landed) return false;
        selfReadRef.current = { ...selfReadRef.current, landed: read, record };
        return true;
    }, []);

    // The boot that last landed: its place, and the member as it read them (whose role and permissions every slice in memory is for).
    const bootRef = useRef<{ read: number; self: User | null }>({ read: 0, self: null });
    // The place of the boot still out, 0 when none is (a boot asked after an own record was read reads that record's role).
    const bootOutRef = useRef(0);
    // Whom the last boot that landed, whole or degraded, was for: whose slices this tab holds, or was told it could not have.
    const bootedForRef = useRef<number | null>(null);

    // The boot read applied to the tab, with what it found about the session (DataCore's verdict for the live stream).
    // `signal` is the first boot's alone (init below): it ends a read that has not answered by BOOT_GIVE_UP_MS.
    const checkSession = useCallback(async (signal?: AbortSignal): Promise<SessionCheckVerdict> => {
        const ownRead = beginSelfRead();
        bootOutRef.current = ownRead;
        try {
            const read = beginRead?.();
            const data = await apiService.getInitialState(signal);
            const answeredBefore = bootAnsweredRef.current;
            bootAnsweredRef.current = true;
            // A later refresh in an open tab answered DATABASE_UNAVAILABLE: the tab keeps what it holds and asks /api/status, as
            // any failure there does (only its `down` takes the tab over). The boot's own answer draws the outage page below.
            if (data.error === 'DATABASE_UNAVAILABLE' && answeredBefore) {
                askStatusOnFailure();
                return 'unknown';
            }
            // No member, a ban's notice or a suspended org: told whatever lands of this boot, and before any of it does.
            if (!data.currentUser || data.banNotice || data.suspended === true) apiService.tellStandingLost?.();
            const verdict = (): SessionCheckVerdict => {
                if (data.needsSetup) return 'held';
                // No member: a revoked, expired, signed-out or removed session boots public (api/query.ts nulls it, 200). A ban
                // notice is the wall's to show, not a sign-out.
                return data.currentUser ? 'live' : data.banNotice ? 'held' : 'none';
            };
            // A boot that started after this one has landed: nothing of this one lands (its slices may be an older role's).
            if (ownRead < bootRef.current.read) {
                return enforceForceLogout(data.platformSettings?.force_logout_timestamp) ? 'held' : verdict();
            }
            // A boot that answered an error carries no slices (only what it could not read: duty, the roster, the operations).
            if (!data.error) bootRef.current = { read: ownRead, self: data.currentUser ?? null };
            // A read of the own record that started after this boot has landed: the boot is the older one for that row, in the
            // session and on the roster, and the newer one for everything else it carries.
            const held = selfReadRef.current;
            const later = data.currentUser && ownRead < held.landed && held.record?.id === data.currentUser.id ? held.record : null;
            const users = later && Array.isArray(data.users) ? (data.users as User[]).map((u) => (u.id === later.id ? landSelfRecord(u, later) : u)) : null;
            // A degraded boot says what could not be read where the tab holds nothing: over what it holds for this member (a list
            // failed in a later check) its stand-ins say nothing, and what is held stands.
            const landing = data.error && data.currentUser && bootedForRef.current === data.currentUser.id
                ? { ...data, duty: undefined, operationsUnread: undefined, rosterUnread: undefined }
                : users ? { ...data, users } : data;
            bootedForRef.current = data.currentUser?.id ?? null;
            setStateFromData(landing, read);
            if (data.config) setConfig(data.config);

            // Server reached but its DB is down (e.g. rotated SUPABASE_SERVICE_ROLE_KEY).
            // Show a clear message instead of the misleading setup/login flow.
            if (data.error === 'DATABASE_UNAVAILABLE') {
                setNeedsSetup(false);
                setPlatformOutage('down');
                return 'unknown';
            }

            // A banned member is authenticated but locked out: the server withheld the
            // org bundle and returned their own notice instead. Always assign (not just
            // when present) so a lifted ban clears the screen on the next boot.
            setBanNotice(data.banNotice ?? null);

            if (data.orgNotFound) setOrgNotFound(true);
            if (data.slug) setSlug(data.slug);

            // Force logout check on init — no waiting for heartbeat.
            // De-duped with ActivityContext via enforceForceLogout helper.
            if (enforceForceLogout(data.platformSettings?.force_logout_timestamp)) return 'held';

            setNeedsSetup(!!data.needsSetup);
            if (!data.needsSetup && data.currentUser) {
                landSelfRead(ownRead, data.currentUser);
                setCurrentUser(later ? landSelfRecord(data.currentUser, later) : data.currentUser);
                // The first open of the stream reads back what an aged boot missed (DashboardApp). The member's own record is not
                // in that set for a caller sent no roster, so a role moved meanwhile is read here, as a user_update naming us is.
                if (bootAnswerAged()) {
                    const userId = data.currentUser.id;
                    window.addEventListener(REALTIME_RECONNECTED_EVENT, () => {
                        window.dispatchEvent(new CustomEvent('app:realtime:user-update', { detail: { userId } }));
                    }, { once: true });
                }
                // A session exists, so no pre-session identity can be live: the cookie is
                // shared across tabs while the tab store is not, and an arrival begun here
                // and finished in another tab would otherwise keep this tab on the wizard
                // with a stale code until the store expired. Same batch as the two writes
                // above, so the gates never see a session AND a pending identity together.
                writePendingUser(null);
            }
            // No member: the door is next, and a document that carried the session cookie brought no page for it: ask now, not
            // when the door has mounted. Not an org that is suspended, absent or closed.
            if (!data.needsSetup && !data.currentUser && !answeredBefore && data.suspended !== true && !data.orgNotFound
                && data.maintenance?.on !== true) startPublicPageRead();
            return verdict();
        } catch (e) {
            // The first boot was ended before it answered, or its answer stopped arriving (apiService readBootBody): the node says
            // so (bootError), never the door or the outage page.
            if (signal && (signal.aborted || (e as { name?: unknown } | null)?.name === 'TimeoutError')) {
                setBootError(true);
                return 'unknown';
            }
            console.error("Failed to refresh user", e);
            const status = (e as { status?: unknown } | null)?.status;
            // A 401 is a dead session (the read path has cleared the token).
            if (status === 401) return 'none';
            if (status === 429) bootHeldRef.current = bootHoldMs((e as { retryAfterMs?: unknown }).retryAfterMs);
            // No answer from MyRSI (the network, a proxy's 5xx). On the first boot: the outage page, which asks /api/status
            // for itself. In an open tab (a refresh after a save, a delete) one blip or a deploy's 502 never takes the tab
            // over: it asks /api/status, as an RPC's failure does, and only `down` counts.
            if (e instanceof TypeError || (typeof status === 'number' && status >= 500)) {
                if (bootAnsweredRef.current) askStatusOnFailure();
                else setPlatformOutage('unreachable');
            }
            return 'unknown';
        } finally {
            if (bootOutRef.current === ownRead) bootOutRef.current = 0;
        }
    }, [setStateFromData, beginRead, beginSelfRead, landSelfRead, enforceForceLogout, writePendingUser, askStatusOnFailure]);

    const refreshUser = useCallback(async () => { await checkSession(); }, [checkSession]);
    // The own record read `readNo` whose role or permissions are not the ones the last boot landed for (or no boot has landed): the
    // boot is read, so every slice is the record's role's. A boot asked since that read and still out reads the role itself and is
    // not asked twice (one that fails leaves it to the next read).
    const readBootIfAccessMoved = useCallback(async (record: User | null, readNo: number) => {
        if (!record || (bootRef.current.self && sameAccess(bootRef.current.self, record))) return;
        if (bootOutRef.current > readNo) return;
        await refreshUser();
    }, [refreshUser]);

    // The live stream stopping for the session (lib/liveClient.ts) hands over here; DataCore acts on the verdict.
    useEffect(() => {
        registerSessionCheck(checkSession);
        return () => registerSessionCheck(null);
    }, [registerSessionCheck, checkSession]);

    // Set by the callback below when an existing member has just signed in: the sign-in sound is owed (the effect after it).
    const signInSoundOwedRef = useRef(false);

    // OAuth callback handling — runs once on mount: the async init().
    useEffect(() => {
        const urlParams = new URLSearchParams(window.location.search);
        const code = urlParams.get('code');

        // The boot read this page waits on; a 429 is waited out here, under the splash, never drawn as the door. Only a read that
        // has not answered is ended: each is armed as it is sent, ended BOOT_GIVE_UP_MS from navigation start and always given at
        // least the span between the line and the error from when it was sent; an answer still arriving is not. The Discord
        // exchange before it and a wait the server named count against nothing: the splash becomes the error state for a read that
        // did not answer, never a splash for ever. The read in flight and its give-up live in the effect's scope, so an unmount
        // clears the timer, ends the read and lands nothing more of this boot.
        let disposed = false;
        let armed: { timer: ReturnType<typeof setTimeout>; giveUp: AbortController } | null = null;
        const readBoot = async () => {
            for (let held = 0; ; held += 1) {
                if (disposed) return;
                bootHeldRef.current = null;
                const giveUp = new AbortController();
                const sinceNavigation = typeof performance !== 'undefined' ? performance.now() : 0;
                const giveUpTimer = setTimeout(() => giveUp.abort(), Math.max(BOOT_GIVE_UP_MS - sinceNavigation, BOOT_GIVE_UP_MS - BOOT_SLOW_MS));
                armed = { timer: giveUpTimer, giveUp };
                try {
                    await checkSession(giveUp.signal);
                } finally {
                    clearTimeout(giveUpTimer);
                    armed = null;
                }
                const waitMs = bootHeldRef.current as number | null;
                if (disposed || giveUp.signal.aborted || waitMs === null || held === BOOT_HOLD_TRIES) return;
                await bootHold(waitMs);
            }
        };

        // Back from Discord the code is exchanged FIRST, so the boot is read once, with the session it made. Its outcome is
        // held and applied AFTER that boot, which always assigns the ban notice and, on a live cookie, clears a pending
        // identity: a wall with no member row, or an arrival in a browser holding another member's session, would be wiped.
        // A member signed in is the one outcome the boot itself completes, so it goes first.
        const init = async () => {
            let outcome: (() => void) | null = null;
            if (code) {
                const rawState = urlParams.get('state');
                // CSRF validation: verify the nonce matches what we stored before
                // redirect. FAIL-CLOSED — a legitimate callback ALWAYS carries a
                // nonce (see generateOAuthNonce), so a missing/empty/mismatched
                // state, or a missing stored nonce, is a forged or replayed
                // callback (login CSRF) and must abort. Previously this check ran
                // only `if (rawState)`, so omitting the state param skipped it
                // entirely and let an attacker-supplied `code` be exchanged.
                const storedNonce = sessionStorage.getItem('oauth_csrf_nonce');
                sessionStorage.removeItem('oauth_csrf_nonce');

                if (!verifyOAuthState(rawState, storedNonce)) {
                    console.error("OAuth CSRF validation failed — missing or invalid state nonce");
                    await readBoot();
                    if (disposed) return;
                    window.history.replaceState({}, document.title, window.location.pathname);
                    setIsLoadingAuth(false);
                    setIsInitialized(true);
                    return;
                }

                // The state is `login:<nonce>` and nothing else now: the `admin_setup:<key>`
                // grammar that carried a claim key through Discord is gone, so the server is
                // sent no state at all.
                const state: string | null = null;

                try {
                    const redirectUri = window.location.origin;
                    // storedNonce is non-null here (verifyOAuthState passed above);
                    // the server re-checks it against the HttpOnly begin_oauth cookie.
                    const { user, isNewUser, banNotice: oauthBanNotice } = await apiService.discordCallback(code, state, redirectUri, storedNonce as string);
                    // BANNED, but signed in far enough to appeal. The server stops
                    // the login and returns this person's own notice plus an appeal
                    // session (see issueBanAppealSession) instead of refusing
                    // outright — so the blocking screen gets the live appealStatus /
                    // canAppeal it needs, `ban:submit_appeal` has a session to run
                    // under, and the HttpOnly cookie means a refresh lands back on
                    // this screen rather than the login form.
                    //
                    // Deliberately NOT setCurrentUser: they are locked out, and
                    // DashboardApp's ban gate sits above the `!currentUser` branch.
                    if (oauthBanNotice) outcome = () => setBanNotice(oauthBanNotice);
                    else if (isNewUser) {
                        // Stamp the tab store's clock from the callback's server-shaped identity.
                        const arrival = stampPendingIdentity({
                            discordId: String(user.discordId),
                            name: String(user.name ?? ''),
                            avatarUrl: String(user.avatarUrl ?? ''),
                            rsiVerificationCode: String(user.rsiVerificationCode ?? ''),
                            rsiCodeToken: String(user.rsiCodeToken ?? ''),
                            isAdminSetup: user.isAdminSetup === true,
                        });
                        outcome = () => writePendingUser(arrival);
                    } else {
                        // An existing member signed in: any identity left over from an unfinished
                        // arrival in this tab is somebody else's now. The boot below takes the exact
                        // authed path a hard refresh uses, with the session the exchange just made.
                        writePendingUser(null);
                        setCurrentUser(user);
                        if (user.role === 'Admin') setNeedsSetup(false);
                        // The org's sign-in sound, once the boot below has landed its branding (the effect after this one).
                        signInSoundOwedRef.current = true;
                    }
                } catch (error: any) {
                    console.error("Auth failed", error);
                    // Surface the org's own Discord app refusals on the login screen. The
                    // server sends the words of lib/discordSignInWords.ts (auth:discord_callback)
                    // so we can show actionable text instead of a silent bounce.
                    // ORG BAN, TERMINAL REFUSAL. The common case no longer lands
                    // here — a banned member with a live user row comes back on the
                    // SUCCESS path above, carrying their notice and an appeal
                    // session. This is the remainder: a ban with no member row to
                    // appeal as (a removed account, or one anchored on a Discord id
                    // alone). The server sends a renderable denial (403 + code
                    // ORG_BANNED + the ban) rather than an OAuth failure, and it
                    // must NOT fall through to the generic message below — a banned
                    // member deserves the reason and the countdown, not
                    // "Authentication failed. Please try again."
                    //
                    // canAppeal is false here by construction: appealing requires an
                    // authenticated session (ban:submit_appeal), and this branch is
                    // precisely the case where the server could not issue one.
                    // Showing the button would be a dead control.
                    //
                    // NOT an early return. Falling out of init() here would skip the boot and the
                    // setIsLoadingAuth(false) / setIsInitialized(true) below, and
                    // DashboardApp's first gate is `if (!isInitialized || isLoadingAuth)
                    // return <BootSplash/>` — so the app would hang on the splash and
                    // the ban screen this branch exists to show would never render.
                    const banned = (error as { body?: { ban?: Partial<BanNotice> } })?.body?.ban;
                    if ((error as { code?: string })?.code === 'ORG_BANNED' && banned?.reason) {
                        const wall: BanNotice = {
                            banId: banned.banId ?? 0,
                            reason: banned.reason,
                            expiresAt: banned.expiresAt ?? null,
                            bannedAt: banned.bannedAt ?? '',
                            // The terminal refusal carries the enforcement row and who decided (api/actions/auth.ts); no
                            // fact it did not send is drawn.
                            decidedBy: typeof banned.decidedBy === 'string' ? banned.decidedBy : null,
                            appealStatus: null,
                            canAppeal: false,
                            appealedAt: null,
                            appealDecidedAt: null,
                            declineReason: null,
                        };
                        outcome = () => setBanNotice(wall);
                    } else {
                        const raw = String(error?.message || '');
                        if (isDiscordSignInSetupWords(raw)) {
                            outcome = () => setAuthError(raw);
                        } else if (raw && !raw.includes('CSRF')) {
                            // Generic fallback — still better than the silent bounce.
                            outcome = () => setAuthError('Authentication failed. Please try again, or contact the org admin if this persists.');
                        }
                    }
                }
            }
            await readBoot();
            if (disposed) return;
            outcome?.();
            // Always clean the URL so stale code/state don't trigger CSRF failures on reload
            if (code) window.history.replaceState({}, document.title, window.location.pathname);
            // Data + currentUser are already applied (setStateFromData runs
            // inside the boot above), so reveal content immediately. The old
            // 800ms hold was pure dead time padding every boot — the SSR splash
            // already covers the gap before React mounts.
            setIsLoadingAuth(false);
            setIsInitialized(true);
        };
        init();
        return () => {
            disposed = true;
            const inFlight = armed as { timer: ReturnType<typeof setTimeout>; giveUp: AbortController } | null;
            if (inFlight) {
                clearTimeout(inFlight.timer);
                inFlight.giveUp.abort();
            }
        };
    }, [checkSession, writePendingUser]);

    // The sign-in sound (Admin Console › Branding › Sounds, `bootSoundUrl`): once, for a member just back from Discord's
    // sign-in, never on a reload, an arrival, a ban or a failed sign-in. It waits for the boot to land the org's branding (the
    // callback above holds the config from before it), then plays as the dashboard draws if the browser allows sound on a page
    // opened from Discord's redirect, at the member's volume, and otherwise not at all: never at the member's first click,
    // after the dashboard has loaded. A microtask first: a StrictMode re-run's cleanup cancels the first run before it plays.
    const volumeRef = useRef(volume);
    useEffect(() => { volumeRef.current = volume; });
    const signedInId = currentUser?.id ?? null;
    const signInSoundUrl = brandingConfig?.bootSoundUrl;
    useEffect(() => {
        if (!signInSoundOwedRef.current || !isInitialized || signedInId === null) return;
        let live = true;
        queueMicrotask(() => {
            if (!live || !signInSoundOwedRef.current) return;
            signInSoundOwedRef.current = false;
            playCachedSoundIfAllowed(signInSoundUrl, volumeRef.current);
        });
        return () => { live = false; };
    }, [isInitialized, signedInId, signInSoundUrl]);

    // SYNC CURRENT USER WITH REALTIME UPDATES
    // This allows remote radio control (admin changing user channel) to reflect immediately.
    //
    // This is the STAFF path — it reconciles identity out of the roster, so it runs
    // only for callers who are sent one. Non-staff callers get no `users` slice at all
    // (api/query.ts), so `allUsers` is empty and this effect no-ops for them; their
    // identity is reconciled by the user_update listener further down, which refetches
    // the authoritative self record. Both paths must keep working: this one catches
    // roster-borne changes with no broadcast, that one catches everything for a caller
    // with no roster.
    //
    // Note on the lite roster query: `allUsers` is hydrated via the lite
    // USER_LIST_SELECT_QUERY which omits the heavy nested arrays
    // (limitingMarkers, certifications, commendations, conductRecord) to keep
    // the main-subset egress small. Those arrays are NOT compared here (the
    // cached values would always be empty) and are preserved from the
    // previous full-hydrated currentUser. When a scalar change is detected we
    // also async-refresh the full user via the user_detail endpoint so heavy
    // fields stay in sync with server state (e.g. cert awarded by an admin).
    useEffect(() => {
        if (currentUser && allUsers.length > 0) {
            const updatedUser = allUsers.find(u => u.id === currentUser.id);
            if (updatedUser) {
                const hasChanged =
                    updatedUser.voiceChannelName !== currentUser.voiceChannelName ||
                    updatedUser.isDuty !== currentUser.isDuty ||
                    updatedUser.roleId !== currentUser.roleId ||
                    updatedUser.role !== currentUser.role ||
                    updatedUser.permissions?.length !== currentUser.permissions?.length ||
                    updatedUser.reputation !== currentUser.reputation ||
                    updatedUser.clearanceLevel?.id !== currentUser.clearanceLevel?.id ||
                    updatedUser.rank?.id !== currentUser.rank?.id ||
                    // The same rank renamed or given a new insignia.
                    updatedUser.rank?.name !== currentUser.rank?.name ||
                    (updatedUser.rank?.iconUrl || '') !== (currentUser.rank?.iconUrl || '') ||
                    updatedUser.unit?.id !== currentUser.unit?.id ||
                    (updatedUser.positions ?? []).map((p) => p.id).join() !== (currentUser.positions ?? []).map((p) => p.id).join();

                if (hasChanged) {
                    // Deferred a microtask so the merge isn't a synchronous setState
                    // in the effect body (react-hooks/set-state-in-effect); the
                    // functional update keeps it correct against concurrent updates.
                    queueMicrotask(() => setCurrentUser(prev => prev ? {
                        ...prev,
                        ...updatedUser,
                        // Preserve heavy nested arrays from the previous
                        // full-hydrated currentUser — the lite roster cache
                        // does not include these fields. They are refreshed
                        // asynchronously below.
                        limitingMarkers: prev.limitingMarkers,
                        certifications: prev.certifications,
                        commendations: prev.commendations,
                        conductRecord: prev.conductRecord,
                    } : prev));

                    // Async refresh of heavy fields. Fire-and-forget; failure
                    // is logged inside fetchUserDetail and falls back to
                    // whatever heavy data was last hydrated on login.
                    fetchUserDetail(currentUser.id).then(fullUser => {
                        if (!fullUser) return;
                        setCurrentUser(prev => prev && prev.id === fullUser.id ? {
                            ...prev,
                            limitingMarkers: fullUser.limitingMarkers,
                            certifications: fullUser.certifications,
                            commendations: fullUser.commendations,
                            conductRecord: fullUser.conductRecord,
                        } : prev);
                    });
                }
            }
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: keyed on user identity (currentUser?.id) and the source-of-truth list (allUsers); a whole-currentUser dep would re-fire on every reconciliation tick and trigger an infinite refetch loop since setCurrentUser inside the effect mutates the dep.
    }, [allUsers, currentUser?.id, fetchUserDetail]);

    // The operation alerts signalled and not yet told (read back and in the queue, or nothing to tell).
    const alertsOutRef = useRef(new Set<Promise<void>>());

    // Real-time Sound & Alert Subscription — driven entirely by window events
    // that DataCoreContext relays from the org db-changes channel. Alerts now
    // arrive as id-only signals and the content is fetched back through
    // permission-gated RPCs. Request status toasts (staff + client) live in
    // NotificationListener: the request_update signal names the request alone,
    // and the toast reads the move off this tab's own read of it.
    useEffect(() => {
        if (!currentUser) return;

        const onOperationAlert = (e: Event) => {
            const detail = (e as CustomEvent).detail as { alertId?: string } | undefined;
            if (!detail?.alertId) return;
            const alertId = detail.alertId;
            const before = [...alertsOutRef.current];
            const turn = before.length > 0 ? earlierAlertsTold(before) : null;
            const told: Promise<void> = (async () => {
                const res = await apiService.rpc('operation:get_alert', { alertId });
                const data = res?.data as { message?: string; senderName?: string | null; operationId?: string; timestamp?: string } | null;
                if (!data?.message) return; // not cleared for the op, or alert gone
                if (turn) await turn;
                for (const out of before) alertsOutRef.current.delete(out); // one waited for in vain is waited for once
                playSound(brandingConfig.assignmentSoundUrl);
                setOperationAlert({
                    message: data.message,
                    senderName: data.senderName || 'Command',
                    operationId: data.operationId,
                    sentAt: data.timestamp,
                });
            })().catch(err => debugLog('[Realtime] Operation alert fetch-back failed:', err))
                .finally(() => { alertsOutRef.current.delete(told); });
            alertsOutRef.current.add(told);
        };
        window.addEventListener('app:realtime:operation-alert', onOperationAlert);

        const onSystemBroadcast = (e: Event) => {
            const detail = (e as CustomEvent).detail as { id?: string } | undefined;
            if (detail?.id && lastSystemBroadcastIdRef.current === detail.id) return;
            apiService.rpc('user:get_system_broadcast', {}).then(res => {
                const data = res?.data as { message?: string; id?: string } | null;
                if (!data?.message) return;
                const dedupeId = data.id || detail?.id;
                if (dedupeId && lastSystemBroadcastIdRef.current === dedupeId) return;
                lastSystemBroadcastIdRef.current = dedupeId;
                playSound(brandingConfig.newRequestSoundUrl);
                addToast("System Broadcast", <i className="fa-solid fa-bullhorn"></i>, "bg-warn/10 text-warn border-warn/50", { description: data.message, silent: true });
            }).catch(err => debugLog('[Realtime] System broadcast fetch-back failed:', err));
        };
        window.addEventListener('app:realtime:system-broadcast', onSystemBroadcast);

        // Self-assignment / unassignment toasts. DataContext broadcasts
        // `responder_change` and re-emits it as a window event so multiple
        // contexts (this one for the assignee themselves, NotificationListener
        // for client/peer-staff awareness) can react without sharing a channel.
        const onResponderChange = (e: Event) => {
            const detail = (e as CustomEvent).detail as { requestId?: string; userId?: number; action?: 'assigned' | 'unassigned' } | undefined;
            if (!detail || detail.userId !== currentUser.id) return;
            if (detail.action === 'assigned') {
                playSound(brandingConfig.assignmentSoundUrl);
                addToast(`Assigned to Request`, <i className="fa-solid fa-user-tag"></i>, "bg-ok/10 text-ok border-ok/50", { description: "You have been assigned to a service request.", requestId: detail.requestId, silent: true });
            } else if (detail.action === 'unassigned') {
                playSound(brandingConfig.assignmentSoundUrl);
                addToast(`Unassigned from Request`, <i className="fa-solid fa-user-slash"></i>, "bg-warn/10 text-warn border-warn/50", { description: "You are no longer on its crew.", requestId: detail.requestId, silent: true });
            }
        };
        window.addEventListener('app:realtime:responder-change', onResponderChange);

        // Re-hydrate currentUser from the AUTHORITATIVE self record on user_update
        // broadcasts that target us. Bulk broadcasts (no userId) also fire — cheaper
        // to re-fetch unconditionally than to miss a self-targeting one.
        //
        // This is the identity-reconciliation path for callers WITHOUT a roster.
        // The roster-driven effect above finds `currentUser` inside `allUsers`, which
        // works only while the caller is sent a roster to find themselves in — and a
        // Client is not (api/query.ts drops the `users` slice for non-staff). Without
        // this, a Client promoted to Member would keep their old role, permissions and
        // nav until a hard reload, because nothing else refreshes those scalars.
        //
        // Merged wholesale rather than field-by-field: `fullUser` comes from
        // user_detail -> getUserById -> toUser, so for SELF it is a superset of the
        // lite roster row (stripSensitiveUserFields adds every self-gated field back).
        // landSelfRecord keeps from prev only what the read does not carry, and takes a
        // cleared unit, rank or position from it, so this is strictly fresher than the roster row, heavy nested arrays
        // (certifications, commendations, limitingMarkers, conductRecord) included.
        // Those are the reason this listener existed at all: the lite roster query
        // omits them, so an admin awarding a cert would not reach the recipient.
        const onUserUpdate = (e: Event) => {
            if (!currentUser) return;
            const detail = (e as CustomEvent).detail as { userId?: number; bulk?: boolean } | undefined;
            const targetsMe = !detail?.userId || detail.userId === currentUser.id;
            if (!targetsMe) return;
            const read = beginSelfRead();
            fetchUserDetail(currentUser.id).then(async fullUser => {
                if (!fullUser || !landSelfRead(read, fullUser)) return;
                setCurrentUser(prev => prev && prev.id === fullUser.id ? landSelfRecord(prev, fullUser) : prev);
                // A signal that moved the role (a Client made a member, a member made staff): the boot is read, so every slice is the
                // new role's, as a save's own read does.
                await readBootIfAccessMoved(fullUser, read);
            }).catch(err => console.warn('[Realtime] currentUser detail re-hydrate failed:', err));
        };
        window.addEventListener('app:realtime:user-update', onUserUpdate);

        return () => {
            window.removeEventListener('app:realtime:operation-alert', onOperationAlert);
            window.removeEventListener('app:realtime:system-broadcast', onSystemBroadcast);
            window.removeEventListener('app:realtime:responder-change', onResponderChange);
            window.removeEventListener('app:realtime:user-update', onUserUpdate);
        };
    }, [currentUser, brandingConfig, addToast, playSound, setOperationAlert, fetchUserDetail, beginSelfRead, landSelfRead, readBootIfAccessMoved]);

    // A seat that gives this member a permission ends by its term at `officeGrantsUntil`.
    const grantsSelfId = currentUser?.id;
    const officeGrantsUntil = currentUser?.officeGrantsUntil;
    useEffect(() => {
        if (grantsSelfId == null || typeof officeGrantsUntil !== 'string') return;
        const at = Date.parse(officeGrantsUntil);
        if (!Number.isFinite(at)) return;
        // A second past the instant (the server's own clock decides), never sooner than a second, never past setTimeout's range.
        const wait = Math.min(Math.max(at - Date.now() + 1000, 1000), 2_147_000_000);
        const timer = window.setTimeout(() => {
            window.dispatchEvent(new CustomEvent('app:realtime:user-update', { detail: { userId: grantsSelfId } }));
        }, wait);
        return () => window.clearTimeout(timer);
    }, [grantsSelfId, officeGrantsUntil]);

    const login = useCallback(() => {
        const clientId = discordConfig?.clientId;
        if (!clientId) {
            addToast("Discord Not Configured", <i className="fa-solid fa-triangle-exclamation"></i>, "bg-risk/10 text-risk border-risk/50", { description: "Discord OAuth has not been set up. Contact your administrator." });
            return;
        }
        const redirectUri = encodeURIComponent(window.location.origin);
        // A deep link (`?view=&request=`) does not survive the Discord round trip — the
        // callback strips the query below — so park it for AddressableRecords to take
        // back once, after auth (lib/addressable.ts). Only our own params are stashed, and a
        // changelog version's anchor (`#v15.5.0`) beside them.
        stashPendingAddress(window.location.search, window.location.hash);
        // Server-side CSRF binding: ask the server for a nonce (it also sets a
        // matching HttpOnly cookie) before redirecting, and keep it in
        // sessionStorage so the client-side callback check (verifyOAuthState)
        // still holds. The callback must echo this nonce AND carry the cookie.
        void (async () => {
            let nonce: string;
            try {
                nonce = await apiService.beginOAuth();
            } catch {
                addToast("Login Unavailable", <i className="fa-solid fa-triangle-exclamation"></i>, "bg-risk/10 text-risk border-risk/50", { description: "Couldn't start the login flow. Please try again in a moment." });
                return;
            }
            sessionStorage.setItem('oauth_csrf_nonce', nonce);
            // A fresh identity is coming back from Discord: the tab's stored one (an expired
            // or abandoned arrival) must not restore over it if the round trip is abandoned.
            clearPendingIdentity(window.sessionStorage);
            window.location.href = `https://discord.com/api/oauth2/authorize?client_id=${clientId}&redirect_uri=${redirectUri}&response_type=code&scope=identify&state=login:${nonce}`;
        })();
    }, [discordConfig, addToast]);

    const logout = useCallback(() => {
        // At the press: the revocation below holds the member here a while longer.
        apiService.tellStandingLost?.();
        const finish = () => {
            setCurrentUser(null);
            setNeedsSetup(false);
            writePendingUser(null);
            clearHandleChangeDismissal();
            window.location.href = '/';
        };
        // Best-effort server-side session revocation: stamp tokens_valid_from so a token captured before logout (XSS, kiosk,
        // proxy log) can't be replayed for the rest of its 7-day life. Never let it BLOCK or fail the local logout — race it
        // against a short timeout so a slow/failed RPC can't strand the user. This device's push goes with it. The browser
        // unsubscribes and the server drops its row (the endpoint rides on user:logout); the lookup is bounded inside
        // releaseThisDevicePush, so the revocation is never held back by it.
        const revoke = releaseThisDevicePush()
            .then((pushEndpoint) => apiService.rpc('user:logout', pushEndpoint ? { pushEndpoint } : {}))
            .catch(() => undefined);
        const timeout = new Promise((resolve) => setTimeout(resolve, 1500));
        void Promise.race([revoke, timeout]).finally(finish);
    }, [writePendingUser]);

    const handleNewUserSetup = useCallback(async (rsiHandle: string, verifyLater = false) => {
        if (!pendingUser) return;
        try {
            const user = await apiService.finalizeUserSetup({
                discordId: pendingUser.discordId,
                // No name or avatar: the server takes both from the signed rsiCodeToken.
                rsiHandle,
                // The displayed code rides along for the wire shape only — the server verifies
                // the RSI bio against the nonce inside rsiCodeToken, never this string.
                verificationCode: pendingUser.rsiVerificationCode,
                rsiCodeToken: pendingUser.rsiCodeToken,
                // The server ignores isAdmin and grants Admin only when adminSetupToken validates
                // — the in-app CLAIM step's proof.
                isAdmin: !!pendingUser.adminSetupToken,
                adminSetupToken: pendingUser.adminSetupToken,
                ...(verifyLater ? { verifyLater } : {}),
            });
            // ORDER IS LOAD-BEARING. The authed bundle FIRST: refreshUser sets currentUser and
            // needsSetup=false (and clears the identity) from the same batch, so DashboardApp
            // goes from the wizard's "Found it … TAKING YOU IN…" straight to the SetupWizard or
            // the dashboard. Clearing the identity BEFORE that round trip landed re-rendered the
            // founding wizard with no identity and needsSetup still true — a blank card under an
            // UNCLAIMED plate for the length of the heaviest request in the app. The finalize's
            // own user is the fallback only when the refresh did not bring one (a failed fetch).
            await refreshUser();
            setCurrentUser((current) => current ?? user);
            writePendingUser(null);
        } catch (error) {
            console.error("Finalize setup failed", error);
            throw error;
        }
    }, [pendingUser, refreshUser, writePendingUser]);

    // ---------------------------------------------------------------------------------------
    // The pre-session wire. Public actions: the pending identity's signed rsiCodeToken is the
    // credential, so each is refused before anything is read when it is missing or expired (a
    // 403 with the server's sentence — the wizard offers a fresh sign-in).
    // ---------------------------------------------------------------------------------------
    const claimOrg = useCallback(async (code: string): Promise<ClaimOrgResult> => {
        if (!pendingUser) throw new Error('Sign in with Discord before entering the setup code.');
        // The card says CASE-INSENSITIVE and every minter emits uppercase: the wire carries the
        // normalised code (the server trims + uppercases again — this keeps the client honest).
        const normalized = code.trim().toUpperCase();
        const res = await apiService.claimOrg({ code: normalized, discordId: pendingUser.discordId, rsiCodeToken: pendingUser.rsiCodeToken });
        if (res.claimed) {
            writePendingUser({ ...pendingUser, claimed: true, isAdminSetup: true, adminSetupToken: res.adminSetupToken });
        }
        return res;
    }, [pendingUser, writePendingUser]);

    const checkRsi = useCallback((rsiHandle: string): Promise<RsiCheckResult> => {
        if (!pendingUser) return Promise.reject(new Error('Sign in with Discord before verifying a handle.'));
        return apiService.checkRsi({ rsiHandle, discordId: pendingUser.discordId, rsiCodeToken: pendingUser.rsiCodeToken });
    }, [pendingUser]);

    const setPendingHandle = useCallback((rsiHandle: string) => {
        if (!pendingUser) return;
        writePendingUser({ ...pendingUser, rsiHandle });
    }, [pendingUser, writePendingUser]);

    // Adapter for the legacy `(action, payload, refresh: boolean)` shape that
    // AuthContext's simpleAction used. We translate `refresh === true` into
    // a call to refreshUser, and forward everything else to DataCore's
    // simpleAction. This keeps the ~40 wrapper methods below verbatim so
    // they're easy to grep and move into domain contexts in Phase 3.
    const simpleAction = useCallback((action: string, payload: any = {}, refresh: boolean = false) => {
        return coreSimpleAction(action, payload, refresh ? refreshUser : false);
    }, [coreSimpleAction, refreshUser]);

    // NO ROLE-NAME BYPASS. The server-side copy of this fast path was removed from the
    // user-field strip for the same reason (see lib/db/userFilters.ts).
    //
    // NOTE: several server handlers still carry their own `role === 'Admin'` bypass
    // (api/actions/academy.ts, blueprints.ts, fleet.ts, marketplace.ts, requests.ts,
    // operations.ts, user.ts, lib/db/users.ts, lib/maintenanceAdmin.ts). Those are the same
    // defect class and are tracked separately — this change does NOT depend on them being
    // gone. Dropping the bypass here only makes the UI narrower than the server, which is
    // the safe direction: a control that is hidden but would have been permitted is a
    // usability bug, whereas a control that is shown but refused is the lie we had before.
    // A genuine Admin is unaffected: repairDatabase syncs every row of `permissions` onto
    // the Admin role, so its `permissions` array already contains everything.
    //
    // permissionSatisfied applies the shared implication table
    // (lib/permissionImplications.ts) so the UI answers the same question the server
    // does: intel:view:clearance satisfies intel:view, and the academy ladder means
    // manage ⊇ instruct ⊇ view. Without it a Learning Manager granted only
    // academy:manage would see the Academy nav entry rendered OUT while the server
    // happily served them every academy read — the UI narrower than the server in a
    // way that looks like a missing feature rather than a permission problem.
    const hasPermission = useCallback((permission: string) => {
        if (!currentUser) return false;
        return permissionSatisfied(currentUser.permissions, permission);
    }, [currentUser]);

    // Duty (Foundation 03). Four actions, one in-flight flag: `isTogglingDuty`
    // (NavigationContext, read by the header) disables the control for the ACT
    // so a double-click cannot queue two starts. The refetch after each is the
    // 'duty' board only — refreshUser() re-downloaded the whole boot bundle per flip —
    // and it follows unawaited: each method resolves at the act's answer with that answer
    // and the board read (begun already), for a caller whose screen waits on it.
    // `payload.userId` is dispatcher-forced, so the member's own actions carry no id;
    // `targetUserId` is the one target field an officer names, and the server asserts
    // it in-org (clearShift) — never trusted here.
    const runDutyAction = useCallback(async (action: string, payload: Record<string, unknown>): Promise<DutyActTaken> => {
        setIsTogglingDuty(true);
        let answer: unknown;
        try {
            answer = await simpleAction(action, payload);
        } finally {
            setIsTogglingDuty(false);
        }
        return { answer, reads: dutyReadsNow(), board: Promise.resolve(refreshDuty()).catch(() => undefined) };
    }, [refreshDuty, dutyReadsNow, setIsTogglingDuty, simpleAction]);

    const startDuty = useCallback((input: { capability?: string | null; watchId?: string }) =>
        // An omitted role stays omitted: the server keeps a live row's role on a top-up and carries
        // a lapsed row's into "Start again" when none is named; an explicit null clears it. A watch
        // start sends the slot's id and nothing else.
        runDutyAction('duty:start', input.watchId !== undefined
            ? { watchId: input.watchId }
            : input.capability !== undefined ? { capability: input.capability } : {}), [runDutyAction]);
    const topUpDuty = useCallback(() => runDutyAction('duty:top_up', {}), [runDutyAction]);
    const endDuty = useCallback(() => runDutyAction('duty:end', {}), [runDutyAction]);
    const clearDuty = useCallback((targetUserId: number) => runDutyAction('admin:clear_duty', { targetUserId }), [runDutyAction]);
    const bringOnDuty = useCallback((targetUserId: number, capability: string | null) =>
        runDutyAction('duty:bring_on', capability ? { targetUserId, capability } : { targetUserId }), [runDutyAction]);
    const formCrew = useCallback((callsign: string) => runDutyAction('duty:form_crew', { callsign }), [runDutyAction]);
    const joinCrew = useCallback((elementId: string) => runDutyAction('duty:join_crew', { elementId }), [runDutyAction]);
    const leaveCrew = useCallback(() => runDutyAction('duty:leave_crew', {}), [runDutyAction]);
    const setCrewShip = useCallback((userShipId: number | null) => runDutyAction('duty:set_hull', { userShipId }), [runDutyAction]);
    const setCrewSeat = useCallback((seat: DutySeat) => runDutyAction('duty:set_seat', { seat }), [runDutyAction]);
    const standDownCrew = useCallback((elementId: string) => runDutyAction('duty:stand_down', { elementId }), [runDutyAction]);
    const standDownCrewAsOfficer = useCallback((elementId: string) => runDutyAction('duty:stand_down_crew', { elementId }), [runDutyAction]);

    // Wrappers — what's left after Phase 4 sweeps are the session-scoped
    // methods (user-self-service, claimAdminAccount, the duty methods,
    // announcements). Members admin methods moved to MembersContext (Phase
    // 4d); Warrant CRUD moved to OperationsContext (Phase 4e);
    // deleteIntelReport moved to IntelContext (Phase 4f); Operation CRUD
    // moved to OperationsContext (Phase 4a); Request CRUD (17 methods)
    // moved to RequestsContext (Phase 4g).

    // useCallback so these keep a STABLE identity — otherwise every Session re-render (toast/modal/nav/volume
    // churn via the contexts above) re-created them, defeating the value memo below and the useAuth() merge
    // that 127 files consume. The server emits nothing for a specialisations save, so your open record is
    // told here.
    const selfId = currentUser?.id ?? null;
    // A self save settles on the member's own record, never the boot bundle: the record is merged as a user_update naming us
    // merges it (the same spread), and the roster's own row lands from the SAME read by the by-id door. A session with no
    // roster (a Client) reads the record alone, so no roster is begun for it. False when the record could not be read.
    // A role can be raised with no signal (Sync members, the member's own sync on another device): a record whose role or
    // permissions are not the ones the last boot landed for is merged, then the boot is read, so every slice is the new role's.
    const rosterHoldsSelf = useMemo(() => selfId !== null && allUsers.some((u) => u.id === selfId), [allUsers, selfId]);
    const readSelf = useCallback(async (): Promise<boolean> => {
        if (selfId === null) return false;
        const mine = beginSelfRead();
        let full: User | null;
        try {
            full = rosterHoldsSelf ? await readEntityNow('users', selfId) : await fetchUserDetail(selfId);
        } catch (e) {
            console.warn('[Session] own record read failed after a save:', e);
            // A signal may have landed a new role since the boot: the record the session holds is asked about.
            await readBootIfAccessMoved(selfReadRef.current.record, selfReadRef.current.landed);
            return false;
        }
        if (!full) {
            await readBootIfAccessMoved(selfReadRef.current.record, selfReadRef.current.landed);
            return false;
        }
        const own = full;
        // A read that started later has landed (another save's, a signal's or a boot's): this one is older than what the session
        // holds and stands aside, and the record that landed is the one whose role is asked about.
        const landed = landSelfRead(mine, own);
        if (landed) setCurrentUser(prev => prev && prev.id === own.id ? landSelfRecord(prev, own) : prev);
        await readBootIfAccessMoved(landed ? own : selfReadRef.current.record, landed ? mine : selfReadRef.current.landed);
        return true;
    }, [selfId, rosterHoldsSelf, readEntityNow, fetchUserDetail, beginSelfRead, landSelfRead, readBootIfAccessMoved]);
    // A save the server accepted whose record could not be read back keeps what was saved on screen.
    const keepSaved = useCallback((saved: (held: User) => Partial<User>) => {
        setCurrentUser(prev => prev && prev.id === selfId ? { ...prev, ...saved(prev) } : prev);
    }, [selfId]);
    const updateUserSpecializations = useCallback(async (specIds: number[]) => {
        await simpleAction('user:update_specializations', { specializationIds: specIds });
        if (!(await readSelf())) await refreshUser();
        if (selfId !== null) touchMember(selfId);
    }, [simpleAction, readSelf, refreshUser, selfId, touchMember]);
    const updateDisplayName = useCallback(async (displayName: string | null) => {
        await simpleAction('user:update_display_name', { displayName });
        if (!(await readSelf())) keepSaved((held) => ({ displayName, name: displayName ?? held.discordName ?? held.name }));
    }, [simpleAction, readSelf, keepSaved]);
    const updateUserPreferences = useCallback(async (prefs: { timezone?: string | null; dateFormat?: DateFormatPreset | null }) => {
        await simpleAction('user:update_preferences', prefs);
        if (!(await readSelf())) keepSaved(() => prefs as Partial<User>);
    }, [simpleAction, readSelf, keepSaved]);
    const updateHomeLayout = useCallback(async (layout: HomeLayout | null) => {
        await simpleAction('user:update_home_layout', { layout });
        if (!(await readSelf())) keepSaved(() => ({ homeLayout: layout }));
    }, [simpleAction, readSelf, keepSaved]);
    // The server writes rsi_handle_pending (and the code) with no broadcast: the record read back is what opens and closes
    // the HandleChangeJourney gate in DashboardApp. Neither is ever guessed, so a record that could not be read is the boot's.
    const initiateRsiHandleUpdate = useCallback(async (handle: string) => {
        await simpleAction('user:initiate_rsi_update', { newHandle: handle });
        if (!(await readSelf())) await refreshUser();
    }, [simpleAction, readSelf, refreshUser]);
    // These two keep the boot: a verified handle claims the walk-in requests filed under it, and a role sync may PROMOTE
    // (Client to Member, Member to Dispatcher) with no user_update, so every slice in memory would stay the old role's.
    const verifyRsiHandleUpdate = useCallback(() => simpleAction('user:verify_rsi_update', {}, true), [simpleAction]);
    // Read-only: one look at the new profile for the pending code (user:check_rsi_update). The
    // watcher polls this; only verifyRsiHandleUpdate promotes.
    const checkRsiUpdate = useCallback((): Promise<RsiUpdateCheckResult> => simpleAction('user:check_rsi_update', {}), [simpleAction]);
    const cancelRsiHandleUpdate = useCallback(async (userId: number) => {
        await simpleAction('user:cancel_rsi_update', { userId });
        if (!(await readSelf())) await refreshUser();
    }, [simpleAction, readSelf, refreshUser]);
    const syncCurrentUserRoles = useCallback(() => simpleAction('user:sync_roles', {}, true), [simpleAction]);
    const deleteCurrentUser = useCallback(() => simpleAction('user:delete_self').then(() => logout()), [simpleAction, logout]);
    // Read-only, no refresh: the delete dialog's roles warning. The server answers for the caller
    // only; the dialog lands the answer through rolesAdminStandingOf.
    const checkDeleteSelf = useCallback((): Promise<DeleteSelfCheck> => simpleAction(CHECK_DELETE_SELF_ACTION, {}), [simpleAction]);
    // Announcement CRUD (addAnnouncement / updateAnnouncement /
    // deleteAnnouncement) moved to AnnouncementsContext. Consumers use
    // useAnnouncements() directly.
    const claimAdminAccount = useCallback((code: string) => simpleAction('org:claim', { code, userId: currentUser?.id }, true), [simpleAction, currentUser?.id]);

    const value = useMemo<SessionContextValue>(() => ({
        currentUser, pendingUser, isLoadingAuth, isInitialized, needsSetup, authError, clearAuthError, orgNotFound, banNotice, platformOutage, bootError, slug,
        login, logout, handleLogin: login, handleNewUserSetup, hasPermission, refreshUser,
        claimOrg, checkRsi, setPendingHandle, checkRsiUpdate,
        config, sessionStartTime: sessionStartTimeRef,
        startDuty, topUpDuty, endDuty, clearDuty, bringOnDuty, formCrew, joinCrew, leaveCrew, setCrewShip, setCrewSeat, standDownCrew, standDownCrewAsOfficer,
        updateUserSpecializations, updateDisplayName, updateUserPreferences, updateHomeLayout, initiateRsiHandleUpdate, verifyRsiHandleUpdate, cancelRsiHandleUpdate, syncCurrentUserRoles, deleteCurrentUser,
        checkDeleteSelf, claimAdminAccount,
    }), [
        currentUser, pendingUser, isLoadingAuth, isInitialized, needsSetup, authError, clearAuthError, orgNotFound, banNotice, platformOutage, bootError, slug,
        login, logout, handleNewUserSetup, hasPermission, refreshUser,
        claimOrg, checkRsi, setPendingHandle, checkRsiUpdate,
        config, sessionStartTimeRef, startDuty, topUpDuty, endDuty, clearDuty, bringOnDuty, formCrew, joinCrew, leaveCrew, setCrewShip, setCrewSeat, standDownCrew, standDownCrewAsOfficer,
        updateUserSpecializations, updateDisplayName, updateUserPreferences, updateHomeLayout, initiateRsiHandleUpdate, verifyRsiHandleUpdate, cancelRsiHandleUpdate, syncCurrentUserRoles, deleteCurrentUser,
        checkDeleteSelf, claimAdminAccount,
    ]);

    return <SessionContext value={value}>{children}</SessionContext>;
};

export const useSession = (): SessionContextValue => {
    const ctx = use(SessionContext);
    if (!ctx) throw new Error('useSession must be used within a SessionProvider');
    return ctx;
};

/**
 * Hook returning a formatter that respects the current user's `timezone` and
 * `dateFormat` preferences. Exposed here (used to live in AuthContext) so the
 * AuthContext shim can keep re-exporting it without an extra hop.
 *
 * The returned function accepts an optional `presetOverride` for one-off
 * renders that should ignore the user's preset (e.g. an admin debug screen
 * forcing ISO). The reference is stable as long as the underlying prefs
 * don't change, so passing it down through props is safe.
 */
export const useFormatDate = () => {
    const { currentUser } = useSession();
    const prefs = useMemo<FormatPrefs>(() => ({
        timezone: currentUser?.timezone,
        dateFormat: currentUser?.dateFormat,
    }), [currentUser?.timezone, currentUser?.dateFormat]);

    const formatDateTime = useCallback(
        (iso?: string | null, presetOverride?: DateFormatPreset) =>
            formatUserDateTime(iso, presetOverride ? { ...prefs, dateFormat: presetOverride } : prefs),
        [prefs],
    );
    const formatDate = useCallback(
        (iso?: string | null, presetOverride?: DateFormatPreset) =>
            formatUserDate(iso, presetOverride ? { ...prefs, dateFormat: presetOverride } : prefs),
        [prefs],
    );
    const formatTime = useCallback(
        (iso?: string | null, presetOverride?: DateFormatPreset) =>
            formatUserTime(iso, presetOverride ? { ...prefs, dateFormat: presetOverride } : prefs),
        [prefs],
    );

    // Default-callable: const fmt = useFormatDate(); fmt(iso) → date-time string.
    // Built as a fresh wrapper object (was mutating the memoized formatDateTime in
    // place, which react-hooks/immutability forbids). Stable while formatters/prefs are.
    const callable = useMemo(() => Object.assign(
        (iso?: string | null, presetOverride?: DateFormatPreset) => formatDateTime(iso, presetOverride),
        { date: formatDate, time: formatTime, prefs },
    ), [formatDateTime, formatDate, formatTime, prefs]);
    return callable;
};
