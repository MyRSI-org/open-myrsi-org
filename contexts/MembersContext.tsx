// MembersContext owns the Members domain slices and CRUD methods that were
// previously embedded in DataContext. This is Phase 3a of the context refactor
// — a behavior-preserving extraction. The shim invariant is: useData() still
// exposes every Members field with identical names and types, so the 220
// consumer files that import useData() continue to work without changes.
//
// Provider order: DataCoreProvider > MembersProvider > DataProvider.
// Members must mount OUTSIDE Data so DataContext can call useMembers() inside
// its body and re-expose the Members fields on its own context value.
//
// State slices owned here (12):
//   allUsers, ranks, units, roles, securityClearances, limitingMarkers,
//   specializationTags, certifications, commendations, syncedDiscordRoles,
//   rankMappings, roleMappings
//   + the duty board (Foundation 03): dutyMode, onDutyCount, shifts — the
//   server's reading, landed from 'main' and the 'duty' subset, never derived
//   from the roster's isDuty flag.
//
// Derived value:
//   members = directoryOf(allUsers, { clientRoleId }) — THE one definition of "in this org"
//             : the system Client ROLE ID is out, never a role name or the
//             derived tier (the tier only while the id is unknown) memberById =
//             members indexed by id (the member chip links only to an id in it)
//             myShift = the viewer's own shift row; shiftFor(userId) = anyone's
//             dutyUnknown / shiftsWithheld = the board's own honesty flags
//
// It also publishes the member chip's roster (components/shared/ui/surface/memberChipRoster.ts),
// so the chip resolves an id and draws the duty pip without a data context of its own.
//
// CRUD methods (21): see the inline groupings below.
//
// Realtime / state hydration: Members registers a slice setter with DataCore
// for each of its 12 slices (Phase 0b plumbing). When DataContext calls
// applyStateData(data) after fetching the 'main' / 'discord' / etc subset,
// those registered setters fire and populate Members's local state.
//
// Refresh callback: CRUD methods need to call fetchDataSubset('main') after
// their RPC succeeds. Since Members lives OUTSIDE Data, it can't read
// useData() directly (would cycle). Instead, DataContext registers its
// refreshMainState function with Members at mount via registerRefreshMainState,
// and Members's CRUD methods call refreshMainStateRef.current?.() after the
// RPC completes. This matches DataCore's registration pattern.

import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DUTY_COVER_RELAY_EVENT, REALTIME_RECONNECTED_EVENT, useDataCore } from './DataCoreContext';
import { useMainFollow, type MainLandings, type SaveOptions } from './useMainFollow';
import {
    inOrder, insertInOrder, landMember, landedCertification, landedCommendation, landedRank, landedRole, landedSpecialization, landedUnit,
    newIdOf, reordered, sentOnly, unitPatch, withPatch, withoutId, type StructureAction, type StructureSend,
} from './landing';
import apiService from '../services/apiService';
import { asCover } from '../components/views/personnel/duty/coverModel';
import type { RpcOptions } from '../services/apiService';
import {
    User, Rank, OrganizationalUnit, Role,
    SecurityClearance, LimitingMarker, SpecializationTag, Certification, Commendation,
    DiscordRole, DutyBoard, DutyCover, DutyElementWire, DutyMode, DutyMyWatch, DutyShiftWire, RoleDetails, RolePermissionsSaveResult,
    RolesOverview, RolePermissionsPreview, RoleChangeTest,
    ListMeta,
} from '../types';
import { dutyModeOf } from '../lib/duty';
import { pickListMeta } from '../lib/listMeta';
import { directoryOf } from '../lib/directory';
import type { FormatPrefs } from '../lib/time';
import { MemberChipRosterContext, type MemberChipRoster } from '../components/shared/ui/surface/memberChipRoster';
import { keepEqual } from '../lib/keepEqual';

/**
 * Where the roster read stands: `pending` until a roster read lands; `loaded` once one carried
 * the roster; `missing` when a roster read came back WITHOUT one (the read failed, or the viewer
 * is not sent a roster). The rows already held stay, but `missing` is never "nobody".
 */
export type RosterState = 'pending' | 'loaded' | 'missing';

/** The four cosmetic fields a unit's own people may change. */
/** A unit's four cosmetic fields; only the keys given are sent (the unit page saves one field at a time). */
export interface UnitDetailsUpdate {
    name?: string;
    motto?: string | null;
    description?: string | null;
    logoUrl?: string | null;
}

export interface MembersContextValue {
    // --- State slices (12) ---
    allUsers: User[];
    /**
     * The roster's honesty as the server read it (`lib/listMeta.ts`): the cap, how many
     * members came back, and whether members exist past the cap. Lands only WITH `allUsers`;
     * null until then, or when the server sent none or a malformed one — and null is never
     * "complete". A fetch-time fact: realtime by-id patches to `allUsers` do not touch it.
     */
    usersMeta: ListMeta | null;
    /**
     * Duty — Foundation 03. The org's mode, THE one on-duty reading and the shift board,
     * all as the server computed them (`getDutyReading` / `getDutyBoard`). Nothing here
     * is derived from the roster's `isDuty` flag any more: that flag is a dual-written
     * mirror, and a client that counted it disagreed with the reading the request form
     * shows a Client.
     */
    dutyMode: DutyMode;
    /** Live shifts, one per member; 0 when the mode is off. Lands from 'main' and every 'duty' refetch. */
    onDutyCount: number;
    /** Live + recently-lapsed rows. Empty for a viewer without user:toggle_duty (the server strips it). */
    shifts: DutyShiftWire[];
    /** The viewer's own row — what the header's control renders from. */
    myShift: DutyShiftWire | null;
    shiftFor: (userId: number) => DutyShiftWire | null;
    ranks: Rank[];
    units: OrganizationalUnit[];
    /** True once a read has carried the ranks (a failed list is left off the answer); until then `ranks` is not "none". */
    ranksLanded: boolean;
    /** True once a read has carried the units; until then `units` is not "none". */
    unitsLanded: boolean;
    roles: Role[];
    securityClearances: SecurityClearance[];
    limitingMarkers: LimitingMarker[];
    specializationTags: SpecializationTag[];
    certifications: Certification[];
    commendations: Commendation[];
    syncedDiscordRoles: DiscordRole[];
    rankMappings: Record<string, string>;
    roleMappings: Record<string, string>;

