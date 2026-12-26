
import React, { createContext, useState, useCallback, use, useMemo, useRef, useEffect, useLayoutEffect } from 'react';
import apiService from '../services/apiService';
import { debugLog } from '../lib/debugLog';
import { stampKey, pruneStampMap } from '../lib/stampMap';
import { useDataCore } from './DataCoreContext';
import { useMembers } from './MembersContext';
import { useConfig } from './ConfigContext';
import { useOperations } from './OperationsContext';
import { useIntel } from './IntelContext';
import { useHR } from './HRContext';
import { useWarehouse } from './WarehouseContext';
import { useFleet } from './FleetContext';
import { useGovernment } from './GovernmentContext';
import { useRequests } from './RequestsContext';
import { useAnnouncements } from './AnnouncementsContext';
import { useFinances } from './FinancesContext';
import { useQuartermaster, type PlacesReadOptions } from './QuartermasterContext';
import { createGenerationGuard } from '../lib/genGuard';
import { createReadLedger, isRetryableRead, readOrder } from '../lib/readRetry';
import { createRowReads } from '../lib/rowReads';
import { REQUEST_LIST_READ_EVENT, REQUEST_ROW_READ_EVENT, requestReadOrder, type RequestListRead, type RequestRowRead } from '../lib/requestToastReads';
import {
    User,
    WikiPage, type ListMeta, type ReadEntityNow,
    UserRole, DataContextType, OrgMeta,
    type CommsNetsEditorData, type CreateCommsNetPayload, type UpdateCommsNetPayload, type ReorderCommsNetsPayload,
    type DeleteCommsNetPayload, type SetCommsNetAccessPayload,
    type CommsCallResult, type CommsMoveResult, type CommsMovePayload, type CommsCallPayload, type CommsCallReachPayload, type CommsNetKey,
} from '../types';
import type { RpcOptions } from '../services/apiService';
import { pickListMeta } from '../lib/listMeta';
import { ANSWER_UNREADABLE_CODE, landCommsNets } from '../components/views/tools/commsNetsModel';
import { parseCommsCallReach, parseCommsCallResult, parseMoveResults } from '../lib/commsVoice';
import { parseNetDiscordRoles, type CommsCallDiscordPost, type DiscordChannelsRead, type NetDiscordRolesRead } from '../lib/commsBot/shapes';
import { prefetchSounds } from '../lib/audioCache';
import { eamTonePrefetchUrl } from '../lib/eamTone';
import { canonicalSubset, parentSubset } from '../lib/detailSubsets';
import { FEATURE_MODULE_KEYS, moduleOn } from '../lib/modules';
import type { MainLandings } from './useMainFollow';
import { bulletinAsLegacy } from '../lib/intelLegacyFeed';
import type { IntelBulletinRow } from '../lib/intelReads';
import { FetchingContext, createFetchingStore } from './useIsFetching';
import { LAZY_SUBSETS, SubsetCurrentContext, SubsetWatchContext, type SubsetCurrent, type WatchSubset } from './useWatchSubset';
import { DataFieldContext, createDataFieldStore } from './dataFieldContext';
import { keepEqual } from '../lib/keepEqual';

// ── The v16 read behind the live bulletins' slice (lib/intelLegacyFeed.ts) ───────────────────
// Intelligence left the boot bundle; the live bulletins (the bell, the new-bulletin toast) are read here, followed to their
// cap through the server's own cursor. A read that fails throws (the branch keeps what was shown).
const LEGACY_PAGE = 100;
const LEGACY_BULLETIN_PAGES = 3;

/** How long one wait for `main` goes on from a dropped read to the next (DataProvider's refreshMainState). */
const MAIN_WAIT_MS = 8_000;

async function readPagesOf<T>(subset: string, rowsKey: string, nextKey: string, cursorName: string, pages: number): Promise<{ rows: T[]; more: boolean; first: Record<string, unknown> | null }> {
    const rows: T[] = [];
    let cursor: string | null = null;
    let first: Record<string, unknown> | null = null;
    for (let i = 0; i < pages; i++) {
        const data = await apiService.getStateSubset(`${subset}&limit=${LEGACY_PAGE}${cursor ? `&${cursorName}=${encodeURIComponent(cursor)}` : ''}`);
        if (!data || !Array.isArray(data[rowsKey])) throw new Error(`${subset} unreadable`);
        if (i === 0) first = data;
        rows.push(...(data[rowsKey] as T[]));
        cursor = typeof data[nextKey] === 'string' ? data[nextKey] as string : null;
        if (!cursor) return { rows, more: false, first };
    }
    return { rows, more: true, first };
}

const readLiveBulletins = async (): Promise<IntelBulletinRow[]> =>
    (await readPagesOf<IntelBulletinRow>('intel_bulletins&state=live', 'intelBulletins', 'intelBulletinsNext', 'before', LEGACY_BULLETIN_PAGES)).rows;

export const defaultIconUrl = '/media/cross-swords.png';
// Fallback logic for mappers needing it (minimal dummy constraint)
const unknownUser: User = { id: 0, discordId: '', name: 'Unknown', avatarUrl: '', rsiHandle: '', role: UserRole.Client, roleId: 1, reputation: 0, isDuty: false, permissions: [], createdAt: '' };


// Phase 4: per-table identity key for slice rows. Every slice keys on `id` now; a table named here keys on that field
// instead.
const SLICE_MATCH_KEY: Record<string, string> = {};
const sliceKeyOf = (table: string, item: any): string => String(item?.[SLICE_MATCH_KEY[table] ?? 'id']);

// The emergency message is a record with its own reader and sender (contexts/EamContext.tsx,
// components/eam/EamComposer.tsx).
const DataContext = createContext<DataContextType | null>(null);

/**
 * OPERATE › Comms › Nets. The `comms_nets` subset (comms:manage, radio:manage its alias;
 * Client-denied, lazy) and the comms writers. Its own context rather than the useData()
 * surface: only the nets editor reads the list; the move and the all-stations call are the
 * Dispatch board's.
 *
 * `commsNetsStatus` is 'error' only while no list has ever landed; a refresh that fails after
 * that keeps the list on screen and sets `commsNetsRefreshFailed` (the places pattern).
 */
export type CommsNetsStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface CommsNetsContextValue {
    /** The editor's standing and unit nets; null until the first read lands. */
    commsNets: CommsNetsEditorData | null;
    commsNetsStatus: CommsNetsStatus;
    commsNetsRefreshFailed: boolean;
    /**
     * Reads the list now and, until the returned release is called, lets a realtime signal
     * (comms_update / reference_update) refresh it ("while the editor is mounted").
     */
    watchCommsNets: () => () => void;
    refreshCommsNets: () => Promise<void>;
    /**
     * A standing net. `detailsSaved` is false when the net was made but its overlay (purpose,
     * in-game details) was not written: the net exists, so the caller must not offer a retry.
     */
    createCommsNet: (payload: CreateCommsNetPayload) => Promise<{ detailsSaved: boolean }>;
    updateCommsNet: (payload: UpdateCommsNetPayload) => Promise<void>;
    reorderCommsNets: (payload: ReorderCommsNetsPayload) => Promise<void>;
    deleteCommsNet: (payload: DeleteCommsNetPayload) => Promise<void>;
    /**
     * Replaces one advisory list, sent with `baseRuleKeys` (the list as the editor loaded it). A
     * 409 STALE_LIST (the stored list changed underneath) re-reads the nets and still rejects, with
     * the server's words, so the dialog can reload that net's lists.
     */
    setCommsNetAccess: (payload: SetCommsNetAccessPayload) => Promise<void>;
    /** The net people start on (`admin:update_radio_config { channelName }`): a standing LiveKit net's slug. */
    setStartNet: (channelSlug: string) => Promise<void>;
    /**
     * comms:move, one member: the order's answer for them — moved, asked, invited or refused
     * (lib/commsVoice.ts parseMoveResults). The server authorises the room AS THE TARGET and
     * writes only the order. `{ keepalive: true }` is the page-hide flush's only.
     */
    moveToNet: (targetUserId: number, roomName: string, opts?: RpcOptions) => Promise<CommsMoveResult>;
    /**
     * comms:move for 1–25 members as ONE attributed order: an answer per member, in the order
     * sent. Nothing a `main` read carries changes, so no bundle is re-read: the board re-reads
     * itself on the answer, and the members' docks hear it on notification_update. Throws on an
     * answer it cannot land.
     */
    moveManyToNet: (targetUserIds: readonly number[], roomName: string, opts?: RpcOptions) => Promise<CommsMoveResult[]>;
    /** comms:call_reach — how many of this org's members are on the net now (the sender left out): kit Reach's total. */
    callReach: (roomName: string) => Promise<number>;
    /** comms:call — an all-stations call, pinned on the net for two hours, and how many it reached. */
    callNet: (roomName: string, body: string) => Promise<CommsCallResult & CommsCallDiscordPost>;
    /** comms:discord_channels (comms:manage): the guild's channels for the net form's picker, or why they could not be read. */
    readDiscordChannels: () => Promise<DiscordChannelsRead>;
    /** comms:net_discord_roles (admin:config:discord with comms:manage): the Discord roles the role map grants a net's stored hear list (1g "Who may hear it"). */
    readNetDiscordRoles: (key: CommsNetKey) => Promise<NetDiscordRolesRead>;
}

/** An answer the comms writers could not land: the order or the call may have gone, so the words say to look again. */
export const COMMS_ANSWER_UNREADABLE = 'MyRSI sent an answer this page could not read. Reload the page.';

/** That answer as an error, carrying ANSWER_UNREADABLE_CODE so no screen says the request did not go. */
const answerUnreadable = (): Error => Object.assign(new Error(COMMS_ANSWER_UNREADABLE), { code: ANSWER_UNREADABLE_CODE });

const CommsNetsContext = createContext<CommsNetsContextValue | null>(null);

