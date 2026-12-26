/**
 * Foundation 07a — the release briefing's READ and its ACK.
 *
 * The rows are written ONCE, at deploy, by the uplift runner (lib/db/uplift/**) — never per
 * request. This module only reads them for one viewer and records that the viewer has read the
 * release line. The row contract (shapes, caps, the five-item rule) is lib/releaseNotices.ts.
 *
 * What the reader decides, all on the SERVER (the client renders what it is given):
 *   - Clients read nothing: the system Client ROLE ID (isClientCallerFailClosed: an unplaceable
 *     Client role reads as a Client), never the tier, and no
 *     table is read for them — the answer is `{ version, seen: false, notices: [] }`, never a 403
 *     (the `duty` subset precedent: a 403 on a boot-adjacent read is an unhandled rejection).
 *   - `seen` comes from the viewer's OWN users row (`release_seen_version`), read here and
 *     nowhere else: the column is deliberately NOT on the User object, so login never depends on
 *     005 (the 42703 trap) and the value never reaches a roster. ANY failure of that read
 *     degrades the briefing to empty.
 *   - the audience is ONE permission string or NULL, evaluated through the implication ladder
 *     (permissionSatisfied — never `.in()`, never a bare `includes`);
 *   - a notice written before the viewer joined the org is not theirs ("what changed for YOU");
 *   - reachability comes from the TAG REGISTRY: an unregistered tag is dropped (a tag the
 *     reader cannot place is a notice it cannot prove reachable); a `module` tag is dropped
 *     while that module is switched off; a `duty_mode` tag is dropped while the org's duty
 *     mode is off, EXCEPT a notice addressed to the people who SET the mode (it says where the
 *     switch is).
 *   - a stored link that is not a view key or an address is dropped from the wire, the notice is
 *     kept (toReleaseNotice — a bad link is not a reason to hide the change);
 *   - owed work comes first (a stable partition after filtering — each half keeps the SQL order,
 *     priority, tag, key), so the five the briefing shows never push owed work below the clamp.
 *
 * NO PARTIAL BRIEFING. A switch the filters need that cannot be READ (the features blob, the
 * Government setting, the duty mode) withholds the WHOLE briefing — `{ version, seen: false,
 * notices: [] }` and one warn — rather than answering the notices it could decide: a partial
 * briefing gets acked, and the notices it silently dropped would never be shown as day one.
 *
 * Boot cost (every member, every page load, until they ack): the org's notice ROWS for this
 * build's line and the org's duty / Government switches are memoised in-process for
 * RELEASE_BRIEFING_CACHE_TTL_MS (the rows are immutable after the uplift; the TTL covers a re-run).
 * A failed read is never memoised. The viewer's own row is never memoised (the ack must show at
 * once), and the per-viewer filtering runs on every call.
 *
 * Nothing on the wire beyond ReleaseNotice's keys: no audience, no org id, no key, no priority.
 *
 * The ack writes the SERVER's release line and nothing else, self + org scoped, idempotent. It
 * emits no realtime event (a per-ack `user_update` would be N×N on release day) and never
 * resolves a notification (dismissing news is not doing owed work — Gap Review 1d).
 */

import { supabase, handleSupabaseError, safeFetch, isClientCallerFailClosed, getOrgFeatures } from './common.js';
import { toReleaseNotice } from './mappers.js';
import { cache } from '../cache.js';
import { dutyModeOf } from '../duty.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { moduleOn, moduleSpec } from '../modules.js';
import { RELEASE_KEY } from '../version.js';
import { DUTY_MODE_SETTER_PERMISSION, RELEASE_LINE_RE, RELEASE_NOTICES_READ_LIMIT, releaseNoticeTagReach } from '../releaseNotices.js';
import { itemForView, type ViewGateContext } from '../navManifest.js';
import { financeAddressPermissions } from '../ledger.js';
import type { Tables } from './rows.js';
import type { ReleaseBriefing, ReleaseNotice } from '../../types.js';

const log = baseLog.child({ module: 'db.releaseNotices' });

/** Every module on: the reader judges a link by permission only (a notice's module reach is the tag registry's). */
const ALL_MODULES_ON: ViewGateContext['features'] = new Proxy({}, { get: () => ({ enabled: true }) });

