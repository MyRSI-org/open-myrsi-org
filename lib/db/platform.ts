import { supabase } from './common.js';
import { isMissingRelationError } from './missingRelation.js';
import { cache, TTL } from '../cache.js';
import { log as baseLog } from '../log.js';
import { sanitizeAuditDetails } from '../auditSanitize.js';
import { securityAudit } from '../audit.js';
import { CRON_JOB_NAMES, CRON_JOBS, cronJobSpec, OVERDUE_TICKS } from '../cronJobs.js';
import { MAINTENANCE_HELD_JOBS_KEY, readStoredWindow, withinMs } from '../maintenanceWindow.js';
import { readsFailFast } from '../fastFailReads.js';
import type { Json } from '../database.types.js';
import type { SweepHealth, CronLeaseState, CronJobHealth, RosterCapHealth, TreasuryDriftList, TreasuryDriftRow } from './platformWire.js';
export type { PlatformOrgDirectoryRow, PlanEndedRow, SweepHealth, CronLeaseState, CronJobHealth, SystemHealth, RosterCapHealth, TreasuryDriftList, TreasuryDriftRow } from './platformWire.js';
import { broadcastToOrg } from './common.js';
// Direct import, never via the lib/db.js barrel.
import { notifyDriftRepaired, notifyDriftSeen } from './financeNotices.js';

const log = baseLog.child({ module: 'db.platform' });

// --- SETTINGS ---

// Platform-wide settings store. Known keys are typed for the call sites that
// read them (maintenance_*, force_logout_timestamp); the index signature keeps
// the dynamic key/value reduce below (and any future settings rows) type-safe.
export interface PlatformSettings {
    support_discord_url?: string;
    // Two PUBLIC help links the portal's Help view renders as cards — and hides when
    // unset. Both ride the unauth boot allowlist (PUBLIC_PLATFORM_SETTING_KEYS in
    // api/query.ts); the client runs each through sanitizePublicLinkUrl before it
    // becomes an href.
    docs_url?: string;
    self_host_url?: string;
    maintenance_mode?: boolean;
    maintenance_message?: string;
    maintenance_scope?: string;
    // When the current close began. Written ONLY by the operator's close and Open up: stamped
    // on the true edge if not already set, nulled on the false edge. ADMIN-ONLY — it is
    // deliberately absent from the public/tenant pickers in api/query.ts
    // (PUBLIC_PLATFORM_SETTING_KEYS / TENANT_PLATFORM_SETTING_KEYS); the operator Desk renders
    // "since <when>".
    maintenance_started_at?: string | null;
    // The one maintenance window (lib/maintenanceWindow.ts). Written only by
    // the operator's window actions; ADMIN-ONLY, absent from both pickers in api/query.ts (publicWindow is what leaves).
    maintenance_window?: unknown;
    // The daily jobs the last close held (CRON_JOBS names), written with Open up and claimed by the first minute after it
    // (lib/cronLock.ts catchUpHeldJobs). ADMIN-ONLY, absent from both pickers, one writer like the window.
    maintenance_held_jobs?: unknown;
    force_logout_timestamp?: string;
    // The portal session id platform:force_logout_all keeps: the operator who pressed it. Written with force_logout_timestamp in
    // one upsert (writeForceLogout); ADMIN-ONLY, absent from both pickers in api/query.ts.
    force_logout_keep_session?: string;
    signups_enabled?: boolean;
    signups_closed_message?: string;
    // Public News/Roadmap page visibility. Fail-closed (default false) — the real
    // gate is the server-side 404 in api/public.ts; these flags also drive the
    // landing-header nav links.
    news_enabled?: boolean;
    roadmap_enabled?: boolean;
    // The support-server channel a news post marked `announce_discord` is posted to by the
    // PLATFORM bot when it is published. A Discord snowflake; unset = announcements are refused
    // with a reason the editor can read. ADMIN-ONLY: absent from both public/tenant pickers in
    // api/query.ts (the allowlists), like maintenance_started_at.
    news_discord_channel_id?: string;
    [key: string]: unknown;
}

const PLATFORM_SETTINGS_DEFAULTS: PlatformSettings = {
    support_discord_url: 'https://discord.gg/myrsi',
    maintenance_mode: false,
    maintenance_message: '',
    // FAIL-CLOSED: onboarding is CLOSED by default. A missing platform_settings row
    // or a transient read error must not silently re-enable signups; the org:create
    // gate requires an explicit signups_enabled === true. Set the row true to reopen.
    signups_enabled: false,
    signups_closed_message: '',
    // FAIL-CLOSED: News/Roadmap are hidden until explicitly enabled, so content can
    // be built up as drafts before the pages go live.
    news_enabled: false,
    roadmap_enabled: false,
};

/**
 * The last known `force_logout_timestamp` (sign everybody out), kept beside the cache and never dropped: a read that fails must not
 * bring back the sessions it ended. Only this and the maintenance window below are remembered. Every other setting falls back to its
 * default, which is the closed one.
 */
let lastKnownWatermark: string | null = null;
/** The force sign-out's kept portal session, remembered with the watermark it belongs to (a degraded read must not refuse the operator). */
let lastKnownKeepSession: string | null = null;

/**
 * The maintenance window through a failed read, kept for the same reason as the watermark and on the same terms (these keys
 * only, never the blob). The defaults read as open, so a database that dropped mid-close would have opened the platform at
 * the moment the close exists for: while it moves. The mode, its scope and words and the window together are
 * one fact, "who is held and what they are told"; replaying part of it would narrow a platform-wide close to tenants or
 * show a held member nothing.
 *
 * A process that has never had a fresh read has nothing to keep and cannot tell, and it may have been restarted in the middle of a close
 * (a redeploy, a crash): until its first fresh read it HOLDS, platform-wide and with no words of its own. Reading open here would let a
 * write land mid-paste and start every sweep, for as long as the reads keep failing. So a boot on a
 * dead database shows the closed page until its first read answers.
 */
