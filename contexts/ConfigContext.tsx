// ConfigContext owns the Config domain slices and CRUD methods that were
// previously embedded in DataContext. This is Phase 3b of the context refactor
// — a behavior-preserving extraction. The shim invariant is: useData() still
// exposes every Config field with identical names and types, so the 220
// consumer files that import useData() continue to work without changes.
//
// Provider order: DataCoreProvider > MembersProvider > ConfigProvider > DataProvider.
// Config must mount OUTSIDE Data so DataContext can call useConfig() inside its
// body and re-expose the Config fields on its own context value.
//
// State slices owned here (13):
//   brandingConfig, discordConfig, heroCardConfig, openGraphConfig, radioConfig,
//   aiConfig, wikiHomeConfig, hrConfig, publicPageConfig, serviceTypes,
//   externalTools, locations, radioChannels
//
// Notes on grouping:
//   - externalTools / locations / radioChannels aren't strictly "configs" but
//     they share the admin-managed reference-data lifecycle (server-validated,
//     globally scoped, low write rate). Grouping here keeps the admin domain
//     cohesive.
//   - aiConfig is the org-level global AI toggle/model setting.
//
// CRUD methods (18): see the inline groupings below. updateDiscordConfig and
// reorderExternalTool refresh non-'main' subsets ('discord' and
// 'external_tools' respectively) — DataContext registers both refresh callbacks.
//
// Realtime / state hydration: Config registers a slice setter with DataCore for
// each of its 13 slices (Phase 0b plumbing). When DataContext calls
// applyStateData(data) after fetching the 'main' / 'discord' / 'external_tools'
// subset, those registered setters fire and populate Config's local state.
//
// Refresh callback: CRUD methods need to call fetchDataSubset('main') or
// ('discord') / ('external_tools') after their RPC succeeds. Since Config
// lives OUTSIDE Data, it can't read useData() directly (would cycle).
// Instead, DataContext registers its refreshMainState/refreshDiscord/
// refreshExternalTools functions with Config at mount via the register*
// callbacks, and Config's CRUD methods call them via ref after the RPC
// completes. Same registration pattern as MembersContext (Phase 3a).

import { DEFAULT_GEMINI_MODEL } from '../lib/geminiModels';
import React, { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDataCore } from './DataCoreContext';
import { useMainFollow, type MainLandings } from './useMainFollow';
import { insertInOrder, landedServiceType, newIdOf, withoutId } from './landing';
import { dutyModeOf } from '../lib/duty';
import apiService from '../services/apiService';
import { readServerBuildVersion } from '../lib/version';
import { PLATFORM_NOTICES_SUBSET } from '../lib/platformNotices';
import { isMaintenancePhase, readPublicWindow, type PlatformStatusAnswer } from '../lib/maintenanceWindow';
import { fetchPlatformStatus } from '../services/platformStatus';
import { keepEqual } from '../lib/keepEqual';
import {
    BrandingConfig, DiscordConfig, HeroCardConfig, OpenGraphConfig, RadioConfig,
    AIConfig, WikiHomeConfig, HRConfig, PublicPageConfig, ServiceTypeConfig,
    ExternalTool, ToolAudienceOption, RadioChannel, TestimonialCandidate, StarCommsConfig, ThemeConfig,
    DEFAULT_PUBLIC_PAGE_PURPOSE, PUBLIC_PAGE_PURPOSES, publicPurposeAnswersWork,
    PlatformNotice, PlatformIncidentLine, PlatformNoticesSubset, MaintenanceBootAnswer, SetupState, ReleaseBriefing,
} from '../types';

// Re-exports — see types/config.ts for the canonical list. Keeping these here
// as well lets domain consumers do `import { BrandingConfig } from '../contexts/ConfigContext'`
// without juggling two import paths when migrating later.
export type {
    BrandingConfig, DiscordConfig, HeroCardConfig, OpenGraphConfig, RadioConfig,
    AIConfig, WikiHomeConfig, HRConfig, PublicPageConfig, ServiceTypeConfig,
    ExternalTool, ToolAudienceOption, RadioChannel, TestimonialCandidate, StarCommsConfig, ThemeConfig,
} from '../types';

// Default branding icon — mirrors DataContext.defaultIconUrl. Kept duplicated
// (not imported) to avoid a Config → Data import cycle.
const defaultIconUrl = '/media/cross-swords.png';

/**
 * The client's belt on a release briefing payload (the boot key or the `release_notices` subset):
 * a release line and a notices array, or nothing. The server already filtered every notice for
 * this viewer — this never filters, it only refuses a payload that is not a briefing at all.
 */
function asReleaseBriefing(v: unknown): ReleaseBriefing | null {
    if (!v || typeof v !== 'object') return null;
    const b = v as { version?: unknown; seen?: unknown; notices?: unknown };
    if (typeof b.version !== 'string' || b.version === '' || !Array.isArray(b.notices)) return null;
    return { version: b.version, seen: b.seen === true, notices: b.notices as ReleaseBriefing['notices'] };
}

/**
 * `seen` is MONOTONIC within a release line: once this tab holds the line as seen (a successful
 * ack flipped it), a later payload for the SAME line that says unseen keeps `seen: true`. Nothing
 * orders the ack against a read that was already in flight (Help's refresh, a boot bundle), and
 * that read's answer predates the ack — letting it land as-is would show the briefing again after
 * the member dismissed it. A different line is taken as it comes.
 */
function mergeReleaseBriefing(prev: ReleaseBriefing | null, next: ReleaseBriefing): ReleaseBriefing {
    return prev && prev.seen && prev.version === next.version && !next.seen ? { ...next, seen: true } : next;
}

/**
 * The public page as the bundle reads it back after a save (the keys sent over the blob the tab holds): `listed` exactly as
 * sent, page on or off (two switches, neither moving the other), and `referral` only where the purpose answers work
 * (api/query.ts stripSecrets), so a switch that shows nowhere is never drawn from what was sent.
 */
function landedPublicPage(sent: PublicPageConfig): PublicPageConfig {
    const enabled = sent.enabled === true;
    const purpose = sent.purpose && PUBLIC_PAGE_PURPOSES.includes(sent.purpose) ? sent.purpose : DEFAULT_PUBLIC_PAGE_PURPOSE;
    return { ...sent, enabled, listed: sent.listed === true, referral: publicPurposeAnswersWork(purpose) && sent.referral === true };
}