    // --- Derived ---
    /** The directory: every org member, Clients (by the system Client ROLE ID) out (lib/directory.ts). */
    members: User[];
    /** `members` by id. A chip links only to an id here; nothing resolves an id outside it. */
    memberById: ReadonlyMap<number, User>;
    /** The org's system Client role id from the boot bundle's orgMeta; null while not known. */
    clientRoleId: number | null;
    /** Where the roster read stands; `missing` is a failed or absent roster, never an empty org. */
    rosterState: RosterState;
    /** The board could not be read: nothing on it is a reading, never "nobody on duty". */
    dutyUnknown: boolean;
    /**
     * How many boards of the `duty` subset have landed as a reading: never one that could not be read, and never the board a
     * boot bundle nests, whose read is not ordered with them. What a duty act answered stands until the next.
     */
    dutyReads: number;
    /** The same count this moment, a board landed and not drawn yet included: an act's answer is marked with it. */
    dutyReadsNow: () => number;
    /** Duty runs, but this viewer is not sent the shift rows (`shifts` is empty for that reason). */
    shiftsWithheld: boolean;
    /**
     * The board's elements (Elements mode and above), crews first, as the server projected them for this viewer; empty
     * below Elements, while withheld and while unknown. Read from the board only: no fetch of their own.
     */
    elements: DutyElementWire[];
    /** The board's elements could not be read: never "no crews". */
    elementsUnknown: boolean;
    /** This viewer is not sent the elements (a Client by role id, or no toggle_duty or dispatch class). */
    elementsWithheld: boolean;
    /** The element the viewer's own shift sits in (their solo or their crew), from `elements`; null when none is known. */
    myElement: DutyElementWire | null;
    /**
     * The board's `myWatch` (Watches mode): the viewer's own running or next held slot within 24 hours and its handover;
     * null when the board carries none. Read again with the board, and on a cover signal while the viewer has one.
     */
    myWatch: DutyMyWatch | null;
    /** The board could not read the viewer's watch: never "no watch". */
    myWatchUnknown: boolean;

    // --- State setters (exposed for DataContext's optimisticUpdate branches
    //     that handle 'ranks' and 'organizational_units'; DataContext is INSIDE
    //     Members, so it consumes these setters via useMembers().) ---
    setAllUsers: React.Dispatch<React.SetStateAction<User[]>>;
    setRanks: React.Dispatch<React.SetStateAction<Rank[]>>;
    setUnits: React.Dispatch<React.SetStateAction<OrganizationalUnit[]>>;
    setRoles: React.Dispatch<React.SetStateAction<Role[]>>;
    setSecurityClearances: React.Dispatch<React.SetStateAction<SecurityClearance[]>>;
    setLimitingMarkers: React.Dispatch<React.SetStateAction<LimitingMarker[]>>;
    setSpecializationTags: React.Dispatch<React.SetStateAction<SpecializationTag[]>>;
    setCertifications: React.Dispatch<React.SetStateAction<Certification[]>>;
    setCommendations: React.Dispatch<React.SetStateAction<Commendation[]>>;
    setSyncedDiscordRoles: React.Dispatch<React.SetStateAction<DiscordRole[]>>;
    setRankMappings: React.Dispatch<React.SetStateAction<Record<string, string>>>;
    setRoleMappings: React.Dispatch<React.SetStateAction<Record<string, string>>>;

    // --- CRUD methods (21) ---
    addUnit: (data: any) => Promise<void>;
    updateUnit: (data: any) => Promise<void>;
    deleteUnit: (id: number) => Promise<void>;
    /**
     * A unit's four cosmetic fields through `unit:update_details`. Structural fields never
     * ride this path.
     */
    updateUnitDetails: (unitId: number, updates: UnitDetailsUpdate) => Promise<void>;

    /**
     * One Structure save (the console's queue sends them in turn): resolves at the server's answer, whatever `main` is doing,
     * lands what it can say in the slices, and `main` follows once.
     */
    sendStructure: StructureSend;

    addRank: (data: any) => Promise<void>;
    updateRank: (data: any) => Promise<void>;
    deleteRank: (id: number) => Promise<void>;

    addRole: (data: any) => Promise<void>;
    updateRole: (data: any) => Promise<void>;
    deleteRole: (id: number) => Promise<void>;
    getRoleDetails: (id: number) => Promise<RoleDetails>;
    updateRolePermissions: (id: number, perms: string[], baseVersion: string) => Promise<RolePermissionsSaveResult>;
    /**
     * The set list with its held-by-nobody / held-by-one report, the running diff of a proposed set (who gains, who
     * loses and who still holds it, the zero-holder and escalation answers), and one member against it.
     */
    getRolesOverview: () => Promise<RolesOverview>;
    previewRolePermissions: (id: number, perms: string[]) => Promise<RolePermissionsPreview>;
    testRoleChange: (id: number, perms: string[], targetUserId: number) => Promise<RoleChangeTest>;

    addSpecializationTag: (data: any) => Promise<void>;
    updateSpecializationTag: (data: any) => Promise<void>;
    deleteSpecializationTag: (id: number) => Promise<void>;

    addCertification: (data: any) => Promise<void>;
    updateCertification: (data: any) => Promise<void>;
    deleteCertification: (id: number) => Promise<void>;

    addCommendation: (data: any) => Promise<void>;
    updateCommendation: (data: any) => Promise<void>;
    deleteCommendation: (id: number) => Promise<void>;

    syncDiscordRoles: () => Promise<void>;
    updateRankMapping: (discordRoleId: string, rankId: string, roleId?: string) => Promise<void>;

    // --- User admin methods (Phase 4d — moved from SessionContext) ---
    /** `opts` is the per-call RPC option: the dispatch console's page-hide flush passes
     *  `{ keepalive: true }` for a radio move so the write outlives the document. */
    updateUserRecord: (id: number, data: any, opts?: RpcOptions) => Promise<void>;
    awardCertification: (userId: number, certId: number) => Promise<void>;
    awardCommendation: (userId: number, commendId: number, reason: string) => Promise<void>;
    addConductEntry: (userId: number, type: string, reason: string) => Promise<void>;
    revokeCertification: (userId: number, certId: number) => Promise<void>;
    revokeCommendation: (commendId: number) => Promise<void>;
    /** levelId undefined: the level is not changed (markers only); reason: the vetting case's line (the held level with one renews it). */
    updateUserClearance: (userId: number, levelId: number | null | undefined, markerIds: number[], reason?: string) => Promise<void>;
    promoteUserToMember: (id: number) => Promise<void>;

    // --- Refresh registration ---
    /** DataContext calls this in a useEffect once its `refreshMainState` is
     *  defined. Members's CRUD methods invoke the registered fn after their
     *  RPC completes so consumers see the new state without waiting for a
     *  realtime broadcast (websocket-reconnect fallback, same intent as the
     *  existing chained fetchDataSubset('main') pattern). */
    registerRefreshMainState: (fn: () => Promise<void> | void, landings?: MainLandings) => () => void;
    /** Same pattern, but for the 'discord' subset — used by syncDiscordRoles
     *  and updateRankMapping which historically refreshed the discord subset. */
    registerRefreshDiscord: (fn: () => Promise<void> | void) => () => void;
    /** Same pattern for the 'duty' subset. SessionContext's duty methods (start /
     *  top-up / end / clear) chain this after their RPC instead of refreshUser():
     *  a duty flip used to re-download the WHOLE boot bundle, and a top-up every
     *  three hours on a big roster multiplied that. */
    registerRefreshDuty: (fn: () => Promise<void> | void) => () => void;
    /** The registered 'duty' refetch (forced past the 2 s dedupe); a no-op until DataContext mounts. */
    refreshDuty: () => Promise<void>;
    /** The registered 'main' refetch (the roster's read); a no-op until DataContext mounts. */
    refreshRoster: () => Promise<void>;
    /** Owe one `main` re-read, coalesced over a run of saves and never awaited (contexts/useMainFollow.ts). */
    refreshRosterSoon: () => void;