let lastKnownMaintenanceMode: unknown;
let lastKnownMaintenanceScope: unknown;
let lastKnownMaintenanceMessage: unknown;
let lastKnownWindow: unknown;
/** Set by this process's first fresh read and never cleared. A write alone does not set it: one key says nothing about the rest. */
let settingsReadFresh = false;
/**
 * Bumped when a write lands, so a read begun before it neither caches what it saw nor remembers it (the rule in
 * lib/db/tenantNotices.ts). Without this, a read in flight when Close now lands puts "open" back for 30 s, and in the last known values.
 */
let settingsGeneration = 0;

/** The kept keys, for the degraded blob. Only the ones that are set, so a healthy default stays the default. */
function lastKnownMaintenance(): Partial<PlatformSettings> {
    if (!settingsReadFresh) return { maintenance_mode: true, maintenance_scope: 'platform_wide' };
    return {
        ...(lastKnownMaintenanceMode === true ? { maintenance_mode: true } : {}),
        ...(lastKnownMaintenanceScope !== undefined ? { maintenance_scope: lastKnownMaintenanceScope as string } : {}),
        ...(lastKnownMaintenanceMessage !== undefined ? { maintenance_message: lastKnownMaintenanceMessage as string } : {}),
        ...(lastKnownWindow ? { maintenance_window: lastKnownWindow } : {}),
    };
}

/** What this process last knew of the window, for an answer that cannot wait on the read (/api/status). Never throws, never reads. */
export function lastKnownMaintenanceSettings(): Partial<PlatformSettings> {
    return lastKnownMaintenance();
}

/** The force sign-out's mark as this process last knew it, for an answer that cannot wait on the read (the request allowance). Never reads. */
export function lastKnownForceLogout(): string | null {
    return lastKnownWatermark;
}

/** Remember one key's last value. Called on a fresh read (every key) and on a write (write-through, as the watermark is). */
function rememberMaintenanceKey(key: string, value: unknown): void {
    if (key === 'maintenance_mode') lastKnownMaintenanceMode = value;
    else if (key === 'maintenance_scope') lastKnownMaintenanceScope = value;
    else if (key === 'maintenance_message') lastKnownMaintenanceMessage = value;
    else if (key === 'maintenance_window') lastKnownWindow = value;
}

/**
 * Whether this process has ever seen platform_settings exist — a successful read OR a
 * successful write. It is what separates "pre-migration deployment, there is genuinely
 * no watermark" from "a live system's relation answered 404"; see the error branch in
 * readPlatformSettings, where the two need opposite treatment.
 */
let platformSettingsTableSeen = false;

/** One degradation audit per episode, reset by the next successful read. */
let degradedEpisodeAudited = false;

/** How the blob a caller is holding was obtained. */
export type SettingsOrigin =
    /** Freshly read, or served from a live TTL cache entry seeded by a fresh read. */
    | 'fresh'
    /** The relation has never existed for this process — a pre-migration deployment. Benign: there is no watermark. */
    | 'table-absent'
    /** The read FAILED. The defaults, plus the last known watermark if this process has one. */
    | 'degraded';

const SETTINGS_READ_BOUND_MS = 3_000;

type SettingsRead = { settings: PlatformSettings; origin: SettingsOrigin };

/**
 * The one read in flight per settings generation and read kind (single flight). Every request in the platform asks here, so on a
 * miss (the 30 s TTL past, or a write's invalidate) the callers that arrive while the read is out share its answer instead of
 * each sending its own. Keyed on the generation, so a caller after a write never joins a read begun before it (that read caches
 * nothing and answers only those who joined it), and on readsFailFast() (lib/fastFailReads.ts), so a fail-fast scope (the boot,
 * the sign-in check, the job locks) never waits on a read that retries, nor a retrying caller on one that does not. Cleared when
 * it settles: nothing is held past the answer, and the TTL, the degraded path and the write-through are as they were.
 */
const settingsReadsInFlight = new Map<string, Promise<SettingsRead>>();

/** Test only: forget the reads in flight, so a test's hung read (its fake clock gone with it) is joined by no later test. */
export function _forgetSettingsReadsInFlight(): void {
    settingsReadsInFlight.clear();
}

/** The key a caller may join a read under: the same generation and the same retry rule. */
function settingsFlightKey(): string {
    return `${settingsGeneration}:${readsFailFast() ? 'fast' : 'retry'}`;
}

async function readPlatformSettings(opts: { join?: boolean } = {}): Promise<SettingsRead> {
    const cached = cache.get<PlatformSettings>('platform_settings');
    if (cached) return { settings: cached, origin: 'fresh' };

    const key = settingsFlightKey();
    const running = opts.join === false ? undefined : settingsReadsInFlight.get(key);
    if (running) return await running;
    const read = readPlatformSettingsNow();
    // The uncached read (a write about to overwrite what it read) asks the database itself and is joined by nobody.
    if (opts.join === false) return await read;
    settingsReadsInFlight.set(key, read);
    try {
        return await read;
    } finally {
        if (settingsReadsInFlight.get(key) === read) settingsReadsInFlight.delete(key);
    }
}

