// =============================================================================
// TENANT NOTICES — platform notices delivered INTO tenant dashboards
// =============================================================================
// A platform notice reaches a tenant through the boot / `main` / `settings` READ and the
// `platform_notices` subset, never realtime, and no row is written per member. A tab learns of a change
// between reads from the heartbeat: its answer carries a stamp of the live set (getPlatformNoticesStamp
// below), and a tab whose stamp moved re-reads its own projection.
//
// THE rule is lib/platformNotices.ts noticeDeliversToTenant: the audience (members or clients, chosen on
// the system Client ROLE ID by api/query.ts) and the expiry; a kind; the kind shows in the app (billing
// is the portal's); an incident or a degradation that has been RESOLVED is gone; a maintenance window
// that has closed is gone; and the org uses the part of MyRSI the notice is about, decided per org at
// read time from three settings paths and the module switches. A fact that could not be read SHOWS the
// notice (it is platform text, not org data — fail toward telling).
//
// The reads, each process-cached, and the two notice reads dropped by every in-process write
// (invalidatePlatformNoticeCaches, called by lib/db/platform.ts's writers):
//   the LIVE SET   every published, kinded, unresolved, unexpired notice addressed to members, clients or
//                  all — one read for every org, newest first, at most LIVE_NOTICE_CAP, for 30 s; the
//                  RESOLVED the changelog's lines: RESOLVED notices of the last 90 days, one read per
//                  audience (its audience and `all`, in SQL, before the cap), for 30 s; an org's
//                  FACTS only when a delivered notice is about a part not every org uses, for 60 s
//                  per org, and dropped by the org's own writes that change a fact
//                  (lib/db/noticeFactsCache.ts: the module switches, every settings write). A failed
//                  read is never cached, so the next caller asks again.
//
// The facts read selects three JSON paths (`value->>guildId`, `value->>url`, `value->>baseUrl`), never
// `value`, so no credential is read or decrypted for it. Every org-scoped reader throws without an org.
// Every read ordered and capped; a tenant gets at most TENANT_NOTICE_CAP notices and
// RESOLVED_INCIDENTS_CAP lines. Only the AUTHED paths call these (api/query.ts; the heartbeat in
// lib/db/users.ts).

import { createHash } from 'node:crypto';
import { supabase, getOrgFeatures } from './common.js';
import { noticeOrgFactsCacheKey, noticeOrgFactsDrops } from './noticeFactsCache.js';
import { cache } from '../cache.js';
import { log as baseLog } from '../log.js';
import {
    COMPONENT_SPEC, RESOLVED_INCIDENTS_CAP, RESOLVED_INCIDENTS_DAYS,
    isPlatformComponent, isPlatformNoticeKind, isPolicyPath,
    noticeDeliversToTenant, noticeOrgFactsOf, noticeReachesAudience, componentReachesOrg, sortForSlot,
    type NoticeOrgFacts, type NoticeOrgFeatures, type NoticeOrgSettingFacts, type TenantNoticeAudience,
} from '../platformNotices.js';
import type { PlatformIncidentLine, PlatformNotice, PlatformNoticesSubset } from '../../types.js';

const log = baseLog.child({ module: 'db.tenantNotices' });

export type { TenantNoticeAudience };

/** The wire shape (types.ts PlatformNotice) — one definition, shared with the client. */
export type TenantNotice = PlatformNotice;

/** One row of the live-set read. Kept next to the select so the two cannot drift. */
export interface TenantNoticeRow {
    id: string;
    title: string;
    content: string;
    type: string | null;
    audience: string | null;
    is_active: boolean | null;
    created_at: string | null;
    updated_at: string | null;
    expires_at: string | null;
    kind: string | null;
    component: string | null;
    still_works: string | null;
    starts_at: string | null;
    ends_at: string | null;
    resolved_at: string | null;
    policy_path: string | null;
}

/**
 * What the slot renders and the delivery rule reads, and nothing else: no `resolves_id`, no operator
 * trail. `updated_at` is the dismissal version (an edited notice shows again); `is_active` and
 * `resolved_at` are read for the rule and never put on the wire.
 */
export const TENANT_NOTICE_SELECT =
    'id, title, content, type, audience, is_active, created_at, updated_at, expires_at, kind, component, still_works, starts_at, ends_at, resolved_at, policy_path';

/** One org's slot: a ticker, not a feed. */
export const TENANT_NOTICE_CAP = 10;
/** The live set every org's projection is cut from. A platform with more live notices than this has a bigger problem. */
export const LIVE_NOTICE_CAP = 50;
/** The RESOLVED notices of the last 90 days the changelog lines are cut from (each org keeps at most RESOLVED_INCIDENTS_CAP). */
export const RESOLVED_LINE_FETCH_CAP = 100;
export const LIVE_NOTICES_TTL_MS = 30_000;
export const NOTICE_FACTS_TTL_MS = 60_000;