export const DataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    // DataCore owns the rpcAction dispatcher and the tab's one live stream (GET
    // /api/live, lib/liveClient.ts: its open, its degraded reads and its resync on
    // return). DataContext registers its fetchDataSubset + current feature flags
    // with DataCore so the stream's handlers can dispatch back into the slice
    // setters that still live here. See contexts/DataCoreContext.tsx.
    const dataCore = useDataCore();
    const { rpcAction, notifyDbConnected, registerFetchDataSubset, registerFeatureFlags, registerEntityPatcher, applyStateData, realtimeRefetch, retryRead, readLanded } = dataCore;

    // Members domain (Phase 3a). MembersProvider mounts OUTSIDE this provider
    // (DataCoreProvider > MembersProvider > ConfigProvider > DataProvider) so we
    // can read its value here. The 12 Members slices + 21 CRUD methods + derived
    // `members` are sourced from useMembers() and re-exposed on the DataContext
    // value verbatim, preserving the useData() public shape for the 220 existing
    // consumers. Phase 4 of the migration will move consumers to useMembers()
    // directly and drop these from the DataContext value.
    const members = useMembers();
    const {
        allUsers, ranks, units, roles,
        securityClearances, limitingMarkers, specializationTags, certifications, commendations,
        syncedDiscordRoles, rankMappings, roleMappings,
        members: derivedMembers,
        setAllUsers: setMembersAllUsers,
        setRanks: setMembersRanks,
        setUnits: setMembersUnits,
        addUnit, updateUnit, deleteUnit,
        addRank, updateRank, deleteRank,
        addRole, updateRole, deleteRole, getRoleDetails, updateRolePermissions,
        addSpecializationTag, updateSpecializationTag, deleteSpecializationTag,
        addCertification, updateCertification, deleteCertification,
        addCommendation, updateCommendation, deleteCommendation,
        syncDiscordRoles, updateRankMapping,
        registerRefreshMainState: registerMembersRefreshMain,
        registerRefreshDiscord: registerMembersRefreshDiscord,
        registerRefreshDuty: registerMembersRefreshDuty,
    } = members;

    // Config domain (Phase 3b). ConfigProvider mounts between MembersProvider
    // and DataProvider so we can read its value here. The 13 Config slices +
    // 18 CRUD/update methods + 1 query are sourced from useConfig() and
    // re-exposed on the DataContext value verbatim. Same pattern as Members.
    const config = useConfig();
    const {
        brandingConfig, discordConfig, heroCardConfig, openGraphConfig, radioConfig,
        aiConfig, wikiHomeConfig, hrConfig, publicPageConfig,
        serviceTypes, externalTools, locations, radioChannels,
        addServiceType, updateServiceType, deleteServiceType,
        addExternalTool, updateExternalTool, deleteExternalTool, reorderExternalTool,
        deleteRadioChannel,
        updateDiscordConfig, updateHeroCardConfig, updateBrandingConfig, updateOpenGraphConfig,
        updateRadioConfig, updateAIConfig, updateWikiHomeConfig, updateSystemConfig,
        updatePublicPageConfig, updateOrgFeatures,
        listTestimonialCandidates,
        registerRefreshMainState: registerConfigRefreshMain,
        registerRefreshDiscord: registerConfigRefreshDiscord,
        registerRefreshExternalTools: registerConfigRefreshExternalTools,
    } = config;

    // Operations domain (Phase 3c). OperationsProvider mounts between
    // ConfigProvider and DataProvider so we can read its value here. The 2
    // Operations slices + 5 template methods are sourced from useOperations()
    // and re-exposed on the DataContext value verbatim. Same pattern as
    // Members / Config. The setOperations setter is destructured so
    // DataContext's optimisticUpdate('operations', ...) branch can keep
    // writing through to the canonical state.
    const operationsCtx = useOperations();
    const {
        operations, operationTemplates,
        setOperations: setOpsOperations,
        setOperationTemplates: setOpsOperationTemplates,
        landOperations: landOpsOperations,
        createOperationTemplate, updateOperationTemplate, deleteOperationTemplate,
        extractTemplateFromOperation, importOperationTemplate,
        registerRefreshOperations: registerOpsRefreshOperations,
        registerReadEntityNow: registerOpsReadEntityNow,
    } = operationsCtx;

    // Intel domain (Phase 3d). IntelProvider mounts between OperationsProvider
    // and DataProvider so we can read its value here. The live bulletins +
    // the bulletin delete + refreshIntel are sourced from useIntel() and
    // re-exposed on the DataContext value verbatim. Same pattern as Members /
    // Config / Operations. The setters are destructured so DataContext's
    // fetchDataSubset('intel') branch can keep writing through to the
    // canonical state (the subset-fetch dispatch table below; Intel itself
    // doesn't own a subset fetcher).
    const intelCtx = useIntel();
    const {
        activeBulletins,
        setActiveBulletins: setIntelCtxActiveBulletins,
        deleteBulletin,
        registerRefreshIntel: registerIntelRefreshIntel,
    } = intelCtx;

    // HR domain (Phase 3e). HRProvider mounts between IntelProvider and
    // DataProvider so we can read its value here. The 6 HR slices are sourced
    // from useHR() and re-exposed on the DataContext value verbatim. Same
    // pattern as Members / Config / Operations / Intel. The setHrApplicants
    // setter is destructured so DataContext's
    // optimisticUpdate('hr_applications', ...) branch can
    // keep writing through to the canonical state. setHrJobs is also forwarded
    // on the useData() public value per DataContextType. HR's nested-block
    // state setter (data.hr.*) lives in HR via the registered 'hr' slice
    // setter, so the nested-block formerly in setStateFromData is gone.
    const hrCtx = useHR();
    const {
        hrApplicants, hrInterviews, hrJobs, hrTemplates, hrTransfers, hrPositions,
        setHrApplicants: setHrCtxApplicants,
        setHrJobs,
        failHrRead,
        // Phase 4 targeted hydration writes single rows through these setters
        // (lwwUpsert / delete) on id-ful hr_update broadcasts.
        setHrTemplates: setHrCtxTemplates,
        setHrTransfers: setHrCtxTransfers,
        setHrPositions: setHrCtxPositions,
        registerRefreshHR,
    } = hrCtx;

    // Warehouse domain (Phase 3f). WarehouseProvider mounts between HRProvider
    // and DataProvider so we can read its value here. The 3 Warehouse slices
    // are sourced from useWarehouse() and re-exposed on the DataContext value
    // verbatim. Same pattern as Members / Config / Operations / Intel / HR.
    // No optimistic-update branches exist for warehouse tables, so we don't
    // need to destructure any setters into local aliases — Warehouse's slice
    // setters live in WarehouseContext and run via applyStateData(data). The
    // 'warehouse' subset-fetch branch below still writes through setters, but
    // it does so via applyStateData(data) on the response (which fans out to
    // the 3 registered setters) — see fetchDataSubset('warehouse').
    // Feature-gating (warehouseEnabled in DataCore) is unchanged: the realtime
    // channel only registers warehouse:* listeners when the flag is on; the
    // slice setters here fire regardless.
    const warehouseCtx = useWarehouse();
    const {
        warehouseCatalog, warehouseStock, warehouseRequests,
        // Phase 4 targeted hydration writes single rows through these setters
        // (lwwUpsert / delete) on warehouse:* id-ful broadcasts.
        setWarehouseCatalog, setWarehouseStock, setWarehouseRequests,
        registerRefreshWarehouse,
    } = warehouseCtx;

    // Fleet domain (Phase 3g). FleetProvider mounts between WarehouseProvider
    // and DataProvider so we can read its value here. The 3 Fleet slices are
    // sourced from useFleet() and re-exposed on the DataContext value
    // verbatim. Same pattern as Members / Config / Operations / Intel / HR /
    // Warehouse. No optimistic-update branches exist for fleet tables, so we
    // don't need to destructure any setters into local aliases — Fleet's
    // slice setters live in FleetContext and run via applyStateData(data).
    // The 'fleet' subset-fetch branch below still writes through setters, but
    // it does so via applyStateData(data) on the response (which fans out to
    // the 3 registered setters) — see fetchDataSubset('fleet').
    //
    // ensureFleetLoaded stays as a DataContext-local useCallback because it's
    // part of the DataContext value per DataContextType. Its dependency on
    // shipCatalog.length keeps working because shipCatalog is the
    // destructured value below — the existing definition is unchanged.
    const fleetCtx = useFleet();
    const {
        shipCatalog, userShips, fleetGroups,
        // Phase 4 targeted hydration writes single rows through these setters
        // (lwwUpsert / delete + the nested assignedShips sync) on id-ful
        // fleet_update broadcasts.
        setUserShips: setFleetUserShips,
        setFleetGroups: setFleetFleetGroups,
        registerRefreshFleet,
    } = fleetCtx;

    // Alliances: no slice here. The v15 bundle and AlliancesContext are retired; every Alliances page reads its own
    // subset (components/views/alliances/shared/useAllianceRead.ts) and hears the relay, never this context.

    // Government domain (Phase 3i — LAST Phase 3 extraction). GovernmentProvider
    // mounts between FleetProvider and DataProvider so we can read its value
    // here. The 8 Government slices are sourced from useGovernment() and
    // re-exposed on the DataContext value verbatim. Same pattern as Members /
    // Config / Operations / Intel / HR / Warehouse / Fleet / Alliances. No
    // optimistic-update branches exist for government tables, and no government
    // CRUD lives here — government mutations come through other action paths.
    // Government's slice setters live in GovernmentContext and run via
    // applyStateData(data). The 'government' subset-fetch branch below still
    // writes through setters, but it does so via applyStateData(data) on the
    // response (which fans out to the 8 registered setters) — see
    // fetchDataSubset('government').
    //
    // Feature-gating (governmentsEnabled in DataCore) is unchanged: the
    // realtime channel only registers government_update broadcasts when the
    // flag is on; the slice setters here fire regardless. The
    // governmentsFeatureConfig value flows from useGovernment() into the
    // registerFeatureFlags useEffect below so DataCore continues to see the
    // current feature state.
    const governmentCtx = useGovernment();
    const {
        governmentConfig, governmentBranches, governmentPositions, governmentPositionHolders,
        governmentElections, governmentsFeatureConfig,
        registerRefreshGovernment,
    } = governmentCtx;

    // Requests domain (Phase 4g). RequestsProvider mounts between
    // GovernmentProvider and DataProvider so we can read its value here. The
    // hydratedServiceRequests slice + 17 CRUD methods are sourced from
    // useRequests() and re-exposed on the DataContext value verbatim,
    // preserving the useData() public shape for the 100+ existing consumers.
    // setHydratedServiceRequests is destructured so DataContext's
    // optimisticUpdate('service_requests', ...) branch + fetchDataSubset
    // ('requests') handler keep writing through to the canonical state.
    const requestsCtx = useRequests();
    const {
        hydratedServiceRequests,
        setHydratedServiceRequests: setReqsHydrated,
        landRequestsCounts: landReqsCounts,
        registerRefreshRequests,
        registerReadEntityNow: registerReqsReadEntityNow,
        registerRowAnswered: registerReqsRowAnswered,
    } = requestsCtx;

    // Announcements domain. AnnouncementsProvider mounts between
    // RequestsProvider and DataProvider so we can read its value here. The
    // announcements slice + 3 CRUD methods are sourced from useAnnouncements()
    // and re-exposed on the DataContext value verbatim, preserving the
    // useData() public shape for the many read-consumers. setAnnouncements is
    // destructured so DataContext's optimisticUpdate('announcements', ...)
    // branch + fetchDataSubset('announcements') handler keep writing through
    // to the canonical state.
    // Finances domain (Phase 4). FinancesProvider mounts between
    // AnnouncementsProvider and DataProvider so we can read its value here.
    // The 3 Finances slices were previously LOCAL state in FinancesView (the
    // view triple-RPC'd overview/accounts/ledger and ran its own realtime
    // subscription); they now hydrate via the 'finances' subset and Phase-4
    // id-ful patches route through the setters below. The view consumes
    // useFinances() directly — no useData() shim fields are added.
    const financesCtx = useFinances();
    const {
        setTreasuryAccounts, setTreasuryLedger,
        registerRefreshFinances,
    } = financesCtx;

    // Quartermaster domain (Phase 4). QuartermasterProvider mounts between
    // FinancesProvider and DataProvider. Slices were previously LOCAL state in
    // QuartermasterView (six RPCs + its own realtime channel); they now
    // hydrate via the 'quartermaster' / 'qm_issuances' subsets and id-ful
    // patches route through the setters below. The view consumes
    // useQuartermaster() directly — no useData() shim fields are added.
    const quartermasterCtx = useQuartermaster();
    const {
        setQmCatalog, setQmLocations, setQmIssuances,
        registerRefreshQuartermaster, registerRefreshQmIssuances,
        // The org's places (org-level, no module gate). The `places` branch of
        // fetchDataSubset lands through these after its generation check.
        landPlaces, failPlaces, registerRefreshPlaces,
    } = quartermasterCtx;

    const announcementsCtx = useAnnouncements();
    const {
        announcements,
        setAnnouncements: setAnnsAnnouncements,
        landNotices: landAnnsNotices,
        registerRefreshAnnouncements,
    } = announcementsCtx;

    // ... core data states (Members + Config + Operations + Intel + Requests +
    // Announcements slices live in their respective contexts now) ...
    // the activeBulletins slice
    // lives in IntelContext now (Phase 3d). Sourced from useIntel() above.
    // operations, operationTemplates slices live in OperationsContext
    // now (Phase 3c). Sourced from useOperations() above.

    // Config slices (brandingConfig, discordConfig, heroCardConfig,
    // openGraphConfig, radioConfig, aiConfig, wikiHomeConfig, hrConfig,
    // publicPageConfig, serviceTypes, externalTools, locations, radioChannels)
    // live in ConfigContext now (Phase 3b). Sourced from useConfig() above.

    // HR slices (hrApplicants, hrInterviews, hrJobs, hrTemplates, hrTransfers,
    // hrPositions) live in HRContext now (Phase 3e). Sourced from useHR() above.
    const [wikiPages, setWikiPages] = useState<WikiPage[]>([]);
    // The tree's list meta, landed with the tree it measures; null is "not known complete".
    const [wikiPagesMeta, setWikiPagesMeta] = useState<ListMeta | null>(null);
    // Warehouse slices (warehouseCatalog, warehouseStock, warehouseRequests)
    // live in WarehouseContext now (Phase 3f). Sourced from useWarehouse() above.

    // Discord Mapping — slices live in MembersContext now (Phase 3a).

    // Fleet slices (shipCatalog, userShips, fleetGroups) live in FleetContext
    // now (Phase 3g). Sourced from useFleet() above.

    // Government System — slices (governmentConfig, governmentBranches,
    // governmentPositions, governmentPositionHolders, governmentElections,
    // governmentFloor, governmentsFeatureConfig) live
    // in GovernmentContext now (Phase 3i — LAST Phase 3 extraction). Sourced
    // from useGovernment() above.

    // OPERATE › Comms › Nets (see CommsNetsContextValue).
    const [commsNets, setCommsNets] = useState<CommsNetsEditorData | null>(null);
    const [commsNetsStatus, setCommsNetsStatus] = useState<CommsNetsStatus>('idle');
    const [commsNetsRefreshFailed, setCommsNetsRefreshFailed] = useState(false);
    // How many screens on screen show each lazy subset (useWatchSubset). A realtime refetch of one runs only while one does;
    // the nets editor's watch is one of them.
    const subsetWatchersRef = useRef<Map<string, number>>(new Map());

    const [orgMeta, setOrgMeta] = useState<OrgMeta | null>(null);
    const [platformSettings, setPlatformSettings] = useState<any>(null);

    // Which reads are out, as a store beside the value (useIsFetching), never React state here: a read starting or ending
    // re-renders no useData() consumer.
    const [fetchingStore] = useState(createFetchingStore);

    // Optimistic Update Helper
    const optimisticUpdate = useCallback((table: string, id: string | number, data: any, action: 'create' | 'update' | 'delete') => {
        debugLog(`[Optimistic] ${action} on ${table}:${id}`);

        if (table === 'service_requests') {
            // Service-requests slice lives in RequestsContext now (Phase 4g);
            // write through its setter so external callers of
            // optimisticUpdate('service_requests', ...) still see the same
            // effect on UI state.
            setReqsHydrated(prev => {
                if (action === 'delete') return prev.filter(item => item.id !== id);
                if (action === 'update') return prev.map(item => item.id === id ? { ...item, ...data } : item);
                if (action === 'create') return [data, ...prev];
                return prev;
            });
        }
        else if (table === 'operations') {
            // Operations slice lives in OperationsContext now; write through its
            // setter so external callers of optimisticUpdate('operations', ...)
            // still see the same effect on UI state.
            setOpsOperations(prev => {
                if (action === 'delete') return prev.filter(item => item.id !== id);
                if (action === 'update') return prev.map(item => item.id === id ? { ...item, ...data } : item);
                if (action === 'create') return [data, ...prev];
                return prev;
            });
        }
        else if (table === 'hr_applications') {
            // HR applicants slice lives in HRContext now; write through its
            // setter so external callers of optimisticUpdate('hr_applications', ...)
            // still see the same effect on UI state.
            setHrCtxApplicants(prev => {
                if (action === 'delete') return prev.filter(item => item.id !== id);
                if (action === 'update') return prev.map(item => item.id === id ? { ...item, ...data } : item);
                if (action === 'create') return [data, ...prev];
                return prev;
            });
        }
        else if (table === 'announcements') {
            // Announcements slice lives in AnnouncementsContext now; write
            // through its setter so external callers of
            // optimisticUpdate('announcements', ...) still see the same effect
            // on UI state.
            setAnnsAnnouncements(prev => {
                if (action === 'delete') return prev.filter(item => item.id !== id);
                if (action === 'update') return prev.map(item => item.id === id ? { ...item, ...data } : item);
                if (action === 'create') return [data, ...prev];
                return prev;
            });
        }
        else if (table === 'organizational_units') {
            // Units slice lives in MembersContext now; write through its setter
            // so external callers of optimisticUpdate('organizational_units', ...)
            // still see the same effect on UI state.
            setMembersUnits(prev => {
                if (action === 'delete') return prev.filter(item => item.id !== id);
                if (action === 'update') return prev.map(item => item.id === id ? { ...item, ...data } : item);
                if (action === 'create') return [data, ...prev];
                return prev;
            });
        }
        else if (table === 'ranks') {
            // Ranks slice lives in MembersContext now; write through its setter.
            setMembersRanks(prev => {
                if (action === 'delete') return prev.filter(item => item.id !== id);
                if (action === 'update') return prev.map(item => item.id === id ? { ...item, ...data } : item);
                if (action === 'create') return [data, ...prev];
                return prev;
            });
        }
        // Add other tables as needed systematically
    }, [setMembersRanks, setMembersUnits, setOpsOperations, setHrCtxApplicants, setReqsHydrated, setAnnsAnnouncements]);

    // One order for every read that lands rows here, by id or as a whole list (lib/rowReads.ts). A read that starts outside and
    // lands through setStateFromData (the session's boot) claims its place with beginRead.
    const rowReadsRef = useRef(createRowReads());
    const beginRead = useCallback(() => rowReadsRef.current.begin(), []);
    // A whole list landing: a row whose by-id read STARTED after the list's did stands as it is held (or stays gone). `land`
    // writes the list as it came, through the slice's own lander; the rows are taken from the slice before it and put back after
    // it in the same update queue, so a row landed but not yet drawn is never missed. A list that started before the one its slice
    // last took (a boot and a subset's list overlapping) is left out of what `land` is given, with the keys the slice's setter
    // reads a missing list by: it says nothing of rows, counts or meta that are newer than it.
    const landLists = useCallback((data: any, read: number, land: (data: any) => void) => {
        const slices: Array<[string, string, string[], (updater: (prev: any[]) => any[]) => void]> = [
            ['requests', 'service_requests', ['requests'], setReqsHydrated],
            ['operations', 'operations', ['operations', 'operationTemplates'], setOpsOperations],
            ['users', 'users', ['users', 'ranks'], setMembersAllUsers],
        ];
        const after: Array<() => void> = [];
        let landing = data;
        for (const [field, table, keys, write] of slices) {
            const rows = data?.[field];
            if (!Array.isArray(rows)) continue;
            const stand = rowReadsRef.current.landList(table, rows.map((r: any) => String(r?.id)), read);
            if (!stand) continue;
            if (stand === 'overtaken') {
                landing = Object.fromEntries(Object.entries(landing).filter(([k]) => !keys.includes(k)));
                continue;
            }
            let held: any[] = [];
            write((prev) => { held = prev; return prev; });
            after.push(() => write((list) => stand(held, list)));
        }
        land(landing);
        after.forEach((putBack) => putBack());
    }, [setReqsHydrated, setOpsOperations, setMembersAllUsers]);

    const setStateFromData = useCallback((data: any, read?: number) => {
        if (!data) return;
        // Members slices (users, ranks, units, roles, securityClearances,
        // limitingMarkers, specializationTags, certifications, commendations,
        // syncedDiscordRoles, rankMappings, roleMappings) and Config slices
        // (brandingConfig, discordConfig, heroCardConfig, openGraphConfig,
        // radioConfig, aiConfig, wikiHomeConfig, hrConfig, publicPageConfig,
        // serviceTypes, externalTools, locations, radioChannels) and Intel
        // slices (activeBulletins) are
        // populated via DataCore's registered slice setters — call
        // applyStateData first so they fire on every bulk-state payload.
        landLists(data, read ?? rowReadsRef.current.begin(), applyStateData);

        // announcements slice lives in AnnouncementsContext now; populated via
        // its registered 'announcements' slice setter — handled by
        // applyStateData(data) above.
        // hydratedServiceRequests slice lives in RequestsContext now (Phase 4g);
        // populated via RequestsContext's registered 'requests' slice setter —
        // handled by applyStateData(data) above.
        // activeBulletins is populated via
        // IntelContext's registered slice setter (Phase 3d) — handled by
        // applyStateData(data) above.
        // operations / operationTemplates are populated via
        // OperationsContext's registered slice setters (Phase 3c) — handled by
        // applyStateData(data) above.

        // Government slices (governmentConfig, governmentBranches,
        // governmentPositions, governmentPositionHolders, governmentElections,
        // governmentFloor, governmentsFeatureConfig)
        // live in GovernmentContext now (Phase 3i — LAST Phase 3 extraction) —
        // populated via GovernmentContext's seven registered top-level slice
        // setters, handled by applyStateData(data) above. The 'governmentsConfig'
        // key in the server payload maps to the governmentsFeatureConfig slice
        // (preserved naming mismatch — see GovernmentContext comment).

        // Settings / EAM NOTE: the old `active_eam` settings row is deliberately NOT
        // part of the state payload — api/query.ts stripSecrets deletes it (old rows
        // remain until 16.1). The emergency message is a record: the boot bundle
        // carries `liveEams` for a member with a live one, and contexts/EamContext.tsx
        // reads the gated `eam_live` subset — never this blob.

        // HR (data.hr.*) slices live in HRContext now (Phase 3e) — populated
        // via HRContext's registered 'hr' slice setter, handled by
        // applyStateData(data) above.

        // Wiki
        if (data.wikiPages) { setWikiPages(data.wikiPages); setWikiPagesMeta(pickListMeta(data.wikiPagesMeta)); }

        // Warehouse (data.warehouseCatalog / data.warehouseStock /
        // data.warehouseRequests) slices live in WarehouseContext now
        // (Phase 3f) — populated via WarehouseContext's three registered
        // top-level slice setters, handled by applyStateData(data) above.

        // Org metadata (member count, pricing tier)
        if (data.orgMeta) setOrgMeta(prev => keepEqual(prev, data.orgMeta));

        // Platform settings (maintenance mode, etc.)
        if (data.platformSettings) setPlatformSettings(data.platformSettings);

    }, [applyStateData, landLists]);

    // Debounce realtime-triggered fetches: if the same subset was fetched in the last 2 seconds, skip it.
    // This prevents the double-refresh caused by broadcast + postgres_changes both firing for the same mutation.
    // Per-subset generation guard. Two writers touch the same arrays — the
    // realtime patch path (lwwUpsert, which DOES compare updatedAt) and this bundle
    // path (which replaces the whole array and does NOT). Only one was ordered.
    const subsetGenRef = useRef(createGenerationGuard());
    /** The generation of the last `main` that landed (useMainFollow: a save asks whether one begun after it was sent has). */
    const mainLandedRef = useRef(0);
    /** The same, of the last one that landed WITH its roster. */
    const mainWholeRef = useRef(0);
    /** The generation of the last `main` that landed, its config part included; a settings save's "is what is drawn newer". */
    const mainConfigLandedRef = useRef(0);
    /** The newest `main` read still out. It lands only while its generation is the current one: a later read, or a save's landing, drops it. */
    const mainOutRef = useRef<{ gen: number; read: Promise<unknown> } | null>(null);
    // Which of those reads landed, and what a signal is still owed (lib/readRetry.ts).
    const readLedgerRef = useRef(createReadLedger());

    const recentFetchesRef = useRef<Map<string, number>>(new Map());
    /** Where the newest read of each key began, in readOrder's order (lib/readRetry.ts): a signal heard after it is not its to answer. */
    const readBegunRef = useRef<Map<string, number>>(new Map());

    // Phase 3 (realtime efficiency): subsets that have been hydrated. A subset is
    // "loaded" once any successful fetchDataSubset(subset) completes (which includes
    // the forced view-mount / post-mutation refreshes — every refresh wrapper passes
    // { force: true }). A lazy subset (below) is loaded only while a screen that
    // shows it holds a watch: one that lands with no watch is not marked, and the
    // last watch's release forgets it.
    const loadedSubsetsRef = useRef<Set<string>>(new Set());
    // Where a lazy subset last let a signal go (no screen followed it), in readOrder's order: a read begun after it carries
    // every write such a signal stood for.
    const lazyDroppedRef = useRef<Map<string, number>>(new Map());

    // Subsets that are NOT part of the initial boot bundle (getState in
    // lib/db.ts ships: main, requests, announcements, discord, operations,
    // external_tools, settings, hr, duty). These are fetched only
    // when their view mounts (always with { force: true }). For these, a
    // realtime broadcast while no screen that shows the subset is mounted
    // should NOT trigger a background full-subset refetch — the data will be
    // fetched fresh, with force, the moment the user navigates there. Bundle
    // subsets stay eager: a permitted member already holds them from boot
    // (refetch is the status quo) and an unpermitted one is already stopped by
    // the Phase-2 receive-side permission gate in DataCoreContext.
    const lazyRealtimeSubsetsRef = useRef<ReadonlySet<string>>(new Set<string>(LAZY_SUBSETS));
    // A lazy subset a signal re-reads: a screen that shows it holds a watch, and a read of it has begun (a subset never
    // read stays unread until its screen asks; the screen's own read, or the watch's catch-up, starts it).
    const lazyFollowed = useCallback(
        (key: string) => (subsetWatchersRef.current.get(key) ?? 0) > 0 && readBegunRef.current.has(key),
        [],
    );

    // What the `places` read asks for beyond the active list — archived places, and each
    // place's usage (an org-wide scan the server runs only for a places manager). Each
    // is set by the last explicit refreshPlaces({ includeArchived, withUsage }) and
    // reused by the realtime refetch, which cannot know who is looking. Only the places
    // panel asks for usage; every other caller says `withUsage: false`, so leaving the
    // panel stops the scan.
    const placesIncludeArchivedRef = useRef(false);
    const placesWithUsageRef = useRef(false);

    // `started` (the bundles of Government and Finances): their read already sent by the navigation into the
    // page, landed as this forced one in its place.
    const fetchDataSubset = useCallback(async (subset: string, options?: { force?: boolean; again?: boolean; heard?: number; part?: 'config'; onFailed?: () => void; started?: Promise<unknown> }) => {
        const now = Date.now();
        // Alias-folded: 'requests' and 'service_requests' are one subset, so they must
        // share one dedupe window, one generation and one loaded-flag. The branch
        // dispatch below still uses the raw `subset` — only the KEYS collapse.
        const key = canonicalSubset(subset);
        const lastFetch = recentFetchesRef.current.get(key) || 0;
        // Skip the 2-second dedupe when the caller explicitly requests a fresh fetch — typically a post-mutation refresh
        // chained off an RPC response. The dedupe is there to suppress the broadcast + postgres_changes double-fire for the
        // same DB write; it must not suppress a user-initiated state refresh that may otherwise see a stale UI (e.g. feature
        // toggle "succeeded" but view didn't update because something else fetched 'main' < 2s earlier). A read it swallows is
        // owed the recent one's answer, and a recent one that failed has none: that one swallows nothing. Nor does one that
        // began before the signals folded into this read were heard (DataCore's trailing call): it may not carry them, and
        // nothing else reads for them.
        const heardSince = options?.heard !== undefined && options.heard > (readBegunRef.current.get(key) ?? 0);
        if (!options?.force && !heardSince && now - lastFetch < 2000
            && readLedgerRef.current.owe(key, subsetGenRef.current.current(key)) !== 'yes') return;

        // Skip realtime-triggered (non-force) refetches for a lazy subset no screen
        // follows. A lazy subset is followed while a screen that shows it holds a
        // watch and a read of it has begun (lazyFollowed): a signal heard while the
        // screen's own read is still out reads again (that read may predate the
        // write), and a screen that shows the slice it finds held hears every
        // signal, until the last screen leaves. Single-slice subsets
        // (warehouse_catalog, …) gate on their PARENT load-subset — they hydrate a
        // slice the parent bundle owns.
        const lazyKey = parentSubset(subset);
        if (!options?.force && lazyRealtimeSubsetsRef.current.has(lazyKey) && !lazyFollowed(lazyKey)) {
            lazyDroppedRef.current.set(lazyKey, options?.heard ?? readOrder());
            return;
        }

        // `main`'s config part (a settings or module-switch signal's read) is `main` without the roster and the lists. It
        // shares `main`'s generation, so it is ordered against every other `main`, and it reads the WHOLE instead while a whole
        // `main` is out and current (beginning it would drop that read's landing, roster and all) or while `main` owes a signal
        // a read failed to answer (its landing would pay that debt with no roster). It never counts as a `main` that landed for
        // a save's follow (useMainFollow): what a save waits for is the whole.
        const configPart = key === 'main' && options?.part === 'config'
            && !(mainOutRef.current !== null && mainOutRef.current.gen === subsetGenRef.current.current('main'))
            && readLedgerRef.current.owed('main') !== 'yes';

        // The dedupe's stamps (above) say "a read begun then carries every signal heard before it". A config part carries no
        // roster and no lists, so it never stamps them: a whole `main` asked for after it is never swallowed by it.
        if (!configPart) {
            recentFetchesRef.current.set(key, now);
            readBegunRef.current.set(key, readOrder());
        }

        // Claim a generation BEFORE any await. Every write below re-checks it, so a
        // slow response that started earlier can no longer land on top of a newer
        // one — see lib/genGuard.ts for why this matters (the bundle path replaces
        // whole arrays and never consults updatedAt, while the realtime patch path
        // does; only one of the two writers was ordered).
        const gen = subsetGenRef.current.begin(key);
        // And a place among the by-id reads: a row read since this list began stands over it (landLists).
        const read = rowReadsRef.current.begin();
        // A read nobody forced is a signal's or a recovery's, and a signal fires once: it is owed an answer until a read no
        // older than it has landed (the ledger). A forced read that fails asks nothing for itself (its caller is told), but a
        // signal it overtook, or one whose retry waits, is owed still. A refusal is an answer.
        const ledger = readLedgerRef.current;
        ledger.began(key, gen, !options?.force);
        const failedRead = (error: unknown) => {
            ledger.settled(key, gen);
            if (!isRetryableRead(error)) { ledger.landed(key, gen); return; }
            if (ledger.owed(key) === 'no') return;
            retryRead(key, error, { owed: () => ledger.owed(key), own: true, fresh: !options?.force && !options?.again });
        };
        fetchingStore.set(subset, true);
        try {
            if (subset === 'requests' || subset === 'service_requests') {
                // hydratedServiceRequests lives in RequestsContext now (Phase
                // 4g); write through its setter so the fetched data lands in
                // the canonical state.
                // The staff request toast settles on a list that began after the relay came, as on a by-id read: the patch gate
                // folds a busy minute's by-id reads into this list (lib/requestToastReads.ts).
                const began = requestReadOrder();
                const data = await apiService.getStateSubset('requests');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                // The subset is { requests, counts, _meta }; the per-tab head counts
                // + the window's provenance land beside the rows, after the same
                // checks, so a superseded or overtaken fetch writes neither.
                landLists({ ...data, requests: data.requests || [] }, read, (rest) => {
                    if (!rest.requests) return;
                    setReqsHydrated(rest.requests);
                    landReqsCounts(rest, now);
                    const detail: RequestListRead = {
                        began,
                        rows: (rest.requests as any[]).flatMap((r) => (typeof r?.id === 'string' && typeof r?.status === 'string'
                            ? [{ id: r.id, status: r.status, clientId: typeof r.clientId === 'number' ? r.clientId : null, serviceType: typeof r.serviceType === 'string' ? r.serviceType : null }] : [])),
                    };
                    window.dispatchEvent(new CustomEvent(REQUEST_LIST_READ_EVENT, { detail }));
                });
            } else if (subset === 'operations') {
                // operations / operationTemplates slices live in OperationsContext
                // now (Phase 3c); write through its setters so the fetched data
                // lands in the canonical state.
                const data = await apiService.getStateSubset('operations');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                // A failed read omits `operations` — landed as "unavailable", never as [].
                landLists(data, read, (rest) => {
                    landOpsOperations(rest);
                    if (rest.operationTemplates) setOpsOperationTemplates(rest.operationTemplates);
                });
            } else if (subset === 'intel') {
                // The live bulletins from `intel_bulletins` (the retired `intel` subset answers in words). A read that
                // failed keeps what was shown; the bulletins' "not read yet" stays itself, never "all clear". The Index's
                // figures are Intelligence's own read, made while it is open.
                const bulletins = await readLiveBulletins();
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                setIntelCtxActiveBulletins(bulletins.map(bulletinAsLegacy));
            } else if (subset === 'announcements') {
                // announcements slice lives in AnnouncementsContext now; land the list and
                // its two windows' metas together through its lander. An answer without
                // the list lands nothing: the homes keep what they hold rather than
                // drawing "nothing up" for a read that said nothing.
                const data = await apiService.getStateSubset('announcements');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                landAnnsNotices(data && typeof data === 'object' ? data : {});
            } else if (subset === 'hr') {
                // A read that brought no answer is told to the slice (My applications, My transfers, the vacancies): never a wait for ever.
                let data: any;
                try {
                    data = await apiService.getStateSubset('hr');
                } catch (e) {
                    if (subsetGenRef.current.tryApply(key, gen)) failHrRead();
                    throw e;
                }
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                setStateFromData(data, read);
                if (!data?.hr) failHrRead();
            } else if (subset === 'wiki') {
                const data = await apiService.getStateSubset('wiki');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                if (data.wikiPages) { setWikiPages(data.wikiPages); setWikiPagesMeta(pickListMeta(data.wikiPagesMeta)); }
            } else if (subset === 'duty') {
                // Foundation 03: the shift board (`{ mode, onDutyCount, shifts }`), landed
                // through MembersContext's 'duty' slice setter and nothing else. It is
                // always 200 — a Client gets the mode + the one reading with `shifts: []`,
                // and that reading is the value gating their request form, so it must
                // land unconditionally (the old users_presence branch froze every Client
                // at their page-load state when it skipped the fan-out).
                //
                // Deliberately NO roster patching. The old branch wrote `isDuty` and a raw
                // `lastActiveAt` onto every roster row; the heartbeat timestamp is never
                // shipped now, and the roster's dual-written `isDuty` refreshes with
                // 'main'.
                const data = await apiService.getStateSubset('duty');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                applyStateData(data);
            } else if (subset === 'warehouse') {
                // warehouseCatalog / warehouseStock / warehouseRequests slices
                // live in WarehouseContext now (Phase 3f); the response is
                // routed through applyStateData which fans out to Warehouse's
                // three registered top-level slice setters so the fetched data
                // lands in the canonical state.
                const data = await apiService.getStateSubset('warehouse');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                applyStateData(data);
            } else if (subset === 'discord') {
                const data = await apiService.getStateSubset('discord');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                setStateFromData(data, read);
            } else if (subset === 'external_tools') {
                const data = await apiService.getStateSubset('external_tools');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                setStateFromData(data, read);
            } else if (subset === 'fleet') {
                // shipCatalog / userShips / fleetGroups slices live in
                // FleetContext now (Phase 3g); the response is routed through
                // applyStateData which fans out to Fleet's three registered
                // top-level slice setters so the fetched data lands in the
                // canonical state.
                const data = await apiService.getStateSubset('fleet');
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                applyStateData(data);
            } else if (
                // Phase 4 single-slice subsets: the server returns ONE top-level
                // keyed slice ({ warehouseCatalog } /
                // …) and applyStateData fans it out to the registered setter.
                // Used by realtime handlers and by the patch fail-safe paths.
                subset === 'warehouse_catalog' ||
                subset === 'warehouse_stock' ||
                subset === 'warehouse_requests' ||
                subset === 'finances' ||
                subset === 'finances_overview' ||
                subset === 'finances_ready' ||
                subset === 'quartermaster' ||
                subset === 'qm_issuances' ||
                subset === 'qm_stock_health' ||
                subset === 'qm_member_records'
            ) {
                const data = await (subset === 'finances' && options?.started ? options.started : apiService.getStateSubset(subset));
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                applyStateData(data);
            } else if (subset === 'places') {
                // The org's places, read with org:places:view and no module gate, so a
                // Warehouse-only org and a QM-only org both keep them. A GET, so it
                // survives the post-grace lock. The failure is reported to the slice
                // (placesStatus 'error' before the first load) and still re-thrown to
                // the shared catch below for the log line.
                let data: unknown;
                try {
                    data = await apiService.getPlaces({
                        includeArchived: placesIncludeArchivedRef.current,
                        withUsage: placesWithUsageRef.current,
                    });
                } catch (e) {
                    if (subsetGenRef.current.tryApply(key, gen)) failPlaces();
                    throw e;
                }
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                landPlaces(data);
            } else if (subset === 'comms_nets') {
                // OPERATE › Comms › Nets (comms:manage, radio:manage its alias; Client-denied, no module gate). A
                // failure before any list landed is the editor's error state; after that the list stays on screen and
                // says it may be out of date. Re-thrown either way for the log line below.
                const failCommsNets = () => {
                    setCommsNetsStatus(s => (s === 'ready' ? s : 'error'));
                    setCommsNetsRefreshFailed(true);
                };
                setCommsNetsStatus(s => (s === 'ready' ? s : 'loading'));
                let data: unknown;
                try {
                    data = await apiService.getStateSubset('comms_nets');
                } catch (e) {
                    if (subsetGenRef.current.tryApply(key, gen)) failCommsNets();
                    throw e;
                }
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                const landed = landCommsNets(data);
                if (!landed) {
                    failCommsNets();
                    throw new Error('comms_nets: the answer was not a nets list');
                }
                setCommsNets(landed);
                setCommsNetsStatus('ready');
                setCommsNetsRefreshFailed(false);
            } else if (subset === 'government') {
                // governmentConfig / governmentBranches / governmentPositions /
                // governmentPositionHolders / governmentElections /
                // governmentFloor /
                // governmentsFeatureConfig slices live in GovernmentContext now
                // (Phase 3i — LAST Phase 3 extraction); the response is routed
                // through applyStateData which fans out to Government's seven
                // registered top-level slice setters so the fetched data lands
                // in the canonical state. The `!== undefined` check on
                // governmentConfig (null IS valid) is preserved inside the
                // registered setter.
                const data = await (options?.started ?? apiService.getStateSubset('government'));
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                applyStateData(data);
            } else if (subset === 'main' && configPart) {
                const data = await apiService.getStateSubset('main', { part: 'config' });
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                mainConfigLandedRef.current = gen;
                setStateFromData(data, read);
            } else if (subset === 'main') {
                const inFlight = apiService.getStateSubset('main');
                mainOutRef.current = { gen, read: inFlight };
                let data;
                try {
                    data = await inFlight;
                } finally {
                    if (mainOutRef.current?.gen === gen) mainOutRef.current = null;
                }
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                mainLandedRef.current = gen;
                mainConfigLandedRef.current = gen;
                if (Array.isArray(data?.users)) mainWholeRef.current = gen;
                setStateFromData(data, read);
            } else {
                const state = await apiService.getInitialState();
                if (!subsetGenRef.current.tryApply(key, gen)) return;
                setStateFromData(state, read);
            }
            // Phase 3: record a successful hydration so the realtime path stops
            // skipping this subset (only relevant for lazyRealtimeSubsetsRef).
            //
            // Deliberately AFTER the guarded writes, and deliberately skipped by
            // their early returns: a superseded fetch wrote nothing, so it must not
            // claim a hydration it did not perform. Marking it here would leave a
            // lazy subset believed-hydrated but empty, and the gate at the top of
            // this function would then skip every realtime refetch for it. A lazy
            // subset that lands with no screen watching it is not marked: nobody
            // shows it, so the next screen reads it fresh.
            if (!lazyRealtimeSubsetsRef.current.has(key) || subsetWatchersRef.current.get(key)) loadedSubsetsRef.current.add(key);
            ledger.landed(key, gen);
            readLanded(key);
        } catch (error) {
            console.error(`Failed to fetch subset ${subset}:`, error);
            failedRead(error);
            options?.onFailed?.();
        } finally {
            fetchingStore.set(subset, false);
        }
    }, [setStateFromData, applyStateData, landLists, landOpsOperations, setOpsOperationTemplates, setIntelCtxActiveBulletins, setReqsHydrated, landReqsCounts, landAnnsNotices, landPlaces, failPlaces, failHrRead, retryRead, readLanded, fetchingStore, lazyFollowed]);

    // ---- Phase 4: id-ful targeted hydration -------------------------------
    // Realtime handlers (DataCoreContext) deliver the single changed entity id
    // instead of triggering a full-subset refetch. We fetch just that row via
    // its by-id endpoint and upsert it with last-write-wins. The org channel
    // never carries row data (that would bypass the server clearance/permission
    // filters) — only ids — so the by-id fetch IS the permission/clearance gate.

    // subset (as named by the realtime handler) → owning slice table key used
    // by optimisticUpdate / lwwUpsert. Returns null for subsets without a
    // targeted patcher yet (they fall back to a full refetch).
    const entityPatchTable = useCallback((subset: string): string | null => {
        switch (subset) {
            case 'requests':
            case 'service_requests': return 'service_requests';
            case 'operations': return 'operations';
            case 'warehouse_catalog': return 'warehouse_catalog';
            case 'warehouse_stock': return 'warehouse_stock';
            case 'warehouse_requests': return 'warehouse_requests';
            case 'treasury_accounts': return 'treasury_accounts';
            case 'treasury_ledger': return 'treasury_ledger';
            case 'qm_catalog': return 'quartermaster_catalog';
            case 'qm_location': return 'quartermaster_locations';
            case 'qm_issuance': return 'quartermaster_issuances';
            case 'hr_jobs': return 'hr_job_postings';
            case 'hr_transfers': return 'hr_transfer_requests';
            case 'hr_templates': return 'hr_interview_templates';
            case 'hr_positions': return 'personnel_positions';
            case 'user_ships': return 'user_ships';
            case 'fleet_groups': return 'fleet_groups';
            case 'users': return 'users';
            default: return null;
        }
    }, []);

    // subset → single-entity by-id fetcher. Returns the list-shaped, mapped
    // entity, or null if it was deleted between emit and fetch. Each fetcher is
    // org-scoped + permission/clearance-filtered server-side.
    const fetchEntityById = useCallback(async (subset: string, id: string): Promise<any> => {
        switch (subset) {
            case 'requests':
            case 'service_requests': return apiService.getServiceRequest(id);
            case 'operations': return apiService.getOperation(id);
            case 'warehouse_catalog': return apiService.getWarehouseCatalogItem(id);
            case 'warehouse_stock': return apiService.getWarehouseStockRow(id);
            case 'warehouse_requests': return apiService.getWarehouseRequest(id);
            case 'treasury_accounts': return apiService.getTreasuryAccount(id);
            case 'treasury_ledger': return apiService.getLedgerEntryDetail(id);
            case 'qm_catalog': return apiService.getQmCatalogItemDetail(id);
            case 'qm_location': return apiService.getQmLocationDetail(id);
            case 'qm_issuance': return apiService.getQmIssuanceDetail(id);
            case 'hr_jobs': return apiService.getHRDetail('hr_job_detail', id);
            case 'hr_transfers': return apiService.getHRDetail('hr_transfer_detail', id);
            case 'hr_templates': return apiService.getHRDetail('hr_template_detail', id);
            case 'hr_positions': return apiService.getHRDetail('hr_position_detail', id);
            case 'user_ships': return apiService.getUserShipDetail(id);
            // Returns the group WITH assignedShips hydrated (assign/unassign/
            // reorder-ships events patch through the owning group).
            case 'fleet_groups': return apiService.getFleetGroupDetail(id);
            // user_detail is per-viewer permission/clearance-stripped server-side
            // (same as the bulk roster), so upserting it into allUsers is safe.
            case 'users': return apiService.getUserDetail(Number(id));
            default: return null;
        }
    }, []);

    // Per-entity dedup: collapses a broadcast that is redelivered (or, for a
    // both-paths subset, a broadcast + postgres_changes near-simultaneous
    // double-fire) for the SAME entity, without suppressing distinct user
    // actions. The wired subsets (requests/operations) are
    // broadcast-only, so the only thing to collapse is sub-window redelivery —
    // hence a SHORT window. Anything longer wrongly swallows a genuine second
    // edit to the same row (which has no postgres_changes fallback to recover).
    const recentEntityPatchesRef = useRef<Map<string, number>>(new Map());
    const PATCH_DEDUP_MS = 250;
    // Delete tombstones: when a delete lands for an entity while a by-id update
    // fetch for it is still in flight, the fetch's (now stale) row must NOT be
    // re-inserted. We compare the tombstone time to when the fetch started.
    const recentEntityDeletesRef = useRef<Map<string, number>>(new Map());

    // Eviction for the two maps above. Neither had any: the only delete anywhere is
    // the single tombstone retraction below, so both grew for the life of the tab —
    // and the id half of the key comes off a PUBLIC channel, so the key SPACE is
    // attacker-chosen. Slow, unbounded, never stops.
    //
    // The algorithm lives in lib/stampMap.ts so it can be tested without a provider;
    // stampKey's delete-then-set is what keeps iteration order in AGE order, which is
    // what pruneStampMap's early exit depends on.
    const TOMBSTONE_TTL_MS = 60_000;
    const PATCH_MAP_MAX = 500;

    // Route an updater fn to the slice that owns `table`. Covers DataContext-held
    // setters AND the context-owned setters DataContext reads via useWarehouse()/
    // useFleet() (those providers mount OUTSIDE DataProvider, so
    // their setStates are in scope here). Returns false if no slice owns it.
    const applyToSlice = useCallback((table: string, updater: (prev: any[]) => any[]): boolean => {
        switch (table) {
            case 'service_requests': setReqsHydrated(updater); return true;
            case 'operations': setOpsOperations(updater); return true;
            case 'warehouse_catalog': setWarehouseCatalog(updater); return true;
            case 'warehouse_stock': setWarehouseStock(updater); return true;
            case 'warehouse_requests': setWarehouseRequests(updater); return true;
            case 'treasury_accounts': setTreasuryAccounts(updater); return true;
            case 'treasury_ledger': setTreasuryLedger(updater); return true;
            case 'quartermaster_catalog': setQmCatalog(updater); return true;
            case 'quartermaster_locations': setQmLocations(updater); return true;
            case 'quartermaster_issuances': setQmIssuances(updater); return true;
            case 'intel_bulletins': setIntelCtxActiveBulletins(updater); return true;
            case 'hr_applications': setHrCtxApplicants(updater); return true;
            case 'hr_job_postings': setHrJobs(updater); return true;
            case 'hr_transfer_requests': setHrCtxTransfers(updater); return true;
            case 'hr_interview_templates': setHrCtxTemplates(updater); return true;
            case 'personnel_positions': setHrCtxPositions(updater); return true;
            case 'user_ships': setFleetUserShips(updater); return true;
            case 'fleet_groups': setFleetFleetGroups(updater); return true;
            case 'users': setMembersAllUsers(updater); return true;
            // Additional eligible subsets are wired in as Phase 4 expands.
            default: return false;
        }
    }, [setReqsHydrated, setOpsOperations, setWarehouseCatalog, setWarehouseStock, setWarehouseRequests, setTreasuryAccounts, setTreasuryLedger, setQmCatalog, setQmLocations, setQmIssuances, setIntelCtxActiveBulletins, setHrCtxApplicants, setHrJobs, setHrCtxTransfers, setHrCtxTemplates, setHrCtxPositions, setFleetUserShips, setFleetFleetGroups, setMembersAllUsers]);

    // Last-write-wins upsert into the owning slice. The incoming row is ALWAYS
    // freshly fetched current server state, so we apply it unless our local copy
    // is STRICTLY newer (the genuine out-of-order in-flight-fetch / newer-local
    // case). We deliberately apply on EQUAL updatedAt: many mutations don't
    // advance updated_at (operations never bumps it; request responder/party/
    // note edits touch child tables only), and dropping equal-timestamp patches
    // froze those lists. Re-applying an identical row is harmless (idempotent).
    const lwwUpsert = useCallback((table: string, entity: any) => {
        if (!entity || entity.id == null) return;
        applyToSlice(table, (prev: any[]) => {
            // Identity match via the table's slice key (`id` for everything
            // except health ratings, which key on targetOrgId — see
            // SLICE_MATCH_KEY). The fetched entity always carries both.
            const entityKey = sliceKeyOf(table, entity);
            const idx = prev.findIndex((i: any) => sliceKeyOf(table, i) === entityKey);
            if (idx === -1) return [entity, ...prev];
            const existing = prev[idx];
            const existingTs = existing?.updatedAt ? new Date(existing.updatedAt).getTime() : 0;
            const incomingTs = entity?.updatedAt ? new Date(entity.updatedAt).getTime() : 0;
            // Reject ONLY a strictly-older incoming copy (real out-of-order). Equal
            // applies — see the block comment above.
            if (existingTs && incomingTs && existingTs > incomingTs) return prev;
            const next = prev.slice();
            next[idx] = entity;
            return next;
        });
    }, [applyToSlice]);

    // Remove an entity by its slice key from its owning slice (realtime delete
    // path). `id` is whatever the emit carried — a row id for most tables, the
    // targetOrgId for health ratings — matched via the same SLICE_MATCH_KEY
    // used by lwwUpsert so patch and delete agree on row identity.
    const removeFromSlice = useCallback((table: string, id: string | number) => {
        applyToSlice(table, (prev: any[]) => prev.filter((i: any) => sliceKeyOf(table, i) !== String(id)));
    }, [applyToSlice]);

    // Cross-slice nesting (fleet): a user_ships row also appears inside
    // fleetGroups[].assignedShips (hydrated from the junction table). Keep
    // those nested copies in sync on id-ful ship patches so a rename/status
    // flip doesn't go stale inside group cards. entity === null removes the
    // ship from every group (hard delete cascades the junction rows away).
    // The junction-derived assignmentId on the existing nested copy is
    // preserved (the by-id ship fetch doesn't carry it).
    const syncShipIntoGroups = useCallback((id: string | number, entity: any | null) => {
        setFleetFleetGroups((prev: any[]) => {
            let changed = false;
            const next = prev.map((g: any) => {
                const ships: any[] = g.assignedShips || [];
                const idx = ships.findIndex((s: any) => String(s.id) === String(id));
                if (idx === -1) return g;
                changed = true;
                if (entity === null) {
                    return { ...g, assignedShips: ships.filter((s: any) => String(s.id) !== String(id)) };
                }
                const nextShips = ships.slice();
                nextShips[idx] = { ...entity, assignmentId: ships[idx].assignmentId };
                return { ...g, assignedShips: nextShips };
            });
            return changed ? next : prev;
        });
    }, [setFleetFleetGroups]);

    // One by-id read landed in its slice: the body the realtime patch and the acts' door share. Rejects when the read failed.
    // `owed`: an act's answer alone refused it, so the row has not been read since (lib/rowReads.ts).
    const landEntityRead = useCallback(async (subset: string, table: string, id: string | number, startedAt: number): Promise<{ row: any; owed: boolean }> => {
        const key = `${table}:${id}`;
        const read = rowReadsRef.current.begin();
        // The staff request toast settles on a request's by-id read that began after the relay came (lib/requestToastReads.ts).
        const began = table === 'service_requests' ? requestReadOrder() : 0;
        const landed = (row: any) => {
            if (table !== 'service_requests') return;
            const detail: RequestRowRead = {
                requestId: String(id), began,
                status: typeof row?.status === 'string' ? row.status : null,
                clientId: typeof row?.clientId === 'number' ? row.clientId : null,
                serviceType: typeof row?.serviceType === 'string' ? row.serviceType : null,
            };
            window.dispatchEvent(new CustomEvent(REQUEST_ROW_READ_EVENT, { detail }));
        };
        const entity = await fetchEntityById(subset, String(id));
        // A read that covers this row and started later has landed, by its id or as a list: this one is older than what is on screen.
        // (Two by-id reads of one row overlap whenever an act's own signal and the act's own read run together.)
        if (!rowReadsRef.current.landRow(table, id, read)) return { row: entity ?? null, owed: rowReadsRef.current.owed(table, id, read) };
        // A delete landed while our fetch was in flight → honour it, don't
        // re-insert the (now stale) row we just fetched. STRICTLY greater: a
        // tombstone equal to startedAt is our own delete hint, which must be
        // confirmed by the fetch below rather than trusted. A concurrent delete
        // landing inside the same millisecond is missed here, but it self-heals —
        // that dispatch runs its own confirming read and removes the row.
        if ((recentEntityDeletesRef.current.get(key) || 0) > startedAt) {
            removeFromSlice(table, id);
            if (table === 'user_ships') syncShipIntoGroups(id, null);
            landed(null);
            return { row: null, owed: false };
        }
        if (!entity) {
            removeFromSlice(table, id);
            if (table === 'user_ships') syncShipIntoGroups(id, null);
            landed(null);
            return { row: null, owed: false };
        }
        // The server contradicted the delete hint, so retract the tombstone. It
        // was written from an unconfirmed (forgeable) payload and nothing else
        // clears it: left standing, the nested-resurrection filter below would
        // keep stripping this live ship out of every fleet_groups patch for the
        // rest of the session — a forged `fleet_update {deleted:true}` mutating
        // client state from payload contents, which is exactly what the hint
        // contract exists to prevent.
        recentEntityDeletesRef.current.delete(key);
        // Nested-resurrection guard: a fleet-group fetch that STARTED before
        // a ship delete landed can carry the deleted ship inside
        // assignedShips — drop tombstoned ships before upserting the group
        // (ship ids are serials, never reused, so the filter can't hide a
        // legitimately re-added ship).
        if (table === 'fleet_groups' && Array.isArray(entity.assignedShips)) {
            entity.assignedShips = entity.assignedShips.filter(
                (s: any) => !recentEntityDeletesRef.current.has(`user_ships:${s.id}`)
            );
        }
        lwwUpsert(table, entity);
        if (table === 'user_ships') syncShipIntoGroups(id, entity);
        landed(entity);
        return { row: entity, owed: false };
    }, [fetchEntityById, removeFromSlice, lwwUpsert, syncShipIntoGroups]);

    // Targeted patch entry point, registered with DataCore. On an id-ful realtime
    // event: fetch the single entity by id and LWW-upsert it — INCLUDING when the
    // payload says `deleted`, which is only a hint (see the SECURITY note below).
    // Removal happens solely at the `!entity` branch, once the permission-gated
    // by-id read confirms the row is gone. Falls back to a full refetch for
    // unconfigured subsets or on fetch error so we never silently miss data.
    const patchEntityById = useCallback(async (subset: string, id: string | number, opts?: { deleted?: boolean }) => {
        const table = entityPatchTable(subset);
        // Fail-safe refetches go to the subset's PARENT load-subset: the detail
        // subset itself has no list branch in fetchDataSubset (falling through
        // to getInitialState() would not even carry the slice — the boot bundle
        // excludes warehouse/fleet).
        const refetchKey = parentSubset(subset);
        if (!table) { realtimeRefetch(refetchKey); return; }

        // Don't hydrate a lazy subset no screen follows; it loads fresh (with
        // force) on navigation. One a screen follows whose slice is not loaded (its
        // read is still out, or it shows what an earlier screen left) is read
        // whole: one row patched into it would sit among rows nothing has re-read.
        // Detail subsets (warehouse_catalog, user_ships, …) hydrate the slice
        // loaded under their parent subset, so gate on the parent's state.
        const loadKey = refetchKey;
        if (lazyRealtimeSubsetsRef.current.has(loadKey)) {
            if (!lazyFollowed(loadKey)) { lazyDroppedRef.current.set(loadKey, readOrder()); return; }
            if (!loadedSubsetsRef.current.has(loadKey)) { realtimeRefetch(refetchKey); return; }
        }

        // Keyed by the SLICE, not the subset's name: 'requests' (an act's read) and 'service_requests' (a signal's) are one row,
        // so a tombstone or a landing stamped by either is seen by both.
        const key = `${table}:${id}`;
        const startedAt = Date.now();
        const listsBegun = subsetGenRef.current.current(refetchKey);
        // SECURITY: `deleted` is a HINT, never an instruction.
        //
        // A live payload is a signal, never a fact: it now comes only through our own
        // stream (GET /api/live), and is still treated as untrusted. When the org
        // channels were public Supabase channels anyone could publish onto them, and
        // this branch short-circuited straight into removeFromSlice(), so a forged
        // `user_update {deleted:true}` deleted a member from every connected client's
        // state with no server round-trip at all.
        //
        // So we only TOMBSTONE here (load-bearing for the in-flight-fetch race below)
        // and then fall through to the ordinary by-id fetch. The removal happens at
        // the `if (!entity)` branch, i.e. only once the org-scoped, permission- and
        // clearance-gated *_detail read confirms the row is really gone. That keeps
        // the invariant the rest of this file already relies on: no broadcast, forged
        // or genuine, mutates client state without a server round-trip.
        //
        // The tombstone is stamped with EXACTLY startedAt, and the in-flight guard
        // below compares STRICTLY GREATER, so the hint that triggered THIS dispatch
        // can never trip its own guard. Stamping it with a separate Date.now() put it
        // in the same millisecond as startedAt, which made the `>=` there true and
        // removed the row anyway — silently defeating the confirming read that this
        // entire change exists to force.
        if (opts?.deleted) {
            // TTL is generous relative to what a tombstone guards — the in-flight
            // window of a by-id fetch, which is a network round trip, not a minute.
            pruneStampMap(recentEntityDeletesRef.current, TOMBSTONE_TTL_MS, PATCH_MAP_MAX, startedAt);
            stampKey(recentEntityDeletesRef.current, key, startedAt);
        }

        // A delete hint always gets its confirming fetch: it must not be swallowed by
        // the dedupe window behind a preceding update for the same entity, or the row
        // would linger locally until the next full refetch. (Before the fall-through
        // above, the delete branch bypassed this dedupe by returning early.) THIS
        // dedupe has no trailing re-issue, so a delete it swallowed would be lost
        // outright, whereas the gate COALESCES; a delete it suppresses is still
        // reconciled by the parent-bundle refetch at window end.
        if (!opts?.deleted && startedAt - (recentEntityPatchesRef.current.get(key) || 0) < PATCH_DEDUP_MS) return;
        pruneStampMap(recentEntityPatchesRef.current, PATCH_DEDUP_MS, PATCH_MAP_MAX, startedAt);
        stampKey(recentEntityPatchesRef.current, key, startedAt);

        try {
            await landEntityRead(subset, table, id, startedAt);
        } catch (e) {
            console.error(`[DataContext] patchEntityById failed for ${subset}:${id}:`, e);
            // Fail safe: the parent bundle, COOLED. A refusal reads it now. A failure worth asking again (a 429, a 5xx) asks
            // for it after the retry's spread, one retry a bundle, and now where no retry can stand; nothing where a bundle
            // read begun since this patch has LANDED (it has the row; one that only began may fail).
            const ledger = readLedgerRef.current;
            if (!isRetryableRead(e)) { realtimeRefetch(refetchKey); return; }
            if (ledger.owe(refetchKey, listsBegun + 1) === 'no') return;
            if (!retryRead(refetchKey, e, { owed: () => ledger.owed(refetchKey), own: false, fresh: false })) realtimeRefetch(refetchKey);
        }
    }, [entityPatchTable, landEntityRead, realtimeRefetch, retryRead, lazyFollowed]);

    // The acts' door: one row read NOW, for the act that changed it. It is the patch above without the 250 ms dedupe and the
    // lazy gate (an act's answer is read by a request that started after it, never by its own signal's), and it REJECTS when
    // the read failed, so the caller can fall back to the list read. Resolves to the row as the server answers it, null when
    // this viewer no longer reads it (it has left the slice by then). A read that another act's answer refused has landed nothing:
    // it resolves with the door's later read of that row where one is out (that act's own), else it asks again.
    const doorReadsRef = useRef(new Map<string, Promise<any>>());
    const readEntityNow = useCallback<ReadEntityNow>(async (subset, id) => {
        const table = entityPatchTable(subset);
        if (!table) throw new Error(`readEntityNow: ${subset} has no by-id read`);
        const key = `${table}:${id}`;
        const ask = (): Promise<any> => {
            const out: Promise<any> = landEntityRead(subset, table, id, Date.now()).then(({ row, owed }) => {
                if (!owed) return row;
                const later = doorReadsRef.current.get(key);
                return later && later !== out ? later : ask();
            });
            doorReadsRef.current.set(key, out);
            const done = () => { if (doorReadsRef.current.get(key) === out) doorReadsRef.current.delete(key); };
            out.then(done, done);
            return out;
        };
        return ask();
    }, [entityPatchTable, landEntityRead]);

    // Requests and Operations mount OUTSIDE this provider: their acts reach the door by registration (the refresh pattern).
    useEffect(() => registerReqsReadEntityNow(readEntityNow), [registerReqsReadEntityNow, readEntityNow]);
    useEffect(() => registerReqsRowAnswered((id) => rowReadsRef.current.answered('service_requests', id)), [registerReqsRowAnswered]);
    useEffect(() => registerOpsReadEntityNow(readEntityNow), [registerOpsReadEntityNow, readEntityNow]);

    // Register fetchDataSubset with DataCore so the realtime channel's
    // broadcast/postgres_changes handlers can dispatch back into our slice
    // setters. Re-registered whenever fetchDataSubset's identity changes
    // (rare — only on setStateFromData updates).
    useEffect(() => {
        registerFetchDataSubset(fetchDataSubset);
        return () => registerFetchDataSubset(null);
    }, [fetchDataSubset, registerFetchDataSubset]);

    // Register the id-ful targeted patcher with DataCore (mirrors
    // registerFetchDataSubset). DataCore's gatedPatch dispatches here.
    useEffect(() => {
        registerEntityPatcher(patchEntityById);
        return () => registerEntityPatcher(null);
    }, [patchEntityById, registerEntityPatcher]);

    // Mirror current feature-flag values into DataCore so the next channel
    // rebuild attaches/detaches the warehouse and government broadcast
    // listeners according to current org settings. settings_update and
    // features_update broadcasts (handled inside DataCore) trigger a rebuild
    // shortly after these flags update, so toggling a feature on/off picks
    // up the new gating without a page reload.
    useEffect(() => {
        registerFeatureFlags({
            // Through the registry, so the Logistics parent switch is read too.
            warehouseEnabled: moduleOn(orgMeta?.features, 'warehouse'),
            governmentsEnabled: governmentsFeatureConfig?.enabled === true,
            financesEnabled: orgMeta?.features?.finances?.enabled === true,
            quartermasterEnabled: moduleOn(orgMeta?.features, 'quartermaster'),
        });
    }, [orgMeta, governmentsFeatureConfig, registerFeatureFlags]);

    // Warm the audio cache for all org-configured sound URLs as soon as
    // brandingConfig lands. Without this, the first time a chime fires
    // (toast, request alert, radio mic cue) the browser stalls fetching
    // and decoding the file, desyncing the sound from the on-screen action.
    // The EAM tone is warmed only when the org chose its own file: the seeded
    // third-party default is never the org's choice and is never requested
    // (lib/eamTone.ts); the built-in tone needs no file at all.
    useEffect(() => {
        prefetchSounds([
            brandingConfig.bootSoundUrl,
            brandingConfig.newRequestSoundUrl,
            brandingConfig.assignmentSoundUrl,
            eamTonePrefetchUrl({ eamTone: brandingConfig.eamTone, eamSoundUrl: brandingConfig.eamSoundUrl }),
            brandingConfig.radioMicCueUrl,
            brandingConfig.radioSquelchUrl,
        ]);
    }, [
        brandingConfig.bootSoundUrl,
        brandingConfig.newRequestSoundUrl,
        brandingConfig.assignmentSoundUrl,
        brandingConfig.eamSoundUrl,
        brandingConfig.eamTone,
        brandingConfig.radioMicCueUrl,
        brandingConfig.radioSquelchUrl,
    ]);

    // Post-action refresh helpers. Every mutation that chains one of these
    // also emits a broadcast (or postgres_changes event) that triggers the
    // same subset refresh — these wrappers are the fallback when the websocket
    // is mid-reconnect or the broadcast is otherwise missed.
    //
    // All wrappers pass `{ force: true }` to bypass fetchDataSubset's 2-second
    // dedupe. The dedupe exists to suppress the broadcast + postgres_changes
    // double-fire from a *single* mutation; it must NOT suppress a deliberate
    // post-mutation refresh that happens to land within 2s of an unrelated
    // realtime event (tab-focus resync, another user's mutation, etc.).
    // Realtime handlers in DataCoreContext call fetchDataSubset directly via
    // callFetcher() without force, so the dedupe still protects that path.
    const refreshRequests = useCallback((opts?: { onFailed?: () => void }) => fetchDataSubset('requests', { force: true, onFailed: opts?.onFailed }), [fetchDataSubset]);
    const refreshHR = useCallback((opts?: { onFailed?: () => void }) => fetchDataSubset('hr', { force: true, onFailed: opts?.onFailed }), [fetchDataSubset]);
    // Operations subset refresh — registered with OperationsContext
    // below so its template methods can chain post-RPC refreshes without
    // importing useData(). Also exposed on the DataContext value verbatim to
    // preserve the useData() public shape.
    const refreshOperations = useCallback(() => fetchDataSubset('operations', { force: true }), [fetchDataSubset]);

    // Operation template methods (createOperationTemplate, updateOperationTemplate,
    // deleteOperationTemplate, extractTemplateFromOperation, importOperationTemplate)
    // moved to OperationsContext (Phase 3c). They're destructured from
    // useOperations() at the top of this provider and re-exposed on the
    // DataContext value below.

    const refreshIntel = useCallback(() => fetchDataSubset('intel', { force: true }), [fetchDataSubset]);
    const refreshAnnouncements = useCallback(() => fetchDataSubset('announcements', { force: true }), [fetchDataSubset]);
    const refreshWiki = useCallback((opts?: { onFailed?: () => void }) => fetchDataSubset('wiki', { force: true, onFailed: opts?.onFailed }), [fetchDataSubset]);
    const refreshWarehouse = useCallback(() => fetchDataSubset('warehouse', { force: true }), [fetchDataSubset]);
    const refreshFleet = useCallback(() => fetchDataSubset('fleet', { force: true }), [fetchDataSubset]);
    const ensureFleetLoaded = useCallback(() => {
        if (shipCatalog.length === 0) return fetchDataSubset('fleet', { force: true });
        return Promise.resolve();
    }, [shipCatalog.length, fetchDataSubset]);
    const refreshFinances = useCallback((opts?: { started?: Promise<unknown> }) => fetchDataSubset('finances', { force: true, started: opts?.started }), [fetchDataSubset]);
    const refreshQuartermaster = useCallback((opts?: { onFailed?: () => void }) => fetchDataSubset('quartermaster', { force: true, onFailed: opts?.onFailed }), [fetchDataSubset]);
    const refreshQmIssuances = useCallback(() => fetchDataSubset('qm_issuances', { force: true }), [fetchDataSubset]);
    // An explicit includeArchived / withUsage is remembered for the realtime refetch; an
    // omitted one keeps the last answer.
    const refreshPlaces = useCallback((opts?: PlacesReadOptions) => {
        if (opts?.includeArchived !== undefined) placesIncludeArchivedRef.current = opts.includeArchived;
        if (opts?.withUsage !== undefined) placesWithUsageRef.current = opts.withUsage;
        return fetchDataSubset('places', { force: true });
    }, [fetchDataSubset]);
    const refreshGovernment = useCallback((opts?: { started?: Promise<unknown> }) => fetchDataSubset('government', { force: true, started: opts?.started }), [fetchDataSubset]);
    // Read `main` and wait until one begun now or later has LANDED. A read somebody waits for can be dropped while it is out (a
    // later read, a save's landing): the wait goes on to the one that replaced it, or reads again, and never ends as if the
    // dropped read had landed. It stops at a read that failed (nothing dropped it), and after MAIN_WAIT_MS it takes no other, so
    // saves landing without a pause cannot hold it for ever.
    const refreshMainState = useCallback(async (): Promise<void> => {
        const guard = subsetGenRef.current;
        const mark = guard.current('main');
        const until = Date.now() + MAIN_WAIT_MS;
        let read: Promise<unknown> = fetchDataSubset('main', { force: true });
        for (;;) {
            const gen = guard.current('main');
            try { await read; } catch { /* its own reader logs it */ }
            if (mainLandedRef.current > mark || guard.current('main') === gen || Date.now() >= until) return;
            const out = mainOutRef.current;
            read = out !== null && out.gen === guard.current('main') ? out.read : fetchDataSubset('main', { force: true });
        }
    }, [fetchDataSubset]);

    // ---- The comms nets (OPERATE › Comms › Nets) and the move ----------------------
    // Every writer refreshes what it changed (the CRUD-refresh rule). A standing LiveKit net's
    // name, order, creation and deletion change `radio_channels`, which rides the `main` bundle
    // (the dock, the console, Dispatch), so those refresh both; an overlay-only edit (purpose,
    // in-game fields, Discord link, the advisory lists) refreshes the nets alone.
    const refreshCommsNets = useCallback(() => fetchDataSubset('comms_nets', { force: true }), [fetchDataSubset]);
    const refreshCommsNetsAndMain = useCallback(
        () => Promise.all([fetchDataSubset('comms_nets', { force: true }), refreshMainState()]).then(() => undefined),
        [fetchDataSubset, refreshMainState],
    );
    // Stable for the editor's mount effect: the fetcher is read through a ref, so a change of
    // fetchDataSubset's identity never re-runs the effect (a release and a second read).
    const fetchDataSubsetRef = useRef(fetchDataSubset);
    useEffect(() => { fetchDataSubsetRef.current = fetchDataSubset; }, [fetchDataSubset]);
    // A watch on a lazy subset, held by a screen that shows it (useWatchSubset). The last release forgets the subset was
    // loaded, so a signal reads nothing until a screen opens and reads it. A release is idempotent. The first watch on a
    // subset an earlier screen read and left (held, not loaded: signals went unread since) catches it up once the commit's
    // effects have run, unless a read of it began in them (the screen's own forced read): a door that shows the held slice
    // without reading it (a link picker, Jump to) never shows what nothing has followed. Nor while a read is still out that
    // began after every signal the subset let go: it lands under this watch and is the catch-up (a screen that asked in an
    // earlier commit than the door, as Home at a boot before the bell's watch).
    const watchSubset = useCallback<WatchSubset>((subset) => {
        const watchers = subsetWatchersRef.current;
        const first = !watchers.get(subset);
        watchers.set(subset, (watchers.get(subset) ?? 0) + 1);
        if (first && readBegunRef.current.has(subset) && !loadedSubsetsRef.current.has(subset)) {
            const begun = readBegunRef.current.get(subset);
            setTimeout(() => {
                if (!watchers.get(subset) || loadedSubsetsRef.current.has(subset) || readBegunRef.current.get(subset) !== begun) return;
                if (fetchingStore.isFetching(subset) && (lazyDroppedRef.current.get(subset) ?? 0) < (begun ?? 0)) return;
                void fetchDataSubsetRef.current(subset, { heard: readOrder() });
            }, 0);
        }
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const left = (watchers.get(subset) ?? 1) - 1;
            if (left > 0) { watchers.set(subset, left); return; }
            watchers.delete(subset);
            loadedSubsetsRef.current.delete(subset);
        };
    }, [fetchingStore]);
    // Asked as a reading is taken (the report sheet's classified net): the slice was read while watched, every signal followed.
    const isSubsetCurrent = useCallback<SubsetCurrent>((subset) => loadedSubsetsRef.current.has(subset), []);
    // The nets editor's watch reads the list as it starts.
    const watchCommsNets = useCallback(() => {
        const release = watchSubset('comms_nets');
        void fetchDataSubsetRef.current('comms_nets', { force: true });
        return release;
    }, [watchSubset]);
    const createCommsNet = useCallback(async (payload: CreateCommsNetPayload) => {
        const result: unknown = await rpcAction('comms:create_net', payload);
        await refreshCommsNetsAndMain();
        // Only an explicit false: an answer without the flag is a net made whole.
        const detailsSaved = !(result && typeof result === 'object' && (result as { detailsSaved?: unknown }).detailsSaved === false);
        return { detailsSaved };
    }, [rpcAction, refreshCommsNetsAndMain]);
    const updateCommsNet = useCallback((payload: UpdateCommsNetPayload) =>
        rpcAction('comms:update_net', payload).then(payload.patch.name !== undefined ? refreshCommsNetsAndMain : refreshCommsNets),
    [rpcAction, refreshCommsNetsAndMain, refreshCommsNets]);
    const reorderCommsNets = useCallback((payload: ReorderCommsNetsPayload) =>
        rpcAction('comms:reorder_nets', payload).then(refreshCommsNetsAndMain),
    [rpcAction, refreshCommsNetsAndMain]);
    const deleteCommsNet = useCallback((payload: DeleteCommsNetPayload) =>
        rpcAction('comms:delete_net', payload).then(refreshCommsNetsAndMain),
    [rpcAction, refreshCommsNetsAndMain]);
    const setCommsNetAccess = useCallback((payload: SetCommsNetAccessPayload) =>
        rpcAction('comms:set_net_access', payload).then(
            refreshCommsNets,
            async (e: unknown) => {
                // The list this viewer holds is known stale: re-read it before the refusal reaches
                // the dialog (a failed re-read must not replace the server's words).
                if ((e as { code?: unknown } | null)?.code === 'STALE_LIST') await refreshCommsNets().catch(() => undefined);
                throw e;
            },
        ),
    [rpcAction, refreshCommsNets]);
    // updateRadioConfig refreshes `main` itself; the nets list carries the start-net marker.
    const setStartNet = useCallback((channelSlug: string) =>
        updateRadioConfig({ channelName: channelSlug }).then(refreshCommsNets),
    [updateRadioConfig, refreshCommsNets]);
    // The order (always the list form) and the all-stations call. Their answers are landed here
    // (allowlist rebuilds, lib/commsVoice.ts) and handed back: nothing in `main` moves with them,
    // the Dispatch board re-reads itself on the answer, and the members named hear it on
    // notification_update. A rejection keeps the server's error (its code and words).
    const moveManyToNet = useCallback(async (targetUserIds: readonly number[], roomName: string, opts?: RpcOptions) => {
        const payload: CommsMovePayload = { targetUserIds: [...targetUserIds], roomName };
        const results = parseMoveResults(await rpcAction('comms:move', payload, opts));
        if (results === null) throw answerUnreadable();
        return results;
    }, [rpcAction]);
    const moveToNet = useCallback(async (targetUserId: number, roomName: string, opts?: RpcOptions) => {
        const results = await moveManyToNet([targetUserId], roomName, opts);
        const mine = results.find((r) => r.targetUserId === targetUserId);
        if (!mine) throw answerUnreadable();
        return mine;
    }, [moveManyToNet]);
    const callReach = useCallback(async (roomName: string) => {
        const payload: CommsCallReachPayload = { roomName };
        const reach = parseCommsCallReach(await rpcAction('comms:call_reach', payload));
        if (reach === null) throw answerUnreadable();
        return reach.onNet;
    }, [rpcAction]);
    const callNet = useCallback(async (roomName: string, body: string) => {
        const payload: CommsCallPayload = { roomName, body };
        const result = parseCommsCallResult(await rpcAction('comms:call', payload));
        if (result === null) throw answerUnreadable();
        return result;
    }, [rpcAction]);
    const readDiscordChannels = useCallback(async () => {
        const read = await rpcAction('comms:discord_channels', {});
        const r = read as Partial<DiscordChannelsRead> | null;
        if (r === null || typeof r !== 'object' || (r.ok !== true && r.ok !== false)) throw answerUnreadable();
        return read as DiscordChannelsRead;
    }, [rpcAction]);
    const readNetDiscordRoles = useCallback(async (key: CommsNetKey) => {
        const read = parseNetDiscordRoles(await rpcAction('comms:net_discord_roles', { key }));
        if (read === null) throw answerUnreadable();
        return read;
    }, [rpcAction]);
    const refreshDiscord = useCallback(() => fetchDataSubset('discord', { force: true }), [fetchDataSubset]);
    const refreshExternalTools = useCallback(() => fetchDataSubset('external_tools', { force: true }), [fetchDataSubset]);
    // Foundation 03: the post-mutation refetch every duty method (SessionContext)
    // chains — the narrow board, not the whole boot bundle refreshUser() pulls.
    const refreshDuty = useCallback(() => fetchDataSubset('duty', { force: true }), [fetchDataSubset]);

    // Register our refresh callbacks with MembersContext so its CRUD methods
    // can trigger post-RPC refreshes without depending on useData() (which
    // would create a context cycle — Members is mounted OUTSIDE Data).
    // A console save (those two contexts) that has landed its value drops a `main` still out, which may have started before
    // the write, and reads `main` again itself: the follow it owes. `landFeatures` draws a module switch from its answer.
    const heldFeaturesRef = useRef(orgMeta?.features);
    useEffect(() => { heldFeaturesRef.current = orgMeta?.features; }, [orgMeta]);
    const mainLandings = useMemo((): MainLandings => ({
        supersede: () => { subsetGenRef.current.begin('main'); },
        begun: () => subsetGenRef.current.current('main'),
        landedSince: (mark) => mainLandedRef.current > mark,
        wholeSince: (mark) => mainWholeRef.current > mark,
        outSince: (mark) => {
            const out = mainOutRef.current;
            return out !== null && out.gen > mark && out.gen === subsetGenRef.current.current('main');
        },
        read: () => fetchDataSubset('main', { force: true }),
        landFeatures: (features) => {
            const held = heldFeaturesRef.current;
            const next = features as OrgMeta['features'];
            if (!held || FEATURE_MODULE_KEYS.some((key) => moduleOn(next, key) && !moduleOn(held, key))) return false;
            setOrgMeta(prev => (prev ? { ...prev, features: next } : prev));
            return true;
        },
    }), [fetchDataSubset]);
    useEffect(() => {
        const unreg = registerMembersRefreshMain(refreshMainState, mainLandings);
        return unreg;
    }, [registerMembersRefreshMain, refreshMainState, mainLandings]);
    useEffect(() => {
        const unreg = registerMembersRefreshDiscord(refreshDiscord);
        return unreg;
    }, [registerMembersRefreshDiscord, refreshDiscord]);
    useEffect(() => {
        const unreg = registerMembersRefreshDuty(refreshDuty);
        return unreg;
    }, [registerMembersRefreshDuty, refreshDuty]);

    // Same pattern for ConfigContext (Phase 3b); a settings save asks whether what is drawn is newer than its answer of the
    // config part too (it carries every settings blob and the switches); its follow and its hold stay the whole `main`'s. A
    // list save it holds (service types, places, nets) that sees one only waits for a whole `main` it did not need: slower,
    // never stale.
    const configMainLandings = useMemo((): MainLandings => ({
        ...mainLandings,
        landedSince: (mark) => mainConfigLandedRef.current > mark,
    }), [mainLandings]);
    useEffect(() => {
        const unreg = registerConfigRefreshMain(refreshMainState, configMainLandings);
        return unreg;
    }, [registerConfigRefreshMain, refreshMainState, configMainLandings]);
    useEffect(() => {
        const unreg = registerConfigRefreshDiscord(refreshDiscord);
        return unreg;
    }, [registerConfigRefreshDiscord, refreshDiscord]);
    useEffect(() => {
        const unreg = registerConfigRefreshExternalTools(refreshExternalTools);
        return unreg;
    }, [registerConfigRefreshExternalTools, refreshExternalTools]);

    // Same pattern for OperationsContext (Phase 3c): register the 'operations'
    // refresh callback so Operations's template methods can chain
    // post-RPC refreshes without importing useData() (which would create a
    // context cycle — Operations is mounted OUTSIDE Data).
    useEffect(() => {
        const unreg = registerOpsRefreshOperations(refreshOperations);
        return unreg;
    }, [registerOpsRefreshOperations, refreshOperations]);

    // Same pattern for IntelContext (Phase 3d): register the 'intel' refresh
    // callback so Intel's bulletin CRUD methods can chain post-RPC refreshes
    // without importing useData() (which would create a context cycle —
    // Intel is mounted OUTSIDE Data). refreshIntel is the canonical
    // fetchDataSubset('intel') wrapper defined above and is also exposed on
    // the DataContext value for the useData() shim.
    useEffect(() => {
        const unreg = registerIntelRefreshIntel(refreshIntel);
        return unreg;
    }, [registerIntelRefreshIntel, refreshIntel]);

    // Same pattern for HRContext (Phase 3e): register the 'hr' refresh
    // callback so any future HR-owned CRUD methods can chain post-RPC
    // refreshes without importing useData() (which would create a context
    // cycle — HR is mounted OUTSIDE Data). refreshHR is the canonical
    // fetchDataSubset('hr') wrapper defined above and is also exposed on the
    // DataContext value for the useData() shim.
    useEffect(() => {
        const unreg = registerRefreshHR(refreshHR);
        return unreg;
    }, [registerRefreshHR, refreshHR]);

    // Same pattern for WarehouseContext (Phase 3f): register the 'warehouse'
    // refresh callback so any future warehouse-owned CRUD methods can chain
    // post-RPC refreshes without importing useData() (which would create a
    // context cycle — Warehouse is mounted OUTSIDE Data). refreshWarehouse is
    // the canonical fetchDataSubset('warehouse') wrapper defined above and is
    // also exposed on the DataContext value for the useData() shim.
    useEffect(() => {
        const unreg = registerRefreshWarehouse(refreshWarehouse);
        return unreg;
    }, [registerRefreshWarehouse, refreshWarehouse]);

    // Same pattern for FinancesContext (Phase 4): register the 'finances'
    // refresh callback so FinancesView (and future finances-owned CRUD) can
    // chain post-RPC refreshes through useFinances() without a context cycle.
    useEffect(() => {
        const unreg = registerRefreshFinances(refreshFinances);
        return unreg;
    }, [registerRefreshFinances, refreshFinances]);

    // QuartermasterContext (Phase 4): two refreshers — the mount bundle and
    // the tab-lazy issuances bundle.
    useEffect(() => {
        const unreg = registerRefreshQuartermaster(refreshQuartermaster);
        return unreg;
    }, [registerRefreshQuartermaster, refreshQuartermaster]);
    useEffect(() => {
        const unreg = registerRefreshQmIssuances(refreshQmIssuances);
        return unreg;
    }, [registerRefreshQmIssuances, refreshQmIssuances]);
    // The org's places — read by Quartermaster, Warehouse and Marketplace alike.
    useEffect(() => {
        const unreg = registerRefreshPlaces(refreshPlaces);
        return unreg;
    }, [registerRefreshPlaces, refreshPlaces]);

    // Same pattern for FleetContext (Phase 3g): register the 'fleet' refresh
    // callback so any future fleet-owned CRUD methods can chain post-RPC
    // refreshes without importing useData() (which would create a context
    // cycle — Fleet is mounted OUTSIDE Data). refreshFleet is the canonical
    // fetchDataSubset('fleet') wrapper defined above and is also exposed on
    // the DataContext value for the useData() shim.
    useEffect(() => {
        const unreg = registerRefreshFleet(refreshFleet);
        return unreg;
    }, [registerRefreshFleet, refreshFleet]);

    // Same pattern for GovernmentContext (Phase 3i — LAST Phase 3 extraction):
    // register the 'government' refresh callback so any future government-owned
    // CRUD methods can chain post-RPC refreshes without importing useData()
    // (which would create a context cycle — Government is mounted OUTSIDE
    // Data). refreshGovernment is the canonical fetchDataSubset('government')
    // wrapper defined above and is also exposed on the DataContext value for
    // the useData() shim.
    useEffect(() => {
        const unreg = registerRefreshGovernment(refreshGovernment);
        return unreg;
    }, [registerRefreshGovernment, refreshGovernment]);

    // Same pattern for RequestsContext (Phase 4g): register the 'requests'
    // refresh callback so the Requests CRUD methods can chain post-RPC
    // refreshes without importing useData(). refreshRequests is the canonical
    // fetchDataSubset('requests') wrapper defined above and is also exposed
    // on the DataContext value for the useData() shim.
    useEffect(() => {
        const unreg = registerRefreshRequests(refreshRequests);
        return unreg;
    }, [registerRefreshRequests, refreshRequests]);

    // Same pattern for AnnouncementsContext: register the 'announcements'
    // refresh callback so the Announcements CRUD methods can chain post-RPC
    // refreshes without importing useData(). refreshAnnouncements is the
    // canonical fetchDataSubset('announcements') wrapper defined above and is
    // also exposed on the DataContext value for the useData() shim.
    useEffect(() => {
        const unreg = registerRefreshAnnouncements(refreshAnnouncements);
        return unreg;
    }, [registerRefreshAnnouncements, refreshAnnouncements]);

    // Members domain CRUD (addUnit/updateUnit/deleteUnit, addRank/updateRank/deleteRank,
    // addRole/updateRole/deleteRole/getRoleDetails/updateRolePermissions,
    // addSpecializationTag/.../deleteCommendation, syncDiscordRoles, updateRankMapping)
    // moved to MembersContext (Phase 3a). They're destructured from useMembers()
    // at the top of this provider and re-exposed on the DataContext value below.

    // Config domain CRUD (locations, service types, external tools, radio channel,
    // and all update*Config methods + listTestimonialCandidates + updateOrgFeatures)
    // moved to ConfigContext (Phase 3b). Destructured from useConfig() at the top
    // and re-exposed below.

    const reorderWikiPages = useCallback((pages: { id: string; sortOrder: number }[]) => rpcAction('wiki:reorder_pages', { pages }).then(() => fetchDataSubset('wiki')), [rpcAction, fetchDataSubset]);

    // Bulletin delete (deleteBulletin) moved to IntelContext
    // (Phase 3d). Destructured from useIntel() at the top of this provider
    // and re-exposed on the DataContext value below.

    const fetchUserDetail = useCallback(async (userId: number): Promise<User | null> => {
        try {
            const userData = await apiService.getUserDetail(userId);
            if (userData) return userData as User; // Already mapped by server-side toUser()
            return null;
        } catch (e) {
            console.error(`[DataContext] Failed to fetch user detail for ${userId}:`, e);
            return null;
        }
    }, []);

    const getReputationHistory = useCallback((userId: number) => rpcAction('admin:get_rep_history', { targetUserId: userId }), [rpcAction]);



    const value = useMemo(() => ({
        allUsers, users: allUsers, members: derivedMembers, ranks, units, roles, announcements, hydratedServiceRequests, activeBulletins, operations, operationTemplates, externalTools, radioChannels, locations,
        shipCatalog, userShips, fleetGroups,
        governmentConfig, governmentBranches, governmentPositions, governmentPositionHolders, governmentElections, governmentsFeatureConfig, refreshGovernment,
        securityClearances, limitingMarkers, specializationTags, certifications, commendations,
        brandingConfig, discordConfig, heroCardConfig, openGraphConfig, radioConfig, aiConfig, wikiHomeConfig, hrConfig, publicPageConfig, serviceTypes,
        hrApplicants, hrInterviews, hrJobs, hrTemplates, hrTransfers, hrPositions, setHrJobs,
        wikiPages, wikiPagesMeta,
        warehouseCatalog, warehouseStock, warehouseRequests,
        syncedDiscordRoles, rankMappings, roleMappings, orgMeta, platformSettings,
        rpcAction, notifyDbConnected, setStateFromData, beginRead, refreshRequests, refreshHR, refreshMainState, refreshOperations, refreshIntel, refreshAnnouncements, refreshWiki, refreshWarehouse, refreshFleet, ensureFleetLoaded,
        createOperationTemplate, updateOperationTemplate, deleteOperationTemplate, extractTemplateFromOperation, importOperationTemplate,
        fetchUserDetail, readEntityNow,
        deleteBulletin,
        addUnit, updateUnit, deleteUnit,
        addRank, updateRank, deleteRank,
        addRole, updateRole, deleteRole, getRoleDetails, updateRolePermissions,
        addServiceType, updateServiceType, deleteServiceType,
        addExternalTool, updateExternalTool, deleteExternalTool, reorderExternalTool,
        addSpecializationTag, updateSpecializationTag, deleteSpecializationTag,
        addCertification, updateCertification, deleteCertification,
        addCommendation, updateCommendation, deleteCommendation,
        deleteRadioChannel,
        updateDiscordConfig, updateHeroCardConfig, updateBrandingConfig, updateOpenGraphConfig, updateRadioConfig, updateAIConfig, updateWikiHomeConfig, reorderWikiPages, updateSystemConfig, updatePublicPageConfig, listTestimonialCandidates,
        updateOrgFeatures,
        syncDiscordRoles, updateRankMapping,
        getReputationHistory,
        optimisticUpdate
    }), [
        allUsers, derivedMembers, ranks, units, roles, announcements, hydratedServiceRequests, activeBulletins, operations, operationTemplates, externalTools, radioChannels, locations,
        shipCatalog, userShips, fleetGroups,
        governmentConfig, governmentBranches, governmentPositions, governmentPositionHolders, governmentElections, governmentsFeatureConfig, refreshGovernment,
        securityClearances, limitingMarkers, specializationTags, certifications, commendations,
        brandingConfig, discordConfig, heroCardConfig, openGraphConfig, radioConfig, aiConfig, wikiHomeConfig, hrConfig, publicPageConfig, serviceTypes,
        hrApplicants, hrInterviews, hrJobs, hrTemplates, hrTransfers, hrPositions, setHrJobs,
        wikiPages, wikiPagesMeta,
        warehouseCatalog, warehouseStock, warehouseRequests,
        syncedDiscordRoles, rankMappings, roleMappings, orgMeta, platformSettings,
        rpcAction, notifyDbConnected, setStateFromData, beginRead, refreshRequests, refreshHR, refreshMainState, refreshOperations, refreshIntel, refreshAnnouncements, refreshWiki, refreshWarehouse, refreshFleet, ensureFleetLoaded,
        createOperationTemplate, updateOperationTemplate, deleteOperationTemplate, extractTemplateFromOperation, importOperationTemplate,
        fetchUserDetail, readEntityNow,
        deleteBulletin,
        addUnit, updateUnit, deleteUnit,
        addRank, updateRank, deleteRank,
        addRole, updateRole, deleteRole, getRoleDetails, updateRolePermissions,
        addServiceType, updateServiceType, deleteServiceType,
        addExternalTool, updateExternalTool, deleteExternalTool, reorderExternalTool,
        addSpecializationTag, updateSpecializationTag, deleteSpecializationTag,
        addCertification, updateCertification, deleteCertification,
        addCommendation, updateCommendation, deleteCommendation,
        deleteRadioChannel,
        updateDiscordConfig, updateHeroCardConfig, updateBrandingConfig, updateOpenGraphConfig, updateRadioConfig, updateAIConfig, updateWikiHomeConfig, reorderWikiPages, updateSystemConfig, updatePublicPageConfig, listTestimonialCandidates,
        updateOrgFeatures,
        syncDiscordRoles, updateRankMapping,
        getReputationHistory,
        optimisticUpdate
    ]);

    const commsNetsValue = useMemo<CommsNetsContextValue>(() => ({
        commsNets, commsNetsStatus, commsNetsRefreshFailed,
        watchCommsNets, refreshCommsNets,
        createCommsNet, updateCommsNet, reorderCommsNets, deleteCommsNet, setCommsNetAccess, setStartNet,
        moveToNet, moveManyToNet, callReach, callNet, readDiscordChannels, readNetDiscordRoles,
    }), [
        commsNets, commsNetsStatus, commsNetsRefreshFailed,
        watchCommsNets, refreshCommsNets,
        createCommsNet, updateCommsNet, reorderCommsNets, deleteCommsNet, setCommsNetAccess, setStartNet,
        moveToNet, moveManyToNet, callReach, callNet, readDiscordChannels, readNetDiscordRoles,
    ]);

    // The same value as a store for useDataField (the shell), so a reader of one field re-renders only when that field
    // changes. Staged as this renders: a reader that renders in this pass (the shell, on the boot's other slices) reads the
    // value its siblings read, so its effects never act on the value before it (the boot's address judged on orgMeta one
    // commit late). Published after commit, when the readers this pass did not render re-render.
    const [fieldStore] = useState(() => createDataFieldStore(value));
    fieldStore.stage(value);
    useLayoutEffect(() => { fieldStore.publish(); }, [fieldStore, value]);

    return (
        <DataContext value={value}>
            <DataFieldContext value={fieldStore}>
                <FetchingContext value={fetchingStore}>
                    <SubsetWatchContext value={watchSubset}>
                        <SubsetCurrentContext value={isSubsetCurrent}>
                            <CommsNetsContext value={commsNetsValue}>{children}</CommsNetsContext>
                        </SubsetCurrentContext>
                    </SubsetWatchContext>
                </FetchingContext>
            </DataFieldContext>
        </DataContext>
    );
};

export const useData = () => {
    const context = use(DataContext);
    if (!context) {
        throw new Error('useData must be used within a DataProvider');
    }
    return context;
};

/** The comms nets and the comms writers (see CommsNetsContextValue). */
export const useCommsNets = (): CommsNetsContextValue => {
    const context = use(CommsNetsContext);
    if (!context) {
        throw new Error('useCommsNets must be used within a DataProvider');
    }
    return context;
};