async function readPlatformSettingsNow(): Promise<SettingsRead> {
    const startedAt = settingsGeneration;
    try {
        // Bounded: undici waits minutes on a database that has stopped answering, and every request in the platform asks
        // here. A read that takes too long is a failed read: the last known watermark and window serve.
        const { data, error } = await withinMs(supabase.from('platform_settings').select('key, value'), SETTINGS_READ_BOUND_MS);

        if (error) {
            // No such table. On a process that has never seen it the defaults are the truth. Once it has been seen, the same code means
            // that the API's picture of the database is being reloaded: that is a failed read, and the kept values serve. A restarted
            // process cannot tell the two apart, so its settings hold everybody out (lastKnownMaintenance).
            if (isMissingRelationError(error) && !platformSettingsTableSeen) {
                log.warn('platform_settings table missing, using defaults', { code: error.code });
                return { settings: { ...PLATFORM_SETTINGS_DEFAULTS, ...lastKnownMaintenance() }, origin: 'table-absent' };
            }
            throw error;
        }

        const settings = (data || []).reduce((acc, curr) => {
            acc[curr.key] = curr.value;
            return acc;
        }, { ...PLATFORM_SETTINGS_DEFAULTS });

        // A write landed while this read was out: it answers its own caller, and that is all. The next read sees the write.
        if (startedAt !== settingsGeneration) return { settings, origin: 'fresh' };

        cache.set('platform_settings', settings, TTL.PLATFORM_SETTINGS);
        settingsReadFresh = true;
        platformSettingsTableSeen = true;
        // Assigned unconditionally, INCLUDING null: a watermark the operator has cleared
        // must stop being replayed by the next degraded read.
        lastKnownWatermark = typeof settings.force_logout_timestamp === 'string' ? settings.force_logout_timestamp : null;
        lastKnownKeepSession = typeof settings.force_logout_keep_session === 'string' ? settings.force_logout_keep_session : null;
        // The same, INCLUDING an absent key: a close the operator has ended must stop being replayed.
        for (const key of ['maintenance_mode', 'maintenance_scope', 'maintenance_message', 'maintenance_window']) {
            rememberMaintenanceKey(key, settings[key]);
        }
        // Only a hand edit can get here (the one writer validates): say so, it reads as no window.
        if (settings.maintenance_window && !readStoredWindow(settings.maintenance_window)) {
            log.error('platform_settings.maintenance_window cannot be read: it counts as no window');
        }
        degradedEpisodeAudited = false;
        return { settings, origin: 'fresh' };
    } catch (e) {
        // DEGRADED. The documented defaults for every other key — fail-closed on purpose —
        // PLUS the last known watermark, so a revocation already in force is not dropped on
        // the floor. The watermark rides in the returned blob (not only in
        // getSessionRevocationWatermark's return value) because two security paths read it
        // off an already-fetched settings object; see that function's comment.
        // The last known maintenance window rides the same way: a close stays a close (see lastKnownMaintenance).
        const settings: PlatformSettings = {
            ...PLATFORM_SETTINGS_DEFAULTS,
            ...(lastKnownWatermark ? { force_logout_timestamp: lastKnownWatermark } : {}),
            ...(lastKnownWatermark && lastKnownKeepSession ? { force_logout_keep_session: lastKnownKeepSession } : {}),
            ...lastKnownMaintenance(),
        };
        log.error('fetch platform settings failed', { err: e, watermarkServed: !!lastKnownWatermark, closeServed: settings.maintenance_mode === true || !!settings.maintenance_window });
        // Audit ONCE per degradation episode, not per read. Every authenticated request
        // takes this path while the table is unreadable, so a per-call record would bury
        // the security_events table under thousands of copies of one incident — and an
        // audit trail nobody can read is the same problem as no audit trail. Reset on
        // the next successful read above, so a later episode records again.
        //
        // INHERENT LIMIT, stated rather than engineered around: securityAudit's durable
        // mirror inserts into security_events — Postgres, which is exactly what is failing
        // here. During a total outage that insert is dropped (best-effort by contract) and
        // the surviving signal is the log emit, which always runs. So the log line above
        // and this record's log emit are what an incident review will actually have.
        if (!degradedEpisodeAudited) {
            degradedEpisodeAudited = true;
            securityAudit({
                event: 'platform.settings.read_degraded',
                // 'degraded' matches lib/cronLock.ts, the codebase's other instrumented
                // fail-open, so the two are pivotable as one class.
                outcome: 'degraded',
                // The part that matters for security: whether the force-logout watermark
                // survived. false === the revocation check is currently enforcing nothing.
                revocationWatermarkServed: lastKnownWatermark !== null,
            });
        }
        return { settings, origin: 'degraded' };
    }
}

export async function getPlatformSettings(): Promise<PlatformSettings> {
    return (await readPlatformSettings()).settings;
}

/**
 * The settings blob PLUS how it was obtained — for the one caller that must not treat a
 * defaults blob as config: the admin Settings editor.
 *
 * Every failure path in readPlatformSettings serves PLATFORM_SETTINGS_DEFAULTS, and those
 * defaults carry REAL-LOOKING VALUES for six of the nine keys the editor writes
 * (support_discord_url, maintenance_mode, maintenance_message, signups_enabled,
 * signups_closed_message, plus maintenance_scope via the form's own fallback). A form
 * seeded from that blob is indistinguishable, key by key, from one seeded by a healthy
 * read — so "did we get any keys at all?" cannot be the guard, and the editor has to be
 * told the provenance instead. `'table-absent'` stays a distinct origin (it is benign for
 * the WATERMARK — a pre-migration deployment genuinely has none) but the editor treats it
 * exactly like 'degraded': the same PGRST205 that means "never migrated" on a fresh
 * process also means "schema cache fault" on a restarted live one, and only a 'fresh'
 * read is a blob that may be written back. The first-Save-creates-the-rows story the
 * old exemption served cannot happen anyway — the upsert fails while the relation is
 * absent, and a reload after the migration is 'fresh'.
 */
export async function getPlatformSettingsWithOrigin(): Promise<{ settings: PlatformSettings; origin: SettingsOrigin }> {
    return await readPlatformSettings();
}

/**
 * When everybody was last signed out, for the paths that enforce it. Read it here and not from the settings: `degraded` says that the
 * value could not be read fresh. It does not refuse anybody, because one failed read would then lock everybody out, and the last known
 * value covers it; readPlatformSettings writes a security record each time, so it is never silent.
 */