    /**
     * The watch cover (`duty_cover`), read only while a screen shows it (the Cover or the Rota tab): `watchCover` reads
     * the week now and again on each `duty_update { part: 'cover' }` and after a reconnect, until the returned unwatch.
     * `cover` is the last read of the watched week (`failed`: Unavailable, never "no gaps").
     */
    cover: CoverRead;
    watchCover: (week: string | null, timeZone: string) => () => void;
    refreshCover: () => Promise<void>;
    /** The member's watch verbs (user:toggle_duty, their own; no reason asked) and the keeper's (request:dispatch). Each re-reads the cover and the board. */
    /** A claim and a drop resolve at the act's answer; the cover and the board are read again behind it. */
    claimWatch: (watchId: string) => Promise<void>;
    dropWatch: (watchId: string) => Promise<void>;
    addWatches: (input: AddWatchesInput) => Promise<number>;
    repeatWatchWeek: (weekOf: string, timeZone: string) => Promise<number>;
    removeWatch: (watchId: string) => Promise<void>;
}

/** Where the cover read stands for the week a screen watches. */
export type CoverReadState = 'idle' | 'loading' | 'ready' | 'failed';
export interface CoverRead {
    week: string | null;
    zone: string;
    state: CoverReadState;
    /** The read itself; kept while the same week is re-read, cleared by a failed read. */
    cover: DutyCover | null;
}
/** The keeper's Add watches: a pattern of days and times over 1 to 4 weeks, in the keeper's zone (lib/dutyWatch.ts). */
export interface AddWatchesInput {
    capability: string | null;
    weekOf: string;
    days: number[];
    start: string;
    end: string;
    weeks: number;
    timeZone: string;
}

const MembersContext = createContext<MembersContextValue | null>(null);

/** A member act lands its own by-id read, begun after the answer: nothing it sent is drawn. */
const READS_ITS_OWN: SaveOptions = { drawsSent: false };

/**
 * The duty board inside a state payload, whichever way it rides: the 'duty' subset
 * response IS the board (`{ mode, onDutyCount, shifts }` at the top level — api/query.ts
 * returns getDutyBoard() as the state), while the boot bundle and 'main' nest it as
 * `duty`. Null when the payload carries neither, so an unrelated subset ('discord',
 * 'hr', …) passing through applyStateData leaves the slice alone.
 */
const dutyBoardOf = (data: any): Partial<DutyBoard> | null => {
    if (data?.duty && typeof data.duty === 'object') return data.duty as Partial<DutyBoard>;
    if (Array.isArray(data?.shifts)) return data as Partial<DutyBoard>;
    return null;
};

/**
 * True for a payload that is a ROSTER read: 'main' or the boot bundle. Both come from
 * getMainState, which says a roster it could not read (`rosterUnread`) and reads the org's ranks
 * in the same call as the roster, and no other subset carries either. So a payload with one of them
 * and no `users` is a roster read whose roster did not come (the read failed, or the viewer is not
 * sent one), never an unrelated subset.
 */
const isRosterRead = (data: any): boolean => data?.rosterUnread === true || Array.isArray(data?.ranks);