/**
 * Whether a notice's link opens for this viewer: the destination's nav gate (lib/navManifest.ts) over the viewer's
 * permissions, every module counted on. A link to a view no nav item owns (the member's own pages, the dock) and a
 * console address are kept: the console's pages are judged by its own registry, not here.
 */
export function releaseLinkOpensFor(link: string, held: readonly string[]): boolean {
    const params = link.startsWith('?') ? new URLSearchParams(link.slice(1)) : null;
    const view = params ? params.get('view') : link;
    if (!view || view === 'admin') return true;
    const navItem = itemForView(view);
    if (!navItem) return true;
    // Finances opens for every member (My money); the page the link names still needs its own permissions.
    if (view === 'finances' && !financeAddressPermissions(params?.get('page') ?? null).every((p) => permissionSatisfied(held, p))) return false;
    return navItem.gate({
        hasPermission: (p) => permissionSatisfied(held, p),
        isClient: false,
        features: ALL_MODULES_ON,
        governmentsEnabled: true,
    });
}

/**
 * The reader's columns. `audience_permission`, `key` and `priority` are read to FILTER and ORDER
 * and never cross the wire; `organization_id` and `version` are the query's own filters and are
 * not selected at all.
 */
export const RELEASE_NOTICE_SELECT = 'id, module, key, priority, audience_permission, title, body, link, link_label, action_source, action_id, created_at';

type ReleaseNoticeReadRow = Pick<
    Tables<'release_notices'>,
    'id' | 'module' | 'key' | 'priority' | 'audience_permission' | 'title' | 'body' | 'link' | 'link_label'
    | 'action_source' | 'action_id' | 'created_at'
>;

/**
 * How long one org's notice rows, and its duty / Government switches, are memoised in-process.
 * Short on purpose: the rows are immutable once the uplift wrote them, and this bounds how long a
 * re-run of the uplift (or a switch flipped in Admin) takes to reach a boot.
 */
export const RELEASE_BRIEFING_CACHE_TTL_MS = 60_000;

const noticeRowsCacheKey = (organizationId: string, version: string) => `release_notices:${organizationId}:${version}`;
const switchCacheKey = (organizationId: string, settingKey: string) => `release_briefing_switch:${settingKey}:${organizationId}`;

/**
 * The org's notice rows for one release line, in the SQL order — or null when the read failed.
 *
 * Only THIS build's line is memoised: it is the boot's hot path, and a caller-chosen line (Help
 * reading a past release through `?version=`) must not be able to grow the process cache one
 * entry per line it names. A failed read (a missing table included — safeFetch's fallback, told
 * apart from a real empty answer by identity) is never memoised: the next call retries.
 */