/** The audiences a tenant read can ask for, and the stored audiences that reach them. */
const TENANT_STORED_AUDIENCES = ['members', 'clients', 'all'];

const LIVE_KEY = 'platform_notices:live';
const RESOLVED_KEY_PREFIX = 'platform_notices:resolved:';
const resolvedKey = (audience: TenantNoticeAudience): string => `${RESOLVED_KEY_PREFIX}${audience}`;
const DAY_MS = 24 * 60 * 60 * 1000;

function assertTenantAudience(audience: unknown, fn: string): asserts audience is TenantNoticeAudience {
    if (audience !== 'members' && audience !== 'clients') {
        throw new Error(`${fn}: audience must be members or clients`);
    }
}

/**
 * The audience and expiry half of the rule for one row at one instant (lib/platformNotices.ts
 * noticeReachesAudience): `is_active` exactly true, the audience itself or `all` (an unknown audience is
 * the column default `portal`, which reaches no tenant), not expired (an unparseable expiry is expired).
 * An unparseable "now" is a caller bug — nothing shows.
 */
export function isNoticeVisible(
    row: Pick<TenantNoticeRow, 'is_active' | 'audience' | 'expires_at'>,
    audience: TenantNoticeAudience,
    nowIso: string,
): boolean {
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) return false;
    return noticeReachesAudience(row, audience, nowMs);
}

/** A delivered row on the wire (types.ts PlatformNotice); null for a row with no kind, which reaches no member. */
export function toTenantNotice(row: TenantNoticeRow): PlatformNotice | null {
    if (!isPlatformNoticeKind(row.kind)) return null;
    return {
        id: row.id,
        title: row.title,
        content: row.content,
        type: row.type ?? null,
        audience: row.audience ?? null,
        createdAt: row.created_at ?? null,
        expiresAt: row.expires_at ?? null,
        kind: row.kind,
        component: isPlatformComponent(row.component) ? row.component : null,
        stillWorks: row.still_works ?? '',
        startsAt: row.starts_at ?? null,
        endsAt: row.ends_at ?? null,
        policyPath: isPolicyPath(row.policy_path) ? row.policy_path : null,
        updatedAt: row.updated_at ?? null,
    };
}

// ── An org's facts: the three settings paths and the module switches ───────────────────────────

/**
 * The settings rows a component's reach reads, each value through a JSON path. Shared with the Master
 * Control reach scan (lib/db/platform.ts countNoticeReach), so the count and the delivery read the same
 * three paths.
 */
export const NOTICE_FACTS_SELECT = 'organization_id, key, guild_id:value->>guildId, url:value->>url, base_url:value->>baseUrl';
export const NOTICE_FACT_KEYS = ['discordConfig', 'radioConfig', 'starCommsConfig'] as const;

export interface NoticeFactRow {
    organization_id: string;
    key: string;
    guild_id: string | null;
    url: string | null;
    base_url: string | null;
}

/** One org's fact rows folded into the paths lib/platformNotices.ts reads; a missing row is a value not set. */
export function settingFactsOf(rows: readonly NoticeFactRow[]): NoticeOrgSettingFacts {
    const out: NoticeOrgSettingFacts = {};
    for (const row of rows) {
        if (row.key === 'discordConfig') out.guildId = row.guild_id;
        else if (row.key === 'radioConfig') out.radioUrl = row.url;
        else if (row.key === 'starCommsConfig') out.starCommsBaseUrl = row.base_url;
    }
    return out;
}

/** Does a notice about this component need an org's facts to decide (a part not every org uses)? */
export const componentNeedsFacts = (component: string | null | undefined): boolean =>
    isPlatformComponent(component) && COMPONENT_SPEC[component].reach !== 'all';

/**
 * What one org uses, as far as a component's reach is concerned. Never throws for a failed read: a read
 * that fails leaves its facts unknown (null), and an unknown fact shows the notice. Only a fully read
 * answer is cached (60 s), so a fact left unknown is asked again by the next reader.
 */