/** The `platform_notices` subset as this tab lands it: both lists, and the stamp of the set they came from (null when absent). */
interface LandedNoticesSubset extends Omit<PlatformNoticesSubset, 'platformNoticesStamp'> { platformNoticesStamp: string | null }

/**
 * The client's belt on the `platform_notices` subset: both lists, or nothing. The server has already applied everything
 * (the audience by the Client ROLE ID, the expiry, each kind's rules, the org's component reach); this never filters,
 * it only refuses an answer that is not the subset, so a half answer never lands as a whole one. The stamp of the set
 * the lists were projected from rides along (null when a server sends none, or not a string).
 */
function asPlatformNoticesSubset(v: unknown): LandedNoticesSubset | null {
    if (!v || typeof v !== 'object') return null;
    const s = v as { platformNotices?: unknown; platformIncidents?: unknown; platformNoticesStamp?: unknown };
    if (!Array.isArray(s.platformNotices) || !Array.isArray(s.platformIncidents)) return null;
    return {
        platformNotices: s.platformNotices as PlatformNotice[],
        platformIncidents: s.platformIncidents as PlatformIncidentLine[],
        platformNoticesStamp: typeof s.platformNoticesStamp === 'string' && s.platformNoticesStamp !== '' ? s.platformNoticesStamp : null,
    };
}

/**
 * What a notices list shows, as one string: each notice by id and version (`id:updatedAt`), in no particular order. Two
 * landings with the same string show the same bands; anything that is not a row with an id counts as nothing.
 */
function noticeVersionsOf(list: readonly unknown[]): string {
    const versions: string[] = [];
    for (const n of list) {
        if (n === null || typeof n !== 'object') continue;
        const { id, updatedAt } = n as { id?: unknown; updatedAt?: unknown };
        if (typeof id === 'string') versions.push(`${id}:${typeof updatedAt === 'string' ? updatedAt : ''}`);
    }
    return versions.sort().join('\n');
}

/**
 * The boot's maintenance answer: the two booleans, the phase and the window's public projection (rebuilt key by key,
 * lib/maintenanceWindow.ts readPublicWindow), or nothing. Without the two booleans it is not the server's answer; a phase
 * that is not one reads from `on` (a server from before the window sent only those two).
 */
/**
 * The maintenance answer after a heartbeat's stamp changed: what /api/status says now. The heartbeat answered, so in a close
 * this caller is one who passes (a held caller's heartbeat is refused 503). Once the server has answered, its answer rules:
 * nothing on is `on: false` with no window, never null, so the gate never falls back to the boot's out-of-date settings flag
 * (the operator who booted in a close and then opened it up).
 */
export function maintenanceFromStatus(status: PlatformStatusAnswer, prev: MaintenanceBootAnswer | null): MaintenanceBootAnswer {
    if (status.state === 'closed') return { on: true, bypass: true, phase: 'closed', window: status.window };
    if (!status.window) return { on: false, bypass: prev?.bypass ?? false, phase: 'none', window: null };
    return { on: false, bypass: prev?.bypass ?? false, phase: status.window.phase, window: status.window };
}

export function asMaintenanceBoot(v: unknown): MaintenanceBootAnswer | null {
    if (!v || typeof v !== 'object') return null;
    const m = v as { on?: unknown; bypass?: unknown; phase?: unknown; window?: unknown };
    if (typeof m.on !== 'boolean' || typeof m.bypass !== 'boolean') return null;
    const window = readPublicWindow(m.window);
    const phase = isMaintenancePhase(m.phase) ? m.phase : m.on ? 'closed' : 'none';
    return { on: m.on, bypass: m.bypass, phase, window };
}

export interface ConfigContextValue {
    // --- State slices (13) ---
    brandingConfig: BrandingConfig;
    discordConfig: DiscordConfig;
    heroCardConfig: HeroCardConfig;
    openGraphConfig: OpenGraphConfig;
    radioConfig: RadioConfig;
    starCommsConfig: StarCommsConfig;
    aiConfig: AIConfig;
    wikiHomeConfig: WikiHomeConfig;
    /** The Modules row's Alliances setting (who answers diplomatic messages); null until the bundle carries it. */
    /**
     * The org's insurance claim timer (`settings` key `fleetConfig`, rebuilt by stripSecrets to `{ claimDays }` alone).
     * An org with no row has no timer, so the default is none; `main` carries the row when there is one.
     */
    fleetConfig: { claimDays: number | null };
    hrConfig: HRConfig;
    publicPageConfig: PublicPageConfig;
    themeConfig: Partial<ThemeConfig>;
    serviceTypes: ServiceTypeConfig[];
    externalTools: ExternalTool[];
    /** The server could not tell who may read the links: what `externalTools` holds is not a fresh answer, and may be nothing. */
    externalToolsUnread: boolean;
    /** Ask for the links again (the "Try again" on a could-not-tell). */
    refreshExternalTools: () => Promise<void>;
    locations: any[];
    radioChannels: RadioChannel[];