export async function getSessionRevocationWatermark(): Promise<{ timestamp: string | null; keepSession: string | null; degraded: boolean }> {
    const { settings, origin } = await readPlatformSettings();
    // The record is written by readPlatformSettings, so the two paths that already hold the settings are covered as well.
    const keep = settings?.force_logout_keep_session;
    return { timestamp: settings?.force_logout_timestamp ?? null, keepSession: typeof keep === 'string' && keep ? keep : null, degraded: origin === 'degraded' };
}

/**
 * The force sign-out's write: the watermark and the portal session it keeps (the caller's `sid`, or '' to keep none), in ONE
 * upsert, so no read can see the new watermark without its keep and refuse the operator who pressed it. THROWS when the write
 * did not land.
 */
export async function writeForceLogout(timestamp: string, keepSession: string | null): Promise<{ success: true }> {
    const keep = keepSession ?? '';
    try {
        const { error } = await supabase.from('platform_settings').upsert([
            { key: 'force_logout_timestamp', value: timestamp },
            { key: 'force_logout_keep_session', value: keep },
        ]);
        if (error) throw error;
    } catch (e) {
        log.error('platform setting write failed', { key: 'force_logout_timestamp', err: e });
        throw new Error('Setting "force_logout_timestamp" was not saved.', { cause: e });
    }
    settingsGeneration++;
    cache.invalidate('platform_settings');
    platformSettingsTableSeen = true;
    lastKnownWatermark = timestamp;
    lastKnownKeepSession = keep || null;
    return { success: true };
}

/**
 * Upsert ONE platform setting. THROWS when the write did not land.
 *
 * A caller that did nothing with a returned failure would tell its reader "saved". The words name the setting and nothing of the
 * database; the cause and its code are in the log.
 */
export async function updatePlatformSetting(key: string, value: Json): Promise<{ success: true }> {
    const label = String(key).slice(0, 64);
    try {
        const { error } = await supabase.from('platform_settings').upsert({ key, value });
        if (error) throw error;
    } catch (e) {
        log.error('platform setting write failed', { key: label, err: e });
        // `cause` keeps the Postgrest chain for anything reading the error object; the
        // MESSAGE stays caller-authored, and that is the half that reaches the admin.
        throw new Error(`Setting "${label}" was not saved.`, { cause: e });
    }
    settingsGeneration++;
    cache.invalidate('platform_settings');
    // A successful write proves the relation exists — which is what the absent-table
    // branch in readPlatformSettings keys off.
    platformSettingsTableSeen = true;
    // Remembered at once: the very next read may be the one that fails.
    if (key === 'force_logout_timestamp') lastKnownWatermark = typeof value === 'string' ? value : null;
    if (key === 'force_logout_keep_session') lastKnownKeepSession = typeof value === 'string' && value ? value : null;
    // The same for a close: "Close now" and then the read that fails.
    rememberMaintenanceKey(key, value);
    return { success: true };
}

/**
 * The real read, past the cache, for a write that is about to overwrite what it read (a 30 s old blob says nothing about what
 * another tab just saved). A failed read still reports `degraded`, and the caller refuses.
 */
export async function readPlatformSettingsUncached(): Promise<{ settings: PlatformSettings; origin: SettingsOrigin }> {
    cache.invalidate('platform_settings');
    return await readPlatformSettings({ join: false });
}

/**
 * Several settings keys in ONE statement, all landing or none: the operator's window acts move the mode, the window and the stamp
 * together, and a close half written is the state this exists to rule out. Throws when it does not land.
 */
export async function writePlatformSettingsTogether(entries: Record<string, Json>): Promise<void> {
    const rows = Object.entries(entries).map(([key, value]) => ({ key, value }));
    try {
        const { error } = await supabase.from('platform_settings').upsert(rows);
        if (error) throw error;
    } catch (e) {
        log.error('platform settings write failed', { keys: rows.map((r) => r.key), err: e });
        throw new Error('The change was not saved.', { cause: e });
    }
    settingsGeneration++;
    cache.invalidate('platform_settings');
    platformSettingsTableSeen = true;
    for (const { key, value } of rows) rememberMaintenanceKey(key, value);
}

/**
 * The daily jobs the last close held, claimed by DELETE ... RETURNING: two replicas tick at once, and only the run whose delete returned
 * the row has them (the sweeps' claim-first rule). A failed claim is empty, and the next minute asks again.
 */
export async function claimHeldJobs(): Promise<string[]> {
    try {
        const { data, error } = await supabase.from('platform_settings').delete().eq('key', MAINTENANCE_HELD_JOBS_KEY).select('value');
        if (error) throw error;
        settingsGeneration++;
        cache.invalidate('platform_settings');
        const value = data?.[0]?.value;
        return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
    } catch (e) {
        log.warn('the jobs a close held could not be claimed: the next minute asks again', { err: e });
        return [];
    }
}

// --- SECURITY EVENTS (durable mirror of lib/audit.ts securityAudit) ---
// Registered as the securityAudit sink at server startup. BEST-EFFORT: an insert
// failure never propagates (securityAudit must not break the audited path). Two
// guards keep capture from becoming a write-amplification attack:
//   * dedup: identical (event, actor, ip) within SEC_DEDUP_MS collapses to one row
//     (a revoked token hammering the API → one row/minute, not one row/request), and
//     the row says how many more it stood for (details.repeated, written as its minute
//     ends): a walk through a hundred ids is one row and the number;
//   * a hard per-window backstop (SEC_WINDOW_MAX) drops excess in pathological bursts.
// A blackholed IP also short-circuits BEFORE reaching here (server.ts 404s it).

