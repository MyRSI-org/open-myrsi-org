// =============================================================================
// The status page's read, `capability_status`. Server only; out of the lib/db.ts barrel.
//
// Any member reads it; a Client never (SUBSET_DENIED_TO_CLIENTS, by the system Client ROLE ID, before this runs). It reads facts
// that already exist, per org, and stores nothing: our nets through the composer's own occupancy read (lib/db/eam.ts eamNetStatus,
// with when this process last read them live), the Discord bot as bot B's worker reports it (readDiscordSight: on, seen inside 90 s,
// the last heartbeat) and how many Discord voice nets carry a channel, how many Star Comms nets it has (not read itself), the emergency message's transports (eamStatusFacts), the
// database probe (lib/platformHealth.ts) and the live notices the slot shows (getActiveTenantNotices).
//
// BOUNDED: one gathering per org per CAPABILITY_STATUS_TTL_MS, shared by every reader in that window (concurrent readers share the
// one in flight), so no member can drive LiveKit or Discord calls by reloading the page. Each part that cannot be read becomes its
// own "could not check", never a default; the gathering itself never rejects.
//
// Projected per viewer HERE (lib/capabilityStatus.ts capabilityStatusOf): the unreachable count to a sender only, the part names to
// admin:access only. Nothing on the request is read: the org and the viewer are the session's.
// =============================================================================

import { supabase } from './common.js';
import { readDiscordSight } from './commsDiscord.js';
import { eamNetStatus, eamStatusFacts } from './eam.js';
import { getActiveTenantNotices } from './tenantNotices.js';
import { platformHealth, probeDatabase } from '../platformHealth.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { EAM_SEND_PERMISSION } from '../eam.js';
import { log as baseLog } from '../log.js';
import {
    CAPABILITY_STATUS_TTL_MS, capabilityStatusOf,
    type CapabilityFacts, type CapabilityStatus, type DiscordFacts, type EamFacts, type LiveKitFacts, type StarCommsFacts, type StatusNotice,
} from '../capabilityStatus.js';

const log = baseLog.child({ module: 'db.capabilityStatus' });

/** The permission whose holders see the parts behind each row by their service names. */
export const STATUS_PARTS_PERMISSION = 'admin:access';
const CACHE_MAX = 1_000;

const cache = new Map<string, { at: number; value: Promise<CapabilityFacts> }>();

/** How many Discord voice nets of the org carry a channel (a head count). A failed read throws. */
async function discordNetCount(organizationId: string): Promise<number> {
    const { count, error } = await supabase.from('comms_nets')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('carrier', 'discord_voice')
        .not('discord_channel_id', 'is', null);
    if (error || typeof count !== 'number') throw new Error(`discordNetCount: ${error?.code ?? 'no count'}`);
    return count;
}

async function discordFacts(organizationId: string, nowMs: number): Promise<DiscordFacts> {
    try {
        const [sight, nets] = await Promise.all([readDiscordSight(organizationId, nowMs), discordNetCount(organizationId)]);
        return { state: 'read', on: sight.on, seen: sight.seen, heartbeatAt: sight.heartbeatAt, nets };
    } catch (e) {
        log.warn('the status page could not read the Discord bot', { organizationId, err: e });
        return { state: 'unread' };
    }
}

/** How many Star Comms nets the org has (a head count): MyRSI doesn't check Star Comms, and the voice rows say so. A failed read is `unread`. */
async function starCommsFacts(organizationId: string): Promise<StarCommsFacts> {
    try {
        const { count, error } = await supabase.from('comms_nets')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('carrier', 'starcomms');
        if (error || typeof count !== 'number') throw new Error(`starCommsNetCount: ${error?.code ?? 'no count'}`);
        return { state: 'read', nets: count };
    } catch (e) {
        log.warn('the status page could not count the Star Comms nets', { organizationId, err: e });
        return { state: 'unread' };
    }
}