export async function readNoticeOrgFacts(organizationId: string): Promise<NoticeOrgFacts> {
    if (!organizationId) throw new Error('readNoticeOrgFacts: organizationId is required');
    const key = noticeOrgFactsCacheKey(organizationId);
    const cached = cache.get<NoticeOrgFacts>(key);
    if (cached !== undefined) return cached;
    // An org write that lands while this read is in flight drops the facts; what this read saw is then older than
    // the drop, so it answers this caller and is not cached (the generation rule the two global reads follow).
    const dropsAtStart = noticeOrgFactsDrops(organizationId);

    const settingsRead = (async (): Promise<NoticeOrgSettingFacts | null> => {
        try {
            const { data, error } = await supabase.from('settings')
                .select(NOTICE_FACTS_SELECT)
                .eq('organization_id', organizationId)
                .in('key', [...NOTICE_FACT_KEYS])
                .order('key', { ascending: true })
                .limit(NOTICE_FACT_KEYS.length);
            if (error) {
                log.warn('notice facts: the settings paths could not be read — component notices show', { organizationId, code: error.code });
                return null;
            }
            return settingFactsOf((data ?? []) as unknown as NoticeFactRow[]);
        } catch (err) {
            log.warn('notice facts: the settings read threw — component notices show', { organizationId, err });
            return null;
        }
    })();
    const featuresRead = getOrgFeatures(organizationId).catch((err: unknown) => {
        log.warn('notice facts: the module switches could not be read — component notices show', { organizationId, err });
        return null;
    });
    const [settings, features] = await Promise.all([settingsRead, featuresRead]);
    // The blob as lib/modules.ts moduleOn reads it (the cast lib/db/common.ts isModuleOn makes).
    const facts = noticeOrgFactsOf(settings, features as NoticeOrgFeatures | null);
    if (settings !== null && features !== null && noticeOrgFactsDrops(organizationId) === dropsAtStart) {
        cache.set(key, facts, NOTICE_FACTS_TTL_MS);
    }
    return facts;
}

/** One org's facts, read at most once for one request, and only if something asks. */
function lazyFacts(organizationId: string): () => Promise<NoticeOrgFacts> {
    let read: Promise<NoticeOrgFacts> | null = null;
    return () => {
        read ??= readNoticeOrgFacts(organizationId);
        return read;
    };
}

// ── The two global reads, process-cached ──────────────────────────────────────────────────────

type Read<T> = { ok: true; rows: T[] } | { ok: false };

/** Bumped by every in-process write, so a read that started before the write never caches what it saw. */
let generation = 0;

/** Drop the live set and the resolved lines. Every writer in lib/db/platform.ts calls it after a write lands. */
export function invalidatePlatformNoticeCaches(): void {
    generation++;
    cache.invalidate(LIVE_KEY);
    cache.invalidatePrefix(RESOLVED_KEY_PREFIX);
}

async function cachedRead<T>(key: string, label: string, query: () => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>): Promise<Read<T>> {
    const cached = cache.get<T[]>(key);
    if (cached !== undefined) return { ok: true, rows: cached };
    const startedAt = generation;
    try {
        const { data, error } = await query();
        if (error) {
            log.warn(`${label} could not be read`, { code: error.code });
            return { ok: false };
        }
        const rows = (Array.isArray(data) ? data : []) as T[];
        if (startedAt === generation) cache.set(key, rows, LIVE_NOTICES_TTL_MS);
        return { ok: true, rows };
    } catch (err) {
        log.warn(`${label} read threw`, { err });
        return { ok: false };
    }
}

/**
 * The newest live incident this process read that is about the whole platform and addressed to everyone. It survives the
 * database going away, which is when it is wanted, and clears on the next read that finds none. Null: the outage page has its
 * own words.
 */
let lastIncident: string | null = null;
export const lastKnownIncidentWords = (): string | null => lastIncident;

function rememberIncident(rows: readonly TenantNoticeRow[]): void {
    const incident = rows.find((r) => r.kind === 'incident' && r.audience === 'all' && (r.component === 'database' || r.component === 'platform'));
    lastIncident = incident ? incident.title : null;
}

function readLiveNotices(): Promise<Read<TenantNoticeRow>> {
    return cachedRead<TenantNoticeRow>(LIVE_KEY, 'the live platform notices', async () => {
        // Quoted per the PostgREST logical-operator grammar: the instant is the server's, never caller input.
        const nowIso = new Date().toISOString();
        const res = await supabase.from('platform_announcements')
            .select(TENANT_NOTICE_SELECT)
            .eq('is_active', true)
            .in('audience', TENANT_STORED_AUDIENCES)
            .not('kind', 'is', null)
            .is('resolved_at', null)
            .or(`expires_at.is.null,expires_at.gt."${nowIso}"`)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(LIVE_NOTICE_CAP);
        if (!res.error && Array.isArray(res.data) && res.data.length >= LIVE_NOTICE_CAP) {
            log.warn('the live platform notices reached their cap — the oldest are not delivered', { cap: LIVE_NOTICE_CAP });
        }
        if (!res.error && Array.isArray(res.data)) rememberIncident(res.data as unknown as TenantNoticeRow[]);
        return res;
    });
}