const SEC_DEDUP_MS = 60_000;
const SEC_WINDOW_MS = 60_000;
// SEPARATE per-priority budgets: a flood of cheap UNAUTHENTICATED noise
// (portal.auth.failed, which 401s and never trips the 404-keyed blackhole) must not
// be able to starve the high-value detector/abuse signals the suspect tooling reads.
const SEC_WINDOW_MAX_LOW = 200;
const SEC_WINDOW_MAX_HIGH = 500;
const HIGH_VALUE_EVENTS = new Set(['authz.platform_admin.denied', 'authz.role_escalation.denied', 'abuse.ip.blackholed']);
// The cut writes one row per member it takes off a net, so one role edit can write hundreds in a minute. Its own budget, so
// it never spends the one every denial needs (and a denial flood never hides who was cut).
const SEC_WINDOW_MAX_CUT = 200;
const isCutEvent = (event: string): boolean => event.startsWith('comms.cut.');
// A reach into another org has its own budget too. It is what an id walk writes, and the low budget is the one anyone
// without a session can spend (portal.auth.failed, auth.token.invalid).
const SEC_WINDOW_MAX_CROSS_ORG = 300;
const isCrossOrgEvent = (event: string): boolean => event.startsWith('authz.cross_org.');
/** The row each (event, actor, ip) wrote in its minute, and the ones after it. `row` is null until the insert has answered. */
interface SecSeen { at: number; repeated: number; row: { id: number; details: Record<string, unknown> | null } | null; timer: ReturnType<typeof setTimeout> | null }
const secDedup = new Map<string, SecSeen>();
let secWindowStart = 0;
let secLowCount = 0;
let secHighCount = 0;
let secCutCount = 0;
let secCrossOrgCount = 0;

/** Its minute is over: the row says how many more it stood for. Best-effort, as every write here. */
async function closeSecRow(key: string, seen: SecSeen): Promise<void> {
    if (secDedup.get(key) === seen) secDedup.delete(key);
    if (seen.repeated === 0 || !seen.row) return;
    try {
        const { error } = await supabase.from('security_events').update({ details: { ...(seen.row.details ?? {}), repeated: seen.repeated } as Json }).eq('id', seen.row.id);
        if (error) log.warn('a security event\'s count was not written', { code: error.code, repeated: seen.repeated });
    } catch (e) {
        log.warn('a security event\'s count was not written', { err: e, repeated: seen.repeated });
    }
}

/** Test only: a process that has just started. */
export function _resetSecurityEventDedup(): void {
    for (const s of secDedup.values()) if (s.timer) clearTimeout(s.timer);
    secDedup.clear();
    secWindowStart = secLowCount = secHighCount = secCutCount = secCrossOrgCount = 0;
}

export async function persistSecurityEvent(fields: {
    event: string; outcome?: string | null; actorUserId?: string | number | null;
    actorIp?: string | null; ipSource?: string | null; action?: string | null;
    organizationId?: string | null; details?: unknown; [key: string]: unknown;
}): Promise<void> {
    try {
        const now = Date.now();
        const key = `${fields.event}|${fields.actorUserId ?? ''}|${fields.actorIp ?? ''}`;
        const last = secDedup.get(key);
        if (last && now - last.at < SEC_DEDUP_MS) {
            last.repeated++;
            if (!last.timer) {
                last.timer = setTimeout(() => { void closeSecRow(key, last); }, SEC_DEDUP_MS - (now - last.at));
                last.timer.unref?.();
            }
            return;
        }
        if (now - secWindowStart > SEC_WINDOW_MS) { secWindowStart = now; secLowCount = 0; secHighCount = 0; secCutCount = 0; secCrossOrgCount = 0; }
        if (HIGH_VALUE_EVENTS.has(fields.event)) { if (secHighCount >= SEC_WINDOW_MAX_HIGH) return; secHighCount++; }
        else if (isCutEvent(String(fields.event))) { if (secCutCount >= SEC_WINDOW_MAX_CUT) return; secCutCount++; }
        else if (isCrossOrgEvent(String(fields.event))) { if (secCrossOrgCount >= SEC_WINDOW_MAX_CROSS_ORG) return; secCrossOrgCount++; }
        else { if (secLowCount >= SEC_WINDOW_MAX_LOW) return; secLowCount++; }
        const seen: SecSeen = { at: now, repeated: 0, row: null, timer: null };
        secDedup.set(key, seen);
        // Bound memory: the minutes that are over (the budgets bound what a minute can add).
        if (secDedup.size > 5000) for (const [k, s] of secDedup) if (now - s.at >= SEC_DEDUP_MS && !s.timer) secDedup.delete(k);

        const { event, outcome, actorUserId, actorIp, ipSource, action, organizationId, details: inlineDetails, ...extra } = fields;
        // Merge a pre-formed details object (e.g. the blackhole trip) with stray extras,
        // then run BOTH through the SHARED redaction/cap so no secret/PII and no oversized
        // blob lands in the admin-readable table (same contract as platform_audit_log).
        const merged = { ...(inlineDetails && typeof inlineDetails === 'object' ? inlineDetails as Record<string, unknown> : {}), ...extra };
        const details = sanitizeAuditDetails(merged) as Json | null;
        const { data: row, error } = await supabase.from('security_events').insert({
            // Bound every attacker-influenceable string — the unauthenticated failed-auth
            // path forwards raw req.body.action, so cap it (capture must not become a
            // storage-growth attack even under the row-count budget).
            event: String(event).slice(0, 160),
            outcome: outcome ?? null,
            actor_user_id: actorUserId != null ? String(actorUserId).slice(0, 64) : null,
            actor_ip: actorIp != null ? String(actorIp).slice(0, 64) : null,
            ip_source: ipSource ?? null,
            action: action != null ? String(action).slice(0, 120) : null,
            organization_id: organizationId ?? null,
            details,
        }).select('id').maybeSingle();
        if (row) seen.row = { id: row.id, details: details as Record<string, unknown> | null };
        if (error && error.code !== '42P01') {
            log.warn('persistSecurityEvent insert failed', { event: String(event).slice(0, 160), code: error.code });
        }
    } catch (e) {
        log.warn('persistSecurityEvent threw', { err: e });
    }
}