    // --- Platform-delivered slices (the operator, Phase 2) ---
    /**
     * Platform-operator notices for this caller's audience. Lands as `platformNotices` on the authed boot payload,
     * every `main` refetch, the `settings` subset and the `platform_notices` subset (`refreshPlatformNotices`, which
     * the heartbeat's notices stamp drives — contexts/ActivityContext.tsx). Already filtered by the server for this
     * caller; the top slot only orders it and remembers what this browser dismissed
     * (components/ui/PlatformNoticeSlot.tsx).
     */
    platformNotices: PlatformNotice[];
    /**
     * The changelog's resolved incidents, from the `platform_notices` subset only. `null` until a read lands: "not
     * read yet" is never shown as "no incidents".
     */
    platformIncidents: PlatformIncidentLine[] | null;
    /**
     * Re-read this caller's own notices projection (the `platform_notices` subset) — the slot's notices and the
     * changelog's incidents together. Resolves to the stamp of the live set the projection was made from (null when
     * the server sent none), which the heartbeat records. Rejects when the read fails or the answer is not the subset;
     * both slices then keep their last values.
     */
    refreshPlatformNotices: () => Promise<string | null>;
    /**
     * How many times a landing has CHANGED which notices (by id and version) this tab shows: the boot, `main`, the
     * `settings` read and the `platform_notices` re-read all count, and a landing that shows the same set counts nothing.
     * The heartbeat holds the stamp of the set it last brought in; `main`, the boot and `settings` carry none, so once
     * one of them has changed what is shown, that stamp no longer describes it and the next heartbeat reads again
     * (contexts/ActivityContext.tsx).
     */
    platformNoticeLandings: () => number;
    /**
     * The heartbeat's `maintenance_stamp` (`rev:phase`, null for none; contexts/ActivityContext.tsx). A change re-reads
     * /api/status and replaces the maintenance answer (the strips and the closed page follow). No realtime event.
     */
    noteMaintenanceStamp: (stamp: string | null) => void;
    /**
     * The boot's maintenance answer: whether maintenance is on for this context and whether THIS caller passes it,
     * decided by the server (lib/maintenanceAdmin.ts). DashboardApp's maintenance gate reads `bypass` here and
     * never a role. Taken from each boot payload (the payload that carries `platformSettings`): present while
     * maintenance is on, `null` when the boot carried none — so a visitor or a later boot without the key is never
     * treated as passing.
     */
    maintenance: MaintenanceBootAnswer | null;
    /**
     * True when the boot payload said the org is suspended by the platform. The
     * server sends `{ suspended: true, brandingConfig }` and nothing else, so
     * when this is set nothing below the suspension screen may mount. Only ever
     * set from a boot payload; a lifted suspension is a reload.
     */
    orgSuspended: boolean;
    /**
     * The build the SERVER is running (`buildVersion` on the boot bundle's config and on the
     * `main` subset — Shell build row). Null until a payload carries it; never cleared by a
     * payload that omits it. Compare with `isBuildDrift(serverBuildVersion, APP_VERSION)`
     * (`lib/version.ts`): drift turns the sidebar's version row into a reload prompt. Refreshed
     * by whatever refetches `main` today — reconnect, settings_update, features_update — no
     * polling and no realtime event of its own.
     */
    serverBuildVersion: string | null;
    /**
     * First-time setup lifecycle: rides the authed boot bundle and every `main` refetch like the
     * other settings keys. `null` until a payload carries it — a pre-v16 org has no row and stays
     * null for ever. DashboardApp's gate: `!!setupState?.startedAt && !setupState?.completedAt`
     * routes an admin into the SetupWizard.
     */
    setupState: SetupState | null;
    /**
     * The viewer's release briefing: the notices for THIS build's release line, already filtered by
     * the server for this viewer (audience, Client refusal, switched-off modules, joined-after). Lands
     * from the boot bundle ONLY while the viewer has not acked the line and there is something to
     * show; never cleared by a payload without the key. `null` until either the boot carries it or
     * `refreshReleaseBriefing()` reads it. `seen` is monotonic within a release line: a payload for
     * the same line that lands after the ack cannot flip it back to unseen. Mount nothing here: the
     * briefing UI is components/views/home/ReleaseBriefing.tsx and the changelog's "What changed for
     * you" list.
     */
    releaseBriefing: ReleaseBriefing | null;
    /** Lazily read the briefing (the `release_notices` subset — Help's path, after the ack too).
     *  Rejects on a failed read; the slice keeps its last value. */
    refreshReleaseBriefing: () => Promise<void>;
    /** Acknowledge the release line (`user:ack_release`). On `acked` the slice flips to
     *  `seen: true` locally — no boot refetch; on a refusal (a tab from another line) the
     *  briefing is re-read so the slice shows what the server now says. */
    ackRelease: () => Promise<void>;

    // --- State setters (exposed for parity with MembersContext;
    //     DataContext may consume these from optimisticUpdate or similar
    //     callers in future phases.) ---
    setBrandingConfig: React.Dispatch<React.SetStateAction<BrandingConfig>>;
    setDiscordConfig: React.Dispatch<React.SetStateAction<DiscordConfig>>;
    setHeroCardConfig: React.Dispatch<React.SetStateAction<HeroCardConfig>>;
    setOpenGraphConfig: React.Dispatch<React.SetStateAction<OpenGraphConfig>>;
    setRadioConfig: React.Dispatch<React.SetStateAction<RadioConfig>>;
    setStarCommsConfig: React.Dispatch<React.SetStateAction<StarCommsConfig>>;
    setAiConfig: React.Dispatch<React.SetStateAction<AIConfig>>;
    setWikiHomeConfig: React.Dispatch<React.SetStateAction<WikiHomeConfig>>;
    setHrConfig: React.Dispatch<React.SetStateAction<HRConfig>>;
    setPublicPageConfig: React.Dispatch<React.SetStateAction<PublicPageConfig>>;
    setServiceTypes: React.Dispatch<React.SetStateAction<ServiceTypeConfig[]>>;
    setExternalTools: React.Dispatch<React.SetStateAction<ExternalTool[]>>;
    setLocations: React.Dispatch<React.SetStateAction<any[]>>;
    setRadioChannels: React.Dispatch<React.SetStateAction<RadioChannel[]>>;

    // --- CRUD: Service Types (3) ---
    addServiceType: (data: any) => Promise<void>;
    updateServiceType: (data: any) => Promise<void>;
    deleteServiceType: (id: number) => Promise<void>;

    // --- CRUD: External Tools (4) ---
    addExternalTool: (data: any) => Promise<void>;
    updateExternalTool: (data: any) => Promise<void>;
    deleteExternalTool: (id: number) => Promise<void>;
    reorderExternalTool: (id: number, sortOrder: number) => Promise<void>;
    /** What a link's audience may be, in the catalogue's words (the link editor's picker, on admin:config:tools). */
    listToolAudiences: () => Promise<ToolAudienceOption[]>;

    // --- CRUD: Radio Channels (1) ---
    deleteRadioChannel: (channelId: string) => Promise<void>;