export const MembersProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { rpcAction, registerSliceSetter, touchMember } = useDataCore();

    // --- 12 state slices ---
    const [allUsers, setAllUsers] = useState<User[]>([]);
    const [usersMeta, setUsersMeta] = useState<ListMeta | null>(null);
    const [ranks, setRanks] = useState<Rank[]>([]);
    const [units, setUnits] = useState<OrganizationalUnit[]>([]);
    const [ranksLanded, setRanksLanded] = useState(false);
    const [unitsLanded, setUnitsLanded] = useState(false);
    const [roles, setRoles] = useState<Role[]>([]);
    const [securityClearances, setSecurityClearances] = useState<SecurityClearance[]>([]);
    const [limitingMarkers, setLimitingMarkers] = useState<LimitingMarker[]>([]);
    const [specializationTags, setSpecializationTags] = useState<SpecializationTag[]>([]);
    const [certifications, setCertifications] = useState<Certification[]>([]);
    const [commendations, setCommendations] = useState<Commendation[]>([]);
    const [syncedDiscordRoles, setSyncedDiscordRoles] = useState<DiscordRole[]>([]);
    const [rankMappings, setRankMappings] = useState<Record<string, string>>({});
    const [roleMappings, setRoleMappings] = useState<Record<string, string>>({});

    // The org's system Client role id, from the boot bundle's orgMeta (lib/db.ts getState). The
    // directory keys on it, never on the derived tier: a member on a permission-light custom role
    // derives to the Client TIER and used to drop out of every list and count here.
    const [clientRoleId, setClientRoleId] = useState<number | null>(null);
    const [rosterState, setRosterState] = useState<RosterState>('pending');
    const [dutyUnknown, setDutyUnknown] = useState(false);
    const [dutyReads, setDutyReads] = useState(0);
    const dutyReadsRef = useRef(0);
    const dutyReadsNow = useCallback(() => dutyReadsRef.current, []);
    const [shiftsWithheld, setShiftsWithheld] = useState(false);
    // The viewer's time preferences, for the member chip's duty line (the same two fields
    // useFormatDate reads). Members mounts outside Session, so it takes them from the bundle.
    const [viewerPrefs, setViewerPrefs] = useState<FormatPrefs>({});

    // THE directory: the "internal org members" picker and count source vs the broader
    // allUsers, which includes Clients. One predicate for every list and count.
    const members = useMemo(() => directoryOf(allUsers, { clientRoleId }), [allUsers, clientRoleId]);
    const memberById = useMemo<ReadonlyMap<number, User>>(() => new Map(members.map(m => [m.id, m] as const)), [members]);

    /**
     * Duty (Foundation 03). ONE source, deliberately: the server's reading, for every
     * caller. The board is refetched on every duty_update, so the scalar is as live as
     * the roster ever was, and the roster's `isDuty` is now a dual-written mirror
     * nobody counts.
     *
     * `viewerId` is the current user's id as the boot bundle carries it. Members mounts
     * OUTSIDE Session, so it cannot read currentUser; the bundle that sets currentUser
     * (refreshUser → setStateFromData → applyStateData) passes through here first.
     */
    const [dutyMode, setDutyMode] = useState<DutyMode>('availability');
    const [onDutyCount, setOnDutyCount] = useState(0);
    const [shifts, setShifts] = useState<DutyShiftWire[]>([]);
    const [viewerId, setViewerId] = useState<number | null>(null);

    // The board by member, indexed once a landing: a page of chips asks for every row it draws. A member's first row answers,
    // as a scan of the board would.
    const shiftByMember = useMemo(() => {
        const byMember = new Map<number, DutyShiftWire>();
        for (const s of shifts) if (!byMember.has(s.userId)) byMember.set(s.userId, s);
        return byMember;
    }, [shifts]);
    const shiftFor = useCallback((userId: number): DutyShiftWire | null => shiftByMember.get(userId) ?? null, [shiftByMember]);
    const myShift = useMemo(
        () => (viewerId === null ? null : shiftByMember.get(viewerId) ?? null),
        [shiftByMember, viewerId],
    );
    // The board's elements land with the board (the slice setter below), never fetched on their own.
    const [elements, setElements] = useState<DutyElementWire[]>([]);
    const [elementsUnknown, setElementsUnknown] = useState(false);
    const [elementsWithheld, setElementsWithheld] = useState(false);
    const myElement = useMemo(
        () => (myShift === null ? null : elements.find(e => e.members.some(m => m.shiftId === myShift.id)) ?? null),
        [elements, myShift],
    );
    // The viewer's own watch line lands with the board too (Watches mode), never fetched on its own.
    const [myWatch, setMyWatch] = useState<DutyMyWatch | null>(null);
    const [myWatchUnknown, setMyWatchUnknown] = useState(false);

    // --- Refresh-callback registration plumbing ---
    // DataContext defines refreshMainState/refreshDiscord and registers them
    // here on mount; Members's CRUD methods call the registered fn via ref to
    // avoid re-creating callbacks on every Data render. Using a ref also lets
    // CRUD method identities stay stable across refresh-fn changes.
    const refreshMainStateRef = useRef<(() => Promise<void> | void) | null>(null);
    const refreshDiscordRef = useRef<(() => Promise<void> | void) | null>(null);
    const refreshDutyRef = useRef<(() => Promise<void> | void) | null>(null);
    const mainLandingsRef = useRef<MainLandings | null>(null);

    const registerRefreshMainState = useCallback((fn: () => Promise<void> | void, landings?: MainLandings) => {
        refreshMainStateRef.current = fn;
        mainLandingsRef.current = landings ?? null;
        return () => {
            if (refreshMainStateRef.current !== fn) return;
            refreshMainStateRef.current = null;
            mainLandingsRef.current = null;
        };
    }, []);
    const registerRefreshDiscord = useCallback((fn: () => Promise<void> | void) => {
        refreshDiscordRef.current = fn;
        return () => {
            if (refreshDiscordRef.current === fn) refreshDiscordRef.current = null;
        };
    }, []);
    const registerRefreshDuty = useCallback((fn: () => Promise<void> | void) => {
        refreshDutyRef.current = fn;
        return () => {
            if (refreshDutyRef.current === fn) refreshDutyRef.current = null;
        };
    }, []);

    const readMain = useCallback(async () => {
        const fn = refreshMainStateRef.current;
        if (fn) await fn();
    }, []);
    const { soon: refreshMainSoon, now: refreshMain, save } = useMainFollow(readMain, mainLandingsRef);
    const refreshDiscord = useCallback(async () => {
        const fn = refreshDiscordRef.current;
        if (fn) await fn();
    }, []);
    const refreshDuty = useCallback(async () => {
        const fn = refreshDutyRef.current;
        if (fn) await fn();
    }, []);

    // --- Slice-setter registration (Phase 0b plumbing) --- Each setter applies
    // its slice of a bulk-state payload. When DataContext (or any caller)
    // invokes applyStateData(data) on DataCore, every registered setter runs
    // — populating Members state from the response of a 'main' / 'discord' /
    // etc subset fetch.
    //
    // Each lands through keepEqual (lib/keepEqual.ts); a refetch that answers what the slice holds keeps its identity,
    // so a memo reading it commits nothing, and one row that moved leaves every other row the object it was.
    useEffect(() => {
        const cleanups = [
            // The roster's meta lands only WITH the roster: new rows never pair with an old meta
            // — a missing or malformed one lands as null ("not known complete"), rebuilt to its
            // four keys by pickListMeta. A payload with no `users` says nothing about the roster,
            // EXCEPT a roster read that came back without one: `main` or the boot bundle whose
            // roster read failed (lib/db.ts getMainState omits `users` and `usersMeta` together).
            // The rows this tab already holds stay, but they are no longer known to be current,
            // so the meta goes to null and nothing may claim the roster complete.
            registerSliceSetter('users', (data: any) => {
                if (data.users) {
                    setAllUsers(prev => keepEqual(prev, data.users));
                    setUsersMeta(prev => keepEqual(prev, pickListMeta(data.usersMeta)));
                    setRosterState('loaded');
                } else if (isRosterRead(data)) {
                    setUsersMeta(null);
                    setRosterState('missing');
                }
            }),
            // The Client ROLE ID rides orgMeta; `null` from the server means the org has none.
            registerSliceSetter('orgMeta', (data: any) => {
                if (!data.orgMeta || typeof data.orgMeta !== 'object') return;
                const id = data.orgMeta.clientRoleId;
                setClientRoleId(typeof id === 'number' && Number.isInteger(id) ? id : null);
            }),
            // Guarded on `!== undefined`, NOT truthiness: zero on duty is the value
            // that actually gates the Client request form, and `if (data.onDutyCount)`
            // would drop exactly that case and leave a stale non-zero count behind.
            // 'main' carries the scalar + the mode (getMainState → getDutyReading); a
            // Client with no roster gets the reading from nowhere else.
            registerSliceSetter('onDutyCount', (data: any) => { if (data.onDutyCount !== undefined) setOnDutyCount(Number(data.onDutyCount) || 0); }),
            registerSliceSetter('dutyMode', (data: any) => { if (data.dutyMode !== undefined) setDutyMode(dutyModeOf(data)); }),
            // The board: the 'duty' subset IS one (top level), the boot bundle nests it as `duty`.
            // Same !== undefined guard — 0 is the gating value here too. The board's two honesty
            // flags land WITH the board and are cleared by the next board that does not carry them:
            // a board that failed once is not unknown for ever.
            registerSliceSetter('duty', (data: any) => {
                const board = dutyBoardOf(data);
                if (!board) return;
                // A board that could not be read carries a stand-in mode, never the org's: the one held stays.
                if (board.mode !== undefined && board.unknown !== true) setDutyMode(dutyModeOf({ dutyMode: board.mode }));
                if (board.onDutyCount !== undefined) setOnDutyCount(Number(board.onDutyCount) || 0);
                const boardShifts = board.shifts;
                if (Array.isArray(boardShifts)) setShifts(prev => keepEqual(prev, boardShifts));
                setDutyUnknown(board.unknown === true);
                if (board === data && board.unknown !== true) {
                    dutyReadsRef.current += 1;
                    setDutyReads(dutyReadsRef.current);
                }
                setShiftsWithheld(board.shiftsWithheld === true);
                // Absent below Elements, withheld or unknown, so a board without them clears the last ones.
                setElements(prev => keepEqual(prev, Array.isArray(board.elements) ? board.elements : []));
                setElementsUnknown(board.elementsUnknown === true);
                setElementsWithheld(board.elementsWithheld === true);
                // Absent when the viewer holds none, below Watches and for a Client, so a board without it clears it.
                setMyWatch(prev => keepEqual(prev, board.myWatch && typeof board.myWatch === 'object' ? board.myWatch : null));
                setMyWatchUnknown(board.myWatchUnknown === true);
            }),
            registerSliceSetter('currentUser', (data: any) => {
                const me = data.currentUser;
                const id = me?.id;
                if (typeof id === 'number') setViewerId(id);
                if (me && typeof me === 'object') {
                    setViewerPrefs(prev => keepEqual(prev, {
                        timezone: typeof me.timezone === 'string' ? me.timezone : null,
                        dateFormat: typeof me.dateFormat === 'string' ? me.dateFormat : null,
                    }));
                }
            }),
            registerSliceSetter('ranks', (data: any) => { if (Array.isArray(data.ranks)) { setRanks(prev => keepEqual(prev, data.ranks)); setRanksLanded(true); } }),
            registerSliceSetter('units', (data: any) => { if (Array.isArray(data.units)) { setUnits(prev => keepEqual(prev, data.units)); setUnitsLanded(true); } }),
            registerSliceSetter('roles', (data: any) => { if (data.roles) setRoles(prev => keepEqual(prev, data.roles)); }),
            registerSliceSetter('securityClearances', (data: any) => { if (data.securityClearances) setSecurityClearances(prev => keepEqual(prev, data.securityClearances)); }),
            registerSliceSetter('limitingMarkers', (data: any) => { if (data.limitingMarkers) setLimitingMarkers(prev => keepEqual(prev, data.limitingMarkers)); }),
            registerSliceSetter('specializationTags', (data: any) => { if (data.specializationTags) setSpecializationTags(prev => keepEqual(prev, data.specializationTags)); }),
            registerSliceSetter('certifications', (data: any) => { if (data.certifications) setCertifications(prev => keepEqual(prev, data.certifications)); }),
            registerSliceSetter('commendations', (data: any) => { if (data.commendations) setCommendations(prev => keepEqual(prev, data.commendations)); }),
            registerSliceSetter('syncedDiscordRoles', (data: any) => { if (data.syncedDiscordRoles) setSyncedDiscordRoles(prev => keepEqual(prev, data.syncedDiscordRoles)); }),
            registerSliceSetter('rankMappings', (data: any) => { if (data.rankMappings) setRankMappings(prev => keepEqual(prev, data.rankMappings)); }),
            registerSliceSetter('roleMappings', (data: any) => { if (data.roleMappings) setRoleMappings(prev => keepEqual(prev, data.roleMappings)); }),
        ];
        return () => cleanups.forEach(unreg => unreg());
    }, [registerSliceSetter]);

    // --- CRUD methods (21) ---
    // One rule for every save here (useMainFollow's `save`): the write answers, what the server accepted lands in its slice (an
    // update or a delete as sent, an add as the row the write returned), the wrapper resolves, and `main` follows once. A save
    // whose answer cannot be landed (no id came back, the member's own read failed) waits for `main` instead. `main` corrects
    // what the server cleaned and everything the sent fields cannot say.

    /** What a Structure write lands once the server has accepted it; false when its answer names no row. */
    const landStructureWrite = useCallback((action: StructureAction, sent: any, answer: unknown): boolean => {
        switch (action) {
            case 'admin:add_unit': {
                const unit = landedUnit(answer, sent);
                if (unit) setUnits(prev => insertInOrder(prev, unit));
                return unit !== null;
            }
            case 'admin:update_unit':
                setUnits(prev => ('parentUnitId' in sent || 'sortOrder' in sent ? inOrder(withPatch(prev, sent.id, unitPatch(sent))) : withPatch(prev, sent.id, unitPatch(sent))));
                return true;
            case 'admin:delete_unit': setUnits(prev => withoutId(prev, sent.unitId)); return true;
            case 'admin:reorder_units': setUnits(prev => reordered(prev, sent.ids)); return true;
            case 'admin:add_rank': {
                const id = newIdOf(answer);
                if (id !== null) setRanks(prev => insertInOrder(prev, landedRank(id, sent, prev)));
                return id !== null;
            }
            case 'admin:update_rank':
                setRanks(prev => withPatch(prev, sent.id, sentOnly({ name: sent.name, iconUrl: sent.iconUrl, sortOrder: sent.sortOrder ?? undefined })));
                return true;
            case 'admin:delete_rank': setRanks(prev => withoutId(prev, sent.rankId)); return true;
            case 'admin:reorder_ranks': setRanks(prev => reordered(prev, sent.ids)); return true;
            case 'admin:update_clearance':
                setSecurityClearances(prev => withPatch(prev, sent.id, sentOnly({ name: sent.name, description: sent.description })));
                return true;
            case 'admin:add_marker': {
                const id = newIdOf(answer);
                if (id !== null) setLimitingMarkers(prev => (prev.some(m => m.id === id) ? prev : [...prev, { id, name: sent.name, code: sent.code, description: sent.description, syncRestricted: sent.syncRestricted }]));
                return id !== null;
            }
            case 'admin:update_marker':
                setLimitingMarkers(prev => withPatch(prev, sent.id, sentOnly({ name: sent.name, code: sent.code, description: sent.description, syncRestricted: sent.syncRestricted })));
                return true;
            case 'admin:delete_marker': setLimitingMarkers(prev => withoutId(prev, sent.id)); return true;
            // The positions and who is posted where: the chart draws them, and `main` brings them to the rest.
            default: return true;
        }
    }, []);

    const sendStructure = useCallback<StructureSend>((action, payload) => new Promise((resolve, reject) => {
        // It never waits for a `main`, so nothing here may be dropped as late either: what it lands, the follow corrects.
        save(async () => {
            const answer = await rpcAction(action, payload);
            resolve(answer);
            return answer;
        }, (answer) => landStructureWrite(action, payload, answer), { drawsSent: false }).catch(reject);
    }), [rpcAction, save, landStructureWrite]);

    // --- Units ---
    const addUnit = useCallback((data: any): Promise<void> =>
        save(() => rpcAction('admin:add_unit', data), (row) => landStructureWrite('admin:add_unit', data, row)),
    [rpcAction, save, landStructureWrite]);

    const updateUnit = useCallback((data: any): Promise<void> =>
        save(() => rpcAction('admin:update_unit', data), () => landStructureWrite('admin:update_unit', data, null), { order: `unit:${data.id}` }),
    [rpcAction, save, landStructureWrite]);

    const deleteUnit = useCallback((id: number): Promise<void> =>
        save(() => rpcAction('admin:delete_unit', { unitId: id }), () => landStructureWrite('admin:delete_unit', { unitId: id }, null)),
    [rpcAction, save, landStructureWrite]);

    // The leader's path. The payload is rebuilt key by key, so nothing structural can ride along.
    const updateUnitDetails = useCallback((unitId: number, updates: UnitDetailsUpdate): Promise<void> => {
        // The four cosmetic fields and only those, and only the ones given: a field saved alone writes its own column.
        const sent: UnitDetailsUpdate = {};
        if (updates.name !== undefined) sent.name = updates.name;
        if (updates.motto !== undefined) sent.motto = updates.motto;
        if (updates.description !== undefined) sent.description = updates.description;
        if (updates.logoUrl !== undefined) sent.logoUrl = updates.logoUrl;
        return save(() => rpcAction('unit:update_details', { unitId, updates: sent }), () => {
            setUnits(prev => withPatch(prev, unitId, unitPatch({ ...sent })));
            return true;
        }, { order: `unit:${unitId}` });
    }, [rpcAction, save]);

    // --- Ranks ---
    const addRank = useCallback((data: any): Promise<void> =>
        save(() => rpcAction('admin:add_rank', data), (answer) => landStructureWrite('admin:add_rank', data, answer)),
    [rpcAction, save, landStructureWrite]);

    const updateRank = useCallback((data: any): Promise<void> =>
        save(() => rpcAction('admin:update_rank', data), () => landStructureWrite('admin:update_rank', data, null), { order: `rank:${data.id}` }),
    [rpcAction, save, landStructureWrite]);

    const deleteRank = useCallback((id: number): Promise<void> =>
        save(() => rpcAction('admin:delete_rank', { rankId: id }), () => landStructureWrite('admin:delete_rank', { rankId: id }, null)),
    [rpcAction, save, landStructureWrite]);

    // --- Roles ---
    const addRole = useCallback((data: any): Promise<void> =>
        save(() => rpcAction('admin:add_role', { roleData: data }), (answer) => {
            const id = newIdOf(answer);
            if (id !== null) setRoles(prev => insertInOrder(prev, landedRole(id, data)));
            return id !== null;
        }),
    [rpcAction, save]);

    const updateRole = useCallback((data: any): Promise<void> =>
        save(() => rpcAction('admin:update_role', { roleData: data }), () => {
            setRoles(prev => withPatch(prev, data.id, sentOnly({ name: data.name, description: data.description })));
            return true;
        }, { order: `role:${data.id}` }),
    [rpcAction, save]);

    const deleteRole = useCallback((id: number): Promise<void> =>
        save(() => rpcAction('admin:delete_role', { roleId: id }), () => {
            setRoles(prev => withoutId(prev, id));
            return true;
        }),
    [rpcAction, save]);

    const getRoleDetails = useCallback((id: number) =>
        rpcAction('admin:get_role_details', { roleId: id }),
    [rpcAction]);

    // `baseVersion` is the one get_role_details returned: the server refuses a save against a
    // role that changed since (409 STALE_PREVIEW) and returns the role's new version.
    // Nothing of a set's permissions is in a slice here: its holders hear the bulk `user_update`, and `main` follows.
    const updateRolePermissions = useCallback((id: number, perms: string[], baseVersion: string): Promise<RolePermissionsSaveResult> =>
        save(() => rpcAction('admin:update_role_permissions', { roleId: id, permissionNames: perms, baseVersion }), () => true, { drawsSent: false }),
    [rpcAction, save]);

    // The editor's three reads. No refresh: nothing is written.
    const getRolesOverview = useCallback((): Promise<RolesOverview> =>
        rpcAction('admin:get_roles_overview', {}),
    [rpcAction]);

    const previewRolePermissions = useCallback((id: number, perms: string[]): Promise<RolePermissionsPreview> =>
        rpcAction('admin:preview_role_permissions', { roleId: id, permissionNames: perms }),
    [rpcAction]);

    const testRoleChange = useCallback((id: number, perms: string[], targetUserId: number): Promise<RoleChangeTest> =>
        rpcAction('admin:test_role_change', { roleId: id, permissionNames: perms, targetUserId }),
    [rpcAction]);

    // --- Specialization Tags ---
    const addSpecializationTag = useCallback((tagData: any): Promise<void> =>
        save(() => rpcAction('admin:add_specialization', { tagData }), (answer) => {
            const id = newIdOf(answer);
            if (id !== null) setSpecializationTags(prev => insertInOrder(prev, landedSpecialization(id, tagData)));
            return id !== null;
        }),
    [rpcAction, save]);

    const updateSpecializationTag = useCallback((tagData: any): Promise<void> =>
        save(() => rpcAction('admin:update_specialization', { tagData }), () => {
            setSpecializationTags(prev => prev.map(t => (t.id === tagData.id ? landedSpecialization(t.id, tagData, t) : t)));
            return true;
        }, { order: `specialization:${tagData.id}` }),
    [rpcAction, save]);

    const deleteSpecializationTag = useCallback((tagId: number): Promise<void> =>
        save(() => rpcAction('admin:delete_specialization', { tagId }), () => {
            setSpecializationTags(prev => withoutId(prev, tagId));
            return true;
        }),
    [rpcAction, save]);

    // --- Certifications ---
    const addCertification = useCallback((certData: any): Promise<void> =>
        save(() => rpcAction('admin:add_certification', { certData }), (answer) => {
            const id = newIdOf(answer);
            if (id !== null) setCertifications(prev => insertInOrder(prev, landedCertification(id, certData)));
            return id !== null;
        }),
    [rpcAction, save]);

    const updateCertification = useCallback((certData: any): Promise<void> =>
        save(() => rpcAction('admin:update_certification', { certData }), () => {
            setCertifications(prev => prev.map(c => (c.id === certData.id ? landedCertification(c.id, certData, c) : c)));
            return true;
        }, { order: `certification:${certData.id}` }),
    [rpcAction, save]);

    const deleteCertification = useCallback((certId: number): Promise<void> =>
        save(() => rpcAction('admin:delete_certification', { certId }), () => {
            setCertifications(prev => withoutId(prev, certId));
            return true;
        }),
    [rpcAction, save]);

    // --- Commendations --- Never the value or the ribbon the console sent: the slice is every member's read (lib/db.ts'
    // catalogue read).
    const addCommendation = useCallback((commendData: any): Promise<void> =>
        save(() => rpcAction('admin:add_commendation', { commendData }), (answer) => {
            const id = newIdOf(answer);
            if (id !== null) setCommendations(prev => insertInOrder(prev, landedCommendation(id, commendData)));
            return id !== null;
        }),
    [rpcAction, save]);

    const updateCommendation = useCallback((commendData: any): Promise<void> =>
        save(() => rpcAction('admin:update_commendation', { commendData }), () => {
            setCommendations(prev => prev.map(c => (c.id === commendData.id ? landedCommendation(c.id, commendData, c) : c)));
            return true;
        }, { order: `commendation:${commendData.id}` }),
    [rpcAction, save]);

    const deleteCommendation = useCallback((commendId: number): Promise<void> =>
        save(() => rpcAction('admin:delete_commendation', { commendId }), () => {
            setCommendations(prev => withoutId(prev, commendId));
            return true;
        }),
    [rpcAction, save]);

    // --- Discord sync ---
    const syncDiscordRoles = useCallback(async () => {
        await rpcAction('admin:sync_discord_roles', {});
        await refreshDiscord();
    }, [rpcAction, refreshDiscord]);

    // updateRankMapping is special: it does an optimistic LOCAL write (to
    // both rankMappings AND roleMappings if a roleId was provided) BEFORE
    // dispatching the RPC, then refreshes on success OR failure. A refusal
    // (the escalation guard on a set mapping) is re-thrown after the refresh
    // has put the saved mapping back, so the Discord page can say it in words.
    const updateRankMapping = useCallback(async (discordRoleId: string, rankId: string, roleId?: string) => {
        setRankMappings(prev => ({ ...prev, [discordRoleId]: rankId }));
        if (roleId !== undefined) setRoleMappings(prev => ({ ...prev, [discordRoleId]: roleId }));
        try {
            await rpcAction('admin:update_rank_mapping', { discordRoleId, rankId, roleId });
        } catch (e) {
            void refreshDiscord();
            throw e;
        }
        await refreshDiscord();
    }, [rpcAction, refreshDiscord]);

    // --- User admin methods (Phase 4d) ---
    // After the write, the member's own row is read by id (it STARTS after the answer, so it holds the write), lands in the
    // roster, and the act resolves; `main` follows. The read is the same permission- and clearance-stripped row a
    // `user_update` patch lands. One that cannot be read (a failure, a 403, a member gone) waits for `main`, as every one of
    // these did. One overtaken (a read of this member, or a `main`, that began after it has landed) lands nothing: what is
    // drawn holds this write too and is newer.
    const memberReadSeqRef = useRef(0);
    const memberReadLandedRef = useRef(new Map<number, number>());
    const landMemberById = useCallback(async (userId: number): Promise<boolean> => {
        const mark = mainLandingsRef.current?.begun() ?? 0;
        const seq = ++memberReadSeqRef.current;
        let row: User | null;
        try {
            row = await apiService.getUserDetail(userId);
        } catch {
            return false;
        }
        if (!row || row.id !== userId) return false;
        if (seq < (memberReadLandedRef.current.get(userId) ?? 0) || mainLandingsRef.current?.landedSince(mark)) return true;
        memberReadLandedRef.current.set(userId, seq);
        const landed = row;
        setAllUsers(prev => landMember(prev, landed));
        return true;
    }, []);

    const updateUserRecord = useCallback((userId: number, data: any, opts?: RpcOptions): Promise<void> =>
        save(() => rpcAction('admin:update_user', { targetUserId: userId, ...data }, opts), () => landMemberById(userId), READS_ITS_OWN),
    [rpcAction, save, landMemberById]);

    const awardCertification = useCallback((userId: number, certId: number): Promise<void> =>
        save(() => rpcAction('admin:award_certification', { targetUserId: userId, certificationId: certId }), () => landMemberById(userId), READS_ITS_OWN),
    [rpcAction, save, landMemberById]);

    const awardCommendation = useCallback((userId: number, commendId: number, reason: string): Promise<void> =>
        save(() => rpcAction('admin:award_commendation', { targetUserId: userId, commendationId: commendId, reason }), () => landMemberById(userId), READS_ITS_OWN),
    [rpcAction, save, landMemberById]);

    // The server emits nothing for a conduct entry (a conduct-timed signal on the base channel would
    // be a side channel), so the member's open record is told here, by the tab that wrote it.
    const addConductEntry = useCallback((userId: number, type: string, reason: string): Promise<void> =>
        save(() => rpcAction('admin:add_conduct_entry', { targetUserId: userId, type, reason }), () => {
            touchMember(userId);
            return landMemberById(userId);
        }, READS_ITS_OWN),
    [rpcAction, save, landMemberById, touchMember]);

    const revokeCertification = useCallback((userId: number, certId: number): Promise<void> =>
        save(() => rpcAction('admin:revoke_certification', { targetUserId: userId, certificationId: certId }), () => landMemberById(userId), READS_ITS_OWN),
    [rpcAction, save, landMemberById]);

    // Only the award is named, so the member whose record it left is the server's answer.
    const revokeCommendation = useCallback((commendId: number): Promise<void> =>
        save(() => rpcAction('admin:revoke_commendation', { awardedCommendationId: commendId }), (answer) => (
            typeof answer?.userId === 'number' ? landMemberById(answer.userId) : false
        ), READS_ITS_OWN),
    [rpcAction, save, landMemberById]);

    const updateUserClearance = useCallback((userId: number, levelId: number | null | undefined, markerIds: number[], reason?: string): Promise<void> =>
        save(
            () => rpcAction('admin:update_user_clearance', { targetUserId: userId, levelId, markerIds, ...(reason ? { reason } : {}) }),
            () => landMemberById(userId),
            READS_ITS_OWN,
        ),
    [rpcAction, save, landMemberById]);

    // An admin promoting someone else (a Client to Member): the member's row lands by id. Self-promotion isn't a real
    // scenario, as admins are already at the top role.
    const promoteUserToMember = useCallback((id: number): Promise<void> =>
        save(() => rpcAction('admin:promote_user', { targetUserId: id }), () => landMemberById(id), READS_ITS_OWN),
    [rpcAction, save, landMemberById]);

    // --- The watch cover -------------------------------------------------------------------
    // Read only while watched: the Cover or the Rota tab watches one week and unwatches on leaving. A later read
    // supersedes an earlier one (the seq), so a slow answer for last week never paints this week.
    const [cover, setCover] = useState<CoverRead>({ week: null, zone: 'UTC', state: 'idle', cover: null });
    const coverWatchRef = useRef<{ week: string | null; zone: string } | null>(null);
    const coverSeqRef = useRef(0);
    const readCover = useCallback(async () => {
        const w = coverWatchRef.current;
        if (!w) return;
        const seq = ++coverSeqRef.current;
        setCover((prev) => ({ week: w.week, zone: w.zone, state: 'loading', cover: prev.week === w.week && prev.zone === w.zone ? prev.cover : null }));
        try {
            const read = asCover(await apiService.getDutyCover(w.week, w.zone));
            if (seq !== coverSeqRef.current) return;
            setCover({ week: w.week, zone: w.zone, state: read ? 'ready' : 'failed', cover: read });
        } catch {
            if (seq !== coverSeqRef.current) return;
            setCover({ week: w.week, zone: w.zone, state: 'failed', cover: null });
        }
    }, []);
    const watchCover = useCallback((week: string | null, zone: string) => {
        const mine = { week, zone };
        coverWatchRef.current = mine;
        void readCover();
        const again = () => { if (coverWatchRef.current === mine) void readCover(); };
        window.addEventListener(DUTY_COVER_RELAY_EVENT, again);
        window.addEventListener(REALTIME_RECONNECTED_EVENT, again);
        return () => {
            window.removeEventListener(DUTY_COVER_RELAY_EVENT, again);
            window.removeEventListener(REALTIME_RECONNECTED_EVENT, again);
            if (coverWatchRef.current === mine) {
                coverWatchRef.current = null;
                coverSeqRef.current += 1;
            }
        };
    }, [readCover]);
    const refreshCover = useCallback(() => readCover(), [readCover]);

    // A cover signal does not re-read the board for everyone, but it can move the header's watch line: who hands over to
    // the viewer's watch and who takes it on. So a viewer the last board gave a watch line (or could not read one for)
    // re-reads the board on it; nobody else does.
    const hasWatchLine = myWatch !== null || myWatchUnknown;
    useEffect(() => {
        if (dutyMode !== 'watches' || !hasWatchLine) return undefined;
        const onCover = () => { void refreshDuty(); };
        window.addEventListener(DUTY_COVER_RELAY_EVENT, onCover);
        return () => window.removeEventListener(DUTY_COVER_RELAY_EVENT, onCover);
    }, [dutyMode, hasWatchLine, refreshDuty]);

    // Every watch write moves the cover and may move the viewer's own watch on the board (myWatch).
    const afterWatchWrite = useCallback(async () => {
        await Promise.all([readCover(), refreshDuty()]);
    }, [readCover, refreshDuty]);
    const claimWatch = useCallback(async (watchId: string) => {
        await rpcAction('duty:claim_watch', { watchId });
        void afterWatchWrite().catch(() => undefined);
    }, [rpcAction, afterWatchWrite]);
    const dropWatch = useCallback(async (watchId: string) => {
        await rpcAction('duty:drop_watch', { watchId });
        void afterWatchWrite().catch(() => undefined);
    }, [rpcAction, afterWatchWrite]);
    const addWatches = useCallback(async (input: AddWatchesInput) => {
        const res = await rpcAction('duty:add_watches', {
            capability: input.capability, weekOf: input.weekOf, days: input.days, start: input.start, end: input.end,
            weeks: input.weeks, timeZone: input.timeZone,
        });
        await afterWatchWrite();
        return typeof res?.added === 'number' ? res.added : 0;
    }, [rpcAction, afterWatchWrite]);
    // Never a holder: the week's slots are copied a week on, empty (2e: nobody is auto-assigned). Only the week and zone go.
    const repeatWatchWeek = useCallback(async (weekOf: string, timeZone: string) => {
        const res = await rpcAction('duty:repeat_week', { weekOf, timeZone });
        await afterWatchWrite();
        return typeof res?.added === 'number' ? res.added : 0;
    }, [rpcAction, afterWatchWrite]);
    const removeWatch = useCallback(async (watchId: string) => {
        await rpcAction('duty:remove_watch', { watchId });
        await afterWatchWrite();
    }, [rpcAction, afterWatchWrite]);

    // The member chip's roster (components/shared/ui/surface/memberChipRoster.ts): the directory by
    // id, the board, and whether the board is a reading this viewer may draw a pip from.
    const chipRoster = useMemo<MemberChipRoster>(() => ({
        byId: memberById,
        shiftFor,
        shiftsVisible: dutyMode !== 'off' && !dutyUnknown && !shiftsWithheld,
        clientRoleId,
        prefs: viewerPrefs,
    }), [memberById, shiftFor, dutyMode, dutyUnknown, shiftsWithheld, clientRoleId, viewerPrefs]);

    const value = useMemo<MembersContextValue>(() => ({
        // State
        allUsers, usersMeta, ranks, units, ranksLanded, unitsLanded, roles,
        securityClearances, limitingMarkers, specializationTags, certifications, commendations,
        syncedDiscordRoles, rankMappings, roleMappings,
        members, memberById, clientRoleId, rosterState,
        // Duty
        dutyMode, onDutyCount, shifts, myShift, shiftFor, dutyUnknown, dutyReads, dutyReadsNow, shiftsWithheld,
        elements, elementsUnknown, elementsWithheld, myElement, myWatch, myWatchUnknown,
        // Setters (consumed by DataContext.optimisticUpdate)
        setAllUsers, setRanks, setUnits, setRoles,
        setSecurityClearances, setLimitingMarkers, setSpecializationTags, setCertifications, setCommendations,
        setSyncedDiscordRoles, setRankMappings, setRoleMappings,
        // CRUD
        addUnit, updateUnit, deleteUnit, updateUnitDetails,
        sendStructure, addRank, updateRank, deleteRank,
        addRole, updateRole, deleteRole, getRoleDetails, updateRolePermissions, getRolesOverview, previewRolePermissions, testRoleChange,
        addSpecializationTag, updateSpecializationTag, deleteSpecializationTag,
        addCertification, updateCertification, deleteCertification,
        addCommendation, updateCommendation, deleteCommendation,
        syncDiscordRoles, updateRankMapping,
        // User admin methods (Phase 4d)
        updateUserRecord,
        awardCertification, awardCommendation, addConductEntry,
        revokeCertification, revokeCommendation,
        updateUserClearance, promoteUserToMember,
        // Refresh registration
        registerRefreshMainState, registerRefreshDiscord, registerRefreshDuty, refreshDuty,
        refreshRoster: refreshMain, refreshRosterSoon: refreshMainSoon,
        // The cover
        cover, watchCover, refreshCover, claimWatch, dropWatch, addWatches, repeatWatchWeek, removeWatch,
    }), [
        allUsers, usersMeta, ranks, units, ranksLanded, unitsLanded, roles,
        securityClearances, limitingMarkers, specializationTags, certifications, commendations,
        syncedDiscordRoles, rankMappings, roleMappings,
        members, memberById, clientRoleId, rosterState,
        dutyMode, onDutyCount, shifts, myShift, shiftFor, dutyUnknown, dutyReads, dutyReadsNow, shiftsWithheld,
        elements, elementsUnknown, elementsWithheld, myElement, myWatch, myWatchUnknown,
        addUnit, updateUnit, deleteUnit, updateUnitDetails,
        sendStructure, addRank, updateRank, deleteRank,
        addRole, updateRole, deleteRole, getRoleDetails, updateRolePermissions, getRolesOverview, previewRolePermissions, testRoleChange,
        addSpecializationTag, updateSpecializationTag, deleteSpecializationTag,
        addCertification, updateCertification, deleteCertification,
        addCommendation, updateCommendation, deleteCommendation,
        syncDiscordRoles, updateRankMapping,
        updateUserRecord,
        awardCertification, awardCommendation, addConductEntry,
        revokeCertification, revokeCommendation,
        updateUserClearance, promoteUserToMember,
        registerRefreshMainState, registerRefreshDiscord, registerRefreshDuty, refreshDuty, refreshMain, refreshMainSoon,
        cover, watchCover, refreshCover, claimWatch, dropWatch, addWatches, repeatWatchWeek, removeWatch,
    ]);

    return (
        <MembersContext value={value}>
            <MemberChipRosterContext value={chipRoster}>{children}</MemberChipRosterContext>
        </MembersContext>
    );
};

export const useMembers = (): MembersContextValue => {
    const ctx = use(MembersContext);
    if (!ctx) throw new Error('useMembers must be used within a MembersProvider');
    return ctx;
};