async function liveKitFacts(organizationId: string, nowMs: number): Promise<LiveKitFacts> {
    try {
        return await eamNetStatus(organizationId, nowMs);
    } catch {
        return { state: 'unavailable', lastLiveAt: null };
    }
}

async function eamFacts(organizationId: string, nowMs: number): Promise<EamFacts> {
    try {
        return await eamStatusFacts(organizationId, nowMs);
    } catch {
        return { pushConfigured: !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY), route: 'unread', audience: 'unread', unreachable: null };
    }
}

async function noticeFacts(organizationId: string): Promise<StatusNotice[] | null> {
    try {
        const notices = await getActiveTenantNotices(organizationId, 'members');
        const out: StatusNotice[] = [];
        for (const n of notices) {
            if ((n.kind !== 'incident' && n.kind !== 'degraded') || n.component === null) continue;
            out.push({ kind: n.kind, component: n.component, title: n.title, stillWorks: n.stillWorks, startsAt: n.startsAt });
        }
        return out;
    } catch {
        return null;
    }
}

async function databaseFacts(nowMs: number): Promise<CapabilityFacts['database']> {
    try {
        await probeDatabase(nowMs);
    } catch {
        // The probe records its own failure; the answer below says what it knows.
    }
    const health = platformHealth();
    return { down: health.down, since: health.since };
}

async function gather(organizationId: string, nowMs: number): Promise<CapabilityFacts> {
    const [livekit, discord, starComms, eam, notices, database] = await Promise.all([
        liveKitFacts(organizationId, nowMs),
        discordFacts(organizationId, nowMs),
        starCommsFacts(organizationId),
        eamFacts(organizationId, nowMs),
        noticeFacts(organizationId),
        databaseFacts(nowMs),
    ]);
    return { checkedAt: new Date(nowMs).toISOString(), livekit, discord, starComms, eam, notices, database };
}

/** The org's facts, gathered at most once per CAPABILITY_STATUS_TTL_MS (concurrent readers share the gathering). */
function factsOf(organizationId: string, nowMs: number): Promise<CapabilityFacts> {
    const hit = cache.get(organizationId);
    if (hit && nowMs - hit.at < CAPABILITY_STATUS_TTL_MS) return hit.value;
    if (cache.size >= CACHE_MAX) pruneCapabilityStatusCache(nowMs);
    if (cache.size >= CACHE_MAX) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
    }
    cache.delete(organizationId);
    const value = gather(organizationId, nowMs);
    cache.set(organizationId, { at: nowMs, value });
    // Belt: a gathering that somehow rejects is not kept, so the next reader tries again rather than reading the failure for 30 s.
    value.catch(() => { if (cache.get(organizationId)?.value === value) cache.delete(organizationId); });
    return value;
}

/** Drop expired answers. Returns how many went. */
export function pruneCapabilityStatusCache(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [org, entry] of cache) {
        if (nowMs - entry.at >= CAPABILITY_STATUS_TTL_MS) { cache.delete(org); removed++; }
    }
    return removed;
}

/** Test-only: forget every answer. */
export function _resetCapabilityStatusCache(): void {
    cache.clear();
}

/** The viewer the page is projected for: the session's member, their RESOLVED permissions. */
export interface StatusViewer {
    permissions?: readonly string[] | null;
}

/**
 * `capability_status`: the five rows for this viewer. The unreachable count only to a holder of the emergency message's send
 * permission, the part names only to admin:access (permissionSatisfied, the resolved set).
 */
export async function readCapabilityStatus(organizationId: string, viewer: StatusViewer, nowMs: number = Date.now()): Promise<CapabilityStatus> {
    if (!organizationId) throw new Error('readCapabilityStatus: organizationId is required');
    const facts = await factsOf(organizationId, nowMs);
    return capabilityStatusOf(facts, {
        sender: permissionSatisfied(viewer?.permissions ?? null, EAM_SEND_PERMISSION),
        admin: permissionSatisfied(viewer?.permissions ?? null, STATUS_PARTS_PERMISSION),
    });
}