// --- RETENTION SWEEPS — bound the durable tables (cron) ---

/** Delete security_events older than `days` (default 90) to bound the threat-intel
 *  table. Returns the count removed (best-effort). */
export async function pruneSecurityEvents(days = 90): Promise<number> {
    try {
        const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
        const { data, error } = await supabase.from('security_events').delete().lt('ts', cutoff).select('id');
        if (error) { if (error.code !== '42P01') log.warn('pruneSecurityEvents failed', { code: error.code }); return 0; }
        return (data || []).length;
    } catch (e) { log.warn('pruneSecurityEvents threw', { err: e }); return 0; }
}

// ALLOWLIST of audit actions safe to prune — low-value config/tier/note/export rows.
// Anything NOT listed (deletes, suspends, revokes, force-logout, setup-code mints,
// provisioning, reencrypt, moderation, AND any future action) is RETAINED forever.
// Fail-safe by construction: a new destructive action defaults to retained.
//
// THE INVERSION THIS FIXES: the list was `platform:`-only, so the rows a PLATFORM ADMIN
// writes — a handful a day, from one account — pruned at 365 days, while the rows a
// CUSTOMER drives through the dispatcher's backstop were retained forever. That is
// backwards on both axes: customer-driven rows are the high-volume half AND the low-value
// half. The org:* entries below are all "opened a Stripe surface" / "paged an export"
// events: navigational, not decisions.
//
// The org:* actions that are NOT here are absent on purpose — org:delete, org:update_slug,
// org:update_setting (it overwrites a customer's bot token), org:set_member_role,
// org:lift_ban, org:repair_structure, every org:transfer_* and customer:delete_account are
// ownership, privilege or credential events and stay forever. Bounding their VOLUME is the
// rate limiter's job (portalOrgMutationLimiter), not retention's.
const PRUNABLE_AUDIT_ACTIONS = [
    'platform:set_org_tier', 'platform:clear_org_tier_override',
    'platform:bulk_set_tier', 'platform:bulk_clear_override',
    'platform:update_setting', 'platform:set_admin_note',
    'platform:export_customers', 'platform:export_audit_log',
    // Customer-driven, navigational: a Stripe hosted page was opened, or an export was
    // paged. The export_begin that authorised the paging is NOT here.
    'org:create_checkout_session', 'org:create_billing_portal_session',
    'org:get_billing_history', 'org:export_page',
];

/** Prune ONLY allowlisted low-value audit rows older than `days`. Destructive /
 *  security-significant history is never pruned (legal/forensic record). */
export async function prunePlatformAuditLog(days = 365): Promise<number> {
    try {
        const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
        const { data, error } = await supabase.from('platform_audit_log')
            .delete()
            .lt('ts', cutoff)
            .in('action', PRUNABLE_AUDIT_ACTIONS)
            .select('id');
        if (error) { if (error.code !== '42P01') log.warn('prunePlatformAuditLog failed', { code: error.code }); return 0; }
        return (data || []).length;
    } catch (e) { log.warn('prunePlatformAuditLog threw', { err: e }); return 0; }
}

// --- OFFICIAL DISCORD CROSS-REFERENCE (the operator) --- Maps platform customers to
// their Discord identity (captured by Supabase at Discord OAuth sign-in) and to
// who is actually in the official MyRSI.org guild, so a platform admin can spot
// rogue / unlinked Discord members. Platform-admin gated.

// The extractor lives in lib/discordIdentity.ts (import-free, so the portal's sign-in and doors read the same Discord id
// without loading this module); re-exported here for its readers.
export { extractDiscordIdentity, type CustomerDiscordIdentity } from '../discordIdentity.js';

// --- ONLYCITIZENS FEED (platform-wide easter-egg meme feed) ---

export interface OnlyCitizensFeedItem {
    id: string;
    image_url: string;
    caption: string | null;
    credit: string | null;
    display_order: number;
    is_active: boolean;
    created_at: string;
    updated_at: string;
}