    // --- Config update methods (10) ---
    updateDiscordConfig: (config: any) => Promise<void>;
    updateHeroCardConfig: (config: HeroCardConfig) => Promise<void>;
    updateBrandingConfig: (config: any) => Promise<void>;
    updateThemeConfig: (config: Partial<ThemeConfig>) => Promise<void>;
    updateOpenGraphConfig: (config: OpenGraphConfig) => Promise<void>;
    updateRadioConfig: (config: any) => Promise<void>;
    updateAIConfig: (config: any) => Promise<void>;
    updateWikiHomeConfig: (config: WikiHomeConfig) => Promise<void>;
    updateSystemConfig: (appUrl: string) => Promise<void>;
    updatePublicPageConfig: (config: Partial<PublicPageConfig>) => Promise<void>;
    /**
     * Branding › Identity's one save: any of the identity's keys, the rest unchanged. It lands nothing it sent (the server
     * cleans what it keeps) and waits for `main`.
     */
    updateBrandingIdentity: (patch: Record<string, unknown>) => Promise<void>;
    /** The move notice's Undo of one row (`admin:undo_branding_move`), then `main`. */
    undoBrandingMove: (field: string) => Promise<void>;
    /** The move notice's Done (`admin:dismiss_branding_move`), then `main`. */
    dismissBrandingMove: () => Promise<void>;
    updateOrgFeatures: (patch: Record<string, any>) => Promise<void>;
    /**
     * A settings act of a module row's own: `accepted` says what its answer lands, under the bundle key and through the slice
     * setters, and `main` follows once, unawaited (the save rule of every wrapper here).
     */
    saveSetting: (order: string, send: () => Promise<any>, accepted: (answer: any) => Record<string, unknown>) => Promise<void>;

    // --- Query (1) ---
    listTestimonialCandidates: (params: { search?: string; limit?: number; offset?: number }) => Promise<{ items: TestimonialCandidate[]; total: number }>;

    // --- Refresh registration ---
    /** DataContext calls this in a useEffect once its `refreshMainState` is
     *  defined. Config's CRUD methods invoke the registered fn after their
     *  RPC completes so consumers see the new state without waiting for a
     *  realtime broadcast (websocket-reconnect fallback, same intent as the
     *  existing chained fetchDataSubset('main') pattern). */
    registerRefreshMainState: (fn: () => Promise<void> | void, landings?: MainLandings) => () => void;
    /** Same pattern, but for the 'discord' subset — used by updateDiscordConfig
     *  which historically refreshed the discord subset (separate fetch path
     *  because it pulls additional joined data not in the 'main' bundle). */
    registerRefreshDiscord: (fn: () => Promise<void> | void) => () => void;
    /** Same pattern, but for the 'external_tools' subset — used by the four
     *  external-tool CRUD methods. External tools are fetched as their own
     *  subset (separate from 'main') because the realtime postgres_changes
     *  listener on the external_tools table dispatches to this subset. */
    registerRefreshExternalTools: (fn: () => Promise<void> | void) => () => void;
}

const ConfigContext = createContext<ConfigContextValue | null>(null);

/**
 * The theme before the boot has answered: no accent, no ground. TenantSurface tells it from a real answer by identity (a real
 * `{ enabled: false }` is an org on the platform colours) and leaves the ground the server and the body script painted until the
 * answer lands, so a light document never shows a dark frame.
 */
export const THEME_CONFIG_SEED: Partial<ThemeConfig> = { enabled: false };