/** One RESOLVED notice as the changelog reads it. */
export interface ResolvedLineRow {
    id: string;
    title: string;
    still_works: string | null;
    starts_at: string | null;
    ends_at: string | null;
    component: string | null;
    audience: string | null;
    is_active: boolean | null;
}

export const RESOLVED_LINE_SELECT = 'id, title, still_works, starts_at, ends_at, component, audience, is_active';

/**
 * One audience's lines: its own audience and `all` are chosen in SQL, BEFORE the cap, so a run of notices
 * addressed to the other audience can never push this one's lines out of the read. The component scope is
 * still applied per org after it (it depends on the org's facts); a read that comes back at its cap is logged.
 */
function readResolvedLines(audience: TenantNoticeAudience): Promise<Read<ResolvedLineRow>> {
    return cachedRead<ResolvedLineRow>(resolvedKey(audience), 'the resolved platform notices', async () => {
        const sinceIso = new Date(Date.now() - RESOLVED_INCIDENTS_DAYS * DAY_MS).toISOString();
        const res = await supabase.from('platform_announcements')
            .select(RESOLVED_LINE_SELECT)
            .eq('kind', 'resolved')
            .eq('is_active', true)
            .in('audience', [audience, 'all'])
            .gte('ends_at', sinceIso)
            .order('ends_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(RESOLVED_LINE_FETCH_CAP);
        if (!res.error && Array.isArray(res.data) && res.data.length >= RESOLVED_LINE_FETCH_CAP) {
            log.warn('the resolved platform notices reached their cap — the oldest lines are not delivered', { cap: RESOLVED_LINE_FETCH_CAP, audience });
        }
        return res;
    });
}

// ── One org's projection ──────────────────────────────────────────────────────────────────────

async function deliveredNotices(
    rows: readonly TenantNoticeRow[], audience: TenantNoticeAudience, facts: () => Promise<NoticeOrgFacts>, nowMs: number,
): Promise<PlatformNotice[]> {
    const candidates = rows.filter((row) => noticeDeliversToTenant(row, audience, null, nowMs));
    const known = candidates.some((row) => componentNeedsFacts(row.component)) ? await facts() : null;
    const delivered: PlatformNotice[] = [];
    for (const row of candidates) {
        if (!noticeDeliversToTenant(row, audience, known, nowMs)) continue;
        const notice = toTenantNotice(row);
        if (notice) delivered.push(notice);
    }
    return sortForSlot(delivered).slice(0, TENANT_NOTICE_CAP);
}

async function deliveredIncidents(
    rows: readonly ResolvedLineRow[], audience: TenantNoticeAudience, facts: () => Promise<NoticeOrgFacts>, nowMs: number,
): Promise<PlatformIncidentLine[]> {
    const since = nowMs - RESOLVED_INCIDENTS_DAYS * DAY_MS;
    // A RESOLVED band leaves after 24 hours; its line stays for 90 days, so the expiry is not the rule here.
    const candidates = rows.filter((row) => {
        if (!noticeReachesAudience({ is_active: row.is_active, audience: row.audience, expires_at: null }, audience, nowMs)) return false;
        const end = Date.parse(row.ends_at ?? '');
        return Number.isFinite(end) && end >= since && Number.isFinite(Date.parse(row.starts_at ?? ''));
    });
    const known = candidates.some((row) => componentNeedsFacts(row.component)) ? await facts() : null;
    const lines: PlatformIncidentLine[] = [];
    for (const row of candidates) {
        if (!componentReachesOrg(row.component, known)) continue;
        if (row.starts_at === null || row.ends_at === null) continue;
        lines.push({
            id: row.id,
            title: row.title,
            stillWorks: row.still_works ?? '',
            startsAt: row.starts_at,
            endsAt: row.ends_at,
            component: isPlatformComponent(row.component) ? row.component : null,
        });
        if (lines.length >= RESOLVED_INCIDENTS_CAP) break;
    }
    return lines;
}

/**
 * The notices one org's audience should see right now, in the slot's order, at most TENANT_NOTICE_CAP —
 * for the boot bundle, `main` and `settings`. Throws when the live set could not be read: an empty list
 * would tell an open tab that nothing is live and clear an incident it is showing. The caller
 * (api/query.ts) catches it and leaves `platformNotices` off its answer, so the tab keeps what it has and
 * the boot never fails on notices — the rule a failed roster read follows for `users`.
 */
export async function getActiveTenantNotices(organizationId: string, audience: TenantNoticeAudience): Promise<PlatformNotice[]> {
    if (!organizationId) throw new Error('getActiveTenantNotices: organizationId is required');
    assertTenantAudience(audience, 'getActiveTenantNotices');
    const live = await readLiveNotices();
    if (!live.ok) throw new Error('getActiveTenantNotices: the live platform notices could not be read');
    return deliveredNotices(live.rows, audience, lazyFacts(organizationId), Date.now());
}

/**
 * The changelog's resolved incidents for one org's audience: the last 90 days, the same component scope
 * as the slot, newest first, at most RESOLVED_INCIDENTS_CAP. Throws when the read fails — an empty list
 * would say nothing happened.
 */
export async function getResolvedIncidents(organizationId: string, audience: TenantNoticeAudience): Promise<PlatformIncidentLine[]> {
    if (!organizationId) throw new Error('getResolvedIncidents: organizationId is required');
    assertTenantAudience(audience, 'getResolvedIncidents');
    const resolved = await readResolvedLines(audience);
    if (!resolved.ok) throw new Error('getResolvedIncidents: the resolved notices could not be read');
    return deliveredIncidents(resolved.rows, audience, lazyFacts(organizationId), Date.now());
}

/**
 * The `platform_notices` subset: the slot's notices and the changelog's lines, the org's facts read at
 * most once for both. STRICT: a failed read throws, so the caller answers an error and the tab keeps what
 * it has — never an empty slot that says nothing is wrong.
 *
 * It carries the stamp of the very live set it was projected from (`platformNoticesStamp`, the heartbeat's
 * fingerprint over the same rows): the tab records THAT, not the heartbeat's, so a re-read answered from a
 * set older than the heartbeat's (another process, inside its 30 s) is asked for again on the next
 * heartbeat instead of being taken as current for good.
 */
export async function getPlatformNoticesSubset(organizationId: string, audience: TenantNoticeAudience): Promise<PlatformNoticesSubset> {
    if (!organizationId) throw new Error('getPlatformNoticesSubset: organizationId is required');
    assertTenantAudience(audience, 'getPlatformNoticesSubset');
    const [live, resolved] = await Promise.all([readLiveNotices(), readResolvedLines(audience)]);
    if (!live.ok || !resolved.ok) throw new Error('getPlatformNoticesSubset: the platform notices could not be read');
    const facts = lazyFacts(organizationId);
    const nowMs = Date.now();
    const [platformNotices, platformIncidents] = await Promise.all([
        deliveredNotices(live.rows, audience, facts, nowMs),
        deliveredIncidents(resolved.rows, audience, facts, nowMs),
    ]);
    return { platformNotices, platformIncidents, platformNoticesStamp: noticesStampOf(live.rows, nowMs) };
}

// ── The heartbeat's stamp ─────────────────────────────────────────────────────────────────────

/**
 * A fingerprint of what the live set delivers at `nowMs` to any tenant audience: each such notice by id
 * and version. It moves when a notice is published, edited, taken down, resolved, deleted or expires, and
 * when a maintenance window closes — and for nothing else, so a tab that sees it move re-reads its own
 * projection. Never a count or a title.
 */
export function noticesStampOf(rows: readonly TenantNoticeRow[], nowMs: number): string {
    const versions = rows
        .filter((row) => noticeDeliversToTenant(row, 'members', null, nowMs) || noticeDeliversToTenant(row, 'clients', null, nowMs))
        .map((row) => `${row.id}:${row.updated_at ?? row.created_at ?? ''}`)
        .sort();
    return createHash('sha256').update(versions.join('\n')).digest('hex').slice(0, 16);
}

let lastKnownStamp: string | null = null;

/**
 * The heartbeat answer's `platform_notices_stamp` (types.ts HeartbeatAnswer): computed from the cached live
 * set, so a heartbeat costs at most one notices read per 30 s per process. A failed read answers the last
 * stamp this process knew — no change, so no tab re-reads into the failure — and null when it never knew one.
 */
export async function getPlatformNoticesStamp(nowMs: number = Date.now()): Promise<string | null> {
    const live = await readLiveNotices();
    if (!live.ok) return lastKnownStamp;
    lastKnownStamp = noticesStampOf(live.rows, nowMs);
    return lastKnownStamp;
}

/** Tests only: forget the last known stamp and every cached read. */
export function _resetTenantNoticesForTests(): void {
    lastKnownStamp = null;
    lastIncident = null;
    generation++;
    cache.invalidatePrefix('platform_notices:');
}