// Public viewer read — active items only, ordered for display. Cached briefly.
export async function getOnlyCitizensFeed(): Promise<OnlyCitizensFeedItem[]> {
    const cached = cache.get<OnlyCitizensFeedItem[]>('onlycitizens_feed');
    if (cached) return cached;

    try {
        const { data, error } = await supabase.from('platform_onlycitizens_feed')
            .select('id, image_url, caption, credit, display_order, is_active, created_at, updated_at')
            .eq('is_active', true)
            .order('display_order', { ascending: true })
            .order('created_at', { ascending: false })
            .limit(200);
        if (error) {
            if (error.code === '42P01') return []; // Table missing
            throw error;
        }
        const items = data || [];
        cache.set('onlycitizens_feed', items, TTL.ONLYCITIZENS_FEED);
        return items;
    } catch (e) {
        log.warn('get onlycitizens feed failed', { err: e });
        return [];
    }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

export interface SystemHealthFacts {
    db: { ok: boolean; latencyMs: number };
    /** null = the read FAILED (unknown); [] = read fine, no leases. The two must never merge. */
    cron: Array<{ job_name: string; locked_at: string; locked_until: string; updated_at: string; worker_id: string }> | null;
    /** { row: null } = read fine, no events yet; `null` = the read FAILED. */
    stripe: { row: { processed_at: string; event_type: string } | null } | null;
    env: { discordBotToken: boolean; secretsEncryptionKey: boolean; exportSealKey: boolean };
    deployId: string;
    nowMs: number;
    /** Seconds this process has been up — the only clock a job with NO lease row yet can be judged against. */
    uptimeSeconds: number;
    /** `null` = a read FAILED (unknown). No row and no org id is ever read into it. */
    sweeps: SweepHealth | null;
    /** The orgs past ROSTER_ALERT_AT, exactly counted. `null` = a count FAILED or ran past its budget (unknown). */
    roster: RosterCapHealth | null;
    /** Treasury accounts in drift, an exact head count. `null` = the count FAILED (unknown). */
    treasuryDrift: number | null;
}

/** A count off the wire is a non-negative integer, or the whole sweeps fact is unknown. */
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/**
 * Every scheduled job in schedule order (rows for jobs the scheduler does not know follow,
 * in read order — a retired job's row lingers; say so rather than hide it), each decoded
 * per CronLeaseState. Pure; `nowMs` and `uptimeSeconds` are the caller's.
 */
export function projectCronHealth(rows: NonNullable<SystemHealthFacts['cron']>, nowMs: number, uptimeSeconds: number): CronJobHealth[] {
    const byName = new Map(rows.map((r) => [r.job_name, r] as const));
    const overdueMs = (intervalSeconds: number) => OVERDUE_TICKS * intervalSeconds * 1000;

    const decodeRow = (r: NonNullable<SystemHealthFacts['cron']>[number]): CronJobHealth => {
        const spec = cronJobSpec(r.job_name);
        const lastRun = Date.parse(r.locked_at);
        const until = Date.parse(r.locked_until);
        const updated = Date.parse(r.updated_at);
        // Both timestamps come from one now() in release_cron_lock, so a released lease has
        // them EQUAL; an acquire puts locked_until a whole hold above updated_at. A row with
        // an unparseable timestamp is not a healthy release — fall through to the expiry test.
        const released = Number.isFinite(until) && Number.isFinite(updated) && until <= updated;
        const state: CronLeaseState = released ? 'released' : Number.isFinite(until) && until > nowMs ? 'running' : 'unreleased';
        return {
            jobName: r.job_name,
            label: spec?.label ?? r.job_name,
            lastRunAt: r.locked_at,
            cadenceSeconds: spec?.intervalSeconds ?? null,
            state,
            // A job we know the cadence of is overdue when its last acquisition is too far
            // back (an unparseable one reads as overdue: it cannot be shown to be recent). A
            // job we do not know cannot be judged, so it is never overdue.
            overdue: spec !== null && (!Number.isFinite(lastRun) || nowMs - lastRun > overdueMs(spec.intervalSeconds)),
        };
    };

    const scheduled: CronJobHealth[] = CRON_JOB_NAMES.map((name) => {
        const row = byName.get(name);
        if (row) return decodeRow(row);
        const spec = CRON_JOBS[name];
        return {
            jobName: name,
            label: spec.label,
            lastRunAt: null,
            cadenceSeconds: spec.intervalSeconds,
            state: 'never',
            // No row from ANY replica within the window since this process came up: if a
            // replica had run it there would be a row. A non-finite uptime cannot convict.
            overdue: Number.isFinite(uptimeSeconds) && uptimeSeconds * 1000 > overdueMs(spec.intervalSeconds),
        };
    });
    const unknown = rows.filter((r) => cronJobSpec(r.job_name) === null).map(decodeRow);
    return [...scheduled, ...unknown];
}

// ============================================================================
// MASTER CONTROL — treasury drift
// ============================================================================
// The nightly check (lib/db/sweeps/financeDrift.ts) stamps an account whose stored balance is not its booked sum. 041's
// finance_recompute_balance sets the stored balance to the booked sum, on the two figures the operator saw (else it
// answers `changed` and writes nothing), and clears the stamps. Nothing here writes the ledger. Behind
// assertPlatformAdmin; never a tenant path.

/** At most this many accounts in drift per list read (oldest first); the exact total rides with it. */
export const TREASURY_DRIFT_LIST_CAP = 200;

const TREASURY_DRIFT_UNREADABLE = 'Couldn\'t load treasury drift. Try again.';
const isMoney = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** the operator's drift list: the oldest TREASURY_DRIFT_LIST_CAP accounts in drift, with the exact total. Throws in words on failure. */
export async function listTreasuryDrift(): Promise<TreasuryDriftList> {
    const { data, count, error } = await supabase.from('treasury_accounts')
        .select('id, organization_id, name, drift_cached, drift_computed, drift_seen_at', { count: 'exact' })
        .not('drift_seen_at', 'is', null)
        .order('drift_seen_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(TREASURY_DRIFT_LIST_CAP);
    if (error || !isCount(count)) {
        log.warn('treasury drift list: read failed', { code: error?.code ?? 'count' });
        throw new Error(TREASURY_DRIFT_UNREADABLE);
    }
    const accounts = (data ?? []) as Array<{ id: unknown; organization_id: unknown; name: unknown; drift_cached: unknown; drift_computed: unknown; drift_seen_at: unknown }>;
    const orgIds = [...new Set(accounts.map((a) => a.organization_id).filter((id): id is string => typeof id === 'string'))];
    const orgs = new Map<string, { name: string | null; slug: string | null }>();
    if (orgIds.length > 0) {
        const { data: orgRows, error: orgError } = await supabase.from('organizations').select('id, name, slug')
            .in('id', orgIds).order('id', { ascending: true }).limit(orgIds.length);
        if (orgError) {
            log.warn('treasury drift list: org names read failed', { code: orgError.code });
            throw new Error(TREASURY_DRIFT_UNREADABLE);
        }
        for (const o of (orgRows ?? []) as Array<{ id: string; name: string | null; slug: string | null }>) orgs.set(o.id, { name: o.name ?? null, slug: o.slug ?? null });
    }
    const rows: TreasuryDriftRow[] = [];
    for (const a of accounts) {
        if (typeof a.id !== 'number' || typeof a.organization_id !== 'string' || !isMoney(a.drift_cached) || !isMoney(a.drift_computed) || typeof a.drift_seen_at !== 'string') {
            log.warn('treasury drift list: a row was not the shape 041 holds');
            throw new Error(TREASURY_DRIFT_UNREADABLE);
        }
        const org = orgs.get(a.organization_id);
        rows.push({
            organizationId: a.organization_id, orgName: org?.name ?? null, orgSlug: org?.slug ?? null,
            accountId: a.id, accountName: typeof a.name === 'string' ? a.name : '',
            cached: a.drift_cached, computed: a.drift_computed, delta: a.drift_computed - a.drift_cached, seenAt: a.drift_seen_at,
        });
    }
    return { rows, total: count };
}

/** The recompute's refusals, in words. */
export const TREASURY_RECOMPUTE_WORDS = {
    refused: 'Name the organization, the account and the two figures shown.',
    missing: 'That account is no longer there.',
    failed: 'The balance could not be recomputed. Try again.',
} as const;

const moneyWords = (n: number) => n.toLocaleString('en-US');
/** The `changed` refusal, carrying the two figures as they stand now (the account was checked again, so the list shows them too). */
export const treasuryRecomputeChangedWords = (cached: number, computed: number) =>
    `This balance or its ledger moved since the list was read. It now stores ${moneyWords(cached)} against a ledger of ${moneyWords(computed)}. Check these figures and recompute again.`;

/** 041's finance_drift_check page of exactly this one account: its fault's two figures, `agrees`, or null when it is not that. */
function readOneAccountCheck(data: unknown, accountId: number): { agrees: true } | { agrees: false; cached: number; computed: number; newlySeen: boolean } | null {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const d = data as { last_id?: unknown; checked?: unknown; faults?: unknown };
    if (d.last_id !== accountId || d.checked !== 1 || !Array.isArray(d.faults)) return null;
    if (d.faults.length === 0) return { agrees: true };
    const f = d.faults[0] as { account_id?: unknown; cached?: unknown; computed?: unknown; newly_seen?: unknown } | null;
    if (d.faults.length !== 1 || !f || f.account_id !== accountId || !isMoney(f.cached) || !isMoney(f.computed) || typeof f.newly_seen !== 'boolean') return null;
    return { agrees: false, cached: f.cached, computed: f.computed, newlySeen: f.newly_seen };
}

/**
 * A platform operator's repair of one account in drift, on the stored balance and booked sum they were shown.
 * `recomputed`: the stored balance is now the booked sum, the stamps cleared, the treasurers told, and the org's
 * finances:account_update and finances:checks_update sent (ids only). `agrees`: the two already match (a stale fault
 * cleared), finances:checks_update only. Moved since the list was read: that one account is checked again by
 * finance_drift_check (stamps only, under its lock), so the list shows the figures as they stand; still in drift, refused
 * in words carrying them (a fault that check newly claims is told, as the nightly check tells it); agreeing now, its flag
 * is cleared and the answer is `agrees`. Anything else refused in words, nothing written.
 */
export async function recomputeTreasuryBalance(organizationId: string, accountId: unknown, cached: unknown, computed: unknown): Promise<{ outcome: 'recomputed' | 'agrees' }> {
    if (!organizationId) throw new Error('recomputeTreasuryBalance: organizationId is required');
    if (!isUuid(organizationId) || !isMoney(accountId) || accountId <= 0 || !isMoney(cached) || !isMoney(computed)) {
        throw new Error(TREASURY_RECOMPUTE_WORDS.refused);
    }
    const { data, error } = await supabase.rpc('finance_recompute_balance', { p_org: organizationId, p_account: accountId, p_cached: cached, p_computed: computed });
    if (error) {
        log.warn('treasury recompute failed', { organizationId, accountId, code: error.code });
        throw new Error(TREASURY_RECOMPUTE_WORDS.failed);
    }
    if (data === 'recomputed') {
        void broadcastToOrg(organizationId, 'finances:account_update', { accountId });
        void broadcastToOrg(organizationId, 'finances:checks_update', { accountId });
        try {
            await notifyDriftRepaired(organizationId, accountId);
        } catch (e) {
            log.warn('treasury recompute: the treasurers could not be told', { organizationId, accountId, kind: e instanceof Error ? e.name : typeof e });
        }
        return { outcome: 'recomputed' };
    }
    if (data === 'agrees') {
        void broadcastToOrg(organizationId, 'finances:checks_update', { accountId });
        return { outcome: 'agrees' };
    }
    if (data === 'changed') {
        // The list's figures are the last check's stamps: check this one account again so they are the figures now.
        const { data: page, error: checkError } = await supabase.rpc('finance_drift_check', { p_org: organizationId, p_after: accountId - 1, p_limit: 1 });
        const now = checkError ? null : readOneAccountCheck(page, accountId);
        if (!now) {
            log.warn('treasury recompute: the account could not be checked again', { organizationId, accountId, code: checkError?.code ?? 'shape' });
            throw new Error(TREASURY_RECOMPUTE_WORDS.failed);
        }
        if (now.agrees) {
            void broadcastToOrg(organizationId, 'finances:checks_update', { accountId });
            return { outcome: 'agrees' };
        }
        if (now.newlySeen) {
            void broadcastToOrg(organizationId, 'finances:checks_update', { accountId });
            try {
                await notifyDriftSeen(organizationId, accountId);
            } catch (e) {
                log.warn('treasury recompute: the treasurers could not be told of the drift', { organizationId, accountId, kind: e instanceof Error ? e.name : typeof e });
            }
        }
        throw new Error(treasuryRecomputeChangedWords(now.cached, now.computed));
    }
    if (data === 'missing') throw new Error(TREASURY_RECOMPUTE_WORDS.missing);
    throw new Error(TREASURY_RECOMPUTE_WORDS.refused);
}