export const ConfigProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { rpcAction, registerSliceSetter, applyStateData } = useDataCore();

    // --- 13 state slices ---
    const [brandingConfig, setBrandingConfig] = useState<BrandingConfig>({ name: '', iconUrl: defaultIconUrl });
    const [discordConfig, setDiscordConfig] = useState<DiscordConfig>({});
    const [heroCardConfig, setHeroCardConfig] = useState<HeroCardConfig>({ backgroundImageUrl: '', discordUrl: '', organizationUrl: '', title: '', subtitle: '' });
    const [openGraphConfig, setOpenGraphConfig] = useState<OpenGraphConfig>({ title: '', description: '', imageUrl: '' });
    const [radioConfig, setRadioConfig] = useState<RadioConfig>({ channelName: '' });
    const [starCommsConfig, setStarCommsConfig] = useState<StarCommsConfig>({});
    const [aiConfig, setAiConfig] = useState<AIConfig>({ enabled: false, model: DEFAULT_GEMINI_MODEL });
    const [wikiHomeConfig, setWikiHomeConfig] = useState<WikiHomeConfig>({});
    const [fleetConfig, setFleetConfig] = useState<{ claimDays: number | null }>({ claimDays: null });
    const [hrConfig, setHrConfig] = useState<HRConfig>({});
    const [publicPageConfig, setPublicPageConfig] = useState<PublicPageConfig>({
        enabled: false,
        listed: false,
        purpose: 'client_services',
        referral: false,
        tags: [],
        founded: null,
        motto: '',
        blurb: '',
        heroImageUrl: '',
        profileImageUrl: '',
        modules: { stats: false, testimonials: false, services: false, links: false },
        links: [],
        featuredTestimonialIds: [],
    });
    const [themeConfig, setThemeConfig] = useState<Partial<ThemeConfig>>(THEME_CONFIG_SEED);
    const [serviceTypes, setServiceTypes] = useState<ServiceTypeConfig[]>([]);
    const [externalTools, setExternalTools] = useState<ExternalTool[]>([]);
    const [externalToolsUnread, setExternalToolsUnread] = useState(false);
    const [locations, setLocations] = useState<any[]>([]);
    const [radioChannels, setRadioChannels] = useState<RadioChannel[]>([]);
    const [platformNotices, setPlatformNotices] = useState<PlatformNotice[]>([]);
    const [platformIncidents, setPlatformIncidents] = useState<PlatformIncidentLine[] | null>(null);
    const [maintenance, setMaintenance] = useState<MaintenanceBootAnswer | null>(null);
    // A refusal in an open tab (services/apiService.ts): the pause swaps the strip in, the close replaces the tab with the
    // closed page, each from the window the refusal carried. A refusal means this caller does not pass. Never a reload.
    // The close is exactly the refusal's: its window as given (none is a bare close, whatever this tab held before) and a
    // bare close's own words, so the closed page never draws the boot's out-of-date ones.
    useEffect(() => apiService.onPlatformSignal?.((signal) => {
        if (signal.kind === 'paused') {
            // The pause is the refusal's own window too (none is none, never one this tab held before). A pause refused after
            // the close this tab already shows is a stale answer: it never lifts the closed page (only that page's poll does).
            setMaintenance((prev) => (prev?.on === true && !prev.bypass ? prev : { on: false, bypass: false, phase: 'paused', window: signal.window }));
        } else if (signal.kind === 'closed') {
            setMaintenance({ on: true, bypass: false, phase: 'closed', window: signal.window, message: signal.window ? null : signal.message });
        }
    }), []);
    const maintenanceStampRef = useRef<string | null | undefined>(undefined);
    const maintenanceShownRef = useRef<MaintenanceBootAnswer | null>(null);
    useEffect(() => { maintenanceShownRef.current = maintenance; }, [maintenance]);
    const noteMaintenanceStamp = useCallback((stamp: string | null) => {
        const before = maintenanceStampRef.current;
        if (before === stamp) return;
        maintenanceStampRef.current = stamp;
        // The first answer: nothing to say and nothing shown asks nothing; otherwise the boot is brought up to date once.
        if (before === undefined && stamp === null && maintenanceShownRef.current === null) return;
        void fetchPlatformStatus().then((status) => {
            // Unanswered, or the outage page's business: asked again on the next heartbeat.
            if (!status || status.state === 'down') { maintenanceStampRef.current = before; return; }
            setMaintenance((prev) => maintenanceFromStatus(status, prev));
        });
    }, []);
    const [orgSuspended, setOrgSuspended] = useState(false);
    const [serverBuildVersion, setServerBuildVersion] = useState<string | null>(null);
    const [setupState, setSetupState] = useState<SetupState | null>(null);
    const [releaseBriefing, setReleaseBriefing] = useState<ReleaseBriefing | null>(null);

    // --- Refresh-callback registration plumbing ---
    // DataContext defines refreshMainState/refreshDiscord/refreshExternalTools
    // and registers them here on mount; Config's CRUD methods call the
    // registered fn via ref to avoid re-creating callbacks on every Data
    // render. Same pattern as MembersContext.
    const refreshMainStateRef = useRef<(() => Promise<void> | void) | null>(null);
    const refreshDiscordRef = useRef<(() => Promise<void> | void) | null>(null);
    const refreshExternalToolsRef = useRef<(() => Promise<void> | void) | null>(null);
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
    const registerRefreshExternalTools = useCallback((fn: () => Promise<void> | void) => {
        refreshExternalToolsRef.current = fn;
        return () => {
            if (refreshExternalToolsRef.current === fn) refreshExternalToolsRef.current = null;
        };
    }, []);


    const readMain = useCallback(async () => {
        const fn = refreshMainStateRef.current;
        if (fn) await fn();
    }, []);
    const { now: refreshMain, save } = useMainFollow(readMain, mainLandingsRef);
    const refreshDiscord = useCallback(async () => {
        const fn = refreshDiscordRef.current;
        if (fn) await fn();
    }, []);
    const refreshExternalTools = useCallback(async () => {
        const fn = refreshExternalToolsRef.current;
        if (fn) await fn();
    }, []);

    // --- Platform notices: every landing goes through here --- The versions this tab shows, and how many landings have
    // changed them (platformNoticeLandings). Counted on the landing itself, not on a render, so the heartbeat reads a
    // count that matches the list the moment its re-read lands.
    const shownNoticeVersionsRef = useRef('');
    const noticeLandingsRef = useRef(0);
    const landPlatformNotices = useCallback((list: PlatformNotice[]) => {
        const versions = noticeVersionsOf(list);
        if (versions !== shownNoticeVersionsRef.current) {
            shownNoticeVersionsRef.current = versions;
            noticeLandingsRef.current += 1;
        }
        setPlatformNotices(list);
    }, []);
    const platformNoticeLandings = useCallback(() => noticeLandingsRef.current, []);

    // --- Slice-setter registration (Phase 0b plumbing) --- Each setter applies its slice
    // of a bulk-state payload. When DataContext (or any caller) invokes
    // applyStateData(data) on DataCore, every registered setter runs — populating
    // Config state from the response of a 'main' / 'discord' / 'external_tools' subset
    // fetch.
    //
    // The keys here match the field names returned by getInitialState /
    // getStateSubset on the server — verified against DataContext's original
    // setStateFromData() switch lines for each Config slice.
    //
    // Each lands through keepEqual (lib/keepEqual.ts); a refetch that answers what the slice holds keeps its identity,
    // so a memo reading it commits nothing, and one row that moved leaves every other row the object it was.
    useEffect(() => {
        const cleanups = [
            registerSliceSetter('brandingConfig', (data: any) => { if (data.brandingConfig) setBrandingConfig(prev => keepEqual(prev, data.brandingConfig)); }),
            registerSliceSetter('discordConfig', (data: any) => { if (data.discordConfig) setDiscordConfig(prev => keepEqual(prev, data.discordConfig)); }),
            registerSliceSetter('heroCardConfig', (data: any) => { if (data.heroCardConfig) setHeroCardConfig(prev => keepEqual(prev, data.heroCardConfig)); }),
            registerSliceSetter('openGraphConfig', (data: any) => { if (data.openGraphConfig) setOpenGraphConfig(prev => keepEqual(prev, data.openGraphConfig)); }),
            registerSliceSetter('radioConfig', (data: any) => { if (data.radioConfig) setRadioConfig(prev => keepEqual(prev, data.radioConfig)); }),
            registerSliceSetter('starCommsConfig', (data: any) => { if (data.starCommsConfig) setStarCommsConfig(prev => keepEqual(prev, data.starCommsConfig)); }),
            registerSliceSetter('aiConfig', (data: any) => { if (data.aiConfig) setAiConfig(prev => keepEqual(prev, data.aiConfig)); }),
            registerSliceSetter('wikiHomeConfig', (data: any) => { if (data.wikiHomeConfig) setWikiHomeConfig(prev => keepEqual(prev, data.wikiHomeConfig)); }),
            registerSliceSetter('fleetConfig', (data: any) => {
                const d = data.fleetConfig?.claimDays;
                if (data.fleetConfig) setFleetConfig(prev => keepEqual(prev, { claimDays: Number.isInteger(d) ? d : null }));
            }),
            registerSliceSetter('hrConfig', (data: any) => { if (data.hrConfig) setHrConfig(prev => keepEqual(prev, data.hrConfig)); }),
            registerSliceSetter('publicPageConfig', (data: any) => { if (data.publicPageConfig) setPublicPageConfig(prev => keepEqual(prev, data.publicPageConfig)); }),
            registerSliceSetter('themeConfig', (data: any) => { if (data.themeConfig) setThemeConfig(prev => keepEqual(prev, data.themeConfig)); }),
            registerSliceSetter('serviceTypes', (data: any) => { if (data.serviceTypes) setServiceTypes(prev => keepEqual(prev, data.serviceTypes)); }),
            // A could-not-tell keeps the list held, so a refresh never wipes one on screen; only a real answer ends it.
            registerSliceSetter('externalTools', (data: any) => {
                if (data.externalToolsUnread === true) { setExternalToolsUnread(true); return; }
                if (data.externalTools) { setExternalTools(prev => keepEqual(prev, data.externalTools)); setExternalToolsUnread(false); }
            }),
            registerSliceSetter('locations', (data: any) => { if (data.locations) setLocations(prev => keepEqual(prev, data.locations)); }),
            registerSliceSetter('radioChannels', (data: any) => { if (data.radioChannels) setRadioChannels(prev => keepEqual(prev, data.radioChannels)); }),
            // Platform notices: ALWAYS assign when the key is present (an empty array is a
            // real answer — the last notice expired, was resolved or was taken down), never
            // when absent: the boot, `main`, `settings` and `platform_notices` carry it, and
            // a subset that does not (`hr`, `discord`, a detail fetch) must not clear the slot.
            registerSliceSetter('platformNotices', (data: any) => { if (Array.isArray(data.platformNotices)) landPlatformNotices(data.platformNotices); }),
            // The changelog's resolved incidents: the same rule (only `platform_notices` carries them).
            registerSliceSetter('platformIncidents', (data: any) => { if (Array.isArray(data.platformIncidents)) setPlatformIncidents(prev => keepEqual(prev, data.platformIncidents)); }),
            // Maintenance: the boot's own answer, read off the payload that carries
            // `platformSettings` (every boot does; `main` and the subsets never do). On such a
            // payload it is ALWAYS assigned — the answer, or null when the boot carried none — so a
            // boot after maintenance ended, or a visitor's boot, can never leave a stale `bypass`.
            registerSliceSetter('maintenance', (data: any) => { if (data?.platformSettings) setMaintenance(asMaintenanceBoot(data.maintenance)); }),
            // Suspension is a boot-payload fact. Only a literal `true` sets it — the
            // ban / login / authed payloads carry no `suspended` key at all.
            registerSliceSetter('orgSuspended', (data: any) => { if (data.suspended === true) setOrgSuspended(true); }),
            // Build drift: set only when the payload carries the key (top-level on `main`,
            // under `config` on the boot bundle). A subset that does not carry it — `hr`,
            // `wiki`, a detail fetch — must not clear what the last `main` established.
            registerSliceSetter('serverBuildVersion', (data: any) => {
                const v = readServerBuildVersion(data);
                if (v !== null) setServerBuildVersion(v);
            }),
            // Setup state: set only when the payload carries a row with a `startedAt` (the server's
            // allowlist rebuild guarantees the shape; this is the client's belt). A subset that does
            // not carry the settings blob (`hr`, `discord`, a detail fetch) must not clear what the
            // boot bundle or the last `main` established.
            registerSliceSetter('setupState', (data: any) => {
                const s = data.setupState;
                if (s && typeof s === 'object' && typeof s.startedAt === 'string' && s.startedAt) setSetupState(s as SetupState);
            }),
            // Release briefing: the boot bundle carries `releaseBriefing` only while there is
            // something to show. Set when the key is PRESENT; never cleared when absent (the
            // platformNotices rule) — a payload that does not carry it (`main`, a subset) must not
            // take away what this tab is showing.
            registerSliceSetter('releaseBriefing', (data: any) => {
                const b = asReleaseBriefing(data?.releaseBriefing);
                if (b) setReleaseBriefing(prev => mergeReleaseBriefing(prev, b));
            }),
        ];
        return () => cleanups.forEach(unreg => unreg());
    }, [registerSliceSetter, landPlatformNotices]);

    // --- The save rule: useMainFollow's `save` (contexts/MembersContext.tsx has the same one) ---
    // Two saves of one blob can answer in either order; the later one SENT is the org's.
    const saveConfig = useCallback((action: string, payload: unknown, order: string, land: () => void, waitsForMain = false): Promise<void> =>
        save(() => rpcAction(action, payload), () => {
            land();
            return !waitsForMain;
        }, { order }),
    [rpcAction, save]);

    const saveSetting = useCallback((order: string, send: () => Promise<any>, accepted: (answer: any) => Record<string, unknown>): Promise<void> =>
        save(send, (answer) => {
            applyStateData(accepted(answer));
            return true;
        }, { order }),
    [applyStateData, save]);

    // --- CRUD: Service Types ---
    const addServiceType = useCallback((data: any): Promise<void> =>
        save(() => rpcAction('admin:add_service_type', data), (answer) => {
            const id = newIdOf(answer);
            if (id !== null) setServiceTypes(prev => insertInOrder(prev, landedServiceType(id, data)));
            return id !== null;
        }),
    [rpcAction, save]);

    const updateServiceType = useCallback((data: any): Promise<void> =>
        save(() => rpcAction('admin:update_service_type', data), () => {
            setServiceTypes(prev => prev.map(t => (t.id === data.id ? landedServiceType(t.id, data, t) : t)));
            return true;
        }, { order: `serviceType:${data.id}` }),
    [rpcAction, save]);

    const deleteServiceType = useCallback((id: number): Promise<void> =>
        save(() => rpcAction('admin:delete_service_type', { id }), () => {
            setServiceTypes(prev => withoutId(prev, id));
            return true;
        }),
    [rpcAction, save]);

    // --- CRUD: External Tools (refresh the 'external_tools' subset) ---
    const addExternalTool = useCallback((toolData: any) =>
        rpcAction('admin:add_tool', { toolData }).then(() => refreshExternalTools()),
    [rpcAction, refreshExternalTools]);

    const updateExternalTool = useCallback((toolData: any) =>
        rpcAction('admin:update_tool', { toolData }).then(() => refreshExternalTools()),
    [rpcAction, refreshExternalTools]);

    const deleteExternalTool = useCallback((id: number) =>
        rpcAction('admin:delete_tool', { toolId: id }).then(() => refreshExternalTools()),
    [rpcAction, refreshExternalTools]);

    const reorderExternalTool = useCallback((id: number, sortOrder: number) =>
        rpcAction('admin:reorder_tool', { toolId: id, sortOrder }).then(() => refreshExternalTools()),
    [rpcAction, refreshExternalTools]);

    const listToolAudiences = useCallback((): Promise<ToolAudienceOption[]> => rpcAction('admin:list_tool_audiences', {}), [rpcAction]);

    // --- CRUD: Radio Channels ---
    const deleteRadioChannel = useCallback((channelId: string) =>
        rpcAction('admin:delete_radio_channel', { channelId }).then(() => refreshMain()),
    [rpcAction, refreshMain]);

    // --- Config update methods ---
    const updateDiscordConfig = useCallback((config: any) =>
        rpcAction('admin:update_discord_config', config).then(() => refreshDiscord()),
    [rpcAction, refreshDiscord]);

    // The hero, theme and Open Graph rows are REPLACED by their writers (lib/db/system.ts), so the blob sent is the blob the org
    // now has. The branding and public page rows MERGE the keys they are sent, and so does the Wiki home's.
    const updateHeroCardConfig = useCallback((config: HeroCardConfig) =>
        saveConfig('admin:update_hero_config', config, 'hero', () => setHeroCardConfig(config)),
    [saveConfig]);

    const heldBrandingRef = useRef(brandingConfig);
    useEffect(() => { heldBrandingRef.current = brandingConfig; }, [brandingConfig]);
    const updateBrandingConfig = useCallback((config: any): Promise<void> => {
        // The duty mode is more than its stored word: the save stands crews down and ends watches, and the mode in force, the
        // board and its count are the server's reading. A save that moves it waits for that.
        const dutyMoves = config?.dutyMode !== undefined && dutyModeOf(config) !== dutyModeOf(heldBrandingRef.current);
        return saveConfig('admin:update_branding_config', config, 'branding', () => setBrandingConfig((prev) => ({ ...prev, ...config })), dutyMoves);
    }, [saveConfig]);

    // Identity's save, and the move's two acts: what the server keeps is cleaned there (tags, the About's plain copy, a link it
    // refuses), so nothing sent is drawn; each waits for `main`, and the page re-reads `branding_face` after.
    const updateBrandingIdentity = useCallback((patch: Record<string, unknown>) =>
        saveConfig('admin:update_branding_identity', patch, 'brandingIdentity', () => undefined, true),
    [saveConfig]);
    const undoBrandingMove = useCallback((field: string) =>
        saveConfig('admin:undo_branding_move', { field }, 'brandingMove', () => undefined, true),
    [saveConfig]);
    const dismissBrandingMove = useCallback(() =>
        saveConfig('admin:dismiss_branding_move', {}, 'brandingMove', () => undefined, true),
    [saveConfig]);

    const updateThemeConfig = useCallback((config: Partial<ThemeConfig>) =>
        saveConfig('admin:update_theme_config', config, 'theme', () => setThemeConfig({
            enabled: config.enabled === true,
            ...(config.accent ? { accent: config.accent } : {}),
            ...(config.surface ? { surface: config.surface } : {}),
        })),
    [saveConfig]);

    const updateOpenGraphConfig = useCallback((config: OpenGraphConfig) =>
        saveConfig('admin:update_opengraph_config', config, 'openGraph', () => setOpenGraphConfig(config)),
    [saveConfig]);

    // Radio and AI wait for `main`: what they send can hold a secret, which never enters a slice.
    const updateRadioConfig = useCallback((config: any) =>
        rpcAction('admin:update_radio_config', config).then(() => refreshMain()),
    [rpcAction, refreshMain]);

    const updateAIConfig = useCallback((config: any) =>
        rpcAction('admin:update_ai_config', config).then(() => refreshMain()),
    [rpcAction, refreshMain]);

    const updateWikiHomeConfig = useCallback((config: WikiHomeConfig) =>
        saveConfig('admin:update_wiki_home_config', config, 'wikiHome', () => {
            // A merge: a key left out stays, null clears Start here. The welcome is never in this slice (it rides the home's
            // own read, signed there), and a server mark on the read is not the editor's to send.
            const { featuredPageIds, startHerePageId, hideRecentlyUpdated } = config;
            setWikiHomeConfig(prev => ({
                ...prev,
                ...(featuredPageIds !== undefined ? { featuredPageIds } : {}),
                ...(startHerePageId !== undefined ? { startHerePageId: startHerePageId || null } : {}),
                ...(hideRecentlyUpdated !== undefined ? { hideRecentlyUpdated } : {}),
            }));
        }),
    [saveConfig]);

    // The app's address is in no slice (the bundle never carries it), so there is nothing to land.
    const updateSystemConfig = useCallback((appUrl: string) =>
        saveConfig('admin:update_system_config', { appUrl }, 'system', () => undefined),
    [saveConfig]);

    const updatePublicPageConfig = useCallback((config: Partial<PublicPageConfig>) =>
        saveConfig('admin:update_public_page_config', config, 'publicPage', () => setPublicPageConfig((prev) => landedPublicPage({ ...prev, ...config }))),
    [saveConfig]);

    /**
     * Toggle / merge-update the org's feature flags (marketplace, quartermasters, ...).
     * Patch is deep-merged server-side so sibling flags under the same feature are preserved.
     * Example: updateOrgFeatures({ marketplace: { enabled: true } }) leaves
     *          marketplace.cross_org_visible untouched.
     */
    const updateOrgFeatures = useCallback((patch: Record<string, any>) =>
        save(() => rpcAction('admin:update_features', { patch }), (features) => {
            // The merged tree the writer built: a save's siblings and another admin's are the server's, never this tab's copy.
            // One that switches a module ON waits for `main`, which brings the module's settings with it (landFeatures).
            if (!features || typeof features !== 'object' || Array.isArray(features)) return false;
            return mainLandingsRef.current?.landFeatures(features as Record<string, unknown>) ?? false;
        }, { order: 'features' }),
    [rpcAction, save]);

    const listTestimonialCandidates = useCallback(
        (params: { search?: string; limit?: number; offset?: number }) =>
            rpcAction('admin:list_testimonial_candidates', params) as Promise<{ items: TestimonialCandidate[]; total: number }>,
        [rpcAction],
    );

    // --- Release briefing --- The lazy read is the `release_notices` subset directly (the
    // self-scoped subset idiom — PersistentNotificationsContext), NOT fetchDataSubset: the
    // answer IS the briefing, not a bundle to fan out through the slice setters.
    const refreshReleaseBriefing = useCallback(async () => {
        const data: unknown = await apiService.getStateSubset('release_notices');
        const b = asReleaseBriefing(data);
        // Monotonic `seen`: a refresh that was in flight when an ack succeeded must not undo it.
        if (b) setReleaseBriefing(prev => mergeReleaseBriefing(prev, b));
    }, []);

    const ackRelease = useCallback(async () => {
        // The line this tab is showing; absent (nothing loaded yet) the server acks its own line.
        const shown = releaseBriefing?.version;
        const res: unknown = await rpcAction('user:ack_release', { version: shown });
        const r = (res && typeof res === 'object' ? res : {}) as { acked?: unknown; version?: unknown };
        if (r.acked === true) {
            // No boot refetch: every member re-downloading the whole bundle on release day for one
            // flag is waste. The slice is marked read in place when it names the acked line.
            setReleaseBriefing(prev => (prev && prev.version === r.version ? { ...prev, seen: true } : prev));
            return;
        }
        // Refused — this tab was showing another release line (or nothing moved). Re-read what the
        // server says now rather than keep a briefing the server no longer answers.
        await refreshReleaseBriefing();
    }, [rpcAction, releaseBriefing?.version, refreshReleaseBriefing]);

    // --- Platform notices --- The `platform_notices` subset read directly, like the briefing above: the answer IS this
    // caller's projection (the slot's notices and the changelog's incidents), not a bundle to fan out. Called by
    // the heartbeat when the notices stamp moves (ActivityContext) and by the changelog when it opens. No realtime.
    const refreshPlatformNotices = useCallback(async (): Promise<string | null> => {
        const data: unknown = await apiService.getStateSubset(PLATFORM_NOTICES_SUBSET);
        const subset = asPlatformNoticesSubset(data);
        if (!subset) throw new Error('The notices read did not answer with the notices.');
        landPlatformNotices(subset.platformNotices);
        setPlatformIncidents(subset.platformIncidents);
        return subset.platformNoticesStamp;
    }, [landPlatformNotices]);

    const value = useMemo<ConfigContextValue>(() => ({
        // State
        brandingConfig, discordConfig, heroCardConfig, openGraphConfig, radioConfig,
        starCommsConfig, aiConfig, wikiHomeConfig, fleetConfig, hrConfig, publicPageConfig,
        serviceTypes, externalTools, externalToolsUnread, refreshExternalTools, locations, radioChannels, themeConfig,
        platformNotices, platformIncidents, refreshPlatformNotices, platformNoticeLandings, maintenance, noteMaintenanceStamp,
        orgSuspended, serverBuildVersion, setupState,
        releaseBriefing, refreshReleaseBriefing, ackRelease,
        // Setters
        setBrandingConfig, setDiscordConfig, setHeroCardConfig, setOpenGraphConfig, setRadioConfig,
        setStarCommsConfig, setAiConfig, setWikiHomeConfig, setHrConfig, setPublicPageConfig,
        setServiceTypes, setExternalTools, setLocations, setRadioChannels,
        // CRUD
        addServiceType, updateServiceType, deleteServiceType,
        addExternalTool, updateExternalTool, deleteExternalTool, reorderExternalTool, listToolAudiences,
        deleteRadioChannel,
        // Config update
        updateDiscordConfig, updateHeroCardConfig, updateBrandingConfig, updateThemeConfig, updateOpenGraphConfig,
        updateRadioConfig, updateAIConfig, updateWikiHomeConfig, updateSystemConfig,
        updatePublicPageConfig, updateBrandingIdentity, undoBrandingMove, dismissBrandingMove, updateOrgFeatures, saveSetting,
        // Query
        listTestimonialCandidates,
        // Refresh registration
        registerRefreshMainState, registerRefreshDiscord, registerRefreshExternalTools,
    }), [
        brandingConfig, discordConfig, heroCardConfig, openGraphConfig, radioConfig,
        starCommsConfig, aiConfig, wikiHomeConfig, fleetConfig, hrConfig, publicPageConfig,
        serviceTypes, externalTools, externalToolsUnread, refreshExternalTools, locations, radioChannels, themeConfig,
        platformNotices, platformIncidents, refreshPlatformNotices, platformNoticeLandings, maintenance, noteMaintenanceStamp,
        orgSuspended, serverBuildVersion, setupState,
        releaseBriefing, refreshReleaseBriefing, ackRelease,
        addServiceType, updateServiceType, deleteServiceType,
        addExternalTool, updateExternalTool, deleteExternalTool, reorderExternalTool, listToolAudiences,
        deleteRadioChannel,
        updateDiscordConfig, updateHeroCardConfig, updateBrandingConfig, updateThemeConfig, updateOpenGraphConfig,
        updateRadioConfig, updateAIConfig, updateWikiHomeConfig, updateSystemConfig,
        updatePublicPageConfig, updateBrandingIdentity, undoBrandingMove, dismissBrandingMove, updateOrgFeatures, saveSetting,
        listTestimonialCandidates,
        registerRefreshMainState, registerRefreshDiscord, registerRefreshExternalTools,
    ]);

    return <ConfigContext value={value}>{children}</ConfigContext>;
};