async function readNoticeRows(organizationId: string, version: string): Promise<readonly ReleaseNoticeReadRow[] | null> {
    const memoise = version === RELEASE_KEY;
    const key = noticeRowsCacheKey(organizationId, version);
    if (memoise) {
        const hit = cache.get<readonly ReleaseNoticeReadRow[]>(key);
        if (hit) return hit;
    }
    const FAILED: ReleaseNoticeReadRow[] = [];
    const data = await safeFetch(
        supabase.from('release_notices')
            .select(RELEASE_NOTICE_SELECT)
            .eq('organization_id', organizationId)
            .eq('version', version)
            .order('priority', { ascending: true })
            .order('module', { ascending: true })
            .order('key', { ascending: true })
            .limit(RELEASE_NOTICES_READ_LIMIT),
        FAILED,
        'release notices',
    );
    if (data === FAILED) return null;
    const rows: readonly ReleaseNoticeReadRow[] = Object.freeze([...(data ?? [])]);
    if (rows.length >= RELEASE_NOTICES_READ_LIMIT) {
        log.warn('release notices read limit reached — the briefing may be missing notices', {
            organizationId, version, limit: RELEASE_NOTICES_READ_LIMIT,
        });
    }
    if (memoise) cache.set(key, rows, RELEASE_BRIEFING_CACHE_TTL_MS);
    return rows;
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
    v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/**
 * One on/off answer derived from one `settings` row — or null when the row could not be READ
 * (an absent row is an answer: the setting's default). Memoised per org; a failure is not.
 *
 * Read here rather than through the shared helpers because those fold a failed read into "off":
 * getAllSettings (the duty mode's usual path) is uncached and reads every settings row, and
 * isGovernmentEnabled answers `false` for both "off" and "could not read" — the briefing must
 * tell the two apart (see NO PARTIAL BRIEFING above).
 */
async function readSettingSwitch(
    organizationId: string,
    settingKey: 'brandingConfig' | 'governmentsConfig',
    on: (value: Record<string, unknown> | null) => boolean,
): Promise<boolean | null> {
    const key = switchCacheKey(organizationId, settingKey);
    const hit = cache.get<boolean>(key);
    if (hit !== undefined) return hit;
    const { data, error } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', settingKey)
        .maybeSingle();
    // The caller withholds the briefing and says so (one warn per call, naming the switch).
    if (error) return null;
    const answer = on(asRecord(data?.value ?? null));
    cache.set(key, answer, RELEASE_BRIEFING_CACHE_TTL_MS);
    return answer;
}

/** The org's duty mode is not `off`. */
const readDutyModeOn = (organizationId: string) =>
    readSettingSwitch(organizationId, 'brandingConfig', (branding) => dutyModeOf(branding) !== 'off');

/** Government's switch: `settings.governmentsConfig.enabled === true` (isGovernmentEnabled's rule; default OFF). */
const readGovernmentOn = (organizationId: string) =>
    readSettingSwitch(organizationId, 'governmentsConfig', (config) => config?.enabled === true);

/** The authed caller as the query path resolves it (db.getUserById → toUser satisfies it). */
export interface ReleaseBriefingViewer {
    id: number;
    roleId?: number | null;
    permissions?: string[];
}

export interface ReleaseBriefingOptions {
    /**
     * The boot bundle's question: "is there anything to SHOW?". When the viewer has already acked
     * this line the notice rows are not read at all — the boot omits the key either way, and a
     * seen member's page load costs one self-row read, not two.
     */
    unseenOnly?: boolean;
}

export interface ReleaseAck {
    /** False when nothing was written: a tab from another release line, or no row moved. */
    acked: boolean;
    /** Always the SERVER's release line — what the ack would write. */
    version: string;
}

/**
 * The viewer's release briefing for one release line (default: this build's RELEASE_KEY).
 *
 * Never throws for a DB fault — a failed read is an empty briefing and a warn, because the boot
 * bundle calls this for every member on every page load. It throws only on a missing org (fail
 * closed, before any read) or a version that is not a release line (a programming error).
 */
export async function getReleaseBriefing(
    organizationId: string,
    viewer: ReleaseBriefingViewer,
    version: string = RELEASE_KEY,
    options: ReleaseBriefingOptions = {},
): Promise<ReleaseBriefing> {
    if (!organizationId) throw new Error('getReleaseBriefing: organizationId is required');
    if (typeof version !== 'string' || !RELEASE_LINE_RE.test(version)) {
        throw new Error('getReleaseBriefing: version must be a release line (major.minor)');
    }
    const nothing = (): ReleaseBriefing => ({ version, seen: false, notices: [] });
    // A switch the filters need could not be read: the WHOLE briefing is withheld, never a part.
    const withheld = (what: string, fields: Record<string, unknown>): ReleaseBriefing => {
        log.warn(`release briefing withheld — the ${what} could not be read`, { organizationId, userId: viewer.id, version, ...fields });
        return nothing();
    };
    // No resolvable viewer ⇒ nothing, and no query built around an undefined id.
    if (!viewer || !Number.isSafeInteger(viewer.id)) return nothing();

    try {
        // Clients read no rows — not even their own users row. An org whose Client role cannot be
        // placed is all Clients here, never the staff-permission fallback.
        if (await isClientCallerFailClosed(organizationId, viewer)) return nothing();

        // The viewer's own row: the ack state and the join time, both self-only.
        const self = await supabase.from('users')
            .select('release_seen_version, created_at')
            .eq('id', viewer.id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (self.error || !self.data) {
            // The briefing is simply not there yet.
            log.warn('release briefing unavailable — the viewer row could not be read', {
                organizationId, userId: viewer.id, code: self.error?.code ?? 'no_row',
            });
            return nothing();
        }
        const seen = self.data.release_seen_version === version;
        if (seen && options.unseenOnly) return { version, seen, notices: [] };

        // A database without the table (42P01 / PGRST205) reads as no notices; any failed read
        // is the unavailable briefing (and is not memoised).
        const rows = await readNoticeRows(organizationId, version);
        if (rows === null) return nothing();

        const held = viewer.permissions ?? [];
        const joinedAt = Date.parse(self.data.created_at);

        // The switches, each read at most once per call and only when a row that survives the
        // pure checks needs it. `null` = could not be read ⇒ the whole briefing is withheld.
        let features: Promise<Record<string, { enabled?: boolean } | undefined> | null> | null = null;
        let governmentOn: Promise<boolean | null> | null = null;
        let dutyOn: Promise<boolean | null> | null = null;
        const moduleSwitch = async (moduleKey: string): Promise<boolean | null> => {
            if (moduleSpec(moduleKey)?.source === 'government') {
                governmentOn ??= readGovernmentOn(organizationId);
                return governmentOn;
            }
            // getOrgFeatures answers null for a failed read (isModuleOn folds that into "off").
            features ??= getOrgFeatures(organizationId)
                .then((f) => (f as Record<string, { enabled?: boolean } | undefined> | null));
            const blob = await features;
            return blob === null ? null : moduleOn(blob, moduleKey);
        };

        const notices: ReleaseNotice[] = [];
        const unregistered = new Set<string>();
        for (const row of rows) {
            // The audience: NULL = every member; otherwise ONE permission, with its implications.
            if (row.audience_permission !== null && !permissionSatisfied(held, row.audience_permission)) continue;
            // Written before the viewer joined: nothing changed for someone who arrived after.
            // An unparseable stamp on either side leaves the notice in (the rule cannot be known).
            const writtenAt = Date.parse(row.created_at);
            if (Number.isFinite(joinedAt) && Number.isFinite(writtenAt) && writtenAt < joinedAt) continue;
            // Reachability, from the tag registry.
            const reach = releaseNoticeTagReach(row.module);
            if (reach === undefined) {
                unregistered.add(row.module);
                continue;
            }
            if (reach.kind === 'module') {
                const on = await moduleSwitch(reach.moduleKey);
                if (on === null) return withheld('module switch', { moduleKey: reach.moduleKey });
                if (!on) continue;
            } else if (reach.kind === 'duty_mode' && row.audience_permission !== DUTY_MODE_SETTER_PERMISSION) {
                // Duty is a MODE, not a module switch: while it is off nobody has a duty control to
                // reach. The people who SET the mode still see theirs — it says where the switch is.
                dutyOn ??= readDutyModeOn(organizationId);
                const on = await dutyOn;
                if (on === null) return withheld('duty mode', {});
                if (!on) continue;
            }
            const notice = toReleaseNotice(row);
            // A link the viewer cannot open is dropped, the notice kept (as a bad link is: toReleaseNotice).
            notices.push(notice.link !== null && !releaseLinkOpensFor(notice.link, held) ? { ...notice, link: null, linkLabel: null } : notice);
        }
        if (unregistered.size > 0) {
            log.warn('release notices with an unregistered tag were dropped (RELEASE_NOTICE_TAGS)', {
                organizationId, version, tags: [...unregistered].sort(),
            });
        }
        // Owed work first — a STABLE partition, so each half keeps the SQL order.
        return { version, seen, notices: [...notices.filter((n) => n.owed), ...notices.filter((n) => !n.owed)] };
    } catch (err) {
        log.warn('release briefing unavailable', { organizationId, userId: viewer.id, err });
        return nothing();
    }
}

/**
 * The viewer acknowledges THIS build's release line (`user:ack_release`).
 *
 * `clientVersion` is the line the client was showing. When it is sent and is not the server's,
 * nothing is written (`acked: false`): a tab opened on the previous release must not mark the new
 * one read. The value written is always RELEASE_KEY — a client value is compared, never stored.
 * Self (the dispatcher-forced `userId`) + org scoped; a zero-row update is not an ack.
 */
export async function ackRelease(
    userId: number,
    organizationId: string | undefined,
    clientVersion?: unknown,
): Promise<ReleaseAck> {
    if (!organizationId) throw new Error('ackRelease: organizationId is required');
    if (clientVersion !== undefined && clientVersion !== RELEASE_KEY) {
        return { acked: false, version: RELEASE_KEY };
    }
    const { data, error } = await supabase.from('users')
        .update({ release_seen_version: RELEASE_KEY })
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to record the release as read' });
    return { acked: Array.isArray(data) && data.length > 0, version: RELEASE_KEY };
}