export const useConfig = (): ConfigContextValue => {
    const ctx = use(ConfigContext);
    if (!ctx) throw new Error('useConfig must be used within a ConfigProvider');
    return ctx;
};

/**
 * What the heartbeat needs of the notices: whether this tab shows any, the re-read (which answers its stamp), and how
 * many landings have changed what is shown (platformNoticeLandings).
 */
export interface PlatformNoticesFeed {
    showing: boolean;
    refreshPlatformNotices: () => Promise<string | null>;
    landings: () => number;
}

/**
 * The notices feed for ActivityContext's heartbeat. The heartbeat sits under ConfigProvider in the dashboard tree
 * (DashboardApp), so this is always the provider's; mounted without one (a harness rendering the activity provider
 * alone) there is no projection to keep current, and the answer is null rather than a throw.
 */
/** The heartbeat's way in to the maintenance answer (contexts/ActivityContext.tsx); null outside the provider. */
export const useMaintenanceStampNote = (): ((stamp: string | null) => void) | null => use(ConfigContext)?.noteMaintenanceStamp ?? null;

export const usePlatformNoticesFeed = (): PlatformNoticesFeed | null => {
    const ctx = use(ConfigContext);
    const showing = (ctx?.platformNotices.length ?? 0) > 0;
    const refresh = ctx?.refreshPlatformNotices;
    const landings = ctx?.platformNoticeLandings;
    return useMemo(
        () => (refresh && landings ? { showing, refreshPlatformNotices: refresh, landings } : null),
        [showing, refresh, landings],
    );
};
